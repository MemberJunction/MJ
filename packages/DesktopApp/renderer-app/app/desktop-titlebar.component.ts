import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { DesktopBrandLogoComponent } from './desktop-brand-logo.component';
import type { DesktopShellViewState } from './desktop-shell-state.service';

/**
 * Native OS desktop titlebar chrome:
 * - macOS (`darwin`): 78px left inset padding for native `hiddenInset` traffic-light buttons
 * - Windows/Linux: frameless right-aligned Minimize, Maximize/Restore, and Close controls
 * - Draggable background (`-webkit-app-region: drag`) with `-webkit-app-region: no-drag` on all controls
 */
@Component({
  selector: 'mj-desktop-titlebar',
  standalone: true,
  imports: [DesktopBrandLogoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header
      class="mj-desk-titlebar mj-desk-drag-region"
      [class.platform-darwin]="State.Platform === 'darwin'"
      [class.platform-non-mac]="State.Platform !== 'darwin'"
      data-testid="desktop-titlebar"
    >
      <div class="mj-desk-titlebar-left">
        <mj-desktop-brand-logo
          [Logos]="State.EffectiveLogos"
          [Theme]="State.Theme"
          [DisplayName]="BrandTitle"
          Size="sm"
        ></mj-desktop-brand-logo>
        <span class="mj-desk-titlebar-name" data-testid="desktop-app-title">
          @if (State.IsTearOffWindow) {
            {{ BrandTitle }} · Dashboard
          } @else {
            {{ BrandTitle }}
          }
        </span>
        <span
          class="mj-desk-status-pill"
          [class.status-connected]="State.ConnectionStatus === 'connected'"
          [class.status-offline]="State.ConnectionStatus === 'offline' || State.IsOffline"
          data-testid="desktop-connection-badge"
        >
          <span class="mj-desk-status-dot" aria-hidden="true"></span>
          @switch (State.ConnectionStatus) {
            @case ('connected') {
              <span>Connected</span>
            }
            @case ('connecting') {
              <span>Connecting...</span>
            }
            @case ('discovering') {
              <span>Checking Server...</span>
            }
            @case ('offline') {
              <span>Offline</span>
            }
            @default {
              <span>Not Connected</span>
            }
          }
        </span>
      </div>

      <div class="mj-desk-titlebar-center">
        @if (State.CurrentUser) {
          <span class="mj-desk-server-host" [title]="State.ServerUrl">
            <i class="fa-solid fa-server" aria-hidden="true"></i>
            {{ ServerHostLabel }}
          </span>
        }
      </div>

      <div class="mj-desk-titlebar-right">
        @if (State.UpdateSnapshot && State.UpdateSnapshot.status === 'ready-to-apply') {
          <button
            type="button"
            class="mj-desk-pill-btn mj-desk-update-pill"
            data-testid="desktop-update-pill"
            (click)="ApplyUpdateClicked.emit()"
          >
            <i class="fa-solid fa-arrow-up-from-bracket" aria-hidden="true"></i>
            <span>Update ready — Restart</span>
          </button>
        }

        @if (State.IsElectron && !State.IsTearOffWindow) {
          <button
            type="button"
            class="mj-desk-pill-btn mj-desk-talk-pill"
            title="1-Click Talk to Agent"
            data-testid="desktop-talk-btn"
            (click)="StartVoiceClicked.emit()"
          >
            <i class="fa-solid fa-microphone" aria-hidden="true"></i>
            <span>Talk</span>
          </button>
          <button
            type="button"
            class="mj-desk-pill-btn"
            [title]="State.Platform === 'darwin' ? 'Quick Summon (Option+Space)' : 'Quick Summon (Alt+Space)'"
            data-testid="desktop-quick-summon-btn"
            (click)="QuickSummonClicked.emit()"
          >
            <i class="fa-solid fa-bolt" aria-hidden="true"></i>
            <span>{{ State.Platform === 'darwin' ? '⌥Space' : 'Alt+Space' }}</span>
          </button>
        }

        <button
          type="button"
          class="mj-desk-icon-btn"
          [title]="State.Theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'"
          [attr.aria-label]="State.Theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'"
          data-testid="desktop-theme-toggle"
          (click)="ThemeToggled.emit()"
        >
          @if (State.Theme === 'dark') {
            <i class="fa-solid fa-sun" aria-hidden="true"></i>
          } @else {
            <i class="fa-solid fa-moon" aria-hidden="true"></i>
          }
        </button>

        @if (State.ConnectionStatus === 'connected' && !State.IsTearOffWindow) {
          <button
            type="button"
            class="mj-desk-pill-btn"
            title="Sign Out &amp; Switch Server"
            data-testid="desktop-signout-btn"
            (click)="SignOutClicked.emit()"
          >
            <i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i>
            <span>{{ State.CurrentUser?.Name || 'Sign Out' }}</span>
          </button>
        }

        @if (State.Platform !== 'darwin') {
          <div class="mj-desk-win-controls" role="group" aria-label="Window controls">
            <button
              type="button"
              class="mj-desk-win-btn"
              title="Minimize"
              aria-label="Minimize window"
              data-testid="window-btn-minimize"
              (click)="MinimizeClicked.emit()"
            >
              <i class="fa-solid fa-minus" aria-hidden="true"></i>
            </button>
            <button
              type="button"
              class="mj-desk-win-btn"
              [title]="State.IsMaximized ? 'Restore' : 'Maximize'"
              [attr.aria-label]="State.IsMaximized ? 'Restore window' : 'Maximize window'"
              data-testid="window-btn-maximize"
              (click)="MaximizeClicked.emit()"
            >
              <i class="fa-regular" [class.fa-square]="!State.IsMaximized" [class.fa-clone]="State.IsMaximized" aria-hidden="true"></i>
            </button>
            <button
              type="button"
              class="mj-desk-win-btn mj-desk-win-close"
              title="Close"
              aria-label="Close window"
              data-testid="window-btn-close"
              (click)="CloseClicked.emit()"
            >
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </div>
        }
      </div>
    </header>
  `,
  styles: [`
    .mj-desk-titlebar {
      height: var(--mj-desk-titlebar-height, 42px);
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
      align-items: center;
      padding: 0 12px;
      background: var(--mj-bg-surface);
      border-bottom: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-primary);
      flex-shrink: 0;
      overflow: hidden;
    }

    .mj-desk-titlebar button,
    .mj-desk-titlebar a,
    .mj-desk-titlebar input,
    .mj-desk-titlebar select,
    .mj-desk-titlebar textarea,
    .mj-desk-titlebar [role="button"],
    .mj-desk-titlebar .mj-desk-win-controls {
      -webkit-app-region: no-drag;
    }

    .mj-desk-titlebar.platform-darwin {
      padding-left: 78px;
    }

    .mj-desk-titlebar-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      overflow: hidden;
    }

    .mj-desk-brand-mark {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      flex-shrink: 0;
    }

    .mj-desk-titlebar-name {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }

    .mj-desk-status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 500;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
      white-space: nowrap;
      flex-shrink: 0;
    }

    .mj-desk-status-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--mj-text-muted);
    }

    .mj-desk-status-pill.status-connected .mj-desk-status-dot {
      background: var(--mj-status-success);
    }

    .mj-desk-status-pill.status-offline .mj-desk-status-dot {
      background: var(--mj-status-warning);
    }

    .mj-desk-titlebar-center {
      display: flex;
      justify-content: center;
      align-items: center;
    }

    .mj-desk-server-host {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--mj-text-muted);
      padding: 3px 10px;
      border-radius: 6px;
      background: var(--mj-bg-surface-sunken);
    }

    .mj-desk-titlebar-right {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
      min-width: 0;
      flex-shrink: 0;
    }

    .mj-desk-icon-btn,
    .mj-desk-pill-btn {
      height: 28px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      font-size: 12px;
      padding: 0 9px;
      transition: background 0.15s ease;
    }

    .mj-desk-icon-btn {
      width: 28px;
      padding: 0;
    }

    .mj-desk-icon-btn:hover,
    .mj-desk-pill-btn:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-desk-update-pill {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-desk-talk-pill {
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-brand-primary) 35%, transparent);
      color: var(--mj-brand-primary);
      font-weight: 600;
    }

    .mj-desk-talk-pill:hover {
      background: color-mix(in srgb, var(--mj-brand-primary) 22%, var(--mj-bg-surface));
    }

    .mj-desk-win-controls {
      display: inline-flex;
      align-items: center;
      margin-left: 6px;
      gap: 2px;
    }

    .mj-desk-win-btn {
      width: 32px;
      height: 28px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--mj-text-secondary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
    }

    .mj-desk-win-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-desk-win-close:hover {
      background: var(--mj-status-error);
      color: var(--mj-status-on-error);
    }
  `],
})
export class DesktopTitlebarComponent {
  @Input({ required: true }) State!: DesktopShellViewState;
  @Output() ThemeToggled = new EventEmitter<void>();
  @Output() SignOutClicked = new EventEmitter<void>();
  @Output() ApplyUpdateClicked = new EventEmitter<void>();
  @Output() StartVoiceClicked = new EventEmitter<void>();
  @Output() QuickSummonClicked = new EventEmitter<void>();
  @Output() MinimizeClicked = new EventEmitter<void>();
  @Output() MaximizeClicked = new EventEmitter<void>();
  @Output() CloseClicked = new EventEmitter<void>();

  public get BrandTitle(): string {
    return (
      this.State.EffectiveDisplayName?.trim() ||
      this.State.BrandConfig?.productName?.trim() ||
      this.State.BrandConfig?.displayName?.trim() ||
      'MemberJunction Desktop'
    );
  }

  public get ServerHostLabel(): string {
    try {
      return new URL(this.State.ServerUrl).host;
    } catch {
      return this.State.ServerUrl;
    }
  }
}
