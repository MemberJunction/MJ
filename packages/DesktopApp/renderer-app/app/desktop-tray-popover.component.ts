import { AsyncPipe } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  HostListener,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { Subscription } from 'rxjs';
import type {
  DesktopMediaAccessStatus,
  DesktopSystemPreferencesPane,
} from '../../src/contracts/electron-host';
import type { CompanionRecentItem } from '../../src/main/desktop-companion-windows';
import {
  FormatTrayNotificationPreview,
  ResolveTrayNotificationBadges,
  ResolveTrayNotificationIcon,
  ResolveTrayNotificationNavigation,
  SanitizeTrayAccentColor,
  type TrayNotificationBadge,
} from '../../src/main/tray-notification-helpers';
import {
  DesktopCompanionBridgeService,
  type DesktopMediaPermissionsView,
  type DesktopResidentSettingsView,
} from './desktop-companion-bridge.service';
import { DesktopBrandLogoComponent } from './desktop-brand-logo.component';

/**
 * Anchored Menu-Bar / System Tray Companion Popover (`app://mj-shell/tray.html`).
 * Renders a single-surface rounded card filling 100% of the transparent BrowserWindow bounds
 * with live connection status, 1-click Talk to Agent & Quick Summon actions, a compact inline
 * media permissions status strip, notifications list with relative timestamps and unread dots,
 * and clean Inbox / Open Main Window / Quit footer controls.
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

          <div class="mj-tray-perm-strip" data-testid="tray-media-permissions">
            <span class="mj-tray-perm-strip-label">Media</span>
            <div class="mj-tray-perm-pills">
              <button
                type="button"
                class="mj-tray-perm-pill"
                [class.is-granted]="Permissions.Microphone === 'granted'"
                [class.is-denied]="Permissions.Microphone === 'denied' || Permissions.Microphone === 'restricted'"
                [title]="'Microphone: ' + FormatPermLabel(Permissions.Microphone)"
                (click)="OnPermissionClick('microphone')"
              >
                <span class="mj-tray-perm-dot" aria-hidden="true"></span>
                <i class="fa-solid fa-microphone" aria-hidden="true"></i>
                <span>Mic</span>
              </button>
              <button
                type="button"
                class="mj-tray-perm-pill"
                [class.is-granted]="Permissions.Camera === 'granted'"
                [class.is-denied]="Permissions.Camera === 'denied' || Permissions.Camera === 'restricted'"
                [title]="'Camera: ' + FormatPermLabel(Permissions.Camera)"
                (click)="OnPermissionClick('camera')"
              >
                <span class="mj-tray-perm-dot" aria-hidden="true"></span>
                <i class="fa-solid fa-video" aria-hidden="true"></i>
                <span>Cam</span>
              </button>
              <button
                type="button"
                class="mj-tray-perm-pill"
                [class.is-granted]="Permissions.Screen === 'granted'"
                [class.is-denied]="Permissions.Screen === 'denied' || Permissions.Screen === 'restricted'"
                [title]="'Screen Recording: ' + FormatPermLabel(Permissions.Screen)"
                (click)="OnPermissionClick('screen')"
              >
                <span class="mj-tray-perm-dot" aria-hidden="true"></span>
                <i class="fa-solid fa-display" aria-hidden="true"></i>
                <span>Screen</span>
              </button>
            </div>
            <button
              type="button"
              class="mj-tray-icon-btn"
              title="Refresh media permissions"
              aria-label="Refresh media permissions"
              (click)="RefreshPermissions()"
            >
              <i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>
            </button>
          </div>

          <section class="mj-tray-section mj-tray-section-grow">
            <div class="mj-tray-section-header">
              <div class="mj-tray-section-header-left">
                <span>Notifications</span>
                @if (summary.UnreadNotificationCount > 0) {
                  <span class="mj-tray-unread-pill" data-testid="tray-unread-count">{{ summary.UnreadNotificationCount }}</span>
                }
              </div>
              <div class="mj-tray-section-header-right">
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
                  <div
                    class="mj-tray-item-row is-needs-action"
                    [class.is-unread]="IsItemUnread(item)"
                    [class.is-read]="item.IsUnread === false"
                    data-testid="tray-notification-row"
                  >
                    <button
                      type="button"
                      class="mj-tray-item"
                      [attr.aria-label]="GetNotificationAriaLabel(item, NowMs)"
                      (click)="OnOpenNotificationItem(item)"
                    >
                      <span
                        class="mj-tray-unread-dot"
                        [class.is-visible]="IsItemUnread(item)"
                        aria-hidden="true"
                      ></span>
                      <span
                        class="mj-tray-item-icon is-needs-action"
                        [attr.data-priority]="GetItemPriorityAttr(item)"
                        [attr.data-has-type-color]="GetAccentColor(item) ? 'true' : null"
                        [style.--mj-notif-type-color]="GetAccentColor(item)"
                        data-testid="tray-item-icon"
                        aria-hidden="true"
                      >
                        <i [class]="GetItemIcon(item)"></i>
                      </span>
                      <span class="mj-tray-item-text">
                        <span class="mj-tray-item-head">
                          <span class="mj-tray-item-title">{{ item.Title }}</span>
                          @if (FormatRelativeTime(item.CreatedAt, NowMs); as relTime) {
                            <span class="mj-tray-item-time" data-testid="tray-item-time">{{ relTime }}</span>
                          }
                        </span>
                        @if (GetItemBadges(item); as badges) {
                          @if (badges.length > 0) {
                            <span class="mj-tray-item-badges" data-testid="tray-item-badges">
                              @for (badge of badges; track badge.Label) {
                                <span class="mj-tray-item-badge" [attr.data-tone]="badge.Tone">
                                  @if (badge.IconClass) {
                                    <i [class]="badge.IconClass" aria-hidden="true"></i>
                                  }
                                  <span>{{ badge.Label }}</span>
                                </span>
                              }
                            </span>
                          }
                        }
                        @if (FormatPreview(item.Subtitle); as preview) {
                          <span class="mj-tray-item-sub" data-testid="tray-item-preview">{{ preview }}</span>
                        }
                      </span>
                    </button>
                    @if (IsItemUnread(item) && item.NotificationId) {
                      <button
                        type="button"
                        class="mj-tray-mark-read-btn"
                        title="Mark as read"
                        [attr.aria-label]="'Mark ' + item.Title + ' as read'"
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
                  <div
                    class="mj-tray-item-row"
                    [class.is-unread]="IsItemUnread(item)"
                    [class.is-read]="item.IsUnread === false"
                    data-testid="tray-notification-row"
                  >
                    <button
                      type="button"
                      class="mj-tray-item"
                      [attr.aria-label]="GetNotificationAriaLabel(item, NowMs)"
                      (click)="OnOpenNotificationItem(item)"
                    >
                      <span
                        class="mj-tray-unread-dot"
                        [class.is-visible]="IsItemUnread(item)"
                        aria-hidden="true"
                      ></span>
                      <span
                        class="mj-tray-item-icon"
                        [attr.data-priority]="GetItemPriorityAttr(item)"
                        [attr.data-has-type-color]="GetAccentColor(item) ? 'true' : null"
                        [style.--mj-notif-type-color]="GetAccentColor(item)"
                        data-testid="tray-item-icon"
                        aria-hidden="true"
                      >
                        <i [class]="GetItemIcon(item)"></i>
                      </span>
                      <span class="mj-tray-item-text">
                        <span class="mj-tray-item-head">
                          <span class="mj-tray-item-title">{{ item.Title }}</span>
                          @if (FormatRelativeTime(item.CreatedAt, NowMs); as relTime) {
                            <span class="mj-tray-item-time" data-testid="tray-item-time">{{ relTime }}</span>
                          }
                        </span>
                        @if (GetItemBadges(item); as badges) {
                          @if (badges.length > 0) {
                            <span class="mj-tray-item-badges" data-testid="tray-item-badges">
                              @for (badge of badges; track badge.Label) {
                                <span class="mj-tray-item-badge" [attr.data-tone]="badge.Tone">
                                  @if (badge.IconClass) {
                                    <i [class]="badge.IconClass" aria-hidden="true"></i>
                                  }
                                  <span>{{ badge.Label }}</span>
                                </span>
                              }
                            </span>
                          }
                        }
                        @if (FormatPreview(item.Subtitle); as preview) {
                          <span class="mj-tray-item-sub" data-testid="tray-item-preview">{{ preview }}</span>
                        }
                      </span>
                    </button>
                    @if (IsItemUnread(item) && item.NotificationId) {
                      <button
                        type="button"
                        class="mj-tray-mark-read-btn"
                        title="Mark as read"
                        [attr.aria-label]="'Mark ' + item.Title + ' as read'"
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
            <div class="mj-tray-footer-left">
              <button
                type="button"
                class="mj-tray-footer-primary"
                data-testid="tray-open-main-btn"
                (click)="OnOpenMainWindow()"
              >
                <i class="fa-solid fa-window-maximize" aria-hidden="true"></i>
                <span>Open Main Window</span>
              </button>
              @if (summary.InboxAvailable !== false) {
                <button
                  type="button"
                  class="mj-tray-footer-secondary"
                  title="View all notifications in Unified Inbox"
                  data-testid="tray-inbox-btn"
                  (click)="OnOpenInbox()"
                >
                  <i class="fa-solid fa-inbox" aria-hidden="true"></i>
                  <span>Open Inbox</span>
                </button>
              }
            </div>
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
      margin: 0;
      padding: 0;
      background: transparent;
      overflow: hidden;
    }

    .mj-tray-shell {
      width: 100%;
      height: 100%;
      margin: 0;
      padding: 0;
      display: flex;
      background: transparent;
      overflow: hidden;
    }

    .mj-tray-card {
      width: 100%;
      height: 100%;
      border-radius: 12px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      box-shadow: none;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--mj-text-primary);
    }

    /* Suppress automatic/initial focus outlines on window show; show crisp ring only on keyboard navigation */
    .mj-tray-card button:focus:not(:focus-visible),
    .mj-tray-card input:focus:not(:focus-visible) {
      outline: none;
      box-shadow: none;
    }

    .mj-tray-card button:focus-visible,
    .mj-tray-card input:focus-visible {
      outline: 2px solid var(--mj-brand-primary);
      outline-offset: 1px;
    }

    .mj-tray-header {
      padding: 11px 14px;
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

    .mj-tray-brand-text {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .mj-tray-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
      line-height: 1.25;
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
      padding: 10px 14px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      flex-shrink: 0;
    }

    .mj-tray-primary-btn,
    .mj-tray-secondary-btn {
      height: 36px;
      padding: 0 10px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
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
      flex-shrink: 0;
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

    /* Compact single-line Media Permissions status strip */
    .mj-tray-perm-strip {
      padding: 6px 14px;
      border-top: 1px solid var(--mj-border-subtle);
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
    }

    .mj-tray-perm-strip-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .mj-tray-perm-pills {
      display: flex;
      align-items: center;
      gap: 6px;
      flex: 1;
      min-width: 0;
    }

    .mj-tray-perm-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 24px;
      padding: 0 8px;
      border-radius: 999px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-secondary);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
    }

    .mj-tray-perm-pill:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-tray-perm-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .mj-tray-perm-pill.is-granted {
      border-color: var(--mj-status-success-border);
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
    }

    .mj-tray-perm-pill.is-granted .mj-tray-perm-dot {
      background: var(--mj-status-success);
    }

    .mj-tray-perm-pill.is-denied {
      border-color: var(--mj-status-warning-border);
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
    }

    .mj-tray-perm-pill.is-denied .mj-tray-perm-dot {
      background: var(--mj-status-warning);
    }

    .mj-tray-icon-btn {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      border: none;
      background: transparent;
      color: var(--mj-text-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      cursor: pointer;
      flex-shrink: 0;
    }

    .mj-tray-icon-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-tray-section {
      padding: 8px 14px 6px;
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
      flex-shrink: 0;
    }

    .mj-tray-section-header-left,
    .mj-tray-section-header-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .mj-tray-link-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: none;
      background: transparent;
      color: var(--mj-text-muted);
      cursor: pointer;
      font-size: 11px;
      font-weight: 500;
      padding: 3px 6px;
      border-radius: 5px;
      white-space: nowrap;
      text-transform: none;
      letter-spacing: 0;
    }

    .mj-tray-link-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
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
    }

    .mj-tray-group-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--mj-text-muted);
      padding: 4px 2px 3px;
    }

    .mj-tray-item-row {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 2px 0;
      border-bottom: 1px solid var(--mj-border-subtle);
    }

    .mj-tray-item-row:last-child {
      border-bottom: none;
    }

    .mj-tray-item {
      flex: 1;
      min-width: 0;
      padding: 7px 6px;
      border-radius: 7px;
      border: none;
      background: transparent;
      color: var(--mj-text-primary);
      display: flex;
      align-items: flex-start;
      gap: 8px;
      text-align: left;
      cursor: pointer;
    }

    .mj-tray-item:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-tray-unread-dot {
      width: 7px;
      height: 7px;
      margin-top: 10px;
      border-radius: 50%;
      background: transparent;
      flex-shrink: 0;
    }

    .mj-tray-unread-dot.is-visible {
      background: var(--mj-brand-primary);
    }

    .mj-tray-item-icon {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      flex-shrink: 0;
    }

    .mj-tray-item-row.is-needs-action .mj-tray-item-icon {
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
    }

    .mj-tray-item-icon[data-priority='high'] {
      background: var(--mj-status-error-bg);
      color: var(--mj-status-error-text);
    }

    .mj-tray-item-icon[data-has-type-color='true'] {
      background: color-mix(in srgb, var(--mj-notif-type-color) 14%, var(--mj-bg-surface));
      color: var(--mj-notif-type-color);
    }

    :host-context([data-theme='dark']) .mj-tray-item-icon[data-has-type-color='true'] {
      background: color-mix(in srgb, var(--mj-notif-type-color) 22%, var(--mj-bg-surface));
      color: color-mix(in srgb, var(--mj-notif-type-color) 62%, var(--mj-text-primary));
    }

    .mj-tray-item-row.is-read .mj-tray-item-icon:not([data-has-type-color='true']) {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
    }

    .mj-tray-item-row.is-read .mj-tray-item-icon[data-has-type-color='true'] {
      opacity: 0.72;
    }

    .mj-tray-item-text {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }

    .mj-tray-item-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
    }

    .mj-tray-item-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex: 1;
      min-width: 0;
    }

    .mj-tray-item-row.is-read .mj-tray-item-title {
      font-weight: 500;
      color: var(--mj-text-secondary);
    }

    .mj-tray-item-time {
      font-size: 10px;
      font-weight: 500;
      color: var(--mj-text-muted);
      white-space: nowrap;
      flex-shrink: 0;
    }

    .mj-tray-item-badges {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px;
      min-width: 0;
    }

    .mj-tray-item-badge {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      max-width: 130px;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 500;
      line-height: 1.4;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
      border: 1px solid var(--mj-border-subtle);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-tray-item-badge span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-tray-item-badge[data-tone='info'] {
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      border-color: color-mix(in srgb, var(--mj-brand-primary) 24%, transparent);
    }

    .mj-tray-item-badge[data-tone='danger'] {
      background: var(--mj-status-error-bg);
      color: var(--mj-status-error-text);
      border-color: var(--mj-status-error-border);
    }

    .mj-tray-item-badge[data-tone='warning'] {
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
      border-color: var(--mj-status-warning-border);
    }

    .mj-tray-item-badge[data-tone='success'] {
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
      border-color: var(--mj-status-success-border);
    }

    .mj-tray-item-sub {
      font-size: 11px;
      line-height: 1.35;
      color: var(--mj-text-muted);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      word-break: break-word;
    }

    .mj-tray-mark-read-btn {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--mj-text-muted);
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
      border-color: var(--mj-border-default);
    }

    .mj-tray-resident-bar {
      padding: 6px 14px;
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
      border-radius: 8px;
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
      padding: 9px 14px;
      border-top: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-shrink: 0;
    }

    .mj-tray-footer-left {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .mj-tray-footer-primary,
    .mj-tray-footer-secondary,
    .mj-tray-footer-quit {
      height: 30px;
      padding: 0 10px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      white-space: nowrap;
    }

    .mj-tray-footer-primary {
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
    }

    .mj-tray-footer-primary:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-tray-footer-secondary {
      border: 1px solid var(--mj-border-subtle);
      background: transparent;
      color: var(--mj-text-secondary);
    }

    .mj-tray-footer-secondary:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
      border-color: var(--mj-border-default);
    }

    .mj-tray-footer-quit {
      border: 1px solid transparent;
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
export class DesktopTrayPopoverComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly companion = inject(DesktopCompanionBridgeService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly subscriptions = new Subscription();
  private lastInputWasKeyboard = false;

  public readonly Summary$ = this.companion.CompanionSummary$;
  public readonly MiniBar$ = this.companion.MiniBarState$;
  public NowMs: number = Date.now();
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
    return Number.isFinite(ts) && ts > this.NowMs;
  }

  public get ShortcutLabel(): string {
    return this.companion.Platform === 'darwin' ? '⌥Space' : 'Alt+Space';
  }

  public ngOnInit(): void {
    this.subscriptions.add(
      this.Summary$.subscribe(() => {
        this.NowMs = Date.now();
        this.cdr.markForCheck();
      })
    );
    void this.companion.RefreshCompanionState();
    void this.RefreshPermissions();
    void this.RefreshResidentSettings();
  }

  public ngAfterViewInit(): void {
    this.clearInitialProgrammaticFocus();
  }

  public ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  @HostListener('window:keydown')
  public OnWindowKeyDown(): void {
    this.lastInputWasKeyboard = true;
  }

  @HostListener('window:mousedown')
  public OnWindowMouseDown(): void {
    this.lastInputWasKeyboard = false;
  }

  @HostListener('window:blur')
  public OnWindowBlur(): void {
    this.lastInputWasKeyboard = false;
  }

  @HostListener('window:focus')
  public OnWindowFocus(): void {
    this.NowMs = Date.now();
    this.clearInitialProgrammaticFocus();
    this.cdr.markForCheck();
  }

  public IsItemUnread(item: CompanionRecentItem): boolean {
    return item.IsUnread === true;
  }

  public GetItemIcon(item: CompanionRecentItem): string {
    return ResolveTrayNotificationIcon(item);
  }

  public GetAccentColor(item: CompanionRecentItem): string | null {
    return SanitizeTrayAccentColor(item.AccentColor);
  }

  public GetItemPriorityAttr(item: CompanionRecentItem): string {
    return (item.Priority ?? 'Normal').toLowerCase();
  }

  public GetItemBadges(item: CompanionRecentItem): readonly TrayNotificationBadge[] {
    return ResolveTrayNotificationBadges(item);
  }

  public FormatPreview(subtitle?: string): string {
    return FormatTrayNotificationPreview(subtitle);
  }

  public GetNotificationAriaLabel(item: CompanionRecentItem, nowMs: number = this.NowMs): string {
    const statePrefix =
      item.IsUnread === true ? 'Unread: ' : item.IsUnread === false ? 'Read: ' : '';
    const relTime = this.FormatRelativeTime(item.CreatedAt, nowMs);
    const source = item.SourceLabel || item.ChannelLabel || item.CategoryLabel;
    const preview = this.FormatPreview(item.Subtitle);
    const parts = [
      `${statePrefix}${item.Title}`,
      ...(source ? [source] : []),
      ...(preview ? [preview] : []),
      ...(relTime ? [relTime] : []),
    ];
    return parts.join(' — ');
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
    if (item.NotificationId) {
      void this.companion.MarkNotificationRead(item.NotificationId);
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
    this.blurActiveElement();
    void this.companion.HideTrayPopover();
    void this.companion.SubmitQuickSummon({
      Route: 'explorer',
      AppSlug: 'inbox',
      WebPath: '/app/inbox',
    });
  }

  public OnOpenQuickSummon(): void {
    this.blurActiveElement();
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
    this.blurActiveElement();
    void this.companion.HideTrayPopover();
    const notificationId = item.NotificationId ?? (item.Kind === 'notification' ? item.Id : undefined);
    if (this.IsItemUnread(item) && notificationId) {
      void this.companion.MarkNotificationRead(notificationId);
    }
    const navPayload = ResolveTrayNotificationNavigation(item);
    void this.companion.SubmitQuickSummon({ ...navPayload });
  }

  public OnHangUp(): void {
    void this.companion.SendMiniBarAction('hang-up');
  }

  public OnOpenMainWindow(): void {
    this.blurActiveElement();
    void this.companion.HideTrayPopover();
    void this.companion.OpenMainWindow();
  }

  public OnQuit(): void {
    this.blurActiveElement();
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

  /** Formats an ISO timestamp into a compact relative label (`Just now`, `2m ago`, `1h ago`, `3d ago`). */
  public FormatRelativeTime(iso?: string, nowMs: number = Date.now()): string {
    if (!iso) {
      return '';
    }
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) {
      return '';
    }
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (diffSec < 60) {
      return 'Just now';
    }
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) {
      return `${diffMin}m ago`;
    }
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) {
      return `${diffHours}h ago`;
    }
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 30) {
      return `${diffDays}d ago`;
    }
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  private clearInitialProgrammaticFocus(): void {
    if (typeof document === 'undefined' || this.lastInputWasKeyboard) {
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !active.matches(':focus-visible')) {
      active.blur();
    }
  }

  private blurActiveElement(): void {
    if (typeof document === 'undefined') {
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      active.blur();
    }
  }
}
