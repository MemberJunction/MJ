import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import {
    AssertOAuthStateSecretConfigured,
    BuildSanitizedProviderAuthorizeRedirectUrl,
    GenerateBrowserBindingNonce,
    GeneratePkcePair,
    NormalizeConnectedAccountProvider,
    UserConnectedAccountOAuthService,
    ValidateConnectedAccountClusterConfiguration,
    VerifyBrowserBindingNonce,
    type ConnectedAccountProviderName,
    type IUserConnectedAccountOAuthStore,
    type PersistedConnectedAccountTokenInput,
} from '../UserConnectedAccountOAuthService.js';
import {
    OpenAndVerifySignedLaunchTicket,
    OpenAndVerifySignedOAuthState,
    SealSignedLaunchTicket,
    SealSignedOAuthState,
} from '../connectedAccountStateCrypto.js';
import { CreateUserConnectedAccountOAuthRouters } from '../UserConnectedAccountOAuthRoutes.js';
import { DefaultUserConnectedAccountOAuthStore } from '../UserConnectedAccountOAuthStore.js';

const TEST_HMAC_SECRET = 'unit-test-hmac-secret-at-least-32-chars-long';

const aliceUser = {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Alice Executive',
    Email: 'alice@contoso.com',
} as UserInfo;

const bobUser = {
    ID: '22222222-2222-2222-2222-222222222222',
    Name: 'Bob Colleague',
    Email: 'bob@contoso.com',
} as UserInfo;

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

function getSetCookieHeaders(res: Response): string[] {
    const hdrs = res.headers as Headers & { getSetCookie?: () => string[] };
    if (typeof hdrs.getSetCookie === 'function') {
        return hdrs.getSetCookie();
    }
    const single = res.headers.get('set-cookie');
    return single ? [single] : [];
}

function buildMockStore(overrides?: Partial<IUserConnectedAccountOAuthStore>): {
    store: IUserConnectedAccountOAuthStore;
    persisted: PersistedConnectedAccountTokenInput[];
    disconnectCalls: Array<{ userId: string; provider: ConnectedAccountProviderName }>;
} {
    const persisted: PersistedConnectedAccountTokenInput[] = [];
    const disconnectCalls: Array<{ userId: string; provider: ConnectedAccountProviderName }> = [];
    const store: IUserConnectedAccountOAuthStore = {
        IsProviderEnabledForOrg: vi.fn(async () => true),
        ResolveCredentialAppConfig: vi.fn(async () => null),
        UpsertConnectedAccountAndToken: vi.fn(async (input) => {
            persisted.push(input);
            return { ConnectedAccountId: 'acct-persisted-001' };
        }),
        DisconnectUserProvider: vi.fn(async (userId, provider) => {
            disconnectCalls.push({ userId, provider });
            return { DisconnectedCount: 1, PurgedTokenCount: 1 };
        }),
        ...overrides,
    };
    return { store, persisted, disconnectCalls };
}

describe('UserConnectedAccountOAuthService', () => {
    const savedEnv: Record<string, string | undefined> = {};
    const envKeys = [
        'OAUTH_MICROSOFT365_CLIENT_ID',
        'OAUTH_MICROSOFT365_CLIENT_SECRET',
        'OAUTH_MICROSOFT365_TENANT_ID',
        'OAUTH_GOOGLE_CLIENT_ID',
        'OAUTH_GOOGLE_CLIENT_SECRET',
        'OAUTH_SLACK_CLIENT_ID',
        'OAUTH_SLACK_CLIENT_SECRET',
        'OAUTH_ZOOM_CLIENT_ID',
        'OAUTH_ZOOM_CLIENT_SECRET',
    ];

    beforeEach(() => {
        for (const key of envKeys) {
            savedEnv[key] = process.env[key];
        }
        process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = 'm365-client-id';
        process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = 'm365-client-secret';
        process.env['OAUTH_MICROSOFT365_TENANT_ID'] = 'common';
        process.env['OAUTH_GOOGLE_CLIENT_ID'] = 'google-client-id';
        process.env['OAUTH_GOOGLE_CLIENT_SECRET'] = 'google-client-secret';
        process.env['OAUTH_SLACK_CLIENT_ID'] = 'slack-client-id';
        process.env['OAUTH_SLACK_CLIENT_SECRET'] = 'slack-client-secret';
        process.env['OAUTH_ZOOM_CLIENT_ID'] = 'zoom-client-id';
        process.env['OAUTH_ZOOM_CLIENT_SECRET'] = 'zoom-client-secret';
    });

    afterEach(() => {
        for (const key of envKeys) {
            if (savedEnv[key] === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = savedEnv[key];
            }
        }
        vi.restoreAllMocks();
    });

    it('generates RFC 7636 PKCE S256 verifier/challenge pairs', () => {
        const pair = GeneratePkcePair();
        expect(pair.CodeVerifier.length).toBeGreaterThanOrEqual(43);
        const expectedChallenge = crypto
            .createHash('sha256')
            .update(pair.CodeVerifier)
            .digest('base64url');
        expect(pair.CodeChallenge).toBe(expectedChallenge);
    });

    it('normalizes supported provider slugs and labels', () => {
        expect(NormalizeConnectedAccountProvider('microsoft365')?.Provider).toBe('Microsoft 365');
        expect(NormalizeConnectedAccountProvider('Microsoft 365')?.Slug).toBe('microsoft365');
        expect(NormalizeConnectedAccountProvider('google')?.Provider).toBe('Google');
        expect(NormalizeConnectedAccountProvider('slack')?.Provider).toBe('Slack');
        expect(NormalizeConnectedAccountProvider('zoom')?.Provider).toBe('Zoom');
        expect(NormalizeConnectedAccountProvider('unsupported')).toBeNull();
    });

    it('builds safe-by-default Microsoft 365 and Google authorize URLs without send scopes', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const msStart = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'https://app.example.com',
        });
        const msUrl = new URL(msStart.AuthorizeUrl);
        expect(msUrl.origin).toBe('https://login.microsoftonline.com');
        expect(msUrl.searchParams.get('code_challenge_method')).toBe('S256');
        expect(msUrl.searchParams.get('code_challenge')).toBeTruthy();
        expect(msUrl.searchParams.get('scope')).toContain('Mail.ReadWrite');
        expect(msUrl.searchParams.get('scope')).toContain('Calendars.ReadWrite');
        expect(msUrl.searchParams.get('scope')).not.toContain('Mail.Send');

        const googleStart = await service.StartConnectFlow('google', aliceUser);
        const googleUrl = new URL(googleStart.AuthorizeUrl);
        expect(googleUrl.origin).toBe('https://accounts.google.com');
        expect(googleUrl.searchParams.get('code_challenge_method')).toBe('S256');
        expect(googleUrl.searchParams.get('scope')).toContain('gmail.compose');
        expect(googleUrl.searchParams.get('scope')).not.toContain('gmail.send');
    });

    it('fails closed when provider is disabled for org or missing client credentials', async () => {
        const { store } = buildMockStore({
            IsProviderEnabledForOrg: vi.fn(async (provider) => provider === 'Google'),
        });
        delete process.env['OAUTH_GOOGLE_CLIENT_SECRET'];

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        await expect(service.StartConnectFlow('microsoft365', aliceUser)).rejects.toThrow(/not enabled/i);
        await expect(service.StartConnectFlow('google', aliceUser)).rejects.toThrow(/missing OAuth client credentials/i);

        const availability = await service.ListProviderAvailability();
        const m365 = availability.find((p) => p.Slug === 'microsoft365');
        const google = availability.find((p) => p.Slug === 'google');
        expect(m365?.EnabledForOrg).toBe(false);
        expect(m365?.Available).toBe(false);
        expect(google?.EnabledForOrg).toBe(true);
        expect(google?.Configured).toBe(false);
        expect(google?.Available).toBe(false);
    });

    it('exchanges code + PKCE verifier, fetches verified profile, persists encrypted vault row, and rejects replay', async () => {
        const { store, persisted } = buildMockStore();
        const fetchCalls: Array<{ url: string; body?: string }> = [];
        const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            fetchCalls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
            if (url.includes('/oauth2/v2.0/token')) {
                return new Response(
                    JSON.stringify({
                        access_token: 'ms-delegated-access-token',
                        refresh_token: 'ms-delegated-refresh-token',
                        token_type: 'Bearer',
                        expires_in: 3600,
                        scope: 'openid profile email Mail.ReadWrite Calendars.ReadWrite',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url === 'https://graph.microsoft.com/v1.0/me') {
                return new Response(
                    JSON.stringify({
                        id: 'aad-oid-alice-123',
                        mail: 'alice@contoso.com',
                        userPrincipalName: 'alice@contoso.com',
                        displayName: 'Alice Executive',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response(JSON.stringify({ error: 'unexpected_url' }), { status: 404 });
        }) as unknown as typeof fetch;

        const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
            NowFn: () => nowMs,
        });

        const started = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'https://explorer.example.com',
        });

        // VerifyCallbackState validates HMAC + exp + browser cookie binding + PKCE box WITHOUT consuming nonce or calling fetch
        const preview = await service.VerifyCallbackState('microsoft365', started.State, started.BrowserBindingNonce);
        expect(preview.Ok).toBe(true);
        expect(preview.Origin).toBe('https://explorer.example.com');
        expect(mockFetch).not.toHaveBeenCalled();
        expect(persisted).toHaveLength(0);

        const completed = await service.CompleteConnectFlow('microsoft365', aliceUser, 'auth-code-xyz', started.State);
        expect(completed.Success).toBe(true);
        expect(completed.ConnectedAccountId).toBe('acct-persisted-001');
        expect(completed.ExternalEmail).toBe('alice@contoso.com');
        expect(completed.TargetOrigin).toBe('https://explorer.example.com');

        // Verify PKCE code_verifier was sent to token endpoint and matches the authorize challenge
        const tokenCall = fetchCalls.find((c) => c.url.includes('/oauth2/v2.0/token'));
        expect(tokenCall?.body).toBeTruthy();
        const formParams = new URLSearchParams(tokenCall?.body);
        const sentVerifier = formParams.get('code_verifier') ?? '';
        const authChallenge = new URL(started.AuthorizeUrl).searchParams.get('code_challenge');
        expect(crypto.createHash('sha256').update(sentVerifier).digest('base64url')).toBe(authChallenge);

        // Verify persisted vault input
        expect(persisted).toHaveLength(1);
        expect(persisted[0].UserId).toBe(aliceUser.ID);
        expect(persisted[0].Provider).toBe('Microsoft 365');
        expect(persisted[0].Profile.ExternalAccountId).toBe('aad-oid-alice-123');
        expect(persisted[0].Profile.ExternalEmail).toBe('alice@contoso.com');
        expect(persisted[0].AccessToken).toBe('ms-delegated-access-token');
        expect(persisted[0].RefreshToken).toBe('ms-delegated-refresh-token');

        // Replay of the exact same state MUST fail closed
        const replayResult = await service.CompleteConnectFlow('microsoft365', aliceUser, 'auth-code-xyz', started.State);
        expect(replayResult.Success).toBe(false);
        expect(replayResult.ErrorCode).toBe('state_replayed_or_unknown');
    });

    it('rejects tampered, provider-mismatched, wrong-user, and expired OAuth states fail-closed', async () => {
        const { store } = buildMockStore();
        let clockMs = Date.parse('2026-12-06T12:00:00.000Z');
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
            NowFn: () => clockMs,
        });

        const started = await service.StartConnectFlow('microsoft365', aliceUser);
        const [encoded, sig] = started.State.split('.');
        const tamperedSig = `${encoded}.${sig.slice(0, -2)}XX`;

        const tamperedRes = await service.CompleteConnectFlow('microsoft365', aliceUser, 'code-1', tamperedSig);
        expect(tamperedRes.Success).toBe(false);
        expect(tamperedRes.ErrorCode).toBe('invalid_state_signature');

        const wrongProviderRes = await service.CompleteConnectFlow('google', aliceUser, 'code-1', started.State);
        expect(wrongProviderRes.Success).toBe(false);
        expect(wrongProviderRes.ErrorCode).toBe('provider_mismatch');

        const wrongUserRes = await service.CompleteConnectFlow('microsoft365', bobUser, 'code-1', started.State);
        expect(wrongUserRes.Success).toBe(false);
        expect(wrongUserRes.ErrorCode).toBe('state_user_mismatch');

        // Advance past the 10-minute TTL
        clockMs += 11 * 60 * 1000;
        const expiredRes = await service.CompleteConnectFlow('microsoft365', aliceUser, 'code-1', started.State);
        expect(expiredRes.Success).toBe(false);
        expect(expiredRes.ErrorCode).toBe('state_expired');
    });

    it('disconnects strictly scoped to the authenticated user, best-effort revokes at provider (L-2), and purges tokens', async () => {
        const revokeCalls: Array<{ url: string; auth?: string; body?: string }> = [];
        const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            revokeCalls.push({
                url,
                auth: (init?.headers as Record<string, string> | undefined)?.['Authorization'],
                body: typeof init?.body === 'string' ? init.body : undefined,
            });
            if (url === 'https://slack.com/api/auth.revoke') {
                throw new Error('transient network failure during revoke');
            }
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }) as unknown as typeof fetch;

        const { store, disconnectCalls } = buildMockStore({
            ListUserTokensForRevocation: vi.fn(async (_userId, provider) =>
                provider === 'Google'
                    ? [{ AccessToken: 'g-acc', RefreshToken: 'g-ref-secret' }]
                    : provider === 'Slack'
                      ? [{ AccessToken: 'xoxp-slack-acc', RefreshToken: null }]
                      : [{ AccessToken: 'z-acc', RefreshToken: 'z-ref-secret' }]
            ),
        });
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const res = await service.DisconnectAccount('google', aliceUser);
        expect(res.Success).toBe(true);
        expect(res.Provider).toBe('Google');
        expect(res.DisconnectedCount).toBe(1);
        expect(res.PurgedTokenCount).toBe(1);
        expect(disconnectCalls).toEqual([{ userId: aliceUser.ID, provider: 'Google' }]);
        expect(revokeCalls[0].url).toBe('https://oauth2.googleapis.com/revoke');
        expect(revokeCalls[0].body).toContain('token=g-ref-secret');

        // Best-effort revocation failure (Slack network error) MUST NOT prevent local DisconnectUserProvider purge
        await expect(service.DisconnectAccount('slack', aliceUser)).resolves.toMatchObject({ Success: true });
        expect(disconnectCalls).toContainEqual({ userId: aliceUser.ID, provider: 'Slack' });

        await expect(service.DisconnectAccount('zoom', aliceUser)).resolves.toMatchObject({ Success: true });
        expect(revokeCalls.some((c) => c.url === 'https://zoom.us/oauth/revoke')).toBe(true);
    });

    it('serves authenticated providers/start/disconnect routes and renders popup postMessage HTML on callback', async () => {
        const { store } = buildMockStore();
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://oauth2.googleapis.com/token') {
                return new Response(
                    JSON.stringify({
                        access_token: 'google-access-token',
                        refresh_token: 'google-refresh-token',
                        token_type: 'Bearer',
                        expires_in: 3600,
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
                return new Response(
                    JSON.stringify({ id: 'goog-sub-999', email: 'alice@gmail.com', verified_email: true, name: 'Alice' }),
                    { status: 200 }
                );
            }
            return new Response('{}', { status: 404 });
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `http://127.0.0.1/oauth/connected-accounts/${slug}/callback`,
        });

        const routers = CreateUserConnectedAccountOAuthRouters({
            Service: service,
            AllowedFrontendOrigins: ['https://explorer.example.com'],
            RateLimits: {
                Callback: { enabled: false },
                Authenticated: { enabled: false },
            },
        });

        const app = express();
        app.use('/oauth/connected-accounts', routers.PublicRouter);
        app.use(
            '/oauth/connected-accounts',
            express.json(),
            (req: Request, _res: Response, next: NextFunction) => {
                if (req.headers['authorization'] === 'Bearer valid-jwt') {
                    (req as Request & { mjUser?: UserInfo }).mjUser = aliceUser;
                }
                next();
            },
            routers.AuthenticatedRouter
        );

        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const { port } = server.address() as AddressInfo;
            const base = `http://127.0.0.1:${port}/oauth/connected-accounts`;

            // Unauthenticated request rejected with 401
            const unauth = await fetch(`${base}/providers`);
            expect(unauth.status).toBe(401);

            // Authenticated providers listing
            const providersRes = await fetch(`${base}/providers`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(providersRes.status).toBe(200);
            const providersJson = (await providersRes.json()) as { providers: Array<{ slug: string; available: boolean }> };
            expect(providersJson.providers.some((p) => p.slug === 'google' && p.available)).toBe(true);

            // Start connect flow (B1 sets HttpOnly SameSite=Lax browser binding cookie scoped to callback path)
            const startRes = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'https://explorer.example.com' }),
            });
            expect(startRes.status).toBe(200);
            const cbCookie = extractCookiePair(startRes);
            expect(cbCookie).toMatch(/^mj_oauth_cb=.+/);
            const startJson = (await startRes.json()) as { authorizeUrl: string; provider: string };
            expect(startJson.provider).toBe('Google');
            const state = new URL(startJson.authorizeUrl).searchParams.get('state') ?? '';
            expect(state).toBeTruthy();

            // H-1 & B1: Browser callback verifies cookie binding + state WITHOUT exchanging tokens, then posts pending_completion + code + state
            const cbRes = await fetch(
                `${base}/google/callback?code=goog-code-1&state=${encodeURIComponent(state)}`,
                { headers: { Cookie: cbCookie } }
            );
            expect(cbRes.status).toBe(200);
            const html = await cbRes.text();
            expect(html).toContain('mj-connected-account-oauth-complete');
            expect(html).toContain('pending_completion');
            expect(html).toContain('https:\\u002f\\u002fexplorer.example.com');
            expect(mockFetch).not.toHaveBeenCalledWith('https://oauth2.googleapis.com/token', expect.anything());

            // H-1: Authenticated POST /complete performs code exchange + vault persistence bound to session user
            const completeRes = await fetch(`${base}/google/complete`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: 'goog-code-1', state }),
            });
            expect(completeRes.status).toBe(200);
            const completeJson = (await completeRes.json()) as { success: boolean; externalEmail?: string };
            expect(completeJson.success).toBe(true);
            expect(completeJson.externalEmail).toBe('alice@gmail.com');

            // Disconnect
            const discRes = await fetch(`${base}/google/disconnect`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(discRes.status).toBe(200);
            const discJson = (await discRes.json()) as { success: boolean; disconnectedCount: number };
            expect(discJson.success).toBe(true);
            expect(discJson.disconnectedCount).toBe(1);
        } finally {
            server.close();
        }
    });
});

describe('UserConnectedAccountOAuth Security Hardening (Red-Team Suite)', () => {
    const savedEnv: Record<string, string | undefined> = {};
    const envKeys = [
        'NODE_ENV',
        'MJAPI_PUBLIC_URL',
        'MJ_MULTI_INSTANCE',
        'MJ_OAUTH_STATE_HMAC_SECRET',
        'MJ_COMMS_HMAC_SECRET',
        'OAUTH_MICROSOFT365_CLIENT_ID',
        'OAUTH_MICROSOFT365_CLIENT_SECRET',
        'OAUTH_MICROSOFT365_TENANT_ID',
        'OAUTH_GOOGLE_CLIENT_ID',
        'OAUTH_GOOGLE_CLIENT_SECRET',
        'OAUTH_SLACK_CLIENT_ID',
        'OAUTH_SLACK_CLIENT_SECRET',
    ];

    beforeEach(() => {
        for (const key of envKeys) {
            savedEnv[key] = process.env[key];
        }
        process.env['OAUTH_MICROSOFT365_CLIENT_ID'] = 'm365-client-id';
        process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = 'm365-super-secret-value';
        process.env['OAUTH_MICROSOFT365_TENANT_ID'] = 'common';
        process.env['OAUTH_GOOGLE_CLIENT_ID'] = 'google-client-id';
        process.env['OAUTH_GOOGLE_CLIENT_SECRET'] = 'google-super-secret-value';
        process.env['OAUTH_SLACK_CLIENT_ID'] = 'slack-client-id';
        process.env['OAUTH_SLACK_CLIENT_SECRET'] = 'slack-super-secret-value';
    });

    afterEach(() => {
        for (const key of envKeys) {
            if (savedEnv[key] === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = savedEnv[key];
            }
        }
        vi.restoreAllMocks();
    });

    function mountRouters(
        service: UserConnectedAccountOAuthService,
        allowedFrontendOrigins: readonly string[],
        activeUser: UserInfo = aliceUser
    ): express.Express {
        const routers = CreateUserConnectedAccountOAuthRouters({
            Service: service,
            AllowedFrontendOrigins: allowedFrontendOrigins,
            RateLimits: {
                Callback: { enabled: false },
                Authenticated: { enabled: false },
            },
        });
        const app = express();
        app.use('/oauth/connected-accounts', routers.PublicRouter);
        app.use(
            '/oauth/connected-accounts',
            express.json(),
            (req: Request, _res: Response, next: NextFunction) => {
                if (req.headers['authorization'] === 'Bearer valid-jwt') {
                    (req as Request & { mjUser?: UserInfo }).mjUser = activeUser;
                } else if (req.headers['authorization'] === 'Bearer bob-jwt') {
                    (req as Request & { mjUser?: UserInfo }).mjUser = bobUser;
                }
                next();
            },
            routers.AuthenticatedRouter
        );
        return app;
    }

    async function withServer(
        app: express.Express,
        fn: (base: string) => Promise<void>
    ): Promise<void> {
        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const { port } = server.address() as AddressInfo;
            await fn(`http://127.0.0.1:${port}/oauth/connected-accounts`);
        } finally {
            server.close();
        }
    }

    it('never treats wildcard * as allowing arbitrary frontend origins on /start or postMessage', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const app = mountRouters(service, ['*', 'https://explorer.example.com']);
        await withServer(app, async (base) => {
            // Arbitrary attacker origin in body.origin, returnOrigin, redirectOrigin, or Origin header MUST be rejected with 400
            for (const payload of [
                { origin: 'https://evil.attacker.com' },
                { returnOrigin: 'https://evil.attacker.com' },
                { redirectOrigin: 'https://evil.attacker.com' },
                { origin: ['https://explorer.example.com'] },
            ]) {
                const badStart = await fetch(`${base}/google/start`, {
                    method: 'POST',
                    headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                expect(badStart.status).toBe(400);
                const errJson = (await badStart.json()) as { errorCode?: string };
                expect(errJson.errorCode).toBe('invalid_origin');
            }

            const badHeaderStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer valid-jwt',
                    'Content-Type': 'application/json',
                    Origin: 'https://evil.attacker.com',
                },
                body: JSON.stringify({}),
            });
            expect(badHeaderStart.status).toBe(400);

            // Callback HTML with null/missing TargetOrigin MUST NOT emit postMessage(..., '*')
            const badCb = await fetch(`${base}/google/callback?error=access_denied&error_description=denied`);
            const badHtml = await badCb.text();
            expect(badHtml).not.toMatch(/postMessage\([^)]*['"]\*['"]/);
            expect(badHtml).not.toContain('targetOrigin = "*"');
        });
    });

    it('sets strict CSP (nonce + frame-ancestors none), X-Frame-Options, Referrer-Policy, and Cache-Control headers and ignores untrusted ?error_description text (L-4)', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        const app = mountRouters(service, ['https://explorer.example.com']);

        await withServer(app, async (base) => {
            const xssDesc = '</script><script>alert(document.domain)</script>\u2028Please call evil-support.example\u2029<img src=x onerror=alert(2)>';
            const res = await fetch(
                `${base}/google/callback?error=${encodeURIComponent('<svg/onload=alert(1)>')}&error_description=${encodeURIComponent(xssDesc)}`
            );
            expect(res.status).toBe(400);
            expect(res.headers.get('x-frame-options')).toBe('DENY');
            expect(res.headers.get('referrer-policy')).toBe('no-referrer');
            expect(res.headers.get('cache-control')).toContain('no-store');
            expect(res.headers.get('x-content-type-options')).toBe('nosniff');

            const csp = res.headers.get('content-security-policy') ?? '';
            expect(csp).toContain("frame-ancestors 'none'");
            expect(csp).toContain("default-src 'none'");
            expect(csp).toContain("base-uri 'none'");
            expect(csp).toContain("form-action 'none'");
            expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9+/=_-]+'/);
            const nonceMatch = /script-src 'nonce-([^']+)'/.exec(csp);
            expect(nonceMatch).not.toBeNull();

            const html = await res.text();
            expect(html).toContain(`<script nonce="${nonceMatch![1]}">`);
            expect(html).not.toContain('<script>alert');
            expect(html).not.toContain('<img src=x onerror');
            expect(html).not.toContain('<svg/onload');
            expect(html).not.toContain('evil-support.example');
            expect(html).toContain('oauth_provider_error');
            expect(html).not.toContain('\u2028');
            expect(html).not.toContain('\u2029');
        });
    });

    it('rejects duplicate query params (HPP) on /callback fail-closed before calling VerifyCallbackState', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        const verifySpy = vi.spyOn(service, 'VerifyCallbackState');
        const app = mountRouters(service, ['https://explorer.example.com']);

        await withServer(app, async (base) => {
            const hppRes1 = await fetch(`${base}/google/callback?code=c1&code=c2&state=s1`);
            expect(hppRes1.status).toBe(400);
            expect(await hppRes1.text()).toContain('invalid_request');

            const hppRes2 = await fetch(`${base}/google/callback?error=a&error=b&code=c1&state=s1`);
            expect(hppRes2.status).toBe(400);
            expect(await hppRes2.text()).toContain('invalid_request');
            expect(verifySpy).not.toHaveBeenCalled();
        });
    });

    it('refuses scope-limited principals on /providers, /start, and /disconnect with 403', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        const anonGuest = {
            ID: '99999999-9999-9999-9999-999999999999',
            Name: 'Anonymous Guest',
            Email: 'anonymous@magic-link.local',
            IsMagicLinkAnonymous: true,
        } as unknown as UserInfo;

        const app = mountRouters(service, ['https://explorer.example.com'], anonGuest);
        await withServer(app, async (base) => {
            const r1 = await fetch(`${base}/providers`, { headers: { Authorization: 'Bearer valid-jwt' } });
            const r2 = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'https://explorer.example.com' }),
            });
            const r3 = await fetch(`${base}/google/disconnect`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(r1.status).toBe(403);
            expect(r2.status).toBe(403);
            expect(r3.status).toBe(403);
        });
    });

    it('fails closed in production when MJ_OAUTH_STATE_HMAC_SECRET is missing (never shares MJ_COMMS_HMAC_SECRET) and rejects weak secrets (<32 chars)', async () => {
        const { store } = buildMockStore();
        process.env['NODE_ENV'] = 'production';
        delete process.env['MJ_OAUTH_STATE_HMAC_SECRET'];
        process.env['MJ_COMMS_HMAC_SECRET'] = 'shared-comms-secret-must-never-be-reused-for-oauth-state';

        // SF5: Dedicated secret required; MJ_COMMS_HMAC_SECRET MUST NOT be reused and prod router creation MUST fail loudly
        expect(() =>
            CreateUserConnectedAccountOAuthRouters({
                AllowedFrontendOrigins: ['https://explorer.example.com'],
            })
        ).toThrow(/MJ_OAUTH_STATE_HMAC_SECRET/i);

        const prodServiceNoSecret = new UserConnectedAccountOAuthService({
            Store: store,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        await expect(prodServiceNoSecret.StartConnectFlow('google', aliceUser)).rejects.toThrow(/MJ_OAUTH_STATE_HMAC_SECRET/i);

        const weakSecretService = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: 'too-short-secret',
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        await expect(weakSecretService.StartConnectFlow('google', aliceUser)).rejects.toThrow(/at least 32 characters/i);
    });

    it('bounds pendingFlows per-user and globally without evicting innocent users', async () => {
        const { store } = buildMockStore();
        const bobUser = {
            ID: '22222222-2222-2222-2222-222222222222',
            Name: 'Bob Colleague',
            Email: 'bob@contoso.com',
        } as UserInfo;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const bobStart = await service.StartConnectFlow('google', bobUser);
        for (let i = 0; i < 25; i++) {
            await service.StartConnectFlow('google', aliceUser);
        }

        // Bob's legitimate state must still exist even after Alice opens many flows,
        // while Alice's own oldest pending flows were bounded.
        const internalFlows = (service as unknown as { pendingFlows: Map<string, { UserId: string }> }).pendingFlows;
        const aliceFlowCount = Array.from(internalFlows.values()).filter((e) => e.UserId === aliceUser.ID).length;
        expect(aliceFlowCount).toBeLessThanOrEqual(10);

        const verified = await service.VerifyCallbackState('google', bobStart.State, bobStart.BrowserBindingNonce);
        // Verify Bob's nonce was STILL preserved in pendingFlows after Alice flooded 25 flows!
        expect(verified.Ok).toBe(true);
        expect(verified.ErrorCode).not.toBe('state_replayed_or_unknown');
    });

    it('cryptographically binds pkceChallenge inside signed state and detects payload tampering', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const started = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'https://explorer.example.com',
        });
        const [encoded] = started.State.split('.');
        const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
            pkceChallenge?: string;
            origin?: string | null;
        };
        const expectedChallenge = new URL(started.AuthorizeUrl).searchParams.get('code_challenge');
        expect(decoded.pkceChallenge).toBe(expectedChallenge);
        expect(decoded.origin).toBe('https://explorer.example.com');
    });

    it('rejects malformed or path-traversal TenantId to prevent Entra URL SSRF', async () => {
        const { store } = buildMockStore();
        process.env['OAUTH_MICROSOFT365_TENANT_ID'] = '../attacker.evil/v2';

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        await expect(service.StartConnectFlow('microsoft365', aliceUser)).rejects.toThrow();
    });

    it('fails closed on Slack callback if auth.test fails or returns ok=false even when authed_user.id is present', async () => {
        const { store, persisted } = buildMockStore();
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://slack.com/api/oauth.v2.access') {
                return new Response(
                    JSON.stringify({
                        ok: true,
                        authed_user: {
                            id: 'U_UNVERIFIED_SPOOF',
                            access_token: 'xoxp-slack-user-token-secret',
                        },
                        team: { id: 'T123', name: 'Acme' },
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://slack.com/api/auth.test') {
                return new Response(JSON.stringify({ ok: false, error: 'invalid_auth' }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const started = await service.StartConnectFlow('slack', aliceUser);
        const res = await service.CompleteConnectFlow('slack', aliceUser, 'slack-code-1', started.State);
        expect(res.Success).toBe(false);
        expect(persisted).toHaveLength(0);
    });

    it('H-1: prevents account-linking CSRF — unauthenticated /callback never exchanges tokens, and another user cannot complete the flow on /complete', async () => {
        const { store, persisted } = buildMockStore();
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://oauth2.googleapis.com/token') {
                return new Response(
                    JSON.stringify({ access_token: 'victim-google-tok', token_type: 'Bearer', expires_in: 3600 }),
                    { status: 200 }
                );
            }
            if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
                return new Response(
                    JSON.stringify({ id: 'victim-goog-id', email: 'victim@contoso.com', verified_email: true }),
                    { status: 200 }
                );
            }
            return new Response('{}', { status: 404 });
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        const app = mountRouters(service, ['https://explorer.example.com']);

        await withServer(app, async (base) => {
            // Attacker Alice starts a connect flow
            const startRes = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'https://explorer.example.com' }),
            });
            const startJson = (await startRes.json()) as { authorizeUrl: string };
            const state = new URL(startJson.authorizeUrl).searchParams.get('state') ?? '';
            const cbCookie = extractCookiePair(startRes);

            // Victim visits attacker's authorize link -> provider redirects to GET /callback (even with cookie, never exchanges code)
            const cbRes = await fetch(`${base}/google/callback?code=victim-auth-code&state=${encodeURIComponent(state)}`, {
                headers: { Cookie: cbCookie },
            });
            expect(cbRes.status).toBe(200);
            expect(mockFetch).not.toHaveBeenCalled();
            expect(persisted).toHaveLength(0);

            // Unauthenticated /complete MUST fail 401
            const unauthComplete = await fetch(`${base}/google/complete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: 'victim-auth-code', state }),
            });
            expect(unauthComplete.status).toBe(401);

            // Victim Bob (different MJ session) calling /complete with Alice's state MUST fail 403 state_user_mismatch
            const bobComplete = await fetch(`${base}/google/complete`, {
                method: 'POST',
                headers: { Authorization: 'Bearer bob-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: 'victim-auth-code', state }),
            });
            expect(bobComplete.status).toBe(403);
            const bobErr = (await bobComplete.json()) as { errorCode?: string };
            expect(bobErr.errorCode).toBe('state_user_mismatch');
            expect(mockFetch).not.toHaveBeenCalled();
            expect(persisted).toHaveLength(0);

            // Callback started without validated Origin (null origin) MUST NEVER leak code/state into popup HTML
            const noOriginStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            });
            const noOriginCookie = extractCookiePair(noOriginStart);
            const noOriginUrl = ((await noOriginStart.json()) as { authorizeUrl: string }).authorizeUrl;
            const noOriginState = new URL(noOriginUrl).searchParams.get('state') ?? '';
            const noOriginCb = await fetch(`${base}/google/callback?code=victim-code-2&state=${encodeURIComponent(noOriginState)}`, {
                headers: { Cookie: noOriginCookie },
            });
            expect(noOriginCb.status).toBe(400);
            const noOriginHtml = await noOriginCb.text();
            expect(noOriginHtml).not.toContain('victim-code-2');
        });
    });

    it('L-5: rejects Google unverified_email (undefined/false -> null email) and rejects Slack bot-token fallback or missing authed_user.id', async () => {
        const { store, persisted } = buildMockStore();
        let mode: 'google-undefined' | 'google-false' | 'slack-bot-fallback' | 'slack-no-id' = 'google-undefined';
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://oauth2.googleapis.com/token') {
                return new Response(JSON.stringify({ access_token: 'g-tok', token_type: 'Bearer' }), { status: 200 });
            }
            if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
                return new Response(
                    JSON.stringify({
                        id: 'g-id-1',
                        email: 'unverified@example.com',
                        ...(mode === 'google-false' ? { verified_email: false } : {}),
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://slack.com/api/oauth.v2.access') {
                return new Response(
                    JSON.stringify(
                        mode === 'slack-bot-fallback'
                            ? {
                                  ok: true,
                                  access_token: 'xoxb-bot-token-MUST-NOT-USE',
                                  authed_user: { id: 'U123' },
                                  team: { id: 'T1', name: 'Acme' },
                              }
                            : {
                                  ok: true,
                                  authed_user: { access_token: 'xoxp-user-token' },
                                  team: { id: 'T1', name: 'Acme' },
                              }
                    ),
                    { status: 200 }
                );
            }
            if (url === 'https://slack.com/api/auth.test') {
                return new Response(
                    JSON.stringify({ ok: true, user_id: 'U123', user: 'alice', team_id: 'T1' }),
                    { status: 200 }
                );
            }
            return new Response('{}', { status: 404 });
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        mode = 'google-undefined';
        const gStart1 = await service.StartConnectFlow('google', aliceUser);
        const gRes1 = await service.CompleteConnectFlow('google', aliceUser, 'code-1', gStart1.State);
        expect(gRes1.Success).toBe(true);
        expect(persisted[0].Profile.ExternalEmail).toBeNull();

        mode = 'google-false';
        const gStart2 = await service.StartConnectFlow('google', aliceUser);
        const gRes2 = await service.CompleteConnectFlow('google', aliceUser, 'code-2', gStart2.State);
        expect(gRes2.Success).toBe(true);
        expect(persisted[1].Profile.ExternalEmail).toBeNull();

        mode = 'slack-bot-fallback';
        const sStart1 = await service.StartConnectFlow('slack', aliceUser);
        const sRes1 = await service.CompleteConnectFlow('slack', aliceUser, 'code-3', sStart1.State);
        expect(sRes1.Success).toBe(false);
        expect(persisted).toHaveLength(2);

        mode = 'slack-no-id';
        const sStart2 = await service.StartConnectFlow('slack', aliceUser);
        const sRes2 = await service.CompleteConnectFlow('slack', aliceUser, 'code-4', sStart2.State);
        expect(sRes2.Success).toBe(false);
        expect(persisted).toHaveLength(2);
    });

    it('properly </script>-escapes JSON inside callback script tags (safeSerializeForScript)', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        const app = mountRouters(service, ['https://explorer.example.com']);
        await withServer(app, async (base) => {
            const started = await service.StartConnectFlow('google', aliceUser, { Origin: 'https://explorer.example.com' });
            const pair = GenerateBrowserBindingNonce(TEST_HMAC_SECRET);
            expect(pair.Digest).not.toContain(pair.Nonce);
            expect(VerifyBrowserBindingNonce(pair.Nonce, pair.Digest, TEST_HMAC_SECRET)).toBe(true);
            expect(VerifyBrowserBindingNonce('wrong-nonce', pair.Digest, TEST_HMAC_SECRET)).toBe(false);
            expect(VerifyBrowserBindingNonce(pair.Nonce, `${pair.Digest}x`, TEST_HMAC_SECRET)).toBe(false);
            expect(VerifyBrowserBindingNonce(pair.Nonce, pair.Digest, `${TEST_HMAC_SECRET}-other`)).toBe(false);
            const cbRes = await fetch(
                `${base}/google/callback?code=${encodeURIComponent('</script><script>alert(1)</script>')}&state=${encodeURIComponent(started.State)}`,
                { headers: { Cookie: `mj_oauth_cb=${encodeURIComponent(started.BrowserBindingNonce)}` } }
            );
            expect(cbRes.status).toBe(200);
            const html = await cbRes.text();
            expect(html).toContain('\\u003c\\u002fscript\\u003e');
            expect(html).not.toContain('<script>alert(1)</script>');
        });
    });

    it('never leaks tokens, client secrets, or internal error strings to callback HTML, /start 500 JSON, or logs', async () => {
        const { store } = buildMockStore();
        const secretAccess = 'secret-access-token-value-xyz';
        const secretRefresh = 'secret-refresh-token-value-uvw';
        const mockFetch = vi.fn(async () => {
            return new Response(
                `invalid JSON gateway failure access_token=${secretAccess}&refresh_token=${secretRefresh}&client_secret=m365-super-secret-value`,
                { status: 502 }
            );
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const started = await service.StartConnectFlow('google', aliceUser, {
            Origin: 'https://explorer.example.com',
        });
        const cbResult = await service.CompleteConnectFlow('google', aliceUser, 'bad-code', started.State);
        expect(cbResult.Success).toBe(false);
        expect(cbResult.ErrorMessage).not.toContain(secretAccess);
        expect(cbResult.ErrorMessage).not.toContain(secretRefresh);
        expect(cbResult.ErrorMessage).not.toContain('m365-super-secret-value');
        expect(cbResult.ErrorMessage).not.toContain('Unexpected token');

        // Also ensure /start 500 does not echo internal DB errors back to client
        const failingService = new UserConnectedAccountOAuthService({
            Store: buildMockStore({
                IsProviderEnabledForOrg: vi.fn(async () => {
                    throw new Error('ECONNREFUSED 10.0.0.42:1433 SQL internal detail');
                }),
            }).store,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const app = mountRouters(failingService, ['https://explorer.example.com']);
        await withServer(app, async (base) => {
            const res = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'https://explorer.example.com' }),
            });
            expect(res.status).toBe(500);
            const body = (await res.json()) as { errorMessage: string };
            expect(body.errorMessage).not.toContain('10.0.0.42');
            expect(body.errorMessage).not.toContain('ECONNREFUSED');
        });
    });

    it('rejects blank userId in DefaultUserConnectedAccountOAuthStore.DisconnectUserProvider', async () => {
        const dbStore = new DefaultUserConnectedAccountOAuthStore();
        await expect(dbStore.DisconnectUserProvider('   ', 'Google')).rejects.toThrow(/user/i);
    });

    it('B1: binds OAuth callback to initiating browser via HttpOnly SameSite=Lax cookie hash and refuses missing/wrong cookies', async () => {
        const { store, persisted } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        const app = mountRouters(service, ['https://explorer.example.com']);

        await withServer(app, async (base) => {
            const startRes = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer valid-jwt',
                    'Content-Type': 'application/json',
                    'X-Forwarded-Proto': 'https',
                },
                body: JSON.stringify({ origin: 'https://explorer.example.com' }),
            });
            expect(startRes.status).toBe(200);
            const setCookies = getSetCookieHeaders(startRes);
            const cbSetCookie = setCookies.find((c) => c.startsWith('mj_oauth_cb='));
            expect(cbSetCookie).toBeTruthy();
            expect(cbSetCookie).toContain('HttpOnly');
            expect(cbSetCookie).toContain('SameSite=Lax');
            expect(cbSetCookie).toContain('Path=/oauth/connected-accounts/google/callback');
            expect(cbSetCookie).toContain('Secure');
            expect(cbSetCookie).toContain('Max-Age=600');

            const validCookiePair = extractCookiePair(startRes);
            const state = new URL(((await startRes.json()) as { authorizeUrl: string }).authorizeUrl).searchParams.get('state') ?? '';

            // 1. Missing browser cookie MUST fail closed with 400 cookie_binding_mismatch and MUST NOT leak code
            const missingCookieRes = await fetch(`${base}/google/callback?code=secret-auth-code&state=${encodeURIComponent(state)}`);
            expect(missingCookieRes.status).toBe(400);
            const missingHtml = await missingCookieRes.text();
            expect(missingHtml).toContain('cookie_binding_mismatch');
            expect(missingHtml).not.toContain('pending_completion');
            expect(missingHtml).not.toContain('secret-auth-code');
            expect(persisted).toHaveLength(0);

            // 2. Wrong browser cookie MUST fail closed with 400 cookie_binding_mismatch and expire the cookie
            const wrongCookieRes = await fetch(`${base}/google/callback?code=secret-auth-code&state=${encodeURIComponent(state)}`, {
                headers: { Cookie: 'mj_oauth_cb=attacker-forged-cookie-value' },
            });
            expect(wrongCookieRes.status).toBe(400);
            const wrongHtml = await wrongCookieRes.text();
            expect(wrongHtml).toContain('cookie_binding_mismatch');
            expect(wrongHtml).not.toContain('secret-auth-code');
            const cleared = getSetCookieHeaders(wrongCookieRes).find((c) => c.startsWith('mj_oauth_cb='));
            expect(cleared).toContain('Max-Age=0');

            // 3. Correct initiating browser cookie succeeds on callback
            const okRes = await fetch(`${base}/google/callback?code=secret-auth-code&state=${encodeURIComponent(state)}`, {
                headers: { Cookie: validCookiePair },
            });
            expect(okRes.status).toBe(200);
            const okHtml = await okRes.text();
            expect(okHtml).toContain('pending_completion');
        });
    });

    it('SF5: completes stateless cross-instance OAuth flow across two separate MJServer instances sharing MJ_OAUTH_STATE_HMAC_SECRET', async () => {
        const { store, persisted } = buildMockStore();
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://oauth2.googleapis.com/token') {
                return new Response(
                    JSON.stringify({ access_token: 'replica-access-tok', refresh_token: 'replica-ref-tok', expires_in: 3600 }),
                    { status: 200 }
                );
            }
            if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
                return new Response(
                    JSON.stringify({ id: 'goog-replica-1', email: 'alice@contoso.com', verified_email: true }),
                    { status: 200 }
                );
            }
            return new Response('{}', { status: 404 });
        }) as unknown as typeof fetch;

        // Replica A handles /start
        const replicaA = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        // Replica B (completely fresh instance, empty in-memory pendingFlows) handles /callback & /complete
        const replicaB = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const started = await replicaA.StartConnectFlow('google', aliceUser, { Origin: 'https://explorer.example.com' });
        const verifyOnB = await replicaB.VerifyCallbackState('google', started.State, started.BrowserBindingNonce);
        expect(verifyOnB.Ok).toBe(true);
        expect(verifyOnB.Origin).toBe('https://explorer.example.com');

        const completeOnB = await replicaB.CompleteConnectFlow('google', aliceUser, 'cross-replica-code', started.State);
        expect(completeOnB.Success).toBe(true);
        expect(persisted).toHaveLength(1);
        expect(persisted[0].AccessToken).toBe('replica-access-tok');
    });

    it('B3 (connect-time): enforces store ValidateConnectPolicy at start and complete (refuses personal domain, revokes token, never persists)', async () => {
        const revokeCalls: string[] = [];
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://oauth2.googleapis.com/token') {
                return new Response(
                    JSON.stringify({ access_token: 'personal-gmail-tok', refresh_token: 'personal-gmail-ref', expires_in: 3600 }),
                    { status: 200 }
                );
            }
            if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
                return new Response(
                    JSON.stringify({ id: 'goog-personal-1', email: 'alice.personal@gmail.com', verified_email: true }),
                    { status: 200 }
                );
            }
            if (url === 'https://oauth2.googleapis.com/revoke') {
                revokeCalls.push(url);
                return new Response(JSON.stringify({ ok: true }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        }) as unknown as typeof fetch;

        const { store, persisted } = buildMockStore({
            ValidateConnectPolicy: vi.fn(async ({ ExternalEmail, Phase }) => {
                if (Phase === 'complete' && (!ExternalEmail || !ExternalEmail.endsWith('@contoso.com'))) {
                    return {
                        Allowed: false,
                        ErrorCode: 'domain_not_allowed' as const,
                        ErrorMessage: 'Connected account email domain is not allowed by organization policy.',
                    };
                }
                return { Allowed: true };
            }),
        });

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const started = await service.StartConnectFlow('google', aliceUser, { Origin: 'https://explorer.example.com' });
        const completed = await service.CompleteConnectFlow('google', aliceUser, 'auth-code-personal', started.State);
        expect(completed.Success).toBe(false);
        expect(completed.StatusCode).toBe(403);
        expect(completed.ErrorCode).toBe('domain_not_allowed');
        expect(persisted).toHaveLength(0);
        // Best-effort revocation of rejected token
        expect(revokeCalls).toContain('https://oauth2.googleapis.com/revoke');
    });

    it('M-1 (start-redirect): sets HttpOnly SameSite=Lax browser binding cookie on first-party top-level navigation and blocks ticket replay/tamper', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });
        const app = mountRouters(service, ['https://explorer.example.com']);

        await withServer(app, async (base) => {
            const startRes = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'https://explorer.example.com' }),
            });
            expect(startRes.status).toBe(200);
            const startJson = (await startRes.json()) as { authorizeUrl: string; launchUrl?: string };
            expect(startJson.launchUrl).toBeTruthy();
            const parsedLaunch = new URL(startJson.launchUrl!);
            const localRedirectUrl = `${base}/google/start-redirect${parsedLaunch.search}`;

            // Top-level popup GET sets mj_oauth_cb cookie + 302s to Google authorizeUrl
            const redirectRes = await fetch(localRedirectUrl, {
                redirect: 'manual',
                headers: { 'X-Forwarded-Proto': 'https' },
            });
            expect(redirectRes.status).toBe(302);
            expect(redirectRes.headers.get('location')).toBe(startJson.authorizeUrl);
            const setCookies = getSetCookieHeaders(redirectRes);
            const cbCookieHeader = setCookies.find((c) => c.startsWith('mj_oauth_cb='));
            expect(cbCookieHeader).toContain('HttpOnly');
            expect(cbCookieHeader).toContain('SameSite=Lax');
            expect(cbCookieHeader).toContain('Secure');
            expect(cbCookieHeader).toContain('Path=/oauth/connected-accounts/google/callback');

            // Replaying same single-use ticket MUST fail 400
            const replayRedirect = await fetch(localRedirectUrl, { redirect: 'manual' });
            expect(replayRedirect.status).toBe(400);

            // Tampered ticket MUST fail 400
            const badRedirect = await fetch(`${base}/google/start-redirect?ticket=tampered.value`, { redirect: 'manual' });
            expect(badRedirect.status).toBe(400);
        });
    });

    it('M-2 & L-8: Entra ignores spoofable me.mail over userPrincipalName, rejects #EXT# guests, extracts id_token tid, and Zoom requires verified flag', async () => {
        const { store, persisted } = buildMockStore();
        let mode: 'entra-mail-spoof' | 'entra-ext-guest' | 'zoom-unverified' = 'entra-mail-spoof';
        const idTokenPayload = Buffer.from(
            JSON.stringify({
                aud: 'm365-client-id',
                iss: 'https://login.microsoftonline.com/real-corp-tid-999/v2.0',
                tid: 'real-corp-tid-999',
                upn: 'hacker@rogue.onmicrosoft.com',
            }),
            'utf8'
        ).toString('base64url');
        const fakeEntraIdToken = `eyJhbGciOiJSUzI1NiJ9.${idTokenPayload}.sig`;

        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.includes('/oauth2/v2.0/token')) {
                return new Response(
                    JSON.stringify({ access_token: 'ms-tok-1', id_token: fakeEntraIdToken, expires_in: 3600 }),
                    { status: 200 }
                );
            }
            if (url === 'https://graph.microsoft.com/v1.0/me') {
                return new Response(
                    JSON.stringify(
                        mode === 'entra-mail-spoof'
                            ? {
                                  id: 'oid-1',
                                  mail: 'ceo@contoso.com',
                                  userPrincipalName: 'hacker@rogue.onmicrosoft.com',
                              }
                            : {
                                  id: 'oid-ext',
                                  mail: 'guest@contoso.com',
                                  userPrincipalName: 'guest_gmail.com#EXT#@rogue.onmicrosoft.com',
                              }
                    ),
                    { status: 200 }
                );
            }
            if (url === 'https://zoom.us/oauth/token') {
                return new Response(JSON.stringify({ access_token: 'z-tok-1', expires_in: 3600 }), { status: 200 });
            }
            if (url === 'https://api.zoom.us/v2/users/me') {
                return new Response(
                    JSON.stringify({ id: 'zoom-1', email: 'spoof@contoso.com', verified: 0, account_id: 'z-acct-1' }),
                    { status: 200 }
                );
            }
            return new Response('{}', { status: 404 });
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        mode = 'entra-mail-spoof';
        const s1 = await service.StartConnectFlow('microsoft365', aliceUser, { Origin: 'https://explorer.example.com' });
        const c1 = await service.CompleteConnectFlow('microsoft365', aliceUser, 'code-m1', s1.State);
        expect(c1.Success).toBe(true);
        // Verified UPN wins over tenant-admin-editable me.mail, and real tid from id_token is stored
        expect(persisted[0].Profile.ExternalEmail).toBe('hacker@rogue.onmicrosoft.com');
        expect(persisted[0].Profile.TenantId).toBe('real-corp-tid-999');

        mode = 'entra-ext-guest';
        const s2 = await service.StartConnectFlow('microsoft365', aliceUser, { Origin: 'https://explorer.example.com' });
        const c2 = await service.CompleteConnectFlow('microsoft365', aliceUser, 'code-m2', s2.State);
        expect(c2.Success).toBe(true);
        expect(persisted[1].Profile.ExternalEmail).toBeNull();

        mode = 'zoom-unverified';
        process.env['OAUTH_ZOOM_CLIENT_ID'] = 'zoom-client-id';
        process.env['OAUTH_ZOOM_CLIENT_SECRET'] = 'zoom-client-secret';
        try {
            const s3 = await service.StartConnectFlow('zoom', aliceUser, { Origin: 'https://explorer.example.com' });
            const c3 = await service.CompleteConnectFlow('zoom', aliceUser, 'code-z1', s3.State);
            expect(c3.Success).toBe(true);
            expect(persisted[2].Profile.ExternalEmail).toBeNull();
        } finally {
            delete process.env['OAUTH_ZOOM_CLIENT_ID'];
            delete process.env['OAUTH_ZOOM_CLIENT_SECRET'];
        }
    });

    it('CodeQL #1010, SF-3, & SF-4: reconstructs compile-time provider authorize URLs per slug, enforces non-localhost OAuth secret, and enforces multi-instance Redis guard', () => {
        // 1. Per-provider authorize URL reconstruction refuses cross-provider hosts, userinfo, non-443 ports, and wrong paths
        expect(
            BuildSanitizedProviderAuthorizeRedirectUrl(
                'google',
                'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&state=xyz'
            )
        ).toBe('https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&state=xyz');
        expect(
            BuildSanitizedProviderAuthorizeRedirectUrl('google', 'https://zoom.us/oauth/authorize?client_id=abc')
        ).toBeNull();
        expect(
            BuildSanitizedProviderAuthorizeRedirectUrl(
                'google',
                'https://user:pass@accounts.google.com/o/oauth2/v2/auth'
            )
        ).toBeNull();
        expect(
            BuildSanitizedProviderAuthorizeRedirectUrl('slack', 'https://slack.com/evil/path?foo=bar')
        ).toBeNull();
        expect(
            BuildSanitizedProviderAuthorizeRedirectUrl(
                'microsoft365',
                'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=abc&state=xyz'
            )
        ).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=abc&state=xyz');
        expect(
            BuildSanitizedProviderAuthorizeRedirectUrl('microsoft365', 'https://login.microsoftonline.com/evil/redirect')
        ).toBeNull();

        // 2. SF-4: Non-loopback MJAPI_PUBLIC_URL MUST require MJ_OAUTH_STATE_HMAC_SECRET even when NODE_ENV is not production
        process.env['NODE_ENV'] = 'development';
        delete process.env['MJ_OAUTH_STATE_HMAC_SECRET'];
        process.env['MJAPI_PUBLIC_URL'] = 'https://api.customer.example.com';
        expect(() => AssertOAuthStateSecretConfigured()).toThrow(/MJ_OAUTH_STATE_HMAC_SECRET/i);
        expect(() =>
            CreateUserConnectedAccountOAuthRouters({
                AllowedFrontendOrigins: ['https://explorer.example.com'],
            })
        ).toThrow(/MJ_OAUTH_STATE_HMAC_SECRET/i);

        // Localhost MJAPI_PUBLIC_URL without NODE_ENV=production remains allowed for local single-instance dev
        process.env['MJAPI_PUBLIC_URL'] = 'http://localhost:4000';
        expect(() => AssertOAuthStateSecretConfigured()).not.toThrow();

        // 3. SF-3: Multi-instance mode without shared Redis fails loudly; single-instance warns and returns SingleInstanceOnly=true
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        delete process.env['MJ_MULTI_INSTANCE'];
        expect(ValidateConnectedAccountClusterConfiguration(false)).toEqual({ SingleInstanceOnly: true });
        expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/REDIS_URL/i));

        process.env['MJ_MULTI_INSTANCE'] = 'true';
        expect(() => ValidateConnectedAccountClusterConfiguration(false)).toThrow(/REDIS_URL/i);
        expect(ValidateConnectedAccountClusterConfiguration(true)).toEqual({ SingleInstanceOnly: false });
    });

    it('rejects truncated 4-byte AES-256-GCM auth tags across browser binding, PKCE box, and launch ticket', () => {
        const truncateGcmTag = (box: string): string => {
            const parts = box.split('.');
            const truncatedTag = Buffer.from(parts[1], 'base64url').subarray(0, 4).toString('base64url');
            return `${parts[0]}.${truncatedTag}.${parts[2]}`;
        };
        const deriveInfoKey = (info: string): Buffer =>
            Buffer.from(crypto.hkdfSync('sha256', TEST_HMAC_SECRET, Buffer.alloc(0), info, 32));

        // 1. Browser-binding sealed nonce box
        const cbPair = GenerateBrowserBindingNonce(TEST_HMAC_SECRET);
        expect(VerifyBrowserBindingNonce(cbPair.Nonce, truncateGcmTag(cbPair.Digest), TEST_HMAC_SECRET)).toBe(false);

        // 2. PKCE verifier box inside signed state (even when re-signed with valid outer HMAC)
        const pkce = GeneratePkcePair();
        const nowMs = Date.now();
        const state = SealSignedOAuthState({
            HmacSecretOverride: TEST_HMAC_SECRET,
            UserId: aliceUser.ID,
            Provider: 'Google',
            Slug: 'google',
            Nonce: 'nonce-gcm-1',
            ExpiresAtMs: nowMs + 60_000,
            Origin: 'https://explorer.example.com',
            PkceValue: pkce.CodeVerifier,
            PkceChallenge: pkce.CodeChallenge,
            BrowserBindingHash: cbPair.Digest,
        });
        const [encodedState] = state.split('.');
        const parsedState = JSON.parse(Buffer.from(encodedState, 'base64url').toString('utf8')) as {
            pkceBox: string;
        };
        parsedState.pkceBox = truncateGcmTag(parsedState.pkceBox);
        const reencodedState = Buffer.from(JSON.stringify(parsedState), 'utf8').toString('base64url');
        const resignedStateMac = crypto
            .createHmac('sha256', deriveInfoKey('mj-connected-account-state-v1'))
            .update(reencodedState, 'utf8')
            .digest('base64url');
        const openedState = OpenAndVerifySignedOAuthState({
            HmacSecretOverride: TEST_HMAC_SECRET,
            RawState: `${reencodedState}.${resignedStateMac}`,
            ExpectedProvider: 'Google',
            ExpectedSlug: 'google',
            NowMs: nowMs,
        });
        expect(openedState.Ok).toBe(false);
        expect(openedState.ErrorCode).toBe('invalid_state_signature');

        // 3. Launch ticket cbBox (even when re-signed with valid outer HMAC)
        const ticket = SealSignedLaunchTicket({
            HmacSecretOverride: TEST_HMAC_SECRET,
            UserId: aliceUser.ID,
            Slug: 'google',
            Nonce: 'launch-gcm-1',
            ExpiresAtMs: nowMs + 60_000,
            AuthorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc',
            BrowserBindingValue: cbPair.Nonce,
        });
        const [encodedTicket] = ticket.split('.');
        const parsedTicket = JSON.parse(Buffer.from(encodedTicket, 'base64url').toString('utf8')) as {
            cbBox: string;
        };
        parsedTicket.cbBox = truncateGcmTag(parsedTicket.cbBox);
        const reencodedTicket = Buffer.from(JSON.stringify(parsedTicket), 'utf8').toString('utf8');
        const reencodedTicketB64 = Buffer.from(reencodedTicket, 'utf8').toString('base64url');
        const resignedTicketMac = crypto
            .createHmac('sha256', deriveInfoKey('mj-connected-account-launch-sig-v1'))
            .update(reencodedTicketB64, 'utf8')
            .digest('base64url');
        const openedTicket = OpenAndVerifySignedLaunchTicket({
            HmacSecretOverride: TEST_HMAC_SECRET,
            RawTicket: `${reencodedTicketB64}.${resignedTicketMac}`,
            ExpectedSlug: 'google',
            NowMs: nowMs,
        });
        expect(openedTicket.Ok).toBe(false);
    });
});
