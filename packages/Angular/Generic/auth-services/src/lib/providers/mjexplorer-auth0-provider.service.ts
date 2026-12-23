import { Injectable, OnDestroy, Provider } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAuthBase } from '../mjexplorer-auth-base.service';
import { AuthService, IdToken, User, AuthGuard, AuthConfigService, Auth0ClientService, Auth0ClientFactory, AuthClientConfig } from '@auth0/auth0-angular';
import { Observable, ReplaySubject, of, firstValueFrom } from 'rxjs';
import { take, filter, takeUntil } from 'rxjs/operators';
import { AngularAuthProviderConfig } from '../IAuthProvider';
import {
  StandardUserInfo,
  StandardAuthToken,
  StandardAuthError,
  AuthErrorType,
  TokenRefreshResult
} from '../auth-types';
/**
 * Auth0 authentication provider implementation - v3.0.0
 *
 * Implements the abstract methods from MJAuthBase to hide Auth0-specific details.
 * The key abstraction is that Auth0 stores the JWT in `idTokenClaims.__raw`,
 * but consumers never need to know this detail.
 */
@Injectable({
  providedIn: 'root'
})
@RegisterClass(MJAuthBase, 'auth0')
export class MJAuth0Provider extends MJAuthBase implements OnDestroy {
  static readonly PROVIDER_TYPE = 'auth0';
  /**
   * Maximum time (in seconds) to wait for a silent token refresh before failing over
   * to the login screen. Replaces Auth0 SPA SDK's 60-second default iframe timeout.
   */
  static readonly SILENT_REFRESH_TIMEOUT_SECONDS = 5;
  readonly type = MJAuth0Provider.PROVIDER_TYPE;
  private _initialized = false;
  private _initPromise: Promise<void> | null = null;
  private _refreshPromise: Promise<TokenRefreshResult> | null = null;
  private _staleSessionEvicted = false;
  private _isDestroyed = false;
  private readonly _destroying$ = new ReplaySubject<void>(1);

  /**
   * Factory function to provide Angular dependencies required by Auth0
   * Stored as a static property for the factory to access without instantiation
   */
  static AngularProviderFactory = (environment: Record<string, unknown>): Provider[] => {
    // Check if we're on the MCP OAuth callback path
    const isMCPOAuthCallback = window.location.pathname.startsWith('/oauth/callback');

    return [
      AuthService,
      AuthGuard,
      {
        provide: AuthConfigService,
        useValue: {
          domain: environment['AUTH0_DOMAIN'],
          clientId: environment['AUTH0_CLIENTID'],
          authorizationParams: {
            redirect_uri: window.location.origin,
            scope: 'openid profile email offline_access',
            // No audience parameter - uses ID tokens (matches pre-refactor behavior)
            // ID tokens have aud=clientId by default and contain user claims
          },
          cacheLocation: 'localstorage',
          // Enable refresh tokens so we can refresh without relying on Auth0 session cookies
          useRefreshTokens: true,
          // Disable hidden-iframe web_message fallback: in modern browsers with third-party
          // cookie restrictions (or unallowlisted localhost dev ports), iframe silent auth
          // hangs silently until authorizeTimeoutInSeconds (60s by default) when the refresh
          // token is missing or expired. Direct refresh-token grant fails fast (~150ms).
          useRefreshTokensFallback: false,
          authorizeTimeoutInSeconds: MJAuth0Provider.SILENT_REFRESH_TIMEOUT_SECONDS,
          // CRITICAL: Skip Auth0's redirect callback handling for MCP OAuth callbacks
          // The /oauth/callback path is used by MCP OAuth, not Auth0. If we don't skip,
          // Auth0 will consume the code parameter and redirect to /, preventing the
          // OAuthCallbackComponent from processing the MCP OAuth flow.
          skipRedirectCallback: isMCPOAuthCallback,
        },
      },
      {
        provide: Auth0ClientService,
        useFactory: Auth0ClientFactory.createClient,
        deps: [AuthClientConfig],
      }
    ];
  };

  /** @deprecated Use {@link AngularProviderFactory}. */
  static get angularProviderFactory() {
    return this.AngularProviderFactory;
  }
  /** @deprecated Use {@link AngularProviderFactory}. */
  static set angularProviderFactory(value) {
    this.AngularProviderFactory = value;
  }

  constructor(public Auth: AuthService) {
    const config: AngularAuthProviderConfig = {
      name: MJAuth0Provider.PROVIDER_TYPE,
      type: MJAuth0Provider.PROVIDER_TYPE
    };
    super(config);
  }

  /** @deprecated Use {@link Auth}. */
  public get auth(): AuthService {
    return this.Auth;
  }
  /** @deprecated Use {@link Auth}. */
  public set auth(value: AuthService) {
    this.Auth = value;
  }

  // ============================================================================
  // LIFECYCLE METHODS
  // ============================================================================

  async initialize(): Promise<void> {
    if (this._initialized || this._isDestroyed) {
      return;
    }
    if (this._initPromise) {
      return this._initPromise;
    }

    const initPromise = this._performInitialization().catch((err) => {
      if (this._initPromise === initPromise) {
        this._initPromise = null;
      }
      throw err;
    });
    this._initPromise = initPromise;
    return initPromise;
  }

  private async _performInitialization(): Promise<void> {
    // Wait for Auth0 SDK to finish processing any redirect callback
    await firstValueFrom(this.Auth.isLoading$.pipe(
      filter(loading => !loading),
      take(1)
    ));
    if (this._isDestroyed) {
      return;
    }

    // Get current authentication state
    let isAuthenticated = await firstValueFrom(this.Auth.isAuthenticated$);
    if (this._isDestroyed) {
      return;
    }

    // Verify cached ID token is not already expired before exposing an authenticated state
    if (isAuthenticated) {
      const claims = await firstValueFrom(this.Auth.idTokenClaims$);
      if (this._isDestroyed) {
        return;
      }
      if (!claims?.__raw || this.isClaimExpired(claims.exp)) {
        const refreshResult = await this.refreshTokenInternal();
        if (this._isDestroyed) {
          return;
        }
        isAuthenticated = refreshResult.success;
      }
    }

    // Populate user info before setting up reactive subscriptions
    if (isAuthenticated) {
      const user = await firstValueFrom(this.Auth.user$);
      if (this._isDestroyed) {
        return;
      }
      if (user) {
        const userInfo = this.mapAuth0UserToStandard(user);
        this.updateUserInfo(userInfo);
      }
    }

    // Subscribe to authentication state and user info for future changes
    this.Auth.isAuthenticated$
      .pipe(takeUntil(this._destroying$))
      .subscribe((loggedIn) => {
        if (this._staleSessionEvicted && loggedIn) {
          this.updateAuthState(false);
          return;
        }
        this.updateAuthState(loggedIn);
      });

    this.Auth.user$
      .pipe(takeUntil(this._destroying$))
      .subscribe((user) => {
        if (this._staleSessionEvicted) {
          this.updateUserInfo(null);
          return;
        }
        if (user) {
          const userInfo = this.mapAuth0UserToStandard(user);
          this.updateUserInfo(userInfo);
        } else {
          this.updateUserInfo(null);
        }
      });

    this._initialized = true;
  }

  protected async loginInternal(options?: Record<string, unknown>): Promise<void> {
    await this.ensureInitialized();
    this._staleSessionEvicted = false;
    this.Auth.loginWithRedirect(options);
  }

  protected async logoutInternal(): Promise<void> {
    // Subscribe to the Observable so Auth0 Angular SDK v2's authState.refresh() fires.
    try {
      await firstValueFrom(
        this.Auth.logout({ logoutParams: { returnTo: document.location.origin } })
      );
    } catch {
      // Expected when Auth0 redirects the browser before the Observable completes.
    }
  }

  async handleCallback(): Promise<void> {
    // Auth0 Angular SDK handles callbacks internally via interceptors
    // This method exists for interface compatibility
  }

  // ============================================================================
  // ABSTRACT METHOD IMPLEMENTATIONS (v3.0.0)
  // ============================================================================

  /**
   * Extract ID token from Auth0's storage
   *
   * Auth0 stores the JWT string in idTokenClaims.__raw.
   * Returns null if the cached claim is missing or already past its `exp` timestamp,
   * preventing known-expired localStorage tokens from being sent to GraphQL.
   */
  protected async extractIdTokenInternal(): Promise<string | null> {
    try {
      const claims = await firstValueFrom(this.Auth.idTokenClaims$);
      if (!claims?.__raw) {
        return null;
      }
      if (this.isClaimExpired(claims.exp)) {
        console.warn('[Auth0] Cached ID token is expired; refresh required.');
        return null;
      }
      // Auth0-specific detail: JWT is in __raw property
      return claims.__raw;
    } catch (error) {
      console.error('[Auth0] Error extracting ID token:', error);
      return null;
    }
  }

  /**
   * Extract complete token info from Auth0
   *
   * Maps Auth0's token structure to StandardAuthToken. Returns null if the
   * cached token is already expired.
   */
  protected async extractTokenInfoInternal(): Promise<StandardAuthToken | null> {
    try {
      const claims = await firstValueFrom(this.Auth.idTokenClaims$);
      if (!claims) {
        return null;
      }

      const idToken = claims.__raw;
      if (!idToken || this.isClaimExpired(claims.exp)) {
        return null;
      }

      return {
        idToken,
        expiresAt: claims.exp ? claims.exp * 1000 : 0, // Convert to milliseconds
        scopes: claims.scope ? claims.scope.split(' ') : undefined
      };
    } catch (error) {
      console.error('[Auth0] Error extracting token info:', error);
      return null;
    }
  }

  /**
   * Extract user info from Auth0 claims
   *
   * Maps Auth0's user object structure to StandardUserInfo
   */
  protected async extractUserInfoInternal(): Promise<StandardUserInfo | null> {
    try {
      const user = await firstValueFrom(this.Auth.user$);
      if (!user) {
        return null;
      }

      return this.mapAuth0UserToStandard(user);
    } catch (error) {
      console.error('[Auth0] Error extracting user info:', error);
      return null;
    }
  }

  /**
   * Refresh token using Auth0's silent authentication
   *
   * Uses cacheMode: 'off' to bypass cache and force token refresh
   * With useRefreshTokens: true and offline_access scope, this will use refresh tokens
   */
  protected async refreshTokenInternal(): Promise<TokenRefreshResult> {
    if (this._refreshPromise) {
      return this._refreshPromise;
    }

    const refreshPromise = this._performRefreshToken().finally(() => {
      if (this._refreshPromise === refreshPromise) {
        this._refreshPromise = null;
      }
    });
    this._refreshPromise = refreshPromise;
    return refreshPromise;
  }

  private async _performRefreshToken(): Promise<TokenRefreshResult> {
    try {
      console.log('[Auth0] Attempting to refresh token...');

      // Force token refresh from server, bounded by SILENT_REFRESH_TIMEOUT_SECONDS
      await firstValueFrom(this.Auth.getAccessTokenSilently({
        cacheMode: 'off',
        timeoutInSeconds: MJAuth0Provider.SILENT_REFRESH_TIMEOUT_SECONDS
      }));

      // Small delay to ensure Auth0 SDK has updated observables
      await new Promise(resolve => setTimeout(resolve, 100));

      // Extract fresh token info from updated observables
      const token = await this.extractTokenInfoInternal();

      if (!token) {
        this.evictStaleAuthState();
        return {
          success: false,
          error: {
            type: AuthErrorType.NO_ACTIVE_SESSION,
            message: 'Token refresh succeeded but could not extract a non-expired token',
            userMessage: 'Session refresh failed. Please log in again.'
          }
        };
      }

      this._staleSessionEvicted = false;
      console.log('[Auth0] Token refresh successful', {
        expiresAt: new Date(token.expiresAt).toISOString()
      });

      return {
        success: true,
        token
      };
    } catch (error) {
      console.error('[Auth0] Token refresh failed:', error);
      this.evictStaleAuthState();

      return {
        success: false,
        error: this.classifyErrorInternal(error)
      };
    }
  }

  /**
   * Classify Auth0-specific errors into semantic types
   *
   * Maps Auth0 error patterns to AuthErrorType enum
   */
  protected classifyErrorInternal(error: unknown): StandardAuthError {
    const errorObj = error as Record<string, unknown>;
    const message = errorObj?.['message'] as string || 'Unknown error';
    const errorType = errorObj?.['error'] as string || '';
    const lowerMessage = message.toLowerCase();
    const lowerErrorType = errorType.toLowerCase();

    // Check for specific Auth0 token/refresh expiration patterns
    if (
      lowerMessage.includes('jwt expired') ||
      lowerMessage.includes('token expired') ||
      lowerMessage.includes('missing refresh token') ||
      lowerMessage.includes('invalid refresh token') ||
      lowerMessage.includes('invalid_grant') ||
      lowerMessage.includes('timeout') ||
      lowerErrorType === 'missing_refresh_token' ||
      lowerErrorType === 'invalid_grant' ||
      lowerErrorType === 'timeout'
    ) {
      return {
        type: AuthErrorType.TOKEN_EXPIRED,
        message,
        originalError: error,
        userMessage: 'Your session has expired. Please log in again.'
      };
    }

    if (lowerErrorType === 'login_required' || lowerMessage.includes('login_required')) {
      return {
        type: AuthErrorType.NO_ACTIVE_SESSION,
        message,
        originalError: error,
        userMessage: 'You need to log in to continue.'
      };
    }

    if (lowerErrorType === 'consent_required' || lowerMessage.includes('consent_required')) {
      return {
        type: AuthErrorType.INTERACTION_REQUIRED,
        message,
        originalError: error,
        userMessage: 'Additional permissions are required. Please log in again.'
      };
    }

    if (lowerMessage.includes('user closed') || lowerMessage.includes('cancelled')) {
      return {
        type: AuthErrorType.USER_CANCELLED,
        message,
        originalError: error,
        userMessage: 'Login was cancelled.'
      };
    }

    if (lowerMessage.includes('network') || lowerMessage.includes('fetch')) {
      return {
        type: AuthErrorType.NETWORK_ERROR,
        message,
        originalError: error,
        userMessage: 'Network error. Please check your connection and try again.'
      };
    }

    // Default to unknown error
    return {
      type: AuthErrorType.UNKNOWN_ERROR,
      message,
      originalError: error,
      userMessage: 'An unexpected error occurred. Please try again.'
    };
  }

  // ============================================================================
  // HELPER METHODS
  // ============================================================================

  /**
   * Returns true if a numeric JWT `exp` claim (in epoch seconds) is at or before the current time.
   */
  private isClaimExpired(expSeconds: number | undefined): boolean {
    if (typeof expSeconds !== 'number' || expSeconds <= 0) {
      return false;
    }
    return expSeconds * 1000 <= Date.now();
  }

  /**
   * Removes cached Auth0 SPA SDK entries (`@@auth0spajs@@*`) from localStorage and
   * marks the provider as unauthenticated so the login screen renders immediately
   * when silent token refresh fails.
   */
  private evictStaleAuthState(): void {
    this._staleSessionEvicted = true;
    try {
      if (typeof localStorage !== 'undefined') {
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith('@@auth0spajs@@')) {
            keysToRemove.push(key);
          }
        }
        for (const key of keysToRemove) {
          localStorage.removeItem(key);
        }
      }
    } catch {
      // Ignore storage access errors in restricted environments
    }
    this.updateAuthState(false);
    this.updateUserInfo(null);
  }

  private async ensureInitialized(): Promise<void> {
    if (!this._initialized) {
      await this.initialize();
    }
  }

  /**
   * Map Auth0 User object to StandardUserInfo
   */
  private mapAuth0UserToStandard(user: User): StandardUserInfo {
    return {
      id: user.sub || '',
      email: user.email || '',
      name: user.name || '',
      givenName: user.given_name,
      familyName: user.family_name,
      preferredUsername: user.nickname,
      pictureUrl: user.picture,
      locale: user.locale,
      emailVerified: user.email_verified
    };
  }

  /**
   * Get profile picture URL from Auth0
   *
   * Auth0 includes the picture URL directly in user claims.
   * No additional API call needed.
   */
  protected async getProfilePictureUrlInternal(): Promise<string | null> {
    try {
      const user = await firstValueFrom(this.Auth.user$);
      return user?.picture || null;
    } catch (error) {
      console.error('[Auth0] Error getting profile picture:', error);
      return null;
    }
  }

  /**
   * Handle session expiry - no-op for Auth0
   *
   * Auth0 uses refresh tokens (offline_access scope), so it doesn't need
   * interactive re-authentication when tokens expire. If refresh fails,
   * the base class will throw an error and the user must log out/in manually.
   */
  protected async handleSessionExpiryInternal(): Promise<void> {
    // No-op - Auth0 doesn't need interactive re-auth
    return;
  }

  // ============================================================================
  // CONFIGURATION
  // ============================================================================

  override getRequiredConfig(): string[] {
    return ['clientId', 'domain'];
  }

  override validateConfig(_config: Record<string, unknown>): boolean {
    // Auth0 configuration is handled by Angular module providers
    return true;
  }

  ngOnDestroy(): void {
    if (this._isDestroyed) {
      return;
    }
    this._isDestroyed = true;
    this._destroying$.next();
    this._destroying$.complete();
    this._initPromise = null;
    this._refreshPromise = null;
  }
}
