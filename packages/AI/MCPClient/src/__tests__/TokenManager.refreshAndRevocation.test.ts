/**
 * @fileoverview Unit tests for TokenManager refresh serialization, persistence retry isolation,
 * and coordination between credential revocation and in-flight token loads or refreshes.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IMetadataProvider, Metadata, SYSTEM_USER_ID, UserInfo, WellKnownUserSource } from '@memberjunction/core';

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

interface StoredTokenRow {
    ID: string;
    MCPServerConnectionID: string;
    CredentialID: string | null;
    TokenType: string;
    ExpiresAt: Date;
    Scope: string | null;
    IssuerURL: string;
    LastRefreshAt: Date | null;
    RefreshCount: number;
}

interface StoredCredential {
    ID: string;
    name: string;
    values: { accessToken: string; refreshToken?: string; ownerUserId?: string };
}

const { harness } = vi.hoisted(() => ({
    harness: {
        tokenRows: new Map<string, StoredTokenRow>(),
        credentials: new Map<string, StoredCredential>(),
        nextId: 1,
        saveErrorQueue: [] as Error[],
        onGetCredential: null as null | (() => Promise<void>),
        onSaveToken: null as null | (() => Promise<void>),
        onDeleteToken: null as null | (() => Promise<void>),
        saveCount: 0,
        deleteCount: 0,
        /** Number of upcoming token Save() calls that return false. */
        saveFalseCount: 0,
        /** Number of upcoming token row reads that fail. */
        readFailureCount: 0,
        /** Entity whose Delete() returns false. */
        undeletableEntity: null as null | string,
        /** When set, non-matching callers are refused CRUD on System-only OAuth tables (P0-2 simulation). */
        systemOnlyUserId: null as null | string,
        /** The process-wide default provider; token state is shared per provider. */
        provider: {} as { InstanceConnectionString?: string },
        /** Token rows of a provider with its own database; every other provider reads `tokenRows`. */
        rowsOfProvider: new Map<object, Map<string, StoredTokenRow>>(),
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();

    function extractConnectionId(extraFilter?: string): string | null {
        const match = extraFilter?.match(/MCPServerConnectionID='([^']+)'/);
        return match ? match[1] : null;
    }

    function extractCredentialName(extraFilter?: string): string | null {
        const match = extraFilter?.match(/Name='([^']+)'/);
        return match ? match[1].replace(/''/g, "'") : null;
    }

    function assertSystemOnlyAllowed(entityName: string, user?: { ID?: string }): boolean {
        if (!harness.systemOnlyUserId) {
            return true;
        }
        if (entityName === 'MJ: O Auth Tokens' || entityName === 'MJ: Credentials') {
            return Boolean(user?.ID && user.ID.toLowerCase() === harness.systemOnlyUserId.toLowerCase());
        }
        return true;
    }

    class FakeRunView {
        constructor(private readonly provider?: object) {}

        static FromMetadataProvider(provider: object) {
            return new FakeRunView(provider);
        }

        async RunView(params: { EntityName: string; ExtraFilter?: string }, contextUser?: { ID?: string }) {
            if (!assertSystemOnlyAllowed(params.EntityName, contextUser)) {
                return { Success: false, Results: [], ErrorMessage: `Permission denied on ${params.EntityName}` };
            }
            if (params.EntityName === 'MJ: O Auth Tokens') {
                if (harness.readFailureCount > 0) {
                    harness.readFailureCount--;
                    return { Success: false, Results: [], ErrorMessage: 'deadlock victim' };
                }
                const connId = extractConnectionId(params.ExtraFilter);
                const rows = (this.provider && harness.rowsOfProvider.get(this.provider)) ?? harness.tokenRows;
                const row = connId ? rows.get(connId) : undefined;
                return {
                    Success: true,
                    Results: row ? [{ ...row }] : [],
                };
            }
            if (params.EntityName === 'MJ: Credentials') {
                const name = extractCredentialName(params.ExtraFilter);
                if (name) {
                    const match = Array.from(harness.credentials.values()).find(
                        (c) => c.name.toLowerCase() === name.toLowerCase()
                    );
                    return { Success: true, Results: match ? [{ ID: match.ID }] : [] };
                }
            }
            return { Success: true, Results: [] };
        }
    }

    class FakeEntity {
        private data: Record<string, unknown> = {};
        private loadedId: string | null = null;
        private readonly entityName: string;
        private readonly contextUser?: { ID?: string };

        constructor(entityName: string, contextUser?: { ID?: string }) {
            this.entityName = entityName;
            this.contextUser = contextUser;
        }

        NewRecord() {
            this.loadedId = null;
            this.data = {};
        }

        async InnerLoad(key: { KeyValuePairs: Array<{ Value: string }> }) {
            if (!assertSystemOnlyAllowed(this.entityName, this.contextUser)) {
                return false;
            }
            const id = key.KeyValuePairs[0]?.Value;
            if (this.entityName === 'MJ: O Auth Tokens') {
                for (const row of harness.tokenRows.values()) {
                    if (row.ID === id) {
                        this.loadedId = row.ID;
                        this.data = { ...row };
                        return true;
                    }
                }
                return false;
            }
            if (this.entityName === 'MJ: Credentials') {
                if (id && harness.credentials.has(id)) {
                    this.loadedId = id;
                    return true;
                }
                return false;
            }
            return false;
        }

        Set(field: string, value: unknown) {
            this.data[field] = value;
        }

        async Save() {
            if (!assertSystemOnlyAllowed(this.entityName, this.contextUser)) {
                return false;
            }
            if (this.entityName === 'MJ: O Auth Tokens') {
                if (harness.onSaveToken) {
                    await harness.onSaveToken();
                }
                const nextError = harness.saveErrorQueue.shift();
                if (nextError) {
                    throw nextError;
                }
                if (harness.saveFalseCount > 0) {
                    harness.saveFalseCount--;
                    return false;
                }
                harness.saveCount++;
                const connId = String(this.data['MCPServerConnectionID']);
                const id = this.loadedId ?? `tok-${harness.nextId++}`;
                const row: StoredTokenRow = {
                    ID: id,
                    MCPServerConnectionID: connId,
                    CredentialID: (this.data['CredentialID'] as string | null) ?? null,
                    TokenType: String(this.data['TokenType'] ?? 'Bearer'),
                    ExpiresAt: this.data['ExpiresAt'] as Date,
                    Scope: (this.data['Scope'] as string | null) ?? null,
                    IssuerURL: String(this.data['IssuerURL'] ?? 'https://auth.example.com'),
                    LastRefreshAt: (this.data['LastRefreshAt'] as Date | null) ?? null,
                    RefreshCount: Number(this.data['RefreshCount'] ?? 0),
                };
                harness.tokenRows.set(connId, row);
            }
            return true;
        }

        async Delete() {
            if (!assertSystemOnlyAllowed(this.entityName, this.contextUser)) {
                return false;
            }
            if (this.entityName === harness.undeletableEntity) {
                return false;
            }
            if (this.entityName === 'MJ: O Auth Tokens') {
                if (harness.onDeleteToken) {
                    await harness.onDeleteToken();
                }
                harness.deleteCount++;
                for (const [connId, row] of harness.tokenRows.entries()) {
                    if (row.ID === this.loadedId) {
                        harness.tokenRows.delete(connId);
                        break;
                    }
                }
            } else if (this.entityName === 'MJ: Credentials' && this.loadedId) {
                harness.credentials.delete(this.loadedId);
            }
            return true;
        }
    }

    class FakeMetadata {
        static get Provider() {
            return harness.provider;
        }

        async GetEntityObject(entityName: string, contextUser?: { ID?: string }) {
            return new FakeEntity(entityName, contextUser);
        }
    }

    return {
        ...actual,
        Metadata: FakeMetadata,
        RunView: FakeRunView,
        LogStatus: () => undefined,
        LogError: () => undefined,
    };
});

vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            storeCredential: vi.fn(async (_type: string, name: string, values: { accessToken: string; refreshToken?: string; ownerUserId?: string }) => {
                const id = `cred-${harness.nextId++}`;
                harness.credentials.set(id, { ID: id, name, values: { ...values } });
                return { ID: id };
            }),
            updateCredential: vi.fn(async (id: string, values: { accessToken: string; refreshToken?: string; ownerUserId?: string }) => {
                const existing = harness.credentials.get(id);
                harness.credentials.set(id, { ID: id, name: existing?.name ?? id, values: { ...values } });
            }),
            getCredential: vi.fn(async (name: string, options: { credentialId?: string }) => {
                let cred: StoredCredential | undefined;
                if (options.credentialId) {
                    cred = harness.credentials.get(options.credentialId);
                } else {
                    cred = Array.from(harness.credentials.values()).find(
                        (c) => c.name.toLowerCase() === name.toLowerCase()
                    );
                }
                if (!cred) {
                    throw new Error(`Credential ${options.credentialId ?? name} not found`);
                }
                const snapshot = { ...cred.values };
                if (harness.onGetCredential) {
                    await harness.onGetCredential();
                }
                return { credential: { ID: cred.ID }, values: snapshot };
            }),
        },
    },
}));

vi.mock('../oauth/OAuthAuditLogger.js', () => ({
    GetOAuthAuditLogger: () => ({
        logTokenRefreshed: vi.fn(async () => undefined),
        logTokenRefreshFailed: vi.fn(async () => undefined),
        logCredentialsRevoked: vi.fn(async () => undefined),
    }),
}));

import { TokenManager } from '../oauth/TokenManager.js';
import type { OAuthClientRegistration, OAuthTokenSet } from '../oauth/types.js';

const CONNECTION_ID = 'c0000000-0000-4000-8000-000000000001';
const USER_A = { ID: 'a0000000-0000-4000-8000-00000000000a', Email: 'a@example.com' } as UserInfo;
const USER_B = { ID: 'b0000000-0000-4000-8000-00000000000b', Email: 'b@example.com' } as UserInfo;
const TOKEN_ENDPOINT = 'https://auth.example.com/oauth/token';

const CLIENT_REG: OAuthClientRegistration = {
    connectionId: CONNECTION_ID,
    serverId: 'd0000000-0000-4000-8000-000000000001',
    issuer: 'https://auth.example.com',
    clientId: 'client-1',
    redirectUris: ['https://app.example.com/oauth/callback'],
    grantTypes: ['authorization_code', 'refresh_token'],
    responseTypes: ['code'],
    status: 'Active',
    registrationResponse: '{}',
};

function seedStoredToken(opts: {
    accessToken: string;
    refreshToken?: string;
    expiresInSeconds: number;
    refreshCount?: number;
    ownerUserId?: string | null;
    updateTokenRow?: boolean;
}): OAuthTokenSet {
    const expiresAt = Math.floor(Date.now() / 1000) + opts.expiresInSeconds;
    const ownerUserId = opts.ownerUserId === undefined ? USER_A.ID : opts.ownerUserId;
    const credId = `cred-${harness.nextId++}`;
    const credName = ownerUserId
        ? `UserOAuth3LO:MCP:${CONNECTION_ID.toLowerCase()}:${ownerUserId.toLowerCase()}`
        : `UserOAuth3LO:MCP:${CONNECTION_ID.toLowerCase()}`;
    harness.credentials.set(credId, {
        ID: credId,
        name: credName,
        values: {
            accessToken: opts.accessToken,
            refreshToken: opts.refreshToken,
            ...(ownerUserId ? { ownerUserId } : {}),
        },
    });
    if (opts.updateTokenRow !== false) {
        harness.tokenRows.set(CONNECTION_ID, {
            ID: `tok-${harness.nextId++}`,
            MCPServerConnectionID: CONNECTION_ID,
            CredentialID: credId,
            TokenType: 'Bearer',
            ExpiresAt: new Date(expiresAt * 1000),
            Scope: 'read',
            IssuerURL: 'https://auth.example.com',
            LastRefreshAt: null,
            RefreshCount: opts.refreshCount ?? 0,
        });
    }
    return {
        accessToken: opts.accessToken,
        tokenType: 'Bearer',
        expiresAt,
        refreshToken: opts.refreshToken,
        scope: 'read',
        issuer: 'https://auth.example.com',
        refreshCount: opts.refreshCount ?? 0,
    };
}

let databaseCount = 0;

/** A provider for a database that no other provider in this file uses, so no token state is shared. */
function newDatabase(): IMetadataProvider {
    const connection = { InstanceConnectionString: `mssql://db-${++databaseCount}:1433/mj` };
    return Object.assign(new Metadata(), connection) as unknown as IMetadataProvider;
}

describe('TokenManager refresh serialization and revocation coordination', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        harness.tokenRows.clear();
        harness.credentials.clear();
        harness.nextId = 1;
        harness.saveErrorQueue = [];
        harness.onGetCredential = null;
        harness.onSaveToken = null;
        harness.onDeleteToken = null;
        harness.saveCount = 0;
        harness.deleteCount = 0;
        harness.saveFalseCount = 0;
        harness.readFailureCount = 0;
        harness.undeletableEntity = null;
        harness.systemOnlyUserId = null;
        harness.provider = {};
        harness.rowsOfProvider.clear();
        vi.restoreAllMocks();
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        vi.useRealTimers();
    });

    it('reuses already-refreshed stored tokens instead of re-submitting a consumed refresh token after lock release', async () => {
        seedStoredToken({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            expiresInSeconds: -60,
        });

        const submittedRefreshTokens: string[] = [];
        globalThis.fetch = vi.fn(async (_url, init) => {
            const body = new URLSearchParams(String(init?.body ?? ''));
            submittedRefreshTokens.push(body.get('refresh_token') ?? '');
            return new Response(
                JSON.stringify({
                    access_token: 'access-2',
                    token_type: 'Bearer',
                    expires_in: 3600,
                    refresh_token: 'refresh-2',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as typeof fetch;

        const manager = new TokenManager();

        // Two snapshots of the same user load the expired token set before either refreshes
        const firstSnapshot = await manager.LoadTokens(CONNECTION_ID, USER_A);
        const secondSnapshot = await manager.LoadTokens(CONNECTION_ID, USER_A);
        expect(firstSnapshot?.refreshToken).toBe('refresh-1');
        expect(secondSnapshot?.refreshToken).toBe('refresh-1');

        // First call refreshes and releases refreshLocks
        const resultFirst = await manager.RefreshTokens(CONNECTION_ID, firstSnapshot!, CLIENT_REG, TOKEN_ENDPOINT, USER_A);
        expect(resultFirst.success).toBe(true);
        expect(resultFirst.tokens?.accessToken).toBe('access-2');
        expect(resultFirst.tokens?.refreshToken).toBe('refresh-2');

        // Second call later enters RefreshTokens with its stale snapshot
        const resultSecond = await manager.RefreshTokens(CONNECTION_ID, secondSnapshot!, CLIENT_REG, TOKEN_ENDPOINT, USER_A);
        expect(resultSecond.success).toBe(true);
        expect(resultSecond.tokens?.accessToken).toBe('access-2');
        expect(resultSecond.tokens?.refreshToken).toBe('refresh-2');

        // The rotating refresh token must only be submitted once
        expect(submittedRefreshTokens).toEqual(['refresh-1']);

        // Cross-user isolation (F-11 / F-05): USER_B must not be able to read USER_A's owner-bound tokens
        const crossUserLoad = await manager.LoadTokens(CONNECTION_ID, USER_B);
        expect(crossUserLoad).toBeNull();
    });

    it('uses the latest stored refresh token if stored tokens rotated and expired again before caller enters RefreshTokens', async () => {
        const staleSnapshot: OAuthTokenSet = {
            accessToken: 'access-1',
            tokenType: 'Bearer',
            expiresAt: Math.floor(Date.now() / 1000) - 600,
            refreshToken: 'refresh-1',
            scope: 'read',
            issuer: 'https://auth.example.com',
            refreshCount: 0,
        };

        // DB already holds a newer rotated token set that is also expired
        seedStoredToken({
            accessToken: 'access-2',
            refreshToken: 'refresh-2',
            expiresInSeconds: -60,
            refreshCount: 1,
        });

        const submittedRefreshTokens: string[] = [];
        globalThis.fetch = vi.fn(async (_url, init) => {
            const body = new URLSearchParams(String(init?.body ?? ''));
            submittedRefreshTokens.push(body.get('refresh_token') ?? '');
            return new Response(
                JSON.stringify({
                    access_token: 'access-3',
                    token_type: 'Bearer',
                    expires_in: 3600,
                    refresh_token: 'refresh-3',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as typeof fetch;

        const manager = new TokenManager();
        const result = await manager.RefreshTokens(CONNECTION_ID, staleSnapshot, CLIENT_REG, TOKEN_ENDPOINT, USER_A);

        expect(result.success).toBe(true);
        expect(result.tokens?.accessToken).toBe('access-3');
        expect(result.tokens?.refreshToken).toBe('refresh-3');
        expect(submittedRefreshTokens).toEqual(['refresh-2']);
    });

    it('retries StoreTokens without re-calling the token endpoint on transient persistence failure', async () => {
        vi.useFakeTimers();

        const expired = seedStoredToken({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            expiresInSeconds: -60,
        });

        harness.saveErrorQueue.push(new Error('timeout writing token row'));

        const submittedRefreshTokens: string[] = [];
        globalThis.fetch = vi.fn(async (_url, init) => {
            const body = new URLSearchParams(String(init?.body ?? ''));
            submittedRefreshTokens.push(body.get('refresh_token') ?? '');
            return new Response(
                JSON.stringify({
                    access_token: 'access-2',
                    token_type: 'Bearer',
                    expires_in: 3600,
                    refresh_token: 'refresh-2',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as typeof fetch;

        const manager = new TokenManager();
        const refreshPromise = manager.RefreshTokens(CONNECTION_ID, expired, CLIENT_REG, TOKEN_ENDPOINT, USER_A);

        await vi.advanceTimersByTimeAsync(1500);
        const result = await refreshPromise;

        expect(result.success).toBe(true);
        expect(result.tokens?.accessToken).toBe('access-2');
        expect(result.tokens?.refreshToken).toBe('refresh-2');
        expect(submittedRefreshTokens).toEqual(['refresh-1']);
        expect(harness.saveCount).toBe(1);
    });

    it('does not populate tokenCache when RevokeCredentials runs during an in-flight LoadTokens', async () => {
        seedStoredToken({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            expiresInSeconds: 3600,
        });

        const loadEnteredCredRead = createDeferred<void>();
        const releaseCredRead = createDeferred<void>();
        let blockedOnce = false;
        harness.onGetCredential = async () => {
            if (!blockedOnce) {
                blockedOnce = true;
                loadEnteredCredRead.resolve();
                await releaseCredRead.promise;
            }
        };

        const manager = new TokenManager();
        const loadPromise = manager.LoadTokens(CONNECTION_ID, USER_A);

        await loadEnteredCredRead.promise;

        // Revoke while LoadTokens is mid-flight
        await manager.RevokeCredentials(CONNECTION_ID, USER_A);

        // Allow the earlier LoadTokens credential read to finish
        releaseCredRead.resolve();
        await loadPromise;

        // Subsequent LoadTokens must see no cached or persisted tokens
        const afterRevoke = await manager.LoadTokens(CONNECTION_ID, USER_A);
        expect(afterRevoke).toBeNull();
    });

    it('aborts storing refreshed tokens when RevokeCredentials runs during token exchange', async () => {
        const expired = seedStoredToken({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            expiresInSeconds: -60,
        });

        const exchangeStarted = createDeferred<void>();
        const releaseExchange = createDeferred<void>();

        globalThis.fetch = vi.fn(async () => {
            exchangeStarted.resolve();
            await releaseExchange.promise;
            return new Response(
                JSON.stringify({
                    access_token: 'access-2',
                    token_type: 'Bearer',
                    expires_in: 3600,
                    refresh_token: 'refresh-2',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as typeof fetch;

        const manager = new TokenManager();
        const refreshPromise = manager.RefreshTokens(CONNECTION_ID, expired, CLIENT_REG, TOKEN_ENDPOINT, USER_A);

        await exchangeStarted.promise;

        const revokePromise = manager.RevokeCredentials(CONNECTION_ID, USER_A);

        releaseExchange.resolve();

        const [refreshResult] = await Promise.all([refreshPromise, revokePromise]);

        expect(refreshResult.success).toBe(false);
        expect(refreshResult.requiresReauthorization).toBe(true);
        expect(harness.saveCount).toBe(0);
        expect(harness.tokenRows.size).toBe(0);
        expect(await manager.LoadTokens(CONNECTION_ID, USER_A)).toBeNull();
    });

    it('serializes RevokeCredentials after an in-flight StoreTokens so credentials are deleted cleanly', async () => {
        const expired = seedStoredToken({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            expiresInSeconds: -60,
        });

        const saveStarted = createDeferred<void>();
        const releaseSave = createDeferred<void>();
        harness.onSaveToken = async () => {
            saveStarted.resolve();
            await releaseSave.promise;
        };

        globalThis.fetch = vi.fn(async () => {
            return new Response(
                JSON.stringify({
                    access_token: 'access-2',
                    token_type: 'Bearer',
                    expires_in: 3600,
                    refresh_token: 'refresh-2',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as typeof fetch;

        const manager = new TokenManager();
        const refreshPromise = manager.RefreshTokens(CONNECTION_ID, expired, CLIENT_REG, TOKEN_ENDPOINT, USER_A);

        await saveStarted.promise;

        let revokeFinished = false;
        const revokePromise = manager.RevokeCredentials(CONNECTION_ID, USER_A).then(() => {
            revokeFinished = true;
        });

        // Yield microtasks so RevokeCredentials progresses as far as it can while StoreTokens is blocked
        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
        }
        // RevokeCredentials must wait for the in-flight refresh before completing DB deletion
        expect(revokeFinished).toBe(false);

        releaseSave.resolve();
        await Promise.all([refreshPromise, revokePromise]);

        expect(revokeFinished).toBe(true);
        expect(harness.tokenRows.size).toBe(0);
        expect(harness.credentials.size).toBe(0);
        expect(await manager.LoadTokens(CONNECTION_ID, USER_A)).toBeNull();
    });

    it('supports storing and loading new tokens after revocation completes', async () => {
        seedStoredToken({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            expiresInSeconds: 3600,
        });

        const manager = new TokenManager();
        await manager.RevokeCredentials(CONNECTION_ID, USER_A);
        expect(await manager.LoadTokens(CONNECTION_ID, USER_A)).toBeNull();

        const freshTokens: OAuthTokenSet = {
            accessToken: 'access-fresh',
            tokenType: 'Bearer',
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
            refreshToken: 'refresh-fresh',
            scope: 'read',
            issuer: 'https://auth.example.com',
            refreshCount: 0,
        };
        await manager.StoreTokens(CONNECTION_ID, freshTokens, USER_A);

        const loaded = await manager.LoadTokens(CONNECTION_ID, USER_A);
        expect(loaded?.accessToken).toBe('access-fresh');
        expect(loaded?.refreshToken).toBe('refresh-fresh');
    });

    it('still retries exchangeRefreshToken on transient token endpoint failure', async () => {
        vi.useFakeTimers();

        const expired = seedStoredToken({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            expiresInSeconds: -60,
        });

        let fetchCalls = 0;
        globalThis.fetch = vi.fn(async () => {
            fetchCalls++;
            if (fetchCalls === 1) {
                return new Response(JSON.stringify({ error: 'server_error' }), {
                    status: 503,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            return new Response(
                JSON.stringify({
                    access_token: 'access-2',
                    token_type: 'Bearer',
                    expires_in: 3600,
                    refresh_token: 'refresh-2',
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
        }) as typeof fetch;

        const manager = new TokenManager();
        const refreshPromise = manager.RefreshTokens(CONNECTION_ID, expired, CLIENT_REG, TOKEN_ENDPOINT, USER_A);

        await vi.advanceTimersByTimeAsync(1500);
        const result = await refreshPromise;

        expect(result.success).toBe(true);
        expect(result.tokens?.accessToken).toBe('access-2');
        expect(fetchCalls).toBe(2);
    });

    /** Token endpoint that answers every request with a new token set. */
    function stubTokenEndpoint() {
        const fetchMock = vi.fn(
            async (_url: string, _init: RequestInit) =>
                new Response(
                    JSON.stringify({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }),
                    { status: 200 }
                )
        );
        globalThis.fetch = fetchMock as typeof fetch;
        return fetchMock;
    }

    it('a revocation reaches the cache of every TokenManager on the same database, and only that database', async () => {
        const stored = { accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: 3600 };
        const databaseA = { InstanceConnectionString: 'mssql://a:1433/one' };
        const databaseB = { InstanceConnectionString: 'mssql://b:1433/one' };
        seedStoredToken(stored);
        const manager = new TokenManager();
        harness.provider = databaseA;
        await manager.LoadTokens(CONNECTION_ID, USER_A);
        harness.provider = databaseB;
        await manager.LoadTokens(CONNECTION_ID, USER_A);

        harness.provider = { ...databaseA };
        await new TokenManager().RevokeCredentials(CONNECTION_ID.toUpperCase(), USER_A);
        harness.tokenRows.clear();

        harness.provider = databaseA;
        expect(await manager.LoadTokens(CONNECTION_ID, USER_A)).toBeNull();
        harness.provider = databaseB;
        expect((await manager.LoadTokens(CONNECTION_ID, USER_A))?.accessToken).toBe('access-1');
    });

    it('LoadTokens does not return a token that was revoked through the same provider', async () => {
        seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: 3600 });
        harness.provider = newDatabase();
        const other = newDatabase();
        const manager = new TokenManager();
        await manager.LoadTokens(CONNECTION_ID, USER_A, other);

        await manager.RevokeCredentials(CONNECTION_ID, USER_A, other);

        expect(await manager.LoadTokens(CONNECTION_ID, USER_A, other)).toBeNull();
    });

    it('LoadTokens reads the token row through the given provider', async () => {
        seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: 3600 });
        const other = newDatabase();
        const row = harness.tokenRows.get(CONNECTION_ID)!;
        harness.rowsOfProvider.set(other, new Map([[CONNECTION_ID, { ...row, IssuerURL: 'https://other.example.com' }]]));

        const tokens = await new TokenManager().LoadTokens(CONNECTION_ID, USER_A, other);

        expect(tokens?.issuer).toBe('https://other.example.com');
    });

    it('a revocation through a provider stops a refresh that runs through the same provider', async () => {
        seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: -60 });
        harness.provider = newDatabase();
        const other = newDatabase();
        const started = createDeferred<void>();
        const release = createDeferred<void>();
        globalThis.fetch = vi.fn(async () => {
            started.resolve();
            await release.promise;
            return new Response(JSON.stringify({ access_token: 'access-2', expires_in: 3600 }), { status: 200 });
        }) as typeof fetch;
        const manager = new TokenManager();

        const refresh = manager.GetValidTokens(CONNECTION_ID, CLIENT_REG, TOKEN_ENDPOINT, USER_A, other);
        const refused = expect(refresh).rejects.toThrow('Credentials were revoked');
        await started.promise;
        const revoke = manager.RevokeCredentials(CONNECTION_ID, USER_A, other);
        release.resolve();

        await refused;
        await revoke;
        expect(harness.saveCount).toBe(0);
    });

    it('a revocation through one TokenManager stops a refresh that runs in another from storing its tokens', async () => {
        const expired = seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: -60 });
        const started = createDeferred<void>();
        const release = createDeferred<void>();
        globalThis.fetch = vi.fn(async () => {
            started.resolve();
            await release.promise;
            return new Response(
                JSON.stringify({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 }),
                { status: 200 }
            );
        }) as typeof fetch;

        const refresh = new TokenManager().RefreshTokens(CONNECTION_ID, expired, CLIENT_REG, TOKEN_ENDPOINT, USER_A);
        await started.promise;
        const revoke = new TokenManager().RevokeCredentials(CONNECTION_ID, USER_A);
        release.resolve();

        expect((await refresh).success).toBe(false);
        await revoke;
        expect(harness.tokenRows.has(CONNECTION_ID)).toBe(false);
        expect(harness.saveCount).toBe(0);
    });

    it('ends a token endpoint request at the time limit and tries again', async () => {
        const expired = seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: -60 });
        const timedOut = AbortSignal.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
        const timeoutSpy = vi
            .spyOn(AbortSignal, 'timeout')
            .mockReturnValueOnce(timedOut)
            .mockReturnValue(new AbortController().signal);
        const answer = stubTokenEndpoint();
        const endpoint = vi.fn(async (url: string, init: RequestInit) => {
            init.signal?.throwIfAborted();
            return answer(url, init);
        });
        globalThis.fetch = endpoint as typeof fetch;

        const result = await new TokenManager().RefreshTokens(CONNECTION_ID, expired, CLIENT_REG, TOKEN_ENDPOINT, USER_A);

        expect(result.success).toBe(true);
        expect(endpoint).toHaveBeenCalledTimes(2);
        timeoutSpy.mockRestore();
    });

    it('retries the store when Save() returns false, without a second token exchange', async () => {
        const expired = seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: -60 });
        const endpoint = stubTokenEndpoint();
        harness.saveFalseCount = 1;

        const result = await new TokenManager().RefreshTokens(CONNECTION_ID, expired, CLIENT_REG, TOKEN_ENDPOINT, USER_A);

        expect(result.success).toBe(true);
        expect(endpoint).toHaveBeenCalledTimes(1);
        expect(harness.saveCount).toBe(1);
    });

    it.each(['MJ: O Auth Tokens', 'MJ: Credentials'])('RevokeCredentials rejects when %s cannot be deleted', async (entityName) => {
        seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: 3600 });
        harness.undeletableEntity = entityName;
        await expect(new TokenManager().RevokeCredentials(CONNECTION_ID, USER_A)).rejects.toThrow(/delete/i);
    });

    it('RevokeCredentials rejects when the stored token cannot be read', async () => {
        seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: 3600 });
        harness.readFailureCount = 1;
        await expect(new TokenManager().RevokeCredentials(CONNECTION_ID, USER_A)).rejects.toThrow('deadlock victim');
    });

    it('refreshes with the tokens of the caller when the stored token cannot be read', async () => {
        const expired = seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: -60 });
        const endpoint = stubTokenEndpoint();
        harness.readFailureCount = 1;

        const result = await new TokenManager().RefreshTokens(CONNECTION_ID, expired, CLIENT_REG, TOKEN_ENDPOINT, USER_A);

        expect(result).toMatchObject({ success: true, requiresReauthorization: false });
        expect(String(endpoint.mock.calls[0][1].body)).toContain('refresh_token=refresh-1');
    });

    it('StoreTokens rejects when the existing row cannot be read', async () => {
        const tokens = seedStoredToken({ accessToken: 'access-1', refreshToken: 'refresh-1', expiresInSeconds: 3600 });
        harness.readFailureCount = 1;
        await expect(new TokenManager().StoreTokens(CONNECTION_ID, tokens, USER_A)).rejects.toThrow('deadlock victim');
        expect(harness.saveCount).toBe(0);
    });

    it('P0-1: isolates concurrent RefreshTokens and stored credentials across different users sharing one connection', async () => {
        const aliceExpired = seedStoredToken({
            accessToken: 'alice-access-1',
            refreshToken: 'alice-refresh-1',
            expiresInSeconds: -60,
            ownerUserId: USER_A.ID,
        });
        const bobExpired = seedStoredToken({
            accessToken: 'bob-access-1',
            refreshToken: 'bob-refresh-1',
            expiresInSeconds: -60,
            ownerUserId: USER_B.ID,
        });

        const aliceGate = createDeferred<void>();
        const aliceStarted = createDeferred<void>();
        let tokenEndpointCalls = 0;

        globalThis.fetch = vi.fn(async (_url: string, init: RequestInit) => {
            tokenEndpointCalls++;
            const body = String(init.body ?? '');
            if (body.includes('refresh_token=alice-refresh-1')) {
                aliceStarted.resolve();
                await aliceGate.promise;
                return new Response(
                    JSON.stringify({
                        access_token: 'alice-access-2',
                        refresh_token: 'alice-refresh-2',
                        expires_in: 3600,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (body.includes('refresh_token=bob-refresh-1')) {
                return new Response(
                    JSON.stringify({
                        access_token: 'bob-access-2',
                        refresh_token: 'bob-refresh-2',
                        expires_in: 3600,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            throw new Error(`Unexpected refresh body: ${body}`);
        }) as typeof fetch;

        const manager = new TokenManager();
        const alicePromise = manager.RefreshTokens(CONNECTION_ID, aliceExpired, CLIENT_REG, TOKEN_ENDPOINT, USER_A);
        await aliceStarted.promise;

        // While Alice's refresh is still in flight, Bob refreshes on the SAME connection ID.
        // Bob must NOT wait on or receive Alice's RefreshLocks promise.
        const bobResult = await manager.RefreshTokens(CONNECTION_ID, bobExpired, CLIENT_REG, TOKEN_ENDPOINT, USER_B);
        expect(bobResult.success).toBe(true);
        expect(bobResult.tokens?.accessToken).toBe('bob-access-2');

        aliceGate.resolve();
        const aliceResult = await alicePromise;
        expect(aliceResult.success).toBe(true);
        expect(aliceResult.tokens?.accessToken).toBe('alice-access-2');
        expect(tokenEndpointCalls).toBe(2);

        // Cold in-memory cache (new provider key backed by the same DB rows) reads each user's own credential without cross-overwrite.
        const coldProvider = newDatabase();
        const freshManager = new TokenManager();
        expect((await freshManager.LoadTokens(CONNECTION_ID, USER_A, coldProvider))?.accessToken).toBe('alice-access-2');
        expect((await freshManager.LoadTokens(CONNECTION_ID, USER_B, coldProvider))?.accessToken).toBe('bob-access-2');

        // Revoking Alice removes only Alice's credential; Bob keeps his tokens.
        await freshManager.RevokeCredentials(CONNECTION_ID, USER_A, coldProvider);
        expect(await freshManager.LoadTokens(CONNECTION_ID, USER_A, coldProvider)).toBeNull();
        expect((await freshManager.LoadTokens(CONNECTION_ID, USER_B, coldProvider))?.accessToken).toBe('bob-access-2');
    });

    it('P0-1: LoadTokens fails closed when ownerUserId is missing for non-system callers, while allowing System user', async () => {
        const systemUser = { ID: SYSTEM_USER_ID, Email: 'system@example.com' } as UserInfo;
        const isSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u?.ID && u.ID.toLowerCase() === SYSTEM_USER_ID.toLowerCase())
        );
        try {
            // Seed a legacy/unowned credential lacking ownerUserId
            const credId = `cred-unowned-${harness.nextId++}`;
            harness.credentials.set(credId, {
                ID: credId,
                name: `OAuth:${CONNECTION_ID}`,
                values: { accessToken: 'legacy-token', refreshToken: 'legacy-refresh' },
            });
            harness.tokenRows.set(CONNECTION_ID, {
                ID: `tok-unowned-${harness.nextId++}`,
                MCPServerConnectionID: CONNECTION_ID,
                CredentialID: credId,
                TokenType: 'Bearer',
                ExpiresAt: new Date(Date.now() + 3600_000),
                Scope: 'read',
                IssuerURL: 'https://auth.example.com',
                LastRefreshAt: null,
                RefreshCount: 0,
            });

            const manager = new TokenManager();
            expect(await manager.LoadTokens(CONNECTION_ID, USER_A)).toBeNull();
            expect((await manager.LoadTokens(CONNECTION_ID, systemUser))?.accessToken).toBe('legacy-token');
        } finally {
            isSysSpy.mockRestore();
        }
    });

    it('P0-2: non-owner UI user succeeds on Store/Load/Refresh/Revoke when OAuth tables are System-only', async () => {
        const systemUser = { ID: SYSTEM_USER_ID, Email: 'system@example.com' } as UserInfo;
        harness.systemOnlyUserId = SYSTEM_USER_ID;
        const getSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        const isSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u?.ID && u.ID.toLowerCase() === SYSTEM_USER_ID.toLowerCase())
        );
        try {
            const manager = new TokenManager();
            const initialTokens: OAuthTokenSet = {
                accessToken: 'ui-access-1',
                refreshToken: 'ui-refresh-1',
                tokenType: 'Bearer',
                expiresAt: Math.floor(Date.now() / 1000) - 60,
                scope: 'read',
                issuer: 'https://auth.example.com',
                refreshCount: 0,
            };

            await manager.StoreTokens(CONNECTION_ID, initialTokens, USER_A);
            expect((await manager.LoadTokens(CONNECTION_ID, USER_A))?.accessToken).toBe('ui-access-1');
            // Cross-user isolation MUST still hold even though storage runs under System user
            expect(await manager.LoadTokens(CONNECTION_ID, USER_B)).toBeNull();

            stubTokenEndpoint();
            const refreshed = await manager.RefreshTokens(CONNECTION_ID, initialTokens, CLIENT_REG, TOKEN_ENDPOINT, USER_A);
            expect(refreshed.success).toBe(true);
            expect(refreshed.tokens?.accessToken).toBe('access-2');

            await manager.RevokeCredentials(CONNECTION_ID, USER_A);
            expect(await manager.LoadTokens(CONNECTION_ID, USER_A)).toBeNull();
        } finally {
            getSysSpy.mockRestore();
            isSysSpy.mockRestore();
        }
    });

    it('P1-9: User B StoreTokens preserves User A OAuthToken row and does not inherit User A expiry or scope on cold read', async () => {
        const aliceFuture = Math.floor(Date.now() / 1000) + 7200;
        const bobSoon = Math.floor(Date.now() / 1000) + 120;
        const manager = new TokenManager();

        await manager.StoreTokens(
            CONNECTION_ID,
            {
                accessToken: 'alice-tok',
                refreshToken: 'alice-ref',
                tokenType: 'Bearer',
                expiresAt: aliceFuture,
                scope: 'alice-scope',
                issuer: 'https://auth.example.com',
                refreshCount: 2,
            },
            USER_A
        );
        const aliceRowBefore = { ...harness.tokenRows.get(CONNECTION_ID)! };
        expect(aliceRowBefore.CredentialID).toBeTruthy();

        // User B stores tokens on the same connection
        await manager.StoreTokens(
            CONNECTION_ID,
            {
                accessToken: 'bob-tok',
                refreshToken: 'bob-ref',
                tokenType: 'Bearer',
                expiresAt: bobSoon,
                scope: 'bob-scope',
                issuer: 'https://auth.example.com',
                refreshCount: 0,
            },
            USER_B
        );

        // User A's MJ: O Auth Tokens row MUST remain completely intact
        const aliceRowAfter = harness.tokenRows.get(CONNECTION_ID)!;
        expect(aliceRowAfter.CredentialID).toBe(aliceRowBefore.CredentialID);
        expect(aliceRowAfter.Scope).toBe('alice-scope');
        expect(aliceRowAfter.RefreshCount).toBe(2);

        // Cold read for User B gets User B's own token, scope, and expiry (never User A's, and never 0/undefined)
        const coldProvider = newDatabase();
        const bobLoaded = await new TokenManager().LoadTokens(CONNECTION_ID, USER_B, coldProvider);
        expect(bobLoaded?.accessToken).toBe('bob-tok');
        expect(bobLoaded?.refreshToken).toBe('bob-ref');
        expect(bobLoaded?.scope).toBe('bob-scope');
        expect(bobLoaded?.scope).not.toBe('alice-scope');
        expect(bobLoaded?.expiresAt).toBe(bobSoon);
        expect(bobLoaded?.expiresAt).not.toBe(aliceFuture);
    });
});
