/**
 * rls-performance.checks.ts — Permanent frozen live dual-database (SQL Server & PostgreSQL)
 * RLS performance regression gate (`IT219`, bundle `'rls-performance'`, checks `RP1`–`RP6`).
 *
 * Locks in database-level RLS performance optimizations (Wave 3 W4 + 4-Pillar RLS perf
 * architecture) so no future PR can regress hot-path conversation/prompt-run latency,
 * reintroduce full-table scans on AIAgentRunStep/Conversation/ConversationDetail, bloat
 * compiled `fn_rls_*` predicates, or drift materialized `UserEffectivePrincipal` rows.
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
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import {
    BuildFoldedPostgreSQLBeginAndStampSQL,
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
} from '@memberjunction/postgresql-dataprovider';
import {
    BuildSQLServerSessionStampPrefix,
    SQLServerDataProvider,
} from '@memberjunction/sqlserver-dataprovider';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    RunTeardownStepsOrThrow,
    SetupProductionSensitiveRLSForTest,
    type ProductionRLSReconcileSession,
} from './rls-test-reconcile-helper.js';
import { AssertFixtureLoginCapability } from './rls-fixture-login.js';

const UI_ROLE_ID = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';
const SYSTEM_ROLE_ID = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1';

/** Synthetic multi-tenant dataset scale chosen to seed in <2s on CI while exposing O(N) scan regressions. */
const PERF_SEED_USERS = 20;
const PERF_SEED_CONVS_PER_USER = 50; // 1,000 conversations
const PERF_SEED_TOTAL_CONVS = PERF_SEED_USERS * PERF_SEED_CONVS_PER_USER;
const PERF_SEED_DETAILS_PER_CONV = 5; // 5,000 conversation details
const PERF_SEED_PROMPT_RUNS = 1000;
const PERF_SEED_AGENT_RUNS = 100; // Seeded AIAgentRun rows to exercise TargetLogID seek on AIAgentRunStep
const PERF_SEED_AGENT_RUN_STEPS = 200; // Seeded Prompt steps with TargetLogID -> AIPromptRun.ID
const PERF_MEASURED_ITERATIONS = 5;

/**
 * F6: Deterministic index-seek I/O & buffer ceilings derived directly from measured indexed runs
 * against the 1,000-conversation / 5,000-detail / 1,000-prompt-run seeded fixture on both SQL Server
 * and PostgreSQL, with an explicit 2x headroom multiplier (rounded up to the nearest 5 blocks) to
 * tolerate minor catalog/stats jitter; full-table scan regressions are additionally caught directly
 * by the execution-plan scan-operator gate (`assertNoFullTableScan`).
 *
 * Measured indexed baselines (2026-12-06, active filtered index IDX_RLS_Conversation_UserID_CreatedAt_Active):
 *   - RP1 openConversation : SS =  22 logical reads  → ceiling =  45 | PG = 100 shared buffers → ceiling = 200
 *   - RP2 insertDetail     : SS =  60 logical reads  → ceiling = 120 | PG =  74 shared buffers → ceiling = 150
 *   - RP3 listOwnFirstPage : SS = 107 logical reads  → ceiling = 215 | PG = 207 shared buffers → ceiling = 415
 *   - RP4 crossUserNegative: SS =  43 logical reads  → ceiling =  90 | PG =  53 shared buffers → ceiling = 110
 *   - RP4 insertPromptRun  : SS =  51 logical reads  → ceiling = 105 | PG =  35 shared buffers → ceiling =  75
 */
const IO_HEADROOM_MULTIPLIER = 2; // 2x headroom over measured indexed baseline
const IO_CEILING_ROUND_STEP = 5; // round ceilings up to nearest 5-block increment
const ceilingFromMeasured = (measuredBaseline: number): number =>
    Math.ceil((measuredBaseline * IO_HEADROOM_MULTIPLIER) / IO_CEILING_ROUND_STEP) * IO_CEILING_ROUND_STEP;

const MEASURED_OPEN_CONV_SQLSERVER_READS = 22; // Measured indexed run on 5,000 details (RP1)
const MEASURED_OPEN_CONV_PG_BUFFERS = 100; // Measured indexed run on 5,000 details (RP1)
const MEASURED_INSERT_DETAIL_SQLSERVER_READS = 60; // Measured indexed INSERT + FORCESEEK trigger (RP2)
const MEASURED_INSERT_DETAIL_PG_BUFFERS = 74; // Measured indexed INSERT + trigger + RLS CHECK (RP2)
const MEASURED_LIST_OWN_SQLSERVER_READS = 107; // Measured Index Seek via IDX_RLS_Conversation_UserID_CreatedAt_Active (RP3)
const MEASURED_LIST_OWN_PG_BUFFERS = 207; // Measured Index Scan on 1,000 conversations (RP3)
const MEASURED_CROSS_USER_SQLSERVER_READS = 43; // Measured cross-user 0-row PK seek (RP4)
const MEASURED_CROSS_USER_PG_BUFFERS = 53; // Measured cross-user 0-row PK index scan (RP4)
const MEASURED_INSERT_PROMPT_RUN_SQLSERVER_READS = 51; // Measured standalone AIPromptRun insert + RLS CHECK (RP4)
const MEASURED_INSERT_PROMPT_RUN_PG_BUFFERS = 35; // Measured standalone AIPromptRun insert + RLS CHECK (RP4)

const MAX_OPEN_CONV_SQLSERVER_LOGICAL_READS = ceilingFromMeasured(MEASURED_OPEN_CONV_SQLSERVER_READS);
const MAX_OPEN_CONV_PG_BUFFERS = ceilingFromMeasured(MEASURED_OPEN_CONV_PG_BUFFERS);
const MAX_INSERT_DETAIL_SQLSERVER_LOGICAL_READS = ceilingFromMeasured(MEASURED_INSERT_DETAIL_SQLSERVER_READS);
const MAX_INSERT_DETAIL_PG_BUFFERS = ceilingFromMeasured(MEASURED_INSERT_DETAIL_PG_BUFFERS);
const MAX_LIST_OWN_SQLSERVER_LOGICAL_READS = ceilingFromMeasured(MEASURED_LIST_OWN_SQLSERVER_READS);
const MAX_LIST_OWN_PG_BUFFERS = ceilingFromMeasured(MEASURED_LIST_OWN_PG_BUFFERS);
const MAX_CROSS_USER_SQLSERVER_LOGICAL_READS = ceilingFromMeasured(MEASURED_CROSS_USER_SQLSERVER_READS);
const MAX_CROSS_USER_PG_BUFFERS = ceilingFromMeasured(MEASURED_CROSS_USER_PG_BUFFERS);
const MAX_INSERT_PROMPT_RUN_SQLSERVER_LOGICAL_READS = ceilingFromMeasured(MEASURED_INSERT_PROMPT_RUN_SQLSERVER_READS);
const MAX_INSERT_PROMPT_RUN_PG_BUFFERS = ceilingFromMeasured(MEASURED_INSERT_PROMPT_RUN_PG_BUFFERS);

/** Pillar 4 hot-path SP & compiled-predicate regression ceilings (RP5 & RP6). */
const MAX_SP_UPDATE_CONV_IO_BLOCKS = 500; // Bounded I/O ceiling for spUpdateConversation / Conversation UPDATE under live RLS
const MAX_SP_CREATE_DETAIL_IO_BLOCKS = 500; // Bounded I/O ceiling for spCreateConversationDetail + sequence trigger under live RLS
const MAX_SP_CREATE_PROMPT_RUN_SEEDED_IO_BLOCKS = 150; // Bounded I/O ceiling for spCreateAIPromptRun with seeded AIAgentRunStep rows (TargetLogID seek)
const MAX_ANY_RLS_PREDICATE_CHARS = 60000; // Hard ceiling catching any return of 75-249 KB polymorphic fn_rls_* bloat
const MAX_CORE_HOT_RLS_PREDICATE_CHARS = 35000; // Tighter ceiling for Conversation/ConversationDetail/Artifact/ArtifactVersion predicates (was 76-83 KB)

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

/**
 * Extracts physical scan/seek operators and their target tables from SQL Server `STATISTICS XML`
 * ShowPlan XML documents (including nested trigger plans).
 */
function extractSQLServerScanOpsFromXml(xmlDocs: readonly string[]): Array<{ PhysicalOp: string; TableName: string }> {
    const ops: Array<{ PhysicalOp: string; TableName: string }> = [];
    const relOpRegex = /<RelOp\b[^>]*\bPhysicalOp="([^"]+)"[^>]*>[\s\S]*?(?=<RelOp\b|<\/RelOp>)/g;
    for (const doc of xmlDocs) {
        let m: RegExpExecArray | null;
        while ((m = relOpRegex.exec(doc)) !== null) {
            const physicalOp = m[1];
            if (!/(?:Scan|Seek)/i.test(physicalOp)) continue;
            const tableMatch = /\bTable="\[([^\]]+)\]"/.exec(m[0]);
            if (tableMatch) {
                ops.push({ PhysicalOp: physicalOp, TableName: tableMatch[1] });
            }
        }
    }
    return ops;
}

function assertNoFullTableScan(
    checkId: string,
    isPG: boolean,
    planSummary: string,
    planScanOps: ReadonlyArray<{ PhysicalOp: string; TableName: string }>,
    protectedTables: readonly string[]
): void {
    const lowerTargets = new Set(protectedTables.map(t => t.toLowerCase()));
    for (const op of planScanOps) {
        if (!lowerTargets.has(op.TableName.toLowerCase())) continue;
        const isFullScan = isPG
            ? op.PhysicalOp === 'Seq Scan'
            : /^(?:Table Scan|Clustered Index Scan)$/i.test(op.PhysicalOp);
        Assert(
            !isFullScan,
            `${checkId}: full-table scan regression detected (${op.PhysicalOp} on ${op.TableName}; plan=${planSummary})`
        );
    }
}

async function createPerfFixture(ctx: IntegrationCheckContext): Promise<PerfFixture> {
    const adminProvider = ctx.Provider as GenericDatabaseProvider;
    if (isSQLServer(adminProvider)) {
        await AssertFixtureLoginCapability(adminProvider.ConfigData.ConnectionPool, 'IT219');
    }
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
    const runPrefix = `${prefixHex.slice(0, 3)}6`;
    const stepPrefix = `${prefixHex.slice(0, 3)}7`;

    let reconcileSession: ProductionRLSReconcileSession | null = null;

    let svcSQLPool: sql.ConnectionPool | undefined;
    let svcPGProvider: PostgreSQLDataProvider | undefined;
    let promptId = '';
    let modelId = '';
    let vendorId = '';
    let agentId = '';

    try {
        if (isPG) {
            const pool = adminProvider.DatabaseConnection;
            const envId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."Environment" LIMIT 1`)).rows[0].ID;
            promptId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIPrompt" LIMIT 1`)).rows[0].ID;
            modelId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIModel" LIMIT 1`)).rows[0].ID;
            vendorId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIVendor" LIMIT 1`)).rows[0].ID;
            agentId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIAgent" LIMIT 1`)).rows[0].ID;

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
                `INSERT INTO "${coreSchema}"."AIAgentRun" ("ID", "AgentID", "UserID", "Status", "StartedAt", "RunName")
                 SELECT ('${runPrefix}0000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
                        $2::uuid,
                        ('${userPrefix}0000-0000-4000-8000-' || lpad(to_hex(((g - 1) % $3) + 1), 12, '0'))::uuid,
                        'Completed', NOW(), $1
                 FROM generate_series(1, $4) g`,
                [benchTag, agentId, PERF_SEED_USERS, PERF_SEED_AGENT_RUNS]
            );
            await pool.query(
                `INSERT INTO "${coreSchema}"."AIAgentRunStep" ("ID", "AgentRunID", "StepNumber", "StepType", "StepName", "Status", "StartedAt", "TargetLogID")
                 SELECT ('${stepPrefix}0000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
                        ('${runPrefix}0000-0000-4000-8000-' || lpad(to_hex(((g - 1) % $2) + 1), 12, '0'))::uuid,
                        g, 'Prompt', $1, 'Completed', NOW(),
                        ('${prPrefix}0000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid
                 FROM generate_series(1, $3) g`,
                [benchTag, PERF_SEED_AGENT_RUNS, PERF_SEED_AGENT_RUN_STEPS]
            );
            await pool.query(
                `ANALYZE "${coreSchema}"."Conversation", "${coreSchema}"."ConversationDetail", "${coreSchema}"."AIPromptRun", "${coreSchema}"."AIAgentRun", "${coreSchema}"."AIAgentRunStep", "${coreSchema}"."UserRole", "${coreSchema}"."ResourcePermission", "${coreSchema}"."RecordAccessGrant", "${coreSchema}"."UserEffectivePrincipal"`
            );

            reconcileSession = await SetupProductionSensitiveRLSForTest(adminProvider, sysUser, { SuiteTag: 'IT219' });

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
            agentId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[AIAgent]`)).recordset[0].ID as string;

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

                WITH nums AS (
                    SELECT TOP (${PERF_SEED_AGENT_RUNS}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
                    FROM sys.all_objects a CROSS JOIN sys.all_objects b
                )
                INSERT INTO [${coreSchema}].[AIAgentRun] ([ID], [AgentID], [UserID], [Status], [StartedAt], [RunName])
                SELECT CAST('${runPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(n AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       '${agentId}',
                       CAST('${userPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(((n - 1) % ${PERF_SEED_USERS}) + 1 AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       N'Completed', GETUTCDATE(), N'${benchTag}'
                FROM nums;

                WITH nums AS (
                    SELECT TOP (${PERF_SEED_AGENT_RUN_STEPS}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
                    FROM sys.all_objects a CROSS JOIN sys.all_objects b
                )
                INSERT INTO [${coreSchema}].[AIAgentRunStep] ([ID], [AgentRunID], [StepNumber], [StepType], [StepName], [Status], [StartedAt], [TargetLogID])
                SELECT CAST('${stepPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(n AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       CAST('${runPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(((n - 1) % ${PERF_SEED_AGENT_RUNS}) + 1 AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
                       n, N'Prompt', N'${benchTag}', N'Completed', GETUTCDATE(),
                       CAST('${prPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(n AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER)
                FROM nums;

                UPDATE STATISTICS [${coreSchema}].[Conversation];
                UPDATE STATISTICS [${coreSchema}].[ConversationDetail];
                UPDATE STATISTICS [${coreSchema}].[AIPromptRun];
                UPDATE STATISTICS [${coreSchema}].[AIAgentRun];
                UPDATE STATISTICS [${coreSchema}].[AIAgentRunStep];
                UPDATE STATISTICS [${coreSchema}].[UserRole];
                UPDATE STATISTICS [${coreSchema}].[ResourcePermission];
                UPDATE STATISTICS [${coreSchema}].[RecordAccessGrant];
                UPDATE STATISTICS [${coreSchema}].[UserEffectivePrincipal];
                EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
                EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
                EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = NULL;
            `);

            reconcileSession = await SetupProductionSensitiveRLSForTest(adminProvider, sysUser, { SuiteTag: 'IT219' });

            await adminPool.request().query(`CREATE LOGIN [${svcName}] WITH PASSWORD = N'${password.replace(/'/g, "''")}', CHECK_POLICY = OFF`);
            await adminPool.request().query(`CREATE USER [${svcName}] FOR LOGIN [${svcName}]`);
            await adminPool.request().query(`GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[${coreSchema}] TO [${svcName}]`);
            await adminPool.request().query(`GRANT SHOWPLAN TO [${svcName}]`);
            await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mj_rls_trigger_exec') GRANT SHOWPLAN TO [mj_rls_trigger_exec]`);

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
        if (reconcileSession) {
            await reconcileSession.Restore().catch(() => undefined);
        }
        throw err;
    }

    const dispose = async (): Promise<void> => {
        const steps: Array<{ readonly Label: string; readonly Run: () => Promise<void> }> = [];
        if (svcSQLPool) {
            const p = svcSQLPool;
            steps.push({ Label: 'close svcSQLPool', Run: async () => { await p.close(); } });
        }
        if (svcPGProvider) {
            const p = svcPGProvider;
            steps.push({ Label: 'dispose svcPGProvider', Run: async () => { await p.Dispose(); } });
        }
        if (reconcileSession) {
            const session = reconcileSession;
            steps.push({ Label: 'restore RLS policies', Run: async () => { await session.Restore(); } });
        }
        if (isPG) {
            const pool = adminProvider.DatabaseConnection;
            steps.push({
                Label: 'delete PG bench seed rows',
                Run: async () => {
                    await pool.query(`DELETE FROM "${coreSchema}"."AIAgentRunStep" WHERE "StepName" = $1`, [benchTag]);
                    await pool.query(`DELETE FROM "${coreSchema}"."AIAgentRun" WHERE "RunName" = $1`, [benchTag]);
                    await pool.query(`DELETE FROM "${coreSchema}"."AIPromptRun" WHERE "RunName" = $1`, [benchTag]);
                    await pool.query(`DELETE FROM "${coreSchema}"."ConversationDetail" WHERE "Message" = $1`, [benchTag]);
                    await pool.query(`DELETE FROM "${coreSchema}"."Conversation" WHERE "Description" = $1`, [benchTag]);
                    await pool.query(`DELETE FROM "${coreSchema}"."UserRole" WHERE "UserID" IN (SELECT "ID" FROM "${coreSchema}"."User" WHERE "LastName" = $1)`, [benchTag]);
                    await pool.query(`DELETE FROM "${coreSchema}"."User" WHERE "LastName" = $1`, [benchTag]);
                },
            });
            steps.push({
                Label: 'drop PG service role',
                Run: async () => {
                    await pool.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${coreSchema}" FROM "${svcName}"`);
                    await pool.query(`REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA "${coreSchema}" FROM "${svcName}"`);
                    await pool.query(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA "${coreSchema}" FROM "${svcName}"`);
                    await pool.query(`REVOKE USAGE ON SCHEMA "${coreSchema}" FROM "${svcName}"`);
                    await pool.query(`DROP ROLE IF EXISTS "${svcName}"`);
                },
            });
        } else if (isSQLServer(adminProvider)) {
            const adminPool = adminProvider.ConfigData.ConnectionPool;
            steps.push({
                Label: 'delete SQL Server bench seed rows',
                Run: async () => {
                    await adminPool.request().query(`
                        EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = N'${sysUser.ID}';
                        EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = N'${SYSTEM_ROLE_ID.toLowerCase()}';
                        EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = N'1';
                        DELETE FROM [${coreSchema}].[AIAgentRunStep] WHERE [StepName] = N'${benchTag}';
                        DELETE FROM [${coreSchema}].[AIAgentRun] WHERE [RunName] = N'${benchTag}';
                        DELETE FROM [${coreSchema}].[AIPromptRun] WHERE [RunName] = N'${benchTag}';
                        DELETE FROM [${coreSchema}].[ConversationDetail] WHERE [Message] = N'${benchTag}';
                        DELETE FROM [${coreSchema}].[Conversation] WHERE [Description] = N'${benchTag}';
                        DELETE FROM [${coreSchema}].[UserRole] WHERE [UserID] IN (SELECT [ID] FROM [${coreSchema}].[User] WHERE [LastName] = N'${benchTag}');
                        DELETE FROM [${coreSchema}].[User] WHERE [LastName] = N'${benchTag}';
                        EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
                        EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
                        EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = NULL;
                    `);
                },
            });
            steps.push({
                Label: 'drop SQL Server service user/login',
                Run: async () => {
                    await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mj_rls_trigger_exec') REVOKE SHOWPLAN FROM [mj_rls_trigger_exec]`);
                    await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'${svcName}') DROP USER [${svcName}]`);
                    await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'${svcName}') DROP LOGIN [${svcName}]`);
                },
            });
        }
        await RunTeardownStepsOrThrow('IT219', steps);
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
    readonly PlanScanOps: ReadonlyArray<{ readonly PhysicalOp: string; readonly TableName: string }>;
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
            const scanOps = nodes
                .filter(n => Boolean(n.RelationName))
                .map(n => ({ PhysicalOp: n.NodeType, TableName: n.RelationName! }));
            const summary = scanOps.map(n => `${n.PhysicalOp}(${n.TableName})`).join(', ');
            return {
                RowCount: rowCount,
                MedianMs: computeMedian(times),
                TotalIOBlocks: totalBuffers,
                PlanSummary: summary,
                PlanScanOps: scanOps,
            };
        } finally {
            client.release();
        }
    }

    const parts = BuildSQLServerSessionStampPrefix(stamp);
    const runSSOnce = async (
        captureIOAndPlan: boolean
    ): Promise<{
        ms: number;
        rowCount: number;
        logicalReads: number;
        ioLines: string[];
        scanOps: Array<{ PhysicalOp: string; TableName: string }>;
    }> => {
        const req = f.SvcSQLPool!.request();
        for (const p of parts.Parameters) {
            req.input(p.Name, sql.NVarChar(4000), p.Value);
        }
        bindSS?.(req);
        let logicalReads = 0;
        const ioLines: string[] = [];
        if (captureIOAndPlan) {
            req.on('info', (info: { message?: string }) => {
                const msg = info?.message ?? '';
                const m = /Table '([^']+)'.*?logical reads (\d+)/i.exec(msg);
                if (m) {
                    logicalReads += Number(m[2]);
                    ioLines.push(`${m[1]}:${m[2]}`);
                }
            });
        }
        const ioPrefix = captureIOAndPlan ? 'SET STATISTICS IO ON;\nSET STATISTICS XML ON;\n' : '';
        const ioSuffix = captureIOAndPlan ? '\nSET STATISTICS XML OFF;\nSET STATISTICS IO OFF;' : '';
        const body = `${parts.PrefixSQL}\n${ioPrefix}${ssSQL}${ioSuffix}`;
        const fullSQL = isWrite ? `BEGIN TRAN;\n${body}\nROLLBACK TRAN;` : body;
        const t0 = performance.now();
        const res = await req.query(fullSQL);
        const xmlDocs: string[] = [];
        if (captureIOAndPlan && Array.isArray(res.recordsets)) {
            for (const rs of res.recordsets as unknown as ReadonlyArray<ReadonlyArray<Record<string, unknown>>>) {
                for (const row of rs) {
                    for (const val of Object.values(row)) {
                        if (typeof val === 'string' && val.includes('<ShowPlanXML')) {
                            xmlDocs.push(val);
                        }
                    }
                }
            }
        }
        return {
            ms: performance.now() - t0,
            rowCount: res.recordset?.length ?? 0,
            logicalReads,
            ioLines,
            scanOps: extractSQLServerScanOpsFromXml(xmlDocs),
        };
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
    const opSummary = ioRun.scanOps.map(o => `${o.PhysicalOp}(${o.TableName})`).join(', ');
    return {
        RowCount: rowCount,
        MedianMs: computeMedian(times),
        TotalIOBlocks: ioRun.logicalReads,
        PlanSummary: `${ioRun.ioLines.join(', ')}${opSummary ? ` | ops=[${opSummary}]` : ''}`,
        PlanScanOps: ioRun.scanOps,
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
        assertNoFullTableScan('RP1', f.IsPG, m.PlanSummary, m.PlanScanOps, ['ConversationDetail', 'Conversation']);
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
        assertNoFullTableScan('RP2', f.IsPG, m.PlanSummary, m.PlanScanOps, ['ConversationDetail', 'Conversation']);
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
        assertNoFullTableScan('RP3', f.IsPG, m.PlanSummary, m.PlanScanOps, ['Conversation']);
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
        assertNoFullTableScan('RP4-cross', f.IsPG, cross.PlanSummary, cross.PlanScanOps, ['ConversationDetail', 'Conversation']);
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
        assertNoFullTableScan('RP4-insertPromptRun', f.IsPG, insPr.PlanSummary, insPr.PlanScanOps, ['AIPromptRun']);
        Assert(
            insPr.MedianMs <= MAX_MEDIAN_WALL_MS,
            `RP4: insertPromptRun latency regression (${insPr.MedianMs.toFixed(2)}ms > ${MAX_MEDIAN_WALL_MS}ms)`
        );
    });
}

/**
 * RP5: Hot-path CRUD SP / DML write regression gates (`spUpdateConversation`,
 * `spCreateConversationDetail`, and seeded `spCreateAIPromptRun` with `AIAgentRunStep` rows).
 */
export async function CheckRP5HotPathStoredProcWritesAndSeededPromptRun(ctx: IntegrationCheckContext): Promise<void> {
    await withPerfFixture(ctx, async (f) => {
        // 1. spUpdateConversation (SQL Server) / Conversation UPDATE (PG)
        const updConv = await measureStampedOp(
            f,
            f.TargetUserID,
            `UPDATE "${f.CoreSchema}"."Conversation" SET "Name" = 'IT219 Updated' WHERE "ID" = $1::uuid RETURNING "ID", "Name"`,
            [f.TargetConvID],
            `EXEC [${f.CoreSchema}].[spUpdateConversation] @ID = @cid, @Name = N'IT219 Updated'`,
            r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
            true
        );
        Assert(
            updConv.TotalIOBlocks <= MAX_SP_UPDATE_CONV_IO_BLOCKS,
            `RP5: spUpdateConversation I/O regression (${updConv.TotalIOBlocks} > ${MAX_SP_UPDATE_CONV_IO_BLOCKS}; plan/IO=${updConv.PlanSummary})`
        );
        assertNoFullTableScan('RP5-spUpdateConversation', f.IsPG, updConv.PlanSummary, updConv.PlanScanOps, ['Conversation']);
        Assert(
            updConv.MedianMs <= MAX_MEDIAN_WALL_MS,
            `RP5: spUpdateConversation latency regression (${updConv.MedianMs.toFixed(2)}ms > ${MAX_MEDIAN_WALL_MS}ms)`
        );

        // 2. spCreateConversationDetail (SQL Server, incl. trgConversationDetail_AssignSequence + @__mj_InsertedID) / PG INSERT RETURNING
        const createDetail = await measureStampedOp(
            f,
            f.TargetUserID,
            `INSERT INTO "${f.CoreSchema}"."ConversationDetail" ("ConversationID", "UserID", "Role", "Message", "HiddenToUser", "IsPinned", "OriginalMessageChanged") VALUES ($1::uuid, $2::uuid, 'User', 'IT219 RP5 detail', FALSE, FALSE, FALSE) RETURNING "ID", "Sequence"`,
            [f.TargetConvID, f.TargetUserID],
            `EXEC [${f.CoreSchema}].[spCreateConversationDetail] @ConversationID = @cid, @UserID = @uid, @Role = N'User', @Message = N'IT219 RP5 detail'`,
            r => {
                r.input('cid', sql.UniqueIdentifier, f.TargetConvID);
                r.input('uid', sql.UniqueIdentifier, f.TargetUserID);
            },
            true
        );
        Assert(
            createDetail.TotalIOBlocks <= MAX_SP_CREATE_DETAIL_IO_BLOCKS,
            `RP5: spCreateConversationDetail I/O regression (${createDetail.TotalIOBlocks} > ${MAX_SP_CREATE_DETAIL_IO_BLOCKS}; plan/IO=${createDetail.PlanSummary})`
        );
        assertNoFullTableScan('RP5-spCreateConversationDetail', f.IsPG, createDetail.PlanSummary, createDetail.PlanScanOps, ['ConversationDetail', 'Conversation']);
        Assert(
            createDetail.MedianMs <= MAX_MEDIAN_WALL_MS,
            `RP5: spCreateConversationDetail latency regression (${createDetail.MedianMs.toFixed(2)}ms > ${MAX_MEDIAN_WALL_MS}ms)`
        );

        // 3. spCreateAIPromptRun with seeded AIAgentRun + AIAgentRunStep rows (verifies TargetLogID index seek & @__mj_InsertedID scalar return)
        // Note: On PostgreSQL, standalone AIPromptRun rows without a linked AIAgentRunStep are hidden on SELECT/RETURNING
        // per D50, so measure raw INSERT (mirroring RP4) while SQL Server executes spCreateAIPromptRun directly.
        const createPr = await measureStampedOp(
            f,
            f.TargetUserID,
            `INSERT INTO "${f.CoreSchema}"."AIPromptRun" ("PromptID", "ModelID", "VendorID", "UserID", "RunAt", "Success", "RunName") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, NOW(), TRUE, 'IT219 RP5 pr')`,
            [f.PromptID, f.ModelID, f.VendorID, f.TargetUserID],
            `EXEC [${f.CoreSchema}].[spCreateAIPromptRun] @PromptID = @pid, @ModelID = @mid, @VendorID = @vid, @UserID = @uid, @Success = 1, @RunName = N'IT219 RP5 pr'`,
            r => {
                r.input('pid', sql.UniqueIdentifier, f.PromptID);
                r.input('mid', sql.UniqueIdentifier, f.ModelID);
                r.input('vid', sql.UniqueIdentifier, f.VendorID);
                r.input('uid', sql.UniqueIdentifier, f.TargetUserID);
            },
            true
        );
        Assert(
            createPr.TotalIOBlocks <= MAX_SP_CREATE_PROMPT_RUN_SEEDED_IO_BLOCKS,
            `RP5: spCreateAIPromptRun (seeded AIAgentRunStep) I/O regression (${createPr.TotalIOBlocks} > ${MAX_SP_CREATE_PROMPT_RUN_SEEDED_IO_BLOCKS}; plan/IO=${createPr.PlanSummary})`
        );
        assertNoFullTableScan('RP5-spCreateAIPromptRun', f.IsPG, createPr.PlanSummary, createPr.PlanScanOps, ['AIPromptRun', 'AIAgentRunStep']);
        Assert(
            createPr.MedianMs <= MAX_MEDIAN_WALL_MS,
            `RP5: spCreateAIPromptRun latency regression (${createPr.MedianMs.toFixed(2)}ms > ${MAX_MEDIAN_WALL_MS}ms)`
        );
    });
}

/**
 * RP6: Compiled `fn_rls_*` predicate size ceiling + zero MSTVF/vwUserEffectivePrincipals +
 * zero-drift parity check between materialized `UserEffectivePrincipal` and `vwUserEffectivePrincipals`.
 */
export async function CheckRP6PredicateSizeCeilingAndUEPParity(ctx: IntegrationCheckContext): Promise<void> {
    await withPerfFixture(ctx, async (f) => {
        if (isPostgreSQL(f.AdminProvider)) {
            const pool = f.AdminProvider.DatabaseConnection;
            const fnRows = (
                await pool.query<{ name: string; len: number; def: string }>(
                    `SELECT p.proname AS name, length(pg_get_functiondef(p.oid))::int AS len, pg_get_functiondef(p.oid) AS def
                     FROM pg_catalog.pg_proc p
                     JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                     WHERE n.nspname = $1 AND p.proname LIKE 'fn_rls_%'`,
                    [f.CoreSchema]
                )
            ).rows;
            Assert(fnRows.length > 0, 'RP6 (PG): expected compiled fn_rls_* helper functions under live sensitive RLS');
            for (const row of fnRows) {
                Assert(
                    row.len <= MAX_ANY_RLS_PREDICATE_CHARS,
                    `RP6 (PG): ${row.name} exceeded predicate ceiling (${row.len} > ${MAX_ANY_RLS_PREDICATE_CHARS} chars)`
                );
                if (/^fn_rls_(?:conversation|conversationdetail|artifact|artifactversion)_/i.test(row.name)) {
                    Assert(
                        row.len <= MAX_CORE_HOT_RLS_PREDICATE_CHARS,
                        `RP6 (PG): hot predicate ${row.name} exceeded ${MAX_CORE_HOT_RLS_PREDICATE_CHARS} chars (got ${row.len})`
                    );
                }
                Assert(
                    !row.def.includes('vwUserEffectivePrincipals'),
                    `RP6 (PG): ${row.name} must read materialized UserEffectivePrincipal, not vwUserEffectivePrincipals`
                );
            }

            const driftRows = (
                await pool.query<{ diff_count: number }>(
                    `WITH live_view AS (
                        SELECT DISTINCT "UserID", "PrincipalType", "PrincipalID", "MaxVisibilityTier", "ViaHierarchy"
                        FROM "${f.CoreSchema}"."vwUserEffectivePrincipals"
                     ),
                     mat_tbl AS (
                        SELECT "UserID", "PrincipalType", "PrincipalID", "MaxVisibilityTier", "ViaHierarchy"
                        FROM "${f.CoreSchema}"."UserEffectivePrincipal"
                        WHERE "ExpiresAt" IS NULL OR "ExpiresAt" > NOW()
                     )
                     SELECT (
                        (SELECT COUNT(*) FROM (SELECT * FROM live_view EXCEPT SELECT * FROM mat_tbl) a) +
                        (SELECT COUNT(*) FROM (SELECT * FROM mat_tbl EXCEPT SELECT * FROM live_view) b)
                     )::int AS diff_count`
                )
            ).rows;
            AssertEqual(driftRows[0].diff_count, 0, 'RP6 (PG): UserEffectivePrincipal drifted from vwUserEffectivePrincipals');
        } else if (isSQLServer(f.AdminProvider)) {
            const adminPool = f.AdminProvider.ConfigData.ConnectionPool;
            const fnRows = (
                await adminPool.request().query<{ name: string; len: number; def: string }>(`
                    SELECT o.name, LEN(m.definition) AS len, m.definition AS def
                    FROM sys.objects o
                    INNER JOIN sys.schemas s ON s.schema_id = o.schema_id
                    INNER JOIN sys.sql_modules m ON m.object_id = o.object_id
                    WHERE s.name = N'${f.CoreSchema}' AND o.name LIKE N'fn_rls_%'
                `)
            ).recordset;
            Assert(fnRows.length > 0, 'RP6 (SS): expected compiled fn_rls_* functions under live sensitive RLS');
            for (const row of fnRows) {
                Assert(
                    row.len <= MAX_ANY_RLS_PREDICATE_CHARS,
                    `RP6 (SS): ${row.name} exceeded predicate ceiling (${row.len} > ${MAX_ANY_RLS_PREDICATE_CHARS} chars)`
                );
                if (/^fn_rls_(?:Conversation|ConversationDetail|Artifact|ArtifactVersion)_/i.test(row.name)) {
                    Assert(
                        row.len <= MAX_CORE_HOT_RLS_PREDICATE_CHARS,
                        `RP6 (SS): hot predicate ${row.name} exceeded ${MAX_CORE_HOT_RLS_PREDICATE_CHARS} chars (got ${row.len})`
                    );
                }
                Assert(
                    !row.def.includes('fn_mj_rls_user_effective_principals') && !row.def.includes('vwUserEffectivePrincipals'),
                    `RP6 (SS): ${row.name} must read materialized UserEffectivePrincipal, not MSTVF or vwUserEffectivePrincipals`
                );
            }

            const driftRes = await adminPool.request().query<{ diff_count: number }>(`
                WITH live_view AS (
                    SELECT DISTINCT [UserID], [PrincipalType], [PrincipalID], [MaxVisibilityTier], [ViaHierarchy]
                    FROM [${f.CoreSchema}].[vwUserEffectivePrincipals]
                ),
                mat_tbl AS (
                    SELECT [UserID], [PrincipalType], [PrincipalID], [MaxVisibilityTier], [ViaHierarchy]
                    FROM [${f.CoreSchema}].[UserEffectivePrincipal]
                    WHERE [ExpiresAt] IS NULL OR [ExpiresAt] > GETUTCDATE()
                )
                SELECT
                    (SELECT COUNT(*) FROM (SELECT * FROM live_view EXCEPT SELECT * FROM mat_tbl) a) +
                    (SELECT COUNT(*) FROM (SELECT * FROM mat_tbl EXCEPT SELECT * FROM live_view) b) AS diff_count
            `);
            AssertEqual(driftRes.recordset[0].diff_count, 0, 'RP6 (SS): UserEffectivePrincipal drifted from vwUserEffectivePrincipals');
        }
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
    {
        Id: 'rls-performance.RP5',
        Name: 'RP5: (deterministic) Hot-path spUpdateConversation, spCreateConversationDetail, and seeded spCreateAIPromptRun I/O & plan gate',
        Fn: CheckRP5HotPathStoredProcWritesAndSeededPromptRun,
        RequiresMutation: true,
    },
    {
        Id: 'rls-performance.RP6',
        Name: 'RP6: (deterministic) Compiled fn_rls_* predicate size ceiling & materialized UserEffectivePrincipal parity gate',
        Fn: CheckRP6PredicateSizeCeilingAndUEPParity,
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
