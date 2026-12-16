import { afterEach, describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import {
  BaseIdentityDirectoryProvider,
  IdentityDirectoryProviderFactory,
  OAuthTokenCache,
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

  it('discovers all four built-in directory providers from environment variables', () => {
    expect(IdentityDirectoryProviderFactory.DiscoverFromEnvironment({})).toEqual([]);

    const discovered = IdentityDirectoryProviderFactory.DiscoverFromEnvironment({
      WORKOS_API_KEY: 'sk_test_123',
      AUTH0_DOMAIN: 'acme.us.auth0.com',
      AUTH0_MGMT_CLIENT_ID: 'cid',
      AUTH0_MGMT_CLIENT_SECRET: 'csec',
      TENANT_ID: 'tenant-123',
      WEB_CLIENT_ID: 'entra-cid',
      CLIENT_SECRET: 'entra-sec',
      GOOGLE_WORKSPACE_ACCESS_TOKEN: 'ya29.test',
    });

    expect(discovered.map((c) => c.Type).sort()).toEqual(['auth0', 'google', 'msal', 'workos']);
    for (const cfg of discovered) {
      const instance = IdentityDirectoryProviderFactory.CreateProvider(cfg);
      expect(instance.ValidateConfig()).toBe(true);
    }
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

    // Subsequent acquisition after Dispose does not reuse tok_stale
    const fetcher2 = vi.fn(async () => ({
      Success: true as const,
      Data: { AccessToken: 'tok_fresh', ExpiresInSeconds: 3600 },
    }));
    expect(await cache.GetToken(fetcher2)).toEqual({ Success: true, Data: 'tok_fresh' });
    expect(fetcher2).toHaveBeenCalledTimes(1);
  });
});
