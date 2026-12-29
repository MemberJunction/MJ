import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AuthorizationInfo, AuthorizationRoleInfo, UserInfo } from '@memberjunction/core';
import { AreScopesNonMailboxOnly } from '@memberjunction/core-actions';
import { CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION } from '@memberjunction/core-entities';
import {
    AssertOAuthStateSecretConfigured,
    BuildSanitizedProviderAuthorizeRedirectUrl,
    GenerateBrowserBindingNonce,
    GeneratePkcePair,
    NormalizeConnectedAccountProvider,
    NormalizeTypeLookupKey,
    UserConnectedAccountOAuthService,
    ValidateConnectedAccountClusterConfiguration,
    VerifyBrowserBindingNonce,
    type ConnectedAccountProviderName,
    type ConnectedAccountTypeDescriptor,
    type IUserConnectedAccountOAuthStore,
    type PersistedConnectedAccountTokenInput,
} from '../UserConnectedAccountOAuthService.js';
import {
    OpenAndVerifySignedLaunchTicket,
    OpenAndVerifySignedOAuthState,
    SealSignedLaunchTicket,
    SealSignedOAuthState,
} from '../connectedAccountStateCrypto.js';
import {
    CANONICAL_PROVIDER_SCOPE_ALLOWLIST,
    ConnectedAccountOAuthError,
    ResolveIncrementalOAuthScopes,
    ResolveRequestedOAuthScopes,
} from '../UserConnectedAccountOAuthHelpers.js';
import { CONNECTED_ACCOUNT_PROVIDER_CATALOG } from '../connectedAccountCatalog.js';
import {
    CreateConnectedAccountCorsMiddleware,
    ResolveAllowedConnectedAccountOrigin,
} from '../connectedAccountOrigins.js';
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
        revokeUrl: 'https://oauth2.googleapis.com/revoke',
        revokeParam: 'token',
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
        revokeUrl: 'https://slack.com/api/auth.revoke',
        revokeParam: 'token',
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

const ZOOM_TYPE: ConnectedAccountTypeDescriptor = {
    ID: '8A9D5F24-9C42-4847-A111-111111111114',
    Name: 'Zoom',
    Code: 'zoom',
    Category: 'Meetings',
    Description: 'Zoom meetings',
    IconClass: 'fa-solid fa-video',
    LogoURL: null,
    AuthFlow: 'OAuth2 PKCE',
    OAuthConfig: {
        authorizeUrl: 'https://zoom.us/oauth/authorize',
        tokenUrl: 'https://zoom.us/oauth/token',
        userInfoUrl: 'https://api.zoom.us/v2/users/me',
        revokeUrl: 'https://zoom.us/oauth/revoke',
        revokeParam: 'token',
        defaultScopes: 'meeting:read meeting:write user:read',
        envPrefix: 'OAUTH_ZOOM',
        profileMapping: {
            externalAccountId: ['id'],
            externalEmail: ['email'],
            displayName: ['display_name', 'first_name'],
            tenantId: ['account_id'],
        },
    },
    FieldSchema: null,
    OrgAppCredentialID: null,
    DriverClass: null,
    IsEnabledForOrg: true,
    AllowMultiplePerUser: false,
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

const DEFAULT_TYPES: ConnectedAccountTypeDescriptor[] = [
    M365_TYPE,
    GOOGLE_TYPE,
    SLACK_TYPE,
    ZOOM_TYPE,
    GITHUB_PAT_TYPE,
];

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

function buildMockStore(
    typesOrOverrides: ConnectedAccountTypeDescriptor[] | Partial<IUserConnectedAccountOAuthStore> = DEFAULT_TYPES,
    maybeOverrides?: Partial<IUserConnectedAccountOAuthStore>
): {
    store: IUserConnectedAccountOAuthStore;
    persisted: PersistedConnectedAccountTokenInput[];
    disconnectCalls: Array<{ userId: string; options: { TypeId?: string | null; AccountId?: string | null } }>;
} {
    const types = Array.isArray(typesOrOverrides) ? typesOrOverrides : DEFAULT_TYPES;
    const overrides = Array.isArray(typesOrOverrides) ? maybeOverrides : typesOrOverrides;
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
            disconnectCalls.push({
                userId,
                options: { TypeId: options.TypeId ?? null, AccountId: options.AccountId ?? null },
            });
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

    it('builds safe-by-default OAuth2 PKCE authorize URLs and strictly validates requested scopes against configured allowlist', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
            ResolveRedirectUri: (code) => `https://api.example.com/oauth/connected-accounts/${code}/callback`,
        });

        await expect(
            service.StartConnectFlow('microsoft365', aliceUser, {
                Origin: 'https://app.example.com',
                Scopes: 'Mail.ReadWrite Mail.Send Evil.Admin.All',
            })
        ).rejects.toMatchObject({ HttpStatus: 400, ErrorCode: 'invalid_scopes' });

        const msStart = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'https://app.example.com',
            Scopes: 'Mail.ReadWrite',
        });
        const msUrl = new URL(msStart.AuthorizeUrl);
        expect(msUrl.origin).toBe('https://login.microsoftonline.com');
        expect(msUrl.searchParams.get('code_challenge_method')).toBe('S256');
        expect(msUrl.searchParams.get('code_challenge')).toBeTruthy();
        expect(msUrl.searchParams.get('scope')).toBe('Mail.ReadWrite');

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
            ResolveRedirectUri: (code) => `https://api.example.com/oauth/connected-accounts/${code}/callback`,
            NowFn: () => nowMs,
        });

        const started = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'https://explorer.example.com',
            Label: 'Work M365',
        });

        // B1: missing or mismatched browser cookie nonce MUST be refused fail-closed (login CSRF protection)
        const wrongSession = await service.VerifyCallbackState('microsoft365', started.State, 'wrong-browser-nonce');
        expect(wrongSession.Ok).toBe(false);
        expect(wrongSession.ErrorCode).toBe('cookie_binding_mismatch');

        // VerifyCallbackState validates HMAC + exp + browser cookie binding + PKCE box WITHOUT consuming nonce or calling fetch
        const preview = await service.VerifyCallbackState('microsoft365', started.State, started.BrowserBindingNonce);
        expect(preview.Ok).toBe(true);
        expect(preview.TypeId).toBe(M365_TYPE.ID);
        expect(preview.Origin).toBe('https://explorer.example.com');
        expect(mockFetch).not.toHaveBeenCalled();
        expect(persisted).toHaveLength(0);

        const completed = await service.CompleteConnectFlow('microsoft365', aliceUser, 'auth-code-xyz', started.State);
        expect(completed.Success).toBe(true);
        expect(completed.TypeId).toBe(M365_TYPE.ID);
        expect(completed.ConnectedAccountId).toBe('acct-persisted-001');
        expect(completed.ExternalEmail).toBe('alice@contoso.com');
        expect(completed.TargetOrigin).toBe('https://explorer.example.com');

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

        // Replay of the exact same state MUST fail closed
        const replayResult = await service.CompleteConnectFlow('microsoft365', aliceUser, 'auth-code-xyz', started.State);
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
                return new Response(
                    JSON.stringify({ ok: true, user_id: 'U99999', user: 'alice.slack', team_id: 'T12345' }),
                    { status: 200 }
                );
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

        const cb = await service.CompleteConnectFlow('slack', aliceUser, 'slack-code', started.State);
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

    it('rejects tampered, type-mismatched, wrong-user, and expired OAuth states fail-closed', async () => {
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
        ).rejects.toThrow(/not permitted for this connected account type/i);

        const started = await service.StartConnectFlow('microsoft365', aliceUser);
        const cb = await service.CompleteConnectFlow('microsoft365', aliceUser, 'code-x', started.State);
        expect(cb.Success).toBe(false);
        expect(cb.ErrorCode).toBe('token_exchange_failed');
        expect(cb.ErrorMessage).not.toContain('SQL constraint');
        expect(cb.ErrorMessage).not.toContain('SecretTable');
    });

    it('disconnects strictly scoped to the authenticated user and optional accountId, best-effort revokes at provider (L-2), and purges tokens', async () => {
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
            ListUserTokensForRevocation: vi.fn(async (_userId, target) => {
                const providerName = typeof target === 'string' ? target : target.ProviderName;
                return providerName === 'Google'
                    ? [{ AccessToken: 'g-acc', RefreshToken: 'g-ref-secret' }]
                    : providerName === 'Slack'
                      ? [{ AccessToken: 'xoxp-slack-acc', RefreshToken: null }]
                      : [{ AccessToken: 'z-acc', RefreshToken: 'z-ref-secret' }];
            }),
        });
        process.env['OAUTH_ZOOM_CLIENT_ID'] = 'zoom-client-id';
        process.env['OAUTH_ZOOM_CLIENT_SECRET'] = 'zoom-client-secret';
        try {
            const service = new UserConnectedAccountOAuthService({
                Store: store,
                FetchFn: mockFetch,
                HmacSecret: TEST_HMAC_SECRET,
            });

            const res = await service.DisconnectAccount('google', aliceUser, { AccountId: 'acct-42' });
            expect(res.Success).toBe(true);
            expect(res.TypeId).toBe(GOOGLE_TYPE.ID);
            expect(res.DisconnectedCount).toBe(1);
            expect(res.PurgedTokenCount).toBe(1);
            expect(disconnectCalls).toEqual([
                { userId: aliceUser.ID, options: { TypeId: GOOGLE_TYPE.ID, AccountId: 'acct-42' } },
            ]);
            expect(revokeCalls[0].url).toBe('https://oauth2.googleapis.com/revoke');
            expect(revokeCalls[0].body).toContain('token=g-ref-secret');

            // Best-effort revocation failure (Slack network error) MUST NOT prevent local purge
            await expect(service.DisconnectAccount('slack', aliceUser)).resolves.toMatchObject({ Success: true });
            expect(disconnectCalls).toContainEqual({
                userId: aliceUser.ID,
                options: { TypeId: SLACK_TYPE.ID, AccountId: null },
            });

            await expect(service.DisconnectAccount('zoom', aliceUser)).resolves.toMatchObject({ Success: true });
            expect(revokeCalls.some((c) => c.url === 'https://zoom.us/oauth/revoke')).toBe(true);
        } finally {
            delete process.env['OAUTH_ZOOM_CLIENT_ID'];
            delete process.env['OAUTH_ZOOM_CLIENT_SECRET'];
        }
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

            // Start connect flow (B1 sets HttpOnly SameSite=Lax browser binding cookie scoped to callback path)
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
            const cbCookie = extractCookiePair(startRes);
            expect(cbCookie).toMatch(/^mj_oauth_cb=.+/);
            const startJson = (await startRes.json()) as { authorizeUrl: string; provider: string; typeCode: string };
            expect(startJson.provider).toBe('Google');
            expect(startJson.typeCode).toBe('google');
            const state = new URL(startJson.authorizeUrl).searchParams.get('state') ?? '';
            expect(state).toBeTruthy();

            // Callback WITHOUT binding cookie MUST fail closed with 400 (login CSRF)
            const noCookieCb = await fetch(`${base}/google/callback?code=goog-code-1&state=${encodeURIComponent(state)}`);
            expect(noCookieCb.status).toBe(400);
            expect(await noCookieCb.text()).toContain('"status":"error"');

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

    it('rejects untrusted or non-explicit origins on /start even under wildcard and enforces Owner-only /org-enabled', async () => {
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
            AllowedFrontendOrigins: ['*', 'http://localhost:4201'],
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

            // Untrusted external origin MUST fail closed even with '*' wildcard (400 invalid_origin)
            const evilStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'https://evil.example' }),
            });
            expect(evilStart.status).toBe(400);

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
            expect(xfhEvilStart.status).toBe(400);

            // Mismatched Origin header vs body.origin MUST fail closed
            const mismatchedStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer test',
                    'Content-Type': 'application/json',
                    Origin: 'http://localhost:4201',
                },
                body: JSON.stringify({ origin: 'http://127.0.0.1:4201' }),
            });
            expect(mismatchedStart.status).toBe(400);

            // Explicitly allowlisted loopback dev origin succeeds even when '*' is also present
            const devStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ origin: 'http://localhost:4201' }),
            });
            expect(devStart.status).toBe(200);

            // Regular UI/Developer user without authorization cannot toggle IsEnabledForOrg -> 403
            activeUser = new UserInfo(undefined, { ID: aliceUser.ID, Name: 'Dev', Email: 'dev@ex.com', Type: 'User' });
            const devToggle = await fetch(`${base}/google/org-enabled`, {
                method: 'POST',
                headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: false }),
            });
            expect(devToggle.status).toBe(403);
            expect(toggleMock).not.toHaveBeenCalled();

            // Non-Owner user WITH the active "Connected Accounts: Manage Organization Connectors" authorization succeeds -> 200
            const orgAdminAuthId = '704098C7-E0A3-4A8D-A3B0-6C796DDEA62B';
            const devRoleId = 'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E';
            const denyRoleId = '99999999-9999-4999-8999-999999999999';
            store.GetAuthorizationMetadata = () => ({
                Authorizations: [
                    new AuthorizationInfo({
                        ID: orgAdminAuthId,
                        Name: CONNECTED_ACCOUNTS_ORG_CONNECTORS_AUTHORIZATION,
                        ParentID: null,
                        IsActive: true,
                    }),
                ],
                AuthorizationRoles: [
                    new AuthorizationRoleInfo({
                        ID: 'ar-allow',
                        AuthorizationID: orgAdminAuthId,
                        RoleID: devRoleId,
                        Type: 'Allow',
                    }),
                    new AuthorizationRoleInfo({
                        ID: 'ar-deny',
                        AuthorizationID: orgAdminAuthId,
                        RoleID: denyRoleId,
                        Type: 'Deny',
                    }),
                ],
            });
            activeUser = new UserInfo(undefined, {
                ID: aliceUser.ID,
                Name: 'Delegated Admin',
                Email: 'admin@ex.com',
                Type: 'User',
                UserRoles: [{ UserID: aliceUser.ID, RoleID: devRoleId }],
            });
            const authorizedToggle = await fetch(`${base}/google/org-enabled`, {
                method: 'POST',
                headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: false }),
            });
            expect(authorizedToggle.status).toBe(200);
            expect(toggleMock).toHaveBeenCalledWith(GOOGLE_TYPE.ID, false);

            // Explicit Deny role vetoes even when Allow role is also present -> 403
            toggleMock.mockClear();
            activeUser = new UserInfo(undefined, {
                ID: aliceUser.ID,
                Name: 'Denied Admin',
                Email: 'denied@ex.com',
                Type: 'User',
                UserRoles: [
                    { UserID: aliceUser.ID, RoleID: devRoleId },
                    { UserID: aliceUser.ID, RoleID: denyRoleId },
                ],
            });
            const deniedToggle = await fetch(`${base}/google/org-enabled`, {
                method: 'POST',
                headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: true }),
            });
            expect(deniedToggle.status).toBe(403);
            expect(toggleMock).not.toHaveBeenCalled();

            // Clear auth metadata and verify space-padded NCHAR(15) 'Owner          ' still succeeds
            store.GetAuthorizationMetadata = () => ({ Authorizations: [], AuthorizationRoles: [] });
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

    it('CreateConnectedAccountCorsMiddleware enables credentialed CORS only for explicit origins and ignores wildcard * (SF-7)', async () => {
        const wildcardApp = express();
        wildcardApp.use('/oauth', CreateConnectedAccountCorsMiddleware(['*', 'http://localhost:4201']));
        wildcardApp.post('/oauth/connected-accounts/google/start', (_req, res) => res.json({ ok: true }));

        const prodApp = express();
        prodApp.use('/oauth', CreateConnectedAccountCorsMiddleware(['https://explorer.example.com']));
        prodApp.post('/oauth/connected-accounts/google/start', (_req, res) => res.json({ ok: true }));

        const wildcardServer = wildcardApp.listen(0, '127.0.0.1');
        const prodServer = prodApp.listen(0, '127.0.0.1');
        try {
            await Promise.all([
                new Promise<void>((resolve) => wildcardServer.once('listening', () => resolve())),
                new Promise<void>((resolve) => prodServer.once('listening', () => resolve())),
            ]);
            const devPort = (wildcardServer.address() as AddressInfo).port;
            const prodPort = (prodServer.address() as AddressInfo).port;

            // Explicit loopback origin succeeds even when '*' is ignored (SF-7)
            const devLoopback = await fetch(`http://127.0.0.1:${devPort}/oauth/connected-accounts/google/start`, {
                method: 'OPTIONS',
                headers: { Origin: 'http://localhost:4201', 'Access-Control-Request-Method': 'POST' },
            });
            expect(devLoopback.headers.get('access-control-allow-origin')).toBe('http://localhost:4201');
            expect(devLoopback.headers.get('access-control-allow-credentials')).toBe('true');

            // Untrusted public origin -> NEVER receives Access-Control-Allow-Credentials: true despite '*'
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
            wildcardServer.close();
            prodServer.close();
        }
    });

    it('AllowAnyLoopbackOrigin accepts arbitrary http loopback dev ports, rejects non-loopback/https/prod, logs throttled warning, and terminates rejected OPTIONS before downstream wildcard cors()', async () => {
        const warnSpy = vi.spyOn(await import('@memberjunction/core'), 'LogWarning').mockImplementation(() => undefined);

        // Unit-level ResolveAllowedConnectedAccountOrigin matrix
        expect(ResolveAllowedConnectedAccountOrigin('http://localhost:4285', [], { AllowAnyLoopbackOrigin: true })).toBe(
            'http://localhost:4285'
        );
        expect(ResolveAllowedConnectedAccountOrigin('http://127.0.0.1:4300', [], { AllowAnyLoopbackOrigin: true })).toBe(
            'http://127.0.0.1:4300'
        );
        expect(ResolveAllowedConnectedAccountOrigin('http://[::1]:4285', [], { AllowAnyLoopbackOrigin: true })).toBe(
            'http://[::1]:4285'
        );
        expect(
            ResolveAllowedConnectedAccountOrigin('https://evil.example.com', [], { AllowAnyLoopbackOrigin: true })
        ).toBeNull();
        expect(
            ResolveAllowedConnectedAccountOrigin('http://evil.localhost:4285', [], { AllowAnyLoopbackOrigin: true })
        ).toBeNull();
        expect(
            ResolveAllowedConnectedAccountOrigin('https://localhost:4285', [], { AllowAnyLoopbackOrigin: true })
        ).toBeNull();
        expect(
            ResolveAllowedConnectedAccountOrigin('http://localhost:4285', ['http://localhost:4201'], {
                AllowAnyLoopbackOrigin: false,
            })
        ).toBeNull();

        // Express app with downstream wildcard cors() simulating GraphQL mount at '/'
        const corsLib = (await import('cors')).default;
        const devApp = express();
        devApp.use((_req, res, next) => {
            res.setHeader('Vary', 'Accept-Encoding');
            next();
        });
        devApp.use(
            '/oauth/connected-accounts',
            CreateConnectedAccountCorsMiddleware([], { AllowAnyLoopbackOrigin: true })
        );
        devApp.post('/oauth/connected-accounts/google/start', (_req, res) => res.json({ ok: true }));
        devApp.use(corsLib()); // Simulates GraphQL wildcard CORS fallback

        const prodApp = express();
        prodApp.use(
            '/oauth/connected-accounts',
            CreateConnectedAccountCorsMiddleware(['https://explorer.example.com'], { AllowAnyLoopbackOrigin: false })
        );
        prodApp.use(corsLib());

        const devServer = devApp.listen(0, '127.0.0.1');
        const prodServer = prodApp.listen(0, '127.0.0.1');
        try {
            await Promise.all([
                new Promise<void>((resolve) => devServer.once('listening', () => resolve())),
                new Promise<void>((resolve) => prodServer.once('listening', () => resolve())),
            ]);
            const devPort = (devServer.address() as AddressInfo).port;
            const prodPort = (prodServer.address() as AddressInfo).port;

            for (const loopbackOrigin of ['http://localhost:4285', 'http://127.0.0.1:4300', 'http://[::1]:4285']) {
                const preflight = await fetch(`http://127.0.0.1:${devPort}/oauth/connected-accounts/google/start`, {
                    method: 'OPTIONS',
                    headers: { Origin: loopbackOrigin, 'Access-Control-Request-Method': 'POST' },
                });
                expect(preflight.status).toBe(204);
                expect(preflight.headers.get('access-control-allow-origin')).toBe(loopbackOrigin);
                expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
            }

            // Non-loopback origin MUST be terminated cleanly (403, no ACAO: *) and preserve existing Vary headers
            const evilPreflight1 = await fetch(`http://127.0.0.1:${devPort}/oauth/connected-accounts/google/start`, {
                method: 'OPTIONS',
                headers: { Origin: 'https://evil.example.com', 'Access-Control-Request-Method': 'POST' },
            });
            expect(evilPreflight1.status).toBe(403);
            expect(evilPreflight1.headers.get('access-control-allow-origin')).toBeNull();
            expect(evilPreflight1.headers.get('access-control-allow-credentials')).toBeNull();
            expect(evilPreflight1.headers.get('vary')).toContain('Accept-Encoding');
            expect(evilPreflight1.headers.get('vary')).toContain('Origin');

            // Repeated AND varied unauthenticated evil origins within the 60s window MUST be globally throttled to 1 warning
            for (let i = 0; i < 20; i++) {
                const floodRes = await fetch(`http://127.0.0.1:${devPort}/oauth/connected-accounts/google/start`, {
                    method: 'OPTIONS',
                    headers: { Origin: `https://evil-${i}.example.com`, 'Access-Control-Request-Method': 'POST' },
                });
                expect(floodRes.status).toBe(403);
                expect(floodRes.headers.get('access-control-allow-origin')).toBeNull();
            }
            const matchingWarnings = warnSpy.mock.calls.filter(([msg]) =>
                String(msg).includes('[UserConnectedAccountOAuth] Rejected cross-origin CORS request')
            );
            expect(matchingWarnings).toHaveLength(1);
            expect(String(matchingWarnings[0][0])).toContain('https://evil.example.com');
            expect(String(matchingWarnings[0][0])).toContain('MJ_EXPLORER_URL');
            expect(String(matchingWarnings[0][0])).toContain('cors.allowedOrigins');

            // Production / explicit allowlist still rejects unallowlisted localhost ports without falling through to '*'
            const prodLocalhost = await fetch(`http://127.0.0.1:${prodPort}/oauth/connected-accounts/google/start`, {
                method: 'OPTIONS',
                headers: { Origin: 'http://localhost:4285', 'Access-Control-Request-Method': 'POST' },
            });
            expect(prodLocalhost.status).toBe(403);
            expect(prodLocalhost.headers.get('access-control-allow-origin')).toBeNull();
            expect(prodLocalhost.headers.get('access-control-allow-credentials')).toBeNull();
        } finally {
            devServer.close();
            prodServer.close();
            warnSpy.mockRestore();
        }
    });

    it('threads AllowAnyLoopbackOrigin consistently through /start, /callback postMessage TargetOrigin, and /complete', async () => {
        const { store } = buildMockStore();
        const mockFetch = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url === 'https://oauth2.googleapis.com/token') {
                return new Response(
                    JSON.stringify({ access_token: 'loop-tok', refresh_token: 'loop-ref', expires_in: 3600 }),
                    { status: 200 }
                );
            }
            if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') {
                return new Response(
                    JSON.stringify({ id: 'goog-loop-1', email: 'alice@gmail.com', verified_email: true }),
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
            AllowedFrontendOrigins: [],
            AllowAnyLoopbackOrigin: true,
            RateLimits: { Callback: { enabled: false }, Authenticated: { enabled: false } },
        });
        const app = express();
        app.use(express.json());
        app.use('/oauth/connected-accounts', routers.PublicRouter);
        app.use(
            '/oauth/connected-accounts',
            (req: Request, _res: Response, next: NextFunction) => {
                (req as Request & { mjUser?: UserInfo }).mjUser = aliceUser;
                next();
            },
            routers.AuthenticatedRouter
        );
        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const { port } = server.address() as AddressInfo;
            const base = `http://127.0.0.1:${port}/oauth/connected-accounts`;

            // Non-loopback origin rejected at /start even with AllowAnyLoopbackOrigin: true
            const evilStart = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
                body: JSON.stringify({ origin: 'https://evil.example.com' }),
            });
            expect(evilStart.status).toBe(400);

            // Arbitrary loopback dev port succeeds end-to-end across /start -> /callback -> /complete
            const startRes = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4285' },
                body: JSON.stringify({ origin: 'http://localhost:4285' }),
            });
            expect(startRes.status).toBe(200);
            const cookiePair = extractCookiePair(startRes);
            const startJson = (await startRes.json()) as { authorizeUrl: string };
            const state = new URL(startJson.authorizeUrl).searchParams.get('state') ?? '';

            const cbRes = await fetch(`${base}/google/callback?code=loop-code&state=${encodeURIComponent(state)}`, {
                headers: { Cookie: cookiePair },
            });
            expect(cbRes.status).toBe(200);
            const cbHtml = await cbRes.text();
            expect(cbHtml).toContain('pending_completion');
            expect(cbHtml).toContain('var targetOrigin = "http:\\u002f\\u002flocalhost:4285"');

            const completeRes = await fetch(`${base}/google/complete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4285' },
                body: JSON.stringify({ code: 'loop-code', state }),
            });
            expect(completeRes.status).toBe(200);
            expect(((await completeRes.json()) as { success: boolean }).success).toBe(true);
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
                ResolveAccountType: vi.fn(async () => {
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
        // Custom metadata-driven type verifies against trusted DB OAuthConfig.authorizeUrl template
        expect(
            BuildSanitizedProviderAuthorizeRedirectUrl(
                'salesforce',
                'https://login.salesforce.com/services/oauth2/authorize?client_id=sf1&state=abc',
                'https://login.salesforce.com/services/oauth2/authorize'
            )
        ).toBe('https://login.salesforce.com/services/oauth2/authorize?client_id=sf1&state=abc');
        expect(
            BuildSanitizedProviderAuthorizeRedirectUrl(
                'salesforce',
                'https://evil.example/services/oauth2/authorize?client_id=sf1',
                'https://login.salesforce.com/services/oauth2/authorize'
            )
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

        // 3. Launch ticket AES-256-GCM AEAD envelope
        const ticket = SealSignedLaunchTicket({
            HmacSecretOverride: TEST_HMAC_SECRET,
            UserId: aliceUser.ID,
            Slug: 'google',
            Nonce: 'launch-gcm-1',
            ExpiresAtMs: nowMs + 60_000,
            AuthorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc',
            BrowserBindingValue: cbPair.Nonce,
        });
        const openedTicket = OpenAndVerifySignedLaunchTicket({
            HmacSecretOverride: TEST_HMAC_SECRET,
            RawTicket: truncateGcmTag(ticket),
            ExpectedSlug: 'google',
            NowMs: nowMs,
        });
        expect(openedTicket.Ok).toBe(false);
    });
});

describe('Incremental OAuth Consent (requestedScopes)', () => {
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

    it('rejects disallowed or malformed requestedScopes with HTTP 400 invalid_scopes', async () => {
        const { store } = buildMockStore();
        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const routers = CreateUserConnectedAccountOAuthRouters({
            Service: service,
            AllowedFrontendOrigins: ['http://localhost:4201'],
        });
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            (req as express.Request & { mjUser?: UserInfo }).mjUser = aliceUser;
            next();
        });
        app.use('/oauth/connected-accounts', routers.AuthenticatedRouter);

        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const port = (server.address() as AddressInfo).port;
            const base = `http://127.0.0.1:${port}/oauth/connected-accounts`;

            // 1. Disallowed arbitrary scope rejected with 400 invalid_scopes
            const disallowedRes = await fetch(`${base}/microsoft365/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4201' },
                body: JSON.stringify({
                    origin: 'http://localhost:4201',
                    requestedScopes: ['Mail.ReadWrite', 'Directory.ReadWrite.All'],
                }),
            });
            expect(disallowedRes.status).toBe(400);
            const disallowedBody = (await disallowedRes.json()) as { errorCode?: string };
            expect(disallowedBody.errorCode).toBe('invalid_scopes');

            // 2. Non-array requestedScopes rejected with 400 invalid_scopes
            const badTypeRes = await fetch(`${base}/google/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4201' },
                body: JSON.stringify({
                    origin: 'http://localhost:4201',
                    requestedScopes: 'https://www.googleapis.com/auth/gmail.modify',
                }),
            });
            expect(badTypeRes.status).toBe(400);
            const badTypeBody = (await badTypeRes.json()) as { errorCode?: string };
            expect(badTypeBody.errorCode).toBe('invalid_scopes');

            // 3. Empty requestedScopes: [] rejected with 400 invalid_scopes
            const emptyArrRes = await fetch(`${base}/microsoft365/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4201' },
                body: JSON.stringify({
                    origin: 'http://localhost:4201',
                    requestedScopes: [],
                }),
            });
            expect(emptyArrRes.status).toBe(400);
            const emptyArrBody = (await emptyArrRes.json()) as { errorCode?: string };
            expect(emptyArrBody.errorCode).toBe('invalid_scopes');

            // 4. Legacy scopes string with ANY disallowed scope rejected with 400 invalid_scopes
            const badLegacyRes = await fetch(`${base}/microsoft365/start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4201' },
                body: JSON.stringify({
                    origin: 'http://localhost:4201',
                    scopes: 'Mail.ReadWrite Directory.ReadWrite.All',
                }),
            });
            expect(badLegacyRes.status).toBe(400);
            const badLegacyBody = (await badLegacyRes.json()) as { errorCode?: string };
            expect(badLegacyBody.errorCode).toBe('invalid_scopes');
        } finally {
            server.close();
        }
    });

    it('unions existing + requested scopes and sets provider-specific incremental consent params (Google & Microsoft 365)', async () => {
        const { store } = buildMockStore();
        store.GetExistingGrantedScopes = vi.fn(async (_userId: string, typeId: string) => {
            if (typeId === GOOGLE_TYPE.ID) {
                return 'openid email https://www.googleapis.com/auth/meetings.space.readonly';
            }
            if (typeId === M365_TYPE.ID) {
                return 'openid profile User.Read OnlineMeetings.ReadWrite';
            }
            return null;
        });

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
        });

        // Google incremental consent: include_granted_scopes=true + prompt=consent + unioned scopes
        const googleStart = await service.StartConnectFlow('google', aliceUser, {
            Origin: 'http://localhost:4201',
            RequestedScopes: [
                'https://www.googleapis.com/auth/gmail.modify',
                'https://www.googleapis.com/auth/calendar.events',
            ],
        });
        const googleUrl = new URL(googleStart.AuthorizeUrl);
        expect(googleUrl.searchParams.get('include_granted_scopes')).toBe('true');
        expect(googleUrl.searchParams.get('prompt')).toBe('consent');
        const googleScopes = (googleUrl.searchParams.get('scope') ?? '').split(' ');
        expect(googleScopes).toContain('https://www.googleapis.com/auth/meetings.space.readonly');
        expect(googleScopes).toContain('https://www.googleapis.com/auth/gmail.modify');
        expect(googleScopes).toContain('https://www.googleapis.com/auth/calendar.events');

        // Microsoft 365 incremental consent: keeps prompt=select_account (never forces prompt=consent,
        // which breaks admin-consented Entra apps in restricted tenants) + unioned existing + requested scopes
        const m365Start = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'http://localhost:4201',
            RequestedScopes: ['Mail.ReadWrite', 'Calendars.ReadWrite'],
        });
        const m365Url = new URL(m365Start.AuthorizeUrl);
        expect(m365Url.searchParams.get('prompt')).toBe('select_account');
        const m365Scopes = (m365Url.searchParams.get('scope') ?? '').split(' ');
        expect(m365Scopes).toContain('OnlineMeetings.ReadWrite');
        expect(m365Scopes).toContain('Mail.ReadWrite');
        expect(m365Scopes).toContain('Calendars.ReadWrite');
    });

    it('persists updated GrantedScopes on CompleteConnectFlow and returns them on POST /:typeCode/complete', async () => {
        const upsertedInputs: PersistedConnectedAccountTokenInput[] = [];
        const { store } = buildMockStore({
            UpsertConnectedAccountAndToken: vi.fn(async (input: PersistedConnectedAccountTokenInput) => {
                upsertedInputs.push(input);
                return { ConnectedAccountId: 'acct-upgraded-1' };
            }),
        });
        store.GetExistingGrantedScopes = vi.fn(async () => 'openid profile User.Read Mail.Read');

        const fetchMock = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.includes('/token')) {
                return new Response(
                    JSON.stringify({
                        access_token: 'new-upgraded-token',
                        refresh_token: 'new-refresh-token',
                        token_type: 'Bearer',
                        expires_in: 3600,
                        scope: 'openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({
                    id: 'ext-user-1',
                    mail: 'alice@company.com',
                    displayName: 'Alice Executive',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: fetchMock,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const routers = CreateUserConnectedAccountOAuthRouters({
            Service: service,
            AllowedFrontendOrigins: ['http://localhost:4201'],
        });
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            (req as express.Request & { mjUser?: UserInfo }).mjUser = aliceUser;
            next();
        });
        app.use('/oauth/connected-accounts', routers.AuthenticatedRouter);

        const started = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'http://localhost:4201',
            RequestedScopes: ['Mail.ReadWrite'],
        });

        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const port = (server.address() as AddressInfo).port;
            const completeRes = await fetch(
                `http://127.0.0.1:${port}/oauth/connected-accounts/microsoft365/complete`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4201' },
                    body: JSON.stringify({ code: 'auth-code-123', state: started.State }),
                }
            );
            expect(completeRes.status).toBe(200);
            const completeBody = (await completeRes.json()) as {
                success?: boolean;
                grantedScopes?: string;
                connectedAccountId?: string;
            };
            expect(completeBody.success).toBe(true);
            expect(completeBody.connectedAccountId).toBe('acct-upgraded-1');
            expect(completeBody.grantedScopes).toContain('Mail.ReadWrite');
            expect(upsertedInputs).toHaveLength(1);
            expect(upsertedInputs[0].GrantedScopes).toContain('Mail.ReadWrite');
        } finally {
            server.close();
        }
    });

    it('preserves RequestedScopes across replica restarts via HMAC-signed state and NEVER downgrades existing GrantedScopes on /complete', async () => {
        const upsertedInputs: PersistedConnectedAccountTokenInput[] = [];
        const { store } = buildMockStore({
            UpsertConnectedAccountAndToken: vi.fn(async (input: PersistedConnectedAccountTokenInput) => {
                upsertedInputs.push(input);
                return { ConnectedAccountId: 'acct-multi-replica-1' };
            }),
        });
        store.GetExistingGrantedScopes = vi.fn(
            async () => 'openid profile User.Read OnlineMeetings.ReadWrite'
        );

        // Replica A starts the incremental consent flow
        const replicaA = new UserConnectedAccountOAuthService({
            Store: store,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const started = await replicaA.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'http://localhost:4201',
            RequestedScopes: ['Mail.ReadWrite'],
        });

        // Replica B has a completely empty in-memory pendingFlows map and token endpoint returns ONLY the newly added scope
        const fetchPartialScope = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.includes('/token')) {
                return new Response(
                    JSON.stringify({
                        access_token: 'tok-replica-b',
                        refresh_token: 'rt-replica-b',
                        token_type: 'Bearer',
                        expires_in: 3600,
                        scope: 'Mail.ReadWrite',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({ id: 'ext-1', mail: 'alice@company.com', displayName: 'Alice' }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as unknown as typeof fetch;

        const replicaB = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: fetchPartialScope,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const completed = await replicaB.CompleteConnectFlow('microsoft365', aliceUser, 'code-rb', started.State);
        expect(completed.Success).toBe(true);
        const grantedList = (completed.GrantedScopes ?? '').split(' ');
        expect(grantedList).toContain('OnlineMeetings.ReadWrite');
        expect(grantedList).toContain('Mail.ReadWrite');
        expect(upsertedInputs[0].GrantedScopes).toContain('OnlineMeetings.ReadWrite');
        expect(upsertedInputs[0].GrantedScopes).toContain('Mail.ReadWrite');

        // Also test when token endpoint omits `scope` completely on replica B: RequestedScopes from HMAC state is preserved!
        const startedNoScope = await replicaA.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'http://localhost:4201',
            RequestedScopes: ['Calendars.ReadWrite'],
        });
        const fetchNoScope = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.includes('/token')) {
                return new Response(
                    JSON.stringify({
                        access_token: 'tok-noscope',
                        refresh_token: 'rt-noscope',
                        token_type: 'Bearer',
                        expires_in: 3600,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({ id: 'ext-1', mail: 'alice@company.com', displayName: 'Alice' }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as unknown as typeof fetch;

        const replicaC = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: fetchNoScope,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const completedNoScope = await replicaC.CompleteConnectFlow(
            'microsoft365',
            aliceUser,
            'code-rc',
            startedNoScope.State
        );
        expect(completedNoScope.Success).toBe(true);
        expect(completedNoScope.GrantedScopes).toContain('Calendars.ReadWrite');
        expect(completedNoScope.GrantedScopes).toContain('OnlineMeetings.ReadWrite');

        // Stripping or tampering the AES-256-GCM sealed scope segment MUST fail closed with invalid_state_signature
        const stateParts = startedNoScope.State.split('.');
        expect(stateParts).toHaveLength(3);
        const strippedState = `${stateParts[0]}.${stateParts[1]}`;
        const strippedRes = await replicaC.CompleteConnectFlow('microsoft365', aliceUser, 'code-strip', strippedState);
        expect(strippedRes.Success).toBe(false);
        expect(strippedRes.ErrorCode).toBe('invalid_state_signature');

        const tamperedScopeState = `${stateParts[0]}.${stateParts[1]}.${stateParts[2].slice(0, -2)}XX`;
        const tamperedScopeRes = await replicaC.CompleteConnectFlow(
            'microsoft365',
            aliceUser,
            'code-tamper',
            tamperedScopeState
        );
        expect(tamperedScopeRes.Success).toBe(false);
        expect(tamperedScopeRes.ErrorCode).toBe('invalid_state_signature');
    });

    it('accepts Teams/Google/Slack/Zoom chat & transcript scopes via explicit Scopes, keeps prompt=select_account on M365 reconnect/expansion while preserving prompt=consent on Google, and respects unchecked scopes on /complete', async () => {
        const upsertedInputs: PersistedConnectedAccountTokenInput[] = [];
        const { store } = buildMockStore({
            UpsertConnectedAccountAndToken: vi.fn(async (input: PersistedConnectedAccountTokenInput) => {
                upsertedInputs.push(input);
                return { ConnectedAccountId: 'acct-m365-reconnected' };
            }),
        });
        store.GetExistingGrantedScopes = vi.fn(
            async () => 'openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite ChannelMessage.Read.All'
        );

        const fetchMock = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.includes('/token')) {
                return new Response(
                    JSON.stringify({
                        access_token: 'tok-reconnected',
                        refresh_token: 'rt-reconnected',
                        token_type: 'Bearer',
                        expires_in: 3600,
                        scope: 'openid profile email offline_access User.Read Mail.ReadWrite Chat.Read',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({
                    id: 'ext-user-1',
                    userPrincipalName: 'alice@contoso.com',
                    displayName: 'Alice Executive',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: fetchMock,
            HmacSecret: TEST_HMAC_SECRET,
        });

        // 1. Fresh connect with default scopes keeps prompt=select_account
        const freshDefault = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'http://localhost:4201',
        });
        expect(new URL(freshDefault.AuthorizeUrl).searchParams.get('prompt')).toBe('select_account');

        // 2. Fresh connect requesting Teams channels, chats & transcripts beyond defaultScopes keeps prompt=select_account
        // (Entra ID v2 honors admin consent and only prompts when a scope truly lacks consent)
        const expandedConnect = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'http://localhost:4201',
            Scopes: 'openid profile email offline_access User.Read Mail.ReadWrite Files.Read.All Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All Chat.Read OnlineMeetings.ReadWrite OnlineMeetingTranscript.Read.All',
        });
        const expandedUrl = new URL(expandedConnect.AuthorizeUrl);
        expect(expandedUrl.searchParams.get('prompt')).toBe('select_account');
        const expandedScopeTokens = (expandedUrl.searchParams.get('scope') ?? '').split(' ');
        expect(expandedScopeTokens).toEqual(
            expect.arrayContaining([
                'Files.Read.All',
                'Team.ReadBasic.All',
                'Channel.ReadBasic.All',
                'ChannelMessage.Read.All',
                'Chat.Read',
                'OnlineMeetings.ReadWrite',
                'OnlineMeetingTranscript.Read.All',
            ])
        );

        // 3. Reconnecting an existing M365 account (AccountId set) keeps prompt=select_account (never forces prompt=consent)
        const reconnectStart = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'http://localhost:4201',
            AccountId: 'acct-m365-reconnected',
            Scopes: 'openid profile email offline_access User.Read Mail.ReadWrite Chat.Read',
        });
        const reconnectUrl = new URL(reconnectStart.AuthorizeUrl);
        expect(reconnectUrl.searchParams.get('prompt')).toBe('select_account');
        expect(reconnectUrl.searchParams.get('scope')).not.toContain('ChannelMessage.Read.All');

        // Completing explicit-scope reconnect replaces GrantedScopes cleanly (unchecked ChannelMessage.Read.All is NOT re-added)
        const completed = await service.CompleteConnectFlow('microsoft365', aliceUser, 'code-reconn', reconnectStart.State);
        expect(completed.Success).toBe(true);
        expect(completed.GrantedScopes).toContain('Chat.Read');
        expect(completed.GrantedScopes).not.toContain('ChannelMessage.Read.All');
        expect(upsertedInputs[0].GrantedScopes).not.toContain('ChannelMessage.Read.All');

        // 4. Slack private/DM scopes & Zoom cloud_recording:read & Google Chat/Meet scopes are permitted by canonical allowlist
        const slackStart = await service.StartConnectFlow('slack', aliceUser, {
            Origin: 'http://localhost:4201',
            Scopes: 'channels:read channels:history groups:read groups:history im:read im:history mpim:read mpim:history users:read',
        });
        const slackUserScopes = (new URL(slackStart.AuthorizeUrl).searchParams.get('user_scope') ?? '').split(',');
        expect(slackUserScopes).toEqual(expect.arrayContaining(['groups:read', 'groups:history', 'im:read', 'im:history', 'mpim:read', 'mpim:history']));

        const zoomStart = await service.StartConnectFlow('zoom', aliceUser, {
            Origin: 'http://localhost:4201',
            Scopes: 'user:read meeting:read meeting:write cloud_recording:read',
        });
        expect((new URL(zoomStart.AuthorizeUrl).searchParams.get('scope') ?? '').split(' ')).toContain('cloud_recording:read');

        const googleChatStart = await service.StartConnectFlow('google', aliceUser, {
            Origin: 'http://localhost:4201',
            Scopes: 'openid email profile https://www.googleapis.com/auth/meetings.space.readonly https://www.googleapis.com/auth/chat.spaces.readonly https://www.googleapis.com/auth/chat.messages.readonly https://www.googleapis.com/auth/chat.memberships.readonly',
        });
        const googleChatUrl = new URL(googleChatStart.AuthorizeUrl);
        expect(googleChatUrl.searchParams.get('prompt')).toBe('consent');
        const googleChatScopes = (googleChatUrl.searchParams.get('scope') ?? '').split(' ');
        expect(googleChatScopes).toEqual(
            expect.arrayContaining([
                'https://www.googleapis.com/auth/meetings.space.readonly',
                'https://www.googleapis.com/auth/chat.spaces.readonly',
                'https://www.googleapis.com/auth/chat.messages.readonly',
                'https://www.googleapis.com/auth/chat.memberships.readonly',
            ])
        );

        // Google reconnect & scope expansion still force prompt=consent even when base extraAuthorizeParams omits it
        const googleNoPromptType: ConnectedAccountTypeDescriptor = {
            ...GOOGLE_TYPE,
            OAuthConfig: {
                ...GOOGLE_TYPE.OAuthConfig!,
                extraAuthorizeParams: { access_type: 'offline' },
            },
        };
        const { store: googleStore } = buildMockStore([googleNoPromptType]);
        const googleService = new UserConnectedAccountOAuthService({
            Store: googleStore,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const googleReconnect = await googleService.StartConnectFlow('google', aliceUser, {
            Origin: 'http://localhost:4201',
            AccountId: 'acct-google-1',
        });
        expect(new URL(googleReconnect.AuthorizeUrl).searchParams.get('prompt')).toBe('consent');
        const googleExpanded = await googleService.StartConnectFlow('google', aliceUser, {
            Origin: 'http://localhost:4201',
            Scopes: 'openid email profile https://www.googleapis.com/auth/meetings.space.readonly',
        });
        expect(new URL(googleExpanded.AuthorizeUrl).searchParams.get('prompt')).toBe('consent');

        // 5. ListProviderAvailability exposes DefaultScopes for wizard pre-selection
        const availability = await service.ListProviderAvailability();
        const m365Avail = availability.find((item) => item.Code === 'microsoft365');
        expect(m365Avail?.DefaultScopes).toContain('Mail.ReadWrite');
    });

    it('end-to-end StartConnectFlow -> VerifyCallbackState -> CompleteConnectFlow succeeds for Teams-only scopes under UtilityMailboxesOnly without injecting mailbox scopes', async () => {
        const upsertedInputs: PersistedConnectedAccountTokenInput[] = [];
        const m365WithTeams: ConnectedAccountTypeDescriptor = {
            ...M365_TYPE,
            OAuthConfig: {
                ...M365_TYPE.OAuthConfig!,
                availableScopes: [
                    { scope: 'User.Read', label: 'Profile' },
                    { scope: 'Mail.ReadWrite', label: 'Mail' },
                    { scope: 'Calendars.ReadWrite', label: 'Calendar' },
                    { scope: 'Team.ReadBasic.All', label: 'Teams Directory' },
                    { scope: 'ChannelMessage.Read.All', label: 'Teams Channels' },
                    { scope: 'Chat.Read', label: 'Teams Chats' },
                ],
            },
        };
        const policyValidate = vi.fn(async (params: { Provider: string; Phase: 'start' | 'complete'; RequestedScopes?: string | readonly string[] | null }) => {
            if (params.Provider === 'Microsoft 365' && !AreScopesNonMailboxOnly(params.RequestedScopes)) {
                return {
                    Allowed: false,
                    ErrorCode: 'provider_unavailable',
                    ErrorMessage: 'Personal delegated OAuth connections are disabled by organization policy.',
                };
            }
            return { Allowed: true };
        });
        const { store } = buildMockStore({
            ListAccountTypes: vi.fn(async () => [m365WithTeams]),
            ResolveAccountType: vi.fn(async (id: string) =>
                id.toLowerCase() === 'microsoft365' || id === m365WithTeams.Name || id === m365WithTeams.ID ? m365WithTeams : null
            ),
            ValidateConnectPolicy: policyValidate,
            // Simulate a legacy connected account that previously held mailbox scopes before UtilityMailboxesOnly was enabled
            GetExistingGrantedScopes: vi.fn(async () => 'openid profile User.Read Mail.ReadWrite Calendars.ReadWrite'),
            UpsertConnectedAccountAndToken: vi.fn(async (input: PersistedConnectedAccountTokenInput) => {
                upsertedInputs.push(input);
                return { ConnectedAccountId: 'acct-teams-utility-mode' };
            }),
        });

        let upstreamReturnedScope =
            'openid profile email offline_access User.Read Team.ReadBasic.All ChannelMessage.Read.All Chat.Read';
        const fetchMock = vi.fn(async (input: string | URL | Request) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            if (url.includes('/token')) {
                return new Response(
                    JSON.stringify({
                        access_token: 'tok-teams-only',
                        refresh_token: 'rt-teams-only',
                        token_type: 'Bearer',
                        expires_in: 3600,
                        scope: upstreamReturnedScope,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response(
                JSON.stringify({
                    id: 'ext-user-teams',
                    userPrincipalName: 'alice@contoso.com',
                    displayName: 'Alice Executive',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as unknown as typeof fetch;

        const service = new UserConnectedAccountOAuthService({
            Store: store,
            FetchFn: fetchMock,
            HmacSecret: TEST_HMAC_SECRET,
        });

        // Default mailbox connect without non-mailbox scopes is still blocked
        await expect(
            service.StartConnectFlow('microsoft365', aliceUser, { Origin: 'http://localhost:4201' })
        ).rejects.toMatchObject({ HttpStatus: 403, ErrorCode: 'provider_unavailable' });

        // Incremental Teams-only connect succeeds end-to-end without injecting Mail.ReadWrite / Calendars.ReadWrite
        const started = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'http://localhost:4201',
            RequestedScopes: ['Team.ReadBasic.All', 'ChannelMessage.Read.All', 'Chat.Read'],
        });
        const authUrlScopes = (new URL(started.AuthorizeUrl).searchParams.get('scope') ?? '').split(' ');
        expect(authUrlScopes).toEqual(
            expect.arrayContaining(['openid', 'profile', 'email', 'offline_access', 'User.Read', 'Team.ReadBasic.All', 'ChannelMessage.Read.All', 'Chat.Read'])
        );
        expect(authUrlScopes).not.toContain('Mail.ReadWrite');
        expect(authUrlScopes).not.toContain('Calendars.ReadWrite');

        const verified = await service.VerifyCallbackState('microsoft365', started.State, started.BrowserBindingNonce);
        expect(verified.Ok).toBe(true);

        const completed = await service.CompleteConnectFlow('microsoft365', aliceUser, 'code-teams-ok', started.State);
        expect(completed.Success).toBe(true);
        expect(completed.ConnectedAccountId).toBe('acct-teams-utility-mode');
        expect(completed.GrantedScopes).toContain('Team.ReadBasic.All');
        expect(completed.GrantedScopes).toContain('ChannelMessage.Read.All');
        expect(completed.GrantedScopes).toContain('Chat.Read');
        expect(completed.GrantedScopes).not.toContain('Mail.ReadWrite');
        expect(completed.GrantedScopes).not.toContain('Calendars.ReadWrite');
        expect(upsertedInputs[0].GrantedScopes).not.toContain('Mail.ReadWrite');

        // Fail closed on completion if upstream token response unexpectedly returns a mailbox scope
        upstreamReturnedScope = 'openid profile User.Read Mail.ReadWrite Team.ReadBasic.All';
        const started2 = await service.StartConnectFlow('microsoft365', aliceUser, {
            Origin: 'http://localhost:4201',
            RequestedScopes: ['Team.ReadBasic.All'],
        });
        const blockedComplete = await service.CompleteConnectFlow('microsoft365', aliceUser, 'code-mail-leak', started2.State);
        expect(blockedComplete.Success).toBe(false);
        expect(blockedComplete.StatusCode).toBe(403);
        expect(upsertedInputs).toHaveLength(1);
    });

    it('ListProviderAvailability exposes M365 with ONLY non-mailbox scopes under UtilityMailboxesOnly, while staying hidden when delegated OAuth is disabled or provider inactive', async () => {
        const m365WithTeams: ConnectedAccountTypeDescriptor = {
            ...M365_TYPE,
            OAuthConfig: {
                ...M365_TYPE.OAuthConfig!,
                availableScopes: [
                    { scope: 'User.Read', label: 'Profile' },
                    { scope: 'Mail.ReadWrite', label: 'Mail' },
                    { scope: 'Calendars.ReadWrite', label: 'Calendar' },
                    { scope: 'Team.ReadBasic.All', label: 'Teams Directory' },
                    { scope: 'ChannelMessage.Read.All', label: 'Teams Channels' },
                    { scope: 'Chat.Read', label: 'Teams Chats' },
                ],
            },
        };

        // 1. UtilityMailboxesOnly: full connect denied, non-mailbox chat scopes allowed
        const utilityStore = buildMockStore({
            ListAccountTypes: vi.fn(async () => [m365WithTeams]),
            ValidateConnectPolicy: vi.fn(async ({ RequestedScopes }) => ({
                Allowed: AreScopesNonMailboxOnly(RequestedScopes),
                ErrorCode: 'provider_unavailable',
            })),
        }).store;
        const utilityService = new UserConnectedAccountOAuthService({
            Store: utilityStore,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const utilityAvailability = await utilityService.ListProviderAvailability();
        const m365Utility = utilityAvailability.find((item) => item.Code === 'microsoft365');
        expect(m365Utility?.EnabledForOrg).toBe(true);
        expect(m365Utility?.PolicyAllowed).toBe(true);
        expect(m365Utility?.PolicyBlockedReason).toBeNull();
        expect(m365Utility?.Available).toBe(true);
        const utilityAvailScopes = (m365Utility?.AvailableScopes ?? []).map((s) => s.scope);
        expect(utilityAvailScopes).toEqual(['User.Read', 'Team.ReadBasic.All', 'ChannelMessage.Read.All', 'Chat.Read']);
        expect(utilityAvailScopes).not.toContain('Mail.ReadWrite');
        expect(utilityAvailScopes).not.toContain('Calendars.ReadWrite');
        expect(m365Utility?.DefaultScopes).toBe('openid profile email offline_access User.Read');

        // 2. Hard org policy disable (AllowUserDelegatedOAuth = false): preserves EnabledForOrg=true on the connector row
        // while marking PolicyAllowed=false, Available=false, and surfacing the sanitized PolicyBlockedReason.
        const disabledStore = buildMockStore({
            ListAccountTypes: vi.fn(async () => [m365WithTeams]),
            ValidateConnectPolicy: vi.fn(async () => ({
                Allowed: false,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: "Personal delegated OAuth is disabled on Communication Provider 'Microsoft Graph'.",
            })),
        }).store;
        const disabledService = new UserConnectedAccountOAuthService({
            Store: disabledStore,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const disabledAvailability = await disabledService.ListProviderAvailability();
        const m365Disabled = disabledAvailability.find((item) => item.Code === 'microsoft365');
        expect(m365Disabled?.EnabledForOrg).toBe(true);
        expect(m365Disabled?.PolicyAllowed).toBe(false);
        expect(m365Disabled?.Available).toBe(false);
        expect(m365Disabled?.PolicyBlockedReason).toContain(
            "Personal delegated OAuth is disabled on Communication Provider 'Microsoft Graph'."
        );

        // Verify GET /providers HTTP endpoint exposes enabledForOrg, policyAllowed, available, and policyBlockedReason cleanly
        const routers = CreateUserConnectedAccountOAuthRouters({
            Service: disabledService,
            AllowedFrontendOrigins: ['http://localhost:4285'],
            RateLimits: { Callback: { enabled: false }, Authenticated: { enabled: false } },
        });
        const app = express();
        app.use(
            '/oauth/connected-accounts',
            (req: Request, _res: Response, next: NextFunction) => {
                (req as Request & { mjUser?: UserInfo }).mjUser = aliceUser;
                next();
            },
            routers.AuthenticatedRouter
        );
        const server = app.listen(0, '127.0.0.1');
        try {
            await new Promise<void>((resolve) => server.once('listening', () => resolve()));
            const { port } = server.address() as AddressInfo;
            const res = await fetch(`http://127.0.0.1:${port}/oauth/connected-accounts/providers`);
            expect(res.status).toBe(200);
            const payload = (await res.json()) as {
                providers: Array<{
                    code: string;
                    enabledForOrg: boolean;
                    policyAllowed: boolean;
                    policyBlockedReason: string | null;
                    available: boolean;
                }>;
            };
            const m365Row = payload.providers.find((p) => p.code === 'microsoft365');
            expect(m365Row).toMatchObject({
                code: 'microsoft365',
                enabledForOrg: true,
                policyAllowed: false,
                available: false,
            });
            expect(m365Row?.policyBlockedReason).toContain(
                "Personal delegated OAuth is disabled on Communication Provider 'Microsoft Graph'."
            );
        } finally {
            server.close();
        }

        // 2b. Connector disabled at org level (IsEnabledForOrg = false) reports PolicyAllowed = true, PolicyBlockedReason = null,
        // and Available = false so enabling it never falsely flashes a communication-provider policy block.
        const orgOffStore = buildMockStore({
            ListAccountTypes: vi.fn(async () => [{ ...m365WithTeams, IsEnabledForOrg: false }]),
            ValidateConnectPolicy: vi.fn(async () => ({
                Allowed: false,
                ErrorCode: 'provider_unavailable',
                ErrorMessage: 'This connected account type is not enabled for your organization.',
            })),
        }).store;
        const orgOffService = new UserConnectedAccountOAuthService({
            Store: orgOffStore,
            HmacSecret: TEST_HMAC_SECRET,
        });
        const orgOffAvailability = await orgOffService.ListProviderAvailability();
        const m365OrgOff = orgOffAvailability.find((item) => item.Code === 'microsoft365');
        expect(m365OrgOff?.EnabledForOrg).toBe(false);
        expect(m365OrgOff?.PolicyAllowed).toBe(true);
        expect(m365OrgOff?.PolicyBlockedReason).toBeNull();
        expect(m365OrgOff?.Available).toBe(false);

        // 3. Inactive account type row (Status !== 'Active') is excluded completely
        const inactiveStore = buildMockStore({
            ListAccountTypes: vi.fn(async () => [{ ...m365WithTeams, Status: 'Inactive' as const }]),
            ValidateConnectPolicy: vi.fn(async () => ({ Allowed: true })),
        }).store;
        const inactiveService = new UserConnectedAccountOAuthService({
            Store: inactiveStore,
            HmacSecret: TEST_HMAC_SECRET,
        });
        expect(await inactiveService.ListProviderAvailability()).toHaveLength(0);
    });

    it('includes User.ReadBasic.All, shared-mailbox, and Teams delegated scopes in Microsoft 365 OAuth catalog, canonical scope allowlist, incremental consent, and UtilityMailboxesOnly non-mailbox filter', () => {
        const m365Catalog = CONNECTED_ACCOUNT_PROVIDER_CATALOG.find((item) => item.Slug === 'microsoft365');
        expect(m365Catalog?.DefaultScopes.split(' ')).toContain('User.ReadBasic.All');
        const expectedScopes = [
            'User.ReadBasic.All',
            'Mail.ReadWrite.Shared',
            'Mail.Send.Shared',
            'ChannelMessage.Send',
            'Chat.ReadWrite',
            'ChatMessage.Send',
        ];
        for (const scope of expectedScopes) {
            expect(m365Catalog?.AvailableScopes).toContain(scope);
            expect(CANONICAL_PROVIDER_SCOPE_ALLOWLIST['microsoft365']).toContain(scope);
        }

        const incremental = ResolveIncrementalOAuthScopes({
            TypeCode: 'microsoft365',
            DefaultScopes: m365Catalog?.DefaultScopes,
            ExistingGrantedScopes: 'openid profile email offline_access User.Read User.ReadBasic.All Mail.ReadWrite Chat.Read',
            RequestedScopes: ['ChatMessage.Send', 'Chat.ReadWrite', 'ChannelMessage.Send', 'Mail.ReadWrite.Shared', 'Mail.Send.Shared'],
        });
        const incrementalTokens = incremental.split(' ');
        for (const scope of expectedScopes) {
            expect(incrementalTokens).toContain(scope);
        }

        const requested = ResolveRequestedOAuthScopes(
            {
                TypeCode: 'microsoft365',
                DefaultScopes: m365Catalog?.DefaultScopes,
            },
            'openid profile email offline_access User.Read User.ReadBasic.All Chat.Read Chat.ReadWrite ChatMessage.Send ChannelMessage.Send'
        );
        expect(requested.split(' ')).toContain('ChatMessage.Send');
        expect(requested.split(' ')).toContain('User.ReadBasic.All');
        expect(
            AreScopesNonMailboxOnly([
                'openid',
                'profile',
                'User.Read',
                'User.ReadBasic.All',
                'Chat.Read',
                'Chat.ReadWrite',
                'ChatMessage.Send',
                'ChannelMessage.Send',
            ])
        ).toBe(true);
        expect(AreScopesNonMailboxOnly(['User.Read', 'Mail.ReadWrite.Shared'])).toBe(false);
        expect(AreScopesNonMailboxOnly(['User.Read', 'Mail.Send.Shared'])).toBe(false);
    });
});
