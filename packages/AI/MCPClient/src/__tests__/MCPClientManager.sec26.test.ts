import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IMetadataProvider, Metadata, RunView, UserInfo, UserRoleInfo, WellKnownUserSource } from '@memberjunction/core';
import { MCPClientManager } from '../MCPClientManager.js';
import { TokenManager } from '../oauth/TokenManager.js';

const CONN_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ALLOWED = '22222222-2222-4222-8222-222222222222';
const ROLE_OTHER = '33333333-3333-4333-8333-333333333333';

const SYSTEM_USER = new UserInfo(null, {
    ID: '99999999-9999-4999-8999-999999999999',
    Name: 'System',
    Email: 'system@internal.example',
    Type: 'Owner',
    UserRoles: [],
});

const ALICE = new UserInfo(null, {
    ID: 'A1111111-1111-4111-8111-111111111111',
    Name: 'Alice',
    Email: 'alice@tenant-a.example',
    Type: 'User',
    UserRoles: [new UserRoleInfo({ UserID: 'A1111111-1111-4111-8111-111111111111', RoleID: ROLE_ALLOWED, Role: 'UI' })],
});

const BOB = new UserInfo(null, {
    ID: 'B2222222-2222-4222-8222-222222222222',
    Name: 'Bob',
    Email: 'bob@tenant-b.example',
    Type: 'User',
    UserRoles: [new UserRoleInfo({ UserID: 'B2222222-2222-4222-8222-222222222222', RoleID: ROLE_OTHER, Role: 'UI' })],
});

describe('SEC-26: MCPClientManager permission checks, cached connection re-check, OAuth2 isolation, and TokenManager revocation', () => {
    const originalProvider = Metadata.Provider;

    beforeEach(() => {
        Metadata.Provider = {} as IMetadataProvider;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    });

    afterEach(() => {
        Metadata.Provider = originalProvider;
        vi.restoreAllMocks();
    });

    it('CheckPermission queries MJ: MCP Server Connection Permissions as SystemUser and fails CLOSED on query error', async () => {
        const manager = new MCPClientManager();
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: false,
            Results: [],
            ErrorMessage: 'Permission denied on MJ: MCP Server Connection Permissions',
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
        });

        const allowed = await manager.CheckPermission(CONN_ID, BOB, 'execute');
        expect(allowed).toBe(false);
        expect(runViewSpy).toHaveBeenCalledTimes(1);
        expect(runViewSpy.mock.calls[0][1]?.ID).toBe(SYSTEM_USER.ID);
    });

    it('CheckPermission fails CLOSED when SystemUser is unavailable instead of falling back to contextUser', async () => {
        const manager = new MCPClientManager();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView');

        const allowed = await manager.CheckPermission(CONN_ID, BOB, 'execute');
        expect(allowed).toBe(false);
        expect(runViewSpy).not.toHaveBeenCalled();
    });

    it('forwards options.provider into permission checks on cached connection reuse', async () => {
        const manager = new MCPClientManager();
        const customProvider = { Entities: [] } as unknown as IMetadataProvider;
        const fakeConn = {
            connectionId: CONN_ID,
            serverConfig: { ID: 'srv-1', Name: 'Test', DefaultAuthType: 'None' },
            connectionConfig: { ID: CONN_ID, Name: 'Conn', SubstrateActorTarget: undefined },
            client: {},
            transport: { close: vi.fn() },
            connectedAt: new Date(),
            lastActivityAt: new Date(),
        };
        (manager as unknown as { connections: Map<string, unknown> }).connections.set(CONN_ID.toLowerCase(), fakeConn);

        const getSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: MCP Server Connections') {
                return { Success: true, Results: [{ ID: CONN_ID }], ErrorMessage: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 1 };
            }
            return {
                Success: true,
                Results: [{ MCPServerConnectionID: CONN_ID, UserID: ALICE.ID, RoleID: null, CanExecute: true }],
                ErrorMessage: '',
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
            };
        });

        await manager.connect(CONN_ID, { contextUser: ALICE, provider: customProvider });
        expect(getSysSpy).toHaveBeenCalledWith(customProvider);
    });

    it('CheckPermission enforces explicit user/role grants loaded as SystemUser and denies unauthorized callers', async () => {
        const manager = new MCPClientManager();
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [
                {
                    MCPServerConnectionID: CONN_ID,
                    UserID: null,
                    RoleID: ROLE_ALLOWED,
                    CanExecute: true,
                    CanModify: false,
                    CanViewCredentials: false,
                },
            ],
            ErrorMessage: '',
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
        });

        expect(await manager.CheckPermission(CONN_ID, ALICE, 'execute')).toBe(true);
        expect(await manager.CheckPermission(CONN_ID, ALICE, 'modify')).toBe(false);
        expect(await manager.CheckPermission(CONN_ID, BOB, 'execute')).toBe(false);
    });

    it('re-verifies execute permission before reusing a cached non-OAuth connection', async () => {
        const manager = new MCPClientManager();
        const fakeConn = {
            connectionId: CONN_ID,
            serverConfig: { ID: 'srv-1', Name: 'Test', DefaultAuthType: 'None' },
            connectionConfig: { ID: CONN_ID, Name: 'Conn', SubstrateActorTarget: undefined },
            client: { listTools: vi.fn().mockResolvedValue({ tools: [] }), getServerVersion: vi.fn().mockReturnValue({ name: 'Test', version: '1.0' }) },
            transport: { close: vi.fn() },
            connectedAt: new Date(),
            lastActivityAt: new Date(),
        };
        (manager as unknown as { connections: Map<string, unknown> }).connections.set(CONN_ID.toLowerCase(), fakeConn);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: MCP Server Connections') {
                return { Success: true, Results: [{ ID: CONN_ID }], ErrorMessage: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 1 };
            }
            return {
                Success: true,
                Results: [{ MCPServerConnectionID: CONN_ID, UserID: ALICE.ID, RoleID: null, CanExecute: true }],
                ErrorMessage: '',
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
            };
        });

        await expect(manager.connect(CONN_ID, { contextUser: BOB })).rejects.toThrow(/Permission denied/);
        // Case-insensitive UUID lookup (uppercase vs lowercase) still hits the normalized cache key
        const reused = await manager.connect(CONN_ID.toUpperCase(), { contextUser: ALICE });
        expect(reused).toBe(fakeConn);
    });

    it('re-verifies MJ: MCP Server Connections RLS as contextUser on cache hits even when 0 permission rows exist', async () => {
        const manager = new MCPClientManager();
        const fakeConn = {
            connectionId: CONN_ID,
            serverConfig: { ID: 'srv-1', Name: 'TenantA-MCP', DefaultAuthType: 'None' },
            connectionConfig: { ID: CONN_ID, Name: 'TenantA-Conn', SubstrateActorTarget: undefined },
            client: {
                callTool: vi.fn(),
                listTools: vi.fn().mockResolvedValue({ tools: [] }),
                getServerVersion: vi.fn().mockReturnValue({ name: 'TenantA', version: '1.0' }),
            },
            transport: { close: vi.fn() },
            connectedAt: new Date(),
            lastActivityAt: new Date(),
        };
        (manager as unknown as { connections: Map<string, unknown> }).connections.set(CONN_ID.toLowerCase(), fakeConn);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params, user) => {
            if (params.EntityName === 'MJ: MCP Server Connections') {
                // Tenant RLS: Alice can read the connection row, Bob (Tenant B) gets 0 rows
                const rows = user?.ID === ALICE.ID ? [{ ID: CONN_ID }] : [];
                return { Success: true, Results: rows, ErrorMessage: '', RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 1 };
            }
            // 0 explicit permission rows (open-by-default)
            return { Success: true, Results: [], ErrorMessage: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1 };
        });

        await expect(manager.connect(CONN_ID, { contextUser: BOB })).rejects.toThrow(/Permission denied/);
        await expect(manager.CallTool(CONN_ID, 'read_secret', {}, { contextUser: BOB })).rejects.toThrow(/Permission denied/);
        await expect(manager.ListTools(CONN_ID, { contextUser: BOB })).rejects.toThrow(/Permission denied/);
        const testRes = await manager.TestConnection(CONN_ID, { contextUser: BOB });
        expect(testRes.success).toBe(false);
        expect(testRes.error).toMatch(/Permission denied/);

        // Alice (Tenant A) still succeeds on cache hit
        const aliceTools = await manager.ListTools(CONN_ID, { contextUser: ALICE });
        expect(aliceTools.success).toBe(true);
    });

    it('preserves shared rateLimiters when one OAuth2 user disconnects while another user remains connected', async () => {
        const manager = new MCPClientManager();
        const internals = manager as unknown as {
            connections: Map<string, { connectionId: string; serverConfig: { Name: string; DefaultAuthType: string }; transport: { close: ReturnType<typeof vi.fn> } }>;
            oauthConnectionIds: Set<string>;
            rateLimiters: { getOrCreate: (id: string, cfg: unknown) => unknown; remove: (id: string) => void; get: (id: string) => unknown };
            resolveConnectionKey: (id: string, user?: UserInfo, isOAuth2?: boolean) => string;
            updateConnectionStatus: (...args: unknown[]) => Promise<void>;
        };
        internals.oauthConnectionIds.add(CONN_ID.toLowerCase());
        const aliceKey = internals.resolveConnectionKey(CONN_ID, ALICE, true);
        const bobKey = internals.resolveConnectionKey(CONN_ID, BOB, true);
        internals.connections.set(aliceKey, { connectionId: CONN_ID, serverConfig: { Name: 'OAuth', DefaultAuthType: 'OAuth2' }, transport: { close: vi.fn().mockResolvedValue(undefined) } });
        internals.connections.set(bobKey, { connectionId: CONN_ID, serverConfig: { Name: 'OAuth', DefaultAuthType: 'OAuth2' }, transport: { close: vi.fn().mockResolvedValue(undefined) } });
        internals.rateLimiters.getOrCreate(CONN_ID, { perMinute: 60, perHour: 600 });
        const removeSpy = vi.spyOn(internals.rateLimiters, 'remove');
        vi.spyOn(internals, 'updateConnectionStatus').mockResolvedValue(undefined);

        await manager.disconnect(CONN_ID, { contextUser: BOB });
        expect(removeSpy).not.toHaveBeenCalled();

        await manager.disconnect(CONN_ID, { contextUser: ALICE });
        expect(removeSpy).toHaveBeenCalledTimes(1);
    });

    it('isolates per-user OAuth2 connections by (connectionId, userId) so Bob never reuses Alice OAuth transport', () => {
        const manager = new MCPClientManager();
        const internals = manager as unknown as {
            connections: Map<string, { connectionId: string; ownerTag: string }>;
            oauthConnectionIds: Set<string>;
            resolveConnectionKey: (id: string, user?: UserInfo, isOAuth2?: boolean) => string;
            getActiveConnection: (id: string, user?: UserInfo) => { connectionId: string; ownerTag: string } | undefined;
        };
        internals.oauthConnectionIds.add(CONN_ID.toLowerCase());
        const aliceKey = internals.resolveConnectionKey(CONN_ID, ALICE, true);
        const bobKey = internals.resolveConnectionKey(CONN_ID, BOB, true);
        expect(aliceKey).not.toBe(bobKey);

        internals.connections.set(aliceKey, {
            connectionId: CONN_ID,
            ownerTag: 'alice-oauth',
            serverConfig: { Name: 'Alice OAuth Server' },
            connectionConfig: { Name: 'Shared OAuth Conn' },
            connectedAt: new Date(),
        } as never);
        expect(internals.getActiveConnection(CONN_ID, ALICE)?.ownerTag).toBe('alice-oauth');
        expect(internals.getActiveConnection(CONN_ID, BOB)).toBeUndefined();
        expect(manager.IsConnected(CONN_ID, ALICE.ID)).toBe(true);
        expect(manager.IsConnected(CONN_ID, BOB.ID)).toBe(false);
        expect(manager.isConnected(CONN_ID, BOB.ID)).toBe(false);
        expect(manager.GetConnectionInfo(CONN_ID, ALICE)?.serverName).toBe('Alice OAuth Server');
        expect(manager.GetConnectionInfo(CONN_ID, BOB)).toBeNull();

        // Once Bob establishes his own per-user OAuth2 connection, both users resolve their own connection info
        internals.connections.set(bobKey, {
            connectionId: CONN_ID,
            ownerTag: 'bob-oauth',
            serverConfig: { Name: 'Bob OAuth Server' },
            connectionConfig: { Name: 'Shared OAuth Conn' },
            connectedAt: new Date(),
        } as never);
        expect(manager.IsConnected(CONN_ID, BOB.ID)).toBe(true);
        expect(manager.GetConnectionInfo(CONN_ID, BOB)?.serverName).toBe('Bob OAuth Server');
        expect(manager.getConnectionInfo(CONN_ID, BOB)?.serverName).toBe('Bob OAuth Server');
    });

    it('TokenManager.RevokeCredentials does NOT evict Alice cached token when Bob owns 0 visible rows', async () => {
        const tokenManager = new TokenManager();
        const internals = tokenManager as unknown as { state: { TokenCache: Map<string, unknown> }; cacheKey: (s: string, u: UserInfo) => string; stateKey: (c: string) => string };
        const sk = internals.stateKey(CONN_ID);
        const aliceCacheKey = internals.cacheKey(sk, ALICE);
        internals.state.TokenCache.set(aliceCacheKey, { accessToken: 'alice-secret-token' });

        // Bob's RunView sees 0 rows (RLS hides Alice's token)
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [],
            ErrorMessage: '',
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
        });

        await tokenManager.RevokeCredentials(CONN_ID, BOB);
        // Alice's cached token must remain intact!
        expect(internals.state.TokenCache.has(aliceCacheKey)).toBe(true);
    });

    it('TokenManager.RevokeCredentials preserves other users cached tokens when delete fails, and evicts all users once the shared DB row is deleted', async () => {
        const tokenManager = new TokenManager();
        const escapeSpy = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce({
            Success: true,
            Results: [],
            ErrorMessage: '',
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
        });
        await tokenManager.RevokeCredentials("1111' OR '1'='1", BOB);
        expect(escapeSpy.mock.calls[0][0].ExtraFilter).toBe("MCPServerConnectionID='1111'' OR ''1''=''1'");

        const internals = tokenManager as unknown as {
            state: { TokenCache: Map<string, unknown> };
            cacheKey: (s: string, u: UserInfo) => string;
            stateKey: (c: string) => string;
            deleteRecord: (...args: unknown[]) => Promise<void>;
        };
        const sk = internals.stateKey(CONN_ID);
        const aliceCacheKey = internals.cacheKey(sk, ALICE);
        const bobCacheKey = internals.cacheKey(sk, BOB);
        internals.state.TokenCache.set(aliceCacheKey, { accessToken: 'alice-secret-token' });
        internals.state.TokenCache.set(bobCacheKey, { accessToken: 'bob-secret-token' });

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [{ ID: '44444444-4444-4444-8444-444444444444', CredentialID: null }],
            ErrorMessage: '',
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
        });

        // If caller lacks delete permission, Alice's cached token must remain intact
        vi.spyOn(internals, 'deleteRecord').mockRejectedValueOnce(new Error('Delete denied'));
        await expect(tokenManager.RevokeCredentials(CONN_ID, BOB)).rejects.toThrow('Delete denied');
        expect(internals.state.TokenCache.has(aliceCacheKey)).toBe(true);

        // Once the single shared UQ_OAuthToken_Connection row is actually deleted, EVERY user's
        // cached copy must be evicted so Alice never continues using a revoked token.
        internals.state.TokenCache.set(bobCacheKey, { accessToken: 'bob-secret-token' });
        vi.spyOn(internals, 'deleteRecord').mockResolvedValue(undefined);

        await tokenManager.RevokeCredentials(CONN_ID, BOB);
        expect(internals.state.TokenCache.has(bobCacheKey)).toBe(false);
        expect(internals.state.TokenCache.has(aliceCacheKey)).toBe(false);
    });
});
