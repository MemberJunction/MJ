import { ChangeDetectorRef, Component, HostListener, OnInit, inject } from '@angular/core';
import { takeUntil, type Subscription } from 'rxjs';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { CompositeKey, LogError, Metadata, type IMetadataProvider } from '@memberjunction/core';
import { MJGlobal, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
  GraphQLDataProvider,
  GraphQLMeetingClient,
  type MeetingInfo,
  type RealtimeModelVoices,
  type RealtimeVoiceOption,
  type StartMeetingResult,
} from '@memberjunction/graphql-dataprovider';
import {
  CreateMeetSessionOwnerToken,
  MEET_APPLICATION_ID,
  type MeetActiveSessionRegistration,
  type MeetActiveSessionService,
} from '@memberjunction/ng-base-application';
import type {
  AfterMeetSchedulePersistEventArgs,
  MeetLinkedRecord,
  MeetMemoryFeedUpdate,
  MeetProposalDecisions,
  MeetProposedAction,
  MeetingRecapAskAgentRequest,
  MeetingRecapAskAgentResult,
  MeetingRecapDecisionItem,
  MJLiveKitRoomComponent,
  MJMeetingLobbyJoinEvent,
  MJMeetingLobbyJoinPrefs,
  MeetAgendaRow,
  MeetIcsInviteSender,
  MeetJoinRequestedEventArgs,
  MeetMemoryFilter,
  MeetMemoryRow,
  MeetRecordingFlags,
  MeetHomeScheduleConfirmation,
  MeetingReplayWhiteboardItem,
  MeetHomeRowSource,
} from '@memberjunction/ng-mj-livekit-room';
import {
  BuildMeetAgendaRows,
  BuildMeetAiAgentStatus,
  BuildMeetMemoryRows,
  BuildMeetScheduleConfirmation,
  FilterMeetMemoryRows,
  LoadMeetAgentCatalog,
  LoadMeetRecordingFlags,
  MEET_HOME_RECENT_MEMORY_COUNT,
  MEET_MEMORY_FILTERS,
  MeetPendingInstantMeetings,
  MeetScheduledAgentStartSettings,
  MergeMeetProposedActions,
  MeetVoiceAvatarId,
  ReadMeetScheduledAgentBehavior,
  ResolveMeetShareBaseUrl,
  ShowMeetModelPicker,
  TriggerIcsFileDownload,
  BuildMeetJoinLink,
} from '@memberjunction/ng-mj-livekit-room';
import {
  AskMeetingRecapQuestion,
  CreateInMemoryMeetProposalSettingsStore,
  ExecuteMeetProposedActionAsTask,
  GetPrimaryMeetProposalSettingsStore,
  MeetProposedActionLedger,
  type MeetActionExecutionResult,
  type MeetProposalSettingsStore,
} from './meet-ai-memory-operations';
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
/** The AI co-host behavior picked in the Green Room (On Cue / Silent Scribe / Co-Host). */
type MeetBehaviorMode = MJMeetingLobbyJoinPrefs['BehaviorMode'];

/**
 * The resource's phases: Meet Home / Library (`list`), the Schedule form (`schedule`), its confirmation (`scheduled`),
 * the Green Room (`lobby`), the live call (`live`), and the post-call recap (`replay`).
 */
export type MeetResourcePhase = 'list' | 'schedule' | 'scheduled' | 'lobby' | 'live' | 'replay';

/**
 * Which Meet nav item opened this resource (`Data.Configuration.View`, set by the Meet app's
 * `DefaultNavItems`): `home` is Meetings (agenda + recent memory), `library` is Library & Recaps. Both share
 * `MeetingsResource` so Library never forks the meeting/recap plumbing.
 */
export type MeetResourceView = 'home' | 'library';

/**
 * The CONNECTED live call: an immutable snapshot taken the moment the user joins, separate from whatever meeting the
 * resource is browsing (`ActiveMeeting` — a recap, the schedule form, another Green Room). The live room binds only to
 * this, so browsing never retargets chat, whiteboards, host permissions, recording or "End for all"; the PiP's Return
 * restores exactly this call. Replaced only by leaving the call.
 */
export interface MeetConnectedCallSession {
  readonly Meeting: MeetingInfo;
  readonly RoomName: string;
  readonly RoomMode: 'join' | 'agent';
  /** The `AgentID` agents start with (the Realtime co-agent), or `null`. */
  readonly AgentID: string | null;
  /** The AI co-host the call started with (`TargetAgentID`), or `null` for a people-only call. */
  readonly TargetAgentID: string | null;
  readonly AgentName: string | null;
  readonly BehaviorMode: MeetBehaviorMode | null;
  readonly ModelId: string | null;
  readonly Voice: string | null;
  readonly AvatarId: string | null;
  readonly IsPrimaryHost: boolean;
  readonly IsCoHost: boolean;
}

/** The Meet app's nav item labels (`.meet-application.json`), used to target the Library and tag the call's tab. */
export const MEET_MEETINGS_NAV_ITEM = 'Meetings';
export const MEET_LIBRARY_NAV_ITEM = 'Library';

/** Resolves the requested Meet view from a resource configuration bag (anything unknown → `home`). */
export function ResolveMeetResourceView(configuration: { View?: string } | null | undefined): MeetResourceView {
  return configuration?.View?.trim().toLowerCase() === 'library' ? 'library' : 'home';
}

/** Selectable AI agent option offered in the Green Room. */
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

/** The business-meeting actions a Meet Home row offers in its overflow menu. */
export interface MeetRowOverflowActions {
  Item: MeetHomeUnifiedMeetingItem;
  CanOpenBusinessMeeting: boolean;
  CanSaveToBizApps: boolean;
}

/** How long the confirmation's "Copied" flash shows after copying the join link (UX flash, ms). */
const JOIN_LINK_COPIED_FLASH_MS = 2000;

/**
 * Tree-shaking retention helper guaranteeing `MeetingsResource` keeps its `@RegisterClass`
 * decorator across production bundles (`startupExport` convention).
 */
export function LoadMeetingsResource(): void {
  void MeetingsResource;
}

/** The Meet surface's template, shared by the Meetings and Library resources (one view, two registered identities). */
export const MEETINGS_RESOURCE_TEMPLATE = `
    @if (LiveCallActive) {
      <!-- The live room stays mounted while the call is minimized to the PiP (hidden, not destroyed), so the call
           survives returning to Meet Home. -->
      <div
        class="mj-mtg-live-container"
        data-testid="meet-live-container"
        [class.mj-mtg-live-container--minimized]="Phase !== 'live'"
        [attr.aria-hidden]="Phase !== 'live'">
        <!-- Every binding below reads the CONNECTED call (ConnectedCall), never the meeting being browsed, scheduled or
             recapped: opening another meeting's recap while minimized can never retarget this room. -->
        <mj-livekit-agent-room
          #liveMeetingRoom
          class="mj-mtg-room"
          [Mode]="LiveRoomMode"
          [RoomName]="LiveRoomName"
          [Title]="LiveMeeting?.Title || null"
          [AgentID]="ConnectedCall?.AgentID ?? null"
          [TargetAgentID]="ConnectedCall?.TargetAgentID ?? null"
          [AgentName]="ConnectedCall?.AgentName ?? null"
          [BehaviorMode]="ConnectedCall?.BehaviorMode ?? null"
          [AvailableAgents]="AvailableAgents"
          [RealtimeModelID]="ConnectedCall?.ModelId ?? null"
          [RealtimeVoice]="ConnectedCall?.Voice ?? null"
          [PreferredAvatarId]="ConnectedCall?.AvatarId ?? null"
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
          [IsHost]="ConnectedCall?.IsPrimaryHost ?? false"
          [IsCoHost]="ConnectedCall?.IsCoHost ?? false"
          [CanReclaimHost]="ConnectedCall?.IsPrimaryHost ?? false"
          [InitialLockState]="LiveMeeting?.LockState === 'Locked' ? 'Locked' : 'Unlocked'"
          [InitialSharePolicy]="LiveSharePolicy"
          [ExplorerBaseUrl]="ConfiguredExplorerBaseUrl"
          [InitialParticipants]="LiveMeeting?.Participants ?? []"
          [ShowAgentState]="true"
          [ShowWhiteboard]="true"
          [EnablePinning]="true"
          [EnableLayoutSwitcher]="true"
          [EnableLeaveControl]="true"
          [EnableEndForAll]="(ConnectedCall?.IsPrimaryHost || ConnectedCall?.IsCoHost) ?? false"
          [MeetingID]="LiveMeeting?.ID ?? null"
          [JoinCode]="LiveMeeting?.JoinCode ?? null"
          [RecordingPolicy]="LiveMeeting?.RecordingPolicy ?? 'Allowed'"
          [EnableRecording]="LiveRecordingEnabled"
          [IsRecording]="LiveMeeting?.IsRecording ?? false"
          [CallStartedAt]="LiveMeeting?.StartedAt ?? null"
          [ShortcutsActive]="LiveShortcutsActive"
          [ProposedActionExecutor]="ProposedActionExecutor"
          [ProposedActions]="LiveProposedActions"
          [ProposalDecisions]="LiveProposalDecisions"
          (ProposedActionDismissed)="OnProposedActionDismissed($event)"
          (MemoryUpdateReceived)="OnMemoryUpdateReceived($event)"
          [ShowExplorerBack]="true"
          ExplorerBackLabel="Explorer"
          (ExplorerBackRequested)="OnExplorerBackRequested()"
          (LinkedRecordOpened)="OnLinkedRecordOpened($event)"
          (Connected)="OnLiveRoomStateSync($event, liveMeetingRoom)"
          (StateChanged)="OnLiveRoomStateSync($event, liveMeetingRoom)"
          (SharePolicyChanged)="OnRoomSharePolicyChanged($event)"
          (ErrorOccurred)="OnLiveRoomError($event)"
          (Disconnected)="OnLiveRoomLeft()"
        ></mj-livekit-agent-room>
      </div>
    }
    @switch (Phase) {
      @case ('live') {
        <!-- The live room renders above (kept mounted across minimize). -->
      }
      @case ('lobby') {
        @if (ActiveMeeting) {
          <div class="mj-mtg-resource-wrapper mj-mtg-resource-wrapper--lobby" data-testid="meet-green-room">
            <button type="button" mjButton Variant="flat" Size="sm" class="mj-mtg-back-btn" (click)="OnLobbyCancelled()">
              <i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to Meetings
            </button>
            @if (StartError) {
              <mj-alert Variant="error" Title="The meeting could not start" [Message]="StartError" [Dismissible]="true"></mj-alert>
            }
            <mj-meeting-lobby
              [Meeting]="ActiveMeeting"
              [Provider]="ProviderToUse"
              [ShowBackButton]="false"
              [ShowInviteButton]="CanInviteFromGreenRoom"
              [Joining]="JoinInFlight"
              [AgentOptions]="AvailableAgents"
              [SelectedAgentID]="SelectedAgentID"
              [BehaviorMode]="SelectedBehaviorMode"
              [RealtimeModels]="RealtimeModels"
              [CanPickModelVoice]="CanPickModelVoice"
              [ModelId]="SelectedModelId"
              [Voice]="SelectedVoiceOption"
              (SelectedAgentIDChange)="OnAgentSelected($event)"
              (BehaviorModeChange)="OnBehaviorSelected($event)"
              (ModelIdChange)="OnModelPicked($event)"
              (VoiceChange)="OnVoicePicked($event)"
              (JoinPrefsConfirmed)="OnJoinConfirmed($event)"
              (InvitePeopleRequested)="OnGreenRoomInviteRequested()"
              (Cancelled)="OnLobbyCancelled()"
            ></mj-meeting-lobby>
            @if (GreenRoomInviteOpen) {
              <mj-meet-invite-dialog
                data-testid="meet-green-room-invite"
                [Visible]="GreenRoomInviteOpen"
                [Provider]="ProviderToUse"
                [MeetingID]="ActiveMeeting.ID"
                [MeetingTitle]="ActiveMeeting.Title"
                [JoinUrl]="GreenRoomJoinUrl"
                [AccessPolicy]="ActiveMeeting.AccessPolicy ?? null"
                [WaitingRoomEnabled]="!!ActiveMeeting.WaitingRoomEnabled"
                (InviteShared)="OnGreenRoomInviteShared()"
                (Closed)="GreenRoomInviteOpen = false"
              ></mj-meet-invite-dialog>
            }
          </div>
        }
      }
      @case ('schedule') {
        <div class="mj-mtg-resource-wrapper mj-mtg-resource-wrapper--schedule" data-testid="meet-home-schedule-view">
          <button type="button" mjButton Variant="flat" Size="sm" class="mj-mtg-back-btn" (click)="OnScheduleCancelled()">
            <i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to Meetings
          </button>
          @if (EditingMeeting) {
            <mj-meeting-schedule-form
              [Provider]="ProviderToUse"
              [Meeting]="EditingMeeting"
              [PublicBaseUrl]="PublicMeetBaseUrl"
              [ShowConfirmation]="false"
              (AfterSave)="OnScheduleFormSaved($event)"
              (Cancelled)="OnScheduleCancelled()"
            ></mj-meeting-schedule-form>
          } @else {
            <mj-meet-schedule-panel
              [Provider]="ProviderToUse"
              [ShowCancelButton]="true"
              [ShowJoinAfterSave]="false"
              [PublicBaseUrl]="PublicMeetBaseUrl"
              [InviteSender]="IcsInviteSender"
              [AgentOptions]="ScheduleAgentOptions"
              (AfterSchedule)="OnSchedulePanelSaved($event)"
              (CancelRequested)="OnScheduleCancelled()"
            ></mj-meet-schedule-panel>
          }
        </div>
      }
      @case ('scheduled') {
        @if (ScheduledConfirmation; as confirmation) {
          <div class="mj-mtg-resource-wrapper mj-mtg-confirm" data-testid="meet-schedule-confirmation">
            <header class="mj-mtg-confirm__head">
              <i class="fa-solid fa-circle-check mj-mtg-confirm__icon" aria-hidden="true"></i>
              <div>
                <h1 class="mj-mtg-confirm__title">{{ confirmation.IsEdit ? 'Meeting updated' : 'Meeting scheduled' }}</h1>
                <p class="mj-mtg-confirm__when" data-testid="meet-confirm-when">{{ confirmation.WhenLabel }}</p>
              </div>
            </header>
            <div class="mj-mtg-confirm__status" data-testid="meet-confirm-invite-status" [attr.data-sent]="confirmation.InviteSent">
              <i class="fa-solid" [class.fa-envelope-circle-check]="confirmation.InviteSent === true" [class.fa-circle-info]="confirmation.InviteSent !== true" aria-hidden="true"></i>
              <span>{{ confirmation.InviteStatus }}</span>
            </div>
            @if (confirmation.JoinUrl) {
              <div class="mj-mtg-confirm__link">
                <span class="mj-mtg-confirm__label">Join link</span>
                <code class="mj-mtg-confirm__url" data-testid="meet-confirm-join-url">{{ confirmation.JoinUrl }}</code>
                <button mjButton type="button" Variant="outline" Size="sm" data-testid="meet-confirm-copy-link" (click)="CopyConfirmationJoinLink()">
                  <i class="fa-solid" [class.fa-copy]="!JoinLinkCopied" [class.fa-check]="JoinLinkCopied" aria-hidden="true"></i>
                  <span>{{ JoinLinkCopied ? 'Copied' : 'Copy link' }}</span>
                </button>
              </div>
            }
            <div class="mj-mtg-confirm__actions">
              <button mjButton type="button" Variant="primary" Size="sm" data-testid="meet-confirm-done" (click)="OnConfirmationDone()">Done</button>
              <button mjButton type="button" Variant="outline" Size="sm" data-testid="meet-confirm-green-room" (click)="OnConfirmationOpenGreenRoom()">
                <i class="fa-solid fa-door-open" aria-hidden="true"></i>
                <span>Open Green Room</span>
              </button>
              @if (confirmation.IcsContent) {
                <button mjButton type="button" Variant="flat" Size="sm" data-testid="meet-confirm-ics" (click)="DownloadConfirmationIcs()">
                  <i class="fa-solid fa-calendar-plus" aria-hidden="true"></i>
                  <span>Download .ics</span>
                </button>
              }
            </div>
          </div>
        }
      }
      @case ('replay') {
        @if (ActiveMeeting; as replayMeeting) {
          <div class="mj-mtg-resource-wrapper" data-testid="meetings-resource-replay">
            <button type="button" mjButton Variant="flat" Size="sm" class="mj-mtg-back-btn" data-testid="meet-replay-back-btn" (click)="OnReplayClosed()">
              <i class="fa-solid fa-arrow-left" aria-hidden="true"></i> {{ View === 'library' ? 'Back to Library' : 'Back to Meetings' }}
            </button>
            @if (EndError) {
              <mj-alert Variant="error" Title="The meeting did not end" [Message]="EndError" [Dismissible]="true" (Dismissed)="EndError = null"></mj-alert>
            }
            <mj-meeting-replay
              [Meeting]="replayMeeting"
              [Provider]="ProviderToUse"
              [AskAgentHandler]="RecapAskHandler"
              (RecordOpened)="OnRecapRecordOpened($event)"
              (ProjectOpened)="OnReplayProjectOpened($event)"
              (WhiteboardOpened)="OnReplayWhiteboardOpened($event)"
              (CloseRequested)="OnReplayClosed()"
            ></mj-meeting-replay>
          </div>
        }
      }
      @default {
        <div class="mj-mtg-home" [attr.data-testid]="View === 'library' ? 'meet-library' : 'meet-home-hub'">
          <header class="mj-mtg-home__hero">
            <div class="mj-mtg-home__title-group">
              <h1 class="mj-mtg-home__title">{{ View === 'library' ? 'Library & Recaps' : 'Meetings' }}</h1>
              <p class="mj-mtg-home__subtitle">
                @if (View === 'library') {
                  Every past meeting with its honest status: video recap, notes only, or no recording.
                } @else {
                  {{ TodaySummary }} · Times in your local time zone
                }
              </p>
            </div>
            @if (View === 'home') {
              <div class="mj-mtg-launch" data-testid="meet-launch-bar">
                <button mjButton type="button" Variant="primary" data-testid="meet-start-meeting-btn" [disabled]="Starting" (click)="StartMeeting()">
                  <i class="fa-solid" [class.fa-video]="!Starting" [class.fa-spinner]="Starting" [class.fa-spin]="Starting" aria-hidden="true"></i>
                  <span>{{ Starting ? 'Starting…' : 'Start meeting' }}</span>
                </button>
                <button mjButton type="button" Variant="secondary" data-testid="meet-schedule-btn" (click)="OnScheduleRequested()">
                  <i class="fa-regular fa-calendar-plus" aria-hidden="true"></i>
                  <span>Schedule</span>
                </button>
                <form class="mj-mtg-launch__code" (submit)="$event.preventDefault(); JoinByCode()">
                  <i class="fa-solid fa-keyboard" aria-hidden="true"></i>
                  <input
                    class="mj-mtg-launch__code-input"
                    type="text"
                    name="joinCode"
                    autocomplete="off"
                    placeholder="Enter meeting code"
                    aria-label="Meeting code"
                    data-testid="meet-join-code-input"
                    [value]="JoinCodeInput"
                    (input)="OnJoinCodeInput($event)" />
                  <button mjButton type="submit" Variant="flat" Size="sm" data-testid="meet-join-code-btn" [disabled]="!JoinCodeInput.trim() || JoiningByCode">
                    {{ JoiningByCode ? 'Joining…' : 'Join' }}
                  </button>
                </form>
              </div>
            }
          </header>

          @if (LiveCallActive) {
            <!-- Meet Home with a call running = the call is minimized to the PiP. -->
            <div class="mj-mtg-incall" role="status" data-testid="meet-in-call-banner">
              <span class="mj-mtg-incall__dot" aria-hidden="true"></span>
              <span class="mj-mtg-incall__text">You're in <strong>{{ LiveMeeting?.Title || 'a meeting' }}</strong></span>
              <button mjButton type="button" Variant="primary" Size="sm" data-testid="meet-return-to-call-btn" (click)="RestoreLiveCall()">Return to call</button>
            </div>
          }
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

          @if (View === 'home') {
            <div class="mj-mtg-home__grid">
              <section class="mj-mtg-panel" aria-labelledby="meet-agenda-heading" data-testid="meet-agenda">
                <div class="mj-mtg-panel__head">
                  <h2 id="meet-agenda-heading" class="mj-mtg-panel__title">Today's Agenda</h2>
                  <button mjButton type="button" Variant="flat" Size="sm" data-testid="meet-home-refresh-btn" [disabled]="HubLoading" (click)="LoadMeetHomeData()">
                    <i class="fa-solid fa-arrows-rotate" [class.fa-spin]="HubLoading" aria-hidden="true"></i>
                    <span>Refresh</span>
                  </button>
                </div>
                @if (HubLoading && AgendaRows.length === 0) {
                  <div class="mj-mtg-empty" data-testid="meet-home-loading"><mj-loading text="Loading meetings…" size="small"></mj-loading></div>
                } @else if (AgendaRows.length === 0) {
                  <div class="mj-mtg-empty" data-testid="meet-agenda-empty">
                    <i class="fa-regular fa-calendar" aria-hidden="true"></i>
                    <p>Nothing on your agenda. Start a meeting or schedule one.</p>
                  </div>
                } @else {
                  <ul class="mj-mtg-rows">
                    @for (row of AgendaRows; track row.Key) {
                      <li class="mj-mtg-row" [class.mj-mtg-row--live]="row.IsLive" [attr.data-testid]="'meet-agenda-row-' + row.Key">
                        <div class="mj-mtg-row__time">
                          <span class="mj-mtg-row__time-main">
                            @if (row.IsLive) {
                              <span class="mj-mtg-row__live-dot" aria-hidden="true"></span>
                            }
                            {{ row.TimeLabel }}
                          </span>
                          <small>{{ row.DayLabel || row.TimeDetail }}</small>
                        </div>
                        <div class="mj-mtg-row__main">
                          <span class="mj-mtg-row__title">{{ row.Title }}</span>
                          @if (!row.Meeting) {
                            <span class="mj-mtg-row__meta">Business meeting · no MJ Meet room yet</span>
                          } @else if (row.Meeting.HostUserName) {
                            <span class="mj-mtg-row__meta">Host: {{ row.Meeting.HostUserName }}</span>
                          }
                        </div>
                        <div class="mj-mtg-row__cta">
                          @if (row.CanJoin && row.Meeting) {
                            <button mjButton type="button" [Variant]="row.IsLive ? 'primary' : 'secondary'" Size="sm" [attr.data-testid]="'meet-agenda-join-' + row.Key" (click)="OnJoinMeetingFromList(row.Meeting)">
                              {{ row.IsLive ? 'Join' : 'Prep' }}
                            </button>
                          }
                          @if (row.Meeting && !row.IsLive && CanEditMeeting(row.Meeting)) {
                            <button mjButton type="button" Variant="flat" Size="sm" [attr.data-testid]="'meet-agenda-edit-' + row.Key" (click)="OnEditMeetingRequested(row.Meeting)">Edit</button>
                          }
                          <ng-container *ngTemplateOutlet="overflow; context: { $implicit: row.Key }"></ng-container>
                        </div>
                      </li>
                    }
                  </ul>
                }
              </section>

              <section class="mj-mtg-panel" aria-labelledby="meet-memory-heading" data-testid="meet-recent-memory">
                <div class="mj-mtg-panel__head">
                  <h2 id="meet-memory-heading" class="mj-mtg-panel__title">Recent Meeting Memory</h2>
                  <button mjButton type="button" Variant="flat" Size="sm" data-testid="meet-view-all-btn" (click)="OpenLibrary()">View all →</button>
                </div>
                @if (RecentMemoryRows.length === 0) {
                  <div class="mj-mtg-empty" data-testid="meet-memory-empty">
                    <i class="fa-regular fa-folder-open" aria-hidden="true"></i>
                    <p>Recaps of your past meetings will appear here.</p>
                  </div>
                } @else {
                  <!-- The narrow side column stacks each memory row as a two-row card (see .mj-mtg-rows--compact). -->
                  <ul class="mj-mtg-rows mj-mtg-rows--compact" data-testid="meet-recent-memory-rows">
                    @for (row of RecentMemoryRows; track row.Key) {
                      <ng-container *ngTemplateOutlet="memoryRow; context: { $implicit: row }"></ng-container>
                    }
                  </ul>
                }
              </section>
            </div>
          } @else {
            <section class="mj-mtg-panel" aria-label="Past meetings" data-testid="meet-library-list">
              <div class="mj-mtg-library__filters">
                <div class="mj-mtg-library__chips" role="radiogroup" aria-label="Filter by recording status">
                  @for (option of MemoryFilters; track option.Value) {
                    <button
                      mjButton
                      type="button"
                      Size="sm"
                      role="radio"
                      [Variant]="MemoryFilter === option.Value ? 'primary' : 'outline'"
                      [attr.aria-checked]="MemoryFilter === option.Value"
                      [attr.data-testid]="'meet-library-filter-' + option.Value"
                      (click)="SetMemoryFilter(option.Value)">
                      {{ option.Label }}
                    </button>
                  }
                </div>
                <input
                  class="mj-input mj-mtg-library__search"
                  type="search"
                  placeholder="Search past meetings"
                  aria-label="Search past meetings"
                  data-testid="meet-library-search"
                  [value]="MemorySearch"
                  (input)="OnMemorySearchInput($event)" />
              </div>
              @if (HubLoading && MemoryRows.length === 0) {
                <div class="mj-mtg-empty" data-testid="meet-home-loading"><mj-loading text="Loading meetings…" size="small"></mj-loading></div>
              } @else if (FilteredMemoryRows.length === 0) {
                <div class="mj-mtg-empty" data-testid="meet-library-empty">
                  <i class="fa-regular fa-folder-open" aria-hidden="true"></i>
                  <p>No past meetings match this view.</p>
                </div>
              } @else {
                <ul class="mj-mtg-rows">
                  @for (row of FilteredMemoryRows; track row.Key) {
                    <ng-container *ngTemplateOutlet="memoryRow; context: { $implicit: row }"></ng-container>
                  }
                </ul>
              }
            </section>
          }
        </div>

        <ng-template #memoryRow let-row>
          <li class="mj-mtg-row mj-mtg-row--memory" [attr.data-testid]="'meet-memory-row-' + row.Key">
            <div class="mj-mtg-row__main">
              <span class="mj-mtg-row__title">{{ row.Title }}</span>
              <span class="mj-mtg-row__meta">{{ row.WhenLabel }}</span>
            </div>
            <span class="mj-mtg-badge" [attr.data-tone]="row.Badge.Tone" [attr.data-kind]="row.Badge.Kind" [attr.data-testid]="'meet-memory-badge-' + row.Key">
              <i [class]="row.Badge.Icon" aria-hidden="true"></i>
              {{ row.Badge.Label }}
            </span>
            <div class="mj-mtg-row__cta">
              @if (row.ActionLabel && row.Meeting) {
                <button mjButton type="button" Variant="secondary" Size="sm" class="mj-mtg-row__open" [attr.data-testid]="'meet-memory-open-' + row.Key" (click)="OnOpenReplayForMeeting(row.Meeting)">
                  {{ row.ActionLabel }}
                </button>
              }
              <ng-container *ngTemplateOutlet="overflow; context: { $implicit: row.Key }"></ng-container>
            </div>
          </li>
        </ng-template>

        <!-- Business-meeting actions live in one overflow menu instead of repeating outlined buttons on every row. -->
        <ng-template #overflow let-key>
          @if (OverflowActionsFor(key); as actions) {
            @if (actions.CanOpenBusinessMeeting || actions.CanSaveToBizApps) {
              <div class="mj-mtg-overflow">
                <button
                  mjButton
                  type="button"
                  Variant="icon"
                  Size="sm"
                  AriaLabel="More actions"
                  [attr.aria-expanded]="OpenOverflowKey === key"
                  [attr.data-testid]="'meet-row-overflow-' + key"
                  (click)="$event.stopPropagation(); ToggleOverflow(key)">
                  <i class="fa-solid fa-ellipsis" aria-hidden="true"></i>
                </button>
                @if (OpenOverflowKey === key) {
                  <!-- Clicks inside the menu never reach the document listener that dismisses it on an outside click. -->
                  <div class="mj-mtg-overflow__menu" role="menu" [attr.data-testid]="'meet-row-overflow-menu-' + key" (click)="$event.stopPropagation()">
                    @if (actions.CanOpenBusinessMeeting) {
                      <button type="button" role="menuitem" class="mj-mtg-overflow__item" data-testid="meet-open-business-meeting-btn" (click)="OpenBusinessMeeting(actions.Item); ToggleOverflow(key)">
                        <i class="fa-solid fa-up-right-from-square" aria-hidden="true"></i> Open Business Meeting
                      </button>
                    }
                    @if (actions.CanSaveToBizApps) {
                      <button type="button" role="menuitem" class="mj-mtg-overflow__item" data-testid="meet-save-to-bizapps-btn"
                        [disabled]="IsSavingToBizApps(actions.Item)" (click)="SaveMeetingToBizApps(actions.Item); ToggleOverflow(key)">
                        <i class="fa-solid fa-bookmark" aria-hidden="true"></i> Save to BizApps Meetings
                      </button>
                    }
                  </div>
                }
              </div>
            }
          }
        </ng-template>
      }
    }
  `;

/** The Meet surface's styles, shared by the Meetings and Library resources. */
export const MEETINGS_RESOURCE_STYLES = [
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
        /* Meet-scoped secondary buttons. The app-wide secondary fill is --mj-bg-surface-sunken (near-black in the dark theme)
           with a --mj-bg-surface-active hover (mid-gray) — a pitch-black button that flashes light gray. On Meet's card
           surfaces the secondary fill follows the card instead, with a gentle hover step, in both themes. Set through the
           mjButton directive's public --mj-button-secondary-* properties (never .mj-btn rules). */
        --mj-button-secondary-bg: var(--mj-bg-surface-card);
        --mj-button-secondary-bg-hover: color-mix(in srgb, var(--mj-bg-surface-hover) 60%, var(--mj-bg-surface-card));
        --mj-button-secondary-bg-active: var(--mj-bg-surface-hover);
        --mj-button-secondary-border: var(--mj-border-default);
        --mj-button-secondary-border-hover: var(--mj-border-strong);
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-4, 16px);
        padding: var(--mj-space-4, 16px) var(--mj-space-5, 24px);
        max-width: 1280px;
        margin: 0 auto;
        box-sizing: border-box;
      }
      .mj-mtg-live-container {
        position: relative;
        height: 100%;
        display: flex;
        flex-direction: column;
      }
      /* Minimized to the PiP: the room stays mounted (the call keeps running) but takes no space. */
      .mj-mtg-live-container--minimized {
        display: none;
      }
      .mj-mtg-room {
        flex: 1 1 auto;
        min-height: 0;
      }
      .mj-mtg-back-btn {
        align-self: flex-start;
      }
      /* The Back button sits in the wrapper, so on ultrawide screens the wrapper caps to the centered card it holds and
         the button lines up with that card's left edge instead of floating far left. Each cap is the card's own
         max-width plus the wrapper's horizontal padding (border-box). The Recap fills the default 1280px wrapper. */
      .mj-mtg-resource-wrapper--schedule {
        /* mj-meeting-schedule-form caps its host at 680px. */
        max-width: calc(680px + 2 * var(--mj-space-5, 24px));
      }
      .mj-mtg-resource-wrapper--lobby {
        /* mj-meeting-lobby caps its card at 1120px inside 16px of lobby padding per side. */
        max-width: calc(1120px + 2 * var(--mj-space-4, 16px) + 2 * var(--mj-space-5, 24px));
      }
      .mj-mtg-resource-wrapper--lobby > .mj-mtg-back-btn {
        margin-left: var(--mj-space-4, 16px);
      }
      .mj-mtg-home__hero {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        justify-content: space-between;
        gap: var(--mj-space-4, 16px);
      }
      .mj-mtg-home__title {
        margin: 0;
        font-size: var(--mj-text-2xl);
        font-weight: var(--mj-font-semibold);
      }
      .mj-mtg-home__subtitle {
        margin: var(--mj-space-1, 4px) 0 0;
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-launch {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--mj-space-2, 8px);
      }
      .mj-mtg-launch__code {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        padding: 2px 2px 2px var(--mj-space-3, 12px);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface);
        color: var(--mj-text-muted);
      }
      .mj-mtg-launch__code-input {
        border: none;
        outline: none;
        background: transparent;
        color: var(--mj-text-primary);
        font: inherit;
        font-size: var(--mj-text-sm);
        width: 170px;
      }
      .mj-mtg-launch__code:focus-within {
        border-color: var(--mj-border-focus);
      }
      .mj-mtg-incall {
        display: flex;
        align-items: center;
        gap: var(--mj-space-3, 12px);
        padding: var(--mj-space-2, 8px) var(--mj-space-3, 12px);
        border: 1px solid var(--mj-status-success-border);
        border-radius: var(--mj-radius-md);
        background: var(--mj-status-success-bg);
      }
      .mj-mtg-incall__dot,
      .mj-mtg-row__live-dot {
        width: 8px;
        height: 8px;
        border-radius: var(--mj-radius-full);
        background: var(--mj-status-success);
        display: inline-block;
        flex-shrink: 0;
      }
      .mj-mtg-incall__text {
        flex: 1 1 auto;
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-home__grid {
        display: grid;
        grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
        gap: var(--mj-space-4, 16px);
        align-items: start;
      }
      .mj-mtg-panel {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3, 12px);
        padding: var(--mj-space-4, 16px);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-lg);
        background: var(--mj-bg-surface);
      }
      .mj-mtg-panel__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-2, 8px);
      }
      .mj-mtg-panel__title {
        margin: 0;
        font-size: var(--mj-text-lg);
        font-weight: var(--mj-font-semibold);
      }
      .mj-mtg-rows {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2, 8px);
      }
      .mj-mtg-row {
        display: flex;
        align-items: center;
        gap: var(--mj-space-3, 12px);
        padding: var(--mj-space-3, 12px);
        /* --mj-border-default (not -subtle) keeps row edges visible on the dark theme's surface. */
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface);
      }
      .mj-mtg-row--live {
        border-color: var(--mj-status-success-border);
        background: var(--mj-status-success-bg);
      }
      .mj-mtg-row__time {
        display: flex;
        flex-direction: column;
        min-width: 92px;
        font-variant-numeric: tabular-nums;
      }
      .mj-mtg-row__time-main {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1, 4px);
        font-weight: var(--mj-font-semibold);
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-row__time small,
      .mj-mtg-row__meta {
        color: var(--mj-text-muted);
        font-size: var(--mj-text-xs);
      }
      .mj-mtg-row__main {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .mj-mtg-row__title {
        font-weight: var(--mj-font-medium);
        font-size: var(--mj-text-sm);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-mtg-row__cta {
        display: flex;
        align-items: center;
        gap: var(--mj-space-1, 4px);
        flex-shrink: 0;
      }
      /* Recent Meeting Memory's narrow column: a two-row card instead of one squeezed row. Row 1 is the full-width
         title plus the overflow button; row 2 is when · badge · CTA (wrapping cleanly if the column is very narrow).
         The main/CTA wrappers dissolve (display: contents) so their children flow as items of the card. */
      .mj-mtg-rows--compact .mj-mtg-row--memory {
        flex-wrap: wrap;
        row-gap: var(--mj-space-2, 8px);
        column-gap: var(--mj-space-2, 8px);
      }
      .mj-mtg-rows--compact .mj-mtg-row--memory .mj-mtg-row__main,
      .mj-mtg-rows--compact .mj-mtg-row--memory .mj-mtg-row__cta {
        display: contents;
      }
      .mj-mtg-rows--compact .mj-mtg-row--memory .mj-mtg-row__title {
        order: 1;
        flex: 1 1 0;
        min-width: 0;
      }
      .mj-mtg-rows--compact .mj-mtg-row--memory .mj-mtg-overflow {
        order: 2;
        flex-shrink: 0;
      }
      .mj-mtg-rows--compact .mj-mtg-row--memory .mj-mtg-row__meta {
        order: 3;
        white-space: nowrap;
      }
      .mj-mtg-rows--compact .mj-mtg-row--memory .mj-mtg-badge {
        order: 4;
      }
      .mj-mtg-rows--compact .mj-mtg-row--memory .mj-mtg-row__open {
        order: 5;
        margin-left: auto;
      }
      /* The line break between row 1 and row 2 of the compact card. */
      .mj-mtg-rows--compact .mj-mtg-row--memory::after {
        content: '';
        order: 2;
        flex-basis: 100%;
        height: 0;
      }
      .mj-mtg-badge {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-1, 4px);
        padding: 2px var(--mj-space-2, 8px);
        border-radius: var(--mj-radius-full);
        border: 1px solid var(--mj-border-subtle);
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-xs);
        white-space: nowrap;
        flex-shrink: 0;
      }
      .mj-mtg-badge[data-tone='success'] {
        border-color: var(--mj-status-success-border);
        background: var(--mj-status-success-bg);
        color: var(--mj-status-success-text);
      }
      .mj-mtg-badge[data-tone='info'] {
        border-color: var(--mj-status-info-border);
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
      }
      .mj-mtg-badge[data-tone='warning'] {
        border-color: var(--mj-status-warning-border);
        background: var(--mj-status-warning-bg);
        color: var(--mj-status-warning-text);
      }
      .mj-mtg-empty {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        padding: var(--mj-space-5, 24px) var(--mj-space-3, 12px);
        color: var(--mj-text-muted);
        text-align: center;
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-empty p {
        margin: 0;
      }
      .mj-mtg-library__filters {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-2, 8px);
      }
      .mj-mtg-library__chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--mj-space-2, 8px);
      }
      .mj-mtg-library__search {
        min-width: 220px;
      }
      .mj-mtg-overflow {
        position: relative;
      }
      .mj-mtg-overflow__menu {
        position: absolute;
        right: 0;
        top: calc(100% + 4px);
        z-index: 20;
        min-width: 240px;
        width: max-content;
        display: flex;
        flex-direction: column;
        padding: var(--mj-space-1, 4px);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface-elevated, var(--mj-bg-surface));
        box-shadow: var(--mj-shadow-md);
      }
      .mj-mtg-overflow__item {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        /* Menu labels ("Save to BizApps Meetings") stay on one line; the menu grows to fit them. */
        white-space: nowrap;
        padding: var(--mj-space-2, 8px);
        border: none;
        border-radius: var(--mj-radius-sm);
        background: transparent;
        color: var(--mj-text-primary);
        font: inherit;
        font-size: var(--mj-text-sm);
        text-align: left;
        cursor: pointer;
      }
      .mj-mtg-overflow__item:hover,
      .mj-mtg-overflow__item:focus-visible {
        background: var(--mj-bg-surface-hover);
      }
      .mj-mtg-overflow__item:disabled {
        opacity: 0.6;
        cursor: default;
      }
      .mj-mtg-confirm {
        max-width: 720px;
      }
      .mj-mtg-confirm__head {
        display: flex;
        align-items: flex-start;
        gap: var(--mj-space-3, 12px);
      }
      .mj-mtg-confirm__icon {
        font-size: var(--mj-text-2xl);
        color: var(--mj-status-success);
      }
      .mj-mtg-confirm__title {
        margin: 0;
        font-size: var(--mj-text-xl);
        font-weight: var(--mj-font-semibold);
      }
      .mj-mtg-confirm__when {
        margin: var(--mj-space-1, 4px) 0 0;
        color: var(--mj-text-secondary);
      }
      .mj-mtg-confirm__status {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        padding: var(--mj-space-2, 8px) var(--mj-space-3, 12px);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface-sunken);
        font-size: var(--mj-text-sm);
      }
      .mj-mtg-confirm__link {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--mj-space-2, 8px);
      }
      .mj-mtg-confirm__label {
        font-size: var(--mj-text-sm);
        color: var(--mj-text-secondary);
      }
      .mj-mtg-confirm__url {
        flex: 1 1 260px;
        min-width: 0;
        padding: var(--mj-space-1, 4px) var(--mj-space-2, 8px);
        border-radius: var(--mj-radius-sm);
        background: var(--mj-bg-surface-sunken);
        font-size: var(--mj-text-xs);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-mtg-confirm__actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--mj-space-2, 8px);
      }
      @media (max-width: 900px) {
        .mj-mtg-home__grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      @media (max-width: 767px) {
        .mj-mtg-home,
        .mj-mtg-resource-wrapper {
          padding: var(--mj-space-3, 12px);
        }
        .mj-mtg-row {
          flex-wrap: wrap;
        }
        .mj-mtg-home button,
        .mj-mtg-resource-wrapper button {
          min-height: 44px;
          min-width: 44px;
        }
      }
    `
];

/**
 * MJ Meet — the Meet app's Explorer surface (L3). The same view backs both nav items, under two registered identities
 * (so Explorer never confuses the two tabs, their active-nav state, or the PiP's Return target):
 * - **Meetings** (`View: 'home'`): one launch bar (Start meeting → Green Room, Schedule, meeting code → Green Room),
 *   Today's Agenda, and Recent Meeting Memory with honest recording badges.
 * - **Library** (`MeetLibraryResource`): every past meeting, filterable by `Video + Recap` / `Notes only` / `No recording`.
 *
 * The flow is Green Room → live focus stage (Explorer immersive mode) → compact PiP on `← Explorer` → post-call recap.
 * Row building and formatting live in `@memberjunction/ng-mj-livekit-room` (`BuildMeetAgendaRows`,
 * `BuildMeetMemoryRows`); this surface only wires data, navigation and phases.
 *
 * Registered via `@RegisterClass(BaseResourceComponent, 'MeetingsResource')`.
 */
@RegisterClass(BaseResourceComponent, 'MeetingsResource')
@Component({
  standalone: false,
  selector: 'mj-meetings-resource',
  template: MEETINGS_RESOURCE_TEMPLATE,
  styles: MEETINGS_RESOURCE_STYLES,
})
export class MeetingsResource extends BaseResourceComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  /**
   * This instance's proof of ownership of the global Meet session. Only the holder may update, minimize or clear the
   * call it registered, so a second Meet tab (or the standalone room) can never hijack this call's PiP.
   */
  private readonly sessionOwnerToken = CreateMeetSessionOwnerToken('meetings-resource');
  /** The live room component (known once it reports state) that the PiP's controls drive. */
  private liveRoomComp: MJLiveKitRoomComponent | null = null;

  /** Optional Explorer subpath base URL forwarded to `<mj-livekit-agent-room>` and widgets for `/meet/:code` URLs. */
  public ExplorerBaseUrl: string | null = null;
  /** The Meet nav item this tab was opened from (`home` = Meetings, `library` = Library & Recaps). */
  public View: MeetResourceView = 'home';
  public ActiveMeeting: MeetingInfo | null = null;
  public EditingMeeting: MeetingInfo | null = null;
  public LiveRoomName = '';
  public LiveRoomMode: 'join' | 'agent' = 'join';
  /**
   * Whether a live call is running in this tab. The room stays mounted while this is `true`, even when the call is
   * minimized to the PiP (`Phase !== 'live'`), so returning to Meet Home never drops the call.
   */
  public LiveCallActive = false;
  public StartWithMic = true;
  public StartWithCam = false;
  public PreferredMicId: string | null = null;
  public PreferredCamId: string | null = null;
  public PreferredSpeakerId: string | null = null;
  public InitialBackgroundEffect: LiveRoomBackgroundEffect | null = null;
  public StartWithNoiseFilter = true;
  public JoinError: string | null = null;
  public StartError: string | null = null;
  public EndError: string | null = null;
  public BizAppsNotice: string | null = null;
  public BizAppsError: string | null = null;
  public Starting = false;
  /** Whether a Green Room join is in flight (the lobby's Join button shows `Joining…` and its preview stays live). */
  public JoinInFlight = false;
  public JoiningByCode = false;
  public HubLoading = false;
  public BizAppsInstalled = false;
  public SavingBizAppsMeetingID: string | null = null;
  public UnifiedMeetings: MeetHomeUnifiedMeetingItem[] = [];
  /** Whether {@link LoadMeetHomeData} has succeeded at least once for {@link meetHomeLoadedScopeKey}. */
  private meetHomeLoaded = false;
  /** The `(provider, principal)` scope key for which {@link UnifiedMeetings} was loaded (R5-H5). */
  private meetHomeLoadedScopeKey: string | null = null;
  /** Set when cache was purged on a scope switch until a fresh load succeeds for the active scope (R7-H2). */
  private meetHomeCacheInvalidated = false;
  /** Owning `(provider, principal)` scope recorded for every item populated by {@link LoadMeetHomeData} (R7-H2). */
  private readonly itemScopeByRef = new WeakMap<MeetHomeUnifiedMeetingItem, string>();
  /** Monotonic generation counter so stale async Meet Home loads from a prior provider/user are discarded (R5-H5). */
  private meetHomeLoadSeq = 0;
  /** The in-flight first load of Meet Home for {@link meetHomeLoadingScopeKey}, shared by callers of `ensureMeetHomeLoaded()`. */
  private meetHomeLoading: Promise<void> | null = null;
  private meetHomeLoadingScopeKey: string | null = null;
  public AvailableAgents: MeetHomeAgentOption[] = [];
  public SelectedAgentID: string | null = null;
  /** How the chosen agent behaves (On Cue / Silent Scribe / Co-Host), picked in the Green Room. */
  public SelectedBehaviorMode: MeetBehaviorMode = 'on_cue';
  /** The active Realtime co-agent — the voice that brings an AI agent into a room (`null` until loaded / when none). */
  public RealtimeCoAgentID: string | null = null;
  /**
   * Whether the user may always pick a Realtime model (the `Realtime: Advanced Session Controls` authorization). Without
   * it the model picker still shows when there is a real choice of models; the voice picker shows to everyone.
   */
  public CanPickModelVoice = false;
  /** Active Realtime models + their voices, for the Green Room pickers. */
  public RealtimeModels: RealtimeModelVoices[] = [];
  /** The Realtime MODEL chosen in the Green Room (`null` = the agent's default). */
  public SelectedModelId: string | null = null;
  /** The VOICE id chosen in the Green Room (`null` = the agent's default). */
  public SelectedVoice: string | null = null;
  /** The voice option chosen (kept beside its id: two personas can share a voice id). */
  public SelectedVoiceOption: RealtimeVoiceOption | null = null;
  /** The avatar that comes with the chosen voice, sent as the agent's preferred avatar (`null` = the agent's own). */
  public SelectedAvatarId: string | null = null;
  /** The meeting-code field of the launch bar. */
  public JoinCodeInput = '';
  /** The Library's badge filter. */
  public MemoryFilter: MeetMemoryFilter = 'all';
  /** The Library's title search. */
  public MemorySearch = '';
  /** The Library's filter chips. */
  public readonly MemoryFilters = MEET_MEMORY_FILTERS;

  /**
   * The schedule form's AI co-host options: the loaded catalog, or `null` while it is empty so the form falls back to
   * loading the catalog itself (an empty array would suppress that fallback and leave the picker empty).
   */
  public get ScheduleAgentOptions(): MeetHomeAgentOption[] | null {
    return this.AvailableAgents.length > 0 ? this.AvailableAgents : null;
  }
  /** The row whose overflow (business-meeting actions) menu is open, by row key. */
  public OpenOverflowKey: string | null = null;
  /** The schedule confirmation shown after saving a meeting (never forces the Green Room). */
  public ScheduledConfirmation: MeetHomeScheduleConfirmation | null = null;
  /** True briefly after the confirmation's join link is copied. */
  public JoinLinkCopied = false;
  /**
   * Delivers `.ics` calendar invites for scheduled meetings (e.g. through MJ Communication). The browser has no MJ
   * Communication sender of its own, so the default is `null`: the schedule panel then reports that invites were not
   * emailed and the confirmation offers the `.ics` download instead. A host app may assign a sender.
   */
  public IcsInviteSender: MeetIcsInviteSender | null = null;
  /** Agenda rows (live + upcoming), rebuilt when meetings load. */
  public AgendaRows: MeetAgendaRow[] = [];
  /** Memory rows (past meetings with honest badges), rebuilt when meetings and recording readiness load. */
  public MemoryRows: MeetMemoryRow[] = [];
  /** The connected live call (see {@link MeetConnectedCallSession}); `null` when no call runs in this tab. */
  public ConnectedCall: MeetConnectedCallSession | null = null;
  /** Whether this resource's workspace tab is the foreground tab (keyboard shortcuts only act then). */
  public IsTabForeground = true;
  /** Whether the Green Room's Invite People dialog is open. */
  public GreenRoomInviteOpen = false;
  /**
   * Runs an approved AI Memory proposed action for real (saves it as an `MJ: Tasks` record, checking `Save()`); the
   * room reports "saved to MJ" only when this acknowledges success.
   */
  public readonly ProposedActionExecutor = (action: MeetProposedAction): Promise<MeetActionExecutionResult> =>
    this.proposalLedger.ExecuteOnce(this.LiveMeeting?.ID ?? null, action, () =>
      ExecuteMeetProposedActionAsTask(this.ProviderToUse, action, this.LiveMeeting),
    );
  /** Proposals published live in the connected call (by room agents, on the AI Memory topic). */
  public LiveProposedActions: MeetProposedAction[] = [];
  /** The connected meeting's persisted proposal decisions (approved / dismissed), read when the call is committed. */
  public LiveProposalDecisions: MeetProposalDecisions | null = null;
  /**
   * Executes each proposal at most once per active `(provider, user)` scope and binds settings persistence
   * strictly to that provider (using `UserInfoEngine.Instance` ONLY on the primary `Metadata.Provider` and
   * isolated per-scope stores on secondary providers so approvals never leak across providers — R3-H7).
   */
  private readonly proposalLedger = new MeetProposedActionLedger(
    () => this.resolveProposalSettingsStore(),
    () => this.currentProposalScopeKey(),
  );
  private readonly providerScopeTokens = new WeakMap<object, number>();
  private readonly scopedFallbackStores = new Map<string, MeetProposalSettingsStore>();
  private nextProviderScopeToken = 1;

  private resolveProposalSettingsStore(): MeetProposalSettingsStore | null {
    const scopeKey = this.currentProposalScopeKey();
    if (!scopeKey) {
      return null;
    }
    const provider = this.ProviderToUse;
    const userId = provider?.CurrentUser?.ID?.trim();
    if (provider && userId && Metadata.Provider && provider === Metadata.Provider) { // global-provider-ok: identity comparison ensures UserInfoEngine.Instance is used ONLY on the primary Metadata.Provider
      const primaryStore = GetPrimaryMeetProposalSettingsStore(userId);
      if (primaryStore) {
        return primaryStore;
      }
    }
    let store = this.scopedFallbackStores.get(scopeKey);
    if (!store) {
      store = CreateInMemoryMeetProposalSettingsStore();
      this.scopedFallbackStores.set(scopeKey, store);
    }
    return store;
  }

  private currentProposalScopeKey(): string | null {
    const provider = this.ProviderToUse;
    const userId = provider?.CurrentUser?.ID?.trim();
    if (!provider || !userId) {
      return null;
    }
    let token = this.providerScopeTokens.get(provider);
    if (token == null) {
      token = this.nextProviderScopeToken++;
      this.providerScopeTokens.set(provider, token);
    }
    return `p${token}:${userId.toLowerCase()}:${this.providerDynamicHeadersScopeKey(provider)}`;
  }

  /** Serializes scope-affecting dynamic headers (e.g. `x-mj-organization-id`), excluding `x-mj-diagnostic-session` (R8-H1). */
  private providerDynamicHeadersScopeKey(provider: IMetadataProvider | undefined): string {
    const withHeaders = provider as Partial<{ GetDynamicHeaders?: () => ReadonlyMap<string, string> }> | undefined;
    if (!withHeaders || typeof withHeaders.GetDynamicHeaders !== 'function') {
      return '[]';
    }
    const headers = withHeaders.GetDynamicHeaders();
    if (!headers) {
      return '[]';
    }
    const entries: Array<[string, string]> = [];
    for (const [k, v] of headers.entries()) {
      const normKey = k.trim().toLowerCase();
      if (normKey === 'x-mj-diagnostic-session') {
        continue;
      }
      entries.push([normKey, String(v ?? '')]);
    }
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return JSON.stringify(entries);
  }
  /** Answers a recap's Ask box with the meeting's own context; the recap keeps the draft unless this succeeds. */
  public readonly RecapAskHandler = (request: MeetingRecapAskAgentRequest): Promise<MeetingRecapAskAgentResult> =>
    this.askRecapQuestion(request);
  /** Playable-recording readiness by meeting id (one query per load). */
  private recordingFlags = new UUIDMap<MeetRecordingFlags>();
  /** Monotonic join-attempt generation: cancelling, navigating or destroying invalidates an in-flight join. */
  private joinAttemptSeq = 0;
  /** An instant meeting minted by Start meeting that nobody has joined yet (ended if its Green Room is abandoned). */
  private pendingInstantMeetingId: string | null = null;
  /** Whether invites went out from the pending instant meeting's Green Room (then it is kept, not ended). */
  private pendingInstantInvited = false;
  /** The meeting whose Green Room selections are current (a different meeting starts from clean selections). */
  private greenRoomMeetingId: string | null = null;
  private tabActiveSubscription: Subscription | null = null;
  private joinLinkCopiedTimer: ReturnType<typeof setTimeout> | null = null;
  private viewDestroyed = false;
  private _phase: MeetResourcePhase = 'list';

  /** The resource's phase. Entering or leaving `live` (with a call running here) toggles Explorer's immersive mode. */
  public get Phase(): MeetResourcePhase {
    return this._phase;
  }
  public set Phase(value: MeetResourcePhase) {
    if (value === this._phase) {
      return;
    }
    this._phase = value;
    this.syncImmersiveMode();
  }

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

  /** Whether the model picker shows (see `ShowMeetModelPicker`). */
  public get ShowModelPicker(): boolean {
    return ShowMeetModelPicker(this.CanPickModelVoice, this.RealtimeModels, this.SelectedAgentAllowsModelOverride);
  }

  /** The chosen agent's display name (the room's name for the bot), or `null` for a people-only meeting. */
  public get SelectedAgentName(): string | null {
    const id = this.SelectedAgentID;
    return id ? (this.AvailableAgents.find((a) => UUIDsEqual(a.ID, id))?.Name ?? null) : null;
  }

  /** Whether the browsed meeting offers recording at all: its `RecordingPolicy` is not `Off`. */
  public get EnableRecording(): boolean {
    return (this.ActiveMeeting?.RecordingPolicy ?? 'Allowed') !== 'Off';
  }

  /** The meeting of the CONNECTED call (never the browsed one), or `null`. */
  public get LiveMeeting(): MeetingInfo | null {
    return this.ConnectedCall?.Meeting ?? null;
  }

  /** Whether the connected call offers recording (its policy is not `Off`). */
  public get LiveRecordingEnabled(): boolean {
    return (this.LiveMeeting?.RecordingPolicy ?? 'Allowed') !== 'Off';
  }

  /** The connected call's screen-share policy. */
  public get LiveSharePolicy(): LiveRoomSharePolicy {
    return MapMeetSharePolicy(this.LiveMeeting?.ScreenSharePolicy);
  }

  /**
   * Whether the live room may act on keyboard shortcuts: the call is on screen (not minimized to the PiP) and this tab is
   * in front. Anything else releases push-to-talk and ignores Space / M / V.
   */
  public get LiveShortcutsActive(): boolean {
    return this.LiveCallActive && this.Phase === 'live' && this.IsTabForeground;
  }

  /** The absolute base URL shared links (join links, `.ics`) are built on — never a relative `/meet/...`. */
  public get PublicMeetBaseUrl(): string | null {
    return ResolveMeetShareBaseUrl(this.ConfiguredExplorerBaseUrl);
  }

  /** Whether the Green Room offers Invite People (the host or a co-host of the meeting being prepared). */
  public get CanInviteFromGreenRoom(): boolean {
    return Boolean(this.ActiveMeeting) && this.IsHostOrCoHost;
  }

  /** The teammate join link the Green Room's invite dialog copies. */
  public get GreenRoomJoinUrl(): string | null {
    return BuildMeetJoinLink(this.ActiveMeeting, this.PublicMeetBaseUrl);
  }

  /** Effective screen-share policy mapped cleanly from `ActiveMeeting.ScreenSharePolicy`. */
  public get EffectiveInitialSharePolicy(): LiveRoomSharePolicy {
    return MapMeetSharePolicy(this.ActiveMeeting?.ScreenSharePolicy);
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

  /** Count of live + upcoming meetings across unified Core & BizApps rows. */
  public get UpcomingCount(): number {
    return this.AgendaRows.length;
  }

  /** Count of past meetings (the Library). */
  public get PastCount(): number {
    return this.MemoryRows.length;
  }

  /** The hero's agenda summary (`3 meetings on your agenda`). */
  public get TodaySummary(): string {
    const count = this.AgendaRows.length;
    if (count === 0) {
      return 'Nothing on your agenda';
    }
    return `${count} ${count === 1 ? 'meeting' : 'meetings'} on your agenda`;
  }

  /** The side panel's most recent past meetings. */
  public get RecentMemoryRows(): MeetMemoryRow[] {
    return this.MemoryRows.slice(0, MEET_HOME_RECENT_MEMORY_COUNT);
  }

  /** The Library rows after the badge filter and title search. */
  public get FilteredMemoryRows(): MeetMemoryRow[] {
    return FilterMeetMemoryRows(this.MemoryRows, this.MemoryFilter, this.MemorySearch);
  }

  override ngOnInit(): void {
    super.ngOnInit();
    this.observeTabForeground();
    this.registerAgentClientTools();
    this.publishAgentContext();
    void this.loadModelVoiceOptions();
    void this.initialize();
  }

  /**
   * Tracks whether this resource's tab is the foreground workspace tab, so a call kept running in a background tab
   * never acts on keys typed elsewhere in Explorer (push-to-talk is released the moment the tab goes to the back).
   */
  private observeTabForeground(): void {
    this.tabActiveSubscription?.unsubscribe();
    this.tabActiveSubscription = null;
    const tabId = typeof this.getTabId === 'function' ? this.getTabId() : '';
    const nav = this.navigationService;
    if (!tabId || typeof nav?.ObserveTabActive !== 'function') {
      this.IsTabForeground = true;
      return;
    }
    this.tabActiveSubscription = nav
      .ObserveTabActive(tabId)
      .pipe(takeUntil(this.destroy$))
      .subscribe((active) => this.SetTabForeground(active));
  }

  /**
   * The tab moved to the front (`true`) or the back (`false`). Going to the back cancels a Green Room join still in
   * flight: a call never goes live (microphone and camera on) in a tab the user is no longer looking at.
   */
  public SetTabForeground(active: boolean): void {
    if (active === this.IsTabForeground) {
      return;
    }
    this.IsTabForeground = active;
    if (!active && this.JoinInFlight) {
      this.invalidateJoinAttempt();
      this.StartError = 'Joining was cancelled because you left this tab. Join again when you are ready.';
    }
    this.renderNow();
  }

  protected override onTabIdRebound(tabId: string): void {
    super.onTabIdRebound(tabId);
    this.observeTabForeground();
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

  /** Records the Green Room's behavior choice for the AI agent. */
  public OnBehaviorSelected(mode: MeetBehaviorMode): void {
    this.SelectedBehaviorMode = mode;
    this.cdr.markForCheck();
  }

  /** Clears the model, voice and avatar choice (no agent, or one that forbids the chosen model). */
  private resetModelVoice(): void {
    this.SelectedModelId = null;
    this.SelectedVoice = null;
    this.SelectedVoiceOption = null;
    this.SelectedAvatarId = null;
  }

  /** Switches the Library's badge filter. */
  public SetMemoryFilter(filter: MeetMemoryFilter): void {
    this.MemoryFilter = filter;
    this.cdr.markForCheck();
  }

  /** The Library's search box changed. */
  public OnMemorySearchInput(event: Event): void {
    this.MemorySearch = (event.target as HTMLInputElement).value;
    this.cdr.markForCheck();
  }

  /** The launch bar's meeting-code field changed. */
  public OnJoinCodeInput(event: Event): void {
    this.JoinCodeInput = (event.target as HTMLInputElement).value;
    this.cdr.markForCheck();
  }

  /** Scope key for Meet Home cache/generation isolation across provider, user, OR organization header switches (R5-H5, R8-H1). */
  private currentMeetHomeScopeKey(provider: IMetadataProvider | undefined): string {
    if (!provider) {
      return 'none:anon:[]';
    }
    let token = this.providerScopeTokens.get(provider);
    if (token == null) {
      token = this.nextProviderScopeToken++;
      this.providerScopeTokens.set(provider, token);
    }
    const userId = provider.CurrentUser?.ID?.trim().toLowerCase() ?? 'anon';
    return `p${token}:${userId}:${this.providerDynamicHeadersScopeKey(provider)}`;
  }

  /** Purges Meet Home's cached rows and scope state when the active `(provider, principal)` diverges (R6-H2, R7-H2). */
  private clearMeetHomeCache(): void {
    this.UnifiedMeetings = [];
    this.AgendaRows = [];
    this.MemoryRows = [];
    this.recordingFlags = new UUIDMap<MeetRecordingFlags>();
    this.meetHomeLoaded = false;
    this.meetHomeLoadedScopeKey = null;
    this.meetHomeCacheInvalidated = true;
    this.OpenOverflowKey = null;
  }

  /** Returns `true` when any populated Meet Home cache belongs to the currently active `(provider, principal)` scope (R6-H2). */
  private isLoadedMeetHomeScopeCurrent(): boolean {
    if (this.meetHomeCacheInvalidated) {
      return false;
    }
    if (this.meetHomeLoadedScopeKey === null) {
      return true;
    }
    return this.meetHomeLoadedScopeKey === this.currentMeetHomeScopeKey(this.ProviderToUse);
  }

  /**
   * Validates that a row action (`OpenBusinessMeeting`, `SaveMeetingToBizApps`) targets an item belonging
   * to the currently active `(provider, principal)` scope — rejecting stale retained row references even after
   * `clearMeetHomeCache()` has reset `meetHomeLoadedScopeKey` to `null` (R7-H2).
   */
  private isRowItemValidForActiveScope(item: MeetHomeUnifiedMeetingItem): boolean {
    if (!this.isLoadedMeetHomeScopeCurrent()) {
      this.clearMeetHomeCache();
      return false;
    }
    const activeScope = this.currentMeetHomeScopeKey(this.ProviderToUse);
    const taggedScope = this.itemScopeByRef.get(item);
    if (taggedScope !== undefined) {
      if (taggedScope !== activeScope || !this.UnifiedMeetings.some((u) => u.Key === item.Key)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Loads Core `MJ: Meetings`, checks runtime installation of `MJ_BizApps_Tasks: Meetings` (zero compile-time
   * dependency), merges & deduplicates by `CoreMeetingID` (with `VideoMeetingID` fallback), loads the agent catalog, and
   * reads recording readiness for past meetings in one query so their badges are honest.
   */
  public async LoadMeetHomeData(): Promise<void> {
    const loadSeq = ++this.meetHomeLoadSeq;
    const provider = this.ProviderToUse;
    const scopeKey = this.currentMeetHomeScopeKey(provider);

    // R5-H5 & R6-H2: If provider or active principal switched since last load, immediately clear cached meetings so
    // stale cross-provider data is never displayed or exported under the newly active provider.
    if (this.meetHomeLoadedScopeKey !== null && this.meetHomeLoadedScopeKey !== scopeKey) {
      this.clearMeetHomeCache();
    }

    this.HubLoading = true;
    this.cdr.markForCheck();
    try {
      const bizAppsInstalled = Boolean(FindBizAppsMeetingsEntity(provider));
      const client = new GraphQLMeetingClient(provider || GraphQLDataProvider.Instance);
      const [coreMeetings, bizAppsRows, agents] = await Promise.all([
        typeof client.MyMeetings === 'function' ? client.MyMeetings().catch(() => []) : Promise.resolve([]),
        bizAppsInstalled ? LoadBizAppsUpcomingMeetings(provider).catch(() => []) : Promise.resolve([]),
        LoadMeetAgentCatalog(provider),
      ]);
      // R5-H5 & R6-H2: Discard stale responses AND purge any previously populated rows if active scope diverged!
      if (this.isMeetHomeLoadStale(loadSeq, provider, scopeKey)) {
        if (!this.isLoadedMeetHomeScopeCurrent()) {
          this.clearMeetHomeCache();
        }
        return;
      }
      const unifiedMeetings = MergeAndDeduplicateMeetHomeMeetings(
        coreMeetings,
        bizAppsRows,
        (entityID) => {
          const found = provider?.Entities?.find((e) => UUIDsEqual(e.ID, entityID));
          return found?.Name ?? null;
        },
        { ExpectedBaseUrl: this.PublicMeetBaseUrl },
      );
      const recordingFlags = await this.loadRecordingFlags(provider, unifiedMeetings);
      if (this.isMeetHomeLoadStale(loadSeq, provider, scopeKey)) {
        if (!this.isLoadedMeetHomeScopeCurrent()) {
          this.clearMeetHomeCache();
        }
        return;
      }
      for (const item of unifiedMeetings) {
        this.itemScopeByRef.set(item, scopeKey);
      }
      this.BizAppsInstalled = bizAppsInstalled;
      this.UnifiedMeetings = unifiedMeetings;
      this.applyAgentCatalog(agents);
      this.recordingFlags = recordingFlags;
      this.rebuildRows();
      this.meetHomeLoaded = true;
      this.meetHomeLoadedScopeKey = scopeKey;
      this.meetHomeCacheInvalidated = false;
    } catch (err) {
      LogError(`MeetingsResource.LoadMeetHomeData failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (this.meetHomeLoadSeq === loadSeq) {
        this.HubLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private isMeetHomeLoadStale(
    loadSeq: number,
    capturedProvider: IMetadataProvider | undefined,
    capturedScopeKey: string,
  ): boolean {
    if (this.viewDestroyed || this.meetHomeLoadSeq !== loadSeq) {
      return true;
    }
    const activeProvider = this.ProviderToUse;
    if (activeProvider !== capturedProvider) {
      return true;
    }
    return this.currentMeetHomeScopeKey(activeProvider) !== capturedScopeKey;
  }

  /**
   * Loads Meet Home's meetings once per `(provider, principal)` scope: a no-op after a successful {@link LoadMeetHomeData}
   * for the active scope, and the in-flight load when one is already running for that same scope (so a deep-link fallback
   * and `initialize()` never load the list twice, while a provider/account switch always triggers a clean reload — R5-H5).
   */
  private ensureMeetHomeLoaded(): Promise<void> {
    const scopeKey = this.currentMeetHomeScopeKey(this.ProviderToUse);
    if (this.meetHomeLoaded && this.meetHomeLoadedScopeKey === scopeKey) {
      return Promise.resolve();
    }
    if (!this.meetHomeLoading || this.meetHomeLoadingScopeKey !== scopeKey) {
      this.meetHomeLoadingScopeKey = scopeKey;
      const inFlight = this.LoadMeetHomeData().finally(() => {
        if (this.meetHomeLoading === inFlight) {
          this.meetHomeLoading = null;
          this.meetHomeLoadingScopeKey = null;
        }
      });
      this.meetHomeLoading = inFlight;
    }
    return this.meetHomeLoading;
  }

  /** Recording readiness for the past core meetings (best-effort: a failure reads as "no recording"). */
  private async loadRecordingFlags(
    provider: IMetadataProvider | undefined = this.ProviderToUse,
    unifiedMeetings: readonly MeetHomeUnifiedMeetingItem[] = this.UnifiedMeetings,
  ): Promise<UUIDMap<MeetRecordingFlags>> {
    const pastIds = unifiedMeetings.filter((m) => m.IsPast && m.CoreMeeting).map((m) => m.CoreMeeting!.ID);
    if (pastIds.length === 0 || !provider) {
      return new UUIDMap<MeetRecordingFlags>();
    }
    try {
      return await LoadMeetRecordingFlags(provider, pastIds);
    } catch (err) {
      LogError(`MeetingsResource: recording readiness failed: ${err instanceof Error ? err.message : String(err)}`);
      return new UUIDMap<MeetRecordingFlags>();
    }
  }

  /** Rebuilds the agenda and memory rows from the unified meetings. */
  private rebuildRows(): void {
    const sources = this.UnifiedMeetings.map((m) => toRowSource(m));
    const now = new Date();
    this.AgendaRows = BuildMeetAgendaRows(sources, now);
    this.MemoryRows = BuildMeetMemoryRows(sources, this.recordingFlags, now);
  }

  /**
   * The launch bar's **Start meeting**: creates an instant meeting and opens its Green Room, where the user checks
   * devices and picks an optional AI co-host before going live. Meet Home itself never shifts.
   */
  public async StartMeeting(): Promise<void> {
    if (this.Starting) {
      return;
    }
    if (this.LiveCallActive && this.LiveMeeting) {
      this.JoinError = AlreadyInCallMessage(this.LiveMeeting);
      this.cdr.markForCheck();
      return;
    }
    this.Starting = true;
    this.JoinError = null;
    this.cdr.markForCheck();
    // Navigation, another meeting or destroying the tab while the create is in flight abandons the new meeting.
    const createdUnderSeq = this.joinAttemptSeq;
    try {
      const client = new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance);
      const result = await client.CreateInstantMeeting({ Title: 'Instant Meeting' });
      if (!result.Success || !result.Meeting) {
        this.JoinError = result.ErrorMessage || 'Failed to start the meeting.';
        return;
      }
      if (this.viewDestroyed || createdUnderSeq !== this.joinAttemptSeq) {
        this.endAbandonedInstantMeeting(result.Meeting.ID);
        return;
      }
      this.OnInstantMeetingStarted(result);
      // Minted for this Green Room only: abandoning the Green Room ends it (see abandonPendingInstantMeeting).
      this.pendingInstantMeetingId = result.Meeting.ID;
      this.pendingInstantInvited = false;
    } catch (err) {
      this.JoinError = err instanceof Error ? err.message : String(err);
    } finally {
      this.Starting = false;
      this.cdr.markForCheck();
    }
  }

  /** @deprecated Use {@link StartMeeting} (every start goes through the Green Room now). */
  public async StartInstantMeetWithOptionalAgent(): Promise<void> {
    return this.StartMeeting();
  }

  /** The launch bar's **Join**: resolves the meeting code and opens that meeting's Green Room. */
  public async JoinByCode(): Promise<void> {
    const code = this.JoinCodeInput.trim();
    if (!code || this.JoiningByCode) {
      return;
    }
    this.JoiningByCode = true;
    this.cdr.markForCheck();
    try {
      await this.loadMeetingByJoinCode(code, null);
      if (this.Phase === 'lobby') {
        this.JoinCodeInput = '';
        this.UpdateQueryParams?.({ meetingId: this.ActiveMeeting?.ID ?? null, phase: null, joinCode: null });
      }
    } finally {
      this.JoiningByCode = false;
      this.cdr.markForCheck();
    }
  }

  /** Opens the Meet app's Library nav item (the side panel's "View all"). */
  public async OpenLibrary(): Promise<void> {
    if (this.View === 'library') {
      return;
    }
    if (this.navigationService?.SwitchToApp) {
      await this.navigationService.SwitchToApp(MEET_APPLICATION_ID, MEET_LIBRARY_NAV_ITEM);
      return;
    }
    this.View = 'library';
    this.cdr.markForCheck();
  }

  /** The overflow (business-meeting) actions a row offers, or `null` for none. */
  public OverflowActionsFor(key: string): MeetRowOverflowActions | null {
    // R6-H2: Never expose row actions from a prior provider/principal scope after a scope switch.
    if (!this.isLoadedMeetHomeScopeCurrent()) {
      this.clearMeetHomeCache();
      return null;
    }
    const item = this.UnifiedMeetings.find((m) => m.Key === key);
    if (!item) {
      return null;
    }
    const canOpen = Boolean(item.SourceRecordID && (item.SourceEntityName || item.SourceEntityID)) || Boolean(item.BizAppsMeetingID);
    const canSave = this.BizAppsInstalled && !!item.CoreMeeting && !item.BizAppsMeetingID && !canOpen;
    return { Item: item, CanOpenBusinessMeeting: canOpen, CanSaveToBizApps: canSave };
  }

  /** Opens or closes a row's overflow menu (one at a time). */
  public ToggleOverflow(key: string): void {
    this.OpenOverflowKey = this.OpenOverflowKey === key ? null : key;
    this.cdr.markForCheck();
  }

  /** Closes any open row overflow menu (outside click or Escape); a no-op when none is open. */
  public CloseOverflow(): void {
    if (this.OpenOverflowKey === null) {
      return;
    }
    this.OpenOverflowKey = null;
    this.cdr.markForCheck();
  }

  /** An outside click dismisses the open row overflow menu (the trigger and the menu stop their own clicks). */
  @HostListener('document:click')
  public OnDocumentClick(): void {
    this.CloseOverflow();
  }

  /** Escape dismisses the open row overflow menu. */
  @HostListener('document:keydown.escape')
  public OnDocumentEscape(): void {
    this.CloseOverflow();
  }

  /** Whether the signed-in user may edit a scheduled meeting (its host or a co-host). */
  public CanEditMeeting(meeting: MeetingInfo): boolean {
    const userID = this.ProviderToUse?.CurrentUser?.ID;
    if (!userID || meeting.Status !== 'Scheduled') {
      return false;
    }
    if (UUIDsEqual(meeting.HostUserID, userID)) {
      return true;
    }
    return (meeting.Participants ?? []).some((p) => p.Role === 'CoHost' && !p.BannedAt && UUIDsEqual(p.UserID, userID));
  }

  /** Opens a linked BizApps or source business entity record via Explorer `NavigationService`. */
  public async OpenBusinessMeeting(item: MeetHomeUnifiedMeetingItem): Promise<void> {
    if (!this.isRowItemValidForActiveScope(item)) {
      return;
    }
    if (!this.navigationService?.OpenEntityRecord) {
      return;
    }
    const target = this.resolveBusinessRecord(item);
    if (!target) {
      return;
    }
    const key = BuildBusinessRecordCompositeKey(this.ProviderToUse, target.EntityName, target.RecordID);
    await this.navigationService.OpenEntityRecord(target.EntityName, key);
  }

  /** The business record a row links to: its source record, else its BizApps meeting. */
  private resolveBusinessRecord(item: MeetHomeUnifiedMeetingItem): { EntityName: string; RecordID: string } | null {
    if (item.SourceEntityID && item.SourceRecordID) {
      const sourceEntityID = item.SourceEntityID;
      const entityName = item.SourceEntityName ?? this.ProviderToUse?.Entities?.find((e) => UUIDsEqual(e.ID, sourceEntityID))?.Name ?? null;
      return entityName ? { EntityName: entityName, RecordID: item.SourceRecordID } : null;
    }
    if (item.BizAppsMeetingID) {
      return { EntityName: BIZAPPS_MEETINGS_ENTITY_NAME, RecordID: item.BizAppsMeetingID };
    }
    if (item.SourceEntityName && item.SourceRecordID) {
      return { EntityName: item.SourceEntityName, RecordID: item.SourceRecordID };
    }
    return null;
  }

  /** Saves an ad-hoc Core `MJ: Meetings` call into `MJ_BizApps_Tasks: Meetings` at runtime. */
  public async SaveMeetingToBizApps(item: MeetHomeUnifiedMeetingItem): Promise<void> {
    // R6-H2 & R7-H2: Reject stale-scope exports (including retained old row references after cache purge).
    if (!this.isRowItemValidForActiveScope(item)) {
      return;
    }
    if (!item.CoreMeeting || !this.ProviderToUse) {
      return;
    }
    const capturedProvider = this.ProviderToUse;
    const capturedScope = this.currentMeetHomeScopeKey(capturedProvider);
    this.SavingBizAppsMeetingID = item.CoreMeeting.ID;
    this.BizAppsNotice = null;
    this.BizAppsError = null;
    this.cdr.markForCheck();
    try {
      const res = await SaveCoreMeetingToBizApps(capturedProvider, item.CoreMeeting, {
        PublicBaseUrl: this.PublicMeetBaseUrl,
      });
      // R2-M10 & R8-H1: Discard stale UI updates (notice + BizAppsMeetingID attachment) if provider, principal, OR
      // organization dynamic header scope changed while saving!
      if (
        this.ProviderToUse !== capturedProvider ||
        this.currentMeetHomeScopeKey(this.ProviderToUse) !== capturedScope ||
        (this.meetHomeLoadedScopeKey !== null && this.meetHomeLoadedScopeKey !== capturedScope)
      ) {
        return;
      }
      if (!res.Success) {
        this.BizAppsError = res.ErrorMessage || 'Could not save meeting to BizApps Meetings.';
        return;
      }
      this.BizAppsNotice = `Saved "${item.CoreMeeting.Title}" to BizApps Meetings.`;
      const updatedScope = this.meetHomeLoadedScopeKey;
      this.UnifiedMeetings = this.UnifiedMeetings.map((u) => {
        if (u.Key !== item.Key) {
          return u;
        }
        const updated: MeetHomeUnifiedMeetingItem = {
          ...u,
          BizAppsMeetingID: res.BizAppsMeetingID ?? u.BizAppsMeetingID,
          SourceEntityName: BIZAPPS_MEETINGS_ENTITY_NAME,
          SourceRecordID: res.BizAppsMeetingID ?? u.SourceRecordID,
        };
        if (updatedScope) {
          this.itemScopeByRef.set(updated, updatedScope);
        }
        return updated;
      });
    } finally {
      this.SavingBizAppsMeetingID = null;
      this.cdr.markForCheck();
    }
  }

  /** Opens the post-call recap (`<mj-meeting-replay>`) for a past meeting. */
  public OnOpenReplayForMeeting(meeting: MeetingInfo): void {
    this.invalidateJoinAttempt();
    this.JoinError = null;
    this.ActiveMeeting = meeting;
    this.Phase = 'replay';
    this.UpdateQueryParams?.({ meetingId: meeting.ID, phase: 'replay', joinCode: null });
    this.publishAgentContext();
    this.cdr.markForCheck();
    void this.refreshReplayMeeting(meeting.ID);
  }

  /**
   * Re-reads the meeting being recapped (`GetMeeting`) so a transcript, recording or artifacts persisted after the list
   * loaded — or after the call just ended — appear. Applied only while that same recap is still open.
   */
  private async refreshReplayMeeting(meetingId: string): Promise<void> {
    try {
      const fresh = await new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance).GetMeeting(meetingId);
      if (fresh && UUIDsEqual(fresh.ID, meetingId) && this.Phase === 'replay' && UUIDsEqual(this.ActiveMeeting?.ID ?? '', meetingId)) {
        this.ActiveMeeting = fresh;
        this.renderNow();
      }
    } catch (err) {
      LogError(`MeetingsResource: refreshing the recap for ${meetingId} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** A linked-record chip in the live AI Memory drawer: open the record in Explorer. */
  public async OnLinkedRecordOpened(record: MeetLinkedRecord): Promise<void> {
    if (!this.navigationService?.OpenEntityRecord || !record?.EntityName || !record.RecordID) {
      return;
    }
    const key = BuildBusinessRecordCompositeKey(this.ProviderToUse, record.EntityName, record.RecordID);
    await this.navigationService.OpenEntityRecord(record.EntityName, key);
  }

  /** A recap decision that points at an MJ record: open it in Explorer. */
  public async OnRecapRecordOpened(item: MeetingRecapDecisionItem): Promise<void> {
    const entityName = item.EntityName?.trim();
    const recordId = item.RecordID?.trim();
    if (!entityName || !recordId || !this.navigationService?.OpenEntityRecord) {
      return;
    }
    await this.navigationService.OpenEntityRecord(entityName, BuildBusinessRecordCompositeKey(this.ProviderToUse, entityName, recordId));
  }

  /** Answers a recap question for the meeting being recapped (acknowledged; failure keeps the user's draft). */
  private async askRecapQuestion(request: MeetingRecapAskAgentRequest): Promise<MeetingRecapAskAgentResult> {
    const meeting = this.ActiveMeeting;
    if (!meeting || !UUIDsEqual(meeting.ID, request.MeetingID)) {
      return { Success: false, ErrorMessage: 'This recap is no longer open.' };
    }
    return AskMeetingRecapQuestion(this.ProviderToUse, meeting, request, 'Sage');
  }

  /** Whether the BizApps save for a row is in flight (UUID-safe). */
  public IsSavingToBizApps(item: MeetHomeUnifiedMeetingItem): boolean {
    const saving = this.SavingBizAppsMeetingID;
    const id = item.CoreMeeting?.ID;
    return Boolean(saving && id && UUIDsEqual(saving, id));
  }

  /** Opens a Cross-App Project clicked from `<mj-meeting-replay>`. */
  public OnReplayProjectOpened(projectId: string): void {
    this.navigationService?.OpenEntityRecord('MJ: Projects', CompositeKey.FromID(projectId));
  }

  /** Opens a saved whiteboard artifact from `<mj-meeting-replay>` via Explorer `NavigationService`. */
  public async OnReplayWhiteboardOpened(wb: MeetingReplayWhiteboardItem): Promise<void> {
    if (!wb.ArtifactID || !this.navigationService?.OpenEntityRecord) {
      return;
    }
    await this.navigationService.OpenEntityRecord('MJ: Artifacts', CompositeKey.FromID(wb.ArtifactID));
  }

  /** Handles Join / Join-by-code intents from dashboard widgets: both open the Green Room. */
  public OnQuickWidgetJoinRequested(event: MeetJoinRequestedEventArgs): void {
    if (event.MeetingID) {
      void this.loadMeetingById(event.MeetingID, null);
    } else if (event.JoinCode) {
      void this.loadMeetingByJoinCode(event.JoinCode, null);
    }
  }

  /** Handles join clicks from `<mj-meet-embed-card>` widgets. */
  public OnEmbedCardJoinRequested(meeting: MeetingInfo, _event: MeetJoinRequestedEventArgs): void {
    this.OnJoinMeetingFromList(meeting);
  }

  /**
   * A future meeting was scheduled: stay on the confirmation (local time, invite status, join link, `.ics`), never
   * forcing the Green Room. The user picks **Done** or **Open Green Room**.
   */
  public OnSchedulePanelSaved(event: AfterMeetSchedulePersistEventArgs): void {
    if (!event.Meeting) {
      return;
    }
    this.showScheduleConfirmation(event.Meeting, { InviteSent: event.InviteSent, IcsContent: event.IcsContent || null, IsEdit: false });
    void this.LoadMeetHomeData();
  }

  /** An existing meeting was edited: show the same confirmation, keeping the regenerated `.ics` download. */
  public OnScheduleFormSaved(event: AfterMeetSchedulePersistEventArgs): void {
    if (!event.Meeting) {
      return;
    }
    this.showScheduleConfirmation(event.Meeting, { InviteSent: event.InviteSent ? true : null, IcsContent: event.IcsContent || null, IsEdit: true });
    void this.LoadMeetHomeData();
  }

  /** @deprecated Use {@link OnScheduleFormSaved} (keeps the `.ics` download after an edit). */
  public OnMeetingSaved(meeting: MeetingInfo): void {
    this.showScheduleConfirmation(meeting, { InviteSent: null, IcsContent: null, IsEdit: true });
    void this.LoadMeetHomeData();
  }

  private showScheduleConfirmation(
    meeting: MeetingInfo,
    details: { InviteSent: boolean | null; IcsContent: string | null; IsEdit: boolean },
  ): void {
    this.EditingMeeting = null;
    this.ActiveMeeting = meeting;
    this.ScheduledConfirmation = BuildMeetScheduleConfirmation(meeting, details, this.PublicMeetBaseUrl);
    this.Phase = 'scheduled';
    this.UpdateQueryParams?.({ phase: null, meetingId: null });
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** The confirmation's **Done**: back to Meet Home. */
  public OnConfirmationDone(): void {
    this.ScheduledConfirmation = null;
    this.ActiveMeeting = null;
    this.Phase = 'list';
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** The confirmation's **Open Green Room**: prepare the meeting now. */
  public OnConfirmationOpenGreenRoom(): void {
    const meeting = this.ActiveMeeting;
    this.ScheduledConfirmation = null;
    if (meeting) {
      this.OnJoinMeetingFromList(meeting);
    }
  }

  /** Downloads the confirmation's `.ics` invite. */
  public DownloadConfirmationIcs(): void {
    const confirmation = this.ScheduledConfirmation;
    if (confirmation?.IcsContent) {
      TriggerIcsFileDownload(confirmation.IcsContent, `${(this.ActiveMeeting?.Title || 'meeting').replace(/[^\w.-]+/g, '-')}.ics`);
    }
  }

  /** Copies the confirmation's join link and flashes "Copied". */
  public async CopyConfirmationJoinLink(): Promise<void> {
    const url = this.ScheduledConfirmation?.JoinUrl;
    if (!url || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      return;
    }
    this.JoinLinkCopied = true;
    this.clearJoinLinkCopiedTimer();
    this.joinLinkCopiedTimer = setTimeout(() => {
      this.JoinLinkCopied = false;
      this.joinLinkCopiedTimer = null;
      this.renderNow();
    }, JOIN_LINK_COPIED_FLASH_MS);
    this.renderNow();
  }

  /** Records the agent chosen in the Green Room (`null` = people-only meeting). */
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
    const selected = this.SelectedAgentID;
    if (selected && !this.AvailableAgents.some((a) => UUIDsEqual(a.ID, selected))) {
      this.SelectedAgentID = null;
      this.resetModelVoice();
    } else if (!this.SelectedAgentAllowsModelOverride && this.SelectedModelId) {
      this.OnModelPicked(null);
    }
  }

  /** Loads the agent catalog when the Green Room opens on a deep link (Meet Home did not load it). */
  private async ensureAgentCatalog(): Promise<void> {
    if (this.AvailableAgents.length > 0 && this.RealtimeCoAgentID) {
      return;
    }
    this.applyAgentCatalog(await LoadMeetAgentCatalog(this.ProviderToUse));
    this.cdr.markForCheck();
  }

  private publishAgentContext(): void {
    if (!this.navigationService?.SetAgentContext) {
      return;
    }
    this.navigationService.SetAgentContext(this, {
      ApplicationName: 'Meet',
      Surface: this.View === 'library' ? 'Meet Library' : 'Meet Home',
      Phase: this.Phase,
      ActiveMeetingID: this.ActiveMeeting?.ID ?? null,
      ActiveMeetingTitle: this.ActiveMeeting?.Title ?? null,
      ActiveMeetingStatus: this.ActiveMeeting?.Status ?? null,
      LiveRoomName: this.LiveRoomName || null,
      LiveMeetingID: this.LiveMeeting?.ID ?? null,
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
          this.OnScheduleRequested();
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
          this.returnToList();
          this.publishAgentContext();
          this.cdr.markForCheck();
          return { Success: true, Data: { Phase: this.Phase } };
        },
      },
    ]);
  }

  /** Leaves the current non-live phase for Meet Home. */
  private returnToList(): void {
    if (this.Phase === 'schedule') {
      this.OnScheduleCancelled();
    } else if (this.Phase === 'lobby') {
      this.OnLobbyCancelled();
    } else if (this.Phase === 'replay') {
      this.OnReplayClosed();
    } else if (this.Phase === 'scheduled') {
      this.OnConfirmationDone();
    }
  }

  /** Which view this resource shows (Meetings reads its nav item's `Configuration.View`; Library is always `library`). */
  protected ResolveInitialView(configuration: { View?: string } | null | undefined): MeetResourceView {
    return ResolveMeetResourceView(configuration);
  }

  private async initialize(): Promise<void> {
    const config = this.Data?.Configuration as { MeetingID?: string; JoinCode?: string; Phase?: string; View?: string } | undefined;
    const qp = typeof this.GetQueryParams === 'function' ? this.GetQueryParams() : {};
    this.View = this.ResolveInitialView(config);
    const requestedPhase = qp['phase']?.trim() || config?.Phase?.trim() || null;
    const initialMeetingId = config?.MeetingID || this.Data?.ResourceRecordID || qp['meetingId']?.trim();
    const initialJoinCode = config?.JoinCode?.trim() || qp['joinCode']?.trim() || null;
    if (initialMeetingId) {
      await this.loadMeetingById(initialMeetingId, requestedPhase);
    } else if (initialJoinCode) {
      await this.loadMeetingByJoinCode(initialJoinCode, requestedPhase);
    } else if (requestedPhase === 'schedule') {
      // A direct schedule deep link still gets the real agent catalog for the AI co-host picker.
      this.Phase = 'schedule';
      await this.ensureAgentCatalog();
    }
    // Plain Meetings/Library, or a meetingId/joinCode deep link that fell back to the list (not found, ended, or not
    // accessible): load the user's real meetings instead of leaving an empty "No past meetings" view.
    if (this.Phase === 'list') {
      await this.ensureMeetHomeLoaded();
    }
    this.publishAgentContext();
    this.NotifyLoadComplete();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    const meetingId = params['meetingId']?.trim();
    const joinCode = params['joinCode']?.trim();
    const requestedPhase = params['phase']?.trim() || null;
    if (this.LiveCallActive && this.Phase === 'live') {
      return; // A live call on screen ignores stale params; leaving the call drives the URL.
    }
    if (meetingId) {
      const sameMeeting = UUIDsEqual(this.ActiveMeeting?.ID ?? '', meetingId);
      const wantsReplay = requestedPhase === 'replay';
      const wantsEdit = requestedPhase === 'schedule';
      if (!sameMeeting || (wantsReplay && this.Phase !== 'replay') || (wantsEdit && this.Phase !== 'schedule')) {
        void this.openMeetingFromQueryParams(meetingId, requestedPhase);
      }
      return;
    }
    if (joinCode) {
      void this.loadMeetingByJoinCode(joinCode, requestedPhase);
      return;
    }
    if (requestedPhase === 'schedule') {
      this.leaveGreenRoomForNavigation();
      this.EditingMeeting = null;
      this.JoinError = null;
      this.Phase = 'schedule';
      void this.ensureAgentCatalog();
      this.cdr.markForCheck();
    } else if ('phase' in params || 'meetingId' in params || 'joinCode' in params || this.Phase === 'lobby' || this.JoinInFlight) {
      // Browser Back can remove EVERY Meet param ({}): a Green Room (or a join in flight) is still abandoned.
      this.leaveGreenRoomForNavigation();
      this.ActiveMeeting = null;
      this.EditingMeeting = null;
      this.Phase = 'list';
      this.cdr.markForCheck();
    }
  }

  /**
   * A later query-param navigation to a meeting. When that meeting cannot be opened (unknown id, no access, or the
   * lookup failed) the previous meeting must not stay on screen under the new URL: drop it, return to Meet Home, and
   * load the list if this tab never did (it may have started directly in a recap).
   */
  private async openMeetingFromQueryParams(meetingId: string, requestedPhase: string | null): Promise<void> {
    const opened = await this.loadMeetingById(meetingId, requestedPhase);
    if (!opened) {
      this.fallBackToMeetHome(null);
    }
  }

  /**
   * A meeting deep link could not be opened: leave any Green Room / pending join, clear the stale meeting, show Meet
   * Home (with `message` as the join error, when there is one), strip the dead Meet params, and make sure the list is
   * loaded.
   */
  private fallBackToMeetHome(message: string | null): void {
    this.leaveGreenRoomForNavigation();
    this.ActiveMeeting = null;
    this.EditingMeeting = null;
    this.Phase = 'list';
    this.JoinError = message;
    this.UpdateQueryParams?.({ joinCode: null, meetingId: null, phase: null });
    void this.ensureMeetHomeLoaded();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /**
   * Navigation took the user away from the Green Room: cancel any in-flight start / join (it can never go live), end an
   * abandoned instant meeting, and drop the Green Room's transient state.
   */
  private leaveGreenRoomForNavigation(): void {
    this.invalidateJoinAttempt();
    if (this.Phase === 'lobby') {
      this.abandonPendingInstantMeeting();
      this.GreenRoomInviteOpen = false;
      this.greenRoomMeetingId = null;
      this.StartError = null;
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
        this.failJoin(preview.ErrorMessage || `No active meeting found for join code '${normalized}'.`);
        return;
      }
      const loaded = await this.loadMeetingById(preview.MeetingID, requestedPhase);
      if (!loaded) {
        this.failJoin(`Meeting '${normalized}' is not accessible in Meet Home. Open /meet/${encodeURIComponent(normalized)} to join with the code.`);
      }
    } catch (err) {
      this.failJoin(err instanceof Error ? err.message : `Unable to resolve join code '${normalized}'.`);
    }
  }

  /** A join attempt failed: back to Meet Home (loading it if this tab never did) with the reason. */
  private failJoin(message: string): void {
    this.fallBackToMeetHome(message);
  }

  private async loadMeetingById(meetingId: string, requestedPhase?: string | null): Promise<boolean> {
    try {
      const client = new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance);
      const meeting = await client.GetMeeting(meetingId);
      if (!meeting) {
        return false;
      }
      if (requestedPhase === 'replay') {
        this.invalidateJoinAttempt();
        this.JoinError = null;
        this.ActiveMeeting = meeting;
        this.Phase = 'replay';
        this.cdr.markForCheck();
        return true;
      }
      if (requestedPhase === 'schedule' && this.CanEditMeeting(meeting)) {
        // `phase=schedule&meetingId=<id>` is the Edit deep link: open the edit form, not the Green Room.
        this.invalidateJoinAttempt();
        this.JoinError = null;
        this.EditingMeeting = meeting;
        this.ScheduledConfirmation = null;
        this.Phase = 'schedule';
        this.cdr.markForCheck();
        return true;
      }
      if (this.IsConnectedTo(meeting.ID)) {
        this.RestoreLiveCall();
        return true;
      }
      if (meeting.Status === 'Ended' || meeting.Status === 'Cancelled') {
        this.ActiveMeeting = null;
        this.Phase = 'list';
        this.UpdateQueryParams?.({ meetingId: null, phase: null });
        void this.ensureMeetHomeLoaded();
        this.cdr.markForCheck();
        return true;
      }
      this.JoinError = null;
      this.openGreenRoom(meeting);
      void this.ensureAgentCatalog();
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
    this.invalidateJoinAttempt();
    this.EditingMeeting = null;
    this.ScheduledConfirmation = null;
    this.Phase = 'schedule';
    this.UpdateQueryParams?.({ phase: 'schedule', meetingId: null });
  }

  public OnEditMeetingRequested(meeting: MeetingInfo): void {
    this.invalidateJoinAttempt();
    this.EditingMeeting = meeting;
    this.Phase = 'schedule';
    this.UpdateQueryParams?.({ phase: 'schedule', meetingId: meeting.ID });
  }

  public OnScheduleCancelled(): void {
    this.EditingMeeting = null;
    this.Phase = 'list';
    this.UpdateQueryParams?.({ phase: null, meetingId: null });
  }

  /** Opens a meeting's Green Room (from an agenda row, a widget, or the schedule confirmation). */
  public OnJoinMeetingFromList(meeting: MeetingInfo): void {
    if (this.IsConnectedTo(meeting.ID)) {
      // Already in this call (minimized): bring it back instead of opening a second Green Room for it.
      this.RestoreLiveCall();
      return;
    }
    this.EndError = null;
    this.StartError = null;
    this.openGreenRoom(meeting);
    this.UpdateQueryParams?.({ meetingId: meeting.ID, phase: null });
    void this.ensureAgentCatalog();
    this.publishAgentContext();
  }

  /** Whether the connected live call is this meeting. */
  public IsConnectedTo(meetingId: string | null | undefined): boolean {
    return Boolean(this.LiveCallActive && meetingId && this.ConnectedCall && UUIDsEqual(this.ConnectedCall.Meeting.ID, meetingId));
  }

  /**
   * Shows a meeting's Green Room. Opening a DIFFERENT meeting's Green Room invalidates any in-flight join, abandons an
   * unused instant meeting, and starts from clean AI co-host selections (no stale agent, behavior, model or voice).
   */
  private openGreenRoom(meeting: MeetingInfo): void {
    this.invalidateJoinAttempt();
    if (!UUIDsEqual(this.greenRoomMeetingId ?? '', meeting.ID)) {
      this.abandonPendingInstantMeeting(meeting.ID);
      this.resetGreenRoomSelections();
      this.SelectedBehaviorMode = this.initialGreenRoomBehavior(meeting);
      this.greenRoomMeetingId = meeting.ID;
      // An instant meeting another surface (Quick Launch) minted for this Green Room: abandoning it ends the meeting.
      if (MeetPendingInstantMeetings.Instance.Take(meeting.ID)) {
        this.pendingInstantMeetingId = meeting.ID;
        this.pendingInstantInvited = false;
      }
    }
    this.GreenRoomInviteOpen = false;
    this.ActiveMeeting = meeting;
    this.Phase = 'lobby';
  }

  /** Whether a meeting has scheduled AI agents (which the SERVER starts when the meeting starts). */
  private hasScheduledAgents(meeting: MeetingInfo): boolean {
    return (meeting.Participants ?? []).some((p) => Boolean(p.AgentID));
  }

  /**
   * The behavior a meeting's Green Room starts with: the host's saved per-meeting preference for its scheduled agent
   * (chosen when scheduling / editing), else On Cue.
   */
  private initialGreenRoomBehavior(meeting: MeetingInfo): MeetBehaviorMode {
    return (this.hasScheduledAgents(meeting) ? ReadMeetScheduledAgentBehavior(meeting.ID) : null) ?? DEFAULT_GREEN_ROOM_BEHAVIOR;
  }

  /** Clears the Green Room's AI co-host choice (agent, behavior, model, voice, avatar). */
  private resetGreenRoomSelections(): void {
    this.SelectedAgentID = null;
    this.SelectedBehaviorMode = DEFAULT_GREEN_ROOM_BEHAVIOR;
    this.resetModelVoice();
  }

  /** Invalidates any in-flight Green Room join (cancel, navigation, tab deactivation, another meeting, destroy). */
  private invalidateJoinAttempt(): void {
    this.joinAttemptSeq++;
    this.JoinInFlight = false;
  }

  /** Whether a join attempt is still the one the user wants: same generation, same phase, same meeting. */
  private isJoinAttemptCurrent(attempt: number, phase: MeetResourcePhase, meetingId: string | null): boolean {
    if (attempt !== this.joinAttemptSeq || this.Phase !== phase || this.viewDestroyed) {
      return false;
    }
    return meetingId === null ? !this.ActiveMeeting : UUIDsEqual(this.ActiveMeeting?.ID ?? '', meetingId);
  }

  /**
   * Ends an instant meeting Start meeting minted for a Green Room that was then abandoned (Back, another meeting, tab
   * closed) — unless invites already went out from it, or it is the meeting being kept (`keepMeetingId`).
   */
  private abandonPendingInstantMeeting(keepMeetingId?: string | null): void {
    const pending = this.pendingInstantMeetingId;
    if (!pending || (keepMeetingId && UUIDsEqual(pending, keepMeetingId)) || this.IsConnectedTo(pending)) {
      return;
    }
    this.pendingInstantMeetingId = null;
    if (this.pendingInstantInvited) {
      return;
    }
    this.endAbandonedInstantMeeting(pending);
  }

  /** Ends an instant meeting nobody joined or was invited to (best-effort; failures are logged). */
  private endAbandonedInstantMeeting(pending: string): void {
    void new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance)
      .EndMeeting(pending)
      .then((res) => {
        if (!res.Success) {
          LogError(`MeetingsResource: ending the abandoned instant meeting ${pending} failed: ${res.ErrorMessage ?? 'unknown error'}`);
        }
      })
      .catch((err) => LogError(`MeetingsResource: ending the abandoned instant meeting ${pending} failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** The Green Room's Invite People. */
  public OnGreenRoomInviteRequested(): void {
    this.GreenRoomInviteOpen = true;
    this.cdr.markForCheck();
  }

  /**
   * The Green Room's meeting was really shared — an invite was delivered (teammate added / email sent), or a guest or
   * join link was created or copied. Only then is the instant meeting kept when the Green Room is abandoned; a failed
   * delivery never counts.
   */
  public OnGreenRoomInviteShared(): void {
    if (this.pendingInstantMeetingId && UUIDsEqual(this.pendingInstantMeetingId, this.ActiveMeeting?.ID ?? '')) {
      this.pendingInstantInvited = true;
    }
  }

  /** @deprecated Use {@link OnGreenRoomInviteShared}; a delivery row counts only when it was actually delivered. */
  public OnGreenRoomInviteDelivered(row?: { Status: string }): void {
    if (!row || row.Status === 'sent') {
      this.OnGreenRoomInviteShared();
    }
  }

  /** An instant meeting was created: open its Green Room (never straight into the call). */
  public OnInstantMeetingStarted(result: StartMeetingResult): void {
    if (!result.Success || !result.Meeting) {
      return;
    }
    this.EndError = null;
    this.StartError = null;
    // The room name is captured only when the user joins (ConnectedCall): a Green Room never touches a live call.
    this.openGreenRoom(result.Meeting);
    this.UpdateQueryParams?.({ meetingId: result.Meeting.ID, phase: null });
    void this.ensureAgentCatalog();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /**
   * The Green Room's **Join**: starts the meeting when the user hosts it, then goes live with the Green Room's device
   * choices and its AI co-host (agent, behavior, model, voice and avatar).
   */
  public async OnJoinConfirmed(prefs: MJMeetingLobbyJoinEvent & Partial<MJMeetingLobbyJoinPrefs>): Promise<void> {
    if (this.Starting) {
      return;
    }
    if (this.refuseSecondCall()) {
      return;
    }
    const attempt = ++this.joinAttemptSeq;
    const phase = this.Phase;
    const meetingId = this.ActiveMeeting?.ID ?? null;
    this.StartError = null;
    this.JoinInFlight = true;
    try {
      // Only an agent choice needs an await here; a people-only join goes straight to the start (no extra tick).
      if (prefs.AgentID !== undefined && !(await this.prepareGreenRoomAgent(prefs, attempt, phase, meetingId))) {
        return;
      }
      if (!(await this.startMeetingIfHost(attempt, phase, meetingId)) || !this.isJoinAttemptCurrent(attempt, phase, meetingId)) {
        return;
      }
      this.applyGreenRoomDevices(prefs);
      this.commitConnectedCall();
      if (!this.claimMeetSession()) {
        return; // another resource registered a call while this join was in flight: never render a second room
      }
      this.LiveCallActive = true;
      this.Phase = 'live';
      this.syncImmersiveMode();
      this.publishAgentContext();
    } finally {
      if (attempt === this.joinAttemptSeq) {
        this.JoinInFlight = false;
      }
      this.cdr.markForCheck();
    }
  }

  /**
   * A call is already connected: joining it again just restores it; joining a DIFFERENT meeting is refused until the
   * user leaves the current call (returns `true` when the join must not proceed).
   */
  private refuseSecondCall(): boolean {
    const session = this.resolveMeetSession();
    if (session?.HasActiveSession() && !session.IsSessionOwner(this.sessionOwnerToken)) {
      // Another tab or resource owns the connected call: never open a second room over it.
      this.StartError = AlreadyInCallMessage({ Title: session.Current?.Title ?? '' });
      this.cdr.markForCheck();
      return true;
    }
    const connected = this.ConnectedCall;
    if (!this.LiveCallActive || !connected) {
      return false;
    }
    if (this.ActiveMeeting && UUIDsEqual(this.ActiveMeeting.ID, connected.Meeting.ID)) {
      this.RestoreLiveCall();
      return true;
    }
    this.StartError = AlreadyInCallMessage(connected.Meeting);
    this.cdr.markForCheck();
    return true;
  }

  /** Applies the Green Room's AI co-host and loads the co-agent that voices it (returns `false` if the join was cancelled). */
  private async prepareGreenRoomAgent(
    prefs: Partial<MJMeetingLobbyJoinPrefs>,
    attempt: number,
    phase: MeetResourcePhase,
    meetingId: string | null,
  ): Promise<boolean> {
    if (prefs.AgentID === undefined) {
      return true;
    }
    this.applyGreenRoomAgent(prefs);
    if (!this.SelectedAgentID || this.RealtimeCoAgentID) {
      return true;
    }
    // The room starts the agent as soon as it renders, so the co-agent that voices it must be known first.
    const catalog = await LoadMeetAgentCatalog(this.ProviderToUse);
    if (!this.isJoinAttemptCurrent(attempt, phase, meetingId)) {
      return false;
    }
    this.applyAgentCatalog(catalog);
    return true;
  }

  /** Captures the immutable {@link ConnectedCall} snapshot for the meeting being joined. */
  private commitConnectedCall(): void {
    const meeting = this.ActiveMeeting;
    this.LiveRoomName = meeting?.RoomName || this.LiveRoomName;
    this.LiveRoomMode = this.SelectedAgentID ? 'agent' : 'join';
    this.ConnectedCall = meeting
      ? Object.freeze({
          Meeting: meeting,
          RoomName: this.LiveRoomName,
          RoomMode: this.LiveRoomMode,
          AgentID: this.LiveAgentID,
          TargetAgentID: this.SelectedAgentID,
          AgentName: this.SelectedAgentName,
          BehaviorMode: this.SelectedAgentID ? this.SelectedBehaviorMode : null,
          ModelId: this.SelectedModelId,
          Voice: this.SelectedVoice,
          AvatarId: this.SelectedAvatarId,
          IsPrimaryHost: this.IsPrimaryHost,
          IsCoHost: this.IsCoHost,
        })
      : null;
    if (meeting && this.pendingInstantMeetingId && UUIDsEqual(this.pendingInstantMeetingId, meeting.ID)) {
      this.pendingInstantMeetingId = null; // joined: no longer abandoned
    }
    this.LiveProposedActions = [];
    this.LiveProposalDecisions = meeting ? this.proposalLedger.Decisions(meeting.ID) : null;
  }

  /** Applies the Green Room's AI co-host choice. */
  private applyGreenRoomAgent(prefs: Partial<MJMeetingLobbyJoinPrefs>): void {
    this.SelectedAgentID = prefs.AgentID ?? null;
    if (prefs.BehaviorMode) {
      this.SelectedBehaviorMode = prefs.BehaviorMode;
    }
    if (!this.SelectedAgentID) {
      this.resetModelVoice();
      return;
    }
    if (prefs.ModelId !== undefined) {
      this.SelectedModelId = prefs.ModelId;
    }
    if (prefs.Voice !== undefined) {
      this.OnVoicePicked(prefs.Voice);
    }
  }

  /** Applies the Green Room's device choices. */
  private applyGreenRoomDevices(prefs: MJMeetingLobbyJoinEvent & Partial<MJMeetingLobbyJoinPrefs>): void {
    this.StartWithMic = prefs.startWithAudio;
    this.StartWithCam = prefs.startWithVideo;
    this.PreferredMicId = prefs.microphoneDeviceId ?? null;
    this.PreferredCamId = prefs.cameraDeviceId ?? null;
    this.PreferredSpeakerId = prefs.speakerDeviceId ?? null;
    this.InitialBackgroundEffect = prefs.backgroundEffect ?? null;
    this.StartWithNoiseFilter = prefs.noiseFilterEnabled ?? true;
  }

  private async startMeetingIfHost(attempt: number, phase: MeetResourcePhase, meetingId: string | null): Promise<boolean> {
    const meeting = this.ActiveMeeting;
    if (!meeting || meeting.Status === 'Live' || !this.IsHostOrCoHost) {
      return true;
    }
    this.Starting = true;
    this.cdr.markForCheck();
    try {
      // Scheduled agents start with the host's behavior (Green Room choice, seeded from the saved preference).
      const options = this.hasScheduledAgents(meeting) ? MeetScheduledAgentStartSettings(this.SelectedBehaviorMode) : null;
      const result = await new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance).StartMeeting(meeting.ID, options);
      if (!this.isJoinAttemptCurrent(attempt, phase, meetingId)) {
        return false; // cancelled while the start was in flight: never go live, never touch the browsed meeting
      }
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
    this.invalidateJoinAttempt();
    this.abandonPendingInstantMeeting();
    this.StartError = null;
    this.GreenRoomInviteOpen = false;
    this.greenRoomMeetingId = null;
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

  /**
   * The room's `← Explorer`: minimize the call to the compact PiP and show Meet Home, keeping the call (and
   * `MeetActiveSessionService`) alive. Explorer's header, tab strip and chat return at once.
   */
  public OnExplorerBackRequested(): void {
    if (!this.LiveCallActive) {
      return;
    }
    // Phase leaves 'live', so LiveShortcutsActive turns false: the room releases push-to-talk and ignores Space/M/V.
    this.Phase = 'list';
    this.UpdateQueryParams?.({ phase: null });
    this.publishAgentContext();
    void this.LoadMeetHomeData();
    this.cdr.markForCheck();
  }

  /** Brings a minimized call back on screen (the PiP's Return, or Meet Home's "Return to call"). */
  public RestoreLiveCall(): void {
    if (!this.LiveCallActive) {
      return;
    }
    this.invalidateJoinAttempt();
    this.OpenOverflowKey = null;
    this.EditingMeeting = null;
    this.GreenRoomInviteOpen = false;
    // Restore from the connected call ONLY: whatever was browsed while minimized never becomes the live meeting.
    if (this.ConnectedCall) {
      this.ActiveMeeting = this.ConnectedCall.Meeting;
      this.LiveRoomName = this.ConnectedCall.RoomName;
      this.LiveRoomMode = this.ConnectedCall.RoomMode;
    }
    this.Phase = 'live';
    this.UpdateQueryParams?.({ meetingId: this.ConnectedCall?.Meeting.ID ?? null, phase: null, joinCode: null });
    this.publishAgentContext();
    this.renderNow();
  }

  public OnLiveRoomStateSync(state: LiveRoomStateSnapshot, roomComp: MJLiveKitRoomComponent): void {
    if (state.Status !== 'connected') {
      return;
    }
    this.liveRoomComp = roomComp;
    const meetSession = this.resolveMeetSession();
    if (!meetSession) {
      return;
    }
    const activeSpeakerId = state.ActiveSpeakerIdentities?.[0] ?? null;
    const all = state.Local ? [state.Local, ...state.Remote] : [...state.Remote];
    const speaker = activeSpeakerId ? all.find((p) => p.Identity === activeSpeakerId) : null;
    const patch: Partial<MeetActiveSessionRegistration> = {
      RoomName: state.RoomName || this.LiveRoomName,
      MicrophoneEnabled: state.LocalMedia.MicrophoneEnabled,
      CameraEnabled: state.LocalMedia.CameraEnabled,
      ScreenShareEnabled: state.LocalMedia.ScreenShareEnabled,
      ActiveSpeakerName: speaker?.DisplayName ?? null,
      ParticipantCount: all.length,
    };
    if (meetSession.UpdateSession(patch, this.sessionOwnerToken)) {
      return;
    }
    // Not (or no longer) the owner — e.g. the session was force-cleared. Re-claim it, or leave rather than run a
    // second, uncoordinated call under another resource's PiP.
    if (!this.claimMeetSession(patch)) {
      void roomComp.LeaveRoom();
    }
  }

  /**
   * Registers this tab's connected call with the global session service under {@link sessionOwnerToken}. Returns
   * `false` (with a visible error, and the connected-call snapshot dropped) when a DIFFERENT owner already holds an
   * active call — the caller must then not render (or must leave) the room.
   */
  private claimMeetSession(patch: Partial<MeetActiveSessionRegistration> = {}): boolean {
    const meetSession = this.resolveMeetSession();
    if (!meetSession) {
      return true; // no shell-level coordinator (embedded host): nothing to conflict with
    }
    const registered = meetSession.RegisterSession({ ...this.buildSessionRegistration(), ...patch }, this.sessionOwnerToken, {
      ToggleMicrophone: () => this.liveRoomComp?.ToggleMicrophone(),
      ToggleCamera: () => this.liveRoomComp?.ToggleCamera(),
      LeaveCall: () => this.liveRoomComp?.LeaveRoom(),
      RestoreCall: () => this.RestoreLiveCall(),
    });
    if (registered) {
      this.syncImmersiveMode();
      return true;
    }
    this.StartError = AlreadyInCallMessage({ Title: meetSession.Current?.Title ?? '' });
    this.ConnectedCall = null;
    this.LiveCallActive = false;
    if (this._phase === 'live') {
      this.Phase = 'lobby';
    }
    this.cdr.markForCheck();
    return false;
  }

  /** The PiP snapshot for the connected call, before the room reports live media state. */
  private buildSessionRegistration(): MeetActiveSessionRegistration {
    const liveMeeting = this.LiveMeeting;
    return {
      SessionId: liveMeeting?.ID ?? (this.LiveRoomName || 'meet-live'),
      RoomName: this.LiveRoomName,
      MeetingId: liveMeeting?.ID ?? null,
      Title: liveMeeting?.Title || this.LiveRoomName || 'Meeting',
      SourceDriverClass: this.SourceDriverClass,
      SourceNavItemName: this.View === 'library' ? MEET_LIBRARY_NAV_ITEM : MEET_MEETINGS_NAV_ITEM,
      SourceTabId: (typeof this.getTabId === 'function' ? this.getTabId() : '') || null,
      MicrophoneEnabled: this.StartWithMic,
      CameraEnabled: this.StartWithCam,
      ScreenShareEnabled: false,
      ActiveSpeakerName: null,
      ParticipantCount: 1,
      PreviewVideoStream: null,
      AiAgentStatus: this.aiAgentStatus(),
    };
  }

  /** A proposal was dismissed in the AI Memory drawer: remember it for this meeting. */
  public OnProposedActionDismissed(action: MeetProposedAction): void {
    this.proposalLedger.RecordDismissed(this.LiveMeeting?.ID ?? null, action.ID);
  }

  /** A room agent published AI Memory live: proposals feed the drawer's approval list. */
  public OnMemoryUpdateReceived(update: MeetMemoryFeedUpdate): void {
    if (update.Kind === 'proposed-action') {
      this.LiveProposedActions = MergeMeetProposedActions(this.LiveProposedActions, [update.Action]);
      this.cdr.markForCheck();
    }
  }

  /** The compact PiP's AI line (`Sage · On Cue`), or `null` for a people-only call. */
  private aiAgentStatus(): string | null {
    const call = this.ConnectedCall;
    return call ? BuildMeetAiAgentStatus(call.AgentName, call.BehaviorMode) : BuildMeetAiAgentStatus(this.SelectedAgentName, this.SelectedBehaviorMode);
  }

  /** The driver class this resource registers under (the PiP's Return matches it). */
  protected get SourceDriverClass(): string {
    return 'MeetingsResource';
  }

  /** The host changed the live call's share policy: update the CONNECTED meeting (identity unchanged). */
  public OnRoomSharePolicyChanged(policy: LiveRoomSharePolicy): void {
    const call = this.ConnectedCall;
    if (call) {
      const meeting = { ...call.Meeting, ScreenSharePolicy: policy };
      this.ConnectedCall = Object.freeze({ ...call, Meeting: meeting });
      if (UUIDsEqual(this.ActiveMeeting?.ID ?? '', meeting.ID)) {
        this.ActiveMeeting = meeting;
      }
    }
  }

  /**
   * The call ended (the user left, or the host ended it for everyone): drop immersive mode and the active session, and
   * show the meeting's post-call recap (Meet Home when there is no meeting to recap).
   */
  public OnLiveRoomLeft(): void {
    // The CONNECTED meeting ended — not whatever was being browsed while the call was minimized.
    const ended = this.LiveMeeting ?? this.ActiveMeeting;
    this.releaseMeetSession();
    this.LiveCallActive = false;
    this.ConnectedCall = null;
    this.LiveRoomName = '';
    this.LiveRoomMode = 'join';
    this.greenRoomMeetingId = null;
    if (ended?.ID) {
      this.ActiveMeeting = ended;
      this.Phase = 'replay';
      this.UpdateQueryParams?.({ meetingId: ended.ID, phase: 'replay' });
      void this.refreshReplayMeeting(ended.ID);
    } else {
      this.ActiveMeeting = null;
      this.Phase = 'list';
      this.UpdateQueryParams?.({ meetingId: null, phase: null });
    }
    this.publishAgentContext();
    void this.LoadMeetHomeData();
    this.renderNow();
  }

  override ngOnDestroy(): void {
    this.viewDestroyed = true;
    this.invalidateJoinAttempt();
    this.abandonPendingInstantMeeting();
    this.tabActiveSubscription?.unsubscribe();
    this.tabActiveSubscription = null;
    this.clearJoinLinkCopiedTimer();
    this.releaseMeetSession();
    super.ngOnDestroy();
  }

  /** Clears the global session — a strict no-op unless THIS instance owns it (never another tab's call). */
  private releaseMeetSession(): void {
    this.resolveMeetSession()?.UnregisterSession(this.sessionOwnerToken);
    this.liveRoomComp = null;
  }

  /** Immersive mode follows "this tab's call is on screen" (only the tab running the call ever touches it). */
  private syncImmersiveMode(): void {
    if (!this.LiveCallActive) {
      return;
    }
    this.resolveMeetSession()?.SetImmersive(this._phase === 'live', this.sessionOwnerToken);
  }

  /** Paints now: async GraphQL / clipboard completions can resolve outside a change-detection pass. */
  private renderNow(): void {
    this.cdr.markForCheck();
    if (!this.viewDestroyed) {
      this.cdr.detectChanges();
    }
  }

  private clearJoinLinkCopiedTimer(): void {
    if (this.joinLinkCopiedTimer) {
      clearTimeout(this.joinLinkCopiedTimer);
      this.joinLinkCopiedTimer = null;
    }
  }

  private resolveMeetSession(): MeetActiveSessionService | null {
    const candidate = MJGlobal.Instance.GetGlobalObjectStore()?.['___SINGLETON__MeetActiveSessionService'];
    return candidate && typeof (candidate as MeetActiveSessionService).RegisterSession === 'function'
      ? (candidate as MeetActiveSessionService)
      : null;
  }

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return this.ActiveMeeting?.Title || (ResolveMeetResourceView(_data?.Configuration as { View?: string } | undefined) === 'library' ? 'Library' : 'Meetings');
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-video';
  }
}

/** The behavior a fresh Green Room starts with (On Cue). */
const DEFAULT_GREEN_ROOM_BEHAVIOR: MeetBehaviorMode = 'on_cue';

/** Maps a meeting's `ScreenSharePolicy` onto the room's share-policy union. */
export function MapMeetSharePolicy(policy: string | null | undefined): LiveRoomSharePolicy {
  const raw = (policy || '').trim().toLowerCase();
  if (raw === 'hostonly') {
    return 'HostOnly';
  }
  if (raw === 'disabled') {
    return 'Disabled';
  }
  return 'Everyone';
}

/** Why a second call cannot start while one is connected. */
export function AlreadyInCallMessage(meeting: Pick<MeetingInfo, 'Title'>): string {
  return `You're already in "${meeting.Title || 'a meeting'}". Leave that call before joining another meeting.`;
}

/** Maps a unified Meet Home item onto the row builders' input. */
function toRowSource(item: MeetHomeUnifiedMeetingItem): MeetHomeRowSource {
  const meeting = item.CoreMeeting;
  const sortIso = Number.isFinite(item.SortTimestamp) && item.SortTimestamp > 0 ? new Date(item.SortTimestamp).toISOString() : null;
  const normalizedStatus = meeting?.Status ?? (item.Status === 'InProgress' ? 'Live' : item.Status);
  return {
    Key: item.Key,
    Title: item.Title,
    Status: normalizedStatus,
    StartAt: meeting?.ScheduledStartAt ?? meeting?.StartedAt ?? sortIso,
    EndAt: meeting?.ScheduledEndAt ?? meeting?.EndedAt ?? item.EndsAtIso ?? null,
    Meeting: meeting,
  };
}
