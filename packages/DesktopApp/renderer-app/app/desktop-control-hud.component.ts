import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormatPermissionLevelLabel } from '@memberjunction/ai-control-security-core';
import type { DesktopControlStateSnapshot } from '../../src/control/desktop-control-contracts';
import { DesktopControlBridgeService } from './desktop-control-bridge.service';

const COUNTDOWN_TICK_MS = 1000; // 1s HUD lease countdown refresh interval

/**
 * Compact Always-On-Top Floating Pause / Stop HUD (`app://mj-shell/control-hud.html`).
 *
 * Displays active controlling agent/operator identity, live lease countdown timer,
 * Pause/Resume toggle, prominent Stop Now button, and instant kill-switch shortcut hint.
 */
@Component({
  selector: 'mj-desktop-control-hud',
  standalone: true,
  imports: [AsyncPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (ControlState$ | async; as state) {
      <div class="mj-ch-shell" data-testid="desktop-control-hud">
        <div
          class="mj-ch-pill"
          [class.is-controlling]="state.OverlayState === 'controlling'"
          [class.is-paused]="state.OverlayState === 'paused'"
        >
          <div class="mj-ch-info mj-desk-drag-region">
            <span
              class="mj-ch-dot"
              [class.is-controlling]="state.OverlayState === 'controlling'"
              [class.is-paused]="state.OverlayState === 'paused'"
            ></span>
            <div class="mj-ch-text">
              <span class="mj-ch-actor" data-testid="control-hud-actor">
                {{ state.ActiveLease?.RequesterName || 'Desktop Control' }}
              </span>
              <span class="mj-ch-meta" data-testid="control-hud-status">
                {{ FormatStatus(state) }}
              </span>
            </div>
          </div>

          <span class="mj-ch-timer" data-testid="control-hud-countdown">
            {{ FormatCountdown(state) }}
          </span>

          <div class="mj-ch-actions mj-desk-no-drag">
            @if (state.ActiveLease?.Status === 'paused') {
              <button
                type="button"
                class="mj-ch-btn-resume"
                data-testid="control-hud-resume-btn"
                (click)="OnResume()"
              >
                <i class="fa-solid fa-play" aria-hidden="true"></i>
                <span>Resume</span>
              </button>
            } @else {
              <button
                type="button"
                class="mj-ch-btn-pause"
                data-testid="control-hud-pause-btn"
                (click)="OnPause()"
              >
                <i class="fa-solid fa-pause" aria-hidden="true"></i>
                <span>Pause</span>
              </button>
            }

            <button
              type="button"
              class="mj-ch-btn-stop"
              data-testid="control-hud-stop-btn"
              (click)="OnStop()"
            >
              <i class="fa-solid fa-circle-stop" aria-hidden="true"></i>
              <span>Stop Now</span>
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

    .mj-ch-shell {
      width: 100%;
      height: 100%;
      padding: 6px 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
    }

    .mj-ch-pill {
      width: 100%;
      height: 52px;
      padding: 0 10px 0 14px;
      border-radius: 999px;
      background: var(--mj-bg-surface-elevated);
      border: 2px solid var(--mj-border-strong);
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.34);
      display: flex;
      align-items: center;
      gap: 10px;
      color: var(--mj-text-primary);
    }

    .mj-ch-pill.is-controlling {
      border-color: var(--mj-status-error);
    }

    .mj-ch-pill.is-paused {
      border-color: var(--mj-status-warning);
    }

    .mj-ch-info {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 9px;
      cursor: grab;
    }

    .mj-ch-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .mj-ch-dot.is-controlling {
      background: var(--mj-status-error);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-status-error) 25%, transparent);
    }

    .mj-ch-dot.is-paused {
      background: var(--mj-status-warning);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-status-warning) 25%, transparent);
    }

    .mj-ch-text {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 1px;
    }

    .mj-ch-actor {
      font-size: 12px;
      font-weight: 700;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-ch-meta {
      font-size: 10px;
      color: var(--mj-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-ch-timer {
      padding: 4px 8px;
      border-radius: 7px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      font-weight: 700;
      color: var(--mj-text-primary);
      flex-shrink: 0;
    }

    .mj-ch-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .mj-ch-btn-pause,
    .mj-ch-btn-resume,
    .mj-ch-btn-stop {
      height: 32px;
      padding: 0 11px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
    }

    .mj-ch-btn-pause {
      border: 1px solid var(--mj-status-warning-border);
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
    }

    .mj-ch-btn-resume {
      border: 1px solid var(--mj-brand-primary);
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-ch-btn-stop {
      border: none;
      background: var(--mj-status-error-text);
      color: var(--mj-text-inverse, #ffffff);
    }

    :host-context([data-theme='dark']) .mj-ch-btn-stop {
      background: var(--mj-status-error-border);
      color: var(--mj-text-primary);
    }

    .mj-ch-btn-stop:hover {
      filter: brightness(1.08);
    }
  `],
})
export class DesktopControlHudComponent implements OnInit, OnDestroy {
  private readonly controlBridge = inject(DesktopControlBridgeService);
  private readonly cdr = inject(ChangeDetectorRef);

  public readonly ControlState$ = this.controlBridge.ControlState$;
  public NowEpochMs = Date.now();
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  public ngOnInit(): void {
    void this.controlBridge.RefreshState();
    this.tickTimer = setInterval(() => {
      this.NowEpochMs = Date.now();
      this.cdr.markForCheck();
    }, COUNTDOWN_TICK_MS);
  }

  public ngOnDestroy(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  public OnPause(): void {
    void this.controlBridge.PauseControl('user-paused');
  }

  public OnResume(): void {
    void this.controlBridge.ResumeControl();
  }

  public OnStop(): void {
    void this.controlBridge.StopControl('user-stop');
  }

  public FormatStatus(state: DesktopControlStateSnapshot): string {
    const shortcut = state.Platform === 'darwin' ? '⌘⌥Esc' : 'Ctrl+Alt+Esc';
    if (!state.ActiveLease) {
      return `Inactive · ${shortcut}`;
    }
    if (state.ActiveLease.Status === 'paused') {
      const reason = state.LastTransitionReason === 'mouse-takeover' ? 'Mouse Takeover' : 'Paused';
      return `${reason} · ${shortcut}`;
    }
    const shortTier = formatShortHudTier(state.ActiveLease.EffectiveLevel);
    return `${shortTier} · ${shortcut}`;
  }

  public FormatCountdown(state: DesktopControlStateSnapshot): string {
    const expiresAt = state.ActiveLease?.ExpiresAtEpochMs;
    const remainingMs =
      typeof expiresAt === 'number' ? Math.max(0, expiresAt - this.NowEpochMs) : Math.max(0, state.RemainingMs);
    const totalSec = Math.ceil(remainingMs / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
}

function formatShortHudTier(level: string): string {
  switch (level) {
    case 'SeeOnly':
      return 'View-Only';
    case 'CoBrowseHighlight':
      return 'Suggest';
    case 'ActWithApproval':
      return 'Guided Click';
    case 'ActSupervised':
      return 'Autonomous';
    default:
      return FormatPermissionLevelLabel('Disabled');
  }
}
