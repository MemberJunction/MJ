import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import type { PublicAuthProviderInfo } from '@memberjunction/core';
import type { SupportPermissionLevel } from '@memberjunction/ai-control-security-core';
import { HasInboxApplication } from '../../src/main/desktop-quick-summon-presets';
import { DesktopBrandLogoComponent } from './desktop-brand-logo.component';
import { DesktopCompanionBridgeService } from './desktop-companion-bridge.service';
import { DesktopConnectScreenComponent } from './desktop-connect-screen.component';
import { DesktopControlBorderOverlayComponent } from './desktop-control-border-overlay.component';
import { DesktopControlBridgeService } from './desktop-control-bridge.service';
import { DesktopControlConsentModalComponent } from './desktop-control-consent-modal.component';
import { DesktopControlHudComponent } from './desktop-control-hud.component';
import { DesktopHardUpdateModalComponent } from './desktop-hard-update-modal.component';
import { DesktopPinnedWidgetComponent } from './desktop-pinned-widget.component';
import { DesktopQuickSummonComponent } from './desktop-quick-summon.component';
import { DesktopRealtimeMiniBarComponent } from './desktop-realtime-minibar.component';
import { DesktopScreenPickerModalComponent } from './desktop-screen-picker-modal.component';
import {
  DesktopShellStateService,
  type DesktopShellViewState,
} from './desktop-shell-state.service';
import { DesktopTrayPopoverComponent } from './desktop-tray-popover.component';

/** Surface mode mounted by the bundled `app://mj-shell` Angular application. */
export type DesktopWindowSurfaceMode =
  | 'main'
  | 'quick-summon'
  | 'tray'
  | 'mini-bar'
  | 'widget'
  | 'control-border'
  | 'control-hud'
  | 'control-consent';

/**
 * Root Angular 21 component for the lean MemberJunction Desktop local shell (`app://mj-shell/index.html`).
 *
 * Orchestrates:
 * - Minimal frameless drag strip / brand header for the local Workspace Picker / Connect Screen
 * - Pre-auth Workspace Picker & Server Connection (`GET /auth/login-screen` + `safeStorage`)
 * - Companion overlays (`quick-summon`, `tray`, `mini-bar`, `widget`)
 * - Tamper-proof security surfaces (`control-border`, `control-hud`, `control-consent`,
 *   screen picker modal, hard-update gate modal)
 *
 * Authenticated Explorer workspaces and tear-off windows run directly on the validated
 * MJ Explorer origin via Electron's Connected Explorer host.
 */
@Component({
  selector: 'mj-desktop-shell-app',
  standalone: true,
  imports: [
    AsyncPipe,
    DesktopBrandLogoComponent,
    DesktopConnectScreenComponent,
    DesktopQuickSummonComponent,
    DesktopTrayPopoverComponent,
    DesktopRealtimeMiniBarComponent,
    DesktopPinnedWidgetComponent,
    DesktopScreenPickerModalComponent,
    DesktopControlConsentModalComponent,
    DesktopControlBorderOverlayComponent,
    DesktopControlHudComponent,
    DesktopHardUpdateModalComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (SurfaceMode) {
      @case ('quick-summon') {
        <mj-desktop-quick-summon></mj-desktop-quick-summon>
      }
      @case ('tray') {
        <mj-desktop-tray-popover></mj-desktop-tray-popover>
      }
      @case ('mini-bar') {
        <mj-desktop-realtime-minibar></mj-desktop-realtime-minibar>
      }
      @case ('widget') {
        <mj-desktop-pinned-widget [PlacementId]="WidgetPlacementId"></mj-desktop-pinned-widget>
      }
      @case ('control-border') {
        @if (ControlBridge.CurrentState.MdmDesktopControlPermitted) {
          <mj-desktop-control-border-overlay></mj-desktop-control-border-overlay>
        }
      }
      @case ('control-hud') {
        @if (ControlBridge.CurrentState.MdmDesktopControlPermitted) {
          <mj-desktop-control-hud></mj-desktop-control-hud>
        }
      }
      @case ('control-consent') {
        @if (PendingControlConsent$ | async; as pendingLease) {
          <div class="mj-desk-standalone-consent" [attr.data-theme]="StandaloneTheme">
            <mj-desktop-control-consent-modal
              [Lease]="pendingLease"
              [Standalone]="true"
              [MdmPermissionCeiling]="ControlBridge.CurrentState.MdmPermissionCeiling"
              [MdmMaxLeaseDurationMs]="ControlBridge.CurrentState.MdmMaxLeaseDurationMs"
              [Platform]="ControlBridge.CurrentState.Platform"
              (Approved)="OnControlConsentApproved($event)"
              (Denied)="OnControlConsentDenied($event)"
            ></mj-desktop-control-consent-modal>
          </div>
        }
      }
      @default {
        @if (State$ | async; as state) {
          <div
            class="mj-desk-root"
            [attr.data-theme]="state.Theme"
            [attr.data-platform]="state.Platform"
            [attr.data-electron]="state.IsElectron ? 'true' : 'false'"
            [attr.data-connection-status]="state.ConnectionStatus"
            [attr.data-tearoff]="state.IsTearOffWindow ? 'true' : 'false'"
            [attr.data-workspace-picker]="state.IsWorkspacePickerMode ? 'true' : 'false'"
            data-testid="desktop-shell-root"
          >
            <header
              class="mj-desk-header mj-desk-drag-region"
              [class.platform-darwin]="state.Platform === 'darwin'"
              data-testid="desktop-titlebar"
            >
              <div class="mj-desk-header-left">
                <mj-desktop-brand-logo
                  [Logos]="state.EffectiveLogos"
                  [Theme]="state.Theme"
                  [DisplayName]="GetBrandTitle(state)"
                  [BrandSlug]="state.BrandConfig?.slug ?? null"
                  Size="sm"
                ></mj-desktop-brand-logo>
                <span class="mj-desk-header-title" data-testid="desktop-app-title">
                  {{ GetBrandTitle(state) }}
                </span>
                <span
                  class="mj-desk-status-pill"
                  [class.status-connected]="state.ConnectionStatus === 'connected'"
                  [class.status-offline]="state.ConnectionStatus === 'offline' || state.IsOffline"
                  data-testid="desktop-connection-badge"
                >
                  <span class="mj-desk-status-dot" aria-hidden="true"></span>
                  @switch (state.ConnectionStatus) {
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

              <div class="mj-desk-header-right mj-desk-no-drag">
                @if (state.UpdateSnapshot && state.UpdateSnapshot.status === 'ready-to-apply') {
                  <button
                    type="button"
                    class="mj-desk-pill-btn mj-desk-update-pill"
                    data-testid="desktop-update-pill"
                    (click)="OnApplyUpdate()"
                  >
                    <i class="fa-solid fa-arrow-up-from-bracket" aria-hidden="true"></i>
                    <span>Update ready — Restart</span>
                  </button>
                }

                <button
                  type="button"
                  class="mj-desk-icon-btn"
                  [title]="state.Theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'"
                  [attr.aria-label]="state.Theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'"
                  data-testid="desktop-theme-toggle"
                  (click)="OnToggleTheme()"
                >
                  @if (state.Theme === 'dark') {
                    <i class="fa-solid fa-sun" aria-hidden="true"></i>
                  } @else {
                    <i class="fa-solid fa-moon" aria-hidden="true"></i>
                  }
                </button>

                @if (state.Platform !== 'darwin') {
                  <div class="mj-desk-win-controls" role="group" aria-label="Window controls">
                    <button
                      type="button"
                      class="mj-desk-win-btn"
                      title="Minimize"
                      aria-label="Minimize window"
                      data-testid="window-btn-minimize"
                      (click)="OnMinimize()"
                    >
                      <i class="fa-solid fa-minus" aria-hidden="true"></i>
                    </button>
                    <button
                      type="button"
                      class="mj-desk-win-btn"
                      [title]="state.IsMaximized ? 'Restore' : 'Maximize'"
                      [attr.aria-label]="state.IsMaximized ? 'Restore window' : 'Maximize window'"
                      data-testid="window-btn-maximize"
                      (click)="OnToggleMaximize()"
                    >
                      <i
                        class="fa-regular"
                        [class.fa-square]="!state.IsMaximized"
                        [class.fa-clone]="state.IsMaximized"
                        aria-hidden="true"
                      ></i>
                    </button>
                    <button
                      type="button"
                      class="mj-desk-win-btn mj-desk-win-close"
                      title="Close"
                      aria-label="Close window"
                      data-testid="window-btn-close"
                      (click)="OnClose()"
                    >
                      <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                  </div>
                }
              </div>
            </header>

            @if (state.UpdateSnapshot && state.UpdateSnapshot.status === 'ready-to-apply' && !UpdateBannerDismissed) {
              <div class="mj-desk-update-banner" role="status" aria-live="polite" data-testid="desktop-update-banner">
                <i class="fa-solid fa-circle-arrow-up" aria-hidden="true"></i>
                <span class="mj-desk-update-banner-text">
                  Update ready
                  @if (state.UpdateSnapshot.targetVersion) {
                    <span> (v{{ state.UpdateSnapshot.targetVersion }})</span>
                  }
                  — Restart to apply and restore your open workspace.
                </span>
                <div class="mj-desk-update-banner-actions">
                  <button
                    type="button"
                    class="mj-desk-update-restart-btn"
                    data-testid="desktop-update-banner-restart"
                    (click)="OnApplyUpdate()"
                  >
                    Update ready — Restart
                  </button>
                  <button
                    type="button"
                    class="mj-desk-update-dismiss-btn"
                    title="Dismiss banner"
                    aria-label="Dismiss update ready banner"
                    data-testid="desktop-update-banner-dismiss"
                    (click)="OnDismissUpdateBanner()"
                  >
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                  </button>
                </div>
              </div>
            } @else if (state.UpdateSnapshot && state.UpdateSnapshot.status === 'store-upgrade-required') {
              <div class="mj-desk-offline-banner" role="alert" data-testid="desktop-upgrade-required-banner">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <span>
                  Update required
                  @if (state.UpdateSnapshot.minSupportedClientVersion) {
                    <span> (minimum v{{ state.UpdateSnapshot.minSupportedClientVersion }})</span>
                  }
                  — Please download the latest desktop release.
                </span>
                @if (state.UpdateSnapshot.releaseNotesUrl) {
                  <button
                    type="button"
                    class="mj-desk-banner-btn"
                    data-testid="desktop-upgrade-download-btn"
                    (click)="OnOpenUpdateReleaseNotes(state.UpdateSnapshot.releaseNotesUrl)"
                  >
                    Download Update
                  </button>
                }
              </div>
            }

            @if (state.IsOffline) {
              <div class="mj-desk-offline-banner" role="alert" data-testid="desktop-offline-banner">
                <i class="fa-solid fa-wifi" aria-hidden="true"></i>
                <span>Offline — API server unreachable. Reconnect or inspect offline diagnostics.</span>
                <button type="button" class="mj-desk-banner-btn" (click)="OnOpenOfflineFallback()">
                  Offline Shell
                </button>
              </div>
            }

            <main
              class="mj-desk-connect-shell"
              data-testid="desktop-connect-shell"
              [attr.inert]="IsHardUpdateGateActive(state) ? '' : null"
              [attr.aria-hidden]="IsHardUpdateGateActive(state) ? 'true' : null"
            >
              @if (state.ConnectionStatus === 'connected' && !state.IsWorkspacePickerMode) {
                <section class="mj-desk-connected-stage" data-testid="desktop-connected-card">
                  <div class="mj-desk-connected-card">
                    <div class="mj-desk-connected-brand">
                      <mj-desktop-brand-logo
                        [Logos]="state.EffectiveLogos"
                        [Theme]="state.Theme"
                        [DisplayName]="GetBrandTitle(state)"
                        [BrandSlug]="state.BrandConfig?.slug ?? null"
                        Size="lg"
                      ></mj-desktop-brand-logo>
                      <div class="mj-desk-connected-copy">
                        <h1 class="mj-desk-connected-title">Connected to {{ GetBrandTitle(state) }}</h1>
                        <p class="mj-desk-connected-subtitle">
                          Opening workspace on {{ GetServerHostLabel(state) }}
                          @if (state.CurrentUser?.Name) {
                            <span> · Signed in as {{ state.CurrentUser?.Name }}</span>
                          }
                        </p>
                      </div>
                    </div>

                    <div class="mj-desk-connected-actions">
                      <button
                        type="button"
                        class="mj-desk-action-btn mj-desk-action-btn-primary"
                        data-testid="desktop-open-workspace-btn"
                        (click)="OnOpenWorkspace(state)"
                      >
                        <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                        <span>Open Workspace</span>
                      </button>
                      <button
                        type="button"
                        class="mj-desk-action-btn"
                        data-testid="desktop-switch-workspace-btn"
                        (click)="OnSwitchWorkspace()"
                      >
                        <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
                        <span>Switch Workspace</span>
                      </button>
                      <button
                        type="button"
                        class="mj-desk-action-btn"
                        data-testid="desktop-signout-btn"
                        (click)="OnSignOut()"
                      >
                        <i class="fa-solid fa-right-from-bracket" aria-hidden="true"></i>
                        <span>Sign Out</span>
                      </button>
                    </div>
                  </div>
                </section>
              } @else {
                <mj-desktop-connect-screen
                  [State]="state"
                  (ConnectWorkspaceRequested)="OnConnectWorkspace($event)"
                  (DiscoverRequested)="OnDiscoverServer($event)"
                  (ProviderLoginRequested)="OnProviderLogin($event)"
                  (LocalDevSignInRequested)="OnLocalDevSignIn($event)"
                  (BearerSignInRequested)="OnBearerSignIn($event)"
                  (OpenOfflineRequested)="OnOpenOfflineFallback()"
                  (WorkspaceSelected)="OnSwitchWorkspace($event)"
                  (WorkspaceRemoved)="OnRemoveWorkspace($event)"
                ></mj-desktop-connect-screen>
              }
            </main>

            @if (!state.IsTearOffWindow) {
              @if (DisplayPickerRequest$ | async; as pickerReq) {
                <mj-desktop-screen-picker-modal
                  [Request]="pickerReq"
                  (SourceSelected)="OnScreenPickerSelected($event)"
                  (Cancelled)="OnScreenPickerCancelled($event)"
                ></mj-desktop-screen-picker-modal>
              }
              @if (state.DesktopControlEnabled) {
                @if (PendingControlConsent$ | async; as consentLease) {
                  <mj-desktop-control-consent-modal
                    [Lease]="consentLease"
                    [MdmPermissionCeiling]="ControlBridge.CurrentState.MdmPermissionCeiling"
                    [MdmMaxLeaseDurationMs]="ControlBridge.CurrentState.MdmMaxLeaseDurationMs"
                    [Platform]="state.Platform"
                    (Approved)="OnControlConsentApproved($event)"
                    (Denied)="OnControlConsentDenied($event)"
                  ></mj-desktop-control-consent-modal>
                }
              }
            }

            @if (IsHardUpdateGateActive(state)) {
              <mj-desktop-hard-update-modal
                [State]="state"
                (ApplyUpdateClicked)="OnApplyUpdate()"
                (CheckAndDownloadClicked)="OnCheckAndDownloadUpdate()"
                (OpenExternalClicked)="OnOpenUpdateReleaseNotes($event)"
              ></mj-desktop-hard-update-modal>
            }
          </div>
        }
      }
    }
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }

    .mj-desk-root {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      background: var(--mj-bg-page);
      color: var(--mj-text-primary);
      overflow: hidden;
    }

    .mj-desk-header {
      height: var(--mj-desk-titlebar-height, 42px);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 0 12px;
      background: var(--mj-bg-surface);
      border-bottom: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-primary);
      flex-shrink: 0;
    }

    .mj-desk-header.platform-darwin {
      padding-left: 78px;
    }

    .mj-desk-header-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .mj-desk-header-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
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

    .mj-desk-header-right {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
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

    .mj-desk-win-controls {
      display: inline-flex;
      align-items: center;
      margin-left: 4px;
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

    .mj-desk-update-banner {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 7px 14px;
      font-size: 12px;
      background: var(--mj-status-info-bg);
      border-bottom: 1px solid var(--mj-status-info-border);
      color: var(--mj-status-info-text);
      flex-shrink: 0;
    }

    .mj-desk-update-banner-text {
      min-width: 0;
      flex: 1;
      font-weight: 500;
    }

    .mj-desk-update-banner-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .mj-desk-update-restart-btn {
      height: 26px;
      padding: 0 11px;
      border-radius: 6px;
      border: 1px solid var(--mj-brand-primary);
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }

    .mj-desk-update-restart-btn:hover {
      background: var(--mj-brand-primary-hover);
      border-color: var(--mj-brand-primary-hover);
    }

    .mj-desk-update-dismiss-btn {
      width: 24px;
      height: 24px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--mj-status-info-text);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }

    .mj-desk-update-dismiss-btn:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-desk-offline-banner {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 14px;
      font-size: 12px;
      background: var(--mj-status-warning-bg);
      border-bottom: 1px solid var(--mj-status-warning-border);
      color: var(--mj-status-warning-text);
      flex-shrink: 0;
    }

    .mj-desk-banner-btn {
      margin-left: auto;
      height: 24px;
      padding: 0 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-status-warning-border);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }

    .mj-desk-connect-shell {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
    }

    .mj-desk-connected-stage {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 32px 24px;
      background: var(--mj-bg-page);
      overflow-y: auto;
    }

    .mj-desk-connected-card {
      width: 100%;
      max-width: 520px;
      padding: 28px;
      border-radius: 14px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      display: flex;
      flex-direction: column;
      gap: 20px;
    }

    .mj-desk-connected-brand {
      display: flex;
      align-items: center;
      gap: 14px;
    }

    .mj-desk-connected-copy {
      min-width: 0;
      flex: 1;
    }

    .mj-desk-connected-title {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-desk-connected-subtitle {
      margin: 4px 0 0;
      font-size: 13px;
      color: var(--mj-text-secondary);
    }

    .mj-desk-connected-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
    }

    .mj-desk-action-btn {
      height: 36px;
      padding: 0 14px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      white-space: nowrap;
    }

    .mj-desk-action-btn:hover {
      background: var(--mj-bg-surface-hover);
    }

    .mj-desk-action-btn-primary {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-desk-action-btn-primary:hover {
      background: var(--mj-brand-primary-hover);
      border-color: var(--mj-brand-primary-hover);
    }
  `],
})
export class DesktopShellAppComponent implements OnInit, OnDestroy {
  public readonly StateService = inject(DesktopShellStateService);
  public readonly CompanionBridge = inject(DesktopCompanionBridgeService);
  public readonly ControlBridge = inject(DesktopControlBridgeService);
  public readonly State$ = this.StateService.State$;
  public readonly DisplayPickerRequest$ = this.CompanionBridge.DisplayPickerRequest$;
  public readonly PendingControlConsent$ = this.ControlBridge.PendingConsent$;
  public readonly SurfaceMode: DesktopWindowSurfaceMode = detectDesktopWindowSurfaceMode();
  public readonly WidgetPlacementId: string | null = parseWidgetPlacementIdFromLocation();

  private readonly subscriptions = new Subscription();
  private lastConnectionStatus: DesktopShellViewState['ConnectionStatus'] | null = null;
  private lastReadyUpdateVersion: string | null = null;
  public UpdateBannerDismissed = false;
  public LastControlAuditId: string | null = null;

  /** Theme applied to the standalone desktop-control consent window so it matches the app shell theme. */
  public get StandaloneTheme(): 'light' | 'dark' {
    const queryTheme = new URLSearchParams(globalThis.location?.search ?? '').get('theme');
    if (queryTheme === 'light' || queryTheme === 'dark') {
      return queryTheme;
    }
    return 'light';
  }

  public ngOnInit(): void {
    applySurfaceAttribute(this.SurfaceMode);
    if (this.SurfaceMode === 'control-consent') {
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-theme', this.StandaloneTheme);
      }
      void this.ControlBridge.RefreshState();
      return;
    }
    if (this.SurfaceMode === 'main') {
      void this.StateService.Initialize();
      // Shows a control request that already waits for an answer, for example after a reload of this window
      void this.ControlBridge.RefreshState();
      this.subscriptions.add(
        this.State$.subscribe((state) => {
          void this.syncCompanionSummary(state);
          if (state.UpdateSnapshot?.status === 'ready-to-apply') {
            const targetVersion = state.UpdateSnapshot.targetVersion ?? '__ready__';
            if (targetVersion !== this.lastReadyUpdateVersion) {
              this.lastReadyUpdateVersion = targetVersion;
              this.UpdateBannerDismissed = false;
            }
          }
          if (state.ConnectionStatus === 'connected' && this.lastConnectionStatus !== 'connected') {
            void this.ControlBridge.FlushAuditBuffer();
          }
          this.lastConnectionStatus = state.ConnectionStatus;
        })
      );
      this.subscriptions.add(
        this.ControlBridge.AuditEntry$.subscribe((entry) => {
          this.LastControlAuditId = entry.AuditId;
          if (this.StateService.Snapshot.ConnectionStatus === 'connected' && this.ControlBridge.CurrentState.PendingAuditCount > 0) {
            void this.ControlBridge.FlushAuditBuffer();
          }
        })
      );
    } else {
      this.subscriptions.add(
        this.CompanionBridge.CompanionSummary$.subscribe((summary) => {
          if (summary.Theme) {
            applyCompanionThemeAttribute(summary.Theme);
          }
        })
      );
      void this.CompanionBridge.RefreshCompanionState();
    }
  }

  public ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  public GetBrandTitle(state: DesktopShellViewState): string {
    return (
      state.EffectiveDisplayName?.trim() ||
      state.BrandConfig?.productName?.trim() ||
      state.BrandConfig?.displayName?.trim() ||
      'Desktop Workspace'
    );
  }

  public GetServerHostLabel(state: DesktopShellViewState): string {
    try {
      return new URL(state.ServerUrl).host;
    } catch {
      return state.ServerUrl;
    }
  }

  public OnToggleTheme(): void {
    this.StateService.ToggleTheme();
  }

  public OnSignOut(): void {
    void this.StateService.SignOut();
  }

  public OnOpenWorkspace(state: DesktopShellViewState): void {
    const activeWorkspace = state.SavedWorkspaces.find((ws) => ws.IsActive) ?? state.SavedWorkspaces[0];
    if (!activeWorkspace) {
      this.StateService.OpenWorkspacePicker();
      return;
    }
    void this.StateService.SwitchWorkspace(activeWorkspace.Id);
  }

  public OnSwitchWorkspace(workspaceId?: string): void {
    if (!workspaceId) {
      this.StateService.OpenWorkspacePicker();
      return;
    }
    void this.StateService.SwitchWorkspace(workspaceId);
  }

  public OnConnectWorkspace(url: string): void {
    void this.StateService.ConnectWorkspace(url);
  }

  public OnRemoveWorkspace(workspaceId: string): void {
    void this.StateService.RemoveWorkspace(workspaceId);
  }

  public IsHardUpdateGateActive(state: DesktopShellViewState): boolean {
    return Boolean(state.ForceUpdateRequired || state.UpdateSnapshot?.status === 'store-upgrade-required');
  }

  public OnApplyUpdate(): void {
    void this.StateService.ApplyDesktopUpdate();
  }

  public OnCheckAndDownloadUpdate(): void {
    void this.runCheckAndDownloadUpdate();
  }

  private async runCheckAndDownloadUpdate(): Promise<void> {
    await this.syncCompanionSummary(this.StateService.Snapshot);
    await this.StateService.CheckForDesktopUpdates();
  }

  public OnDismissUpdateBanner(): void {
    this.UpdateBannerDismissed = true;
  }

  public OnOpenUpdateReleaseNotes(url: string): void {
    void this.StateService.OpenExternalUrl(url);
  }

  public OnScreenPickerSelected(event: {
    readonly RequestId: string;
    readonly SourceId: string;
    readonly IncludeAudio: boolean;
  }): void {
    void this.CompanionBridge.SelectDisplaySource(event.RequestId, event.SourceId, event.IncludeAudio);
  }

  public OnScreenPickerCancelled(requestId: string): void {
    void this.CompanionBridge.CancelDisplaySelection(requestId);
  }

  public OnControlConsentApproved(event: {
    readonly RequestId: string;
    readonly LeaseId: string;
    readonly ApprovedLevel: SupportPermissionLevel;
    readonly DurationMs: number;
  }): void {
    void this.ControlBridge.RespondConsent({
      RequestId: event.RequestId,
      LeaseId: event.LeaseId,
      Approved: true,
      ApprovedLevel: event.ApprovedLevel,
      DurationMs: event.DurationMs,
    });
  }

  public OnControlConsentDenied(event: { readonly RequestId: string; readonly LeaseId: string }): void {
    void this.ControlBridge.RespondConsent({
      RequestId: event.RequestId,
      LeaseId: event.LeaseId,
      Approved: false,
    });
  }

  public OnMinimize(): void {
    void this.StateService.MinimizeWindow();
  }

  public OnToggleMaximize(): void {
    void this.StateService.ToggleMaximizeWindow();
  }

  public OnClose(): void {
    void this.StateService.CloseWindow();
  }

  public OnDiscoverServer(url: string): void {
    void this.StateService.DiscoverServer(url);
  }

  public OnProviderLogin(provider: PublicAuthProviderInfo): void {
    void this.StateService.LaunchExternalProviderLogin(provider);
  }

  public OnLocalDevSignIn(payload: { ServerUrl: string; Email: string }): void {
    void this.StateService.SignInWithLocalDev(payload.ServerUrl, payload.Email);
  }

  public OnBearerSignIn(payload: { ServerUrl: string; Token: string }): void {
    void this.StateService.SignInWithBearerToken(payload.ServerUrl, payload.Token);
  }

  public OnOpenOfflineFallback(): void {
    this.StateService.OpenOfflineFallback();
  }

  private async syncCompanionSummary(state: DesktopShellViewState): Promise<void> {
    if (!this.CompanionBridge.IsAvailable || state.IsTearOffWindow) {
      return;
    }
    const brandLogos: Record<string, string> = {};
    if (state.EffectiveLogos.lightMarkURL) {
      brandLogos['lightMarkURL'] = state.EffectiveLogos.lightMarkURL;
    }
    if (state.EffectiveLogos.darkMarkURL) {
      brandLogos['darkMarkURL'] = state.EffectiveLogos.darkMarkURL;
    }
    if (state.EffectiveLogos.wordmarkURL) {
      brandLogos['wordmarkURL'] = state.EffectiveLogos.wordmarkURL;
    }
    if (state.EffectiveLogos.monochromeURL) {
      brandLogos['monochromeURL'] = state.EffectiveLogos.monochromeURL;
    }
    const hasAppCatalog = state.ConnectionStatus === 'connected' && state.Applications.length > 0;
    await this.CompanionBridge.UpdateCompanionSummary({
      ConnectionStatus: state.ConnectionStatus,
      Theme: state.Theme,
      ServerUrl: state.ServerUrl,
      ...(state.EffectiveDisplayName ? { BrandDisplayName: state.EffectiveDisplayName } : {}),
      ...(Object.keys(brandLogos).length > 0 ? { BrandLogos: brandLogos } : {}),
      ...(state.CurrentUser?.Name ? { UserName: state.CurrentUser.Name } : {}),
      ...(state.SelectedAgentId ? { SelectedAgentId: state.SelectedAgentId } : {}),
      ...(state.SelectedAgentName ? { SelectedAgentName: state.SelectedAgentName } : {}),
      AvailableAgents: state.AvailableAgents.map((a) => ({ Id: a.Id, Name: a.Name })),
      RecentThreads: state.Conversations.slice(0, 8).map((c) => ({
        Id: c.ID,
        Kind: 'thread',
        Title: c.Name || 'Untitled Conversation',
        ConversationId: c.ID,
      })),
      RecentNotifications: state.RecentNotifications.map((n) => ({
        Id: n.Id,
        Kind: n.Kind,
        Title: n.Title,
        ...(n.Subtitle ? { Subtitle: n.Subtitle } : {}),
        ...(n.EntityName ? { EntityName: n.EntityName } : {}),
        ...(n.RecordKey ? { RecordKey: n.RecordKey } : {}),
        ...(n.ConversationId ? { ConversationId: n.ConversationId } : {}),
        ...(n.DeepLinkUrl ? { DeepLinkUrl: n.DeepLinkUrl } : {}),
        ...(n.NotificationId ? { NotificationId: n.NotificationId } : {}),
        ...(typeof n.NeedsAction === 'boolean' ? { NeedsAction: n.NeedsAction } : {}),
        ...(n.Priority ? { Priority: n.Priority } : {}),
        ...(typeof n.IsUnread === 'boolean' ? { IsUnread: n.IsUnread } : {}),
        ...(n.CreatedAt ? { CreatedAt: n.CreatedAt } : {}),
        ...(n.InboxPath ? { InboxPath: n.InboxPath } : {}),
      })),
      UnreadNotificationCount: state.UnreadNotificationCount,
      ...(hasAppCatalog ? { InboxAvailable: HasInboxApplication(state.Applications) } : {}),
    });
  }
}

function detectDesktopWindowSurfaceMode(): DesktopWindowSurfaceMode {
  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="mj-desktop-surface"]');
    const content = meta?.getAttribute('content')?.trim().toLowerCase();
    if (
      content === 'quick-summon' ||
      content === 'tray' ||
      content === 'mini-bar' ||
      content === 'widget' ||
      content === 'control-border' ||
      content === 'control-hud' ||
      content === 'control-consent'
    ) {
      return content;
    }
  }
  if (typeof window !== 'undefined') {
    const path = (window.location.pathname || '').toLowerCase();
    if (path.endsWith('/quick-summon.html')) {
      return 'quick-summon';
    }
    if (path.endsWith('/tray.html')) {
      return 'tray';
    }
    if (path.endsWith('/mini-bar.html')) {
      return 'mini-bar';
    }
    if (path.endsWith('/widget.html')) {
      return 'widget';
    }
    if (path.endsWith('/control-border.html')) {
      return 'control-border';
    }
    if (path.endsWith('/control-hud.html')) {
      return 'control-hud';
    }
    if (path.endsWith('/control-consent.html')) {
      return 'control-consent';
    }
    const hash = (window.location.hash || '').replace(/^#\/?/, '').toLowerCase();
    if (hash.startsWith('quick-summon')) {
      return 'quick-summon';
    }
    if (hash.startsWith('tray')) {
      return 'tray';
    }
    if (hash.startsWith('mini-bar')) {
      return 'mini-bar';
    }
    if (hash.startsWith('widget')) {
      return 'widget';
    }
    if (hash.startsWith('control-border')) {
      return 'control-border';
    }
    if (hash.startsWith('control-hud')) {
      return 'control-hud';
    }
    if (hash.startsWith('control-consent')) {
      return 'control-consent';
    }
  }
  return 'main';
}

function parseWidgetPlacementIdFromLocation(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const match = /^#\/?widget\/([^/?#]+)/i.exec((window.location.hash || '').trim());
  return match ? decodeURIComponent(match[1]) : null;
}

function applySurfaceAttribute(surface: DesktopWindowSurfaceMode): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-surface', surface === 'main' ? 'main' : 'overlay');
  }
}

function applyCompanionThemeAttribute(theme: 'light' | 'dark'): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-theme', theme);
  }
}
