import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, Input, OnInit, Output, ViewChild, inject } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EscapeSQLString, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { CompositeKey, LogError, RunView } from '@memberjunction/core';
import {
  GraphQLDataProvider,
  GraphQLFileStorageClient,
  GraphQLLiveKitClient,
  GraphQLMeetingClient,
  LiveKitRoomTurnState,
  type LiveKitRoomAgentInfo,
  RealtimeModelVoices,
  RealtimeVoiceOption,
  type LiveKitRecordingMode,
  type LiveKitRecordingStorageStatus,
  type MeetingInfo,
  type MeetingParticipantInfo,
  type WaitingRoomEntryInfo,
} from '@memberjunction/graphql-dataprovider';
import {
  LIVEKIT_ROOM_CONTROLLER_FACTORY,
  LiveKitRoomComponent,
  LiveKitTurnStateComponent,
  SummarizeFloor,
  type LiveKitChatAttachment,
  type LiveKitChatComposeRequest,
  type LiveKitChatMessage,
  type LiveKitChatReaction,
  type LiveKitRoomLayout,
  type LiveKitWhiteboardArtifactSaveRequest,
} from '@memberjunction/ng-livekit-room';
import {
  AgentVisionText,
  AvatarNoticeText,
  LOCAL_MEDIA_CONTROLLER_FACTORY,
  MediaAnnotationOverlayComponent,
  MediaStageComponent,
  MediaStageSurfaceDirective,
  MediaTileComponent,
  type AvatarNoticeOverrides,
  type MediaAnnotationStroke,
  type MediaStageScreenShareZoomMode,
  type MediaStageSurface,
} from '@memberjunction/ng-realtime-media';
import { MJStorageMediaPlayerComponent } from '@memberjunction/ng-media-player';
import { MJAlertComponent, MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  MJArtifactEntity,
  MJArtifactVersionEntity,
  MJMeetingEntity,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import {
  MediaLayoutPrefs,
  type DisplayCaptureContentHint,
  type MediaParticipant,
  type MediaPipRect,
  type MediaPlacementMove,
} from '@memberjunction/ai-realtime-client/media';
import {
  ApplyAnnotateMessage,
  CanParticipantShareScreen,
  DEFAULT_GALLERY_PAGE_SIZE,
  IsAnnotateTopic,
  IsRoomStateTopic,
  LIVEKIT_MODERATION_TOPIC,
  LiveKitPreviewRoomController,
  ParseAnnotateMessage,
  ParseRoomStateMessage,
  ToMediaParticipant,
  type GalleryPageSize,
  type ILiveKitRoomController,
  type LiveKitAnnotationRoomState,
  type LiveKitBackgroundEffect,
  type LiveKitBeforeMediaToggleEvent,
  type LiveKitDataMessage,
  type LiveKitDisconnectedEvent,
  type LiveKitParticipantJoinedEvent,
  type LiveKitParticipantLeftEvent,
  type LiveKitParticipantView,
  type LiveKitRoomError,
  type LiveKitRoomState,
  type LiveKitSharePolicy,
  BuildWhiteboardArtifactAssociation,
  BuildWhiteboardArtifactDescription,
  MJ_WHITEBOARD_ARTIFACT_TYPE_ID,
  CreateMeetOverlayState,
  DEFAULT_MEET_AGENT_BEHAVIOR_MODE,
  FormatMeetingTimestamp,
  GetMeetAgentBehaviorPreset,
  InferMeetAgentBehaviorMode,
  MEET_AGENT_BEHAVIOR_PRESETS,
  MapMeetAgentBehaviorToTurnSettings,
  ReduceMeetOverlayState,
  type MeetAgentBehaviorMode,
  type MeetDrawerTab,
  type MeetModal,
  type MeetOverlayAction,
  type MeetOverlayCoordinatorState,
} from '@memberjunction/livekit-room-core';
import {
  RecordingConsentModalComponent,
  RecordingPolicyService,
  type RecordingPolicyMode,
} from './meetings/recording-policy.service';
import { LiveKitMeetingControlsComponent } from './meetings/livekit-meeting-controls';
import { LoadMeetAgentCatalog, type MeetAgentCatalog, type MeetAgentOption } from './meetings/meet-agent-catalog';
import { MJMeetAgentPickerComponent } from './meetings/meet-agent-picker.component';
import { MJMeetModelVoicePickerComponent, MeetVoiceAvatarId, MeetVoicesForModel, ShowMeetModelPicker } from './meetings/meet-model-voice-picker.component';
import {
  MJWaitingRoomLobbyComponent,
  WAITING_ROOM_POLL_INTERVAL_MS,
  type WaitingRoomDenyEvent,
} from './meetings/waiting-room-lobby.component';
import {
  MJMeetMemoryDrawerComponent,
  type MeetLinkedRecord,
  type MeetMemoryNote,
  type MeetProposedAction,
  type MeetProposedActionView,
} from './meetings/meet-memory-drawer.component';
import {
  MEET_MEMORY_TOPIC,
  MergeMeetProposedActions,
  ParseMeetMemoryFeedMessage,
  type MeetMemoryFeedUpdate,
  type MeetProposalDecisions,
} from './meetings/meet-memory-feed';
import { ResolveMeetRecordingAvailability, type MeetRecordingAvailability } from './meetings/meet-recording-availability';
import {
  MJMeetInviteDialogComponent,
  type MeetInviteDeliveryRow,
  type MeetInviteDispatcher,
} from './meetings/meet-invite-dialog.component';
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

/** Why no agent can be brought into a room: the server needs a Realtime co-agent to voice it. */
const NO_CO_AGENT_MESSAGE =
  'No active Realtime agent is configured, so no AI agent can join the room. Create a Realtime-type AI Agent (e.g. "Realtime Co-Agent") and try again.';

/**
 * What the room is given in preview mode, where nothing is minted: the room connects once both are set, and the preview
 * controller ignores them.
 */
const PREVIEW_SERVER_URL = 'preview://local';
const PREVIEW_TOKEN = 'preview';
/**
 * How long the board must stay unchanged before a dirty meeting whiteboard auto-saves to the meeting's memory (ms).
 * Long enough that a drawing burst is one version, short enough that a crash loses little.
 */
const WHITEBOARD_AUTOSAVE_DEBOUNCE_MS = 10_000;
/** Shown on a proposed action when the host gave the room no {@link MJLiveKitRoomComponent.ProposedActionExecutor}. */
export const PROPOSED_ACTION_UNAVAILABLE_MESSAGE = 'Action execution unavailable in this context.';
const MJ_DEFAULT_ENVIRONMENT_ID = 'F51358F3-9447-4176-B313-BF8025FD8D09';

/** The `MJ: Meetings` columns the room reads when it hydrates a meeting. */
interface HydratedMeetingRow {
  ChatPolicy: MJMeetingEntity['ChatPolicy'] | null;
  TranscriptID: string | null;
  CaptionsFileID: string | null;
  StartedAt: string | Date | null;
  AccessPolicy: MJMeetingEntity['AccessPolicy'] | null;
  WaitingRoomEnabled: boolean | null;
  SourceEntityID: string | null;
  SourceRecordID: string | null;
}

interface MeetingChatArchiveRow {
  ID: string;
  SenderUserID: string | null;
  SenderIdentity: string;
  SenderDisplayName: string;
  Scope: 'Everyone' | 'DM';
  RecipientUserID: string | null;
  RecipientIdentity: string | null;
  ParentMessageID: string | null;
  Body: string;
  AttachmentsJSON: string | null;
  ReactionsJSON: string | null;
  SentAt: string | Date;
}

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
  /** The agent bot's LiveKit participant identity, when known (matches a participants-panel / Host Controls row). */
  BotIdentity?: string | null;
  /** True while a remove request is in flight. */
  Removing?: boolean;
  /** How the agent behaves (On Cue / Silent Scribe / Co-Host), when this client started it or the server said. */
  BehaviorMode?: MeetAgentBehaviorMode;
}

/** An agent Tune stopped but could not restart: what it was being restarted with, and why it failed. */
export interface MeetAgentTuneRecovery {
  Name: string;
  TargetAgentID: string | null;
  BehaviorMode: MeetAgentBehaviorMode;
  ModelId: string | null;
  Voice: RealtimeVoiceOption | null;
  /** The plain failure message shown on the recovery card. */
  Message: string;
}

/** Emitted when the host pauses or resumes an AI agent from the People & AI drawer or an agent tile. */
export interface MJMeetAgentPauseChangedEvent {
  /** The agent bot's LiveKit participant identity. */
  Identity: string;
  /** `true` when the agent is now paused, `false` when resumed. */
  Paused: boolean;
  /** The agent's `MJ: AI Agent Session Bridges` row id, when the roster knows it. */
  SessionBridgeID: string | null;
}

/** The meeting details the room reads from `MJ: Meetings` (or the host's {@link MJLiveKitRoomComponent.Meeting}). */
export interface MJMeetRoomMeetingDetails {
  StartedAt: Date | string | null;
  AccessPolicy: MJMeetingEntity['AccessPolicy'] | null;
  WaitingRoomEnabled: boolean | null;
  SourceEntityID: string | null;
  SourceRecordID: string | null;
}

/** Whether a LiveKit participant identity is an AI agent bot's (`agent-…`, as `AgentParticipantIdentity` mints them). */
export function IsAgentParticipantIdentity(identity: string | null | undefined): boolean {
  return (identity ?? '').trim().toLowerCase().startsWith('agent-');
}

/** The case-insensitive key a proposal id is tracked under. */
function proposalKey(id: string): string {
  return id.trim().toLowerCase();
}

/** Normalizes a participant identity for comparison (LiveKit identities are case-sensitive, ours never differ by case). */
function normalizeIdentity(identity: string | null | undefined): string {
  return (identity ?? '').trim().toLowerCase();
}

/**
 * Merges the server's list of agents in a room ({@link GraphQLLiveKitClient.GetRoomAgents}) into the local roster.
 * Server rows add agents this client did not start and fill in bot identities; local rows keep their in-flight
 * `Removing` state, a known target id, and a real name the server lacks. Local rows the server does not list are kept
 * (a just-added agent may not be listed yet, and a failed listing resolves to `[]`); agents that leave are dropped by
 * the participant-left path instead.
 */
export function MergeAgentsInRoom(local: readonly AgentInRoom[], listed: readonly LiveKitRoomAgentInfo[]): AgentInRoom[] {
  const merged: AgentInRoom[] = local.map((a) => ({ ...a }));
  const byBridge = new UUIDMap<AgentInRoom>();
  for (const a of merged) {
    byBridge.Set(a.SessionBridgeID, a);
  }
  for (const row of listed) {
    const existing = byBridge.Get(row.SessionBridgeID);
    if (existing) {
      existing.BotIdentity = row.BotIdentity || existing.BotIdentity || null;
      existing.TargetAgentID = existing.TargetAgentID ?? row.TargetAgentID ?? null;
      if (!existing.Name || existing.Name === 'Agent') {
        existing.Name = row.Name || existing.Name;
      }
    } else {
      const added: AgentInRoom = {
        SessionBridgeID: row.SessionBridgeID,
        TargetAgentID: row.TargetAgentID ?? null,
        Name: row.Name || 'Agent',
        BotIdentity: row.BotIdentity || null,
      };
      merged.push(added);
      byBridge.Set(added.SessionBridgeID, added);
    }
  }
  return merged;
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
  imports: [
    LiveKitRoomComponent,
    LiveKitTurnStateComponent,
    MJStorageMediaPlayerComponent,
    MJAlertComponent,
    MJButtonDirective,
    MediaStageComponent,
    MediaStageSurfaceDirective,
    MediaTileComponent,
    MediaAnnotationOverlayComponent,
    RecordingConsentModalComponent,
    LiveKitMeetingControlsComponent,
    MJWaitingRoomLobbyComponent,
    MJMeetAgentPickerComponent,
    MJMeetModelVoicePickerComponent,
    MJMeetMemoryDrawerComponent,
    MJMeetInviteDialogComponent,
  ],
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
        [AutoConnect]="CanAutoConnectRoom"
        [StartWithMicrophone]="CanAutoConnectRoom && StartWithMicrophone"
        [StartWithCamera]="CanAutoConnectRoom && StartWithCamera"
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
        [EnableScreenShareControl]="EnableScreenShareControl && CanLocalShareScreen"
        [EnableDeviceSettings]="EnableDeviceSettings"
        [EnableLeaveControl]="EnableLeaveControl"
        [EnablePinning]="EnablePinning"
        [EnableLayoutSwitcher]="EnableLayoutSwitcher"
        [EnableNoiseFilter]="EnableNoiseFilter"
        [EnableBackgroundEffects]="EnableBackgroundEffects"
        [ShowE2EEBanner]="ShowE2EEBanner"
        [ShowDiagnostics]="ShowDiagnostics"
        [EnableShortcuts]="EnableShortcuts && !RecordingConsentVisible"
        [ShortcutsActive]="ShortcutsActive"
        [ShowAgentState]="ShowAgentState"
        [ShowWhiteboard]="ShowWhiteboard"
        [ShowPreJoin]="ShowPreJoin"
        [EnableAgentVisionControl]="EnableAgentVisionControl"
        [ShowRecordingControl]="RecordingAvailability.ShowDockControl"
        [IsRecording]="isRecording"
        [E2EEPassphrase]="E2EEPassphrase"
        [E2EEWorker]="E2EEWorker"
        [RoomOptions]="RoomOptions"
        [AgentAvatarUrl]="AgentAvatarUrl"
        [CanEndForAll]="EnableEndForAll && !!resolvedRoomName"
        [TileMoves]="TileMoves"
        [PipRects]="PipRects"
        [SelfViewHidden]="SelfViewHidden"
        [ShowCaptions]="ShowCaptions"
        [ShowReactions]="ShowReactions"
        [ShowHandRaiseControl]="ShowHandRaiseControl"
        [EnableFileUploads]="EnableFileUploads"
        [ChatPolicy]="ChatPolicy"
        [CanSendChat]="CanSendChat"
        [CaptionsEnabled]="CaptionsEnabled"
        [CaptionsFinalizing]="CaptionsFinalizing"
        [TranscriptID]="TranscriptID"
        [CaptionsFileID]="CaptionsFileID"
        [SavingWhiteboardArtifact]="SavingWhiteboardArtifact"
        [PendingChatAttachments]="PendingChatAttachments"
        (TileMovesChange)="OnTileMovesChange($event)"
        (PipRectsChange)="OnPipRectsChange($event)"
        (SelfViewHiddenChange)="OnSelfViewHiddenChange($event)"
        (AgentVisionChange)="OnAgentVisionChange($event)"
        (CaptionsToggled)="OnCaptionsToggled($event)"
        (ChatComposed)="OnChatComposed($event)"
        (ChatReact)="OnChatReact($event)"
        (ChatFileSelected)="OnChatFileSelected($event)"
        (ChatAttachmentDownload)="OnChatAttachmentDownload($event)"
        (SaveWhiteboardArtifact)="OnSaveWhiteboardArtifact($event)"
        (WhiteboardDirty)="OnWhiteboardDirty($event)"
        [BeforeLeave]="BeforeRoomLeave"
        (Connected)="OnRoomConnected($event)"
        (Disconnected)="OnRoomDisconnected($event)"
        (StateChanged)="OnRoomStateChanged($event)"
        (EndForAll)="EndMeeting()"
        (ParticipantJoined)="OnParticipantJoined($event)"
        (ParticipantLeft)="OnParticipantLeft($event)"
        [CanRemoveAgent]="ShowAgentManagement"
        (RemoveAgent)="OnRemoveAgentFromParticipants($event)"
        (DataReceived)="OnRoomDataReceived($event)"
        (ToggleRecording)="onToggleRecording()"
        (BeforeMediaToggle)="OnBeforeMediaToggle($event)"
        (BeforeDeviceSwitch)="OnDeviceChangeRequested()"
        (ErrorOccurred)="OnRoomError($event)"
        [ShowExplorerBack]="ShowExplorerBack"
        [ExplorerBackLabel]="ExplorerBackLabel"
        [CallStartedAt]="EffectiveCallStartedAt"
        [ShowInvite]="ShowInvitePill"
        [ShowMemoryDrawerTab]="ShowMemoryDrawerTab"
        [HasMemoryContent]="true"
        [MemoryProposalCount]="PendingProposalCount"
        [PausedAgentIdentities]="PausedAgentIdentities"
        [ProjectedAgentKeys]="ShowAgentManagement ? ProjectedAgentKeys : []"
        [AgentBehaviorModes]="AgentBehaviorModes"
        [ShowAgentQuickActions]="ShowAgentManagement && (!MeetingID || EffectiveCanModerate)"
        [WhiteboardAutoSaveLabel]="WhiteboardSaveStatusLabel"
        [ActiveDrawer]="ActiveDrawer"
        [ActiveModal]="ActiveModal"
        (ActiveDrawerChange)="OnActiveDrawerChange($event)"
        (ActiveModalChange)="OnActiveModalChange($event)"
        (ExplorerBackRequested)="ExplorerBackRequested.emit()"
        (InvitePeopleRequested)="OnRoomInviteRequested()"
        (AgentPauseToggled)="OnAgentPauseToggled($event)"
        (AgentTuneRequested)="OnAgentTuneRequested($event)"
        (ChatMessage)="OnRoomChatMessage($event)"
      >
        <!-- MJ Meet 2.0: the room renders ONE dock with ONE Share button. Everything this binding adds goes into the
             dock's More popover ([lkMoreMenu]) or the one right drawer's tabs ([lkDrawerPeopleAi], [lkDrawerMemory]);
             nothing floats over the stage. -->
        <div lkMoreMenu class="mj-lk-more" data-testid="mj-action-strip">
          @if (ShowActionStrip) {
            <div class="mj-lk-more__items">
              @if (ShowAgentManagement) {
                <div class="mj-lk-more__group" data-testid="mj-agents-control">
                  <button type="button" role="menuitem" class="mj-lk-more__item" data-testid="mj-agents-toggle"
                    [class.mj-lk-more__item--active]="ShowAgentsPanel" [attr.aria-expanded]="ShowAgentsPanel"
                    title="Add, pause, tune or remove AI agents in this meeting" (click)="ToggleAgentsPanel()">
                    <i class="fa-solid fa-robot" aria-hidden="true"></i> AI Agents ({{ agentsInRoom.length }})
                  </button>
                </div>
              }
              @if (EnableInvite && resolvedRoomName) {
                <div class="mj-lk-more__group" data-testid="mj-invite-pills">
                  <button type="button" role="menuitem" class="mj-lk-more__item" data-testid="copy-link-btn"
                    title="Copy a link to invite someone to this room" (click)="CopyInvite()">
                    <i class="fa-solid" [class.fa-link]="!inviteCopied" [class.fa-check]="inviteCopied" aria-hidden="true"></i>
                    {{ inviteCopied ? 'Link copied' : 'Copy link' }}
                  </button>
                  <button type="button" role="menuitem" class="mj-lk-more__item" data-testid="invite-people-btn"
                    title="Invite people to this meeting" (click)="OpenInviteDialog()">
                    <i class="fa-solid fa-user-plus" aria-hidden="true"></i> Invite people
                  </button>
                </div>
              }
              @if (EnableHostModeration && (EffectiveCanModerate || (CanReclaimHost && !EffectiveIsHost)) && MeetingID && resolvedRoomName) {
                <div class="mj-lk-more__group" data-testid="mj-host-moderation-bar">
                  @if (CanReclaimHost && !EffectiveIsHost) {
                    <button type="button" role="menuitem" class="mj-lk-more__item" data-testid="mj-reclaim-host-pill"
                      [disabled]="ReclaimingHost" (click)="ReclaimHostHandler()">
                      <i class="fa-solid fa-crown" aria-hidden="true"></i>
                      <span>{{ ReclaimingHost ? 'Reclaiming...' : 'Reclaim Host' }}</span>
                    </button>
                  }
                  @if (EffectiveCanModerate) {
                    <button type="button" role="menuitem" class="mj-lk-more__item" data-testid="mj-host-moderation-toggle"
                      [attr.aria-expanded]="ShowModerationPanel" (click)="ToggleModerationPanel()">
                      <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
                      <span>Host controls</span>
                    </button>
                    <button type="button" role="menuitem" class="mj-lk-more__item" data-testid="mj-host-waiting-room-toggle"
                      [attr.aria-expanded]="ShowWaitingRoomPanel" (click)="ToggleWaitingRoomPanel()">
                      <i class="fa-solid fa-user-clock" aria-hidden="true"></i>
                      <span>Waiting Room ({{ WaitingRoomEntries.length }})</span>
                    </button>
                  }
                </div>
              }
              @if (EnableTurnTaking && resolvedRoomName) {
                <div class="mj-lk-more__group">
                  <button type="button" role="menuitem" class="mj-lk-more__item" data-testid="mj-turn-pill"
                    [class.mj-lk-more__item--active]="ShowTurnPanel"
                    title="Who has the floor, hand-offs, backchannels and the agent turn cap" (click)="ToggleTurnPanel()">
                    <i class="fa-solid fa-people-arrows" aria-hidden="true"></i> {{ TurnPillLabel }}
                  </button>
                </div>
              }
            </div>

            @if (EnableScreenShareControl || EffectiveIsHost) {
              <!-- Screen-share OPTIONS only: the one Share button is the dock's. -->
              <section class="mj-lk-more__section" data-testid="mj-share-policy-bar" aria-label="Screen share options">
                <div class="mj-lk-more__section-head">Screen share</div>
                <div class="mj-lk-more__row">
                  @if (EnableScreenShareControl) {
                    <label class="mj-lk-more__check">
                      <input type="checkbox" data-testid="mj-share-audio-toggle" [checked]="IncludeScreenShareAudio"
                        (change)="OnIncludeScreenShareAudioChange($event)" />
                      <span>Share audio</span>
                    </label>
                    <select class="mj-lk-more__select" aria-label="Screen share content hint" data-testid="mj-share-content-hint"
                      [value]="ScreenShareContentHint" (change)="OnScreenShareContentHintChange($event)">
                      <option value="detail">Text / Slides (detail)</option>
                      <option value="motion">Video (motion)</option>
                    </select>
                  }
                  @if (EffectiveIsHost) {
                    <select class="mj-lk-more__select" aria-label="Screen share policy" data-testid="mj-share-policy-select"
                      [value]="SharePolicy" (change)="OnSharePolicyChange($event)">
                      <option value="Everyone">Share: Everyone</option>
                      <option value="HostOnly">Share: Host only</option>
                      <option value="Disabled">Share: Disabled</option>
                    </select>
                    @if (EnableAnnotations) {
                      <button type="button" mjButton [Variant]="AnnotationState.AllowAnnotations ? 'outline' : 'warning'" Size="sm"
                        data-testid="mj-allow-annotations-toggle" [attr.aria-pressed]="!AnnotationState.AllowAnnotations"
                        (click)="OnAllowAnnotationsChange(!AnnotationState.AllowAnnotations)">
                        <i class="fa-solid" [class.fa-lock-open]="AnnotationState.AllowAnnotations" [class.fa-lock]="!AnnotationState.AllowAnnotations" aria-hidden="true"></i>
                        <span>{{ AnnotationState.AllowAnnotations ? 'Annotations open' : 'Annotations locked' }}</span>
                      </button>
                    }
                  } @else if (!CanLocalShareScreen) {
                    <span class="mj-lk-more__locked" data-testid="mj-share-policy-locked-notice">
                      <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
                      <span>Only the host can share</span>
                    </span>
                  }
                </div>
              </section>
            }

            @if (RecordingAvailability.ShowSection) {
              <section class="mj-lk-more__section" data-testid="mj-recording-controls-bar" [attr.data-state]="RecordingAvailability.State" aria-label="Recording">
                <div class="mj-lk-more__section-head">Recording</div>
                @if (RecordingAvailability.State === 'Unavailable' || RecordingAvailability.State === 'Prohibited') {
                  <mj-alert
                    [Variant]="RecordingAvailability.State === 'Unavailable' ? 'warning' : 'info'"
                    Size="sm"
                    [Message]="RecordingAvailability.Message"
                    data-testid="mj-recording-unavailable"
                  ></mj-alert>
                } @else {
                  <p class="mj-lk-more__status" data-testid="mj-recording-status">{{ RecordingAvailability.Message }}</p>
                  <div class="mj-lk-more__row">
                    <label class="mj-lk-more__check" data-testid="mj-recording-audio-only-wrap">
                      <input type="checkbox" data-testid="mj-recording-audio-only-toggle" [checked]="RecordingMode === 'AudioOnly'"
                        [disabled]="IsRecording" (change)="OnRecordingAudioOnlyChange($event)" />
                      <span>Audio-only recording</span>
                    </label>
                    @if (IsRecording && !IsRecordingPaused) {
                      <button mjButton type="button" Variant="warning" Size="sm" data-testid="mj-recording-pause-btn" (click)="OnPauseRecording()">
                        <i class="fa-solid fa-pause" aria-hidden="true"></i>
                        <span>Pause Recording</span>
                      </button>
                    } @else if (IsRecordingPaused) {
                      <button mjButton type="button" Variant="primary" Size="sm" data-testid="mj-recording-resume-btn" (click)="OnResumeRecording()">
                        <i class="fa-solid fa-play" aria-hidden="true"></i>
                        <span>Resume Recording (Seg {{ RecordingSegmentIndex + 1 }})</span>
                      </button>
                    }
                  </div>
                }
              </section>
            }
          }
        </div>

        <!-- People & AI drawer tab: agents (with behavior, pause, tune, remove), adding an agent, the waiting room and
             host controls. The room renders its people roster below this. -->
        <div lkDrawerPeopleAi class="mj-lk-pai" data-testid="mj-people-ai-drawer">
          @if (ShowAgentManagement) {
            <section class="mj-lk-pai__section" data-testid="mj-agents-panel">
              <h4 class="mj-lk-pai__head">AI Agents in Room ({{ agentsInRoom.length }})</h4>
              @if (TuneRecovery; as recovery) {
                <div class="mj-lk-agents__recovery" role="alert" data-testid="mj-agents-tune-recovery">
                  <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                  <div class="mj-lk-agents__recovery-text">
                    <strong>{{ recovery.Name }} is not in the room</strong>
                    <span data-testid="mj-agents-tune-recovery-message">{{ recovery.Message }}</span>
                  </div>
                  <div class="mj-lk-agents__recovery-actions">
                    <button type="button" mjButton Variant="primary" Size="sm" data-testid="mj-agents-tune-recovery-retry"
                      [disabled]="RetryingTuneRecovery" (click)="RetryTuneRecovery()">
                      {{ RetryingTuneRecovery ? 'Retrying…' : 'Retry' }}
                    </button>
                    <button type="button" mjButton Variant="flat" Size="sm" data-testid="mj-agents-tune-recovery-dismiss" (click)="DismissTuneRecovery()">Dismiss</button>
                  </div>
                </div>
              }
              @if (!agentsInRoom.length) {
                <div class="mj-lk-agents__empty" data-testid="mj-agents-empty">No AI agents in this room yet.</div>
              }
              @for (a of agentsInRoom; track a.SessionBridgeID) {
                <div class="mj-lk-agents__row" [class.mj-lk-agents__row--focused]="IsAgentFocused(a)" [attr.data-testid]="'mj-agents-row-' + a.SessionBridgeID">
                  <span class="mj-lk-agents__avatar" aria-hidden="true"><i class="fa-solid fa-robot"></i></span>
                  <div class="mj-lk-agents__info">
                    <span class="mj-lk-agents__name-text" [title]="a.Name">{{ a.Name }}</span>
                    <small class="mj-lk-agents__meta" [attr.data-testid]="'mj-agents-meta-' + a.SessionBridgeID">{{ AgentRowMeta(a) }}</small>
                  </div>
                  @if (RosterBadges.get(a.SessionBridgeID.toLowerCase()); as badge) {
                    <span class="mj-lk-agents__turn" [class.mj-lk-agents__turn--floor]="badge.HasFloor" [title]="badge.Label + (badge.HasFloor ? ' - has the floor' : '')">
                      <i class="fa-solid" [class.fa-microphone-lines]="badge.HasFloor" [class.fa-microphone-lines-slash]="!badge.HasFloor" aria-hidden="true"></i>
                    </span>
                  }
                  <div class="mj-lk-agents__actions">
                    @if (a.BotIdentity) {
                      <!-- Mutes this agent's voice in YOUR room only (the agent keeps listening and taking notes). -->
                      <button type="button" class="mj-lk-agents__act" [attr.data-testid]="'mj-agents-pause-' + a.SessionBridgeID"
                        [attr.aria-pressed]="IsAgentPaused(a.BotIdentity)"
                        [title]="(IsAgentPaused(a.BotIdentity) ? 'Unmute the voice of ' : 'Mute the voice of ') + a.Name + ' for you (it keeps listening and taking notes)'"
                        (click)="ToggleAgentPause(a)">
                        <i class="fa-solid" [class.fa-volume-xmark]="!IsAgentPaused(a.BotIdentity)" [class.fa-volume-high]="IsAgentPaused(a.BotIdentity)" aria-hidden="true"></i>
                        <span>{{ IsAgentPaused(a.BotIdentity) ? 'Unmute voice' : 'Mute voice' }}</span>
                      </button>
                    }
                    <button type="button" class="mj-lk-agents__act" [attr.data-testid]="'mj-agents-tune-' + a.SessionBridgeID"
                      [title]="'Tune ' + a.Name" (click)="TuneAgent(a)">
                      <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                      <span>Tune</span>
                    </button>
                    <button type="button" class="mj-lk-agents__remove"
                      title="Remove {{ a.Name }} from meeting"
                      [attr.aria-label]="'Remove ' + a.Name"
                      [attr.data-testid]="'mj-agents-remove-' + a.SessionBridgeID"
                      [disabled]="a.Removing" (click)="RemoveAgent(a)">
                      <i class="fa-solid" [class.fa-user-minus]="!a.Removing" [class.fa-spinner]="a.Removing" [class.fa-spin]="a.Removing" aria-hidden="true"></i>
                      <span>{{ a.Removing ? 'Removing…' : 'Remove' }}</span>
                    </button>
                  </div>
                </div>
                @if (IsAgentFocused(a)) {
                  <div class="mj-lk-agents__tune" [attr.data-testid]="'mj-agents-tune-panel-' + a.SessionBridgeID">
                    <div class="mj-lk-agents__behaviors" role="radiogroup" [attr.aria-label]="'How should ' + a.Name + ' behave?'">
                      @for (preset of BehaviorPresets; track preset.Mode) {
                        <button type="button" role="radio" class="mj-lk-agents__behavior"
                          [class.mj-lk-agents__behavior--active]="preset.Mode === TuneBehaviorMode"
                          [attr.aria-checked]="preset.Mode === TuneBehaviorMode"
                          [attr.data-testid]="'mj-agents-tune-behavior-' + preset.Mode"
                          [disabled]="ApplyingTuning"
                          (click)="OnTuneBehaviorSelected(preset.Mode)">
                          <i [class]="preset.Icon" aria-hidden="true"></i>
                          <span class="mj-lk-agents__behavior-label">{{ preset.Label }}</span>
                          <small>{{ preset.Hint }}</small>
                        </button>
                      }
                    </div>
                    <mj-meet-model-voice-picker
                      [attr.data-testid]="'mj-agents-tune-voice-' + a.SessionBridgeID"
                      [Models]="AvailableModels"
                      [ShowModelPicker]="ShowTuneModelPicker"
                      [ModelId]="TuneModelId"
                      [DefaultModelId]="null"
                      [Voice]="TuneVoiceOption"
                      [Disabled]="ApplyingTuning"
                      (ModelIdChange)="OnTuneModelPicked($event)"
                      (VoiceChange)="OnTuneVoicePicked($event)"
                    ></mj-meet-model-voice-picker>
                    <p class="mj-lk-agents__hint" [attr.data-testid]="'mj-agents-tune-hint-' + a.SessionBridgeID">
                      Applying restarts {{ a.Name }} with these settings; it rejoins in a few seconds.
                    </p>
                    @if (TuneError) {
                      <p class="mj-lk-agents__error" role="alert" [attr.data-testid]="'mj-agents-tune-error-' + a.SessionBridgeID">{{ TuneError }}</p>
                    }
                    <div class="mj-lk-agents__tune-actions">
                      <button type="button" mjButton Variant="primary" Size="sm" [attr.data-testid]="'mj-agents-tune-apply-' + a.SessionBridgeID"
                        [disabled]="ApplyingTuning" (click)="ApplyAgentTuning(a)">
                        <i class="fa-solid" [class.fa-check]="!ApplyingTuning" [class.fa-spinner]="ApplyingTuning" [class.fa-spin]="ApplyingTuning" aria-hidden="true"></i>
                        <span>{{ ApplyingTuning ? 'Applying…' : 'Apply' }}</span>
                      </button>
                      <button type="button" mjButton Variant="flat" Size="sm" [disabled]="ApplyingTuning" (click)="TuneAgent(a)">Cancel</button>
                    </div>
                  </div>
                }
              }

              @if (availableToAdd.length) {
                <div class="mj-lk-agents__add" data-testid="mj-agents-add">
                  <h4 class="mj-lk-pai__head"><i class="fa-solid fa-plus" aria-hidden="true"></i> Add AI Agent</h4>
                  <mj-meet-agent-picker
                    data-testid="mj-agents-add-picker"
                    [Agents]="availableToAdd"
                    [SelectedAgentID]="addTargetId"
                    [AllowNone]="false"
                    [Inline]="true"
                    Placeholder="Search AI agents to add…"
                    AriaLabel="Add an AI agent to this room"
                    [Disabled]="addingAgent"
                    (SelectedAgentIDChange)="OnAddTargetSelected($event)"
                  ></mj-meet-agent-picker>
                  <div class="mj-lk-agents__behaviors" role="radiogroup" aria-label="What should the agent do?">
                    @for (preset of BehaviorPresets; track preset.Mode) {
                      <button type="button" role="radio" class="mj-lk-agents__behavior"
                        [class.mj-lk-agents__behavior--active]="preset.Mode === AddBehaviorMode"
                        [attr.aria-checked]="preset.Mode === AddBehaviorMode"
                        [attr.data-testid]="'mj-agents-behavior-' + preset.Mode"
                        [disabled]="addingAgent"
                        (click)="OnAddBehaviorSelected(preset.Mode)">
                        <i [class]="preset.Icon" aria-hidden="true"></i>
                        <span class="mj-lk-agents__behavior-label">{{ preset.Label }}</span>
                        <small>{{ preset.Hint }}</small>
                      </button>
                    }
                  </div>
                  <button type="button" class="mj-lk-agents__tuning-toggle" data-testid="mj-agents-tuning-toggle"
                    [attr.aria-expanded]="ShowModelVoiceTuning" (click)="ToggleModelVoiceTuning()">
                    <i class="fa-solid fa-sliders" aria-hidden="true"></i>
                    <span>Model &amp; voice tuning</span>
                    @if (ModelVoiceTuningSummary) {
                      <span class="mj-lk-agents__tuning-summary">({{ ModelVoiceTuningSummary }})</span>
                    }
                    <i class="fa-solid" [class.fa-chevron-down]="!ShowModelVoiceTuning" [class.fa-chevron-up]="ShowModelVoiceTuning" aria-hidden="true"></i>
                  </button>
                  @if (ShowModelVoiceTuning) {
                    <div class="mj-lk-agents__tuning" data-testid="mj-agents-tuning">
                      <mj-meet-model-voice-picker
                        data-testid="mj-agents-add-voice"
                        [Models]="AvailableModels"
                        [ShowModelPicker]="ShowAddModelPicker"
                        [ModelId]="AddModelId"
                        [DefaultModelId]="AddTargetDefaultModelId"
                        [Voice]="AddVoiceOption"
                        [Disabled]="addingAgent"
                        (ModelIdChange)="OnAddModelPicked($event)"
                        (VoiceChange)="OnAddVoicePicked($event)"
                      ></mj-meet-model-voice-picker>
                      @if (EnableTurnTaking) {
                        <div class="mj-lk-agents__overrides">
                          <select class="mj-input mj-lk-agents__select" (change)="OnAddTurnModeChange($event)" title="Turn-taking mode">
                            <option value="">Default turn mode</option>
                            @for (o of TurnModeOptions; track o.Value) {
                              <option [value]="o.Value" [title]="o.Hint" [selected]="o.Value === AddTurnMode">{{ o.Label }}</option>
                            }
                          </select>
                          <select class="mj-input mj-lk-agents__select" (change)="OnAddTurnAddressingChange($event)" title="How the agent decides it was addressed">
                            <option value="">Default addressing</option>
                            @for (o of TurnAddressingOptions; track o.Value) {
                              <option [value]="o.Value" [title]="o.Hint" [selected]="o.Value === AddTurnAddressing">{{ o.Label }}</option>
                            }
                          </select>
                        </div>
                      }
                    </div>
                  }
                  <button type="button" mjButton Variant="primary" Size="sm" [FullWidth]="true" data-testid="mj-agents-add-btn"
                    [disabled]="!addTargetId || addingAgent" (click)="AddAgent()">
                    <i class="fa-solid" [class.fa-plus]="!addingAgent" [class.fa-spinner]="addingAgent" [class.fa-spin]="addingAgent" aria-hidden="true"></i>
                    <span>{{ addingAgent ? 'Adding…' : 'Add to meeting' }}</span>
                  </button>
                </div>
              }
              @if (addError) {
                <div class="mj-lk-agents__error">{{ addError }}</div>
              }
            </section>
          }

          @if (ShowHostSections) {
            @if (WaitingRoomEntries.length > 0 || ShowWaitingRoomPanel) {
              <section class="mj-lk-pai__section" role="region" aria-label="Waiting room" data-testid="mj-host-waiting-room-panel">
                <h4 class="mj-lk-pai__head">Waiting Room ({{ WaitingRoomEntries.length }})</h4>
                @if (WaitingRoomError) {
                  <mj-alert Variant="error" Size="sm" [Message]="WaitingRoomError" [Dismissible]="true"
                    data-testid="mj-waiting-room-error" (Dismissed)="WaitingRoomError = null"></mj-alert>
                }
                <mj-waiting-room-lobby
                  Mode="host"
                  [MeetingTitle]="Title || 'Meeting'"
                  [WaitingEntries]="WaitingRoomEntries"
                  (AdmitEntryRequested)="OnAdmitWaitingEntry($event)"
                  (AdmitAllRequested)="OnAdmitAllWaitingEntries()"
                  (DenyEntryRequested)="OnDenyWaitingEntry($event)"
                ></mj-waiting-room-lobby>
              </section>
            }
            <section class="mj-lk-pai__section" aria-label="Host controls">
              <button type="button" class="mj-lk-agents__tuning-toggle" data-testid="mj-host-controls-toggle"
                [attr.aria-expanded]="ShowModerationPanel" (click)="ToggleModerationPanel()">
                <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
                <span>Host controls</span>
                <i class="fa-solid" [class.fa-chevron-down]="!ShowModerationPanel" [class.fa-chevron-up]="ShowModerationPanel" aria-hidden="true"></i>
              </button>
              @if (ShowModerationPanel) {
                <div class="mj-lk-pai__host" role="region" aria-label="Host moderation controls" data-testid="mj-host-moderation-panel">
                  <mj-livekit-meeting-controls
                    [Controller]="ActiveController"
                    [IsHost]="EffectiveIsHost"
                    [IsCoHost]="EffectiveIsCoHost"
                    [CanReclaimHost]="CanReclaimHost"
                    [CoHostIdentities]="CoHostIdentities"
                    [ParticipantCanShareMap]="ParticipantCanShareMap"
                    [LockState]="LockState"
                    [WaitingRoomCount]="WaitingRoomEntries.length"
                    [ShowMediaControls]="false"
                    [ShowSharePolicyControls]="false"
                    [MuteParticipantHandler]="HostMuteParticipantHandler"
                    [MuteAllHandler]="HostMuteAllHandler"
                    [RequestUnmuteHandler]="RequestUnmuteHandler"
                    [StopVideoHandler]="StopVideoHandler"
                    [PromoteCoHostHandler]="PromoteCoHostHandler"
                    [RemoveAndBanHandler]="RemoveAndBanHandler"
                    [RemoveAgentHandler]="RemoveAgentByIdentityHandler"
                    [LockMeetingHandler]="LockMeetingHandler"
                    [SharePolicyHandler]="UpdateSharePolicyHandler"
                    [ParticipantSharePermissionHandler]="SetParticipantSharePermissionHandler"
                    [ReclaimHostHandler]="ReclaimHostHandler"
                    (WaitingRoomPanelRequested)="OpenWaitingRoomSection()"
                  ></mj-livekit-meeting-controls>
                </div>
              }
            </section>
          }

          @if (EnableTurnTaking && resolvedRoomName && ShowTurnPanel) {
            <section class="mj-lk-pai__section" data-testid="mj-turn-panel">
              <h4 class="mj-lk-pai__head">Turn-taking</h4>
              <mj-livekit-turn-state [State]="TurnState"></mj-livekit-turn-state>
              @if (TurnError) {
                <div class="mj-lk-agents__error">{{ TurnError }}</div>
              }
            </section>
          }
          <!-- No "People" heading here: the room's roster renders its own "People (N)" section heading right below. -->
        </div>

        <!-- AI Memory drawer tab: linked MJ records, proposed actions awaiting approval, live decisions & notes. -->
        <div lkDrawerMemory class="mj-lk-memory-slot">
          <mj-meet-memory-drawer
            [LinkedRecords]="EffectiveLinkedRecords"
            [ProposedActions]="ProposedActionViews"
            [Notes]="MemoryTimeline"
            [CallStartedAt]="EffectiveCallStartedAt"
            [CanExecuteActions]="!!ProposedActionExecutor"
            [UnavailableMessage]="ProposedActionUnavailableMessage"
            (Approve)="ApproveProposedAction($event)"
            (Dismiss)="DismissProposedAction($event)"
            (LinkedRecordClicked)="LinkedRecordOpened.emit($event)"
          ></mj-meet-memory-drawer>
        </div>
      </mj-livekit-room>

      @if (EnableScreenShareStage && ActiveScreenSharer; as sharer) {
        @if (!ScreenShareStageCollapsed) {
          <div class="mj-lk-share-stage" data-testid="mj-screen-share-stage">
            <div class="mj-lk-share-stage__header">
              <span class="mj-lk-share-stage__title">
                <i class="fa-solid fa-display" aria-hidden="true"></i>
                <span>{{ sharer.DisplayName }} is sharing</span>
              </span>
              <button
                type="button"
                mjButton
                Variant="flat"
                Size="sm"
                data-testid="mj-screen-share-stage-collapse"
                (click)="ScreenShareStageCollapsed = true"
              >
                <i class="fa-solid fa-minimize" aria-hidden="true"></i>
                <span>Minimize</span>
              </button>
            </div>
            <div class="mj-lk-share-stage__canvas">
              <mj-media-stage
                [Surfaces]="ScreenShareStageSurfaces"
                [ScreenShareZoomMode]="ScreenShareZoomMode"
                [ScreenShareMediaWidth]="ScreenShareMediaWidth"
                [ScreenShareMediaHeight]="ScreenShareMediaHeight"
                (ScreenShareZoomModeChange)="ScreenShareZoomMode = $event"
              >
                <ng-template mjMediaStageSurface let-key>
                  <div class="mj-lk-share-stage__surface" [attr.data-share-surface]="key">
                    @if (ActiveScreenSharerMediaParticipant; as mediaParticipant) {
                      <mj-media-tile
                        class="mj-lk-share-stage__tile"
                        [Participant]="mediaParticipant"
                        [ShowName]="false"
                        [ShowMeter]="false"
                        [ShowConnectionQuality]="false"
                        [ShowActiveSpeakerRing]="false"
                      ></mj-media-tile>
                    }
                    @if (EnableAnnotations) {
                      <mj-media-annotation-overlay
                        [Strokes]="AnnotationState.Strokes"
                        [LaserStrokes]="AnnotationState.Lasers"
                        [LocalIdentity]="LocalParticipantIdentity"
                        [LocalDisplayName]="resolvedDisplayName ?? undefined"
                        [AllowAnnotations]="AnnotationState.AllowAnnotations"
                        [IsHost]="EffectiveIsHost"
                        [MediaWidth]="ScreenShareMediaWidth"
                        [MediaHeight]="ScreenShareMediaHeight"
                        (StrokeCommitted)="OnAnnotationStroke($event)"
                        (LaserPointerMoved)="OnAnnotationLaser($event)"
                        (UndoRequested)="OnAnnotationUndo()"
                        (ClearMineRequested)="OnAnnotationClearMine()"
                        (ClearAllRequested)="OnAnnotationClearAll()"
                        (AllowAnnotationsChange)="OnAllowAnnotationsChange($event)"
                      ></mj-media-annotation-overlay>
                    }
                  </div>
                </ng-template>
              </mj-media-stage>
            </div>
          </div>
        } @else {
          <button
            type="button"
            mjButton
            Variant="primary"
            Size="sm"
            class="mj-lk-share-stage__restore"
            data-testid="mj-screen-share-stage-restore"
            (click)="ScreenShareStageCollapsed = false"
          >
            <i class="fa-solid fa-display" aria-hidden="true"></i>
            <span>Show shared screen ({{ sharer.DisplayName }})</span>
          </button>
        }
      }

      @if (ShowTakeoverDialog) {
        <div class="mj-lk-takeover-backdrop" role="presentation">
          <div class="mj-lk-takeover-dialog" role="dialog" aria-modal="true" aria-label="Replace screen share" data-testid="share-takeover-dialog">
            <h3 class="mj-lk-takeover-dialog__title">Replace active screen share?</h3>
            <p class="mj-lk-takeover-dialog__body">
              <strong>{{ TakeoverSharerName }}</strong> is currently sharing their screen. Starting your share will stop theirs.
            </p>
            <div class="mj-lk-takeover-dialog__actions">
              <button
                type="button"
                mjButton
                Variant="primary"
                Size="sm"
                data-testid="share-takeover-confirm"
                (click)="ConfirmScreenShareTakeover()"
              >
                Take over screen share
              </button>
              <button
                type="button"
                mjButton
                Variant="outline"
                Size="sm"
                data-testid="share-takeover-cancel"
                (click)="CancelScreenShareTakeover()"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      }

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

      @if (UnmutePromptFrom) {
        <div class="mj-lk-unmute-prompt" role="alertdialog" aria-label="Host requested unmute" data-testid="unmute-request-banner">
          <span><strong>{{ UnmutePromptFrom }}</strong> would like you to unmute your microphone.</span>
          <div class="mj-lk-unmute-prompt__actions">
            <button mjButton type="button" Variant="primary" Size="sm" data-testid="accept-unmute-prompt" (click)="AcceptUnmutePrompt()">
              Unmute
            </button>
            <button mjButton type="button" Variant="outline" Size="sm" data-testid="dismiss-unmute-prompt" (click)="UnmutePromptFrom = null">
              Stay Muted
            </button>
          </div>
        </div>
      }

      <mj-recording-consent-modal
        [Visible]="RecordingConsentVisible"
        [MeetingTitle]="Title || 'Meeting'"
        [RecordingPolicy]="RecordingPolicy"
        [ChimePlayed]="RecordingConsentChimePlayed"
        (Accepted)="OnRecordingConsentAccepted()"
        (Declined)="OnRecordingConsentDeclined()"
      ></mj-recording-consent-modal>

      @if (ShowInviteDialog) {
        <!-- The room's coordinated 'invite' modal state renders the real Invite People dialog. -->
        <mj-meet-invite-dialog
          data-testid="mj-invite-dialog"
          [Visible]="ActiveModal === 'invite'"
          [Provider]="Provider"
          [MeetingID]="MeetingID"
          [MeetingTitle]="Title"
          [JoinUrl]="TeammateJoinUrl"
          [GuestLinkUrl]="ExternalInviteUrl"
          [AccessPolicy]="EffectiveAccessPolicy"
          [WaitingRoomEnabled]="EffectiveWaitingRoomEnabled"
          [ExcludeUserIDs]="RosterUserIDs"
          [InviteDispatcher]="InviteDispatcher"
          (Closed)="CloseInviteDialog()"
          (InviteDelivered)="InviteDelivered.emit($event)"
        ></mj-meet-invite-dialog>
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
        color: var(--mj-text-secondary);
        background: var(--mj-bg-surface-card);
        border-radius: 12px;
      }
      .mj-lk-status i {
        font-size: 1.6rem;
        color: var(--mj-brand-primary);
      }
      .mj-lk-status--error i {
        color: var(--mj-status-error);
      }
      .mj-lk-retry {
        padding: 7px 16px;
        border: none;
        border-radius: 8px;
        cursor: pointer;
        color: var(--mj-brand-on-primary);
        background: var(--mj-brand-primary);
      }
      .mj-lk-room-wrap {
        position: relative;
        width: 100%;
        height: 100%;
      }
      /* Over the room, under its header, clear of the action strip in the footer: what the agent sees, what went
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
      .mj-lk-share-stage {
        position: absolute;
        inset: 52px 16px 84px 16px;
        z-index: 25;
        display: flex;
        flex-direction: column;
        border-radius: var(--mj-radius-md);
        border: 1px solid var(--mj-border-strong);
        background: var(--mj-bg-surface);
        box-shadow: var(--mj-shadow-lg);
        overflow: hidden;
      }
      .mj-lk-share-stage__header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 12px;
        border-bottom: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-primary);
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-semibold);
      }
      .mj-lk-share-stage__title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .mj-lk-share-stage__canvas {
        position: relative;
        flex: 1;
        min-height: 0;
        background: var(--mj-bg-surface-sunken);
      }
      .mj-lk-share-stage__surface {
        position: relative;
        width: 100%;
        height: 100%;
      }
      .mj-lk-share-stage__tile {
        width: 100%;
        height: 100%;
      }
      .mj-lk-share-stage__restore {
        position: absolute;
        top: 60px;
        right: 16px;
        z-index: 26;
      }
      .mj-lk-takeover-backdrop {
        position: absolute;
        inset: 0;
        z-index: 60;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--mj-bg-overlay);
      }
      .mj-lk-takeover-dialog {
        width: min(420px, calc(100% - 32px));
        padding: 18px 20px;
        border-radius: var(--mj-radius-md);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-elevated);
        color: var(--mj-text-primary);
        box-shadow: var(--mj-shadow-xl);
      }
      .mj-lk-takeover-dialog__title {
        margin: 0 0 8px 0;
        font-size: 1rem;
        font-weight: var(--mj-font-semibold);
      }
      .mj-lk-takeover-dialog__body {
        margin: 0 0 14px 0;
        font-size: 0.875rem;
        color: var(--mj-text-secondary);
      }
      .mj-lk-takeover-dialog__actions {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .mj-lk-unmute-prompt {
        position: absolute;
        top: 64px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 45;
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 10px 14px;
        border-radius: var(--mj-radius-md);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-elevated);
        color: var(--mj-text-primary);
        font-size: 0.875rem;
      }
      .mj-lk-unmute-prompt__actions {
        display: flex;
        gap: 8px;
      }
      /* The dock's More popover content: menu items, then the screen-share options and recording sections. */
      .mj-lk-more {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2, 8px);
        min-width: 260px;
      }
      .mj-lk-more__items {
        display: flex;
        flex-direction: column;
      }
      .mj-lk-more__group {
        display: flex;
        flex-direction: column;
      }
      .mj-lk-more__item {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 7px 10px;
        border: none;
        border-radius: var(--mj-radius-sm, 6px);
        cursor: pointer;
        text-align: left;
        font-size: 0.8125rem;
        color: var(--mj-text-primary);
        background: transparent;
      }
      .mj-lk-more__item:hover:not(:disabled),
      .mj-lk-more__item:focus-visible {
        background: var(--mj-bg-surface-hover);
      }
      .mj-lk-more__item--active {
        color: var(--mj-brand-primary);
      }
      .mj-lk-more__item i {
        width: 16px;
        text-align: center;
      }
      .mj-lk-more__section {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px 10px 4px;
        border-top: 1px solid var(--mj-border-subtle);
      }
      .mj-lk-more__section-head {
        font-size: 0.6875rem;
        font-weight: var(--mj-font-semibold, 600);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--mj-text-muted);
      }
      .mj-lk-more__row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        font-size: var(--mj-text-xs, 0.75rem);
      }
      .mj-lk-more__status {
        margin: 0;
        font-size: 0.75rem;
        color: var(--mj-text-secondary);
      }
      .mj-lk-more__check {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        cursor: pointer;
        color: var(--mj-text-secondary);
      }
      .mj-lk-more__select {
        padding: 3px 8px;
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-sm, 6px);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: var(--mj-text-xs, 0.75rem);
      }
      .mj-lk-more__locked {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        color: var(--mj-status-warning-text);
        font-weight: var(--mj-font-semibold, 600);
      }
      /* The People & AI drawer tab (above the room's own people roster). */
      .mj-lk-pai {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3, 12px);
        padding: var(--mj-space-3, 12px) var(--mj-space-3, 12px) 0;
      }
      .mj-lk-pai__section {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-lk-pai__head {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0;
        font-size: 0.6875rem;
        font-weight: var(--mj-font-semibold, 600);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--mj-text-muted);
      }
      .mj-lk-pai__host {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2, 8px);
      }
      .mj-lk-agents__empty {
        font-size: 0.75rem;
        color: var(--mj-text-muted);
      }
      /* Two rows inside the card: avatar + name + behavior on row 1, the Mute voice / Tune / Remove actions on a
         full-width row 2, so the actions never squeeze the name or role ("Co-Host", "Chief of Staff"). */
      .mj-lk-agents__row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        padding: 8px;
        min-width: 0;
        border: 1px solid color-mix(in srgb, var(--mj-text-violet) 35%, transparent);
        border-radius: var(--mj-radius-md, 8px);
        background: var(--mj-bg-surface-card);
      }
      .mj-lk-agents__row--focused {
        border-color: var(--mj-brand-primary);
        box-shadow: 0 0 0 1px var(--mj-brand-primary);
      }
      .mj-lk-agents__avatar {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 30px;
        height: 30px;
        border-radius: 50%;
        color: var(--mj-text-violet);
        background: color-mix(in srgb, var(--mj-text-violet) 15%, transparent);
      }
      .mj-lk-agents__info {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
      }
      .mj-lk-agents__name-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.8125rem;
        font-weight: var(--mj-font-semibold, 600);
        color: var(--mj-text-primary);
      }
      .mj-lk-agents__meta {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 0.6875rem;
        color: var(--mj-text-muted);
      }
      .mj-lk-agents__actions {
        display: flex;
        flex: 1 0 100%;
        flex-wrap: wrap;
        justify-content: flex-start;
        gap: 4px;
        /* Aligns the actions under the name: the 30px avatar plus the row's 8px gap. */
        padding-left: 38px;
      }
      .mj-lk-agents__act,
      .mj-lk-agents__remove {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 3px 8px;
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-sm, 6px);
        cursor: pointer;
        font-size: 0.6875rem;
        color: var(--mj-text-secondary);
        background: transparent;
      }
      .mj-lk-agents__act:hover,
      .mj-lk-agents__act:focus-visible {
        color: var(--mj-text-primary);
        background: var(--mj-bg-surface-hover);
      }
      .mj-lk-agents__act[aria-pressed='true'] {
        color: var(--mj-status-warning-text);
        border-color: var(--mj-status-warning-border);
      }
      .mj-lk-agents__remove:hover:not(:disabled),
      .mj-lk-agents__remove:focus-visible {
        color: var(--mj-status-error);
        border-color: var(--mj-status-error);
        background: color-mix(in srgb, var(--mj-status-error) 10%, transparent);
      }
      .mj-lk-agents__remove:disabled {
        cursor: default;
        opacity: 0.7;
      }
      .mj-lk-agents__hint {
        margin: 0;
        font-size: 0.75rem;
        color: var(--mj-text-secondary);
      }
      .mj-lk-agents__turn {
        flex: none;
        color: var(--mj-text-muted);
      }
      .mj-lk-agents__turn--floor {
        color: var(--mj-brand-primary);
      }
      .mj-lk-agents__add {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 4px;
        padding-top: 10px;
        border-top: 1px solid var(--mj-border-subtle);
      }
      .mj-lk-agents__behaviors {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 6px;
      }
      .mj-lk-agents__behavior {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        padding: 8px 4px;
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md, 8px);
        cursor: pointer;
        text-align: center;
        color: var(--mj-text-secondary);
        background: var(--mj-bg-surface);
      }
      .mj-lk-agents__behavior small {
        font-size: 0.625rem;
        color: var(--mj-text-muted);
      }
      .mj-lk-agents__behavior-label {
        font-size: 0.75rem;
        font-weight: var(--mj-font-semibold, 600);
        color: var(--mj-text-primary);
      }
      .mj-lk-agents__behavior--active {
        border-color: var(--mj-brand-primary);
        color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
      }
      .mj-lk-agents__tuning-toggle {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 4px 0;
        border: none;
        cursor: pointer;
        text-align: left;
        font-size: 0.75rem;
        color: var(--mj-text-secondary);
        background: transparent;
      }
      .mj-lk-agents__tuning-toggle:hover,
      .mj-lk-agents__tuning-toggle:focus-visible {
        color: var(--mj-text-primary);
      }
      .mj-lk-agents__tuning-summary {
        color: var(--mj-text-muted);
      }
      .mj-lk-agents__tuning {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-lk-agents__overrides {
        display: flex;
        gap: 6px;
      }
      .mj-lk-agents__select {
        flex: 1;
        min-width: 0;
        font-size: 0.75rem;
      }
      .mj-lk-agents__error {
        font-size: 0.75rem;
        color: var(--mj-status-error-text, var(--mj-status-error));
      }
      .mj-lk-agents__recovery {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
        padding: 0.5rem 0.625rem;
        margin-bottom: 0.5rem;
        border: 1px solid var(--mj-status-error-border);
        border-radius: var(--mj-radius-md);
        background: var(--mj-status-error-bg);
        color: var(--mj-status-error-text);
        font-size: 0.8125rem;
      }
      .mj-lk-agents__recovery-text {
        display: flex;
        flex: 1;
        flex-direction: column;
        gap: 0.125rem;
        min-width: 0;
      }
      .mj-lk-agents__recovery-actions {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
      }
    `,
  ],
})
export class MJLiveKitRoomComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly recordingPolicyService = inject(RecordingPolicyService);

  /** Optional collision-safe JoinCode used to build standalone `/meet/:code` copy links. */
  @Input() public JoinCode: string | null = null;
  /** Optional participant identity override supplied before LiveKit room connection completes (e.g., pre-accepted guest consent). */
  @Input() public LocalIdentityOverride: string | null = null;
  /** Optional explicit Explorer base URL or subpath (e.g. `/explorer/`) used when constructing `/meet/:code` invite links. */
  @Input() public ExplorerBaseUrl: string | null = null;
  /** Optional pre-issued external invitation link (for example a scoped Magic Link redemption URL) returned by `InviteUrl`. */
  @Input() public ExternalInviteUrl: string | null = null;
  /** Meeting recording policy controlling blocking consent prompts and chime notice. */
  @Input() public RecordingPolicy: RecordingPolicyMode | string = 'Allowed';
  /** Optional pre-minted LiveKit Server URL (used by external guests post-Waiting-Room admission). */
  @Input() public PreMintedServerUrl: string | null = null;
  /** Optional pre-minted LiveKit JWT (used by external guests post-Waiting-Room admission). */
  @Input() public PreMintedToken: string | null = null;
  /** Whether the local participant acts as a meeting Co-Host with moderation access (excluding primary-host-only actions). */
  @Input() public IsCoHost = false;
  /** Whether the authenticated local user is the meeting creator eligible to reclaim primary Host privileges. */
  @Input() public CanReclaimHost = false;
  /** Initial room lock state (`Unlocked` | `Locked`) for host moderation controls. */
  @Input() public InitialLockState: 'Unlocked' | 'Locked' = 'Unlocked';
  /** Initial Co-Host LiveKit participant identities for moderation UI state. */
  @Input() public InitialCoHostIdentities: readonly string[] = [];
  /** Initial meeting participant metadata used to map LiveKit identities to MeetingParticipant IDs. */
  @Input() public InitialParticipants: readonly MeetingParticipantInfo[] = [];
  /** Initial Waiting Room entries rendered in the host Waiting Room panel. */
  @Input() public InitialWaitingRoomEntries: readonly WaitingRoomEntryInfo[] = [];
  /** Enables the floating Host/Co-Host Moderation & Waiting Room controls when `MeetingID` is bound. */
  @Input() public EnableHostModeration = true;

  public RecordingConsentVisible = false;
  public RecordingConsentChimePlayed = false;
  public RecordingConsentAcceptedForRoom = false;
  public RecordingConsentDeclinedForRoom = false;
  public UnmutePromptFrom: string | null = null;
  public ShowModerationPanel = false;
  public ShowWaitingRoomPanel = false;
  public WaitingRoomError: string | null = null;
  public ReclaimingHost = false;
  public LockState: 'Unlocked' | 'Locked' = 'Unlocked';
  public CoHostIdentities: string[] = [];
  public ParticipantCanShareMap: Record<string, boolean> = {};
  public WaitingRoomEntries: WaitingRoomEntryInfo[] = [];
  private meetingParticipants: MeetingParticipantInfo[] = [];
  private waitingRoomPollTimer: ReturnType<typeof setInterval> | null = null;
  private pendingRecordingStartAfterConsent = false;
  private promotedCoHostLive = false;
  private pausedMediaForConsent: { Mic: boolean; Cam: boolean; Screen: boolean } | null = null;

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
  /**
   * Show the turn-taking panel (floor holder, hand-offs, backchannels, loop cap) and per-agent mode pickers. Off by
   * default: agents take turns with the model-native default, so the legacy "Turns" pill, its polling and the per-agent
   * "Default turn mode" / "Default addressing" pickers appear only when a host opts in.
   */
  @Input() public EnableTurnTaking = false;
  /** How often the turn-taking panel refreshes, in ms (clamped to a sensible minimum). */
  @Input() public TurnPollIntervalMs = TURN_POLL_DEFAULT_INTERVAL_MS;
  /** Resolve the connection automatically on init. */
  @Input() public AutoStart = true;

  // ── In-room agent management ─────────────────────────────────────────────────────
  /**
   * Show the in-room "AI Agents" panel to add/remove agents. Offered in every live room (`'agent'` and `'join'` modes —
   * a meeting the user joined can bring agents in mid-call), never in the `'preview'` room, which has no server.
   */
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
  /**
   * Target agents the user can ADD in-room. The host (e.g. the Explorer resource) normally supplies these; when it supplies
   * none, the room loads the active agents itself the first time the panel opens.
   */
  @Input() public AvailableAgents: MeetAgentOption[] = [];

  /** Per-session Realtime MODEL override for the INITIAL agent (from the host's pre-join picker). */
  @Input() public RealtimeModelID: string | null = null;
  /** Per-session VOICE override for the INITIAL agent (from the host's pre-join picker). */
  @Input() public RealtimeVoice: string | null = null;
  /** The avatar that comes with the INITIAL agent's picked voice (its `AvatarID`), or `null` for the agent's own. */
  @Input() public PreferredAvatarId: string | null = null;
  /**
   * Start the initial agent able to bring a person, a phone number or another agent into this same room (a "transfer to a human"
   * that the visitor never leaves the room for). Honoured only when the server has handoff configured; otherwise ignored.
   */
  @Input() public EnableHandoff = false;
  /**
   * Whether the user may always pick a Realtime model in the in-room "Add an agent" control (otherwise the model picker
   * shows only when there is a real choice of models). The HOST computes this (the `Realtime: Advanced Session Controls`
   * authorization) and passes it down — this generic component never evaluates authorizations itself. The voice picker
   * is offered to everyone whenever there are voices.
   */
  @Input() public CanPickModelVoice = false;
  /**
   * Active Realtime models + their voices, supplied by the host (for the add-agent pickers). When the host supplies none,
   * the room loads them itself the first time the "AI Agents" panel opens.
   */
  @Input() public AvailableModels: RealtimeModelVoices[] = [];

  // ── MJ Meet 2.0: shell, overlay coordinator, invite, AI Memory, agent behavior ────────────────────
  /** Show the `← Explorer` pill at the top-left of the room's top bar (emits {@link ExplorerBackRequested}). */
  @Input() public ShowExplorerBack = false;
  /** The label of the `← Explorer` pill. */
  @Input() public ExplorerBackLabel = 'Explorer';
  /** When the call started (drives the top-bar elapsed timer and AI Memory timestamps); defaults to the meeting's `StartedAt`. */
  @Input() public CallStartedAt: Date | string | null = null;
  /** Show the right drawer's AI Memory tab. */
  @Input() public ShowMemoryDrawerTab = true;
  /**
   * How the INITIAL agent behaves (`on_cue` speaks when named, `silent_scribe` takes notes only, `co_host` is a proactive
   * partner). Maps onto the bridge's turn-taking settings unless the host also gave an explicit {@link TurnMode} /
   * {@link TurnAddressing}. `null` keeps the server's default turn-taking.
   */
  @Input() public BehaviorMode: MeetAgentBehaviorMode | null = null;
  /**
   * The meeting's details when the host already holds them (e.g. the Explorer resource loaded the meeting). The room
   * otherwise reads them from `MJ: Meetings` when {@link MeetingID} is set.
   */
  @Input()
  public set Meeting(details: MJMeetRoomMeetingDetails | null) {
    this.hostMeetingDetails = details;
  }
  public get Meeting(): MJMeetRoomMeetingDetails | null {
    return this.hostMeetingDetails ?? this.hydratedMeetingDetails;
  }
  /** MJ records this meeting is about, shown as chips at the top of the AI Memory drawer (merged with the meeting's source record). */
  @Input() public LinkedRecords: readonly MeetLinkedRecord[] = [];
  /** Actions agents proposed during the call, awaiting a human's approval in the AI Memory drawer. */
  @Input() public ProposedActions: readonly MeetProposedAction[] = [];
  /**
   * Decisions already made on proposals in this meeting (persisted by the host), so after a reload an executed action
   * shows as Approved — never Pending again — and a dismissed one stays hidden.
   */
  @Input() public set ProposalDecisions(value: MeetProposalDecisions | null) {
    this._proposalDecisions = value;
    for (const id of value?.Dismissed ?? []) {
      this.dismissedProposalIds.add(id.trim().toLowerCase());
    }
    for (const id of value?.Approved ?? []) {
      this.executedProposalIds.add(id.trim().toLowerCase());
      this.proposalStates.set(id.trim().toLowerCase(), { Status: 'Approved', Error: null });
    }
    this.cdr.markForCheck();
  }
  public get ProposalDecisions(): MeetProposalDecisions | null {
    return this._proposalDecisions;
  }
  private _proposalDecisions: MeetProposalDecisions | null = null;
  /**
   * Runs an approved proposed action (e.g. through an MJ Action) and acknowledges it. An action is reported approved
   * ONLY when this returns `{ Success: true }`. Without one, approval is unavailable: the drawer disables Approve and
   * explains why, and nothing is ever shown as saved to MJ.
   */
  @Input() public ProposedActionExecutor: ((action: MeetProposedAction) => Promise<{ Success: boolean; ErrorMessage?: string }>) | null = null;
  /** The explanation shown when no {@link ProposedActionExecutor} is wired. */
  public readonly ProposedActionUnavailableMessage = PROPOSED_ACTION_UNAVAILABLE_MESSAGE;
  /** Host-supplied Decisions & Notes entries; the room adds agents' chat messages and {@link PushMemoryNote} entries. */
  @Input() public MemoryNotes: readonly MeetMemoryNote[] = [];
  /**
   * Delivers one invite from the Invite People dialog (e.g. through MJ Communication). Without one, the dialog adds
   * teammates to the meeting roster and emails external guests a magic link through the meeting API.
   */
  @Input() public InviteSender: MeetInviteDispatcher | null = null;

  /** The user clicked the `← Explorer` pill (the host minimizes the call, e.g. to a picture-in-picture). */
  @Output() public ExplorerBackRequested = new EventEmitter<void>();
  /** One invite from the Invite People dialog was delivered (or failed). */
  @Output() public InviteDelivered = new EventEmitter<MeetInviteDeliveryRow>();
  /** A linked-record chip in the AI Memory drawer was clicked (the host opens the record). */
  @Output() public LinkedRecordOpened = new EventEmitter<MeetLinkedRecord>();
  /** A proposed action was approved (after {@link ProposedActionExecutor} succeeded, when there is one). */
  @Output() public ProposedActionApproved = new EventEmitter<MeetProposedAction>();
  /** A proposed action was dismissed. */
  @Output() public ProposedActionDismissed = new EventEmitter<MeetProposedAction>();
  /**
   * A structured AI Memory update arrived live on {@link MEET_MEMORY_TOPIC} (a proposed action or a decision / note an
   * agent published). The room already shows it; the host may persist or forward it.
   */
  @Output() public MemoryUpdateReceived = new EventEmitter<MeetMemoryFeedUpdate>();
  /** The host paused or resumed an AI agent from the People & AI drawer or an agent tile. */
  @Output() public AgentPauseChanged = new EventEmitter<MJMeetAgentPauseChangedEvent>();

  /** The behavior presets offered when adding an agent (On Cue / Silent Scribe / Co-Host). */
  public readonly BehaviorPresets = MEET_AGENT_BEHAVIOR_PRESETS;
  /** The behavior chosen for the next agent added in-room. */
  public AddBehaviorMode: MeetAgentBehaviorMode = DEFAULT_MEET_AGENT_BEHAVIOR_MODE;
  /** Whether the add-agent form's collapsible Model & voice tuning section is open. */
  public ShowModelVoiceTuning = false;
  /**
   * LiveKit identities of the agents whose voice the user muted in THIS room (a local audio mute — the agent keeps
   * listening and taking notes; it is not paused server-side).
   */
  public PausedAgentIdentities: string[] = [];

  /** The coordinated overlay state (one drawer tab, one popover, one modal) shared with the inner room. */
  private overlay: MeetOverlayCoordinatorState = CreateMeetOverlayState();
  /** Meeting details the host gave through {@link Meeting}. */
  private hostMeetingDetails: MJMeetRoomMeetingDetails | null = null;
  /** Meeting details read from `MJ: Meetings` by {@link HydrateChatArchive}. */
  private hydratedMeetingDetails: MJMeetRoomMeetingDetails | null = null;
  /** The roster agent whose tuning hint is showing (its session bridge id). */
  private focusedAgentBridgeId: string | null = null;
  /** In-room state of proposed actions, by lower-cased action id. */
  private proposalStates = new Map<string, { Status: MeetProposedActionView['Status']; Error: string | null }>();
  /** Proposed actions the user dismissed, by lower-cased action id. */
  private dismissedProposalIds = new Set<string>();
  /** Proposed actions already executed, by lower-cased id: approving one again never runs the executor twice. */
  private executedProposalIds = new Set<string>();
  /** Proposed actions an agent published live on {@link MEET_MEMORY_TOPIC}. */
  private capturedProposals: MeetProposedAction[] = [];
  /** Decisions & Notes entries captured in this room (agents' chat messages, {@link PushMemoryNote}). */
  private capturedNotes: MeetMemoryNote[] = [];
  /** When the last whiteboard snapshot was saved to the meeting's memory. */
  private lastWhiteboardSavedAt: Date | null = null;
  /** The newest unsaved meeting-board snapshot (`null` = nothing pending). */
  private whiteboardDirtyJson: string | null = null;
  /**
   * Monotonic board revision, bumped on every local change. A save (auto or manual) captures the revision it saved and
   * clears the dirty state only if no newer revision arrived while it was in flight.
   */
  private whiteboardRevision = 0;
  /**
   * Run by the core room's Leave (the dock's Leave included) BEFORE it disconnects: by then the core room has flushed
   * the board's sync debounce into {@link OnWhiteboardDirty}, so this persists the very last revision.
   */
  public readonly BeforeRoomLeave = async (): Promise<void> => {
    await this.FlushWhiteboardAutosave();
  };
  /** The pending auto-save timer. */
  private whiteboardAutosaveTimer: ReturnType<typeof setTimeout> | null = null;
  /** The in-flight auto-save, so a flush never races a second save of the same board. */
  private whiteboardFlush: Promise<{ ArtifactID: string; VersionID: string } | null> | null = null;
  /** The artifact the meeting board auto-saves into, and its latest version number. */
  private autosaveArtifact: { ArtifactID: string; VersionNumber: number } | null = null;
  /** Whether the recording-storage readiness check has been requested for this room. */
  private recordingStorageRequested = false;
  /** Memo for {@link AgentBehaviorModes} (rebuilt when the roster array changes). */
  private agentBehaviorModesMemo: { Roster: AgentInRoom[]; Modes: Record<string, MeetAgentBehaviorMode> } | null = null;

  /** The open right-drawer tab (`none` / `memory` / `people` / `chat`). */
  public get ActiveDrawer(): MeetDrawerTab {
    return this.overlay.ActiveDrawer;
  }

  /** The open modal (`none` / `invite` / `schedule`). */
  public get ActiveModal(): MeetModal {
    return this.overlay.ActiveModal;
  }

  /** The coordinated overlay state this binding and the inner room share. */
  public get OverlayState(): Readonly<MeetOverlayCoordinatorState> {
    return this.overlay;
  }

  /**
   * Advances the ONE coordinated overlay state for the whole room (inner room and this binding): opening a drawer tab
   * swaps the right drawer's content, opening a popover or modal closes the others, `Escape` closes the top-most layer.
   * With a live inner room the action goes through the room (which owns the popovers) and this binding mirrors its state,
   * so Devices, Invite, AI Memory, People & AI and Chat never stack.
   */
  public DispatchOverlay(action: MeetOverlayAction): void {
    const room = this.roomComponent;
    if (room) {
      room.DispatchOverlay(action);
      this.applyOverlay(room.OverlayState);
      return;
    }
    this.applyOverlay(ReduceMeetOverlayState(this.overlay, action));
  }

  /** The inner room changed its drawer tab through its own controls. */
  public OnActiveDrawerChange(tab: MeetDrawerTab): void {
    this.applyOverlay({ ...this.overlay, ActiveDrawer: tab });
  }

  /** The inner room changed its modal through its own controls (e.g. its `Invite` pill, or `Escape`). */
  public OnActiveModalChange(modal: MeetModal): void {
    this.applyOverlay({ ...this.overlay, ActiveModal: modal });
  }

  /** Mirrors a new overlay state and runs what opening the People & AI tab does. */
  private applyOverlay(next: Readonly<MeetOverlayCoordinatorState>): void {
    const previous = this.overlay;
    if (
      next.ActiveDrawer === previous.ActiveDrawer &&
      next.ActivePopover === previous.ActivePopover &&
      next.ActiveModal === previous.ActiveModal &&
      next.StageMode === previous.StageMode
    ) {
      return;
    }
    this.overlay = { ...next };
    if (next.ActiveDrawer === 'people' && previous.ActiveDrawer !== 'people') {
      this.onPeopleDrawerOpened();
    }
    if (next.ActiveDrawer !== 'people') {
      this.focusedAgentBridgeId = null;
    }
    this.cdr.markForCheck();
  }

  // ── Invite ─────────────────────────────────────────────────────────────────────────
  /** Whether the room's top bar shows its `Invite` pill (a live, resolved room with invites on). */
  public get ShowInvitePill(): boolean {
    return this.EnableInvite && this.Mode !== 'preview' && !!this.ResolvedRoomName;
  }

  /**
   * Whether the room renders its own Invite People dialog: it invites through the meeting (roster + guest links), so it
   * needs a {@link MeetingID}. A room with no meeting only emits {@link InvitePeopleRequested} for its host to handle.
   */
  public get ShowInviteDialog(): boolean {
    return this.ShowInvitePill && !!this.MeetingID;
  }

  /** The dispatcher the Invite People dialog delivers through ({@link InviteSender}, else the meeting API). */
  public get InviteDispatcher(): MeetInviteDispatcher | null {
    return this.InviteSender;
  }

  /** Users already on the meeting's roster, so the dialog's teammate search leaves them out. */
  public get RosterUserIDs(): string[] {
    return this.meetingParticipants.map((p) => p.UserID).filter((id): id is string => !!id);
  }

  /** The meeting's access policy (for the dialog's guest-access note). */
  public get EffectiveAccessPolicy(): MeetingInfo['AccessPolicy'] | null {
    return this.Meeting?.AccessPolicy ?? null;
  }

  /** Whether guests wait in the waiting room (for the dialog's guest-access note). */
  public get EffectiveWaitingRoomEnabled(): boolean {
    return this.Meeting?.WaitingRoomEnabled === true;
  }

  /** Opens the Invite People dialog (the coordinated `invite` modal) and tells the host. */
  public OpenInviteDialog(): void {
    if (this.ShowInviteDialog) {
      this.DispatchOverlay({ Type: 'OpenModal', Modal: 'invite' });
    }
    this.InvitePeopleRequested.emit(this.ResolvedRoomName ?? '');
  }

  /** The inner room's `Invite` pill was clicked; the room already opened the `invite` modal state. */
  public OnRoomInviteRequested(): void {
    if (!this.ShowInviteDialog) {
      // No meeting to invite through: the host handles the request, so the room's invite modal state closes again.
      this.CloseInviteDialog();
    } else if (this.overlay.ActiveModal !== 'invite') {
      this.DispatchOverlay({ Type: 'OpenModal', Modal: 'invite' });
    }
    this.InvitePeopleRequested.emit(this.ResolvedRoomName ?? '');
  }

  /** Closes the Invite People dialog. */
  public CloseInviteDialog(): void {
    if (this.overlay.ActiveModal === 'invite') {
      this.DispatchOverlay({ Type: 'CloseModal' });
    }
  }

  // ── Call timing + meeting details ──────────────────────────────────────────────────
  /** When the call started: the host's {@link CallStartedAt}, else the meeting's `StartedAt`. */
  public get EffectiveCallStartedAt(): Date | string | null {
    return this.CallStartedAt ?? this.Meeting?.StartedAt ?? null;
  }

  /** Applies the meeting details read from `MJ: Meetings`. */
  private applyHydratedMeetingDetails(row: HydratedMeetingRow): void {
    this.hydratedMeetingDetails = {
      StartedAt: row.StartedAt ?? null,
      AccessPolicy: row.AccessPolicy ?? null,
      WaitingRoomEnabled: row.WaitingRoomEnabled ?? null,
      SourceEntityID: row.SourceEntityID ?? null,
      SourceRecordID: row.SourceRecordID ?? null,
    };
  }

  // ── AI Memory drawer ───────────────────────────────────────────────────────────────
  /** The linked-record chips: the host's records plus the meeting's source record (when it isn't among them). */
  public get EffectiveLinkedRecords(): readonly MeetLinkedRecord[] {
    const source = this.meetingSourceRecord();
    if (!source) {
      return this.LinkedRecords;
    }
    const duplicate = this.LinkedRecords.some(
      (r) => r.EntityName.trim().toLowerCase() === source.EntityName.trim().toLowerCase() && UUIDsEqual(r.RecordID, source.RecordID),
    );
    return duplicate ? this.LinkedRecords : [source, ...this.LinkedRecords];
  }

  /** The record the meeting was scheduled from (`SourceEntityID` + `SourceRecordID`), as a chip; `null` when none. */
  private meetingSourceRecord(): MeetLinkedRecord | null {
    const details = this.Meeting;
    if (!details?.SourceEntityID || !details.SourceRecordID) {
      return null;
    }
    const entity = this.ProviderToUse?.Entities?.find((e) => UUIDsEqual(e.ID, details.SourceEntityID));
    if (!entity) {
      return null;
    }
    const label = entity.DisplayName || entity.Name;
    return { EntityName: entity.Name, RecordID: details.SourceRecordID, Label: label, Icon: entity.Icon || null };
  }

  /** Every proposal the room knows: the host's plus those published live, deduped by id. */
  private get allProposedActions(): MeetProposedAction[] {
    return MergeMeetProposedActions(this.ProposedActions, this.capturedProposals);
  }

  /** The proposed actions the drawer shows (not dismissed), with their in-room approval state. */
  public get ProposedActionViews(): MeetProposedActionView[] {
    return this.allProposedActions
      .filter((a) => !this.dismissedProposalIds.has(proposalKey(a.ID)))
      .map((a) => {
        const state = this.proposalStates.get(proposalKey(a.ID));
        return { ...a, Status: state?.Status ?? 'Pending', Error: state?.Error ?? null };
      });
  }

  /** How many proposed actions still await a decision (the AI Memory tab's badge). */
  public get PendingProposalCount(): number {
    return this.ProposedActionViews.filter((a) => a.Status === 'Pending' || a.Status === 'Failed').length;
  }

  /** Approves a proposed action: runs it through {@link ProposedActionExecutor} when there is one, then emits. */
  public async ApproveProposedAction(view: MeetProposedActionView): Promise<void> {
    const action = this.allProposedActions.find((a) => proposalKey(a.ID) === proposalKey(view.ID));
    const key = action ? proposalKey(action.ID) : '';
    // In flight or already executed: never run the executor (and never save the task) a second time.
    if (!action || this.proposalStates.get(key)?.Status === 'Approving' || this.executedProposalIds.has(key)) {
      return;
    }
    this.setProposalState(action.ID, 'Approving', null);
    try {
      if (!this.ProposedActionExecutor) {
        // Never report a saved MJ action that nothing executed.
        this.setProposalState(action.ID, 'Failed', PROPOSED_ACTION_UNAVAILABLE_MESSAGE);
        return;
      }
      const result = await this.ProposedActionExecutor(action);
      if (!result?.Success) {
        this.setProposalState(action.ID, 'Failed', result.ErrorMessage ?? 'The action could not be completed.');
        return;
      }
      this.executedProposalIds.add(key);
      this.setProposalState(action.ID, 'Approved', null);
      this.ProposedActionApproved.emit(action);
    } catch (err) {
      this.setProposalState(action.ID, 'Failed', err instanceof Error ? err.message : String(err));
    }
  }

  /** Dismisses a proposed action (hides it from the drawer) and tells the host. */
  public DismissProposedAction(view: MeetProposedActionView): void {
    const action = this.allProposedActions.find((a) => proposalKey(a.ID) === proposalKey(view.ID));
    this.dismissedProposalIds.add(proposalKey(view.ID));
    this.proposalStates.delete(proposalKey(view.ID));
    if (action) {
      this.ProposedActionDismissed.emit(action);
    }
    this.cdr.markForCheck();
  }

  private setProposalState(id: string, status: MeetProposedActionView['Status'], error: string | null): void {
    this.proposalStates.set(proposalKey(id), { Status: status, Error: error });
    this.cdr.markForCheck();
  }

  /**
   * A structured AI Memory message arrived on {@link MEET_MEMORY_TOPIC}. Only the server or an agent bot may publish
   * memory (a person's client cannot inject proposals); valid updates join the drawer and are re-emitted to the host.
   */
  private handleMemoryFeedMessage(msg: LiveKitDataMessage): void {
    const sender = msg.FromIdentity?.trim() ?? '';
    if (sender && !IsAgentParticipantIdentity(sender)) {
      return;
    }
    const update = ParseMeetMemoryFeedMessage(msg.Text, msg.FromDisplayName ?? null);
    if (!update) {
      return;
    }
    if (update.Kind === 'proposed-action') {
      this.capturedProposals = MergeMeetProposedActions(this.capturedProposals, [update.Action]);
      this.cdr.markForCheck();
    } else {
      this.PushMemoryNote(update.Note);
    }
    this.MemoryUpdateReceived.emit(update);
  }

  /** The live Decisions & Notes timeline: the host's notes plus the room's captured ones, oldest first, deduped by id. */
  public get MemoryTimeline(): MeetMemoryNote[] {
    const byId = new Map<string, MeetMemoryNote>();
    for (const note of [...this.MemoryNotes, ...this.capturedNotes]) {
      if (!byId.has(note.ID)) {
        byId.set(note.ID, note);
      }
    }
    return [...byId.values()].sort((a, b) => new Date(a.At).getTime() - new Date(b.At).getTime());
  }

  /** Adds an entry to the live Decisions & Notes timeline (an entry with an id already shown is ignored). */
  public PushMemoryNote(note: MeetMemoryNote): void {
    if (this.capturedNotes.some((n) => UUIDsEqual(n.ID, note.ID))) {
      return;
    }
    this.capturedNotes = [...this.capturedNotes, note];
    this.cdr.markForCheck();
  }

  /** A chat message reached the room: an AI agent's message joins the AI Memory timeline. */
  public OnRoomChatMessage(message: LiveKitChatMessage): void {
    if (!IsAgentParticipantIdentity(message.SenderIdentity) || !message.Text?.trim()) {
      return;
    }
    this.PushMemoryNote({
      ID: message.ID ?? `chat:${message.SenderIdentity}:${message.Timestamp}`,
      Kind: 'agent',
      Text: message.Text.trim(),
      At: new Date(message.Timestamp),
      Author: message.Sender,
    });
  }

  /** The whiteboard's save-status line (where its snapshots go), or `null` outside a meeting. */
  public get WhiteboardSaveStatusLabel(): string | null {
    if (this.SavingWhiteboardArtifact) {
      return 'Saving to Meeting Memory…';
    }
    if (this.lastWhiteboardSavedAt) {
      return `Saved to Meeting Memory · ${FormatMeetingTimestamp(this.lastWhiteboardSavedAt, { Style: 'time' })}`;
    }
    return this.MeetingID ? 'Saves to Meeting Memory' : null;
  }

  // ── Agent behavior, pause, tune ────────────────────────────────────────────────────
  /**
   * The agents this binding lists in People & AI (bot identities and names), so the room's built-in participants panel
   * leaves them out and every AI participant appears exactly once (with its Mute voice / Tune / Remove actions).
   */
  public get ProjectedAgentKeys(): readonly string[] {
    const keys = this.AgentsInRoom.flatMap((a) => [a.BotIdentity ?? '', a.Name]).filter((k) => k.trim().length > 0);
    const signature = keys.join('\u0000');
    if (this.projectedAgentKeysMemo?.Signature !== signature) {
      // Bot identities are filled in on the existing roster rows, so the memo keys on content, not the array.
      this.projectedAgentKeysMemo = { Signature: signature, Keys: keys };
    }
    return this.projectedAgentKeysMemo.Keys;
  }
  private projectedAgentKeysMemo: { Signature: string; Keys: string[] } | null = null;

  /** Each seated agent's behavior mode, keyed by its LiveKit identity (drives the agent tiles' presence labels). */
  public get AgentBehaviorModes(): Record<string, MeetAgentBehaviorMode> {
    if (this.agentBehaviorModesMemo?.Roster === this.AgentsInRoom) {
      return this.agentBehaviorModesMemo.Modes;
    }
    const modes: Record<string, MeetAgentBehaviorMode> = {};
    for (const agent of this.AgentsInRoom) {
      if (agent.BotIdentity) {
        modes[agent.BotIdentity] = agent.BehaviorMode ?? DEFAULT_MEET_AGENT_BEHAVIOR_MODE;
      }
    }
    this.agentBehaviorModesMemo = { Roster: this.AgentsInRoom, Modes: modes };
    return modes;
  }

  /** The behavior the INITIAL agent runs with: {@link BehaviorMode}, else inferred from {@link TurnMode}. */
  private get initialAgentBehavior(): MeetAgentBehaviorMode {
    return this.BehaviorMode ?? InferMeetAgentBehaviorMode(this.TurnMode);
  }

  /** The turn settings the INITIAL agent starts with: explicit inputs win over the {@link BehaviorMode} mapping. */
  private initialAgentTurnSettings(): { TurnMode?: TurnModeChoice; TurnAddressing?: TurnAddressingChoice } {
    const mapped = this.BehaviorMode ? MapMeetAgentBehaviorToTurnSettings(this.BehaviorMode) : null;
    return {
      TurnMode: this.TurnMode ?? mapped?.TurnMode,
      TurnAddressing: this.TurnAddressing ?? mapped?.TurnAddressing,
    };
  }

  /** Picks the behavior for the next agent added in-room. */
  public OnAddBehaviorSelected(mode: MeetAgentBehaviorMode): void {
    this.AddBehaviorMode = mode;
    this.cdr.markForCheck();
  }

  /** Opens or closes the add-agent form's Model & voice tuning section. */
  public ToggleModelVoiceTuning(): void {
    this.ShowModelVoiceTuning = !this.ShowModelVoiceTuning;
    this.cdr.markForCheck();
  }

  /** A short summary of the add-agent model/voice choice for the collapsed tuning toggle, or `''` for the defaults. */
  public get ModelVoiceTuningSummary(): string {
    const parts: string[] = [];
    if (this.AddModelId) {
      const model = this.AvailableModels.find((m) => UUIDsEqual(m.ModelID, this.AddModelId));
      parts.push(model?.ModelName ?? 'Custom model');
    }
    if (this.AddVoiceOption) {
      parts.push(this.AddVoiceOption.Name || this.AddVoiceOption.ID);
    }
    return parts.join(' · ');
  }

  /** The agent row's second line: its behavior and whether it is paused. */
  public AgentRowMeta(agent: AgentInRoom): string {
    const behavior = GetMeetAgentBehaviorPreset(agent.BehaviorMode ?? DEFAULT_MEET_AGENT_BEHAVIOR_MODE).Label;
    return this.IsAgentPaused(agent.BotIdentity) ? `${behavior} · Voice muted for you` : behavior;
  }

  /** Whether the agent with this LiveKit identity is paused. */
  public IsAgentPaused(identity: string | null | undefined): boolean {
    const wanted = normalizeIdentity(identity);
    return !!wanted && this.PausedAgentIdentities.some((id) => normalizeIdentity(id) === wanted);
  }

  /** Pauses or resumes a roster agent. */
  public ToggleAgentPause(agent: AgentInRoom): void {
    if (agent.BotIdentity) {
      this.setAgentPaused(agent.BotIdentity, !this.IsAgentPaused(agent.BotIdentity));
    }
  }

  /** An agent tile's pause / resume quick action. */
  public OnAgentPauseToggled(event: { Identity: string; Paused: boolean }): void {
    this.setAgentPaused(event.Identity, event.Paused);
  }

  private setAgentPaused(identity: string, paused: boolean): void {
    const wanted = normalizeIdentity(identity);
    const others = this.PausedAgentIdentities.filter((id) => normalizeIdentity(id) !== wanted);
    this.PausedAgentIdentities = paused ? [...others, identity] : others;
    const agent = this.findAgentForIdentity(identity);
    this.AgentPauseChanged.emit({ Identity: identity, Paused: paused, SessionBridgeID: agent?.SessionBridgeID ?? null });
    this.cdr.markForCheck();
  }

  /** Whether the agent's tuning hint is showing. */
  public IsAgentFocused(agent: AgentInRoom): boolean {
    return !!this.focusedAgentBridgeId && UUIDsEqual(this.focusedAgentBridgeId, agent.SessionBridgeID);
  }

  /** Opens (or closes) a roster agent's inline tuning panel in the People & AI tab, seeded with its current behavior. */
  public TuneAgent(agent: AgentInRoom): void {
    const focused = this.IsAgentFocused(agent);
    this.ShowAgentsPanel = true;
    this.focusAgentTuning(focused ? null : agent);
    this.cdr.markForCheck();
  }

  /** An agent tile's Tune quick action: opens People & AI on that agent's tuning panel. */
  public OnAgentTuneRequested(event: { Identity: string }): void {
    const agent = this.findAgentForIdentity(event.Identity);
    this.ShowAgentsPanel = true;
    this.focusAgentTuning(agent ?? null);
    this.cdr.markForCheck();
  }

  /** The behavior chosen in the open tuning panel. */
  public TuneBehaviorMode: MeetAgentBehaviorMode = DEFAULT_MEET_AGENT_BEHAVIOR_MODE;
  /** The Realtime model chosen in the open tuning panel (`null` = the agent's default). */
  public TuneModelId: string | null = null;
  /** The voice chosen in the open tuning panel (`null` = the agent's default). */
  public TuneVoiceOption: RealtimeVoiceOption | null = null;
  /** True while a tuning Apply (stop + restart) is in flight. */
  public ApplyingTuning = false;
  /** Why the last tuning Apply failed, or `null`. */
  public TuneError: string | null = null;
  /**
   * An agent that Tune stopped but could not restart. It no longer has a roster row, so the failure is kept here and
   * rendered as a durable recovery card at the top of People & AI with Retry (same settings) and Dismiss.
   */
  public TuneRecovery: MeetAgentTuneRecovery | null = null;
  /** True while a recovery Retry is in flight. */
  public RetryingTuneRecovery = false;

  /** Whether the tuning panel offers a model choice (same rule as the add form). */
  public get ShowTuneModelPicker(): boolean {
    return ShowMeetModelPicker(this.CanPickModelVoice, this.AvailableModels, true);
  }

  private focusAgentTuning(agent: AgentInRoom | null): void {
    this.focusedAgentBridgeId = agent?.SessionBridgeID ?? null;
    this.TuneBehaviorMode = agent?.BehaviorMode ?? DEFAULT_MEET_AGENT_BEHAVIOR_MODE;
    this.TuneModelId = null;
    this.TuneVoiceOption = null;
    this.TuneError = null;
  }

  /** Picks the behavior in the tuning panel. */
  public OnTuneBehaviorSelected(mode: MeetAgentBehaviorMode): void {
    this.TuneBehaviorMode = mode;
    this.cdr.markForCheck();
  }

  /** Picks the model in the tuning panel (clears the voice: voices belong to a model). */
  public OnTuneModelPicked(modelId: string | null): void {
    this.TuneModelId = modelId;
    this.TuneVoiceOption = null;
    this.cdr.markForCheck();
  }

  /** Picks the voice in the tuning panel. */
  public OnTuneVoicePicked(option: RealtimeVoiceOption | null): void {
    this.TuneVoiceOption = option;
    this.cdr.markForCheck();
  }

  /**
   * Applies the tuning panel to a seated agent. The bridge fixes behavior, model and voice when a session starts, so
   * Apply stops the agent's session and starts a new one with the new settings — the roster row is replaced only when
   * the server confirms each step, and a failure says exactly which step failed.
   */
  public async ApplyAgentTuning(agent: AgentInRoom): Promise<void> {
    if (this.ApplyingTuning || !this.ResolvedRoomName) {
      return;
    }
    this.ApplyingTuning = true;
    this.TuneError = null;
    this.cdr.markForCheck();
    try {
      const coAgentID = await this.resolveCoAgentID();
      if (!coAgentID) {
        this.TuneError = NO_CO_AGENT_MESSAGE;
        return;
      }
      const client = new GraphQLLiveKitClient(this.graphQLProvider);
      if (!(await client.StopAgentRoomSession(agent.SessionBridgeID))) {
        this.TuneError = `Could not restart ${agent.Name}; its current settings are unchanged.`;
        return;
      }
      this.removedBridgeIds.Add(agent.SessionBridgeID);
      this.AgentsInRoom = this.AgentsInRoom.filter((a) => !UUIDsEqual(a.SessionBridgeID, agent.SessionBridgeID));
      await this.restartTunedAgent(client, coAgentID, agent);
    } catch (err) {
      this.TuneError = err instanceof Error ? err.message : String(err);
    } finally {
      this.ApplyingTuning = false;
      this.syncTurnPolling();
      this.cdr.markForCheck();
    }
  }

  /** Starts the tuned agent's new session and seats it, or keeps a durable recovery card when it could not rejoin. */
  private async restartTunedAgent(client: GraphQLLiveKitClient, coAgentID: string, agent: AgentInRoom): Promise<void> {
    const recovery: MeetAgentTuneRecovery = {
      Name: agent.Name,
      TargetAgentID: agent.TargetAgentID,
      BehaviorMode: this.TuneBehaviorMode,
      ModelId: this.TuneModelId,
      Voice: this.TuneVoiceOption,
      Message: '',
    };
    this.focusedAgentBridgeId = null;
    await this.startRecoveredAgent(client, coAgentID, recovery);
  }

  /**
   * Starts an agent with a {@link MeetAgentTuneRecovery}'s settings. Success seats it and clears the recovery card; a
   * failure (re)shows the card with the reason, so the user always sees what failed and can retry.
   */
  private async startRecoveredAgent(client: GraphQLLiveKitClient, coAgentID: string, recovery: MeetAgentTuneRecovery): Promise<void> {
    const behavior = MapMeetAgentBehaviorToTurnSettings(recovery.BehaviorMode);
    const result = await client.StartAgentRoomSession({
      AgentID: coAgentID,
      AgentName: recovery.Name,
      TargetAgentID: recovery.TargetAgentID ?? undefined,
      RealtimeModelID: recovery.ModelId ?? undefined,
      RealtimeVoice: recovery.Voice?.ID ?? undefined,
      PreferredAvatarId: MeetVoiceAvatarId(recovery.Voice) ?? undefined,
      RoomName: this.ResolvedRoomName ?? undefined,
      TurnMode: behavior.TurnMode,
      TurnAddressing: behavior.TurnAddressing,
    });
    if (!result.Success) {
      const message = `${recovery.Name} left to apply the new settings but could not rejoin: ${result.ErrorMessage ?? 'unknown error'}.`;
      this.TuneRecovery = { ...recovery, Message: message };
      this.TuneError = message;
      return;
    }
    this.TuneRecovery = null;
    this.TuneError = null;
    this.AgentsInRoom = [
      ...this.AgentsInRoom,
      {
        SessionBridgeID: result.SessionBridgeID,
        TargetAgentID: recovery.TargetAgentID,
        Name: recovery.Name,
        BotIdentity: result.AgentIdentity?.trim() || null,
        BehaviorMode: recovery.BehaviorMode,
      },
    ];
    this.focusAgentTuning(null);
  }

  /** The recovery card's Retry: starts the agent again with the settings Tune was applying. */
  public async RetryTuneRecovery(): Promise<void> {
    const recovery = this.TuneRecovery;
    if (!recovery || this.RetryingTuneRecovery || !this.ResolvedRoomName) {
      return;
    }
    this.RetryingTuneRecovery = true;
    this.cdr.markForCheck();
    try {
      const coAgentID = await this.resolveCoAgentID();
      if (!coAgentID) {
        this.TuneRecovery = { ...recovery, Message: NO_CO_AGENT_MESSAGE };
        return;
      }
      await this.startRecoveredAgent(new GraphQLLiveKitClient(this.graphQLProvider), coAgentID, recovery);
    } catch (err) {
      this.TuneRecovery = { ...recovery, Message: err instanceof Error ? err.message : String(err) };
    } finally {
      this.RetryingTuneRecovery = false;
      this.syncTurnPolling();
      this.cdr.markForCheck();
    }
  }

  /** Dismisses the recovery card (the agent stays out of the room; it can be added again below). */
  public DismissTuneRecovery(): void {
    this.TuneRecovery = null;
    this.TuneError = null;
    this.cdr.markForCheck();
  }

  // ── Recording availability ─────────────────────────────────────────────────────────
  /** Whether the local user sees a recording control and, when recording can't start, why. */
  public get RecordingAvailability(): MeetRecordingAvailability {
    return ResolveMeetRecordingAvailability({
      EnableRecording: this.EnableRecording,
      IsPreview: this.Mode === 'preview',
      Policy: this.RecordingPolicy,
      CanModerate: this.EffectiveCanModerate,
      StorageStatus: this.RecordingStorageStatus,
      IsRecording: this.IsRecording,
      IsPaused: this.IsRecordingPaused,
    });
  }

  /** Checks once per room whether recording storage is configured, when the local user could record. */
  private ensureRecordingStorageStatus(): void {
    if (this.recordingStorageRequested || !this.EnableRecording || this.Mode === 'preview' || !this.EffectiveCanModerate) {
      return;
    }
    if (this.RecordingPolicy === 'Off') {
      return;
    }
    this.recordingStorageRequested = true;
    void this.CheckRecordingStorageStatus();
  }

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

  /**
   * Whether the agents UI is open. MJ Meet 2.0 has no floating agents popover: agents live in the right drawer's
   * **People & AI** tab, so this reads and drives that drawer tab through the room's overlay coordinator (setting it
   * `true` opens the People & AI tab; `false` closes the drawer when that tab is showing).
   */
  public get ShowAgentsPanel(): boolean {
    return this.ActiveDrawer === 'people';
  }
  public set ShowAgentsPanel(open: boolean) {
    if (open) {
      this.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'people' });
    } else if (this.ActiveDrawer === 'people') {
      this.DispatchOverlay({ Type: 'CloseDrawer' });
    }
  }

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
  /** The avatar that comes with {@link AddVoiceOption} (its `AvatarID`), sent as the added agent's preferred avatar. */
  public AddAvatarId: string | null = null;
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
  /** The provider's agent catalog, loaded on demand (the Realtime co-agent, and targets when the host gave none). */
  private agentCatalog: MeetAgentCatalog | null = null;
  private agentCatalogLoad: Promise<MeetAgentCatalog> | null = null;
  /** Whether the room already tried loading the Realtime models itself (once per component, best-effort). */
  private modelsLoadAttempted = false;
  /** Bridge ids this client removed, so a server listing that still names one (a race) never brings it back. */
  private readonly removedBridgeIds = new UUIDSet();

  /** The inner Generic room — used to trigger the local disconnect when ending/leaving the meeting. */
  @ViewChild(LiveKitRoomComponent) private roomComponent?: LiveKitRoomComponent;

  /** Available agents not already in the room (by target id) — the "Add" picker options. */
  public get AvailableToAdd(): MeetAgentOption[] {
    const present = new Set(this.AgentsInRoom.map((a) => (a.TargetAgentID ?? '').toLowerCase()));
    return this.addableAgents.filter((a) => !present.has(a.ID.toLowerCase()));
  }

  /** @deprecated Use {@link AvailableToAdd}. */
  public get availableToAdd(): MeetAgentOption[] {
    return this.AvailableToAdd;
  }

  /** Whether the in-room "AI Agents" control shows: any live room (agent or joined meeting) with a resolved name. */
  public get ShowAgentManagement(): boolean {
    return this.Mode !== 'preview' && this.EnableAgentManagement && !!this.ResolvedRoomName;
  }

  /**
   * Whether this binding contributes anything to the dock's More popover (agents, invite, share options, host
   * moderation, turn-taking, recording). The More popover is the legacy action strip's home: it never renders as a
   * second toolbar row.
   */
  public get ShowActionStrip(): boolean {
    const hasRoom = !!this.ResolvedRoomName;
    const showInvite = this.EnableInvite && hasRoom;
    const showShare = this.EnableScreenShareControl || this.EffectiveIsHost;
    const canHostModerate = this.EffectiveCanModerate || (this.CanReclaimHost && !this.EffectiveIsHost);
    const showHost = this.EnableHostModeration && canHostModerate && !!this.MeetingID && hasRoom;
    const showTurn = this.EnableTurnTaking && hasRoom;
    return this.ShowAgentManagement || showInvite || showShare || showHost || showTurn || this.RecordingAvailability.ShowSection;
  }

  /** Whether the People & AI drawer shows the host sections (waiting room, host controls). */
  public get ShowHostSections(): boolean {
    return this.EnableHostModeration && this.EffectiveCanModerate && !!this.MeetingID && !!this.ResolvedRoomName;
  }

  /** The agents the add picker offers: the host's list, else the ones the room loaded itself. */
  private get addableAgents(): MeetAgentOption[] {
    return this.AvailableAgents.length ? this.AvailableAgents : (this.agentCatalog?.Targets ?? []);
  }

  /**
   * Opens or closes the People & AI drawer tab (where agents are managed). Opening it loads the agent catalog when the
   * host supplied no agents, the Realtime models, and the room's current agents.
   */
  public ToggleAgentsPanel(): void {
    this.ShowAgentsPanel = !this.ShowAgentsPanel;
    this.cdr.markForCheck();
  }

  /** The People & AI tab opened (from the dock, an agent tile, the More menu or code): load what it shows. */
  private onPeopleDrawerOpened(): void {
    if (!this.AvailableAgents.length && !this.agentCatalog) {
      void this.ensureAgentCatalog().then(() => this.cdr.markForCheck());
    }
    void this.ensureRealtimeModels();
    void this.hydrateAgentsInRoom();
  }

  /**
   * Loads the active Realtime models + voices once when the host supplied none, so even a standalone room offers voices.
   * Best-effort: `GetRealtimeModelVoices` resolves to `[]` on failure, which simply leaves the pickers hidden.
   */
  private async ensureRealtimeModels(): Promise<void> {
    if (this.AvailableModels.length > 0 || this.modelsLoadAttempted || this.Mode === 'preview') {
      return;
    }
    this.modelsLoadAttempted = true;
    const models = await new GraphQLLiveKitClient(this.graphQLProvider).GetRealtimeModelVoices();
    if (models.length > 0 && this.AvailableModels.length === 0) {
      this.AvailableModels = models;
      this.cdr.markForCheck();
    }
  }

  /** Records the agent chosen in the in-room add picker; a model choice the new agent forbids is dropped. */
  public OnAddTargetSelected(agentID: string | null): void {
    this.AddTargetId = agentID;
    this.AddError = null;
    if (!this.SelectedAddAgentAllowsModelOverride && this.AddModelId) {
      this.OnAddModelPicked(null);
      this.OnAddVoicePicked(null);
    }
    this.cdr.markForCheck();
  }

  /** Whether the agent chosen in the add picker lets the user pick its Realtime model (`AllowModelOverride !== false`). */
  public get SelectedAddAgentAllowsModelOverride(): boolean {
    if (!this.AddTargetId) {
      return true;
    }
    return this.addableAgents.find((a) => UUIDsEqual(a.ID, this.AddTargetId))?.AllowModelOverride !== false;
  }

  /** The add picker's chosen agent's configured Realtime model, so "Default model" offers its voices; `null` when none. */
  public get AddTargetDefaultModelId(): string | null {
    const id = this.AddTargetId;
    return id ? (this.addableAgents.find((a) => UUIDsEqual(a.ID, id))?.DefaultModelId ?? null) : null;
  }

  /** Whether the add-agent model picker shows (see {@link ShowMeetModelPicker}). */
  public get ShowAddModelPicker(): boolean {
    return ShowMeetModelPicker(this.CanPickModelVoice, this.AvailableModels, this.SelectedAddAgentAllowsModelOverride);
  }

  /**
   * Voices for the model chosen in the add-agent picker; with "Default model", the chosen agent's configured model's
   * voices (else the first model's), so a voice can be picked without choosing a model first.
   */
  public get AddVoices(): RealtimeVoiceOption[] {
    return MeetVoicesForModel(this.AvailableModels, this.AddModelId, this.AddTargetDefaultModelId);
  }

  /** Records the add-agent MODEL choice (`null` = "Default model"); clears the voice and its avatar. */
  public OnAddModelPicked(modelId: string | null): void {
    this.AddModelId = modelId;
    this.OnAddVoicePicked(null);
  }

  /**
   * Records the add-agent VOICE choice: the option itself (two personas can share a voice id, so the option — not the id
   * — says which one is picked), its voice id, and the avatar that comes with it.
   */
  public OnAddVoicePicked(option: RealtimeVoiceOption | null): void {
    this.AddVoiceOption = option;
    this.AddVoice = option?.ID ?? null;
    this.AddAvatarId = MeetVoiceAvatarId(option);
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link AddVoices}. */
  public get addVoices(): RealtimeVoiceOption[] {
    return this.AddVoices;
  }

  /** Records the add-agent MODEL choice; clears the voice so it can't outlive a model switch. */
  public OnAddModelChange(event: Event): void {
    this.OnAddModelPicked((event.target as HTMLSelectElement).value || null);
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
    this.OnAddVoicePicked(this.AddVoices[(event.target as HTMLSelectElement).selectedIndex - 1] ?? null);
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
  /**
   * Whether this room is the foreground meeting surface (@see LiveKitRoomComponent.ShortcutsActive). Hosts that keep
   * the room mounted while minimized or in a background tab set this `false` so no shortcut (hold-`Space` push-to-talk,
   * `M`, `V`, ...) can open the microphone or camera from unrelated activity.
   */
  @Input() public ShortcutsActive = true;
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
  /**
   * Master switch for the server-authorized recording control (composite egress). On by default: whether a recording
   * control actually shows is decided per user by {@link RecordingAvailability} — hosts and co-hosts only, never in the
   * preview room, never when `RecordingPolicy` is `Off`, and with a stated reason (instead of a missing button) when
   * the server's recording storage is not configured. Set `false` for contexts that must never record.
   */
  @Input() public EnableRecording = true;
  /** @see LiveKitRoomComponent.E2EEPassphrase */
  @Input() public E2EEPassphrase: string | null = null;
  /** @see LiveKitRoomComponent.E2EEWorker */
  @Input() public E2EEWorker: Worker | null = null;
  /** @see LiveKitRoomComponent.RoomOptions */
  @Input() public RoomOptions?: RoomOptions;
  /** Enables normalized `0..1` SVG annotations over shared screens. */
  @Input() public EnableAnnotations = true;
  /** Renders the interactive screen-share zoom/pan & annotation stage when a share is active. */
  @Input() public EnableScreenShareStage = true;
  /** Initial room screen-share policy before host broadcasts an update. */
  @Input() public InitialSharePolicy: LiveKitSharePolicy = 'Everyone';
  /** Initial annotation lock permission before host broadcasts an update. */
  @Input() public InitialAllowAnnotations = true;
  /** Enable live captions dock & server STT toggle. */
  @Input() public ShowCaptions = true;
  /** Enable floating emoji burst reactions tray. */
  @Input() public ShowReactions = true;
  /** Enable chronological FIFO Raise-Hand button. */
  @Input() public ShowHandRaiseControl = true;
  /** Enable `MJ: Files` attachments inside meeting chat. */
  @Input() public EnableFileUploads = true;
  /** Initial meeting chat permission policy (`Everyone` | `HostOnly` | `Disabled`). */
  @Input() public InitialChatPolicy: MJMeetingEntity['ChatPolicy'] = 'Everyone';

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
  /** Emitted when the room's screen-share policy (`Everyone` | `HostOnly`) updates. */
  @Output() public SharePolicyChanged = new EventEmitter<LiveKitSharePolicy>();
  /** Emitted when the room's `AllowAnnotations` lock updates. */
  @Output() public AllowAnnotationsChanged = new EventEmitter<boolean>();
  /** Emitted when `Meeting.ChatPolicy` changes. */
  @Output() public ChatPolicyChanged = new EventEmitter<MJMeetingEntity['ChatPolicy']>();
  /** Emitted when captions start, update, or emit a WebVTT sidecar. */
  @Output() public CaptionsStateChanged = new EventEmitter<{
    Enabled: boolean;
    TranscriptID: string | null;
    CaptionsFileID: string | null;
  }>();
  /** Emitted after saving a whiteboard snapshot into `MJ: Artifacts` + `MJ: Artifact Versions`. */
  @Output() public WhiteboardArtifactSaved = new EventEmitter<{
    ArtifactID: string;
    VersionID: string;
    Name: string;
  }>();
  /** Emitted when a user picks a persistent `MJ: Files` attachment in meeting chat. */
  @Output() public ChatFileSelected = new EventEmitter<File>();
  /** Emitted when a user clicks an attached file chip in meeting chat. */
  @Output() public ChatAttachmentDownload = new EventEmitter<LiveKitChatAttachment>();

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

  /** Current room screen-share permission policy (`Everyone` | `HostOnly`). */
  public SharePolicy: LiveKitSharePolicy = 'Everyone';
  /** Current meeting-level chat policy (`Everyone` | `HostOnly` | `Disabled`). */
  public ChatPolicy: MJMeetingEntity['ChatPolicy'] = 'Everyone';
  /** Whether server-backed live captions are currently active. */
  public CaptionsEnabled = false;
  /** Whether WebVTT sidecar finalization is currently in progress. */
  public CaptionsFinalizing = false;
  /** Persisted `MJ: Transcripts.ID` linked to the meeting. */
  public TranscriptID: string | null = null;
  /** Persisted WebVTT `MJ: Files.ID` linked to the meeting. */
  public CaptionsFileID: string | null = null;
  /** True while saving a whiteboard snapshot to `MJ: Artifacts`. */
  public SavingWhiteboardArtifact = false;
  /** Staged `MJ: Files` attachment descriptors queued for next chat message. */
  public PendingChatAttachments: LiveKitChatAttachment[] = [];
  /** Whether newly started local screen shares capture tab/system audio (`Track.Source.ScreenShareAudio`). */
  public IncludeScreenShareAudio = false;
  /** Encoder `contentHint` applied to newly started local screen shares (`'detail'` or `'motion'`). */
  public ScreenShareContentHint: DisplayCaptureContentHint = 'detail';
  /** Active zoom mode (`'fit'` or `'100%'` pan) on the shared screen stage. */
  public ScreenShareZoomMode: MediaStageScreenShareZoomMode = 'fit';
  /** Whether the screen-share presentation stage is temporarily minimized. */
  public ScreenShareStageCollapsed = false;
  /** Whether the screen-share takeover confirmation dialog is currently open. */
  public ShowTakeoverDialog = false;
  /** Display name of the participant whose screen share would be replaced on takeover. */
  public TakeoverSharerName = 'Another participant';
  /** Current normalized SVG annotation state synced over `mj.annotate`. */
  public AnnotationState: LiveKitAnnotationRoomState = { AllowAnnotations: true, Strokes: [], Lasers: [] };
  /** Intrinsic shared screen video width for aspect-aware SVG projection (0 when unknown). */
  public ScreenShareMediaWidth = 0;
  /** Intrinsic shared screen video height for aspect-aware SVG projection (0 when unknown). */
  public ScreenShareMediaHeight = 0;

  private takeoverApproved = false;
  private applyingShareOptions = false;
  private hadActiveScreenShare = false;
  private cachedSharerIdentity: string | null = null;
  private cachedSharerMediaParticipant: MediaParticipant | null = null;

  private get effectiveConsentIdentity(): string {
    return this.LocalIdentityOverride || this.CurrentState?.Local?.Identity || 'local';
  }

  /** True when blocking recording consent has either been accepted or is not required before joining the room. */
  public get CanAutoConnectRoom(): boolean {
    if (this.Mode === 'preview') {
      return true;
    }
    if (this.RecordingConsentVisible || this.RecordingConsentDeclinedForRoom) {
      return false;
    }
    const room = this.ResolvedRoomName ?? this.RoomName ?? '';
    const identity = this.effectiveConsentIdentity;
    const needsConsent = this.recordingPolicyService.RequiresBlockingConsent(this.RecordingPolicy, this.IsRecording, room, identity);
    return !needsConsent || this.RecordingConsentAcceptedForRoom;
  }

  /** Effective host flag combining `[IsHost]` input and room role metadata. */
  public get EffectiveIsHost(): boolean {
    return this.IsHost || this.CurrentState?.Local?.Role === 'host';
  }

  /** Effective Co-Host flag combining `[IsCoHost]` input and live `RoleUpdated` moderation broadcasts. */
  public get EffectiveIsCoHost(): boolean {
    return this.IsCoHost || this.promotedCoHostLive;
  }

  /** True when the local caller holds Host or Co-Host moderation privileges. */
  public get EffectiveCanModerate(): boolean {
    return this.EffectiveIsHost || this.EffectiveIsCoHost;
  }

  /** Active LiveKit room controller forwarded to host moderation controls. */
  public get ActiveController(): ILiveKitRoomController | null {
    return this.roomComponent?.Controller ?? null;
  }

  /** True when the local caller is allowed to send chat under {@link ChatPolicy}. */
  public get CanSendChat(): boolean {
    if (this.ChatPolicy === 'Disabled') {
      return false;
    }
    if (this.ChatPolicy === 'HostOnly') {
      return this.EffectiveIsHost;
    }
    return true;
  }

  /** Local participant identity fallback for annotation authorship. */
  public get LocalParticipantIdentity(): string {
    return this.CurrentState?.Local?.Identity ?? 'local';
  }

  /** True when the local participant is actively sharing their screen. */
  public get LocalIsScreenSharing(): boolean {
    return this.CurrentState?.LocalMedia.ScreenShareEnabled ?? false;
  }

  /** True when the local participant is allowed to start a screen share under {@link SharePolicy}. */
  public get CanLocalShareScreen(): boolean {
    return CanParticipantShareScreen(this.SharePolicy, this.EffectiveIsHost);
  }

  /** Active remote participant sharing a screen, if any. */
  public get ActiveRemoteScreenSharer(): LiveKitParticipantView | null {
    return this.CurrentState?.Remote.find((p) => p.IsScreenSharing) ?? null;
  }

  /** Active screen-sharing participant (remote preferred, else local). */
  public get ActiveScreenSharer(): LiveKitParticipantView | null {
    const remote = this.ActiveRemoteScreenSharer;
    if (remote) {
      return remote;
    }
    return this.CurrentState?.Local?.IsScreenSharing ? this.CurrentState.Local : null;
  }

  /** Stage surfaces list containing the active screen share surface. */
  public get ScreenShareStageSurfaces(): readonly MediaStageSurface[] {
    const sharer = this.ActiveScreenSharer;
    if (!sharer) {
      return [];
    }
    return [
      {
        Key: `share:${sharer.Identity}`,
        Label: `${sharer.DisplayName}'s screen`,
        Placement: 'stage',
        IsScreenShare: true,
      },
    ];
  }

  /** Stable `MediaParticipant` wrapper for {@link ActiveScreenSharer} (avoids reattaching video tracks). */
  public get ActiveScreenSharerMediaParticipant(): MediaParticipant | null {
    const sharer = this.ActiveScreenSharer;
    if (!sharer) {
      this.cachedSharerIdentity = null;
      this.cachedSharerMediaParticipant = null;
      return null;
    }
    if (this.cachedSharerIdentity === sharer.Identity && this.cachedSharerMediaParticipant) {
      return this.cachedSharerMediaParticipant;
    }
    const converted = ToMediaParticipant(sharer);
    this.cachedSharerIdentity = sharer.Identity;
    this.cachedSharerMediaParticipant = { ...converted, PreferredVideo: 'screen' };
    return this.cachedSharerMediaParticipant;
  }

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
  /** Whether a recording is currently in progress (also bindable by late joiners from server meeting state). */
  @Input() public IsRecording = false;

  /** @deprecated Use {@link IsRecording}. */
  public get isRecording() {
    return this.IsRecording;
  }
  /** @deprecated Use {@link IsRecording}. */
  public set isRecording(value) {
    this.IsRecording = value;
  }
  /** Whether recording is currently paused between ordered segments while the room stays alive. */
  public IsRecordingPaused = false;
  /** Capture mode selected by the host for cloud recording (`Composite` or `AudioOnly`). */
  public RecordingMode: LiveKitRecordingMode = 'Composite';
  /** Current 1-based recording segment ordinal active or last paused. */
  public RecordingSegmentIndex = 0;
  /** Diagnostic storage account readiness check fetched for host recording controls. */
  public RecordingStorageStatus: LiveKitRecordingStorageStatus | null = null;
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
    this.ensureRecordingStorageStatus();
    if (state.SharePolicy !== undefined) {
      this.SharePolicy = state.SharePolicy;
    }
    if (state.AllowAnnotations !== undefined && state.AllowAnnotations !== this.AnnotationState.AllowAnnotations) {
      this.AnnotationState = { ...this.AnnotationState, AllowAnnotations: state.AllowAnnotations };
    }
    const sharer = state.Remote.find((p) => p.IsScreenSharing) ?? (state.Local?.IsScreenSharing ? state.Local : null);
    if (this.hadActiveScreenShare && !sharer) {
      this.AnnotationState = { ...this.AnnotationState, Strokes: [], Lasers: [] };
      this.ScreenShareZoomMode = 'fit';
      this.ScreenShareStageCollapsed = false;
    }
    this.hadActiveScreenShare = sharer !== null;
    this.StateChanged.emit(state);
  }

  /** Validates whether an inbound `mj.moderation` packet originates from the server or an authorized Host/Co-Host. */
  private isAuthorizedModerationSender(fromIdentity: string | undefined): boolean {
    const trimmed = fromIdentity?.trim() ?? '';
    // Server-originated RoomServiceClient.sendData packets arrive with empty/undefined FromIdentity.
    if (!trimmed) {
      return true;
    }
    const normalized = trimmed.toLowerCase();
    if (this.EffectiveIsHost && normalized === this.LocalParticipantIdentity.trim().toLowerCase()) {
      return true;
    }
    const remoteSender = this.CurrentState?.Remote.find(
      (p) => p.Identity.trim().toLowerCase() === normalized,
    );
    if (remoteSender?.Role === 'host') {
      return true;
    }
    return this.CoHostIdentities.some((id) => id.trim().toLowerCase() === normalized);
  }

  /** Processes inbound data-channel packets for `mj.roomState`, `mj.annotate`, and `mj.moderation`. */
  public OnRoomDataReceived(msg: LiveKitDataMessage): void {
    this.DataReceived.emit(msg);
    if (msg.Topic === MEET_MEMORY_TOPIC) {
      this.handleMemoryFeedMessage(msg);
      return;
    }
    if (msg.Topic === LIVEKIT_MODERATION_TOPIC) {
      if (!this.isAuthorizedModerationSender(msg.FromIdentity)) {
        return;
      }
      try {
        const mod = JSON.parse(msg.Text) as {
          Action?: string;
          TargetIdentity?: string;
          RequestedBy?: string;
          RequestedByIdentity?: string;
          Role?: string;
        };
        if (
          mod.Action === 'RequestUnmute' &&
          Boolean(mod.TargetIdentity) &&
          mod.TargetIdentity!.trim().toLowerCase() === this.LocalParticipantIdentity.trim().toLowerCase()
        ) {
          this.UnmutePromptFrom = mod.RequestedBy || mod.RequestedByIdentity || 'The host';
          this.cdr.markForCheck();
        } else if (mod.Action === 'RecordingStarted') {
          // Another moderator changed the recording: any egress this client cached is no longer authoritative.
          this.currentEgressId = null;
          this.IsRecording = true;
          this.IsRecordingPaused = false;
          this.RecordingConsentAcceptedForRoom = false;
          void this.evaluateRecordingConsent(true);
        } else if (mod.Action === 'RecordingPaused') {
          this.currentEgressId = null;
          this.IsRecording = false;
          this.IsRecordingPaused = true;
          this.cdr.markForCheck();
        } else if (mod.Action === 'RecordingResumed') {
          this.currentEgressId = null;
          this.IsRecording = true;
          this.IsRecordingPaused = false;
          this.cdr.markForCheck();
        } else if (mod.Action === 'RecordingStopped') {
          this.currentEgressId = null;
          this.IsRecording = false;
          this.IsRecordingPaused = false;
          this.RecordingConsentVisible = false;
          this.pausedMediaForConsent = null;
          this.cdr.markForCheck();
        } else if (mod.Action === 'RoleUpdated' && mod.TargetIdentity) {
          const targetNorm = mod.TargetIdentity.trim().toLowerCase();
          if (mod.Role === 'CoHost') {
            if (!this.CoHostIdentities.some((id) => id.trim().toLowerCase() === targetNorm)) {
              this.CoHostIdentities = [...this.CoHostIdentities, targetNorm];
            }
          } else {
            this.CoHostIdentities = this.CoHostIdentities.filter((id) => id.trim().toLowerCase() !== targetNorm);
          }
          if (targetNorm === this.LocalParticipantIdentity.trim().toLowerCase()) {
            this.promotedCoHostLive = mod.Role === 'CoHost';
            this.syncHostModerationSession(Boolean(this.roomComponent?.IsConnected));
          }
          this.cdr.markForCheck();
        }
      } catch {
        // Ignore malformed moderation packet
      }
      return;
    }
    if (IsRoomStateTopic(msg.Topic)) {
      const parsed = ParseRoomStateMessage(msg.Text);
      if (parsed) {
        if (parsed.SharePolicy !== undefined) {
          this.SharePolicy = parsed.SharePolicy;
          this.SharePolicyChanged.emit(parsed.SharePolicy);
        }
        if (parsed.AllowAnnotations !== undefined) {
          this.AnnotationState = { ...this.AnnotationState, AllowAnnotations: parsed.AllowAnnotations };
          this.AllowAnnotationsChanged.emit(parsed.AllowAnnotations);
        }
        this.cdr.markForCheck();
      }
      return;
    }
    if (IsAnnotateTopic(msg.Topic)) {
      const parsed = ParseAnnotateMessage(msg.Text);
      if (!parsed) {
        return;
      }
      const sender = this.CurrentState?.Remote.find((p) => p.Identity === msg.FromIdentity);
      const isHostSender =
        sender?.Role === 'host' || (this.EffectiveIsHost && msg.FromIdentity === this.LocalParticipantIdentity);
      this.AnnotationState = ApplyAnnotateMessage(this.AnnotationState, parsed, { IsHostSender: isHostSender });
      if (parsed.Action === 'lock' && parsed.AllowAnnotations !== undefined) {
        this.AllowAnnotationsChanged.emit(this.AnnotationState.AllowAnnotations);
      }
      this.cdr.markForCheck();
    }
  }

  /** Enforces `SharePolicy`, triggers Takeover confirmation when replacing another share, and applies share options. */
  public OnBeforeMediaToggle(event: LiveKitBeforeMediaToggleEvent): void {
    this.OnDeviceChangeRequested();
    if (event.Kind !== 'screen' || !event.Enabled) {
      return;
    }
    if (!this.CanLocalShareScreen) {
      event.Cancel = true;
      this.DeviceNotice = 'Only the meeting host can share their screen under the current share policy.';
      this.cdr.markForCheck();
      return;
    }
    const remoteSharer = this.ActiveRemoteScreenSharer;
    if (remoteSharer && !this.takeoverApproved) {
      event.Cancel = true;
      this.TakeoverSharerName = remoteSharer.DisplayName || remoteSharer.Identity;
      this.ShowTakeoverDialog = true;
      this.cdr.markForCheck();
      return;
    }
    if (!this.applyingShareOptions && (this.IncludeScreenShareAudio || this.ScreenShareContentHint !== 'detail')) {
      event.Cancel = true;
      void this.startScreenShareWithConfiguredOptions();
    }
  }

  /** Initiates or stops a screen share from the MJ room share bar, honoring policy and takeover confirmation. */
  public async OnRequestScreenShare(): Promise<void> {
    if (this.LocalIsScreenSharing) {
      await this.roomComponent?.Controller?.SetScreenShareEnabled(false);
      return;
    }
    if (!this.CanLocalShareScreen) {
      this.DeviceNotice = 'Only the meeting host can share their screen under the current share policy.';
      this.cdr.markForCheck();
      return;
    }
    const remoteSharer = this.ActiveRemoteScreenSharer;
    if (remoteSharer) {
      this.TakeoverSharerName = remoteSharer.DisplayName || remoteSharer.Identity;
      this.ShowTakeoverDialog = true;
      this.cdr.markForCheck();
      return;
    }
    await this.startScreenShareWithConfiguredOptions();
  }

  /** Confirms replacing another participant's active screen share. */
  public async ConfirmScreenShareTakeover(): Promise<void> {
    this.ShowTakeoverDialog = false;
    this.takeoverApproved = true;
    this.cdr.markForCheck();
    try {
      await this.startScreenShareWithConfiguredOptions();
    } finally {
      this.takeoverApproved = false;
    }
  }

  /** Dismisses the screen-share takeover dialog without replacing the active share. */
  public CancelScreenShareTakeover(): void {
    this.ShowTakeoverDialog = false;
    this.takeoverApproved = false;
    this.cdr.markForCheck();
  }

  /** Updates screen-share audio inclusion flag. */
  public OnIncludeScreenShareAudioChange(event: Event): void {
    this.IncludeScreenShareAudio = (event.target as HTMLInputElement).checked;
    this.cdr.markForCheck();
  }

  /** Updates screen-share video `contentHint` (`detail` vs `motion`). */
  public OnScreenShareContentHintChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.ScreenShareContentHint = value === 'motion' ? 'motion' : 'detail';
    this.cdr.markForCheck();
  }

  /** Host action updating `mj.roomState.sharePolicy` (`Everyone` | `HostOnly` | `Disabled`) and syncing server policy. */
  public async OnSharePolicyChange(event: Event): Promise<void> {
    if (!this.EffectiveCanModerate) {
      return;
    }
    const value = (event.target as HTMLSelectElement).value;
    const policy: LiveKitSharePolicy = value === 'Disabled' ? 'Disabled' : value === 'HostOnly' ? 'HostOnly' : 'Everyone';
    this.SharePolicy = policy;
    if (this.MeetingID) {
      const client = new GraphQLMeetingClient(this.graphQLProvider);
      await client.UpdateMeetingScreenSharePolicy({ MeetingID: this.MeetingID, ScreenSharePolicy: policy });
    }
    await this.roomComponent?.Controller?.SetSharePolicy?.(policy);
    this.SharePolicyChanged.emit(policy);
    this.cdr.markForCheck();
  }

  /** Server-backed room-wide ScreenSharePolicy updater passed to `<mj-livekit-meeting-controls>`. */
  public readonly UpdateSharePolicyHandler = async (policy: LiveKitSharePolicy): Promise<void> => {
    this.SharePolicy = policy;
    if (this.MeetingID) {
      const client = new GraphQLMeetingClient(this.graphQLProvider);
      const res = await client.UpdateMeetingScreenSharePolicy({ MeetingID: this.MeetingID, ScreenSharePolicy: policy });
      if (!res.Success) {
        throw new Error(res.ErrorMessage || 'Failed to update screen-share policy.');
      }
    }
    this.SharePolicyChanged.emit(policy);
    this.cdr.markForCheck();
  };

  /** Server-backed individual participant screen-share permission updater passed to `<mj-livekit-meeting-controls>`. */
  public readonly SetParticipantSharePermissionHandler = async (
    targetIdentity: string,
    canShare: boolean,
  ): Promise<void> => {
    if (!this.MeetingID) {
      throw new Error('MeetingID is required to update participant screen-share permissions.');
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.SetParticipantScreenSharePermission({
      MeetingID: this.MeetingID,
      TargetIdentity: targetIdentity,
      CanShareScreen: canShare,
    });
    if (!res.Success) {
      throw new Error(res.ErrorMessage || 'Failed to update participant screen-share permission.');
    }
    this.ParticipantCanShareMap = {
      ...this.ParticipantCanShareMap,
      [targetIdentity.trim().toLowerCase()]: canShare,
    };
    this.cdr.markForCheck();
  };

  /** Host action updating `AllowAnnotations` over `mj.roomState` and `mj.annotate`. */
  public async OnAllowAnnotationsChange(allow: boolean): Promise<void> {
    if (!this.EffectiveIsHost) {
      return;
    }
    this.AnnotationState = { ...this.AnnotationState, AllowAnnotations: allow };
    await this.roomComponent?.Controller?.SetAllowAnnotations?.(allow);
    this.AllowAnnotationsChanged.emit(allow);
    this.cdr.markForCheck();
  }

  /** Publishes a committed vector annotation stroke over `mj.annotate`. */
  public async OnAnnotationStroke(stroke: MediaAnnotationStroke): Promise<void> {
    const msg = {
      Version: 1 as const,
      Action: 'stroke' as const,
      SenderIdentity: this.LocalParticipantIdentity,
      Stroke: stroke,
      UpdatedAt: Date.now(),
    };
    this.AnnotationState = ApplyAnnotateMessage(this.AnnotationState, msg, { IsHostSender: this.EffectiveIsHost });
    await this.roomComponent?.Controller?.SendAnnotation?.(msg);
    this.cdr.markForCheck();
  }

  /** Publishes an ephemeral laser pointer trail over `mj.annotate`. */
  public async OnAnnotationLaser(stroke: MediaAnnotationStroke): Promise<void> {
    const msg = {
      Version: 1 as const,
      Action: 'laser' as const,
      SenderIdentity: this.LocalParticipantIdentity,
      Stroke: stroke,
      UpdatedAt: Date.now(),
    };
    this.AnnotationState = ApplyAnnotateMessage(this.AnnotationState, msg, { IsHostSender: this.EffectiveIsHost });
    await this.roomComponent?.Controller?.SendAnnotation?.(msg);
    this.cdr.markForCheck();
  }

  /** Publishes an undo command for the local user's latest annotation stroke. */
  public async OnAnnotationUndo(): Promise<void> {
    const msg = {
      Version: 1 as const,
      Action: 'undo' as const,
      SenderIdentity: this.LocalParticipantIdentity,
      UpdatedAt: Date.now(),
    };
    this.AnnotationState = ApplyAnnotateMessage(this.AnnotationState, msg, { IsHostSender: this.EffectiveIsHost });
    await this.roomComponent?.Controller?.SendAnnotation?.(msg);
    this.cdr.markForCheck();
  }

  /** Publishes a clear-mine command removing only the local participant's strokes. */
  public async OnAnnotationClearMine(): Promise<void> {
    const msg = {
      Version: 1 as const,
      Action: 'clear-mine' as const,
      SenderIdentity: this.LocalParticipantIdentity,
      UpdatedAt: Date.now(),
    };
    this.AnnotationState = ApplyAnnotateMessage(this.AnnotationState, msg, { IsHostSender: this.EffectiveIsHost });
    await this.roomComponent?.Controller?.SendAnnotation?.(msg);
    this.cdr.markForCheck();
  }

  /** Host action clearing all participants' annotations across the room. */
  public async OnAnnotationClearAll(): Promise<void> {
    if (!this.EffectiveIsHost) {
      return;
    }
    const msg = {
      Version: 1 as const,
      Action: 'clear-all' as const,
      SenderIdentity: this.LocalParticipantIdentity,
      UpdatedAt: Date.now(),
    };
    this.AnnotationState = ApplyAnnotateMessage(this.AnnotationState, msg, { IsHostSender: true });
    await this.roomComponent?.Controller?.SendAnnotation?.(msg);
    this.cdr.markForCheck();
  }

  private async startScreenShareWithConfiguredOptions(): Promise<void> {
    this.applyingShareOptions = true;
    try {
      await this.roomComponent?.Controller?.SetScreenShareEnabled(true, {
        IncludeAudio: this.IncludeScreenShareAudio,
        ContentHint: this.ScreenShareContentHint,
      });
    } finally {
      this.applyingShareOptions = false;
    }
  }

  /** The room disconnected: its notices go, and joining again shows each agent's once more. */
  public OnRoomDisconnected(event: LiveKitDisconnectedEvent): void {
    // Left from the dock (or dropped): save the last strokes. The GraphQL save does not need the media connection.
    void this.FlushWhiteboardAutosave();
    this.avatarNotices.Reset();
    this.DeviceNotice = null;
    this.syncHostModerationSession(false);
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
    this.SharePolicy = this.InitialSharePolicy;
    this.ChatPolicy = this.InitialChatPolicy;
    this.LockState = this.InitialLockState;
    this.syncParticipantsMetadata(this.InitialParticipants);
    if (this.InitialCoHostIdentities.length > 0) {
      const merged = new Set([
        ...this.CoHostIdentities.map((id) => id.trim().toLowerCase()),
        ...this.InitialCoHostIdentities.map((id) => id.trim().toLowerCase()),
      ]);
      this.CoHostIdentities = Array.from(merged);
    }
    this.WaitingRoomEntries = [...this.InitialWaitingRoomEntries];
    this.AnnotationState = { ...this.AnnotationState, AllowAnnotations: this.InitialAllowAnnotations };
    this.TileMoves = this.layoutPrefs.LoadMoves();
    this.PipRects = this.layoutPrefs.LoadPipRects();
    this.SelfViewHidden = this.layoutPrefs.LoadSelfViewHidden();
    this.destroyRef.onDestroy(() => this.turnPoller?.Dispose());
    this.destroyRef.onDestroy(() => this.avatarNotices.Dispose());
    this.destroyRef.onDestroy(() => this.stopWaitingRoomPolling());
    this.destroyRef.onDestroy(() => void this.FlushWhiteboardAutosave());
    if (this.AutoStart) {
      void this.Start();
    }
    // If this room already has a registered recording (e.g. joining/reviewing a past room), surface it.
    if (this.RoomName) {
      void this.loadExistingRecording(this.RoomName);
    }
    if (this.MeetingID) {
      void this.HydrateChatArchive();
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
      if (this.PreMintedServerUrl && this.PreMintedToken) {
        this.ServerUrl = this.PreMintedServerUrl;
        this.Token = this.PreMintedToken;
        this.ResolvedRoomName = this.RoomName ?? this.ResolvedRoomName;
        this.ResolvedDisplayName = this.DisplayName;
        await this.evaluateRecordingConsent(this.IsRecording);
        return;
      }
      const client = new GraphQLLiveKitClient(this.graphQLProvider);
      this.ResolvedDisplayName = this.DisplayName;
      const connect = this.Mode === 'agent' ? this.startAgentSession(client) : this.joinRoom(client);
      await this.withTimeout(connect, this.ConnectTimeoutMs);
      if (this.ServerUrl && this.Token) {
        await this.evaluateRecordingConsent(this.IsRecording);
        this.ensureRecordingStorageStatus();
      }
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
    const coAgentID = await this.resolveCoAgentID();
    if (!coAgentID) {
      this.fail(NO_CO_AGENT_MESSAGE);
      return;
    }
    const result = await client.StartAgentRoomSession({
      AgentID: coAgentID,
      AgentName: this.AgentName ?? undefined,
      TargetAgentID: this.TargetAgentID ?? undefined,
      RealtimeModelID: this.RealtimeModelID ?? undefined,
      RealtimeVoice: this.RealtimeVoice ?? undefined,
      PreferredAvatarId: this.PreferredAvatarId ?? undefined,
      RoomName: this.RoomName ?? undefined,
      ...this.initialAgentTurnSettings(),
      EnableHandoff: this.EnableHandoff || undefined,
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
      {
        SessionBridgeID: result.SessionBridgeID,
        TargetAgentID: this.TargetAgentID,
        Name: this.AgentName ?? 'Agent',
        // Known at once from the start response: a Silent Scribe's voice is muted locally before any roster refresh.
        BotIdentity: result.AgentIdentity?.trim() || null,
        BehaviorMode: this.initialAgentBehavior,
      },
    ];
    this.SessionStarted.emit({ SessionBridgeID: result.SessionBridgeID, RoomName: result.RoomName });
    this.syncTurnPolling();
  }

  /**
   * The agent that joins the room as the voice (`AgentID` on `StartAgentRoomSession`, which the server requires): the host's
   * {@link AgentID} when it gave one, else the provider's active Realtime co-agent.
   */
  private async resolveCoAgentID(): Promise<string | null> {
    if (this.AgentID) {
      return this.AgentID;
    }
    return (await this.ensureAgentCatalog()).CoAgentID;
  }

  /** Loads the agent catalog once per component (concurrent callers share the one load). */
  private ensureAgentCatalog(): Promise<MeetAgentCatalog> {
    if (this.agentCatalog) {
      return Promise.resolve(this.agentCatalog);
    }
    this.agentCatalogLoad ??= LoadMeetAgentCatalog(this.ProviderToUse).then((catalog) => {
      this.agentCatalog = catalog;
      this.agentCatalogLoad = null;
      return catalog;
    });
    return this.agentCatalogLoad;
  }

  /** Picker selection handler for the legacy native-select "Add an agent" control. */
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
    const target = this.addableAgents.find((a) => UUIDsEqual(a.ID, this.AddTargetId));
    this.AddingAgent = true;
    this.AddError = null;
    this.cdr.markForCheck();
    try {
      const coAgentID = await this.resolveCoAgentID();
      if (!coAgentID) {
        this.AddError = NO_CO_AGENT_MESSAGE;
        return;
      }
      const behaviorMode = this.AddBehaviorMode;
      const behavior = MapMeetAgentBehaviorToTurnSettings(behaviorMode);
      const client = new GraphQLLiveKitClient(this.graphQLProvider);
      const result = await client.StartAgentRoomSession({
        AgentID: coAgentID,
        AgentName: target?.Name ?? undefined,
        TargetAgentID: this.AddTargetId,
        RealtimeModelID: this.AddModelId ?? undefined,
        RealtimeVoice: this.AddVoice ?? undefined,
        PreferredAvatarId: this.AddAvatarId ?? undefined,
        RoomName: this.ResolvedRoomName,
        TurnMode: this.AddTurnMode ?? behavior.TurnMode,
        TurnAddressing: this.AddTurnAddressing ?? behavior.TurnAddressing,
      });
      if (!result.Success) {
        this.AddError = result.ErrorMessage ?? 'Failed to add the agent.';
        return;
      }
      this.AgentsInRoom = [
        ...this.AgentsInRoom,
        {
          SessionBridgeID: result.SessionBridgeID,
          TargetAgentID: this.AddTargetId,
          Name: target?.Name ?? 'Agent',
          BotIdentity: result.AgentIdentity?.trim() || null,
          BehaviorMode: behaviorMode,
        },
      ];
      this.AddTargetId = null;
      this.AddModelId = null;
      this.AddVoice = null;
      this.AddVoiceOption = null;
      this.AddAvatarId = null;
      this.AddTurnMode = null;
      this.AddTurnAddressing = null;
      this.AddBehaviorMode = DEFAULT_MEET_AGENT_BEHAVIOR_MODE;
      this.ShowModelVoiceTuning = false;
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
    this.AddError = null;
    this.cdr.markForCheck();
    try {
      const client = new GraphQLLiveKitClient(this.graphQLProvider);
      const ok = await client.StopAgentRoomSession(agent.SessionBridgeID);
      if (ok) {
        this.removedBridgeIds.Add(agent.SessionBridgeID);
        this.AgentsInRoom = this.AgentsInRoom.filter((a) => !UUIDsEqual(a.SessionBridgeID, agent.SessionBridgeID));
        this.syncTurnPolling();
      } else {
        this.reportRemoveAgentError(agent, `Could not remove ${agent.Name} from the meeting. Please try again.`);
      }
    } catch (err) {
      this.reportRemoveAgentError(agent, err instanceof Error ? err.message : `Could not remove ${agent.Name}.`);
    } finally {
      this.cdr.markForCheck();
    }
  }

  /** Restores a failed removal's row and says why: under the agents panel, or over the room when the panel is closed. */
  private reportRemoveAgentError(agent: AgentInRoom, message: string): void {
    agent.Removing = false;
    this.AddError = message;
    if (!this.ShowAgentsPanel) {
      this.DeviceNotice = this.AddError;
    }
  }

  /**
   * Removes an agent by its LiveKit participant identity — the Host Controls drawer's "Remove Agent" actuator. Matches the
   * roster by bot identity (hydrating the roster from the server first when the agent is not in it yet), else by the
   * participant's display name when exactly one roster agent has it. Throws when no agent matches or the removal failed,
   * so the caller shows the real error.
   */
  public readonly RemoveAgentByIdentityHandler = async (identity: string): Promise<void> => {
    let match = this.findAgentForIdentity(identity);
    if (!match) {
      await this.hydrateAgentsInRoom();
      match = this.findAgentForIdentity(identity);
    }
    if (!match) {
      throw new Error('Could not find that agent in this meeting. It may already have left.');
    }
    await this.RemoveAgent(match);
    if (this.AddError) {
      throw new Error(this.AddError);
    }
  };

  /** The roster agent behind a participant identity: by bot identity, else by a display name exactly one agent has. */
  private findAgentForIdentity(identity: string): AgentInRoom | null {
    const wanted = normalizeIdentity(identity);
    const byIdentity = this.AgentsInRoom.find((a) => a.BotIdentity && normalizeIdentity(a.BotIdentity) === wanted);
    if (byIdentity) {
      return byIdentity;
    }
    const state = this.CurrentState;
    const participant = [...(state?.Remote ?? []), ...(state?.Local ? [state.Local] : [])].find((p) => normalizeIdentity(p.Identity) === wanted);
    const name = participant?.DisplayName?.trim().toLowerCase();
    if (!name) {
      return null;
    }
    const byName = this.AgentsInRoom.filter((a) => !a.BotIdentity && a.Name.trim().toLowerCase() === name);
    return byName.length === 1 ? byName[0] : null;
  }

  /** The participants panel's "Remove" on an agent row: removes it, reporting a failure over the room. */
  public async OnRemoveAgentFromParticipants(participant: LiveKitParticipantView): Promise<void> {
    try {
      await this.RemoveAgentByIdentityHandler(participant.Identity);
    } catch (err) {
      this.DeviceNotice = err instanceof Error ? err.message : String(err);
      this.cdr.markForCheck();
    }
  }

  /**
   * Refreshes the roster from the server's list of agents in the room ({@link MergeAgentsInRoom}), so agents someone
   * else started (or that were started before a reload) can be seen and removed. Best-effort; a stale answer for a room
   * this component has since left is ignored.
   */
  private async hydrateAgentsInRoom(): Promise<void> {
    const room = this.ResolvedRoomName;
    if (!room || this.Mode === 'preview' || !this.EnableAgentManagement) {
      return;
    }
    const listed = (await new GraphQLLiveKitClient(this.graphQLProvider).GetRoomAgents(room)).filter(
      (row) => !this.removedBridgeIds.Has(row.SessionBridgeID),
    );
    if (room !== this.ResolvedRoomName || listed.length === 0) {
      return;
    }
    this.AgentsInRoom = MergeAgentsInRoom(this.AgentsInRoom, listed);
    this.syncTurnPolling();
    this.cdr.markForCheck();
  }

  /** Forwards a participant join, refreshing the agent roster when an agent bot joined. */
  public OnParticipantJoined(event: LiveKitParticipantJoinedEvent): void {
    this.ParticipantJoined.emit(event);
    if (event.Participant.Role === 'agent' || IsAgentParticipantIdentity(event.Participant.Identity)) {
      void this.hydrateAgentsInRoom();
    }
  }

  /** Forwards a participant leave; an agent bot that left drops out of the roster (unless its removal is in flight). */
  public OnParticipantLeft(event: LiveKitParticipantLeftEvent): void {
    this.ParticipantLeft.emit(event);
    if (event.Participant?.Role !== 'agent' && !IsAgentParticipantIdentity(event.Identity)) {
      return;
    }
    const left = normalizeIdentity(event.Identity);
    const before = this.AgentsInRoom.length;
    this.AgentsInRoom = this.AgentsInRoom.filter((a) => a.Removing || !a.BotIdentity || normalizeIdentity(a.BotIdentity) !== left);
    if (this.AgentsInRoom.length !== before) {
      this.syncTurnPolling();
      this.cdr.markForCheck();
    }
    void this.hydrateAgentsInRoom();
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
      await this.FlushWhiteboardAutosave();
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

  /** Handles LiveKit connection completion and evaluates blocking recording consent requirements. */
  public OnRoomConnected(state: LiveKitRoomState): void {
    this.Connected.emit(state);
    this.ensureRecordingStorageStatus();
    void this.hydrateAgentsInRoom();
    this.syncHostModerationSession(true);
    if (!this.RecordingConsentAcceptedForRoom) {
      void this.evaluateRecordingConsent(this.IsRecording);
    }
  }

  /** Server-backed participant audio mute actuator for `<mj-livekit-meeting-controls>`. */
  public readonly HostMuteParticipantHandler = async (targetIdentity: string): Promise<void> => {
    if (!this.MeetingID) {
      throw new Error('MeetingID is required to mute participants.');
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.HostMuteParticipant({ MeetingID: this.MeetingID, TargetIdentity: targetIdentity, Muted: true });
    if (!res.Success) {
      throw new Error(res.ErrorMessage || 'Failed to mute participant.');
    }
  };

  /** Server-backed Mute All actuator for `<mj-livekit-meeting-controls>`. */
  public readonly HostMuteAllHandler = async (): Promise<void> => {
    if (!this.MeetingID) {
      throw new Error('MeetingID is required to mute all participants.');
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.HostMuteAll(this.MeetingID);
    if (!res.Success) {
      throw new Error(res.ErrorMessage || 'Failed to mute all participants.');
    }
  };

  /** Server-backed Request Unmute prompt actuator (`mj.moderation`) for `<mj-livekit-meeting-controls>`. */
  public readonly RequestUnmuteHandler = async (targetIdentity: string): Promise<void> => {
    if (!this.MeetingID) {
      throw new Error('MeetingID is required to request unmute.');
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.RequestParticipantUnmute({ MeetingID: this.MeetingID, TargetIdentity: targetIdentity });
    if (!res.Success) {
      throw new Error(res.ErrorMessage || 'Failed to request participant unmute.');
    }
  };

  /** Server-backed Stop Video actuator for `<mj-livekit-meeting-controls>`. */
  public readonly StopVideoHandler = async (targetIdentity: string): Promise<void> => {
    if (!this.MeetingID) {
      throw new Error('MeetingID is required to stop participant video.');
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.StopParticipantVideo({ MeetingID: this.MeetingID, TargetIdentity: targetIdentity });
    if (!res.Success) {
      throw new Error(res.ErrorMessage || 'Failed to stop participant video.');
    }
  };

  /** Server-backed Co-Host promotion/demotion actuator (Host-only) for `<mj-livekit-meeting-controls>`. */
  public readonly PromoteCoHostHandler = async (targetIdentity: string, promote: boolean): Promise<void> => {
    if (!this.MeetingID) {
      throw new Error('MeetingID is required to promote co-hosts.');
    }
    if (this.meetingParticipants.length === 0) {
      await this.RefreshMeetingParticipants();
    }
    const normalizedTarget = targetIdentity.trim().toLowerCase();
    const matched = this.meetingParticipants.find((p) => {
      if (p.UserID && `user-${p.UserID}`.toLowerCase() === normalizedTarget) {
        return true;
      }
      if (`guest-direct-${p.ID}`.toLowerCase() === normalizedTarget) {
        return true;
      }
      return p.ID.toLowerCase() === normalizedTarget;
    });
    if (!matched) {
      throw new Error('Participant record could not be resolved for co-host update.');
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.PromoteToCoHost({ MeetingID: this.MeetingID, ParticipantID: matched.ID, Promote: promote });
    if (!res.Success) {
      throw new Error(res.ErrorMessage || 'Failed to update co-host role.');
    }
    if (res.Meeting?.Participants) {
      this.syncParticipantsMetadata(res.Meeting.Participants);
    } else {
      await this.RefreshMeetingParticipants();
    }
    this.cdr.markForCheck();
  };

  /** Server-backed Reclaim Host actuator for the authenticated meeting creator (`MeetingResolver.ReclaimHost`). */
  public readonly ReclaimHostHandler = async (): Promise<void> => {
    if (!this.MeetingID) {
      throw new Error('MeetingID is required to reclaim host privileges.');
    }
    this.ReclaimingHost = true;
    this.cdr.markForCheck();
    try {
      const client = new GraphQLMeetingClient(this.graphQLProvider);
      const res = await client.ReclaimHost(this.MeetingID);
      if (!res.Success) {
        const msg = res.ErrorMessage || 'Failed to reclaim host privileges.';
        this.ErrorOccurred.emit({ Kind: 'connect', Message: msg });
        throw new Error(msg);
      }
      this.IsHost = true;
      if (res.ClientToken) {
        this.Token = res.ClientToken;
      }
      this.syncHostModerationSession(Boolean(this.roomComponent?.IsConnected));
    } finally {
      this.ReclaimingHost = false;
      this.cdr.markForCheck();
    }
  };

  /** Server-backed Remove & Ban actuator for `<mj-livekit-meeting-controls>`. */
  public readonly RemoveAndBanHandler = async (targetIdentity: string): Promise<void> => {
    if (!this.MeetingID) {
      throw new Error('MeetingID is required to remove and ban participants.');
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.RemoveAndBanParticipant({ MeetingID: this.MeetingID, TargetIdentity: targetIdentity });
    if (!res.Success) {
      throw new Error(res.ErrorMessage || 'Failed to remove and ban participant.');
    }
    if (res.Meeting?.Participants) {
      this.syncParticipantsMetadata(res.Meeting.Participants);
    }
    this.cdr.markForCheck();
  };

  /** Server-backed Lock / Unlock meeting actuator for `<mj-livekit-meeting-controls>`. */
  public readonly LockMeetingHandler = async (nextState: 'Unlocked' | 'Locked'): Promise<void> => {
    if (!this.MeetingID) {
      throw new Error('MeetingID is required to lock or unlock the meeting.');
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.LockMeeting({ MeetingID: this.MeetingID, LockState: nextState });
    if (!res.Success) {
      throw new Error(res.ErrorMessage || 'Failed to update meeting lock state.');
    }
    this.LockState = res.Meeting?.LockState === 'Locked' ? 'Locked' : nextState;
    this.cdr.markForCheck();
  };

  /**
   * Expands or collapses the Host controls section of the People & AI drawer (opening the drawer on that tab when it
   * expands) and refreshes participants + the waiting-room queue.
   */
  public async ToggleModerationPanel(): Promise<void> {
    this.ShowModerationPanel = !this.ShowModerationPanel;
    if (this.ShowModerationPanel) {
      // One focused host section at a time inside the People & AI drawer.
      this.ShowWaitingRoomPanel = false;
      this.ShowAgentsPanel = true;
    }
    this.cdr.markForCheck();
    if (this.ShowModerationPanel) {
      await Promise.all([this.RefreshMeetingParticipants(), this.RefreshWaitingRoomEntries()]);
    }
  }

  /**
   * Shows or hides the Waiting Room section of the People & AI drawer (it always shows while guests are waiting),
   * opening the drawer on that tab, and refreshes pending entries.
   */
  public async ToggleWaitingRoomPanel(): Promise<void> {
    this.ShowWaitingRoomPanel = !this.ShowWaitingRoomPanel;
    if (this.ShowWaitingRoomPanel) {
      this.ShowModerationPanel = false;
      this.ShowAgentsPanel = true;
    }
    this.cdr.markForCheck();
    if (this.ShowWaitingRoomPanel) {
      await this.RefreshWaitingRoomEntries();
    }
  }

  /** Opens the People & AI drawer on its Waiting Room section (Host controls' "Waiting" button). */
  public async OpenWaitingRoomSection(): Promise<void> {
    if (!this.ShowWaitingRoomPanel) {
      await this.ToggleWaitingRoomPanel();
    } else {
      this.ShowAgentsPanel = true;
    }
  }

  /** Fetches pending Waiting Room entries for the bound meeting when authorized as Host or Co-Host. */
  public async RefreshWaitingRoomEntries(): Promise<void> {
    if (!this.MeetingID || !this.EffectiveCanModerate) {
      return;
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const entries = await client.ListWaitingRoomEntries(this.MeetingID);
    this.WaitingRoomEntries = entries.filter((e) => e.Status === 'Waiting');
    this.cdr.markForCheck();
  }

  /** Fetches current meeting participant metadata to keep Co-Host identities and IDs synchronized. */
  public async RefreshMeetingParticipants(): Promise<void> {
    if (!this.MeetingID || !this.EffectiveCanModerate) {
      return;
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const participants = await client.MeetingParticipants(this.MeetingID);
    this.syncParticipantsMetadata(participants);
    this.cdr.markForCheck();
  }

  /** Admits a single guest waiting-room entry and refreshes the queue. */
  public async OnAdmitWaitingEntry(entryId: string): Promise<void> {
    if (!this.EffectiveCanModerate) {
      return;
    }
    this.WaitingRoomError = null;
    try {
      const client = new GraphQLMeetingClient(this.graphQLProvider);
      const res = await client.AdmitWaitingRoomEntry({ EntryID: entryId });
      if (!res.Success) {
        this.WaitingRoomError = res.ErrorMessage || 'Unable to admit waiting room guest.';
        this.ErrorOccurred.emit({ Kind: 'connect', Message: this.WaitingRoomError });
      }
      await this.RefreshWaitingRoomEntries();
    } catch (err) {
      this.WaitingRoomError = err instanceof Error ? err.message : 'Unable to admit waiting room guest.';
      this.ErrorOccurred.emit({ Kind: 'connect', Message: this.WaitingRoomError });
    } finally {
      this.cdr.markForCheck();
    }
  }

  /** Admits all waiting guests in the bound meeting and refreshes the queue. */
  public async OnAdmitAllWaitingEntries(): Promise<void> {
    if (!this.MeetingID || !this.EffectiveCanModerate) {
      return;
    }
    this.WaitingRoomError = null;
    try {
      const client = new GraphQLMeetingClient(this.graphQLProvider);
      await client.AdmitAllWaitingRoom(this.MeetingID);
      await this.RefreshWaitingRoomEntries();
    } catch (err) {
      this.WaitingRoomError = err instanceof Error ? err.message : 'Unable to admit waiting room guests.';
      this.ErrorOccurred.emit({ Kind: 'connect', Message: this.WaitingRoomError });
    } finally {
      this.cdr.markForCheck();
    }
  }

  /** Denies (and optionally bans) a guest waiting-room entry and refreshes the queue. */
  public async OnDenyWaitingEntry(ev: WaitingRoomDenyEvent): Promise<void> {
    if (!this.EffectiveCanModerate) {
      return;
    }
    this.WaitingRoomError = null;
    try {
      const client = new GraphQLMeetingClient(this.graphQLProvider);
      const res = await client.DenyWaitingRoomEntry({ EntryID: ev.EntryID, Ban: ev.Ban, Note: ev.Note });
      if (!res.Success) {
        this.WaitingRoomError = res.ErrorMessage || 'Unable to deny waiting room guest.';
        this.ErrorOccurred.emit({ Kind: 'connect', Message: this.WaitingRoomError });
      }
      await this.RefreshWaitingRoomEntries();
    } catch (err) {
      this.WaitingRoomError = err instanceof Error ? err.message : 'Unable to deny waiting room guest.';
      this.ErrorOccurred.emit({ Kind: 'connect', Message: this.WaitingRoomError });
    } finally {
      this.cdr.markForCheck();
    }
  }

  private syncParticipantsMetadata(participants: readonly MeetingParticipantInfo[]): void {
    this.meetingParticipants = [...participants];
    this.CoHostIdentities = participants
      .filter((p) => p.Role === 'CoHost' && Boolean(p.UserID) && !p.BannedAt)
      .map((p) => `user-${p.UserID!}`.toLowerCase());
    const shareMap: Record<string, boolean> = {};
    for (const p of participants) {
      if (typeof p.CanShareScreen === 'boolean') {
        if (p.UserID) {
          shareMap[`user-${p.UserID}`.toLowerCase()] = p.CanShareScreen;
        }
        shareMap[`guest-direct-${p.ID}`.toLowerCase()] = p.CanShareScreen;
        shareMap[p.ID.toLowerCase()] = p.CanShareScreen;
      }
    }
    this.ParticipantCanShareMap = shareMap;
  }

  private syncHostModerationSession(connected: boolean): void {
    this.stopWaitingRoomPolling();
    if (!connected || !this.EnableHostModeration || !this.MeetingID || !this.EffectiveCanModerate) {
      return;
    }
    void this.RefreshMeetingParticipants();
    void this.RefreshWaitingRoomEntries();
    if (typeof setInterval === 'function') {
      this.waitingRoomPollTimer = setInterval(() => {
        void this.RefreshWaitingRoomEntries();
      }, WAITING_ROOM_POLL_INTERVAL_MS);
    }
  }

  private stopWaitingRoomPolling(): void {
    if (this.waitingRoomPollTimer !== null) {
      clearInterval(this.waitingRoomPollTimer);
      this.waitingRoomPollTimer = null;
    }
  }

  /** Accepts host RequestUnmute prompt and enables the local microphone. */
  public async AcceptUnmutePrompt(): Promise<void> {
    this.UnmutePromptFrom = null;
    await this.SetMicrophoneEnabled(true);
    this.cdr.markForCheck();
  }

  /** Evaluates blocking recording consent modal + audio chime requirement before allowing connecting/recording to proceed. */
  private async evaluateRecordingConsent(isActiveRecording: boolean): Promise<boolean> {
    const room = this.ResolvedRoomName ?? this.RoomName ?? '';
    const identity = this.effectiveConsentIdentity;
    if (!this.recordingPolicyService.RequiresBlockingConsent(this.RecordingPolicy, isActiveRecording, room, identity)) {
      return true;
    }
    this.RecordingConsentVisible = true;
    // Pause active local media tracks immediately while mid-call consent is pending so no unconsented media is captured.
    if (this.roomComponent?.IsConnected && this.roomComponent.Controller) {
      const localMedia = this.CurrentState?.LocalMedia;
      if (!this.pausedMediaForConsent) {
        this.pausedMediaForConsent = {
          Mic: Boolean(localMedia?.MicrophoneEnabled),
          Cam: Boolean(localMedia?.CameraEnabled),
          Screen: Boolean(localMedia?.ScreenShareEnabled),
        };
      }
      await Promise.all([
        this.roomComponent.Controller.SetMicrophoneEnabled(false),
        this.roomComponent.Controller.SetCameraEnabled(false),
        this.roomComponent.Controller.SetScreenShareEnabled(false),
      ]);
    }
    this.cdr.markForCheck();
    this.RecordingConsentChimePlayed = await this.recordingPolicyService.PlayConsentChime();
    this.cdr.markForCheck();
    return false;
  }

  /** Records user recording consent, connects deferred LiveKit room if awaiting join, and resumes recording start if pending. */
  public async OnRecordingConsentAccepted(): Promise<void> {
    const room = this.ResolvedRoomName ?? this.RoomName ?? '';
    const identity = this.effectiveConsentIdentity;
    this.recordingPolicyService.AcceptConsent(room, identity);
    this.RecordingConsentAcceptedForRoom = true;
    this.RecordingConsentDeclinedForRoom = false;
    this.RecordingConsentVisible = false;
    const resumeRecording = this.pendingRecordingStartAfterConsent;
    this.pendingRecordingStartAfterConsent = false;
    const pausedMedia = this.pausedMediaForConsent;
    this.pausedMediaForConsent = null;
    this.cdr.markForCheck();
    if (this.roomComponent && !this.roomComponent.IsConnected && this.ServerUrl && this.Token) {
      await this.roomComponent.Connect();
      if (this.StartWithMicrophone) {
        await this.roomComponent.Controller?.SetMicrophoneEnabled(true);
      }
      if (this.StartWithCamera) {
        await this.roomComponent.Controller?.SetCameraEnabled(true);
      }
    } else if (this.roomComponent?.IsConnected && pausedMedia) {
      if (pausedMedia.Mic) {
        await this.roomComponent.Controller?.SetMicrophoneEnabled(true);
      }
      if (pausedMedia.Cam) {
        await this.roomComponent.Controller?.SetCameraEnabled(true);
      }
    }
    if (resumeRecording) {
      await this.startRecordingAfterConsent();
    }
  }

  /** Records consent decline, blocks deferred connection, and disconnects cleanly from the recorded room. */
  public async OnRecordingConsentDeclined(): Promise<void> {
    const room = this.ResolvedRoomName ?? this.RoomName ?? '';
    const identity = this.effectiveConsentIdentity;
    this.recordingPolicyService.DeclineConsent(room, identity);
    this.RecordingConsentDeclinedForRoom = true;
    this.RecordingConsentAcceptedForRoom = false;
    this.RecordingConsentVisible = false;
    this.pendingRecordingStartAfterConsent = false;
    this.pausedMediaForConsent = null;
    if (this.roomComponent?.IsConnected) {
      await this.roomComponent.Leave();
    } else {
      this.ServerUrl = null;
      this.Token = null;
      this.Disconnected.emit({ Reason: 'client-initiated' });
    }
    this.cdr.markForCheck();
  }

  /**
   * Builds the shareable invite URL for THIS room: uses explicit {@link ExternalInviteUrl} when provided,
   * otherwise builds a base-path-aware `/meet/:code` URL when {@link JoinCode} is present, or appends `room=<roomName>`.
   */
  public get InviteUrl(): string {
    if (this.ExternalInviteUrl?.trim()) {
      return this.ExternalInviteUrl.trim();
    }
    return this.TeammateJoinUrl;
  }

  /**
   * The teammate join link for THIS room (never the external guest link): a base-path-aware `/meet/:code` URL when
   * {@link JoinCode} is present, otherwise the current page with `room=<roomName>`.
   */
  public get TeammateJoinUrl(): string {
    if (this.JoinCode?.trim()) {
      const code = encodeURIComponent(this.JoinCode.trim());
      const baseCandidate = this.ExplorerBaseUrl?.trim() || (typeof document !== 'undefined' ? document.querySelector('base')?.getAttribute('href') : null);
      if (baseCandidate) {
        const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://localhost';
        const normalizedBase = baseCandidate.startsWith('http://') || baseCandidate.startsWith('https://')
          ? (baseCandidate.endsWith('/') ? baseCandidate : `${baseCandidate}/`)
          : new URL(baseCandidate.endsWith('/') ? baseCandidate : `${baseCandidate}/`, origin).toString();
        return new URL(`meet/${code}`, normalizedBase).toString();
      }
      return new URL(`/meet/${code}`, window.location.origin).toString();
    }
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
    const hasE2EE = Boolean(this.E2EEPassphrase?.trim());
    const result = await client.MintClientToken({
      RoomName: this.RoomName,
      DisplayName: this.DisplayName ?? undefined,
      ...(hasE2EE ? { E2EEEnabled: true } : {}),
    });
    if (!result.Success) {
      this.fail(result.ErrorMessage ?? 'Failed to obtain a room token.');
      return;
    }
    this.ServerUrl = result.ServerUrl;
    this.Token = result.Token;
    this.ResolvedRoomName = this.RoomName;
    this.syncTurnPolling();
    void this.hydrateAgentsInRoom();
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

  /** Queries the server to verify whether cloud recording storage is configured before recording starts. */
  public async CheckRecordingStorageStatus(): Promise<LiveKitRecordingStorageStatus | null> {
    try {
      const client = new GraphQLLiveKitClient(this.graphQLProvider);
      const status = await client.GetRecordingStorageStatus();
      this.RecordingStorageStatus = status;
      this.cdr.markForCheck();
      return status;
    } catch {
      return null;
    }
  }

  /** Toggles between `Composite` (video + audio) and `AudioOnly` recording mode prior to starting/resuming. */
  public OnRecordingAudioOnlyChange(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.RecordingMode = checked ? 'AudioOnly' : 'Composite';
    this.cdr.markForCheck();
  }

  /** Pauses active recording cleanly (closing current segment while keeping the meeting alive). */
  public async OnPauseRecording(): Promise<void> {
    if (!this.ResolvedRoomName || !this.IsRecording) {
      return;
    }
    const client = new GraphQLLiveKitClient(this.graphQLProvider);
    const egressId = await this.resolveEgressForControl();
    const paused = await client.PauseRecording(this.ResolvedRoomName, egressId ?? undefined);
    if (paused.Success) {
      this.IsRecording = false;
      this.IsRecordingPaused = true;
      this.currentEgressId = null;
      if (paused.SegmentIndex) {
        this.RecordingSegmentIndex = paused.SegmentIndex;
      }
      if (paused.RecordingFileID) {
        this.RecordingFileId = paused.RecordingFileID;
      }
    } else {
      this.reportRecordingError(paused.ErrorMessage ?? 'Failed to pause recording.');
    }
    this.cdr.markForCheck();
  }

  /** Resumes a paused recording by launching the next ordered recording segment. */
  public async OnResumeRecording(): Promise<void> {
    if (!this.ResolvedRoomName || this.IsRecording) {
      return;
    }
    const client = new GraphQLLiveKitClient(this.graphQLProvider);
    const resumed = await client.ResumeRecording(this.ResolvedRoomName, undefined, {
      RecordingMode: this.RecordingMode,
      E2EEEnabled: Boolean(this.E2EEPassphrase?.trim()),
    });
    if (resumed.Success) {
      this.IsRecording = true;
      this.IsRecordingPaused = false;
      this.currentEgressId = resumed.EgressID;
      this.RecordingSegmentIndex = resumed.SegmentIndex ?? this.RecordingSegmentIndex + 1;
    } else {
      this.reportRecordingError(resumed.ErrorMessage ?? 'Failed to resume recording.');
    }
    this.cdr.markForCheck();
  }

  /** Toggles room recording via the RealtimeBridge GraphQL surface (server-authorized egress). */
  public async OnToggleRecording(): Promise<void> {
    if (!this.ResolvedRoomName) {
      return;
    }
    if (!this.IsRecording) {
      const consented = await this.evaluateRecordingConsent(true);
      if (!consented) {
        this.pendingRecordingStartAfterConsent = true;
        return;
      }
      if (this.IsRecordingPaused) {
        await this.OnResumeRecording();
        return;
      }
      await this.startRecordingAfterConsent();
    } else {
      await this.stopActiveRecording();
    }
    this.cdr.markForCheck();
  }

  /**
   * Stops the room's active recording — including one this component did not start (an automatic recording, or one
   * another host started), whose egress id it resolves from the server (`MeetingRecordingSegments`, the segment in
   * `Recording` status). With no resolvable egress id it closes the active segment by room (`PauseRecording(room)`),
   * which the server authorizes. A failure is a recoverable notice: the call is never disconnected.
   */
  private async stopActiveRecording(): Promise<void> {
    const egressId = await this.resolveEgressForControl();
    const client = new GraphQLLiveKitClient(this.graphQLProvider);
    const stopped = egressId ? await client.StopRecording(egressId) : await client.PauseRecording(this.ResolvedRoomName ?? '');
    if (!stopped.Success) {
      this.reportRecordingError(stopped.ErrorMessage ?? 'Failed to stop recording.');
      return;
    }
    this.IsRecording = false;
    this.IsRecordingPaused = false;
    this.currentEgressId = null;
    void this.roomComponent?.Controller?.SendData?.(
      JSON.stringify({ Version: 1, Action: 'RecordingStopped', RequestedBy: this.ResolvedDisplayName || 'The host' }),
      LIVEKIT_MODERATION_TOPIC,
    );
    if (stopped.RecordingFileID) {
      this.RecordingFileId = stopped.RecordingFileID;
      this.ShowRecordingPanel = true;
    }
  }

  /**
   * The egress Stop / Pause should act on. The server's view wins: the meeting's segment currently `Recording` (another
   * moderator may have stopped this client's egress and started a new one). Only when the server cannot be asked (no
   * meeting, or the lookup failed) does the locally cached egress id stand in. `null` = act on the room's active
   * segment (`PauseRecording(room)`), which the server authorizes and resolves itself.
   */
  private async resolveEgressForControl(): Promise<string | null> {
    const lookup = await this.lookupActiveEgressId();
    return lookup.Resolved ? lookup.EgressID : this.currentEgressId;
  }

  /** The egress id of the meeting's segment currently `Recording`, from the server (`Resolved: false` = not asked/failed). */
  private async lookupActiveEgressId(): Promise<{ Resolved: boolean; EgressID: string | null }> {
    if (!this.MeetingID) {
      return { Resolved: false, EgressID: null };
    }
    try {
      const segments = await new GraphQLMeetingClient(this.graphQLProvider).MeetingRecordingSegments(this.MeetingID);
      const active = segments.filter((seg) => seg.Status === 'Recording' && seg.EgressID);
      return { Resolved: true, EgressID: active.length ? active[active.length - 1].EgressID : null };
    } catch (err) {
      LogError(`[MJLiveKitRoom] resolving the active recording failed: ${err instanceof Error ? err.message : String(err)}`);
      return { Resolved: false, EgressID: null };
    }
  }

  /** A recording start/pause/stop failed: an inline notice plus a `recording` error — never the fatal connect path. */
  private reportRecordingError(message: string): void {
    this.DeviceNotice = message;
    this.ErrorOccurred.emit({ Kind: 'recording', Message: message });
    this.cdr.markForCheck();
  }

  private async startRecordingAfterConsent(): Promise<void> {
    if (!this.ResolvedRoomName || this.IsRecording) {
      return;
    }
    const client = new GraphQLLiveKitClient(this.graphQLProvider);
    const result = await client.StartRecording(this.ResolvedRoomName, undefined, {
      RecordingMode: this.RecordingMode,
      E2EEEnabled: Boolean(this.E2EEPassphrase?.trim()),
    });
    if (result.Success) {
      this.IsRecording = true;
      this.IsRecordingPaused = false;
      this.currentEgressId = result.EgressID;
      this.RecordingSegmentIndex = result.SegmentIndex ?? Math.max(1, this.RecordingSegmentIndex + 1);
      void this.roomComponent?.Controller?.SendData?.(
        JSON.stringify({ Version: 1, Action: 'RecordingStarted', RequestedBy: this.ResolvedDisplayName || 'The host' }),
        LIVEKIT_MODERATION_TOPIC,
      );
    } else {
      this.reportRecordingError(result.ErrorMessage ?? 'Failed to start recording.');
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
    // Pull edits still inside the core room's sync debounce into the dirty state, then save before disconnecting
    // (the core room's Leave also awaits BeforeRoomLeave, which is then a no-op).
    this.roomComponent?.FlushWhiteboardSync();
    await this.FlushWhiteboardAutosave();
    await this.roomComponent?.Leave();
  }

  /** Records a failure and emits an error event. */
  private fail(message: string): void {
    this.errorMessage = message;
    this.ErrorOccurred.emit({ Kind: 'connect', Message: message });
  }

  /**
   * Hydrates persisted public and DM-visible chat history for {@link MeetingID} using `RunView`
   * `ResultType: 'simple'`, relying on DB Row-Level Security to hide private third-party DMs.
   */
  public async HydrateChatArchive(): Promise<void> {
    if (!this.MeetingID || !this.ProviderToUse) {
      return;
    }
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const escapedMeetingID = EscapeSQLString(this.MeetingID.trim());
      const [meetingRes, chatRes] = await Promise.all([
        rv.RunView<HydratedMeetingRow>(
          {
            EntityName: 'MJ: Meetings',
            ExtraFilter: `ID = '${escapedMeetingID}'`,
            Fields: [
              'ChatPolicy',
              'TranscriptID',
              'CaptionsFileID',
              'StartedAt',
              'AccessPolicy',
              'WaitingRoomEnabled',
              'SourceEntityID',
              'SourceRecordID',
            ],
            MaxRows: 1,
            ResultType: 'simple',
          },
          this.ProviderToUse.CurrentUser,
        ),
        rv.RunView<MeetingChatArchiveRow>(
          {
            EntityName: 'MJ: Meeting Chat Messages',
            ExtraFilter: `MeetingID = '${escapedMeetingID}' AND IsDeleted = 0`,
            Fields: [
              'ID',
              'SenderUserID',
              'SenderIdentity',
              'SenderDisplayName',
              'Scope',
              'RecipientUserID',
              'RecipientIdentity',
              'ParentMessageID',
              'Body',
              'AttachmentsJSON',
              'ReactionsJSON',
              'SentAt',
            ],
            OrderBy: 'SentAt ASC, __mj_CreatedAt ASC',
            ResultType: 'simple',
          },
          this.ProviderToUse.CurrentUser,
        ),
      ]);

      if (meetingRes.Success && meetingRes.Results[0]) {
        const mtg = meetingRes.Results[0];
        this.ChatPolicy = mtg.ChatPolicy ?? 'Everyone';
        this.TranscriptID = mtg.TranscriptID ?? null;
        this.CaptionsFileID = mtg.CaptionsFileID ?? null;
        this.applyHydratedMeetingDetails(mtg);
      }

      if (chatRes.Success && chatRes.Results) {
        const localUserID = this.ProviderToUse.CurrentUser?.ID;
        const mapped: LiveKitChatMessage[] = chatRes.Results.map((row) => ({
          ID: row.ID,
          Sender: row.SenderDisplayName,
          SenderIdentity: row.SenderIdentity,
          Text: row.Body,
          Timestamp: new Date(row.SentAt).getTime(),
          IsLocal: Boolean(localUserID && row.SenderUserID && UUIDsEqual(row.SenderUserID, localUserID)),
          Scope: row.Scope === 'DM' ? 'DM' : 'Everyone',
          RecipientIdentity: row.RecipientIdentity ?? undefined,
          ParentMessageID: row.ParentMessageID ?? undefined,
          Attachments: parseArchiveJson<LiveKitChatAttachment[]>(row.AttachmentsJSON),
          Reactions: parseArchiveJson<LiveKitChatReaction[]>(row.ReactionsJSON),
        }));
        this.roomComponent?.SetArchivedChatMessages(mapped);
      }
      this.cdr.markForCheck();
    } catch (error) {
      LogError(`[MJLiveKitRoom] HydrateChatArchive failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Persists a newly composed chat message (Everyone/DM/reply/attachments) via GraphQL. */
  public async OnChatComposed(req: LiveKitChatComposeRequest): Promise<void> {
    if (!this.MeetingID) {
      return;
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const derivedUserID = req.RecipientIdentity?.startsWith('user_') ? req.RecipientIdentity.slice(5) : undefined;
    const res = await client.SendMeetingChatMessage({
      MeetingID: this.MeetingID,
      Scope: req.Scope,
      RecipientUserID: req.Scope === 'DM' ? derivedUserID : undefined,
      RecipientIdentity: req.Scope === 'DM' ? req.RecipientIdentity : undefined,
      ParentMessageID: req.ParentMessageID,
      Body: req.Text,
      SenderIdentity: this.LocalParticipantIdentity,
      Attachments: req.Attachments,
    });
    this.PendingChatAttachments = [];
    if (!res.Success) {
      this.DeviceNotice = res.ErrorMessage ?? 'Failed to send chat message.';
    } else if (res.Message) {
      const saved: LiveKitChatMessage = {
        ID: res.Message.ID,
        Sender: res.Message.SenderDisplayName,
        SenderIdentity: res.Message.SenderIdentity,
        Text: res.Message.Body,
        Timestamp: new Date(res.Message.SentAt).getTime(),
        IsLocal: true,
        Scope: res.Message.Scope,
        RecipientIdentity: res.Message.RecipientIdentity,
        ParentMessageID: res.Message.ParentMessageID,
        Attachments: parseArchiveJson<LiveKitChatAttachment[]>(res.Message.AttachmentsJSON ?? null),
        Reactions: parseArchiveJson<LiveKitChatReaction[]>(res.Message.ReactionsJSON ?? null),
      };
      // Replace the room's optimistic copy (client ID) with the persisted record (server ID) so it renders once.
      if (req.ClientMessageID) {
        this.roomComponent?.ReconcileSentChatMessage(req.ClientMessageID, saved);
      } else {
        this.roomComponent?.SetArchivedChatMessages([saved]);
      }
    }
    this.cdr.markForCheck();
  }

  /** Uploads a selected chat attachment into `MJ: Files` via `GraphQLFileStorageClient` and stages it for the next message. */
  public async OnChatFileSelected(file: File): Promise<LiveKitChatAttachment | null> {
    this.ChatFileSelected.emit(file);
    try {
      const base64 = await readFileAsBase64(file);
      const storage = new GraphQLFileStorageClient(this.graphQLProvider);
      const res = await storage.UploadFile({
        FileName: file.name,
        Base64Data: base64,
        MimeType: file.type || 'application/octet-stream',
        Description: this.MeetingID ? `Meeting chat attachment (${this.MeetingID})` : 'Meeting chat attachment',
        PathPrefix: this.MeetingID ? `meetings/${this.MeetingID}/chat` : 'meetings/chat',
      });
      if (!res.Success || !res.FileID) {
        this.DeviceNotice = res.ErrorMessage ?? 'Failed to upload chat file.';
        this.cdr.markForCheck();
        return null;
      }
      const attachment: LiveKitChatAttachment = {
        FileID: res.FileID,
        FileName: file.name,
        MimeType: file.type || undefined,
        SizeBytes: file.size,
      };
      this.PendingChatAttachments = [...this.PendingChatAttachments, attachment];
      this.cdr.markForCheck();
      return attachment;
    } catch (error) {
      this.DeviceNotice = error instanceof Error ? error.message : String(error);
      this.cdr.markForCheck();
      return null;
    }
  }

  /** Emits attachment download request and opens a pre-authenticated download URL when available. */
  public async OnChatAttachmentDownload(attachment: LiveKitChatAttachment): Promise<void> {
    this.ChatAttachmentDownload.emit(attachment);
    if (!attachment.FileID || !this.ProviderToUse) {
      return;
    }
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const escapedId = EscapeSQLString(attachment.FileID);
      const fileRes = await rv.RunView<{ ProviderID: string; ProviderKey: string | null }>(
        {
          EntityName: 'MJ: Files',
          ExtraFilter: `ID = '${escapedId}'`,
          Fields: ['ProviderID', 'ProviderKey'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        this.ProviderToUse.CurrentUser,
      );
      const row = fileRes.Success ? fileRes.Results[0] : undefined;
      if (!row?.ProviderKey) {
        return;
      }
      const acctRes = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: File Storage Accounts',
          ExtraFilter: `ProviderID = '${EscapeSQLString(row.ProviderID)}'`,
          Fields: ['ID'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        this.ProviderToUse.CurrentUser,
      );
      const accountId = acctRes.Success ? acctRes.Results[0]?.ID : undefined;
      if (!accountId) {
        return;
      }
      const storage = new GraphQLFileStorageClient(this.graphQLProvider);
      const url = await storage.CreatePreAuthDownloadUrl(accountId, row.ProviderKey);
      if (url && typeof window !== 'undefined') {
        window.open(url, '_blank', 'noopener');
      }
    } catch {
      // Host listener via ChatAttachmentDownload may also service downloads
    }
  }

  /** Persists a message emoji reaction toggle via `ToggleMeetingChatReaction`. */
  public async OnChatReact(evt: { Message: LiveKitChatMessage; Emoji: string }): Promise<void> {
    if (!this.MeetingID || !evt.Message.ID) {
      return;
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.ToggleMeetingChatReaction({
      MessageID: evt.Message.ID,
      Emoji: evt.Emoji,
    });
    if (res.Success && res.Message && this.roomComponent) {
      const updatedReactions = parseArchiveJson<LiveKitChatReaction[]>(res.Message.ReactionsJSON ?? null) ?? [];
      this.roomComponent.ChatMessages = this.roomComponent.ChatMessages.map((m) =>
        m.ID && UUIDsEqual(m.ID, evt.Message.ID) ? { ...m, Reactions: updatedReactions } : m,
      );
      this.cdr.markForCheck();
    }
  }

  /** Host action updating `Meeting.ChatPolicy` (`Everyone` | `HostOnly` | `Disabled`). */
  public async OnUpdateChatPolicy(policy: MJMeetingEntity['ChatPolicy']): Promise<void> {
    if (!this.MeetingID || !this.EffectiveIsHost) {
      return;
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    const res = await client.UpdateMeetingChatPolicy({
      MeetingID: this.MeetingID,
      ChatPolicy: policy,
    });
    if (res.Success) {
      this.ChatPolicy = res.Meeting?.ChatPolicy ?? policy;
      this.ChatPolicyChanged.emit(this.ChatPolicy);
      this.cdr.markForCheck();
    }
  }

  /** Starts or stops server-side `BaseSpeechToText` captions (D6) and links WebVTT sidecar (D9). */
  public async OnCaptionsToggled(enabled: boolean): Promise<void> {
    this.CaptionsEnabled = enabled;
    if (!this.MeetingID) {
      this.cdr.markForCheck();
      return;
    }
    const client = new GraphQLMeetingClient(this.graphQLProvider);
    if (enabled) {
      const res = await client.StartMeetingCaptions(this.MeetingID);
      if (res.Success) {
        this.TranscriptID = res.TranscriptID ?? null;
        this.CaptionsFileID = res.CaptionsFileID ?? null;
        this.CaptionsStateChanged.emit({
          Enabled: true,
          TranscriptID: this.TranscriptID,
          CaptionsFileID: this.CaptionsFileID,
        });
      } else {
        this.CaptionsEnabled = false;
        this.DeviceNotice = res.ErrorMessage ?? 'Failed to start live captions.';
      }
      this.cdr.markForCheck();
      return;
    }

    this.CaptionsFinalizing = true;
    this.cdr.markForCheck();
    try {
      const res = await client.StopMeetingCaptions(this.MeetingID);
      if (res.Success) {
        this.TranscriptID = res.TranscriptID ?? this.TranscriptID;
        this.CaptionsFileID = res.CaptionsFileID ?? this.CaptionsFileID;
        this.CaptionsStateChanged.emit({
          Enabled: false,
          TranscriptID: this.TranscriptID,
          CaptionsFileID: this.CaptionsFileID,
        });
      }
    } finally {
      this.CaptionsFinalizing = false;
      this.cdr.markForCheck();
    }
  }

  /** Saves the active whiteboard JSON snapshot as an `MJ: Artifacts` + `MJ: Artifact Versions` record. */
  public async OnSaveWhiteboardArtifact(req: LiveKitWhiteboardArtifactSaveRequest): Promise<{ ArtifactID: string; VersionID: string } | null> {
    if (this.SavingWhiteboardArtifact) {
      return null;
    }
    const capturedRevision = this.whiteboardRevision;
    const saved = await this.persistWhiteboardSnapshot(req.Title, req.SnapshotJson, null);
    // Same rule as auto-save: drawing during a slow manual save keeps the newer revision dirty (and its auto-save).
    if (saved && capturedRevision === this.whiteboardRevision) {
      this.whiteboardDirtyJson = null;
      this.clearWhiteboardAutosaveTimer();
    }
    return saved;
  }

  /** True when the meeting board changed since its last save (an auto-save is pending). */
  public get WhiteboardDirty(): boolean {
    return this.whiteboardDirtyJson !== null;
  }

  /**
   * The board changed locally. Inside a meeting it auto-saves to the meeting's memory once the board has been
   * unchanged for {@link WHITEBOARD_AUTOSAVE_DEBOUNCE_MS}; every auto-save adds a version to the SAME artifact.
   */
  public OnWhiteboardDirty(json: string): void {
    if (!this.MeetingID || this.Mode === 'preview') {
      return;
    }
    this.whiteboardDirtyJson = json;
    this.whiteboardRevision++;
    this.clearWhiteboardAutosaveTimer();
    this.whiteboardAutosaveTimer = setTimeout(() => {
      this.whiteboardAutosaveTimer = null;
      void this.FlushWhiteboardAutosave();
    }, WHITEBOARD_AUTOSAVE_DEBOUNCE_MS);
  }

  /**
   * Saves a pending (dirty) meeting board now. Called before leaving or ending the meeting so the last strokes are
   * never lost; a no-op when nothing changed since the last save. Resolves `true` when nothing was pending or the save
   * succeeded.
   */
  public async FlushWhiteboardAutosave(): Promise<boolean> {
    this.clearWhiteboardAutosaveTimer();
    const json = this.whiteboardDirtyJson;
    if (json === null) {
      return true;
    }
    if (this.whiteboardFlush) {
      await this.whiteboardFlush;
      return this.FlushWhiteboardAutosave();
    }
    const capturedRevision = this.whiteboardRevision;
    this.whiteboardFlush = this.persistWhiteboardSnapshot(this.Title || 'Meeting Whiteboard', json, this.autosaveArtifact);
    try {
      const saved = await this.whiteboardFlush;
      if (saved && capturedRevision === this.whiteboardRevision) {
        this.whiteboardDirtyJson = null;
      }
      return saved !== null;
    } finally {
      this.whiteboardFlush = null;
    }
  }

  private clearWhiteboardAutosaveTimer(): void {
    if (this.whiteboardAutosaveTimer) {
      clearTimeout(this.whiteboardAutosaveTimer);
      this.whiteboardAutosaveTimer = null;
    }
  }

  /**
   * Persists one board snapshot. `target` = the auto-save artifact to add a version to (`null` creates a new artifact,
   * as the manual "Save to MJ Artifact" does); the first auto-save remembers its artifact for the next ones.
   */
  private async persistWhiteboardSnapshot(
    title: string | null | undefined,
    json: string,
    target: { ArtifactID: string; VersionNumber: number } | null,
  ): Promise<{ ArtifactID: string; VersionID: string } | null> {
    const currentUser = this.ProviderToUse?.CurrentUser;
    if (!currentUser) {
      return null;
    }
    this.SavingWhiteboardArtifact = true;
    this.cdr.markForCheck();
    try {
      const name = title || this.Title || 'Meeting Whiteboard';
      const artifactID = target?.ArtifactID ?? (await this.createWhiteboardArtifact(name, currentUser.ID));
      const versionNumber = (target?.VersionNumber ?? 0) + 1;
      const versionID = await this.createWhiteboardVersion(artifactID, versionNumber, name, json, currentUser.ID);
      if (target || this.autosaveArtifact === null) {
        this.autosaveArtifact = { ArtifactID: artifactID, VersionNumber: versionNumber };
      }
      this.lastWhiteboardSavedAt = new Date();
      this.WhiteboardArtifactSaved.emit({ ArtifactID: artifactID, VersionID: versionID, Name: name });
      return { ArtifactID: artifactID, VersionID: versionID };
    } catch (error) {
      this.DeviceNotice = error instanceof Error ? error.message : String(error);
      return null;
    } finally {
      this.SavingWhiteboardArtifact = false;
      this.cdr.markForCheck();
    }
  }

  private async createWhiteboardArtifact(name: string, userID: string): Promise<string> {
    const artifact = await this.ProviderToUse.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', this.ProviderToUse.CurrentUser);
    artifact.NewRecord();
    artifact.Name = name;
    artifact.Description = BuildWhiteboardArtifactDescription(this.ResolvedRoomName, this.MeetingID);
    artifact.TypeID = MJ_WHITEBOARD_ARTIFACT_TYPE_ID;
    artifact.UserID = userID;
    artifact.EnvironmentID = MJ_DEFAULT_ENVIRONMENT_ID;
    if (!(await artifact.Save())) {
      throw new Error(`Unable to save Whiteboard MJ: Artifacts record. ${artifact.LatestResult?.CompleteMessage ?? ''}`.trim());
    }
    return artifact.ID;
  }

  private async createWhiteboardVersion(artifactID: string, versionNumber: number, name: string, json: string, userID: string): Promise<string> {
    const version = await this.ProviderToUse.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', this.ProviderToUse.CurrentUser);
    version.NewRecord();
    version.ArtifactID = artifactID;
    version.VersionNumber = versionNumber;
    version.ContentMode = 'Text';
    version.Content = json;
    version.Name = name;
    version.UserID = userID;
    const association = BuildWhiteboardArtifactAssociation(this.MeetingID, this.ResolvedRoomName);
    if (Object.keys(association).length > 0) {
      version.Configuration = JSON.stringify(association);
    }
    if (!(await version.Save())) {
      throw new Error(`Unable to save Whiteboard MJ: Artifact Versions record. ${version.LatestResult?.CompleteMessage ?? ''}`.trim());
    }
    return version.ID;
  }
}

function parseArchiveJson<T>(raw: string | null): T | undefined {
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

async function readFileAsBase64(file: File): Promise<string> {
  const buf =
    typeof file.arrayBuffer === 'function'
      ? await file.arrayBuffer()
      : await new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as ArrayBuffer);
          reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
          reader.readAsArrayBuffer(file);
        });
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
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
