/**
 * The login picker across a reload, run in the order a real page load runs it.
 *
 * Choosing a provider other than the active one reloads the page. On the reloaded page
 * `StartExplorer` calls `PreloadActiveAuthProvider()` first and only then evaluates the root
 * module, whose `AuthServicesModule.ForRoot()` publishes the resolution that drives auto-login.
 * Both resolve the catalog. MJ #7633: the first resolution consumed the auto-login request, so
 * the published one said "do not log in" and the user had to click the provider a second time.
 */
// AuthServicesModule's import graph holds partially compiled Angular libraries; outside the
// Angular build they need the JIT compiler present when they are evaluated. Must stay first.
import '@angular/compiler';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Provider } from '@angular/core';
import type { PublicAuthProviderInfo } from '@memberjunction/core';
import { AuthProviderCatalog, type AuthProviderResolution } from '../auth-provider-catalog';
import { PreloadActiveAuthProvider } from '../auth-provider-loader';
import { AuthServicesModule, MJ_AUTH_PROVIDER_RESOLUTION } from '../auth-services.module';

/** Driver names no provider registers, so neither phase imports a real IdP SDK. */
const CATALOG: PublicAuthProviderInfo[] = [
  { name: 'primary', driverClass: 'test-sso-primary', displayName: 'Primary', sequence: 0, isDefault: true },
  { name: 'secondary', driverClass: 'test-sso-secondary', displayName: 'Secondary', sequence: 1, isDefault: false }
];
const ENVIRONMENT = { AUTH_TYPE: 'test-sso-primary', GRAPHQL_URI: 'http://localhost:4000/' };

/** A Storage over a plain record, so a test can hand the same record to several tabs. */
function storageOver(store: Record<string, string>): Partial<Storage> {
  return {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      store[k] = v;
    },
    removeItem: (k: string) => {
      delete store[k];
    }
  };
}

/**
 * Makes `window` one browser tab: its own sessionStorage, the origin's shared localStorage, and
 * its URL hash. Both phases read all three (picker state, and the magic-link session check).
 */
function openTab(sharedLocal: Record<string, string>, hash = ''): void {
  vi.stubGlobal('window', {
    location: { hash },
    sessionStorage: storageOver({}),
    localStorage: storageOver(sharedLocal)
  });
}

/** Points `window` back at a tab opened earlier, keeping that tab's sessionStorage. */
function switchTo(tab: object): void {
  vi.stubGlobal('window', tab);
}

/**
 * The resolution `ForRoot` hands to the app through `MJ_AUTH_PROVIDER_RESOLUTION`. With no
 * catalog, `ForRoot` reads the one `Preload()` stored, as `AppModule` does.
 */
function publishedResolution(catalog: PublicAuthProviderInfo[] | undefined): AuthProviderResolution {
  const providers = (AuthServicesModule.ForRoot(ENVIRONMENT, catalog).providers ?? []) as Provider[];
  for (const p of providers) {
    if (typeof p === 'object' && !Array.isArray(p) && 'provide' in p && p.provide === MJ_AUTH_PROVIDER_RESOLUTION && 'useValue' in p) {
      return p.useValue as AuthProviderResolution;
    }
  }
  throw new Error('ForRoot published no MJ_AUTH_PROVIDER_RESOLUTION');
}

/** One page load, in StartExplorer's order: preload the provider, then evaluate the root module. */
async function loadPage(catalog: PublicAuthProviderInfo[]): Promise<AuthProviderResolution> {
  await PreloadActiveAuthProvider(ENVIRONMENT, catalog);
  return publishedResolution(catalog);
}

describe('login picker across a reload (MJ #7633)', () => {
  beforeEach(() => {
    openTab({});
    // ForRoot reports the unregistered test drivers; that noise is not under test.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts the chosen provider\'s login on the reloaded page — one click, not two', async () => {
    expect(AuthProviderCatalog.Select(CATALOG[1], CATALOG[0].name)).toEqual({ requiresReload: true });

    const resolution = await loadPage(CATALOG);

    expect(resolution.active?.name).toBe('secondary');
    expect(resolution.autoLogin).toBe(true);
  });

  it('does not start the login again on the load after that, so a cancelled login cannot loop', async () => {
    AuthProviderCatalog.Select(CATALOG[1], CATALOG[0].name);
    await loadPage(CATALOG);

    const nextLoad = await loadPage(CATALOG);

    expect(nextLoad.active?.name).toBe('secondary');
    expect(nextLoad.autoLogin).toBe(false);
  });

  it('keeps the user\'s choice when a load could not fetch the catalog', async () => {
    AuthProviderCatalog.Select(CATALOG[1], CATALOG[0].name);

    await loadPage([]);

    expect(AuthProviderCatalog.GetSelectedProviderName()).toBe('secondary');
    expect((await loadPage(CATALOG)).autoLogin).toBe(true);
  });

  it('runs the same way through the production path: Preload, then both phases read the preloaded catalog', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ providers: CATALOG }) })));
    AuthProviderCatalog.Select(CATALOG[1], CATALOG[0].name);

    await AuthProviderCatalog.Preload(ENVIRONMENT.GRAPHQL_URI);
    await PreloadActiveAuthProvider(ENVIRONMENT);
    const resolution = publishedResolution(undefined);

    expect(resolution.active?.name).toBe('secondary');
    expect(resolution.autoLogin).toBe(true);
  });

  it('never starts an SSO login on a magic-link load — the magic-link provider has no interactive login', async () => {
    const shared: Record<string, string> = {};
    openTab(shared);
    AuthProviderCatalog.Select(CATALOG[1], CATALOG[0].name);

    openTab(shared, '#token=guest-jwt');
    const resolution = await loadPage(CATALOG);

    expect(resolution.autoLogin).toBe(false);
  });

  it('keeps the reload request in the tab that made it: another tab neither starts the login nor uses it up', async () => {
    const shared: Record<string, string> = {};
    openTab(shared);
    const tabA = window;
    AuthProviderCatalog.Select(CATALOG[1], CATALOG[0].name);

    openTab(shared);
    const tabBLoad = await loadPage(CATALOG);
    switchTo(tabA);
    const tabAReload = await loadPage(CATALOG);

    expect(tabBLoad.active?.name).toBe('secondary');
    expect(tabBLoad.autoLogin).toBe(false);
    expect(tabAReload.autoLogin).toBe(true);
  });
});
