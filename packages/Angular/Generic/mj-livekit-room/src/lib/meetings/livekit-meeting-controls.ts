import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import type { Subscription } from 'rxjs';
import type { DisplayCaptureContentHint } from '@memberjunction/ai-realtime-client/media';
import {
  CanParticipantShareScreen,
  IsHandRaisedTopic,
  IsRoomStateTopic,
  LIVEKIT_CANONICAL_TOPICS,
  ParseRoomStateMessage,
  type ILiveKitRoomController,
  type LiveKitDataMessage,
  type LiveKitParticipantView,
  type LiveKitRoomState,
  type LiveKitSharePolicy,
} from '@memberjunction/livekit-room-core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/** Emitted when a participant's raised-hand state updates via local toggle or `mj.handRaised` data message. */
export interface LiveKitHandRaiseChangeEvent {
  /** Participant identity whose hand state changed. */
  ParticipantId: string;
  /** Whether their hand is currently raised. */
  Raised: boolean;
}

/** Callback that actuates server-side track mute (`RoomServiceClient.mutePublishedTrack`). */
export type LiveKitServerMuteHandler = (participantIdentity: string) => Promise<void>;

/**
 * Facilitator and participant meeting controls bound to an {@link ILiveKitRoomController}:
 * - Publishes and ingests canonical `mj.handRaised` hand-raise signals over LiveKit data packets.
 * - Actuates host audio mute exclusively through an explicit server-side {@link MuteParticipantHandler}
 *   (backed by `RoomServiceClient.mutePublishedTrack`), never a client no-op data message.
 */
@Component({
  selector: 'mj-livekit-meeting-controls',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, MJButtonDirective],
  template: `
    <div class="mj-lk-controls" role="region" aria-label="Meeting controls">
      <div class="mj-lk-controls__actions">
        <button
          mjButton
          type="button"
          class="mj-lk-controls__hand-btn"
          [class.mj-lk-controls__hand-btn--raised]="LocalHandRaised"
          [disabled]="!CanToggleHand"
          [attr.aria-pressed]="LocalHandRaised"
          data-testid="toggle-hand-raise"
          (click)="ToggleLocalHandRaise()">
          <i class="fa-solid fa-hand" aria-hidden="true"></i>
          <span>{{ LocalHandRaised ? 'Lower hand' : 'Raise hand' }}</span>
        </button>

        <button
          mjButton
          type="button"
          [Variant]="LocalIsScreenSharing ? 'primary' : 'outline'"
          Size="sm"
          [disabled]="!CanShareScreen || !Controller"
          [attr.aria-pressed]="LocalIsScreenSharing"
          data-testid="meeting-share-screen-btn"
          (click)="OnShareButtonClick()">
          <i class="fa-solid fa-display" aria-hidden="true"></i>
          <span>{{ LocalIsScreenSharing ? 'Stop sharing' : 'Share screen' }}</span>
        </button>

        <label class="mj-lk-controls__option">
          <input
            type="checkbox"
            data-testid="share-audio-toggle"
            [checked]="IncludeShareAudio"
            (change)="OnIncludeShareAudioChange($event)"
          />
          <span>Share audio</span>
        </label>

        <select
          class="mj-lk-controls__select"
          aria-label="Screen share content hint"
          data-testid="share-content-hint-select"
          [value]="ShareContentHint"
          (change)="OnContentHintChange($event)"
        >
          <option value="detail">Text / Slides (detail)</option>
          <option value="motion">Video (motion)</option>
        </select>

        @if (IsHost) {
          <select
            class="mj-lk-controls__select"
            aria-label="Screen share policy"
            data-testid="host-share-policy-select"
            [value]="SharePolicy"
            (change)="OnHostSharePolicyChange($event)"
          >
            <option value="Everyone">Everyone can share</option>
            <option value="HostOnly">Host only can share</option>
          </select>

          <button
            mjButton
            type="button"
            Size="sm"
            [Variant]="AllowAnnotations ? 'outline' : 'warning'"
            data-testid="host-allow-annotations-toggle"
            [attr.aria-pressed]="!AllowAnnotations"
            (click)="ToggleAllowAnnotations()"
          >
            <i class="fa-solid" [class.fa-lock-open]="AllowAnnotations" [class.fa-lock]="!AllowAnnotations" aria-hidden="true"></i>
            <span>{{ AllowAnnotations ? 'Annotations open' : 'Annotations locked' }}</span>
          </button>
        }
      </div>

      @if (!CanShareScreen) {
        <p class="mj-lk-controls__policy-notice" role="status" data-testid="share-policy-notice">
          <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
          <span>Screen sharing is restricted to the meeting host.</span>
        </p>
      }

      @if (TakeoverPromptVisible) {
        <div class="mj-lk-controls__takeover" role="dialog" aria-modal="true" aria-label="Replace active screen share" data-testid="share-takeover-dialog">
          <p class="mj-lk-controls__takeover-text">
            <strong>{{ TakeoverSharerName }}</strong> is currently sharing their screen. Do you want to take over screen sharing?
          </p>
          <div class="mj-lk-controls__takeover-actions">
            <button mjButton type="button" Variant="primary" Size="sm" data-testid="share-takeover-confirm" (click)="ConfirmScreenShareTakeover()">
              Take over screen share
            </button>
            <button mjButton type="button" Variant="outline" Size="sm" data-testid="share-takeover-cancel" (click)="CancelScreenShareTakeover()">
              Cancel
            </button>
          </div>
        </div>
      }

      @if (ErrorMessage) {
        <p class="mj-lk-controls__error" role="alert" data-testid="controls-error">{{ ErrorMessage }}</p>
      }

      @if (RemoteParticipants.length > 0) {
        <ul class="mj-lk-controls__roster" aria-label="Participant controls">
          @for (participant of RemoteParticipants; track participant.Identity) {
            <li class="mj-lk-controls__participant" [attr.data-participant]="participant.Identity">
              <span class="mj-lk-controls__name">
                {{ participant.DisplayName }}
                @if (IsParticipantHandRaised(participant.Identity)) {
                  <span class="mj-lk-controls__hand-badge" title="Hand raised" aria-label="Hand raised">
                    <i class="fa-solid fa-hand" aria-hidden="true"></i>
                    <span>Raised</span>
                  </span>
                }
              </span>
              @if (IsHost && participant.HasAudio) {
                <button
                  mjButton
                  type="button"
                  size="sm"
                  variant="outline"
                  [disabled]="MutingIdentity === participant.Identity"
                  [attr.data-testid]="'mute-participant-' + participant.Identity"
                  (click)="MuteParticipant(participant.Identity)">
                  <i class="fa-solid fa-microphone-slash" aria-hidden="true"></i>
                  <span>{{ MutingIdentity === participant.Identity ? 'Muting...' : 'Mute' }}</span>
                </button>
              }
            </li>
          }
        </ul>
      }
    </div>
  `,
  styles: [
    `
      .mj-lk-controls {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        border: 1px solid var(--mj-border-default);
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-primary);
      }
      .mj-lk-controls__actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .mj-lk-controls__option {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 0.82rem;
        color: var(--mj-text-secondary);
        cursor: pointer;
      }
      .mj-lk-controls__select {
        padding: 4px 8px;
        border: 1px solid var(--mj-border-default);
        border-radius: 6px;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: 0.82rem;
      }
      .mj-lk-controls__policy-notice {
        margin: 0;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 10px;
        border-radius: 6px;
        background: var(--mj-status-warning-bg);
        color: var(--mj-status-warning-text);
        border: 1px solid var(--mj-status-warning-border);
        font-size: 0.82rem;
      }
      .mj-lk-controls__takeover {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px;
        border-radius: 8px;
        background: var(--mj-bg-surface-elevated);
        border: 1px solid var(--mj-border-strong);
        box-shadow: var(--mj-shadow-md);
      }
      .mj-lk-controls__takeover-text {
        margin: 0;
        font-size: 0.85rem;
        color: var(--mj-text-primary);
      }
      .mj-lk-controls__takeover-actions {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .mj-lk-controls__hand-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .mj-lk-controls__hand-btn--raised {
        border-color: var(--mj-status-warning-border);
        background: var(--mj-status-warning-bg);
        color: var(--mj-status-warning-text);
      }
      .mj-lk-controls__error {
        margin: 0;
        padding: 6px 10px;
        border-radius: 6px;
        background: var(--mj-status-error-bg);
        color: var(--mj-status-error-text);
        border: 1px solid var(--mj-status-error-border);
        font-size: 0.85rem;
      }
      .mj-lk-controls__roster {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-lk-controls__participant {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--mj-bg-surface);
        border: 1px solid var(--mj-border-subtle);
      }
      .mj-lk-controls__name {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 0.9rem;
      }
      .mj-lk-controls__hand-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 6px;
        border-radius: 999px;
        background: var(--mj-status-warning-bg);
        color: var(--mj-status-warning-text);
        border: 1px solid var(--mj-status-warning-border);
        font-size: 0.75rem;
        font-weight: 600;
      }
    `,
  ],
})
export class LiveKitMeetingControlsComponent implements OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  private _controller: ILiveKitRoomController | null = null;

  /** Active room controller driving state & `mj.handRaised` data packets. */
  @Input()
  public set Controller(value: ILiveKitRoomController | null) {
    if (value !== this._controller) {
      this._controller = value;
      this.teardownControllerSubscriptions();
      this.bindController(value);
    }
  }
  public get Controller(): ILiveKitRoomController | null {
    return this._controller;
  }
  /** Whether the local participant acts as host and may trigger server-side mute. */
  @Input() public IsHost = false;
  /** Server-backed mute actuator (`RoomServiceClient.mutePublishedTrack`). */
  @Input() public MuteParticipantHandler?: LiveKitServerMuteHandler;

  /** Fires whenever local or remote participant hand-raise state changes. */
  @Output() public HandRaiseChanged = new EventEmitter<LiveKitHandRaiseChangeEvent>();
  /** Fires after a successful server mute request completes. */
  @Output() public MuteParticipantRequested = new EventEmitter<string>();
  /** Fires when a control action fails (e.g. missing server mute handler). */
  @Output() public ErrorOccurred = new EventEmitter<string>();
  /** Fires when the host changes the room's screen-share policy (`Everyone` | `HostOnly`). */
  @Output() public SharePolicyChanged = new EventEmitter<LiveKitSharePolicy>();
  /** Fires when the host toggles annotation permissions (`AllowAnnotations`). */
  @Output() public AllowAnnotationsChanged = new EventEmitter<boolean>();

  public RemoteParticipants: LiveKitParticipantView[] = [];
  public LocalIdentity: string | null = null;
  public LocalDisplayName = 'Participant';
  public LocalRole: LiveKitParticipantView['Role'] = 'participant';
  public LocalIsScreenSharing = false;
  public LocalHandRaised = false;
  public SharePolicy: LiveKitSharePolicy = 'Everyone';
  public AllowAnnotations = true;
  public IncludeShareAudio = false;
  public ShareContentHint: DisplayCaptureContentHint = 'detail';
  public TakeoverPromptVisible = false;
  public TakeoverSharerName = 'Another participant';
  public MutingIdentity: string | null = null;
  public ErrorMessage: string | null = null;

  private readonly raisedHands = new Set<string>();
  private stateSub: Subscription | null = null;
  private unsubData: (() => void) | null = null;

  /** Whether a bound controller and local participant identity are active so hand-raise can be toggled. */
  public get CanToggleHand(): boolean {
    return this.Controller !== null && this.LocalIdentity !== null;
  }

  /** Whether the local participant is permitted to share their screen under {@link SharePolicy}. */
  public get CanShareScreen(): boolean {
    return CanParticipantShareScreen(this.SharePolicy, this.IsHost || this.LocalRole === 'host');
  }

  /** Remote participant actively sharing their screen, if any. */
  public get ActiveRemoteSharer(): LiveKitParticipantView | null {
    return this.RemoteParticipants.find((p) => p.IsScreenSharing) ?? null;
  }

  /** Releases active controller event and state subscriptions on component destroy. */
  public ngOnDestroy(): void {
    this.teardownControllerSubscriptions();
  }

  /** Returns `true` when `identity` currently has a raised hand recorded from `mj.handRaised`. */
  public IsParticipantHandRaised(identity: string): boolean {
    return this.raisedHands.has(identity.trim().toLowerCase());
  }

  /** Publishes canonical `mj.handRaised` JSON packet toggling the local participant's raised hand. */
  public async ToggleLocalHandRaise(): Promise<void> {
    if (!this.Controller || !this.LocalIdentity) {
      return;
    }
    const nextRaised = !this.LocalHandRaised;
    const payload = JSON.stringify({
      participantId: this.LocalIdentity,
      displayName: this.LocalDisplayName,
      raised: nextRaised,
    });
    const sent = await this.Controller.SendData(payload, LIVEKIT_CANONICAL_TOPICS.HandRaised);
    if (!sent) {
      this.reportError('Failed to broadcast hand-raise state.');
      return;
    }
    this.ErrorMessage = null;
    this.IngestHandRaise(this.LocalIdentity, nextRaised);
  }

  /** Updates whether tab/system audio should be captured alongside screen sharing. */
  public OnIncludeShareAudioChange(event: Event): void {
    this.IncludeShareAudio = (event.target as HTMLInputElement).checked;
    this.cdr.markForCheck();
  }

  /** Updates the WebRTC video `contentHint` (`detail` vs `motion`) applied on screen share start. */
  public OnContentHintChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.ShareContentHint = value === 'motion' ? 'motion' : 'detail';
    this.cdr.markForCheck();
  }

  /** Host action updating `mj.roomState.sharePolicy` (`Everyone` | `HostOnly`). */
  public async OnHostSharePolicyChange(event: Event): Promise<void> {
    if (!this.IsHost || !this.Controller) {
      return;
    }
    const raw = (event.target as HTMLSelectElement).value;
    const policy: LiveKitSharePolicy = raw === 'HostOnly' ? 'HostOnly' : 'Everyone';
    this.SharePolicy = policy;
    await this.Controller.SetSharePolicy?.(policy);
    this.SharePolicyChanged.emit(policy);
    this.cdr.markForCheck();
  }

  /** Host action toggling `AllowAnnotations` over `mj.roomState` / `mj.annotate`. */
  public async ToggleAllowAnnotations(): Promise<void> {
    if (!this.IsHost || !this.Controller) {
      return;
    }
    const next = !this.AllowAnnotations;
    this.AllowAnnotations = next;
    await this.Controller.SetAllowAnnotations?.(next);
    this.AllowAnnotationsChanged.emit(next);
    this.cdr.markForCheck();
  }

  /** Starts or stops screen sharing, enforcing {@link SharePolicy} and prompting takeover when another participant shares. */
  public async OnShareButtonClick(): Promise<void> {
    if (!this.Controller) {
      return;
    }
    if (this.LocalIsScreenSharing) {
      await this.Controller.SetScreenShareEnabled(false);
      return;
    }
    if (!this.CanShareScreen) {
      this.reportError('Only the host can share their screen under the current policy.');
      return;
    }
    const remoteSharer = this.ActiveRemoteSharer;
    if (remoteSharer) {
      this.TakeoverSharerName = remoteSharer.DisplayName || remoteSharer.Identity;
      this.TakeoverPromptVisible = true;
      this.cdr.markForCheck();
      return;
    }
    await this.Controller.SetScreenShareEnabled(true, {
      IncludeAudio: this.IncludeShareAudio,
      ContentHint: this.ShareContentHint,
    });
  }

  /** Confirms taking over screen sharing from the active remote sharer. */
  public async ConfirmScreenShareTakeover(): Promise<void> {
    this.TakeoverPromptVisible = false;
    this.cdr.markForCheck();
    if (!this.Controller || !this.CanShareScreen) {
      return;
    }
    await this.Controller.SetScreenShareEnabled(true, {
      IncludeAudio: this.IncludeShareAudio,
      ContentHint: this.ShareContentHint,
    });
  }

  /** Cancels the screen-share takeover dialog without replacing the active share. */
  public CancelScreenShareTakeover(): void {
    this.TakeoverPromptVisible = false;
    this.cdr.markForCheck();
  }

  /** Actuates host mute via {@link MuteParticipantHandler} (backed by server `RoomServiceClient.mutePublishedTrack`). */
  public async MuteParticipant(identity: string): Promise<void> {
    if (!this.IsHost) {
      this.reportError('Only a meeting host may mute participants.');
      return;
    }
    if (!this.MuteParticipantHandler) {
      this.reportError('Server mute handler is not configured.');
      return;
    }
    this.ErrorMessage = null;
    this.MutingIdentity = identity;
    this.cdr.markForCheck();
    try {
      await this.MuteParticipantHandler(identity);
      this.MuteParticipantRequested.emit(identity);
    } catch (err) {
      this.reportError(err instanceof Error ? err.message : String(err));
    } finally {
      this.MutingIdentity = null;
      this.cdr.markForCheck();
    }
  }

  private bindController(controller: ILiveKitRoomController | null): void {
    if (!controller) {
      this.RemoteParticipants = [];
      this.LocalIdentity = null;
      this.LocalHandRaised = false;
      this.raisedHands.clear();
      this.cdr.markForCheck();
      return;
    }
    this.stateSub = controller.State$.subscribe((state) => this.applyRoomState(state));
    this.unsubData = controller.Events.On('dataReceived', (msg) => this.handleDataMessage(msg));
  }

  private teardownControllerSubscriptions(): void {
    this.stateSub?.unsubscribe();
    this.stateSub = null;
    this.unsubData?.();
    this.unsubData = null;
  }

  private applyRoomState(state: LiveKitRoomState): void {
    this.LocalIdentity = state.Local?.Identity ?? null;
    this.LocalDisplayName = state.Local?.DisplayName ?? state.Local?.Identity ?? 'Participant';
    this.LocalRole = state.Local?.Role ?? 'participant';
    this.LocalIsScreenSharing = state.LocalMedia.ScreenShareEnabled;
    this.RemoteParticipants = state.Remote;
    if (state.SharePolicy !== undefined) {
      this.SharePolicy = state.SharePolicy;
    }
    if (state.AllowAnnotations !== undefined) {
      this.AllowAnnotations = state.AllowAnnotations;
    }
    if (state.Status !== 'connected') {
      this.raisedHands.clear();
      this.LocalHandRaised = false;
      this.TakeoverPromptVisible = false;
    }
    this.cdr.markForCheck();
  }

  private handleDataMessage(msg: LiveKitDataMessage): void {
    if (IsRoomStateTopic(msg.Topic)) {
      const parsedState = ParseRoomStateMessage(msg.Text);
      if (parsedState) {
        if (parsedState.SharePolicy !== undefined) {
          this.SharePolicy = parsedState.SharePolicy;
        }
        if (parsedState.AllowAnnotations !== undefined) {
          this.AllowAnnotations = parsedState.AllowAnnotations;
        }
        this.cdr.markForCheck();
      }
      return;
    }
    if (!IsHandRaisedTopic(msg.Topic)) {
      return;
    }
    const parsed = parseHandRaiseSignal(msg.Text, msg.FromIdentity);
    if (!parsed) {
      return;
    }
    this.IngestHandRaise(parsed.ParticipantId, parsed.Raised);
  }

  /**
   * Ingests a participant hand-raise state change (from a canonical `mj.handRaised` packet or
   * imperative host binding), updating tracked hand-raise state and emitting {@link HandRaiseChanged}.
   */
  public IngestHandRaise(participantId: string, raised: boolean): void {
    const key = participantId.trim().toLowerCase();
    if (!key) {
      return;
    }
    if (raised) {
      this.raisedHands.add(key);
    } else {
      this.raisedHands.delete(key);
    }
    if (this.LocalIdentity && key === this.LocalIdentity.trim().toLowerCase()) {
      this.LocalHandRaised = raised;
    }
    this.HandRaiseChanged.emit({ ParticipantId: participantId, Raised: raised });
    this.cdr.markForCheck();
  }

  private reportError(message: string): void {
    this.ErrorMessage = message;
    this.ErrorOccurred.emit(message);
    this.cdr.markForCheck();
  }
}

interface HandRaiseSignalPayload {
  participantId?: string;
  ParticipantId?: string;
  identity?: string;
  raised?: boolean;
  Raised?: boolean;
}

function parseHandRaiseSignal(
  rawText: string,
  senderIdentity?: string,
): { ParticipantId: string; Raised: boolean } | null {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return senderIdentity ? { ParticipantId: senderIdentity, Raised: true } : null;
  }
  try {
    const parsed = JSON.parse(trimmed) as HandRaiseSignalPayload;
    const id = parsed.participantId ?? parsed.ParticipantId ?? parsed.identity ?? senderIdentity;
    if (typeof id !== 'string' || id.trim().length === 0) {
      return null;
    }
    const raised = parsed.raised ?? parsed.Raised;
    return { ParticipantId: id.trim(), Raised: typeof raised === 'boolean' ? raised : true };
  } catch {
    return senderIdentity ? { ParticipantId: senderIdentity, Raised: trimmed.toLowerCase() !== 'false' } : null;
  }
}
