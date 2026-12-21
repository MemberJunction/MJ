import type { AddressInfo } from 'node:net';
import express, { type Application } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { IUserConnectedAccountOAuthStore } from '../UserConnectedAccountOAuthService.js';

const {
    MockTokenExpiredError,
    mockGetReadOnlyDS,
    mockGetReadWriteDS,
    mockJwtDecode,
    mockJwtVerify,
    mockVerifyUserRecord,
    mockExtractUserInfo,
    mockGetValidationOptions,
    mockGetSigningKeys,
    mockGetByIssuer,
    mockConfigState,
} = vi.hoisted(() => {
    class _MockTokenExpiredError extends Error {
        constructor(public expiryDate: Date) {
            super('Token expired');
            this.name = 'TokenExpiredError';
        }
    }
    return {
        MockTokenExpiredError: _MockTokenExpiredError,
        mockGetReadOnlyDS: vi.fn(),
        mockGetReadWriteDS: vi.fn(),
        mockJwtDecode: vi.fn(),
        mockJwtVerify: vi.fn(),
        mockVerifyUserRecord: vi.fn(),
        mockExtractUserInfo: vi.fn(),
        mockGetValidationOptions: vi.fn(),
        mockGetSigningKeys: vi.fn(),
        mockGetByIssuer: vi.fn(),
        mockConfigState: {
            configInfo: {
                graphqlRootPath: '/',
                apiBasePath: '/',
                publicUrl: 'http://localhost:4000',
                baseUrl: 'http://localhost',
                graphqlPort: 4000,
                userEmailMap: {},
                databaseSettings: { metadataCacheRefreshInterval: 0 },
                cors: { allowedOrigins: ['*'] },
                magicLink: { explorerUrl: 'https://explorer.example.com', allowedRedirectOrigins: [] },
            },
        },
    };
});

vi.mock('../../util.js', () => ({
    GetReadOnlyDataSource: mockGetReadOnlyDS,
    GetReadWriteDataSource: mockGetReadWriteDS,
}));

vi.mock('jsonwebtoken', () => ({
    default: {
        decode: mockJwtDecode,
        verify: mockJwtVerify,
    },
}));

vi.mock('../../auth/index.js', () => ({
    GetSigningKeys: mockGetSigningKeys,
    get getSigningKeys() {
        return this.GetSigningKeys;
    },
    GetSystemUser: vi.fn(),
    get getSystemUser() {
        return this.GetSystemUser;
    },
    GetValidationOptions: mockGetValidationOptions,
    get getValidationOptions() {
        return this.GetValidationOptions;
    },
    VerifyUserRecord: mockVerifyUserRecord,
    get verifyUserRecord() {
        return this.VerifyUserRecord;
    },
    ExtractUserInfoFromPayload: mockExtractUserInfo,
    get extractUserInfoFromPayload() {
        return this.ExtractUserInfoFromPayload;
    },
}));

vi.mock('../../cache.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../cache.js')>();
    return {
        AuthCache: new Map<string, boolean>(),
        get authCache() {
            return this.AuthCache;
        },
        HashAuthToken: actual.HashAuthToken,
    };
});

vi.mock('../../config.js', () => ({
    get configInfo() {
        return mockConfigState.configInfo;
    },
    userEmailMap: {},
    apiKey: 'test-api-key',
    mj_core_schema: '__mj',
}));

vi.mock('@memberjunction/auth-providers', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/auth-providers')>();
    return {
        ...actual,
        TokenExpiredError: MockTokenExpiredError,
        AuthProviderFactory: {
            getInstance: () => ({ getByIssuer: mockGetByIssuer, getAllByIssuer: () => [] }),
            get Instance() {
                return { getByIssuer: mockGetByIssuer, getAllByIssuer: () => [] };
            },
        },
    };
});

vi.mock('@memberjunction/api-keys', () => ({
    GetAPIKeyEngine: vi.fn(),
}));

import { CreateUnifiedAuthMiddleware } from '../../context.js';
import { CreateGlobalCorsMiddleware } from '../../globalCors.js';
import { ApiRoute } from '../../apiRoot.js';
import {
    CreateOAuthCorsMiddleware,
    MountAuthenticatedCoreRoutes,
    MountPublicCoreRoutes,
} from '../../coreRoutes.js';
import { UserConnectedAccountOAuthService } from '../UserConnectedAccountOAuthService.js';
import { CreateUserConnectedAccountOAuthRouters } from '../UserConnectedAccountOAuthRoutes.js';

const aliceUser = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Alice Executive',
    Email: 'alice@contoso.com',
    IsActive: true,
    Type: 'User',
    UserRoles: [],
} as unknown as UserInfo;

function extractCookiePair(res: Response, cookieName = 'mj_oauth_cb'): string {
    const rawHeaders: string[] =
        typeof (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === 'function'
            ? (res.headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
            : [res.headers.get('set-cookie') ?? ''].filter(Boolean);
    for (const header of rawHeaders) {
        const firstPart = header.split(';')[0]?.trim() ?? '';
        if (firstPart.startsWith(`${cookieName}=`)) {
            return firstPart;
        }
    }
    return '';
}

describe('UserConnectedAccountOAuth + CreateUnifiedAuthMiddleware & CORS Wiring', () => {
    const savedEnv: Record<string, string | undefined> = {};
    const envKeys = [
        'MJ_OAUTH_STATE_HMAC_SECRET',
        'OAUTH_GOOGLE_CLIENT_ID',
        'OAUTH_GOOGLE_CLIENT_SECRET',
        'MJ_EXPLORER_URL',
    ];

    beforeEach(() => {
        for (const k of envKeys) {
            savedEnv[k] = process.env[k];
        }
        process.env['MJ_OAUTH_STATE_HMAC_SECRET'] = 'middleware-test-oauth-state-hmac-secret-32c';
        process.env['OAUTH_GOOGLE_CLIENT_ID'] = 'google-client-id';
        process.env['OAUTH_GOOGLE_CLIENT_SECRET'] = 'google-client-secret';
        process.env['MJ_EXPLORER_URL'] = 'https://explorer.example.com';

        const mockPool = {} as unknown as import('mssql').ConnectionPool;
        mockGetReadOnlyDS.mockReturnValue(mockPool);
        mockGetReadWriteDS.mockReturnValue(mockPool);
        mockJwtDecode.mockImplementation((token: string) => {
            if (token === 'valid-alice-jwt') {
                return {
                    iss: 'https://issuer.example.com',
                    sub: 'alice-sub',
                    exp: Math.floor(Date.now() / 1000) + 3600,
                };
            }
            return null;
        });
        mockGetByIssuer.mockReturnValue({ name: 'test-oidc' });
        mockGetValidationOptions.mockReturnValue({ audience: ['mj-api'] });
        mockGetSigningKeys.mockReturnValue((_hdr: unknown, cb: (err: Error | null, key: string) => void) => {
            cb(null, 'test-public-key');
        });
        mockJwtVerify.mockImplementation(
            (token: string, _keyFn: unknown, _opts: unknown, cb: (err: Error | null, decoded: unknown) => void) => {
                if (token === 'valid-alice-jwt') {
                    cb(null, { iss: 'https://issuer.example.com', sub: 'alice-sub' });
                    return;
                }
                cb(new Error('invalid token'), null);
            }
        );
        mockExtractUserInfo.mockReturnValue({
            email: 'alice@contoso.com',
            firstName: 'Alice',
            lastName: 'Executive',
            fullName: 'Alice Executive',
            preferredUsername: 'alice@contoso.com',
        });
        mockVerifyUserRecord.mockResolvedValue(aliceUser);
    });

    afterEach(() => {
        for (const k of envKeys) {
            if (savedEnv[k] === undefined) {
                delete process.env[k];
            } else {
                process.env[k] = savedEnv[k];
            }
        }
        vi.restoreAllMocks();
    });

    it('wires real CreateUnifiedAuthMiddleware in front of OAuth routers (401 without JWT, full flow with real JWT) and preserves credentialed allowlisted CORS', async () => {
        const googleType = {
            ID: '152F51CD-B915-4F9A-8294-38B677A2BCBD',
            Name: 'Google' as const,
            Code: 'google',
            Category: 'Productivity' as const,
            Description: 'Google Workspace',
            IconClass: 'fa-brands fa-google',
            LogoURL: null,
            AuthFlow: 'OAuth2 PKCE' as const,
            OAuthConfig: {
                authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
                tokenUrl: 'https://oauth2.googleapis.com/token',
                userInfoUrl: 'https://www.googleapis.com/oauth2/v2/userinfo',
                defaultScopes: 'openid email profile',
                envPrefix: 'OAUTH_GOOGLE',
            },
            FieldSchema: null,
            OrgAppCredentialID: null,
            DriverClass: null,
            IsEnabledForOrg: true,
            AllowMultiplePerUser: true,
            Status: 'Active' as const,
        };
        const mockStore: IUserConnectedAccountOAuthStore = {
            ListAccountTypes: vi.fn(async () => [googleType]),
            ResolveAccountType: vi.fn(async () => googleType),
            IsProviderEnabledForOrg: vi.fn(async () => true),
            ResolveCredentialAppConfig: vi.fn(async () => null),
            UpsertConnectedAccountAndToken: vi.fn(async () => ({ ConnectedAccountId: 'acct-mw-1' })),
            DisconnectUserAccount: vi.fn(async () => ({ DisconnectedCount: 1, PurgedTokenCount: 1 })),
            DisconnectUserProvider: vi.fn(async () => ({ DisconnectedCount: 1, PurgedTokenCount: 1 })),
        };
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://oauth2.googleapis.com/token') {
                return new Response(
                    JSON.stringify({ access_token: 'mw-access-tok', refresh_token: 'mw-ref-tok', expires_in: 3600 }),
                    { status: 200 }
                );
            }
            if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
                return new Response(
                    JSON.stringify({ id: 'goog-mw-1', email: 'alice@contoso.com', verified_email: true }),
                    { status: 200 }
                );
            }
            return new Response('{}', { status: 404 });
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: mockStore,
            FetchFn: mockFetch,
            HmacSecret: 'middleware-test-oauth-state-hmac-secret-32c',
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const allowedOrigins = ['https://explorer.example.com'];
        const routers = CreateUserConnectedAccountOAuthRouters({
            Service: service,
            AllowedFrontendOrigins: allowedOrigins,
            RateLimits: { Callback: { enabled: false }, Authenticated: { enabled: false } },
        });
        const oAuthCors = CreateOAuthCorsMiddleware(allowedOrigins);

        // Mirror exact serve() mount order: public routes -> GlobalCors (skipping connected-accounts) -> CreateUnifiedAuthMiddleware -> MountAuthenticatedCoreRoutes
        const app: Application = express();
        const log = { LogIf: () => undefined };
        const publicOAuthRouter = express.Router();
        publicOAuthRouter.use('/connected-accounts', routers.PublicRouter);
        app.use(ApiRoute('/oauth'), oAuthCors, publicOAuthRouter);

        app.use(
            CreateGlobalCorsMiddleware(
                { allowedOrigins: ['*'] },
                [],
                [ApiRoute('/oauth/connected-accounts')]
            )
        );
        app.use(CreateUnifiedAuthMiddleware([]));

        const authenticatedOAuthRouter = express.Router();
        authenticatedOAuthRouter.use('/connected-accounts', routers.AuthenticatedRouter);
        MountAuthenticatedCoreRoutes(app, { OAuth: authenticatedOAuthRouter, OAuthCors: oAuthCors }, log);

        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const { port } = server.address() as AddressInfo;
            const base = `http://127.0.0.1:${port}/oauth/connected-accounts`;

            // 1. Cross-origin CORS preflight from allowlisted Explorer origin returns Access-Control-Allow-Credentials: true (NOT *)
            const allowedPreflight = await fetch(`${base}/google/start`, {
                method: 'OPTIONS',
                headers: {
                    Origin: 'https://explorer.example.com',
                    'Access-Control-Request-Method': 'POST',
                    'Access-Control-Request-Headers': 'Content-Type,Authorization',
                },
            });
            expect(allowedPreflight.status).toBe(204);
            expect(allowedPreflight.headers.get('access-control-allow-origin')).toBe('https://explorer.example.com');
            expect(allowedPreflight.headers.get('access-control-allow-credentials')).toBe('true');

            // 2. Evil cross-origin preflight MUST NOT get Access-Control-Allow-Origin or Allow-Credentials
            const evilPreflight = await fetch(`${base}/google/start`, {
                method: 'OPTIONS',
                headers: {
                    Origin: 'https://evil.attacker.com',
                    'Access-Control-Request-Method': 'POST',
                },
            });
            expect(evilPreflight.headers.get('access-control-allow-origin')).toBeNull();
            expect(evilPreflight.headers.get('access-control-allow-credentials')).toBeNull();

            // L-7: Mixed-case path (/oauth/Connected-Accounts/...) MUST still use strict connected-account CORS
            const mixedCaseEvilPreflight = await fetch(
                `http://127.0.0.1:${port}/oauth/Connected-Accounts/google/start`,
                {
                    method: 'OPTIONS',
                    headers: { Origin: 'https://evil.attacker.com', 'Access-Control-Request-Method': 'POST' },
                }
            );
            expect(mixedCaseEvilPreflight.headers.get('access-control-allow-origin')).toBeNull();
            expect(mixedCaseEvilPreflight.headers.get('access-control-allow-credentials')).toBeNull();

            // 3. Unauthenticated request hits REAL CreateUnifiedAuthMiddleware and gets 401
            const unauthStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'https://explorer.example.com' },
                body: JSON.stringify({ origin: 'https://explorer.example.com' }),
            });
            expect(unauthStart.status).toBe(401);
            expect(unauthStart.headers.get('access-control-allow-origin')).toBe('https://explorer.example.com');
            expect(unauthStart.headers.get('access-control-allow-credentials')).toBe('true');

            // 4. Valid JWT passes REAL CreateUnifiedAuthMiddleware, sets credentialed CORS headers + browser cookie, completes full flow
            const authStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer valid-alice-jwt',
                    'Content-Type': 'application/json',
                    Origin: 'https://explorer.example.com',
                },
                body: JSON.stringify({ origin: 'https://explorer.example.com' }),
            });
            expect(authStart.status).toBe(200);
            expect(authStart.headers.get('access-control-allow-origin')).toBe('https://explorer.example.com');
            expect(authStart.headers.get('access-control-allow-credentials')).toBe('true');
            const cookiePair = extractCookiePair(authStart);
            const state = new URL(((await authStart.json()) as { authorizeUrl: string }).authorizeUrl).searchParams.get('state') ?? '';

            const cbRes = await fetch(`${base}/google/callback?code=mw-code-1&state=${encodeURIComponent(state)}`, {
                headers: { Cookie: cookiePair },
            });
            expect(cbRes.status).toBe(200);
            expect(await cbRes.text()).toContain('pending_completion');

            const completeRes = await fetch(`${base}/google/complete`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer valid-alice-jwt',
                    'Content-Type': 'application/json',
                    Origin: 'https://explorer.example.com',
                },
                body: JSON.stringify({ code: 'mw-code-1', state }),
            });
            expect(completeRes.status).toBe(200);
            expect(((await completeRes.json()) as { success: boolean }).success).toBe(true);

            const disconnectRes = await fetch(`${base}/google/disconnect`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer valid-alice-jwt',
                    Origin: 'https://explorer.example.com',
                },
            });
            expect(disconnectRes.status).toBe(200);
        } finally {
            server.close();
        }
    });

    it('MountPublicCoreRoutes installs strict credentialed allowlist CORS on /oauth/connected-accounts from MJ_EXPLORER_URL and excludes API publicUrl / magicLink.allowedRedirectOrigins (SF-7)', async () => {
        mockConfigState.configInfo.magicLink = {
            explorerUrl: 'https://explorer.example.com',
            allowedRedirectOrigins: ['https://redirect-only.example.com'],
        };
        const app: Application = express();
        const log = { LogIf: () => undefined };
        const mounted = MountPublicCoreRoutes(app, 'https://api-public.example.com/', log);
        expect(mounted.OAuthCors).toBeTruthy();

        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const { port } = server.address() as AddressInfo;
            const res = await fetch(`http://127.0.0.1:${port}/oauth/connected-accounts/google/start`, {
                method: 'OPTIONS',
                headers: {
                    Origin: 'https://explorer.example.com',
                    'Access-Control-Request-Method': 'POST',
                },
            });
            expect(res.status).toBe(204);
            expect(res.headers.get('access-control-allow-origin')).toBe('https://explorer.example.com');
            expect(res.headers.get('access-control-allow-credentials')).toBe('true');

            // SF-7: API's own publicUrl and magicLink.allowedRedirectOrigins MUST NOT be permitted as Explorer postMessage/CORS origins
            for (const disallowed of ['https://api-public.example.com', 'https://redirect-only.example.com']) {
                const blockedRes = await fetch(`http://127.0.0.1:${port}/oauth/connected-accounts/google/start`, {
                    method: 'OPTIONS',
                    headers: {
                        Origin: disallowed,
                        'Access-Control-Request-Method': 'POST',
                    },
                });
                expect(blockedRes.headers.get('access-control-allow-origin')).toBeNull();
                expect(blockedRes.headers.get('access-control-allow-credentials')).toBeNull();
            }
        } finally {
            server.close();
        }
    });
});
