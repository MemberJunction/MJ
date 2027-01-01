/**
 * Tests that GetUserPayload does not sign a bearer token in as the built-in System or Anonymous
 * principal. Tokens are signed with a local RSA key; the provider registry, JWT verification,
 * claim extraction and user lookup are the real code. The user cache, the config and the database
 * providers are mocked; no connection is opened.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import jwt, { type JwtHeader, type SigningKeyCallback } from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';

const { mockConfig, cachedUsers } = vi.hoisted(() => ({
  mockConfig: {
    authProviders: [] as Record<string, unknown>[],
    userHandling: {
      autoCreateNewUsers: false,
      updateCacheWhenNotFound: false,
      updateCacheWhenNotFoundDelay: 0,
      newUserLimitedToAuthorizedDomains: false,
      newUserAuthorizedDomains: [] as string[],
      newUserRoles: [] as string[],
      inviteOnly: false,
      requireVerifiedEmail: false,
      verifiedEmailOptionalProviders: [] as string[],
    },
    databaseSettings: { metadataCacheRefreshInterval: 0 },
    scheduledJobs: undefined as { systemUserEmail?: string } | undefined,
  },
  cachedUsers: [] as { ID: string; Email: string; IsActive: boolean; UserRoles: { Role: string }[] }[],
}));

vi.mock('../config.js', () => ({
  configInfo: mockConfig,
  userEmailMap: {},
  apiKey: 'test-api-key',
  mj_core_schema: '__mj',
}));

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
  const instance = {
    BlankEmailUserIDs: [] as string[],
    UsersByEmail: (email: string) => cachedUsers.filter((u) => u.Email.toLowerCase() === email.trim().toLowerCase()),
    FindUser: async () => undefined,
    AddOrUpdateUser: () => undefined,
    GetSystemUser: () => undefined,
  };
  return { ...actual, UserCache: { Instance: instance, Users: [] } };
});

vi.mock('../util.js', () => ({
  GetReadOnlyDataSource: vi.fn(() => undefined),
  GetReadWriteDataSource: vi.fn(() => undefined),
}));

vi.mock('@memberjunction/sqlserver-dataprovider', () => ({
  SQLServerDataProvider: class {},
  SQLServerProviderConfigData: class {},
}));

vi.mock('@memberjunction/postgresql-dataprovider', () => ({
  PostgreSQLDataProvider: class {},
  PostgreSQLProviderConfigData: class {},
}));

vi.mock('@memberjunction/api-keys', () => ({
  GetAPIKeyEngine: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return { ...actual, Metadata: { Provider: undefined } };
});

import { RegisterClass } from '@memberjunction/global';
import { BaseAuthProvider, OktaProvider } from '@memberjunction/auth-providers';
import { GetUserPayload } from '../context.js';
import { InitializeAuthProviders } from '../auth/initializeProviders.js';
import { NewUserBase } from '../auth/newUsers.js';
import { ANONYMOUS_USER_EMAIL, ANONYMOUS_USER_ID, SYSTEM_USER_EMAIL, SYSTEM_USER_ID } from '@memberjunction/core';

const ISSUER = 'https://idp.test.example/';
const AUDIENCE = 'mjapi-test';
const keys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

/** An Okta-shaped provider whose signing key is the local test key instead of a remote JWKS. */
@RegisterClass(BaseAuthProvider, 'built-in-principal-test')
class LocalKeyTestProvider extends OktaProvider {
  getSigningKey(_header: JwtHeader, callback: SigningKeyCallback): void {
    callback(null, keys.publicKey);
  }
}

function registerTestProvider(extra: Record<string, unknown> = {}): void {
  mockConfig.authProviders = [
    { name: 'test-idp', type: 'built-in-principal-test', issuer: ISSUER, audience: AUDIENCE, jwksUri: 'https://idp.test.example/jwks', clientId: AUDIENCE, domain: 'idp.test.example', ...extra },
  ];
  InitializeAuthProviders();
}

let tokenCounter = 0;
function signToken(claims: Record<string, unknown>): string {
  tokenCounter++;
  return jwt.sign({ given_name: 'Owner', family_name: 'User', nonce: `n-${tokenCounter}`, ...claims }, keys.privateKey, {
    algorithm: 'RS256',
    issuer: ISSUER,
    audience: AUDIENCE,
    subject: `idp-subject-${tokenCounter}`,
    expiresIn: '5m',
  });
}

const OWNER_EMAIL = 'owner@corp.example';

let errorSpy: ReturnType<typeof vi.spyOn>;

/** True when GetUserPayload logged an error whose message contains the given text. */
function errorLogged(text: string): boolean {
  return errorSpy.mock.calls.some((call) => call.some((arg) => arg instanceof Error && arg.message.includes(text)));
}

function login(claims: Record<string, string | boolean>) {
  return GetUserPayload(`Bearer ${signToken(claims)}`, 's1', []);
}

describe('GetUserPayload built-in principals', () => {
  beforeEach(() => {
    cachedUsers.length = 0;
    cachedUsers.push({ ID: 'OWNER-ID', Email: OWNER_EMAIL, IsActive: true, UserRoles: [] });
    mockConfig.userHandling.autoCreateNewUsers = false;
    mockConfig.scheduledJobs = undefined;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    registerTestProvider();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('signs in an ordinary user', async () => {
    const result = await login({ email: OWNER_EMAIL });
    expect(result.userRecord.ID).toBe('OWNER-ID');
  });

  it('refuses a token whose email address belongs to the System user', async () => {
    cachedUsers.push({ ID: SYSTEM_USER_ID, Email: SYSTEM_USER_EMAIL, IsActive: true, UserRoles: [] });
    await expect(login({ email: SYSTEM_USER_EMAIL })).rejects.toThrow('Unable to authenticate user');
    expect(errorLogged('System principal cannot authenticate')).toBe(true);
  });

  it('refuses a token whose email address resolves to the System user record under another address', async () => {
    cachedUsers.push({ ID: SYSTEM_USER_ID, Email: 'service@corp.example', IsActive: true, UserRoles: [] });
    await expect(login({ email: 'service@corp.example' })).rejects.toThrow('Unable to authenticate user');
    expect(errorLogged('System principal cannot authenticate')).toBe(true);
  });

  it('refuses a token for the configured scheduled-jobs system address', async () => {
    mockConfig.scheduledJobs = { systemUserEmail: 'jobs@corp.example' };
    cachedUsers.push({ ID: 'JOBS-ID', Email: 'jobs@corp.example', IsActive: true, UserRoles: [] });
    await expect(login({ email: 'jobs@corp.example' })).rejects.toThrow('Unable to authenticate user');
    expect(errorLogged('System principal cannot authenticate')).toBe(true);
  });

  it('refuses a token for the Anonymous user without a magic-link session', async () => {
    cachedUsers.push({ ID: ANONYMOUS_USER_ID, Email: ANONYMOUS_USER_EMAIL, IsActive: true, UserRoles: [] });
    await expect(login({ email: ANONYMOUS_USER_EMAIL })).rejects.toThrow('Unable to authenticate user');
    expect(errorLogged('Anonymous principal requires')).toBe(true);
  });

  it('refuses an external token that asserts the anonymous magic-link claims', async () => {
    cachedUsers.push({ ID: ANONYMOUS_USER_ID, Email: ANONYMOUS_USER_EMAIL, IsActive: true, UserRoles: [] });
    await expect(login({ email: ANONYMOUS_USER_EMAIL, mj_magic_link: true, mj_anon: true })).rejects.toThrow('Unable to authenticate user');
    expect(errorLogged('Anonymous principal requires')).toBe(true);
  });

  it('refuses a token resolving to the Anonymous user record under another address', async () => {
    cachedUsers.push({ ID: ANONYMOUS_USER_ID, Email: 'guest@corp.example', IsActive: true, UserRoles: [] });
    await expect(login({ email: 'guest@corp.example' })).rejects.toThrow('Unable to authenticate user');
    expect(errorLogged('Anonymous principal requires')).toBe(true);
  });

  it('does not create a user for the Anonymous address when new users are created automatically', async () => {
    mockConfig.userHandling.autoCreateNewUsers = true;
    const createSpy = vi.spyOn(NewUserBase.prototype, 'createNewUser').mockResolvedValue(null);
    await expect(login({ email: ANONYMOUS_USER_EMAIL })).rejects.toThrow('Unable to authenticate user');
    expect(createSpy).not.toHaveBeenCalled();
    expect(errorLogged('Anonymous principal requires')).toBe(true);
  });
});
