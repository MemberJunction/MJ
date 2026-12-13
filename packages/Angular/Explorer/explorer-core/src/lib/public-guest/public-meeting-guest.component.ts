import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Input,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import type { Subscription } from 'rxjs';
import {
  GraphQLDataProvider,
  GraphQLMeetingClient,
  type GraphQLMeetingExecutor,
  type GuestMeetingPreviewInfo,
  type WaitingRoomAdmissionResult,
  type WaitingRoomLobbyMessageInfo,
} from '@memberjunction/graphql-dataprovider';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { MAGIC_LINK_TOKEN_STORAGE_KEY } from '@memberjunction/ng-auth-services';
import {
  MJLiveKitRoomComponent,
  MJWaitingRoomLobbyComponent,
  RecordingConsentModalComponent,
  RecordingPolicyService,
  WAITING_ROOM_POLL_INTERVAL_MS,
} from '@memberjunction/ng-mj-livekit-room';

/** Optional runtime configuration token resolved when running outside authenticated Explorer shell. */
export interface GuestMeetingEndpointConfig {
  GRAPHQL_URI?: string;
}

/** UI phases of the standalone external guest meeting page (`/meet/:code` and `/guest/meet`). */
export type PublicGuestMeetingPhase = 'loading' | 'error' | 'join-form' | 'waiting-room' | 'live';

const DEFAULT_HTTP_PORT = 4000; // Default local MJAPI GraphQL port fallback
const DEFAULT_LOCAL_GRAPHQL_ORIGIN = `http://localhost:${DEFAULT_HTTP_PORT}`;

/**
 * Standalone external guest meeting route component mounted at `/meet/:code` and `/guest/meet`.
 *
 * Security lifecycle (REQ-7.2, REQ-7.3):
 * 1. Fetches safe public metadata (`ResolveGuestMeetingPreview`) using JoinCode or scoped Magic Link token.
 * 2. Prompts for guest display name (and Passcode when `RequiresPasscode` is true) -> `StartGuestMeetingSession`.
 * 3. When `WaitingRoomEnabled` is true (or `Status !== 'Live'`), mounts `<mj-waiting-room-lobby Mode="guest">`
 *    with **zero** LiveKit JWT or `<mj-livekit-agent-room>` in the DOM until Host admission returns `LiveKitToken`.
 * 4. On admission (or direct entry), enforces blocking recording consent via {@link RecordingPolicyService}
 *    and mounts `<mj-livekit-agent-room Mode="join">` with the pre-minted guest JWT.
 */
@Component({
  selector: 'mj-public-meeting-guest',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    MJButtonDirective,
    MJWaitingRoomLobbyComponent,
    MJLiveKitRoomComponent,
    RecordingConsentModalComponent,
  ],
  template: `
    <div class="mj-guest-meet" data-testid="public-meeting-guest-page">
      <header class="mj-guest-meet__header">
        <div class="mj-guest-meet__brand">
          <span class="mj-guest-meet__badge">
            <i class="fa-solid fa-video" aria-hidden="true"></i>
            External Guest Meeting
          </span>
          <h1 class="mj-guest-meet__title">{{ Preview?.Title || 'Join Meeting' }}</h1>
        </div>
        <div class="mj-guest-meet__header-actions">
          <a class="mj-guest-meet__signin" href="/" (click)="ClearGuestSessionToken()">
            <i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i>
            Sign In
          </a>
        </div>
      </header>

      <main class="mj-guest-meet__main">
        @switch (Phase) {
          @case ('loading') {
            <section class="mj-guest-meet__card" role="status" aria-live="polite" data-testid="guest-meet-loading">
              <i class="fa-solid fa-spinner fa-spin mj-guest-meet__spinner" aria-hidden="true"></i>
              <p class="mj-guest-meet__subtitle">Checking meeting availability...</p>
            </section>
          }

          @case ('error') {
            <section class="mj-guest-meet__card mj-guest-meet__card--error" role="alert" data-testid="guest-meet-error">
              <i class="fa-solid fa-triangle-exclamation mj-guest-meet__error-icon" aria-hidden="true"></i>
              <h2 class="mj-guest-meet__card-title">{{ ErrorTitle }}</h2>
              <p class="mj-guest-meet__subtitle">{{ ErrorMessage }}</p>
              <div class="mj-guest-meet__actions">
                <button mjButton type="button" Variant="primary" Size="sm" data-testid="guest-meet-retry" (click)="LoadPreview()">
                  Retry
                </button>
              </div>
            </section>
          }

          @case ('join-form') {
            <section class="mj-guest-meet__card" data-testid="guest-join-form">
              <div class="mj-guest-meet__policies">
                @if (Preview?.WaitingRoomEnabled) {
                  <span class="mj-guest-meet__chip" data-testid="guest-waiting-room-badge">
                    <i class="fa-solid fa-user-clock" aria-hidden="true"></i>
                    Waiting Room Enabled
                  </span>
                }
                @if (Preview?.RequiresPasscode) {
                  <span class="mj-guest-meet__chip" data-testid="guest-passcode-badge">
                    <i class="fa-solid fa-key" aria-hidden="true"></i>
                    Passcode Required
                  </span>
                }
              </div>

              @if (FormError) {
                <div class="mj-guest-meet__inline-error" role="alert" data-testid="guest-form-error">
                  {{ FormError }}
                </div>
              }

              <label class="mj-guest-meet__field">
                <span class="mj-guest-meet__label">Your Name</span>
                <input
                  type="text"
                  class="mj-input"
                  data-testid="guest-name-input"
                  placeholder="Enter your display name"
                  [(ngModel)]="DisplayName"
                />
              </label>

              <label class="mj-guest-meet__field">
                <span class="mj-guest-meet__label">Email (optional)</span>
                <input
                  type="email"
                  class="mj-input"
                  data-testid="guest-email-input"
                  placeholder="name@company.com"
                  [(ngModel)]="GuestEmail"
                />
              </label>

              @if (Preview?.RequiresPasscode) {
                <label class="mj-guest-meet__field">
                  <span class="mj-guest-meet__label">Meeting Passcode</span>
                  <input
                    type="password"
                    class="mj-input"
                    data-testid="guest-passcode-input"
                    placeholder="Enter meeting passcode"
                    [(ngModel)]="Passcode"
                  />
                </label>
              }

              <div class="mj-guest-meet__actions">
                <button
                  mjButton
                  type="button"
                  Variant="primary"
                  data-testid="guest-join-submit"
                  [disabled]="Submitting || !DisplayName.trim()"
                  (click)="SubmitGuestJoin()">
                  {{ Submitting ? 'Joining...' : Preview?.WaitingRoomEnabled ? 'Enter Waiting Room' : 'Join Meeting' }}
                </button>
              </div>
            </section>
          }

          @case ('waiting-room') {
            <div class="mj-guest-meet__lobby-wrap">
              <mj-waiting-room-lobby
                Mode="guest"
                [MeetingTitle]="Preview?.Title || ''"
                [EntryID]="WaitingRoomEntryID"
                [SessionNonce]="WaitingRoomSessionNonce"
                [Status]="WaitingRoomStatus"
                [DecisionNote]="WaitingRoomDecisionNote"
                [LobbyMessages]="WaitingRoomLobbyMessages"
                [PollIntervalMs]="PollIntervalMs"
                [PollStatusHandler]="PollAdmissionBound"
                [SendLobbyMessageHandler]="SendLobbyMessageBound"
                (Admitted)="OnWaitingRoomAdmitted($event)"
                (Denied)="OnWaitingRoomDenied($event)"
                (LeaveRequested)="ResetToJoinForm()"
              ></mj-waiting-room-lobby>
            </div>
          }

          @case ('live') {
            <div class="mj-guest-meet__room-wrap" data-testid="guest-live-room">
              <mj-livekit-agent-room
                Mode="join"
                [Provider]="EffectiveProvider"
                [RoomName]="LiveRoomName"
                [Title]="Preview?.Title || 'Meeting'"
                [DisplayName]="DisplayName"
                [JoinCode]="JoinCode"
                [RecordingPolicy]="Preview?.RecordingPolicy || 'Allowed'"
                [PreMintedServerUrl]="LiveKitServerUrl"
                [PreMintedToken]="LiveKitToken"
                [EnableInvite]="false"
                [EnableEndForAll]="false"
                [IsHost]="false"
                (Disconnected)="OnRoomDisconnected()"
              ></mj-livekit-agent-room>
            </div>
          }
        }
      </main>

      <mj-recording-consent-modal
        [Visible]="PendingDirectConsentVisible"
        [MeetingTitle]="Preview?.Title || 'Meeting'"
        [RecordingPolicy]="Preview?.RecordingPolicy || 'Allowed'"
        [ChimePlayed]="PendingConsentChimePlayed"
        (Accepted)="OnDirectConsentAccepted()"
        (Declined)="OnDirectConsentDeclined()"
      ></mj-recording-consent-modal>
    </div>
  `,
  styles: [
    `
      .mj-guest-meet {
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        background: var(--mj-bg-page);
        color: var(--mj-text-primary);
      }
      .mj-guest-meet__header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--mj-space-3, 12px) var(--mj-space-5, 20px);
        border-bottom: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
      }
      .mj-guest-meet__brand {
        display: flex;
        align-items: center;
        gap: var(--mj-space-3, 12px);
      }
      .mj-guest-meet__badge {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        padding: var(--mj-space-1, 4px) var(--mj-space-3, 12px);
        border-radius: 999px;
        font-size: 0.75rem;
        font-weight: 600;
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
        border: 1px solid var(--mj-status-info-border);
      }
      .mj-guest-meet__title {
        margin: 0;
        font-size: 1.0625rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-guest-meet__signin {
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        font-size: 0.875rem;
        color: var(--mj-text-link);
        text-decoration: none;
      }
      .mj-guest-meet__main {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--mj-space-5, 20px);
      }
      .mj-guest-meet__card,
      .mj-guest-meet__lobby-wrap {
        width: min(30rem, 100%);
      }
      .mj-guest-meet__card {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3, 12px);
        padding: var(--mj-space-6, 24px);
        border-radius: var(--mj-radius-lg, 12px);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
      }
      .mj-guest-meet__card--error {
        border-color: var(--mj-status-error-border);
      }
      .mj-guest-meet__spinner {
        font-size: 1.5rem;
        color: var(--mj-brand-primary);
      }
      .mj-guest-meet__error-icon {
        font-size: 1.5rem;
        color: var(--mj-status-error);
      }
      .mj-guest-meet__card-title {
        margin: 0;
        font-size: 1.125rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-guest-meet__subtitle {
        margin: 0;
        font-size: 0.875rem;
        color: var(--mj-text-secondary);
      }
      .mj-guest-meet__policies {
        display: flex;
        flex-wrap: wrap;
        gap: var(--mj-space-2, 8px);
      }
      .mj-guest-meet__chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border-radius: 999px;
        font-size: 0.75rem;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        color: var(--mj-text-secondary);
      }
      .mj-guest-meet__inline-error {
        padding: var(--mj-space-2, 8px) var(--mj-space-3, 12px);
        border-radius: var(--mj-radius-sm, 6px);
        background: var(--mj-status-error-bg);
        color: var(--mj-status-error-text);
        border: 1px solid var(--mj-status-error-border);
        font-size: 0.875rem;
      }
      .mj-guest-meet__field {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-1, 4px);
      }
      .mj-guest-meet__label {
        font-size: 0.8125rem;
        font-weight: 500;
        color: var(--mj-text-secondary);
      }
      .mj-guest-meet__actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--mj-space-2, 8px);
        margin-top: var(--mj-space-2, 8px);
      }
      .mj-guest-meet__room-wrap {
        width: 100%;
        height: calc(100vh - 5rem);
      }
    `,
  ],
})
export class PublicMeetingGuestComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute, { optional: true });
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly recordingPolicyService = inject(RecordingPolicyService);

  /** Explicit GraphQL provider override (forwarded to `<mj-livekit-agent-room>`). */
  @Input() public Provider?: GraphQLDataProvider;
  /** Optional minimal GraphQL executor override (used for standalone unauthenticated fetches or DOM tests). */
  @Input() public MeetingExecutor?: GraphQLMeetingExecutor;
  /** Optional explicit JoinCode input (overriding route param). */
  @Input() public JoinCode: string | null = null;
  /** Optional explicit GraphQL endpoint URI for standalone unauthenticated fetches. */
  @Input() public GraphQLEndpointUrl?: string;
  /** Waiting-room polling interval in milliseconds. */
  @Input() public PollIntervalMs = WAITING_ROOM_POLL_INTERVAL_MS;

  public Phase: PublicGuestMeetingPhase = 'loading';
  public Preview: GuestMeetingPreviewInfo | null = null;
  public ErrorTitle = 'Unable to Join Meeting';
  public ErrorMessage = '';
  public FormError = '';
  public DisplayName = '';
  public GuestEmail = '';
  public Passcode = '';
  public Submitting = false;

  public WaitingRoomEntryID = '';
  public WaitingRoomSessionNonce = '';
  public WaitingRoomStatus = 'Waiting';
  public WaitingRoomDecisionNote: string | null = null;
  public WaitingRoomLobbyMessages: WaitingRoomLobbyMessageInfo[] = [];

  public LiveRoomName: string | null = null;
  public LiveKitServerUrl: string | null = null;
  public LiveKitToken: string | null = null;

  public PendingDirectConsentVisible = false;
  public PendingConsentChimePlayed = false;
  private deferredAdmittedPayload: WaitingRoomAdmissionResult | null = null;

  private guestSessionToken: string | null = null;
  private activeMeetingID: string | null = null;
  private readonly subs: Subscription[] = [];

  /** Resolved {@link GraphQLDataProvider} forwarded to `<mj-livekit-agent-room>` when available. */
  public get EffectiveProvider(): GraphQLDataProvider | null {
    if (this.Provider) {
      return this.Provider;
    }
    const inst = GraphQLDataProvider.Instance;
    if (inst?.ConfigData?.URL?.trim()) {
      return inst;
    }
    return null;
  }

  /** Resolved {@link GraphQLMeetingExecutor} used for guest GraphQL operations (provider or standalone fetch). */
  public get EffectiveMeetingExecutor(): GraphQLMeetingExecutor {
    return this.MeetingExecutor ?? this.EffectiveProvider ?? this.buildStandaloneFetchAdapter();
  }

  public readonly PollAdmissionBound = async (
    entryID: string,
    sessionNonce: string,
  ): Promise<WaitingRoomAdmissionResult> => {
    const client = new GraphQLMeetingClient(this.EffectiveMeetingExecutor);
    return client.PollGuestAdmissionStatus({ EntryID: entryID, SessionNonce: sessionNonce });
  };

  public readonly SendLobbyMessageBound = async (
    body: string,
  ): Promise<WaitingRoomLobbyMessageInfo[] | null> => {
    const client = new GraphQLMeetingClient(this.EffectiveMeetingExecutor);
    const res = await client.PostWaitingRoomLobbyMessage({
      EntryID: this.WaitingRoomEntryID,
      SessionNonce: this.WaitingRoomSessionNonce,
      Body: body,
    });
    return res.Success ? (res.LobbyMessages ?? []) : null;
  };

  public ngOnInit(): void {
    this.guestSessionToken = this.readTokenFromFragmentOrStorage();
    if (this.route?.paramMap) {
      this.subs.push(
        this.route.paramMap.subscribe((params) => {
          const code = params.get('code')?.trim();
          if (code) {
            this.JoinCode = code;
            void this.LoadPreview();
          }
        }),
      );
    }
    if (this.route?.queryParamMap) {
      this.subs.push(
        this.route.queryParamMap.subscribe((qparams) => {
          const mlError = qparams.get('mlError')?.trim();
          if (mlError) {
            this.Phase = 'error';
            this.ErrorTitle = 'Invitation Link Error';
            this.ErrorMessage = `The meeting invitation link could not be redeemed (${mlError}).`;
            this.cdr.markForCheck();
            return;
          }
          const codeQ = qparams.get('code')?.trim();
          const mtgQ = qparams.get('meetingId')?.trim();
          if (codeQ && !this.JoinCode) {
            this.JoinCode = codeQ;
          }
          if (mtgQ) {
            this.activeMeetingID = mtgQ;
          }
          if (this.JoinCode || this.activeMeetingID) {
            void this.LoadPreview();
          }
        }),
      );
    } else {
      void this.LoadPreview();
    }
  }

  public ngOnDestroy(): void {
    for (const s of this.subs) {
      s.unsubscribe();
    }
    this.subs.length = 0;
  }

  public ClearGuestSessionToken(): void {
    this.guestSessionToken = null;
    try {
      if (typeof window !== 'undefined') {
        window.sessionStorage?.removeItem(MAGIC_LINK_TOKEN_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }

  /** Loads public guest-safe meeting preview without exposing sensitive room fields. */
  public async LoadPreview(): Promise<void> {
    this.Phase = 'loading';
    this.FormError = '';
    this.cdr.markForCheck();

    try {
      const client = new GraphQLMeetingClient(this.EffectiveMeetingExecutor);
      const preview = await client.ResolveGuestMeetingPreview({
        joinCode: this.JoinCode ?? undefined,
        meetingID: this.activeMeetingID ?? undefined,
      });
      if (!preview.Success) {
        this.Phase = 'error';
        this.ErrorTitle = 'Unable to Join Meeting';
        this.ErrorMessage = preview.ErrorMessage || 'Meeting not found or unavailable.';
        this.cdr.markForCheck();
        return;
      }
      this.Preview = preview;
      if (preview.JoinCode) {
        this.JoinCode = preview.JoinCode;
      }
      if (preview.MeetingID) {
        this.activeMeetingID = preview.MeetingID;
      }
      this.Phase = 'join-form';
      this.cdr.markForCheck();
    } catch (err) {
      this.Phase = 'error';
      this.ErrorTitle = 'Unable to Load Meeting';
      this.ErrorMessage = err instanceof Error ? err.message : String(err);
      this.cdr.markForCheck();
    }
  }

  /** Authenticates passcode (if required), opens scoped guest session, and enters Waiting Room or room. */
  public async SubmitGuestJoin(): Promise<void> {
    const code = this.JoinCode?.trim();
    const displayName = this.DisplayName.trim();
    if (!code || !displayName || this.Submitting) {
      return;
    }

    this.Submitting = true;
    this.FormError = '';
    this.cdr.markForCheck();

    try {
      const client = new GraphQLMeetingClient(this.EffectiveMeetingExecutor);
      const session = await client.StartGuestMeetingSession({
        JoinCode: code,
        DisplayName: displayName,
        GuestEmail: this.GuestEmail.trim() || undefined,
        Passcode: this.Passcode.trim() || undefined,
      });

      if (!session.Success) {
        this.FormError = session.RetryAfterSeconds
          ? `${session.ErrorMessage ?? 'Too many attempts.'} Retry in ${session.RetryAfterSeconds}s.`
          : session.ErrorMessage || 'Unable to join meeting.';
        return;
      }

      if (session.SessionToken) {
        this.guestSessionToken = session.SessionToken;
        try {
          if (typeof window !== 'undefined') {
            window.sessionStorage?.setItem(MAGIC_LINK_TOKEN_STORAGE_KEY, session.SessionToken);
          }
        } catch {
          // Ignore sessionStorage restrictions
        }
      }

      const meetingID = session.MeetingID || this.Preview?.MeetingID || this.activeMeetingID || '';
      this.activeMeetingID = meetingID;

      // Wait in Waiting Room (strictly zero LiveKitToken) when required
      if (session.RequiresWaitingRoom || !session.LiveKitToken || !session.RoomName) {
        const reqRes = await client.RequestWaitingRoomAdmission({
          MeetingID: meetingID,
          DisplayName: displayName,
          GuestEmail: this.GuestEmail.trim() || undefined,
        });
        if (!reqRes.Success || !reqRes.EntryID || !reqRes.SessionNonce) {
          this.FormError = reqRes.ErrorMessage || 'Could not enter waiting room.';
          return;
        }
        this.WaitingRoomEntryID = reqRes.EntryID;
        this.WaitingRoomSessionNonce = reqRes.SessionNonce;
        this.WaitingRoomStatus = reqRes.Status || 'Waiting';
        this.WaitingRoomLobbyMessages = reqRes.LobbyMessages ?? [];
        this.WaitingRoomDecisionNote = reqRes.DecisionNote ?? null;
        this.LiveKitToken = null;
        this.LiveRoomName = null;
        this.Phase = 'waiting-room';
        return;
      }

      // Direct join (Open/Passcode with WaitingRoomEnabled = false)
      await this.enterRoomWithConsentCheck({
        Success: true,
        LiveKitUrl: session.LiveKitUrl,
        RoomName: session.RoomName,
        LiveKitToken: session.LiveKitToken,
        ParticipantIdentity: session.ParticipantIdentity,
      });
    } finally {
      this.Submitting = false;
      this.cdr.markForCheck();
    }
  }

  /** Transitions from Pre-JWT Waiting Room into the room ONLY after admission emits a scoped LiveKit JWT. */
  public async OnWaitingRoomAdmitted(result: WaitingRoomAdmissionResult): Promise<void> {
    await this.enterRoomWithConsentCheck(result);
  }

  public OnWaitingRoomDenied(reason: string): void {
    this.WaitingRoomStatus = 'Denied';
    this.WaitingRoomDecisionNote = reason;
    this.cdr.markForCheck();
  }

  public ResetToJoinForm(): void {
    this.Phase = 'join-form';
    this.WaitingRoomEntryID = '';
    this.WaitingRoomSessionNonce = '';
    this.LiveKitToken = null;
    this.LiveRoomName = null;
    this.cdr.markForCheck();
  }

  public OnRoomDisconnected(): void {
    this.ResetToJoinForm();
  }

  public OnDirectConsentAccepted(): void {
    const payload = this.deferredAdmittedPayload;
    this.deferredAdmittedPayload = null;
    this.PendingDirectConsentVisible = false;
    if (payload?.RoomName && payload.LiveKitToken) {
      this.recordingPolicyService.AcceptConsent(
        payload.RoomName,
        payload.ParticipantIdentity || this.DisplayName || 'guest',
      );
      this.mountLiveRoom(payload);
    }
    this.cdr.markForCheck();
  }

  public OnDirectConsentDeclined(): void {
    const payload = this.deferredAdmittedPayload;
    this.deferredAdmittedPayload = null;
    this.PendingDirectConsentVisible = false;
    if (payload?.RoomName) {
      this.recordingPolicyService.DeclineConsent(
        payload.RoomName,
        payload.ParticipantIdentity || this.DisplayName || 'guest',
      );
    }
    this.ResetToJoinForm();
  }

  private async enterRoomWithConsentCheck(result: WaitingRoomAdmissionResult): Promise<void> {
    if (!result.RoomName || !result.LiveKitToken) {
      return;
    }
    const policy = this.Preview?.RecordingPolicy || result.RecordingPolicy || 'Allowed';
    const identity = result.ParticipantIdentity || this.DisplayName || 'guest';
    if (this.recordingPolicyService.RequiresBlockingConsent(policy, false, result.RoomName, identity)) {
      this.deferredAdmittedPayload = result;
      this.PendingConsentChimePlayed = await this.recordingPolicyService.PlayConsentChime();
      this.PendingDirectConsentVisible = true;
      this.cdr.markForCheck();
      return;
    }
    this.mountLiveRoom(result);
  }

  private mountLiveRoom(result: WaitingRoomAdmissionResult): void {
    this.LiveRoomName = result.RoomName ?? null;
    this.LiveKitServerUrl = result.LiveKitUrl ?? null;
    this.LiveKitToken = result.LiveKitToken ?? null;
    this.Phase = 'live';
    this.cdr.markForCheck();
  }

  private readTokenFromFragmentOrStorage(): string | null {
    if (typeof window === 'undefined') {
      return null;
    }
    try {
      const hash = window.location?.hash ?? '';
      const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
      const fromHash = new URLSearchParams(fragment).get('token');
      if (fromHash) {
        window.sessionStorage?.setItem(MAGIC_LINK_TOKEN_STORAGE_KEY, fromHash);
        return fromHash;
      }
      return window.sessionStorage?.getItem(MAGIC_LINK_TOKEN_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  }

  private resolveGraphqlEndpoint(): string {
    if (this.GraphQLEndpointUrl?.trim()) {
      return this.GraphQLEndpointUrl.trim();
    }
    if (GraphQLDataProvider.Instance?.ConfigData?.URL?.trim()) {
      return GraphQLDataProvider.Instance.ConfigData.URL.trim();
    }
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.port === '4201' || window.location.port === '4200'
        ? `${DEFAULT_LOCAL_GRAPHQL_ORIGIN}/`
        : `${window.location.origin}/graphql`;
    }
    return `${DEFAULT_LOCAL_GRAPHQL_ORIGIN}/`;
  }

  private buildStandaloneFetchAdapter(): GraphQLMeetingExecutor {
    const getEndpoint = () => this.resolveGraphqlEndpoint();
    const getToken = () => this.guestSessionToken;
    return {
      ExecuteGQL: async (query: string, variables?: Record<string, unknown>): Promise<Record<string, unknown>> => {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const token = getToken();
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }
        const resp = await fetch(getEndpoint(), {
          method: 'POST',
          headers,
          body: JSON.stringify({ query, variables: variables ?? {} }),
        });
        const json = (await resp.json()) as { data?: Record<string, unknown>; errors?: { message: string }[] };
        if (json.errors && json.errors.length > 0) {
          throw new Error(json.errors.map((e) => e.message).join('; '));
        }
        return json.data ?? {};
      },
    };
  }
}
