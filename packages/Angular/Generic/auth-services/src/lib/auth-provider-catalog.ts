/**
 * @fileoverview Pre-authentication provider catalog.
 *
 * The browser needs to know which identity providers exist BEFORE anyone is signed in,
 * so this module deliberately contains no Angular DI and no MJ data access — it runs
 * before `bootstrapModule()`, using only `fetch` and web storage.
 *
 * @module @memberjunction/ng-auth-services
 */

import { LogError, LogStatus, ResolveMJAPIURL, type PublicAuthProviderCatalog, type PublicAuthProviderInfo } from '@memberjunction/core';

/**
 * Storage key holding the provider the user last chose from the login picker.
 *
 * **Why web storage and not `UserInfoEngine`** (which is the rule for user preferences):
 * this value is read and written while the user is ANONYMOUS. There is no `UserInfo`, no
 * provider, and no API session to persist a preference into — resolving the provider is
 * precisely what has to happen before any of those exist. This is the same documented
 * exception the auth SDKs already rely on for their own session storage.
 */
const SELECTED_PROVIDER: StorageSlot = { area: 'localStorage', key: 'mj_auth_selected_provider' };

/**
 * Set when a picker choice requires a page reload, so the reloaded app goes straight into the
 * provider's login flow instead of showing the picker again.
 *
 * Kept in `sessionStorage`, not `localStorage`: it is a hand-off from one page load to the next
 * in the SAME tab. `sessionStorage` survives `location.reload()` but is private to the tab and
 * ends with it, so another tab on the origin can neither start the login nor use the request
 * up, and a request left by a load that never settled it cannot fire days later.
 */
const PENDING_LOGIN: StorageSlot = { area: 'sessionStorage', key: 'mj_auth_pending_login' };

/** A picker value and the web storage that holds it. */
interface StorageSlot {
  area: 'localStorage' | 'sessionStorage';
  key: string;
}

/** How long to wait for the catalog before falling back to the compiled configuration. */
const DEFAULT_FETCH_TIMEOUT_MS = 5000;

/**
 * How the app should bootstrap authentication, derived from the catalog plus any prior
 * user selection.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AuthProviderResolution {
  /**
   * The provider to wire into Angular DI for this page load. Null when the catalog is
   * empty, in which case the caller falls back to `environment.AUTH_TYPE`.
   */
  active: PublicAuthProviderInfo | null;

  /**
   * Every provider the user may choose from. Empty or single-entry lists mean the picker
   * should not render — one provider is not a choice.
   */
  choices: PublicAuthProviderInfo[];

  /** True when the picker should be shown (2+ providers available). */
  showPicker: boolean;

  /**
   * True when the previous page load persisted a selection and asked for the login flow to
   * start immediately. The surface reads it from `MJ_AUTH_PROVIDER_RESOLUTION` and calls
   * `login()`; `AuthServicesModule.ForRoot` has already consumed the request (see
   * {@link AuthProviderCatalog.SettleStoredState}), so it is true on one page load only.
   */
  autoLogin: boolean;
}

/**
 * Fetches, caches, and resolves the public authentication-provider catalog.
 *
 * All members are static: this runs before the Angular injector exists.
 */
export class AuthProviderCatalog {
  /**
   * Catalog fetched during app startup, before the Angular module graph is evaluated.
   *
   * A holder is needed because `AuthServicesModule.forRoot(...)` runs at module-DEFINITION time
   * — while the `@NgModule` decorator's `imports` array is being built — which is far too early
   * to await anything. The app fetches the catalog first (see {@link Preload}) and the module
   * reads the result synchronously.
   */
  private static _preloaded: PublicAuthProviderInfo[] = [];
  private static _preloadedApiBaseUrl: string | null = null;

  /**
   * Fetches the catalog and stores it for {@link GetPreloaded}. Call this from the app's
   * bootstrap entry point BEFORE the root module is imported.
   */
  public static async Preload(graphqlUri: string, timeoutMs?: number, mjapiUri?: string): Promise<PublicAuthProviderInfo[]> {
    this._preloadedApiBaseUrl = this.BuildApiBaseUrl(graphqlUri, mjapiUri) || null;
    this._preloaded = await this.Fetch(graphqlUri, timeoutMs, mjapiUri);
    return this._preloaded;
  }

  /** The catalog stored by {@link Preload}; empty when preloading never ran or found nothing. */
  public static GetPreloaded(): PublicAuthProviderInfo[] {
    return this._preloaded;
  }

  /**
   * Base MJAPI URL captured by {@link Preload} before Angular DI is constructed, enabling
   * pre-auth routes (such as anonymous guest share resolution) to target MJAPI directly.
   */
  public static GetPreloadedApiBaseUrl(): string | null {
    return this._preloadedApiBaseUrl;
  }

  /**
   * Resolves the base MJAPI origin/prefix from `mjapiUri` or `graphqlUri`, matching the
   * pre-auth URL precedence used by {@link BuildCatalogUrl}.
   */
  public static BuildApiBaseUrl(graphqlUri: string, mjapiUri?: string): string {
    const mjapiUrl = ResolveMJAPIURL(mjapiUri);
    if (mjapiUrl) {
      return mjapiUrl;
    }
    if (!graphqlUri) {
      return '';
    }
    try {
      return new URL(graphqlUri).origin;
    } catch {
      return '';
    }
  }

  /**
   * Builds the catalog URL. With a configured MJAPI URL (`MJAPI_URI`, MJ #5674) the catalog is
   * `<MJAPI URL>/auth/providers`. Without one it keeps the pre-#5674 behaviour: `/auth/providers` at the
   * GraphQL endpoint's origin. The catalog is served by the same MJServer instance, mounted ahead of the
   * auth middleware.
   */
  public static BuildCatalogUrl(graphqlUri: string, mjapiUri?: string): string {
    const baseUrl = this.BuildApiBaseUrl(graphqlUri, mjapiUri);
    return baseUrl ? `${baseUrl}/auth/providers` : new URL('/auth/providers', graphqlUri).toString();
  }

  /**
   * Fetches the public provider catalog.
   *
   * Never throws and never rejects: a deployment whose server predates this endpoint, or
   * whose network is briefly unavailable, must still reach its login screen through the
   * compiled `AUTH_TYPE` path. Failure is reported as an empty list.
   */
  public static async Fetch(graphqlUri: string, timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS, mjapiUri?: string): Promise<PublicAuthProviderInfo[]> {
    const url = this.BuildCatalogUrl(graphqlUri, mjapiUri);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, { method: 'GET', signal: controller.signal, credentials: 'omit' });
      if (!response.ok) {
        // A 404 is the expected, benign answer from a server older than this feature.
        if (response.status !== 404) {
          LogError(`[Auth] Provider catalog request to ${url} failed with HTTP ${response.status}; falling back to configured AUTH_TYPE.`);
        }
        return [];
      }

      const body = (await response.json()) as PublicAuthProviderCatalog;
      return Array.isArray(body?.providers) ? body.providers : [];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[Auth] Could not load the provider catalog from ${url} (${message}); falling back to configured AUTH_TYPE.`);
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Decides which provider this page load should bootstrap with.
   *
   * Precedence: the user's persisted choice, then the row flagged `IsDefault`, then the
   * first by sequence. A persisted choice that no longer exists in the catalog (the admin
   * disabled it) is ignored rather than honoured, so a removed provider cannot strand a
   * returning user on a login screen that can never succeed ({@link SettleStoredState} then
   * forgets it).
   *
   * A pure read: it never writes storage, so every caller on one page load gets the same
   * answer. A page load resolves more than once — `PreloadActiveAuthProvider()` to import the
   * provider's SDK, then `AuthServicesModule.ForRoot()` to wire DI — and when this method
   * consumed the auto-login request, the first call took it from the second (MJ #7633). The
   * one-shot state is settled separately, once, by {@link SettleStoredState}.
   */
  public static Resolve(catalog: PublicAuthProviderInfo[]): AuthProviderResolution {
    const choices = [...catalog].sort((a, b) => a.sequence - b.sequence || a.displayName.localeCompare(b.displayName));

    if (choices.length === 0) {
      return { active: null, choices: [], showPicker: false, autoLogin: false };
    }

    const selected = this.findSelected(choices);
    const active = selected ?? choices.find((p) => p.isDefault) ?? choices[0];

    return {
      active,
      choices,
      showPicker: choices.length > 1,
      autoLogin: Boolean(selected) && this.readStorage(PENDING_LOGIN) === '1'
    };
  }

  /**
   * Settles the stored picker state after a page load has resolved: consumes the one-shot
   * auto-login request and forgets a persisted choice the catalog no longer publishes.
   *
   * Call it exactly once per page load, from the place that hands the resolution to the app —
   * `AuthServicesModule.ForRoot`. Consuming the request is what stops a cancelled or failed login
   * from redirecting again on every later load.
   *
   * A resolution with no choices changes nothing: an empty catalog usually means the fetch
   * failed, and a failed fetch must neither erase the user's choice nor spend the request that
   * the next successful load still has to honour.
   */
  public static SettleStoredState(resolution: AuthProviderResolution): void {
    if (resolution.choices.length === 0) {
      return;
    }
    this.removeStorage(PENDING_LOGIN);

    const selectedName = this.GetSelectedProviderName();
    if (selectedName && !resolution.choices.some((p) => p.name === selectedName)) {
      LogStatus(`[Auth] Previously selected provider '${selectedName}' is no longer available; falling back to the default.`);
      this.removeStorage(SELECTED_PROVIDER);
    }
  }

  /**
   * Records the user's picker choice and reports whether the page must reload to apply it.
   *
   * A reload is required whenever the chosen provider differs from the one already wired
   * into DI: each browser SDK contributes Angular providers (interceptors, guards, config
   * tokens) at module-definition time, so switching providers cannot be done in a live
   * injector. Choosing the provider that is already active needs no reload — the caller
   * simply calls `login()`.
   */
  public static Select(provider: PublicAuthProviderInfo, activeProviderName: string | null): { requiresReload: boolean } {
    this.writeStorage(SELECTED_PROVIDER, provider.name);

    if (activeProviderName && provider.name === activeProviderName) {
      return { requiresReload: false };
    }

    this.writeStorage(PENDING_LOGIN, '1');
    return { requiresReload: true };
  }

  /** The provider name persisted by a previous picker choice, if any. */
  public static GetSelectedProviderName(): string | null {
    return this.readStorage(SELECTED_PROVIDER);
  }

  /** Forgets the persisted choice so the next load resolves the default again. */
  public static ClearSelection(): void {
    this.removeStorage(SELECTED_PROVIDER);
    this.removeStorage(PENDING_LOGIN);
  }

  /** The persisted picker choice, if the given choices still publish it. */
  private static findSelected(choices: PublicAuthProviderInfo[]): PublicAuthProviderInfo | undefined {
    const selectedName = this.GetSelectedProviderName();
    return selectedName ? choices.find((p) => p.name === selectedName) : undefined;
  }

  // ── Storage access ────────────────────────────────────────────────────────
  // Wrapped because web storage throws on access in some privacy modes and in
  // sandboxed iframes. Auth must degrade to "ask every time", never crash.

  private static readStorage(slot: StorageSlot): string | null {
    try {
      return window[slot.area].getItem(slot.key);
    } catch {
      return null;
    }
  }

  private static writeStorage(slot: StorageSlot, value: string): void {
    try {
      window[slot.area].setItem(slot.key, value);
    } catch {
      /* Non-fatal: the choice simply won't survive this page load. */
    }
  }

  private static removeStorage(slot: StorageSlot): void {
    try {
      window[slot.area].removeItem(slot.key);
    } catch {
      /* Non-fatal. */
    }
  }
}
