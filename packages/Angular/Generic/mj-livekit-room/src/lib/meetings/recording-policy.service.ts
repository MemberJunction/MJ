import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Injectable,
  Input,
  Output,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/** Recording policy modes matching `Meeting.RecordingPolicy`. */
export type RecordingPolicyMode = 'Off' | 'Allowed' | 'Automatic';

/** Consent lifecycle state tracked by {@link RecordingPolicyService}. */
export type RecordingConsentState = 'idle' | 'pending' | 'accepted' | 'declined';

/** Audio chime tone frequency constants (D5 -> A5 pleasant notification interval). */
const CHIME_FIRST_HZ = 587.33; // D5 musical chime tone frequency in Hz
const CHIME_SECOND_HZ = 880; // A5 musical chime resolution tone in Hz
const CHIME_STEP_SECONDS = 0.11; // duration of each chime tone segment in seconds
const CHIME_TOTAL_SECONDS = 0.28; // full two-tone chime envelope duration
const CHIME_GAIN_PEAK = 0.08; // gentle non-startling WebAudio gain ceiling
const CHIME_RESUME_TIMEOUT_MS = 250; // bounded wait so autoplay-suspended AudioContext never stalls modal

/**
 * Coordinates blocking recording consent and audio chime feedback across LiveKit rooms.
 * Whenever a meeting enforces `RecordingPolicy === 'Automatic'` or begins active recording,
 * participants must explicitly accept recording consent before continuing in the call.
 */
@Injectable({ providedIn: 'root' })
export class RecordingPolicyService {
  private readonly acceptedRooms = new Set<string>();
  private readonly declinedRooms = new Set<string>();

  private key(roomName: string, participantIdentity: string): string {
    return `${roomName.trim().toLowerCase()}::${participantIdentity.trim().toLowerCase()}`;
  }

  /**
   * Returns `true` when the user must accept a blocking recording consent prompt before
   * proceeding in `roomName` with policy `policy`.
   */
  public RequiresBlockingConsent(
    policy: RecordingPolicyMode | string | null | undefined,
    isRecordingActive: boolean,
    roomName: string,
    participantIdentity: string,
  ): boolean {
    if (policy === 'Off' || !roomName.trim()) {
      return false;
    }
    if (policy !== 'Automatic' && !isRecordingActive) {
      return false;
    }
    return !this.acceptedRooms.has(this.key(roomName, participantIdentity));
  }

  /** Current consent status for `(roomName, participantIdentity)`. */
  public GetConsentState(
    policy: RecordingPolicyMode | string | null | undefined,
    isRecordingActive: boolean,
    roomName: string,
    participantIdentity: string,
  ): RecordingConsentState {
    const k = this.key(roomName, participantIdentity);
    if (this.acceptedRooms.has(k)) {
      return 'accepted';
    }
    if (this.declinedRooms.has(k)) {
      return 'declined';
    }
    return this.RequiresBlockingConsent(policy, isRecordingActive, roomName, participantIdentity)
      ? 'pending'
      : 'idle';
  }

  /** Records explicit participant acceptance of recording consent for `(roomName, participantIdentity)`. */
  public AcceptConsent(roomName: string, participantIdentity: string): void {
    const k = this.key(roomName, participantIdentity);
    this.declinedRooms.delete(k);
    this.acceptedRooms.add(k);
  }

  /** Records refusal to be recorded so the host container can leave/disconnect cleanly. */
  public DeclineConsent(roomName: string, participantIdentity: string): void {
    const k = this.key(roomName, participantIdentity);
    this.acceptedRooms.delete(k);
    this.declinedRooms.add(k);
  }

  /** Clears stored consent decision for a room (e.g., on disconnect). */
  public ResetConsent(roomName: string, participantIdentity?: string): void {
    const prefix = `${roomName.trim().toLowerCase()}::`;
    if (participantIdentity) {
      const k = this.key(roomName, participantIdentity);
      this.acceptedRooms.delete(k);
      this.declinedRooms.delete(k);
      return;
    }
    for (const k of Array.from(this.acceptedRooms)) {
      if (k.startsWith(prefix)) {
        this.acceptedRooms.delete(k);
      }
    }
    for (const k of Array.from(this.declinedRooms)) {
      if (k.startsWith(prefix)) {
        this.declinedRooms.delete(k);
      }
    }
  }

  /**
   * Plays a subtle two-tone synthesized WebAudio chime notifying participants that recording
   * is active. Fails gracefully (`false`) in SSR or strict autoplay-blocked environments.
   */
  public async PlayConsentChime(): Promise<boolean> {
    if (typeof window === 'undefined') {
      return false;
    }
    const audioCtor =
      (window as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ??
      (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!audioCtor) {
      return false;
    }
    let ctx: AudioContext | null = null;
    try {
      ctx = new audioCtor();
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          await Promise.race([
            ctx.resume(),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, CHIME_RESUME_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (timer !== null) {
            clearTimeout(timer);
          }
        }
        if (ctx.state === 'suspended') {
          if (typeof ctx.close === 'function') {
            void ctx.close().catch(() => undefined);
          }
          return false;
        }
      }
      const activeCtx = ctx;
      const now = activeCtx.currentTime;
      const osc = activeCtx.createOscillator();
      const gain = activeCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(CHIME_FIRST_HZ, now);
      osc.frequency.setValueAtTime(CHIME_SECOND_HZ, now + CHIME_STEP_SECONDS);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(CHIME_GAIN_PEAK, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + CHIME_TOTAL_SECONDS);

      osc.connect(gain);
      gain.connect(activeCtx.destination);
      const closeContext = (): void => {
        if (typeof activeCtx.close === 'function') {
          void activeCtx.close().catch(() => undefined);
        }
      };
      osc.onended = closeContext;
      osc.start(now);
      osc.stop(now + CHIME_TOTAL_SECONDS);
      return true;
    } catch {
      if (ctx && typeof ctx.close === 'function') {
        void ctx.close().catch(() => undefined);
      }
      return false;
    }
  }
}

/**
 * Blocking ARIA modal prompting participants to consent to active or automatic meeting recording
 * before remaining in the room. Uses semantic `--mj-*` design tokens exclusively.
 */
@Component({
  selector: 'mj-recording-consent-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, MJButtonDirective],
  template: `
    @if (Visible) {
      <div
        class="mj-rec-consent__backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mj-rec-consent-title"
        data-testid="recording-consent-modal">
        <div class="mj-rec-consent__card">
          <div class="mj-rec-consent__icon" aria-hidden="true">
            <i class="fa-solid fa-record-vinyl"></i>
          </div>
          <h2 id="mj-rec-consent-title" class="mj-rec-consent__title">
            This meeting is being recorded
          </h2>
          <p class="mj-rec-consent__body">
            @if (MeetingTitle) {
              <strong>{{ MeetingTitle }}</strong> has recording enabled
              ({{ RecordingPolicy === 'Automatic' ? 'Automatic policy' : 'Host-started recording' }}).
            } @else {
              Recording is active in this meeting.
            }
            By staying in the meeting, you consent to audio, video, and transcript capture.
          </p>
          @if (ChimePlayed) {
            <p class="mj-rec-consent__chime" data-testid="recording-consent-chime-note">
              <i class="fa-solid fa-volume-high" aria-hidden="true"></i>
              <span>Audio recording notice tone played</span>
            </p>
          }
          <div class="mj-rec-consent__actions">
            <button
              mjButton
              type="button"
              Variant="primary"
              data-testid="recording-consent-accept"
              (click)="OnAccept()">
              Accept &amp; Continue
            </button>
            <button
              mjButton
              type="button"
              Variant="outline"
              data-testid="recording-consent-decline"
              (click)="OnDecline()">
              Leave Meeting
            </button>
          </div>
        </div>
      </div>
    }
  `,
  styles: [
    `
      .mj-rec-consent__backdrop {
        position: fixed;
        inset: 0;
        z-index: 1200;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--mj-space-4, 16px);
        background: var(--mj-bg-overlay);
      }
      .mj-rec-consent__card {
        width: min(28rem, 100%);
        padding: var(--mj-space-6, 24px);
        border-radius: var(--mj-radius-lg, 12px);
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-3, 12px);
      }
      .mj-rec-consent__icon {
        width: 2.5rem;
        height: 2.5rem;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--mj-status-error-bg);
        color: var(--mj-status-error);
        font-size: 1.125rem;
      }
      .mj-rec-consent__title {
        margin: 0;
        font-size: 1.125rem;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-rec-consent__body {
        margin: 0;
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--mj-text-secondary);
      }
      .mj-rec-consent__chime {
        margin: 0;
        display: inline-flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        font-size: 0.75rem;
        color: var(--mj-text-muted);
      }
      .mj-rec-consent__actions {
        display: flex;
        justify-content: flex-end;
        gap: var(--mj-space-2, 8px);
        margin-top: var(--mj-space-2, 8px);
      }
    `,
  ],
})
export class RecordingConsentModalComponent {
  @Input() public Visible = false;
  @Input() public MeetingTitle = '';
  @Input() public RecordingPolicy: RecordingPolicyMode | string = 'Allowed';
  @Input() public ChimePlayed = false;

  @Output() public Accepted = new EventEmitter<void>();
  @Output() public Declined = new EventEmitter<void>();

  public OnAccept(): void {
    this.Accepted.emit();
  }

  public OnDecline(): void {
    this.Declined.emit();
  }
}
