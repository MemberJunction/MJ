import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import type { PublicAuthProviderInfo } from '@memberjunction/core';
import { DashboardViewerModule } from '@memberjunction/ng-dashboard-viewer';
import { DesktopConnectScreenComponent } from './desktop-connect-screen.component';
import { DesktopShellStateService, type DesktopWorkspaceSection } from './desktop-shell-state.service';
import { DesktopTitlebarComponent } from './desktop-titlebar.component';
import { DesktopWorkspaceComponent } from './desktop-workspace.component';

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
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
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
          (MinimizeClicked)="OnMinimize()"
          (MaximizeClicked)="OnToggleMaximize()"
          (CloseClicked)="OnClose()"
        ></mj-desktop-titlebar>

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
          <main class="mj-desk-tearoff-main" data-testid="desktop-tearoff-view">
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
            (SectionSelected)="OnSectionSelected($event)"
            (ConversationSelected)="OnConversationSelected($event)"
            (DashboardSelected)="OnDashboardSelected($event)"
            (TearOffRequested)="OnTearOffDashboard($event)"
            (EntitySelected)="OnEntitySelected($event)"
            (ArtifactSelected)="OnArtifactSelected($event)"
          ></mj-desktop-workspace>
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
      </div>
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
export class DesktopShellAppComponent implements OnInit {
  public readonly StateService = inject(DesktopShellStateService);
  public readonly State$ = this.StateService.State$;

  public ngOnInit(): void {
    void this.StateService.Initialize();
  }

  public OnToggleTheme(): void {
    this.StateService.ToggleTheme();
  }

  public OnSignOut(): void {
    void this.StateService.SignOut();
  }

  public OnApplyUpdate(): void {
    void this.StateService.ApplyDesktopUpdate();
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
}
