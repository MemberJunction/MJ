/**
 * Tier 2 Live PostgreSQL 17 Edge-Case Execution Suite.
 *
 * Converts representative T-SQL edge cases through BOTH the legacy rule-based
 * pipeline (`ConvertFile`) and the split/AST pipeline (`ConvertMigration` +
 * `MJPostgresTranspiler`), executes the generated PostgreSQL on a live
 * PostgreSQL 17 server, and asserts exact runtime semantics.
 *
 * Gated by `PG_LIVE_TEST_URL` so default unit CI runs skip cleanly when a live
 * PostgreSQL instance is not configured. Each test creates its own isolated
 * schema and `afterAll` cleans up all scratch schemas and roles.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import { MJPostgresTranspiler } from '@memberjunction/sqlglot-ts';
import { ConvertFile } from '../rules/BatchConverter.js';
import { GetTSQLToPostgresRules } from '../rules/TSQLToPostgresRules.js';
import { ConvertMigration } from '../MigrationConverter.js';

// ---------------------------------------------------------------------------
// Configuration & Types
// ---------------------------------------------------------------------------

const PG_URL = process.env.PG_LIVE_TEST_URL;
const SQLGLOT_PYTHON = process.env.MJ_SQLGLOT_PYTHON;

interface PgDatabaseError {
  code?: string;
  message?: string;
  constraint?: string;
}

interface UsageFactRow {
  PromptRunID: string;
  RunAtUTC: string;
  HourBucket: string;
  DayBucket: string;
  SourceKind: string;
}

interface OffsetResultRow {
  Plus0530: string;
  Minus0700: string;
}

interface DateDiffRow {
  DayDiff: number;
}

interface ColumnInfoRow {
  column_name: string;
  data_type: string;
  character_maximum_length: number | null;
  is_nullable: string;
}

interface ViewRow {
  ID: number;
  Name: string;
  Extra?: string;
}

interface PrivilegeRow {
  v1_select: boolean;
  v1_select_grantable: boolean;
  v2_select: boolean;
  v1_public_select: boolean;
  fn_execute: boolean;
}

interface ConstraintRow {
  conname: string;
}

interface ConversationRow {
  ID: string;
  TypeID: string;
}

interface WidgetRow {
  Name: string;
}

interface LiteralRow {
  TypeName: string;
  DefaultSpec: string;
}

interface CountRow {
  cnt: string;
}

interface TableExistsRow {
  exists: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getPgErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as PgDatabaseError).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function getPgErrorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const message = (err as PgDatabaseError).message;
    return typeof message === 'string' ? message : '';
  }
  return '';
}

async function expectPgErrorCode(
  fn: () => Promise<unknown>,
  expectedCode: string,
  messagePattern?: RegExp,
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err: unknown) {
    caught = err;
  }
  expect(caught, `Expected PostgreSQL SQLSTATE ${expectedCode} but query succeeded`).toBeDefined();
  expect(getPgErrorCode(caught)).toBe(expectedCode);
  if (messagePattern) {
    expect(getPgErrorMessage(caught)).toMatch(messagePattern);
  }
}

function convertLegacy(tsql: string, schema: string): string {
  const result = ConvertFile({
    Source: tsql,
    SourceIsFile: false,
    Rules: GetTSQLToPostgresRules(),
    Schema: schema,
    IncludeHeader: false,
  });
  return result.OutputSQL;
}

async function convertSplitAst(
  tsql: string,
  fileName: string,
  transpiler: MJPostgresTranspiler,
  schema: string,
  coreSchema: string = schema,
): Promise<string> {
  const result = await ConvertMigration(tsql, fileName, {
    transpiler,
    schema,
    coreSchema,
    includeHeader: false,
  });
  expect(
    result.unhandled,
    `Unexpected unhandled statements in ${fileName}: ${JSON.stringify(result.unhandled)}`,
  ).toEqual([]);
  expect(result.status).toBe('converted');
  return result.pgSQL;
}

// ---------------------------------------------------------------------------
// Shared Fixtures
// ---------------------------------------------------------------------------

const VW_AI_USAGE_FACTS_TSQL = `
CREATE OR ALTER VIEW [\${flyway:defaultSchema}].[vwAIUsageFacts]
AS
SELECT
    p.[ID] AS [PromptRunID],
    ar.[AgentRunID],
    p.[ParentID] AS [ParentPromptRunID],
    p.[RunAt],
    CAST(SWITCHOFFSET(p.[RunAt], '+00:00') AS DATETIME2(7)) AS [RunAtUTC],
    DATEADD(hour,
            DATEDIFF(hour, CAST('2000-01-01' AS DATETIME2(0)), CAST(SWITCHOFFSET(p.[RunAt], '+00:00') AS DATETIME2(7))),
            CAST('2000-01-01' AS DATETIME2(0))) AS [HourBucket],
    CAST(CAST(SWITCHOFFSET(p.[RunAt], '+00:00') AS DATETIME2(7)) AS DATE) AS [DayBucket],
    p.[PromptID],
    p.[ModelID],
    p.[VendorID],
    p.[AgentID],
    p.[ConfigurationID],
    COALESCE(p.[UserID], r.[UserID]) AS [UserID],
    r.[ConversationID],
    r.[PrimaryScopeEntityID],
    r.[PrimaryScopeRecordID],
    r.[CompanyID],
    p.[UsageTypeID],
    p.[RunType],
    p.[Status],
    p.[Success],
    CASE
        WHEN p.[TestRunID] IS NOT NULL OR r.[TestRunID] IS NOT NULL THEN 'Test'
        WHEN r.[ScheduledJobRunID] IS NOT NULL THEN 'Scheduled'
        WHEN r.[ConversationID] IS NOT NULL THEN 'Conversation'
        WHEN ar.[AgentRunID] IS NOT NULL THEN 'Agent'
        ELSE 'Direct'
    END AS [SourceKind],
    p.[TokensPrompt],
    p.[TokensCompletion],
    p.[TokensCacheRead],
    p.[TokensCacheWrite],
    p.[InputUnitsUsed],
    p.[OutputUnitsUsed],
    p.[Cost] AS [OwnCost],
    p.[CostCurrency],
    p.[ExecutionTimeMS],
    p.[QueueTime],
    p.[PromptTime],
    p.[CompletionTime],
    p.[FirstTokenTime],
    p.[FailoverAttempts],
    CASE WHEN p.[Cost] IS NOT NULL THEN 1 ELSE 0 END AS [IsPriced],
    CASE WHEN p.[RunType] = 'ParallelParent' THEN 1 ELSE 0 END AS [IsParallelParent],
    CASE WHEN p.[UsageTypeID] IS NOT NULL AND p.[InputUnitsUsed] IS NULL AND p.[OutputUnitsUsed] IS NULL THEN 1 ELSE 0 END AS [IsUnmeasured],
    CASE WHEN p.[CompletedAt] IS NOT NULL THEN 1 ELSE 0 END AS [IsCompleted]
FROM [\${flyway:defaultSchema}].[vwAIPromptRuns] p
LEFT JOIN [\${flyway:defaultSchema}].[vwAIPromptRuns] pp ON pp.[ID] = p.[ParentID]
OUTER APPLY (
    SELECT TOP 1 st.[AgentRunID]
    FROM [\${flyway:defaultSchema}].[vwAIAgentRunSteps] st
    WHERE st.[TargetLogID] = p.[ID]
    ORDER BY st.[StartedAt], st.[ID]
) s0
OUTER APPLY (
    SELECT TOP 1 st.[AgentRunID]
    FROM [\${flyway:defaultSchema}].[vwAIAgentRunSteps] st
    WHERE s0.[AgentRunID] IS NULL AND st.[TargetLogID] = p.[ParentID]
    ORDER BY st.[StartedAt], st.[ID]
) s1
OUTER APPLY (
    SELECT TOP 1 st.[AgentRunID]
    FROM [\${flyway:defaultSchema}].[vwAIAgentRunSteps] st
    WHERE s0.[AgentRunID] IS NULL AND s1.[AgentRunID] IS NULL AND st.[TargetLogID] = pp.[ParentID]
    ORDER BY st.[StartedAt], st.[ID]
) s2
CROSS APPLY (SELECT COALESCE(s0.[AgentRunID], s1.[AgentRunID], s2.[AgentRunID]) AS [AgentRunID]) ar
LEFT JOIN [\${flyway:defaultSchema}].[vwAIAgentRuns] r ON r.[ID] = ar.[AgentRunID];
GO
`;

interface TimezoneSample {
  id: string;
  input: string;
  expectedUtc: string;
  expectedHour: string;
  expectedDay: string;
}

const TIMEZONE_SAMPLES: readonly TimezoneSample[] = [
  {
    id: '11111111-1111-1111-1111-111111111101',
    input: '2026-06-15T14:37:22+00:00',
    expectedUtc: '2026-06-15 14:37:22',
    expectedHour: '2026-06-15 14:00:00',
    expectedDay: '2026-06-15',
  },
  {
    // +05:30 crosses backward into the previous UTC day
    id: '11111111-1111-1111-1111-111111111102',
    input: '2026-06-15T01:15:00+05:30',
    expectedUtc: '2026-06-14 19:45:00',
    expectedHour: '2026-06-14 19:00:00',
    expectedDay: '2026-06-14',
  },
  {
    // -07:00 crosses forward into the next UTC day
    id: '11111111-1111-1111-1111-111111111103',
    input: '2026-06-15T22:45:00-07:00',
    expectedUtc: '2026-06-16 05:45:00',
    expectedHour: '2026-06-16 05:00:00',
    expectedDay: '2026-06-16',
  },
  {
    // US DST spring-forward boundary (-06:00)
    id: '11111111-1111-1111-1111-111111111104',
    input: '2026-03-08T02:30:00-06:00',
    expectedUtc: '2026-03-08 08:30:00',
    expectedHour: '2026-03-08 08:00:00',
    expectedDay: '2026-03-08',
  },
  {
    // US DST spring-forward boundary (-05:00, identical UTC instant)
    id: '11111111-1111-1111-1111-111111111105',
    input: '2026-03-08T03:30:00-05:00',
    expectedUtc: '2026-03-08 08:30:00',
    expectedHour: '2026-03-08 08:00:00',
    expectedDay: '2026-03-08',
  },
  {
    // Year-end midnight boundary in UTC
    id: '11111111-1111-1111-1111-111111111106',
    input: '2026-12-31T23:59:59+00:00',
    expectedUtc: '2026-12-31 23:59:59',
    expectedHour: '2026-12-31 23:00:00',
    expectedDay: '2026-12-31',
  },
  {
    // Year-end midnight boundary crossing into 2027 UTC
    id: '11111111-1111-1111-1111-111111111107',
    input: '2026-12-31T23:59:59-02:00',
    expectedUtc: '2027-01-01 01:59:59',
    expectedHour: '2027-01-01 01:00:00',
    expectedDay: '2027-01-01',
  },
];

// ---------------------------------------------------------------------------
// Live Suite
// ---------------------------------------------------------------------------

describe.skipIf(!PG_URL)('Live PostgreSQL 17 Edge-Case Execution Suite', () => {
  let client: Client;
  let transpiler: MJPostgresTranspiler;
  const createdSchemas = new Set<string>();
  const createdRoles = new Set<string>();

  async function resetSchema(schemaIdent: string, quoted: boolean = false): Promise<void> {
    const ddlName = quoted ? `"${schemaIdent}"` : schemaIdent;
    createdSchemas.add(ddlName);
    await client.query(`DROP SCHEMA IF EXISTS ${ddlName} CASCADE`);
    await client.query(`CREATE SCHEMA ${ddlName}`);
  }

  async function setupAIUsageBackingObjects(schema: string): Promise<void> {
    await client.query(`
      CREATE TABLE ${schema}."AIPromptRun" (
        "ID" UUID PRIMARY KEY,
        "ParentID" UUID NULL,
        "RunAt" TIMESTAMPTZ NOT NULL,
        "PromptID" UUID NULL,
        "ModelID" UUID NULL,
        "VendorID" UUID NULL,
        "AgentID" UUID NULL,
        "ConfigurationID" UUID NULL,
        "UserID" UUID NULL,
        "UsageTypeID" UUID NULL,
        "RunType" VARCHAR(50) NULL,
        "Status" VARCHAR(50) NULL,
        "Success" BOOLEAN NULL,
        "TestRunID" UUID NULL,
        "TokensPrompt" INTEGER NULL,
        "TokensCompletion" INTEGER NULL,
        "TokensCacheRead" INTEGER NULL,
        "TokensCacheWrite" INTEGER NULL,
        "InputUnitsUsed" NUMERIC(18, 4) NULL,
        "OutputUnitsUsed" NUMERIC(18, 4) NULL,
        "Cost" NUMERIC(18, 8) NULL,
        "CostCurrency" VARCHAR(10) NULL,
        "ExecutionTimeMS" INTEGER NULL,
        "QueueTime" INTEGER NULL,
        "PromptTime" INTEGER NULL,
        "CompletionTime" INTEGER NULL,
        "FirstTokenTime" INTEGER NULL,
        "FailoverAttempts" INTEGER NULL,
        "CompletedAt" TIMESTAMPTZ NULL
      );

      CREATE TABLE ${schema}."AIAgentRunStep" (
        "ID" UUID PRIMARY KEY,
        "AgentRunID" UUID NOT NULL,
        "TargetLogID" UUID NULL,
        "StartedAt" TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE ${schema}."AIAgentRun" (
        "ID" UUID PRIMARY KEY,
        "UserID" UUID NULL,
        "ConversationID" UUID NULL,
        "PrimaryScopeEntityID" UUID NULL,
        "PrimaryScopeRecordID" VARCHAR(255) NULL,
        "CompanyID" UUID NULL,
        "TestRunID" UUID NULL,
        "ScheduledJobRunID" UUID NULL
      );

      CREATE VIEW ${schema}."vwAIPromptRuns" AS SELECT * FROM ${schema}."AIPromptRun";
      CREATE VIEW ${schema}."vwAIAgentRunSteps" AS SELECT * FROM ${schema}."AIAgentRunStep";
      CREATE VIEW ${schema}."vwAIAgentRuns" AS SELECT * FROM ${schema}."AIAgentRun";
    `);

    for (const sample of TIMEZONE_SAMPLES) {
      await client.query(
        `INSERT INTO ${schema}."AIPromptRun" ("ID", "RunAt", "RunType", "Status", "Success")
         VALUES ($1, $2::timestamptz, 'Chat', 'Completed', TRUE)`,
        [sample.id, sample.input],
      );
    }
  }

  beforeAll(async () => {
    client = new Client({ connectionString: PG_URL });
    await client.connect();
    transpiler = new MJPostgresTranspiler({ pythonPath: SQLGLOT_PYTHON });
  }, 30000);

  afterAll(async () => {
    if (!client) return;
    try {
      for (const schemaDdl of createdSchemas) {
        await client.query(`DROP SCHEMA IF EXISTS ${schemaDdl} CASCADE`);
      }
      for (const roleName of createdRoles) {
        await client.query(`DROP OWNED BY "${roleName}" CASCADE`).catch(() => {});
        await client.query(`DROP ROLE IF EXISTS "${roleName}"`);
      }
    } finally {
      await client.end();
    }
  }, 30000);

  // =========================================================================
  // 1. #7675 — vwAIUsageFacts multi-timezone semantics (legacy & split/AST)
  // =========================================================================
  describe('1. #7675 — vwAIUsageFacts multi-timezone semantics, SWITCHOFFSET, and DATEDIFF(day)', () => {
    async function verifyUsageFactsView(schema: string, convertedViewSql: string): Promise<void> {
      // Force a non-UTC session timezone to prove UTC normalization is timezone-independent
      await client.query(`SET TIME ZONE 'America/Chicago'`);
      try {
        await client.query(convertedViewSql);

        const res = await client.query<UsageFactRow>(`
          SELECT
            "PromptRunID"::text AS "PromptRunID",
            to_char("RunAtUTC", 'YYYY-MM-DD HH24:MI:SS') AS "RunAtUTC",
            to_char("HourBucket", 'YYYY-MM-DD HH24:MI:SS') AS "HourBucket",
            to_char("DayBucket", 'YYYY-MM-DD') AS "DayBucket",
            "SourceKind"
          FROM ${schema}."vwAIUsageFacts"
          ORDER BY "PromptRunID"
        `);

        expect(res.rows).toHaveLength(TIMEZONE_SAMPLES.length);
        const byId = new Map<string, UsageFactRow>(res.rows.map((r) => [r.PromptRunID, r]));

        for (const sample of TIMEZONE_SAMPLES) {
          const row = byId.get(sample.id);
          expect(row, `Missing row for ${sample.input}`).toBeDefined();
          expect(row!.RunAtUTC).toBe(sample.expectedUtc);
          expect(row!.HourBucket).toBe(sample.expectedHour);
          expect(row!.DayBucket).toBe(sample.expectedDay);
          expect(row!.SourceKind).toBe('Direct');
        }
      } finally {
        await client.query(`RESET TIME ZONE`);
      }
    }

    it('legacy path: converts and executes vwAIUsageFacts with exact UTC buckets across timezones', async () => {
      const schema = 'edge_7675_legacy';
      await resetSchema(schema);
      await setupAIUsageBackingObjects(schema);

      const pgSql = convertLegacy(VW_AI_USAGE_FACTS_TSQL, schema);
      await verifyUsageFactsView(schema, pgSql);
    }, 30000);

    it('split/AST path: converts and executes vwAIUsageFacts with exact UTC buckets across timezones', async () => {
      const schema = 'edge_7675_ast';
      await resetSchema(schema);
      await setupAIUsageBackingObjects(schema);

      const pgSql = await convertSplitAst(
        VW_AI_USAGE_FACTS_TSQL,
        'V202612132100__vwAIUsageFacts.sql',
        transpiler,
        schema,
      );
      await verifyUsageFactsView(schema, pgSql);
    }, 30000);

    it('non-zero SWITCHOFFSET (+05:30 and -07:00) avoids PostgreSQL POSIX sign inversion on BOTH paths', async () => {
      const tsql = `
CREATE OR ALTER VIEW [\${flyway:defaultSchema}].[vwOffsetCheck] AS
SELECT
    CAST(SWITCHOFFSET([Ts], '+05:30') AS DATETIME2(0)) AS [Plus0530],
    CAST(SWITCHOFFSET([Ts], '-07:00') AS DATETIME2(0)) AS [Minus0700]
FROM [\${flyway:defaultSchema}].[OffsetSource];
GO
`;
      for (const mode of ['legacy', 'ast'] as const) {
        const schema = `edge_7675_offset_${mode}`;
        await resetSchema(schema);
        await client.query(`
          CREATE TABLE ${schema}."OffsetSource" ("Ts" TIMESTAMPTZ NOT NULL);
          INSERT INTO ${schema}."OffsetSource" ("Ts") VALUES ('2026-06-15T12:00:00+00:00'::timestamptz);
        `);

        const pgSql =
          mode === 'legacy'
            ? convertLegacy(tsql, schema)
            : await convertSplitAst(tsql, `V202612140001__offset_${mode}.sql`, transpiler, schema);

        await client.query(`SET TIME ZONE 'America/Chicago'`);
        try {
          await client.query(pgSql);
          const res = await client.query<OffsetResultRow>(`
            SELECT
              to_char("Plus0530", 'YYYY-MM-DD HH24:MI:SS') AS "Plus0530",
              to_char("Minus0700", 'YYYY-MM-DD HH24:MI:SS') AS "Minus0700"
            FROM ${schema}."vwOffsetCheck"
          `);
          expect(res.rows).toHaveLength(1);
          // 12:00:00 UTC at +05:30 is 17:30:00 (POSIX inversion would wrongly yield 06:30:00)
          expect(res.rows[0].Plus0530).toBe('2026-06-15 17:30:00');
          // 12:00:00 UTC at -07:00 is 05:00:00 (POSIX inversion would wrongly yield 19:00:00)
          expect(res.rows[0].Minus0700).toBe('2026-06-15 05:00:00');
        } finally {
          await client.query(`RESET TIME ZONE`);
        }
      }
    }, 30000);

    it('standalone SWITCHOFFSET outside a wall-clock cast emits SWITCHOFFSET-OUTSIDE-CAST gap on BOTH paths', async () => {
      const tsql = `
CREATE OR ALTER VIEW [\${flyway:defaultSchema}].[vwStandaloneSwitchOffset] AS
SELECT [ts]
FROM [\${flyway:defaultSchema}].[OffsetSource]
WHERE SWITCHOFFSET([ts], '+00:00') = [ts];
GO
`;
      // Legacy path emits NEEDS HAND AUTHORING marker for SWITCHOFFSET-OUTSIDE-CAST
      const legacySql = convertLegacy(tsql, 'edge_7675_outside_legacy');
      expect(legacySql).toContain('NEEDS HAND AUTHORING');
      expect(legacySql).toContain('SWITCHOFFSET-OUTSIDE-CAST');

      // Split/AST path reports explicit SWITCHOFFSET-OUTSIDE-CAST unhandled gap
      const astResult = await ConvertMigration(
        tsql,
        'V202612150001__switchoffset_outside_cast.sql',
        {
          transpiler,
          schema: 'edge_7675_outside_ast',
          coreSchema: 'edge_7675_outside_ast',
          includeHeader: false,
        },
      );
      expect(astResult.unhandled.some((u) => u.kind === 'SWITCHOFFSET-OUTSIDE-CAST')).toBe(true);
    }, 30000);

    it('DATEDIFF(day, ...) crosses calendar midnight boundary and returns 1 on BOTH paths', async () => {
      const tsql = `
CREATE OR ALTER VIEW [\${flyway:defaultSchema}].[vwDateDiffCheck] AS
SELECT DATEDIFF(day, '2026-06-14 23:59:00', '2026-06-15 00:01:00') AS [DayDiff];
GO
`;
      for (const mode of ['legacy', 'ast'] as const) {
        const schema = `edge_7675_datediff_${mode}`;
        await resetSchema(schema);

        const pgSql =
          mode === 'legacy'
            ? convertLegacy(tsql, schema)
            : await convertSplitAst(tsql, `V202612140002__datediff_${mode}.sql`, transpiler, schema);

        await client.query(pgSql);
        const res = await client.query<DateDiffRow>(
          `SELECT "DayDiff"::int AS "DayDiff" FROM ${schema}."vwDateDiffCheck"`,
        );
        expect(res.rows).toHaveLength(1);
        expect(res.rows[0].DayDiff).toBe(1);
      }
    }, 30000);
  });

  // =========================================================================
  // 2. #5539 — ALTER COLUMN widening & nullability (legacy & split/AST)
  // =========================================================================
  describe('2. #5539 — ALTER COLUMN widening, multi-word types, and nullability', () => {
    const ALTER_COLUMN_TSQL = `
ALTER TABLE [\${flyway:defaultSchema}].[T] ALTER COLUMN [Name] NVARCHAR(500) NULL;
GO
ALTER TABLE [\${flyway:defaultSchema}].[T] ALTER COLUMN [Score] FLOAT NOT NULL;
GO
ALTER TABLE [\${flyway:defaultSchema}].[T] ALTER COLUMN [Name] NVARCHAR(1000);
GO
`;

    async function runAlterColumnTest(mode: 'legacy' | 'ast'): Promise<void> {
      const schema = `edge_5539_${mode}`;
      await resetSchema(schema);
      await client.query(`
        CREATE TABLE ${schema}."T" (
          "ID" INTEGER PRIMARY KEY,
          "Name" VARCHAR(100) NOT NULL,
          "Score" INTEGER NOT NULL
        );
      `);

      const pgSql =
        mode === 'legacy'
          ? convertLegacy(ALTER_COLUMN_TSQL, schema)
          : await convertSplitAst(
              ALTER_COLUMN_TSQL,
              `V202612140003__alter_col_${mode}.sql`,
              transpiler,
              schema,
            );

      await client.query(pgSql);

      const cols = await client.query<ColumnInfoRow>(
        `SELECT column_name, data_type, character_maximum_length, is_nullable
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'T'
         ORDER BY column_name`,
        [schema],
      );

      const byName = new Map<string, ColumnInfoRow>(cols.rows.map((c) => [c.column_name, c]));

      const nameCol = byName.get('Name');
      expect(nameCol).toBeDefined();
      expect(nameCol!.character_maximum_length).toBe(1000);
      expect(nameCol!.is_nullable).toBe('YES');

      const scoreCol = byName.get('Score');
      expect(scoreCol).toBeDefined();
      expect(scoreCol!.data_type).toBe('double precision');
      expect(scoreCol!.is_nullable).toBe('NO');

      // Runtime verification: NULL Name succeeds, NULL Score rejects with 23502
      await client.query(`INSERT INTO ${schema}."T" ("ID", "Name", "Score") VALUES (1, NULL, 98.75)`);
      await expectPgErrorCode(
        () => client.query(`INSERT INTO ${schema}."T" ("ID", "Name", "Score") VALUES (2, 'Valid', NULL)`),
        '23502',
      );
    }

    it('legacy path: widens VARCHAR, converts FLOAT to DOUBLE PRECISION NOT NULL, and defaults omitted nullability to NULL', async () => {
      await runAlterColumnTest('legacy');
    }, 30000);

    it('split/AST path: widens VARCHAR, converts FLOAT to DOUBLE PRECISION NOT NULL, and defaults omitted nullability to NULL', async () => {
      await runAlterColumnTest('ast');
    }, 30000);
  });

  // =========================================================================
  // 3. #5835 — ViewRule 42P16 rebuild preserving views, functions, and grants
  // =========================================================================
  describe('3. #5835 — ViewRule 42P16 rebuild preserving dependent views, RETURNS SETOF functions, and grants', () => {
    it('legacy path: drops & recreates v1 on 42P16 while restoring v2, v3, f_get_v1(), and all grants', async () => {
      const schema = 'edge_5835_legacy';
      const role = 'pgconv_test_role';
      await resetSchema(schema);

      createdRoles.add(role);
      await client.query(`DROP OWNED BY "${role}" CASCADE`).catch(() => {});
      await client.query(`DROP ROLE IF EXISTS "${role}"`);
      await client.query(`CREATE ROLE "${role}"`);
      await client.query(`GRANT USAGE ON SCHEMA ${schema} TO "${role}"`);

      await client.query(`
        CREATE TABLE ${schema}."t" (
          "ID" INTEGER PRIMARY KEY,
          "Name" VARCHAR(100) NOT NULL,
          "Extra" VARCHAR(100) NOT NULL
        );
        INSERT INTO ${schema}."t" ("ID", "Name", "Extra") VALUES (1, 'Alpha', 'Bonus');

        CREATE VIEW ${schema}."v1" AS
          SELECT "ID", "Name" FROM ${schema}."t";

        CREATE VIEW ${schema}."v2" AS
          SELECT "ID", "Name" FROM ${schema}."v1";

        CREATE VIEW ${schema}."v3" AS
          SELECT "ID", "Name" FROM ${schema}."v2";

        CREATE FUNCTION ${schema}."f_get_v1"()
        RETURNS SETOF ${schema}."v1"
        LANGUAGE sql
        AS $$
          SELECT * FROM ${schema}."v1";
        $$;

        GRANT SELECT ON ${schema}."v1" TO "${role}" WITH GRANT OPTION;
        GRANT SELECT ON ${schema}."v2" TO "${role}";
        GRANT SELECT ON ${schema}."v1" TO PUBLIC;
        GRANT EXECUTE ON FUNCTION ${schema}."f_get_v1"() TO "${role}";
      `);

      // Reorder columns and add Extra -> forces PG SQLSTATE 42P16 (invalid_table_definition)
      const alterViewTSQL = `
CREATE OR ALTER VIEW [\${flyway:defaultSchema}].[v1] AS
SELECT [Name], [ID], [Extra] FROM [\${flyway:defaultSchema}].[t];
GO
`;
      const pgSql = convertLegacy(alterViewTSQL, schema);
      await client.query(pgSql);

      // Verify v1, v2, v3 all exist and return expected rows
      const v1Rows = await client.query<ViewRow>(`SELECT "ID", "Name", "Extra" FROM ${schema}."v1"`);
      expect(v1Rows.rows).toEqual([{ ID: 1, Name: 'Alpha', Extra: 'Bonus' }]);

      const v2Rows = await client.query<ViewRow>(`SELECT "ID", "Name" FROM ${schema}."v2"`);
      expect(v2Rows.rows).toEqual([{ ID: 1, Name: 'Alpha' }]);

      const v3Rows = await client.query<ViewRow>(`SELECT "ID", "Name" FROM ${schema}."v3"`);
      expect(v3Rows.rows).toEqual([{ ID: 1, Name: 'Alpha' }]);

      // Verify RETURNS SETOF v1 function still executes and reflects updated view shape
      const fnRows = await client.query<ViewRow>(`SELECT "ID", "Name", "Extra" FROM ${schema}."f_get_v1"()`);
      expect(fnRows.rows).toEqual([{ ID: 1, Name: 'Alpha', Extra: 'Bonus' }]);

      // Verify all grants (including PUBLIC and WITH GRANT OPTION) were restored
      const privs = await client.query<PrivilegeRow>(`
        SELECT
          has_table_privilege('${role}', '${schema}."v1"', 'SELECT') AS v1_select,
          has_table_privilege('${role}', '${schema}."v1"', 'SELECT WITH GRANT OPTION') AS v1_select_grantable,
          has_table_privilege('${role}', '${schema}."v2"', 'SELECT') AS v2_select,
          has_table_privilege('public', '${schema}."v1"', 'SELECT') AS v1_public_select,
          has_function_privilege('${role}', '${schema}."f_get_v1"()', 'EXECUTE') AS fn_execute
      `);
      expect(privs.rows[0]).toEqual({
        v1_select: true,
        v1_select_grantable: true,
        v2_select: true,
        v1_public_select: true,
        fn_execute: true,
      });
    }, 30000);
  });

  // =========================================================================
  // 4. #5194 — UNIQUE NULLS NOT DISTINCT duplicate rejection (legacy & split/AST)
  // =========================================================================
  describe('4. #5194 — UNIQUE NULLS NOT DISTINCT duplicate rejection', () => {
    const UNIQUE_INDEX_TSQL = `
CREATE TABLE [\${flyway:defaultSchema}].[T] (
    [ID] INT NOT NULL PRIMARY KEY,
    [K] NVARCHAR(50) NOT NULL,
    [Opt1] NVARCHAR(50) NULL,
    [Opt2] NVARCHAR(50) NULL,
    [Extra] NVARCHAR(50) NULL,
    [IsActive] BIT NOT NULL DEFAULT 1,
    [Email] NVARCHAR(255) UNIQUE
);
GO
CREATE UNIQUE INDEX [UX_1] ON [\${flyway:defaultSchema}].[T] ([K], [Opt1], [Opt2]);
GO
CREATE UNIQUE INDEX [UX_2] ON [\${flyway:defaultSchema}].[T] ([K], [Opt1]) INCLUDE ([Extra]) WHERE [IsActive] = 1;
GO
CREATE UNIQUE INDEX [UX_3] ON [\${flyway:defaultSchema}].[T] (LOWER([Email]));
GO
`;

    async function runUniqueNullsTest(mode: 'legacy' | 'ast'): Promise<void> {
      const schema = `edge_5194_${mode}`;
      await resetSchema(schema);

      const pgSql =
        mode === 'legacy'
          ? convertLegacy(UNIQUE_INDEX_TSQL, schema)
          : await convertSplitAst(
              UNIQUE_INDEX_TSQL,
              `V202612140004__unique_nulls_${mode}.sql`,
              transpiler,
              schema,
            );

      await client.query(pgSql);

      // 1. Plain composite index UX_1: duplicate (k1, NULL, NULL) rejected with 23505
      await client.query(
        `INSERT INTO ${schema}."T" ("ID", "K", "Opt1", "Opt2", "Extra", "IsActive", "Email")
         VALUES (1, 'k1', NULL, NULL, 'e1', FALSE, 'user1@example.test')`,
      );
      await expectPgErrorCode(
        () =>
          client.query(
            `INSERT INTO ${schema}."T" ("ID", "K", "Opt1", "Opt2", "Extra", "IsActive", "Email")
             VALUES (2, 'k1', NULL, NULL, 'e2', FALSE, 'user2@example.test')`,
          ),
        '23505',
      );

      // 2. Filtered INCLUDE index UX_2: duplicate active (k2, NULL) rejected with 23505
      await client.query(
        `INSERT INTO ${schema}."T" ("ID", "K", "Opt1", "Opt2", "Extra", "IsActive", "Email")
         VALUES (3, 'k2', NULL, 'o1', 'e1', TRUE, 'user3@example.test')`,
      );
      await expectPgErrorCode(
        () =>
          client.query(
            `INSERT INTO ${schema}."T" ("ID", "K", "Opt1", "Opt2", "Extra", "IsActive", "Email")
             VALUES (4, 'k2', NULL, 'o2', 'e2', TRUE, 'user4@example.test')`,
          ),
        '23505',
      );

      // 3. Expression index UX_3 (LOWER(Email)): case-insensitive duplicate rejected with 23505
      await client.query(
        `INSERT INTO ${schema}."T" ("ID", "K", "Opt1", "Opt2", "Extra", "IsActive", "Email")
         VALUES (5, 'k3', 'a', 'b', 'e1', FALSE, 'Case@Example.Test')`,
      );
      await expectPgErrorCode(
        () =>
          client.query(
            `INSERT INTO ${schema}."T" ("ID", "K", "Opt1", "Opt2", "Extra", "IsActive", "Email")
             VALUES (6, 'k4', 'a', 'b', 'e2', FALSE, 'case@example.test')`,
          ),
        '23505',
      );

      // 4. Inline UNIQUE on Email + expression index UX_3: second NULL Email rejected with 23505
      await client.query(
        `INSERT INTO ${schema}."T" ("ID", "K", "Opt1", "Opt2", "Extra", "IsActive", "Email")
         VALUES (7, 'k5', 'a', 'b', 'e1', FALSE, NULL)`,
      );
      await expectPgErrorCode(
        () =>
          client.query(
            `INSERT INTO ${schema}."T" ("ID", "K", "Opt1", "Opt2", "Extra", "IsActive", "Email")
             VALUES (8, 'k6', 'a', 'b', 'e2', FALSE, NULL)`,
          ),
        '23505',
      );
    }

    it('legacy path: enforces NULLS NOT DISTINCT on composite, INCLUDE+WHERE, expression, and inline UNIQUE', async () => {
      await runUniqueNullsTest('legacy');
    }, 30000);

    it('split/AST path: enforces NULLS NOT DISTINCT on composite, INCLUDE+WHERE, expression, and inline UNIQUE', async () => {
      await runUniqueNullsTest('ast');
    }, 30000);
  });

  // =========================================================================
  // 5. #6252 Item 4 — Lowercase ck_* baseline constraint drop (legacy & split/AST)
  // =========================================================================
  describe('5. #6252 item 4 — Lowercase ck_* baseline CHECK constraint drop', () => {
    const DROP_CK_TSQL = `
ALTER TABLE [\${flyway:defaultSchema}].[T] DROP CONSTRAINT [CK_Test_Status];
GO
IF EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE name = 'CK_Test_Guarded'
      AND parent_object_id = OBJECT_ID('[\${flyway:defaultSchema}].[T]')
)
BEGIN
    ALTER TABLE [\${flyway:defaultSchema}].[T] DROP CONSTRAINT [CK_Test_Guarded];
END
GO
`;

    async function runLowercaseCheckDropTest(mode: 'legacy' | 'ast'): Promise<void> {
      const schema = `edge_6252_4_${mode}`;
      await resetSchema(schema);
      await client.query(`
        CREATE TABLE ${schema}."T" (
          "ID" INTEGER PRIMARY KEY,
          "Status" VARCHAR(20) NOT NULL,
          CONSTRAINT ck_test_status CHECK ("Status" IN ('A', 'B')),
          CONSTRAINT ck_test_guarded CHECK ("Status" <> 'Z')
        );
      `);

      // Sanity check: constraint actively rejects 'C' before drop
      await expectPgErrorCode(
        () => client.query(`INSERT INTO ${schema}."T" ("ID", "Status") VALUES (1, 'C')`),
        '23514',
      );

      const pgSql =
        mode === 'legacy'
          ? convertLegacy(DROP_CK_TSQL, schema)
          : await convertSplitAst(
              DROP_CK_TSQL,
              `V202612140005__drop_ck_${mode}.sql`,
              transpiler,
              schema,
            );

      await client.query(pgSql);

      // Verify both lowercase constraints are completely gone in pg_constraint
      const remaining = await client.query<ConstraintRow>(
        `SELECT conname
         FROM pg_catalog.pg_constraint
         WHERE conrelid = to_regclass($1)
           AND contype = 'c'`,
        [`${schema}."T"`],
      );
      expect(remaining.rows).toEqual([]);

      // Inserting previously blocked values now succeeds
      await client.query(`INSERT INTO ${schema}."T" ("ID", "Status") VALUES (1, 'C'), (2, 'Z')`);
    }

    it('legacy path: drops unquoted lowercase ck_* constraints via direct and guarded DROP CONSTRAINT', async () => {
      await runLowercaseCheckDropTest('legacy');
    }, 30000);

    it('split/AST path: drops unquoted lowercase ck_* constraints via direct and guarded DROP CONSTRAINT', async () => {
      await runLowercaseCheckDropTest('ast');
    }, 30000);
  });

  // =========================================================================
  // 5b. #6252 Item 4 — Unguarded mixed-case DROP CONSTRAINT raises when neither spelling exists
  // =========================================================================
  describe('5b. #6252 item 4 — Unguarded mixed-case DROP CONSTRAINT raises when neither spelling exists', () => {
    const UNGUARDED_DROP_TSQL = `
ALTER TABLE [\${flyway:defaultSchema}].[T] DROP CONSTRAINT [CK_Test_Status];
GO
`;

    async function runUnguardedMixedCaseDropTest(mode: 'legacy' | 'ast'): Promise<void> {
      const schema = `edge_6252_4b_${mode}`;
      await resetSchema(schema);

      const pgSql =
        mode === 'legacy'
          ? convertLegacy(UNGUARDED_DROP_TSQL, schema)
          : await convertSplitAst(
              UNGUARDED_DROP_TSQL,
              `V202612150005__unguarded_drop_ck_${mode}.sql`,
              transpiler,
              schema,
            );

      // (a) Table has exact mixed-case "CK_Test_Status" -> drops cleanly
      await client.query(`
        CREATE TABLE ${schema}."T" (
          "ID" INTEGER PRIMARY KEY,
          "Status" VARCHAR(20) NOT NULL,
          CONSTRAINT "CK_Test_Status" CHECK ("Status" IN ('A', 'B'))
        );
      `);
      await client.query(pgSql);
      const afterExact = await client.query<ConstraintRow>(
        `SELECT conname FROM pg_catalog.pg_constraint WHERE conrelid = to_regclass($1) AND contype = 'c'`,
        [`${schema}."T"`],
      );
      expect(afterExact.rows).toEqual([]);
      await client.query(`INSERT INTO ${schema}."T" ("ID", "Status") VALUES (1, 'C')`);

      // (b) Table has folded lowercase ck_test_status -> drops cleanly
      await client.query(`
        DROP TABLE ${schema}."T";
        CREATE TABLE ${schema}."T" (
          "ID" INTEGER PRIMARY KEY,
          "Status" VARCHAR(20) NOT NULL,
          CONSTRAINT ck_test_status CHECK ("Status" IN ('A', 'B'))
        );
      `);
      await client.query(pgSql);
      const afterLower = await client.query<ConstraintRow>(
        `SELECT conname FROM pg_catalog.pg_constraint WHERE conrelid = to_regclass($1) AND contype = 'c'`,
        [`${schema}."T"`],
      );
      expect(afterLower.rows).toEqual([]);
      await client.query(`INSERT INTO ${schema}."T" ("ID", "Status") VALUES (1, 'C')`);

      // (c) Table has a THIRD constraint name "ck_third_name" (neither spelling exists) -> raises P0001
      await client.query(`
        DROP TABLE ${schema}."T";
        CREATE TABLE ${schema}."T" (
          "ID" INTEGER PRIMARY KEY,
          "Status" VARCHAR(20) NOT NULL,
          CONSTRAINT "ck_third_name" CHECK ("Status" IN ('A', 'B'))
        );
      `);
      await expectPgErrorCode(() => client.query(pgSql), 'P0001', /does not exist/i);

      // The unrelated third constraint remains intact
      const afterThird = await client.query<ConstraintRow>(
        `SELECT conname FROM pg_catalog.pg_constraint WHERE conrelid = to_regclass($1) AND contype = 'c'`,
        [`${schema}."T"`],
      );
      expect(afterThird.rows).toEqual([{ conname: 'ck_third_name' }]);
    }

    it('legacy path: drops exact or folded spelling and raises P0001 when neither exists', async () => {
      await runUnguardedMixedCaseDropTest('legacy');
    }, 30000);

    it('split/AST path: drops exact or folded spelling and raises P0001 when neither exists', async () => {
      await runUnguardedMixedCaseDropTest('ast');
    }, 30000);
  });

  // =========================================================================
  // 6. #6538 — UPDATE ... FROM LEFT JOIN on populated rows (split/AST)
  // =========================================================================
  describe('6. #6538 — UPDATE ... FROM LEFT JOIN on populated rows', () => {
    it('split/AST path: updates anchored, matched-by-name, matched-by-code, and unmatched rows accurately', async () => {
      const schema = 'edge_6538_ast';
      await resetSchema(schema);

      const ANCHOR_TYPE_ID = '17e6a105-ae51-43a2-9d56-290bc8d1d6bb';
      const DEFAULT_TYPE_ID = '7f81ff57-c5a8-464d-b3b4-35a4fcf10717';
      const SUPPORT_TYPE_ID = '22222222-2222-2222-2222-222222222201';
      const SALES_TYPE_ID = '22222222-2222-2222-2222-222222222202';

      const ROW_ANCHORED = '33333333-3333-3333-3333-333333333301';
      const ROW_MATCH_NAME = '33333333-3333-3333-3333-333333333302';
      const ROW_MATCH_CODE = '33333333-3333-3333-3333-333333333303';
      const ROW_UNMATCHED = '33333333-3333-3333-3333-333333333304';

      await client.query(`
        CREATE TABLE ${schema}."ConversationType" (
          "ID" UUID PRIMARY KEY,
          "Name" VARCHAR(100) NOT NULL,
          "Code" VARCHAR(50) NOT NULL
        );

        CREATE TABLE ${schema}."Conversation" (
          "ID" UUID PRIMARY KEY,
          "AnchorType" VARCHAR(50) NULL,
          "Type" VARCHAR(100) NULL
        );

        INSERT INTO ${schema}."ConversationType" ("ID", "Name", "Code") VALUES
          ('${SUPPORT_TYPE_ID}', 'Support', 'SUPPORT'),
          ('${SALES_TYPE_ID}', 'Sales Desk', 'SALES_TEAM');

        INSERT INTO ${schema}."Conversation" ("ID", "AnchorType", "Type") VALUES
          ('${ROW_ANCHORED}', 'EntityRecord', 'Support'),
          ('${ROW_MATCH_NAME}', NULL, '  Support  '),
          ('${ROW_MATCH_CODE}', NULL, 'sales-team'),
          ('${ROW_UNMATCHED}', NULL, 'Legacy Unknown');
      `);

      const migrationTSQL = `
ALTER TABLE [\${flyway:defaultSchema}].[Conversation]
ADD [TypeID] UNIQUEIDENTIFIER NULL;
GO

UPDATE c
SET c.[TypeID] = CASE
    WHEN c.[AnchorType] IS NOT NULL THEN '${ANCHOR_TYPE_ID.toUpperCase()}'
    ELSE COALESCE(ctByName.[ID], ctByCode.[ID], '${DEFAULT_TYPE_ID.toUpperCase()}')
END
FROM [\${flyway:defaultSchema}].[Conversation] AS c
LEFT OUTER JOIN [\${flyway:defaultSchema}].[ConversationType] AS ctByName
    ON ctByName.[Name] = LTRIM(RTRIM(c.[Type]))
LEFT OUTER JOIN [\${flyway:defaultSchema}].[ConversationType] AS ctByCode
    ON ctByCode.[Code] = LEFT(UPPER(REPLACE(REPLACE(LTRIM(RTRIM(c.[Type])), N' ', N'_'), N'-', N'_')), 50);
GO

ALTER TABLE [\${flyway:defaultSchema}].[Conversation]
ALTER COLUMN [TypeID] UNIQUEIDENTIFIER NOT NULL;
GO
`;

      const pgSql = await convertSplitAst(
        migrationTSQL,
        'V202611101900__ConversationTypes_Backfill.sql',
        transpiler,
        schema,
      );
      await client.query(pgSql);

      const res = await client.query<ConversationRow>(
        `SELECT "ID"::text AS "ID", "TypeID"::text AS "TypeID"
         FROM ${schema}."Conversation"
         ORDER BY "ID"`,
      );

      const byId = new Map<string, string>(res.rows.map((r) => [r.ID, r.TypeID]));
      expect(byId.get(ROW_ANCHORED)).toBe(ANCHOR_TYPE_ID);
      expect(byId.get(ROW_MATCH_NAME)).toBe(SUPPORT_TYPE_ID);
      expect(byId.get(ROW_MATCH_CODE)).toBe(SALES_TYPE_ID);
      expect(byId.get(ROW_UNMATCHED)).toBe(DEFAULT_TYPE_ID);
    }, 30000);
  });

  // =========================================================================
  // 7. #5567 Item 5 — Inline DECLARE without semicolon + bare IF NOT EXISTS INSERT (legacy)
  // =========================================================================
  describe('7. #5567 item 5 — DECLARE @X = ... + bare IF NOT EXISTS INSERT', () => {
    it('legacy path: inserts row on first run and remains idempotent on second run', async () => {
      const schema = 'edge_5567_5_legacy';
      await resetSchema(schema);
      await client.query(`
        CREATE TABLE ${schema}."Widget" (
          "ID" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          "Name" VARCHAR(100) NOT NULL
        );
      `);

      const tsql = `
DECLARE @Name NVARCHAR(100) = 'DefaultWidget'
IF NOT EXISTS (SELECT 1 FROM [\${flyway:defaultSchema}].[Widget] WHERE [Name] = @Name)
INSERT INTO [\${flyway:defaultSchema}].[Widget] ([Name]) VALUES (@Name)
GO
`;
      const pgSql = convertLegacy(tsql, schema);

      // Run 1: inserts the row
      await client.query(pgSql);
      const firstRun = await client.query<WidgetRow>(`SELECT "Name" FROM ${schema}."Widget"`);
      expect(firstRun.rows).toEqual([{ Name: 'DefaultWidget' }]);

      // Run 2: idempotent, still exactly 1 row
      await client.query(pgSql);
      const secondRun = await client.query<CountRow>(`SELECT COUNT(*)::text AS cnt FROM ${schema}."Widget"`);
      expect(Number(secondRun.rows[0].cnt)).toBe(1);
    }, 30000);
  });

  // =========================================================================
  // 8. #5567 Item 3 — Untouched SQL type names inside string literals (legacy & split/AST)
  // =========================================================================
  describe('8. #5567 item 3 — SQL type names inside string literals remain untouched', () => {
    const LITERAL_INSERT_TSQL = `
INSERT INTO [\${flyway:defaultSchema}].[T] ([TypeName], [DefaultSpec])
VALUES ('nvarchar', 'bit'), ('uniqueidentifier', 'datetime2(7)');
GO
`;

    async function runStringLiteralTest(mode: 'legacy' | 'ast'): Promise<void> {
      const schema = `edge_5567_3_${mode}`;
      await resetSchema(schema);
      await client.query(`
        CREATE TABLE ${schema}."T" (
          "ID" SERIAL PRIMARY KEY,
          "TypeName" TEXT NOT NULL,
          "DefaultSpec" TEXT NOT NULL
        );
      `);

      const pgSql =
        mode === 'legacy'
          ? convertLegacy(LITERAL_INSERT_TSQL, schema)
          : await convertSplitAst(
              LITERAL_INSERT_TSQL,
              `V202612140008__string_literals_${mode}.sql`,
              transpiler,
              schema,
            );

      await client.query(pgSql);

      const res = await client.query<LiteralRow>(
        `SELECT "TypeName", "DefaultSpec" FROM ${schema}."T" ORDER BY "ID"`,
      );
      expect(res.rows).toEqual([
        { TypeName: 'nvarchar', DefaultSpec: 'bit' },
        { TypeName: 'uniqueidentifier', DefaultSpec: 'datetime2(7)' },
      ]);
    }

    it('legacy path: preserves exact SQL Server type names inside string literals', async () => {
      await runStringLiteralTest('legacy');
    }, 30000);

    it('split/AST path: preserves exact SQL Server type names inside string literals', async () => {
      await runStringLiteralTest('ast');
    }, 30000);
  });

  // =========================================================================
  // 9. #6252 Item 5 — Adjacent ALTER TABLE ... ADD without semicolons (legacy)
  // =========================================================================
  describe('9. #6252 item 5 — Adjacent ALTER TABLE ... ADD without semicolons', () => {
    it('legacy path: terminates single-line and multi-line ALTER TABLE statements and executes cleanly', async () => {
      const schema = 'edge_6252_5_legacy';
      await resetSchema(schema);
      await client.query(`
        CREATE TABLE ${schema}."T" (
          "ID" INTEGER PRIMARY KEY
        );
      `);

      const tsql = `
ALTER TABLE [\${flyway:defaultSchema}].[T] ADD [FlagBare] BIT
ALTER TABLE [\${flyway:defaultSchema}].[T] ADD [CountBare] INT
ALTER TABLE [\${flyway:defaultSchema}].[T] ADD [LabelBare] NVARCHAR(500)
ALTER TABLE [\${flyway:defaultSchema}].[T] ADD [RetryCount] INT NOT NULL DEFAULT 0
ALTER TABLE [\${flyway:defaultSchema}].[T] ADD [IsEnabled] BIT NOT NULL DEFAULT 1
ALTER TABLE [\${flyway:defaultSchema}].[T]
    ADD [Note] NVARCHAR(200) NOT NULL DEFAULT '',
        [ExtraText] NVARCHAR(MAX)
ALTER TABLE [\${flyway:defaultSchema}].[T] ADD [FinalCol] INT DEFAULT 0
GO
`;
      const pgSql = convertLegacy(tsql, schema);
      await client.query(pgSql);

      const cols = await client.query<ColumnInfoRow>(
        `SELECT column_name, data_type, character_maximum_length, is_nullable
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'T'`,
        [schema],
      );
      const colNames = new Set(cols.rows.map((c) => c.column_name));

      for (const expected of [
        'FlagBare',
        'CountBare',
        'LabelBare',
        'RetryCount',
        'IsEnabled',
        'Note',
        'ExtraText',
        'FinalCol',
      ]) {
        expect(colNames.has(expected), `Expected column "${expected}" to exist`).toBe(true);
      }
    }, 30000);
  });

  // =========================================================================
  // 10. #7670 — Catalog guards on unquoted mixed-case vs quoted case-preserved schemas (split/AST)
  // =========================================================================
  describe('10. #7670 — Catalog guards on unquoted mixed-case vs quoted case-preserved schemas', () => {
    it('split/AST path: resolves folded unquoted __mj_BizAppsCommon and case-preserved "__mj_UDT" accurately', async () => {
      // Unquoted mixed-case schema -> PostgreSQL folds to __mj_bizappscommon
      await resetSchema('__mj_BizAppsCommon', false);
      // Quoted mixed-case schema -> PostgreSQL preserves exact case "__mj_UDT"
      await resetSchema('__mj_UDT', true);

      await client.query(`
        CREATE TABLE __mj_BizAppsCommon."Person" (
          "ID" INTEGER PRIMARY KEY,
          "FullName" VARCHAR(100) NOT NULL
        );
        CREATE TABLE "__mj_UDT"."Record" (
          "ID" INTEGER PRIMARY KEY
        );
      `);

      // 1. Macro-composed schema (__mj_BizAppsCommon) resolves unquoted -> folds to __mj_bizappscommon:
      //    IF NOT EXISTS (... 'Person' ...) evaluates FALSE -> skips creating ShouldNotBeCreated.
      // 2. Literal mixed-case schema (__mj_UDT) resolves quoted -> matches "__mj_UDT":
      //    IF EXISTS (... 'Record' ...) evaluates TRUE -> executes ALTER TABLE ADD Verified.
      // 3. Also verify sys.columns guards via to_regnamespace subquery on both schemas.
      const guardTSQL = `
IF NOT EXISTS (
    SELECT 1 FROM sys.tables
    WHERE name = 'Person' AND schema_id = SCHEMA_ID('\${mjSchema}_BizAppsCommon')
)
BEGIN
    CREATE TABLE [\${mjSchema}_BizAppsCommon].[ShouldNotBeCreated] ([ID] INT NOT NULL);
END
GO
IF NOT EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID('[\${mjSchema}_BizAppsCommon].[Person]') AND name = 'FullName'
)
BEGIN
    ALTER TABLE [\${mjSchema}_BizAppsCommon].[Person] ADD [ShouldNotBeAdded] INT NULL;
END
GO
IF EXISTS (
    SELECT 1 FROM sys.tables
    WHERE name = 'Record' AND schema_id = SCHEMA_ID('__mj_UDT')
)
BEGIN
    ALTER TABLE [__mj_UDT].[Record] ADD [Verified] INT NULL;
END
GO
IF NOT EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID('[__mj_UDT].[Record]') AND name = 'GuardAddedCol'
)
BEGIN
    ALTER TABLE [__mj_UDT].[Record] ADD [GuardAddedCol] NVARCHAR(50) NULL;
END
GO
`;

      const pgSql = await convertSplitAst(
        guardTSQL,
        'V202612140010__catalog_guards.sql',
        transpiler,
        '__mj_BizAppsCommon',
        '__mj',
      );
      await client.query(pgSql);

      // Unquoted folded schema: IF NOT EXISTS evaluated FALSE -> table & column were NOT created
      const skippedTable = await client.query<TableExistsRow>(
        `SELECT (to_regclass('__mj_bizappscommon."ShouldNotBeCreated"') IS NOT NULL) AS exists`,
      );
      expect(skippedTable.rows[0].exists).toBe(false);

      const personCols = await client.query<ColumnInfoRow>(
        `SELECT column_name, data_type, character_maximum_length, is_nullable
         FROM information_schema.columns
         WHERE table_schema = '__mj_bizappscommon' AND table_name = 'Person'`,
      );
      const personColNames = new Set(personCols.rows.map((c) => c.column_name));
      expect(personColNames.has('FullName')).toBe(true);
      expect(personColNames.has('ShouldNotBeAdded')).toBe(false);

      // Quoted case-preserved schema: IF EXISTS evaluated TRUE & missing column guard evaluated TRUE
      const recordCols = await client.query<ColumnInfoRow>(
        `SELECT column_name, data_type, character_maximum_length, is_nullable
         FROM information_schema.columns
         WHERE table_schema = '__mj_UDT' AND table_name = 'Record'`,
      );
      const recordColNames = new Set(recordCols.rows.map((c) => c.column_name));
      expect(recordColNames.has('Verified')).toBe(true);
      expect(recordColNames.has('GuardAddedCol')).toBe(true);
    }, 30000);
  });

  // =========================================================================
  // 11. #6538 Item 3 — HASHBYTES + CONVERT(VARBINARY) hex digest (split/AST)
  // =========================================================================
  describe('11. #6538 item 3 — HASHBYTES with CONVERT(VARBINARY) executes cleanly on PG 17', () => {
    it('split/AST path: computes exact uppercase SHA-256 hex prefix without CONVERT_TO(bytea) error', async () => {
      const schema = 'edge_6538_hashbytes';
      await resetSchema(schema);
      await client.query(`
        CREATE TABLE ${schema}."Item" (
          "Name" VARCHAR(100) NOT NULL
        );
        INSERT INTO ${schema}."Item" ("Name") VALUES ('Alpha');
      `);

      const tsql = `
CREATE VIEW [\${flyway:defaultSchema}].[vwItemHash] AS
SELECT
    i.[Name],
    UPPER(SUBSTRING(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', CONVERT(VARBINARY(400), LOWER(i.[Name]))), 2), 1, 8)) AS [HashPrefix]
FROM [\${flyway:defaultSchema}].[Item] i;
GO
`;
      const pgSql = await convertSplitAst(
        tsql,
        'V202612140011__hashbytes.sql',
        transpiler,
        schema,
      );
      await client.query(pgSql);

      const res = await client.query<{ Name: string; HashPrefix: string }>(
        `SELECT "Name", "HashPrefix" FROM ${schema}."vwItemHash"`,
      );
      // SHA-256('alpha') = 8ed3f6ad685b959ead7022518e1af76cd816f8e8ec7ccdda1ed4018e8f2223f8
      expect(res.rows).toEqual([{ Name: 'Alpha', HashPrefix: '8ED3F6AD' }]);
    }, 30000);
  });

  // =========================================================================
  // 12. #6479 — Multi-line CodeGen spCreateEntity and spDeleteEntity on live PG 17 (legacy)
  // =========================================================================
  describe('12. #6479 — Real multi-line CodeGen spCreateEntity and spDeleteEntity execute on live PG 17', () => {
    it('legacy path: converts multi-line IF/ELSE/BEGIN and DELETE/@@ROWCOUNT layouts and executes both functions on PG 17', async () => {
      const schema = 'edge_6479_codegen_procs';
      await resetSchema(schema);

      await client.query(`
        CREATE TABLE ${schema}."Entity" (
          "ID" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          "Name" VARCHAR(255) NOT NULL,
          "AllowMultipleSubtypes" BOOLEAN NOT NULL DEFAULT FALSE
        );
        CREATE VIEW ${schema}."vwEntities" AS
          SELECT "ID", "Name", "AllowMultipleSubtypes" FROM ${schema}."Entity";
      `);

      // Mirrors the exact multi-line CodeGen layout in:
      // - migrations/v5/V202602141421__v5.0.x__Add_AllowMultipleSubtypes_to_Entity.sql (spCreateEntity)
      // - migrations/v5/V202602131500__v5.0.x__Entity_Name_Normalization_And_ClassName_Prefix_Fix.sql (spDeleteEntity)
      const tsql = `
CREATE OR ALTER VIEW [\${flyway:defaultSchema}].[vwEntities] AS
SELECT [ID], [Name], [AllowMultipleSubtypes] FROM [\${flyway:defaultSchema}].[Entity];
GO

CREATE PROCEDURE [\${flyway:defaultSchema}].[spCreateEntity]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(255),
    @AllowMultipleSubtypes bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [\${flyway:defaultSchema}].[Entity]
            (
                [ID],
                [Name],
                [AllowMultipleSubtypes]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                ISNULL(@AllowMultipleSubtypes, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [\${flyway:defaultSchema}].[Entity]
            (
                [Name],
                [AllowMultipleSubtypes]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                ISNULL(@AllowMultipleSubtypes, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [\${flyway:defaultSchema}].[vwEntities] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO

CREATE PROCEDURE [\${flyway:defaultSchema}].[spDeleteEntity]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [\${flyway:defaultSchema}].[Entity]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
`;

      const pgSql = convertLegacy(tsql, schema);

      // Structural assertions on generated PL/pgSQL
      expect(pgSql).toContain('CREATE OR REPLACE FUNCTION');
      expect(pgSql).toContain('IF p_ID IS NOT NULL THEN');
      expect(pgSql).not.toMatch(/\bIF\b[^\n]*\n\s*BEGIN\b/i);
      expect(pgSql).not.toMatch(/\bELSE\s*\n\s*BEGIN\b/i);
      expect(pgSql).not.toMatch(/\bEND\s*\n\s*ELSE\b/i);
      expect(pgSql).toMatch(/WHERE\s*\n\s*"ID" = p_ID;\s*\n+\s*GET DIAGNOSTICS _v_row_count = ROW_COUNT;/);

      // Execute generated DDL (view + both CREATE OR REPLACE FUNCTION statements) on live PG 17
      await client.query(pgSql);

      // Invoke spCreateEntity with explicit ID (IF branch)
      const explicitId = '44444444-4444-4444-4444-444444444401';
      const createdExplicit = await client.query<{ ID: string; Name: string; AllowMultipleSubtypes: boolean }>(
        `SELECT "ID"::text AS "ID", "Name", "AllowMultipleSubtypes"
         FROM ${schema}."spCreateEntity"($1::uuid, $2::varchar, $3::boolean)`,
        [explicitId, 'ExplicitEntity', true],
      );
      expect(createdExplicit.rows).toEqual([
        { ID: explicitId, Name: 'ExplicitEntity', AllowMultipleSubtypes: true },
      ]);

      // Invoke spCreateEntity with NULL ID (ELSE branch — DB default UUID & default boolean)
      await client.query(
        `SELECT * FROM ${schema}."spCreateEntity"(NULL::uuid, $1::varchar, NULL::boolean)`,
        ['GeneratedEntity'],
      );
      const insertedDefault = await client.query<{ ID: string; Name: string; AllowMultipleSubtypes: boolean }>(
        `SELECT "ID"::text AS "ID", "Name", "AllowMultipleSubtypes"
         FROM ${schema}."Entity"
         WHERE "Name" = 'GeneratedEntity'`,
      );
      expect(insertedDefault.rows).toHaveLength(1);
      expect(insertedDefault.rows[0].ID).toMatch(/^[0-9a-f-]{36}$/i);
      expect(insertedDefault.rows[0].Name).toBe('GeneratedEntity');
      expect(insertedDefault.rows[0].AllowMultipleSubtypes).toBe(false);

      // Invoke spDeleteEntity on existing row -> returns deleted ID
      const deletedExisting = await client.query<{ _result_id: string | null }>(
        `SELECT "_result_id"::text AS "_result_id" FROM ${schema}."spDeleteEntity"($1::uuid)`,
        [explicitId],
      );
      expect(deletedExisting.rows).toEqual([{ _result_id: explicitId }]);

      // Invoke spDeleteEntity on already-deleted row -> @@ROWCOUNT = 0 branch returns NULL
      const deletedMissing = await client.query<{ _result_id: string | null }>(
        `SELECT "_result_id"::text AS "_result_id" FROM ${schema}."spDeleteEntity"($1::uuid)`,
        [explicitId],
      );
      expect(deletedMissing.rows).toEqual([{ _result_id: null }]);
    }, 30000);
  });

  // =========================================================================
  // 13. #5567 Item 5 — DECLARE @ParentID = (SELECT ...) + IF ... THROW + bare IF NOT EXISTS INSERT
  // =========================================================================
  describe('13. #5567 item 5 — Scalar-subquery DECLARE + IF IS NULL THROW + bare IF NOT EXISTS INSERT', () => {
    const DECLARE_THROW_INSERT_TSQL = `
DECLARE @ParentID UNIQUEIDENTIFIER = (SELECT ID FROM [\${flyway:defaultSchema}].[Application] WHERE Name = N'Orders');
IF @ParentID IS NULL THROW 50000, 'Parent application not found', 1;
IF NOT EXISTS (SELECT 1 FROM [\${flyway:defaultSchema}].[ApplicationEntity] WHERE ApplicationID = @ParentID)
INSERT INTO [\${flyway:defaultSchema}].[ApplicationEntity] (ApplicationID, EntityID) VALUES (@ParentID, '00000000-0000-0000-0000-000000000001');
GO
`;

    it('legacy path: raises when parent row is missing and inserts idempotently when parent row exists', async () => {
      const schema = 'edge_5567_5_throw_legacy';
      await resetSchema(schema);

      await client.query(`
        CREATE TABLE ${schema}."Application" (
          "ID" UUID PRIMARY KEY,
          "Name" VARCHAR(100) NOT NULL
        );
        CREATE TABLE ${schema}."ApplicationEntity" (
          "ID" SERIAL PRIMARY KEY,
          "ApplicationID" UUID NOT NULL,
          "EntityID" UUID NOT NULL
        );
      `);

      const pgSql = convertLegacy(DECLARE_THROW_INSERT_TSQL, schema);

      // Missing parent row -> THROW 50000 raises PG exception 'Parent application not found'
      await expectPgErrorCode(() => client.query(pgSql), 'P0001', /Parent application not found/);

      const beforeInsertCount = await client.query<CountRow>(
        `SELECT COUNT(*)::text AS cnt FROM ${schema}."ApplicationEntity"`,
      );
      expect(Number(beforeInsertCount.rows[0].cnt)).toBe(0);

      // Insert parent row -> first run inserts child row cleanly
      const parentId = '55555555-5555-5555-5555-555555555501';
      await client.query(
        `INSERT INTO ${schema}."Application" ("ID", "Name") VALUES ($1::uuid, 'Orders')`,
        [parentId],
      );

      await client.query(pgSql);
      const firstRun = await client.query<{ ApplicationID: string; EntityID: string }>(
        `SELECT "ApplicationID"::text AS "ApplicationID", "EntityID"::text AS "EntityID"
         FROM ${schema}."ApplicationEntity"`,
      );
      expect(firstRun.rows).toEqual([
        { ApplicationID: parentId, EntityID: '00000000-0000-0000-0000-000000000001' },
      ]);

      // Second run -> idempotent, still exactly 1 row
      await client.query(pgSql);
      const secondRun = await client.query<CountRow>(
        `SELECT COUNT(*)::text AS cnt FROM ${schema}."ApplicationEntity"`,
      );
      expect(Number(secondRun.rows[0].cnt)).toBe(1);
    }, 30000);

    it('split/AST path: reports explicit DECLARE/THROW gaps and emits zero bare (SELECT ...) or raw THROW', async () => {
      const schema = 'edge_5567_5_throw_ast';
      const result = await ConvertMigration(
        DECLARE_THROW_INSERT_TSQL,
        'V202612150013__declare_throw_insert.sql',
        {
          transpiler,
          schema,
          coreSchema: schema,
          includeHeader: false,
        },
      );

      expect(result.unhandled.length).toBeGreaterThan(0);
      const kinds = new Set(result.unhandled.map((u) => u.kind));
      expect(kinds.has('DECLARE') || kinds.has('THROW')).toBe(true);

      // Non-comment SQL lines must never contain an invalid bare `(SELECT ...);` or raw `THROW`
      const liveSql = result.pgSQL
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n');
      expect(liveSql).not.toMatch(/^\s*\(SELECT\b/im);
      expect(liveSql).not.toMatch(/\bTHROW\b/i);
    }, 30000);
  });

  // =========================================================================
  // 14. Round 2 Blocking #1 — DF_* default constraint drop + re-add on BOTH paths
  // =========================================================================
  describe('14. #6252 — Dropping and replacing a DF_* default constraint succeeds on BOTH paths', () => {
    const DF_DROP_REPLACE_TSQL = `
CREATE TABLE [\${flyway:defaultSchema}].[ProbeT] (
    [ID] INT PRIMARY KEY,
    [Mode] NVARCHAR(10) NOT NULL CONSTRAINT [DF_ProbeT_Mode] DEFAULT ('A')
);
GO
ALTER TABLE [\${flyway:defaultSchema}].[ProbeT] DROP CONSTRAINT [DF_ProbeT_Mode];
GO
ALTER TABLE [\${flyway:defaultSchema}].[ProbeT] ADD CONSTRAINT [DF_ProbeT_Mode] DEFAULT ('B') FOR [Mode];
GO
`;

    it('legacy path: drops DF_* default idempotently and sets new default to B', async () => {
      const schema = 'edge_r2_df_legacy';
      await resetSchema(schema);
      const pgSql = convertLegacy(DF_DROP_REPLACE_TSQL, schema);
      await client.query(pgSql);
      await client.query(`INSERT INTO ${schema}."ProbeT" ("ID") VALUES (1)`);
      const res = await client.query<{ Mode: string }>(`SELECT "Mode" FROM ${schema}."ProbeT" WHERE "ID" = 1`);
      expect(res.rows).toEqual([{ Mode: 'B' }]);
    }, 30000);

    it('split/AST path: drops DF_* default idempotently and sets new default to B', async () => {
      const schema = 'edge_r2_df_ast';
      await resetSchema(schema);
      const pgSql = await convertSplitAst(
        DF_DROP_REPLACE_TSQL,
        'V202612150014__df_drop_replace.sql',
        transpiler,
        schema,
      );
      await client.query(pgSql);
      await client.query(`INSERT INTO ${schema}."ProbeT" ("ID") VALUES (1)`);
      const res = await client.query<{ Mode: string }>(`SELECT "Mode" FROM ${schema}."ProbeT" WHERE "ID" = 1`);
      expect(res.rows).toEqual([{ Mode: 'B' }]);
    }, 30000);
  });

  // =========================================================================
  // 15. Round 2 Blocking #2 — Legacy unbracketed mixed-case table in strict DROP CONSTRAINT
  // =========================================================================
  describe('15. #6252 — Legacy unbracketed mixed-case table in unguarded DROP CONSTRAINT', () => {
    it('legacy path: drops exact mixed-case, drops lowercase-folded, and raises P0001 when absent on unbracketed table', async () => {
      const schema = 'edge_r2_unbracketed_legacy';
      await resetSchema(schema);

      const tsql = `ALTER TABLE ${schema}.ProbeAction DROP CONSTRAINT CHK_ProbeAction_Type;\nGO\n`;
      const pgSql = convertLegacy(tsql, schema);

      // (a) Exact mixed-case constraint exists on unbracketed table
      await client.query(`
        CREATE TABLE ${schema}."ProbeAction" (
          "ID" INT PRIMARY KEY,
          "Type" VARCHAR(20) NOT NULL,
          CONSTRAINT "CHK_ProbeAction_Type" CHECK ("Type" IN ('A', 'B'))
        );
      `);
      await client.query(pgSql);
      await client.query(`INSERT INTO ${schema}."ProbeAction" ("ID", "Type") VALUES (1, 'Z')`);

      // (b) Folded lowercase baseline constraint exists
      await client.query(`
        DROP TABLE ${schema}."ProbeAction";
        CREATE TABLE ${schema}."ProbeAction" (
          "ID" INT PRIMARY KEY,
          "Type" VARCHAR(20) NOT NULL,
          CONSTRAINT chk_probeaction_type CHECK ("Type" IN ('A', 'B'))
        );
      `);
      await client.query(pgSql);
      await client.query(`INSERT INTO ${schema}."ProbeAction" ("ID", "Type") VALUES (2, 'Z')`);

      // (c) Neither spelling exists -> raises P0001
      await expectPgErrorCode(() => client.query(pgSql), 'P0001', /does not exist/i);
    }, 30000);
  });
});
