import { Injectable } from '@angular/core';
import { Observable, BehaviorSubject, from } from 'rxjs';
import { Metadata } from '@memberjunction/core';
import { IAngularAuthProvider, AngularAuthProviderConfig } from './IAuthProvider';
import {
  StandardUserInfo,
  StandardAuthToken,
  StandardAuthError,
  TokenRefreshResult,
  SessionScope
} from './auth-types';
import {
  DetectDesktopBridge,
  type DesktopBridgeAuthSession,
  type DesktopBridgeAuthSessionChangedEvent,
  type DesktopBridgePkceStartRequest,
  type DesktopPreloadBridgeContract,
} from './desktop-bridge.types';
import {
  ClearPostLoginReturnUrl,
  ConsumePostLoginReturnUrl,
  StashPostLoginReturnUrl,
} from './post-login-return-url';

/**
 * Base class for Angular authentication providers - v3.0.0
 *
 * Provides common functionality and enforces the provider interface.
 * All concrete providers (MSAL, Auth0, Okta) should extend this class.
 *
 * ## Key Improvements in v3.0:
 * - Proper abstraction - no more leaky provider-specific logic
 * - Standardized types - no more `any` types
 * - Clean token access - no more `__raw || idToken` patterns
 * - Semantic error handling - no more provider-specific error checks
 *
 * ## For Provider Implementers:
 * Extend this class and implement the abstract methods:
 * - `extractIdTokenInternal()` - Extract token from provider storage
 * - `extractTokenInfoInternal()` - Extract full token info
 * - `extractUserInfoInternal()` - Map claims to StandardUserInfo
 * - `refreshTokenInternal()` - Implement refresh mechanism
 * - `classifyErrorInternal()` - Map errors to AuthErrorType
 *
 * @version 3.0.0
 */
@Injectable()
export abstract class MJAuthBase implements IAngularAuthProvider {
  protected config: AngularAuthProviderConfig;

  // State management with proper types (no more 'any'!)
  protected isAuthenticated$ = new BehaviorSubject<boolean>(false);
  protected userInfo$ = new BehaviorSubject<StandardUserInfo | null>(null);
  protected userEmail$ = new BehaviorSubject<string>('');

  private _initialPath: string | null = null;
  private _initialSearch: string | null = null;

  /**
   * Contains the initial path from window.location.pathname before any work was done by auth services
   */
  get initialPath(): string | null {
    return this._initialPath;
  }

  /**
   * Contains the initial search/query string from window.location.search before any work was done by auth services
   */
  get initialSearch(): string | null {
    return this._initialSearch;
  }

  /**
   * Provider type identifier
   * Must be implemented by concrete providers
   */
  abstract readonly type: string;

  constructor(config: AngularAuthProviderConfig) {
    this.config = config;
    this._initialPath = window.location.pathname;
    this._initialSearch = window.location.search;
  }

  // ============================================================================
  // ABSTRACT METHODS (Must be implemented by concrete providers)
  // ============================================================================

  /**
   * Initialize the provider
   *
   * Subclasses should override to set up provider-specific initialization,
   * handle redirect callbacks, restore sessions, etc.
   */
  abstract initialize(): Promise<void>;

  /**
   * Internal login implementation
   *
   * Subclasses implement provider-specific login flow.
   * This is called by the public login() method.
   */
  protected abstract loginInternal(options?: Record<string, unknown>): Promise<void>;

  /**
   * Provider-specific logout implementation
   *
   * Subclasses implement provider-specific logout flow (redirect, SDK logout, etc.).
   * The base class `logout()` calls `clearClientCaches()` before invoking this method,
   * so providers do NOT need to handle cache clearing themselves.
   */
  protected abstract logoutInternal(): Promise<void>;

  /**
   * Handle OAuth callback
   *
   * Subclasses implement provider-specific callback handling.
   */
  abstract handleCallback(): Promise<void>;

  /**
   * Extract ID token from provider-specific storage
   *
   * This is where providers hide their implementation details.
   * - Auth0: Extracts from claims.__raw
   * - MSAL: Extracts from response.idToken
   * - Okta: Extracts from authState.idToken
   *
   * @returns Promise resolving to token string or null if not authenticated
   */
  protected abstract extractIdTokenInternal(): Promise<string | null>;

  /**
   * Extract complete token info from provider-specific storage
   *
   * Maps provider-specific token structure to StandardAuthToken.
   *
   * @returns Promise resolving to StandardAuthToken or null if not authenticated
   */
  protected abstract extractTokenInfoInternal(): Promise<StandardAuthToken | null>;

  /**
   * Extract user info from provider-specific claims
   *
   * Maps provider-specific claim structure to StandardUserInfo.
   * This is where providers translate their claims (sub, email, name, etc.)
   * into the standard structure.
   *
   * @returns Promise resolving to StandardUserInfo or null if not authenticated
   */
  protected abstract extractUserInfoInternal(): Promise<StandardUserInfo | null>;

  /**
   * Refresh token using provider-specific mechanism
   *
   * Implements the provider's token refresh logic using whatever mechanism
   * is appropriate (silent refresh with refresh tokens, iframe-based token
   * acquisition, etc.).
   *
   * Should return success with token if refresh succeeds, or failure with
   * appropriate error type (TOKEN_EXPIRED, INTERACTION_REQUIRED, etc.) if
   * refresh fails.
   *
   * @returns Promise resolving to TokenRefreshResult indicating success/failure
   */
  protected abstract refreshTokenInternal(): Promise<TokenRefreshResult>;

  /**
   * Classify provider-specific error into standard error type
   *
   * Maps provider-specific errors to semantic AuthErrorType values.
   * Examines error objects, error codes, and messages to determine the
   * appropriate category (TOKEN_EXPIRED, INTERACTION_REQUIRED, NETWORK_ERROR, etc.).
   *
   * @param error The error to classify
   * @returns StandardAuthError with categorized type and user-friendly message
   */
  protected abstract classifyErrorInternal(error: unknown): StandardAuthError;

  /**
   * Get profile picture URL from auth provider
   *
   * Retrieves the user's profile picture using provider-specific mechanisms.
   * Some providers include the URL in user claims, others require API calls
   * to fetch the image.
   *
   * @returns Promise resolving to image URL or null if not available
   */
  protected abstract getProfilePictureUrlInternal(): Promise<string | null>;

  /**
   * Handle session expiry when silent refresh fails
   *
   * Called internally when silent token refresh fails with TOKEN_EXPIRED or
   * INTERACTION_REQUIRED errors. Providers that support refresh tokens can
   * implement this as a no-op. Providers that require interactive re-authentication
   * should initiate the appropriate flow (redirect, popup, etc.).
   *
   * Note: If this method redirects the page, it may never return. The app will
   * reload after authentication completes and re-initialize with a fresh token.
   *
   * @returns Promise that resolves if re-auth completed, or never returns if redirected
   */
  protected abstract handleSessionExpiryInternal(): Promise<void>;

  // ============================================================================
  // PUBLIC API (Concrete implementations using abstract internals)
  // ============================================================================

  /**
   * Public login method with Observable wrapper for backward compatibility
   *
   * Consumers can use either:
   * - `await this.authBase.login()` (Promise)
   * - `this.authBase.login().subscribe()` (Observable)
   */
  login(options?: Record<string, unknown>): Observable<void> {
    // Preserve deep links (for example `/app/inbox?notification=<id>`) across interactive IdP redirects.
    const explicitReturnUrl = typeof options?.['returnUrl'] === 'string' ? options['returnUrl'] : undefined;
    StashPostLoginReturnUrl(explicitReturnUrl);
    return from(this.loginInternal(options));
  }

  /**
   * Consumes any safe, unexpired post-login return URL stashed before an interactive OAuth redirect.
   * Returns `null` when none was stashed or when the URL failed validation / expired.
   */
  consumePostLoginReturnUrl(): string | null {
    return ConsumePostLoginReturnUrl();
  }

  /**
   * Logout — clears all MJ client-side caches then delegates to the provider.
   *
   * Cache clearing happens universally regardless of auth provider so that a
   * subsequent login as a different user never sees the previous user's data.
   * Providers that need to clear additional caches should override
   * `logoutInternal()` and call `super.logoutInternal()` if applicable.
   */
  async logout(): Promise<void> {
    ClearPostLoginReturnUrl();
    await this.clearClientCaches();
    await this.logoutInternal();
  }

  /**
   * localStorage keys that survive a logout (e.g. UI theme preference).
   *
   * Override this getter in a subclass to preserve additional keys specific
   * to your provider or application.
   */
  protected get preservedLocalStorageKeys(): Set<string> {
    // 'mj-theme' is the unified theme key used by the inline pre-paint
    // script in index.html, MJExplorerAppComponent's login screen, and
    // ThemeService post-login. Preserving across logout means the login
    // screen continues to show the user's last theme without flashing.
    // 'mj-theme-overlay' mirrors the active org brand overlay id for the same
    // pre-paint script — the org brand persists across logout (ThemeService.Reset
    // deliberately keeps the overlay), so its pre-paint mirror must too.
    // 'mj-theme-overlay-css' is the overlay's emitted CSS persisted beside that id
    // (ThemeService.ApplyBrandOverlay) so a cold load can re-inject it before first
    // paint. Wiping it at logout leaves the next sign-in with the attribute and no
    // stylesheet behind it: the sign-in page and the loading screen flash stock.
    return new Set(['mj-theme', 'mj-theme-overlay', 'mj-theme-overlay-css']);
  }

  /**
   * Clears MJ client-side caches before logout.
   *
   * Removes all localStorage entries except those returned by
   * `preservedLocalStorageKeys`, and deletes the `MJ_Metadata` IndexedDB
   * database so a subsequent user session starts with a clean slate.
   *
   * First, while the session is still authenticated, it sends this user's
   * unsent realtime-call recording shards (a few seconds at most) and deletes
   * whatever is left, so their call audio is neither left on a shared browser
   * nor re-sent from the next user's session.
   */
  protected async clearClientCaches(): Promise<void> {
    // Genuine bundle-size deferral: realtime-runtime (and @google/genai) is only needed
    // to flush call-recording shards at logout, keeping it out of the initial login bundle.
    const { ReleaseRecordingShardsAtLogout } = await import('@memberjunction/realtime-runtime');
    await ReleaseRecordingShardsAtLogout(Metadata.Provider); // global-provider-ok: logout ends the single signed-in Explorer session, whose provider is the global one

    const preserved = this.preservedLocalStorageKeys;
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && !preserved.has(key)) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach(key => localStorage.removeItem(key));

    if (this.IsDesktopElectron) {
      await this.ClearDesktopSession();
    }

    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('MJ_Metadata');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  }

  /**
   * Check if user is authenticated (Observable stream)
   *
   * Returns a reactive stream that emits authentication state changes.
   * Consumers can subscribe to react to login/logout events.
   */
  isAuthenticated(): Observable<boolean> {
    return this.isAuthenticated$.asObservable();
  }

  /**
   * Get user info as Observable stream
   *
   * Returns standardized user info, hiding provider-specific claim structures.
   * No more need for consumers to merge claims or check provider-specific fields!
   */
  getUserInfo(): Observable<StandardUserInfo | null> {
    return this.userInfo$.asObservable();
  }

  /**
   * Get user email as Observable stream
   */
  getUserEmail(): Observable<string> {
    return this.userEmail$.asObservable();
  }

  /**
   * Get ID token string (primary token method)
   *
   * This is the clean abstraction - no provider-specific logic needed!
   * Replaces the old pattern of: `claims?.__raw || claims?.idToken`
   *
   * @example
   * ```typescript
   * const token = await this.authBase.getIdToken();
   * if (token) {
   *   setupGraphQLClient(token, apiUrl);
   * }
   * ```
   */
  async getIdToken(): Promise<string | null> {
    return this.extractIdTokenInternal();
  }

  /**
   * Get complete token information
   *
   * Returns full token details including expiration and scopes.
   * Use this when you need more than just the token string.
   */
  async getTokenInfo(): Promise<StandardAuthToken | null> {
    return this.extractTokenInfoInternal();
  }

  /**
   * Refresh authentication token
   *
   * Attempts to obtain a fresh authentication token using the provider's
   * refresh mechanism. If silent refresh fails due to session expiry, the
   * provider will handle re-authentication automatically (which may involve
   * redirecting to the auth provider's login page).
   *
   * Returns StandardAuthToken on success, or throws on complete failure.
   *
   * IMPORTANT: If the provider requires interactive re-authentication (redirect
   * or popup), this method may never return. The app will reload after
   * authentication completes and re-initialize with a fresh token.
   *
   * @returns Promise resolving to StandardAuthToken or throws on failure
   *
   * @example
   * ```typescript
   * const token = await this.authBase.refreshToken();
   * return token.idToken; // Always succeeds or throws
   * ```
   */
  async refreshToken(): Promise<StandardAuthToken> {
    // Try silent refresh
    const result = await this.refreshTokenInternal();

    if (result.success && result.token) {
      // Update state if refresh succeeded
      try {
        const userInfo = await this.extractUserInfoInternal();
        if (userInfo) {
          this.updateUserInfo(userInfo);
        }
      } catch {
        // User info update failed, but token refresh succeeded
        // Don't fail the entire refresh for this
      }

      return result.token;
    }

    // Silent refresh failed - check if we can handle session expiry
    const errorType = result.error?.type;
    if (errorType === 'TOKEN_EXPIRED' || errorType === 'INTERACTION_REQUIRED') {
      // Let provider handle session expiry (may redirect and never return)
      await this.handleSessionExpiryInternal();

      // If we reach here (didn't redirect), retry refresh once
      const retryResult = await this.refreshTokenInternal();
      if (retryResult.success && retryResult.token) {
        // Update state with new token
        try {
          const userInfo = await this.extractUserInfoInternal();
          if (userInfo) {
            this.updateUserInfo(userInfo);
          }
        } catch {
          // Ignore user info update errors
        }

        return retryResult.token;
      }
    }

    // Complete failure - throw error
    throw new Error(result.error?.userMessage || 'Token refresh failed');
  }

  /**
   * Classify an error into standard error type
   *
   * Converts provider-specific errors into semantic categories.
   * Eliminates need for consumers to check error.name or error types.
   *
   * @example
   * ```typescript
   * const authError = this.authBase.classifyError(err);
   * if (authError.type === AuthErrorType.TOKEN_EXPIRED) {
   *   this.showMessage(authError.userMessage);
   * }
   * ```
   */
  classifyError(error: unknown): StandardAuthError {
    return this.classifyErrorInternal(error);
  }

  /**
   * Get profile picture URL from auth provider
   *
   * Returns the user's profile picture URL if available from the auth provider.
   * This abstracts away provider-specific logic:
   * - Microsoft/MSAL: Fetches from Graph API
   * - Auth0/Okta: Returns from user claims
   *
   * @returns Promise resolving to image URL or null if not available
   *
   * @example
   * ```typescript
   * const pictureUrl = await this.authBase.getProfilePictureUrl();
   * if (pictureUrl) {
   *   this.userAvatar = pictureUrl;
   * }
   * ```
   */
  async getProfilePictureUrl(): Promise<string | null> {
    return this.getProfilePictureUrlInternal();
  }

  /**
   * Returns any constraints this provider places on the session, or `null` for
   * an unconstrained session. The host shell uses this to confine the UI (e.g.
   * hide app-switching and lock to a single app for magic-link sessions).
   *
   * Default: unconstrained. Constrained providers override this.
   */
  public GetSessionScope(): SessionScope | null {
    return null;
  }

  // ============================================================================
  // DESKTOP ELECTRON BRIDGE (safeStorage + PKCE external launch delegation)
  // ============================================================================

  /** Returns `true` when running inside MemberJunction Desktop Electron with a valid preload bridge. */
  protected get IsDesktopElectron(): boolean {
    return DetectDesktopBridge() !== null;
  }

  /** Returns the active Electron preload bridge contract when inside DesktopApp, else `null`. */
  protected get DesktopBridge(): DesktopPreloadBridgeContract | null {
    return DetectDesktopBridge();
  }

  /** Reads an encrypted auth session persisted in Electron OS keychain (`safeStorage`). */
  protected async GetDesktopSession(): Promise<DesktopBridgeAuthSession | null> {
    const bridge = this.DesktopBridge;
    if (!bridge) {
      return null;
    }
    return bridge.Auth.GetSession();
  }

  /** Persists an auth session in Electron OS keychain (`safeStorage`), avoiding plaintext WebStorage. */
  protected async SaveDesktopSession(session: DesktopBridgeAuthSession): Promise<boolean> {
    const bridge = this.DesktopBridge;
    if (!bridge) {
      return false;
    }
    await bridge.Auth.SaveSession(session);
    return true;
  }

  /** Clears any encrypted auth session stored in Electron `safeStorage`. */
  protected async ClearDesktopSession(): Promise<boolean> {
    const bridge = this.DesktopBridge;
    if (!bridge) {
      return false;
    }
    await bridge.Auth.ClearSession();
    return true;
  }

  /**
   * Starts a main-process OAuth 2.0 + PKCE S256 login flow via Electron `safeStorage` / `shell.openExternal`.
   * Keeps ephemeral `code_verifier` and CSRF `state` inside main-process memory.
   */
  protected async StartDesktopPkceLogin(request: DesktopBridgePkceStartRequest): Promise<boolean> {
    const fn = this.DesktopBridge?.Auth.StartPkceLogin;
    if (!fn) {
      return false;
    }
    return fn(request);
  }

  /** Subscribes to main-process Electron PKCE session updates (`mj:auth:session-changed`). */
  protected SubscribeDesktopAuthSessionChanged(
    listener: (event: DesktopBridgeAuthSessionChangedEvent) => void
  ): () => void {
    const fn = this.DesktopBridge?.Auth.OnSessionChanged;
    if (!fn) {
      return () => undefined;
    }
    return fn(listener);
  }

  /** Launches an external URL in the system browser via Electron `shell.openExternal`. */
  protected async OpenDesktopExternalAuthUrl(url: string): Promise<boolean> {
    const bridge = this.DesktopBridge;
    if (!bridge) {
      return false;
    }
    return bridge.DeepLinks.OpenExternal(url);
  }

  // ============================================================================
  // HELPER METHODS (For subclasses to update state)
  // ============================================================================

  /**
   * Update authentication state
   *
   * Subclasses should call this when authentication state changes
   * (after login, logout, session check, etc.)
   */
  protected updateAuthState(isAuthenticated: boolean): void {
    this.isAuthenticated$.next(isAuthenticated);
  }

  /**
   * Update user info
   *
   * Subclasses should call this when user info is retrieved or updated.
   * This automatically updates the email stream as well.
   */
  protected updateUserInfo(userInfo: StandardUserInfo | null): void {
    this.userInfo$.next(userInfo);

    if (userInfo?.email) {
      this.userEmail$.next(userInfo.email);
    } else {
      this.userEmail$.next('');
    }
  }

  // ============================================================================
  // CONFIGURATION & VALIDATION
  // ============================================================================

  /**
   * Get required configuration fields
   *
   * Default implementation requires clientId.
   * Subclasses can override to add provider-specific requirements.
   */
  getRequiredConfig(): string[] {
    return ['clientId'];
  }

  /**
   * Validate provider configuration
   *
   * Checks that all required fields are present and non-empty.
   * Subclasses can override to add custom validation logic.
   */
  validateConfig(config: Record<string, unknown>): boolean {
    const requiredFields = this.getRequiredConfig();
    return requiredFields.every(field =>
      config[field] !== undefined && config[field] !== ''
    );
  }
}
