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
  type DesktopResidentSettingsView,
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
              <span>Notifications</span>
              <div class="mj-tray-section-header-right">
                @if (summary.UnreadNotificationCount > 0) {
                  <span class="mj-tray-unread-pill" data-testid="tray-unread-count">{{ summary.UnreadNotificationCount }}</span>
                }
                <button
                  type="button"
                  class="mj-tray-link-btn"
                  [title]="IsNotificationsPaused ? 'Resume OS notifications' : 'Pause OS notifications for 1 hour'"
                  data-testid="tray-pause-toggle-btn"
                  (click)="OnTogglePauseOneHour()"
                >
                  <i [class]="IsNotificationsPaused ? 'fa-solid fa-bell-slash' : 'fa-regular fa-clock'" aria-hidden="true"></i>
                  <span>{{ IsNotificationsPaused ? 'Paused' : 'Pause 1h' }}</span>
                </button>
              </div>
            </div>
            <div class="mj-tray-list">
              @if (GetNeedsYouItems(summary.RecentNotifications).length > 0) {
                <div class="mj-tray-group-label" data-testid="tray-needs-you-header">Needs you</div>
                @for (item of GetNeedsYouItems(summary.RecentNotifications); track item.Id) {
                  <div class="mj-tray-item-row is-needs-action" [class.is-unread]="item.IsUnread !== false">
                    <button
                      type="button"
                      class="mj-tray-item"
                      (click)="OnOpenNotificationItem(item)"
                    >
                      <span class="mj-tray-item-icon is-needs-action" aria-hidden="true">
                        <i [class]="item.Kind === 'approval' ? 'fa-solid fa-check-double' : 'fa-solid fa-circle-exclamation'"></i>
                      </span>
                      <span class="mj-tray-item-text">
                        <span class="mj-tray-item-title">{{ item.Title }}</span>
                        @if (item.Subtitle) {
                          <span class="mj-tray-item-sub">{{ item.Subtitle }}</span>
                        }
                      </span>
                    </button>
                    @if (item.IsUnread !== false && (item.NotificationId || item.Id)) {
                      <button
                        type="button"
                        class="mj-tray-mark-read-btn"
                        title="Mark as read"
                        data-testid="tray-mark-read-btn"
                        (click)="OnMarkItemRead($event, item)"
                      >
                        <i class="fa-solid fa-check" aria-hidden="true"></i>
                      </button>
                    }
                  </div>
                }
              }
              @if (GetRecentItems(summary.RecentNotifications).length > 0) {
                @if (GetNeedsYouItems(summary.RecentNotifications).length > 0) {
                  <div class="mj-tray-group-label">Recent</div>
                }
                @for (item of GetRecentItems(summary.RecentNotifications); track item.Id) {
                  <div class="mj-tray-item-row" [class.is-unread]="item.IsUnread !== false">
                    <button
                      type="button"
                      class="mj-tray-item"
                      (click)="OnOpenNotificationItem(item)"
                    >
                      <span class="mj-tray-item-icon" aria-hidden="true">
                        <i class="fa-solid fa-bell"></i>
                      </span>
                      <span class="mj-tray-item-text">
                        <span class="mj-tray-item-title">{{ item.Title }}</span>
                        @if (item.Subtitle) {
                          <span class="mj-tray-item-sub">{{ item.Subtitle }}</span>
                        }
                      </span>
                    </button>
                    @if (item.IsUnread !== false && (item.NotificationId || item.Id)) {
                      <button
                        type="button"
                        class="mj-tray-mark-read-btn"
                        title="Mark as read"
                        data-testid="tray-mark-read-btn"
                        (click)="OnMarkItemRead($event, item)"
                      >
                        <i class="fa-solid fa-check" aria-hidden="true"></i>
                      </button>
                    }
                  </div>
                }
              }
              @if (summary.RecentNotifications.length === 0) {
                <div class="mj-tray-empty">
                  <i class="fa-regular fa-circle-check" aria-hidden="true"></i>
                  <span>All caught up — no pending approvals or unread alerts.</span>
                </div>
              }
            </div>
          </section>

          <section class="mj-tray-resident-bar" data-testid="tray-resident-controls">
            <label class="mj-tray-toggle-label">
              <input
                type="checkbox"
                data-testid="tray-launch-at-login-checkbox"
                [checked]="ResidentSettings.LaunchAtLogin"
                (change)="OnToggleLaunchAtLogin($event)"
              />
              <span>Start at login</span>
            </label>
            <label class="mj-tray-toggle-label">
              <input
                type="checkbox"
                data-testid="tray-keep-running-checkbox"
                [checked]="ResidentSettings.KeepRunningInBackground"
                (change)="OnToggleKeepRunning($event)"
              />
              <span>Keep in tray</span>
            </label>
            <button
              type="button"
              class="mj-tray-link-btn"
              title="Open OS Notification Settings"
              data-testid="tray-os-notif-settings-btn"
              (click)="OnOpenNotificationSettings()"
            >
              <i class="fa-solid fa-sliders" aria-hidden="true"></i>
              <span>OS Alerts</span>
            </button>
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

    .mj-tray-section-header-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .mj-tray-group-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--mj-text-muted);
      padding: 4px 2px 2px;
    }

    .mj-tray-item-row {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .mj-tray-item-row .mj-tray-item {
      flex: 1;
      min-width: 0;
    }

    .mj-tray-item-row.is-needs-action .mj-tray-item-icon {
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
    }

    .mj-tray-mark-read-btn {
      width: 26px;
      height: 26px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-secondary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      font-size: 11px;
    }

    .mj-tray-mark-read-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
    }

    .mj-tray-resident-bar {
      padding: 7px 14px;
      border-top: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
      font-size: 11px;
      color: var(--mj-text-secondary);
    }

    .mj-tray-toggle-label {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
      user-select: none;
    }

    .mj-tray-toggle-label input {
      accent-color: var(--mj-brand-primary);
      cursor: pointer;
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
  public ResidentSettings: DesktopResidentSettingsView = {
    KeepRunningInBackground: true,
    LaunchAtLogin: false,
    WindowsTrayNoticeShown: false,
    PausedUntilIso: null,
  };

  public get IsNotificationsPaused(): boolean {
    if (!this.ResidentSettings.PausedUntilIso) {
      return false;
    }
    const ts = Date.parse(this.ResidentSettings.PausedUntilIso);
    return Number.isFinite(ts) && ts > Date.now();
  }

  public get ShortcutLabel(): string {
    return this.companion.Platform === 'darwin' ? '⌥Space' : 'Alt+Space';
  }

  public ngOnInit(): void {
    void this.companion.RefreshCompanionState();
    void this.RefreshPermissions();
    void this.RefreshResidentSettings();
  }

  public async RefreshPermissions(): Promise<void> {
    this.Permissions = await this.companion.GetAllPermissions();
    this.cdr.markForCheck();
  }

  public async RefreshResidentSettings(): Promise<void> {
    this.ResidentSettings = await this.companion.GetResidentSettings();
    this.cdr.markForCheck();
  }

  public GetNeedsYouItems(items: readonly CompanionRecentItem[]): readonly CompanionRecentItem[] {
    return items.filter((item) => item.NeedsAction === true || item.Kind === 'approval');
  }

  public GetRecentItems(items: readonly CompanionRecentItem[]): readonly CompanionRecentItem[] {
    return items.filter((item) => item.NeedsAction !== true && item.Kind !== 'approval');
  }

  public async OnTogglePauseOneHour(): Promise<void> {
    const ONE_HOUR_MS = 60 * 60 * 1000; // 1-hour notification pause matching Tray context menu and Notification Preferences
    const nextIso = this.IsNotificationsPaused ? null : new Date(Date.now() + ONE_HOUR_MS).toISOString();
    this.ResidentSettings = await this.companion.SetResidentSettings({ PausedUntilIso: nextIso });
    this.cdr.markForCheck();
  }

  public async OnToggleLaunchAtLogin(event: Event): Promise<void> {
    const checked = (event.target as HTMLInputElement).checked;
    this.ResidentSettings = await this.companion.SetResidentSettings({ LaunchAtLogin: checked });
    this.cdr.markForCheck();
  }

  public async OnToggleKeepRunning(event: Event): Promise<void> {
    const checked = (event.target as HTMLInputElement).checked;
    this.ResidentSettings = await this.companion.SetResidentSettings({ KeepRunningInBackground: checked });
    this.cdr.markForCheck();
  }

  public async OnOpenNotificationSettings(): Promise<void> {
    await this.companion.OpenNotificationSettings();
  }

  public OnMarkItemRead(event: Event, item: CompanionRecentItem): void {
    event.stopPropagation();
    const notificationId = item.NotificationId ?? item.Id;
    if (notificationId) {
      void this.companion.MarkNotificationRead(notificationId);
    }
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
    const notificationId = item.NotificationId ?? (item.Kind === 'notification' ? item.Id : undefined);
    if (item.InboxPath) {
      void this.companion.SubmitQuickSummon({
        Route: 'explorer',
        AppSlug: 'inbox',
        WebPath: item.InboxPath,
        ...(notificationId ? { NotificationId: notificationId } : {}),
      });
      return;
    }
    if (notificationId) {
      void this.companion.SubmitQuickSummon({
        Route: 'explorer',
        AppSlug: 'inbox',
        NotificationId: notificationId,
        WebPath: `/app/inbox?notification=${encodeURIComponent(notificationId)}`,
      });
      return;
    }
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
