import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import type {
  DesktopMediaAccessStatus,
  DesktopSystemPreferencesPane,
} from '../../src/contracts/electron-host';
import type { CompanionRecentItem } from '../../src/main/desktop-companion-windows';
import {
  DesktopCompanionBridgeService,
  type DesktopMediaPermissionsView,
} from './desktop-companion-bridge.service';
import { DesktopBrandLogoComponent } from './desktop-brand-logo.component';

/**
 * Anchored Menu-Bar / System Tray Companion Popover (`app://mj-shell/tray.html`).
 * Displays live connection status, 1-click Talk to Agent, Quick Summon shortcut, OS media permission
 * indicators, recent notifications & approvals, and Open Main Window / Quit actions.
 */
@Component({
  selector: 'mj-desktop-tray-popover',
  standalone: true,
  imports: [AsyncPipe, DesktopBrandLogoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Summary$ | async; as summary) {
      <div class="mj-tray-shell" data-testid="desktop-tray-popover">
        <div class="mj-tray-card">
          <header class="mj-tray-header">
            <div class="mj-tray-brand">
              <mj-desktop-brand-logo
                [Logos]="summary.BrandLogos"
                [Theme]="summary.Theme === 'dark' ? 'dark' : 'light'"
                [DisplayName]="summary.BrandDisplayName || 'Desktop Workspace'"
                Size="md"
              ></mj-desktop-brand-logo>
              <div class="mj-tray-brand-text">
                <span class="mj-tray-title">{{ summary.BrandDisplayName || 'Desktop Workspace' }}</span>
                <span class="mj-tray-subtitle">
                  {{ summary.ServerUrl ? FormatHost(summary.ServerUrl) : 'Desktop Companion' }}
                </span>
              </div>
            </div>

            <span
              class="mj-tray-status"
              [class.status-connected]="summary.ConnectionStatus === 'connected'"
              [class.status-offline]="summary.ConnectionStatus === 'offline'"
              data-testid="tray-connection-status"
            >
              <span class="mj-tray-status-dot" aria-hidden="true"></span>
              {{ FormatConnectionLabel(summary.ConnectionStatus) }}
            </span>
          </header>

          <div class="mj-tray-actions">
            <button
              type="button"
              class="mj-tray-primary-btn"
              data-testid="tray-talk-btn"
              (click)="OnTalkToAgent(summary.SelectedAgentId, summary.SelectedAgentName)"
            >
              <i class="fa-solid fa-microphone" aria-hidden="true"></i>
              <span>Talk to Agent</span>
            </button>
            <button
              type="button"
              class="mj-tray-secondary-btn"
              data-testid="tray-quick-summon-btn"
              (click)="OnOpenQuickSummon()"
            >
              <i class="fa-solid fa-bolt" aria-hidden="true"></i>
              <span>Quick Summon</span>
              <kbd>{{ ShortcutLabel }}</kbd>
            </button>
            @if (summary.InboxAvailable !== false) {
              <button
                type="button"
                class="mj-tray-secondary-btn mj-tray-inbox-btn"
                data-testid="tray-inbox-btn"
                (click)="OnOpenInbox()"
              >
                <i class="fa-solid fa-inbox" aria-hidden="true"></i>
                <span>Open Inbox</span>
              </button>
            }
          </div>

          @if (MiniBar$ | async; as miniBar) {
            @if (miniBar.Active) {
              <div class="mj-tray-live-banner" data-testid="tray-live-session">
                <span class="mj-tray-live-dot" aria-hidden="true"></span>
                <div class="mj-tray-live-meta">
                  <strong>{{ miniBar.AgentName || 'Active Realtime Session' }}</strong>
                  <span>{{ miniBar.MicrophoneEnabled ? 'Mic live' : 'Muted' }}{{ miniBar.ScreenShareEnabled ? ' · Sharing screen' : '' }}</span>
                </div>
                <button
                  type="button"
                  class="mj-tray-mini-danger"
                  title="End Call"
                  (click)="OnHangUp()"
                >
                  <i class="fa-solid fa-phone-slash" aria-hidden="true"></i>
                </button>
              </div>
            }
          }

          <section class="mj-tray-section">
            <div class="mj-tray-section-header">
              <span>Media Permissions</span>
              <button type="button" class="mj-tray-link-btn" (click)="RefreshPermissions()">
                <i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>
              </button>
            </div>
            <div class="mj-tray-perm-grid" data-testid="tray-media-permissions">
              <button
                type="button"
                class="mj-tray-perm-chip"
                [class.is-granted]="Permissions.Microphone === 'granted'"
                [class.is-denied]="Permissions.Microphone === 'denied' || Permissions.Microphone === 'restricted'"
                (click)="OnPermissionClick('microphone')"
              >
                <i class="fa-solid fa-microphone" aria-hidden="true"></i>
                <span>Mic</span>
                <span class="mj-tray-perm-badge">{{ FormatPermLabel(Permissions.Microphone) }}</span>
              </button>
              <button
                type="button"
                class="mj-tray-perm-chip"
                [class.is-granted]="Permissions.Camera === 'granted'"
                [class.is-denied]="Permissions.Camera === 'denied' || Permissions.Camera === 'restricted'"
                (click)="OnPermissionClick('camera')"
              >
                <i class="fa-solid fa-video" aria-hidden="true"></i>
                <span>Cam</span>
                <span class="mj-tray-perm-badge">{{ FormatPermLabel(Permissions.Camera) }}</span>
              </button>
              <button
                type="button"
                class="mj-tray-perm-chip"
                [class.is-granted]="Permissions.Screen === 'granted'"
                [class.is-denied]="Permissions.Screen === 'denied' || Permissions.Screen === 'restricted'"
                (click)="OnPermissionClick('screen')"
              >
                <i class="fa-solid fa-display" aria-hidden="true"></i>
                <span>Screen</span>
                <span class="mj-tray-perm-badge">{{ FormatPermLabel(Permissions.Screen) }}</span>
              </button>
            </div>
          </section>

          <section class="mj-tray-section mj-tray-section-grow">
            <div class="mj-tray-section-header">
              <span>Recent Notifications &amp; Approvals</span>
              @if (summary.UnreadNotificationCount > 0) {
                <span class="mj-tray-unread-pill">{{ summary.UnreadNotificationCount }}</span>
              }
            </div>
            <div class="mj-tray-list">
              @for (item of summary.RecentNotifications; track item.Id) {
                <button
                  type="button"
                  class="mj-tray-item"
                  (click)="OnOpenNotificationItem(item)"
                >
                  <span class="mj-tray-item-icon" aria-hidden="true">
                    <i [class]="item.Kind === 'approval' ? 'fa-solid fa-check-double' : 'fa-solid fa-bell'"></i>
                  </span>
                  <span class="mj-tray-item-text">
                    <span class="mj-tray-item-title">{{ item.Title }}</span>
                    @if (item.Subtitle) {
                      <span class="mj-tray-item-sub">{{ item.Subtitle }}</span>
                    }
                  </span>
                </button>
              } @empty {
                <div class="mj-tray-empty">
                  <i class="fa-regular fa-circle-check" aria-hidden="true"></i>
                  <span>All caught up — no pending approvals or unread alerts.</span>
                </div>
              }
            </div>
          </section>

          <footer class="mj-tray-footer">
            <button
              type="button"
              class="mj-tray-footer-primary"
              data-testid="tray-open-main-btn"
              (click)="OnOpenMainWindow()"
            >
              <i class="fa-solid fa-window-maximize" aria-hidden="true"></i>
              <span>Open Main Window</span>
            </button>
            <button
              type="button"
              class="mj-tray-footer-quit"
              data-testid="tray-quit-btn"
              (click)="OnQuit()"
            >
              <i class="fa-solid fa-power-off" aria-hidden="true"></i>
              <span>Quit</span>
            </button>
          </footer>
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

    .mj-tray-shell {
      width: 100%;
      height: 100%;
      padding: 6px;
      display: flex;
      background: transparent;
    }

    .mj-tray-card {
      width: 100%;
      height: 100%;
      border-radius: 14px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.24);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--mj-text-primary);
    }

    .mj-tray-header {
      padding: 12px 14px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-shrink: 0;
    }

    .mj-tray-brand {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }

    .mj-tray-mark {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      flex-shrink: 0;
    }

    .mj-tray-brand-text {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .mj-tray-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-tray-subtitle {
      font-size: 11px;
      color: var(--mj-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-tray-status {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 500;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
      flex-shrink: 0;
    }

    .mj-tray-status-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--mj-text-muted);
    }

    .mj-tray-status.status-connected .mj-tray-status-dot {
      background: var(--mj-status-success);
    }

    .mj-tray-status.status-offline .mj-tray-status-dot {
      background: var(--mj-status-warning);
    }

    .mj-tray-actions {
      padding: 12px 14px 10px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      flex-shrink: 0;
    }

    .mj-tray-primary-btn,
    .mj-tray-secondary-btn {
      height: 38px;
      padding: 0 10px;
      border-radius: 9px;
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      white-space: nowrap;
      cursor: pointer;
    }

    .mj-tray-primary-btn {
      border: none;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-tray-primary-btn:hover {
      background: var(--mj-brand-primary-hover);
    }

    .mj-tray-secondary-btn {
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
    }

    .mj-tray-secondary-btn:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-tray-inbox-btn {
      grid-column: 1 / -1;
      height: 34px;
    }

    .mj-tray-secondary-btn kbd {
      font-family: inherit;
      font-size: 10px;
      padding: 1px 4px;
      border-radius: 4px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
    }

    .mj-tray-live-banner {
      margin: 0 14px 8px;
      padding: 8px 10px;
      border-radius: 9px;
      background: var(--mj-status-success-bg);
      border: 1px solid var(--mj-status-success-border);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .mj-tray-live-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--mj-status-success);
      flex-shrink: 0;
    }

    .mj-tray-live-meta {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      font-size: 11px;
      color: var(--mj-status-success-text);
    }

    .mj-tray-mini-danger {
      width: 28px;
      height: 28px;
      border-radius: 7px;
      border: none;
      background: var(--mj-status-error);
      color: var(--mj-status-on-error);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .mj-tray-section {
      padding: 6px 14px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .mj-tray-section-grow {
      flex: 1;
      min-height: 0;
    }

    .mj-tray-section-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--mj-text-muted);
    }

    .mj-tray-link-btn {
      border: none;
      background: transparent;
      color: var(--mj-text-muted);
      cursor: pointer;
      font-size: 11px;
      padding: 2px 4px;
    }

    .mj-tray-link-btn:hover {
      color: var(--mj-text-primary);
    }

    .mj-tray-perm-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
    }

    .mj-tray-perm-chip {
      padding: 6px 8px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-secondary);
      font-size: 11px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 3px;
      cursor: pointer;
    }

    .mj-tray-perm-chip:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-tray-perm-chip.is-granted {
      border-color: var(--mj-status-success-border);
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
    }

    .mj-tray-perm-chip.is-denied {
      border-color: var(--mj-status-warning-border);
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
    }

    .mj-tray-perm-badge {
      font-size: 10px;
      font-weight: 600;
    }

    .mj-tray-unread-pill {
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      font-size: 10px;
      font-weight: 600;
    }

    .mj-tray-list {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .mj-tray-item {
      width: 100%;
      padding: 8px 9px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 9px;
      text-align: left;
      cursor: pointer;
    }

    .mj-tray-item:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-tray-item-icon {
      width: 26px;
      height: 26px;
      border-radius: 7px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      flex-shrink: 0;
    }

    .mj-tray-item-text {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }

    .mj-tray-item-title {
      font-size: 12px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-tray-item-sub {
      font-size: 11px;
      color: var(--mj-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-tray-empty {
      flex: 1;
      padding: 18px 12px;
      border-radius: 9px;
      border: 1px dashed var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-muted);
      font-size: 12px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      text-align: center;
      gap: 6px;
    }

    .mj-tray-footer {
      padding: 10px 14px;
      border-top: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
    }

    .mj-tray-footer-primary,
    .mj-tray-footer-quit {
      height: 32px;
      padding: 0 12px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
    }

    .mj-tray-footer-primary {
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
    }

    .mj-tray-footer-primary:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-tray-footer-quit {
      border: 1px solid var(--mj-border-subtle);
      background: transparent;
      color: var(--mj-text-secondary);
    }

    .mj-tray-footer-quit:hover {
      background: var(--mj-status-error-bg);
      border-color: var(--mj-status-error-border);
      color: var(--mj-status-error-text);
    }
  `],
})
export class DesktopTrayPopoverComponent implements OnInit {
  private readonly companion = inject(DesktopCompanionBridgeService);
  private readonly cdr = inject(ChangeDetectorRef);

  public readonly Summary$ = this.companion.CompanionSummary$;
  public readonly MiniBar$ = this.companion.MiniBarState$;
  public Permissions: DesktopMediaPermissionsView = {
    Platform: this.companion.Platform,
    Microphone: 'unknown',
    Camera: 'unknown',
    Screen: 'unknown',
  };

  public get ShortcutLabel(): string {
    return this.companion.Platform === 'darwin' ? '⌥Space' : 'Alt+Space';
  }

  public ngOnInit(): void {
    void this.companion.RefreshCompanionState();
    void this.RefreshPermissions();
  }

  public async RefreshPermissions(): Promise<void> {
    this.Permissions = await this.companion.GetAllPermissions();
    this.cdr.markForCheck();
  }

  public OnTalkToAgent(agentId?: string, agentName?: string): void {
    const brandName = this.companion.CurrentSummary.BrandDisplayName?.trim();
    void this.companion.StartVoiceCall({
      ...(agentId ? { AgentId: agentId } : {}),
      AgentName: agentName ?? (brandName ? `${brandName} Agent` : 'Workspace Agent'),
    });
  }

  public OnOpenInbox(): void {
    void this.companion.HideTrayPopover();
    void this.companion.SubmitQuickSummon({
      Route: 'explorer',
      AppSlug: 'inbox',
      WebPath: '/app/inbox',
    });
  }

  public OnOpenQuickSummon(): void {
    void this.companion.HideTrayPopover();
    void this.companion.ToggleQuickSummon(false);
  }

  public async OnPermissionClick(kind: 'microphone' | 'camera' | 'screen'): Promise<void> {
    if (kind === 'screen') {
      await this.companion.OpenSystemPreferences('screen');
    } else {
      const current = kind === 'microphone' ? this.Permissions.Microphone : this.Permissions.Camera;
      if (current === 'denied' || current === 'restricted') {
        const pane: DesktopSystemPreferencesPane = kind;
        await this.companion.OpenSystemPreferences(pane);
      } else {
        await this.companion.AskForMediaAccess(kind);
      }
    }
    await this.RefreshPermissions();
  }

  public OnOpenNotificationItem(item: CompanionRecentItem): void {
    void this.companion.HideTrayPopover();
    void this.companion.SubmitQuickSummon({
      ...(item.ConversationId ? { ConversationId: item.ConversationId, Route: 'chat' } : {}),
      ...(item.EntityName ? { EntityName: item.EntityName, Route: 'explorer' } : {}),
      ...(item.RecordKey ? { RecordKey: item.RecordKey } : {}),
    });
  }

  public OnHangUp(): void {
    void this.companion.SendMiniBarAction('hang-up');
  }

  public OnOpenMainWindow(): void {
    void this.companion.HideTrayPopover();
    void this.companion.OpenMainWindow();
  }

  public OnQuit(): void {
    void this.companion.QuitApp();
  }

  public FormatHost(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  }

  public FormatConnectionLabel(status: string): string {
    switch (status) {
      case 'connected':
        return 'Connected';
      case 'connecting':
        return 'Connecting';
      case 'offline':
        return 'Offline';
      default:
        return 'Ready';
    }
  }

  public FormatPermLabel(status: DesktopMediaAccessStatus): string {
    switch (status) {
      case 'granted':
        return 'Allowed';
      case 'denied':
        return 'Blocked';
      case 'restricted':
        return 'Restricted';
      case 'not-determined':
        return 'Ask';
      default:
        return 'Check';
    }
  }
}
