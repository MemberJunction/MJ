/**
 * DB-free unit tests for `ManageMetadataBase.uuidLit()` and its callers across
 * PostgreSQL and SQL Server dialects (#5959).
 *
 * Verifies:
 * 1. `uuidLit()` emits `CAST('<uuid>' AS uuid)` on PostgreSQL and
 *    `CAST('<uuid>' AS uniqueidentifier)` on SQL Server.
 * 2. `PostgreSQLCodeGenProvider.quoteSQLForExecution` (`AutoQuotePostgreSQLIdentifiers`)
 *    preserves `CAST('<uuid>' AS uuid)` verbatim (never quoting `CAST`, `AS`, or `uuid`,
 *    and remaining idempotent across repeated passes).
 * 3. Every caller of `uuidLit()` in `ManageMetadataBase` — `buildEntityPermissionInsertSQL`,
 *    `linkUnassignedSchemaEntitiesToApplication`, `buildVirtualEntityInsertSQL`, and
 *    `buildVirtualEntityPlaceholderPKSQL` — produces valid dialect SQL whose UUID casts
 *    survive `quoteSQLForExecution` intact.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { ManageMetadataBase } from '../Database/manage-metadata';
import type { CodeGenConnection, CodeGenDatabaseProvider, CodeGenQueryResult } from '../Database/codeGenDatabaseProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { SQLLogging } from '../Misc/sql_logging';

const ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const APP_ID = '33333333-3333-4333-8333-333333333333';
const FIELD_ID = '44444444-4444-4444-8444-444444444444';
const UPPER_UUID = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';

const normalizeWhitespace = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

/**
 * Thin test subclass exposing `ManageMetadataBase`'s protected `uuidLit()` helper and
 * all four callers against a real `CodeGenDatabaseProvider` (no SQL-generation mocks).
 */
class TestableUuidLitMetadata extends ManageMetadataBase {
  private readonly provider: CodeGenDatabaseProvider;

  constructor(provider: CodeGenDatabaseProvider) {
    super();
    this.provider = provider;
  }

  protected override get dbProvider(): CodeGenDatabaseProvider {
    return this.provider;
  }

  protected override get dialect(): SQLDialect {
    return this.provider.Dialect;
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

/** Captures every query executed by `linkUnassignedSchemaEntitiesToApplication` without touching a DB. */
function createRecordingConnection(unassignedCount: number): {
  connection: CodeGenConnection;
  executedQueries: string[];
} {
  const executedQueries: string[] = [];
  const connection: CodeGenConnection = {
    query: async (sql: string): Promise<CodeGenQueryResult> => {
      executedQueries.push(sql);
      if (/SELECT\s+COUNT\(\*\)/i.test(sql)) {
        return { recordset: [{ Count: String(unassignedCount) }] };
      }
      return { recordset: [] };
    },
    queryWithParams: async (sql: string): Promise<CodeGenQueryResult> => {
      executedQueries.push(sql);
      return { recordset: [] };
    },
    beginTransaction: async () => {
      throw new Error('Transactions are not used by linkUnassignedSchemaEntitiesToApplication');
    },
  };
  return { connection, executedQueries };
}

describe('ManageMetadataBase.uuidLit() and PostgreSQL quoteSQLForExecution (#5959)', () => {
  const pgProvider = new PostgreSQLCodeGenProvider();
  const ssProvider = new SQLServerCodeGenProvider();
  const pgMeta = new TestableUuidLitMetadata(pgProvider);
  const ssMeta = new TestableUuidLitMetadata(ssProvider);
  let restoreSQLLogging: () => void;

  beforeAll(() => {
    restoreSQLLogging = SQLLogging.SuppressOutputForTests();
  });

  afterAll(() => {
    restoreSQLLogging();
  });

  describe('uuidLit() dialect emission and quoting invariance', () => {
    it('emits CAST(... AS uuid) on PostgreSQL and CAST(... AS uniqueidentifier) on SQL Server', () => {
      expect(pgMeta.EmitUuidLit(ENTITY_ID)).toBe(`CAST('${ENTITY_ID}' AS uuid)`);
      expect(pgMeta.EmitUuidLit(UPPER_UUID)).toBe(`CAST('${UPPER_UUID}' AS uuid)`);

      expect(ssMeta.EmitUuidLit(ENTITY_ID)).toBe(`CAST('${ENTITY_ID}' AS uniqueidentifier)`);
      expect(ssMeta.EmitUuidLit(UPPER_UUID)).toBe(`CAST('${UPPER_UUID}' AS uniqueidentifier)`);
    });

    it('does not corrupt or quote CAST, AS, or uuid under PostgreSQLCodeGenProvider.quoteSQLForExecution', () => {
      const pgCast = pgMeta.EmitUuidLit(ENTITY_ID);
      const quotedOnce = pgProvider.quoteSQLForExecution(pgCast);
      const quotedTwice = pgProvider.quoteSQLForExecution(quotedOnce);

      expect(quotedOnce).toBe(`CAST('${ENTITY_ID}' AS uuid)`);
      expect(quotedTwice).toBe(quotedOnce);
      expect(quotedOnce).not.toContain('"CAST"');
      expect(quotedOnce).not.toContain('"AS"');
      expect(quotedOnce).not.toContain('"uuid"');
      expect(quotedOnce).not.toContain('"UUID"');
    });

    it('preserves uppercase AS UUID and preserves CAST inside composite INSERT ... SELECT shapes', () => {
      expect(pgProvider.quoteSQLForExecution(`CAST('${ENTITY_ID}' AS UUID)`)).toBe(`CAST('${ENTITY_ID}' AS UUID)`);

      const unionSql = normalizeWhitespace(`
                INSERT INTO __mj.EntityPermission (EntityID, RoleID, Type)
                SELECT ${pgMeta.EmitUuidLit(ENTITY_ID)}, ${pgMeta.EmitUuidLit(ROLE_ID)}, 'Allow'
                UNION
                SELECT ${pgMeta.EmitUuidLit(ENTITY_ID)}, ${pgMeta.EmitUuidLit(UPPER_UUID)}, 'Allow'
            `);
      const quotedUnion = pgProvider.quoteSQLForExecution(unionSql);

      expect(quotedUnion).toContain('INSERT INTO __mj."EntityPermission" ("EntityID", "RoleID", "Type")');
      expect(quotedUnion).toContain(`SELECT CAST('${ENTITY_ID}' AS uuid), CAST('${ROLE_ID}' AS uuid), 'Allow'`);
      expect(quotedUnion).toContain(`SELECT CAST('${ENTITY_ID}' AS uuid), CAST('${UPPER_UUID}' AS uuid), 'Allow'`);
      expect(quotedUnion).not.toContain('"uuid"');
      expect(pgProvider.quoteSQLForExecution(quotedUnion)).toBe(quotedUnion);
    });

    it('preserves CAST(... AS uuid) inside LEFT JOIN, COALESCE, and derived-table SELECT projections', () => {
      const sql = normalizeWhitespace(`
                INSERT INTO __mj.EntityPermission (EntityID, RoleID, Type)
                SELECT COALESCE(existing.EntityID, ${pgMeta.EmitUuidLit(ENTITY_ID)}),
                       src.RoleID,
                       'Allow'
                FROM (SELECT ${pgMeta.EmitUuidLit(ROLE_ID)} AS RoleID) src
                LEFT JOIN __mj.EntityPermission existing
                  ON existing.EntityID = ${pgMeta.EmitUuidLit(ENTITY_ID)}
                 AND existing.RoleID = src.RoleID
                WHERE existing.EntityID IS NULL
            `);
      const quoted = pgProvider.quoteSQLForExecution(sql);

      expect(quoted).toContain(`COALESCE(existing."EntityID", CAST('${ENTITY_ID}' AS uuid))`);
      expect(quoted).toContain(`(SELECT CAST('${ROLE_ID}' AS uuid) AS "RoleID") src`);
      expect(quoted).toContain(`ON existing."EntityID" = CAST('${ENTITY_ID}' AS uuid)`);
      expect(quoted).not.toContain('"uuid"');
      expect(pgProvider.quoteSQLForExecution(quoted)).toBe(quoted);
    });
  });

  describe('buildEntityPermissionInsertSQL', () => {
    it('emits valid PostgreSQL INSERT ... SELECT ... WHERE NOT EXISTS with CAST(... AS uuid) and survives quoteSQLForExecution unchanged', () => {
      const rawSql = pgMeta.BuildEntityPermissionInsert(ENTITY_ID, ROLE_ID, true, false, true, false);
      const quotedSql = pgMeta.QuoteForExecution(rawSql);
      const flat = normalizeWhitespace(quotedSql);

      expect(quotedSql).toBe(rawSql);
      expect(pgMeta.QuoteForExecution(quotedSql)).toBe(quotedSql);
      expect(flat).toContain(
        'INSERT INTO "__mj"."EntityPermission" ("EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")',
      );
      expect(flat).toContain(`SELECT CAST('${ENTITY_ID}' AS uuid), CAST('${ROLE_ID}' AS uuid), 'Allow', true, false, true, false, NOW(), NOW()`);
      expect(flat).toContain(
        `WHERE NOT EXISTS ( SELECT 1 FROM "__mj"."EntityPermission" WHERE "EntityID" = CAST('${ENTITY_ID}' AS uuid) AND "RoleID" = CAST('${ROLE_ID}' AS uuid) AND "Type" = 'Allow' )`,
      );
      expect(flat).not.toContain('"uuid"');
    });

    it('emits valid SQL Server INSERT ... SELECT ... WHERE NOT EXISTS with CAST(... AS uniqueidentifier)', () => {
      const rawSql = ssMeta.BuildEntityPermissionInsert(ENTITY_ID, ROLE_ID, true, true, false, false);
      const quotedSql = ssMeta.QuoteForExecution(rawSql);
      const flat = normalizeWhitespace(quotedSql);

      expect(quotedSql).toBe(rawSql);
      expect(flat).toContain(
        'INSERT INTO [__mj].[EntityPermission] ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])',
      );
      expect(flat).toContain(
        `SELECT CAST('${ENTITY_ID}' AS uniqueidentifier), CAST('${ROLE_ID}' AS uniqueidentifier), 'Allow', 1, 1, 0, 0, GETUTCDATE(), GETUTCDATE()`,
      );
      expect(flat).toContain(
        `WHERE NOT EXISTS ( SELECT 1 FROM [__mj].[EntityPermission] WHERE [EntityID] = CAST('${ENTITY_ID}' AS uniqueidentifier) AND [RoleID] = CAST('${ROLE_ID}' AS uniqueidentifier) AND [Type] = 'Allow' )`,
      );
    });
  });

  describe('linkUnassignedSchemaEntitiesToApplication', () => {
    it('emits PostgreSQL INSERT ... SELECT with CAST(... AS uuid) in projection and MAX(Sequence) subquery without quoting corruption', async () => {
      const { connection, executedQueries } = createRecordingConnection(2);
      await pgMeta.LinkUnassignedSchemaEntities(connection, APP_ID, 'sales');

      expect(executedQueries).toHaveLength(2);
      const insertSql = executedQueries[1];
      const flat = normalizeWhitespace(insertSql);

      expect(flat).toContain('INSERT INTO "__mj"."ApplicationEntity" ("ApplicationID", "EntityID", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt")');
      expect(flat).toContain(`SELECT CAST('${APP_ID}' AS uuid), e."ID",`);
      expect(flat).toContain(
        `(SELECT COALESCE(MAX("Sequence"),0) FROM "__mj"."ApplicationEntity" WHERE "ApplicationID" = CAST('${APP_ID}' AS uuid)) + ROW_NUMBER() OVER (ORDER BY e."Name"), NOW(), NOW()`,
      );
      expect(flat).toContain(
        `FROM "__mj"."Entity" e WHERE e."SchemaName" = 'sales' AND NOT EXISTS (SELECT 1 FROM "__mj"."ApplicationEntity" ae WHERE ae."EntityID" = e."ID")`,
      );
      expect(flat).not.toContain('"uuid"');
      expect(pgProvider.quoteSQLForExecution(insertSql)).toBe(insertSql);
    });

    it('emits SQL Server INSERT ... SELECT with CAST(... AS uniqueidentifier)', async () => {
      const { connection, executedQueries } = createRecordingConnection(1);
      await ssMeta.LinkUnassignedSchemaEntities(connection, APP_ID, 'sales');

      expect(executedQueries).toHaveLength(2);
      const flat = normalizeWhitespace(executedQueries[1]);

      expect(flat).toContain('INSERT INTO [__mj].[ApplicationEntity] ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])');
      expect(flat).toContain(`SELECT CAST('${APP_ID}' AS uniqueidentifier), e.[ID],`);
      expect(flat).toContain(
        `(SELECT COALESCE(MAX([Sequence]),0) FROM [__mj].[ApplicationEntity] WHERE [ApplicationID] = CAST('${APP_ID}' AS uniqueidentifier)) + ROW_NUMBER() OVER (ORDER BY e.[Name]), GETUTCDATE(), GETUTCDATE()`,
      );
    });

    it('emits no INSERT when there are zero unassigned entities', async () => {
      const { connection, executedQueries } = createRecordingConnection(0);
      await pgMeta.LinkUnassignedSchemaEntities(connection, APP_ID, 'sales');

      expect(executedQueries).toHaveLength(1);
      expect(executedQueries[0]).toContain('SELECT COUNT(*) AS "Count"');
    });
  });

  describe('buildVirtualEntityInsertSQL and buildVirtualEntityPlaceholderPKSQL', () => {
    it('emits PostgreSQL CAST(... AS uuid) and survives quoteSQLForExecution without corrupting AS uuid', () => {
      const entityRaw = pgMeta.BuildVirtualEntityInsert(ENTITY_ID, 'Monthly Region Sales', 'sales', 'vwMonthlyRegionSales', 'Sales summary');
      const entityQuoted = pgMeta.QuoteForExecution(entityRaw);
      expect(entityQuoted).toBe(entityRaw);
      expect(normalizeWhitespace(entityQuoted)).toContain(
        `VALUES ( CAST('${ENTITY_ID}' AS uuid), 'Monthly Region Sales', 'Sales summary', 'vwMonthlyRegionSales', 'vwMonthlyRegionSales', 'sales', true, true, false, false, false, false, false, NOW(), NOW() )`,
      );
      expect(entityQuoted).not.toContain('"uuid"');

      const pkRaw = pgMeta.BuildVirtualEntityPlaceholderPK(FIELD_ID, ENTITY_ID, 'RegionID', true);
      const pkQuoted = pgMeta.QuoteForExecution(pkRaw);
      expect(pkQuoted).toBe(pkRaw);
      expect(normalizeWhitespace(pkQuoted)).toContain(
        `VALUES ( CAST('${FIELD_ID}' AS uuid), CAST('${ENTITY_ID}' AS uuid), (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "__mj"."EntityField" WHERE "EntityID" = '${ENTITY_ID}'), 'RegionID', true, true, false, 'int', NOW(), NOW() )`,
      );
      expect(pkQuoted).not.toContain('"uuid"');
    });

    it('emits SQL Server CAST(... AS uniqueidentifier) for both virtual entity statements', () => {
      const entitySql = normalizeWhitespace(ssMeta.BuildVirtualEntityInsert(ENTITY_ID, 'Monthly Region Sales', 'sales', 'vwMonthlyRegionSales', null));
      expect(entitySql).toContain(`VALUES ( CAST('${ENTITY_ID}' AS uniqueidentifier), 'Monthly Region Sales', NULL,`);

      const pkSql = normalizeWhitespace(ssMeta.BuildVirtualEntityPlaceholderPK(FIELD_ID, ENTITY_ID, 'RegionID', false));
      expect(pkSql).toContain(`VALUES ( CAST('${FIELD_ID}' AS uniqueidentifier), CAST('${ENTITY_ID}' AS uniqueidentifier),`);
    });
  });
});
