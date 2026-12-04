/**
 * rls-performance.checks.ts — Permanent frozen live dual-database (SQL Server & PostgreSQL)
 * RLS performance regression gate (`IT219`, bundle `'rls-performance'`, checks `RP1`–`RP4`).
 *
 * Locks in Wave 3 W4 database-level RLS performance optimizations so no future PR can regress
 * hot-path conversation or prompt-run latency or reintroduce full-table scans under live RLS.
 *
 * Each check enforces BOTH:
 * 1. Deterministic, zero-flake I/O & plan gates:
 *    - SQL Server: `SET STATISTICS IO ON` logical reads captured per query/trigger execution.
 *    - PostgreSQL: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` shared buffer hits+reads and index-scan checks.
 * 2. Generous CI-safe wall-clock ceiling gates (tolerant of shared GitHub Actions runners while
 *    catching any 5x-700x regression immediately).
 */
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import sql from 'mssql';
import {
    BuildRLSSessionStamp,
    MarkInternalRLSSessionStampSkip,
    RowLevelSecurityFilterInfo,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    GenerateEntityRLSEnforcementPlan,
    GenericDatabaseProvider,
    SENSITIVE_RLS_ENTITY_NAMES,
    type IRowLevelSecurityEnforcementDriver,
} from '@memberjunction/generic-database-provider';
import { EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import {
    BuildFoldedPostgreSQLBeginAndStampSQL,
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
    PostgreSQLRLSEnforcementDriver,
} from '@memberjunction/postgresql-dataprovider';
import {
    BuildSQLServerSessionStampPrefix,
    SQLServerDataProvider,
    SQLServerRLSEnforcementDriver,
} from '@memberjunction/sqlserver-dataprovider';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';

const UI_ROLE_ID = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';
const SYSTEM_ROLE_ID = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1';

/** Synthetic multi-tenant dataset scale chosen to seed in <2s on CI while exposing O(N) scan regressions. */
const PERF_SEED_USERS = 20;
const PERF_SEED_CONVS_PER_USER = 50; // 1,000 conversations
const PERF_SEED_TOTAL_CONVS = PERF_SEED_USERS * PERF_SEED_CONVS_PER_USER;
const PERF_SEED_DETAILS_PER_CONV = 5; // 5,000 conversation details
const PERF_SEED_PROMPT_RUNS = 1000;
const PERF_MEASURED_ITERATIONS = 5;

/** Deterministic I/O & buffer ceilings (zero-flake across slow/fast CPUs). */
const MAX_OPEN_CONV_SQLSERVER_LOGICAL_READS = 1200; // Measured baseline ~80-150 logical reads for 5 details under index-backed RLS; 1200 catches O(N) table scans (>5,000 reads).
const MAX_OPEN_CONV_PG_BUFFERS = 1200; // Measured baseline ~40-180 shared buffer hits under index-backed RLS; 1200 catches seq-scan regressions (>20,000 buffers).
const MAX_INSERT_DETAIL_SQLSERVER_LOGICAL_READS = 1500; // Measured baseline ~120-250 reads with FORCESEEK trigger fix; 1500 catches trigger full-table scan regressions (>4M reads).
const MAX_INSERT_DETAIL_PG_BUFFERS = 1500; // Measured baseline ~80-250 buffers for INSERT + trigger + RLS CHECK; 1500 catches seq-scan regressions.
const MAX_LIST_OWN_SQLSERVER_LOGICAL_READS = 4000; // Measured baseline ~300-600 reads for 25-row page over 50 owned conversations via IDX_RLS_Conversation_UserID_CreatedAt.
const MAX_LIST_OWN_PG_BUFFERS = 4000; // Measured baseline ~200-500 buffers for 25-row page over 50 owned conversations via IDX_RLS_Conversation_UserID_CreatedAt.
const MAX_CROSS_USER_SQLSERVER_LOGICAL_READS = 800; // Cross-user 0-row point lookup by PK must seek Conversation PK and exit early (~10-50 reads).
const MAX_CROSS_USER_PG_BUFFERS = 800; // Cross-user 0-row point lookup by PK must index-scan Conversation PK and exit early (~10-50 buffers).
const MAX_INSERT_PROMPT_RUN_SQLSERVER_LOGICAL_READS = 800; // Standalone/linked AIPromptRun insert + RLS CHECK takes ~50-150 logical reads on SQL Server.
const MAX_INSERT_PROMPT_RUN_PG_BUFFERS = 800; // Standalone/linked AIPromptRun insert + RLS CHECK takes ~50-150 shared buffers on PostgreSQL.

/** CI-safe wall-clock median ceilings (generous for shared GitHub runners; catches 5x-700x regressions). */
const MAX_MEDIAN_WALL_MS = 1500;
const LIST_PAGE_LIMIT = 25;
const TARGET_USER_INDEX = 7;
const OTHER_USER_INDEX = 13;

interface PerfFixture {
    readonly Tag: string;
    readonly AdminProvider: GenericDatabaseProvider;
    readonly SystemUser: UserInfo;
    readonly IsPG: boolean;
    readonly CoreSchema: string;
    readonly TargetUserID: string;
    readonly OtherUserID: string;
    readonly TargetConvID: string;
    readonly PromptID: string;
    readonly ModelID: string;
    readonly VendorID: string;
    readonly SvcSQLPool?: sql.ConnectionPool;
    readonly SvcPGProvider?: PostgreSQLDataProvider;
    readonly Dispose: () => Promise<void>;
}

let activeFixture: PerfFixture | null = null;
let activeFixtureRefCount = 0;

function isSQLServer(provider: GenericDatabaseProvider): provider is SQLServerDataProvider {
    return provider instanceof SQLServerDataProvider;
}

function isPostgreSQL(provider: GenericDatabaseProvider): provider is PostgreSQLDataProvider {
    return provider instanceof PostgreSQLDataProvider;
}

function makeBenchUUID(prefixHex4: string, seq: number): string {
    return `${prefixHex4}0000-0000-4000-8000-${seq.toString(16).padStart(12, '0')}`;
}

function computeMedian(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function splitTSQLBatches(ddl: string): string[] {
    return ddl
        .split(/^\s*GO\s*$/gim)
        .map(b => b.trim())
        .filter(b => b.length > 0);
}

async function hasLiveSensitivePolicies(adminProvider: GenericDatabaseProvider): Promise<boolean> {
    const coreSchema = adminProvider.MJCoreSchemaName || '__mj';
    if (isSQLServer(adminProvider)) {
        const rows = (await adminProvider.ExecuteSQL(
            `SELECT COUNT(*) AS cnt FROM sys.security_policies WHERE schema_id = SCHEMA_ID(N'${EscapeSQLString(coreSchema)}') AND name LIKE N'sp_rls_%' AND is_enabled = 1`,
            undefined,
            MarkInternalRLSSessionStampSkip({ description: 'IT219 check policies', ignoreLogging: true }, 'clear-only'),
            undefined
        )) as Array<{ cnt?: number }> | undefined;
        return Number(rows?.[0]?.cnt ?? 0) >= SENSITIVE_RLS_ENTITY_NAMES.size;
    }
    if (isPostgreSQL(adminProvider)) {
        const r = await adminProvider.DatabaseConnection.query<{ cnt: string }>(
            `SELECT COUNT(DISTINCT p.polrelid)::text AS cnt FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid = p.polrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND p.polname LIKE 'pol_rls_%'`,
            [coreSchema]
        );
        return Number(r.rows[0]?.cnt ?? 0) >= SENSITIVE_RLS_ENTITY_NAMES.size;
    }
    return false;
}

async function reconcileSensitivePoliciesForPerf(
    adminProvider: GenericDatabaseProvider,
    action: 'apply' | 'drop',
    savedViewBodies: Map<string, string>
): Promise<void> {
    const isPG = isPostgreSQL(adminProvider);
    const driver: IRowLevelSecurityEnforcementDriver = isPG
        ? new PostgreSQLRLSEnforcementDriver()
        : new SQLServerRLSEnforcementDriver();
    const entities = adminProvider.Entities ?? [];
    const filtersById = new Map<string, RowLevelSecurityFilterInfo>();
    for (const f of adminProvider.RowLevelSecurityFilters ?? []) {
        filtersById.set(NormalizeUUID(f.ID), f);
    }
    const catalog = BuildRLSFilterCatalogFromMetadata(entities);

    const execDDL = async (ddl: string): Promise<void> => {
        if (!ddl.trim()) return;
        if (isPG) {
            await adminProvider.DatabaseConnection.query(ddl);
        } else {
            for (const batch of splitTSQLBatches(ddl)) {
                await adminProvider.ExecuteSQL(
                    batch,
                    undefined,
                    MarkInternalRLSSessionStampSkip({ description: 'IT219 RLS DDL', ignoreLogging: true }, 'ddl-or-non-tx'),
                    undefined
                );
            }
        }
    };

    const readSSViewBody = async (schema: string, viewName: string): Promise<string | undefined> => {
        if (isPG) return undefined;
        const rows = (await adminProvider.ExecuteSQL(
            `SELECT m.definition AS def FROM sys.views v JOIN sys.schemas s ON s.schema_id = v.schema_id JOIN sys.sql_modules m ON m.object_id = v.object_id WHERE s.name = N'${schema.replace(/'/g, "''")}' AND v.name = N'${viewName.replace(/'/g, "''")}'`,
            undefined,
            MarkInternalRLSSessionStampSkip({ description: 'IT219 read view def', ignoreLogging: true }, 'clear-only'),
            undefined
        )) as Array<{ def?: string }> | undefined;
        const rawDef = rows?.[0]?.def;
        if (!rawDef) return undefined;
        const m = /CREATE\s+(?:OR\s+ALTER\s+)?VIEW\s+[\s\S]*?\bAS\b\s*([\s\S]*)$/i.exec(rawDef);
        return m?.[1]?.trim().replace(/;\s*$/, '');
    };

    for (const entity of entities) {
        if (!SENSITIVE_RLS_ENTITY_NAMES.has(entity.Name)) continue;
        const viewKey = `${entity.SchemaName}.${entity.BaseView}`;
        if (action === 'apply') {
            let baseViewSelectSQL: string | undefined;
            if (!isPG) {
                baseViewSelectSQL =
                    (await readSSViewBody(entity.SchemaName, `${entity.BaseView}_Unfiltered`)) ??
                    (await readSSViewBody(entity.SchemaName, entity.BaseView));
                if (baseViewSelectSQL) {
                    savedViewBodies.set(viewKey, baseViewSelectSQL);
                }
            }
            const plan = GenerateEntityRLSEnforcementPlan(
                driver,
                entity,
                entity.Permissions ?? [],
                filtersById,
                catalog,
                { Mode: 'sensitive', AllowBootstrapEntities: false },
                { BypassRoleName: 'mj_rls_bypass', ...(baseViewSelectSQL ? { BaseViewSelectSQL: baseViewSelectSQL } : {}) },
                entities
            );
            if (plan.Enabled && plan.EnforcementDDL.trim()) {
                await execDDL(plan.EnforcementDDL);
            }
        } else if (driver.GenerateDropEnforcement) {
            const origBody = savedViewBodies.get(viewKey);
            const dropDDL = driver.GenerateDropEnforcement(
                entity,
                { SchemaName: entity.SchemaName, BaseTable: entity.BaseTable, BaseView: entity.BaseView },
                origBody ? { BaseViewSelectSQL: origBody } : undefined
            );
            await execDDL(dropDDL);
        }
    }
}

async function createPerfFixture(ctx: IntegrationCheckContext): Promise<PerfFixture> {
    const adminProvider = ctx.Provider as GenericDatabaseProvider;
    const isPG = isPostgreSQL(adminProvider);
    Assert(isPG || isSQLServer(adminProvider), 'IT219 requires SQLServerDataProvider or PostgreSQLDataProvider');

    const sysUser = (await WellKnownUserSource.Instance.GetSystemUser(adminProvider)) ?? ctx.User;
    Assert(Boolean(sysUser?.ID), 'IT219 requires a resolved System user');

    const tag = randomBytes(4).toString('hex');
    const benchTag = `IT219_PERF_${tag}`;
    const svcName = `mj_p19_svc_${tag}`;
    const password = `It219Perf#${randomBytes(6).toString('hex')}!`;
    const coreSchema = adminProvider.ConfigData.MJCoreSchemaName || '__mj';
    const prefixHex = `a${tag.slice(0, 3)}`;
    const userPrefix = `${prefixHex.slice(0, 3)}1`;
    const urPrefix = `${prefixHex.slice(0, 3)}2`;
    const convPrefix = `${prefixHex.slice(0, 3)}3`;
    const detPrefix = `${prefixHex.slice(0, 3)}4`;
    const prPrefix = `${prefixHex.slice(0, 3)}5`;

    const savedViewBodies = new Map<string, string>();
    const policiesExistedBefore = await hasLiveSensitivePolicies(adminProvider);
    let policiesAppliedBySetup = false;

    let svcSQLPool: sql.ConnectionPool | undefined;
    let svcPGProvider: PostgreSQLDataProvider | undefined;
    let promptId = '';
    let modelId = '';
    let vendorId = '';

    try {
        if (isPG) {
            const pool = adminProvider.DatabaseConnection;
            const envId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."Environment" LIMIT 1`)).rows[0].ID;
            promptId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIPrompt" LIMIT 1`)).rows[0].ID;
            modelId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIModel" LIMIT 1`)).rows[0].ID;
            vendorId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIVendor" LIMIT 1`)).rows[0].ID;

            await pool.query(
                `INSERT INTO "${coreSchema}"."User" ("ID", "Name", "FirstName", "LastName", "Email", "Type", "IsActive")
                 SELECT ('${userPrefix}0000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
                        'IT219U_' || $1 || '_' || g, 'IT219', $1, 'it219_' || $1 || '_' || g || '@perf.test', 'User', TRUE
                 FROM generate_series(1, $2) g`,
                [benchTag, PERF_SEED_USERS]
            );
            await pool.query(
                `INSERT INTO "${coreSchema}"."UserRole" ("ID", "UserID", "RoleID")
                 SELECT ('${urPrefix}0000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
                        ('${userPrefix}0000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
                        $1::uuid
                 FROM generate_series(1, $2) g`,
                [UI_ROLE_ID, PERF_SEED_USERS]
            );
            await pool.query(
                `INSERT INTO "${coreSchema}"."Conversation" ("ID", "UserID", "Name", "Description", "EnvironmentID", "IsArchived", "IsPinned", "IsResolved", "Status", "__mj_CreatedAt", "__mj_UpdatedAt")
                 SELECT ('${convPrefix}0000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
                        ('${userPrefix}0000-0000-4000-8000-' || lpad(to_hex(((g - 1) % $2) + 1), 12, '0'))::uuid,
                        'IT219 Conv ' || g, $1, $3::uuid, FALSE, FALSE, FALSE, 'Available',
                        NOW() - ((($4 - g)::text || ' seconds')::interval),
                        NOW() - ((($4 - g)::text || ' seconds')::interval)
                 FROM generate_series(1, $4) g`,
                [benchTag, PERF_SEED_USERS, envId, PERF_SEED_TOTAL_CONVS]
            );
            await pool.query(
                `INSERT INTO "${coreSchema}"."ConversationDetail" ("ID", "ConversationID", "UserID", "Role", "Message", "HiddenToUser", "IsPinned", "OriginalMessageChanged", "Sequence")
                 SELECT ('${detPrefix}0000-0000-4000-8000-' || lpad(to_hex(((c - 1) * $2) + m), 12, '0'))::uuid,
                        ('${convPrefix}0000-0000-4000-8000-' || lpad(to_hex(c), 12, '0'))::uuid,
                        ('${userPrefix}0000-0000-4000-8000-' || lpad(to_hex(((c - 1) % $3) + 1), 12, '0'))::uuid,
                        'User', $1, FALSE, FALSE, FALSE, m
                 FROM generate_series(1, $4) c
                 CROSS JOIN generate_series(1, $2) m`,
                [benchTag, PERF_SEED_DETAILS_PER_CONV, PERF_SEED_USERS, PERF_SEED_TOTAL_CONVS]
            );
            await pool.query(
                `INSERT INTO "${coreSchema}"."AIPromptRun" ("ID", "PromptID", "ModelID", "VendorID", "UserID", "RunAt", "Success", "RunName")
                 SELECT ('${prPrefix}0000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
                        $2::uuid, $3::uuid, $4::uuid,
                        ('${userPrefix}0000-0000-4000-8000-' || lpad(to_hex(((g - 1) % $5) + 1), 12, '0'))::uuid,
                        NOW(), TRUE, $1
                 FROM generate_series(1, $6) g`,
                [benchTag, promptId, modelId, vendorId, PERF_SEED_USERS, PERF_SEED_PROMPT_RUNS]
            );
            await pool.query(
                `ANALYZE "${coreSchema}"."Conversation", "${coreSchema}"."ConversationDetail", "${coreSchema}"."AIPromptRun", "${coreSchema}"."UserRole", "${coreSchema}"."ResourcePermission"`
            );

            await reconcileSensitivePoliciesForPerf(adminProvider, 'apply', savedViewBodies);
            policiesAppliedBySetup = true;

            await pool.query(
                `CREATE ROLE "${svcName}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password.replace(/'/g, "''")}'`
            );
            await pool.query(`GRANT USAGE ON SCHEMA "${coreSchema}" TO "${svcName}"`);
            await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${coreSchema}" TO "${svcName}"`);
            await pool.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "${coreSchema}" TO "${svcName}"`);
            await pool.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${coreSchema}" TO "${svcName}"`);

            const connCfg = adminProvider.ConfigData.ConnectionConfig;
            svcPGProvider = new PostgreSQLDataProvider();
            await svcPGProvider.Config(
                new PostgreSQLProviderConfigData(
                    {
                        Host: connCfg.Host,
                        Port: connCfg.Port,
                        Database: connCfg.Database,
                        User: svcName,
                        Password: password,
                        SSL: connCfg.SSL,
                        MaxConnections: 4,
                        MinConnections: 1,
                    },
                    coreSchema,
                    0,
                    undefined,
                    undefined,
                    false
                ),
                adminProvider
            );
        } else if (isSQLServer(adminProvider)) {
            const adminPool = adminProvider.ConfigData.ConnectionPool;
            const envId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[Environment]`)).recordset[0].ID as string;
            promptId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[AIPrompt]`)).recordset[0].ID as string;
            modelId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[AIModel]`)).recordset[0].ID as string;
            vendorId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[AIVendor]`)).recordset[0].ID as string;

            await adminPool.request().query(`
                EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = N'${sysUser.ID}';
                EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = N'${SYSTEM_ROLE_ID.toLowerCase()}';
                EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = N'1';
                WITH nums AS (
                    SELECT TOP (${PERF_SEED_USERS}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
                    FROM sys.all_objects a CROSS JOIN sys.all_objects b
                )
                INSERT INTO [${coreSchema}].[User] ([ID], [Name], [FirstName], [LastName], [Email], [Type], [IsActive])
                SELECT CAST('${userPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(n AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       N'IT219U_${tag}_' + CAST(n AS NVARCHAR(10)), N'IT219', N'${benchTag}', N'it219_${tag}_' + CAST(n AS NVARCHAR(10)) + N'@perf.test', N'User', 1
                FROM nums;

                WITH nums AS (
                    SELECT TOP (${PERF_SEED_USERS}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
                    FROM sys.all_objects a CROSS JOIN sys.all_objects b
                )
                INSERT INTO [${coreSchema}].[UserRole] ([ID], [UserID], [RoleID])
                SELECT CAST('${urPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(n AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       CAST('${userPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(n AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       '${UI_ROLE_ID}'
                FROM nums;

                WITH nums AS (
                    SELECT TOP (${PERF_SEED_TOTAL_CONVS}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
                    FROM sys.all_objects a CROSS JOIN sys.all_objects b
                )
                INSERT INTO [${coreSchema}].[Conversation] ([ID], [UserID], [Name], [Description], [EnvironmentID], [IsArchived], [IsPinned], [IsResolved], [Status], [__mj_CreatedAt], [__mj_UpdatedAt])
                SELECT CAST('${convPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(n AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       CAST('${userPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(((n - 1) % ${PERF_SEED_USERS}) + 1 AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       N'IT219 Conv ' + CAST(n AS NVARCHAR(10)), N'${benchTag}', '${envId}', 0, 0, 0, N'Available',
                       DATEADD(SECOND, -(${PERF_SEED_TOTAL_CONVS} - n), GETUTCDATE()),
                       DATEADD(SECOND, -(${PERF_SEED_TOTAL_CONVS} - n), GETUTCDATE())
                FROM nums;

                WITH cnums AS (
                    SELECT TOP (${PERF_SEED_TOTAL_CONVS}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS c
                    FROM sys.all_objects a CROSS JOIN sys.all_objects b
                ),
                mnums AS (
                    SELECT TOP (${PERF_SEED_DETAILS_PER_CONV}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS m
                    FROM sys.all_objects
                )
                INSERT INTO [${coreSchema}].[ConversationDetail] ([ID], [ConversationID], [UserID], [Role], [Message], [HiddenToUser], [IsPinned], [OriginalMessageChanged])
                SELECT CAST('${detPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(((c - 1) * ${PERF_SEED_DETAILS_PER_CONV}) + m AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       CAST('${convPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(c AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       CAST('${userPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(((c - 1) % ${PERF_SEED_USERS}) + 1 AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       N'User', N'${benchTag}', 0, 0, 0
                FROM cnums CROSS JOIN mnums;

                WITH nums AS (
                    SELECT TOP (${PERF_SEED_PROMPT_RUNS}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
                    FROM sys.all_objects a CROSS JOIN sys.all_objects b
                )
                INSERT INTO [${coreSchema}].[AIPromptRun] ([ID], [PromptID], [ModelID], [VendorID], [UserID], [RunAt], [Success], [RunName])
                SELECT CAST('${prPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(n AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       '${promptId}', '${modelId}', '${vendorId}',
                       CAST('${userPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(((n - 1) % ${PERF_SEED_USERS}) + 1 AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       GETUTCDATE(), 1, N'${benchTag}'
                FROM nums;

                UPDATE STATISTICS [${coreSchema}].[Conversation];
                UPDATE STATISTICS [${coreSchema}].[ConversationDetail];
                UPDATE STATISTICS [${coreSchema}].[AIPromptRun];
                UPDATE STATISTICS [${coreSchema}].[UserRole];
                UPDATE STATISTICS [${coreSchema}].[ResourcePermission];
                EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
                EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
                EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = NULL;
            `);

            await reconcileSensitivePoliciesForPerf(adminProvider, 'apply', savedViewBodies);
            policiesAppliedBySetup = true;

            await adminPool.request().query(`CREATE LOGIN [${svcName}] WITH PASSWORD = N'${password.replace(/'/g, "''")}', CHECK_POLICY = OFF`);
            await adminPool.request().query(`CREATE USER [${svcName}] FOR LOGIN [${svcName}]`);
            await adminPool.request().query(`GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[${coreSchema}] TO [${svcName}]`);

            const poolWithCfg = adminPool as sql.ConnectionPool & { config: sql.config };
            svcSQLPool = await new sql.ConnectionPool({
                ...poolWithCfg.config,
                user: svcName,
                password,
                pool: { max: 4, min: 1, idleTimeoutMillis: 15000 },
            }).connect();
        }
    } catch (err) {
        if (svcSQLPool) await svcSQLPool.close().catch(() => undefined);
        if (svcPGProvider) await svcPGProvider.Dispose().catch(() => undefined);
        if (policiesAppliedBySetup && !policiesExistedBefore) {
            await reconcileSensitivePoliciesForPerf(adminProvider, 'drop', savedViewBodies).catch(() => undefined);
        }
        throw err;
    }

    const dispose = async (): Promise<void> => {
        if (svcSQLPool) await svcSQLPool.close().catch(() => undefined);
        if (svcPGProvider) await svcPGProvider.Dispose().catch(() => undefined);
        if (policiesAppliedBySetup && !policiesExistedBefore) {
            await reconcileSensitivePoliciesForPerf(adminProvider, 'drop', savedViewBodies).catch(() => undefined);
        }
        if (isPG) {
            const pool = adminProvider.DatabaseConnection;
            await pool.query(`DELETE FROM "${coreSchema}"."AIPromptRun" WHERE "RunName" = $1`, [benchTag]).catch(() => undefined);
            await pool.query(`DELETE FROM "${coreSchema}"."ConversationDetail" WHERE "Message" = $1`, [benchTag]).catch(() => undefined);
            await pool.query(`DELETE FROM "${coreSchema}"."Conversation" WHERE "Description" = $1`, [benchTag]).catch(() => undefined);
            await pool.query(`DELETE FROM "${coreSchema}"."UserRole" WHERE "UserID" IN (SELECT "ID" FROM "${coreSchema}"."User" WHERE "LastName" = $1)`, [benchTag]).catch(() => undefined);
            await pool.query(`DELETE FROM "${coreSchema}"."User" WHERE "LastName" = $1`, [benchTag]).catch(() => undefined);
            await pool.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${coreSchema}" FROM "${svcName}"`).catch(() => undefined);
            await pool.query(`REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA "${coreSchema}" FROM "${svcName}"`).catch(() => undefined);
            await pool.query(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA "${coreSchema}" FROM "${svcName}"`).catch(() => undefined);
            await pool.query(`REVOKE USAGE ON SCHEMA "${coreSchema}" FROM "${svcName}"`).catch(() => undefined);
            await pool.query(`DROP ROLE IF EXISTS "${svcName}"`).catch(() => undefined);
        } else if (isSQLServer(adminProvider)) {
            const adminPool = adminProvider.ConfigData.ConnectionPool;
            await adminPool.request().query(`
                EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = N'${sysUser.ID}';
                EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = N'${SYSTEM_ROLE_ID.toLowerCase()}';
                EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = N'1';
                DELETE FROM [${coreSchema}].[AIPromptRun] WHERE [RunName] = N'${benchTag}';
                DELETE FROM [${coreSchema}].[ConversationDetail] WHERE [Message] = N'${benchTag}';
                DELETE FROM [${coreSchema}].[Conversation] WHERE [Description] = N'${benchTag}';
                DELETE FROM [${coreSchema}].[UserRole] WHERE [UserID] IN (SELECT [ID] FROM [${coreSchema}].[User] WHERE [LastName] = N'${benchTag}');
                DELETE FROM [${coreSchema}].[User] WHERE [LastName] = N'${benchTag}';
                EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
                EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
                EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = NULL;
            `).catch(() => undefined);
            await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'${svcName}') DROP USER [${svcName}]`).catch(() => undefined);
            await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'${svcName}') DROP LOGIN [${svcName}]`).catch(() => undefined);
        }
    };

    return {
        Tag: tag,
        AdminProvider: adminProvider,
        SystemUser: sysUser,
        IsPG: isPG,
        CoreSchema: coreSchema,
        TargetUserID: makeBenchUUID(userPrefix, TARGET_USER_INDEX),
        OtherUserID: makeBenchUUID(userPrefix, OTHER_USER_INDEX),
        TargetConvID: makeBenchUUID(convPrefix, TARGET_USER_INDEX),
        PromptID: promptId,
        ModelID: modelId,
        VendorID: vendorId,
        SvcSQLPool: svcSQLPool,
        SvcPGProvider: svcPGProvider,
        Dispose: dispose,
    };
}

async function withPerfFixture(ctx: IntegrationCheckContext, fn: (f: PerfFixture) => Promise<void>): Promise<void> {
    if (activeFixture) {
        await fn(activeFixture);
        return;
    }
    const local = await createPerfFixture(ctx);
    try {
        await fn(local);
    } finally {
        await local.Dispose();
    }
}

interface MeasuredRunResult {
    readonly RowCount: number;
    readonly MedianMs: number;
    readonly TotalIOBlocks: number;
    readonly PlanSummary: string;
}

function sumPGPlanBuffers(node: Record<string, unknown>): number {
    const hit = typeof node['Shared Hit Blocks'] === 'number' ? node['Shared Hit Blocks'] : 0;
    const read = typeof node['Shared Read Blocks'] === 'number' ? node['Shared Read Blocks'] : 0;
    return hit + read;
}

function collectPGPlanNodes(node: Record<string, unknown>, out: Array<{ NodeType: string; RelationName?: string }>): void {
    const nodeType = typeof node['Node Type'] === 'string' ? node['Node Type'] : '';
    const relName = typeof node['Relation Name'] === 'string' ? node['Relation Name'] : undefined;
    out.push({ NodeType: nodeType, RelationName: relName });
    const plans = node['Plans'];
    if (Array.isArray(plans)) {
        for (const child of plans) {
            if (child && typeof child === 'object') {
                collectPGPlanNodes(child as Record<string, unknown>, out);
            }
        }
    }
}

async function measureStampedOp(
    f: PerfFixture,
    userId: string,
    pgSQL: string,
    pgParams: unknown[],
    ssSQL: string,
    bindSS: ((r: sql.Request) => void) | null,
    isWrite: boolean
): Promise<MeasuredRunResult> {
    const stampUser = new UserInfo(f.AdminProvider, {
        ID: userId,
        Name: `IT219_${userId}`,
        Email: `it219_${userId}@perf.test`,
        Type: 'User',
        IsActive: true,
        UserRoles: [{ UserID: userId, RoleID: UI_ROLE_ID, Role: 'UI' }],
    });
    const stamp = BuildRLSSessionStamp(stampUser);

    if (f.IsPG) {
        const client = await f.SvcPGProvider!.DatabaseConnection.connect();
        try {
            const runOnce = async (query: string): Promise<{ ms: number; rows: Record<string, unknown>[] }> => {
                const beginSQL = BuildFoldedPostgreSQLBeginAndStampSQL(stamp, s => client.escapeLiteral(s), { ReadOnly: !isWrite });
                const t0 = performance.now();
                await client.query(beginSQL);
                const res = await client.query(query, pgParams);
                await client.query(isWrite ? 'ROLLBACK;' : 'COMMIT;');
                return { ms: performance.now() - t0, rows: res.rows as Record<string, unknown>[] };
            };
            await runOnce(pgSQL); // warmup
            const times: number[] = [];
            let rowCount = 0;
            for (let i = 0; i < PERF_MEASURED_ITERATIONS; i++) {
                const r = await runOnce(pgSQL);
                times.push(r.ms);
                rowCount = r.rows.length;
            }
            const explainRes = await runOnce(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${pgSQL}`);
            const jsonArr = explainRes.rows[0]?.['QUERY PLAN'] as Array<{ Plan: Record<string, unknown> }>;
            const rootPlan = jsonArr?.[0]?.Plan ?? {};
            const totalBuffers = sumPGPlanBuffers(rootPlan);
            const nodes: Array<{ NodeType: string; RelationName?: string }> = [];
            collectPGPlanNodes(rootPlan, nodes);
            const summary = nodes
                .filter(n => n.RelationName)
                .map(n => `${n.NodeType}(${n.RelationName})`)
                .join(', ');
            return {
                RowCount: rowCount,
                MedianMs: computeMedian(times),
                TotalIOBlocks: totalBuffers,
                PlanSummary: summary,
            };
        } finally {
            client.release();
        }
    }

    const parts = BuildSQLServerSessionStampPrefix(stamp);
    const runSSOnce = async (captureIO: boolean): Promise<{ ms: number; rowCount: number; logicalReads: number; ioLines: string[] }> => {
        const req = f.SvcSQLPool!.request();
        for (const p of parts.Parameters) {
            req.input(p.Name, sql.NVarChar(4000), p.Value);
        }
        bindSS?.(req);
        let logicalReads = 0;
        const ioLines: string[] = [];
        if (captureIO) {
            req.on('info', (info: { message?: string }) => {
                const msg = info?.message ?? '';
                const m = /Table '([^']+)'.*?logical reads (\d+)/i.exec(msg);
                if (m) {
                    logicalReads += Number(m[2]);
                    ioLines.push(`${m[1]}:${m[2]}`);
                }
            });
        }
        const ioPrefix = captureIO ? 'SET STATISTICS IO ON;\n' : '';
        const ioSuffix = captureIO ? '\nSET STATISTICS IO OFF;' : '';
        const body = `${parts.PrefixSQL}\n${ioPrefix}${ssSQL}${ioSuffix}`;
        const fullSQL = isWrite ? `BEGIN TRAN;\n${body}\nROLLBACK TRAN;` : body;
        const t0 = performance.now();
        const res = await req.query(fullSQL);
        return { ms: performance.now() - t0, rowCount: res.recordset?.length ?? 0, logicalReads, ioLines };
    };

    await runSSOnce(false); // warmup
    const times: number[] = [];
    let rowCount = 0;
    for (let i = 0; i < PERF_MEASURED_ITERATIONS; i++) {
        const r = await runSSOnce(false);
        times.push(r.ms);
        rowCount = r.rowCount;
    }
    const ioRun = await runSSOnce(true);
    return {
        RowCount: rowCount,
        MedianMs: computeMedian(times),
        TotalIOBlocks: ioRun.logicalReads,
        PlanSummary: ioRun.ioLines.join(', '),
    };
}

/** RP1: Open one conversation (`vwConversationDetails` by `ConversationID`) under live DB RLS. */
export async function CheckRP1OpenConversationPlanAndIO(ctx: IntegrationCheckContext): Promise<void> {
    await withPerfFixture(ctx, async (f) => {
        const m = await measureStampedOp(
            f,
            f.TargetUserID,
            `SELECT "ID", "Sequence", "Message" FROM "${f.CoreSchema}"."vwConversationDetails" WHERE "ConversationID" = $1::uuid ORDER BY "Sequence" ASC`,
            [f.TargetConvID],
            `SELECT [ID], [Sequence], [Message] FROM [${f.CoreSchema}].[vwConversationDetails] WHERE [ConversationID] = @cid ORDER BY [Sequence] ASC`,
            r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
            false
        );
        AssertEqual(m.RowCount, PERF_SEED_DETAILS_PER_CONV, 'RP1: expected 5 details for target conversation');
        const ioLimit = f.IsPG ? MAX_OPEN_CONV_PG_BUFFERS : MAX_OPEN_CONV_SQLSERVER_LOGICAL_READS;
        Assert(
            m.TotalIOBlocks <= ioLimit,
            `RP1: openConversation I/O regression (${m.TotalIOBlocks} > ${ioLimit}; plan/IO=${m.PlanSummary})`
        );
        if (f.IsPG) {
            Assert(
                !m.PlanSummary.includes('Seq Scan(ConversationDetail)'),
                `RP1: PG openConversation fell back to Seq Scan on ConversationDetail (${m.PlanSummary})`
            );
        }
        Assert(
            m.MedianMs <= MAX_MEDIAN_WALL_MS,
            `RP1: openConversation median latency regression (${m.MedianMs.toFixed(2)}ms > ${MAX_MEDIAN_WALL_MS}ms)`
        );
    });
}

/** RP2: Insert one `ConversationDetail` (Create + block predicate + sequence trigger) under live DB RLS. */
export async function CheckRP2InsertConversationDetailPlanAndIO(ctx: IntegrationCheckContext): Promise<void> {
    await withPerfFixture(ctx, async (f) => {
        const m = await measureStampedOp(
            f,
            f.TargetUserID,
            `INSERT INTO "${f.CoreSchema}"."ConversationDetail" ("ID", "ConversationID", "UserID", "Role", "Message", "HiddenToUser", "IsPinned", "OriginalMessageChanged") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'User', 'IT219 perf insert', FALSE, FALSE, FALSE)`,
            [f.TargetConvID, f.TargetUserID],
            `INSERT INTO [${f.CoreSchema}].[ConversationDetail] ([ID], [ConversationID], [UserID], [Role], [Message], [HiddenToUser], [IsPinned], [OriginalMessageChanged]) VALUES (NEWID(), @cid, @uid, N'User', N'IT219 perf insert', 0, 0, 0)`,
            r => {
                r.input('cid', sql.UniqueIdentifier, f.TargetConvID);
                r.input('uid', sql.UniqueIdentifier, f.TargetUserID);
            },
            true
        );
        const ioLimit = f.IsPG ? MAX_INSERT_DETAIL_PG_BUFFERS : MAX_INSERT_DETAIL_SQLSERVER_LOGICAL_READS;
        Assert(
            m.TotalIOBlocks <= ioLimit,
            `RP2: insertDetail I/O regression (${m.TotalIOBlocks} > ${ioLimit}; plan/IO=${m.PlanSummary})`
        );
        Assert(
            m.MedianMs <= MAX_MEDIAN_WALL_MS,
            `RP2: insertDetail median latency regression (${m.MedianMs.toFixed(2)}ms > ${MAX_MEDIAN_WALL_MS}ms)`
        );
    });
}

/** RP3: List first page of owner's conversations (`WHERE UserID = @uid ORDER BY __mj_CreatedAt DESC`). */
export async function CheckRP3ListOwnConversationsPlanAndIO(ctx: IntegrationCheckContext): Promise<void> {
    await withPerfFixture(ctx, async (f) => {
        const m = await measureStampedOp(
            f,
            f.TargetUserID,
            `SELECT "ID", "Name", "__mj_CreatedAt" FROM "${f.CoreSchema}"."vwConversations" WHERE "UserID" = $1::uuid ORDER BY "__mj_CreatedAt" DESC LIMIT ${LIST_PAGE_LIMIT}`,
            [f.TargetUserID],
            `SELECT TOP (${LIST_PAGE_LIMIT}) [ID], [Name], [__mj_CreatedAt] FROM [${f.CoreSchema}].[vwConversations] WHERE [UserID] = @uid ORDER BY [__mj_CreatedAt] DESC`,
            r => r.input('uid', sql.UniqueIdentifier, f.TargetUserID),
            false
        );
        AssertEqual(m.RowCount, LIST_PAGE_LIMIT, `RP3: expected ${LIST_PAGE_LIMIT} conversations on first page`);
        const ioLimit = f.IsPG ? MAX_LIST_OWN_PG_BUFFERS : MAX_LIST_OWN_SQLSERVER_LOGICAL_READS;
        Assert(
            m.TotalIOBlocks <= ioLimit,
            `RP3: listOwnFirstPage I/O regression (${m.TotalIOBlocks} > ${ioLimit}; plan/IO=${m.PlanSummary})`
        );
        Assert(
            m.MedianMs <= MAX_MEDIAN_WALL_MS,
            `RP3: listOwnFirstPage median latency regression (${m.MedianMs.toFixed(2)}ms > ${MAX_MEDIAN_WALL_MS}ms)`
        );
    });
}

/** RP4: Negative cross-user read returns 0 rows with bounded I/O + `insertPromptRun` write gate. */
export async function CheckRP4CrossUserNegativeAndPromptRunIO(ctx: IntegrationCheckContext): Promise<void> {
    await withPerfFixture(ctx, async (f) => {
        const cross = await measureStampedOp(
            f,
            f.OtherUserID,
            `SELECT "ID", "Sequence", "Message" FROM "${f.CoreSchema}"."vwConversationDetails" WHERE "ConversationID" = $1::uuid ORDER BY "Sequence" ASC`,
            [f.TargetConvID],
            `SELECT [ID], [Sequence], [Message] FROM [${f.CoreSchema}].[vwConversationDetails] WHERE [ConversationID] = @cid ORDER BY [Sequence] ASC`,
            r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
            false
        );
        AssertEqual(cross.RowCount, 0, 'RP4: non-owner MUST see 0 details for another user conversation');
        const crossLimit = f.IsPG ? MAX_CROSS_USER_PG_BUFFERS : MAX_CROSS_USER_SQLSERVER_LOGICAL_READS;
        Assert(
            cross.TotalIOBlocks <= crossLimit,
            `RP4: cross-user negative read I/O regression (${cross.TotalIOBlocks} > ${crossLimit}; plan/IO=${cross.PlanSummary})`
        );
        Assert(
            cross.MedianMs <= MAX_MEDIAN_WALL_MS,
            `RP4: cross-user negative read latency regression (${cross.MedianMs.toFixed(2)}ms > ${MAX_MEDIAN_WALL_MS}ms)`
        );

        const insPr = await measureStampedOp(
            f,
            f.TargetUserID,
            `INSERT INTO "${f.CoreSchema}"."AIPromptRun" ("ID", "PromptID", "ModelID", "VendorID", "UserID", "RunAt", "Success", "RunName") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::uuid, NOW(), TRUE, 'IT219 perf pr')`,
            [f.PromptID, f.ModelID, f.VendorID, f.TargetUserID],
            `INSERT INTO [${f.CoreSchema}].[AIPromptRun] ([ID], [PromptID], [ModelID], [VendorID], [UserID], [RunAt], [Success], [RunName]) VALUES (NEWID(), @pid, @mid, @vid, @uid, GETUTCDATE(), 1, N'IT219 perf pr')`,
            r => {
                r.input('pid', sql.UniqueIdentifier, f.PromptID);
                r.input('mid', sql.UniqueIdentifier, f.ModelID);
                r.input('vid', sql.UniqueIdentifier, f.VendorID);
                r.input('uid', sql.UniqueIdentifier, f.TargetUserID);
            },
            true
        );
        const prLimit = f.IsPG ? MAX_INSERT_PROMPT_RUN_PG_BUFFERS : MAX_INSERT_PROMPT_RUN_SQLSERVER_LOGICAL_READS;
        Assert(
            insPr.TotalIOBlocks <= prLimit,
            `RP4: insertPromptRun I/O regression (${insPr.TotalIOBlocks} > ${prLimit}; plan/IO=${insPr.PlanSummary})`
        );
        Assert(
            insPr.MedianMs <= MAX_MEDIAN_WALL_MS,
            `RP4: insertPromptRun latency regression (${insPr.MedianMs.toFixed(2)}ms > ${MAX_MEDIAN_WALL_MS}ms)`
        );
    });
}

export const RLSPerformanceChecks: readonly NamedCheck[] = [
    {
        Id: 'rls-performance.RP1',
        Name: 'RP1: (deterministic) Open conversation child read plan & I/O regression gate',
        Fn: CheckRP1OpenConversationPlanAndIO,
        RequiresMutation: true,
    },
    {
        Id: 'rls-performance.RP2',
        Name: 'RP2: (deterministic) Insert ConversationDetail trigger + RLS block predicate I/O regression gate',
        Fn: CheckRP2InsertConversationDetailPlanAndIO,
        RequiresMutation: true,
    },
    {
        Id: 'rls-performance.RP3',
        Name: 'RP3: (deterministic) List own conversations first page plan & I/O regression gate',
        Fn: CheckRP3ListOwnConversationsPlanAndIO,
        RequiresMutation: true,
    },
    {
        Id: 'rls-performance.RP4',
        Name: 'RP4: (deterministic) Negative cross-user read & AIPromptRun insert I/O regression gate',
        Fn: CheckRP4CrossUserNegativeAndPromptRunIO,
        RequiresMutation: true,
    },
];

for (const check of RLSPerformanceChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

IntegrationCheckRegistry.Instance.RegisterLifecycle('rls-performance', {
    Setup: async (ctx: IntegrationCheckContext) => {
        activeFixtureRefCount++;
        if (!activeFixture) {
            activeFixture = await createPerfFixture(ctx);
        }
    },
    Teardown: async () => {
        activeFixtureRefCount = Math.max(0, activeFixtureRefCount - 1);
        if (activeFixtureRefCount === 0 && activeFixture) {
            const toDispose = activeFixture;
            activeFixture = null;
            await toDispose.Dispose();
        }
    },
});
