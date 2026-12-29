/**
 * Live-PostgreSQL proof for CodeGen's `uuidLit()` (`CAST('<uuid>' AS uuid)`) guard (#5959).
 *
 * `ManageMetadataBase.uuidLit()` wraps UUID literals emitted into `INSERT ... SELECT`
 * projections (and replayable `INSERT ... VALUES` statements) as `CAST('<uuid>' AS uuid)`
 * on PostgreSQL, then routes the statement through `qsql()` ->
 * `PostgreSQLCodeGenProvider.quoteSQLForExecution`.
 *
 * This suite verifies against a live PostgreSQL server that:
 * 1. Every `ManageMetadataBase` `uuidLit()` caller executes cleanly after
 *    `PostgreSQLCodeGenProvider.quoteSQLForExecution` — inserting exact `uuid` values
 *    and honoring `WHERE NOT EXISTS` re-entrancy guards (even when UUID hex casing varies).
 * 2. The explicit `CAST(... AS uuid)` guard actually matters on PostgreSQL: untyped string
 *    literals in `SELECT` projections (`UNION`, `SELECT DISTINCT`, derived-table subqueries,
 *    and `COALESCE`) resolve to `text` and fail assignment to a `uuid` column, whereas the
 *    exact same statements using `uuidLit()` succeed.
 *
 * Gate: the whole describe block skips unless `MJ_TEST_PG_URL` is set, so ordinary `pnpm test`
 * runs stay database-free. Like `pg-quote-sql-execution.integration.test.ts`, the target needs
 * only an empty PostgreSQL database — this suite creates and drops its own scratch schema and
 * requires no MJ baseline.
 *
 *   cd docker/workbench && docker compose --profile postgres up -d
 *   MJ_TEST_PG_URL="postgres://mj_admin:Claude2Pg99@localhost:5433/MJ_Workbench_PG" pnpm test
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { ManageMetadataBase } from '../../Database/manage-metadata';
import type { CodeGenConnection, CodeGenDatabaseProvider, CodeGenQueryResult } from '../../Database/codeGenDatabaseProvider';
import { PostgreSQLCodeGenProvider } from '../../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { MjCoreSchema } from '../../Config/config';
import { SQLLogging } from '../../Misc/sql_logging';

const PG_URL = process.env.MJ_TEST_PG_URL;
// Env-gated: runs only against a live PostgreSQL (MJ_TEST_PG_URL); skipIf keeps ordinary
// `pnpm test` database-free without reading as a disabled test.
const describeIfPG = describe.skipIf(!PG_URL);

const SCHEMA = 'mj_uuidlit_codegen';

const ENTITY_ID_1 = '11111111-1111-4111-8111-111111111111';
const ENTITY_ID_2 = '22222222-2222-4222-8222-222222222222';
const ENTITY_ID_3 = '33333333-3333-4333-8333-333333333333';
const ENTITY_ID_VIRTUAL = '44444444-4444-4444-8444-444444444444';
const ROLE_UI_ID = '55555555-5555-4555-8555-555555555555';
const ROLE_DEV_ID = '66666666-6666-4666-8666-666666666666';
const APP_ID = '77777777-7777-4777-8777-777777777777';
const FIELD_ID_1 = '88888888-8888-4888-8888-888888888888';
const FIELD_ID_2 = '99999999-9999-4999-8999-999999999999';

/**
 * Thin subclass running real `ManageMetadataBase` SQL builders and real
 * `PostgreSQLCodeGenProvider` quoting against our isolated scratch schema.
 */
class ScratchSchemaPGMetadata extends ManageMetadataBase {
  private readonly provider: PostgreSQLCodeGenProvider;
  private readonly scratchSchema: string;

  constructor(provider: PostgreSQLCodeGenProvider, scratchSchema: string) {
    super();
    this.provider = provider;
    this.scratchSchema = scratchSchema;
  }

  protected override get dbProvider(): CodeGenDatabaseProvider {
    return this.provider;
  }

  protected override get dialect(): SQLDialect {
    return this.provider.Dialect;
  }

  protected override qs(schema: string, object: string): string {
    return super.qs(schema === MjCoreSchema() ? this.scratchSchema : schema, object);
  }

  public EmitUuidLit(value: string): string {
    return this.uuidLit(value);
  }

  public QuoteForExecution(sql: string): string {
    return this.qsql(sql);
  }

  public BuildEntityPermissionInsert(entityId: string, roleId: string, canRead: boolean, canCreate: boolean, canUpdate: boolean, canDelete: boolean): string {
    return this.buildEntityPermissionInsertSQL(entityId, roleId, canRead, canCreate, canUpdate, canDelete);
  }

  public LinkUnassignedSchemaEntities(pool: CodeGenConnection, appId: string, schemaName: string): Promise<void> {
    return this.linkUnassignedSchemaEntitiesToApplication(pool, appId, schemaName);
  }

  public BuildVirtualEntityInsert(entityId: string, entityName: string, viewSchema: string, viewName: string, description: string | null): string {
    return this.buildVirtualEntityInsertSQL(entityId, entityName, viewSchema, viewName, description);
  }

  public BuildVirtualEntityPlaceholderPK(fieldId: string, entityId: string, pkFieldName: string, singleColumnPrimaryKey: boolean): string {
    return this.buildVirtualEntityPlaceholderPKSQL(fieldId, entityId, pkFieldName, singleColumnPrimaryKey);
  }
}

function createPgCodeGenConnection(client: Client): CodeGenConnection {
  return {
    query: async (sql: string): Promise<CodeGenQueryResult> => {
      const res = await client.query(sql);
      return { recordset: (res.rows ?? []) as Record<string, unknown>[] };
    },
    queryWithParams: async (sql: string): Promise<CodeGenQueryResult> => {
      const res = await client.query(sql);
      return { recordset: (res.rows ?? []) as Record<string, unknown>[] };
    },
    beginTransaction: async () => {
      await client.query('BEGIN');
      return {
        query: async (sql: string): Promise<CodeGenQueryResult> => {
          const res = await client.query(sql);
          return { recordset: (res.rows ?? []) as Record<string, unknown>[] };
        },
        commit: async () => {
          await client.query('COMMIT');
        },
        rollback: async () => {
          await client.query('ROLLBACK');
        },
      };
    },
  };
}

describeIfPG('ManageMetadataBase.uuidLit() CAST guard against live PostgreSQL (#5959)', () => {
  const provider = new PostgreSQLCodeGenProvider();
  const metadata = new ScratchSchemaPGMetadata(provider, SCHEMA);
  let client: Client;
  let conn: CodeGenConnection;
  let restoreSQLLogging: () => void;

  async function runQuoted(sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
    const quoted = provider.quoteSQLForExecution(sql);
    const result = await client.query(quoted, params);
    return result.rows as Record<string, unknown>[];
  }

  beforeAll(async () => {
    restoreSQLLogging = SQLLogging.SuppressOutputForTests();
    client = new Client({ connectionString: PG_URL });
    await client.connect();
    conn = createPgCodeGenConnection(client);

    // Fixture DDL is hand-quoted on purpose so setup does not depend on the code under test.
    await client.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    await client.query(`CREATE SCHEMA "${SCHEMA}"`);
    await client.query(`
            CREATE TABLE "${SCHEMA}"."Entity" (
                "ID" uuid PRIMARY KEY,
                "Name" varchar(255) NOT NULL,
                "Description" text,
                "BaseTable" varchar(255) NOT NULL,
                "BaseView" varchar(255) NOT NULL,
                "SchemaName" varchar(255) NOT NULL,
                "VirtualEntity" boolean NOT NULL DEFAULT false,
                "IncludeInAPI" boolean NOT NULL DEFAULT false,
                "AllowCreateAPI" boolean NOT NULL DEFAULT false,
                "AllowUpdateAPI" boolean NOT NULL DEFAULT false,
                "AllowDeleteAPI" boolean NOT NULL DEFAULT false,
                "AllowRecordMerge" boolean NOT NULL DEFAULT false,
                "TrackRecordChanges" boolean NOT NULL DEFAULT true,
                "__mj_CreatedAt" timestamptz NOT NULL,
                "__mj_UpdatedAt" timestamptz NOT NULL
            )`);
    await client.query(`
            CREATE TABLE "${SCHEMA}"."EntityField" (
                "ID" uuid PRIMARY KEY,
                "EntityID" uuid NOT NULL REFERENCES "${SCHEMA}"."Entity"("ID"),
                "Sequence" integer NOT NULL,
                "Name" varchar(255) NOT NULL,
                "IsPrimaryKey" boolean NOT NULL DEFAULT false,
                "IsUnique" boolean NOT NULL DEFAULT false,
                "AllowsNull" boolean NOT NULL DEFAULT true,
                "Type" varchar(100) NOT NULL,
                "__mj_CreatedAt" timestamptz NOT NULL,
                "__mj_UpdatedAt" timestamptz NOT NULL,
                CONSTRAINT "UQ_EntityField_EntityID_Sequence" UNIQUE ("EntityID", "Sequence")
            )`);
    await client.query(`
            CREATE TABLE "${SCHEMA}"."EntityPermission" (
                "ID" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                "EntityID" uuid NOT NULL,
                "RoleID" uuid NOT NULL,
                "Type" varchar(10) NOT NULL DEFAULT 'Allow',
                "CanRead" boolean NOT NULL DEFAULT false,
                "CanCreate" boolean NOT NULL DEFAULT false,
                "CanUpdate" boolean NOT NULL DEFAULT false,
                "CanDelete" boolean NOT NULL DEFAULT false,
                "__mj_CreatedAt" timestamptz NOT NULL,
                "__mj_UpdatedAt" timestamptz NOT NULL,
                CONSTRAINT "UQ_EntityPermission_EntityID_RoleID_Type" UNIQUE ("EntityID", "RoleID", "Type")
            )`);
    await client.query(`
            CREATE TABLE "${SCHEMA}"."ApplicationEntity" (
                "ID" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
                "ApplicationID" uuid NOT NULL,
                "EntityID" uuid NOT NULL REFERENCES "${SCHEMA}"."Entity"("ID"),
                "Sequence" integer NOT NULL,
                "__mj_CreatedAt" timestamptz NOT NULL,
                "__mj_UpdatedAt" timestamptz NOT NULL
            )`);
  }, 30000);

  afterAll(async () => {
    if (restoreSQLLogging) {
      restoreSQLLogging();
    }
    if (client) {
      await client.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
      await client.end();
    }
  });

  it('executes buildEntityPermissionInsertSQL through quoteSQLForExecution and honors WHERE NOT EXISTS across UUID casings', async () => {
    const uiSql = metadata.BuildEntityPermissionInsert(ENTITY_ID_1, ROLE_UI_ID, true, false, false, false);
    expect(metadata.QuoteForExecution(uiSql)).toBe(uiSql);

    // First insert creates the row with exact UUID values.
    await runQuoted(uiSql);

    // Re-running with uppercase UUID input must match the canonical lowercase uuid in
    // WHERE NOT EXISTS and skip without violating UQ_EntityPermission_EntityID_RoleID_Type.
    const uppercaseRetrySql = metadata.BuildEntityPermissionInsert(ENTITY_ID_1.toUpperCase(), ROLE_UI_ID.toUpperCase(), true, true, true, true);
    await runQuoted(uppercaseRetrySql);

    // A distinct role inserts cleanly alongside the first row.
    const devSql = metadata.BuildEntityPermissionInsert(ENTITY_ID_1, ROLE_DEV_ID, true, true, true, true);
    await runQuoted(devSql);

    const rows = await runQuoted(
      `SELECT "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete"
             FROM "${SCHEMA}"."EntityPermission"
             WHERE "EntityID" = $1
             ORDER BY "RoleID"`,
      [ENTITY_ID_1],
    );
    expect(rows).toEqual([
      {
        EntityID: ENTITY_ID_1,
        RoleID: ROLE_UI_ID,
        Type: 'Allow',
        CanRead: true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
      },
      {
        EntityID: ENTITY_ID_1,
        RoleID: ROLE_DEV_ID,
        Type: 'Allow',
        CanRead: true,
        CanCreate: true,
        CanUpdate: true,
        CanDelete: true,
      },
    ]);
  });

  it('executes linkUnassignedSchemaEntitiesToApplication end-to-end with CAST(... AS uuid) and ROW_NUMBER() sequencing', async () => {
    // Seed three entities: one already assigned in 'sales' at Sequence=10,
    // two unassigned in 'sales' ('Beta', 'Alpha'), and one in another schema.
    await client.query(
      `INSERT INTO "${SCHEMA}"."Entity" ("ID", "Name", "BaseTable", "BaseView", "SchemaName", "__mj_CreatedAt", "__mj_UpdatedAt")
             VALUES
               ($1, 'ExistingAssigned', 'ExistingAssigned', 'vwExistingAssigned', 'sales', NOW(), NOW()),
               ($2, 'Beta', 'Beta', 'vwBeta', 'sales', NOW(), NOW()),
               ($3, 'Alpha', 'Alpha', 'vwAlpha', 'sales', NOW(), NOW())`,
      [ENTITY_ID_1, ENTITY_ID_2, ENTITY_ID_3],
    );
    await client.query(
      `INSERT INTO "${SCHEMA}"."ApplicationEntity" ("ApplicationID", "EntityID", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt")
             VALUES ($1, $2, 10, NOW(), NOW())`,
      [APP_ID, ENTITY_ID_1],
    );

    await metadata.LinkUnassignedSchemaEntities(conn, APP_ID, 'sales');
    // Second invocation is a no-op because all 'sales' entities are now linked.
    await metadata.LinkUnassignedSchemaEntities(conn, APP_ID, 'sales');

    const rows = await runQuoted(
      `SELECT "ApplicationID", "EntityID", "Sequence"
             FROM "${SCHEMA}"."ApplicationEntity"
             WHERE "ApplicationID" = $1
             ORDER BY "Sequence"`,
      [APP_ID],
    );
    expect(rows).toEqual([
      { ApplicationID: APP_ID, EntityID: ENTITY_ID_1, Sequence: 10 },
      { ApplicationID: APP_ID, EntityID: ENTITY_ID_3, Sequence: 11 }, // Alpha
      { ApplicationID: APP_ID, EntityID: ENTITY_ID_2, Sequence: 12 }, // Beta
    ]);
  });

  it('executes buildVirtualEntityInsertSQL and buildVirtualEntityPlaceholderPKSQL through quoteSQLForExecution', async () => {
    const entitySql = metadata.BuildVirtualEntityInsert(
      ENTITY_ID_VIRTUAL,
      'Monthly Region Sales',
      'sales',
      'vwMonthlyRegionSales',
      "Sales by month, O'Brien region",
    );
    await runQuoted(entitySql);

    const pkSql1 = metadata.BuildVirtualEntityPlaceholderPK(FIELD_ID_1, ENTITY_ID_VIRTUAL, 'RegionID', false);
    const pkSql2 = metadata.BuildVirtualEntityPlaceholderPK(FIELD_ID_2, ENTITY_ID_VIRTUAL, 'SaleYear', false);
    await runQuoted(pkSql1);
    await runQuoted(pkSql2);

    const entityRows = await runQuoted(
      `SELECT "ID", "Name", "Description", "VirtualEntity", "IncludeInAPI"
             FROM "${SCHEMA}"."Entity"
             WHERE "ID" = $1`,
      [ENTITY_ID_VIRTUAL],
    );
    expect(entityRows).toEqual([
      {
        ID: ENTITY_ID_VIRTUAL,
        Name: 'Monthly Region Sales',
        Description: "Sales by month, O'Brien region",
        VirtualEntity: true,
        IncludeInAPI: true,
      },
    ]);

    const fieldRows = await runQuoted(
      `SELECT "ID", "EntityID", "Sequence", "Name", "IsPrimaryKey", "IsUnique"
             FROM "${SCHEMA}"."EntityField"
             WHERE "EntityID" = $1
             ORDER BY "Sequence"`,
      [ENTITY_ID_VIRTUAL],
    );
    expect(fieldRows).toEqual([
      {
        ID: FIELD_ID_1,
        EntityID: ENTITY_ID_VIRTUAL,
        Sequence: 1,
        Name: 'RegionID',
        IsPrimaryKey: true,
        IsUnique: false,
      },
      {
        ID: FIELD_ID_2,
        EntityID: ENTITY_ID_VIRTUAL,
        Sequence: 2,
        Name: 'SaleYear',
        IsPrimaryKey: true,
        IsUnique: false,
      },
    ]);
  });

  it('proves the CAST guard matters on PostgreSQL: untyped UUID literals in UNION / DISTINCT / subquery / COALESCE fail with text-to-uuid error, while uuidLit() succeeds', async () => {
    const targetEntity = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const roleA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const roleB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const roleC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const roleD = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

    // 1. UNION projection: PG resolves untyped string literals across UNION arms to `text`.
    await expect(
      runQuoted(`
                INSERT INTO "${SCHEMA}"."EntityPermission"
                    ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
                SELECT '${targetEntity}', '${roleA}', 'Allow', true, false, false, false, NOW(), NOW()
                UNION
                SELECT '${targetEntity}', '${roleB}', 'Allow', true, true, false, false, NOW(), NOW()
            `),
    ).rejects.toThrow(/is of type uuid but expression is of type text/i);

    // 2. SELECT DISTINCT projection: PG resolves untyped literal to `text` to perform deduplication.
    await expect(
      runQuoted(`
                INSERT INTO "${SCHEMA}"."EntityPermission"
                    ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
                SELECT DISTINCT '${targetEntity}', '${roleC}', 'Allow', true, false, false, false, NOW(), NOW()
            `),
    ).rejects.toThrow(/is of type uuid but expression is of type text/i);

    // 3. Derived-table subquery projection: inner SELECT resolves bare literal to `text`.
    await expect(
      runQuoted(`
                INSERT INTO "${SCHEMA}"."EntityPermission"
                    ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
                SELECT src.eid, src.rid, 'Allow', true, false, false, false, NOW(), NOW()
                FROM (SELECT '${targetEntity}' AS eid, '${roleD}' AS rid) src
            `),
    ).rejects.toThrow(/is of type uuid but expression is of type text/i);

    // 4. COALESCE expression: resolves untyped literal to `text`.
    await expect(
      runQuoted(`
                INSERT INTO "${SCHEMA}"."EntityPermission"
                    ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
                SELECT COALESCE(NULL, '${targetEntity}'), '${roleD}', 'Allow', true, false, false, false, NOW(), NOW()
            `),
    ).rejects.toThrow(/is of type uuid but expression is of type text/i);

    // With uuidLit() (`CAST(... AS uuid)`), every one of those shapes succeeds through quoteSQLForExecution.
    await runQuoted(`
            INSERT INTO "${SCHEMA}"."EntityPermission"
                ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
            SELECT ${metadata.EmitUuidLit(targetEntity)}, ${metadata.EmitUuidLit(roleA)}, 'Allow', true, false, false, false, NOW(), NOW()
            UNION
            SELECT ${metadata.EmitUuidLit(targetEntity)}, ${metadata.EmitUuidLit(roleB)}, 'Allow', true, true, false, false, NOW(), NOW()
        `);

    await runQuoted(`
            INSERT INTO "${SCHEMA}"."EntityPermission"
                ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
            SELECT DISTINCT ${metadata.EmitUuidLit(targetEntity)}, ${metadata.EmitUuidLit(roleC)}, 'Allow', true, false, false, false, NOW(), NOW()
        `);

    await runQuoted(`
            INSERT INTO "${SCHEMA}"."EntityPermission"
                ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
            SELECT COALESCE(existing."EntityID", src."EntityID"),
                   src."RoleID",
                   'Allow', true, false, false, false, NOW(), NOW()
            FROM (SELECT ${metadata.EmitUuidLit(targetEntity)} AS "EntityID", ${metadata.EmitUuidLit(roleD)} AS "RoleID") src
            LEFT JOIN "${SCHEMA}"."EntityPermission" existing
              ON existing."EntityID" = src."EntityID" AND existing."RoleID" = src."RoleID" AND existing."Type" = 'Allow'
            WHERE existing."EntityID" IS NULL
        `);

    const inserted = await runQuoted(
      `SELECT "EntityID", "RoleID"
             FROM "${SCHEMA}"."EntityPermission"
             WHERE "EntityID" = $1
             ORDER BY "RoleID"`,
      [targetEntity],
    );
    expect(inserted).toEqual([
      { EntityID: targetEntity, RoleID: roleA },
      { EntityID: targetEntity, RoleID: roleB },
      { EntityID: targetEntity, RoleID: roleC },
      { EntityID: targetEntity, RoleID: roleD },
    ]);
  });
});
