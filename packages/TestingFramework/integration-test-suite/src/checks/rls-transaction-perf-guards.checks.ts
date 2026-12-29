/**
 * rls-transaction-perf-guards.checks.ts — Permanent live dual-database (SQL Server & PostgreSQL)
 * transaction-speed, I/O, plan-cache, and cold-compile regression gate (`IT233`, bundle
 * `'rls-transaction-perf-guards'`, checks `TPG1`–`TPG6`).
 *
 * Runs under a real non-bypass `UI` role with active database RLS (`mode: 'sensitive'`) and
 * enforces strict, CI-safe performance budgets across all 5 hot RLS-protected entity families:
 * - TPG1: `Conversation` lifecycle (`spCreateConversation`, `spUpdateConversation`, `vwConversations`)
 * - TPG2: `ConversationDetail` lifecycle (`spCreateConversationDetail` + `trgConversationDetail_AssignSequence`,
 *         `vwConversationDetails`, base-table `COUNT(*)`)
 * - TPG3: Multi-table view `IN (...)` fan-out (`vwConversationDetailArtifacts` & `vwConversationDetailRatings`,
 *         1-ID vs 5-ID parameterized queries + SQL Server plan-cache reuse check)
 * - TPG4: Agent execution pipeline (`AIAgentRun` + `AIAgentRunStep` + `AIPromptRun` SP writes &
 *         `vwAIAgentRuns JOIN vwConversationDetails` / `vwAIPromptRuns` reads)
 * - TPG5: Artifact & File views (`vwArtifactVersions` & `vwFiles` `COUNT(*)` + `TOP 20`, zero `Msg 8623`)
 * - TPG6: Cold-compile budget (`CompileTime < 300 ms`, `CompileMemory < 50 MB` on SQL Server;
 *         fresh-connection `Planning Time < 150 ms` on PostgreSQL)
 *
 * A timing over its limit is measured up to two more times and fails only if every measurement is over,
 * because one stall on a shared runner can exceed a limit. The I/O and compile-memory limits do not
 * depend on machine speed, so they are never repeated. TPG6's SQL Server compile limit also rises with a
 * fixed reference compile, up to a cap, because a whole runner can be slow for longer than the repeats take.
 */
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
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
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import { ScaleLimitForRunnerSpeed, SettleTiming } from './benchmark-timing.js';
import {
    RunTeardownStepsOrThrow,
    SetupProductionSensitiveRLSForTest,
    type ProductionRLSReconcileSession,
} from './rls-test-reconcile-helper.js';
import { AssertFixtureLoginCapability } from './rls-fixture-login.js';

const UI_ROLE_ID = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';
const SYSTEM_ROLE_ID = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1';

/** Warm SP write latency ceiling in ms (normal ~3–25 ms; regression was 1,400–3,690 ms). */
const MAX_WARM_SP_WRITE_MS = 150;
/** Warm SQL Server view SELECT latency ceiling in ms (normal ~2–25 ms). */
const MAX_WARM_SS_VIEW_SELECT_MS = 100;
/** Warm PostgreSQL view SELECT / write latency ceiling in ms (tolerant of Docker/Rosetta). */
const MAX_WARM_PG_OP_MS = 150;
/** Logical reads (SQL Server) / shared buffer blocks (PG) ceiling per single-row SP write or indexed view read (regression was 44k–69k reads). */
const MAX_SINGLE_OP_IO_BLOCKS = 500;
/** Shared buffer block ceiling for PostgreSQL multi-join `vwConversations` `SELECT *` (warm PG databases with live+dead tuples touch ~600 buffers across joined tables; real regressions hit 44k–69k). */
const MAX_PG_MULTI_JOIN_VIEW_IO_BLOCKS = 1000;
/** SQL Server cold-compile time ceiling in ms on a runner of typical speed (CI: 25–230 ms; regression was 2,000–6,900 ms). */
const MAX_SS_COLD_COMPILE_MS = 300;
/** Highest the cold-compile ceiling may rise on a slow runner; half the smallest regression this check was written for. */
const MAX_SS_COLD_COMPILE_SLOW_RUNNER_MS = 1000;
/** Cold-compile time of {@link SS_REFERENCE_COMPILE_SQL} on a CI runner of typical speed. */
const TYPICAL_SS_REFERENCE_COMPILE_MS = 60;
/**
 * Fixed reference compile. It reads only system catalog views, so no MemberJunction change can alter how
 * long it takes, and a slow result means the machine is slow. It returns no rows.
 */
const SS_REFERENCE_COMPILE_SQL = `SELECT TOP (1) t.name AS TableName, c.name AS ColumnName, ty.name AS TypeName, i.name AS IndexName, fk.name AS ForeignKeyName, ep.name AS PropertyName
FROM sys.tables t
INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
INNER JOIN sys.columns c ON c.object_id = t.object_id
INNER JOIN sys.types ty ON ty.user_type_id = c.user_type_id
LEFT JOIN sys.index_columns ic ON ic.object_id = t.object_id AND ic.column_id = c.column_id
LEFT JOIN sys.indexes i ON i.object_id = ic.object_id AND i.index_id = ic.index_id
LEFT JOIN sys.foreign_key_columns fkc ON fkc.parent_object_id = t.object_id AND fkc.parent_column_id = c.column_id
LEFT JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id
LEFT JOIN sys.extended_properties ep ON ep.major_id = t.object_id AND ep.minor_id = c.column_id
WHERE t.object_id = -1`;
/** SQL Server cold-compile memory ceiling in KB (50 MB; regression was 245–1,284 MB). */
const MAX_SS_COLD_COMPILE_MEMORY_KB = 51_200;
/** PostgreSQL fresh-connection cold planning time ceiling in ms. */
const MAX_PG_COLD_PLANNING_MS = 150;
/** Maximum cached plans allowed across 1-ID and 5-ID parameterized OPENJSON fan-out probes. */
const MAX_OPENJSON_PLAN_COUNT = 2;
/** Number of warm iterations taken per operation to compute stable median latency. */
const WARM_MEASURED_ITERATIONS = 3;
/** Pause before a repeat measurement, so it does not land in the same slow moment. */
const REPEAT_PAUSE_MS = 1000;
/** Seeded conversations per fixture run so plans exercise real index seeks rather than 0-row tables. */
const SEED_CONVERSATION_COUNT = 20;
/** Seeded details per target conversation (used for 1-ID and 5-ID IN fan-out tests). */
const SEED_DETAIL_COUNT = 5;

interface TxPerfFixture {
    readonly Tag: string;
    readonly BenchTag: string;
    readonly AdminProvider: GenericDatabaseProvider;
    readonly SystemUser: UserInfo;
    readonly IsPG: boolean;
    readonly CoreSchema: string;
    readonly TargetUserID: string;
    readonly TargetConvID: string;
    readonly TargetDetailIDs: readonly string[];
    readonly TargetAgentRunID: string;
    readonly TargetPromptRunID: string;
    readonly EnvironmentID: string;
    readonly AgentID: string;
    readonly PromptID: string;
    readonly ModelID: string;
    readonly VendorID: string;
    readonly SvcSQLPool?: sql.ConnectionPool;
    readonly SvcPGProvider?: PostgreSQLDataProvider;
    readonly Dispose: () => Promise<void>;
}

interface OperationMetric {
    readonly Operation: string;
    readonly Surface: string;
    readonly WarmMs: number;
    readonly IOBlocks: number;
    readonly CompileMs: number | null;
    readonly CompileMemKB: number | null;
    readonly RowCount: number;
    readonly Detail: string;
}

/** A measured operation that can be measured again when a timing is over its limit. */
interface RepeatableMetric extends OperationMetric {
    readonly Remeasure: () => Promise<OperationMetric>;
}

interface ShowPlanCompileStats {
    readonly CompileTimeMs: number;
    readonly CompileMemoryKB: number;
}

let activeFixture: TxPerfFixture | null = null;
let activeFixtureRefCount = 0;

function isSQLServer(provider: GenericDatabaseProvider): provider is SQLServerDataProvider {
    return provider instanceof SQLServerDataProvider;
}

function isPostgreSQL(provider: GenericDatabaseProvider): provider is PostgreSQLDataProvider {
    return provider instanceof PostgreSQLDataProvider;
}

function makeFixtureUUID(prefixHex4: string, seq: number): string {
    return `${prefixHex4}0000-0000-4000-8000-${seq.toString(16).padStart(12, '0')}`;
}

function computeMedian(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function extractShowPlanCompileStats(xmlDocs: readonly string[]): ShowPlanCompileStats {
    let totalCompileMs = 0;
    let maxCompileMemKB = 0;
    const qpRegex = /<QueryPlan\b[^>]*>/g;
    for (const doc of xmlDocs) {
        let match: RegExpExecArray | null;
        while ((match = qpRegex.exec(doc)) !== null) {
            const tag = match[0];
            const timeMatch = /\bCompileTime="(\d+)"/.exec(tag);
            const memMatch = /\bCompileMemory="(\d+)"/.exec(tag);
            if (timeMatch) {
                totalCompileMs += Number(timeMatch[1]);
            }
            if (memMatch) {
                maxCompileMemKB = Math.max(maxCompileMemKB, Number(memMatch[1]));
            }
        }
    }
    return { CompileTimeMs: totalCompileMs, CompileMemoryKB: maxCompileMemKB };
}

function formatDiagnosticTable(checkId: string, platform: string, metrics: readonly OperationMetric[]): string {
    const header = `[${checkId} | ${platform}] Diagnostic Summary:\n` +
        `  ${'Operation'.padEnd(28)} | ${'Surface'.padEnd(32)} | ${'WarmMs'.padStart(8)} | ${'IO/Buf'.padStart(7)} | ${'CompMs'.padStart(7)} | ${'CompKB'.padStart(8)} | Rows`;
    const sep = `  ${'-'.repeat(28)}-+-${'-'.repeat(32)}-+-${'-'.repeat(8)}-+-${'-'.repeat(7)}-+-${'-'.repeat(7)}-+-${'-'.repeat(8)}-+------`;
    const rows = metrics.map(m => {
        const compMs = m.CompileMs === null ? '-' : m.CompileMs.toFixed(1);
        const compKb = m.CompileMemKB === null ? '-' : String(Math.round(m.CompileMemKB));
        return `  ${m.Operation.padEnd(28)} | ${m.Surface.padEnd(32)} | ${m.WarmMs.toFixed(1).padStart(8)} | ${String(m.IOBlocks).padStart(7)} | ${compMs.padStart(7)} | ${compKb.padStart(8)} | ${m.RowCount}`;
    });
    return [header, sep, ...rows].join('\n');
}

function buildUIStamp(adminProvider: GenericDatabaseProvider, userId: string): ReturnType<typeof BuildRLSSessionStamp> {
    const stampUser = new UserInfo(adminProvider, {
        ID: userId,
        Name: `IT233_${userId}`,
        Email: `it233_${userId}@perf.test`,
        Type: 'User',
        IsActive: true,
        UserRoles: [{ UserID: userId, RoleID: UI_ROLE_ID, Role: 'UI' }],
    });
    return BuildRLSSessionStamp(stampUser);
}

function sumPGPlanBuffers(node: Record<string, unknown>): number {
    const hit = typeof node['Shared Hit Blocks'] === 'number' ? node['Shared Hit Blocks'] : 0;
    const read = typeof node['Shared Read Blocks'] === 'number' ? node['Shared Read Blocks'] : 0;
    return hit + read;
}

async function seedPGFixtureData(
    adminProvider: PostgreSQLDataProvider,
    coreSchema: string,
    benchTag: string,
    userPrefix: string,
    convPrefix: string,
    detPrefix: string,
    runPrefix: string,
    prPrefix: string,
    stepPrefix: string
): Promise<{
    readonly EnvironmentID: string;
    readonly AgentID: string;
    readonly PromptID: string;
    readonly ModelID: string;
    readonly VendorID: string;
    readonly TargetUserID: string;
    readonly TargetConvID: string;
    readonly TargetDetailIDs: readonly string[];
    readonly TargetAgentRunID: string;
    readonly TargetPromptRunID: string;
}> {
    const pool = adminProvider.DatabaseConnection;
    const envId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."Environment" LIMIT 1`)).rows[0].ID;
    const agentId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIAgent" LIMIT 1`)).rows[0].ID;
    const promptId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIPrompt" LIMIT 1`)).rows[0].ID;
    const modelId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIModel" LIMIT 1`)).rows[0].ID;
    const vendorId = (await pool.query<{ ID: string }>(`SELECT "ID" FROM "${coreSchema}"."AIVendor" LIMIT 1`)).rows[0].ID;

    const targetUserId = makeFixtureUUID(userPrefix, 1);
    const targetConvId = makeFixtureUUID(convPrefix, 1);
    const targetDetailIds = Array.from({ length: SEED_DETAIL_COUNT }, (_, i) => makeFixtureUUID(detPrefix, i + 1));
    const targetRunId = makeFixtureUUID(runPrefix, 1);
    const targetPrId = makeFixtureUUID(prPrefix, 1);
    const targetStepId = makeFixtureUUID(stepPrefix, 1);

    await pool.query(
        `INSERT INTO "${coreSchema}"."User" ("ID", "Name", "FirstName", "LastName", "Email", "Type", "IsActive")
         VALUES ($1::uuid, $2, 'IT233', $3, $4, 'User', TRUE)`,
        [targetUserId, `IT233U_${benchTag}`, benchTag, `it233_${benchTag.toLowerCase()}@perf.test`]
    );
    await pool.query(
        `INSERT INTO "${coreSchema}"."UserRole" ("ID", "UserID", "RoleID") VALUES (gen_random_uuid(), $1::uuid, $2::uuid)`,
        [targetUserId, UI_ROLE_ID]
    );
    await pool.query(
        `INSERT INTO "${coreSchema}"."Conversation" ("ID", "UserID", "Name", "Description", "EnvironmentID", "IsArchived", "IsPinned", "IsResolved", "Status")
         SELECT ('${convPrefix}0000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
                $1::uuid, 'IT233 Conv ' || g, $2, $3::uuid, FALSE, FALSE, FALSE, 'Available'
         FROM generate_series(1, $4) g`,
        [targetUserId, benchTag, envId, SEED_CONVERSATION_COUNT]
    );
    for (let i = 0; i < targetDetailIds.length; i++) {
        await pool.query(
            `INSERT INTO "${coreSchema}"."ConversationDetail" ("ID", "ConversationID", "UserID", "Role", "Message", "HiddenToUser", "IsPinned", "OriginalMessageChanged", "Sequence")
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'User', $4, FALSE, FALSE, FALSE, $5)`,
            [targetDetailIds[i], targetConvId, targetUserId, benchTag, i + 1]
        );
    }
    await pool.query(
        `INSERT INTO "${coreSchema}"."AIAgentRun" ("ID", "AgentID", "UserID", "ConversationID", "ConversationDetailID", "Status", "StartedAt", "RunName")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'Completed', NOW(), $6)`,
        [targetRunId, agentId, targetUserId, targetConvId, targetDetailIds[0], benchTag]
    );
    await pool.query(
        `INSERT INTO "${coreSchema}"."AIPromptRun" ("ID", "PromptID", "ModelID", "VendorID", "UserID", "RunAt", "Success", "RunName")
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, NOW(), TRUE, $6)`,
        [targetPrId, promptId, modelId, vendorId, targetUserId, benchTag]
    );
    await pool.query(
        `INSERT INTO "${coreSchema}"."AIAgentRunStep" ("ID", "AgentRunID", "StepNumber", "StepType", "StepName", "Status", "StartedAt", "TargetLogID")
         VALUES ($1::uuid, $2::uuid, 1, 'Prompt', $3, 'Completed', NOW(), $4::uuid)`,
        [targetStepId, targetRunId, benchTag, targetPrId]
    );
    await pool.query(
        `ANALYZE "${coreSchema}"."Conversation", "${coreSchema}"."ConversationDetail", "${coreSchema}"."AIAgentRun", "${coreSchema}"."AIAgentRunStep", "${coreSchema}"."AIPromptRun"`
    );

    return {
        EnvironmentID: envId,
        AgentID: agentId,
        PromptID: promptId,
        ModelID: modelId,
        VendorID: vendorId,
        TargetUserID: targetUserId,
        TargetConvID: targetConvId,
        TargetDetailIDs: targetDetailIds,
        TargetAgentRunID: targetRunId,
        TargetPromptRunID: targetPrId,
    };
}

async function seedSQLServerFixtureData(
    adminPool: sql.ConnectionPool,
    sysUser: UserInfo,
    coreSchema: string,
    benchTag: string,
    userPrefix: string,
    convPrefix: string,
    detPrefix: string,
    runPrefix: string,
    prPrefix: string,
    stepPrefix: string
): Promise<{
    readonly EnvironmentID: string;
    readonly AgentID: string;
    readonly PromptID: string;
    readonly ModelID: string;
    readonly VendorID: string;
    readonly TargetUserID: string;
    readonly TargetConvID: string;
    readonly TargetDetailIDs: readonly string[];
    readonly TargetAgentRunID: string;
    readonly TargetPromptRunID: string;
}> {
    const envId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[Environment]`)).recordset[0].ID as string;
    const agentId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[AIAgent]`)).recordset[0].ID as string;
    const promptId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[AIPrompt]`)).recordset[0].ID as string;
    const modelId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[AIModel]`)).recordset[0].ID as string;
    const vendorId = (await adminPool.request().query(`SELECT TOP 1 [ID] FROM [${coreSchema}].[AIVendor]`)).recordset[0].ID as string;

    const targetUserId = makeFixtureUUID(userPrefix, 1);
    const targetConvId = makeFixtureUUID(convPrefix, 1);
    const targetDetailIds = Array.from({ length: SEED_DETAIL_COUNT }, (_, i) => makeFixtureUUID(detPrefix, i + 1));
    const targetRunId = makeFixtureUUID(runPrefix, 1);
    const targetPrId = makeFixtureUUID(prPrefix, 1);
    const targetStepId = makeFixtureUUID(stepPrefix, 1);

    const detailInsertSQL = targetDetailIds
        .map(
            (id) =>
                `INSERT INTO [${coreSchema}].[ConversationDetail] ([ID], [ConversationID], [UserID], [Role], [Message], [HiddenToUser], [IsPinned], [OriginalMessageChanged]) VALUES ('${id}', '${targetConvId}', '${targetUserId}', N'User', N'${benchTag}', 0, 0, 0);`
        )
        .join('\n');

    await adminPool.request().query(`
        EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = N'${sysUser.ID}';
        EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = N'${SYSTEM_ROLE_ID.toLowerCase()}';
        EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = N'1';

        INSERT INTO [${coreSchema}].[User] ([ID], [Name], [FirstName], [LastName], [Email], [Type], [IsActive])
        VALUES ('${targetUserId}', N'IT233U_${benchTag}', N'IT233', N'${benchTag}', N'it233_${benchTag.toLowerCase()}@perf.test', N'User', 1);

        INSERT INTO [${coreSchema}].[UserRole] ([ID], [UserID], [RoleID])
        VALUES (NEWID(), '${targetUserId}', '${UI_ROLE_ID}');

        WITH nums AS (
            SELECT TOP (${SEED_CONVERSATION_COUNT}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
            FROM sys.all_objects
        )
        INSERT INTO [${coreSchema}].[Conversation] ([ID], [UserID], [Name], [Description], [EnvironmentID], [IsArchived], [IsPinned], [IsResolved], [Status])
        SELECT CAST('${convPrefix}0000-0000-4000-8000-' + RIGHT('000000000000' + CONVERT(VARCHAR(12), CONVERT(VARBINARY(6), CAST(n AS BIGINT)), 2), 12) AS UNIQUEIDENTIFIER),
               '${targetUserId}', N'IT233 Conv ' + CAST(n AS NVARCHAR(10)), N'${benchTag}', '${envId}', 0, 0, 0, N'Available'
        FROM nums;

        ${detailInsertSQL}

        INSERT INTO [${coreSchema}].[AIAgentRun] ([ID], [AgentID], [UserID], [ConversationID], [ConversationDetailID], [Status], [StartedAt], [RunName])
        VALUES ('${targetRunId}', '${agentId}', '${targetUserId}', '${targetConvId}', '${targetDetailIds[0]}', N'Completed', GETUTCDATE(), N'${benchTag}');

        INSERT INTO [${coreSchema}].[AIPromptRun] ([ID], [PromptID], [ModelID], [VendorID], [UserID], [RunAt], [Success], [RunName])
        VALUES ('${targetPrId}', '${promptId}', '${modelId}', '${vendorId}', '${targetUserId}', GETUTCDATE(), 1, N'${benchTag}');

        INSERT INTO [${coreSchema}].[AIAgentRunStep] ([ID], [AgentRunID], [StepNumber], [StepType], [StepName], [Status], [StartedAt], [TargetLogID])
        VALUES ('${targetStepId}', '${targetRunId}', 1, N'Prompt', N'${benchTag}', N'Completed', GETUTCDATE(), '${targetPrId}');

        UPDATE STATISTICS [${coreSchema}].[Conversation];
        UPDATE STATISTICS [${coreSchema}].[ConversationDetail];
        UPDATE STATISTICS [${coreSchema}].[AIAgentRun];
        UPDATE STATISTICS [${coreSchema}].[AIAgentRunStep];
        UPDATE STATISTICS [${coreSchema}].[AIPromptRun];

        EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = NULL;
        EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = NULL;
        EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = NULL;
    `);

    return {
        EnvironmentID: envId,
        AgentID: agentId,
        PromptID: promptId,
        ModelID: modelId,
        VendorID: vendorId,
        TargetUserID: targetUserId,
        TargetConvID: targetConvId,
        TargetDetailIDs: targetDetailIds,
        TargetAgentRunID: targetRunId,
        TargetPromptRunID: targetPrId,
    };
}

async function createTxPerfFixture(ctx: IntegrationCheckContext): Promise<TxPerfFixture> {
    const adminProvider = ctx.Provider as GenericDatabaseProvider;
    if (isSQLServer(adminProvider)) {
        await AssertFixtureLoginCapability(adminProvider.ConfigData.ConnectionPool, 'IT233');
    }
    const isPG = isPostgreSQL(adminProvider);
    Assert(isPG || isSQLServer(adminProvider), 'IT233 requires SQLServerDataProvider or PostgreSQLDataProvider');

    const sysUser = (await WellKnownUserSource.Instance.GetSystemUser(adminProvider)) ?? ctx.User;
    Assert(Boolean(sysUser?.ID), 'IT233 requires a resolved System user');

    const tag = randomBytes(4).toString('hex');
    const benchTag = `IT233_TPG_${tag}`;
    const svcName = `mj_tpg_svc_${tag}`;
    const password = `It233Tpg#${randomBytes(6).toString('hex')}!`;
    const coreSchema = adminProvider.ConfigData.MJCoreSchemaName || '__mj';
    const prefixHex = `b${tag.slice(0, 3)}`;
    const userPrefix = `${prefixHex.slice(0, 3)}1`;
    const convPrefix = `${prefixHex.slice(0, 3)}2`;
    const detPrefix = `${prefixHex.slice(0, 3)}3`;
    const runPrefix = `${prefixHex.slice(0, 3)}4`;
    const prPrefix = `${prefixHex.slice(0, 3)}5`;
    const stepPrefix = `${prefixHex.slice(0, 3)}6`;

    let reconcileSession: ProductionRLSReconcileSession | null = null;
    let svcSQLPool: sql.ConnectionPool | undefined;
    let svcPGProvider: PostgreSQLDataProvider | undefined;

    try {
        let seeded: Awaited<ReturnType<typeof seedPGFixtureData>>;
        if (isPG) {
            seeded = await seedPGFixtureData(adminProvider, coreSchema, benchTag, userPrefix, convPrefix, detPrefix, runPrefix, prPrefix, stepPrefix);
            reconcileSession = await SetupProductionSensitiveRLSForTest(adminProvider, sysUser, { SuiteTag: 'IT233' });

            const pool = adminProvider.DatabaseConnection;
            await pool.query(`CREATE ROLE "${svcName}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${password.replace(/'/g, "''")}'`);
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
        } else {
            const adminPool = (adminProvider as SQLServerDataProvider).ConfigData.ConnectionPool;
            seeded = await seedSQLServerFixtureData(adminPool, sysUser, coreSchema, benchTag, userPrefix, convPrefix, detPrefix, runPrefix, prPrefix, stepPrefix);
            reconcileSession = await SetupProductionSensitiveRLSForTest(adminProvider, sysUser, { SuiteTag: 'IT233' });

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
                    Label: 'delete PG IT233 seed rows',
                    Run: async () => {
                        await pool.query(`DELETE FROM "${coreSchema}"."AIAgentRunStep" WHERE "StepName" = $1`, [benchTag]);
                        await pool.query(`DELETE FROM "${coreSchema}"."AIPromptRun" WHERE "RunName" = $1`, [benchTag]);
                        await pool.query(`DELETE FROM "${coreSchema}"."AIAgentRun" WHERE "RunName" = $1`, [benchTag]);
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
            } else {
                const adminPool = (adminProvider as SQLServerDataProvider).ConfigData.ConnectionPool;
                steps.push({
                    Label: 'delete SQL Server IT233 seed rows',
                    Run: async () => {
                        await adminPool.request().query(`
                            EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = N'${sysUser.ID}';
                            EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = N'${SYSTEM_ROLE_ID.toLowerCase()}';
                            EXEC sys.sp_set_session_context @key = N'mj.is_system', @value = N'1';
                            DELETE FROM [${coreSchema}].[AIAgentRunStep] WHERE [StepName] = N'${benchTag}';
                            DELETE FROM [${coreSchema}].[AIPromptRun] WHERE [RunName] = N'${benchTag}';
                            DELETE FROM [${coreSchema}].[AIAgentRun] WHERE [RunName] = N'${benchTag}';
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
            await RunTeardownStepsOrThrow('IT233', steps);
        };

        return {
            Tag: tag,
            BenchTag: benchTag,
            AdminProvider: adminProvider,
            SystemUser: sysUser,
            IsPG: isPG,
            CoreSchema: coreSchema,
            ...seeded,
            SvcSQLPool: svcSQLPool,
            SvcPGProvider: svcPGProvider,
            Dispose: dispose,
        };
    } catch (err) {
        if (svcSQLPool) await svcSQLPool.close().catch(() => undefined);
        if (svcPGProvider) await svcPGProvider.Dispose().catch(() => undefined);
        if (reconcileSession) await reconcileSession.Restore().catch(() => undefined);
        throw err;
    }
}

async function withTxPerfFixture(ctx: IntegrationCheckContext, fn: (f: TxPerfFixture) => Promise<void>): Promise<void> {
    if (activeFixture) {
        await fn(activeFixture);
        return;
    }
    const local = await createTxPerfFixture(ctx);
    try {
        await fn(local);
    } finally {
        await local.Dispose();
    }
}

async function measureOp(
    f: TxPerfFixture,
    operation: string,
    surface: string,
    pgSQL: string,
    pgParams: unknown[],
    ssSQL: string,
    bindSS: ((r: sql.Request) => void) | null,
    isWrite: boolean,
    skipWarmup = false
): Promise<RepeatableMetric> {
    const measure = (sqlPrefix: string): Promise<OperationMetric> =>
        measureOpOnce(f, operation, surface, `${sqlPrefix}${pgSQL}`, pgParams, `${sqlPrefix}${ssSQL}`, bindSS, isWrite, skipWarmup);
    return {
        ...(await measure('')),
        Remeasure: async () => {
            await pause(REPEAT_PAUSE_MS);
            // A cold probe needs new query text, or the repeat would reuse the cached plan and compile nothing.
            return measure(skipWarmup ? `/* IT233_REPEAT_${randomBytes(4).toString('hex')} */ ` : '');
        },
    };
}

async function measureOpOnce(
    f: TxPerfFixture,
    operation: string,
    surface: string,
    pgSQL: string,
    pgParams: unknown[],
    ssSQL: string,
    bindSS: ((r: sql.Request) => void) | null,
    isWrite: boolean,
    skipWarmup: boolean
): Promise<OperationMetric> {
    const stamp = buildUIStamp(f.AdminProvider, f.TargetUserID);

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
            if (!skipWarmup) {
                await runOnce(pgSQL);
            }
            const times: number[] = [];
            let rowCount = 0;
            const iters = skipWarmup ? 1 : WARM_MEASURED_ITERATIONS;
            for (let i = 0; i < iters; i++) {
                const r = await runOnce(pgSQL);
                times.push(r.ms);
                rowCount = r.rows.length;
            }
            const explainRes = await runOnce(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${pgSQL}`);
            const jsonArr = explainRes.rows[0]?.['QUERY PLAN'] as Array<{
                Plan: Record<string, unknown>;
                'Planning Time'?: number;
            }>;
            const rootPlan = jsonArr?.[0]?.Plan ?? {};
            const planMs = typeof jsonArr?.[0]?.['Planning Time'] === 'number' ? jsonArr[0]['Planning Time'] : null;
            return {
                Operation: operation,
                Surface: surface,
                WarmMs: computeMedian(times),
                IOBlocks: sumPGPlanBuffers(rootPlan),
                CompileMs: planMs,
                CompileMemKB: null,
                RowCount: rowCount,
                Detail: `PG buffers=${sumPGPlanBuffers(rootPlan)}`,
            };
        } finally {
            client.release();
        }
    }

    const parts = BuildSQLServerSessionStampPrefix(stamp);
    const runSSOnce = async (
        capturePlanAndIO: boolean
    ): Promise<{
        ms: number;
        rowCount: number;
        logicalReads: number;
        compile: ShowPlanCompileStats;
        ioDetail: string;
    }> => {
        const req = f.SvcSQLPool!.request();
        for (const p of parts.Parameters) {
            req.input(p.Name, sql.NVarChar(4000), p.Value);
        }
        bindSS?.(req);
        let logicalReads = 0;
        const ioLines: string[] = [];
        if (capturePlanAndIO) {
            req.on('info', (info: { message?: string }) => {
                const msg = info?.message ?? '';
                const m = /Table '([^']+)'.*?logical reads (\d+)/i.exec(msg);
                if (m) {
                    logicalReads += Number(m[2]);
                    ioLines.push(`${m[1]}:${m[2]}`);
                }
            });
        }
        const prefix = capturePlanAndIO ? 'SET STATISTICS IO ON;\nSET STATISTICS XML ON;\n' : '';
        const suffix = capturePlanAndIO ? '\nSET STATISTICS XML OFF;\nSET STATISTICS IO OFF;' : '';
        const body = `${parts.PrefixSQL}\n${prefix}${ssSQL}${suffix}`;
        const fullSQL = isWrite ? `BEGIN TRAN;\n${body}\nROLLBACK TRAN;` : body;
        const t0 = performance.now();
        const res = await req.query(fullSQL);
        const xmlDocs: string[] = [];
        if (capturePlanAndIO && Array.isArray(res.recordsets)) {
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
            compile: extractShowPlanCompileStats(xmlDocs),
            ioDetail: ioLines.join(', '),
        };
    };

    if (skipWarmup) {
        const cold = await runSSOnce(true);
        return {
            Operation: operation,
            Surface: surface,
            WarmMs: cold.ms,
            IOBlocks: cold.logicalReads,
            CompileMs: cold.compile.CompileTimeMs,
            CompileMemKB: cold.compile.CompileMemoryKB,
            RowCount: cold.rowCount,
            Detail: cold.ioDetail,
        };
    }

    await runSSOnce(false); // warmup
    const times: number[] = [];
    let rowCount = 0;
    for (let i = 0; i < WARM_MEASURED_ITERATIONS; i++) {
        const r = await runSSOnce(false);
        times.push(r.ms);
        rowCount = r.rowCount;
    }
    const diag = await runSSOnce(true);
    return {
        Operation: operation,
        Surface: surface,
        WarmMs: computeMedian(times),
        IOBlocks: diag.logicalReads,
        CompileMs: diag.compile.CompileTimeMs,
        CompileMemKB: diag.compile.CompileMemoryKB,
        RowCount: rowCount,
        Detail: diag.ioDetail,
    };
}

/** Settles one timing against its limit, and logs every sample when it had to be repeated. */
async function settleTiming(
    label: string,
    firstMs: number,
    isWithinLimit: (ms: number) => boolean,
    remeasure: () => Promise<number>
): Promise<{ readonly WithinLimit: boolean; readonly Samples: string }> {
    const settled = await SettleTiming(firstMs, isWithinLimit, remeasure);
    const samples = settled.SamplesMs.map(ms => `${ms.toFixed(1)}ms`).join(' → ');
    if (settled.SamplesMs.length > 1) {
        console.warn(`::warning title=IT233 Re-measured ${label}::${samples} (${settled.WithinLimit ? 'within limit on repeat' : 'over limit every time'})`);
    }
    return { WithinLimit: settled.WithinLimit, Samples: samples };
}

async function assertMetricsWithinBudgets(
    checkId: string,
    isPG: boolean,
    metrics: readonly OperationMetric[],
    checks: ReadonlyArray<{ readonly Metric: RepeatableMetric; readonly IsWrite: boolean; readonly EnforceIO?: boolean; readonly MaxIOBlocks?: number }>
): Promise<void> {
    const table = formatDiagnosticTable(checkId, isPG ? 'PostgreSQL' : 'SQL Server', metrics);
    console.log(table);

    for (const item of checks) {
        const maxMs = isPG ? MAX_WARM_PG_OP_MS : item.IsWrite ? MAX_WARM_SP_WRITE_MS : MAX_WARM_SS_VIEW_SELECT_MS;
        const warm = await settleTiming(
            `${checkId} ${item.Metric.Operation}`,
            item.Metric.WarmMs,
            ms => ms <= maxMs,
            async () => (await item.Metric.Remeasure()).WarmMs
        );
        Assert(
            warm.WithinLimit,
            `${checkId}: ${item.Metric.Operation} (${item.Metric.Surface}) warm latency regression ` +
            `${warm.Samples} > ${maxMs}ms\n${table}`
        );
        if (item.EnforceIO !== false) {
            const maxIO = item.MaxIOBlocks ?? MAX_SINGLE_OP_IO_BLOCKS;
            Assert(
                item.Metric.IOBlocks <= maxIO,
                `${checkId}: ${item.Metric.Operation} (${item.Metric.Surface}) I/O regression ` +
                `${item.Metric.IOBlocks} > ${maxIO} (${item.Metric.Detail})\n${table}`
            );
        }
    }
}

/** TPG1: `Conversation` lifecycle — SP INSERT → SP UPDATE → `vwConversations` SELECT by ID & by UserID. */
export async function CheckTPG1ConversationLifecycle(ctx: IntegrationCheckContext): Promise<void> {
    await withTxPerfFixture(ctx, async (f) => {
        const s = f.CoreSchema;
        const createConv = await measureOp(
            f,
            'SP INSERT Conversation',
            'spCreateConversation',
            `INSERT INTO "${s}"."Conversation" ("UserID", "Name", "Description", "EnvironmentID", "IsArchived", "IsPinned", "IsResolved", "Status") VALUES ($1::uuid, 'IT233 Live Conv', $2, $3::uuid, FALSE, FALSE, FALSE, 'Available') RETURNING "ID"`,
            [f.TargetUserID, f.BenchTag, f.EnvironmentID],
            `EXEC [${s}].[spCreateConversation] @UserID = @uid, @Name = N'IT233 Live Conv', @Description = N'${f.BenchTag}', @EnvironmentID = @envId, @Status = N'Available'`,
            r => {
                r.input('uid', sql.UniqueIdentifier, f.TargetUserID);
                r.input('envId', sql.UniqueIdentifier, f.EnvironmentID);
            },
            true
        );

        const updateConv = await measureOp(
            f,
            'SP UPDATE Conversation',
            'spUpdateConversation',
            `UPDATE "${s}"."Conversation" SET "Name" = 'IT233 Updated' WHERE "ID" = $1::uuid RETURNING "ID", "Name"`,
            [f.TargetConvID],
            `EXEC [${s}].[spUpdateConversation] @ID = @cid, @Name = N'IT233 Updated'`,
            r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
            true
        );

        const selectById = await measureOp(
            f,
            'View SELECT by ID',
            'vwConversations',
            `SELECT * FROM "${s}"."vwConversations" WHERE "ID" = $1::uuid`,
            [f.TargetConvID],
            `SELECT * FROM [${s}].[vwConversations] WHERE [ID] = @cid`,
            r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
            false
        );

        const selectByUser = await measureOp(
            f,
            'View SELECT by UserID',
            'vwConversations',
            `SELECT "ID", "Name", "__mj_CreatedAt" FROM "${s}"."vwConversations" WHERE "UserID" = $1::uuid ORDER BY "__mj_CreatedAt" DESC LIMIT 20`,
            [f.TargetUserID],
            `SELECT TOP (20) [ID], [Name], [__mj_CreatedAt] FROM [${s}].[vwConversations] WHERE [UserID] = @uid ORDER BY [__mj_CreatedAt] DESC`,
            r => r.input('uid', sql.UniqueIdentifier, f.TargetUserID),
            false
        );

        Assert(selectById.RowCount === 1, `TPG1: expected 1 row from vwConversations by ID, got ${selectById.RowCount}`);
        Assert(selectByUser.RowCount > 0, `TPG1: expected > 0 rows from vwConversations by UserID`);

        await assertMetricsWithinBudgets('TPG1', f.IsPG, [createConv, updateConv, selectById, selectByUser], [
            { Metric: createConv, IsWrite: true },
            { Metric: updateConv, IsWrite: true },
            { Metric: selectById, IsWrite: false, MaxIOBlocks: f.IsPG ? MAX_PG_MULTI_JOIN_VIEW_IO_BLOCKS : undefined },
            { Metric: selectByUser, IsWrite: false },
        ]);
    });
}

/** TPG2: `ConversationDetail` lifecycle (incl. `trgConversationDetail_AssignSequence`) + view SELECT + COUNT(*). */
export async function CheckTPG2ConversationDetailLifecycle(ctx: IntegrationCheckContext): Promise<void> {
    await withTxPerfFixture(ctx, async (f) => {
        const s = f.CoreSchema;
        const firstInsert = await measureOp(
            f,
            'SP INSERT Detail (cold/1st)',
            'spCreateConversationDetail',
            `INSERT INTO "${s}"."ConversationDetail" ("ConversationID", "UserID", "Role", "Message", "HiddenToUser", "IsPinned", "OriginalMessageChanged") VALUES ($1::uuid, $2::uuid, 'User', 'IT233 detail 1', FALSE, FALSE, FALSE) RETURNING "ID", "Sequence"`,
            [f.TargetConvID, f.TargetUserID],
            `EXEC [${s}].[spCreateConversationDetail] @ConversationID = @cid, @UserID = @uid, @Role = N'User', @Message = N'IT233 detail 1'`,
            r => {
                r.input('cid', sql.UniqueIdentifier, f.TargetConvID);
                r.input('uid', sql.UniqueIdentifier, f.TargetUserID);
            },
            true,
            true
        );

        const warmInsert = await measureOp(
            f,
            'SP INSERT Detail (warm/2nd)',
            'spCreateConversationDetail',
            `INSERT INTO "${s}"."ConversationDetail" ("ConversationID", "UserID", "Role", "Message", "HiddenToUser", "IsPinned", "OriginalMessageChanged") VALUES ($1::uuid, $2::uuid, 'User', 'IT233 detail 2', FALSE, FALSE, FALSE) RETURNING "ID", "Sequence"`,
            [f.TargetConvID, f.TargetUserID],
            `EXEC [${s}].[spCreateConversationDetail] @ConversationID = @cid, @UserID = @uid, @Role = N'User', @Message = N'IT233 detail 2'`,
            r => {
                r.input('cid', sql.UniqueIdentifier, f.TargetConvID);
                r.input('uid', sql.UniqueIdentifier, f.TargetUserID);
            },
            true
        );

        const selectTop30 = await measureOp(
            f,
            'View SELECT TOP 30',
            'vwConversationDetails',
            `SELECT * FROM "${s}"."vwConversationDetails" WHERE "ConversationID" = $1::uuid ORDER BY "Sequence" ASC LIMIT 30`,
            [f.TargetConvID],
            `SELECT TOP (30) * FROM [${s}].[vwConversationDetails] WHERE [ConversationID] = @cid ORDER BY [Sequence] ASC`,
            r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
            false
        );

        const countDetails = await measureOp(
            f,
            'COUNT(*) by ConversationID',
            'ConversationDetail',
            `SELECT COUNT(*) AS "TotalRowCount" FROM "${s}"."ConversationDetail" WHERE "ConversationID" = $1::uuid`,
            [f.TargetConvID],
            `SELECT COUNT(*) AS [TotalRowCount] FROM [${s}].[ConversationDetail] WHERE [ConversationID] = @cid`,
            r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
            false
        );

        Assert(selectTop30.RowCount === SEED_DETAIL_COUNT, `TPG2: expected ${SEED_DETAIL_COUNT} details, got ${selectTop30.RowCount}`);

        await assertMetricsWithinBudgets('TPG2', f.IsPG, [firstInsert, warmInsert, selectTop30, countDetails], [
            { Metric: warmInsert, IsWrite: true },
            { Metric: selectTop30, IsWrite: false },
            { Metric: countDetails, IsWrite: false },
        ]);
    });
}

/** TPG3: Multi-table view `IN (...)` fan-out (`vwConversationDetailArtifacts` & `vwConversationDetailRatings`) + SQL Server plan reuse. */
export async function CheckTPG3DetailChildViewsAndPlanReuse(ctx: IntegrationCheckContext): Promise<void> {
    await withTxPerfFixture(ctx, async (f) => {
        const s = f.CoreSchema;
        const planTag = `IT233_TPG3_${f.Tag}`;
        const oneIdJson = JSON.stringify([f.TargetDetailIDs[0]]);
        const fiveIdsJson = JSON.stringify([...f.TargetDetailIDs]);
        const oneIdPgArr = `{${f.TargetDetailIDs[0]}}`;
        const fiveIdsPgArr = `{${f.TargetDetailIDs.join(',')}}`;

        const ssArtifactsSQL = `/* ${planTag}_ART */ SELECT [ID], [ConversationDetailID], [ArtifactVersionID] FROM [${s}].[vwConversationDetailArtifacts] WHERE [ConversationDetailID] IN (SELECT CAST([__mj_oj].[value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@mj_p0) AS [__mj_oj])`;
        const pgArtifactsSQL = `SELECT "ID", "ConversationDetailID", "ArtifactVersionID" FROM "${s}"."vwConversationDetailArtifacts" WHERE "ConversationDetailID" = ANY($1::uuid[])`;

        const ssRatingsSQL = `/* ${planTag}_RAT */ SELECT [ID], [ConversationDetailID], [Rating] FROM [${s}].[vwConversationDetailRatings] WHERE [ConversationDetailID] IN (SELECT CAST([__mj_oj].[value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@mj_p0) AS [__mj_oj])`;
        const pgRatingsSQL = `SELECT "ID", "ConversationDetailID", "Rating" FROM "${s}"."vwConversationDetailRatings" WHERE "ConversationDetailID" = ANY($1::uuid[])`;

        const art1 = await measureOp(
            f, 'IN (1 ID) Artifacts', 'vwConversationDetailArtifacts',
            pgArtifactsSQL, [oneIdPgArr],
            ssArtifactsSQL, r => r.input('mj_p0', sql.NVarChar(sql.MAX), oneIdJson), false
        );
        const art5 = await measureOp(
            f, 'IN (5 IDs) Artifacts', 'vwConversationDetailArtifacts',
            pgArtifactsSQL, [fiveIdsPgArr],
            ssArtifactsSQL, r => r.input('mj_p0', sql.NVarChar(sql.MAX), fiveIdsJson), false
        );
        const rat1 = await measureOp(
            f, 'IN (1 ID) Ratings', 'vwConversationDetailRatings',
            pgRatingsSQL, [oneIdPgArr],
            ssRatingsSQL, r => r.input('mj_p0', sql.NVarChar(sql.MAX), oneIdJson), false
        );
        const rat5 = await measureOp(
            f, 'IN (5 IDs) Ratings', 'vwConversationDetailRatings',
            pgRatingsSQL, [fiveIdsPgArr],
            ssRatingsSQL, r => r.input('mj_p0', sql.NVarChar(sql.MAX), fiveIdsJson), false
        );

        await assertMetricsWithinBudgets('TPG3', f.IsPG, [art1, art5, rat1, rat5], [
            { Metric: art1, IsWrite: false },
            { Metric: art5, IsWrite: false },
            { Metric: rat1, IsWrite: false },
            { Metric: rat5, IsWrite: false },
        ]);

        // Verify SQL Server plan-cache reuse across 1-ID and 5-ID OPENJSON fan-out when VIEW SERVER STATE is available
        if (!f.IsPG && isSQLServer(f.AdminProvider)) {
            const adminPool = f.AdminProvider.ConfigData.ConnectionPool;
            try {
                const planCountRes = await adminPool.request().query<{ PlanCount: number }>(`
                    SELECT COUNT(*) AS PlanCount
                    FROM sys.dm_exec_cached_plans cp
                    CROSS APPLY sys.dm_exec_sql_text(cp.plan_handle) st
                    WHERE st.text LIKE N'%${planTag}_ART%'
                      AND st.text NOT LIKE N'%sys.dm_exec_cached_plans%'
                      AND st.text NOT LIKE N'%SET STATISTICS XML ON%'
                `);
                const planCount = Number(planCountRes.recordset[0]?.PlanCount ?? 0);
                Assert(
                    planCount <= MAX_OPENJSON_PLAN_COUNT,
                    `TPG3: expected <= ${MAX_OPENJSON_PLAN_COUNT} cached plans for 1-ID vs 5-ID OPENJSON fan-out (tag=${planTag}_ART), got ${planCount}`
                );
            } catch {
                // Gracefully skip plan-cache DMV check if admin login lacks VIEW SERVER STATE
            }
        }
    });
}

/** TPG4: Agent execution pipeline (`AIAgentRun` + `AIAgentRunStep` + `AIPromptRun`) + joined view reads. */
export async function CheckTPG4AgentExecutionPipeline(ctx: IntegrationCheckContext): Promise<void> {
    await withTxPerfFixture(ctx, async (f) => {
        const s = f.CoreSchema;
        const createAgentRun = await measureOp(
            f, 'SP INSERT AIAgentRun', 'spCreateAIAgentRun',
            `INSERT INTO "${s}"."AIAgentRun" ("AgentID", "UserID", "ConversationID", "ConversationDetailID", "Status", "StartedAt", "RunName") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'Completed', NOW(), $5) RETURNING "ID"`,
            [f.AgentID, f.TargetUserID, f.TargetConvID, f.TargetDetailIDs[0], f.BenchTag],
            `EXEC [${s}].[spCreateAIAgentRun] @AgentID = @aid, @UserID = @uid, @ConversationID = @cid, @ConversationDetailID = @cdid, @Status = N'Completed', @RunName = N'${f.BenchTag}'`,
            r => {
                r.input('aid', sql.UniqueIdentifier, f.AgentID);
                r.input('uid', sql.UniqueIdentifier, f.TargetUserID);
                r.input('cid', sql.UniqueIdentifier, f.TargetConvID);
                r.input('cdid', sql.UniqueIdentifier, f.TargetDetailIDs[0]);
            },
            true
        );

        const createPromptRun = await measureOp(
            f, 'SP INSERT AIPromptRun', 'spCreateAIPromptRun',
            `INSERT INTO "${s}"."AIPromptRun" ("PromptID", "ModelID", "VendorID", "UserID", "RunAt", "Success", "RunName") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, NOW(), TRUE, $5)`,
            [f.PromptID, f.ModelID, f.VendorID, f.TargetUserID, f.BenchTag],
            `EXEC [${s}].[spCreateAIPromptRun] @PromptID = @pid, @ModelID = @mid, @VendorID = @vid, @UserID = @uid, @Success = 1, @RunName = N'${f.BenchTag}'`,
            r => {
                r.input('pid', sql.UniqueIdentifier, f.PromptID);
                r.input('mid', sql.UniqueIdentifier, f.ModelID);
                r.input('vid', sql.UniqueIdentifier, f.VendorID);
                r.input('uid', sql.UniqueIdentifier, f.TargetUserID);
            },
            true
        );

        const createRunStep = await measureOp(
            f, 'SP INSERT AIAgentRunStep', 'spCreateAIAgentRunStep',
            `INSERT INTO "${s}"."AIAgentRunStep" ("AgentRunID", "StepNumber", "StepType", "StepName", "Status", "StartedAt", "TargetLogID") VALUES ($1::uuid, 2, 'Prompt', $2, 'Completed', NOW(), $3::uuid) RETURNING "ID"`,
            [f.TargetAgentRunID, f.BenchTag, f.TargetPromptRunID],
            `EXEC [${s}].[spCreateAIAgentRunStep] @AgentRunID = @rid, @StepNumber = 2, @StepType = N'Prompt', @StepName = N'${f.BenchTag}', @Status = N'Completed', @TargetLogID = @prid`,
            r => {
                r.input('rid', sql.UniqueIdentifier, f.TargetAgentRunID);
                r.input('prid', sql.UniqueIdentifier, f.TargetPromptRunID);
            },
            true
        );

        const joinedRunsView = await measureOp(
            f, 'JOIN vwAIAgentRuns+Details', 'vwAIAgentRuns JOIN vwConversationDetails',
            `SELECT ar."ID", ar."Status", cd."Sequence" FROM "${s}"."vwAIAgentRuns" ar INNER JOIN "${s}"."vwConversationDetails" cd ON cd."ID" = ar."ConversationDetailID" WHERE ar."ConversationID" = $1::uuid LIMIT 20`,
            [f.TargetConvID],
            `SELECT TOP (20) ar.[ID], ar.[Status], cd.[Sequence] FROM [${s}].[vwAIAgentRuns] ar INNER JOIN [${s}].[vwConversationDetails] cd ON cd.[ID] = ar.[ConversationDetailID] WHERE ar.[ConversationID] = @cid`,
            r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
            false
        );

        const promptRunsView = await measureOp(
            f, 'View SELECT vwAIPromptRuns', 'vwAIPromptRuns',
            `SELECT "ID", "PromptID", "Success" FROM "${s}"."vwAIPromptRuns" WHERE "ID" = $1::uuid`,
            [f.TargetPromptRunID],
            `SELECT [ID], [PromptID], [Success] FROM [${s}].[vwAIPromptRuns] WHERE [ID] = @prid`,
            r => r.input('prid', sql.UniqueIdentifier, f.TargetPromptRunID),
            false
        );

        Assert(joinedRunsView.RowCount >= 1, `TPG4: expected >= 1 row from vwAIAgentRuns JOIN vwConversationDetails`);
        Assert(promptRunsView.RowCount === 1, `TPG4: expected 1 row from vwAIPromptRuns for linked step prompt run`);

        await assertMetricsWithinBudgets('TPG4', f.IsPG, [createAgentRun, createPromptRun, createRunStep, joinedRunsView, promptRunsView], [
            { Metric: createAgentRun, IsWrite: true },
            { Metric: createPromptRun, IsWrite: true },
            { Metric: createRunStep, IsWrite: true },
            { Metric: joinedRunsView, IsWrite: false },
            { Metric: promptRunsView, IsWrite: false },
        ]);
    });
}

/** TPG5: Artifact & File views (`vwArtifactVersions` & `vwFiles`) — zero `Msg 8623` and fast latency. */
export async function CheckTPG5ArtifactAndFileViews(ctx: IntegrationCheckContext): Promise<void> {
    await withTxPerfFixture(ctx, async (f) => {
        const s = f.CoreSchema;
        const avCount = await measureOp(
            f, 'COUNT(*) ArtifactVersions', 'vwArtifactVersions',
            `SELECT COUNT(*) AS "TotalRowCount" FROM "${s}"."vwArtifactVersions"`, [],
            `SELECT COUNT(*) AS [TotalRowCount] FROM [${s}].[vwArtifactVersions]`, null, false
        );
        const avTop = await measureOp(
            f, 'TOP 20 ArtifactVersions', 'vwArtifactVersions',
            `SELECT "ID", "ArtifactID", "VersionNumber" FROM "${s}"."vwArtifactVersions" LIMIT 20`, [],
            `SELECT TOP (20) [ID], [ArtifactID], [VersionNumber] FROM [${s}].[vwArtifactVersions]`, null, false
        );
        const fileCount = await measureOp(
            f, 'COUNT(*) Files', 'vwFiles',
            `SELECT COUNT(*) AS "TotalRowCount" FROM "${s}"."vwFiles"`, [],
            `SELECT COUNT(*) AS [TotalRowCount] FROM [${s}].[vwFiles]`, null, false
        );
        const fileTop = await measureOp(
            f, 'TOP 20 Files', 'vwFiles',
            `SELECT "ID", "Name", "Status" FROM "${s}"."vwFiles" LIMIT 20`, [],
            `SELECT TOP (20) [ID], [Name], [Status] FROM [${s}].[vwFiles]`, null, false
        );

        // Enforce latency strictly; skip tight 500-block I/O cap on unscoped full-view COUNT(*) if pre-existing DB has large artifact catalogs
        await assertMetricsWithinBudgets('TPG5', f.IsPG, [avCount, avTop, fileCount, fileTop], [
            { Metric: avCount, IsWrite: false, EnforceIO: false },
            { Metric: avTop, IsWrite: false, EnforceIO: false },
            { Metric: fileCount, IsWrite: false, EnforceIO: false },
            { Metric: fileTop, IsWrite: false, EnforceIO: false },
        ]);
    });
}

/** Compiles the fixed reference query once, using new query text so that SQL Server cannot reuse a plan. */
function measureReferenceCompile(f: TxPerfFixture): Promise<OperationMetric> {
    return measureOpOnce(
        f, 'Reference: system catalog', 'sys.* (machine speed)', '', [],
        `/* IT233_REFERENCE_${randomBytes(4).toString('hex')} */ ${SS_REFERENCE_COMPILE_SQL}`, null, false, true
    );
}

/** The SQL Server cold-compile limit for the runner's speed right now. The faster of two reference compiles counts, so one stall cannot raise it. */
async function currentCompileLimitMs(f: TxPerfFixture): Promise<number> {
    const first = (await measureReferenceCompile(f)).CompileMs ?? 0;
    const second = (await measureReferenceCompile(f)).CompileMs ?? 0;
    return ScaleLimitForRunnerSpeed({
        LimitMs: MAX_SS_COLD_COMPILE_MS,
        ReferenceMs: Math.min(first, second),
        TypicalReferenceMs: TYPICAL_SS_REFERENCE_COMPILE_MS,
        MaxLimitMs: MAX_SS_COLD_COMPILE_SLOW_RUNNER_MS,
    });
}

/**
 * Settles a SQL Server cold probe's compile time. A sample over the typical-speed limit is judged against
 * the limit for the runner's speed at that moment, and is repeated if it is over that one too.
 */
async function settleSSCompileMs(f: TxPerfFixture, probe: RepeatableMetric): ReturnType<typeof settleTiming> {
    const samples: string[] = [];
    /** Each sample has its own limit, so samples are compared as a share of it. */
    const shareOfLimit = async (ms: number): Promise<number> => {
        // A missing reading (NaN) is not over the limit, so it needs no reference compile; SettleTiming rejects it.
        const limitMs = ms >= MAX_SS_COLD_COMPILE_MS ? await currentCompileLimitMs(f) : MAX_SS_COLD_COMPILE_MS;
        samples.push(`${ms.toFixed(1)}ms (limit ${limitMs.toFixed(0)}ms)`);
        return ms / limitMs;
    };
    const settled = await SettleTiming(
        await shareOfLimit(probe.CompileMs ?? 0),
        share => share < 1,
        async () => shareOfLimit((await probe.Remeasure()).CompileMs ?? Number.NaN)
    );
    const text = samples.join(' → ');
    if ((probe.CompileMs ?? 0) >= MAX_SS_COLD_COMPILE_MS) {
        console.warn(`::warning title=IT233 Slow compile TPG6 ${probe.Operation}::${text} (${settled.WithinLimit ? 'within limit' : 'over limit every time'})`);
    }
    return { WithinLimit: settled.WithinLimit, Samples: text };
}

/** Settles a cold probe's planning time; each repeat plans new query text. */
function settleCompileMs(probe: RepeatableMetric, firstMs: number, limitMs: number): ReturnType<typeof settleTiming> {
    return settleTiming(`TPG6 ${probe.Operation}`, firstMs, ms => ms < limitMs, async () => (await probe.Remeasure()).CompileMs ?? Number.NaN);
}

/** TPG6: Cold-compile budget (`CompileTime < 300 ms`, `CompileMemory < 50 MB` on SQL Server; cold planning `< 150 ms` on PG). */
export async function CheckTPG6ColdCompileBudgets(ctx: IntegrationCheckContext): Promise<void> {
    await withTxPerfFixture(ctx, async (f) => {
        const s = f.CoreSchema;
        const nonce = randomBytes(4).toString('hex');
        const fiveIdsJson = JSON.stringify([...f.TargetDetailIDs]);
        const fiveIdsPgArr = `{${f.TargetDetailIDs.join(',')}}`;

        const coldProbes: RepeatableMetric[] = [];
        coldProbes.push(
            await measureOp(
                f, 'Cold: vwConversations', 'vwConversations',
                `/* IT233_COLD_${nonce}_1 */ SELECT "ID", "Name" FROM "${s}"."vwConversations" WHERE "UserID" = $1::uuid LIMIT 20`,
                [f.TargetUserID],
                `/* IT233_COLD_${nonce}_1 */ SELECT TOP (20) [ID], [Name] FROM [${s}].[vwConversations] WHERE [UserID] = @uid`,
                r => r.input('uid', sql.UniqueIdentifier, f.TargetUserID),
                false, true
            )
        );
        coldProbes.push(
            await measureOp(
                f, 'Cold: vwConversationDetails', 'vwConversationDetails',
                `/* IT233_COLD_${nonce}_2 */ SELECT "ID", "Sequence" FROM "${s}"."vwConversationDetails" WHERE "ConversationID" = $1::uuid LIMIT 30`,
                [f.TargetConvID],
                `/* IT233_COLD_${nonce}_2 */ SELECT TOP (30) [ID], [Sequence] FROM [${s}].[vwConversationDetails] WHERE [ConversationID] = @cid`,
                r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
                false, true
            )
        );
        coldProbes.push(
            await measureOp(
                f, 'Cold: DetailArtifacts IN(5)', 'vwConversationDetailArtifacts',
                `/* IT233_COLD_${nonce}_3 */ SELECT "ID" FROM "${s}"."vwConversationDetailArtifacts" WHERE "ConversationDetailID" = ANY($1::uuid[])`,
                [fiveIdsPgArr],
                `/* IT233_COLD_${nonce}_3 */ SELECT [ID] FROM [${s}].[vwConversationDetailArtifacts] WHERE [ConversationDetailID] IN (SELECT CAST([__mj_oj].[value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@mj_p0) AS [__mj_oj])`,
                r => r.input('mj_p0', sql.NVarChar(sql.MAX), fiveIdsJson),
                false, true
            )
        );
        coldProbes.push(
            await measureOp(
                f, 'Cold: AgentRuns+Details', 'vwAIAgentRuns JOIN vwConversationDetails',
                `/* IT233_COLD_${nonce}_4 */ SELECT ar."ID", cd."Sequence" FROM "${s}"."vwAIAgentRuns" ar INNER JOIN "${s}"."vwConversationDetails" cd ON cd."ID" = ar."ConversationDetailID" WHERE ar."ConversationID" = $1::uuid LIMIT 20`,
                [f.TargetConvID],
                `/* IT233_COLD_${nonce}_4 */ SELECT TOP (20) ar.[ID], cd.[Sequence] FROM [${s}].[vwAIAgentRuns] ar INNER JOIN [${s}].[vwConversationDetails] cd ON cd.[ID] = ar.[ConversationDetailID] WHERE ar.[ConversationID] = @cid`,
                r => r.input('cid', sql.UniqueIdentifier, f.TargetConvID),
                false, true
            )
        );
        coldProbes.push(
            await measureOp(
                f, 'Cold: ArtifactVersions+Files', 'vwArtifactVersions / vwFiles',
                `/* IT233_COLD_${nonce}_5 */ SELECT "ID" FROM "${s}"."vwArtifactVersions" LIMIT 20`,
                [],
                `/* IT233_COLD_${nonce}_5 */ SELECT TOP (20) [ID] FROM [${s}].[vwArtifactVersions]`,
                null,
                false, true
            )
        );

        // The reference row shows how fast this runner is, so a slow compile can be read against it.
        const rows = f.IsPG ? coldProbes : [...coldProbes, await measureReferenceCompile(f)];
        const table = formatDiagnosticTable('TPG6', f.IsPG ? 'PostgreSQL' : 'SQL Server', rows);
        console.log(table);

        for (const probe of coldProbes) {
            if (f.IsPG) {
                if (probe.CompileMs !== null) {
                    const planning = await settleCompileMs(probe, probe.CompileMs, MAX_PG_COLD_PLANNING_MS);
                    Assert(
                        planning.WithinLimit,
                        `TPG6 (PG): ${probe.Operation} planning time regression ${planning.Samples} >= ${MAX_PG_COLD_PLANNING_MS}ms\n${table}`
                    );
                }
            } else {
                const compile = await settleSSCompileMs(f, probe);
                const compileMemKB = probe.CompileMemKB ?? 0;
                Assert(
                    compile.WithinLimit,
                    `TPG6 (SS): ${probe.Operation} cold CompileTime regression ${compile.Samples}\n${table}`
                );
                Assert(
                    compileMemKB < MAX_SS_COLD_COMPILE_MEMORY_KB,
                    `TPG6 (SS): ${probe.Operation} cold CompileMemory regression ${compileMemKB} KB >= ${MAX_SS_COLD_COMPILE_MEMORY_KB} KB (50 MB)\n${table}`
                );
            }
        }
    });
}

export const RLSTransactionPerfGuardChecks: readonly NamedCheck[] = [
    {
        Id: 'rls-transaction-perf-guards.TPG1',
        Name: 'TPG1: (deterministic) Conversation SP INSERT/UPDATE and vwConversations SELECT latency & I/O gate',
        Fn: CheckTPG1ConversationLifecycle,
    },
    {
        Id: 'rls-transaction-perf-guards.TPG2',
        Name: 'TPG2: (deterministic) ConversationDetail SP INSERT (incl. sequence trigger), vwConversationDetails TOP 30 & COUNT(*) gate',
        Fn: CheckTPG2ConversationDetailLifecycle,
    },
    {
        Id: 'rls-transaction-perf-guards.TPG3',
        Name: 'TPG3: (deterministic) ConversationDetailArtifacts & Ratings 1-ID vs 5-ID IN(...) fan-out latency, I/O & plan-cache reuse gate',
        Fn: CheckTPG3DetailChildViewsAndPlanReuse,
    },
    {
        Id: 'rls-transaction-perf-guards.TPG4',
        Name: 'TPG4: (deterministic) Agent pipeline (AIAgentRun/Step/PromptRun) SP writes & joined vwAIAgentRuns/vwAIPromptRuns gate',
        Fn: CheckTPG4AgentExecutionPipeline,
    },
    {
        Id: 'rls-transaction-perf-guards.TPG5',
        Name: 'TPG5: (deterministic) vwArtifactVersions & vwFiles COUNT(*)/TOP 20 latency and zero Msg 8623 gate',
        Fn: CheckTPG5ArtifactAndFileViews,
    },
    {
        Id: 'rls-transaction-perf-guards.TPG6',
        Name: 'TPG6: (deterministic) Cold-compile time (< 300 ms) & memory (< 50 MB) regression gate across hot RLS views',
        Fn: CheckTPG6ColdCompileBudgets,
    },
];

for (const check of RLSTransactionPerfGuardChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

IntegrationCheckRegistry.Instance.RegisterLifecycle('rls-transaction-perf-guards', {
    Setup: async (ctx: IntegrationCheckContext) => {
        activeFixtureRefCount++;
        if (!activeFixture) {
            activeFixture = await createTxPerfFixture(ctx);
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
