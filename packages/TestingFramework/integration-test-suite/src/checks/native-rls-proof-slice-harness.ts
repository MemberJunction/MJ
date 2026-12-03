/**
 * native-rls-proof-slice-harness.ts — Dual-database (SQL Server & PostgreSQL) live harness
 * for IT217 (`native-rls-proof-slice`).
 *
 * Provisions a completely isolated, throwaway proof schema (`rls_proof_<tag>`), base table,
 * view, CRUD routines that read back through the view, native DB RLS policies, a real
 * non-bypass shared service login with a constrained `max: 2` connection pool, and a real
 * bypass login/role — then tears down every object, role, and login cleanly in `Dispose()`.
 *
 * ZERO persistent database migrations are required.
 */
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import sql from 'mssql';
import { MarkInternalRLSSessionStampSkip, UserInfo } from '@memberjunction/core';
import { type GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
} from '@memberjunction/postgresql-dataprovider';
import {
    SQLServerDataProvider,
    SQLServerProviderConfigData,
} from '@memberjunction/sqlserver-dataprovider';

export const PROOF_POOL_MAX_CONNECTIONS = 2; // Tiny pool (max 2) forces aggressive connection reuse across 40+ concurrent users
export const PROOF_POOL_MIN_CONNECTIONS = 1; // Keep 1 warm connection so immediate consecutive reuse is deterministic

export const USER_A_ID = '11111111-2222-4333-8444-100000000001';
export const USER_B_ID = '11111111-2222-4333-8444-100000000002';
export const USER_C_ID = '11111111-2222-4333-8444-100000000003';
export const USER_EXEMPT_ID = '11111111-2222-4333-8444-100000000004';
export const USER_ANON_SHARED_ID = '11111111-2222-4333-8444-100000000099';

export const UI_ROLE_ID = '22222222-3333-4444-8555-200000000001';
export const ANALYST_ROLE_ID = '22222222-3333-4444-8555-200000000002';
export const EXEMPT_ROLE_ID = '22222222-3333-4444-8555-200000000003';

export const SCOPE_GUEST_A = 'proof-scope-conv-alpha';
export const SCOPE_GUEST_B = 'proof-scope-conv-beta';

export const SEED_ROW_IDS = Object.freeze({
    A1: '33333333-4444-4555-8666-300000000001',
    A2: '33333333-4444-4555-8666-300000000002',
    B1: '33333333-4444-4555-8666-300000000003',
    SHARED_ANALYST: '33333333-4444-4555-8666-300000000004',
    SCOPED_GUEST_A: '33333333-4444-4555-8666-300000000005',
    SCOPED_GUEST_B: '33333333-4444-4555-8666-300000000006',
    ANON_OWNED_UNSCOPED: '33333333-4444-4555-8666-300000000007',
} as const);

export const SECRET_PAYLOAD_B1 = 'TOP_SECRET_TENANT_B_PAYLOAD';

export interface ProofRow {
    ID: string;
    OwnerUserID: string;
    TenantCode: string;
    SharedRoleID: string | null;
    ScopeResourceID: string | null;
    Title: string;
    SecretPayload: string;
}

export const SEED_ROWS: ReadonlyArray<ProofRow> = Object.freeze([
    {
        ID: SEED_ROW_IDS.A1,
        OwnerUserID: USER_A_ID,
        TenantCode: 'TENANT_A',
        SharedRoleID: null,
        ScopeResourceID: null,
        Title: 'Alpha Private 1',
        SecretPayload: 'ALPHA_SECRET_1',
    },
    {
        ID: SEED_ROW_IDS.A2,
        OwnerUserID: USER_A_ID,
        TenantCode: 'TENANT_A',
        SharedRoleID: null,
        ScopeResourceID: null,
        Title: 'Alpha Private 2',
        SecretPayload: 'ALPHA_SECRET_2',
    },
    {
        ID: SEED_ROW_IDS.B1,
        OwnerUserID: USER_B_ID,
        TenantCode: 'TENANT_B',
        SharedRoleID: null,
        ScopeResourceID: null,
        Title: 'Beta Private 1',
        SecretPayload: SECRET_PAYLOAD_B1,
    },
    {
        ID: SEED_ROW_IDS.SHARED_ANALYST,
        OwnerUserID: USER_B_ID,
        TenantCode: 'TENANT_B',
        SharedRoleID: ANALYST_ROLE_ID,
        ScopeResourceID: null,
        Title: 'Shared With Analysts',
        SecretPayload: 'ANALYST_SHARED_PAYLOAD',
    },
    {
        ID: SEED_ROW_IDS.SCOPED_GUEST_A,
        OwnerUserID: USER_A_ID,
        TenantCode: 'TENANT_A',
        SharedRoleID: null,
        ScopeResourceID: SCOPE_GUEST_A,
        Title: 'Scoped Guest Alpha Item',
        SecretPayload: 'GUEST_A_PAYLOAD',
    },
    {
        ID: SEED_ROW_IDS.SCOPED_GUEST_B,
        OwnerUserID: USER_B_ID,
        TenantCode: 'TENANT_B',
        SharedRoleID: null,
        ScopeResourceID: SCOPE_GUEST_B,
        Title: 'Scoped Guest Beta Item',
        SecretPayload: 'GUEST_B_PAYLOAD',
    },
    {
        ID: SEED_ROW_IDS.ANON_OWNED_UNSCOPED,
        OwnerUserID: USER_ANON_SHARED_ID,
        TenantCode: 'TENANT_ANON',
        SharedRoleID: null,
        ScopeResourceID: null,
        Title: 'Shared Anon Account Row (Must Stay Hidden From Unscoped Guest)',
        SecretPayload: 'ANON_SHARED_SECRET',
    },
]);

export interface ProofPersonas {
    readonly UserA: UserInfo;
    readonly UserB: UserInfo;
    readonly UserCAnalyst: UserInfo;
    readonly UserExempt: UserInfo;
    readonly ScopedGuestA: UserInfo;
    readonly ScopedGuestB: UserInfo;
    readonly UnscopedAnonGuest: UserInfo;
    readonly ImpersonatedUserA: UserInfo;
    readonly SystemLikeUser: UserInfo;
}

export function BuildProofPersonas(): ProofPersonas {
    const make = (opts: {
        id: string;
        email: string;
        name: string;
        roleIds: string[];
        scopeResourceId?: string;
        scopeResourceType?: string;
        isMagicLinkAnon?: boolean;
    }): UserInfo => {
        const u = new UserInfo(undefined, {
            ID: opts.id,
            Email: opts.email,
            Name: opts.name,
            UserRoles: opts.roleIds.map((rid, i) => ({ RoleID: rid, Role: `ProofRole${i}` })),
        });
        if (opts.scopeResourceId) {
            u.MagicLinkScope = {
                ResourceID: opts.scopeResourceId,
                ResourceType: opts.scopeResourceType ?? 'Conversation',
                ScopeType: 'Conversation',
            } as UserInfo['MagicLinkScope'];
        }
        if (opts.isMagicLinkAnon) {
            u.IsMagicLinkAnonymous = true;
        }
        return u;
    };

    return {
        UserA: make({ id: USER_A_ID, email: 'proof-a@example.com', name: 'Proof A', roleIds: [UI_ROLE_ID] }),
        UserB: make({ id: USER_B_ID, email: 'proof-b@example.com', name: 'Proof B', roleIds: [UI_ROLE_ID] }),
        UserCAnalyst: make({
            id: USER_C_ID,
            email: 'proof-c@example.com',
            name: 'Proof C Analyst',
            roleIds: [UI_ROLE_ID, ANALYST_ROLE_ID],
        }),
        UserExempt: make({
            id: USER_EXEMPT_ID,
            email: 'proof-exempt@example.com',
            name: 'Proof Exempt',
            roleIds: [UI_ROLE_ID, EXEMPT_ROLE_ID],
        }),
        ScopedGuestA: make({
            id: USER_ANON_SHARED_ID,
            email: 'anon@example.com',
            name: 'Guest A',
            roleIds: [UI_ROLE_ID],
            scopeResourceId: SCOPE_GUEST_A,
            isMagicLinkAnon: true,
        }),
        ScopedGuestB: make({
            id: USER_ANON_SHARED_ID,
            email: 'anon@example.com',
            name: 'Guest B',
            roleIds: [UI_ROLE_ID],
            scopeResourceId: SCOPE_GUEST_B,
            isMagicLinkAnon: true,
        }),
        UnscopedAnonGuest: make({
            id: USER_ANON_SHARED_ID,
            email: 'anon@example.com',
            name: 'Unscoped Guest',
            roleIds: [UI_ROLE_ID],
            isMagicLinkAnon: true,
        }),
        // Impersonation carries the target user's ID and roles (matching MJServer's impersonation model).
        ImpersonatedUserA: make({
            id: USER_A_ID,
            email: 'proof-a@example.com',
            name: 'Proof A (Impersonated)',
            roleIds: [UI_ROLE_ID],
        }),
        SystemLikeUser: make({
            id: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E',
            email: 'system@memberjunction.org',
            name: 'System',
            roleIds: [UI_ROLE_ID],
        }),
    };
}

/**
 * Pure TypeScript reference implementation of the proof-slice RLS policy, used by NRP4
 * to assert 100% set-equality between app-layer expectations and live native DB RLS.
 */
export function EvaluateProofPolicyInApp(rows: ReadonlyArray<ProofRow>, user: UserInfo | null): string[] {
    if (!user || !user.ID?.trim()) {
        return [];
    }
    const scopeId =
        user.MagicLinkScope?.ResourceID?.trim() ||
        (user.IsMagicLinkAnonymous ? user.AnonymousVisitorID?.trim() || null : null);
    if (user.IsMagicLinkAnonymous && !scopeId) {
        return [];
    }
    const roleSet = new UUIDSet((user.UserRoles ?? []).map((r) => r.RoleID));

    const visible: string[] = [];
    for (const row of rows) {
        const isExempt = roleSet.Has(EXEMPT_ROLE_ID);
        const isOwner = !scopeId && !user.IsMagicLinkAnonymous && UUIDsEqual(row.OwnerUserID, user.ID);
        const isRoleShared = row.SharedRoleID !== null && roleSet.Has(row.SharedRoleID);
        const isScopedMatch = scopeId !== null && row.ScopeResourceID === scopeId;
        if (isExempt || isOwner || isRoleShared || isScopedMatch) {
            visible.push(NormalizeUUID(row.ID));
        }
    }
    return visible.sort();
}

export interface DelayedTCPProxy {
    readonly Port: number;
    Close(): Promise<void>;
}

/**
 * In-process TCP proxy adding a fixed one-way delay on both client->server and server->client
 * streams (strict FIFO chunk ordering) to measure realistic ~2ms LAN RTT overhead without root
 * or `tc netem`.
 */
export async function CreateDelayedTCPProxy(
    targetHost: string,
    targetPort: number,
    oneWayDelayMs: number
): Promise<DelayedTCPProxy> {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((downstream) => {
        sockets.add(downstream);
        const upstream = net.createConnection({ host: targetHost, port: targetPort });
        sockets.add(upstream);

        const pipeWithDelay = (src: net.Socket, dst: net.Socket): void => {
            const queue: Array<{ Chunk: Buffer; ReleaseAt: number }> = [];
            let timer: ReturnType<typeof setTimeout> | null = null;

            const flush = (): void => {
                timer = null;
                const now = Date.now();
                while (queue.length > 0 && queue[0].ReleaseAt <= now) {
                    const next = queue.shift()!;
                    if (!dst.destroyed && dst.writable) {
                        dst.write(next.Chunk);
                    }
                }
                if (queue.length > 0) {
                    timer = setTimeout(flush, Math.max(1, queue[0].ReleaseAt - Date.now()));
                }
            };

            src.on('data', (chunk: Buffer) => {
                queue.push({ Chunk: chunk, ReleaseAt: Date.now() + oneWayDelayMs });
                if (!timer) {
                    timer = setTimeout(flush, oneWayDelayMs);
                }
            });
            src.on('end', () => {
                const endWait = queue.length > 0 ? Math.max(1, queue[queue.length - 1].ReleaseAt - Date.now()) + 1 : 0;
                setTimeout(() => {
                    if (!dst.destroyed) dst.end();
                }, endWait);
            });
            src.on('error', () => {
                if (timer) clearTimeout(timer);
                if (!dst.destroyed) dst.destroy();
            });
            src.on('close', () => {
                if (timer) clearTimeout(timer);
                sockets.delete(src);
            });
        };

        pipeWithDelay(downstream, upstream);
        pipeWithDelay(upstream, downstream);
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    return {
        Port: port,
        Close: async () => {
            for (const s of sockets) {
                s.destroy();
            }
            sockets.clear();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

export interface BenchmarkPoolHandle {
    readonly Provider: GenericDatabaseProvider;
    Close(): Promise<void>;
}

export interface NativeRLSProofHarness {
    readonly EngineLabel: 'SQL Server' | 'PostgreSQL';
    readonly SchemaName: string;
    readonly ServiceProvider: GenericDatabaseProvider;
    readonly BypassProvider: GenericDatabaseProvider;
    readonly ServiceLoginName: string;
    readonly BypassLoginName: string;
    readonly BypassRoleName: string;
    readonly TargetHost: string;
    readonly TargetPort: number;
    ExecAdminDDL(ddl: string): Promise<void>;
    SelectViewSQL(): string;
    SelectBaseTableSQL(): string;
    SelectSessionUserIdSQL(): string;
    CreateBenchmarkPoolProvider(maxConnections: number, overrideHost?: string, overridePort?: number): Promise<BenchmarkPoolHandle>;
    CreateItemViaSproc(row: ProofRow, user: UserInfo | undefined): Promise<ProofRow[]>;
    UpdateItemTitleViaSproc(id: string, newTitle: string, newOwnerId: string, user: UserInfo | undefined): Promise<ProofRow[]>;
    DeleteItemViaSproc(id: string, user: UserInfo | undefined): Promise<void>;
    ReadAllRowsAsAdmin(): Promise<ProofRow[]>;
    VerifyOwnerForceRlsActive(): Promise<boolean>;
    TestLeakyPredicateOnHiddenRow(user: UserInfo): Promise<{ ThrewError: boolean; RowCount: number }>;
    TestReadOnlySessionMutationContainment(userA: UserInfo, userB: UserInfo): Promise<void>;
    Dispose(): Promise<void>;
}

const TAG_RANDOM_BYTES = 4; // 4 CSPRNG bytes (8 hex chars) for unique run-scoped schema/login tags
const PASSWORD_RANDOM_BYTES = 12; // 12 CSPRNG bytes (24 hex chars) for ephemeral proof-slice login passwords

export async function CreateNativeRLSProofHarness(
    adminProvider: GenericDatabaseProvider
): Promise<NativeRLSProofHarness> {
    const tag = `${Date.now().toString(36)}_${randomBytes(TAG_RANDOM_BYTES).toString('hex')}`;
    if (adminProvider instanceof SQLServerDataProvider) {
        return createSQLServerProofHarness(adminProvider, tag);
    }
    if (adminProvider instanceof PostgreSQLDataProvider) {
        return createPostgreSQLProofHarness(adminProvider, tag);
    }
    throw new Error(`Unsupported provider for native RLS proof slice: ${adminProvider.constructor.name}`);
}

function sqlLit(val: string | null): string {
    if (val === null) {
        return 'NULL';
    }
    return `'${val.replace(/'/g, "''")}'`;
}

// ---------------------------------------------------------------------------
// SQL Server Harness
// ---------------------------------------------------------------------------

async function createSQLServerProofHarness(
    adminProvider: SQLServerDataProvider,
    tag: string
): Promise<NativeRLSProofHarness> {
    const schema = `rls_proof_${tag}`;
    const svcLogin = `mj_rls_svc_${tag}`;
    const bypassLogin = `mj_rls_byp_${tag}`;
    const bypassRole = `mj_rls_bypass_role_${tag}`;
    const password = `RlsProof#2026!${randomBytes(PASSWORD_RANDOM_BYTES).toString('hex')}`;

    const execAdmin = async (stmt: string): Promise<void> => {
        await adminProvider.ExecuteSQL(
            stmt,
            null,
            MarkInternalRLSSessionStampSkip({ ignoreLogging: true }, 'ddl-or-non-tx')
        );
    };

    const seedInsertSQL = SEED_ROWS.map(
        (r) =>
            `INSERT INTO [${schema}].[ProofItem] (ID, OwnerUserID, TenantCode, SharedRoleID, ScopeResourceID, Title, SecretPayload) ` +
            `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.OwnerUserID)}, N${sqlLit(r.TenantCode)}, ${sqlLit(r.SharedRoleID)}, ` +
            `${r.ScopeResourceID === null ? 'NULL' : `N${sqlLit(r.ScopeResourceID)}`}, N${sqlLit(r.Title)}, N${sqlLit(r.SecretPayload)});`
    ).join('\n');

    await execAdmin(`CREATE SCHEMA [${schema}]`);
    await execAdmin(`
        CREATE TABLE [${schema}].[ProofItem] (
            ID UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
            OwnerUserID UNIQUEIDENTIFIER NOT NULL,
            TenantCode NVARCHAR(50) NOT NULL,
            SharedRoleID UNIQUEIDENTIFIER NULL,
            ScopeResourceID NVARCHAR(100) NULL,
            Title NVARCHAR(200) NOT NULL,
            SecretPayload NVARCHAR(200) NOT NULL
        );
        ${seedInsertSQL}
    `);
    await execAdmin(`CREATE VIEW [${schema}].[vwProofItem] AS SELECT ID, OwnerUserID, TenantCode, SharedRoleID, ScopeResourceID, Title, SecretPayload FROM [${schema}].[ProofItem]`);

    await execAdmin(`
        CREATE PROCEDURE [${schema}].[spCreateProofItem]
            @ID UNIQUEIDENTIFIER,
            @OwnerUserID UNIQUEIDENTIFIER,
            @TenantCode NVARCHAR(50),
            @SharedRoleID UNIQUEIDENTIFIER = NULL,
            @ScopeResourceID NVARCHAR(100) = NULL,
            @Title NVARCHAR(200),
            @SecretPayload NVARCHAR(200)
        AS
        BEGIN
            SET NOCOUNT ON;
            INSERT INTO [${schema}].[ProofItem] (ID, OwnerUserID, TenantCode, SharedRoleID, ScopeResourceID, Title, SecretPayload)
            VALUES (@ID, @OwnerUserID, @TenantCode, @SharedRoleID, @ScopeResourceID, @Title, @SecretPayload);
            SELECT * FROM [${schema}].[vwProofItem] WHERE ID = @ID;
        END
    `);

    await execAdmin(`
        CREATE PROCEDURE [${schema}].[spUpdateProofItem]
            @ID UNIQUEIDENTIFIER,
            @Title NVARCHAR(200),
            @OwnerUserID UNIQUEIDENTIFIER
        AS
        BEGIN
            SET NOCOUNT ON;
            UPDATE [${schema}].[ProofItem]
            SET Title = @Title, OwnerUserID = @OwnerUserID
            WHERE ID = @ID;
            SELECT * FROM [${schema}].[vwProofItem] WHERE ID = @ID;
        END
    `);

    await execAdmin(`
        CREATE PROCEDURE [${schema}].[spDeleteProofItem]
            @ID UNIQUEIDENTIFIER
        AS
        BEGIN
            SET NOCOUNT ON;
            DELETE FROM [${schema}].[ProofItem] WHERE ID = @ID;
        END
    `);

    await execAdmin(`
        CREATE ROLE [${bypassRole}];
        CREATE LOGIN [${svcLogin}] WITH PASSWORD = N${sqlLit(password)}, CHECK_POLICY = OFF;
        CREATE USER [${svcLogin}] FOR LOGIN [${svcLogin}];
        GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE ON SCHEMA::[${schema}] TO [${svcLogin}];

        CREATE LOGIN [${bypassLogin}] WITH PASSWORD = N${sqlLit(password)}, CHECK_POLICY = OFF;
        CREATE USER [${bypassLogin}] FOR LOGIN [${bypassLogin}];
        ALTER ROLE [${bypassRole}] ADD MEMBER [${bypassLogin}];
        GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE ON SCHEMA::[${schema}] TO [${bypassLogin}];
    `);

    await execAdmin(`
        CREATE FUNCTION [${schema}].[fn_rls_proof_read](
            @OwnerUserID UNIQUEIDENTIFIER,
            @SharedRoleID UNIQUEIDENTIFIER,
            @ScopeResourceID NVARCHAR(100)
        )
        RETURNS TABLE
        WITH SCHEMABINDING
        AS
        RETURN
            SELECT 1 AS fn_result
            WHERE
                IS_ROLEMEMBER(N${sqlLit(bypassRole)}) = 1
                OR (
                    SESSION_CONTEXT(N'mj.role_ids') IS NOT NULL
                    AND CHARINDEX(
                        ',' + LOWER(N${sqlLit(EXEMPT_ROLE_ID)}) + ',',
                        ',' + LOWER(CAST(SESSION_CONTEXT(N'mj.role_ids') AS NVARCHAR(4000))) + ','
                    ) > 0
                )
                OR (
                    SESSION_CONTEXT(N'mj.scope_resource_id') IS NULL
                    AND SESSION_CONTEXT(N'mj.user_id') IS NOT NULL
                    AND LOWER(CAST(SESSION_CONTEXT(N'mj.user_id') AS NVARCHAR(100))) = LOWER(CAST(@OwnerUserID AS NVARCHAR(100)))
                )
                OR (
                    @SharedRoleID IS NOT NULL
                    AND SESSION_CONTEXT(N'mj.role_ids') IS NOT NULL
                    AND CHARINDEX(
                        ',' + LOWER(CAST(@SharedRoleID AS NVARCHAR(100))) + ',',
                        ',' + LOWER(CAST(SESSION_CONTEXT(N'mj.role_ids') AS NVARCHAR(4000))) + ','
                    ) > 0
                )
                OR (
                    @ScopeResourceID IS NOT NULL
                    AND CAST(SESSION_CONTEXT(N'mj.scope_resource_id') AS NVARCHAR(100)) = @ScopeResourceID
                );
    `);

    await execAdmin(`
        CREATE FUNCTION [${schema}].[fn_rls_proof_write](
            @OwnerUserID UNIQUEIDENTIFIER
        )
        RETURNS TABLE
        WITH SCHEMABINDING
        AS
        RETURN
            SELECT 1 AS fn_result
            WHERE
                IS_ROLEMEMBER(N${sqlLit(bypassRole)}) = 1
                OR (
                    SESSION_CONTEXT(N'mj.role_ids') IS NOT NULL
                    AND CHARINDEX(
                        ',' + LOWER(N${sqlLit(EXEMPT_ROLE_ID)}) + ',',
                        ',' + LOWER(CAST(SESSION_CONTEXT(N'mj.role_ids') AS NVARCHAR(4000))) + ','
                    ) > 0
                )
                OR (
                    SESSION_CONTEXT(N'mj.scope_resource_id') IS NULL
                    AND SESSION_CONTEXT(N'mj.user_id') IS NOT NULL
                    AND LOWER(CAST(SESSION_CONTEXT(N'mj.user_id') AS NVARCHAR(100))) = LOWER(CAST(@OwnerUserID AS NVARCHAR(100)))
                );
    `);

    await execAdmin(`
        CREATE SECURITY POLICY [${schema}].[ProofItemPolicy]
            ADD FILTER PREDICATE [${schema}].[fn_rls_proof_read](OwnerUserID, SharedRoleID, ScopeResourceID) ON [${schema}].[ProofItem],
            ADD BLOCK PREDICATE [${schema}].[fn_rls_proof_write](OwnerUserID) ON [${schema}].[ProofItem] AFTER INSERT,
            ADD BLOCK PREDICATE [${schema}].[fn_rls_proof_write](OwnerUserID) ON [${schema}].[ProofItem] BEFORE UPDATE,
            ADD BLOCK PREDICATE [${schema}].[fn_rls_proof_write](OwnerUserID) ON [${schema}].[ProofItem] AFTER UPDATE,
            ADD BLOCK PREDICATE [${schema}].[fn_rls_proof_write](OwnerUserID) ON [${schema}].[ProofItem] BEFORE DELETE
        WITH (STATE = ON, SCHEMABINDING = ON);
    `);

    const poolWithConfig = adminProvider.ConfigData.ConnectionPool as sql.ConnectionPool & { config: sql.config };
    const baseCfg = poolWithConfig.config;
    const svcPool = await new sql.ConnectionPool({
        ...baseCfg,
        user: svcLogin,
        password,
        pool: { max: PROOF_POOL_MAX_CONNECTIONS, min: PROOF_POOL_MIN_CONNECTIONS, idleTimeoutMillis: 15000 },
    }).connect();
    const svcProvider = new SQLServerDataProvider();
    await svcProvider.Config(new SQLServerProviderConfigData(svcPool, adminProvider.ConfigData.MJCoreSchemaName, 0, undefined, undefined, false), adminProvider);
    svcProvider.EnableRLSSessionStamping = true;

    const bypassPool = await new sql.ConnectionPool({
        ...baseCfg,
        user: bypassLogin,
        password,
        pool: { max: PROOF_POOL_MAX_CONNECTIONS, min: PROOF_POOL_MIN_CONNECTIONS, idleTimeoutMillis: 15000 },
    }).connect();
    const bypassProvider = new SQLServerDataProvider();
    await bypassProvider.Config(new SQLServerProviderConfigData(bypassPool, adminProvider.ConfigData.MJCoreSchemaName, 0, undefined, undefined, false), adminProvider);
    bypassProvider.EnableRLSSessionStamping = false;

    return {
        EngineLabel: 'SQL Server',
        SchemaName: schema,
        ServiceProvider: svcProvider,
        BypassProvider: bypassProvider,
        ServiceLoginName: svcLogin,
        BypassLoginName: bypassLogin,
        BypassRoleName: bypassRole,
        TargetHost: baseCfg.server ?? '127.0.0.1',
        TargetPort: baseCfg.port ?? 1433,
        ExecAdminDDL: async (ddl: string) => {
            const batches = ddl.split(/^\s*GO\s*$/gim).map(b => b.trim()).filter(b => b.length > 0);
            for (const batch of batches) {
                await execAdmin(batch);
            }
        },
        SelectViewSQL: () => `SELECT ID, OwnerUserID, TenantCode, SharedRoleID, ScopeResourceID, Title, SecretPayload FROM [${schema}].[vwProofItem]`,
        SelectBaseTableSQL: () => `SELECT ID, OwnerUserID, TenantCode, SharedRoleID, ScopeResourceID, Title, SecretPayload FROM [${schema}].[ProofItem]`,
        SelectSessionUserIdSQL: () => `SELECT CAST(SESSION_CONTEXT(N'mj.user_id') AS NVARCHAR(100)) AS StampedUserID`,
        CreateBenchmarkPoolProvider: async (maxConnections, overrideHost, overridePort) => {
            const benchPool = await new sql.ConnectionPool({
                ...baseCfg,
                server: overrideHost ?? baseCfg.server,
                port: overridePort ?? baseCfg.port,
                user: svcLogin,
                password,
                pool: { max: maxConnections, min: Math.min(2, maxConnections), idleTimeoutMillis: 15000 },
            }).connect();
            const benchProvider = new SQLServerDataProvider();
            await benchProvider.Config(
                new SQLServerProviderConfigData(benchPool, adminProvider.ConfigData.MJCoreSchemaName, 0, undefined, undefined, false),
                adminProvider
            );
            return {
                Provider: benchProvider,
                Close: async () => {
                    await benchPool.close().catch(() => undefined);
                },
            };
        },
        CreateItemViaSproc: async (row, user) => {
            const rows = (await svcProvider.ExecuteSQL(
                `EXEC [${schema}].[spCreateProofItem] @ID = @ID, @OwnerUserID = @OwnerUserID, @TenantCode = @TenantCode, @SharedRoleID = @SharedRoleID, @ScopeResourceID = @ScopeResourceID, @Title = @Title, @SecretPayload = @SecretPayload`,
                {
                    ID: row.ID,
                    OwnerUserID: row.OwnerUserID,
                    TenantCode: row.TenantCode,
                    SharedRoleID: row.SharedRoleID,
                    ScopeResourceID: row.ScopeResourceID,
                    Title: row.Title,
                    SecretPayload: row.SecretPayload,
                },
                { description: 'NRP3 spCreateProofItem', isMutation: true, ignoreLogging: true },
                user
            )) as ProofRow[];
            return rows ?? [];
        },
        UpdateItemTitleViaSproc: async (id, newTitle, newOwnerId, user) => {
            const rows = (await svcProvider.ExecuteSQL(
                `EXEC [${schema}].[spUpdateProofItem] @ID = @ID, @Title = @Title, @OwnerUserID = @OwnerUserID`,
                { ID: id, Title: newTitle, OwnerUserID: newOwnerId },
                { description: 'NRP3 spUpdateProofItem', isMutation: true, ignoreLogging: true },
                user
            )) as ProofRow[];
            return rows ?? [];
        },
        DeleteItemViaSproc: async (id, user) => {
            await svcProvider.ExecuteSQL(
                `EXEC [${schema}].[spDeleteProofItem] @ID = @ID`,
                { ID: id },
                { description: 'NRP3 spDeleteProofItem', isMutation: true, ignoreLogging: true },
                user
            );
        },
        ReadAllRowsAsAdmin: async () => {
            const rows = (await bypassProvider.ExecuteSQL(
                `SELECT ID, OwnerUserID, TenantCode, SharedRoleID, ScopeResourceID, Title, SecretPayload FROM [${schema}].[ProofItem]`,
                null,
                { ignoreLogging: true }
            )) as ProofRow[];
            return rows ?? [];
        },
        VerifyOwnerForceRlsActive: async () => {
            const res = (await svcProvider.ExecuteSQL(
                `SELECT IS_ROLEMEMBER(N${sqlLit(bypassRole)}) AS IsBypass`,
                null,
                MarkInternalRLSSessionStampSkip({ ignoreLogging: true }, 'clear-only')
            )) as Array<{ IsBypass: number }>;
            return res[0]?.IsBypass === 0;
        },
        TestLeakyPredicateOnHiddenRow: async (user) => {
            try {
                const rows = (await svcProvider.ExecuteSQL(
                    `SELECT ID FROM [${schema}].[vwProofItem] WHERE 1 / CASE WHEN SecretPayload = N${sqlLit(SECRET_PAYLOAD_B1)} THEN 0 ELSE 1 END = 1`,
                    null,
                    { description: 'NRP8 leaky predicate probe', ignoreLogging: true },
                    user
                )) as Array<{ ID: string }>;
                return { ThrewError: false, RowCount: rows.length };
            } catch {
                return { ThrewError: true, RowCount: 0 };
            }
        },
        TestReadOnlySessionMutationContainment: async (userA, userB) => {
            // Even if a rogue query attempts to overwrite SESSION_CONTEXT directly on the pool,
            // the very next stamped statement unconditionally overwrites all 8 keys.
            await svcPool.request().query(
                `EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = N${sqlLit(userB.ID)}, @read_only = 0;`
            );
            const afterRows = (await svcProvider.ExecuteSQL(
                `SELECT CAST(SESSION_CONTEXT(N'mj.user_id') AS NVARCHAR(100)) AS StampedUserID`,
                null,
                { description: 'NRP5 post-pollution verification', ignoreLogging: true },
                userA
            )) as Array<{ StampedUserID: string | null }>;
            if (!UUIDsEqual(afterRows[0]?.StampedUserID, userA.ID)) {
                throw new Error(`Expected UserA after pool overwrite, got ${afterRows[0]?.StampedUserID}`);
            }
        },
        Dispose: async () => {
            await svcPool.close().catch(() => undefined);
            await bypassPool.close().catch(() => undefined);
            await execAdmin(`
                IF OBJECT_ID(N'[${schema}].[ProofItemPolicy]') IS NOT NULL DROP SECURITY POLICY [${schema}].[ProofItemPolicy];
                IF OBJECT_ID(N'[${schema}].[fn_rls_proof_read]') IS NOT NULL DROP FUNCTION [${schema}].[fn_rls_proof_read];
                IF OBJECT_ID(N'[${schema}].[fn_rls_proof_write]') IS NOT NULL DROP FUNCTION [${schema}].[fn_rls_proof_write];
                IF OBJECT_ID(N'[${schema}].[spCreateProofItem]') IS NOT NULL DROP PROCEDURE [${schema}].[spCreateProofItem];
                IF OBJECT_ID(N'[${schema}].[spUpdateProofItem]') IS NOT NULL DROP PROCEDURE [${schema}].[spUpdateProofItem];
                IF OBJECT_ID(N'[${schema}].[spDeleteProofItem]') IS NOT NULL DROP PROCEDURE [${schema}].[spDeleteProofItem];
                IF OBJECT_ID(N'[${schema}].[vwProofItem]') IS NOT NULL DROP VIEW [${schema}].[vwProofItem];
                IF OBJECT_ID(N'[${schema}].[ProofItem]') IS NOT NULL DROP TABLE [${schema}].[ProofItem];
                IF SCHEMA_ID(N${sqlLit(schema)}) IS NOT NULL DROP SCHEMA [${schema}];
                IF DATABASE_PRINCIPAL_ID(N${sqlLit(svcLogin)}) IS NOT NULL DROP USER [${svcLogin}];
                IF DATABASE_PRINCIPAL_ID(N${sqlLit(bypassLogin)}) IS NOT NULL DROP USER [${bypassLogin}];
                IF DATABASE_PRINCIPAL_ID(N${sqlLit(bypassRole)}) IS NOT NULL DROP ROLE [${bypassRole}];
            `).catch(() => undefined);
            // Kill any lingering pooled sessions for the throwaway logins before dropping server logins.
            await execAdmin(`
                DECLARE @kill NVARCHAR(MAX) = N'';
                SELECT @kill = @kill + N'KILL ' + CAST(session_id AS NVARCHAR(10)) + N';'
                FROM sys.dm_exec_sessions
                WHERE login_name IN (N${sqlLit(svcLogin)}, N${sqlLit(bypassLogin)}) AND session_id <> @@SPID;
                IF LEN(@kill) > 0 EXEC sp_executesql @kill;
                IF SUSER_ID(N${sqlLit(svcLogin)}) IS NOT NULL DROP LOGIN [${svcLogin}];
                IF SUSER_ID(N${sqlLit(bypassLogin)}) IS NOT NULL DROP LOGIN [${bypassLogin}];
            `).catch(() => undefined);
        },
    };
}

// ---------------------------------------------------------------------------
// PostgreSQL Harness
// ---------------------------------------------------------------------------

async function createPostgreSQLProofHarness(
    adminProvider: PostgreSQLDataProvider,
    tag: string
): Promise<NativeRLSProofHarness> {
    const schema = `rls_proof_${tag}`.toLowerCase();
    const svcRole = `mj_rls_svc_${tag}`.toLowerCase();
    const bypassRole = `mj_rls_byp_${tag}`.toLowerCase();
    const password = `RlsProof#2026!${randomBytes(PASSWORD_RANDOM_BYTES).toString('hex')}`;

    // Execute DDL directly on the admin pg.Pool to avoid AutoQuoteIdentifiers quoting DDL keywords
    // like ROLE, POLICY, or SECURITY in CREATE ROLE / CREATE POLICY / FORCE ROW LEVEL SECURITY.
    const execAdmin = async (stmt: string): Promise<void> => {
        await adminProvider.DatabaseConnection.query(stmt);
    };

    const seedInsertSQL = SEED_ROWS.map(
        (r) =>
            `INSERT INTO ${schema}."ProofItem" ("ID", "OwnerUserID", "TenantCode", "SharedRoleID", "ScopeResourceID", "Title", "SecretPayload") ` +
            `VALUES (${sqlLit(r.ID)}::uuid, ${sqlLit(r.OwnerUserID)}::uuid, ${sqlLit(r.TenantCode)}, ` +
            `${r.SharedRoleID === null ? 'NULL' : `${sqlLit(r.SharedRoleID)}::uuid`}, ` +
            `${sqlLit(r.ScopeResourceID)}, ${sqlLit(r.Title)}, ${sqlLit(r.SecretPayload)});`
    ).join('\n');

    await execAdmin(`CREATE ROLE ${svcRole} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${sqlLit(password)}`);
    await execAdmin(`CREATE ROLE ${bypassRole} LOGIN NOSUPERUSER BYPASSRLS PASSWORD ${sqlLit(password)}`);
    await execAdmin(`CREATE SCHEMA ${schema}`);
    await execAdmin(`
        CREATE TABLE ${schema}."ProofItem" (
            "ID" UUID NOT NULL PRIMARY KEY,
            "OwnerUserID" UUID NOT NULL,
            "TenantCode" VARCHAR(50) NOT NULL,
            "SharedRoleID" UUID NULL,
            "ScopeResourceID" VARCHAR(100) NULL,
            "Title" VARCHAR(200) NOT NULL,
            "SecretPayload" VARCHAR(200) NOT NULL
        );
        ${seedInsertSQL}
    `);
    await execAdmin(`
        CREATE VIEW ${schema}."vwProofItem" WITH (security_invoker = true, security_barrier = true) AS
        SELECT "ID", "OwnerUserID", "TenantCode", "SharedRoleID", "ScopeResourceID", "Title", "SecretPayload"
        FROM ${schema}."ProofItem"
    `);

    await execAdmin(`
        CREATE FUNCTION ${schema}."spCreateProofItem"(
            p_id UUID,
            p_owner_user_id UUID,
            p_tenant_code VARCHAR,
            p_shared_role_id UUID,
            p_scope_resource_id VARCHAR,
            p_title VARCHAR,
            p_secret_payload VARCHAR
        )
        RETURNS SETOF ${schema}."vwProofItem"
        LANGUAGE plpgsql
        SECURITY INVOKER
        AS $$
        BEGIN
            INSERT INTO ${schema}."ProofItem" ("ID", "OwnerUserID", "TenantCode", "SharedRoleID", "ScopeResourceID", "Title", "SecretPayload")
            VALUES (p_id, p_owner_user_id, p_tenant_code, p_shared_role_id, p_scope_resource_id, p_title, p_secret_payload);
            RETURN QUERY SELECT * FROM ${schema}."vwProofItem" WHERE "ID" = p_id;
        END;
        $$;
    `);

    await execAdmin(`
        CREATE FUNCTION ${schema}."spUpdateProofItem"(
            p_id UUID,
            p_title VARCHAR,
            p_owner_user_id UUID
        )
        RETURNS SETOF ${schema}."vwProofItem"
        LANGUAGE plpgsql
        SECURITY INVOKER
        AS $$
        BEGIN
            UPDATE ${schema}."ProofItem"
            SET "Title" = p_title, "OwnerUserID" = p_owner_user_id
            WHERE "ID" = p_id;
            RETURN QUERY SELECT * FROM ${schema}."vwProofItem" WHERE "ID" = p_id;
        END;
        $$;
    `);

    await execAdmin(`
        CREATE FUNCTION ${schema}."spDeleteProofItem"(p_id UUID)
        RETURNS VOID
        LANGUAGE plpgsql
        SECURITY INVOKER
        AS $$
        BEGIN
            DELETE FROM ${schema}."ProofItem" WHERE "ID" = p_id;
        END;
        $$;
    `);

    const readPolicyExpr = `
        (
            (
                NULLIF(current_setting('mj.role_ids', true), '') IS NOT NULL
                AND position(',' || lower(${sqlLit(EXEMPT_ROLE_ID)}) || ',' IN ',' || lower(current_setting('mj.role_ids', true)) || ',') > 0
            )
            OR (
                NULLIF(current_setting('mj.scope_resource_id', true), '') IS NULL
                AND NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
                AND lower(current_setting('mj.user_id', true)) = lower("OwnerUserID"::text)
            )
            OR (
                "SharedRoleID" IS NOT NULL
                AND NULLIF(current_setting('mj.role_ids', true), '') IS NOT NULL
                AND position(',' || lower("SharedRoleID"::text) || ',' IN ',' || lower(current_setting('mj.role_ids', true)) || ',') > 0
            )
            OR (
                "ScopeResourceID" IS NOT NULL
                AND NULLIF(current_setting('mj.scope_resource_id', true), '') = "ScopeResourceID"
            )
        )
    `;

    const writePolicyExpr = `
        (
            (
                NULLIF(current_setting('mj.role_ids', true), '') IS NOT NULL
                AND position(',' || lower(${sqlLit(EXEMPT_ROLE_ID)}) || ',' IN ',' || lower(current_setting('mj.role_ids', true)) || ',') > 0
            )
            OR (
                NULLIF(current_setting('mj.scope_resource_id', true), '') IS NULL
                AND NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
                AND lower(current_setting('mj.user_id', true)) = lower("OwnerUserID"::text)
            )
        )
    `;

    // Deliberately make the non-bypass service role OWN the table to prove FORCE ROW LEVEL SECURITY
    // blocks the classic PostgreSQL table-owner RLS bypass footgun!
    await execAdmin(`
        GRANT USAGE ON SCHEMA ${schema} TO ${svcRole}, ${bypassRole};
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${svcRole}, ${bypassRole};
        GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${schema} TO ${svcRole}, ${bypassRole};
        ALTER TABLE ${schema}."ProofItem" OWNER TO ${svcRole};
        ALTER TABLE ${schema}."ProofItem" ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ${schema}."ProofItem" FORCE ROW LEVEL SECURITY;
        CREATE POLICY proof_select_pol ON ${schema}."ProofItem" FOR SELECT USING (${readPolicyExpr});
        CREATE POLICY proof_insert_pol ON ${schema}."ProofItem" FOR INSERT WITH CHECK (${writePolicyExpr});
        CREATE POLICY proof_update_pol ON ${schema}."ProofItem" FOR UPDATE USING (${writePolicyExpr}) WITH CHECK (${writePolicyExpr});
        CREATE POLICY proof_delete_pol ON ${schema}."ProofItem" FOR DELETE USING (${writePolicyExpr});
    `);

    const baseConn = adminProvider.ConfigData.ConnectionConfig;
    const svcProvider = new PostgreSQLDataProvider();
    await svcProvider.Config(
        new PostgreSQLProviderConfigData(
            {
                Host: baseConn.Host,
                Port: baseConn.Port,
                Database: baseConn.Database,
                User: svcRole,
                Password: password,
                SSL: baseConn.SSL,
                MaxConnections: PROOF_POOL_MAX_CONNECTIONS,
                MinConnections: PROOF_POOL_MIN_CONNECTIONS,
            },
            adminProvider.ConfigData.MJCoreSchemaName,
            0,
            undefined,
            undefined,
            false
        ),
        adminProvider
    );
    svcProvider.EnableRLSSessionStamping = true;

    const bypassProvider = new PostgreSQLDataProvider();
    await bypassProvider.Config(
        new PostgreSQLProviderConfigData(
            {
                Host: baseConn.Host,
                Port: baseConn.Port,
                Database: baseConn.Database,
                User: bypassRole,
                Password: password,
                SSL: baseConn.SSL,
                MaxConnections: PROOF_POOL_MAX_CONNECTIONS,
                MinConnections: PROOF_POOL_MIN_CONNECTIONS,
            },
            adminProvider.ConfigData.MJCoreSchemaName,
            0,
            undefined,
            undefined,
            false
        ),
        adminProvider
    );
    bypassProvider.EnableRLSSessionStamping = false;

    return {
        EngineLabel: 'PostgreSQL',
        SchemaName: schema,
        ServiceProvider: svcProvider,
        BypassProvider: bypassProvider,
        ServiceLoginName: svcRole,
        BypassLoginName: bypassRole,
        BypassRoleName: bypassRole,
        TargetHost: baseConn.Host,
        TargetPort: baseConn.Port ?? 5432,
        ExecAdminDDL: async (ddl: string) => {
            await execAdmin(ddl);
        },
        SelectViewSQL: () => `SELECT "ID", "OwnerUserID", "TenantCode", "SharedRoleID", "ScopeResourceID", "Title", "SecretPayload" FROM ${schema}."vwProofItem"`,
        SelectBaseTableSQL: () => `SELECT "ID", "OwnerUserID", "TenantCode", "SharedRoleID", "ScopeResourceID", "Title", "SecretPayload" FROM ${schema}."ProofItem"`,
        SelectSessionUserIdSQL: () => `SELECT NULLIF(current_setting('mj.user_id', true), '') AS "StampedUserID"`,
        CreateBenchmarkPoolProvider: async (maxConnections, overrideHost, overridePort) => {
            const benchProvider = new PostgreSQLDataProvider();
            await benchProvider.Config(
                new PostgreSQLProviderConfigData(
                    {
                        Host: overrideHost ?? baseConn.Host,
                        Port: overridePort ?? baseConn.Port,
                        Database: baseConn.Database,
                        User: svcRole,
                        Password: password,
                        SSL: baseConn.SSL,
                        MaxConnections: maxConnections,
                        MinConnections: Math.min(2, maxConnections),
                    },
                    adminProvider.ConfigData.MJCoreSchemaName,
                    0,
                    undefined,
                    undefined,
                    false
                ),
                adminProvider
            );
            return {
                Provider: benchProvider,
                Close: async () => {
                    await benchProvider.Dispose().catch(() => undefined);
                },
            };
        },
        CreateItemViaSproc: async (row, user) => {
            return await svcProvider.ExecuteSQL<ProofRow>(
                `SELECT * FROM ${schema}."spCreateProofItem"($1::uuid, $2::uuid, $3::varchar, $4::uuid, $5::varchar, $6::varchar, $7::varchar)`,
                [row.ID, row.OwnerUserID, row.TenantCode, row.SharedRoleID, row.ScopeResourceID, row.Title, row.SecretPayload],
                { description: 'NRP3 spCreateProofItem', isMutation: true, ignoreLogging: true },
                user
            );
        },
        UpdateItemTitleViaSproc: async (id, newTitle, newOwnerId, user) => {
            return await svcProvider.ExecuteSQL<ProofRow>(
                `SELECT * FROM ${schema}."spUpdateProofItem"($1::uuid, $2::varchar, $3::uuid)`,
                [id, newTitle, newOwnerId],
                { description: 'NRP3 spUpdateProofItem', isMutation: true, ignoreLogging: true },
                user
            );
        },
        DeleteItemViaSproc: async (id, user) => {
            await svcProvider.ExecuteSQL(
                `SELECT ${schema}."spDeleteProofItem"($1::uuid)`,
                [id],
                { description: 'NRP3 spDeleteProofItem', isMutation: true, ignoreLogging: true },
                user
            );
        },
        ReadAllRowsAsAdmin: async () => {
            return await bypassProvider.ExecuteSQL<ProofRow>(
                `SELECT "ID", "OwnerUserID", "TenantCode", "SharedRoleID", "ScopeResourceID", "Title", "SecretPayload" FROM ${schema}."ProofItem"`,
                undefined,
                { ignoreLogging: true }
            );
        },
        VerifyOwnerForceRlsActive: async () => {
            const rows = await adminProvider.ExecuteSQL<{ relrowsecurity: boolean; relforcerowsecurity: boolean; owner: string }>(
                `SELECT c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner
                 FROM pg_class c
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = $1 AND c.relname = 'ProofItem'`,
                [schema],
                MarkInternalRLSSessionStampSkip({ ignoreLogging: true }, 'clear-only')
            );
            const r = rows[0];
            return Boolean(r && r.relrowsecurity && r.relforcerowsecurity && r.owner === svcRole);
        },
        TestLeakyPredicateOnHiddenRow: async (user) => {
            try {
                const rows = await svcProvider.ExecuteSQL<{ ID: string }>(
                    `SELECT "ID" FROM ${schema}."vwProofItem" WHERE 1 / CASE WHEN "SecretPayload" = $1 THEN 0 ELSE 1 END = 1`,
                    [SECRET_PAYLOAD_B1],
                    { description: 'NRP8 leaky predicate probe', ignoreLogging: true },
                    user
                );
                return { ThrewError: false, RowCount: rows.length };
            } catch {
                return { ThrewError: true, RowCount: 0 };
            }
        },
        TestReadOnlySessionMutationContainment: async (userA, userB) => {
            // Even if a statement executes inside readOnlyTransaction: true and calls set_config
            // with is_local = false, the ROLLBACK undoes it AND the next stamped statement sets User A.
            await svcProvider.ExecuteSQL(
                `SELECT set_config('mj.user_id', $1, false)`,
                [userB.ID],
                { description: 'NRP5 readOnlyTransaction containment probe', readOnlyTransaction: true, ignoreLogging: true },
                userA
            );
            const afterRows = await svcProvider.ExecuteSQL<{ StampedUserID: string | null }>(
                `SELECT NULLIF(current_setting('mj.user_id', true), '') AS "StampedUserID"`,
                undefined,
                { description: 'NRP5 post-rollback check', ignoreLogging: true },
                userA
            );
            if (!UUIDsEqual(afterRows[0]?.StampedUserID, userA.ID)) {
                throw new Error(`Expected UserA after readOnlyTransaction rollback, got ${afterRows[0]?.StampedUserID}`);
            }
        },
        Dispose: async () => {
            await svcProvider.Dispose().catch(() => undefined);
            await bypassProvider.Dispose().catch(() => undefined);
            await execAdmin(`
                SELECT pg_terminate_backend(pid)
                FROM pg_stat_activity
                WHERE usename IN (${sqlLit(svcRole)}, ${sqlLit(bypassRole)}) AND pid <> pg_backend_pid();
            `).catch(() => undefined);
            await execAdmin(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
            await execAdmin(`DROP OWNED BY ${svcRole} CASCADE`).catch(() => undefined);
            await execAdmin(`DROP OWNED BY ${bypassRole} CASCADE`).catch(() => undefined);
            await execAdmin(`DROP ROLE IF EXISTS ${svcRole}`).catch(() => undefined);
            await execAdmin(`DROP ROLE IF EXISTS ${bypassRole}`).catch(() => undefined);
        },
    };
}
