import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import type {
  RealtimeMiniBarActionType,
  RealtimeMiniBarState,
} from '../../src/main/desktop-companion-windows';
import { DesktopCompanionBridgeService } from './desktop-companion-bridge.service';

const WAVEFORM_BAR_WEIGHTS: readonly number[] = [0.45, 0.8, 1.0, 0.72, 0.5]; // Symmetrical 5-bar voice equalizer weights
const MIN_BAR_HEIGHT_PX = 4; // Minimum idle waveform bar height in px
const MAX_BAR_HEIGHT_PX = 22; // Maximum active waveform bar height in px
const ELAPSED_TICK_INTERVAL_MS = 1000; // 1s elapsed call duration timer refresh

/**
 * Always-on-top Floating Realtime Mini-Bar (`app://mj-shell/mini-bar.html`).
 * Visible while an agent voice, video, or screen-share session is active — shows live waveform &
 * active-speaker state, mute, toggle camera, share screen, desktop control toggle (wired in 1D),
 * expand to main window, and hang up.
 */
@Component({
  selector: 'mj-desktop-realtime-minibar',
  standalone: true,
  imports: [AsyncPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (MiniBar$ | async; as state) {
      <div class="mj-mb-shell" data-testid="desktop-realtime-minibar">
        <div class="mj-mb-pill" [class.is-control-active]="state.DesktopControlActive">
          <div class="mj-mb-identity mj-desk-drag-region" title="Drag to reposition Mini-Bar">
            <div class="mj-mb-wave" aria-hidden="true" data-testid="minibar-waveform">
              @for (weight of WaveWeights; track $index) {
                <span
                  class="mj-mb-wave-bar"
                  [class.is-speaking]="state.Active && state.MicrophoneEnabled && EffectiveEnergy(state) > 0.1"
                  [style.height.px]="ComputeBarHeight(state, weight, $index)"
                ></span>
              }
            </div>
            <div class="mj-mb-meta">
              <span class="mj-mb-speaker" data-testid="minibar-speaker-label">
                {{ state.ActiveSpeakerName || state.AgentName || 'Realtime Agent' }}
              </span>
              <span class="mj-mb-sub">
                <span
                  class="mj-mb-dot"
                  [class.is-live]="state.Status === 'connected'"
                  [class.is-reconnecting]="state.Status === 'reconnecting' || state.Status === 'connecting'"
                ></span>
                {{ FormatStatusLabel(state) }}
              </span>
            </div>
          </div>

          <div class="mj-mb-controls mj-desk-no-drag" role="toolbar" aria-label="Realtime session controls">
            <button
              type="button"
              class="mj-mb-btn"
              [class.is-muted]="!state.MicrophoneEnabled"
              [title]="state.MicrophoneEnabled ? 'Mute Microphone' : 'Unmute Microphone'"
              [attr.aria-label]="state.MicrophoneEnabled ? 'Mute Microphone' : 'Unmute Microphone'"
              data-testid="minibar-btn-mic"
              (click)="OnAction('toggle-mic')"
            >
              <i
                class="fa-solid"
                [class.fa-microphone]="state.MicrophoneEnabled"
                [class.fa-microphone-slash]="!state.MicrophoneEnabled"
                aria-hidden="true"
              ></i>
            </button>

            <button
              type="button"
              class="mj-mb-btn"
              [class.is-active]="state.CameraEnabled"
              [title]="state.CameraEnabled ? 'Turn Camera Off' : 'Turn Camera On'"
              [attr.aria-label]="state.CameraEnabled ? 'Turn Camera Off' : 'Turn Camera On'"
              data-testid="minibar-btn-camera"
              (click)="OnAction('toggle-camera')"
            >
              <i
                class="fa-solid"
                [class.fa-video]="state.CameraEnabled"
                [class.fa-video-slash]="!state.CameraEnabled"
                aria-hidden="true"
              ></i>
            </button>

            <button
              type="button"
              class="mj-mb-btn"
              [class.is-active]="state.ScreenShareEnabled"
              [title]="state.ScreenShareEnabled ? 'Stop Sharing Screen' : 'Share Screen'"
              [attr.aria-label]="state.ScreenShareEnabled ? 'Stop Sharing Screen' : 'Share Screen'"
              data-testid="minibar-btn-screen"
              (click)="OnAction('toggle-screen-share')"
            >
              <i class="fa-solid fa-display" aria-hidden="true"></i>
            </button>

            @if (state.DesktopControlAvailable) {
              <button
                type="button"
                class="mj-mb-btn"
                [class.is-control]="state.DesktopControlActive"
                [title]="state.DesktopControlActive ? 'Pause Desktop Control' : 'Request / Toggle Desktop Control'"
                [attr.aria-label]="state.DesktopControlActive ? 'Pause Desktop Control' : 'Toggle Desktop Control'"
                data-testid="minibar-btn-desktop-control"
                (click)="OnAction('toggle-desktop-control')"
              >
                <i class="fa-solid fa-computer-mouse" aria-hidden="true"></i>
              </button>
            }

            <span class="mj-mb-divider" aria-hidden="true"></span>

            <button
              type="button"
              class="mj-mb-btn"
              title="Expand to Main Window"
              aria-label="Expand to Main Window"
              data-testid="minibar-btn-expand"
              (click)="OnAction('expand-main')"
            >
              <i class="fa-solid fa-up-right-and-down-left-from-center" aria-hidden="true"></i>
            </button>

            <button
              type="button"
              class="mj-mb-btn mj-mb-hangup"
              title="Hang Up"
              aria-label="Hang Up"
              data-testid="minibar-btn-hangup"
              (click)="OnAction('hang-up')"
            >
              <i class="fa-solid fa-phone-slash" aria-hidden="true"></i>
            </button>
          </div>
        </div>
      </div>
    }
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
      background: transparent;
    }

    .mj-mb-shell {
      width: 100%;
      height: 100%;
      padding: 8px 10px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
    }

    .mj-mb-pill {
      width: 100%;
      height: 58px;
      padding: 0 12px 0 14px;
      border-radius: 999px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-strong);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.3);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      color: var(--mj-text-primary);
    }

    .mj-mb-pill.is-control-active {
      border-color: var(--mj-status-warning);
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--mj-status-warning) 35%, transparent), 0 12px 32px rgba(0, 0, 0, 0.3);
    }

    .mj-mb-identity {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 11px;
      cursor: grab;
    }

    .mj-mb-wave {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      height: 26px;
      padding: 0 4px;
      flex-shrink: 0;
    }

    .mj-mb-wave-bar {
      width: 3px;
      border-radius: 999px;
      background: var(--mj-text-muted);
      transition: height 0.14s ease, background 0.14s ease;
    }

    .mj-mb-wave-bar.is-speaking {
      background: var(--mj-brand-primary);
    }

    .mj-mb-meta {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .mj-mb-speaker {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-mb-sub {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: var(--mj-text-muted);
    }

    .mj-mb-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--mj-text-muted);
    }

    .mj-mb-dot.is-live {
      background: var(--mj-status-success);
    }

    .mj-mb-dot.is-reconnecting {
      background: var(--mj-status-warning);
    }

    .mj-mb-controls {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .mj-mb-btn {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }

    .mj-mb-btn:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-mb-btn.is-active {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-mb-btn.is-muted {
      background: var(--mj-status-error-bg);
      border-color: var(--mj-status-error-border);
      color: var(--mj-status-error-text);
    }

    .mj-mb-btn.is-control {
      background: var(--mj-status-warning);
      border-color: var(--mj-status-warning);
      color: var(--mj-status-on-warning);
    }

    .mj-mb-divider {
      width: 1px;
      height: 22px;
      background: var(--mj-border-default);
      margin: 0 2px;
    }

    .mj-mb-hangup {
      background: var(--mj-status-error);
      border-color: var(--mj-status-error);
      color: var(--mj-status-on-error);
    }

    .mj-mb-hangup:hover {
      background: var(--mj-status-error-hover);
      border-color: var(--mj-status-error-hover);
    }
  `],
})
export class DesktopRealtimeMiniBarComponent implements OnInit, OnDestroy {
  private readonly companion = inject(DesktopCompanionBridgeService);
  private readonly cdr = inject(ChangeDetectorRef);

  public readonly MiniBar$ = this.companion.MiniBarState$;
  public readonly WaveWeights = WAVEFORM_BAR_WEIGHTS;
  public NowEpochMs = Date.now();
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  public ngOnInit(): void {
    void this.companion.RefreshCompanionState();
    this.tickTimer = setInterval(() => {
      this.NowEpochMs = Date.now();
      this.cdr.markForCheck();
    }, ELAPSED_TICK_INTERVAL_MS);
  }

  public ngOnDestroy(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  public OnAction(action: RealtimeMiniBarActionType): void {
    void this.companion.SendMiniBarAction(action);
  }

  public EffectiveEnergy(state: RealtimeMiniBarState): number {
    if (!state.Active || !state.MicrophoneEnabled) {
      return 0;
    }
    if (state.AudioLevel > 0) {
      return Math.min(1, state.AudioLevel);
    }
    return state.ActiveSpeakerName ? 0.55 : 0.18;
  }

  public ComputeBarHeight(state: RealtimeMiniBarState, weight: number, index: number): number {
    const energy = this.EffectiveEnergy(state);
    if (energy <= 0) {
      return MIN_BAR_HEIGHT_PX;
    }
    const phase = ((this.NowEpochMs / 1000 + index) % 2) === 0 ? 1 : 0.82;
    const raw = MIN_BAR_HEIGHT_PX + (MAX_BAR_HEIGHT_PX - MIN_BAR_HEIGHT_PX) * energy * weight * phase;
    return Math.round(Math.min(MAX_BAR_HEIGHT_PX, Math.max(MIN_BAR_HEIGHT_PX, raw)));
  }

  public FormatStatusLabel(state: RealtimeMiniBarState): string {
    if (state.Status === 'connecting') {
      return 'Connecting...';
    }
    if (state.Status === 'reconnecting') {
      return 'Reconnecting...';
    }
    if (state.DesktopControlActive) {
      return 'Desktop Control Active';
    }
    const elapsed = state.StartedAtEpochMs ? formatElapsed(this.NowEpochMs - state.StartedAtEpochMs) : 'Live';
    return state.ScreenShareEnabled ? `Sharing · ${elapsed}` : `Live · ${elapsed}`;
  }
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
