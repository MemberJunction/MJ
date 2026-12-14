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

/** Browser globals both phases read: localStorage (picker state), the URL hash and sessionStorage (magic link). */
function installBrowser(): Record<string, string> {
  const store: Record<string, string> = {};
  vi.stubGlobal('window', {
    location: { hash: '' },
    sessionStorage: { getItem: () => null },
    localStorage: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      removeItem: (k: string) => {
        delete store[k];
      }
    }
  });
  return store;
}

/** The resolution `ForRoot` hands to the app through `MJ_AUTH_PROVIDER_RESOLUTION`. */
function publishedResolution(catalog: PublicAuthProviderInfo[]): AuthProviderResolution {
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
    installBrowser();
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
});
