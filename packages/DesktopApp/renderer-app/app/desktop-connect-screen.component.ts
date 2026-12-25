import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { PublicAuthProviderInfo } from '@memberjunction/core';
import { DesktopBrandLogoComponent } from './desktop-brand-logo.component';
import type { DesktopShellViewState } from './desktop-shell-state.service';

/**
 * Pre-authentication Server Connection & Login Picker screen for MemberJunction Desktop.
 *
 * Queries `GET /auth/login-screen` + `GET /auth/providers` on the chosen MJAPI server,
 * supports external PKCE SSO providers, one-click Local Dev Auth (`POST /auth/dev-login`),
 * direct bearer token entry (persisted exclusively via Electron `safeStorage`), and an
 * explicit Offline Diagnostics link.
 */
@Component({
  selector: 'mj-desktop-connect-screen',
  standalone: true,
  imports: [DesktopBrandLogoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-connect-stage" data-testid="desktop-connect-screen">
      <div class="mj-connect-card">
        <div class="mj-connect-brand">
          <mj-desktop-brand-logo
            [Logos]="State.EffectiveLogos"
            [Theme]="State.Theme"
            [DisplayName]="State.EffectiveDisplayName"
            [BrandSlug]="State.BrandConfig?.slug ?? null"
            Size="lg"
          ></mj-desktop-brand-logo>
          <div>
            <h1 class="mj-connect-title">{{ WorkspaceHeadline }}</h1>
            <p class="mj-connect-subtitle">{{ WorkspaceSubtitle }}</p>
          </div>
        </div>

        @if (State.SavedWorkspaces.length > 0) {
          <div class="mj-connect-section" data-testid="desktop-saved-workspaces">
            <span class="mj-connect-label">Saved Workspaces</span>
            <div class="mj-connect-workspace-list">
              @for (ws of State.SavedWorkspaces; track ws.Id) {
                <div
                  class="mj-connect-workspace-item"
                  [class.is-active]="ws.IsActive"
                  [attr.data-workspace-id]="ws.Id"
                  data-testid="desktop-saved-workspace-item"
                >
                  <div class="mj-connect-workspace-meta">
                    <div class="mj-connect-workspace-name-row">
                      <span class="mj-connect-workspace-name">{{ ws.Name }}</span>
                      @if (ws.IsActive) {
                        <span class="mj-connect-workspace-badge">Active</span>
                      }
                    </div>
                    <span class="mj-connect-workspace-url" [title]="ws.ExplorerUrl">{{ ws.ExplorerUrl }}</span>
                  </div>
                  <div class="mj-connect-workspace-actions">
                    <button
                      type="button"
                      class="mj-connect-btn mj-connect-btn-sm mj-connect-btn-primary"
                      data-testid="desktop-workspace-open-btn"
                      (click)="WorkspaceSelected.emit(ws.Id)"
                    >
                      <span>{{ ws.IsActive ? 'Open' : 'Switch' }}</span>
                    </button>
                    @if (State.BrandConfig?.api?.allowServerSwitching !== false) {
                      <button
                        type="button"
                        class="mj-connect-btn mj-connect-btn-sm mj-connect-btn-danger-ghost"
                        [attr.aria-label]="'Remove workspace ' + ws.Name"
                        title="Remove workspace"
                        data-testid="desktop-workspace-remove-btn"
                        (click)="WorkspaceRemoved.emit(ws.Id)"
                      >
                        <i class="fa-solid fa-trash-can" aria-hidden="true"></i>
                        <span>Remove</span>
                      </button>
                    }
                  </div>
                </div>
              }
            </div>
          </div>
        }

        <div class="mj-connect-section">
          <label class="mj-connect-label" for="mj-desk-server-url">Workspace or MJAPI Server URL</label>
          <div class="mj-connect-url-stack">
            <input
              id="mj-desk-server-url"
              type="url"
              class="mj-connect-input"
              [value]="ServerUrlDraft"
              [readonly]="State.BrandConfig?.api?.allowServerSwitching === false"
              (input)="OnServerUrlInput($event)"
              (keydown.enter)="OnConnectWorkspace()"
              placeholder="https://app.acme.com or https://api.acme.com"
              data-testid="desktop-server-url-input"
            />
            <div class="mj-connect-url-actions">
              <button
                type="button"
                class="mj-connect-btn mj-connect-btn-primary mj-connect-btn-grow"
                [disabled]="State.IsConnectingWorkspace || State.ConnectionStatus === 'connecting'"
                data-testid="desktop-connect-workspace-btn"
                (click)="OnConnectWorkspace()"
              >
                <i class="fa-solid fa-arrow-right-to-bracket" aria-hidden="true"></i>
                <span>{{ State.IsConnectingWorkspace ? 'Connecting...' : 'Connect Workspace' }}</span>
              </button>
              <button
                type="button"
                class="mj-connect-btn"
                [disabled]="State.ConnectionStatus === 'discovering' || State.IsConnectingWorkspace"
                data-testid="desktop-discover-btn"
                (click)="DiscoverRequested.emit(ServerUrlDraft)"
              >
                <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                <span>Discover</span>
              </button>
            </div>
          </div>
        </div>

        @if (State.StatusMessage) {
          <div class="mj-connect-notice" role="status" data-testid="desktop-connect-status">
            <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
            <span>{{ State.StatusMessage }}</span>
          </div>
        }

        @if (State.ErrorMessage) {
          <div class="mj-connect-error" role="alert" data-testid="desktop-connect-error">
            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
            <span>{{ State.ErrorMessage }}</span>
          </div>
        }

        @if (State.DiscoveredProviders.length > 0) {
          <div class="mj-connect-section" data-testid="desktop-discovered-providers">
            <span class="mj-connect-label">Sign In with Identity Provider</span>
            <div class="mj-connect-provider-list">
              @for (provider of State.DiscoveredProviders; track provider.name) {
                <button
                  type="button"
                  class="mj-connect-btn mj-connect-btn-primary mj-connect-btn-full"
                  (click)="ProviderLoginRequested.emit(provider)"
                >
                  <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
                  <span>Continue with {{ provider.displayName || provider.name }}</span>
                </button>
              }
            </div>
          </div>
        }

        @if (State.AllowDevAuth) {
          <div class="mj-connect-section" data-testid="desktop-local-dev-auth-section">
            <span class="mj-connect-label">Local Development Authentication</span>
            <div class="mj-connect-dev-row">
              <input
                type="email"
                class="mj-connect-input"
                [value]="DevEmailDraft"
                (input)="OnDevEmailInput($event)"
                placeholder="Optional dev email (alex@example.com)"
                data-testid="desktop-dev-email-input"
              />
              <button
                type="button"
                class="mj-connect-btn mj-connect-btn-primary"
                [disabled]="State.ConnectionStatus === 'connecting'"
                data-testid="desktop-local-dev-signin-btn"
                (click)="LocalDevSignInRequested.emit({ ServerUrl: ServerUrlDraft, Email: DevEmailDraft })"
              >
                <i class="fa-solid fa-bolt" aria-hidden="true"></i>
                <span>Local Dev Sign In</span>
              </button>
            </div>
          </div>

          <details class="mj-connect-advanced" data-testid="desktop-direct-bearer-section">
            <summary class="mj-connect-advanced-summary">Advanced: Direct Bearer Token (Encrypted via OS Keychain)</summary>
            <div class="mj-connect-advanced-body">
              <input
                type="password"
                class="mj-connect-input"
                [value]="BearerTokenDraft"
                (input)="OnBearerTokenInput($event)"
                placeholder="Paste JWT bearer token..."
                data-testid="desktop-bearer-token-input"
              />
              <button
                type="button"
                class="mj-connect-btn mj-connect-btn-primary"
                [disabled]="State.ConnectionStatus === 'connecting'"
                data-testid="desktop-bearer-connect-btn"
                (click)="BearerSignInRequested.emit({ ServerUrl: ServerUrlDraft, Token: BearerTokenDraft })"
              >
                <i class="fa-solid fa-key" aria-hidden="true"></i>
                <span>Save to Keychain &amp; Connect</span>
              </button>
            </div>
          </details>
        }

        <footer class="mj-connect-footer">
          <span class="mj-connect-security-note" data-testid="desktop-keychain-status">
            <i class="fa-solid fa-lock" aria-hidden="true"></i>
            @if (State.IsElectron) {
              OS Keychain (safeStorage) active · Bridge v{{ State.BridgeVersion }}
            } @else {
              Browser Preview Mode
            }
          </span>
          <button
            type="button"
            class="mj-connect-link-btn"
            data-testid="desktop-offline-fallback-btn"
            (click)="OpenOfflineRequested.emit()"
          >
            Offline Shell
          </button>
        </footer>
      </div>
    </div>
  `,
  styles: [`
    .mj-connect-stage {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 32px 24px;
      background: var(--mj-bg-page);
      overflow-y: auto;
    }

    .mj-connect-card {
      width: 100%;
      max-width: 540px;
      padding: 28px;
      border-radius: 14px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      display: flex;
      flex-direction: column;
      gap: 18px;
    }

    .mj-connect-brand {
      display: flex;
      align-items: center;
      gap: 14px;
    }

    .mj-connect-logo {
      width: 44px;
      height: 44px;
      border-radius: 10px;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20px;
      flex-shrink: 0;
    }

    .mj-connect-title {
      margin: 0;
      font-size: 19px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-connect-subtitle {
      margin: 4px 0 0;
      font-size: 13px;
      color: var(--mj-text-secondary);
    }

    .mj-connect-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .mj-connect-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }

    .mj-connect-url-stack {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .mj-connect-url-actions,
    .mj-connect-dev-row {
      display: flex;
      gap: 8px;
    }

    .mj-connect-btn-grow {
      flex: 1;
    }

    .mj-connect-input {
      flex: 1;
      height: 36px;
      padding: 0 12px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      font-size: 13px;
      min-width: 0;
    }

    .mj-connect-input:focus {
      outline: 2px solid var(--mj-border-focus);
      outline-offset: 1px;
    }

    .mj-connect-provider-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .mj-connect-workspace-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .mj-connect-workspace-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
    }

    .mj-connect-workspace-item.is-active {
      border-color: var(--mj-brand-primary);
      background: color-mix(in srgb, var(--mj-brand-primary) 6%, var(--mj-bg-surface-card));
    }

    .mj-connect-workspace-meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      flex: 1;
    }

    .mj-connect-workspace-name-row {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .mj-connect-workspace-name {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-connect-workspace-badge {
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      flex-shrink: 0;
    }

    .mj-connect-workspace-url {
      font-size: 11px;
      color: var(--mj-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-connect-workspace-actions {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .mj-connect-btn-sm {
      height: 30px;
      padding: 0 10px;
      font-size: 12px;
    }

    .mj-connect-btn-danger-ghost {
      color: var(--mj-text-secondary);
    }

    .mj-connect-btn-danger-ghost:hover:not(:disabled) {
      color: var(--mj-status-error-text);
      background: var(--mj-status-error-bg);
      border-color: var(--mj-status-error-border);
    }

    .mj-connect-btn {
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

    .mj-connect-btn:hover:not(:disabled) {
      background: var(--mj-bg-surface-hover);
    }

    .mj-connect-btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .mj-connect-btn-primary {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
    }

    .mj-connect-btn-primary:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
    }

    .mj-connect-btn-full {
      width: 100%;
    }

    .mj-connect-notice {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 12px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
      color: var(--mj-text-secondary);
    }

    .mj-connect-error {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 12px;
      background: var(--mj-status-error-bg);
      border: 1px solid var(--mj-status-error-border);
      color: var(--mj-status-error-text);
    }

    .mj-connect-advanced {
      border-top: 1px solid var(--mj-border-subtle);
      padding-top: 12px;
    }

    .mj-connect-advanced-summary {
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
    }

    .mj-connect-advanced-body {
      margin-top: 10px;
      display: flex;
      gap: 8px;
    }

    .mj-connect-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-top: 12px;
      border-top: 1px solid var(--mj-border-subtle);
      font-size: 12px;
      color: var(--mj-text-muted);
    }

    .mj-connect-security-note {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    .mj-connect-link-btn {
      border: none;
      background: transparent;
      color: var(--mj-text-link);
      font-size: 12px;
      cursor: pointer;
      padding: 2px 4px;
    }

    .mj-connect-link-btn:hover {
      text-decoration: underline;
    }
  `],
})
export class DesktopConnectScreenComponent {
  private _state!: DesktopShellViewState;
  private userEditedServerUrl = false;
  public ServerUrlDraft = 'http://localhost:4000/graphql';
  public DevEmailDraft = '';
  public BearerTokenDraft = '';

  @Input({ required: true })
  public set State(value: DesktopShellViewState) {
    const firstBind = !this._state;
    const prevServerUrl = this._state?.ServerUrl;
    this._state = value;
    if ((firstBind || (!this.userEditedServerUrl && value.ServerUrl !== prevServerUrl)) && value.ServerUrl) {
      this.ServerUrlDraft = value.ServerUrl;
    }
  }
  public get State(): DesktopShellViewState {
    return this._state;
  }

  @Output() ConnectWorkspaceRequested = new EventEmitter<string>();
  @Output() DiscoverRequested = new EventEmitter<string>();
  @Output() ProviderLoginRequested = new EventEmitter<PublicAuthProviderInfo>();
  @Output() LocalDevSignInRequested = new EventEmitter<{ ServerUrl: string; Email: string }>();
  @Output() BearerSignInRequested = new EventEmitter<{ ServerUrl: string; Token: string }>();
  @Output() OpenOfflineRequested = new EventEmitter<void>();
  @Output() WorkspaceSelected = new EventEmitter<string>();
  @Output() WorkspaceRemoved = new EventEmitter<string>();

  public get WorkspaceHeadline(): string {
    const effective = this.State.EffectiveDisplayName?.trim();
    if (effective && effective !== 'MemberJunction Desktop') {
      return `Connect to ${effective}`;
    }
    const themeName = this.State.LoginScreen?.ThemeName?.trim();
    if (themeName) {
      return `Connect to ${themeName}`;
    }
    const brandName = this.State.BrandConfig?.displayName?.trim();
    if (brandName && brandName !== 'MemberJunction Desktop') {
      return `Connect to ${brandName}`;
    }
    return 'Connect to MemberJunction';
  }

  public get WorkspaceSubtitle(): string {
    const effective = this.State.EffectiveDisplayName?.trim();
    if (effective && effective !== 'MemberJunction Desktop') {
      return `Sign in to your ${effective} workspace with OS keychain security.`;
    }
    const brandName = this.State.BrandConfig?.displayName?.trim();
    if (brandName && brandName !== 'MemberJunction Desktop') {
      return `Sign in to your ${brandName} workspace with OS keychain security.`;
    }
    return 'Sign in to your MemberJunction API workspace with OS keychain security.';
  }

  public OnConnectWorkspace(): void {
    if (this.State?.IsConnectingWorkspace || this.State?.ConnectionStatus === 'connecting') {
      return;
    }
    this.ConnectWorkspaceRequested.emit(this.ServerUrlDraft);
  }

  public OnServerUrlInput(event: Event): void {
    if (this.State?.BrandConfig?.api?.allowServerSwitching === false) {
      this.ServerUrlDraft = this.State.ServerUrl;
      return;
    }
    this.userEditedServerUrl = true;
    this.ServerUrlDraft = (event.target as HTMLInputElement).value;
  }

  public OnDevEmailInput(event: Event): void {
    this.DevEmailDraft = (event.target as HTMLInputElement).value;
  }

  public OnBearerTokenInput(event: Event): void {
    this.BearerTokenDraft = (event.target as HTMLInputElement).value;
  }
}
