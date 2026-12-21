import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { DesktopControlBridgeService } from './desktop-control-bridge.service';

/**
 * Full-Monitor Click-Through Safety Border Overlay (`app://mj-shell/control-border.html`).
 *
 * Mounted inside a transparent, always-on-top, `setIgnoreMouseEvents(true)` Electron BrowserWindow
 * framing the active display whenever screen sharing or agent desktop control is active:
 * - Red / Coral (`--mj-status-error`): Agent actively controlling desktop
 * - Amber (`--mj-status-warning`): Desktop control paused (user pause or mouse takeover)
 * - Blue (`--mj-brand-primary`): Screen shared (view-only / LiveKit display capture)
 */
@Component({
  selector: 'mj-desktop-control-border-overlay',
  standalone: true,
  imports: [AsyncPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (ControlState$ | async; as state) {
      @if (state.OverlayState !== 'off') {
        <div
          class="mj-cb-frame"
          [class.is-controlling]="state.OverlayState === 'controlling'"
          [class.is-paused]="state.OverlayState === 'paused'"
          [class.is-screen-shared]="state.OverlayState === 'screen-shared'"
          [attr.data-overlay-state]="state.OverlayState"
          data-testid="desktop-control-border-overlay"
          aria-hidden="true"
        >
          <span class="mj-cb-corner-badge">
            @switch (state.OverlayState) {
              @case ('controlling') {
                Agent Control Active
              }
              @case ('paused') {
                Control Paused
              }
              @case ('screen-shared') {
                Screen Shared
              }
            }
          </span>
        </div>
      }
    }
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
      background: transparent;
      pointer-events: none;
      user-select: none;
    }

    .mj-cb-frame {
      position: fixed;
      inset: 0;
      box-sizing: border-box;
      pointer-events: none;
      border: 4px solid transparent;
      transition: border-color 0.16s ease, box-shadow 0.16s ease;
    }

    .mj-cb-frame.is-controlling {
      border-color: var(--mj-status-error);
      box-shadow: inset 0 0 22px color-mix(in srgb, var(--mj-status-error) 45%, transparent);
    }

    .mj-cb-frame.is-paused {
      border-color: var(--mj-status-warning);
      box-shadow: inset 0 0 22px color-mix(in srgb, var(--mj-status-warning) 45%, transparent);
    }

    .mj-cb-frame.is-screen-shared {
      border-color: var(--mj-brand-primary);
      box-shadow: inset 0 0 20px color-mix(in srgb, var(--mj-brand-primary) 40%, transparent);
    }

    .mj-cb-corner-badge {
      position: fixed;
      bottom: 14px;
      right: 16px;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
    }

    .mj-cb-frame.is-controlling .mj-cb-corner-badge {
      background: var(--mj-status-error);
      color: var(--mj-status-on-error);
    }

    .mj-cb-frame.is-paused .mj-cb-corner-badge {
      background: var(--mj-status-warning);
      color: var(--mj-status-on-warning);
    }

    .mj-cb-frame.is-screen-shared .mj-cb-corner-badge {
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }
  `],
})
export class DesktopControlBorderOverlayComponent implements OnInit {
  private readonly controlBridge = inject(DesktopControlBridgeService);
  public readonly ControlState$ = this.controlBridge.ControlState$;

  public ngOnInit(): void {
    void this.controlBridge.RefreshState();
  }
}
