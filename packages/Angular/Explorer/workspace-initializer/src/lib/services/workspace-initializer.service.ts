/**
 * Workspace Initializer Service
 *
 * Extracted from MJExplorer AppComponent to make workspace initialization reusable
 * across all MemberJunction applications. Handles GraphQL setup, user validation,
 * error classification, and auth retry logic.
 */

import { Injectable, NgZone, Optional } from '@angular/core';
import { LogError, LogStatus, LogStatusEx, Metadata, RunView, IsTransportError as CoreIsTransportError, DescribeTransportError } from '@memberjunction/core';
import { BrandKitEngine, MJThemeEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { ThemeEngine, ThemeLogos } from '@memberjunction/theme-engine';
import { GraphQLProviderConfigData, GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { SetupAngularGraphQLClient } from '@memberjunction/ng-shared-generic';
import { MJAuthBase, StandardUserInfo, AuthErrorType } from '@memberjunction/ng-auth-services';
import { SharedService } from '@memberjunction/ng-shared';
import { ThemeService } from '@memberjunction/ng-shared';
import { StartupValidationService } from '@memberjunction/ng-explorer-core';
import { WorkspaceEnvironment, WorkspaceInitResult, WorkspaceInitError } from '../models/workspace-types';
import { lastValueFrom } from 'rxjs';

/**
 * The server's permission error for a user who cannot read their own roles. The entity is named
 * `MJ: User Roles` since v5 (older servers say `User Roles`). SetupGraphQLClient appends it to its
 * own message when the boot's metadata download fails for that reason (#4887). Intentionally
 * duplicated in ng-bootstrap's MJInitializationService, which classifies the same boot error.
 */
const NO_USER_ROLES_PERMISSION_TEXT = /does not have read permissions on (MJ: )?User Roles/;

@Injectable({
  providedIn: 'root'
})
export class WorkspaceInitializerService {
  private _sessionExpiredHandled = false;

  constructor(
    private authBase: MJAuthBase,
    private startupValidationService: StartupValidationService,
    private themeService: ThemeService,
    @Optional() private ngZone?: NgZone
  ) { }

  /**
   * Initialize workspace with authenticated user
   * Replaces all the logic from AppComponent.handleLogin()
   */
  async InitializeWorkspace(
    token: string,
    userInfo: StandardUserInfo,
    environment: WorkspaceEnvironment
  ): Promise<WorkspaceInitResult> {
    if (!token) {
      return {
        success: false,
        error: {
          type: 'unknown',
          message: 'No token provided',
          userMessage: 'Authentication token is missing. Please log in again.',
          shouldRetry: false
        }
      };
    }

    try {
      const start = Date.now();

      // 1. Setup GraphQL client with token refresh callback
      const config = new GraphQLProviderConfigData(
        token,
        environment.GRAPHQL_URI,
        environment.GRAPHQL_WS_URI,
        async () => {
          // v3.0 API - clean abstraction, no provider-specific logic!
          const token = await this.authBase.refreshToken();
          return token.idToken;
        },
        environment.MJ_CORE_SCHEMA_NAME
      );
      config.OnAuthenticationError = (error: Error) => this.handleSessionExpired(error);
      if (environment.MJAPI_URI) {
        config.MJAPIURL = environment.MJAPI_URI;
      }

      await SetupAngularGraphQLClient(config, this.ngZone);
      const end = Date.now();
      LogStatus(`[Workspace] GraphQL client setup complete: ${end - start}ms`);

      // Subscribe to cross-server cache invalidation events via GraphQL WebSocket
      // This enables real-time data refresh when other servers modify entities
      if (GraphQLDataProvider.Instance) {
          GraphQLDataProvider.Instance.SubscribeToCacheInvalidation();
          LogStatus('✓ Cache invalidation subscription active');
      }

      // 2. Load metadata and validate user
      await SharedService.RefreshData(true);
      await this.themeService.Initialize();
      await this.applyDefaultBrandTheme();
      // This service runs the one-time app login flow and is wiring up the global
      // Metadata.Provider via setupGraphQLClient above. There is no per-component
      // provider scope here.
      const md = new Metadata(); // global-provider-ok: bootstrap — wires the app's single global provider

      if (!md.CurrentUser) {
        return {
          success: false,
          error: {
            type: 'no_access',
            message: "User doesn't have access to the application",
            userMessage: "You don't have access to the application, contact your system administrator.",
            shouldRetry: false
          }
        };
      }

      // 3. Run startup validation checks (with small delay for initialization)
      setTimeout(() => {
        this.startupValidationService.validateSystemSetup();
      }, 500);

      // Clear any JWT retry timestamps on successful login
      localStorage.removeItem('jwt-retry-ts');

      return {
        success: true
      };
    } catch (err: any) {
      console.error('[Workspace] initializeWorkspace caught error:', err);
      console.error('[Workspace] Error message:', err?.message);
      console.error('[Workspace] Error stack:', err?.stack);
      if (err?.response?.errors) {
        console.error('[Workspace] GraphQL errors:', JSON.stringify(err.response.errors, null, 2));
      }
      const error = this.ClassifyError(err);
      console.error('[Workspace] Classified as:', error.type, '-', error.message);
      return {
        success: false,
        error
      };
    }
  }

  /** @deprecated Use {@link InitializeWorkspace}. */
  async initializeWorkspace(
    token: string,
    userInfo: StandardUserInfo,
    environment: WorkspaceEnvironment
  ): Promise<WorkspaceInitResult> {
    return this.InitializeWorkspace(token, userInfo, environment);
  }

  /**
   * Classify errors into actionable types
   * Replaces AppComponent error handling logic
   */
  ClassifyError(err: any): WorkspaceInitError {
    // Check for no-roles error first (highest priority)
    if (this.isNoUserRolesError(err)) {
      // Add the validation issue through the service
      this.startupValidationService.addNoRolesValidationIssue();

      return {
        type: 'no_roles',
        message: err.message || 'No user roles assigned',
        userMessage: 'Your account does not have any roles assigned. Please contact your administrator.',
        shouldRetry: false
      };
    }

    // Check for access denied
    if (err.message?.includes("don't have access")) {
      return {
        type: 'no_access',
        message: err.message,
        userMessage: err.message,
        shouldRetry: false
      };
    }

    // Check for token expiration
    const authError = this.authBase.classifyError(err);
    if (authError.type === AuthErrorType.TOKEN_EXPIRED) {
      return {
        type: 'token_expired',
        message: authError.message,
        userMessage: authError.userMessage || 'Your session has expired. Please log in again.',
        shouldRetry: true
      };
    }

    // Network / transport errors — see IsTransportError for why this is not a
    // two-word substring test any more.
    if (WorkspaceInitializerService.IsTransportError(err)) {
      return {
        type: 'network',
        message: err.message || WorkspaceInitializerService.describeTransportError(err),
        userMessage: 'We could not reach the server. Please check your connection and try again.',
        shouldRetry: true
      };
    }

    // Unknown error
    return {
      type: 'unknown',
      message: err.message || 'Unknown error',
      userMessage: 'An unexpected error occurred. Please try again.',
      shouldRetry: false
    };
  }

  /** @deprecated Use {@link ClassifyError}. */
  classifyError(err: any): WorkspaceInitError {
    return this.ClassifyError(err);
  }

  /**
   * True when the error describes the transport failing rather than the server refusing.
   *
   * One definition, shared with the metadata provider in `@memberjunction/core`
   * ({@link CoreIsTransportError}), so a shape that counts as transport for the bootstrap
   * banner counts as transport for the provider's cache fallback too — and a refusal (a key
   * without the scope, a user without the role) is "not transport" in both places.
   *
   * Static and public so the classification can be tested directly and reused without
   * standing up the service's four injected dependencies.
   */
  public static IsTransportError(err: unknown): boolean {
    return CoreIsTransportError(err);
  }

  /**
   * A message for a transport error that carries no `message` of its own — a bare
   * `{ response: { status: 504 } }`, for example. Without this the surfaced text would be
   * empty and the banner would show nothing at all.
   */
  private static describeTransportError(err: unknown): string {
    return DescribeTransportError(err);
  }

  /**
   * Org theming bootstrap: after metadata + ThemeService are ready, apply
   * the brand theme the user last chose (a starred theme they swapped to), falling back
   * to the org default. When the active theme links a Brand Kit (`BrandKitID`), resolves
   * it via `ThemeEngine.ResolveThemeWithBrandKit()` before applying the overlay under the
   * user's light/dark choice. Non-fatal — a missing Theme entity (older DBs) or no theme
   * simply leaves the stock MJ theme in place.
   */
  private async applyDefaultBrandTheme(): Promise<void> {
    try {
      const { theme, everyQuerySucceeded } = await this.loadActiveBrandTheme();
      if (!theme) {
        // The org has no active brand (and the user's selection is gone). A brand restored from
        // localStorage before bootstrap (RestorePersistedBrandOverlay) would otherwise keep
        // painting forever — a retired brand on the sign-in page and through the session, for
        // every browser that ever loaded it. Clear it only when EVERY query above succeeded: a
        // failed selection query followed by an empty org-default query proves nothing about the
        // selection, and a transient read failure must not wipe a perfectly good cached brand.
        if (everyQuerySucceeded) {
          this.themeService.ClearBrandOverlay();
        }
        return;
      }
      await this.registerActiveBrandTheme(theme);
      await this.themeService.ApplyBrandOverlay(theme.ID);
    } catch (err) {
      LogStatusEx({ message: `Org brand theme bootstrap skipped: ${err instanceof Error ? err.message : String(err)}`, verboseOnly: true });
    }
  }

  /** Queries `MJ: Themes` for the user's selected brand theme, falling back to the org default. */
  private async loadActiveBrandTheme(): Promise<{ theme?: MJThemeEntity; everyQuerySucceeded: boolean }> {
    const rv = new RunView();
    const selectedId = this.themeService.GetSelectedBrandThemeId();
    const primaryFilter = selectedId
      ? `ID = '${EscapeSQLString(selectedId)}' AND Status = 'Active'`
      : "IsDefault = 1 AND Status = 'Active'";
    let result = await rv.RunView<MJThemeEntity>({
      EntityName: 'MJ: Themes',
      ExtraFilter: primaryFilter,
      MaxRows: 1,
      SkipTotalRowCount: true,
      ResultType: 'entity_object',
    });
    let theme = result.Success ? result.Results?.[0] : undefined;
    let everyQuerySucceeded = result.Success;
    // User's selection is gone/inactive — fall back to the org default.
    if (!theme && selectedId) {
      result = await rv.RunView<MJThemeEntity>({
        EntityName: 'MJ: Themes',
        ExtraFilter: "IsDefault = 1 AND Status = 'Active'",
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'entity_object',
      });
      theme = result.Success ? result.Results?.[0] : undefined;
      everyQuerySucceeded = everyQuerySucceeded && result.Success;
    }
    return { theme, everyQuerySucceeded };
  }

  /**
   * Registers the loaded `MJ: Themes` row with `ThemeService`. When `BrandKitID` is set, ensures
   * `BrandKitEngine` is loaded and resolves Brand Kit overrides via `ThemeEngine.ResolveThemeWithBrandKit()`;
   * otherwise preserves the synchronous pure-seed registration path.
   */
  private async registerActiveBrandTheme(theme: MJThemeEntity): Promise<void> {
    const logos: ThemeLogos = {
      lightMarkURL: theme.LightMarkURL ?? undefined,
      darkMarkURL: theme.DarkMarkURL ?? undefined,
      wordmarkURL: theme.WordmarkURL ?? undefined,
      monochromeURL: theme.MonochromeURL ?? undefined,
    };
    const brandKitId = typeof theme.BrandKitID === 'string' ? theme.BrandKitID.trim() : '';
    if (brandKitId.length > 0) {
      await this.ensureBrandKitEngineReady();
      const resolver = ThemeEngine.GetBrandKitResolver() ?? BrandKitEngine.Instance;
      await this.themeService.RegisterBrandThemeWithBrandKit({
        Id: theme.ID,
        Name: theme.Name,
        Seeds: theme.Seeds,
        Description: theme.Description ?? undefined,
        Overrides: theme.Overrides ?? undefined,
        CustomCss: theme.CustomCSS ?? undefined,
        BrandKitId: brandKitId,
        BrandKitResolver: resolver,
        Logos: logos,
      });
      return;
    }

    this.themeService.RegisterBrandTheme({
      id: theme.ID,
      name: theme.Name,
      seeds: theme.Seeds,
      description: theme.Description ?? undefined,
      overrides: theme.Overrides ?? undefined,
      customCss: theme.CustomCSS ?? undefined,
      logos,
    });
  }

  /** Lazily loads `BrandKitEngine` before Brand Kit resolution; failures are non-fatal. */
  private async ensureBrandKitEngineReady(): Promise<void> {
    try {
      await BrandKitEngine.Instance.Config(false);
    } catch (err) {
      LogStatusEx({
        message: `BrandKitEngine preload skipped during theme bootstrap: ${err instanceof Error ? err.message : String(err)}`,
        verboseOnly: true,
      });
    }
  }

  /**
   * Helper function to safely check if an error is related to missing user roles
   * Extracted from AppComponent.isNoUserRolesError()
   */
  private isNoUserRolesError(err: any): boolean {
    try {
      // Check if error has response with errors array
      if (!err || typeof err !== 'object') return false;

      // Check for GraphQL-style errors
      if (err.response && Array.isArray(err.response.errors)) {
        return err.response.errors.some((e: any) =>
          e && e.message && typeof e.message === 'string' &&
          NO_USER_ROLES_PERMISSION_TEXT.test(e.message)
        );
      }

      // Check for error message directly on the error object
      if (err.message && typeof err.message === 'string') {
        return NO_USER_ROLES_PERMISSION_TEXT.test(err.message);
      }

      // Check for nested error object
      if (err.error && typeof err.error === 'object') {
        return this.isNoUserRolesError(err.error);
      }

      return false;
    } catch (e) {
      console.error('Error while checking for user roles error:', e);
      return false;
    }
  }

  /**
   * Called when token refresh fails irrecoverably mid-session.
   * Shows a brief notification overlay, then forces logout to clear caches and redirect to login.
   */
  private handleSessionExpired(error: Error): void {
    // Guard against multiple concurrent calls (e.g., parallel GraphQL requests all failing)
    if (this._sessionExpiredHandled) {
      return;
    }
    this._sessionExpiredHandled = true;

    console.warn('[Workspace] Session expired, forcing re-authentication:', error.message);

    this.showSessionExpiredOverlay();

    // Give the user a moment to read the message, then logout
    setTimeout(async () => {
      try {
        await this.authBase.logout();
      } catch (logoutError) {
        console.error('[Workspace] Error during forced logout:', logoutError);
        // Last resort: reload the page to clear state
        window.location.reload();
      }
    }, 3000);
  }

  /**
   * Creates a simple DOM overlay notifying the user their session has expired.
   * Uses inline styles so it works regardless of Angular component encapsulation.
   */
  private showSessionExpiredOverlay(): void {
    const overlay = document.createElement('div');
    overlay.setAttribute('style', [
      'position: fixed',
      'inset: 0',
      'z-index: 999999',
      'display: flex',
      'align-items: center',
      'justify-content: center',
      'background: rgba(0, 0, 0, 0.6)',
      'backdrop-filter: blur(4px)',
    ].join(';'));

    const card = document.createElement('div');
    card.setAttribute('style', [
      'background: var(--mj-bg-surface, #fff)',
      'color: var(--mj-text-primary, #333)',
      'border-radius: 12px',
      'padding: 32px 40px',
      'max-width: 420px',
      'text-align: center',
      'box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25)',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    ].join(';'));

    card.innerHTML = `
      <div style="font-size: 40px; margin-bottom: 16px;">
        <i class="fa-solid fa-clock" style="color: var(--mj-status-warning, #ef6c00);"></i>
      </div>
      <h2 style="margin: 0 0 8px; font-size: 20px; font-weight: 600;">Session Expired</h2>
      <p style="margin: 0 0 16px; font-size: 14px; color: var(--mj-text-secondary, #666);">
        Your session has expired. You will be redirected to log in again.
      </p>
      <div style="font-size: 13px; color: var(--mj-text-muted, #999);">Redirecting...</div>
    `;

    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  /**
   * Handle authentication retry with backoff
   * Replaces AppComponent.handleAuthRetry() logic
   */
  async HandleAuthRetry(error: WorkspaceInitError, currentPath: string): Promise<boolean> {
    if (!error.shouldRetry) {
      return false;
    }

    const retryKey = 'auth-retry-dt';
    const lastRetryDateTime = localStorage.getItem(retryKey);
    const yesterday = +new Date(Date.now() - 1 * 24 * 60 * 60 * 1000);
    const retriedRecently = lastRetryDateTime && +new Date(lastRetryDateTime) > yesterday;

    if (!retriedRecently && error.type === 'token_expired') {
      LogStatus('JWT Expired, retrying once: ' + error.message);
      localStorage.setItem(retryKey, new Date().toISOString());

      const login$ = this.authBase.login({ appState: { target: currentPath } });
      await lastValueFrom(login$);

      return true;
    }

    return false;
  }

  /** @deprecated Use {@link HandleAuthRetry}. */
  async handleAuthRetry(error: WorkspaceInitError, currentPath: string): Promise<boolean> {
    return this.HandleAuthRetry(error, currentPath);
  }
}
