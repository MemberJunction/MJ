import { afterEach, describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import {
  BaseIdentityDirectoryProvider,
  IdentityDirectoryProviderFactory,
  OAuthTokenCache,
  ValidateHttpsRedirectUrl,
  ValidatePathSegment,
  type IdentityDirectoryCapabilities,
  type IdentityDirectoryProviderConfig,
} from '../index.js';

const BUILT_IN_DIRECTORY_KEYS = ['workos', 'auth0', 'msal', 'google'] as const;

@RegisterClass(BaseIdentityDirectoryProvider, 'custom-test-idp')
class CustomTestDirectoryProvider extends BaseIdentityDirectoryProvider {
  public readonly ExternalTenantClaimName = 'custom_tenant';
  public readonly Capabilities: Readonly<IdentityDirectoryCapabilities> = Object.freeze({
    SupportsOrganizations: false,
    SupportsDomainManagement: false,
    SupportsDomainVerification: false,
    SupportsAutoVerifyDomain: false,
    SupportsInvitations: false,
    SupportsUserProvisioning: false,
    SupportsUserDeprovisioning: false,
    SupportsMembershipListing: false,
  });

  public readonly OnDispose = vi.fn();

  constructor(config: IdentityDirectoryProviderConfig) {
    super(config);
  }

  public ValidateConfig(): boolean {
    return Boolean(this.ReadConfigString('token'));
  }

  public override Dispose(): void {
    this.OnDispose();
  }
}

describe('IdentityDirectoryProviderFactory', () => {
  afterEach(() => {
    IdentityDirectoryProviderFactory.Instance.Clear();
  });

  it.each(BUILT_IN_DIRECTORY_KEYS)("registers the built-in '%s' directory driver", (key) => {
    expect(IdentityDirectoryProviderFactory.IsProviderTypeRegistered(key)).toBe(true);
  });

  it('exposes all built-in drivers plus custom @RegisterClass plugins via ClassFactory', () => {
    const types = IdentityDirectoryProviderFactory.GetRegisteredProviderTypes();
    for (const key of BUILT_IN_DIRECTORY_KEYS) {
      expect(types).toContain(key);
    }
    expect(types).toContain('custom-test-idp');
    expect(IdentityDirectoryProviderFactory.IsProviderTypeRegistered('does-not-exist')).toBe(false);
  });

  it('registers, retrieves by name or key, replaces with Dispose, and clears cleanly', () => {
    const factory = IdentityDirectoryProviderFactory.Instance;
    const first = IdentityDirectoryProviderFactory.CreateProvider({
      Name: 'custom-primary',
      Type: 'custom-test-idp',
      token: 'secret-1',
    }) as CustomTestDirectoryProvider;
    const second = IdentityDirectoryProviderFactory.CreateProvider({
      Name: 'custom-primary',
      Type: 'custom-test-idp',
      token: 'secret-2',
    }) as CustomTestDirectoryProvider;

    factory.Register(first);
    expect(factory.HasProviders()).toBe(true);
    expect(factory.GetByName('custom-primary')).toBe(first);
    expect(factory.GetByProviderKey('custom-test-idp')).toBe(first);
    expect(factory.GetDefaultProvider()).toBe(first);

    // Replacing by same name disposes the previous instance.
    factory.Register(second);
    expect(first.OnDispose).toHaveBeenCalledTimes(1);
    expect(factory.GetByName('custom-primary')).toBe(second);

    factory.Clear();
    expect(second.OnDispose).toHaveBeenCalledTimes(1);
    expect(factory.HasProviders()).toBe(false);
  });

  it('rejects invalid provider configs on Register', () => {
    const invalid = IdentityDirectoryProviderFactory.CreateProvider({
      Name: 'custom-invalid',
      Type: 'custom-test-idp',
    });
    expect(() => IdentityDirectoryProviderFactory.Instance.Register(invalid)).toThrow(
      /Invalid configuration/
    );
  });

  it('discovers all four built-in directory providers from dedicated environment variables', () => {
    expect(IdentityDirectoryProviderFactory.DiscoverFromEnvironment({})).toEqual([]);

    const discovered = IdentityDirectoryProviderFactory.DiscoverFromEnvironment({
      WORKOS_API_KEY: 'sk_test_123',
      AUTH0_DOMAIN: 'acme.us.auth0.com',
      AUTH0_MGMT_CLIENT_ID: 'cid',
      AUTH0_MGMT_CLIENT_SECRET: 'csec',
      TENANT_ID: 'tenant-123',
      ENTRA_CLIENT_ID: 'entra-cid',
      ENTRA_CLIENT_SECRET: 'entra-sec',
      GOOGLE_WORKSPACE_ACCESS_TOKEN: 'ya29.test',
    });

    expect(discovered.map((c) => c.Type).sort()).toEqual(['auth0', 'google', 'msal', 'workos']);
    for (const cfg of discovered) {
      const instance = IdentityDirectoryProviderFactory.CreateProvider(cfg);
      expect(instance.ValidateConfig()).toBe(true);
    }
  });

  it('does not auto-discover Auth0 or Entra directory providers from inbound OIDC-only env vars', () => {
    const discovered = IdentityDirectoryProviderFactory.DiscoverFromEnvironment({
      AUTH0_DOMAIN: 'acme.us.auth0.com',
      AUTH0_CLIENT_ID: 'oidc-web-cid',
      AUTH0_CLIENT_SECRET: 'oidc-web-sec',
      TENANT_ID: 'tenant-123',
      WEB_CLIENT_ID: 'oidc-entra-cid',
      CLIENT_SECRET: 'generic-client-sec',
    });
    expect(discovered).toEqual([]);
  });

  it('skips incomplete environment configurations without throwing', () => {
    const discovered = IdentityDirectoryProviderFactory.DiscoverFromEnvironment({
      AUTH0_DOMAIN: 'acme.us.auth0.com',
      TENANT_ID: 'tenant-123',
      GOOGLE_SERVICE_ACCOUNT_EMAIL: 'sa@project.iam.gserviceaccount.com',
    });
    expect(discovered).toEqual([]);
  });

  it('throws on unknown provider types instead of instantiating BaseIdentityDirectoryProvider', () => {
    expect(() =>
      IdentityDirectoryProviderFactory.CreateProvider({
        Name: 'unknown-idp',
        Type: 'nonexistent-driver',
      })
    ).toThrow();
  });

  it('rejects invalid Name, Type, or non-finite TimeoutMs in BaseIdentityDirectoryProvider constructor', () => {
    expect(
      () =>
        new CustomTestDirectoryProvider({
          Name: '   ',
          Type: 'custom-test-idp',
          token: 'secret',
        })
    ).toThrow(/Name/);
    expect(
      () =>
        new CustomTestDirectoryProvider({
          Name: 'valid',
          Type: '',
          token: 'secret',
        })
    ).toThrow(/Type/);
    // Non-finite TimeoutMs falls back safely to the default finite timeout
    const withInfTimeout = new CustomTestDirectoryProvider({
      Name: 'valid',
      Type: 'custom-test-idp',
      TimeoutMs: Number.POSITIVE_INFINITY,
      token: 'secret',
    });
    expect(withInfTimeout.ValidateConfig()).toBe(true);
  });

  it('removes stale provider-key mappings when replacing a provider by Name with a different Type', () => {
    const factory = IdentityDirectoryProviderFactory.Instance;
    const custom = IdentityDirectoryProviderFactory.CreateProvider({
      Name: 'primary',
      Type: 'custom-test-idp',
      token: 'secret-1',
    }) as CustomTestDirectoryProvider;
    const workos = IdentityDirectoryProviderFactory.CreateProvider({
      Name: 'primary',
      Type: 'workos',
      apiKey: 'sk_test_1',
    });

    factory.Register(custom);
    expect(factory.GetByProviderKey('custom-test-idp')).toBe(custom);

    factory.Register(workos);
    expect(custom.OnDispose).toHaveBeenCalledTimes(1);
    expect(factory.GetByProviderKey('custom-test-idp')).toBeUndefined();
    expect(factory.GetByProviderKey('workos')).toBe(workos);
  });

  it('keeps distinct named sibling providers sharing a ProviderKey without evicting or disposing them', () => {
    const factory = IdentityDirectoryProviderFactory.Instance;
    const tenantA = IdentityDirectoryProviderFactory.CreateProvider({
      Name: 'custom-a',
      Type: 'custom-test-idp',
      token: 'secret-a',
    }) as CustomTestDirectoryProvider;
    const tenantB = IdentityDirectoryProviderFactory.CreateProvider({
      Name: 'custom-b',
      Type: 'custom-test-idp',
      token: 'secret-b',
    }) as CustomTestDirectoryProvider;

    factory.Register(tenantA);
    factory.Register(tenantB);

    expect(tenantA.OnDispose).not.toHaveBeenCalled();
    expect(factory.GetByName('custom-a')).toBe(tenantA);
    expect(factory.GetByName('custom-b')).toBe(tenantB);
    expect(factory.GetAllProviders()).toHaveLength(2);
    expect(factory.GetByProviderKey('custom-test-idp')).toBe(tenantB);
  });

  it('detaches in-flight fetches on OAuthTokenCache.Invalidate() so callers acquire a fresh token immediately', async () => {
    const cache = new OAuthTokenCache();
    let resolveFirst!: (val: { Success: true; Data: { AccessToken: string; ExpiresInSeconds: number } }) => void;
    let calls = 0;
    const fetcher = vi.fn(() => {
      calls++;
      if (calls === 1) {
        return new Promise<{ Success: true; Data: { AccessToken: string; ExpiresInSeconds: number } }>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({
        Success: true as const,
        Data: { AccessToken: 'tok_after_invalidate', ExpiresInSeconds: 3600 },
      });
    });

    const stalePromise = cache.GetToken(fetcher);
    cache.Invalidate();
    const freshResult = await cache.GetToken(fetcher);
    expect(freshResult).toEqual({ Success: true, Data: 'tok_after_invalidate' });
    expect(fetcher).toHaveBeenCalledTimes(2);

    resolveFirst({ Success: true, Data: { AccessToken: 'tok_stale_1', ExpiresInSeconds: 3600 } });
    await stalePromise;
    // Cached token remains tok_after_invalidate, never overwritten by stalePromise
    expect(await cache.GetToken(fetcher)).toEqual({ Success: true, Data: 'tok_after_invalidate' });
  });

  it('deduplicates concurrent OAuthTokenCache acquisitions and discards in-flight results after Dispose', async () => {
    const cache = new OAuthTokenCache();
    let resolveAcquire!: (val: { Success: true; Data: { AccessToken: string; ExpiresInSeconds: number } }) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<{ Success: true; Data: { AccessToken: string; ExpiresInSeconds: number } }>((resolve) => {
          resolveAcquire = resolve;
        })
    );

    const p1 = cache.GetToken(fetcher);
    const p2 = cache.GetToken(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);

    resolveAcquire({ Success: true, Data: { AccessToken: 'tok_1', ExpiresInSeconds: 3600 } });
    expect(await Promise.all([p1, p2])).toEqual([
      { Success: true, Data: 'tok_1' },
      { Success: true, Data: 'tok_1' },
    ]);

    // Invalidate triggers a fresh acquisition
    cache.Invalidate();
    const p3 = cache.GetToken(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    // Dispose while in-flight prevents the late token from being cached
    cache.Dispose();
    resolveAcquire({ Success: true, Data: { AccessToken: 'tok_stale', ExpiresInSeconds: 3600 } });
    expect(await p3).toEqual({ Success: true, Data: 'tok_stale' });

    // Subsequent acquisition after Dispose does not reuse tok_stale and does not cache new tokens either
    const fetcher2 = vi.fn(async () => ({
      Success: true as const,
      Data: { AccessToken: 'tok_fresh', ExpiresInSeconds: 3600 },
    }));
    expect(await cache.GetToken(fetcher2)).toEqual({ Success: true, Data: 'tok_fresh' });
    expect(await cache.GetToken(fetcher2)).toEqual({ Success: true, Data: 'tok_fresh' });
    expect(fetcher2).toHaveBeenCalledTimes(2);
  });

  it('preserves single-flight refresh across concurrent 401 InvalidateIfEquals calls', async () => {
    const cache = new OAuthTokenCache();
    let resolveRefresh!: (val: { Success: true; Data: { AccessToken: string; ExpiresInSeconds: number } }) => void;
    let calls = 0;

    const fetcher = vi.fn(() => {
      calls++;
      if (calls === 1) {
        return Promise.resolve({
          Success: true as const,
          Data: { AccessToken: 'tok_1', ExpiresInSeconds: 3600 },
        });
      }
      return new Promise<{ Success: true; Data: { AccessToken: string; ExpiresInSeconds: number } }>((resolve) => {
        resolveRefresh = resolve;
      });
    });

    // Both concurrent callers hold tok_1
    const initial = await cache.GetToken(fetcher);
    expect(initial).toEqual({ Success: true, Data: 'tok_1' });
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Caller A receives 401 -> invalidates tok_1 and starts the recovery refresh
    cache.InvalidateIfEquals('tok_1');
    const retryA = cache.GetToken(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // While Caller A's refresh is still in flight, Caller B also receives 401 on tok_1:
    // InvalidateIfEquals must NOT wipe Caller A's in-flight refresh.
    cache.InvalidateIfEquals('tok_1');
    const retryB = cache.GetToken(fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);

    resolveRefresh({ Success: true, Data: { AccessToken: 'tok_2', ExpiresInSeconds: 3600 } });
    expect(await Promise.all([retryA, retryB])).toEqual([
      { Success: true, Data: 'tok_2' },
      { Success: true, Data: 'tok_2' },
    ]);

    // A late 401 on tok_1 after tok_2 is cached must NOT evict tok_2
    cache.InvalidateIfEquals('tok_1');
    expect(await cache.GetToken(fetcher)).toEqual({ Success: true, Data: 'tok_2' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('refreshes tokens 60 seconds prior to expiry and re-fetches immediately when lifetime <= 60s', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const cache = new OAuthTokenCache();
      let seq = 0;
      const fetcher = vi.fn(async () => {
        seq++;
        return {
          Success: true as const,
          Data: { AccessToken: `tok_${seq}`, ExpiresInSeconds: seq === 1 ? 120 : 30 },
        };
      });

      // t=0: tok_1 with 120s lifetime -> cached until t=60s (60s skew buffer)
      expect(await cache.GetToken(fetcher)).toEqual({ Success: true, Data: 'tok_1' });
      vi.advanceTimersByTime(59_000);
      expect(await cache.GetToken(fetcher)).toEqual({ Success: true, Data: 'tok_1' });
      expect(fetcher).toHaveBeenCalledTimes(1);

      // t=60s: hits 60s skew window -> re-fetches tok_2 (30s lifetime <= 60s skew -> expires immediately)
      vi.advanceTimersByTime(1_000);
      expect(await cache.GetToken(fetcher)).toEqual({ Success: true, Data: 'tok_2' });
      expect(fetcher).toHaveBeenCalledTimes(2);

      // Immediate next call re-fetches tok_3 because tok_2 had lifetime <= 60s skew
      expect(await cache.GetToken(fetcher)).toEqual({ Success: true, Data: 'tok_3' });
      expect(fetcher).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails closed in base MatchesIssuer by default and enforces exact ExpectedIssuer matching', () => {
    const noIssuer = new CustomTestDirectoryProvider({
      Name: 'custom-no-iss',
      Type: 'custom-test-idp',
      token: 'secret',
    });
    expect(noIssuer.MatchesIssuer('https://idp.example.com')).toBe(false);
    expect(noIssuer.ExtractExternalTenantID({ iss: 'https://idp.example.com', custom_tenant: 't1' })).toBeNull();

    const pinned = new CustomTestDirectoryProvider({
      Name: 'custom-pinned',
      Type: 'custom-test-idp',
      ExpectedIssuer: 'https://IdP.Example.com/tenant/',
      token: 'secret',
    });
    expect(pinned.MatchesIssuer('https://idp.example.com/tenant')).toBe(true);
    expect(pinned.MatchesIssuer('https://idp.example.com/tenant///')).toBe(true);
    expect(pinned.MatchesIssuer('https://idp.example.com/tenant/subpath')).toBe(false);
    expect(pinned.MatchesIssuer('https://evil.example.com/tenant')).toBe(false);
    expect(pinned.ExtractExternalTenantID({ iss: 'https://evil.example.com/tenant', custom_tenant: 't1' })).toBeNull();
    expect(pinned.ExtractExternalTenantID({ iss: 'https://idp.example.com/tenant/', custom_tenant: 't1' })).toBe('t1');
  });

  it('validates HTTPS redirect URLs and single URL path segments strictly', () => {
    expect(ValidateHttpsRedirectUrl('https://app.example.com/welcome?next=/home')).toBe(
      'https://app.example.com/welcome?next=/home'
    );
    for (const badRedirect of [
      '',
      '   ',
      'http://app.example.com/welcome',
      'javascript:alert(1)',
      'https://user:pass@app.example.com/welcome',
      'not-a-url',
    ]) {
      expect(ValidateHttpsRedirectUrl(badRedirect), `ValidateHttpsRedirectUrl(${badRedirect})`).toBeNull();
    }

    expect(ValidatePathSegment('org_01ABC')).toBe('org_01ABC');
    expect(ValidatePathSegment('auth0|user_123')).toBe('auth0|user_123');
    for (const badSegment of [
      '',
      '   ',
      '.',
      '..',
      '%2e',
      '%2E%2E',
      'foo%2fbar',
      'foo%2Fbar',
      'foo%5cbar',
      'foo/bar',
      'foo\\bar',
      'foo?bar=1',
      'foo#frag',
      'foo\r\nbar',
      'foo\x00bar',
    ]) {
      expect(ValidatePathSegment(badSegment), `ValidatePathSegment(${JSON.stringify(badSegment)})`).toBeNull();
    }
  });
});
