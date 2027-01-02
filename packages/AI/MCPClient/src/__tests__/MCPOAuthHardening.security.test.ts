/**
 * @fileoverview Security regression tests for F-11 (MCP OAuth Hardening) in @memberjunction/ai-mcp-client:
 * - Single-use atomic Pending state consumption (replay & TOCTOU race prevention)
 * - PKCE CodeVerifier AEAD sealing + S256 verification + consumption wiping
 * - Owner-bound UserOAuth3LO: / ownerUserId token storage & cross-user refusal
 * - SSRF-safe HTTPS fetch (URL validation, DNS-rebinding rejection, 3xx redirect blocking, no raw errorBody echo)
 * - Strict FrontendCallbackUrl / redirect_uri validation (no javascript:, no wildcard '*')
 * - UUID validation & SQL escaping on ExtraFilter IDs
 */

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SYSTEM_USER_ID, WellKnownUserSource, type UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';

interface AuthStateRow {
    ID: string;
    MCPServerConnectionID: string;
    UserID: string;
    StateParameter: string;
    CodeVerifier: string;
    CodeChallenge: string;
    RedirectURI: string;
    RequestedScopes: string | null;
    Status: 'Pending' | 'Completed' | 'Failed' | 'Expired';
    AuthorizationURL: string;
    ErrorCode: string | null;
    ErrorDescription: string | null;
    InitiatedAt: Date;
    ExpiresAt: Date;
    CompletedAt: Date | null;
    FrontendReturnURL: string | null;
}

const { mockDb } = vi.hoisted(() => ({
    mockDb: {
        authStates: new Map<string, AuthStateRow>(),
        storedCredentials: [] as Array<{ type: string; name: string; values: Record<string, string> }>,
        delegatedStores: [] as Array<{ ownerUserId: string; providerName: string; accessToken: string; expiresAt?: Date }>,
        storeCredentialOptions: [] as Array<{ expiresAt?: Date; provider?: unknown }>,
        updateCredentialCalls: [] as Array<{ id: string; values: Record<string, string>; options?: { provider?: unknown } }>,
        getCredentialCalls: [] as Array<{ name: string; credentialId?: string; expirationPolicy?: string }>,
        delegatedStoreError: null as Error | null,
        credentialEngineLoaded: false,
        runViewQueries: [] as Array<{ EntityName: string; ExtraFilter?: string }>,
        oauthTokens: new Map<string, { ID: string; MCPServerConnectionID: string; CredentialID: string | null; TokenType: string; ExpiresAt: Date; Scope: string | null; IssuerURL: string; LastRefreshAt: Date | null; RefreshCount: number }>(),
        credentialById: new Map<string, Record<string, string>>(),
        credentialExpiresAt: new Map<string, Date | null>(),
        credentialIdByName: new Map<string, string>(),
        deletedCredentialIds: [] as string[],
        deletedTokenRowIds: [] as string[],
        clientRegistrations: new Map<string, { ID: string; Status: string }>(),
        systemOnlyUserId: null as string | null,
        nextId: 1,
    },
}));

const CONN_ID = '11111111-1111-4111-8111-111111111111';
const SERVER_ID = '22222222-2222-4222-8222-222222222222';
const ALICE: UserInfo = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Email: 'alice@example.com', Type: 'User' } as UserInfo;
const BOB: UserInfo = { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Email: 'bob@example.com', Type: 'User' } as UserInfo;
const SYSTEM_USER: UserInfo = { ID: SYSTEM_USER_ID, Email: 'system@example.com', Type: 'Owner' } as UserInfo;

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();

    const SYSTEM_ONLY_ENTITIES = new Set([
        'MJ: O Auth Authorization States',
        'MJ: O Auth Tokens',
        'MJ: O Auth Client Registrations',
        'MJ: O Auth Auth Server Metadata Cache',
        'MJ: Credentials',
    ]);

    function isAllowed(entityName: string, contextUser?: { ID?: string }): boolean {
        if (!mockDb.systemOnlyUserId || !SYSTEM_ONLY_ENTITIES.has(entityName)) {
            return true;
        }
        return Boolean(contextUser?.ID && contextUser.ID.toLowerCase() === mockDb.systemOnlyUserId.toLowerCase());
    }

    class MockRunView {
        static FromMetadataProvider() {
            return new MockRunView();
        }
        async RunView(params: { EntityName: string; ExtraFilter?: string }, contextUser?: { ID?: string }) {
            mockDb.runViewQueries.push(params);
            if (!isAllowed(params.EntityName, contextUser)) {
                return { Success: false, Results: [], ErrorMessage: `Permission denied on ${params.EntityName}` };
            }
            if (params.EntityName === 'MJ: O Auth Authorization States') {
                if (params.ExtraFilter?.includes("Status='Pending'")) {
                    const pendingExpired = Array.from(mockDb.authStates.values()).filter(
                        (r) => r.Status === 'Pending' && r.ExpiresAt.getTime() < Date.now()
                    );
                    return { Success: true, Results: pendingExpired.map((r) => ({ ...r })) };
                }
                const match = params.ExtraFilter?.match(/StateParameter='([^']*)'/);
                const stateParam = match ? match[1].replace(/''/g, "'") : '';
                const found = Array.from(mockDb.authStates.values()).find((r) => r.StateParameter === stateParam);
                return { Success: true, Results: found ? [{ ...found }] : [] };
            }
            if (params.EntityName === 'MJ: MCP Server Connections') {
                return { Success: true, Results: [{ MCPServerID: SERVER_ID }] };
            }
            if (params.EntityName === 'MJ: MCP Servers') {
                return {
                    Success: true,
                    Results: [
                        {
                            OAuthIssuerURL: 'https://auth.example.com',
                            OAuthScopes: 'read',
                            OAuthClientID: 'client-123',
                            OAuthClientSecretEncrypted: 'secret-xyz',
                        },
                    ],
                };
            }
            if (params.EntityName === 'MJ: O Auth Tokens') {
                const match = params.ExtraFilter?.match(/MCPServerConnectionID='([^']*)'/);
                const cid = match ? match[1] : '';
                const row = mockDb.oauthTokens.get(cid);
                return { Success: true, Results: row ? [{ ...row }] : [] };
            }
            if (params.EntityName === 'MJ: Credentials') {
                const match = params.ExtraFilter?.match(/Name='([^']*)'/);
                const credName = match ? match[1].replace(/''/g, "'").toLowerCase() : '';
                const credId = mockDb.credentialIdByName.get(credName);
                return { Success: true, Results: credId ? [{ ID: credId }] : [] };
            }
            return { Success: true, Results: [] };
        }
    }

    class MockEntity {
        private data: Record<string, unknown> = {};
        private loadedId: string | null = null;
        constructor(
            private readonly entityName: string,
            private readonly contextUser?: { ID?: string }
        ) {}
        NewRecord() {
            this.loadedId = null;
            this.data = {};
        }
        async InnerLoad(key: { KeyValuePairs: Array<{ Value: string }> }) {
            if (!isAllowed(this.entityName, this.contextUser)) {
                return false;
            }
            const id = key.KeyValuePairs[0]?.Value;
            if (this.entityName === 'MJ: O Auth Authorization States') {
                const row = mockDb.authStates.get(id);
                if (!row) return false;
                this.loadedId = id;
                this.data = { ...row };
                return true;
            }
            if (this.entityName === 'MJ: O Auth Tokens') {
                const row = Array.from(mockDb.oauthTokens.values()).find((r) => r.ID === id);
                if (!row) return false;
                this.loadedId = id;
                this.data = { ...row };
                return true;
            }
            if (this.entityName === 'MJ: Credentials') {
                if (!id || !mockDb.credentialById.has(id)) return false;
                this.loadedId = id;
                this.data = { ID: id, ExpiresAt: mockDb.credentialExpiresAt.get(id) ?? null };
                return true;
            }
            if (this.entityName === 'MJ: O Auth Client Registrations') {
                const row = id ? mockDb.clientRegistrations.get(id) : undefined;
                if (!row) return false;
                this.loadedId = id;
                this.data = { ...row };
                return true;
            }
            return false;
        }
        Get(field: string) {
            return this.data[field];
        }
        Set(field: string, value: unknown) {
            this.data[field] = value;
        }
        async Delete() {
            if (!isAllowed(this.entityName, this.contextUser) || !this.loadedId) {
                return false;
            }
            if (this.entityName === 'MJ: O Auth Tokens') {
                mockDb.deletedTokenRowIds.push(this.loadedId);
                for (const [cid, row] of mockDb.oauthTokens.entries()) {
                    if (row.ID === this.loadedId) {
                        mockDb.oauthTokens.delete(cid);
                    }
                }
                return true;
            }
            if (this.entityName === 'MJ: Credentials') {
                mockDb.deletedCredentialIds.push(this.loadedId);
                mockDb.credentialById.delete(this.loadedId);
                mockDb.credentialExpiresAt.delete(this.loadedId);
                for (const [k, v] of mockDb.credentialIdByName.entries()) {
                    if (v === this.loadedId) {
                        mockDb.credentialIdByName.delete(k);
                    }
                }
                return true;
            }
            return true;
        }
        async Save() {
            if (!isAllowed(this.entityName, this.contextUser)) {
                return false;
            }
            if (this.entityName === 'MJ: O Auth Authorization States') {
                const id = this.loadedId ?? `33333333-3333-4333-8333-${String(mockDb.nextId++).padStart(12, '0')}`;
                this.data['ID'] = id;
                mockDb.authStates.set(id, { ...(this.data as unknown as AuthStateRow), ID: id });
                return true;
            }
            if (this.entityName === 'MJ: O Auth Tokens') {
                const id = this.loadedId ?? `44444444-4444-4444-8444-${String(mockDb.nextId++).padStart(12, '0')}`;
                const cid = String(this.data['MCPServerConnectionID']);
                mockDb.oauthTokens.set(cid, {
                    ID: id,
                    MCPServerConnectionID: cid,
                    CredentialID: (this.data['CredentialID'] as string | null) ?? null,
                    TokenType: String(this.data['TokenType'] ?? 'Bearer'),
                    ExpiresAt: this.data['ExpiresAt'] as Date,
                    Scope: (this.data['Scope'] as string | null) ?? null,
                    IssuerURL: String(this.data['IssuerURL'] ?? 'https://auth.example.com'),
                    LastRefreshAt: (this.data['LastRefreshAt'] as Date | null) ?? null,
                    RefreshCount: Number(this.data['RefreshCount'] ?? 0),
                });
                return true;
            }
            if (this.entityName === 'MJ: Credentials' && this.loadedId) {
                mockDb.credentialExpiresAt.set(this.loadedId, (this.data['ExpiresAt'] as Date | null) ?? null);
                return true;
            }
            if (this.entityName === 'MJ: O Auth Client Registrations' && this.loadedId) {
                mockDb.clientRegistrations.set(this.loadedId, {
                    ID: this.loadedId,
                    Status: String(this.data['Status'] ?? 'Active'),
                });
                return true;
            }
            return true;
        }
    }

    class MockMetadata {
        static get Provider() {
            return {};
        }
        async GetEntityObject(entityName: string, contextUser?: { ID?: string }) {
            return new MockEntity(entityName, contextUser);
        }
    }

    return {
        ...actual,
        Metadata: MockMetadata,
        RunView: MockRunView,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: {
        Instance: {
            get Loaded() {
                return mockDb.credentialEngineLoaded;
            },
            Config: vi.fn(async () => undefined),
            getCredentialById: vi.fn(() => undefined),
            StoreUserDelegatedCredential: vi.fn(
                async (opts: {
                    ownerUserId: string;
                    providerName: string;
                    accessToken: string;
                    refreshToken?: string;
                    tokenType?: string;
                    scope?: string;
                    tokenExpiresAt?: string;
                    expiresAt?: Date;
                }) => {
                    if (mockDb.delegatedStoreError) {
                        throw mockDb.delegatedStoreError;
                    }
                    const name = `UserOAuth3LO:${opts.providerName}:${opts.ownerUserId}`;
                    const existingId = mockDb.credentialIdByName.get(name.toLowerCase());
                    const id = existingId ?? `55555555-5555-4555-8555-${String(mockDb.nextId++).padStart(12, '0')}`;
                    mockDb.delegatedStores.push({
                        ownerUserId: opts.ownerUserId,
                        providerName: opts.providerName,
                        accessToken: opts.accessToken,
                        expiresAt: opts.expiresAt,
                    });
                    mockDb.credentialById.set(id, {
                        accessToken: opts.accessToken,
                        ...(opts.refreshToken ? { refreshToken: opts.refreshToken } : {}),
                        ownerUserId: opts.ownerUserId,
                        tokenType: opts.tokenType ?? 'Bearer',
                        scope: opts.scope ?? '',
                        expiresAt: opts.tokenExpiresAt ?? '',
                    });
                    mockDb.credentialExpiresAt.set(id, opts.expiresAt ?? null);
                    mockDb.credentialIdByName.set(name.toLowerCase(), id);
                    return { ID: id };
                }
            ),
            storeCredential: vi.fn(
                async (
                    type: string,
                    name: string,
                    values: Record<string, string>,
                    options?: { expiresAt?: Date; provider?: unknown }
                ) => {
                    const id = `55555555-5555-4555-8555-${String(mockDb.nextId++).padStart(12, '0')}`;
                    mockDb.storedCredentials.push({ type, name, values: { ...values } });
                    mockDb.storeCredentialOptions.push({ expiresAt: options?.expiresAt, provider: options?.provider });
                    mockDb.credentialById.set(id, { ...values });
                    mockDb.credentialExpiresAt.set(id, options?.expiresAt ?? null);
                    mockDb.credentialIdByName.set(name.toLowerCase(), id);
                    return { ID: id };
                }
            ),
            UpdateCredential: vi.fn(
                async (id: string, values: Record<string, string>, _user: unknown, options?: { provider?: unknown }) => {
                    mockDb.updateCredentialCalls.push({ id, values: { ...values }, options });
                    mockDb.credentialById.set(id, { ...values });
                }
            ),
            updateCredential: vi.fn(async (id: string, values: Record<string, string>) => {
                mockDb.updateCredentialCalls.push({ id, values: { ...values } });
                mockDb.credentialById.set(id, { ...values });
            }),
            getCredential: vi.fn(
                async (name: string, opts: { credentialId?: string; expirationPolicy?: string }) => {
                    mockDb.getCredentialCalls.push({
                        name,
                        credentialId: opts.credentialId,
                        expirationPolicy: opts.expirationPolicy,
                    });
                    const resolvedId = opts.credentialId ?? mockDb.credentialIdByName.get(name.toLowerCase());
                    const values = resolvedId ? mockDb.credentialById.get(resolvedId) : undefined;
                    if (!values || !resolvedId) {
                        const notFound = new Error('Credential not found');
                        notFound.name = 'CredentialNotFoundError';
                        throw notFound;
                    }
                    const expiresAt = mockDb.credentialExpiresAt.get(resolvedId) ?? null;
                    if (expiresAt && expiresAt.getTime() <= Date.now() && opts.expirationPolicy !== 'warn') {
                        const expiredErr = new Error(`Credential '${name}' expired`);
                        expiredErr.name = 'CredentialExpiredError';
                        throw expiredErr;
                    }
                    return { credential: { ID: resolvedId }, expiresAt, values: { ...values } };
                }
            ),
        },
    },
}));

vi.mock('../oauth/OAuthAuditLogger.js', () => ({
    GetOAuthAuditLogger: () => ({
        logAuthorizationInitiated: vi.fn(async () => undefined),
        logAuthorizationCompleted: vi.fn(async () => undefined),
        logAuthorizationFailed: vi.fn(async () => undefined),
        logTokenRefreshed: vi.fn(async () => undefined),
        logTokenRefreshFailed: vi.fn(async () => undefined),
        logCredentialsRevoked: vi.fn(async () => undefined),
    }),
}));

import { MCPClientManager } from '../MCPClientManager.js';
import { AuthServerDiscovery } from '../oauth/AuthServerDiscovery.js';
import { ClientRegistration } from '../oauth/ClientRegistration.js';
import { OAuthManager } from '../oauth/OAuthManager.js';
import { TokenManager } from '../oauth/TokenManager.js';
import { TokenManagerState } from '../oauth/TokenManagerState.js';
import { PKCEGenerator } from '../oauth/PKCEGenerator.js';
import {
    CONSUMED_PKCE_VERIFIER_SENTINEL,
    IsAllowedMCPOAuthRedirectUrl,
    RedactOAuthUrlForLog,
    SafeOAuthHttpFetch,
    SealPKCECodeVerifier,
    UnsealPKCECodeVerifier,
    ValidateMCPOAuthEndpointUrl,
} from '../oauth/SafeOAuthHttpFetch.js';

describe('F-11: MCP OAuth Hardening', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        mockDb.authStates.clear();
        mockDb.storedCredentials = [];
        mockDb.delegatedStores = [];
        mockDb.storeCredentialOptions = [];
        mockDb.updateCredentialCalls = [];
        mockDb.getCredentialCalls = [];
        mockDb.delegatedStoreError = null;
        mockDb.credentialEngineLoaded = false;
        mockDb.runViewQueries = [];
        mockDb.oauthTokens.clear();
        mockDb.credentialById.clear();
        mockDb.credentialExpiresAt.clear();
        mockDb.credentialIdByName.clear();
        mockDb.deletedCredentialIds = [];
        mockDb.deletedTokenRowIds = [];
        mockDb.clientRegistrations.clear();
        mockDb.systemOnlyUserId = null;
        mockDb.nextId = 1;
        delete GetGlobalObjectStore()['___MCP_OAUTH_CONSUMED_STATES'];
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    describe('SSRF-safe SafeOAuthHttpFetch & URL validation', () => {
        it.each([
            'http://auth.example.com/oauth/token',
            'https://169.254.169.254/latest/meta-data/',
            'https://127.0.0.1/oauth/token',
            'https://localhost/oauth/token',
            'https://10.0.0.5/oauth/token',
            'https://[::1]/oauth/token',
            'https://[::ffff:127.0.0.1]/oauth/token',
            'https://metadata.google.internal/computeMetadata/v1/',
            'https://user:pass@auth.example.com/oauth/token',
            'https://auth.example.com:8443/oauth/token',
        ])('blocks unsafe OAuth endpoint URL: %s', async (badUrl) => {
            expect(ValidateMCPOAuthEndpointUrl(badUrl, 'token_endpoint', { AllowLocalhostDev: false })).not.toBeNull();
            await expect(
                SafeOAuthHttpFetch(badUrl, { method: 'POST' }, { AllowLocalhostDev: false })
            ).rejects.toThrow(/Blocked unsafe OAuth endpoint URL/i);
        });

        it('rejects DNS rebinding to private or IMDS IP addresses', async () => {
            await expect(
                SafeOAuthHttpFetch(
                    'https://rebind.example.com/oauth/token',
                    { method: 'POST' },
                    {
                        AllowLocalhostDev: false,
                        DnsLookupFn: async () => [{ address: '169.254.169.254', family: 4 }],
                        FetchFn: vi.fn() as unknown as typeof fetch,
                    }
                )
            ).rejects.toThrow(/private or loopback address/i);
        });

        it('blocks HTTP 3xx redirects on OAuth token endpoints', async () => {
            await expect(
                SafeOAuthHttpFetch(
                    'https://auth.example.com/oauth/token',
                    { method: 'POST' },
                    {
                        DnsLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
                        FetchFn: async () => new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal' } }),
                    }
                )
            ).rejects.toThrow(/redirects are blocked/i);
        });

        it('permits loopback only when AllowLocalhostDev is explicitly enabled', () => {
            expect(ValidateMCPOAuthEndpointUrl('http://localhost:8080/token', 'token_endpoint', { AllowLocalhostDev: false })).not.toBeNull();
            expect(ValidateMCPOAuthEndpointUrl('http://localhost:8080/token', 'token_endpoint', { AllowLocalhostDev: true })).toBeNull();
            expect(ValidateMCPOAuthEndpointUrl('http://169.254.169.254/token', 'token_endpoint', { AllowLocalhostDev: true })).not.toBeNull();
        });
    });

    describe('Redirect URL validation & log redaction', () => {
        it('rejects javascript:, data:, embedded credentials, and wildcard * allowlist', () => {
            expect(IsAllowedMCPOAuthRedirectUrl('javascript:alert(1)', ['*'])).toBe(false);
            expect(IsAllowedMCPOAuthRedirectUrl('data:text/html,<script>alert(1)</script>', ['*'])).toBe(false);
            expect(IsAllowedMCPOAuthRedirectUrl('https://evil.example/callback', ['*'])).toBe(false);
            expect(IsAllowedMCPOAuthRedirectUrl('https://user:pass@app.example.com/cb', ['https://app.example.com'])).toBe(false);
            expect(IsAllowedMCPOAuthRedirectUrl('https://app.example.com/oauth/callback', ['https://app.example.com'])).toBe(true);
        });

        it('strips OAuth code and state query parameters from logged URLs', () => {
            const redacted = RedactOAuthUrlForLog('/oauth/callback?code=SECRET_CODE_123&state=SECRET_STATE_456');
            expect(redacted).not.toContain('SECRET_CODE_123');
            expect(redacted).not.toContain('SECRET_STATE_456');
            expect(redacted).toContain('/oauth/callback');
        });
    });

    describe('PKCE CodeVerifier AEAD sealing', () => {
        it('seals CodeVerifier with AAD binding and rejects tampered or wrong-user unsealing', () => {
            const pkce = new PKCEGenerator().Generate();
            const ctx = { UserId: ALICE.ID, ConnectionId: CONN_ID, StateParameter: 'state-token-1' };
            const sealed = SealPKCECodeVerifier(pkce.codeVerifier, ctx);
            expect(sealed).not.toBe(pkce.codeVerifier);
            expect(sealed.startsWith('enc1:')).toBe(true);
            expect(sealed.length).toBeLessThanOrEqual(128);

            expect(UnsealPKCECodeVerifier(sealed, pkce.codeChallenge, ctx)).toBe(pkce.codeVerifier);
            expect(UnsealPKCECodeVerifier(sealed, pkce.codeChallenge, { ...ctx, UserId: BOB.ID })).toBeNull();
            expect(UnsealPKCECodeVerifier(sealed, 'wrong-challenge', ctx)).toBeNull();
            expect(UnsealPKCECodeVerifier(CONSUMED_PKCE_VERIFIER_SENTINEL, pkce.codeChallenge, ctx)).toBeNull();
        });
    });

    describe('OAuthManager single-use atomic Pending state consumption, SQLi guard, and safe error handling', () => {
        function mockDiscoveryAndTokenFetch(tokenImpl?: () => Promise<Response>) {
            globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
                const u = String(url);
                if (u.includes('/.well-known/')) {
                    return new Response(
                        JSON.stringify({
                            issuer: 'https://auth.example.com',
                            authorization_endpoint: 'https://auth.example.com/authorize',
                            token_endpoint: 'https://auth.example.com/token',
                            response_types_supported: ['code'],
                        }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } }
                    );
                }
                if (tokenImpl) {
                    return tokenImpl();
                }
                return new Response(
                    JSON.stringify({
                        access_token: 'tok-access-1',
                        refresh_token: 'tok-refresh-1',
                        token_type: 'Bearer',
                        expires_in: 3600,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }) as typeof fetch;
        }

        it('seals PKCE verifier at rest, consumes Pending state atomically once, and blocks replay & TOCTOU races', async () => {
            let tokenCalls = 0;
            mockDiscoveryAndTokenFetch(async () => {
                tokenCalls++;
                await new Promise((r) => setTimeout(r, 15));
                return new Response(
                    JSON.stringify({
                        access_token: 'tok-access-1',
                        refresh_token: 'tok-refresh-1',
                        token_type: 'Bearer',
                        expires_in: 3600,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            });

            const manager = new OAuthManager();
            const init = await manager.InitiateAuthorizationFlow(
                CONN_ID,
                SERVER_ID,
                {
                    OAuthIssuerURL: 'https://auth.example.com',
                    OAuthClientID: 'client-123',
                    OAuthClientSecretEncrypted: 'secret-xyz',
                },
                'https://api.example.com',
                ALICE
            );
            expect(init.success).toBe(true);
            const savedRow = Array.from(mockDb.authStates.values())[0];
            expect(savedRow.CodeVerifier.startsWith('enc1:')).toBe(true);

            // Cross-user attempt must fail without consuming Alice's state
            const bobAttempt = await manager.CompleteAuthorizationFlow(init.stateParameter!, 'auth-code-1', BOB);
            expect(bobAttempt.success).toBe(false);
            expect(bobAttempt.errorCode).toBe('state_mismatch');

            // Two concurrent completion calls for Alice: exactly one succeeds (no TOCTOU race)
            const [first, second] = await Promise.all([
                manager.CompleteAuthorizationFlow(init.stateParameter!, 'auth-code-1', ALICE),
                manager.CompleteAuthorizationFlow(init.stateParameter!, 'auth-code-1', ALICE),
            ]);
            expect([first.success, second.success].sort()).toEqual([false, true]);
            expect(tokenCalls).toBe(1);

            // Subsequent replay after completion is rejected and CodeVerifier is wiped
            const replay = await manager.CompleteAuthorizationFlow(init.stateParameter!, 'auth-code-1', ALICE);
            expect(replay.success).toBe(false);
            expect(replay.errorCode).toBe('state_already_used');
            expect(mockDb.authStates.get(savedRow.ID)?.CodeVerifier).toBe(CONSUMED_PKCE_VERIFIER_SENTINEL);

            // Stored credential is owner-bound to ALICE via UserOAuth3LO
            expect(mockDb.delegatedStores).toHaveLength(1);
            expect(mockDb.delegatedStores[0].ownerUserId).toBe(ALICE.ID);
            expect(mockDb.delegatedStores[0].providerName).toBe(`MCP:${CONN_ID}`);
        });

        it('does not echo raw upstream token endpoint error bodies to client errors', async () => {
            mockDiscoveryAndTokenFetch(async () =>
                new Response('<html>Internal secret client_secret=LEAKED_SECRET stacktrace</html>', { status: 500 })
            );

            const manager = new OAuthManager();
            const init = await manager.InitiateAuthorizationFlow(
                CONN_ID,
                SERVER_ID,
                {
                    OAuthIssuerURL: 'https://auth.example.com',
                    OAuthClientID: 'client-123',
                },
                'https://api.example.com',
                ALICE
            );
            expect(init.success).toBe(true);

            const res = await manager.CompleteAuthorizationFlow(init.stateParameter!, 'bad-code', ALICE);
            expect(res.success).toBe(false);
            expect(res.errorMessage).not.toContain('LEAKED_SECRET');
            expect(res.errorCode).not.toContain('LEAKED_SECRET');
        });

        it('rejects javascript: and disallowed FrontendCallbackUrl in InitiateAuthorizationFlow', async () => {
            mockDiscoveryAndTokenFetch();
            const manager = new OAuthManager();

            const jsRes = await manager.InitiateAuthorizationFlow(
                CONN_ID,
                SERVER_ID,
                { OAuthIssuerURL: 'https://auth.example.com', OAuthClientID: 'client-123' },
                'https://api.example.com',
                ALICE,
                { frontendCallbackUrl: 'javascript:alert(1)' }
            );
            expect(jsRes.success).toBe(false);

            const evilRes = await manager.InitiateAuthorizationFlow(
                CONN_ID,
                SERVER_ID,
                { OAuthIssuerURL: 'https://auth.example.com', OAuthClientID: 'client-123' },
                'https://api.example.com',
                ALICE,
                {
                    frontendCallbackUrl: 'https://evil.example/cb',
                    allowedOrigins: ['https://app.example.com'],
                }
            );
            expect(evilRes.success).toBe(false);
        });

        it('rejects SQL injection connectionId before querying database in TokenManager', async () => {
            const tm = new TokenManager();
            await expect(tm.LoadTokens("' OR 1=1 --", ALICE)).rejects.toThrow(/valid UUID/i);
            await expect(
                tm.StoreTokens("' OR 1=1 --", {
                    accessToken: 'a',
                    tokenType: 'Bearer',
                    expiresAt: Math.floor(Date.now() / 1000) + 3600,
                    issuer: 'https://auth.example.com',
                    refreshCount: 0,
                }, ALICE)
            ).rejects.toThrow(/valid UUID/i);
            expect(mockDb.runViewQueries).toHaveLength(0);
        });

        it('P0-2: non-owner UI user completes full initiate -> complete -> load flow when OAuth tables are System-only', async () => {
            mockDb.systemOnlyUserId = SYSTEM_USER_ID;
            const getSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
            const isSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
                (u) => Boolean(u?.ID && u.ID.toLowerCase() === SYSTEM_USER_ID.toLowerCase())
            );
            mockDiscoveryAndTokenFetch();

            try {
                const manager = new OAuthManager();
                const init = await manager.InitiateAuthorizationFlow(
                    CONN_ID,
                    SERVER_ID,
                    {
                        OAuthIssuerURL: 'https://auth.example.com',
                        OAuthClientID: 'client-123',
                        OAuthClientSecretEncrypted: 'secret-xyz',
                    },
                    'https://api.example.com',
                    ALICE,
                    { cookieBound: true }
                );
                expect(init.success).toBe(true);
                expect(init.stateParameter?.startsWith('cb1.')).toBe(true);

                // Cross-user Bob is still rejected even though DB queries run under System user
                const bobAttempt = await manager.CompleteAuthorizationFlow(init.stateParameter!, 'code-1', BOB);
                expect(bobAttempt.success).toBe(false);
                expect(bobAttempt.errorCode).toBe('state_mismatch');

                // Alice completes and can load her token; Bob cannot
                const aliceComplete = await manager.CompleteAuthorizationFlow(init.stateParameter!, 'code-1', ALICE);
                expect(aliceComplete.success).toBe(true);

                const tm = new TokenManager();
                expect((await tm.LoadTokens(CONN_ID, ALICE))?.accessToken).toBe('tok-access-1');
                expect(await tm.LoadTokens(CONN_ID, BOB)).toBeNull();
            } finally {
                getSysSpy.mockRestore();
                isSysSpy.mockRestore();
            }
        });
    });

    describe('P0-1: Per-user MCPClientManager OAuth2 transport isolation', () => {
        it('keys OAuth2 connections per user so Bob never reuses Alice transport and disconnecting Alice keeps Bob alive', async () => {
            const manager = new MCPClientManager();
            const closedTransports: string[] = [];

            interface OpenConnectionInternals {
                openClientConnection(
                    connectionId: string,
                    options: { contextUser: UserInfo }
                ): Promise<{
                    client: { close: () => Promise<void> };
                    transport: { close: () => Promise<void>; tag: string };
                    serverConfig: { ID: string; Name: string; DefaultAuthType: string; TransportType: string };
                    connectionConfig: { ID: string; AutoSyncTools: boolean };
                    baseDefaultTarget: undefined;
                    capabilities: Record<string, unknown>;
                }>;
                updateConnectionStatus(connectionId: string, status: string, contextUser: UserInfo): Promise<void>;
            }

            const internals = manager as unknown as OpenConnectionInternals;
            vi.spyOn(internals, 'updateConnectionStatus').mockResolvedValue(undefined);
            vi.spyOn(internals, 'openClientConnection').mockImplementation(async (_connId, opts) => {
                const tag = `transport-for-${opts.contextUser.Email}`;
                return {
                    client: { close: vi.fn(async () => undefined) },
                    transport: {
                        tag,
                        close: vi.fn(async () => {
                            closedTransports.push(tag);
                        }),
                    },
                    serverConfig: {
                        ID: SERVER_ID,
                        Name: 'OAuth MCP Server',
                        DefaultAuthType: 'OAuth2',
                        TransportType: 'StreamableHTTP',
                    },
                    connectionConfig: {
                        ID: CONN_ID,
                        AutoSyncTools: false,
                    },
                    baseDefaultTarget: undefined,
                    capabilities: {},
                };
            });

            // 1. Alice connects -> only Alice is connected
            const aliceConn = await manager.connect(CONN_ID, { contextUser: ALICE, skipAutoSync: true, skipPermissionCheck: true });
            expect(manager.IsConnected(CONN_ID, ALICE)).toBe(true);
            expect(manager.IsConnected(CONN_ID.toUpperCase(), ALICE)).toBe(true);
            expect(manager.IsConnected(CONN_ID, BOB)).toBe(false);
            expect(manager.GetConnectionInfo(CONN_ID, BOB)).toBeNull();
            expect(manager.GetActiveConnections(ALICE)).toEqual([CONN_ID]);
            expect(manager.GetActiveConnections(BOB)).toEqual([]);

            // 2. Bob connects -> gets his own isolated transport, NOT Alice's
            const bobConn = await manager.connect(CONN_ID, { contextUser: BOB, skipAutoSync: true, skipPermissionCheck: true });
            expect(bobConn).not.toBe(aliceConn);
            expect(bobConn.transport).not.toBe(aliceConn.transport);
            expect(manager.IsConnected(CONN_ID, BOB)).toBe(true);
            expect(manager.GetConnectionInfo(CONN_ID, ALICE)?.serverName).toBe('OAuth MCP Server');
            expect(manager.GetConnectionInfo(CONN_ID, BOB)?.serverName).toBe('OAuth MCP Server');
            // Re-calling connect() for Alice or Bob reuses ONLY that user's own transport
            expect(await manager.connect(CONN_ID, { contextUser: ALICE, skipAutoSync: true, skipPermissionCheck: true })).toBe(aliceConn);
            expect(await manager.connect(CONN_ID, { contextUser: BOB, skipAutoSync: true, skipPermissionCheck: true })).toBe(bobConn);

            // 3. Disconnecting Alice closes ONLY Alice's transport; Bob remains connected
            await manager.disconnect(CONN_ID, { contextUser: ALICE });
            expect(closedTransports).toEqual([`transport-for-${ALICE.Email}`]);
            expect(manager.IsConnected(CONN_ID, ALICE)).toBe(false);
            expect(manager.IsConnected(CONN_ID, BOB)).toBe(true);

            // 4. Disconnecting Bob cleans up completely
            await manager.disconnect(CONN_ID, { contextUser: BOB });
            expect(closedTransports).toEqual([`transport-for-${ALICE.Email}`, `transport-for-${BOB.Email}`]);
            expect(manager.IsConnected(CONN_ID, BOB)).toBe(false);
            expect(manager.GetActiveConnections()).toEqual([]);
        });
    });

    describe('P1-9 & P2: GitHub App mint SSRF guard, SafeOAuthHttpFetch body/timeout, and RFC 8414 issuer equality', () => {
        it('mintGitHubAppInstallationToken refuses SSRF URLs, 302 redirects, and never echoes raw upstream error body', async () => {
            const { privateKey } = crypto.generateKeyPairSync('rsa', {
                modulusLength: 2048,
                privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
                publicKeyEncoding: { type: 'spki', format: 'pem' },
            });
            const manager = new MCPClientManager() as unknown as {
                mintGitHubAppInstallationToken(
                    appId: string,
                    installationId: string,
                    privateKeyPem: string,
                    apiBaseUrl?: string
                ): Promise<string>;
            };

            const fetchSpy = vi.fn();
            globalThis.fetch = fetchSpy as unknown as typeof fetch;

            // IMDS & loopback SSRF targets rejected before any network call
            await expect(
                manager.mintGitHubAppInstallationToken('123', '456', privateKey, 'http://169.254.169.254')
            ).rejects.toThrow(/Blocked unsafe OAuth endpoint URL/i);
            await expect(
                manager.mintGitHubAppInstallationToken('123', '456', privateKey, 'https://127.0.0.1')
            ).rejects.toThrow(/Blocked unsafe OAuth endpoint URL/i);
            expect(fetchSpy).not.toHaveBeenCalled();

            // 302 redirect refused
            globalThis.fetch = vi.fn(async () =>
                new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal-jwt' } })
            ) as unknown as typeof fetch;
            await expect(
                manager.mintGitHubAppInstallationToken('123', '456', privateKey, 'https://api.github.com')
            ).rejects.toThrow(/redirects are blocked/i);

            // HTTP 500 error MUST NOT echo raw upstream secret text
            globalThis.fetch = vi.fn(async () =>
                new Response('{"message":"TOP_SECRET_UPSTREAM_LEAK"}', { status: 500 })
            ) as unknown as typeof fetch;
            try {
                await manager.mintGitHubAppInstallationToken('123', '456', privateKey, 'https://api.github.com');
                expect.unreachable('Expected mintGitHubAppInstallationToken to reject on HTTP 500');
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                expect(msg).toContain('HTTP 500');
                expect(msg).not.toContain('TOP_SECRET_UPSTREAM_LEAK');
            }
        });

        it('SafeOAuthHttpFetch pinned Node transport supports URLSearchParams/Buffer bodies and enforces wall-clock timeout', async () => {
            // Ensure globalThis.fetch is the real unmocked fetch so SafeOAuthHttpFetch executes executePinnedNodeRequest
            globalThis.fetch = originalFetch;

            let receivedBody = '';
            let receivedContentType = '';
            const server = http.createServer((req, res) => {
                if (req.url === '/slow') {
                    res.writeHead(200, { 'Content-Type': 'text/plain' });
                    res.write('chunk-1');
                    // Never end response — must hit wall-clock timeout
                    return;
                }
                const chunks: Buffer[] = [];
                req.on('data', (c: Buffer) => chunks.push(c));
                req.on('end', () => {
                    receivedBody = Buffer.concat(chunks).toString('utf8');
                    receivedContentType = String(req.headers['content-type'] ?? '');
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: true }));
                });
            });

            await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
            const port = (server.address() as AddressInfo).port;
            const baseUrl = `http://127.0.0.1:${port}`;

            try {
                // 1. URLSearchParams body
                const params = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'rt-1' });
                const r1 = await SafeOAuthHttpFetch(
                    `${baseUrl}/token`,
                    { method: 'POST', body: params },
                    { AllowLocalhostDev: true, DnsLookupFn: async () => [{ address: '127.0.0.1', family: 4 }] }
                );
                expect(r1.status).toBe(200);
                expect(receivedBody).toBe('grant_type=refresh_token&refresh_token=rt-1');
                expect(receivedContentType).toContain('application/x-www-form-urlencoded');

                // 2. Buffer body
                const r2 = await SafeOAuthHttpFetch(
                    `${baseUrl}/token`,
                    { method: 'POST', body: Buffer.from('raw-buffer-payload', 'utf8') },
                    { AllowLocalhostDev: true, DnsLookupFn: async () => [{ address: '127.0.0.1', family: 4 }] }
                );
                expect(r2.status).toBe(200);
                expect(receivedBody).toBe('raw-buffer-payload');

                // 3. Wall-clock timeout aborts slow/trickle response
                await expect(
                    SafeOAuthHttpFetch(
                        `${baseUrl}/slow`,
                        { method: 'GET' },
                        {
                            AllowLocalhostDev: true,
                            TimeoutMs: 120,
                            DnsLookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
                        }
                    )
                ).rejects.toThrow(/timed out/i);
            } finally {
                server.closeAllConnections?.();
                await new Promise<void>((resolve) => server.close(() => resolve()));
            }
        });

        it('AuthServerDiscovery enforces RFC 8414 §3.3 exact issuer equality', async () => {
            globalThis.fetch = vi.fn(async () =>
                new Response(
                    JSON.stringify({
                        issuer: 'https://evil-idp.example.com',
                        authorization_endpoint: 'https://auth.example.com/authorize',
                        token_endpoint: 'https://auth.example.com/token',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
            ) as unknown as typeof fetch;

            const discovery = new AuthServerDiscovery();
            await expect(discovery.GetMetadata('https://auth.example.com', ALICE)).rejects.toThrow(/issuer mismatch|Failed to discover/i);
        });
    });

    describe('Round-2 Blockers: P0-B, P1-9, and P2-5 regression guards', () => {
        it('P0-B: loads expired access token with expirationPolicy="warn", leaves MJ: Credentials.ExpiresAt null, and refreshes cleanly', async () => {
            const tm = new TokenManager();
            const expiredUnix = Math.floor(Date.now() / 1000) - 120;

            // Simulate a legacy credential whose MJ: Credentials.ExpiresAt was stamped with the expired access token time
            const legacyCredId = '66666666-6666-4666-8666-000000000001';
            const aliceCredName = `UserOAuth3LO:MCP:${CONN_ID}:${ALICE.ID}`;
            mockDb.credentialById.set(legacyCredId, {
                accessToken: 'expired-access-tok',
                refreshToken: 'valid-refresh-tok',
                ownerUserId: ALICE.ID,
            });
            mockDb.credentialExpiresAt.set(legacyCredId, new Date(expiredUnix * 1000));
            mockDb.credentialIdByName.set(aliceCredName.toLowerCase(), legacyCredId);
            mockDb.oauthTokens.set(CONN_ID, {
                ID: '77777777-7777-4777-8777-000000000001',
                MCPServerConnectionID: CONN_ID,
                CredentialID: legacyCredId,
                TokenType: 'Bearer',
                ExpiresAt: new Date(expiredUnix * 1000),
                Scope: 'read',
                IssuerURL: 'https://auth.example.com',
                LastRefreshAt: null,
                RefreshCount: 0,
            });

            // 1. LoadTokens MUST pass expirationPolicy: 'warn' so CredentialEngine does not throw CredentialExpiredError
            const loaded = await tm.LoadTokens(CONN_ID, ALICE);
            expect(loaded).not.toBeNull();
            expect(loaded?.accessToken).toBe('expired-access-tok');
            expect(loaded?.refreshToken).toBe('valid-refresh-tok');
            expect(tm.IsTokenSetValid(loaded!)).toBe(false);
            expect(mockDb.getCredentialCalls.some((c) => c.expirationPolicy === 'warn')).toBe(true);

            // 2. Refresh via GetValidTokens succeeds using the decrypted refreshToken and persists without stamping ExpiresAt
            globalThis.fetch = vi.fn(async () =>
                new Response(
                    JSON.stringify({
                        access_token: 'fresh-access-tok',
                        refresh_token: 'fresh-refresh-tok',
                        token_type: 'Bearer',
                        expires_in: 3600,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
            ) as typeof fetch;

            const refreshed = await tm.GetValidTokens(
                CONN_ID,
                {
                    connectionId: CONN_ID,
                    serverId: SERVER_ID,
                    issuer: 'https://auth.example.com',
                    clientId: 'client-123',
                    redirectUris: ['https://api.example.com/oauth/callback'],
                    grantTypes: ['authorization_code', 'refresh_token'],
                    responseTypes: ['code'],
                    status: 'Active',
                    registrationResponse: '{}',
                },
                'https://auth.example.com/oauth/token',
                ALICE
            );
            expect(refreshed.accessToken).toBe('fresh-access-tok');
            expect(refreshed.refreshToken).toBe('fresh-refresh-tok');
            expect(mockDb.delegatedStores[mockDb.delegatedStores.length - 1]?.expiresAt).toBeUndefined();
            expect(mockDb.credentialExpiresAt.get(legacyCredId)).toBeNull();
        });

        it('P0-B: fallback storeCredential/UpdateCredential omits ExpiresAt, threads provider, and clears stale ExpiresAt', async () => {
            const tm = new TokenManager();
            const customProvider = {
                InstanceConnectionString: 'mssql://tenant-p0b:1433/mj',
                GetEntityObject: async (entityName: string) => {
                    const { Metadata } = await import('@memberjunction/core');
                    return new Metadata().GetEntityObject(entityName);
                },
            } as unknown as import('@memberjunction/core').IMetadataProvider;

            const initialTokens = {
                accessToken: 'prov-access-1',
                refreshToken: 'prov-refresh-1',
                tokenType: 'Bearer',
                expiresAt: Math.floor(Date.now() / 1000) + 3600,
                scope: 'read',
                issuer: 'https://auth.example.com',
                refreshCount: 0,
            };

            // First store with custom provider uses storeCredential (no ExpiresAt stamped!)
            await tm.StoreTokens(CONN_ID, initialTokens, ALICE, customProvider);
            expect(mockDb.storeCredentialOptions).toHaveLength(1);
            expect(mockDb.storeCredentialOptions[0].expiresAt).toBeUndefined();
            expect(mockDb.storeCredentialOptions[0].provider).toBe(customProvider);

            // Stamp a stale ExpiresAt on the stored credential and re-store -> UpdateCredential receives provider & ExpiresAt is cleared to null
            const storedId = mockDb.oauthTokens.get(CONN_ID)?.CredentialID;
            expect(storedId).toBeTruthy();
            mockDb.credentialExpiresAt.set(storedId!, new Date(Date.now() - 60_000));

            await tm.StoreTokens(CONN_ID, { ...initialTokens, accessToken: 'prov-access-2' }, ALICE, customProvider);
            expect(mockDb.updateCredentialCalls).toHaveLength(1);
            expect(mockDb.updateCredentialCalls[0].id).toBe(storedId);
            expect(mockDb.updateCredentialCalls[0].options?.provider).toBe(customProvider);
            expect(mockDb.credentialExpiresAt.get(storedId!)).toBeNull();
        });

        it('P1-9: persistOwnerBoundCredential rethrows CredentialAccessDeniedError and CredentialOwnerMismatchError without falling back to storageUser', async () => {
            const getSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
            const tm = new TokenManager();
            const sampleTokens = {
                accessToken: 'tok-1',
                refreshToken: 'ref-1',
                tokenType: 'Bearer',
                expiresAt: Math.floor(Date.now() / 1000) + 3600,
                issuer: 'https://auth.example.com',
                refreshCount: 0,
            };

            try {
                // 1. CredentialAccessDeniedError MUST NOT be swallowed into storageUser fallback
                const accessDenied = new Error('Impersonation sessions cannot store user-delegated credentials.');
                accessDenied.name = 'CredentialAccessDeniedError';
                mockDb.delegatedStoreError = accessDenied;
                await expect(tm.StoreTokens(CONN_ID, sampleTokens, ALICE)).rejects.toThrow(/Impersonation sessions/);
                expect(mockDb.storedCredentials).toHaveLength(0);

                // 2. CredentialOwnerMismatchError MUST NOT be swallowed into storageUser fallback
                const ownerMismatch = new Error('Credential owner mismatch');
                ownerMismatch.name = 'CredentialOwnerMismatchError';
                mockDb.delegatedStoreError = ownerMismatch;
                await expect(tm.StoreTokens(CONN_ID, sampleTokens, ALICE)).rejects.toThrow(/owner mismatch/i);
                expect(mockDb.storedCredentials).toHaveLength(0);

                // 3. Anonymous or impersonated caller is rejected before hitting CredentialEngine
                mockDb.delegatedStoreError = null;
                const anonAlice = { ...ALICE, IsMagicLinkAnonymous: true } as UserInfo;
                await expect(tm.StoreTokens(CONN_ID, sampleTokens, anonAlice)).rejects.toThrow(/non-anonymous/i);
                expect(mockDb.delegatedStores).toHaveLength(0);
            } finally {
                getSysSpy.mockRestore();
            }
        });

        it('P1-9: User B StoreTokens does not overwrite User A OAuthToken row, and User B RevokeCredentials never deletes shared or unlinked OAuthToken rows', async () => {
            const tm = new TokenManager();
            const baseTokens = {
                tokenType: 'Bearer',
                expiresAt: Math.floor(Date.now() / 1000) + 3600,
                scope: 'read',
                issuer: 'https://auth.example.com',
                refreshCount: 0,
            };

            // Alice stores first -> owns the MJ: O Auth Tokens row
            await tm.StoreTokens(CONN_ID, { ...baseTokens, accessToken: 'alice-tok', refreshToken: 'alice-ref' }, ALICE);
            const aliceCredId = mockDb.oauthTokens.get(CONN_ID)?.CredentialID;
            expect(aliceCredId).toBeTruthy();

            // Bob stores on same connection -> MUST NOT overwrite Alice's CredentialID on MJ: O Auth Tokens
            const bobExpiry = Math.floor(Date.now() / 1000) + 7200;
            await tm.StoreTokens(CONN_ID, { ...baseTokens, expiresAt: bobExpiry, accessToken: 'bob-tok', refreshToken: 'bob-ref', tokenType: 'DPoP', scope: 'write' }, BOB);
            expect(mockDb.oauthTokens.get(CONN_ID)?.CredentialID).toBe(aliceCredId);
            expect(mockDb.oauthTokens.get(CONN_ID)?.Scope).toBe('read');

            // Round-3 P1-1: Cold-load after cache eviction (new TokenManager + cleared cache) MUST return
            // Bob's real expiresAt, tokenType, and scope with IsTokenSetValid(loadedBob) === true
            TokenManagerState.Instance.TokenCache.clear();
            const coldTm = new TokenManager();
            const loadedBob = await coldTm.LoadTokens(CONN_ID, BOB);
            expect(loadedBob).not.toBeNull();
            expect(loadedBob?.accessToken).toBe('bob-tok');
            expect(loadedBob?.expiresAt).toBe(bobExpiry);
            expect(loadedBob?.tokenType).toBe('DPoP');
            expect(loadedBob?.scope).toBe('write');
            expect(coldTm.IsTokenSetValid(loadedBob!)).toBe(true);

            // Also verify cold-load works on the storageUser fallback path (e.g., UI user lacking direct MJ: Credentials write)
            const getSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
            try {
                mockDb.delegatedStoreError = new Error('UI user lacks direct write on MJ: Credentials');
                const bobFallbackExpiry = Math.floor(Date.now() / 1000) + 5400;
                await coldTm.StoreTokens(
                    CONN_ID,
                    { ...baseTokens, expiresAt: bobFallbackExpiry, accessToken: 'bob-fallback-tok', tokenType: 'Bearer', scope: 'repo:read' },
                    BOB
                );
                mockDb.delegatedStoreError = null;
                TokenManagerState.Instance.TokenCache.clear();
                const loadedBobFallback = await new TokenManager().LoadTokens(CONN_ID, BOB);
                expect(loadedBobFallback).not.toBeNull();
                expect(loadedBobFallback?.accessToken).toBe('bob-fallback-tok');
                expect(loadedBobFallback?.expiresAt).toBe(bobFallbackExpiry);
                expect(loadedBobFallback?.tokenType).toBe('Bearer');
                expect(loadedBobFallback?.scope).toBe('repo:read');
                expect(coldTm.IsTokenSetValid(loadedBobFallback!)).toBe(true);
            } finally {
                mockDb.delegatedStoreError = null;
                getSysSpy.mockRestore();
            }

            // Bob revokes -> deletes ONLY Bob's credential, leaves Alice's OAuthToken row & credential intact
            await tm.RevokeCredentials(CONN_ID, BOB);
            expect(mockDb.oauthTokens.has(CONN_ID)).toBe(true);
            expect(mockDb.oauthTokens.get(CONN_ID)?.CredentialID).toBe(aliceCredId);
            expect(mockDb.deletedTokenRowIds).toHaveLength(0);
            expect(mockDb.deletedCredentialIds).toHaveLength(1);
            expect(mockDb.deletedCredentialIds[0]).not.toBe(aliceCredId);

            // Simulate an unlinked shared row (CredentialID === null) while Bob stores & revokes again
            await tm.StoreTokens(CONN_ID, { ...baseTokens, accessToken: 'bob-tok-2' }, BOB);
            const row = mockDb.oauthTokens.get(CONN_ID)!;
            row.CredentialID = null;

            mockDb.deletedCredentialIds = [];
            mockDb.deletedTokenRowIds = [];
            await tm.RevokeCredentials(CONN_ID, BOB);
            // Non-owner Bob deletes his own UserOAuth3LO credential, NOT the unlinked shared OAuthToken row
            expect(mockDb.deletedCredentialIds).toHaveLength(1);
            expect(mockDb.deletedTokenRowIds).toHaveLength(0);
            expect(mockDb.oauthTokens.has(CONN_ID)).toBe(true);

            // Owner/System caller CAN clean up the unlinked shared OAuthToken row
            await tm.RevokeCredentials(CONN_ID, SYSTEM_USER);
            expect(mockDb.deletedTokenRowIds).toHaveLength(1);
            expect(mockDb.oauthTokens.has(CONN_ID)).toBe(false);
        });

        it('P1-9: MCPClientManager checks execute permission before reusing cached transport in connect() and TestConnection(), and detects user-scoped OAuth/3LO connections', async () => {
            const manager = new MCPClientManager();
            interface ManagerTestAccess {
                isUserScopedConnection(
                    serverConfig: { DefaultAuthType: string; OAuthIssuerURL?: string },
                    connectionConfig: { CredentialID?: string; AuthType?: string; Credential?: string }
                ): boolean;
                openClientConnection(
                    connectionId: string,
                    options: { contextUser: UserInfo }
                ): Promise<{
                    client: { close: () => Promise<void>; getServerVersion: () => { name: string; version: string } };
                    transport: { close: () => Promise<void> };
                    serverConfig: { ID: string; Name: string; DefaultAuthType: string; TransportType: string };
                    connectionConfig: { ID: string; AutoSyncTools: boolean };
                    baseDefaultTarget: undefined;
                    capabilities: Record<string, unknown>;
                }>;
                checkPermission(connectionId: string, user: UserInfo, perm: 'execute' | 'modify' | 'viewCredentials'): Promise<boolean>;
                updateConnectionStatus(connectionId: string, status: string, contextUser: UserInfo): Promise<void>;
            }

            const internals = manager as unknown as ManagerTestAccess;

            // 1. isUserScopedConnection handles OAuth2, OAuth, OAuthIssuerURL, joined UserOAuth3LO name, AND hidden 3LO credential when engine is loaded
            expect(internals.isUserScopedConnection({ DefaultAuthType: 'OAuth2' }, {})).toBe(true);
            expect(internals.isUserScopedConnection({ DefaultAuthType: 'OAuth' }, {})).toBe(true);
            expect(internals.isUserScopedConnection({ DefaultAuthType: 'None' }, { AuthType: 'OAuth2' })).toBe(true);
            expect(internals.isUserScopedConnection({ DefaultAuthType: 'None', OAuthIssuerURL: 'https://idp.example.com' }, {})).toBe(true);
            expect(internals.isUserScopedConnection({ DefaultAuthType: 'Bearer' }, { Credential: 'UserOAuth3LO:MCP:abc:def' })).toBe(true);
            mockDb.credentialEngineLoaded = true;
            expect(internals.isUserScopedConnection({ DefaultAuthType: 'Bearer' }, { CredentialID: 'hidden-3lo-cred-id' })).toBe(true);
            mockDb.credentialEngineLoaded = false;
            expect(internals.isUserScopedConnection({ DefaultAuthType: 'APIKey' }, { CredentialID: 'shared-api-key' })).toBe(false);

            // 2. connectSerialized & TestConnection enforce checkPermission BEFORE reusing an existing cached shared connection
            vi.spyOn(internals, 'updateConnectionStatus').mockResolvedValue(undefined);
            vi.spyOn(internals, 'openClientConnection').mockResolvedValue({
                client: {
                    close: vi.fn(async () => undefined),
                    getServerVersion: () => ({ name: 'Shared Server', version: '1.0.0' }),
                },
                transport: { close: vi.fn(async () => undefined) },
                serverConfig: {
                    ID: SERVER_ID,
                    Name: 'Shared APIKey Server',
                    DefaultAuthType: 'APIKey',
                    TransportType: 'StreamableHTTP',
                },
                connectionConfig: { ID: CONN_ID, AutoSyncTools: false },
                baseDefaultTarget: undefined,
                capabilities: {},
            });

            const checkPermSpy = vi
                .spyOn(internals, 'checkPermission')
                .mockImplementation(async (_cid, u) => u.ID === ALICE.ID);

            // Alice connects (shared connection gets cached)
            const aliceConn = await manager.connect(CONN_ID, { contextUser: ALICE, skipAutoSync: true, skipPermissionCheck: true });
            expect(manager.IsConnected(CONN_ID, ALICE)).toBe(true);

            // Unauthorized Bob MUST be rejected on BOTH connect() reuse, forceReconnect, and TestConnection()!
            await expect(manager.connect(CONN_ID, { contextUser: BOB, skipAutoSync: true })).rejects.toThrow(/Permission denied/i);
            await expect(manager.connect(CONN_ID, { contextUser: BOB, forceReconnect: true, skipAutoSync: true })).rejects.toThrow(/Permission denied/i);
            const bobTest = await manager.TestConnection(CONN_ID, { contextUser: BOB });
            expect(bobTest.success).toBe(false);
            expect(bobTest.error).toMatch(/Permission denied/i);
            // Alice's connection MUST still be alive and usable by Alice
            expect(await manager.connect(CONN_ID, { contextUser: ALICE, skipAutoSync: true })).toBe(aliceConn);
            const aliceTest = await manager.TestConnection(CONN_ID, { contextUser: ALICE });
            expect(aliceTest.success).toBe(true);
            expect(checkPermSpy).toHaveBeenCalled();

            await manager.disconnect(CONN_ID, { contextUser: ALICE, force: true });
        });

        it('P2-5: OAuthManager.updateAuthorizationState fails closed on missing UserID, and ClearExpiredAuthorizationStates/UpdateRegistrationStatus require Owner or System user', async () => {
            const oauthManager = new OAuthManager();
            const clientReg = new ClientRegistration();
            const regId = '88888888-8888-4888-8888-000000000001';
            const stateId = '99999999-9999-4999-8999-000000000001';

            // 1. updateAuthorizationState fails closed when loaded row has empty UserID
            mockDb.authStates.set(stateId, {
                ID: stateId,
                MCPServerConnectionID: CONN_ID,
                UserID: '',
                StateParameter: 'unowned-state',
                CodeVerifier: 'v',
                CodeChallenge: 'c',
                RedirectURI: 'https://api.example.com/oauth/callback',
                RequestedScopes: null,
                Status: 'Pending',
                AuthorizationURL: 'https://auth.example.com/authorize',
                ErrorCode: null,
                ErrorDescription: null,
                InitiatedAt: new Date(Date.now() - 600_000),
                ExpiresAt: new Date(Date.now() - 300_000),
                CompletedAt: null,
                FrontendReturnURL: null,
            });
            const oauthInternals = oauthManager as unknown as {
                updateAuthorizationState(id: string, status: 'Expired' | 'Failed' | 'Completed', user: UserInfo): Promise<void>;
            };
            await oauthInternals.updateAuthorizationState(stateId, 'Completed', ALICE);
            expect(mockDb.authStates.get(stateId)?.Status).toBe('Pending');

            // 2. ClearExpiredAuthorizationStates refuses non-owner ALICE and allows SYSTEM_USER
            await expect(oauthManager.ClearExpiredAuthorizationStates(ALICE)).rejects.toThrow(/Permission denied/i);
            const cleared = await oauthManager.ClearExpiredAuthorizationStates(SYSTEM_USER);
            expect(cleared).toBe(1);
            expect(mockDb.authStates.get(stateId)?.Status).toBe('Expired');

            // 3. UpdateRegistrationStatus refuses non-owner ALICE & non-UUID, and allows SYSTEM_USER
            mockDb.clientRegistrations.set(regId, { ID: regId, Status: 'Active' });
            await expect(clientReg.UpdateRegistrationStatus(regId, 'Revoked', ALICE)).rejects.toThrow(/Permission denied/i);
            await expect(clientReg.UpdateRegistrationStatus('not-a-uuid', 'Revoked', SYSTEM_USER)).rejects.toThrow(/valid UUID/i);
            await clientReg.UpdateRegistrationStatus(regId, 'Revoked', SYSTEM_USER);
            expect(mockDb.clientRegistrations.get(regId)?.Status).toBe('Revoked');
        });
    });
});
