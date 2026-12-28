import { Injectable, Inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { Observable, BehaviorSubject, from } from 'rxjs';
import { MJAuthBase } from '../mjexplorer-auth-base.service';
import { AngularAuthProviderConfig } from '../IAuthProvider';
import OktaAuth, { AuthState, OktaAuthOptions, IDToken, AccessToken } from '@okta/okta-auth-js';
import {
  StandardUserInfo,
  StandardAuthToken,
  StandardAuthError,
  AuthErrorType,
  TokenRefreshResult
} from '../auth-types';

type SdkAuthState = Pick<AuthState, 'isAuthenticated' | 'idToken'>;

/**
 * Okta authentication provider implementation - v3.0.0
 *
 * Implements the abstract methods from MJAuthBase to hide Okta-specific details.
 * The key abstraction is that Okta stores the JWT in IDToken.idToken,
 * but consumers never need to know this detail.
 */
@Injectable({
  providedIn: 'root'
})
@RegisterClass(MJAuthBase, 'okta')
export class MJOktaProvider extends MJAuthBase {
  static readonly PROVIDER_TYPE = 'okta';
  readonly type = MJOktaProvider.PROVIDER_TYPE;
  private oktaAuth: OktaAuth;
  private _initPromise: Promise<void> | null = null;
  private _redirectPromise: Promise<void> | null = null;
  private _redirectHandled = false;
  private _refreshPromise: Promise<TokenRefreshResult> | null = null;
  private _activeRefreshCount = 0;

  /**
   * Factory function to provide Angular dependencies required by Okta
   * Stored as a static property for the factory to access without instantiation
   */
  static AngularProviderFactory = (environment: Record<string, unknown>) => [
    {
      provide: 'oktaConfig',
      useValue: {
        clientId: environment['OKTA_CLIENTID'],
        domain: environment['OKTA_DOMAIN'],
        issuer: environment['OKTA_ISSUER'] || `https://${environment['OKTA_DOMAIN']}/oauth2/default`,
        redirectUri: environment['OKTA_REDIRECT_URI'] || window.location.origin,
        scopes: environment['OKTA_SCOPES'] || ['openid', 'profile', 'email']
      }
    }
  ];

  /** @deprecated Use {@link AngularProviderFactory}. */
  static get angularProviderFactory() {
    return this.AngularProviderFactory;
  }
  /** @deprecated Use {@link AngularProviderFactory}. */
  static set angularProviderFactory(value) {
    this.AngularProviderFactory = value;
  }

  constructor(@Inject('oktaConfig') private oktaConfig: OktaAuthOptions & { domain?: string }) {
    const config: AngularAuthProviderConfig = {
      name: MJOktaProvider.PROVIDER_TYPE,
      type: MJOktaProvider.PROVIDER_TYPE
    };
    super(config);

    // Build configuration with defaults
    const oktaAuthConfig: OktaAuthOptions = {
      clientId: this.oktaConfig.clientId,
      redirectUri: this.oktaConfig.redirectUri || window.location.origin + '/callback',
      scopes: this.oktaConfig.scopes || ['openid', 'profile', 'email'],
      pkce: true, // Use PKCE for security
      ...this.oktaConfig,
      // Set issuer after spread to ensure it's not overwritten if not present in config
      issuer: this.oktaConfig.issuer || (this.oktaConfig.domain ? `https://${this.oktaConfig.domain}/oauth2/default` : '')
    };

    this.oktaAuth = new OktaAuth(oktaAuthConfig);

    // Listen for token events
    this.oktaAuth.authStateManager.subscribe((authState: unknown) => {
      if (this._activeRefreshCount > 0) {
        return;
      }

      this.applySdkAuthState(authState as SdkAuthState);
    });
  }

  private applySdkAuthState(state: SdkAuthState): void {
    this.updateAuthState(state.isAuthenticated || false);

    if (state.isAuthenticated && state.idToken) {
      const userInfo = this.mapOktaTokenToStandard(state.idToken);
      this.updateUserInfo(userInfo);
    } else {
      this.updateUserInfo(null);
    }
  }

  /** Recomputes the SDK's auth state from its stored tokens and publishes it. */
  private async publishCurrentAuthState(): Promise<void> {
    try {
      this.applySdkAuthState(await this.oktaAuth.authStateManager.updateAuthState());
    } catch (error) {
      console.warn('[Okta] Error reading the auth state after a token refresh:', error);
    }
  }

  // ============================================================================
  // LIFECYCLE METHODS
  // ============================================================================

  async initialize(): Promise<void> {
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
    // Check URL for logout indicator
    const urlParams = new URLSearchParams(window.location.search);
    const isPostLogout = urlParams.has('logout');

    if (isPostLogout) {
      // Clear the logout query string and remain signed out
      window.history.replaceState({}, document.title, window.location.pathname);
      return;
    }

    // Process an active or pending OAuth login redirect once
    if (this._redirectPromise || (!this._redirectHandled && this.oktaAuth.isLoginRedirect())) {
      try {
        await this.handleLoginRedirectOnce();
      } catch (error) {
        console.error('[Okta] Initialization redirect handling error:', error);
      }
      return;
    }

    // Check for an existing session when not returning from a redirect
    try {
      const isAuthenticated = await this.oktaAuth.isAuthenticated();

      if (isAuthenticated) {
        const idToken = await this.oktaAuth.tokenManager.get('idToken') as IDToken;

        if (idToken?.idToken) {
          this.updateAuthState(true);

          const userInfo = this.mapOktaTokenToStandard(idToken);
          this.updateUserInfo(userInfo);
        } else {
          this.updateAuthState(false);
        }
      }
    } catch (error) {
      console.warn('[Okta] Error checking authentication status:', error);
    }
  }

  /**
   * Processes the OAuth login redirect at most once across concurrent callers.
   */
  private handleLoginRedirectOnce(): Promise<void> {
    if (this._redirectHandled) {
      return Promise.resolve();
    }
    if (this._redirectPromise) {
      return this._redirectPromise;
    }

    const redirectPromise = this.performLoginRedirect().then(
      () => {
        this._redirectHandled = true;
        this._redirectPromise = null;
      },
      (err) => {
        if (this._redirectPromise === redirectPromise) {
          this._redirectPromise = null;
        }
        throw err;
      }
    );
    this._redirectPromise = redirectPromise;
    return redirectPromise;
  }

  private async performLoginRedirect(): Promise<void> {
    await this.oktaAuth.handleRedirect();

    const authState = await this.oktaAuth.authStateManager.getAuthState();
    if (authState?.isAuthenticated) {
      this.updateAuthState(true);

      const idToken = await this.oktaAuth.tokenManager.get('idToken') as IDToken;
      if (idToken) {
        const userInfo = this.mapOktaTokenToStandard(idToken);
        this.updateUserInfo(userInfo);
      }
    }
  }

  protected async loginInternal(options?: Record<string, unknown>): Promise<void> {
    try {
      if (this._redirectPromise || (!this._redirectHandled && this.oktaAuth.isLoginRedirect())) {
        await this.handleLoginRedirectOnce();
        return;
      }

      // Start the login flow
      await this.oktaAuth.signInWithRedirect({
        originalUri: (options?.['targetUrl'] as string) || '/',
        ...options
      });
    } catch (error) {
      console.error('[Okta] Login error:', error);
      throw error;
    }
  }

  protected async logoutInternal(): Promise<void> {
    try {
      // Clear the local authentication state immediately
      this.updateAuthState(false);
      this.updateUserInfo(null);

      // Clear all tokens from local storage
      await this.oktaAuth.tokenManager.clear();

      // Sign out from Okta completely
      await this.oktaAuth.signOut({
        postLogoutRedirectUri: window.location.origin,
        clearTokensBeforeRedirect: true
      });

      // Note: The signOut call will redirect the browser, so code after this won't execute
    } catch (error) {
      console.error('[Okta] Logout error:', error);
      // If logout fails, at least clear local state and reload
      window.location.href = window.location.origin;
    }
  }

  async handleCallback(): Promise<void> {
    try {
      if (this._redirectPromise || (!this._redirectHandled && this.oktaAuth.isLoginRedirect())) {
        await this.handleLoginRedirectOnce();
      }
    } catch (error) {
      console.error('[Okta] Callback handling error:', error);
      throw error;
    }
  }

  // ============================================================================
  // ABSTRACT METHOD IMPLEMENTATIONS (v3.0.0)
  // ============================================================================

  /**
   * Extract ID token from Okta's storage
   *
   * Okta stores the JWT in IDToken.idToken
   * This is the key abstraction - consumers never need to know about Okta's structure!
   */
  protected async extractIdTokenInternal(): Promise<string | null> {
    try {
      const idToken = await this.oktaAuth.tokenManager.get('idToken') as IDToken;
      // Okta-specific detail: JWT is in idToken property
      return idToken?.idToken || null;
    } catch (error) {
      console.error('[Okta] Error extracting ID token:', error);
      return null;
    }
  }

  /**
   * Extract complete token info from Okta
   *
   * Maps Okta's token structure to StandardAuthToken
   */
  protected async extractTokenInfoInternal(): Promise<StandardAuthToken | null> {
    try {
      const idToken = await this.oktaAuth.tokenManager.get('idToken') as IDToken;
      const accessToken = await this.oktaAuth.tokenManager.get('accessToken') as AccessToken;

      if (!idToken?.idToken) {
        return null;
      }

      return {
        idToken: idToken.idToken,
        accessToken: accessToken?.accessToken,
        expiresAt: idToken.expiresAt ? idToken.expiresAt * 1000 : 0, // Convert to milliseconds
        scopes: idToken.scopes
      };
    } catch (error) {
      console.error('[Okta] Error extracting token info:', error);
      return null;
    }
  }

  /**
   * Extract user info from Okta claims
   *
   * Maps Okta's IDToken structure to StandardUserInfo
   */
  protected async extractUserInfoInternal(): Promise<StandardUserInfo | null> {
    try {
      const idToken = await this.oktaAuth.tokenManager.get('idToken') as IDToken;
      if (!idToken) {
        return null;
      }

      return this.mapOktaTokenToStandard(idToken);
    } catch (error) {
      console.error('[Okta] Error extracting user info:', error);
      return null;
    }
  }

  /**
   * Refresh token using Okta's token renewal
   *
   * Uses renewTokens() to get new tokens silently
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
    this._activeRefreshCount++;
    try {
      console.log('[Okta] Attempting to refresh token...');

      // First check if we're authenticated
      const isAuthenticated = await this.oktaAuth.isAuthenticated();

      if (!isAuthenticated) {
        return {
          success: false,
          error: {
            type: AuthErrorType.NO_ACTIVE_SESSION,
            message: 'User is not authenticated',
            userMessage: 'You need to log in to continue.'
          }
        };
      }

      // Check if tokens exist
      const idToken = await this.oktaAuth.tokenManager.get('idToken') as IDToken;
      const accessToken = await this.oktaAuth.tokenManager.get('accessToken') as AccessToken;

      if (!idToken || !accessToken) {
        return {
          success: false,
          error: {
            type: AuthErrorType.NO_ACTIVE_SESSION,
            message: 'No tokens available to refresh',
            userMessage: 'Session not found. Please log in again.'
          }
        };
      }

      // Attempt to renew tokens
      const renewedTokens = await this.oktaAuth.token.renewTokens();

      if (renewedTokens.idToken) {
        // Store the renewed tokens
        this.oktaAuth.tokenManager.setTokens(renewedTokens);

        // Wait briefly for SDK token state propagation
        await new Promise(resolve => setTimeout(resolve, 100));

        const newIdToken = renewedTokens.idToken as IDToken;
        console.log('[Okta] Token refresh successful', {
          expiresAt: newIdToken.expiresAt ? new Date(newIdToken.expiresAt * 1000).toISOString() : 'N/A'
        });

        const token: StandardAuthToken = {
          idToken: newIdToken.idToken || '',
          accessToken: renewedTokens.accessToken?.accessToken,
          expiresAt: newIdToken.expiresAt ? newIdToken.expiresAt * 1000 : 0,
          scopes: newIdToken.scopes
        };

        return {
          success: true,
          token
        };
      }

      return {
        success: false,
        error: {
          type: AuthErrorType.NO_ACTIVE_SESSION,
          message: 'Token renewal succeeded but no ID token returned',
          userMessage: 'Session refresh failed. Please log in again.'
        }
      };
    } catch (error) {
      console.error('[Okta] Token refresh failed:', error);

      return {
        success: false,
        error: this.classifyErrorInternal(error)
      };
    } finally {
      this._activeRefreshCount--;
      if (this._activeRefreshCount === 0) {
        await this.publishCurrentAuthState();
      }
    }
  }

  /**
   * Classify Okta-specific errors into semantic types
   *
   * Maps Okta error patterns to AuthErrorType enum.
   * Updated for okta-auth-js v7.x error codes.
   *
   * Error sources:
   * - errorCode: From Okta SDK errors (AuthSdkError, AuthApiError)
   * - error: From OAuth /token endpoint responses (invalid_grant, access_denied, etc.)
   */
  protected classifyErrorInternal(error: unknown): StandardAuthError {
    const errorObj = error as Record<string, unknown>;
    const message = errorObj?.['message'] as string || 'Unknown error';
    const errorCode = errorObj?.['errorCode'] as string || '';
    // OAuth errors from /token endpoint use 'error' field instead of 'errorCode'
    const oauthError = errorObj?.['error'] as string || '';

    // Handle invalid_grant - refresh token is invalid or expired
    // This is a common error when refresh tokens expire or are revoked
    if (errorCode === 'invalid_grant' || oauthError === 'invalid_grant' ||
        message.includes('refresh token is invalid or expired')) {
      return {
        type: AuthErrorType.TOKEN_EXPIRED,
        message,
        originalError: error,
        userMessage: 'Your session has expired. Please log in again.'
      };
    }

    // Handle access_denied - user or server denied the request
    if (errorCode === 'access_denied' || oauthError === 'access_denied' ||
        message.includes('access_denied')) {
      return {
        type: AuthErrorType.USER_CANCELLED,
        message,
        originalError: error,
        userMessage: 'Access was denied. Please try again.'
      };
    }

    // Check for specific Okta error patterns
    if (errorCode === 'login_required' || oauthError === 'login_required' ||
        message.includes('login_required')) {
      return {
        type: AuthErrorType.NO_ACTIVE_SESSION,
        message,
        originalError: error,
        userMessage: 'You need to log in to continue.'
      };
    }

    if (message.includes('not to prompt') || message.includes('consent_required') ||
        oauthError === 'consent_required') {
      return {
        type: AuthErrorType.INTERACTION_REQUIRED,
        message,
        originalError: error,
        userMessage: 'Additional authentication is required. Please log in again.'
      };
    }

    // Handle both user_cancelled (SDK) and user_canceled_request (OAuth redirect)
    if (errorCode === 'user_cancelled' || errorCode === 'user_canceled_request' ||
        oauthError === 'user_canceled_request' ||
        message.includes('user cancelled') || message.includes('user canceled')) {
      return {
        type: AuthErrorType.USER_CANCELLED,
        message,
        originalError: error,
        userMessage: 'Login was cancelled.'
      };
    }

    if (message.includes('token expired') || message.includes('invalid_token') || message.includes('unauthorized')) {
      return {
        type: AuthErrorType.TOKEN_EXPIRED,
        message,
        originalError: error,
        userMessage: 'Your session has expired. Please log in again.'
      };
    }

    if (message.includes('network') || message.includes('fetch') || message.includes('Load failed')) {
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
   * Map Okta IDToken to StandardUserInfo
   */
  private mapOktaTokenToStandard(idToken: IDToken): StandardUserInfo {
    const claims = idToken.claims;

    return {
      id: claims.sub || '',
      email: claims.email as string || '',
      name: claims.name as string || '',
      givenName: claims.given_name as string,
      familyName: claims.family_name as string,
      preferredUsername: claims.preferred_username as string,
      emailVerified: claims.email_verified as boolean
    };
  }

  /**
   * Get profile picture URL from Okta
   *
   * Okta may include picture URL in user claims, similar to Auth0.
   * If available, we can also fetch from Okta's /userinfo endpoint.
   */
  protected async getProfilePictureUrlInternal(): Promise<string | null> {
    try {
      const idToken = await this.oktaAuth.tokenManager.get('idToken') as IDToken;
      if (!idToken) {
        return null;
      }

      // Check if picture is in claims
      const pictureUrl = idToken.claims.picture as string;
      if (pictureUrl) {
        return pictureUrl;
      }

      // Alternatively, fetch from userinfo endpoint
      const user = await this.oktaAuth.getUser();
      return (user?.picture as string) || null;
    } catch (error) {
      console.error('[Okta] Error getting profile picture:', error);
      return null;
    }
  }

  /**
   * Handle session expiry - no-op for Okta
   *
   * Okta uses refresh tokens, so it doesn't need interactive re-authentication
   * when tokens expire. If refresh fails, the base class will throw an error
   * and the user must log out/in manually.
   */
  protected async handleSessionExpiryInternal(): Promise<void> {
    // No-op - Okta doesn't need interactive re-auth
    return;
  }

  // ============================================================================
  // CONFIGURATION
  // ============================================================================

  override getRequiredConfig(): string[] {
    return ['clientId', 'domain'];
  }

  override validateConfig(config: Record<string, unknown>): boolean {
    return !!(config['clientId'] && (config['domain'] || config['issuer']));
  }
}
