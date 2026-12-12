import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, Input, OnInit, Output, ViewChild, inject } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UUIDsEqual } from '@memberjunction/global';
import { LogError, RunView } from '@memberjunction/core';
import { GraphQLDataProvider, GraphQLLiveKitClient, GraphQLMeetingClient, LiveKitRoomTurnState, RealtimeModelVoices, RealtimeVoiceOption } from '@memberjunction/graphql-dataprovider';
import { LIVEKIT_ROOM_CONTROLLER_FACTORY, LiveKitRoomComponent, LiveKitTurnStateComponent, SummarizeFloor, type LiveKitRoomLayout } from '@memberjunction/ng-livekit-room';
import { AgentVisionText, AvatarNoticeText, LOCAL_MEDIA_CONTROLLER_FACTORY, type AvatarNoticeOverrides } from '@memberjunction/ng-realtime-media';
import { MJStorageMediaPlayerComponent } from '@memberjunction/ng-media-player';
import { MJAlertComponent } from '@memberjunction/ng-ui-components';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MediaLayoutPrefs, type MediaPipRect, type MediaPlacementMove } from '@memberjunction/ai-realtime-client/media';
import {
  DEFAULT_GALLERY_PAGE_SIZE,
  LiveKitPreviewRoomController,
  type GalleryPageSize,
  type ILiveKitRoomController,
  type LiveKitBackgroundEffect,
  type LiveKitDataMessage,
  type LiveKitDisconnectedEvent,
  type LiveKitParticipantJoinedEvent,
  type LiveKitParticipantLeftEvent,
  type LiveKitRoomError,
  type LiveKitRoomState,
} from '@memberjunction/livekit-room-core';
import { AgentAvatarNotices, type AgentAvatarNotice } from './agent-avatar-notices';
import { DeviceErrorNoticeText } from './device-error-notice';
import { TURN_POLL_DEFAULT_INTERVAL_MS, TurnStatePoller } from './turn-state-poller';
import {
  BuildRosterTurnBadge,
  ParseTurnAddressing,
  ParseTurnMode,
  ShouldPollTurnState,
  TURN_ADDRESSING_OPTIONS,
  TURN_MODE_OPTIONS,
  type RosterTurnBadge,
  type TurnAddressingChoice,
  type TurnModeChoice,
} from './turn-taking-options';
import type { RoomOptions } from 'livekit-client';

/**
 * The `MJ: User Settings` keys under which the meeting room's layout is saved, per user and for every room: where the
 * user moved participants' tiles, where they put picture-in-picture boxes, and whether they hid their self-view. The
 * realtime call saves its own layout under `mj.realtime.*`.
 */
export const LIVEKIT_PLACEMENT_PREF_KEY = 'mj.livekit.placement.v1';
export const LIVEKIT_PIP_PREF_KEY = 'mj.livekit.pip.v1';
export const LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY = 'mj.livekit.selfView.hidden.v1';

/**
 * The keys the preview room saves its layout under: it remembers its layout as a meeting does, but apart, so moving the
 * simulated people, hiding the self-view (or resetting the layout) there never changes what is saved for meetings.
 */
export const LIVEKIT_PREVIEW_PLACEMENT_PREF_KEY = 'mj.livekit.preview.placement.v1';
export const LIVEKIT_PREVIEW_PIP_PREF_KEY = 'mj.livekit.preview.pip.v1';
export const LIVEKIT_PREVIEW_SELF_VIEW_HIDDEN_PREF_KEY = 'mj.livekit.preview.selfView.hidden.v1';

/**
 * How the MJ binding obtains its room: start an agent in a room (`'agent'`), join an existing room (`'join'`), or open
 * the preview room (`'preview'`): your camera and microphone with simulated people, and no server.
 */
export type MJLiveKitConnectionMode = 'agent' | 'join' | 'preview';

/**
 * What the room is given in preview mode, where nothing is minted: the room connects once both are set, and the preview
 * controller ignores them.
 */
const PREVIEW_SERVER_URL = 'preview://local';
const PREVIEW_TOKEN = 'preview';

/** Emitted when an agent room session has been started server-side. */
export interface MJLiveKitSessionStartedEvent {
  /** The durable bridge-session row id. */
  SessionBridgeID: string;
  /** The room name. */
  RoomName: string;
}

/** One agent bot bridged into the room — tracked for the in-room add/remove roster. */
export interface AgentInRoom {
  /** The `MJ: AI Agent Session Bridges` row id (used to stop/remove this agent). */
  SessionBridgeID: string;
  /** The target agent this bot voices, when known. */
  TargetAgentID: string | null;
  /** Display name (the target agent's name). */
  Name: string;
  /** True while a remove request is in flight. */
  Removing?: boolean;
}

/**
 * `mj-livekit-agent-room` — the MemberJunction binding for the LiveKit room UI. It resolves a scoped
 * access token (and, in `'agent'` mode, starts the agent's presence in the room) via the RealtimeBridge
 * GraphQL surface, then renders {@link LiveKitRoomComponent} with the resolved connection. All the rich
 * feature gates of the generic component are forwarded; MJ user/provider context is threaded in.
 *
 * Public members are PascalCase (MJ convention); private members are camelCase.
 */
@Component({
  selector: 'mj-livekit-agent-room',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LiveKitRoomComponent, LiveKitTurnStateComponent, MJStorageMediaPlayerComponent, MJAlertComponent],
  providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useFactory: roomControllerFactory }],
  template: `
    @if (recordingFileId && showRecordingPanel) {
      <div class="mj-lk-recording">
        <div class="mj-lk-recording__head">
          <span class="mj-lk-recording__title"><i class="fa-solid fa-circle-play"></i> Meeting recording</span>
          <button type="button" class="mj-lk-recording__close" title="Dismiss" (click)="showRecordingPanel = false">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
        <mj-storage-media-player [FileID]="recordingFileId" [Provider]="Provider"></mj-storage-media-player>
      </div>
    }
    @if (loading) {
      <div class="mj-lk-status">
        <i class="fa-solid fa-spinner fa-spin"></i>
        <span>{{ Mode === 'agent' ? 'Starting agent session…' : 'Joining room…' }}</span>
      </div>
    } @else if (errorMessage) {
      <div class="mj-lk-status mj-lk-status--error">
        <i class="fa-solid fa-triangle-exclamation"></i>
        <span>{{ errorMessage }}</span>
        <button type="button" class="mj-lk-retry" (click)="Start()">Try again</button>
      </div>
    } @else if (serverUrl && token) {
      <div class="mj-lk-room-wrap">
      <mj-livekit-room
        [ServerUrl]="serverUrl"
        [Token]="token"
        [DisplayName]="resolvedDisplayName"
        [AutoConnect]="true"
        [StartWithMicrophone]="StartWithMicrophone"
        [StartWithCamera]="StartWithCamera"
        [PreferredMicrophoneDeviceId]="PreferredMicrophoneDeviceId"
        [PreferredCameraDeviceId]="PreferredCameraDeviceId"
        [PreferredSpeakerDeviceId]="PreferredSpeakerDeviceId"
        [InitialBackgroundEffect]="InitialBackgroundEffect"
        [Layout]="Layout"
        [EnableGalleryToolbar]="EnableGalleryToolbar"
        [GalleryPageSize]="GalleryPageSize"
        [IsHost]="IsHost"
        [Title]="Title"
        [ShowHeader]="ShowHeader"
        [ShowControlBar]="ShowControlBar"
        [ShowChat]="ShowChat"
        [ShowParticipantsPanel]="ShowParticipantsPanel"
        [EnableMicrophoneControl]="EnableMicrophoneControl"
        [EnableCameraControl]="EnableCameraControl"
        [EnableScreenShareControl]="EnableScreenShareControl"
        [EnableDeviceSettings]="EnableDeviceSettings"
        [EnableLeaveControl]="EnableLeaveControl"
        [EnablePinning]="EnablePinning"
        [EnableLayoutSwitcher]="EnableLayoutSwitcher"
        [EnableNoiseFilter]="EnableNoiseFilter"
        [EnableBackgroundEffects]="EnableBackgroundEffects"
        [ShowE2EEBanner]="ShowE2EEBanner"
        [ShowDiagnostics]="ShowDiagnostics"
        [EnableShortcuts]="EnableShortcuts"
        [ShowAgentState]="ShowAgentState"
        [ShowWhiteboard]="ShowWhiteboard"
        [ShowPreJoin]="ShowPreJoin"
        [EnableAgentVisionControl]="EnableAgentVisionControl"
        [ShowRecordingControl]="EnableRecording && Mode !== 'preview'"
        [IsRecording]="isRecording"
        [E2EEPassphrase]="E2EEPassphrase"
        [E2EEWorker]="E2EEWorker"
        [RoomOptions]="RoomOptions"
        [AgentAvatarUrl]="AgentAvatarUrl"
        [CanEndForAll]="EnableEndForAll && !!resolvedRoomName"
        [TileMoves]="TileMoves"
        [PipRects]="PipRects"
        [SelfViewHidden]="SelfViewHidden"
        (TileMovesChange)="OnTileMovesChange($event)"
        (PipRectsChange)="OnPipRectsChange($event)"
        (SelfViewHiddenChange)="OnSelfViewHiddenChange($event)"
        (AgentVisionChange)="OnAgentVisionChange($event)"
        (Connected)="Connected.emit($event)"
        (Disconnected)="OnRoomDisconnected($event)"
        (StateChanged)="OnRoomStateChanged($event)"
        (EndForAll)="EndMeeting()"
        (ParticipantJoined)="ParticipantJoined.emit($event)"
        (ParticipantLeft)="ParticipantLeft.emit($event)"
        (DataReceived)="DataReceived.emit($event)"
        (ToggleRecording)="onToggleRecording()"
        (BeforeMediaToggle)="OnDeviceChangeRequested()"
        (BeforeDeviceSwitch)="OnDeviceChangeRequested()"
        (ErrorOccurred)="OnRoomError($event)"
      ></mj-livekit-room>

      @if (AgentVisionNotice || DeviceNotice || AvatarNotices.length > 0) {
        <div class="mj-lk-notices">
          @if (AgentVisionNotice) {
            <mj-alert class="mj-lk-notice" Variant="error" Size="sm" [Message]="AgentVisionNotice" [Dismissible]="true" (Dismissed)="AgentVisionNotice = null"></mj-alert>
          }
          @if (DeviceNotice) {
            <mj-alert class="mj-lk-notice mj-lk-notice--device" Variant="error" Size="sm" [Message]="DeviceNotice" [Dismissible]="true" (Dismissed)="DeviceNotice = null"></mj-alert>
          }
          @for (notice of AvatarNotices; track notice.Identity) {
            <mj-alert class="mj-lk-notice mj-lk-notice--avatar" Variant="info" Size="sm" Icon="fa-solid fa-video-slash"
              [Message]="AvatarNoticeLine(notice)" [Dismissible]="true" (Dismissed)="OnAvatarNoticeDismissed(notice.Identity)"></mj-alert>
          }
        </div>
      }

      @if (Mode === 'agent' && EnableAgentManagement && resolvedRoomName) {
        <div class="mj-lk-agents">
          @if (showAgentsPanel) {
            <div class="mj-lk-agents__panel">
              <div class="mj-lk-agents__head">In this room</div>
              @for (a of agentsInRoom; track a.SessionBridgeID) {
                <div class="mj-lk-agents__row">
                  <span class="mj-lk-agents__name"><i class="fa-solid fa-robot"></i> {{ a.Name }}</span>
                  @if (RosterBadges.get(a.SessionBridgeID.toLowerCase()); as badge) {
                    <span class="mj-lk-agents__turn" [class.mj-lk-agents__turn--floor]="badge.HasFloor" [title]="badge.Label + (badge.HasFloor ? ' - has the floor' : '')">
                      <i class="fa-solid" [class.fa-microphone-lines]="badge.HasFloor" [class.fa-microphone-lines-slash]="!badge.HasFloor" aria-hidden="true"></i>
                    </span>
                  }
                  <button type="button" class="mj-lk-agents__remove" title="Remove agent"
                    [disabled]="a.Removing" (click)="RemoveAgent(a)">
                    <i class="fa-solid" [class.fa-xmark]="!a.Removing" [class.fa-spinner]="a.Removing" [class.fa-spin]="a.Removing"></i>
                  </button>
                </div>
              }
              @if (availableToAdd.length) {
                <div class="mj-lk-agents__add">
                  <select class="mj-input mj-lk-agents__select" (change)="onAddTargetChange($event)">
                    <option value="">Add an agent…</option>
                    @for (a of availableToAdd; track a.ID) {
                      <option [value]="a.ID" [selected]="UUIDsEqual(a.ID, addTargetId)">{{ a.Name }}</option>
                    }
                  </select>
                  <button type="button" class="mj-lk-agents__addbtn" [disabled]="!addTargetId || addingAgent" (click)="AddAgent()">
                    <i class="fa-solid" [class.fa-plus]="!addingAgent" [class.fa-spinner]="addingAgent" [class.fa-spin]="addingAgent"></i>
                  </button>
                </div>
                @if (CanPickModelVoice && AvailableModels.length) {
                  <div class="mj-lk-agents__overrides">
                    <select class="mj-input mj-lk-agents__select mj-lk-agents__select--sm" (change)="onAddModelChange($event)" title="Model (dev override)">
                      <option value="">Default model</option>
                      @for (m of AvailableModels; track m.ModelID) {
                        <option [value]="m.ModelID" [selected]="UUIDsEqual(m.ModelID, addModelId)">{{ m.ModelName }}</option>
                      }
                    </select>
                    @if (addVoices.length) {
                      <select class="mj-input mj-lk-agents__select mj-lk-agents__select--sm" (change)="onAddVoiceChange($event)" title="Voice (dev override)">
                        <option value="">Default voice</option>
                        <!-- One option per persona: two personas can share a voice id (a voice, and the same voice with a face). -->
                        @for (v of addVoices; track v.PersonaID ?? v.ID) {
                          <option [value]="v.ID" [selected]="v === AddVoiceOption">{{ v.Name }}</option>
                        }
                      </select>
                    }
                  </div>
                }
                @if (EnableTurnTaking) {
                  <div class="mj-lk-agents__overrides">
                    <select class="mj-input mj-lk-agents__select mj-lk-agents__select--sm" (change)="OnAddTurnModeChange($event)" title="Turn-taking mode">
                      <option value="">Default turn mode</option>
                      @for (o of TurnModeOptions; track o.Value) {
                        <option [value]="o.Value" [title]="o.Hint" [selected]="o.Value === AddTurnMode">{{ o.Label }}</option>
                      }
                    </select>
                    <select class="mj-input mj-lk-agents__select mj-lk-agents__select--sm" (change)="OnAddTurnAddressingChange($event)" title="How the agent decides it was addressed">
                      <option value="">Default addressing</option>
                      @for (o of TurnAddressingOptions; track o.Value) {
                        <option [value]="o.Value" [title]="o.Hint" [selected]="o.Value === AddTurnAddressing">{{ o.Label }}</option>
                      }
                    </select>
                  </div>
                }
              }
              @if (addError) {
                <div class="mj-lk-agents__error">{{ addError }}</div>
              }
            </div>
          }
          <div class="mj-lk-agents__pills">
            <button type="button" class="mj-lk-agents__toggle" (click)="showAgentsPanel = !showAgentsPanel">
              <i class="fa-solid fa-robot"></i> Agents ({{ agentsInRoom.length }})
            </button>
            @if (EnableInvite) {
              <button type="button" class="mj-lk-agents__toggle" title="Copy a link to invite someone to this room"
                (click)="CopyInvite()">
                <i class="fa-solid" [class.fa-link]="!inviteCopied" [class.fa-check]="inviteCopied"></i>
                {{ inviteCopied ? 'Link copied' : 'Copy link' }}
              </button>
              <button type="button" class="mj-lk-agents__toggle" title="Invite people from this workspace"
                (click)="InvitePeopleRequested.emit(resolvedRoomName)">
                <i class="fa-solid fa-user-plus"></i> Invite people
              </button>
            }
          </div>
        </div>
      }

      @if (EnableTurnTaking && resolvedRoomName) {
        <div class="mj-lk-turn">
          @if (ShowTurnPanel) {
            <div class="mj-lk-turn__panel">
              <div class="mj-lk-agents__head mj-lk-turn__head">
                <span>Turn-taking</span>
                <button type="button" class="mj-lk-recording__close" title="Close" (click)="ToggleTurnPanel()">
                  <i class="fa-solid fa-xmark"></i>
                </button>
              </div>
              <mj-livekit-turn-state [State]="TurnState"></mj-livekit-turn-state>
              @if (TurnError) {
                <div class="mj-lk-agents__error">{{ TurnError }}</div>
              }
            </div>
          }
          <button type="button" class="mj-lk-agents__toggle" [class.mj-lk-turn__pill--active]="ShowTurnPanel"
            title="Who has the floor, hand-offs, backchannels and the agent turn cap" (click)="ToggleTurnPanel()">
            <i class="fa-solid fa-people-arrows"></i> {{ TurnPillLabel }}
          </button>
        </div>
      }
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        height: 100%;
      }
      .mj-lk-status {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        height: 100%;
        min-height: 220px;
        color: var(--mj-text-secondary, #475569);
        background: var(--mj-bg-surface-card, #f1f5f9);
        border-radius: 12px;
      }
      .mj-lk-status i {
        font-size: 1.6rem;
        color: var(--mj-brand-primary, #0076b6);
      }
      .mj-lk-status--error i {
        color: var(--mj-status-error, #ef4444);
      }
      .mj-lk-retry {
        padding: 7px 16px;
        border: none;
        border-radius: 8px;
        cursor: pointer;
        color: var(--mj-text-inverse, #fff);
        background: var(--mj-brand-primary, #0076b6);
      }
      .mj-lk-room-wrap {
        position: relative;
        width: 100%;
        height: 100%;
      }
      /* Over the room, under its header, clear of the agents panel at the bottom left: what the agent sees, what went
         wrong with the user's devices, then one notice per agent whose avatar can't be shown. */
      .mj-lk-notices {
        position: absolute;
        top: 64px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 41;
        width: min(480px, calc(100% - 32px));
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2);
      }
      .mj-lk-notice {
        margin: 0;
      }
      .mj-lk-agents {
        position: absolute;
        left: 16px;
        bottom: 84px;
        z-index: 40;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
      }
      .mj-lk-agents__pills {
        display: flex;
        gap: 8px;
      }
      .mj-lk-agents__toggle {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 7px 12px;
        border: 1px solid var(--mj-border-default);
        border-radius: 999px;
        cursor: pointer;
        font-size: 0.8125rem;
        color: var(--mj-text-primary);
        background: var(--mj-bg-surface-elevated, var(--mj-bg-surface));
        box-shadow: var(--mj-shadow-sm, 0 2px 8px rgba(0, 0, 0, 0.18));
      }
      .mj-lk-agents__panel {
        width: 260px;
        padding: 10px;
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        background: var(--mj-bg-surface-elevated, var(--mj-bg-surface));
        box-shadow: var(--mj-shadow-md, 0 6px 20px rgba(0, 0, 0, 0.25));
      }
      .mj-lk-agents__head {
        font-size: 0.6875rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--mj-text-muted);
        margin-bottom: 6px;
      }
      .mj-lk-agents__row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 0;
      }
      .mj-lk-agents__name {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 0.8125rem;
        color: var(--mj-text-primary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-lk-agents__name i {
        color: var(--mj-brand-primary);
      }
      .mj-lk-agents__remove {
        flex: none;
        width: 26px;
        height: 26px;
        border: none;
        border-radius: 6px;
        cursor: pointer;
        color: var(--mj-text-muted);
        background: transparent;
      }
      .mj-lk-agents__remove:hover:not(:disabled) {
        color: var(--mj-status-error);
        background: var(--mj-bg-surface-hover);
      }
      .mj-lk-agents__add {
        display: flex;
        gap: 6px;
        margin-top: 8px;
        padding-top: 8px;
        border-top: 1px solid var(--mj-border-subtle, var(--mj-border-default));
      }
      .mj-lk-agents__select {
        flex: 1;
        min-width: 0;
        font-size: 0.8125rem;
      }
      .mj-lk-agents__overrides {
        display: flex;
        gap: 6px;
        margin-top: 6px;
      }
      .mj-lk-agents__select--sm {
        font-size: 0.75rem;
      }
      .mj-lk-agents__addbtn {
        flex: none;
        width: 32px;
        border: none;
        border-radius: 6px;
        cursor: pointer;
        color: var(--mj-text-inverse);
        background: var(--mj-brand-primary);
      }
      .mj-lk-agents__addbtn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .mj-lk-agents__error {
        margin-top: 6px;
        font-size: 0.75rem;
        color: var(--mj-status-error-text, var(--mj-status-error));
      }
      .mj-lk-agents__turn {
        flex: none;
        color: var(--mj-text-muted);
      }
      .mj-lk-agents__turn--floor {
        color: var(--mj-brand-primary);
      }
      .mj-lk-turn {
        position: absolute;
        right: 16px;
        bottom: 84px;
        z-index: 40;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
      }
      .mj-lk-turn__panel {
        width: 300px;
        max-height: 60vh;
        overflow-y: auto;
        padding: 10px;
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        background: var(--mj-bg-surface-elevated, var(--mj-bg-surface));
        box-shadow: var(--mj-shadow-md, 0 6px 20px rgba(0, 0, 0, 0.25));
      }
      .mj-lk-turn__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .mj-lk-turn__pill--active {
        border-color: var(--mj-brand-primary);
      }
      .mj-lk-recording {
        margin-bottom: 12px;
        padding: 12px;
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        background: var(--mj-bg-surface-card, var(--mj-bg-surface));
      }
      .mj-lk-recording__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;
      }
      .mj-lk-recording__title {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-lk-recording__title i {
        color: var(--mj-brand-primary);
      }
      .mj-lk-recording__close {
        width: 28px;
        height: 28px;
        border: none;
        border-radius: 6px;
        cursor: pointer;
        color: var(--mj-text-muted);
        background: transparent;
      }
      .mj-lk-recording__close:hover {
        color: var(--mj-text-primary);
        background: var(--mj-bg-surface-hover);
      }
    `,
  ],
})
export class MJLiveKitRoomComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  // ── MJ connection inputs ───────────────────────────────────────────────────────
  /**
   * Whether to start an agent in the room (`'agent'`), just join an existing room (`'join'`), or open the preview room
   * (`'preview'`: no token, no agent session, no recording). Read when the room is created.
   */
  @Input() public Mode: MJLiveKitConnectionMode = 'agent';
  /** The agent to voice (agent mode) — the Realtime Co-Agent / voice front-end. */
  @Input() public AgentID: string | null = null;
  /** The agent's display name (bot name + addressing). */
  @Input() public AgentName: string | null = null;
  /**
   * The TARGET agent the co-agent voices — the one being "called". The Realtime Co-Agent delegates to
   * it via `invoke-target-agent`; without it the agent has nobody to speak for and stays idle.
   */
  @Input() public TargetAgentID: string | null = null;
  /** The room name. Required for `'join'` mode; optional for `'agent'` (server generates one). */
  @Input() public RoomName: string | null = null;
  /** The display name the local user joins as. Defaults to the authenticated user server-side. */
  @Input() public DisplayName: string | null = null;
  /** Turn-taking mode for the agent. */
  @Input() public TurnMode: TurnModeChoice | null = null;
  /**
   * How the agent decides it was addressed: `Auto` (the default: the model's own judgement when it can give it,
   * name matching otherwise), `ModelSide`, or `Regex`. Applies to the INITIAL agent; agents added in-room pick their own.
   */
  @Input() public TurnAddressing: TurnAddressingChoice | null = null;
  /** Show the turn-taking panel (floor holder, hand-offs, backchannels, loop cap) and per-agent mode pickers. */
  @Input() public EnableTurnTaking = true;
  /** How often the turn-taking panel refreshes, in ms (clamped to a sensible minimum). */
  @Input() public TurnPollIntervalMs = TURN_POLL_DEFAULT_INTERVAL_MS;
  /** Resolve the connection automatically on init. */
  @Input() public AutoStart = true;

  // ── In-room agent management (agent mode) ─────────────────────────────────────────
  /** Show the in-room "Agents" panel to add/remove agents (agent mode only). */
  @Input() public EnableAgentManagement = true;
  /** Show the "Invite" pill that copies a join link to this room. */
  @Input() public EnableInvite = true;
  /**
   * Offer "End meeting for everyone" in the control bar's Zoom-style leave menu. When on (default) and a
   * room is resolved, ending tears down every agent in the room server-side (by name — so it works even
   * when this client only *joined*). Set `false` for contexts where only the local user should ever leave.
   */
  @Input() public EnableEndForAll = true;
  /**
   * The scheduled meeting this room belongs to, when there is one. "End meeting for everyone" then ends the meeting
   * (`EndMeeting`: status `Ended`, agents stopped, Interaction closed), not only the LiveKit room. The server lets only
   * the meeting's host or a co-host end it.
   */
  @Input() public MeetingID: string | null = null;
  /** Target agents the user can ADD in-room (id + name). The host (e.g. the Explorer resource) supplies these. */
  @Input() public AvailableAgents: { ID: string; Name: string }[] = [];

  /** Per-session Realtime MODEL override for the INITIAL agent (from the host's pre-join picker). */
  @Input() public RealtimeModelID: string | null = null;
  /** Per-session VOICE override for the INITIAL agent (from the host's pre-join picker). */
  @Input() public RealtimeVoice: string | null = null;
  /**
   * Start the initial agent able to bring a person, a phone number or another agent into this same room (a "transfer to a human"
   * that the visitor never leaves the room for). Honoured only when the server has handoff configured; otherwise ignored.
   */
  @Input() public EnableHandoff = false;
  /**
   * Whether the dev model/voice pickers are shown in the in-room "Add an agent" control. The HOST
   * computes this (the `Realtime: Advanced Session Controls` authorization) and passes it down — this
   * generic component never evaluates authorizations itself.
   */
  @Input() public CanPickModelVoice = false;
  /** Active Realtime models + their voices, supplied by the host (for the add-agent dropdowns). */
  @Input() public AvailableModels: RealtimeModelVoices[] = [];

  /** True briefly after the invite link is copied (drives the "Link copied" pill state). */
  public InviteCopied = false;

  /** @deprecated Use {@link InviteCopied}. */
  public get inviteCopied() {
    return this.InviteCopied;
  }
  /** @deprecated Use {@link InviteCopied}. */
  public set inviteCopied(value) {
    this.InviteCopied = value;
  }

  /** Whether the floating agents panel is open. */
  public ShowAgentsPanel = false;

  /** @deprecated Use {@link ShowAgentsPanel}. */
  public get showAgentsPanel() {
    return this.ShowAgentsPanel;
  }
  /** @deprecated Use {@link ShowAgentsPanel}. */
  public set showAgentsPanel(value) {
    this.ShowAgentsPanel = value;
  }
  /** The agent bots currently bridged into the room (the first is the one started on join). */
  public AgentsInRoom: AgentInRoom[] = [];

  /** @deprecated Use {@link AgentsInRoom}. */
  public get agentsInRoom(): AgentInRoom[] {
    return this.AgentsInRoom;
  }
  /** @deprecated Use {@link AgentsInRoom}. */
  public set agentsInRoom(value: AgentInRoom[]) {
    this.AgentsInRoom = value;
  }
  /** The target id chosen in the "Add an agent" picker. */
  public AddTargetId: string | null = null;

  /** @deprecated Use {@link AddTargetId}. */
  public get addTargetId(): string | null {
    return this.AddTargetId;
  }
  /** @deprecated Use {@link AddTargetId}. */
  public set addTargetId(value: string | null) {
    this.AddTargetId = value;
  }
  /** The MODEL override chosen in the "Add an agent" picker (dev-only; null = co-agent/target default). */
  public AddModelId: string | null = null;

  /** @deprecated Use {@link AddModelId}. */
  public get addModelId(): string | null {
    return this.AddModelId;
  }
  /** @deprecated Use {@link AddModelId}. */
  public set addModelId(value: string | null) {
    this.AddModelId = value;
  }
  /** The VOICE override chosen in the "Add an agent" picker (dev-only; null = co-agent/target default). */
  public AddVoice: string | null = null;

  /** @deprecated Use {@link AddVoice}. */
  public get addVoice(): string | null {
    return this.AddVoice;
  }
  /** @deprecated Use {@link AddVoice}. */
  public set addVoice(value: string | null) {
    this.AddVoice = value;
  }
  /**
   * The voice option picked in the "Add an agent" picker (one of {@link AddVoices}), or null. Kept beside
   * {@link AddVoice} because two personas can share a voice id: the option, not the id, says which one shows picked.
   */
  public AddVoiceOption: RealtimeVoiceOption | null = null;
  /** Exposed for template use — platform-safe UUID equality (SQL upper vs PG lower). */
  public UUIDsEqual = UUIDsEqual;
  /** True while an Add request is in flight. */
  public AddingAgent = false;

  /** @deprecated Use {@link AddingAgent}. */
  public get addingAgent() {
    return this.AddingAgent;
  }
  /** @deprecated Use {@link AddingAgent}. */
  public set addingAgent(value) {
    this.AddingAgent = value;
  }
  /** Last add error, shown under the picker. */
  public AddError: string | null = null;

  /** @deprecated Use {@link AddError}. */
  public get addError(): string | null {
    return this.AddError;
  }
  /** @deprecated Use {@link AddError}. */
  public set addError(value: string | null) {
    this.AddError = value;
  }
  /** True while an "End meeting" (stop all agents + leave) is in flight. */
  public EndingMeeting = false;

  /** @deprecated Use {@link EndingMeeting}. */
  public get endingMeeting() {
    return this.EndingMeeting;
  }
  /** @deprecated Use {@link EndingMeeting}. */
  public set endingMeeting(value) {
    this.EndingMeeting = value;
  }

  // ── Turn-taking ────────────────────────────────────────────────────────────────────
  /** The turn-mode choices for the add-agent picker. */
  public readonly TurnModeOptions = TURN_MODE_OPTIONS;
  /** The addressing choices for the add-agent picker. */
  public readonly TurnAddressingOptions = TURN_ADDRESSING_OPTIONS;
  /** The turn mode chosen in the "Add an agent" picker (null = the room's default). */
  public AddTurnMode: TurnModeChoice | null = null;
  /** The addressing mode chosen in the "Add an agent" picker (null = Auto). */
  public AddTurnAddressing: TurnAddressingChoice | null = null;
  /** Whether the turn-taking panel is open. */
  public ShowTurnPanel = false;
  /** The room's latest turn-taking state (`null` until the first poll of a room with agents answers). */
  public TurnState: LiveKitRoomTurnState | null = null;
  /** The latest turn-taking poll error, shown in the panel. */
  public TurnError: string | null = null;
  /** The label on the turn-taking pill; names the floor holder when there is one. */
  public TurnPillLabel = 'Turns';
  /** Each seated agent's turn-taking badge, keyed by lowercase bridge-session id. */
  public RosterBadges = new Map<string, RosterTurnBadge>();

  private readonly destroyRef = inject(DestroyRef);
  private turnPoller: TurnStatePoller | null = null;

  /** The inner Generic room — used to trigger the local disconnect when ending/leaving the meeting. */
  @ViewChild(LiveKitRoomComponent) private roomComponent?: LiveKitRoomComponent;

  /** Available agents not already in the room (by target id) — the "Add" picker options. */
  public get AvailableToAdd(): { ID: string; Name: string }[] {
    const present = new Set(this.AgentsInRoom.map((a) => (a.TargetAgentID ?? '').toLowerCase()));
    return this.AvailableAgents.filter((a) => !present.has(a.ID.toLowerCase()));
  }

  /** @deprecated Use {@link AvailableToAdd}. */
  public get availableToAdd(): { ID: string; Name: string }[] {
    return this.AvailableToAdd;
  }

  /** Voices for the model chosen in the add-agent picker (empty when no model picked or it has none). */
  public get AddVoices(): RealtimeVoiceOption[] {
    const model = this.AvailableModels.find((m) => UUIDsEqual(m.ModelID, this.AddModelId));
    return model?.Voices ?? [];
  }

  /** @deprecated Use {@link AddVoices}. */
  public get addVoices(): RealtimeVoiceOption[] {
    return this.AddVoices;
  }

  /** Records the add-agent MODEL choice; clears the voice so it can't outlive a model switch. */
  public OnAddModelChange(event: Event): void {
    this.AddModelId = (event.target as HTMLSelectElement).value || null;
    this.AddVoice = null;
    this.AddVoiceOption = null;
  }

  /** @deprecated Use {@link OnAddModelChange}. */
  public onAddModelChange(event: Event): void {
    return this.OnAddModelChange(event);
  }

  /**
   * Records the add-agent VOICE choice: the picked option, found by its position (two personas can share a voice id,
   * so the value can't tell them apart; option 0 is "Default voice"), and its voice id.
   */
  public OnAddVoiceChange(event: Event): void {
    this.AddVoiceOption = this.AddVoices[(event.target as HTMLSelectElement).selectedIndex - 1] ?? null;
    this.AddVoice = this.AddVoiceOption?.ID ?? null;
  }

  /** @deprecated Use {@link OnAddVoiceChange}. */
  public onAddVoiceChange(event: Event): void {
    return this.OnAddVoiceChange(event);
  }

  // ── Forwarded UI gates (see LiveKitRoomComponent) ────────────────────────────────
  /** @see LiveKitRoomComponent.Layout */
  @Input() public Layout: LiveKitRoomLayout = 'grid';
  /** @see LiveKitRoomComponent.Title */
  @Input() public Title: string | null = null;
  /** @see LiveKitRoomComponent.ShowHeader */
  @Input() public ShowHeader = true;
  /** @see LiveKitRoomComponent.ShowControlBar */
  @Input() public ShowControlBar = true;
  /** @see LiveKitRoomComponent.ShowChat */
  @Input() public ShowChat = true;
  /** @see LiveKitRoomComponent.ShowParticipantsPanel */
  @Input() public ShowParticipantsPanel = true;
  /** @see LiveKitRoomComponent.EnableMicrophoneControl */
  @Input() public EnableMicrophoneControl = true;
  /** @see LiveKitRoomComponent.EnableCameraControl */
  @Input() public EnableCameraControl = true;
  /** @see LiveKitRoomComponent.EnableScreenShareControl */
  @Input() public EnableScreenShareControl = true;
  /** @see LiveKitRoomComponent.EnableDeviceSettings */
  @Input() public EnableDeviceSettings = true;
  /** @see LiveKitRoomComponent.EnableLeaveControl */
  @Input() public EnableLeaveControl = true;
  /** @see LiveKitRoomComponent.StartWithMicrophone */
  @Input() public StartWithMicrophone = true;
  /** @see LiveKitRoomComponent.StartWithCamera */
  @Input() public StartWithCamera = false;
  /** @see LiveKitRoomComponent.PreferredMicrophoneDeviceId */
  @Input() public PreferredMicrophoneDeviceId: string | null = null;
  /** @see LiveKitRoomComponent.PreferredCameraDeviceId */
  @Input() public PreferredCameraDeviceId: string | null = null;
  /** @see LiveKitRoomComponent.PreferredSpeakerDeviceId */
  @Input() public PreferredSpeakerDeviceId: string | null = null;
  /** @see LiveKitRoomComponent.InitialBackgroundEffect */
  @Input() public InitialBackgroundEffect: LiveKitBackgroundEffect | null = null;
  /** @see LiveKitRoomComponent.EnableGalleryToolbar */
  @Input() public EnableGalleryToolbar = true;
  /** @see LiveKitRoomComponent.GalleryPageSize */
  @Input() public GalleryPageSize: GalleryPageSize = DEFAULT_GALLERY_PAGE_SIZE;
  /** @see LiveKitRoomComponent.IsHost */
  @Input() public IsHost = false;
  /** @see LiveKitRoomComponent.AgentAvatarUrl */
  @Input() public AgentAvatarUrl: string | null = null;
  /** @see LiveKitRoomComponent.EnablePinning */
  @Input() public EnablePinning = true;
  /** @see LiveKitRoomComponent.EnableLayoutSwitcher */
  @Input() public EnableLayoutSwitcher = true;
  /** @see LiveKitRoomComponent.EnableNoiseFilter */
  @Input() public EnableNoiseFilter = true;
  /** @see LiveKitRoomComponent.EnableBackgroundEffects */
  @Input() public EnableBackgroundEffects = true;
  /** @see LiveKitRoomComponent.ShowE2EEBanner */
  @Input() public ShowE2EEBanner = true;
  /** @see LiveKitRoomComponent.ShowDiagnostics */
  @Input() public ShowDiagnostics = true;
  /** @see LiveKitRoomComponent.EnableShortcuts */
  @Input() public EnableShortcuts = true;
  /** @see LiveKitRoomComponent.ShowAgentState */
  @Input() public ShowAgentState = false;
  /** @see LiveKitRoomComponent.ShowWhiteboard */
  @Input() public ShowWhiteboard = false;
  /** @see LiveKitRoomComponent.ShowPreJoin */
  @Input() public ShowPreJoin = false;
  /** @see LiveKitRoomComponent.EnableAgentVisionControl */
  @Input() public EnableAgentVisionControl = true;
  /**
   * The host's own words for why the room shows an agent without its avatar, per reason (for example its product's name
   * for "this app"), shown as written; `{Agent}` stands for the agent's name. `unknown` words a reason the room doesn't
   * know, such as a newer bot's. A reason it leaves out keeps the stock line, which names the agent.
   */
  @Input() public AvatarNoticeLabels: AvatarNoticeOverrides | null = null;
  /** Enable the server-authorized recording control (composite egress). */
  @Input() public EnableRecording = false;
  /** @see LiveKitRoomComponent.E2EEPassphrase */
  @Input() public E2EEPassphrase: string | null = null;
  /** @see LiveKitRoomComponent.E2EEWorker */
  @Input() public E2EEWorker: Worker | null = null;
  /** Advanced livekit-client room options merged into the constructed Room (overrides speech defaults). */
  @Input() public RoomOptions?: RoomOptions;

  // ── Outputs ────────────────────────────────────────────────────────────────────
  /** Emitted once the agent room session is started (agent mode). */
  @Output() public SessionStarted = new EventEmitter<MJLiveKitSessionStartedEvent>();
  /**
   * Emitted (with the room name) when the user clicks "Invite people". The host (e.g. the Explorer
   * resource) opens an MJ user-picker and calls the invite mutation — kept out of this generic
   * component, which knows nothing about MJ users.
   */
  @Output() public InvitePeopleRequested = new EventEmitter<string>();
  /** Emitted when the room connects. */
  @Output() public Connected = new EventEmitter<LiveKitRoomState>();

  @Output() public StateChanged = new EventEmitter<LiveKitRoomState>();
  /** Emitted when the room disconnects. */
  @Output() public Disconnected = new EventEmitter<LiveKitDisconnectedEvent>();
  /** Emitted when a participant joins. */
  @Output() public ParticipantJoined = new EventEmitter<LiveKitParticipantJoinedEvent>();
  /** Emitted when a participant leaves. */
  @Output() public ParticipantLeft = new EventEmitter<LiveKitParticipantLeftEvent>();
  /** Emitted for inbound data-channel messages. */
  @Output() public DataReceived = new EventEmitter<LiveKitDataMessage>();
  /** Emitted on room errors (and on token/session-resolution failures). */
  @Output() public ErrorOccurred = new EventEmitter<LiveKitRoomError>();

  // ── View state ─────────────────────────────────────────────────────────────────
  /** Whether the binding is resolving the token/session. */
  public Loading = false;

  /** @deprecated Use {@link Loading}. */
  public get loading() {
    return this.Loading;
  }
  /** @deprecated Use {@link Loading}. */
  public set loading(value) {
    this.Loading = value;
  }
  /** The token/session-resolution error, if any. */
  public errorMessage: string | null = null;
  /** The resolved LiveKit server URL. */
  public ServerUrl: string | null = null;

  /** @deprecated Use {@link ServerUrl}. */
  public get serverUrl(): string | null {
    return this.ServerUrl;
  }
  /** @deprecated Use {@link ServerUrl}. */
  public set serverUrl(value: string | null) {
    this.ServerUrl = value;
  }
  /** The resolved access token. */
  public Token: string | null = null;

  /** @deprecated Use {@link Token}. */
  public get token(): string | null {
    return this.Token;
  }
  /** @deprecated Use {@link Token}. */
  public set token(value: string | null) {
    this.Token = value;
  }
  /** The display name passed to the room. */
  public ResolvedDisplayName: string | null = null;

  /** @deprecated Use {@link ResolvedDisplayName}. */
  public get resolvedDisplayName(): string | null {
    return this.ResolvedDisplayName;
  }
  /** @deprecated Use {@link ResolvedDisplayName}. */
  public set resolvedDisplayName(value: string | null) {
    this.ResolvedDisplayName = value;
  }
  /** The resolved room name (for recording and agent-vision calls). */
  public ResolvedRoomName: string | null = null;

  /**
   * Why the server could not record the user's last choice of what the agent sees, shown over the room until they
   * dismiss it or choose again; `null` when there is nothing to say.
   */
  public AgentVisionNotice: string | null = null;

  /**
   * What went wrong with the user's microphone, camera, speaker or share while the room was connected, such as a share
   * the browser refused, shown over the room until they dismiss it, ask for another change to their devices, or leave;
   * `null` when there is nothing to say. A share picker the user closed is no error, so it says nothing.
   */
  public DeviceNotice: string | null = null;

  /** Which agents' notices show that the meeting can't show their avatar: once per agent per join. */
  private readonly avatarNotices = new AgentAvatarNotices(() => this.cdr.markForCheck());

  /**
   * The notices over the room that an agent's avatar can't be shown, oldest first: one per agent per join, for everyone
   * in the room, from the agent's bot. Each hides itself after a while or when dismissed.
   */
  public get AvatarNotices(): readonly AgentAvatarNotice[] {
    return this.avatarNotices.Visible;
  }

  /** A notice's line, naming the agent, in the host's words when it gave some ({@link AvatarNoticeLabels}). */
  public AvatarNoticeLine(notice: AgentAvatarNotice): string {
    return AvatarNoticeText(notice.Reason ?? null, this.AvatarNoticeLabels, notice.AgentName, { NameAgent: true });
  }

  /** @deprecated Use {@link ResolvedRoomName}. */
  public get resolvedRoomName(): string | null {
    return this.ResolvedRoomName;
  }
  /** @deprecated Use {@link ResolvedRoomName}. */
  public set resolvedRoomName(value: string | null) {
    this.ResolvedRoomName = value;
  }
  /** Whether a recording is currently in progress. */
  public IsRecording = false;

  /** @deprecated Use {@link IsRecording}. */
  public get isRecording() {
    return this.IsRecording;
  }
  /** @deprecated Use {@link IsRecording}. */
  public set isRecording(value) {
    this.IsRecording = value;
  }
  /** The active egress id, when recording. */
  private currentEgressId: string | null = null;

  /**
   * The `MJ: Files` id of this room's meeting recording, when one exists — set when a recording is STOPPED
   * (the server registers the egress MP4 and returns its file id) or resolved for an already-recorded room
   * on join. Drives the {@link MJStorageMediaPlayerComponent} playback panel.
   */
  public RecordingFileId: string | null = null;

  /** @deprecated Use {@link RecordingFileId}. */
  public get recordingFileId(): string | null {
    return this.RecordingFileId;
  }
  /** @deprecated Use {@link RecordingFileId}. */
  public set recordingFileId(value: string | null) {
    this.RecordingFileId = value;
  }
  /** Whether the recording playback panel is shown (dismissable). */
  public ShowRecordingPanel = true;

  /** @deprecated Use {@link ShowRecordingPanel}. */
  public get showRecordingPanel() {
    return this.ShowRecordingPanel;
  }
  /** @deprecated Use {@link ShowRecordingPanel}. */
  public set showRecordingPanel(value) {
    this.ShowRecordingPanel = value;
  }

  /** Where the user moved participants' tiles, as saved for them; given to the room, and saved again as they change. */
  public TileMoves: readonly MediaPlacementMove[] = [];
  /** Where the user put picture-in-picture boxes, by participant identity, as saved for them. */
  public PipRects: ReadonlyMap<string, MediaPipRect> = new Map();
  /** Whether the user hid their self-view, as saved for them; given to the room, and saved again as they change it. */
  public SelfViewHidden = false;

  /** The user's meeting layout, saved per user under the room's keys in the provider's settings. */
  private readonly meetingLayoutPrefs = new MediaLayoutPrefs(() => this.userInfoEngine(), {
    Moves: LIVEKIT_PLACEMENT_PREF_KEY,
    PipRects: LIVEKIT_PIP_PREF_KEY,
    SelfViewHidden: LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY,
  });
  /** The preview room's layout, saved the same way under its own keys. */
  private readonly previewLayoutPrefs = new MediaLayoutPrefs(() => this.userInfoEngine(), {
    Moves: LIVEKIT_PREVIEW_PLACEMENT_PREF_KEY,
    PipRects: LIVEKIT_PREVIEW_PIP_PREF_KEY,
    SelfViewHidden: LIVEKIT_PREVIEW_SELF_VIEW_HIDDEN_PREF_KEY,
  });

  /** Where this room's layout is saved: the preview room's own keys in preview mode, the meeting room's otherwise. */
  private get layoutPrefs(): MediaLayoutPrefs {
    return this.Mode === 'preview' ? this.previewLayoutPrefs : this.meetingLayoutPrefs;
  }

  /** The user moved a tile or reset the layout: keep the room's moves and save them. */
  public OnTileMovesChange(moves: readonly MediaPlacementMove[]): void {
    this.TileMoves = moves;
    this.layoutPrefs.SaveMoves(moves);
  }

  /** The user moved or resized a box, or reset the layout: keep the boxes and save them. */
  public OnPipRectsChange(rects: ReadonlyMap<string, MediaPipRect>): void {
    this.PipRects = rects;
    this.layoutPrefs.SavePipRects(rects);
  }

  /**
   * The user hid their self-view, showed it again, or reset the layout: keep it and save it. When saving fails, it still
   * holds for this session.
   */
  public OnSelfViewHiddenChange(hidden: boolean): void {
    this.SelfViewHidden = hidden;
    this.layoutPrefs.SaveSelfViewHidden(hidden);
  }

  /**
   * The user chose whether agents may see their camera and screen. The preview room records it at once. In a meeting,
   * MJAPI records it, since a participant's token can't change its own attributes, and the room shows the change when
   * LiveKit reports it; when MJAPI can't, a notice says why.
   */
  public OnAgentVisionChange(on: boolean): void {
    const controller = this.roomComponent?.Controller;
    if (controller instanceof LiveKitPreviewRoomController) {
      controller.SetAgentVision(on);
      return;
    }
    void this.recordAgentVision(on);
  }

  /** Asks MJAPI to record the user's choice for this room; when it can't, shows why and emits the error. */
  private async recordAgentVision(on: boolean): Promise<void> {
    if (!this.ResolvedRoomName) {
      return;
    }
    this.AgentVisionNotice = null;
    const client = new GraphQLLiveKitClient(this.graphQLProvider);
    const result = await client.SetAgentVision(this.ResolvedRoomName, on);
    if (!result.Success) {
      const words = AgentVisionText(this.roomComponent?.AgentCount ?? 1);
      this.AgentVisionNotice = `${words.ChangeFailed}: ${result.ErrorMessage ?? 'unknown error'}`;
      this.ErrorOccurred.emit({ Kind: 'agent-vision', Message: this.AgentVisionNotice });
    }
    this.cdr.markForCheck();
  }

  private get graphQLProvider(): GraphQLDataProvider {
    return this.ProviderToUse instanceof GraphQLDataProvider ? this.ProviderToUse : GraphQLDataProvider.Instance;
  }

  /** The room's state changed: a notice shows for each agent whose bot newly says the meeting can't show its avatar. */
  public OnRoomStateChanged(state: LiveKitRoomState): void {
    this.avatarNotices.Update(state);
    this.StateChanged.emit(state);
  }

  /** The room disconnected: its notices go, and joining again shows each agent's once more. */
  public OnRoomDisconnected(event: LiveKitDisconnectedEvent): void {
    this.avatarNotices.Reset();
    this.DeviceNotice = null;
    this.Disconnected.emit(event);
  }

  /**
   * The room reported an error: the host hears it ({@link ErrorOccurred}), and a device error while the room is
   * connected shows over the room ({@link DeviceNotice}), the latest in place of any earlier one. Until the room
   * connects, it shows its own connection overlay, which says why a join failed.
   */
  public OnRoomError(error: LiveKitRoomError): void {
    const line = this.roomComponent?.IsConnected ? DeviceErrorNoticeText(error) : null;
    if (line) {
      this.DeviceNotice = line;
      this.cdr.markForCheck();
    }
    this.ErrorOccurred.emit(error);
  }

  /**
   * The user asked for a change to their devices (turned the microphone, camera or share on or off, or switched a
   * device): the device notice goes, since it was about an earlier request. Should this one fail too, its own shows.
   */
  public OnDeviceChangeRequested(): void {
    if (this.DeviceNotice) {
      this.DeviceNotice = null;
      this.cdr.markForCheck();
    }
  }

  /** The user dismissed an agent's avatar notice: it does not show again in this join. */
  public OnAvatarNoticeDismissed(identity: string): void {
    this.avatarNotices.Dismiss(identity);
  }

  /**
   * The settings engine for this component's provider. A host that never ran startup (lazy startup) can hand back an
   * engine that has not loaded the user's settings; the loaded global one is used then.
   */
  private userInfoEngine(): UserInfoEngine {
    const provider = this.ProviderToUse;
    const engine = provider ? (UserInfoEngine.GetProviderInstance<UserInfoEngine>(provider, UserInfoEngine) as UserInfoEngine) : UserInfoEngine.Instance;
    return engine.Loaded ? engine : UserInfoEngine.Instance;
  }

  public ngOnInit(): void {
    this.TileMoves = this.layoutPrefs.LoadMoves();
    this.PipRects = this.layoutPrefs.LoadPipRects();
    this.SelfViewHidden = this.layoutPrefs.LoadSelfViewHidden();
    this.destroyRef.onDestroy(() => this.turnPoller?.Dispose());
    this.destroyRef.onDestroy(() => this.avatarNotices.Dispose());
    if (this.AutoStart) {
      void this.Start();
    }
    // If this room already has a registered recording (e.g. joining/reviewing a past room), surface it.
    if (this.RoomName) {
      void this.loadExistingRecording(this.RoomName);
    }
  }

  /**
   * Max time to wait for the connection to start before surfacing a retryable error, so a hung or very
   * slow server (e.g. an agent bot that can't reach the LiveKit media path) doesn't spin forever. Set
   * `0` to disable the client-side timeout.
   */
  @Input() public ConnectTimeoutMs = 25000;

  /** Resolves the connection (mints a token and, in agent mode, starts the agent session). A new join, too. */
  public async Start(): Promise<void> {
    this.Loading = true;
    this.errorMessage = null;
    this.avatarNotices.Reset();
    this.DeviceNotice = null;
    this.cdr.markForCheck();
    try {
      if (this.Mode === 'preview') {
        this.openPreview();
        return;
      }
      const client = new GraphQLLiveKitClient(this.graphQLProvider);
      this.ResolvedDisplayName = this.DisplayName;
      const connect = this.Mode === 'agent' ? this.startAgentSession(client) : this.joinRoom(client);
      await this.withTimeout(connect, this.ConnectTimeoutMs);
    } catch (err) {
      this.fail(err instanceof Error ? err.message : String(err));
    } finally {
      this.Loading = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Races `op` against a timeout: if it hasn't settled within `ms`, rejects with a clear, retryable
   * message (the template's "Try again" button re-runs {@link Start}). A non-positive `ms` disables it.
   */
  private withTimeout<T>(op: Promise<T>, ms: number): Promise<T> {
    if (!ms || ms <= 0) {
      return op;
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              'The connection is taking too long — the agent could not join the room. ' +
                'Check that the LiveKit server is running and reachable, then try again.',
            ),
          ),
        ms,
      );
      op.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /** Starts the agent room session and applies the returned client token. */
  private async startAgentSession(client: GraphQLLiveKitClient): Promise<void> {
    const result = await client.StartAgentRoomSession({
      AgentID: this.AgentID ?? undefined,
      AgentName: this.AgentName ?? undefined,
      TargetAgentID: this.TargetAgentID ?? undefined,
      RealtimeModelID: this.RealtimeModelID ?? undefined,
      RealtimeVoice: this.RealtimeVoice ?? undefined,
      RoomName: this.RoomName ?? undefined,
      TurnMode: this.TurnMode ?? undefined,
      EnableHandoff: this.EnableHandoff || undefined,
      TurnAddressing: this.TurnAddressing ?? undefined,
    });
    if (!result.Success) {
      this.fail(result.ErrorMessage ?? 'Failed to start the agent session.');
      return;
    }
    this.ServerUrl = result.ServerUrl;
    this.Token = result.ClientToken;
    this.ResolvedRoomName = result.RoomName;
    // Surface a prior recording for this resolved room (the server may have generated the room name).
    void this.loadExistingRecording(result.RoomName);
    // Track the agent we just brought in as the first entry in the in-room roster.
    this.AgentsInRoom = [
      { SessionBridgeID: result.SessionBridgeID, TargetAgentID: this.TargetAgentID, Name: this.AgentName ?? 'Agent' },
    ];
    this.SessionStarted.emit({ SessionBridgeID: result.SessionBridgeID, RoomName: result.RoomName });
    this.syncTurnPolling();
  }

  /** Picker selection handler for the in-room "Add an agent" control (native select; no FormsModule dep). */
  public OnAddTargetChange(event: Event): void {
    this.AddTargetId = (event.target as HTMLSelectElement).value || null;
    this.AddError = null;
  }

  /** @deprecated Use {@link OnAddTargetChange}. */
  public onAddTargetChange(event: Event): void {
    return this.OnAddTargetChange(event);
  }

  /**
   * Adds another agent to the SAME room — starts a new bridge (the co-agent voicing the chosen target)
   * and appends it to the roster. The new bot joins the live room alongside the existing participants.
   */
  public async AddAgent(): Promise<void> {
    if (!this.AddTargetId || !this.ResolvedRoomName || this.AddingAgent) {
      return;
    }
    const target = this.AvailableAgents.find((a) => UUIDsEqual(a.ID, this.AddTargetId));
    this.AddingAgent = true;
    this.AddError = null;
    this.cdr.markForCheck();
    try {
      const client = new GraphQLLiveKitClient(this.graphQLProvider);
      const result = await client.StartAgentRoomSession({
        AgentID: this.AgentID ?? undefined,
        AgentName: target?.Name ?? undefined,
        TargetAgentID: this.AddTargetId,
        RealtimeModelID: this.AddModelId ?? undefined,
        RealtimeVoice: this.AddVoice ?? undefined,
        RoomName: this.ResolvedRoomName,
        TurnMode: this.AddTurnMode ?? this.TurnMode ?? undefined,
        TurnAddressing: this.AddTurnAddressing ?? this.TurnAddressing ?? undefined,
      });
      if (!result.Success) {
        this.AddError = result.ErrorMessage ?? 'Failed to add the agent.';
        return;
      }
      this.AgentsInRoom = [
        ...this.AgentsInRoom,
        { SessionBridgeID: result.SessionBridgeID, TargetAgentID: this.AddTargetId, Name: target?.Name ?? 'Agent' },
      ];
      this.AddTargetId = null;
      this.AddModelId = null;
      this.AddVoice = null;
      this.AddVoiceOption = null;
      this.AddTurnMode = null;
      this.AddTurnAddressing = null;
      this.syncTurnPolling();
    } catch (err) {
      this.AddError = err instanceof Error ? err.message : String(err);
    } finally {
      this.AddingAgent = false;
      this.cdr.markForCheck();
    }
  }

  /** Removes an agent from the room — stops its bridge and drops it from the roster. */
  public async RemoveAgent(agent: AgentInRoom): Promise<void> {
    if (agent.Removing) {
      return;
    }
    agent.Removing = true;
    this.cdr.markForCheck();
    try {
      const client = new GraphQLLiveKitClient(this.graphQLProvider);
      const ok = await client.StopAgentRoomSession(agent.SessionBridgeID);
      if (ok) {
        this.AgentsInRoom = this.AgentsInRoom.filter((a) => a.SessionBridgeID !== agent.SessionBridgeID);
        this.syncTurnPolling();
      } else {
        agent.Removing = false;
      }
    } catch {
      agent.Removing = false;
    } finally {
      this.cdr.markForCheck();
    }
  }

  /**
   * **End meeting** (the Zoom/Teams "End for all", reached from the control-bar leave menu): tears down EVERY
   * agent in the room server-side — *by room name*, so it works even when this client only **joined** the room
   * and never tracked the bridge ids locally — then disconnects the local user. Contrast with **Leave** (the
   * other menu item → {@link LiveKitRoomComponent.Leave}), which only disconnects YOU and lets the meeting
   * continue; the server then auto-leaves the agents once the last human is gone, so neither path strands
   * billable agent sessions in an empty room.
   *
   * When the room belongs to a meeting ({@link MeetingID}), ending ends the meeting itself. A failed end is reported
   * through {@link ErrorOccurred}; the local user still leaves, as they asked to.
   */
  public async EndMeeting(): Promise<void> {
    if (this.EndingMeeting) {
      return;
    }
    this.EndingMeeting = true;
    this.cdr.markForCheck();
    try {
      await this.endMeetingOnServer();
      this.AgentsInRoom = [];
      this.syncTurnPolling();
    } catch (error) {
      const message = `Couldn't end the meeting: ${error instanceof Error ? error.message : String(error)}`;
      LogError(`MJLiveKitRoomComponent: ${message} (room ${this.ResolvedRoomName ?? '(none)'}, meeting ${this.MeetingID ?? '(none)'})`);
      this.ErrorOccurred.emit({
        Kind: 'end-meeting',
        Message: message,
        Cause: error instanceof Error || (typeof error === 'object' && error !== null) ? error : String(error),
      });
    } finally {
      await this.roomComponent?.Leave();
      this.EndingMeeting = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Ends the meeting on the server: `EndMeeting` for a scheduled meeting (which also stops its agents), else
   * `EndRoom` for the bare room. When `EndMeeting` refuses, the room's agents are still stopped with `EndRoom`, so they
   * do not keep running in a room everyone is leaving; then it throws with the server's reason.
   */
  private async endMeetingOnServer(): Promise<void> {
    const provider = this.graphQLProvider;
    if (this.MeetingID) {
      const result = await new GraphQLMeetingClient(provider).EndMeeting(this.MeetingID);
      if (result.Success) {
        return;
      }
      await this.endRoomOnServer(provider);
      throw new Error(result.ErrorMessage || 'the server did not say why');
    }
    if (!(await this.endRoomOnServer(provider))) {
      throw new Error('the server could not stop the agents in the room');
    }
  }

  /** Stops every agent in the resolved room (`EndRoom`). `true` when there is no room or the server stopped them. */
  private async endRoomOnServer(provider: GraphQLDataProvider): Promise<boolean> {
    return !this.ResolvedRoomName || (await new GraphQLLiveKitClient(provider).EndRoom(this.ResolvedRoomName));
  }

  /** Enables or disables the local user's microphone (e.g., when placing a contact-center call on hold). */
  public async SetMicrophoneEnabled(enabled: boolean): Promise<void> {
    await this.roomComponent?.Controller?.SetMicrophoneEnabled(enabled);
  }

  /**
   * Builds the shareable invite URL for THIS room: the current page URL with a `room=<roomName>` query
   * param. Opening it lands the invitee on the Live Room in join mode for the same room.
   */
  public get InviteUrl(): string {
    const url = new URL(window.location.href);
    url.searchParams.set('room', this.ResolvedRoomName ?? '');
    return url.toString();
  }

  /** @deprecated Use {@link InviteUrl}. */
  public get inviteUrl(): string {
    return this.InviteUrl;
  }

  /** Copies {@link inviteUrl} to the clipboard and flips the pill to "Link copied" briefly. */
  public async CopyInvite(): Promise<void> {
    if (!this.ResolvedRoomName) {
      return;
    }
    try {
      await navigator.clipboard.writeText(this.InviteUrl);
      this.InviteCopied = true;
      this.cdr.markForCheck();
      setTimeout(() => {
        this.InviteCopied = false;
        this.cdr.markForCheck();
      }, 2000);
    } catch {
      // Clipboard blocked (insecure context / permissions) — leave the pill unchanged.
    }
  }

  /**
   * Opens the preview room: nothing is minted and no agent session starts. You join as the signed-in user unless
   * {@link DisplayName} names someone else.
   */
  private openPreview(): void {
    this.ResolvedDisplayName = this.DisplayName ?? this.ProviderToUse?.CurrentUser?.Name ?? null;
    this.ServerUrl = PREVIEW_SERVER_URL;
    this.Token = PREVIEW_TOKEN;
  }

  /** Joins an existing room by minting a client token. */
  private async joinRoom(client: GraphQLLiveKitClient): Promise<void> {
    if (!this.RoomName) {
      this.fail('RoomName is required when Mode is "join".');
      return;
    }
    const result = await client.MintClientToken({ RoomName: this.RoomName, DisplayName: this.DisplayName ?? undefined });
    if (!result.Success) {
      this.fail(result.ErrorMessage ?? 'Failed to obtain a room token.');
      return;
    }
    this.ServerUrl = result.ServerUrl;
    this.Token = result.Token;
    this.ResolvedRoomName = this.RoomName;
    this.syncTurnPolling();
  }

  /** Records the add-agent turn-mode choice. */
  public OnAddTurnModeChange(event: Event): void {
    this.AddTurnMode = ParseTurnMode((event.target as HTMLSelectElement).value);
  }

  /** Records the add-agent addressing choice. */
  public OnAddTurnAddressingChange(event: Event): void {
    this.AddTurnAddressing = ParseTurnAddressing((event.target as HTMLSelectElement).value);
  }

  /** Opens or closes the turn-taking panel, starting or stopping the live refresh to match. */
  public ToggleTurnPanel(): void {
    this.ShowTurnPanel = !this.ShowTurnPanel;
    this.syncTurnPolling();
    this.cdr.markForCheck();
  }

  /** Starts or stops polling the room's turn-taking state to match what is on screen and who is seated. */
  private syncTurnPolling(): void {
    const room = this.ResolvedRoomName;
    if (!room || !ShouldPollTurnState(this.EnableTurnTaking, room, this.AgentsInRoom.length, this.ShowTurnPanel)) {
      this.turnPoller?.Stop();
      return;
    }
    this.ensureTurnPoller().Start(room);
  }

  private ensureTurnPoller(): TurnStatePoller {
    if (!this.turnPoller) {
      const client = new GraphQLLiveKitClient(this.graphQLProvider);
      this.turnPoller = new TurnStatePoller((room) => client.GetRoomTurnState(room), this.TurnPollIntervalMs);
      this.turnPoller.State$.subscribe((state) => this.onTurnState(state));
      this.turnPoller.Error$.subscribe((error) => {
        this.TurnError = error;
        this.cdr.markForCheck();
      });
    }
    return this.turnPoller;
  }

  private onTurnState(state: LiveKitRoomTurnState | null): void {
    this.TurnState = state;
    this.TurnPillLabel = state && state.Agents.length > 0 ? SummarizeFloor(state).Label : 'Turns';
    this.RosterBadges = this.buildRosterBadges(state);
    this.cdr.markForCheck();
  }

  private buildRosterBadges(state: LiveKitRoomTurnState | null): Map<string, RosterTurnBadge> {
    const badges = new Map<string, RosterTurnBadge>();
    for (const agent of this.AgentsInRoom) {
      const badge = BuildRosterTurnBadge(state, agent.SessionBridgeID);
      if (badge) {
        badges.set(agent.SessionBridgeID.toLowerCase(), badge);
      }
    }
    return badges;
  }

  /** Toggles room recording via the RealtimeBridge GraphQL surface (server-authorized egress). */
  public async OnToggleRecording(): Promise<void> {
    if (!this.ResolvedRoomName) {
      return;
    }
    const client = new GraphQLLiveKitClient(this.graphQLProvider);
    if (!this.IsRecording) {
      const result = await client.StartRecording(this.ResolvedRoomName);
      if (result.Success) {
        this.IsRecording = true;
        this.currentEgressId = result.EgressID;
      } else {
        this.fail(result.ErrorMessage ?? 'Failed to start recording.');
      }
    } else if (this.currentEgressId) {
      const stopped = await client.StopRecording(this.currentEgressId);
      this.IsRecording = false;
      this.currentEgressId = null;
      // The server registers the egress MP4 as an MJ: Files row on stop and returns its id — surface it
      // in the playback panel. Absent when meeting-recording storage isn't configured server-side.
      if (stopped.Success && stopped.RecordingFileID) {
        this.RecordingFileId = stopped.RecordingFileID;
        this.ShowRecordingPanel = true;
      }
    }
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link OnToggleRecording}. */
  public async onToggleRecording(): Promise<void> {
    return this.OnToggleRecording();
  }

  /**
   * Resolves this room's already-registered meeting recording (if any) — the `MJ: Conversations` of
   * `Type='Meeting Room'` keyed by the room name carries the `RecordingFileID`. Best-effort: any failure
   * just leaves the playback panel hidden.
   *
   * @param roomName The LiveKit room name (= the Meeting-Room Conversation's `ExternalID`).
   */
  private async loadExistingRecording(roomName: string): Promise<void> {
    try {
      const escaped = roomName.replace(/'/g, "''");
      const result = await RunView.FromMetadataProvider(this.ProviderToUse).RunView<{ RecordingFileID: string | null }>(
        {
          EntityName: 'MJ: Conversations',
          ExtraFilter: `ExternalID='${escaped}' AND Type='Meeting Room' AND RecordingFileID IS NOT NULL`,
          Fields: ['RecordingFileID'],
          OrderBy: '__mj_CreatedAt DESC',
          MaxRows: 1,
          SkipTotalRowCount: true,
          ResultType: 'simple',
        },
        this.ProviderToUse.CurrentUser,
      );
      const fileId = result.Success ? result.Results[0]?.RecordingFileID ?? null : null;
      if (fileId) {
        this.RecordingFileId = fileId;
        this.cdr.markForCheck();
      }
    } catch {
      // best-effort — no recording panel
    }
  }

  /** Latest room state snapshot from the underlying `<mj-livekit-room>` instance. */
  public get CurrentState(): LiveKitRoomState | null {
    return this.roomComponent?.State ?? null;
  }

  /** Toggles the local microphone on the active room controller (for external overlays/PiP). */
  public ToggleMicrophone(): void {
    this.roomComponent?.OnToggleMicrophone();
  }

  /** Toggles the local camera on the active room controller (for external overlays/PiP). */
  public ToggleCamera(): void {
    this.roomComponent?.OnToggleCamera();
  }

  /** Disconnects from the active LiveKit room cleanly (for external overlays/PiP). */
  public async LeaveRoom(): Promise<void> {
    await this.roomComponent?.Leave();
  }

  /** Records a failure and emits an error event. */
  private fail(message: string): void {
    this.errorMessage = message;
    this.ErrorOccurred.emit({ Kind: 'connect', Message: message });
  }
}

/**
 * The room's controller, by the host's mode: in `'preview'` mode the preview room's, on the camera and microphone that
 * `LOCAL_MEDIA_CONTROLLER_FACTORY` provides; otherwise whatever is provided above the host (LiveKit's by default). The
 * room calls it once, when it is created, after the host's inputs are set.
 */
function roomControllerFactory(): () => ILiveKitRoomController {
  const host = inject(MJLiveKitRoomComponent);
  const localMedia = inject(LOCAL_MEDIA_CONTROLLER_FACTORY);
  const outer = inject(LIVEKIT_ROOM_CONTROLLER_FACTORY, { skipSelf: true });
  return () => (host.Mode === 'preview' ? new LiveKitPreviewRoomController({ LocalMedia: localMedia }) : outer());
}
