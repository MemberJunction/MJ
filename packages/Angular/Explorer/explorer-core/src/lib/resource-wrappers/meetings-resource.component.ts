import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { CompositeKey, LogError } from '@memberjunction/core';
import { MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  GraphQLDataProvider,
  GraphQLMeetingClient,
  type MeetingInfo,
  type RealtimeModelVoices,
  type RealtimeVoiceOption,
  type StartMeetingResult,
} from '@memberjunction/graphql-dataprovider';
import type { MeetActiveSessionService } from '@memberjunction/ng-base-application';
import type {
  AfterMeetSchedulePersistEventArgs,
  MJLiveKitRoomComponent,
  MJMeetingLobbyJoinEvent,
  MJMeetingLobbyJoinPrefs,
  MeetJoinRequestedEventArgs,
  MeetReplayRequestedEventArgs,
  MeetingReplayWhiteboardItem,
} from '@memberjunction/ng-mj-livekit-room';
import { LoadMeetAgentCatalog, MeetVoiceAvatarId, ShowMeetModelPicker } from '@memberjunction/ng-mj-livekit-room';
import { LoadMeetRealtimeModels, ResolveCanPickRealtimeModel } from './meet-model-voice-access';
import {
  BIZAPPS_MEETINGS_ENTITY_NAME,
  BuildBusinessRecordCompositeKey,
  FindBizAppsMeetingsEntity,
  LoadBizAppsUpcomingMeetings,
  MergeAndDeduplicateMeetHomeMeetings,
  SaveCoreMeetingToBizApps,
  type MeetHomeUnifiedMeetingItem,
} from './meet-home-bizapps-merge';

/** An error the meeting room reports (its `ErrorOccurred` output). `emit`'s parameter is optional, so drop `undefined`. */
type LiveRoomError = NonNullable<Parameters<MJLiveKitRoomComponent['ErrorOccurred']['emit']>[0]>;
/** Room state payload emitted by `MJLiveKitRoomComponent.Connected` / `StateChanged`. */
type LiveRoomStateSnapshot = NonNullable<MJLiveKitRoomComponent['CurrentState']>;
/** Background effect payload forwarded from `MJMeetingLobbyJoinPrefs`. */
type LiveRoomBackgroundEffect = MJMeetingLobbyJoinPrefs['backgroundEffect'];
/** Screen-share policy union accepted by `MJLiveKitRoomComponent.InitialSharePolicy`. */
type LiveRoomSharePolicy = MJLiveKitRoomComponent['InitialSharePolicy'];

/** Filter tabs rendered in the unified Meet Home hub. */
export type MeetHomeFilterTab = 'all' | 'upcoming' | 'past';

/** Selectable AI agent option offered in the Meet Home quick-launch agent picker. */
export interface MeetHomeAgentOption {
  ID: string;
  Name: string;
  /** Short description shown under the name in the picker. */
  Description?: string | null;
  /** Whether a user may pick this agent's Realtime model (`realtime.allowUserModelOverride`); absent = allowed. */
  AllowModelOverride?: boolean;
  /** The agent's configured Realtime model (`realtime.modelID` / `modelPreference`), or `null` when none. */
  DefaultModelId?: string | null;
}

/** How long the invitation toast's "Copied!" confirmation shows before reverting to "Copy Link" (UX flash, ms). */
const INVITE_COPIED_FLASH_MS = 2000;

/**
 * Tree-shaking retention helper guaranteeing `MeetingsResource` keeps its `@RegisterClass`
 * decorator across production bundles (`startupExport` convention).
 */
export function LoadMeetingsResource(): void {
  void MeetingsResource;
}

/**
 * Meet Home Resource — unified Explorer hub for MJ Meet (consolidating instant calls,
 * optional AI agent sessions, scheduling + `.ics` invites, upcoming/past cards, synchronized
 * multi-segment replay, and zero-compile-dep runtime BizApps Meetings merge/deduplication).
 *
 * Registered via `@RegisterClass(BaseResourceComponent, 'MeetingsResource')`.
 */
@RegisterClass(BaseResourceComponent, 'MeetingsResource')
@Component({
  standalone: false,
  selector: 'mj-meetings-resource',
  template: `
    @switch (Phase) {
      @case ('live') {
        <div class="mj-mtg-live-container">
          @if (InviteNotice || InviteError) {
            <div class="mj-mtg-toast-stack" aria-live="polite">
              @if (InviteNotice) {
                <div class="mj-mtg-toast" role="status" data-testid="meet-invite-toast">
                  <i class="fa-solid fa-circle-check mj-mtg-toast__icon" aria-hidden="true"></i>
                  <span class="mj-mtg-toast__text" data-testid="meet-invite-toast-text">{{ InviteNotice }}</span>
                  <button
                    mjButton
                    type="button"
                    Variant="outline"
                    Size="sm"
                    data-testid="meet-invite-copy-btn"
                    [disabled]="!GeneratedInviteUrl"
                    (click)="CopyInviteLink()">
                    <i class="fa-solid" [class.fa-copy]="!InviteLinkCopied" [class.fa-check]="InviteLinkCopied" aria-hidden="true"></i>
                    <span>{{ InviteLinkCopied ? 'Copied!' : 'Copy Link' }}</span>
                  </button>
                  <button
                    mjButton
                    type="button"
                    Variant="icon"
                    Size="sm"
                    AriaLabel="Dismiss invitation notice"
                    data-testid="meet-invite-dismiss-btn"
                    (click)="DismissInviteNotice()">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                  </button>
                </div>
              }
              @if (InviteError) {
                <mj-alert class="mj-mtg-toast-alert" Variant="error" Size="sm" Title="Unable to create invitation link" [Message]="InviteError" [Dismissible]="true" (Dismissed)="InviteError = null"></mj-alert>
              }
            </div>
          }
          <mj-livekit-agent-room
            #liveMeetingRoom
            class="mj-mtg-room"
            [Mode]="LiveRoomMode"
            [RoomName]="LiveRoomName"
            [Title]="ActiveMeeting?.Title || null"
            [AgentID]="LiveAgentID"
            [TargetAgentID]="SelectedAgentID"
            [AgentName]="SelectedAgentName"
            [AvailableAgents]="AvailableAgents"
            [RealtimeModelID]="SelectedModelId"
            [RealtimeVoice]="SelectedVoice"
            [PreferredAvatarId]="SelectedAvatarId"
            [CanPickModelVoice]="CanPickModelVoice"
            [AvailableModels]="RealtimeModels"
            [EnableAgentManagement]="true"
            [Provider]="ProviderToUse"
            [StartWithMicrophone]="StartWithMic"
            [StartWithCamera]="StartWithCam"
            [PreferredMicrophoneDeviceId]="PreferredMicId"
            [PreferredCameraDeviceId]="PreferredCamId"
            [PreferredSpeakerDeviceId]="PreferredSpeakerId"
            [InitialBackgroundEffect]="InitialBackgroundEffect"
            [EnableNoiseFilter]="StartWithNoiseFilter"
            [EnableGalleryToolbar]="true"
            [IsHost]="IsPrimaryHost"
            [IsCoHost]="IsCoHost"
            [CanReclaimHost]="IsPrimaryHost"
            [InitialLockState]="ActiveMeeting?.LockState === 'Locked' ? 'Locked' : 'Unlocked'"
            [InitialSharePolicy]="EffectiveInitialSharePolicy"
            [ExplorerBaseUrl]="ConfiguredExplorerBaseUrl"
            [ExternalInviteUrl]="GeneratedInviteUrl"
            [InitialParticipants]="ActiveMeeting?.Participants ?? []"
            [ShowAgentState]="true"
            [ShowWhiteboard]="true"
            [EnablePinning]="true"
            [EnableLayoutSwitcher]="true"
            [EnableLeaveControl]="true"
            [EnableEndForAll]="IsHostOrCoHost"
            [MeetingID]="ActiveMeeting?.ID ?? null"
            [JoinCode]="ActiveMeeting?.JoinCode ?? null"
            [RecordingPolicy]="ActiveMeeting?.RecordingPolicy ?? 'Allowed'"
            [IsRecording]="ActiveMeeting?.IsRecording ?? false"
            (Connected)="OnLiveRoomStateSync($event, liveMeetingRoom)"
            (StateChanged)="OnLiveRoomStateSync($event, liveMeetingRoom)"
            (SharePolicyChanged)="OnRoomSharePolicyChanged($event)"
            (InvitePeopleRequested)="OnInvitePeopleRequested($event)"
            (ErrorOccurred)="OnLiveRoomError($event)"
            (Disconnected)="OnLiveRoomLeft()"
          ></mj-livekit-agent-room>
        </div>
      }
      @case ('lobby') {
        @if (ActiveMeeting) {
          <div class="mj-mtg-resource-wrapper">
            <button type="button" mjButton Variant="flat" Size="sm" class="mj-mtg-back-btn" (click)="OnLobbyCancelled()">
              <i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to Meet Home
            </button>
            @if (StartError) {
              <mj-alert Variant="error" Title="The meeting could not start" [Message]="StartError" [Dismissible]="true"></mj-alert>
            }
            <mj-meeting-lobby
              [Meeting]="ActiveMeeting"
              [Provider]="ProviderToUse"
              [ShowBackButton]="false"
              (JoinPrefsConfirmed)="OnJoinConfirmed($event)"
              (Cancelled)="OnLobbyCancelled()"
            ></mj-meeting-lobby>
          </div>
        }
      }
      @case ('schedule') {
        <div class="mj-mtg-resource-wrapper" data-testid="meet-home-schedule-view">
          <button type="button" mjButton Variant="flat" Size="sm" class="mj-mtg-back-btn" (click)="OnScheduleCancelled()">
            <i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to Meet Home
          </button>
          @if (EditingMeeting) {
            <mj-meeting-schedule-form
              [Provider]="ProviderToUse"
              [Meeting]="EditingMeeting"
              (MeetingSaved)="OnMeetingSaved($event)"
              (Cancelled)="OnScheduleCancelled()"
            ></mj-meeting-schedule-form>
          } @else {
            <mj-meet-schedule-panel
              [Provider]="ProviderToUse"
              [ShowCancelButton]="true"
              [PublicBaseUrl]="ConfiguredExplorerBaseUrl"
              (AfterSchedule)="OnSchedulePanelSaved($event)"
              (CancelRequested)="OnScheduleCancelled()"
            ></mj-meet-schedule-panel>
          }
        </div>
      }
      @case ('replay') {
        @if (ActiveMeeting; as replayMeeting) {
          <div class="mj-mtg-resource-wrapper" data-testid="meetings-resource-replay">
            <button type="button" mjButton Variant="flat" Size="sm" class="mj-mtg-back-btn" data-testid="meet-replay-back-btn" (click)="OnReplayClosed()">
              <i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to Meet Home
            </button>
            <mj-meeting-replay
              [Meeting]="replayMeeting"
              [Provider]="ProviderToUse"
              (WhiteboardOpened)="OnReplayWhiteboardOpened($event)"
              (CloseRequested)="OnReplayClosed()"
            ></mj-meeting-replay>
          </div>
        }
      }
      @default {
        <div class="mj-mtg-home" data-testid="meet-home-hub">
          <header class="mj-mtg-home__header">
            <div class="mj-mtg-home__title-group">
              <h1 class="mj-mtg-home__title">Meet Home</h1>
              <p class="mj-mtg-home__subtitle">
                Start an instant call with people or AI agents, join by code, schedule rooms, and review multi-segment recordings.
              </p>
            </div>
            <div class="mj-mtg-home__header-actions">
              <button
                mjButton
                type="button"
                Variant="outline"
                Size="sm"
                data-testid="meet-home-refresh-btn"
                [disabled]="HubLoading"
                (click)="LoadMeetHomeData()">
                <i class="fa-solid fa-arrows-rotate" [class.fa-spin]="HubLoading" aria-hidden="true"></i>
                <span>Refresh</span>
              </button>
            </div>
          </header>

          @if (JoinError) {
            <mj-alert Variant="error" Title="Unable to join meeting" [Message]="JoinError" [Dismissible]="true" (Dismissed)="JoinError = null"></mj-alert>
          }
          @if (EndError) {
            <mj-alert Variant="error" Title="The meeting did not end" [Message]="EndError" [Dismissible]="true" (Dismissed)="EndError = null"></mj-alert>
          }
          @if (BizAppsNotice) {
            <mj-alert Variant="success" Title="BizApps Meetings" [Message]="BizAppsNotice" [Dismissible]="true" (Dismissed)="BizAppsNotice = null"></mj-alert>
          }
          @if (BizAppsError) {
            <mj-alert Variant="error" Title="BizApps Meetings" [Message]="BizAppsError" [Dismissible]="true" (Dismissed)="BizAppsError = null"></mj-alert>
          }

          <section class="mj-mtg-home__hero" aria-label="Quick Meet controls">
            <mj-meet-quick-launch-widget
              class="mj-mtg-home__quick-widget"
              [Provider]="ProviderToUse"
              [PublicBaseUrl]="ConfiguredExplorerBaseUrl"
              (JoinRequested)="OnQuickWidgetJoinRequested($event)"
              (ScheduleRequested)="OnScheduleRequested()"
            ></mj-meet-quick-launch-widget>

            <div class="mj-mtg-home__agent-card" data-testid="meet-home-agent-picker">
              <div class="mj-mtg-home__agent-head">
                <i class="fa-solid fa-robot" aria-hidden="true"></i>
                <div>
                  <h3 class="mj-mtg-home__agent-title">Optional AI Agent Co-Host</h3>
                  <p class="mj-mtg-home__agent-subtitle">Invite an MJ AI agent directly into an instant Meet room.</p>
                </div>
              </div>
              <mj-meet-agent-picker
                class="mj-mtg-home__agent-select"
                data-testid="meet-home-agent-select"
                AriaLabel="Select AI agent for an instant meeting"
                NoneLabel="No AI agent (people only)"
                FilterPlaceholder="Filter AI agents..."
                [EmptyLabel]="HubLoading ? 'Loading AI agents…' : 'No AI agents available'"
                [Agents]="AvailableAgents"
                [SelectedAgentID]="SelectedAgentID"
                [Disabled]="Starting"
                (SelectedAgentIDChange)="OnAgentSelected($event)"
              ></mj-meet-agent-picker>
              @if (SelectedAgentID) {
                <mj-meet-model-voice-picker
                  class="mj-mtg-home__agent-model-voice"
                  data-testid="meet-home-agent-model-voice"
                  [Models]="RealtimeModels"
                  [ShowModelPicker]="ShowModelPicker"
                  [ModelId]="SelectedModelId"
                  [DefaultModelId]="SelectedAgentDefaultModelId"
                  [Voice]="SelectedVoiceOption"
                  [Disabled]="Starting"
                  (ModelIdChange)="OnModelPicked($event)"
                  (VoiceChange)="OnVoicePicked($event)"
                ></mj-meet-model-voice-picker>
              }
              <button
                mjButton
                type="button"
                Variant="primary"
                Size="sm"
                data-testid="meet-home-start-with-agent-btn"
                [disabled]="Starting"
                (click)="StartInstantMeetWithOptionalAgent()">
                <i class="fa-solid fa-bolt" aria-hidden="true"></i>
                <span>{{ SelectedAgentID ? 'Meet Now with Agent' : 'Instant Meet Now' }}</span>
              </button>
            </div>
          </section>

          <section class="mj-mtg-home__list-section" aria-label="Meetings and recordings">
            <div class="mj-mtg-home__tabs" role="tablist" aria-label="Filter meetings">
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="ActiveHubTab === 'all' ? 'primary' : 'outline'"
                role="tab"
                [attr.aria-selected]="ActiveHubTab === 'all'"
                data-testid="meet-home-tab-all"
                (click)="SetHubTab('all')">
                All ({{ UnifiedMeetings.length }})
              </button>
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="ActiveHubTab === 'upcoming' ? 'primary' : 'outline'"
                role="tab"
                [attr.aria-selected]="ActiveHubTab === 'upcoming'"
                data-testid="meet-home-tab-upcoming"
                (click)="SetHubTab('upcoming')">
                Upcoming &amp; Live ({{ UpcomingCount }})
              </button>
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="ActiveHubTab === 'past' ? 'primary' : 'outline'"
                role="tab"
                [attr.aria-selected]="ActiveHubTab === 'past'"
                data-testid="meet-home-tab-past"
                (click)="SetHubTab('past')">
                Past Recordings ({{ PastCount }})
              </button>
            </div>

            @if (HubLoading && UnifiedMeetings.length === 0) {
              <div class="mj-mtg-home__empty" data-testid="meet-home-loading">
                <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                <span>Loading meetings…</span>
              </div>
            } @else if (FilteredUnifiedMeetings.length === 0) {
              <div class="mj-mtg-home__empty" data-testid="meet-home-empty">
                <i class="fa-solid fa-calendar-days" aria-hidden="true"></i>
                <p>No meetings match this view yet. Start an instant call or schedule a room above.</p>
              </div>
            } @else {
              <div class="mj-mtg-home__grid" data-testid="meet-home-cards-grid">
                @for (item of FilteredUnifiedMeetings; track item.Key) {
                  <article class="mj-mtg-home__tile" [attr.data-testid]="'meet-home-tile-' + item.Key">
                    @if (item.CoreMeeting; as core) {
                      <mj-meet-embed-card
                        [Meeting]="core"
                        [Provider]="ProviderToUse"
                        [PublicBaseUrl]="ConfiguredExplorerBaseUrl"
                        (JoinRequested)="OnEmbedCardJoinRequested(core, $event)"
                        (ReplayRequested)="OnOpenReplayForMeeting(core)"
                      ></mj-meet-embed-card>
                    } @else {
                      <div class="mj-mtg-home__bizapps-card">
                        <div class="mj-mtg-home__bizapps-head">
                          <span class="mj-mtg-home__bizapps-badge">BizApps Meeting</span>
                          <span class="mj-mtg-home__bizapps-status">{{ item.Status }}</span>
                        </div>
                        <h3 class="mj-mtg-home__bizapps-title">{{ item.Title }}</h3>
                      </div>
                    }

                    <div class="mj-mtg-home__tile-footer">
                      @if (item.CoreMeeting && item.IsPast) {
                        <button
                          mjButton
                          type="button"
                          Variant="primary"
                          Size="sm"
                          data-testid="meet-open-replay-btn"
                          (click)="OnOpenReplayForMeeting(item.CoreMeeting)">
                          <i class="fa-solid fa-circle-play" aria-hidden="true"></i>
                          <span>Open Replay</span>
                        </button>
                      }
                      @if (item.CoreMeeting && !item.IsPast) {
                        <button
                          mjButton
                          type="button"
                          Variant="outline"
                          Size="sm"
                          data-testid="meet-edit-meeting-btn"
                          (click)="OnEditMeetingRequested(item.CoreMeeting)">
                          <i class="fa-solid fa-pen" aria-hidden="true"></i>
                          <span>Edit</span>
                        </button>
                      }
                      @if (item.SourceRecordID && (item.SourceEntityName || item.SourceEntityID)) {
                        <button
                          mjButton
                          type="button"
                          Variant="outline"
                          Size="sm"
                          data-testid="meet-open-business-meeting-btn"
                          (click)="OpenBusinessMeeting(item)">
                          <i class="fa-solid fa-up-right-from-square" aria-hidden="true"></i>
                          <span>Open Business Meeting</span>
                        </button>
                      } @else if (BizAppsInstalled && item.CoreMeeting && !item.BizAppsMeetingID) {
                        <button
                          mjButton
                          type="button"
                          Variant="outline"
                          Size="sm"
                          data-testid="meet-save-to-bizapps-btn"
                          [disabled]="SavingBizAppsMeetingID === item.CoreMeeting.ID"
                          (click)="SaveMeetingToBizApps(item)">
                          <i class="fa-solid fa-bookmark" aria-hidden="true"></i>
                          <span>{{ SavingBizAppsMeetingID === item.CoreMeeting.ID ? 'Saving…' : 'Save to BizApps Meetings' }}</span>
                        </button>
                      }
                    </div>
                  </article>
                }
              </div>
            }
          </section>
        </div>
      }
    }
  `,
  styles: [
    `
      :host {
        display: block;
        height: 100%;
        overflow-y: auto;
        overflow-x: hidden;
        background: var(--mj-bg-page);
        color: var(--mj-text-primary);
      }
      .mj-mtg-resource-wrapper,
      .mj-mtg-home {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-4, 16px);
        padding: var(--mj-space-4, 16px);
        max-width: 1400px;
        margin: 0 auto;
        box-sizing: border-box;
      }
      .mj-mtg-live-container {
        position: relative;
        height: 100%;
        display: flex;
        flex-direction: column;
      }
      /* Floats over the room's top-right corner — never pushes the video layout down. Above the room's floating
         controls (z 38-45), below its modal dialogs (z 60). */
      .mj-mtg-toast-stack {
        position: absolute;
        top: var(--mj-space-3, 12px);
        right: var(--mj-space-3, 12px);
        z-index: 50;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: var(--mj-space-2, 8px);
        max-width: min(420px, calc(100% - 24px));
        pointer-events: none;
      }
      .mj-mtg-toast,
      .mj-mtg-toast-alert {
        pointer-events: auto;
      }
      .mj-mtg-toast {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        padding: 6px 6px 6px 12px;
        border-radius: var(--mj-radius-full, 999px);
        border: 1px solid var(--mj-status-success-border);
        background: var(--mj-bg-surface-elevated, var(--mj-bg-surface));
        color: var(--mj-text-primary);
        box-shadow: var(--mj-shadow-md);
        font-size: var(--mj-text-sm, 0.875rem);
      }
      .mj-mtg-toast__icon {
        color: var(--mj-status-success);
      }
      .mj-mtg-toast__text {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        font-weight: var(--mj-font-medium, 500);
      }
      .mj-mtg-room {
        display: block;
        height: 100%;
      }
      .mj-mtg-back-btn {
        align-self: flex-start;
      }
      .mj-mtg-home__header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }
      .mj-mtg-home__title {
        margin: 0;
        font-size: 1.375rem;
        font-weight: 700;
        color: var(--mj-text-primary);
      }
      .mj-mtg-home__subtitle {
        margin: 0.25rem 0 0;
        font-size: 0.875rem;
        color: var(--mj-text-secondary);
      }
      .mj-mtg-home__hero {
        display: grid;
        grid-template-columns: minmax(0, 1.4fr) minmax(260px, 1fr);
        gap: 1rem;
        align-items: stretch;
      }
      .mj-mtg-home__agent-card {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        padding: 1rem 1.125rem;
        border-radius: 12px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
      }
      .mj-mtg-home__agent-head {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        color: var(--mj-brand-primary);
      }
      .mj-mtg-home__agent-title {
        margin: 0;
        font-size: 0.9375rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-mtg-home__agent-subtitle {
        margin: 0.125rem 0 0;
        font-size: 0.8125rem;
        color: var(--mj-text-secondary);
      }
      .mj-mtg-home__agent-select {
        display: block;
        width: 100%;
      }
      .mj-mtg-home__agent-model-voice:empty {
        display: none;
      }
      .mj-mtg-home__list-section {
        display: flex;
        flex-direction: column;
        gap: 0.875rem;
      }
      .mj-mtg-home__tabs {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .mj-mtg-home__grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
        gap: 1rem;
      }
      .mj-mtg-home__tile {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 0.75rem;
        border-radius: 12px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
      }
      .mj-mtg-home__tile-footer {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
        padding-top: 0.375rem;
        border-top: 1px solid var(--mj-border-subtle);
      }
      .mj-mtg-home__bizapps-card {
        display: flex;
        flex-direction: column;
        gap: 0.375rem;
        padding: 0.5rem 0.25rem;
      }
      .mj-mtg-home__bizapps-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
      }
      .mj-mtg-home__bizapps-badge {
        padding: 0.125rem 0.5rem;
        border-radius: 999px;
        font-size: 0.75rem;
        font-weight: 600;
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
        border: 1px solid var(--mj-status-info-border);
      }
      .mj-mtg-home__bizapps-status {
        font-size: 0.75rem;
        color: var(--mj-text-secondary);
      }
      .mj-mtg-home__bizapps-title {
        margin: 0;
        font-size: 1rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-mtg-home__empty {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.5rem;
        padding: 2rem 1rem;
        border-radius: 12px;
        background: var(--mj-bg-surface-card);
        border: 1px dashed var(--mj-border-strong);
        color: var(--mj-text-secondary);
        text-align: center;
      }
      .mj-mtg-home__sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
      }
      @media (max-width: 767px) {
        .mj-mtg-home,
        .mj-mtg-resource-wrapper {
          padding: 0.75rem;
        }
        .mj-mtg-home__hero,
        .mj-mtg-home__grid {
          grid-template-columns: minmax(0, 1fr);
        }
        .mj-mtg-home button,
        .mj-mtg-resource-wrapper button {
          min-height: 44px;
          min-width: 44px;
        }
      }
    `,
  ],
})
export class MeetingsResource extends BaseResourceComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private activeSessionId: string | null = null;

  /** Optional Explorer subpath base URL forwarded to `<mj-livekit-agent-room>` and widgets for `/meet/:code` URLs. */
  public ExplorerBaseUrl: string | null = null;
  public Phase: 'list' | 'schedule' | 'lobby' | 'live' | 'replay' = 'list';
  public ActiveHubTab: MeetHomeFilterTab = 'all';
  public ActiveMeeting: MeetingInfo | null = null;
  public EditingMeeting: MeetingInfo | null = null;
  public LiveRoomName = '';
  public LiveRoomMode: 'join' | 'agent' = 'join';
  public StartWithMic = true;
  public StartWithCam = false;
  public PreferredMicId: string | null = null;
  public PreferredCamId: string | null = null;
  public PreferredSpeakerId: string | null = null;
  public InitialBackgroundEffect: LiveRoomBackgroundEffect | null = null;
  public StartWithNoiseFilter = true;
  public GeneratedInviteUrl: string | null = null;
  public InviteNotice: string | null = null;
  public InviteError: string | null = null;
  public JoinError: string | null = null;
  public StartError: string | null = null;
  public EndError: string | null = null;
  public BizAppsNotice: string | null = null;
  public BizAppsError: string | null = null;
  public Starting = false;
  public HubLoading = false;
  public BizAppsInstalled = false;
  public SavingBizAppsMeetingID: string | null = null;
  public UnifiedMeetings: MeetHomeUnifiedMeetingItem[] = [];
  public AvailableAgents: MeetHomeAgentOption[] = [];
  public SelectedAgentID: string | null = null;
  /** The active Realtime co-agent — the voice that brings an AI agent into a room (`null` until loaded / when none). */
  public RealtimeCoAgentID: string | null = null;
  /**
   * Whether the user holds `Realtime: Advanced Session Controls` (may always pick a Realtime model; others see the model
   * picker only when there is a real choice). Everyone may pick a voice.
   */
  public CanPickModelVoice = false;
  /** Active Realtime models + their voices, loaded for every Meet user (voice picking). */
  public RealtimeModels: RealtimeModelVoices[] = [];
  /** The Realtime model chosen for the agent (`null` = "Default model"). */
  public SelectedModelId: string | null = null;
  /** The chosen voice's provider-native id (`null` = "Default voice"). */
  public SelectedVoice: string | null = null;
  /** The chosen voice option (by identity: two personas can share a voice id), or `null`. */
  public SelectedVoiceOption: RealtimeVoiceOption | null = null;
  /** The avatar that comes with the chosen voice, sent as the agent's preferred avatar (`null` = the agent's own). */
  public SelectedAvatarId: string | null = null;
  /** True briefly after the invitation link is copied from the toast (drives its "Copied!" flash). */
  public InviteLinkCopied = false;
  private inviteCopiedTimer: ReturnType<typeof setTimeout> | null = null;
  /** Set on destroy so a late invite/clipboard completion never runs `detectChanges` on a destroyed view. */
  private inviteViewDestroyed = false;

  /**
   * The `AgentID` the room starts agents with. The server requires one for every agent start — the initial agent and any
   * added mid-call — and it is the Realtime co-agent that voices the chosen target (`TargetAgentID`). When no co-agent is
   * configured, the chosen agent itself is sent so the start is still attempted.
   */
  public get LiveAgentID(): string | null {
    return this.RealtimeCoAgentID ?? this.SelectedAgentID;
  }

  /** The chosen agent's configured Realtime model, so "Default model" offers that model's voices; `null` when none. */
  public get SelectedAgentDefaultModelId(): string | null {
    const id = this.SelectedAgentID;
    return id ? (this.AvailableAgents.find((a) => UUIDsEqual(a.ID, id))?.DefaultModelId ?? null) : null;
  }

  /** Whether the chosen agent lets the user pick its Realtime model (`AllowModelOverride !== false`). */
  public get SelectedAgentAllowsModelOverride(): boolean {
    const id = this.SelectedAgentID;
    return !id || this.AvailableAgents.find((a) => UUIDsEqual(a.ID, id))?.AllowModelOverride !== false;
  }

  /** Whether the Meet Home model picker shows (see `ShowMeetModelPicker`). */
  public get ShowModelPicker(): boolean {
    return ShowMeetModelPicker(this.CanPickModelVoice, this.RealtimeModels, this.SelectedAgentAllowsModelOverride);
  }

  /** The chosen agent's display name (the room's name for the bot), or `null` for a people-only meeting. */
  public get SelectedAgentName(): string | null {
    const id = this.SelectedAgentID;
    return id ? (this.AvailableAgents.find((a) => UUIDsEqual(a.ID, id))?.Name ?? null) : null;
  }

  /** Effective screen-share policy mapped cleanly from `ActiveMeeting.ScreenSharePolicy`. */
  public get EffectiveInitialSharePolicy(): LiveRoomSharePolicy {
    const raw = (this.ActiveMeeting?.ScreenSharePolicy || '').trim().toLowerCase();
    if (raw === 'hostonly') {
      return 'HostOnly';
    }
    if (raw === 'disabled') {
      return 'Disabled';
    }
    return 'Everyone';
  }

  /** Configured Explorer base URL/path forwarded for subpath-aware `/meet/:code` invite generation. */
  public get ConfiguredExplorerBaseUrl(): string | null {
    const base =
      this.ExplorerBaseUrl?.trim() ||
      (typeof document !== 'undefined' ? document.querySelector('base')?.getAttribute('href')?.trim() : null) ||
      '';
    return base && base !== '/' ? base : null;
  }

  /** True when the signed-in user is the primary meeting creator (`Meeting.HostUserID`). */
  public get IsPrimaryHost(): boolean {
    const meeting = this.ActiveMeeting;
    const userID = this.ProviderToUse?.CurrentUser?.ID;
    return Boolean(meeting && userID && UUIDsEqual(meeting.HostUserID, userID));
  }

  /** True when the signed-in user holds an unbanned `CoHost` participant role for the active meeting. */
  public get IsCoHost(): boolean {
    const meeting = this.ActiveMeeting;
    const userID = this.ProviderToUse?.CurrentUser?.ID;
    if (!meeting || !userID || this.IsPrimaryHost) {
      return false;
    }
    return (meeting.Participants ?? []).some(
      (p) => (p.Role === 'Host' || p.Role === 'CoHost') && !p.BannedAt && UUIDsEqual(p.UserID, userID),
    );
  }

  /** Whether the signed-in user is the active meeting's host or a co-host. */
  public get IsHostOrCoHost(): boolean {
    return this.IsPrimaryHost || this.IsCoHost;
  }

  /** Count of live + upcoming meetings across unified Core & BizApps tiles. */
  public get UpcomingCount(): number {
    return this.UnifiedMeetings.filter((m) => !m.IsPast).length;
  }

  /** Count of ended/past meetings eligible for replay. */
  public get PastCount(): number {
    return this.UnifiedMeetings.filter((m) => m.IsPast).length;
  }

  /** Unified tiles filtered by the selected Meet Home tab (`all` | `upcoming` | `past`). */
  public get FilteredUnifiedMeetings(): MeetHomeUnifiedMeetingItem[] {
    if (this.ActiveHubTab === 'upcoming') {
      return this.UnifiedMeetings.filter((m) => !m.IsPast);
    }
    if (this.ActiveHubTab === 'past') {
      return this.UnifiedMeetings.filter((m) => m.IsPast);
    }
    return this.UnifiedMeetings;
  }

  override ngOnInit(): void {
    super.ngOnInit();
    this.registerAgentClientTools();
    this.publishAgentContext();
    void this.loadModelVoiceOptions();
    void this.initialize();
  }

  /**
   * Resolves the model-picking authorization (with `RealtimeAgentPickerComponent`'s one-time current-user refresh) and
   * loads the Realtime models + voices for every user. Best-effort: failures leave the pickers hidden.
   */
  private async loadModelVoiceOptions(): Promise<void> {
    const provider = this.ProviderToUse;
    const [canPick, models] = await Promise.all([ResolveCanPickRealtimeModel(provider), LoadMeetRealtimeModels(provider)]);
    this.CanPickModelVoice = canPick;
    this.RealtimeModels = models;
    this.cdr.markForCheck();
  }

  /** Records the model choice (`null` = "Default model"); clears the voice so it can't outlive the switch. */
  public OnModelPicked(modelId: string | null): void {
    this.SelectedModelId = modelId;
    this.OnVoicePicked(null);
  }

  /** Records the voice choice: the option itself, its voice id, and the avatar that comes with it. */
  public OnVoicePicked(option: RealtimeVoiceOption | null): void {
    this.SelectedVoiceOption = option;
    this.SelectedVoice = option?.ID ?? null;
    this.SelectedAvatarId = MeetVoiceAvatarId(option);
    this.cdr.markForCheck();
  }

  /** Clears the model, voice and avatar choice (no agent, or one that forbids the chosen model). */
  private resetModelVoice(): void {
    this.SelectedModelId = null;
    this.SelectedVoice = null;
    this.SelectedVoiceOption = null;
    this.SelectedAvatarId = null;
  }

  /** Switches the Meet Home hub filter tab (`all` | `upcoming` | `past`). */
  public SetHubTab(tab: MeetHomeFilterTab): void {
    this.ActiveHubTab = tab;
    this.cdr.markForCheck();
  }

  /**
   * Loads Core `MJ: Meetings`, checks runtime installation of `MJ_BizApps_Tasks: Meetings`
   * (zero compile-time dependency!), merges & deduplicates tiles by `CoreMeetingID` (with
   * `VideoMeetingID` fallback), and loads optional AI agents for Meet Now.
   */
  public async LoadMeetHomeData(): Promise<void> {
    this.HubLoading = true;
    this.cdr.markForCheck();
    try {
      const provider = this.ProviderToUse;
      this.BizAppsInstalled = Boolean(FindBizAppsMeetingsEntity(provider));
      const client = new GraphQLMeetingClient(provider || GraphQLDataProvider.Instance);

      const [coreMeetings, bizAppsRows, agents] = await Promise.all([
        typeof client.MyMeetings === 'function' ? client.MyMeetings().catch(() => []) : Promise.resolve([]),
        this.BizAppsInstalled ? LoadBizAppsUpcomingMeetings(provider).catch(() => []) : Promise.resolve([]),
        LoadMeetAgentCatalog(provider),
      ]);

      this.UnifiedMeetings = MergeAndDeduplicateMeetHomeMeetings(coreMeetings, bizAppsRows, (entityID) => {
        const found = provider?.Entities?.find((e) => UUIDsEqual(e.ID, entityID));
        return found?.Name ?? null;
      });
      this.applyAgentCatalog(agents);
    } catch (err) {
      LogError(`MeetingsResource.LoadMeetHomeData failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.HubLoading = false;
      this.cdr.markForCheck();
    }
  }

  /** Starts an instant meeting — optionally bridging the chosen AI agent into the live room. */
  public async StartInstantMeetWithOptionalAgent(): Promise<void> {
    if (this.Starting) {
      return;
    }
    this.Starting = true;
    this.JoinError = null;
    this.cdr.markForCheck();
    try {
      if (this.SelectedAgentID && !this.RealtimeCoAgentID) {
        // The room starts the agent as soon as it renders, so the co-agent that voices it must be known first.
        this.applyAgentCatalog(await LoadMeetAgentCatalog(this.ProviderToUse));
      }
      const client = new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance);
      const agentName = this.SelectedAgentName;
      const result = await client.CreateInstantMeeting({
        Title: agentName ? `Meet with ${agentName}` : 'Instant Meeting',
      });
      if (!result.Success || !result.Meeting) {
        this.JoinError = result.ErrorMessage || 'Failed to start instant meeting.';
        return;
      }
      this.LiveRoomMode = this.SelectedAgentID ? 'agent' : 'join';
      this.OnInstantMeetingStarted(result);
    } catch (err) {
      this.JoinError = err instanceof Error ? err.message : String(err);
    } finally {
      this.Starting = false;
      this.cdr.markForCheck();
    }
  }

  /** Opens a linked BizApps or source business entity record via Explorer `NavigationService`. */
  public async OpenBusinessMeeting(item: MeetHomeUnifiedMeetingItem): Promise<void> {
    if (!this.navigationService?.OpenEntityRecord) {
      return;
    }
    let entityName: string | null = null;
    let recordID: string | null = null;

    if (item.SourceEntityID && item.SourceRecordID) {
      entityName =
        item.SourceEntityName ??
        this.ProviderToUse?.Entities?.find((e) => UUIDsEqual(e.ID, item.SourceEntityID!))?.Name ??
        null;
      recordID = item.SourceRecordID;
    } else if (item.BizAppsMeetingID) {
      entityName = BIZAPPS_MEETINGS_ENTITY_NAME;
      recordID = item.BizAppsMeetingID;
    } else if (item.SourceEntityName && item.SourceRecordID) {
      entityName = item.SourceEntityName;
      recordID = item.SourceRecordID;
    }

    if (!entityName || !recordID) {
      return;
    }
    const key = BuildBusinessRecordCompositeKey(this.ProviderToUse, entityName, recordID);
    await this.navigationService.OpenEntityRecord(entityName, key);
  }

  /** Saves an ad-hoc Core `MJ: Meetings` call into `MJ_BizApps_Tasks: Meetings` at runtime. */
  public async SaveMeetingToBizApps(item: MeetHomeUnifiedMeetingItem): Promise<void> {
    if (!item.CoreMeeting || !this.ProviderToUse) {
      return;
    }
    this.SavingBizAppsMeetingID = item.CoreMeeting.ID;
    this.BizAppsNotice = null;
    this.BizAppsError = null;
    this.cdr.markForCheck();
    try {
      const res = await SaveCoreMeetingToBizApps(this.ProviderToUse, item.CoreMeeting);
      if (!res.Success) {
        this.BizAppsError = res.ErrorMessage || 'Could not save meeting to BizApps Meetings.';
        return;
      }
      this.BizAppsNotice = `Saved "${item.CoreMeeting.Title}" to BizApps Meetings.`;
      this.UnifiedMeetings = this.UnifiedMeetings.map((u) =>
        u.Key === item.Key
          ? {
              ...u,
              BizAppsMeetingID: res.BizAppsMeetingID ?? u.BizAppsMeetingID,
              SourceEntityName: BIZAPPS_MEETINGS_ENTITY_NAME,
              SourceRecordID: res.BizAppsMeetingID ?? u.SourceRecordID,
            }
          : u,
      );
    } finally {
      this.SavingBizAppsMeetingID = null;
      this.cdr.markForCheck();
    }
  }

  /** Opens the synchronized `<mj-meeting-replay>` workspace for a completed meeting. */
  public OnOpenReplayForMeeting(meeting: MeetingInfo): void {
    this.JoinError = null;
    this.ActiveMeeting = meeting;
    this.Phase = 'replay';
    this.UpdateQueryParams?.({ meetingId: meeting.ID, phase: 'replay', joinCode: null });
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** Opens a saved whiteboard artifact from `<mj-meeting-replay>` via Explorer `NavigationService`. */
  public async OnReplayWhiteboardOpened(wb: MeetingReplayWhiteboardItem): Promise<void> {
    if (!wb.ArtifactID || !this.navigationService?.OpenEntityRecord) {
      return;
    }
    await this.navigationService.OpenEntityRecord('MJ: Artifacts', CompositeKey.FromID(wb.ArtifactID));
  }

  /** Handles quick-launch Meet Now / Join by Code events emitted by `<mj-meet-quick-launch-widget>`. */
  public OnQuickWidgetJoinRequested(event: MeetJoinRequestedEventArgs): void {
    if (event.MeetingID) {
      void this.loadMeetingById(event.MeetingID, null);
    } else if (event.JoinCode) {
      void this.loadMeetingByJoinCode(event.JoinCode, null);
    }
  }

  /** Handles join clicks from `<mj-meet-embed-card>` tiles on Meet Home. */
  public OnEmbedCardJoinRequested(meeting: MeetingInfo, _event: MeetJoinRequestedEventArgs): void {
    this.OnJoinMeetingFromList(meeting);
  }

  /** Handles schedule persistence from `<mj-meet-schedule-panel>`. */
  public OnSchedulePanelSaved(event: AfterMeetSchedulePersistEventArgs): void {
    if (event.Meeting) {
      this.OnMeetingSaved(event.Meeting);
      void this.LoadMeetHomeData();
    }
  }

  /** Records the agent chosen in the Meet Home picker (`null` = people-only meeting). */
  public OnAgentSelected(agentID: string | null): void {
    this.SelectedAgentID = agentID;
    if (!agentID) {
      this.resetModelVoice();
    } else if (!this.SelectedAgentAllowsModelOverride && this.SelectedModelId) {
      this.OnModelPicked(null);
    }
    this.cdr.markForCheck();
  }

  /** Applies a loaded agent catalog: the call targets for the pickers and the Realtime co-agent that voices them. */
  private applyAgentCatalog(catalog: { CoAgentID: string | null; Targets: MeetHomeAgentOption[] }): void {
    this.AvailableAgents = catalog.Targets;
    this.RealtimeCoAgentID = catalog.CoAgentID;
    if (this.SelectedAgentID && !this.AvailableAgents.some((a) => UUIDsEqual(a.ID, this.SelectedAgentID!))) {
      this.SelectedAgentID = null;
      this.resetModelVoice();
    } else if (!this.SelectedAgentAllowsModelOverride && this.SelectedModelId) {
      this.OnModelPicked(null);
    }
  }

  private publishAgentContext(): void {
    if (!this.navigationService?.SetAgentContext) {
      return;
    }
    this.navigationService.SetAgentContext(this, {
      ApplicationName: 'Meet',
      Surface: 'Meet Home',
      Phase: this.Phase,
      ActiveMeetingID: this.ActiveMeeting?.ID ?? null,
      ActiveMeetingTitle: this.ActiveMeeting?.Title ?? null,
      ActiveMeetingStatus: this.ActiveMeeting?.Status ?? null,
      LiveRoomName: this.LiveRoomName || null,
      IsHostOrCoHost: this.IsHostOrCoHost,
    });
  }

  private registerAgentClientTools(): void {
    if (!this.navigationService?.SetAgentClientTools) {
      return;
    }
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'open_schedule_meeting',
        Description: 'Open the Schedule Meeting form in Meet Home.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.EditingMeeting = null;
          this.Phase = 'schedule';
          this.UpdateQueryParams?.({ phase: 'schedule', meetingId: null });
          this.publishAgentContext();
          this.cdr.markForCheck();
          return { Success: true, Data: { Phase: this.Phase } };
        },
      },
      {
        Name: 'return_to_meetings_list',
        Description: 'Exit the current schedule/lobby/replay phase and return to Meet Home.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          if (this.Phase === 'schedule') {
            this.OnScheduleCancelled();
          } else if (this.Phase === 'lobby') {
            this.OnLobbyCancelled();
          } else if (this.Phase === 'replay') {
            this.OnReplayClosed();
          }
          this.publishAgentContext();
          this.cdr.markForCheck();
          return { Success: true, Data: { Phase: this.Phase } };
        },
      },
    ]);
  }

  private async initialize(): Promise<void> {
    const config = this.Data?.Configuration as { MeetingID?: string; JoinCode?: string; Phase?: string } | undefined;
    const qp = typeof this.GetQueryParams === 'function' ? this.GetQueryParams() : {};
    const requestedPhase = qp['phase']?.trim() || config?.Phase?.trim() || null;
    const initialMeetingId = config?.MeetingID || this.Data?.ResourceRecordID || qp['meetingId']?.trim();
    const initialJoinCode = config?.JoinCode?.trim() || qp['joinCode']?.trim() || null;
    if (initialMeetingId) {
      await this.loadMeetingById(initialMeetingId, requestedPhase);
    } else if (initialJoinCode) {
      await this.loadMeetingByJoinCode(initialJoinCode, requestedPhase);
    } else if (requestedPhase === 'schedule') {
      this.Phase = 'schedule';
    } else {
      await this.LoadMeetHomeData();
    }
    this.publishAgentContext();
    this.NotifyLoadComplete();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const meetingId = params['meetingId']?.trim();
    const joinCode = params['joinCode']?.trim();
    const requestedPhase = params['phase']?.trim() || null;
    if (meetingId) {
      const sameMeeting = UUIDsEqual(this.ActiveMeeting?.ID ?? '', meetingId);
      const wantsReplay = requestedPhase === 'replay';
      if (!sameMeeting || (wantsReplay && this.Phase !== 'replay')) {
        void this.loadMeetingById(meetingId, requestedPhase);
      }
      return;
    }
    if (joinCode) {
      void this.loadMeetingByJoinCode(joinCode, requestedPhase);
      return;
    }
    if (requestedPhase === 'schedule') {
      this.EditingMeeting = null;
      this.JoinError = null;
      this.Phase = 'schedule';
      this.cdr.markForCheck();
    } else if ('phase' in params || 'meetingId' in params || 'joinCode' in params) {
      this.ActiveMeeting = null;
      this.EditingMeeting = null;
      this.Phase = 'list';
      this.cdr.markForCheck();
    }
  }

  private async loadMeetingByJoinCode(joinCode: string, requestedPhase?: string | null): Promise<void> {
    const normalized = joinCode.trim().toUpperCase().replace(/[\s-]+/g, '');
    if (!normalized) {
      return;
    }
    this.JoinError = null;
    try {
      const client = new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance);
      const preview = await client.ResolveGuestMeetingPreview({ joinCode: normalized });
      if (!preview.Success || !preview.MeetingID) {
        this.ActiveMeeting = null;
        this.Phase = 'list';
        this.JoinError = preview.ErrorMessage || `No active meeting found for join code '${normalized}'.`;
        this.UpdateQueryParams?.({ joinCode: null, meetingId: null, phase: null });
        this.cdr.markForCheck();
        return;
      }
      const loaded = await this.loadMeetingById(preview.MeetingID, requestedPhase);
      if (!loaded) {
        this.ActiveMeeting = null;
        this.Phase = 'list';
        this.JoinError = `Meeting '${normalized}' is not accessible in Meet Home. Open /meet/${encodeURIComponent(normalized)} to join with the code.`;
        this.UpdateQueryParams?.({ joinCode: null, meetingId: null, phase: null });
        this.cdr.markForCheck();
      }
    } catch (err) {
      this.ActiveMeeting = null;
      this.Phase = 'list';
      this.JoinError = err instanceof Error ? err.message : `Unable to resolve join code '${normalized}'.`;
      this.cdr.markForCheck();
    }
  }

  private async loadMeetingById(meetingId: string, requestedPhase?: string | null): Promise<boolean> {
    try {
      const client = new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance);
      const meeting = await client.GetMeeting(meetingId);
      if (!meeting) {
        return false;
      }
      if (requestedPhase === 'replay') {
        this.JoinError = null;
        this.GeneratedInviteUrl = null;
        this.InviteNotice = null;
        this.InviteError = null;
        this.ActiveMeeting = meeting;
        this.Phase = 'replay';
        this.cdr.markForCheck();
        return true;
      }
      if (meeting.Status === 'Ended' || meeting.Status === 'Cancelled') {
        this.ActiveMeeting = null;
        this.Phase = 'list';
        this.UpdateQueryParams?.({ meetingId: null, phase: null });
        this.cdr.markForCheck();
        return true;
      }
      this.JoinError = null;
      this.GeneratedInviteUrl = null;
      this.InviteNotice = null;
      this.InviteError = null;
      this.ActiveMeeting = meeting;
      this.Phase = 'lobby';
      this.cdr.markForCheck();
      return true;
    } catch (err) {
      console.warn('MeetingsResource: unable to resolve meeting deep-link', err);
      return false;
    }
  }

  public OnReplayClosed(): void {
    this.ActiveMeeting = null;
    this.Phase = 'list';
    this.UpdateQueryParams?.({ meetingId: null, phase: null, joinCode: null });
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public OnScheduleRequested(): void {
    this.EditingMeeting = null;
    this.Phase = 'schedule';
    this.UpdateQueryParams?.({ phase: 'schedule', meetingId: null });
  }

  public OnEditMeetingRequested(meeting: MeetingInfo): void {
    this.EditingMeeting = meeting;
    this.Phase = 'schedule';
    this.UpdateQueryParams?.({ phase: 'schedule', meetingId: meeting.ID });
  }

  public OnMeetingSaved(meeting: MeetingInfo): void {
    this.GeneratedInviteUrl = null;
    this.InviteNotice = null;
    this.InviteError = null;
    this.ActiveMeeting = meeting;
    this.EditingMeeting = null;
    this.Phase = 'lobby';
    this.UpdateQueryParams?.({ meetingId: meeting.ID, phase: null });
  }

  public OnScheduleCancelled(): void {
    this.EditingMeeting = null;
    this.Phase = 'list';
    this.UpdateQueryParams?.({ phase: null, meetingId: null });
  }

  public OnJoinMeetingFromList(meeting: MeetingInfo): void {
    this.EndError = null;
    this.GeneratedInviteUrl = null;
    this.InviteNotice = null;
    this.InviteError = null;
    this.LiveRoomMode = 'join';
    this.ActiveMeeting = meeting;
    this.Phase = 'lobby';
    this.UpdateQueryParams?.({ meetingId: meeting.ID, phase: null });
    this.publishAgentContext();
  }

  public OnInstantMeetingStarted(result: StartMeetingResult): void {
    if (!result.Success || !result.Meeting) {
      return;
    }
    this.EndError = null;
    this.StartError = null;
    this.GeneratedInviteUrl = null;
    this.InviteNotice = null;
    this.InviteError = null;
    this.ActiveMeeting = result.Meeting;
    this.LiveRoomName = result.RoomName || result.Meeting.RoomName;
    this.Phase = 'live';
    this.UpdateQueryParams?.({ meetingId: result.Meeting.ID, phase: null });
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public async OnJoinConfirmed(prefs: MJMeetingLobbyJoinEvent & Partial<MJMeetingLobbyJoinPrefs>): Promise<void> {
    if (this.Starting) {
      return;
    }
    this.StartError = null;
    try {
      if (!(await this.startMeetingIfHost())) {
        return;
      }
      this.StartWithMic = prefs.startWithAudio;
      this.StartWithCam = prefs.startWithVideo;
      this.PreferredMicId = prefs.microphoneDeviceId ?? null;
      this.PreferredCamId = prefs.cameraDeviceId ?? null;
      this.PreferredSpeakerId = prefs.speakerDeviceId ?? null;
      this.InitialBackgroundEffect = prefs.backgroundEffect ?? null;
      this.StartWithNoiseFilter = prefs.noiseFilterEnabled ?? true;
      this.LiveRoomName = this.ActiveMeeting?.RoomName || '';
      this.Phase = 'live';
    } finally {
      this.cdr.markForCheck();
    }
  }

  private async startMeetingIfHost(): Promise<boolean> {
    const meeting = this.ActiveMeeting;
    if (!meeting || meeting.Status === 'Live' || !this.IsHostOrCoHost) {
      return true;
    }
    this.Starting = true;
    this.cdr.markForCheck();
    try {
      const result = await new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance).StartMeeting(meeting.ID);
      if (!result.Success) {
        this.StartError = result.ErrorMessage || 'The server did not say why.';
        LogError(`MeetingsResource: StartMeeting failed for meeting ${meeting.ID}: ${this.StartError}`);
        return false;
      }
      this.ActiveMeeting = result.Meeting ?? meeting;
      return true;
    } finally {
      this.Starting = false;
    }
  }

  public OnLobbyCancelled(): void {
    this.StartError = null;
    this.ActiveMeeting = null;
    this.Phase = 'list';
    this.UpdateQueryParams?.({ meetingId: null, phase: null });
    this.publishAgentContext();
  }

  public OnLiveRoomError(error: LiveRoomError): void {
    if (error.Kind === 'end-meeting') {
      this.EndError = error.Message;
      this.cdr.markForCheck();
    }
  }

  public OnLiveRoomStateSync(state: LiveRoomStateSnapshot, roomComp: MJLiveKitRoomComponent): void {
    if (state.Status !== 'connected') {
      return;
    }
    const meetSession = this.resolveMeetSession();
    const sessionId = this.ActiveMeeting?.ID ?? (state.RoomName || this.LiveRoomName || 'meet-live');
    const activeSpeakerId = state.ActiveSpeakerIdentities?.[0] ?? null;
    const all = state.Local ? [state.Local, ...state.Remote] : [...state.Remote];
    const speaker = activeSpeakerId ? all.find((p) => p.Identity === activeSpeakerId) : null;

    if (this.activeSessionId !== sessionId) {
      this.activeSessionId = sessionId;
      meetSession?.StartSession(
        {
          SessionId: sessionId,
          RoomName: state.RoomName || this.LiveRoomName,
          MeetingId: this.ActiveMeeting?.ID ?? null,
          Title: this.ActiveMeeting?.Title || state.RoomName || 'Meeting',
          SourceDriverClass: 'MeetingsResource',
          MicrophoneEnabled: state.LocalMedia.MicrophoneEnabled,
          CameraEnabled: state.LocalMedia.CameraEnabled,
          ScreenShareEnabled: state.LocalMedia.ScreenShareEnabled,
          ActiveSpeakerName: speaker?.DisplayName ?? null,
          ParticipantCount: all.length,
          PreviewVideoStream: null,
        },
        {
          ToggleMicrophone: () => roomComp.ToggleMicrophone(),
          ToggleCamera: () => roomComp.ToggleCamera(),
          LeaveCall: () => roomComp.LeaveRoom(),
        },
      );
      return;
    }

    meetSession?.UpdateSession({
      MicrophoneEnabled: state.LocalMedia.MicrophoneEnabled,
      CameraEnabled: state.LocalMedia.CameraEnabled,
      ScreenShareEnabled: state.LocalMedia.ScreenShareEnabled,
      ActiveSpeakerName: speaker?.DisplayName ?? null,
      ParticipantCount: all.length,
    });
  }

  public async OnInvitePeopleRequested(_roomName: string): Promise<void> {
    if (!this.ActiveMeeting?.ID) {
      return;
    }
    this.InviteError = null;
    this.InviteNotice = null;
    this.renderInviteToast();
    try {
      const client = new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance);
      const result = await client.CreateMeetingGuestInvite({
        MeetingID: this.ActiveMeeting.ID,
      });
      if (!result.Success || !result.RedemptionUrl) {
        this.InviteError = result.ErrorMessage || 'Could not generate a meeting invitation link.';
        this.renderInviteToast();
        return;
      }
      this.GeneratedInviteUrl = result.RedemptionUrl;
      const copied = await this.writeToClipboard(result.RedemptionUrl);
      // Never the raw URL: it carries a long redemption token. The toast's Copy Link button copies it again.
      this.InviteNotice = copied ? 'Invitation link copied to clipboard' : 'Invitation link ready';
    } catch (err) {
      this.InviteError = err instanceof Error ? err.message : String(err);
    } finally {
      this.renderInviteToast();
    }
  }

  /** Copies the generated invitation link again (the toast's Copy Link button) and flashes "Copied!". */
  public async CopyInviteLink(): Promise<void> {
    const url = this.GeneratedInviteUrl;
    if (!url) {
      return;
    }
    const copied = await this.writeToClipboard(url);
    if (!copied) {
      this.InviteNotice = 'Invitation link ready';
      this.renderInviteToast();
      return;
    }
    this.InviteNotice = 'Invitation link copied to clipboard';
    this.InviteLinkCopied = true;
    this.clearInviteCopiedTimer();
    this.inviteCopiedTimer = setTimeout(() => {
      this.InviteLinkCopied = false;
      this.inviteCopiedTimer = null;
      this.renderInviteToast();
    }, INVITE_COPIED_FLASH_MS);
    this.renderInviteToast();
  }

  /** Dismisses the invitation toast (the link stays available to the room's own Copy link pill). */
  public DismissInviteNotice(): void {
    this.InviteNotice = null;
    this.InviteLinkCopied = false;
    this.clearInviteCopiedTimer();
    this.cdr.markForCheck();
  }

  /**
   * Renders the invite toast now. The invite/copy handlers finish after async GraphQL and clipboard work, which can
   * resolve outside a change-detection pass, so `markForCheck` alone left the toast unpainted until the next event.
   */
  private renderInviteToast(): void {
    this.cdr.markForCheck();
    if (this.inviteViewDestroyed) {
      return;
    }
    this.cdr.detectChanges();
  }

  /** Writes `text` to the clipboard; `false` when the browser has no clipboard or blocks the write (e.g. unfocused frame). */
  private async writeToClipboard(text: string): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  private clearInviteCopiedTimer(): void {
    if (this.inviteCopiedTimer) {
      clearTimeout(this.inviteCopiedTimer);
      this.inviteCopiedTimer = null;
    }
  }

  public OnRoomSharePolicyChanged(policy: LiveRoomSharePolicy): void {
    if (this.ActiveMeeting) {
      this.ActiveMeeting = { ...this.ActiveMeeting, ScreenSharePolicy: policy };
    }
  }

  public OnLiveRoomLeft(): void {
    if (this.activeSessionId) {
      this.resolveMeetSession()?.ClearSession(this.activeSessionId);
      this.activeSessionId = null;
    }
    this.GeneratedInviteUrl = null;
    this.InviteNotice = null;
    this.InviteError = null;
    this.InviteLinkCopied = false;
    this.clearInviteCopiedTimer();
    this.LiveRoomName = '';
    this.LiveRoomMode = 'join';
    this.ActiveMeeting = null;
    this.Phase = 'list';
    this.UpdateQueryParams?.({ meetingId: null, phase: null });
    this.publishAgentContext();
    void this.LoadMeetHomeData();
  }

  override ngOnDestroy(): void {
    this.inviteViewDestroyed = true;
    this.clearInviteCopiedTimer();
    if (this.activeSessionId) {
      this.resolveMeetSession()?.ClearSession(this.activeSessionId);
      this.activeSessionId = null;
    }
    super.ngOnDestroy();
  }

  private resolveMeetSession(): MeetActiveSessionService | null {
    const candidate = MJGlobal.Instance.GetGlobalObjectStore()?.['___SINGLETON__MeetActiveSessionService'];
    return candidate && typeof (candidate as MeetActiveSessionService).StartSession === 'function'
      ? (candidate as MeetActiveSessionService)
      : null;
  }

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return this.ActiveMeeting?.Title || 'Meet Home';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-video';
  }
}
