import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicAuthProviderInfo } from '@memberjunction/core';

const { authCatalogMock } = vi.hoisted(() => ({
  authCatalogMock: vi.fn<() => PublicAuthProviderInfo[]>(() => []),
}));

vi.mock('@memberjunction/core-entities', () => ({
  BrandKitEngine: {
    Instance: {
      Config: vi.fn(async () => undefined),
      Brands: [],
      BrandKits: [],
      GetKitsForBrand: () => [],
      ResolveBrandKit: async () => null,
    },
  },
}));

vi.mock('@memberjunction/core', () => ({
  BaseEngine: class {
    protected async Load(): Promise<void> {
      // no-op for unit test
    }
    protected GetConfigData<T>(): T[] {
      return [];
    }
    public static getInstance<T>(this: new () => T): T {
      const ctor = this as { TestSingleton?: T };
      if (!ctor.TestSingleton) {
        ctor.TestSingleton = new this();
      }
      return ctor.TestSingleton;
    }
  },
  RegisterForStartup: () => (target: object) => target,
  LogError: vi.fn(),
  LogStatus: vi.fn(),
  LogStatusEx: vi.fn(),
}));

vi.mock('../AuthProviderEngine.js', () => ({
  AuthProviderEngine: {
    Instance: {
      GetPublicCatalog: authCatalogMock,
    },
  },
}));

vi.mock('../localDevAuth.js', () => ({
  AttachLocalDevAuthRoutes: vi.fn(),
}));

import { EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN, LoginScreenEngine, NormalizePublicExplorerUrl, type ScopedPublicLoginScreen } from '../LoginScreenEngine.js';
import { CreateAuthProviderCatalogRouter } from '../AuthProviderCatalogRouter.js';

describe('NormalizePublicExplorerUrl', () => {
  it.each([
    ['bare https origin', 'https://app.acme.com', 'https://app.acme.com'],
    ['https origin with trailing slash and surrounding whitespace', '  https://APP.ACME.COM/  ', 'https://app.acme.com'],
    ['https origin with multiple trailing slashes', 'https://app.acme.com///', 'https://app.acme.com'],
    ['https origin with intentional base path', 'https://app.acme.com/explorer', 'https://app.acme.com/explorer'],
    ['https origin with base path and trailing slash', 'https://app.acme.com/explorer/', 'https://app.acme.com/explorer'],
    [
      'https origin with nested base path, query, and hash stripped',
      'https://app.acme.com:8443/mj/explorer/?foo=bar#section',
      'https://app.acme.com:8443/mj/explorer',
    ],
    ['https origin with default port normalized', 'https://app.acme.com:443/explorer/', 'https://app.acme.com/explorer'],
    ['loopback localhost http', 'http://localhost:4201/', 'http://localhost:4201'],
    ['loopback 127.0.0.1 http with base path', 'http://127.0.0.1:4201/explorer/?debug=1#top', 'http://127.0.0.1:4201/explorer'],
    ['loopback IPv6 [::1] http', 'http://[::1]:4201/', 'http://[::1]:4201'],
  ])('normalizes valid URL (%s)', (_label, input, expected) => {
    expect(NormalizePublicExplorerUrl(input)).toBe(expected);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['empty string', ''],
    ['whitespace only', '   \t  '],
    ['malformed string', 'not a url'],
    ['missing scheme', 'app.acme.com'],
    ['non-loopback http hostname', 'http://app.acme.com'],
    ['non-loopback http private IP', 'http://192.168.1.20:4201'],
    ['non-loopback http 127.0.0.2', 'http://127.0.0.2:4201'],
    ['embedded username and password', 'https://user:secret@app.acme.com'],
    ['embedded username only', 'https://user@app.acme.com'],
    ['empty userinfo syntax', 'https://:@app.acme.com'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['file scheme', 'file:///etc/passwd'],
    ['data scheme', 'data:text/html,<h1>x</h1>'],
    ['ftp scheme', 'ftp://app.acme.com'],
    ['bare wildcard', '*'],
    ['wildcard subdomain', 'https://*.acme.com'],
    ['wildcard path', 'https://app.acme.com/*'],
    ['backslash differential', 'https://app.acme.com\\evil.com'],
    ['embedded CRLF control chars', 'https://app.acme.com/\r\nX-Evil: 1'],
    ['exceeds 2048-char ceiling', `https://app.acme.com/${'a'.repeat(2040)}`],
  ])('rejects invalid or unsafe URL (%s)', (_label, input) => {
    expect(NormalizePublicExplorerUrl(input)).toBeNull();
  });
});

describe('LoginScreenEngine ExplorerUrl exposure', () => {
  const originalExplorerUrl = process.env['MJ_EXPLORER_URL'];

  beforeEach(() => {
    vi.clearAllMocks();
    authCatalogMock.mockReturnValue([{ name: 'Okta', driverClass: 'okta', displayName: 'Okta', sequence: 1, isDefault: true, clientId: 'pub-1' }]);
    delete process.env['MJ_EXPLORER_URL'];
  });

  afterEach(() => {
    if (originalExplorerUrl === undefined) {
      delete process.env['MJ_EXPLORER_URL'];
    } else {
      process.env['MJ_EXPLORER_URL'] = originalExplorerUrl;
    }
  });

  it('includes ExplorerUrl: null on EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN', () => {
    expect(EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN.ExplorerUrl).toBeNull();
  });

  it('populates ExplorerUrl from env bag and normalizes trailing slash/query/hash', async () => {
    const result = await LoginScreenEngine.Instance.ResolvePublicLoginScreen(undefined, {
      MJ_EXPLORER_URL: 'https://explorer.acme.com/app/?utm=1#home',
    });

    expect(result.ExplorerUrl).toBe('https://explorer.acme.com/app');
    expect(result.AuthProviders).toHaveLength(1);
  });

  it('returns ExplorerUrl: null when MJ_EXPLORER_URL is unset, empty, or unsafe', async () => {
    const unset = await LoginScreenEngine.Instance.ResolvePublicLoginScreen(undefined, {});
    expect(unset.ExplorerUrl).toBeNull();

    const empty = await LoginScreenEngine.Instance.ResolvePublicLoginScreen(undefined, {
      MJ_EXPLORER_URL: '   ',
    });
    expect(empty.ExplorerUrl).toBeNull();

    const unsafe = await LoginScreenEngine.Instance.ResolvePublicLoginScreen(undefined, {
      MJ_EXPLORER_URL: 'http://insecure.acme.com',
    });
    expect(unsafe.ExplorerUrl).toBeNull();
  });

  it('flows ExplorerUrl through GET /auth/login-screen router from process.env', async () => {
    const app = express();
    app.use('/auth', CreateAuthProviderCatalogRouter());
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

    try {
      const address = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const unsetRes = await fetch(`${baseUrl}/auth/login-screen`);
      expect(unsetRes.status).toBe(200);
      const unsetBody = (await unsetRes.json()) as ScopedPublicLoginScreen;
      expect(unsetBody.ExplorerUrl).toBeNull();

      process.env['MJ_EXPLORER_URL'] = 'https://explorer.acme.com/';
      const setRes = await fetch(`${baseUrl}/auth/login-screen`);
      expect(setRes.status).toBe(200);
      const setBody = (await setRes.json()) as ScopedPublicLoginScreen;
      expect(setBody.ExplorerUrl).toBe('https://explorer.acme.com');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
