import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { JwtHeader, JwtPayload, VerifyOptions } from 'jsonwebtoken';
import type { Request, Response } from 'express';
import type { ConnectionPool } from 'mssql';
import { Metadata, UserInfo, type IMetadataProvider, type RoleInfo } from '@memberjunction/core';
import type { ConfigInfo, DataSourceInfo, UserHandlingInfo } from '../types.js';

const mockState = vi.hoisted(() => {
  class _MockTokenExpiredError extends Error {
    constructor(public expiryDate: Date) {
      super('Token expired');
      this.name = 'TokenExpiredError';
    }
  }

  return {
    MockTokenExpiredError: _MockTokenExpiredError,
    configFile: {} as Partial<ConfigInfo> & { userHandling?: Partial<UserHandlingInfo> },
    mockConfigInfo: {
      baseUrl: 'http://localhost',
      graphqlPort: 4001,
      graphqlRootPath: '/',
      databaseSettings: { metadataCacheRefreshInterval: 0 },
      userHandling: {
        autoCreateNewUsers: true,
        newUserLimitedToAuthorizedDomains: false,
        newUserAuthorizedDomains: [] as string[],
        newUserRoles: ['UI'] as string[],
        updateCacheWhenNotFound: false,
        updateCacheWhenNotFoundDelay: 0,
        contextUserForNewUserCreation: 'System',
        CreateUserApplicationRecords: false,
        UserApplications: [] as string[],
        inviteOnly: false,
        requireVerifiedEmail: false,
        verifiedEmailOptionalProviders: [] as string[],
      },
    },
    users: [] as UserInfo[],
    createNewUserSpy: vi.fn(),
    mockJwtDecode: vi.fn(),
    mockJwtVerify: vi.fn(),
    mockProvider: {
      name: 'auth0',
      extractUserInfo: vi.fn(),
      getSigningKey: vi.fn((_h: JwtHeader, cb: (err: Error | null, key: string) => void) => cb(null, 'key')),
    },
  };
});

vi.mock('cosmiconfig', () => ({
  cosmiconfigSync: () => ({
    search: () => ({
      filepath: '/test/mj.config.cjs',
      isEmpty: false,
      config: {
        dbUsername: 'test-user',
        dbPassword: 'test-password',
        dbDatabase: 'test-db',
        ...mockState.configFile,
      },
    }),
  }),
}));

vi.mock('../util.js', () => ({
  GetReadOnlyDataSource: () => ({}) as ConnectionPool,
  GetReadWriteDataSource: () => ({}) as ConnectionPool,
}));

vi.mock('jsonwebtoken', () => ({
  default: {
    decode: mockState.mockJwtDecode,
    verify: mockState.mockJwtVerify,
  },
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

vi.mock('@memberjunction/auth-providers', () => ({
  TokenExpiredError: mockState.MockTokenExpiredError,
  AuthProviderFactory: {
    DiscoverFromEnvironment: () => [],
    get Instance() {
      return {
        clear: () => undefined,
        register: () => undefined,
        hasProviders: () => true,
        getByIssuer: () => mockState.mockProvider,
        getAllByIssuer: () => [mockState.mockProvider],
        getAllProviders: () => [mockState.mockProvider],
      };
    },
  },
}));

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
  return {
    ...actual,
    UserCache: {
      get Instance() {
        return {
          SYSTEM_USER_ID: 'system-user-id',
          Users: mockState.users,
          BlankEmailUserIDs: [],
          UsersByEmail: (email: string) =>
            mockState.users.filter((u) => u.Email?.trim().toLowerCase() === email.trim().toLowerCase()),
          FindUser: async ({ Email }: { Email?: string }) =>
            mockState.users.find((u) => u.Email?.trim().toLowerCase() === Email?.trim().toLowerCase()),
          AddOrUpdateUser: (u: UserInfo) => mockState.users.push(u),
          Refresh: vi.fn(),
          GetSystemUser: () => undefined,
        };
      },
    },
    resolveDbPlatformFromEnv: () => 'sqlserver',
  };
});

vi.mock('@memberjunction/api-keys', () => ({
  GetAPIKeyEngine: vi.fn(),
}));

import { MJGlobal } from '@memberjunction/global';
import { DEFAULT_SERVER_CONFIG, LoadConfig, configInfo } from '../config.js';
import {
  EMAIL_VERIFICATION_AUTH_ERROR_PREFIX,
  EvaluateExternalEmailVerification,
  EvaluateRequiredExternalEmailVerification,
  INVITE_ONLY_AUTH_ERROR_PREFIX,
  IsInviteOnlyMode,
  IsVerifiedEmailRequired,
  NormalizeEmailVerifiedClaim,
  NormalizeInviteOnlyUserHandling,
  ReadTokenEmailVerifiedStatus,
  ResolveEffectiveNewUserRoles,
} from '../auth/inviteOnlyPolicy.js';
import { EvaluateServerExternalEmailVerification } from '../auth/serverEmailVerification.js';
import {
  InviteOnlyAuthenticationError,
  IsInviteOnlyAuthenticationError,
} from '../auth/inviteOnlyAuthError.js';
import { VerifyUserRecord } from '../auth/index.js';
import { NewUserBase } from '../auth/newUsers.js';
import { CreateUnifiedAuthMiddleware, GetUserPayload } from '../context.js';

interface MockResponseJson {
  error?: string;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

interface MockResponseState {
  _status: number;
  _json: MockResponseJson | null;
}

function makeMockReq(headers: Record<string, string>): Request {
  const req: Partial<Request> = {
    method: 'POST',
    headers,
    path: '/graphql',
    url: '/graphql',
    ip: '127.0.0.1',
    socket: { remoteAddress: '127.0.0.1' } as Request['socket'],
  };
  return req as Request;
}

function makeMockRes(): Response & MockResponseState {
  const res: Partial<Response> & MockResponseState = {
    _status: 0,
    _json: null,
    status(code: number) {
      res._status = code;
      return res as Response & MockResponseState;
    },
    json(data: MockResponseJson) {
      res._json = data;
      return res as Response & MockResponseState;
    },
  };
  return res as Response & MockResponseState;
}

type CreatedNewUserResult = NonNullable<Awaited<ReturnType<NewUserBase['createNewUser']>>>;

class SpyNewUserCreator extends NewUserBase {
  public override async createNewUser(firstName: string, lastName: string, email: string) {
    mockState.createNewUserSpy(firstName, lastName, email);
    const created: Partial<CreatedNewUserResult> & { GetAll: () => Record<string, string | boolean> } = {
      ID: 'auto-created-user',
      Name: email,
      Email: email,
      IsActive: true,
      FirstName: firstName,
      LastName: lastName,
      GetAll: () => ({
        ID: 'auto-created-user',
        Name: email,
        Email: email,
        IsActive: true,
        FirstName: firstName,
        LastName: lastName,
      }),
    };
    return created as CreatedNewUserResult;
  }
}

describe('MJ-5 Invite-Only External User Config (userHandling)', () => {
  const dataSources: DataSourceInfo[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.users.length = 0;
    mockState.configFile = {};
    mockState.mockProvider.name = 'auth0';
    MJGlobal.Instance.ClassFactory.Register(NewUserBase, SpyNewUserCreator, undefined, 100, true);

    mockState.mockJwtVerify.mockImplementation(
      (_token: string, _keyFn: object, _options: VerifyOptions, cb: (err: Error | null, decoded: JwtPayload) => void) => {
        cb(null, {});
      },
    );

    // Reset runtime configInfo.userHandling to default non-invite-only baseline before each test
    Object.assign(configInfo.userHandling, {
      ...DEFAULT_SERVER_CONFIG.userHandling,
      inviteOnly: false,
      requireVerifiedEmail: false,
      verifiedEmailOptionalProviders: [],
      updateCacheWhenNotFound: false,
    });
  });

  describe('configuration schema & normalization invariants', () => {
    it('leaves requireVerifiedEmail and inviteOnly off by default so existing Entra ID and local-dev installs continue to work', () => {
      const loaded = LoadConfig();
      expect(loaded.userHandling.inviteOnly).toBe(false);
      expect(loaded.userHandling.requireVerifiedEmail).toBe(false);
      expect(loaded.userHandling.verifiedEmailOptionalProviders).toEqual([]);
      expect(loaded.userHandling.autoCreateNewUsers).toBe(true);
      expect(loaded.userHandling.newUserRoles).toEqual(['UI']);
      expect(IsInviteOnlyMode(loaded.userHandling)).toBe(false);
      expect(IsVerifiedEmailRequired(loaded.userHandling)).toBe(false);
      expect(ResolveEffectiveNewUserRoles(loaded.userHandling)).toEqual(['UI']);
    });

    it('forces autoCreateNewUsers=false, requireVerifiedEmail=true, and newUserRoles=[] when inviteOnly=true', () => {
      mockState.configFile = {
        userHandling: {
          inviteOnly: true,
          autoCreateNewUsers: true,
          newUserRoles: ['UI', 'Developer'],
        },
      };
      const loaded = LoadConfig();
      expect(loaded.userHandling.inviteOnly).toBe(true);
      expect(loaded.userHandling.autoCreateNewUsers).toBe(false);
      expect(loaded.userHandling.requireVerifiedEmail).toBe(true);
      expect(loaded.userHandling.newUserRoles).toEqual([]);
      expect(ResolveEffectiveNewUserRoles(loaded.userHandling)).toEqual([]);
    });

    it('NormalizeInviteOnlyUserHandling preserves non-invite-only settings and strips UI role when inviteOnly=true', () => {
      const normal = NormalizeInviteOnlyUserHandling({
        inviteOnly: false,
        autoCreateNewUsers: true,
        requireVerifiedEmail: false,
        newUserRoles: ['UI'],
      });
      expect(normal.autoCreateNewUsers).toBe(true);
      expect(normal.newUserRoles).toEqual(['UI']);

      const hardened = NormalizeInviteOnlyUserHandling({
        inviteOnly: true,
        autoCreateNewUsers: true,
        requireVerifiedEmail: false,
        newUserRoles: ['UI'],
      });
      expect(hardened.autoCreateNewUsers).toBe(false);
      expect(hardened.requireVerifiedEmail).toBe(true);
      expect(hardened.newUserRoles).toEqual([]);
    });
  });

  describe('email verification policy', () => {
    it('accepts omitted verification only with a server-confirmed internal identity or explicit policy when required', () => {
      const input = { Payload: { mj_magic_link: true }, UserHandling: { requireVerifiedEmail: true } };
      expect(EvaluateExternalEmailVerification(input).Allowed).toBe(false);
      expect(EvaluateExternalEmailVerification({ ...input, VerifiedInternalIdentity: true }).Allowed).toBe(true);
      expect(EvaluateExternalEmailVerification({
        ...input, VerifiedInternalIdentity: true, Payload: { email_verified: false },
      }).Allowed).toBe(false);
    });
    it('normalizes email_verified and xms_edov claims through the shared normalizer', () => {
      expect(NormalizeEmailVerifiedClaim(undefined)).toBeUndefined();
      expect(NormalizeEmailVerifiedClaim(null)).toBeUndefined();
      expect(NormalizeEmailVerifiedClaim('')).toBeUndefined();
      expect(NormalizeEmailVerifiedClaim('   ')).toBeUndefined();
      expect(NormalizeEmailVerifiedClaim(true)).toBe(true);
      expect(NormalizeEmailVerifiedClaim(false)).toBe(false);
      expect(NormalizeEmailVerifiedClaim(1)).toBe(true);
      expect(NormalizeEmailVerifiedClaim(0)).toBe(false);
      expect(NormalizeEmailVerifiedClaim(2)).toBe(false);
      expect(NormalizeEmailVerifiedClaim('true')).toBe(true);
      expect(NormalizeEmailVerifiedClaim(' TRUE ')).toBe(true);
      expect(NormalizeEmailVerifiedClaim('1')).toBe(true);
      expect(NormalizeEmailVerifiedClaim('false')).toBe(false);
      expect(NormalizeEmailVerifiedClaim('0')).toBe(false);
      expect(NormalizeEmailVerifiedClaim('unexpected')).toBe(false);
      expect(NormalizeEmailVerifiedClaim({})).toBe(false);
      expect(NormalizeEmailVerifiedClaim([])).toBe(false);

      expect(ReadTokenEmailVerifiedStatus({ sub: '1' })).toBeUndefined();
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', xms_edov: true })).toBe(true);
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', email_verified: 'true' })).toBe(true);
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', xms_edov: false })).toBe(false);
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', email_verified: true, xms_edov: false })).toBe(false);
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', email_verified: 0, xms_edov: true })).toBe(false);
    });

    it.each([null, '', '   '])('treats a present claim of %j as omitted', (blank) => {
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', email_verified: blank })).toBeUndefined();
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', xms_edov: blank })).toBeUndefined();
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', email_verified: true, xms_edov: blank })).toBe(true);
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', email_verified: blank, xms_edov: true })).toBe(true);
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', email_verified: false, xms_edov: blank })).toBe(false);
      expect(ReadTokenEmailVerifiedStatus({ sub: '1', email_verified: blank, xms_edov: false })).toBe(false);
    });

    it.each([null, '', '   '])('applies the omitted-claim rules to email_verified=%j', (blank) => {
      const allowed = (userHandling: { inviteOnly?: boolean; requireVerifiedEmail?: boolean; verifiedEmailOptionalProviders?: string[] }) =>
        EvaluateExternalEmailVerification({
          Payload: { iss: 'https://issuer.test/', sub: '1', email_verified: blank },
          UserHandling: userHandling,
          ProviderName: 'azure',
          Issuer: 'https://issuer.test/',
        }).Allowed;

      expect(allowed({ inviteOnly: false, requireVerifiedEmail: false })).toBe(true);
      expect(allowed({ requireVerifiedEmail: true })).toBe(false);
      expect(allowed({ inviteOnly: true })).toBe(false);
      expect(allowed({ requireVerifiedEmail: true, verifiedEmailOptionalProviders: ['azure'] })).toBe(true);
    });

    it('allows tokens without email_verified when neither inviteOnly nor requireVerifiedEmail is enabled', () => {
      expect(
        EvaluateExternalEmailVerification({
          Payload: { iss: 'https://issuer.test/', sub: '1' },
          UserHandling: { inviteOnly: false, requireVerifiedEmail: false },
          ProviderName: 'auth0',
          Issuer: 'https://issuer.test/',
        }),
      ).toEqual({ Allowed: true });
    });

    it('always refuses explicit false, xms_edov=false, 0, "0", or invalid text even when requireVerifiedEmail is off', () => {
      const defaultPolicy = { inviteOnly: false, requireVerifiedEmail: false };
      const refusedPayloads = [
        { iss: 'https://issuer.test/', sub: '1', email_verified: false },
        { iss: 'https://issuer.test/', sub: '1', xms_edov: false },
        { iss: 'https://issuer.test/', sub: '1', email_verified: 0 },
        { iss: 'https://issuer.test/', sub: '1', email_verified: '0' },
        { iss: 'https://issuer.test/', sub: '1', email_verified: 'unexpected' },
        { iss: 'https://issuer.test/', sub: '1', email_verified: true, xms_edov: false },
      ];
      for (const payload of refusedPayloads) {
        const res = EvaluateExternalEmailVerification({
          Payload: payload,
          UserHandling: defaultPolicy,
          ProviderName: 'azure',
          Issuer: 'https://issuer.test/',
        });
        expect(res.Allowed, JSON.stringify(payload)).toBe(false);
      }
    });

    it('refuses email_verified=false and missing email_verified in invite-only mode', () => {
      const policy = { inviteOnly: true, requireVerifiedEmail: true, verifiedEmailOptionalProviders: [] };

      const explicitFalse = EvaluateExternalEmailVerification({
        Payload: { iss: 'https://auth0.test/', sub: '1', email_verified: false },
        UserHandling: policy,
        ProviderName: 'auth0',
        Issuer: 'https://auth0.test/',
      });
      expect(explicitFalse.Allowed).toBe(false);

      const missingClaim = EvaluateExternalEmailVerification({
        Payload: { iss: 'https://auth0.test/', sub: '1' },
        UserHandling: policy,
        ProviderName: 'auth0',
        Issuer: 'https://auth0.test/',
      });
      expect(missingClaim.Allowed).toBe(false);

      const entraFalse = EvaluateExternalEmailVerification({
        Payload: { iss: 'https://login.microsoftonline.com/tenant/v2.0', sub: '1', xms_edov: false },
        UserHandling: { ...policy, verifiedEmailOptionalProviders: ['azure'] },
        ProviderName: 'azure',
        Issuer: 'https://login.microsoftonline.com/tenant/v2.0',
      });
      expect(entraFalse.Allowed).toBe(false);
    });

    it('supports explicitly configured verifiedEmailOptionalProviders (e.g. Entra ID) when email_verified is omitted', () => {
      const policy = {
        inviteOnly: true,
        requireVerifiedEmail: true,
        verifiedEmailOptionalProviders: ['azure'],
      };

      expect(
        EvaluateExternalEmailVerification({
          Payload: { iss: 'https://login.microsoftonline.com/tenant/v2.0', sub: '1' },
          UserHandling: policy,
          ProviderName: 'azure',
          Issuer: 'https://login.microsoftonline.com/tenant/v2.0',
        }),
      ).toEqual({ Allowed: true });

      expect(
        EvaluateExternalEmailVerification({
          Payload: { iss: 'https://login.microsoftonline.com/tenant/v2.0', sub: '1', xms_edov: true },
          UserHandling: { ...policy, verifiedEmailOptionalProviders: [] },
          ProviderName: 'azure',
          Issuer: 'https://login.microsoftonline.com/tenant/v2.0',
        }),
      ).toEqual({ Allowed: true });
    });

    it('strictly normalizes boolean, numeric, and string variants of email_verified and xms_edov', () => {
      const policy = { inviteOnly: true, requireVerifiedEmail: true, verifiedEmailOptionalProviders: ['azure'] };

      for (const unverified of [0, '0', 'false', ' FALSE ', 'unverified', 'no', 2]) {
        const resEntra = EvaluateExternalEmailVerification({
          Payload: { iss: 'https://login.microsoftonline.com/tenant/v2.0', sub: '1', xms_edov: unverified },
          UserHandling: policy,
          ProviderName: 'azure',
          Issuer: 'https://login.microsoftonline.com/tenant/v2.0',
        });
        expect(resEntra.Allowed, `xms_edov=${String(unverified)}`).toBe(false);
        if (!resEntra.Allowed) {
          expect(resEntra.Reason.startsWith(INVITE_ONLY_AUTH_ERROR_PREFIX)).toBe(true);
        }

        const resOidc = EvaluateExternalEmailVerification({
          Payload: { iss: 'https://auth0.test/', sub: '1', email_verified: unverified, xms_edov: true },
          UserHandling: policy,
          ProviderName: 'auth0',
          Issuer: 'https://auth0.test/',
        });
        expect(resOidc.Allowed, `email_verified=${String(unverified)}`).toBe(false);
      }

      for (const verified of [1, '1', 'true', ' TRUE ']) {
        expect(
          EvaluateExternalEmailVerification({
            Payload: { iss: 'https://login.microsoftonline.com/tenant/v2.0', sub: '1', xms_edov: verified },
            UserHandling: { ...policy, verifiedEmailOptionalProviders: [] },
            ProviderName: 'azure',
            Issuer: 'https://login.microsoftonline.com/tenant/v2.0',
          }),
          `xms_edov=${String(verified)}`,
        ).toEqual({ Allowed: true });
      }

      // Rejects immediately when email_verified=true is paired with xms_edov=false
      expect(
        EvaluateExternalEmailVerification({
          Payload: { iss: 'https://login.microsoftonline.com/tenant/v2.0', sub: '1', email_verified: true, xms_edov: 0 },
          UserHandling: policy,
          ProviderName: 'azure',
        }).Allowed,
      ).toBe(false);
    });

    it('uses non-invite-only refusal wording when requireVerifiedEmail=true and inviteOnly=false', () => {
      const policy = { inviteOnly: false, requireVerifiedEmail: true, verifiedEmailOptionalProviders: [] };

      const unverified = EvaluateExternalEmailVerification({
        Payload: { iss: 'https://auth0.test/', sub: '1', email_verified: 'false' },
        UserHandling: policy,
        ProviderName: 'auth0',
        Issuer: 'https://auth0.test/',
      });
      expect(unverified.Allowed).toBe(false);
      if (!unverified.Allowed) {
        expect(unverified.Reason.startsWith(EMAIL_VERIFICATION_AUTH_ERROR_PREFIX)).toBe(true);
        expect(unverified.Reason).not.toContain('Invite-only');
      }

      const missing = EvaluateExternalEmailVerification({
        Payload: { iss: 'https://auth0.test/', sub: '1' },
        UserHandling: policy,
        ProviderName: 'auth0',
        Issuer: 'https://auth0.test/',
      });
      expect(missing.Allowed).toBe(false);
      if (!missing.Allowed) {
        expect(missing.Reason.startsWith(EMAIL_VERIFICATION_AUTH_ERROR_PREFIX)).toBe(true);
        expect(missing.Reason).not.toContain('Invite-only');
      }
    });

    it('EvaluateRequiredExternalEmailVerification is a no-op when neither inviteOnly nor requireVerifiedEmail is enabled', () => {
      const relaxed = { inviteOnly: false, requireVerifiedEmail: false };
      expect(
        EvaluateRequiredExternalEmailVerification({
          Payload: { iss: 'https://auth0.test/', sub: '1', email_verified: false },
          UserHandling: relaxed,
        }),
      ).toEqual({ Allowed: true });

      const enforced = EvaluateRequiredExternalEmailVerification({
        Payload: { iss: 'https://auth0.test/', sub: '1' },
        UserHandling: { inviteOnly: false, requireVerifiedEmail: true },
        ProviderName: 'auth0',
        Issuer: 'https://auth0.test/',
      });
      expect(enforced.Allowed).toBe(false);
    });
  });

  describe('end-to-end GetUserPayload & CreateUnifiedAuthMiddleware invite-only enforcement', () => {
    function setupJwt(
      token: string,
      claims: Partial<JwtPayload> & Record<string, string | number | boolean | undefined>,
      email: string,
    ): void {
      mockState.mockJwtDecode.mockReturnValue({
        iss: 'https://auth0.example.com/',
        sub: 'ext-sub-1',
        exp: Math.floor(Date.now() / 1000) + 3600,
        email,
        ...claims,
      });
      mockState.mockProvider.extractUserInfo.mockReturnValue({
        email,
        firstName: 'External',
        lastName: 'User',
        fullName: 'External User',
        preferredUsername: email,
      });
      expect(token.length).toBeGreaterThan(0);
    }

    it('refuses uninvited sign-in with an explicit InviteOnlyAuthenticationError and never auto-creates a user', async () => {
      Object.assign(configInfo.userHandling, {
        inviteOnly: true,
        autoCreateNewUsers: true, // even if mistakenly left true in config, inviteOnly must block auto-create
        newUserRoles: ['UI'],
      });
      setupJwt('tok-uninvited', { email_verified: true }, 'uninvited@external.org');

      await expect(GetUserPayload('Bearer tok-uninvited', 's1', dataSources)).rejects.toThrow(
        /Invite-only sign-in refused: no invited user account exists/,
      );
      expect(mockState.createNewUserSpy).not.toHaveBeenCalled();

      const middleware = CreateUnifiedAuthMiddleware(dataSources);
      const res = makeMockRes();
      const next = vi.fn();
      await middleware(makeMockReq({ authorization: 'Bearer tok-uninvited' }), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res._status).toBe(401);
      expect(String(res._json?.error)).toMatch(/Invite-only sign-in refused/);
    });

    it('refuses an invited user when external IdP email_verified is false or omitted', async () => {
      Object.assign(configInfo.userHandling, { inviteOnly: true, requireVerifiedEmail: true, newUserRoles: [] });
      const invited = new UserInfo(undefined, {
        ID: 'invited-1',
        Name: 'Invited User',
        Email: 'invited@external.org',
        IsActive: true,
        UserRoles: [],
      });
      mockState.users.push(invited);

      setupJwt('tok-unverified-false', { email_verified: false }, 'invited@external.org');
      let caught: Error | undefined;
      try {
        await GetUserPayload('Bearer tok-unverified-false', 's1', dataSources);
      } catch (err) {
        caught = err instanceof Error ? err : new Error(String(err));
      }
      expect(IsInviteOnlyAuthenticationError(caught)).toBe(true);
      expect(caught).toBeInstanceOf(InviteOnlyAuthenticationError);
      expect(caught?.message).toMatch(/unverified email claim/);

      setupJwt('tok-unverified-missing', {}, 'invited@external.org');
      await expect(GetUserPayload('Bearer tok-unverified-missing', 's1', dataSources)).rejects.toThrow(
        /missing a verified email claim/,
      );
    });

    it('surfaces standalone Sign-in refused wording via GetUserPayload when requireVerifiedEmail=true and inviteOnly=false', async () => {
      Object.assign(configInfo.userHandling, { inviteOnly: false, requireVerifiedEmail: true });
      setupJwt('tok-standalone-unverified', { xms_edov: '0' }, 'user@external.org');
      let caught: Error | undefined;
      try {
        await GetUserPayload('Bearer tok-standalone-unverified', 's1', dataSources);
      } catch (err) {
        caught = err instanceof Error ? err : new Error(String(err));
      }
      expect(IsInviteOnlyAuthenticationError(caught)).toBe(true);
      expect(caught?.message).toMatch(/^Sign-in refused:/);
      expect(caught?.message).not.toContain('Invite-only');
    });

    it('admits an invited and verified external user with ZERO auto-granted UI roles', async () => {
      Object.assign(configInfo.userHandling, {
        inviteOnly: true,
        autoCreateNewUsers: true,
        newUserRoles: ['UI'],
      });
      const invited = new UserInfo(undefined, {
        ID: 'invited-2',
        Name: 'Invited Verified',
        Email: 'verified.guest@external.org',
        IsActive: true,
        UserRoles: [{ UserID: 'invited-2', RoleID: 'role-guest', Role: 'ExternalGuest' }],
      });
      mockState.users.push(invited);

      setupJwt('tok-invited-verified', { email_verified: true }, 'verified.guest@external.org');
      const payload = await GetUserPayload('Bearer tok-invited-verified', 's1', dataSources);
      expect(payload.userRecord.ID).toBe('invited-2');
      expect(payload.userRecord.UserRoles.map((r) => r.Role)).toEqual(['ExternalGuest']);
      expect(payload.userRecord.UserRoles.some((r) => r.Role === 'UI')).toBe(false);
    });

    it('preserves default auto-provisioning and UI role grant when inviteOnly=false', async () => {
      const prevProvider = Metadata.Provider;
      const mockProvider: Partial<IMetadataProvider> = {
        Roles: [{ ID: 'role-ui', Name: 'UI' } as RoleInfo],
      };
      Metadata.Provider = mockProvider as IMetadataProvider;
      try {
        Object.assign(configInfo.userHandling, {
          inviteOnly: false,
          requireVerifiedEmail: false,
          autoCreateNewUsers: true,
          newUserRoles: ['UI'],
        });

        const created = await VerifyUserRecord('open@example.com', 'Open', 'User');
        expect(mockState.createNewUserSpy).toHaveBeenCalledOnce();
        expect(created?.UserRoles.map((r) => r.Role)).toEqual(['UI']);
      } finally {
        Metadata.Provider = prevProvider;
      }
    });

    it('EvaluateServerExternalEmailVerification defaults UserHandling to configInfo.userHandling', () => {
      Object.assign(configInfo.userHandling, {
        inviteOnly: false,
        requireVerifiedEmail: false,
        verifiedEmailOptionalProviders: [],
      });
      expect(
        EvaluateServerExternalEmailVerification({
          Payload: { sub: 'u-1', email: 'user@external.org' },
          Issuer: 'https://idp.example',
        }),
      ).toEqual({ Allowed: true });

      Object.assign(configInfo.userHandling, {
        inviteOnly: false,
        requireVerifiedEmail: true,
        verifiedEmailOptionalProviders: [],
      });
      const refused = EvaluateServerExternalEmailVerification({
        Payload: { sub: 'u-1', email: 'user@external.org' },
        Issuer: 'https://idp.example',
      });
      expect(refused.Allowed).toBe(false);
      if (!refused.Allowed) {
        expect(refused.Reason).toMatch(/^Sign-in refused:/);
      }

      const verified = EvaluateServerExternalEmailVerification({
        Payload: { sub: 'u-1', email: 'user@external.org', email_verified: true },
        Issuer: 'https://idp.example',
      });
      expect(verified).toEqual({ Allowed: true });
    });
  });
});
