import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { JwtPayload } from 'jsonwebtoken';
import type { ConnectionPool } from 'mssql';
import { UserInfo } from '@memberjunction/core';
import type { DataSourceInfo } from '../types.js';

const {
  MockTokenExpiredError,
  mockJwtDecode,
  mockJwtVerify,
  mockGetSystemUser,
  mockVerifyUserRecord,
  mockExtractUserInfo,
  mockGetValidationOptions,
  mockGetSigningKeys,
  mockGetByIssuer,
  mockValidateAPIKey,
  mockGetRowFilterBindingsForKey,
} = vi.hoisted(() => {
  class _MockTokenExpiredError extends Error {
    constructor(public expiryDate: Date) {
      super('Token expired');
      this.name = 'TokenExpiredError';
    }
  }

  return {
    MockTokenExpiredError: _MockTokenExpiredError,
    mockJwtDecode: vi.fn(),
    mockJwtVerify: vi.fn(),
    mockGetSystemUser: vi.fn(),
    mockVerifyUserRecord: vi.fn(),
    mockExtractUserInfo: vi.fn(),
    mockGetValidationOptions: vi.fn(),
    mockGetSigningKeys: vi.fn(),
    mockGetByIssuer: vi.fn(),
    mockValidateAPIKey: vi.fn(),
    mockGetRowFilterBindingsForKey: vi.fn(() => []),
  };
});

vi.mock('../util.js', () => ({
  GetReadOnlyDataSource: () => ({}) as ConnectionPool,
  GetReadWriteDataSource: () => ({}) as ConnectionPool,
}));

vi.mock('jsonwebtoken', () => ({
  default: {
    decode: mockJwtDecode,
    verify: mockJwtVerify,
  },
}));

vi.mock('../auth/index.js', () => ({
  GetSigningKeys: mockGetSigningKeys,
  GetSystemUser: mockGetSystemUser,
  GetValidationOptions: mockGetValidationOptions,
  VerifyUserRecord: mockVerifyUserRecord,
  ExtractUserInfoFromPayload: mockExtractUserInfo,
}));

vi.mock('../cache.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../cache.js')>();
  return {
    AuthCache: new Map<string, JwtPayload>(),
    get authCache() {
      return this.AuthCache;
    },
    HashAuthToken: actual.HashAuthToken,
  };
});

vi.mock('../config.js', () => ({
  configInfo: {
    baseUrl: 'http://localhost',
    graphqlPort: 4001,
    graphqlRootPath: '/',
    databaseSettings: { metadataCacheRefreshInterval: 0 },
    userHandling: {
      autoCreateNewUsers: false,
      newUserLimitedToAuthorizedDomains: false,
      newUserAuthorizedDomains: [],
      newUserRoles: [],
      updateCacheWhenNotFound: false,
      updateCacheWhenNotFoundDelay: 0,
      inviteOnly: false,
      requireVerifiedEmail: false,
      verifiedEmailOptionalProviders: [],
    },
  },
  userEmailMap: {},
  apiKey: 'configured-system-api-key',
  mj_core_schema: '__mj',
}));

vi.mock('@memberjunction/auth-providers', () => ({
  TokenExpiredError: MockTokenExpiredError,
  AuthProviderFactory: {
    Instance: {
      getByIssuer: mockGetByIssuer,
      getAllByIssuer: () => [],
    },
  },
}));

vi.mock('@memberjunction/api-keys', () => ({
  GetAPIKeyEngine: () => ({
    ValidateAPIKey: mockValidateAPIKey,
    GetRowFilterBindingsForKey: mockGetRowFilterBindingsForKey,
  }),
}));

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
  return {
    ...actual,
    UserCache: {
      Instance: {
        UserByID: () => undefined,
        GetSystemUser: () => undefined,
      },
    },
  };
});

import { GetUserPayload } from '../context.js';
import { ElevateUserPayload } from '../realtimeWidget/widgetGuestElevation.js';

describe('UserPayload.jwtClaims', () => {
  const dataSources: DataSourceInfo[] = [];
  const jwtUser = new UserInfo(undefined, {
    ID: 'user-jwt-1',
    Name: 'JWT User',
    Email: 'jwt@acme.org',
    IsActive: true,
    UserRoles: [],
  });
  const systemUser = new UserInfo(undefined, {
    ID: 'system-user-1',
    Name: 'System',
    Email: 'system@acme.org',
    IsActive: true,
    UserRoles: [],
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSystemUser.mockResolvedValue(systemUser);
    mockGetByIssuer.mockReturnValue({ name: 'workos' });
    mockGetValidationOptions.mockReturnValue({ audience: 'client_123' });
    mockGetSigningKeys.mockReturnValue((_h: unknown, cb: (err: Error | null, key: string) => void) => cb(null, 'key'));
    mockJwtVerify.mockImplementation(
      (_token: string, _keyFn: unknown, _options: unknown, cb: (err: Error | null, decoded: JwtPayload) => void) => {
        cb(null, {});
      }
    );
    mockExtractUserInfo.mockReturnValue({
      email: 'jwt@acme.org',
      firstName: 'JWT',
      lastName: 'User',
    });
    mockVerifyUserRecord.mockResolvedValue(jwtUser);
  });

  it('populates a deeply frozen jwtClaims object on the verified JWT authentication path', async () => {
    const rawClaims: JwtPayload & { org_id: string; roles: string[]; custom: { tier: string } } = {
      iss: 'https://api.workos.com/user_management/client_123',
      sub: 'user_01ABC',
      org_id: 'org_01XYZ',
      exp: Math.floor(Date.now() / 1000) + 3600,
      roles: ['member', 'admin'],
      custom: { tier: 'enterprise' },
    };
    mockJwtDecode.mockReturnValue(rawClaims);

    const payload = await GetUserPayload('Bearer verified-jwt-token', 'sess-jwt', dataSources);

    expect(payload.jwtClaims).toBeDefined();
    expect(payload.jwtClaims?.['iss']).toBe('https://api.workos.com/user_management/client_123');
    expect(payload.jwtClaims?.['org_id']).toBe('org_01XYZ');
    expect(Object.isFrozen(payload.jwtClaims)).toBe(true);
    expect(Object.isFrozen(payload.jwtClaims?.['roles'])).toBe(true);
    expect(Object.isFrozen(payload.jwtClaims?.['custom'])).toBe(true);

    // Mutating top-level or nested claims must fail in strict mode
    expect(() => {
      (payload.jwtClaims as Record<string, unknown>)['org_id'] = 'org_TAMPERED';
    }).toThrow(TypeError);
    expect(() => {
      (payload.jwtClaims?.['roles'] as string[]).push('superadmin');
    }).toThrow(TypeError);
    expect(() => {
      (payload.jwtClaims?.['custom'] as Record<string, unknown>)['tier'] = 'tampered';
    }).toThrow(TypeError);

    // Elevated guest payloads preserve the presented bearer token claims while swapping userRecord
    const elevated = ElevateUserPayload(payload, systemUser);
    expect(elevated.userRecord).toBe(systemUser);
    expect(elevated.ElevatedFrom).toBe(jwtUser);
    expect(elevated.jwtClaims).toBe(payload.jwtClaims);
    expect(elevated.jwtClaims?.['org_id']).toBe('org_01XYZ');
  });

  it('omits jwtClaims on the user API-key authentication path', async () => {
    mockValidateAPIKey.mockResolvedValue({
      IsValid: true,
      User: jwtUser,
      APIKeyId: 'key-id-1',
      APIKeyHash: 'hash-1',
      APIKey: {
        Label: 'Integration Key',
        ExpiresAt: null,
      },
    });

    const payload = await GetUserPayload(
      '',
      'sess-api-key',
      dataSources,
      undefined,
      undefined,
      'mj_sk_test_key_value'
    );

    expect(payload.apiKeyId).toBe('key-id-1');
    expect(payload.jwtClaims).toBeUndefined();
    expect(Object.hasOwn(payload, 'jwtClaims')).toBe(false);
  });

  it('omits jwtClaims on the system API-key authentication path', async () => {
    const payload = await GetUserPayload(
      '',
      'sess-sys-key',
      dataSources,
      undefined,
      'configured-system-api-key'
    );

    expect(payload.isSystemUser).toBe(true);
    expect(payload.jwtClaims).toBeUndefined();
    expect(Object.hasOwn(payload, 'jwtClaims')).toBe(false);
  });
});
