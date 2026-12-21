import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config.js', () => ({
  configInfo: {
    authProviders: [],
    databaseSettings: {},
    graphqlPort: 4000,
    baseUrl: 'http://localhost',
    graphqlRootPath: '/',
  },
}));

import { AuthProviderFactory, IdentityDirectoryProviderFactory } from '@memberjunction/auth-providers';
import { GetSigningKeys } from '../index.js';
import { InitializeAuthProviders, InitializeIdentityDirectoryProviders } from '../initializeProviders.js';

describe('InitializeIdentityDirectoryProviders', () => {
  afterEach(() => {
    IdentityDirectoryProviderFactory.Instance.Clear();
    AuthProviderFactory.Instance.clear();
  });

  it('registers zero providers when no directory env vars are set', () => {
    const count = InitializeIdentityDirectoryProviders({});
    expect(count).toBe(0);
    expect(IdentityDirectoryProviderFactory.Instance.HasProviders()).toBe(false);
  });

  it('discovers and registers all configured directory providers from env', () => {
    const count = InitializeIdentityDirectoryProviders({
      WORKOS_API_KEY: 'sk_test_1',
      AUTH0_DOMAIN: 'example.us.auth0.com',
      AUTH0_MGMT_API_TOKEN: 'tok_a0',
      ENTRA_TENANT_ID: 'tenant-guid',
      ENTRA_GRAPH_ACCESS_TOKEN: 'tok_ms',
      GOOGLE_WORKSPACE_ACCESS_TOKEN: 'tok_g',
    });

    expect(count).toBe(4);
    expect(IdentityDirectoryProviderFactory.Instance.GetByProviderKey('workos')?.DisplayName).toBe('WorkOS');
    expect(IdentityDirectoryProviderFactory.Instance.GetByProviderKey('auth0')?.DisplayName).toBe('Auth0');
    expect(IdentityDirectoryProviderFactory.Instance.GetByProviderKey('msal')?.DisplayName).toBe('Microsoft Entra ID');
    expect(IdentityDirectoryProviderFactory.Instance.GetByProviderKey('google')?.DisplayName).toBe('Google Workspace');
  });

  it('clears previously registered providers on re-initialization', () => {
    InitializeIdentityDirectoryProviders({ WORKOS_API_KEY: 'sk_test_1' });
    expect(IdentityDirectoryProviderFactory.Instance.HasProviders()).toBe(true);

    InitializeIdentityDirectoryProviders({});
    expect(IdentityDirectoryProviderFactory.Instance.HasProviders()).toBe(false);
  });

  it('preserves registered directory providers when InitializeAuthProviders runs with includeDirectoryProviders: false', () => {
    InitializeIdentityDirectoryProviders({ WORKOS_API_KEY: 'sk_test_1' });
    expect(IdentityDirectoryProviderFactory.Instance.GetByProviderKey('workos')).toBeDefined();

    InitializeAuthProviders({ includeDirectoryProviders: false });
    expect(IdentityDirectoryProviderFactory.Instance.GetByProviderKey('workos')).toBeDefined();
  });

  it('preserves registered directory providers when GetSigningKeys triggers lazy auth initialization', () => {
    InitializeIdentityDirectoryProviders({ WORKOS_API_KEY: 'sk_test_1' });
    const existing = IdentityDirectoryProviderFactory.Instance.GetByProviderKey('workos');
    expect(existing).toBeDefined();

    // Force AuthProviderFactory empty so GetSigningKeys invokes initializeAuthProviders({ includeDirectoryProviders: false })
    AuthProviderFactory.Instance.clear();
    const keyResolver = GetSigningKeys('https://unknown.example.com');
    expect(() => keyResolver({ alg: 'RS256' }, () => undefined)).toThrow(/No authentication providers configured/);

    // Previously registered directory provider instance must remain intact (not cleared/disposed)
    expect(IdentityDirectoryProviderFactory.Instance.GetByProviderKey('workos')).toBe(existing);
  });
});
