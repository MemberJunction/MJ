import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import {
    UserConnectedAccountOAuthService,
} from '../UserConnectedAccountOAuthService.js';
import {
    NormalizeTypeLookupKey,
    type ConnectedAccountTypeDescriptor,
    type IUserConnectedAccountOAuthStore,
    type PersistedConnectedAccountTokenInput,
} from '../UserConnectedAccountOAuthStore.js';
import {
    ConnectedAccountOAuthError,
    GeneratePkcePair,
} from '../UserConnectedAccountOAuthHelpers.js';
import {
    CreateOAuthCredentialedCorsMiddleware,
    CreateUserConnectedAccountOAuthRouters,
} from '../UserConnectedAccountOAuthRoutes.js';

const TEST_HMAC_SECRET = 'unit-test-hmac-secret-at-least-32-chars-long';

const aliceUser = {
    ID: '11111111-1111-1111-1111-111111111111',
    Name: 'Alice Executive',
    Email: 'alice@contoso.com',
} as UserInfo;

const M365_TYPE: ConnectedAccountTypeDescriptor = {
    ID: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
    Name: 'Microsoft 365',
    Code: 'microsoft365',
    Category: 'Productivity',
    Description: 'Microsoft 365 email, calendar, Teams',
    IconClass: 'fa-brands fa-microsoft',
    LogoURL: null,
    AuthFlow: 'OAuth2 PKCE',
    OAuthConfig: {
        authorizeUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize',
        tokenUrl: 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token',
        userInfoUrl: 'https://graph.microsoft.com/v1.0/me',
        defaultScopes: 'openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite',
        envPrefix: 'OAUTH_MICROSOFT365',
        defaultTenantId: 'common',
        extraAuthorizeParams: { response_mode: 'query', prompt: 'select_account' },
        profileMapping: {
            externalAccountId: ['id'],
            externalEmail: ['mail', 'userPrincipalName'],
            displayName: ['displayName'],
        },
        availableScopes: [
            { scope: 'Mail.ReadWrite', label: 'Mail' },
            { scope: 'Calendars.ReadWrite', label: 'Calendar' },
        ],
    },
    FieldSchema: null,
    OrgAppCredentialID: null,
    DriverClass: null,
    IsEnabledForOrg: true,
    AllowMultiplePerUser: false,
    Status: 'Active',
};

const GOOGLE_TYPE: ConnectedAccountTypeDescriptor = {
    ID: '152F51CD-B915-4F9A-8294-38B677A2BCBD',
    Name: 'Google',
    Code: 'google',
    Category: 'Productivity',
    Description: 'Gmail and Google Calendar',
    IconClass: 'fa-brands fa-google',
    LogoURL: null,
    AuthFlow: 'OAuth2 PKCE',
    OAuthConfig: {
        authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        userInfoUrl: 'https://www.googleapis.com/oauth2/v2/userinfo',
        defaultScopes: 'openid email profile https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/calendar.events',
        envPrefix: 'OAUTH_GOOGLE',
        extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' },
        profileMapping: {
            externalAccountId: ['id', 'sub'],
            externalEmail: ['email'],
            displayName: ['name'],
        },
    },
    FieldSchema: null,
    OrgAppCredentialID: null,
    DriverClass: null,
    IsEnabledForOrg: true,
    AllowMultiplePerUser: true,
    Status: 'Active',
};

const SLACK_TYPE: ConnectedAccountTypeDescriptor = {
    ID: '5BD74A9F-AE6B-4B41-91C6-CEB34763F983',
    Name: 'Slack',
    Code: 'slack',
    Category: 'Communication',
    Description: 'Slack channels and DMs',
    IconClass: 'fa-brands fa-slack',
    LogoURL: null,
    AuthFlow: 'OAuth2',
    OAuthConfig: {
        authorizeUrl: 'https://slack.com/oauth/v2/authorize',
        tokenUrl: 'https://slack.com/api/oauth.v2.access',
        userInfoUrl: 'https://slack.com/api/auth.test',
        defaultScopes: 'channels:read,channels:history',
        scopeParam: 'user_scope',
        tokenResponseRoot: 'authed_user',
        envPrefix: 'OAUTH_SLACK',
        profileMapping: {
            externalAccountId: ['authed_user.id', 'user_id'],
            displayName: ['user'],
            tenantId: ['team.id', 'team_id'],
        },
    },
    FieldSchema: null,
    OrgAppCredentialID: null,
    DriverClass: null,
    IsEnabledForOrg: true,
    AllowMultiplePerUser: true,
    Status: 'Active',
};

const GITHUB_PAT_TYPE: ConnectedAccountTypeDescriptor = {
    ID: '9A2F1123-1111-4111-9111-111111111111',
    Name: 'GitHub',
    Code: 'github',
    Category: 'Developer Tools',
    Description: 'GitHub Personal Access Token',
    IconClass: 'fa-brands fa-github',
    LogoURL: null,
    AuthFlow: 'Personal Access Token',
    OAuthConfig: null,
    FieldSchema: {
        tokenType: 'Bearer',
        secretFields: ['access_token'],
        fields: [
            { name: 'username', label: 'GitHub Username', type: 'text', required: true, isExternalAccountId: true, isDisplayName: true },
            { name: 'email', label: 'Email', type: 'email', required: false, isExternalEmail: true },
            { name: 'access_token', label: 'Personal Access Token', type: 'password', required: true },
        ],
        availableScopes: [
            { scope: 'repo:read', label: 'Read Repositories' },
            { scope: 'issues:write', label: 'Manage Issues' },
        ],
    },
    OrgAppCredentialID: null,
    DriverClass: null,
    IsEnabledForOrg: true,
    AllowMultiplePerUser: true,
    Status: 'Active',
};

const DEFAULT_TYPES: ConnectedAccountTypeDescriptor[] = [M365_TYPE, GOOGLE_TYPE, SLACK_TYPE, GITHUB_PAT_TYPE];

function buildMockStore(
    types: ConnectedAccountTypeDescriptor[] = DEFAULT_TYPES,
    overrides?: Partial<IUserConnectedAccountOAuthStore>
): {
    store: IUserConnectedAccountOAuthStore;
    persisted: PersistedConnectedAccountTokenInput[];
    disconnectCalls: Array<{ userId: string; options: { TypeId?: string | null; AccountId?: string | null } }>;
} {
    const persisted: PersistedConnectedAccountTokenInput[] = [];
    const disconnectCalls: Array<{
        userId: string;
        options: { TypeId?: string | null; AccountId?: string | null };
    }> = [];
    const store: IUserConnectedAccountOAuthStore = {
        ListAccountTypes: vi.fn(async () => types),
        ResolveAccountType: vi.fn(async (raw: string) => {
            const norm = NormalizeTypeLookupKey(raw);
            return (
                types.find(
                    (t) =>
                        t.ID.toLowerCase() === raw.toLowerCase() ||
                        t.Code.toLowerCase() === raw.toLowerCase() ||
                        t.Name.toLowerCase() === raw.toLowerCase() ||
                        NormalizeTypeLookupKey(t.Code) === norm ||
                        NormalizeTypeLookupKey(t.Name) === norm
                ) ?? null
            );
        }),
        ResolveCredentialAppConfig: vi.fn(async () => null),
        UpsertConnectedAccountAndToken: vi.fn(async (input) => {
            persisted.push(input);
            return { ConnectedAccountId: `acct-persisted-00${persisted.length}` };
        }),
        DisconnectUserAccount: vi.fn(async (userId, options) => {
            disconnectCalls.push({ userId, options });
            return { DisconnectedCount: 1, PurgedTokenCount: 1 };
        }),
        ...overrides,
    };
    return { store, persisted, disconnectCalls };
}

describe('UserConnectedAccountOAuthService (metadata-driven)', () => {
    const savedEnv: Record<string, string | undefined> = {};
    const envKeys = [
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
        process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'] = 'm365-client-secret';
        process.env['OAUTH_MICROSOFT365_TENANT_ID'] = 'common';
        process.env['OAUTH_GOOGLE_CLIENT_ID'] = 'google-client-id';
        process.env['OAUTH_GOOGLE_CLIENT_SECRET'] = 'google-client-secret';
        process.env['OAUTH_SLACK_CLIENT_ID'] = 'slack-client-id';
        process.env['OAUTH_SLACK_CLIENT_SECRET'] = 'slack-client-secret';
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

    it('normalizes legacy and canonical type lookup keys', () => {
        expect(NormalizeTypeLookupKey('Microsoft 365')).toBe('microsoft365');
        expect(NormalizeTypeLookupKey('msgraph')).toBe('microsoft365');
        expect(NormalizeTypeLookupKey('gmail')).toBe('google');
        expect(NormalizeTypeLookupKey('github')).toBe('github');
    });

    it('builds safe-by-default OAuth2 PKCE authorize URLs and clamps requested scopes to configured set', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (code) => `https://api.example.com/oauth/connected-accounts/${code}/callback`,
        });

        const msStart = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'https://app.example.com',
            Scopes: 'Mail.ReadWrite Mail.Send Evil.Admin.All',
        });
        const msUrl = new URL(msStart.AuthorizeUrl);
        expect(msUrl.origin).toBe('https://login.microsoftonline.com');
        expect(msUrl.searchParams.get('code_challenge_method')).toBe('S256');
        expect(msUrl.searchParams.get('code_challenge')).toBeTruthy();
        expect(msUrl.searchParams.get('scope')).toBe('Mail.ReadWrite');
        expect(msUrl.searchParams.get('scope')).not.toContain('Mail.Send');
        expect(msUrl.searchParams.get('scope')).not.toContain('Evil.Admin.All');

        const googleStart = await service.StartConnectFlow('google', aliceUser);
        const googleUrl = new URL(googleStart.AuthorizeUrl);
        expect(googleUrl.origin).toBe('https://accounts.google.com');
        expect(googleUrl.searchParams.get('code_challenge_method')).toBe('S256');
        expect(googleUrl.searchParams.get('scope')).toContain('gmail.compose');
        expect(googleUrl.searchParams.get('scope')).not.toContain('gmail.send');
    });

    it('uses OrgAppCredentialID values via store before falling back to env vars', async () => {
        const { store } = buildMockStore(
            [{ ...M365_TYPE, OrgAppCredentialID: 'cred-uuid-123' }],
            {
                ResolveCredentialAppConfig: vi.fn(async () => ({
                    ClientId: 'cred-store-client-id',
                    ClientSecret: 'cred-store-secret',
                    TenantId: 'contoso-tenant',
                })),
            }
        );
        delete process.env['OAUTH_MICROSOFT365_CLIENT_ID'];
        delete process.env['OAUTH_MICROSOFT365_CLIENT_SECRET'];

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (code) => `https://api.example.com/oauth/connected-accounts/${code}/callback`,
        });

        const started = await service.StartConnectFlow('microsoft365', aliceUser);
        const url = new URL(started.AuthorizeUrl);
        expect(url.pathname).toContain('/contoso-tenant/');
        expect(url.searchParams.get('client_id')).toBe('cred-store-client-id');
    });

    it('fails closed when type is disabled for org or missing OAuth client credentials', async () => {
        const disabledM365 = { ...M365_TYPE, IsEnabledForOrg: false };
        const { store } = buildMockStore([disabledM365, GOOGLE_TYPE, GITHUB_PAT_TYPE]);
        delete process.env['OAUTH_GOOGLE_CLIENT_SECRET'];

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (code) => `https://api.example.com/oauth/connected-accounts/${code}/callback`,
        });

        await expect(service.StartConnectFlow('microsoft365', aliceUser)).rejects.toThrow(/not enabled/i);
        await expect(service.StartConnectFlow('google', aliceUser)).rejects.toThrow(/missing OAuth client credentials/i);
        await expect(service.StartConnectFlow('github', aliceUser)).rejects.toThrow(/does not use OAuth/i);

        const availability = await service.ListProviderAvailability();
        const m365 = availability.find((p) => p.Code === 'microsoft365');
        const google = availability.find((p) => p.Code === 'google');
        const github = availability.find((p) => p.Code === 'github');
        expect(m365?.EnabledForOrg).toBe(false);
        expect(m365?.Available).toBe(false);
        expect(google?.EnabledForOrg).toBe(true);
        expect(google?.Configured).toBe(false);
        expect(google?.Available).toBe(false);
        expect(github?.AuthFlow).toBe('Personal Access Token');
        expect(github?.Configured).toBe(true);
        expect(github?.Available).toBe(true);
    });

    it('exchanges code + PKCE verifier, fetches verified profile, persists with TypeId + Label, and rejects replay', async () => {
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
            ResolveRedirectUri: (code) => `https://api.example.com/oauth/connected-accounts/${code}/callback`,
            NowFn: () => nowMs,
        });

        const started = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'https://explorer.example.com',
            Label: 'Work M365',
        });

        // H3: missing or mismatched browser session nonce MUST be refused fail-closed (login CSRF protection)
        const wrongSession = await service.HandleCallback(
            'microsoft365',
            'auth-code-xyz',
            started.State,
            'wrong-browser-nonce'
        );
        expect(wrongSession.Success).toBe(false);
        expect(wrongSession.ErrorCode).toBe('session_binding_mismatch');

        const callbackResult = await service.HandleCallback(
            'microsoft365',
            'auth-code-xyz',
            started.State,
            started.BrowserSessionNonce
        );
        expect(callbackResult.Success).toBe(true);
        expect(callbackResult.TypeId).toBe(M365_TYPE.ID);
        expect(callbackResult.ConnectedAccountId).toBe('acct-persisted-001');
        expect(callbackResult.ExternalEmail).toBe('alice@contoso.com');
        expect(callbackResult.TargetOrigin).toBe('https://explorer.example.com');

        const tokenCall = fetchCalls.find((c) => c.url.includes('/oauth2/v2.0/token'));
        const formParams = new URLSearchParams(tokenCall?.body);
        const sentVerifier = formParams.get('code_verifier') ?? '';
        const authChallenge = new URL(started.AuthorizeUrl).searchParams.get('code_challenge');
        expect(crypto.createHash('sha256').update(sentVerifier).digest('base64url')).toBe(authChallenge);

        expect(persisted).toHaveLength(1);
        expect(persisted[0].UserId).toBe(aliceUser.ID);
        expect(persisted[0].TypeId).toBe(M365_TYPE.ID);
        expect(persisted[0].Label).toBe('Work M365');
        expect(persisted[0].Profile.ExternalAccountId).toBe('aad-oid-alice-123');
        expect(persisted[0].AccessToken).toBe('ms-delegated-access-token');

        const replayResult = await service.HandleCallback(
            'microsoft365',
            'auth-code-xyz',
            started.State,
            started.BrowserSessionNonce
        );
        expect(replayResult.Success).toBe(false);
        expect(replayResult.ErrorCode).toBe('state_replayed_or_unknown');
    });

    it('supports Slack nested tokenResponseRoot (authed_user) OAuth2 flow without PKCE', async () => {
        const { store, persisted } = buildMockStore();
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://slack.com/api/oauth.v2.access') {
                return new Response(
                    JSON.stringify({
                        ok: true,
                        team: { id: 'T12345' },
                        authed_user: {
                            id: 'U99999',
                            scope: 'channels:read',
                            access_token: 'xoxp-slack-user-token',
                            token_type: 'user',
                        },
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://slack.com/api/auth.test') {
                return new Response(JSON.stringify({ ok: true, user: 'alice.slack', team_id: 'T12345' }), { status: 200 });
            }
            return new Response('{}', { status: 404 });
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (code) => `https://api.example.com/oauth/connected-accounts/${code}/callback`,
        });

        const started = await service.StartConnectFlow('slack', aliceUser);
        const authUrl = new URL(started.AuthorizeUrl);
        expect(authUrl.searchParams.get('user_scope')).toBe('channels:read,channels:history');
        expect(authUrl.searchParams.get('code_challenge')).toBeNull();

        const cb = await service.HandleCallback('slack', 'slack-code', started.State, started.BrowserSessionNonce);
        expect(cb.Success).toBe(true);
        expect(persisted[0].AccessToken).toBe('xoxp-slack-user-token');
        expect(persisted[0].Profile.ExternalAccountId).toBe('U99999');
        expect(persisted[0].Profile.TenantId).toBe('T12345');
        expect(persisted[0].AllowMultiplePerUser).toBe(true);
    });

    it('connects Personal Access Token via FieldSchemaJSON validation, persists encrypted secret, and never echoes secrets', async () => {
        const { store, persisted } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
        });

        // Rejects unknown field
        await expect(
            service.ConnectSecretAccount('github', aliceUser, {
                Fields: { username: 'alice-gh', access_token: 'ghp_secret123', sneaky_extra: 'nope' },
            })
        ).rejects.toThrow(/Unknown field/i);

        // Rejects missing required field
        await expect(
            service.ConnectSecretAccount('github', aliceUser, {
                Fields: { username: 'alice-gh' },
            })
        ).rejects.toThrow(/is required/i);

        // Rejects OAuth type on secret endpoint
        await expect(
            service.ConnectSecretAccount('microsoft365', aliceUser, {
                Fields: { access_token: 'nope' },
            })
        ).rejects.toThrow(/cannot be connected via direct secret entry/i);

        // Valid connect
        const result = await service.ConnectSecretAccount('github', aliceUser, {
            Fields: {
                username: 'alice-gh',
                email: 'alice@contoso.com',
                access_token: 'ghp_super_secret_token_999',
            },
            Label: 'Work GitHub',
        });

        expect(result.Success).toBe(true);
        expect(result.TypeId).toBe(GITHUB_PAT_TYPE.ID);
        expect(result.ExternalAccountId).toBe('alice-gh');
        expect(result.ExternalEmail).toBe('alice@contoso.com');
        expect(result.Label).toBe('Work GitHub');
        expect(JSON.stringify(result)).not.toContain('ghp_super_secret_token_999');

        expect(persisted).toHaveLength(1);
        expect(persisted[0].AccessToken).toBe('ghp_super_secret_token_999');
        expect(persisted[0].ExtraSecretFields).toEqual({ access_token: 'ghp_super_secret_token_999' });
    });

    it('rejects tampered, type-mismatched, and expired OAuth states fail-closed', async () => {
        const { store } = buildMockStore();
        let clockMs = Date.parse('2026-12-06T12:00:00.000Z');
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (code) => `https://api.example.com/oauth/connected-accounts/${code}/callback`,
            NowFn: () => clockMs,
        });

        const started = await service.StartConnectFlow('microsoft365', aliceUser);
        const [encoded, sig] = started.State.split('.');
        const tamperedSig = `${encoded}.${sig.slice(0, -2)}XX`;

        expect(
            (await service.HandleCallback('microsoft365', 'code-1', tamperedSig, started.BrowserSessionNonce)).ErrorCode
        ).toBe('invalid_state_signature');
        expect(
            (await service.HandleCallback('google', 'code-1', started.State, started.BrowserSessionNonce)).ErrorCode
        ).toBe('provider_mismatch');

        clockMs += 11 * 60 * 1000;
        expect(
            (await service.HandleCallback('microsoft365', 'code-1', started.State, started.BrowserSessionNonce)).ErrorCode
        ).toBe('state_expired');
    });

    it('rejects SSRF URLs, bad envPrefix, empty scope intersection, and maps internal callback errors to generic messages', async () => {
        const ssrfType: ConnectedAccountTypeDescriptor = {
            ...M365_TYPE,
            ID: '11112222-3333-4444-8555-666677778888',
            Code: 'ssrfbad',
            Name: 'Bad SSRF',
            OAuthConfig: {
                ...M365_TYPE.OAuthConfig!,
                tokenUrl: 'https://169.254.169.254/latest/meta-data/',
            },
        };
        const badEnvType: ConnectedAccountTypeDescriptor = {
            ...M365_TYPE,
            ID: '22223333-4444-4555-8666-777788889999',
            Code: 'badenv',
            Name: 'Bad Env',
            OAuthConfig: {
                ...M365_TYPE.OAuthConfig!,
                envPrefix: 'AZURE_OPENAI',
            },
        };
        const { store } = buildMockStore([M365_TYPE, ssrfType, badEnvType], {
            UpsertConnectedAccountAndToken: vi.fn(async () => {
                throw new Error('SQL constraint violation on internal table dbo.SecretTable');
            }),
        });
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.includes('/oauth2/v2.0/token')) {
                return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
            }
            return new Response(JSON.stringify({ id: 'oid-1', mail: 'alice@contoso.com' }), { status: 200 });
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: mockFetch,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (code) => `https://api.example.com/oauth/connected-accounts/${code}/callback`,
        });

        await expect(service.StartConnectFlow('ssrfbad', aliceUser)).rejects.toThrow(ConnectedAccountOAuthError);
        await expect(service.StartConnectFlow('badenv', aliceUser)).rejects.toThrow(ConnectedAccountOAuthError);
        await expect(
            service.StartConnectFlow('microsoft365', aliceUser, { Scopes: 'Completely.Disallowed.Scope' })
        ).rejects.toThrow(/None of the requested OAuth scopes/i);

        const started = await service.StartConnectFlow('microsoft365', aliceUser);
        const cb = await service.HandleCallback('microsoft365', 'code-x', started.State, started.BrowserSessionNonce);
        expect(cb.Success).toBe(false);
        expect(cb.ErrorCode).toBe('token_exchange_failed');
        expect(cb.ErrorMessage).not.toContain('SQL constraint');
        expect(cb.ErrorMessage).not.toContain('SecretTable');
    });

    it('disconnects strictly scoped to the authenticated user and optional accountId', async () => {
        const { store, disconnectCalls } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
        });

        const res = await service.DisconnectAccount('google', aliceUser, { AccountId: 'acct-42' });
        expect(res.Success).toBe(true);
        expect(res.TypeId).toBe(GOOGLE_TYPE.ID);
        expect(res.DisconnectedCount).toBe(1);
        expect(disconnectCalls).toEqual([
            { userId: aliceUser.ID, options: { TypeId: GOOGLE_TYPE.ID, AccountId: 'acct-42' } },
        ]);
    });

    it('serves providers, OAuth start/callback, connect-secret (no secret echo), and disconnect HTTP routes', async () => {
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
            ResolveRedirectUri: (code) => `http://127.0.0.1/oauth/connected-accounts/${code}/callback`,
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

            // Unauthenticated rejected with 401
            expect((await fetch(`${base}/providers`)).status).toBe(401);

            // Authenticated providers catalog
            const providersRes = await fetch(`${base}/providers`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(providersRes.status).toBe(200);
            const providersJson = (await providersRes.json()) as {
                providers: Array<{ code: string; authFlow: string; available: boolean }>;
            };
            expect(providersJson.providers.some((p) => p.code === 'google' && p.available)).toBe(true);
            expect(
                providersJson.providers.some(
                    (p) => p.code === 'github' && p.authFlow === 'Personal Access Token' && p.available
                )
            ).toBe(true);

            // Start OAuth flow (must issue HttpOnly browser-session binding cookie;
            // HTTPS cross-origin deployments get SameSite=None; Secure so cross-site callbacks keep the cookie)
            const startRes = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer valid-jwt',
                    'Content-Type': 'application/json',
                    Origin: 'https://explorer.example.com',
                    'X-Forwarded-Proto': 'https',
                    'X-Forwarded-Host': 'api.example.com',
                },
                body: JSON.stringify({ origin: 'https://explorer.example.com', label: 'Personal Gmail' }),
            });
            expect(startRes.status).toBe(200);
            const setCookie = startRes.headers.get('set-cookie') ?? '';
            expect(setCookie).toContain('mj_oauth_bind=');
            expect(setCookie).toContain('HttpOnly');
            expect(setCookie).toContain('SameSite=None');
            expect(setCookie).toContain('Secure');
            const bindCookiePair = setCookie.split(';')[0];

            const startJson = (await startRes.json()) as { authorizeUrl: string; provider: string; typeCode: string };
            expect(startJson.provider).toBe('Google');
            expect(startJson.typeCode).toBe('google');
            const state = new URL(startJson.authorizeUrl).searchParams.get('state') ?? '';

            // Callback WITHOUT binding cookie MUST fail closed with 400 (login CSRF)
            const noCookieCb = await fetch(`${base}/google/callback?code=goog-code-1&state=${encodeURIComponent(state)}`);
            expect(noCookieCb.status).toBe(400);
            expect(await noCookieCb.text()).toContain('"status":"error"');

            // Callback WITH matching binding cookie succeeds and renders popup completion HTML
            const cbRes = await fetch(`${base}/google/callback?code=goog-code-1&state=${encodeURIComponent(state)}`, {
                headers: { Cookie: bindCookiePair },
            });
            expect(cbRes.status).toBe(200);
            const html = await cbRes.text();
            expect(html).toContain('mj-connected-account-oauth-complete');
            expect(html).toContain('https://explorer.example.com');
            expect(html).toContain('alice@gmail.com');

            // Connect secret (PAT) via HTTP route
            const secretRes = await fetch(`${base}/github/connect-secret`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    fields: { username: 'alice-gh', access_token: 'ghp_http_secret_token' },
                    label: 'Primary GitHub',
                }),
            });
            expect(secretRes.status).toBe(200);
            const secretBodyText = await secretRes.text();
            expect(secretBodyText).not.toContain('ghp_http_secret_token');
            const secretJson = JSON.parse(secretBodyText) as { success: boolean; externalAccountId: string };
            expect(secretJson.success).toBe(true);
            expect(secretJson.externalAccountId).toBe('alice-gh');

            // Security headers + CSP nonce on OAuth callback HTML
            expect(cbRes.headers.get('x-frame-options')).toBe('DENY');
            expect(cbRes.headers.get('x-content-type-options')).toBe('nosniff');
            expect(cbRes.headers.get('cache-control')).toContain('no-store');
            expect(cbRes.headers.get('content-security-policy')).toMatch(/script-src 'nonce-/);

            // Reject prototype pollution / malformed field payload on connect-secret
            const protoRes = await fetch(`${base}/github/connect-secret`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: '{"fields":{"__proto__":{"admin":true},"username":"alice-gh","access_token":"ghp_1"}}',
            });
            expect(protoRes.status).toBe(400);

            // Disconnect
            const discRes = await fetch(`${base}/google/disconnect`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
                body: JSON.stringify({ accountId: 'acct-persisted-001' }),
            });
            expect(discRes.status).toBe(200);
            const discJson = (await discRes.json()) as { success: boolean; disconnectedCount: number };
            expect(discJson.success).toBe(true);
            expect(discJson.disconnectedCount).toBe(1);
        } finally {
            server.close();
        }
    });

    it('rejects untrusted non-loopback origins on /start even under dev wildcard and enforces Owner-only /org-enabled', async () => {
        const { store } = buildMockStore();
        const toggleMock = vi.fn(async (_id: string, enabled: boolean) => ({
            ...GOOGLE_TYPE,
            IsEnabledForOrg: enabled,
        }));
        store.SetTypeEnabledForOrg = toggleMock;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (code) => `http://127.0.0.1/oauth/connected-accounts/${code}/callback`,
        });

        let activeUser: UserInfo | undefined = aliceUser;
        const routers = CreateUserConnectedAccountOAuthRouters({
            Service: service,
            AllowedFrontendOrigins: ['*'],
            RateLimits: { Callback: { enabled: false }, Authenticated: { enabled: false } },
        });
        const app = express();
        app.use(
            '/oauth/connected-accounts',
            express.json(),
            (req: Request, _res: Response, next: NextFunction) => {
                if (req.headers['authorization'] === 'Bearer test' && activeUser) {
                    (req as Request & { mjUser?: UserInfo }).mjUser = activeUser;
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

            // Untrusted external origin MUST fail closed even with '*' wildcard
            const evilStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'https://evil.example' }),
            });
            expect(evilStart.status).toBe(403);

            // Spoofed X-Forwarded-Host MUST NOT whitelist an external origin under '*' wildcard
            const xfhEvilStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer test',
                    'Content-Type': 'application/json',
                    'X-Forwarded-Host': 'evil.example',
                    'X-Forwarded-Proto': 'https',
                },
                body: JSON.stringify({ origin: 'https://evil.example' }),
            });
            expect(xfhEvilStart.status).toBe(403);

            // Mismatched Origin header vs body.origin MUST fail closed with 403
            const mismatchedStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer test',
                    'Content-Type': 'application/json',
                    Origin: 'http://localhost:4201',
                },
                body: JSON.stringify({ origin: 'http://127.0.0.1:4201' }),
            });
            expect(mismatchedStart.status).toBe(403);

            // Loopback origin succeeds under dev wildcard
            const devStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'http://localhost:4201' }),
            });
            expect(devStart.status).toBe(200);

            // Regular UI/Developer user cannot toggle IsEnabledForOrg -> 403
            activeUser = new UserInfo(undefined, { ID: aliceUser.ID, Name: 'Dev', Email: 'dev@ex.com', Type: 'User' });
            const devToggle = await fetch(`${base}/google/org-enabled`, {
                method: 'POST',
                headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: false }),
            });
            expect(devToggle.status).toBe(403);
            expect(toggleMock).not.toHaveBeenCalled();

            // Space-padded NCHAR(15) 'Owner          ' succeeds
            activeUser = new UserInfo(undefined, {
                ID: aliceUser.ID,
                Name: 'Owner',
                Email: 'owner@ex.com',
                Type: 'Owner          ' as unknown as UserInfo['Type'],
            });
            const ownerToggle = await fetch(`${base}/google/org-enabled`, {
                method: 'POST',
                headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: false }),
            });
            expect(ownerToggle.status).toBe(200);
            expect(toggleMock).toHaveBeenCalledWith(GOOGLE_TYPE.ID, false);
        } finally {
            server.close();
        }
    });

    it('CreateOAuthCredentialedCorsMiddleware enables credentialed CORS for explicit/loopback origins only and refuses credentials for untrusted origins under wildcard', async () => {
        const devApp = express();
        devApp.use('/oauth', CreateOAuthCredentialedCorsMiddleware(['*']));
        devApp.post('/oauth/connected-accounts/google/start', (_req, res) => res.json({ ok: true }));

        const prodApp = express();
        prodApp.use('/oauth', CreateOAuthCredentialedCorsMiddleware(['https://explorer.example.com']));
        prodApp.post('/oauth/connected-accounts/google/start', (_req, res) => res.json({ ok: true }));

        const devServer = devApp.listen(0, '127.0.0.1');
        const prodServer = prodApp.listen(0, '127.0.0.1');
        try {
            await Promise.all([
                new Promise<void>((resolve) => devServer.once('listening', () => resolve())),
                new Promise<void>((resolve) => prodServer.once('listening', () => resolve())),
            ]);
            const devPort = (devServer.address() as AddressInfo).port;
            const prodPort = (prodServer.address() as AddressInfo).port;

            // Dev wildcard + loopback origin -> credentialed CORS works for Explorer :4201 -> MJAPI :4000
            const devLoopback = await fetch(`http://127.0.0.1:${devPort}/oauth/connected-accounts/google/start`, {
                method: 'OPTIONS',
                headers: { Origin: 'http://localhost:4201', 'Access-Control-Request-Method': 'POST' },
            });
            expect(devLoopback.headers.get('access-control-allow-origin')).toBe('http://localhost:4201');
            expect(devLoopback.headers.get('access-control-allow-credentials')).toBe('true');

            // Dev wildcard + untrusted public origin -> NEVER receives Access-Control-Allow-Credentials: true
            const devEvil = await fetch(`http://127.0.0.1:${devPort}/oauth/connected-accounts/google/start`, {
                method: 'OPTIONS',
                headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
            });
            expect(devEvil.headers.get('access-control-allow-credentials')).toBeNull();

            // Prod explicit origin -> allowed with credentials; unlisted origin rejected
            const prodGood = await fetch(`http://127.0.0.1:${prodPort}/oauth/connected-accounts/google/start`, {
                method: 'OPTIONS',
                headers: { Origin: 'https://explorer.example.com', 'Access-Control-Request-Method': 'POST' },
            });
            expect(prodGood.headers.get('access-control-allow-origin')).toBe('https://explorer.example.com');
            expect(prodGood.headers.get('access-control-allow-credentials')).toBe('true');

            const prodBad = await fetch(`http://127.0.0.1:${prodPort}/oauth/connected-accounts/google/start`, {
                method: 'OPTIONS',
                headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
            });
            expect(prodBad.headers.get('access-control-allow-origin')).toBeNull();
        } finally {
            devServer.close();
            prodServer.close();
        }
    });
});
