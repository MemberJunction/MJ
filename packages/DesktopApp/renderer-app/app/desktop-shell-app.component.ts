import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import type { PublicAuthProviderInfo } from '@memberjunction/core';
import type { SupportPermissionLevel } from '@memberjunction/ai-control-security-core';
import { DashboardViewerModule } from '@memberjunction/ng-dashboard-viewer';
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
  type DesktopWorkspaceSection,
} from './desktop-shell-state.service';
import { DesktopTitlebarComponent } from './desktop-titlebar.component';
import { DesktopTrayPopoverComponent } from './desktop-tray-popover.component';
import { DesktopWorkspaceComponent } from './desktop-workspace.component';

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
 * Root Angular 21 component for MemberJunction Native Desktop (`app://mj-shell/index.html`).
 *
 * Orchestrates:
 * - Native frameless OS titlebar (macOS `hiddenInset` / Windows-Linux window controls)
 * - Dedicated single-dashboard tear-off window mode (`#/tearoff/dashboard/:id`)
 * - Pre-auth Server Connection & Login Picker (`/auth/login-screen` + `safeStorage`)
 * - Authenticated native Desktop Workspace mounting real MJ L1/L2 Angular widgets
 */
@Component({
  selector: 'mj-desktop-shell-app',
  standalone: true,
  imports: [
    AsyncPipe,
    DashboardViewerModule,
    DesktopTitlebarComponent,
    DesktopConnectScreenComponent,
    DesktopWorkspaceComponent,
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
            data-testid="desktop-shell-root"
          >
            <mj-desktop-titlebar
              [State]="state"
              (ThemeToggled)="OnToggleTheme()"
              (SignOutClicked)="OnSignOut()"
              (ApplyUpdateClicked)="OnApplyUpdate()"
              (StartVoiceClicked)="OnStartVoiceCall()"
              (QuickSummonClicked)="OnToggleQuickSummon()"
              (MinimizeClicked)="OnMinimize()"
              (MaximizeClicked)="OnToggleMaximize()"
              (CloseClicked)="OnClose()"
            ></mj-desktop-titlebar>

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
                <span>Offline — MJAPI server unreachable. Reconnect or inspect offline diagnostics.</span>
                <button type="button" class="mj-desk-banner-btn" (click)="OnOpenOfflineFallback()">
                  Offline Shell
                </button>
              </div>
            }

            @if (state.IsTearOffWindow && state.TearOffDashboardId) {
              <main
                class="mj-desk-tearoff-main"
                data-testid="desktop-tearoff-view"
                [attr.inert]="IsHardUpdateGateActive(state) ? '' : null"
                [attr.aria-hidden]="IsHardUpdateGateActive(state) ? 'true' : null"
              >
                @if (state.ConnectionStatus === 'connected') {
                  <mj-dashboard-viewer
                    [Provider]="StateService.Provider"
                    [DashboardId]="state.TearOffDashboardId"
                    [CanEdit]="state.SelectedDashboardCanEdit"
                  ></mj-dashboard-viewer>
                } @else {
                  <mj-desktop-connect-screen
                    [State]="state"
                    (DiscoverRequested)="OnDiscoverServer($event)"
                    (ProviderLoginRequested)="OnProviderLogin($event)"
                    (LocalDevSignInRequested)="OnLocalDevSignIn($event)"
                    (BearerSignInRequested)="OnBearerSignIn($event)"
                    (OpenOfflineRequested)="OnOpenOfflineFallback()"
                  ></mj-desktop-connect-screen>
                }
              </main>
            } @else if (state.ConnectionStatus === 'connected') {
              <mj-desktop-workspace
                [State]="state"
                [Provider]="StateService.Provider"
                [attr.inert]="IsHardUpdateGateActive(state) ? '' : null"
                [attr.aria-hidden]="IsHardUpdateGateActive(state) ? 'true' : null"
                (SectionSelected)="OnSectionSelected($event)"
                (ConversationSelected)="OnConversationSelected($event)"
                (DashboardSelected)="OnDashboardSelected($event)"
                (TearOffRequested)="OnTearOffDashboard($event)"
                (EntitySelected)="OnEntitySelected($event)"
                (ArtifactSelected)="OnArtifactSelected($event)"
                (ComposerDraftConsumed)="OnComposerDraftConsumed()"
                (ComposerAgentMentionConsumed)="OnComposerAgentMentionConsumed()"
                (VoiceSessionEnded)="OnVoiceSessionEnded()"
              ></mj-desktop-workspace>
            } @else {
              <mj-desktop-connect-screen
                [State]="state"
                [attr.inert]="IsHardUpdateGateActive(state) ? '' : null"
                [attr.aria-hidden]="IsHardUpdateGateActive(state) ? 'true' : null"
                (DiscoverRequested)="OnDiscoverServer($event)"
                (ProviderLoginRequested)="OnProviderLogin($event)"
                (LocalDevSignInRequested)="OnLocalDevSignIn($event)"
                (BearerSignInRequested)="OnBearerSignIn($event)"
                (OpenOfflineRequested)="OnOpenOfflineFallback()"
              ></mj-desktop-connect-screen>
            }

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

    .mj-desk-tearoff-main {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-height: 0;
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

  public OnToggleTheme(): void {
    this.StateService.ToggleTheme();
  }

  public OnSignOut(): void {
    void this.StateService.SignOut();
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

  public OnStartVoiceCall(): void {
    const snap = this.StateService.Snapshot;
    const agentId = snap.SelectedAgentId ?? snap.AvailableAgents[0]?.Id ?? undefined;
    const agentName = snap.SelectedAgentName ?? snap.AvailableAgents[0]?.Name ?? 'MemberJunction Agent';
    if (snap.ConnectionStatus !== 'connected') {
      this.StateService.NotifySignInRequiredForVoice(agentName);
      return;
    }
    void this.CompanionBridge.StartVoiceCall({
      ...(agentId ? { AgentId: agentId } : {}),
      AgentName: agentName,
    });
  }

  public OnToggleQuickSummon(): void {
    void this.CompanionBridge.ToggleQuickSummon(false);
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

  public OnSectionSelected(payload: { Section: DesktopWorkspaceSection; AppSlug?: string }): void {
    this.StateService.SelectSection(payload.Section, payload.AppSlug ?? null);
  }

  public OnConversationSelected(conversationId: string | null): void {
    this.StateService.SelectConversation(conversationId);
  }

  public OnDashboardSelected(dashboardId: string | null): void {
    this.StateService.SelectDashboard(dashboardId);
  }

  public OnTearOffDashboard(dashboardId: string): void {
    void this.StateService.TearOffDashboard(dashboardId);
  }

  public OnEntitySelected(entityName: string): void {
    this.StateService.SelectEntity(entityName);
  }

  public OnArtifactSelected(artifactId: string): void {
    this.StateService.SelectArtifact(artifactId);
  }

  public OnComposerDraftConsumed(): void {
    this.StateService.ClearPendingComposerDraft();
  }

  public OnComposerAgentMentionConsumed(): void {
    this.StateService.ClearPendingComposerAgentMention();
  }

  public OnVoiceSessionEnded(): void {
    this.StateService.ClearVoiceSessionRequest();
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
      })),
      UnreadNotificationCount: state.UnreadNotificationCount,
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
