import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import {
    GeneratePkcePair,
    NormalizeConnectedAccountProvider,
    UserConnectedAccountOAuthService,
    type ConnectedAccountProviderName,
    type IUserConnectedAccountOAuthStore,
    type PersistedConnectedAccountTokenInput,
} from '../UserConnectedAccountOAuthService.js';
import { CreateUserConnectedAccountOAuthRouters } from '../UserConnectedAccountOAuthRoutes.js';

const TEST_HMAC_SECRET = 'unit-test-hmac-secret-at-least-32-chars-long';

const aliceUser = {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Alice Executive',
    Email: 'alice@contoso.com',
} as UserInfo;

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

        const callbackResult = await service.HandleCallback('microsoft365', 'auth-code-xyz', started.State);
        expect(callbackResult.Success).toBe(true);
        expect(callbackResult.ConnectedAccountId).toBe('acct-persisted-001');
        expect(callbackResult.ExternalEmail).toBe('alice@contoso.com');
        expect(callbackResult.TargetOrigin).toBe('https://explorer.example.com');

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
        const replayResult = await service.HandleCallback('microsoft365', 'auth-code-xyz', started.State);
        expect(replayResult.Success).toBe(false);
        expect(replayResult.ErrorCode).toBe('state_replayed_or_unknown');
    });

    it('rejects tampered, provider-mismatched, and expired OAuth states fail-closed', async () => {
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

        const tamperedRes = await service.HandleCallback('microsoft365', 'code-1', tamperedSig);
        expect(tamperedRes.Success).toBe(false);
        expect(tamperedRes.ErrorCode).toBe('invalid_state_signature');

        const wrongProviderRes = await service.HandleCallback('google', 'code-1', started.State);
        expect(wrongProviderRes.Success).toBe(false);
        expect(wrongProviderRes.ErrorCode).toBe('provider_mismatch');

        // Advance past the 10-minute TTL
        clockMs += 11 * 60 * 1000;
        const expiredRes = await service.HandleCallback('microsoft365', 'code-1', started.State);
        expect(expiredRes.Success).toBe(false);
        expect(expiredRes.ErrorCode).toBe('state_expired');
    });

    it('disconnects strictly scoped to the authenticated user and purges tokens', async () => {
        const { store, disconnectCalls } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (slug) => `https://api.example.com/oauth/connected-accounts/${slug}/callback`,
        });

        const res = await service.DisconnectAccount('google', aliceUser);
        expect(res.Success).toBe(true);
        expect(res.Provider).toBe('Google');
        expect(res.DisconnectedCount).toBe(1);
        expect(res.PurgedTokenCount).toBe(1);
        expect(disconnectCalls).toEqual([{ userId: aliceUser.ID, provider: 'Google' }]);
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
                    JSON.stringify({ id: 'goog-sub-999', email: 'alice@gmail.com', name: 'Alice' }),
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

            // Start connect flow
            const startRes = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'https://explorer.example.com' }),
            });
            expect(startRes.status).toBe(200);
            const startJson = (await startRes.json()) as { authorizeUrl: string; provider: string };
            expect(startJson.provider).toBe('Google');
            const state = new URL(startJson.authorizeUrl).searchParams.get('state') ?? '';
            expect(state).toBeTruthy();

            // Browser callback returns popup completion HTML posting message to validated origin
            const cbRes = await fetch(
                `${base}/google/callback?code=goog-code-1&state=${encodeURIComponent(state)}`
            );
            expect(cbRes.status).toBe(200);
            const html = await cbRes.text();
            expect(html).toContain('mj-connected-account-oauth-complete');
            expect(html).toContain('https://explorer.example.com');
            expect(html).toContain('alice@gmail.com');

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
