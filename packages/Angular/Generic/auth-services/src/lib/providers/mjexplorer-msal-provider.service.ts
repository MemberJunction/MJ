import { Injectable, OnDestroy } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAuthBase } from '../mjexplorer-auth-base.service';
import { BehaviorSubject, Observable, ReplaySubject, catchError, filter, from, map, of, throwError, takeUntil, take } from 'rxjs';
import { MsalBroadcastService, MsalService, MSAL_INSTANCE, MSAL_GUARD_CONFIG, MSAL_INTERCEPTOR_CONFIG, MsalGuard } from '@azure/msal-angular';
import { AccountInfo, AuthenticationResult } from '@azure/msal-common';
import { CacheLookupPolicy, ClientAuthError, InteractionRequiredAuthError, InteractionStatus, PublicClientApplication, InteractionType, BrowserAuthError } from '@azure/msal-browser';
import { LogError, type PublicAuthProviderInfo } from '@memberjunction/core';
import { AngularAuthProviderConfig } from '../IAuthProvider';
import {
  StandardUserInfo,
  StandardAuthToken,
  StandardAuthError,
  AuthErrorType,
  TokenRefreshResult
} from '../auth-types';
/**
 * MSAL (Microsoft Authentication Library) provider implementation - v3.0.0
 *
 * Implements the abstract methods from MJAuthBase to hide MSAL-specific details.
 * The key abstraction is that MSAL stores the JWT in AuthenticationResult.idToken,
 * but consumers never need to know this detail.
 */
@Injectable({
  providedIn: 'root'
})
@RegisterClass(MJAuthBase, 'msal')
export class MJMSALProvider extends MJAuthBase implements OnDestroy {
  static readonly PROVIDER_TYPE = 'msal';
  readonly type = MJMSALProvider.PROVIDER_TYPE;

  private readonly _destroying$ = new ReplaySubject<void>(1);
  private readonly _initializationCompleted$ = new BehaviorSubject<boolean>(false);
  private _initPromise: Promise<void> | null = null;
  private _isDestroyed = false;
  /** Timestamp when a refresh-token exchange failed during token extraction, avoiding redundant 30s iframe hangs. */
  private _silentRefreshFailedAt: number | null = null;

  /**
   * Factory function to provide Angular dependencies required by MSAL
   * Stored as a static property for the factory to access without instantiation
   */
  static AngularProviderFactory = (environment: Record<string, unknown>) => [
    {
      provide: MSAL_INSTANCE,
      useValue: new PublicClientApplication({
        auth: {
          clientId: environment['CLIENT_ID'] as string,
          authority: environment['CLIENT_AUTHORITY'] as string,
          redirectUri: window.location.origin,
        },
        cache: {
          cacheLocation: 'localStorage',
        },
        system: {
          iframeBridgeTimeout: 4000,
        },
      }),
    },
    {
      provide: MSAL_GUARD_CONFIG,
      useValue: {
        interactionType: InteractionType.Redirect,
        authRequest: {
          scopes: ['User.Read'],
        },
      },
    },
    {
      provide: MSAL_INTERCEPTOR_CONFIG,
      useValue: {
        interactionType: InteractionType.Redirect,
        protectedResourceMap: new Map([['https://graph.microsoft.com/v1.0/me', ['user.read']]]),
      },
    },
    MsalService,
    MsalGuard,
    MsalBroadcastService
  ];

  /** @deprecated Use {@link AngularProviderFactory}. */
  static get angularProviderFactory() {
    return this.AngularProviderFactory;
  }
  /** @deprecated Use {@link AngularProviderFactory}. */
  static set angularProviderFactory(value) {
    this.AngularProviderFactory = value;
  }

  /**
   * Maps a catalog row onto the unprefixed keys `angularProviderFactory` reads (`CLIENT_ID` /
   * `CLIENT_AUTHORITY`), which predate the `<DRIVER>_*` convention the generic overlay emits —
   * without this mapping a metadata-configured row would be silently ignored in favour of the
   * compiled environment.
   *
   * The authority comes from `ClientConfiguration.authority` when the row supplies one; otherwise
   * it is derived from the Issuer by stripping the trailing `/v2.0` — an Entra issuer is
   * `https://login.microsoftonline.com/<tenantId>/v2.0`, and MSAL's authority is that same URL
   * without the version suffix. That derivation only holds for standard Entra tenants: rows for
   * Azure AD B2C or v1 `sts.windows.net` issuers must set `ClientConfiguration.authority`
   * explicitly, because their issuer is not a usable authority (and B2C additionally needs
   * `knownAuthorities`, which this driver does not yet plumb).
   */
  static EnvironmentFromCatalog(info: PublicAuthProviderInfo): Record<string, unknown> {
    const overlay: Record<string, unknown> = {};

    if (info.clientId) {
      overlay['CLIENT_ID'] = info.clientId;
    }

    const configuredAuthority = info.clientConfiguration?.['authority'];
    const authority =
      typeof configuredAuthority === 'string' && configuredAuthority.length > 0
        ? configuredAuthority
        : info.issuer?.replace(/\/v2\.0\/?$/, '');
    if (authority) {
      overlay['CLIENT_AUTHORITY'] = authority;
    }

    return overlay;
  }

  /**
   * Picks the cached account a session may resume as.
   *
   * MSAL keeps every account that signed in on this browser profile until it is logged out, so on a
   * shared machine the cache can hold another person's account next to the current one. The active
   * account is the one the last sign-in set, so it wins; a single cached account is unambiguous.
   * With several accounts and none active there is no way to tell whose session this is, so the
   * method returns null and the user signs in again rather than resuming as the first account listed.
   */
  static SelectSessionAccount(accounts: AccountInfo[], active: AccountInfo | null): AccountInfo | null {
    if (active) {
      const match = accounts.find((a) => a.homeAccountId === active.homeAccountId);
      if (match) {
        return match;
      }
    }
    return accounts.length === 1 ? accounts[0] : null;
  }

  constructor(public Auth: MsalService, private msalBroadcastService: MsalBroadcastService) {
    const config: AngularAuthProviderConfig = {
      name: MJMSALProvider.PROVIDER_TYPE,
      type: MJMSALProvider.PROVIDER_TYPE
    };
    super(config);
  }

  /** @deprecated Use {@link Auth}. */
  public get auth(): MsalService {
    return this.Auth;
  }
  /** @deprecated Use {@link Auth}. */
  public set auth(value: MsalService) {
    this.Auth = value;
  }

  // ============================================================================
  // LIFECYCLE METHODS
  // ============================================================================

  async initialize(): Promise<void> {
    if (this._isDestroyed) {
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
    console.debug('[MSAL] Starting initialization...');
    await this.Auth.instance.initialize();
    if (this._isDestroyed) {
      return;
    }
    console.debug('[MSAL] MSAL instance initialized');

    // Handle redirect immediately after initialization
    const redirectResponse = await this.Auth.instance.handleRedirectPromise();
    if (this._isDestroyed) {
      return;
    }
    console.debug('[MSAL] Redirect response:', redirectResponse ? 'Found' : 'None');

    if (redirectResponse && redirectResponse.account) {
      // User just logged in via redirect
      console.debug('[MSAL] Processing redirect login');
      this.Auth.instance.setActiveAccount(redirectResponse.account);
      this.updateAuthState(true);

      // Update user info from account
      const userInfo = this.mapMSALAccountToStandard(redirectResponse.account);
      this.updateUserInfo(userInfo);

      this._initializationCompleted$.next(true);
      console.debug('[MSAL] Initialization completed (redirect login)');
    } else {
      // Restore the session only from an account we can attribute to the last sign-in
      const accounts = this.Auth.instance.getAllAccounts();
      console.debug('[MSAL] Cached accounts found:', accounts.length);
      const account = MJMSALProvider.SelectSessionAccount(accounts, this.Auth.instance.getActiveAccount());

      if (account) {
        console.debug('[MSAL] Restoring session from cached account:', account.username);
        this.Auth.instance.setActiveAccount(account);
        this.updateAuthState(true);

        // Update user info from cached account
        const userInfo = this.mapMSALAccountToStandard(account);
        this.updateUserInfo(userInfo);

        this._initializationCompleted$.next(true);
        console.debug('[MSAL] Initialization completed (cached session restored)');
      } else if (accounts.length > 1) {
        console.warn('[MSAL] Several cached accounts and none marked active; not restoring a session, user needs to log in');
      } else {
        console.debug('[MSAL] No cached accounts, user needs to log in');
      }
    }

    // Subscribe to broadcast service for ongoing auth state changes
    this.msalBroadcastService.inProgress$
      .pipe(
        filter((status: InteractionStatus) => status === InteractionStatus.None),
        takeUntil(this._destroying$)
      )
      .subscribe(() => {
        // Keep the account the redirect just signed in (it is the active one); never fall back
        // to whichever cached account happens to be listed first
        const account = MJMSALProvider.SelectSessionAccount(
          this.Auth.instance.getAllAccounts(),
          this.Auth.instance.getActiveAccount()
        );

        this.updateAuthState(account !== null);

        if (account) {
          this.Auth.instance.setActiveAccount(account);
          const userInfo = this.mapMSALAccountToStandard(account);
          this.updateUserInfo(userInfo);
        } else {
          this.updateUserInfo(null);
        }

        this._initializationCompleted$.next(true);
      });
  }

  protected async loginInternal(options?: Record<string, unknown>): Promise<void> {
    await this.ensureInitialized();

    const silentRequest = {
      scopes: ['User.Read', 'email', 'profile'],
      ...options
    };

    return new Promise((resolve, reject) => {
      this.Auth.loginRedirect(silentRequest).subscribe({
        next: () => {
          resolve();
        },
        error: (error) => {
          LogError(error);
          reject(error);
        }
      });
    });
  }

  protected async logoutInternal(): Promise<void> {
    await this.ensureInitialized();
    // No account on purpose: MSAL then clears every cached account, not just the active one, so the
    // next person on this browser cannot resume a session left behind by an earlier sign-in
    this.Auth.logoutRedirect().subscribe(() => {
      // Logout will trigger a redirect
    });
  }

  async handleCallback(): Promise<void> {
    // MSAL Angular handles callbacks internally through its broadcast service
    // The handleRedirectPromise is called in initialize()
    await this.ensureInitialized();
  }

  // ============================================================================
  // ABSTRACT METHOD IMPLEMENTATIONS (v3.0.0)
  // ============================================================================

  /**
   * Extract ID token from MSAL's storage
   *
   * MSAL stores the JWT in AuthenticationResult.idToken
   * This is the key abstraction - consumers never need to know about MSAL's structure!
   */
  protected async extractIdTokenInternal(): Promise<string | null> {
    try {
      await this.ensureInitialized();

      const account = this.Auth.instance.getActiveAccount();
      if (!account) {
        return null;
      }

      // First try to get cached token from account
      // This avoids unnecessary network/iframe calls when the token is still fresh
      if (account.idToken) {
        // Check if token is expired or about to expire (within 5-minute buffer)
        // This prevents the race condition where proactive refresh hasn't completed
        // but the cached token is already expired
        if (this.isTokenValid(account.idToken, 300)) {
          this._silentRefreshFailedAt = null;
          return account.idToken;
        }

        // Token expired or near-expiry — attempt silent refresh (refresh token first, with 4s-bounded
        // iframe fallback when the 24h SPA refresh token has expired but the Entra SSO cookie is active)
        console.debug('[MSAL] Cached token expired or near-expiry, attempting silent refresh');
        try {
          const response = await this.Auth.instance.acquireTokenSilent({
            scopes: ['User.Read', 'email', 'profile'],
            account: account,
            forceRefresh: true
          });
          if (response.idToken && this.isTokenValid(response.idToken)) {
            this._silentRefreshFailedAt = null;
            return response.idToken;
          }
        } catch (refreshError) {
          console.warn('[MSAL] Silent refresh failed:', refreshError);
          if (this.isInteractionRequiredError(refreshError)) {
            this._silentRefreshFailedAt = Date.now();
          }
          return null;
        }
      }

      // If not on account or expired, try cache + refresh token (with bounded iframe fallback)
      const response = await this.Auth.instance.acquireTokenSilent({
        scopes: ['User.Read', 'email', 'profile'],
        account: account
      });

      if (response.idToken && this.isTokenValid(response.idToken)) {
        this._silentRefreshFailedAt = null;
        return response.idToken;
      }

      return null;
    } catch (error) {
      console.error('[MSAL] Error extracting ID token:', error);
      if (this.isInteractionRequiredError(error)) {
        this._silentRefreshFailedAt = Date.now();
      }
      return null;
    }
  }

  /**
   * Extract complete token info from MSAL
   *
   * Maps MSAL's AuthenticationResult to StandardAuthToken
   */
  protected async extractTokenInfoInternal(): Promise<StandardAuthToken | null> {
    try {
      await this.ensureInitialized();

      const account = this.Auth.instance.getActiveAccount();
      if (!account) {
        return null;
      }

      // Use cache-only lookup to avoid iframe timeouts during normal token extraction
      const response = await this.Auth.instance.acquireTokenSilent({
        scopes: ['User.Read', 'email', 'profile'],
        account: account,
        cacheLookupPolicy: CacheLookupPolicy.AccessToken
      });

      if (!response.idToken) {
        return null;
      }

      return {
        idToken: response.idToken,
        accessToken: response.accessToken,
        expiresAt: response.expiresOn ? response.expiresOn.getTime() : 0,
        scopes: response.scopes
      };
    } catch (error) {
      // If acquireTokenSilent fails (e.g., iframe timeout), try to use cached account data
      console.error('[MSAL] Error extracting token info:', error);

      const account = this.Auth.instance.getActiveAccount();
      if (account?.idToken) {
        // Return basic token info from account if available
        return {
          idToken: account.idToken,
          expiresAt: 0, // Unknown from account alone
          scopes: []
        };
      }

      return null;
    }
  }

  /**
   * Extract user info from MSAL account
   *
   * Maps MSAL's AccountInfo structure to StandardUserInfo
   */
  protected async extractUserInfoInternal(): Promise<StandardUserInfo | null> {
    try {
      await this.ensureInitialized();

      const account = this.Auth.instance.getActiveAccount();
      if (!account) {
        return null;
      }

      return this.mapMSALAccountToStandard(account);
    } catch (error) {
      console.error('[MSAL] Error extracting user info:', error);
      return null;
    }
  }

  /**
   * Refresh token using MSAL's silent token acquisition
   *
   * MSAL 5.x Best Practices:
   * - Pass account parameter for reliable silent acquisition
   * - Use forceRefresh: true to bypass cache and get fresh tokens from Azure AD
   * - Handle MSAL 5.x specific error codes (timed_out, no_tokens_found, etc.)
   *
   * IMPORTANT: This method is called when the server has already rejected the current
   * token as expired (JWT_EXPIRED). Using CacheLookupPolicy.Default here can return a
   * cached ID token that is still expired (e.g. when the access token has a longer
   * lifetime than the ID token). forceRefresh: true ensures a network round-trip to
   * Azure AD so both the access token and ID token are genuinely refreshed.
   */
  protected async refreshTokenInternal(): Promise<TokenRefreshResult> {
    try {
      await this.ensureInitialized();

      const account = this.Auth.instance.getActiveAccount();
      if (!account) {
        return {
          success: false,
          error: {
            type: AuthErrorType.NO_ACTIVE_SESSION,
            message: 'No active account found',
            userMessage: 'You need to log in to continue.'
          }
        };
      }

      // If extractIdTokenInternal() just attempted a refresh-token exchange within the last
      // 10 seconds and failed, skip making a redundant second attempt (or waiting for a 30-45s
      // hidden iframe timeout) and trigger interactive redirect immediately.
      if (this._silentRefreshFailedAt !== null && Date.now() - this._silentRefreshFailedAt < 10000) {
        this._silentRefreshFailedAt = null;
        console.debug('[MSAL] Refresh token already failed during token extraction — redirecting immediately');
        return {
          success: false,
          error: {
            type: AuthErrorType.INTERACTION_REQUIRED,
            message: 'Cached token and refresh token are expired or unavailable — interaction required',
            userMessage: 'Your session has expired. Redirecting to login...'
          }
        };
      }

      // MSAL 5.x: Pass account for reliable silent acquisition (refresh token first, bounded 4s iframe fallback).
      const response = await this.Auth.instance.acquireTokenSilent({
        scopes: ['User.Read', 'email', 'profile'],
        account: account,
        forceRefresh: true
      });

      if (!response.idToken) {
        return {
          success: false,
          error: {
            type: AuthErrorType.NO_ACTIVE_SESSION,
            message: 'Token refresh succeeded but no ID token returned',
            userMessage: 'Session refresh failed. Please log in again.'
          }
        };
      }

      // Safety net: verify the refreshed token is actually valid.
      // This should always pass after a forced refresh, but guards against
      // edge cases like severe clock skew between client and Azure AD.
      if (!this.isTokenValid(response.idToken)) {
        console.warn('[MSAL] Forced refresh returned an expired ID token — requesting interaction');
        return {
          success: false,
          error: {
            type: AuthErrorType.INTERACTION_REQUIRED,
            message: 'Token refresh returned an expired ID token',
            userMessage: 'Your session has expired. Redirecting to login...'
          }
        };
      }

      const token: StandardAuthToken = {
        idToken: response.idToken,
        accessToken: response.accessToken,
        expiresAt: response.expiresOn ? response.expiresOn.getTime() : 0,
        scopes: response.scopes
      };

      return {
        success: true,
        token
      };
    } catch (error) {
      console.error('[MSAL] Token refresh failed:', error);

      // Handle MSAL 5.x error codes that require user interaction
      // - timed_out: MSAL 5.x iframe timeout (replaces monitor_window_timeout from 3.x)
      // - monitor_window_timeout: Legacy MSAL 3.x iframe timeout
      // - no_tokens_found: No cached tokens available
      // - no_account_error: Account not found in cache
      // - InteractionRequiredAuthError: Server requires user interaction
      const errorCode = (error as Record<string, unknown>)?.errorCode as string | undefined;

      if (this.isInteractionRequiredError(error)) {
        // Return INTERACTION_REQUIRED error - base class will call handleSessionExpiryInternal
        return {
          success: false,
          error: {
            type: AuthErrorType.INTERACTION_REQUIRED,
            message: `Silent token refresh failed - interaction required (${errorCode || 'unknown'})`,
            userMessage: 'Your session has expired. Redirecting to login...',
            originalError: error
          }
        };
      }

      return {
        success: false,
        error: this.classifyErrorInternal(error)
      };
    }
  }

  private isInteractionRequiredError(error: unknown): boolean {
    if (error instanceof InteractionRequiredAuthError) {
      return true;
    }
    const errorCode = (error as Record<string, unknown>)?.errorCode as string | undefined;
    const interactionRequiredCodes = [
      'monitor_window_timeout',
      'timed_out',
      'no_tokens_found',
      'no_account_error',
      'login_required',
      'consent_required',
      'token_refresh_required',
      'invalid_grant'
    ];
    return interactionRequiredCodes.includes(errorCode || '');
  }

  /**
   * Classify MSAL-specific errors into semantic types
   *
   * Maps MSAL error classes to AuthErrorType enum.
   * Updated for MSAL 5.x error codes.
   */
  protected classifyErrorInternal(error: unknown): StandardAuthError {
    const errorObj = error as Record<string, unknown>;
    const message = errorObj?.['message'] as string || 'Unknown error';
    const errorCode = errorObj?.['errorCode'] as string || '';

    // Check for specific MSAL error types
    if (error instanceof InteractionRequiredAuthError) {
      return {
        type: AuthErrorType.INTERACTION_REQUIRED,
        message,
        originalError: error,
        userMessage: 'Additional authentication is required. Please log in again.'
      };
    }

    // ClientAuthError — covers codes like token_refresh_required that are not
    // surfaced through BrowserAuthError or InteractionRequiredAuthError.
    if (error instanceof ClientAuthError) {
      if (errorCode === 'token_refresh_required') {
        return {
          type: AuthErrorType.INTERACTION_REQUIRED,
          message,
          originalError: error,
          userMessage: 'Your session has expired. Please log in again.'
        };
      }

      return {
        type: AuthErrorType.TOKEN_EXPIRED,
        message,
        originalError: error,
        userMessage: 'Your session has expired. Please log in again.'
      };
    }

    if (error instanceof BrowserAuthError) {
      // Check specific error codes - MSAL 5.x codes
      if (errorCode === 'user_cancelled' || message.includes('user cancelled')) {
        return {
          type: AuthErrorType.USER_CANCELLED,
          message,
          originalError: error,
          userMessage: 'Login was cancelled.'
        };
      }

      // MSAL 5.x timeout and session errors that require interaction
      const interactionRequiredCodes = [
        'timed_out',
        'monitor_window_timeout',
        'no_tokens_found',
        'no_account_error',
        'login_required',
        'consent_required'
      ];
      if (interactionRequiredCodes.includes(errorCode)) {
        return {
          type: AuthErrorType.INTERACTION_REQUIRED,
          message,
          originalError: error,
          userMessage: 'Your session has expired. Please log in again.'
        };
      }

      return {
        type: AuthErrorType.NO_ACTIVE_SESSION,
        message,
        originalError: error,
        userMessage: 'Authentication error. Please log in again.'
      };
    }

    // Check message patterns
    if (message.includes('token') && message.includes('expired')) {
      return {
        type: AuthErrorType.TOKEN_EXPIRED,
        message,
        originalError: error,
        userMessage: 'Your session has expired. Please log in again.'
      };
    }

    if (message.includes('network') || message.includes('fetch')) {
      return {
        type: AuthErrorType.NETWORK_ERROR,
        message,
        originalError: error,
        userMessage: 'Network error. Please check your connection and try again.'
      };
    }

    if (message.includes('you need to be authorized')) {
      return {
        type: AuthErrorType.TOKEN_EXPIRED,
        message,
        originalError: error,
        userMessage: 'Your session has expired. Please log in again.'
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

  private async ensureInitialized(): Promise<void> {
    if (this._isDestroyed) {
      return;
    }
    if (!this._initPromise) {
      await this.initialize();
    } else if (!this._initializationCompleted$.value) {
      await this._initPromise;
    }
  }

  /**
   * Check if a JWT token is still valid with an optional buffer period.
   * Decodes the payload to read the `exp` claim without cryptographic verification
   * (expiry is a timing check, not an authenticity check).
   *
   * @param token - The JWT string to check
   * @param bufferSeconds - Number of seconds before actual expiry to consider the token invalid (default: 0)
   * @returns true if the token's exp claim is beyond (now + buffer), false otherwise
   */
  private isTokenValid(token: string, bufferSeconds: number = 0): boolean {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) {
        return false;
      }
      const payload = JSON.parse(atob(parts[1])) as { exp?: number };
      const expiresAtMs = (payload.exp ?? 0) * 1000;
      return expiresAtMs > Date.now() + (bufferSeconds * 1000);
    } catch {
      // If we can't decode the token, treat it as invalid
      return false;
    }
  }

  /**
   * Map MSAL AccountInfo to StandardUserInfo
   */
  private mapMSALAccountToStandard(account: AccountInfo): StandardUserInfo {
    return {
      id: account.localAccountId || account.homeAccountId,
      email: account.username || '',
      name: account.name || account.username || '',
      givenName: account.idTokenClaims?.['given_name'] as string,
      familyName: account.idTokenClaims?.['family_name'] as string,
      preferredUsername: account.username,
      emailVerified: true // MSAL doesn't provide this, assume true
    };
  }

  /**
   * Get profile picture URL from Microsoft Graph API
   *
   * MSAL requires fetching the photo from Microsoft Graph.
   * This is the key advantage of encapsulation - consumers don't need
   * to know about Graph API, they just call getProfilePictureUrl()!
   */
  protected async getProfilePictureUrlInternal(): Promise<string | null> {
    try {
      await this.ensureInitialized();

      const account = this.Auth.instance.getActiveAccount();
      if (!account) {
        return null;
      }

      // Get access token for Microsoft Graph
      const response = await this.Auth.instance.acquireTokenSilent({
        scopes: ['User.Read'],
        account: account,
        forceRefresh: false
      });

      if (!response.accessToken) {
        return null;
      }

      // Fetch photo from Microsoft Graph
      const graphResponse = await fetch('https://graph.microsoft.com/v1.0/me/photo/$value', {
        headers: { 'Authorization': `Bearer ${response.accessToken}` }
      });

      if (graphResponse.ok) {
        const blob = await graphResponse.blob();
        return URL.createObjectURL(blob);
      }

      return null;
    } catch (error) {
      console.error('[MSAL] Error getting profile picture:', error);
      return null;
    }
  }

  /**
   * Handle session expiry by redirecting to Microsoft login
   *
   * This method is called by the base class when silent token refresh fails
   * with INTERACTION_REQUIRED error. It redirects to Microsoft login and never returns.
   * After authentication, the app will reload and re-initialize with a fresh token.
   */
  protected async handleSessionExpiryInternal(): Promise<void> {
    console.debug('[MSAL] Redirecting to Microsoft login for re-authentication...');

    // Initiate redirect authentication - page will navigate away
    this.Auth.loginRedirect({
      scopes: ['User.Read', 'email', 'profile'],
      prompt: 'select_account'
    }).subscribe({
      error: (redirectError) => {
        console.error('[MSAL] Redirect initiation failed:', redirectError);
      }
    });

    // Return a promise that never resolves - page will navigate before this matters
    return new Promise<void>(() => {});
  }

  // ============================================================================
  // CONFIGURATION
  // ============================================================================

  override getRequiredConfig(): string[] {
    return ['clientId', 'tenantId'];
  }

  override validateConfig(_config: Record<string, unknown>): boolean {
    // MSAL configuration is handled by Angular module providers
    return true;
  }

  // ============================================================================
  // CLEANUP
  // ============================================================================

  ngOnDestroy(): void {
    if (this._isDestroyed) {
      return;
    }
    this._isDestroyed = true;
    this._destroying$.next();
    this._destroying$.complete();
    this._initPromise = null;
    this._initializationCompleted$.complete();
  }
}