import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { ResourceData } from '@memberjunction/core-entities';
import { LogError } from '@memberjunction/core';
import { MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  GraphQLDataProvider,
  GraphQLMeetingClient,
  type MeetingInfo,
  type StartMeetingResult,
} from '@memberjunction/graphql-dataprovider';
import type { MeetActiveSessionService } from '@memberjunction/ng-base-application';
import type { MJLiveKitRoomComponent, MJMeetingLobbyJoinEvent, MJMeetingLobbyJoinPrefs } from '@memberjunction/ng-mj-livekit-room';

/** An error the meeting room reports (its `ErrorOccurred` output). `emit`'s parameter is optional, so drop `undefined`. */
type LiveRoomError = NonNullable<Parameters<MJLiveKitRoomComponent['ErrorOccurred']['emit']>[0]>;
/** Room state payload emitted by `MJLiveKitRoomComponent.Connected` / `StateChanged`. */
type LiveRoomStateSnapshot = NonNullable<MJLiveKitRoomComponent['CurrentState']>;
/** Background effect payload forwarded from `MJMeetingLobbyJoinPrefs`. */
type LiveRoomBackgroundEffect = MJMeetingLobbyJoinPrefs['backgroundEffect'];
/** Screen-share policy union accepted by `MJLiveKitRoomComponent.InitialSharePolicy`. */
type LiveRoomSharePolicy = MJLiveKitRoomComponent['InitialSharePolicy'];

/**
 * Meetings Resource — multi-party scheduled and ad-hoc meeting hub in Explorer (the Meet app's "Meetings").
 *
 * Coordinates:
 * - Meeting list view (`mj-meeting-list`)
 * - Scheduling / editing form (`mj-meeting-schedule-form`)
 * - Pre-join lobby with AV checks & dial-in info (`mj-meeting-lobby`)
 * - Active multi-party call (`mj-livekit-agent-room` in join mode)
 *
 * When the host or a co-host joins a meeting that is not yet `Live`, it calls `StartMeeting` first: the server marks
 * the meeting `Live` and brings its agent participants into the room. In the room, the host's "End meeting for
 * everyone" ends the meeting (`EndMeeting`), not only the LiveKit room.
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
          @if (InviteNotice) {
            <mj-alert Variant="success" Title="Invitation link ready" [Message]="InviteNotice" [Dismissible]="true" (Dismissed)="InviteNotice = null"></mj-alert>
          }
          @if (InviteError) {
            <mj-alert Variant="error" Title="Unable to create invitation link" [Message]="InviteError" [Dismissible]="true" (Dismissed)="InviteError = null"></mj-alert>
          }
          <mj-livekit-agent-room
            #liveMeetingRoom
            class="mj-mtg-room"
            Mode="join"
            [RoomName]="LiveRoomName"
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
              <i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to Meetings
            </button>
            @if (StartError) {
              <mj-alert Variant="error" Title="The meeting could not start" [Message]="StartError" [Dismissible]="true"></mj-alert>
            }
            <mj-meeting-lobby
              [Meeting]="ActiveMeeting"
              [Provider]="ProviderToUse"
              (JoinPrefsConfirmed)="OnJoinConfirmed($event)"
              (Cancelled)="OnLobbyCancelled()"
            ></mj-meeting-lobby>
          </div>
        }
      }
      @case ('schedule') {
        <div class="mj-mtg-resource-wrapper">
          <button type="button" mjButton Variant="flat" Size="sm" class="mj-mtg-back-btn" (click)="OnScheduleCancelled()">
            <i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to Meetings
          </button>
          <mj-meeting-schedule-form
            [Provider]="ProviderToUse"
            [Meeting]="EditingMeeting || undefined"
            (MeetingSaved)="OnMeetingSaved($event)"
            (Cancelled)="OnScheduleCancelled()"
          ></mj-meeting-schedule-form>
        </div>
      }
      @case ('replay') {
        @if (ActiveMeeting; as replayMeeting) {
          <div class="mj-mtg-resource-wrapper" data-testid="meetings-resource-replay">
            <button type="button" mjButton Variant="flat" Size="sm" class="mj-mtg-back-btn" (click)="OnReplayClosed()">
              <i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Back to Meetings
            </button>
            <section class="mj-mtg-replay-surface">
              <header class="mj-mtg-replay-header">
                <h3 class="mj-mtg-replay-title">{{ replayMeeting.Title }}</h3>
                <span class="mj-mtg-replay-badge">{{ replayMeeting.Status }}</span>
              </header>
              @if (replayMeeting.Description) {
                <p class="mj-mtg-replay-desc">{{ replayMeeting.Description }}</p>
              }
              <div class="mj-mtg-replay-meta">
                @if (replayMeeting.TranscriptID) {
                  <span><i class="fa-solid fa-closed-captioning" aria-hidden="true"></i> Transcript available</span>
                }
                @if (replayMeeting.EndedAt) {
                  <span><i class="fa-solid fa-clock" aria-hidden="true"></i> Ended {{ replayMeeting.EndedAt | date: 'medium' }}</span>
                }
              </div>
            </section>
          </div>
        }
      }
      @default {
        <div class="mj-mtg-resource-wrapper">
          @if (JoinError) {
            <mj-alert Variant="error" Title="Unable to join meeting" [Message]="JoinError" [Dismissible]="true" (Dismissed)="JoinError = null"></mj-alert>
          }
          @if (EndError) {
            <mj-alert Variant="error" Title="The meeting did not end" [Message]="EndError" [Dismissible]="true"></mj-alert>
          }
          <mj-meeting-list
            [Provider]="ProviderToUse"
            (JoinMeeting)="OnJoinMeetingFromList($event)"
            (InstantMeetingStarted)="OnInstantMeetingStarted($event)"
            (ScheduleRequested)="OnScheduleRequested()"
            (EditMeetingRequested)="OnEditMeetingRequested($event)"
          ></mj-meeting-list>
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
        background: var(--mj-bg-page, #f8fafc);
      }
      .mj-mtg-resource-wrapper {
        padding: var(--mj-space-4, 16px);
      }
      .mj-mtg-live-container {
        height: 100%;
        display: flex;
        flex-direction: column;
      }
      .mj-mtg-room {
        display: block;
        height: 100%;
      }
      .mj-mtg-back-btn {
        margin-bottom: var(--mj-space-3, 12px);
      }
      .mj-mtg-back-btn:hover {
        background: color-mix(in srgb, var(--mj-brand-primary) 8%, transparent);
      }
      .mj-mtg-replay-surface {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3, 12px);
        padding: var(--mj-space-4, 16px);
        border-radius: 12px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-default);
        color: var(--mj-text-primary);
      }
      .mj-mtg-replay-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--mj-space-3, 12px);
      }
      .mj-mtg-replay-title {
        margin: 0;
        font-size: 1.125rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-mtg-replay-badge {
        padding: 0.1875rem 0.625rem;
        border-radius: 999px;
        font-size: 0.75rem;
        font-weight: 600;
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
        border: 1px solid var(--mj-status-info-border);
      }
      .mj-mtg-replay-desc {
        margin: 0;
        font-size: 0.875rem;
        color: var(--mj-text-secondary);
      }
      .mj-mtg-replay-meta {
        display: flex;
        flex-wrap: wrap;
        gap: var(--mj-space-3, 12px);
        font-size: 0.8125rem;
        color: var(--mj-text-secondary);
      }
    `,
  ],
})
export class MeetingsResource extends BaseResourceComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private activeSessionId: string | null = null;
  /** Optional Explorer subpath base URL forwarded to `<mj-livekit-agent-room>` for `/meet/:code` invite generation. */
  public ExplorerBaseUrl: string | null = null;
  public Phase: 'list' | 'schedule' | 'lobby' | 'live' | 'replay' = 'list';
  public ActiveMeeting: MeetingInfo | null = null;
  public EditingMeeting: MeetingInfo | null = null;
  public LiveRoomName: string = '';
  public StartWithMic: boolean = true;
  public StartWithCam: boolean = false;
  public PreferredMicId: string | null = null;
  public PreferredCamId: string | null = null;
  public PreferredSpeakerId: string | null = null;
  public InitialBackgroundEffect: LiveRoomBackgroundEffect | null = null;
  public StartWithNoiseFilter: boolean = true;
  /** Optional scoped guest Magic Link redemption URL generated via `Invite people`. */
  public GeneratedInviteUrl: string | null = null;
  /** Informational banner shown after copying or generating an external guest invite link. */
  public InviteNotice: string | null = null;
  /** Error banner shown when creating a guest invitation link fails. */
  public InviteError: string | null = null;
  /** Why the last join-by-code deep link failed, shown on the meetings list. */
  public JoinError: string | null = null;
  /** Why the last attempt to start the meeting on join failed, shown in the lobby. */
  public StartError: string | null = null;
  /** Why the last "End meeting for everyone" failed, shown on the list the user returns to. */
  public EndError: string | null = null;
  /** True while the host's join is starting the meeting. A second Join is ignored until it settles. */
  public Starting = false;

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

  /**
   * Whether the signed-in user is the active meeting's host or a co-host. Decides whether joining starts the meeting
   * and whether "End meeting for everyone" is offered. The server checks the same rule again on `StartMeeting` and
   * `EndMeeting`; this copy only shapes the UI.
   */
  public get IsHostOrCoHost(): boolean {
    return this.IsPrimaryHost || this.IsCoHost;
  }

  override ngOnInit(): void {
    super.ngOnInit();
    this.registerAgentClientTools();
    this.publishAgentContext();
    void this.initialize();
  }

  private publishAgentContext(): void {
    if (!this.navigationService?.SetAgentContext) {
      return;
    }
    this.navigationService.SetAgentContext(this, {
      ApplicationName: 'Meet',
      Surface: 'Meetings',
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
        Description: 'Open the Schedule Meeting form in the Meetings hub.',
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
        Description: 'Exit the current schedule/lobby phase and return to the Meetings list.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          if (this.Phase === 'schedule') {
            this.OnScheduleCancelled();
          } else if (this.Phase === 'lobby') {
            this.OnLobbyCancelled();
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
        this.JoinError = `Meeting '${normalized}' is not accessible in the Meetings hub. Open /meet/${encodeURIComponent(normalized)} to join with the code.`;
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
      // The GraphQL reply arrives outside change detection, so the lobby would stay on screen without this.
      this.cdr.markForCheck();
    }
  }

  /**
   * Starts the active meeting when the host or a co-host joins it before it is `Live`. Returns `false`, with
   * {@link StartError} set, when the start fails; the caller then stays in the lobby.
   */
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

  /**
   * Keeps a failed "End meeting for everyone" for the list: the room still disconnects the user, so without this the
   * meeting would stay Live with nothing on screen saying so. Other room errors are the room's own to show.
   */
  public OnLiveRoomError(error: LiveRoomError): void {
    if (error.Kind === 'end-meeting') {
      this.EndError = error.Message;
      this.cdr.markForCheck();
    }
  }

  /** Syncs the active call snapshot into `MeetActiveSessionService` so Explorer Floating PiP follows the call. */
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
        }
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

  /** Creates a resource-scoped Magic Link invitation URL for external guests and copies it to clipboard. */
  public async OnInvitePeopleRequested(_roomName: string): Promise<void> {
    if (!this.ActiveMeeting?.ID) {
      return;
    }
    this.InviteError = null;
    this.InviteNotice = null;
    try {
      const client = new GraphQLMeetingClient(this.ProviderToUse || GraphQLDataProvider.Instance);
      const result = await client.CreateMeetingGuestInvite({
        MeetingID: this.ActiveMeeting.ID,
      });
      if (!result.Success || !result.RedemptionUrl) {
        this.InviteError = result.ErrorMessage || 'Could not generate a meeting invitation link.';
        this.cdr.markForCheck();
        return;
      }
      this.GeneratedInviteUrl = result.RedemptionUrl;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(result.RedemptionUrl);
        } catch {
          // Clipboard permissions may block silent writes in non-focused frames
        }
      }
      this.InviteNotice = `External invitation link created: ${result.RedemptionUrl}`;
    } catch (err) {
      this.InviteError = err instanceof Error ? err.message : String(err);
    } finally {
      this.cdr.markForCheck();
    }
  }

  /** Mirrors updated room screen-share policy back onto `ActiveMeeting`. */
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
    this.LiveRoomName = '';
    this.ActiveMeeting = null;
    this.Phase = 'list';
    this.UpdateQueryParams?.({ meetingId: null, phase: null });
    this.publishAgentContext();
  }

  override ngOnDestroy(): void {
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
    return this.ActiveMeeting?.Title || 'Meetings';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-calendar-users';
  }
}
