import { describe, expect, it, vi } from 'vitest';
import {
  CompositeKey,
  EntityInfo,
  ExternalDataSourceReadRouter,
  ExternalSchemaDescriptor,
  IMetadataProvider,
  Metadata,
  RunQueryParams,
  RunQueryResult,
  RunViewParams,
  RunViewResult,
  UserInfo,
} from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import type { SQLDialect } from '@memberjunction/sql-dialect';

vi.mock('mssql', () => ({}));
vi.mock('../Config/config', () => ({
  configInfo: { excludeSchemas: ['sys', 'staging'], baseViewExcludedFields: [] },
  currentWorkingDirectory: '/tmp',
  GetSettingValue: vi.fn(),
  MjCoreSchema: () => '__mj',
  DbPlatform: () => 'postgresql',
  OutputDir: '/tmp',
}));
vi.mock('../Misc/status_logging', () => ({
  logError: vi.fn(),
  LogMessage: vi.fn(),
  logStatus: vi.fn(),
  LogWarning: vi.fn(),
  StartSpinner: vi.fn(),
  UpdateSpinner: vi.fn(),
  SucceedSpinner: vi.fn(),
}));
vi.mock('../Database/sql', () => ({ SQLUtilityBase: class {} }));
vi.mock('../Misc/advanced_generation', () => ({ AdvancedGeneration: class {} }));
vi.mock('../Misc/sql_logging', () => ({
  SQLLogging: {
    LogSQLAndExecute: vi.fn(async () => undefined),
    AppendToSQLLogFile: vi.fn(async () => undefined),
  },
}));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: class {} }));

import { ManageMetadataBase } from '../Database/manage-metadata';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { SQLLogging } from '../Misc/sql_logging';
import type { CodeGenConnection, CodeGenDatabaseProvider, CodeGenQueryResult, CodeGenTransaction } from '../Database/codeGenDatabaseProvider';

const FAKE_POOL: CodeGenConnection = {
  Dialect: new PostgreSQLDialect(),
  query: vi.fn(async (): Promise<CodeGenQueryResult> => ({ recordset: [] })),
  queryWithParams: vi.fn(async (): Promise<CodeGenQueryResult> => ({ recordset: [] })),
  executeStoredProcedure: vi.fn(async (): Promise<CodeGenQueryResult> => ({ recordset: [] })),
  beginTransaction: vi.fn(async (): Promise<CodeGenTransaction> => ({
    query: vi.fn(async (): Promise<CodeGenQueryResult> => ({ recordset: [] })),
    commit: vi.fn(async () => undefined),
    rollback: vi.fn(async () => undefined),
  })),
};

class TestableVirtualMetadata extends ManageMetadataBase {
  public executedSQL: string[] = [];
  public queryRows: Record<string, unknown>[] = [];

  constructor(
    private readonly _testProvider: CodeGenDatabaseProvider,
    private readonly _testDialect: SQLDialect,
  ) {
    super();
    vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (_pool, sql) => {
      this.executedSQL.push(sql);
      return { recordset: [] };
    });
    vi.spyOn(SQLLogging, 'AppendToSQLLogFile').mockImplementation(async (sql) => {
      this.executedSQL.push(sql);
    });
  }

  protected override get dbProvider(): CodeGenDatabaseProvider {
    return this._testProvider;
  }

  protected override get dialect(): SQLDialect {
    return this._testDialect;
  }

  protected override async runQuery(_pool: CodeGenConnection, _sql: string): Promise<CodeGenQueryResult> {
    return { recordset: this.queryRows } as CodeGenQueryResult;
  }

  public async RunManageSingleVirtualEntity(entity: EntityInfo): Promise<{ success: boolean; updatedEntity: boolean }> {
    return this.manageSingleVirtualEntity(FAKE_POOL, entity);
  }

  public async RunManageSingleVirtualEntityField(
    virtualEntity: EntityInfo,
    veField: {
      FieldName: string;
      Type: string;
      Length: number;
      Precision: number;
      Scale: number;
      AllowsNull: boolean;
    },
    fieldSequence: number,
    makePrimaryKey: boolean,
    singleColumnPrimaryKey: boolean = true,
    reconcilePrimaryKey: boolean = false,
    isFallbackPrimaryKey: boolean = false,
  ): Promise<{ success: boolean; updatedField: boolean; newFieldID: string | null }> {
    return this.manageSingleVirtualEntityField(
      FAKE_POOL,
      virtualEntity,
      veField,
      fieldSequence,
      makePrimaryKey,
      singleColumnPrimaryKey,
      reconcilePrimaryKey,
      isFallbackPrimaryKey,
    );
  }

  public async RunApplySoftPrimaryKeys(
    table: { SchemaName: string; TableName: string; PrimaryKey: Array<{ FieldName: string }> },
    entityId: string,
    clearUnique: boolean,
    forceNotNull: boolean = false,
  ): Promise<number> {
    return this.applySoftPrimaryKeys(FAKE_POOL, { ...table, ForeignKeys: [] }, entityId, clearUnique, forceNotNull);
  }

  public async RunApplySoftKeysToTables(
    pool: CodeGenConnection,
    tables: Array<{ SchemaName: string; TableName: string; PrimaryKey: Array<{ FieldName: string }>; ForeignKeys?: Array<{ FieldName: string; SchemaName?: string; RelatedTable: string; RelatedField: string }> }>,
    isVirtualEntity: boolean,
  ): Promise<number> {
    return this.applySoftKeysToTables(
      pool,
      tables.map((t) => ({ ...t, ForeignKeys: t.ForeignKeys ?? [] })),
      isVirtualEntity,
    );
  }

  public async RunApplyLLMPrimaryKeys(
    pool: CodeGenConnection,
    entity: EntityInfo,
    primaryKeys: string[],
    schema: string = '__mj',
  ): Promise<boolean> {
    return this.applyLLMPrimaryKeys(pool, entity, primaryKeys, schema);
  }

  public async RunManageSingleVirtualEntityWithPool(
    pool: CodeGenConnection,
    entity: EntityInfo,
  ): Promise<{ success: boolean; updatedEntity: boolean }> {
    return this.manageSingleVirtualEntity(pool, entity);
  }

  public async RunManageSingleExternalEntityWithPool(
    pool: CodeGenConnection,
    entity: EntityInfo,
    router: ExternalDataSourceReadRouter,
    currentUser: UserInfo,
  ): Promise<{ success: boolean; updatedEntity: boolean; relationshipsUpdated: boolean }> {
    return this.manageSingleExternalEntity(pool, entity, router, currentUser);
  }
}

function makeLatestFeatureValuesEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'e-lfv',
    Name: 'MJ: Latest Feature Values',
    SchemaName: '__mj',
    BaseTable: 'vwLatestFeatureValues',
    BaseView: 'vwLatestFeatureValues',
    VirtualEntity: true,
    IncludeInAPI: true,
    EntityFields: [
      {
        ID: 'ef-id',
        EntityID: 'e-lfv',
        Name: 'ID',
        Type: 'uniqueidentifier',
        Length: 16,
        Precision: 0,
        Scale: 0,
        AllowsNull: false,
        IsPrimaryKey: true,
        IsUnique: true,
        Sequence: 1,
      },
      {
        ID: 'ef-entity-id',
        EntityID: 'e-lfv',
        Name: 'EntityID',
        Type: 'uniqueidentifier',
        Length: 16,
        Precision: 0,
        Scale: 0,
        AllowsNull: false,
        IsPrimaryKey: false,
        IsUnique: false,
        Sequence: 2,
      },
      {
        ID: 'ef-val-text',
        EntityID: 'e-lfv',
        Name: 'ValueText',
        Type: 'nvarchar',
        Length: -1,
        Precision: 0,
        Scale: 0,
        AllowsNull: true,
        IsPrimaryKey: false,
        IsUnique: false,
        Sequence: 3,
      },
    ],
    EntityPermissions: [],
  });
}

describe('PG-BUG-03: PostgreSQL virtual entity PK & view column type/nullability parity', () => {
  it('PostgreSQLCodeGenProvider.getViewColumnsSQL maps PG types to MJ-canonical types (not raw uuid/character varying)', () => {
    const pgProvider = new PostgreSQLCodeGenProvider();
    const sql = pgProvider.getViewColumnsSQL('__mj', 'vwLatestFeatureValues');
    expect(sql).toContain("'uniqueidentifier'");
    expect(sql).toContain("'nvarchar'");
    expect(sql).toContain("'datetimeoffset'");
    expect(sql).toContain("'bit'");
  });

  it('does NOT overwrite AllowsNull=false to true for a virtual entity PK or non-null column on PostgreSQL', async () => {
    const entity = makeLatestFeatureValuesEntity();
    vi.spyOn(Metadata.prototype, 'EntityByName').mockReturnValue(entity);

    const mm = new TestableVirtualMetadata(new PostgreSQLCodeGenProvider(), new PostgreSQLDialect());
    const idResult = await mm.RunManageSingleVirtualEntityField(
      entity,
      { FieldName: 'ID', Type: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, AllowsNull: true },
      1,
      false,
    );
    const entityIdResult = await mm.RunManageSingleVirtualEntityField(
      entity,
      { FieldName: 'EntityID', Type: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, AllowsNull: true },
      2,
      false,
    );

    expect(idResult.updatedField).toBe(false);
    expect(entityIdResult.updatedField).toBe(false);
    expect(mm.executedSQL).toEqual([]);
  });

  it('inserts a new virtual entity PK field with AllowsNull=false even when PG reports AllowsNull=true', async () => {
    const entity = new EntityInfo({
      ID: 'e-new-ve',
      Name: 'MJ: New Virtual View',
      SchemaName: '__mj',
      BaseTable: 'vwNewVirtual',
      BaseView: 'vwNewVirtual',
      VirtualEntity: true,
      IncludeInAPI: true,
      EntityFields: [],
      EntityPermissions: [],
    });
    vi.spyOn(Metadata.prototype, 'EntityByName').mockReturnValue(entity);

    const mm = new TestableVirtualMetadata(new PostgreSQLCodeGenProvider(), new PostgreSQLDialect());
    const res = await mm.RunManageSingleVirtualEntityField(
      entity,
      { FieldName: 'ID', Type: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, AllowsNull: true },
      1,
      true,
    );

    expect(res.updatedField).toBe(true);
    expect(mm.executedSQL).toHaveLength(1);
    expect(mm.executedSQL[0]).toMatch(/'uniqueidentifier',\s*false,/i);
  });

  it('SQL Server still syncs non-PK virtual entity nullability changes while enforcing PK AllowsNull=false', async () => {
    const entity = makeLatestFeatureValuesEntity();
    vi.spyOn(Metadata.prototype, 'EntityByName').mockReturnValue(entity);

    const mm = new TestableVirtualMetadata(new SQLServerCodeGenProvider(), new SQLServerDialect());
    const pkRes = await mm.RunManageSingleVirtualEntityField(
      entity,
      { FieldName: 'ID', Type: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, AllowsNull: true },
      1,
      false,
    );
    expect(pkRes.updatedField).toBe(false);

    const nonPkRes = await mm.RunManageSingleVirtualEntityField(
      entity,
      { FieldName: 'EntityID', Type: 'uniqueidentifier', Length: 16, Precision: 0, Scale: 0, AllowsNull: true },
      2,
      false,
    );
    expect(nonPkRes.updatedField).toBe(true);
    expect(mm.executedSQL[0]).toContain('AllowsNull=1');
  });

  it('PostgreSQLCodeGenProvider.getViewExistsSQL recognizes materialized views (relkind IN v, m) (Astra M5)', () => {
    const pgProvider = new PostgreSQLCodeGenProvider();
    const sql = pgProvider.getViewExistsSQL();
    expect(sql).toContain('pg_catalog.pg_class');
    expect(sql).toContain("c.relkind IN ('v', 'm')");
  });

  it('sets AllowsNull=false only for virtual soft PKs, preserves physical soft PK nullability (Astra Round 3 M13), and escapes apostrophes in UDT type names', async () => {
    const entity = makeLatestFeatureValuesEntity();
    vi.spyOn(Metadata.prototype, 'EntityByName').mockReturnValue(entity);
    const mm = new TestableVirtualMetadata(new PostgreSQLCodeGenProvider(), new PostgreSQLDialect());
    mm.queryRows = [{ IsPrimaryKey: true, IsSoftPrimaryKey: true, IsUnique: false, AllowsNull: true }];

    // Virtual entity soft PK (forceNotNull=true): enforces AllowsNull = false
    const writtenVirtual = await mm.RunApplySoftPrimaryKeys(
      { SchemaName: '__mj', TableName: 'vwComposite', PrimaryKey: [{ FieldName: 'Year' }] },
      'e-lfv',
      true,
      true,
    );
    expect(writtenVirtual).toBe(1);
    expect(mm.executedSQL[0]).toContain('"AllowsNull" = false');

    // Physical table soft PK (forceNotNull=false): preserves physical AllowsNull=true to prevent recurring PG schema-sync churn
    mm.executedSQL = [];
    const writtenPhysical = await mm.RunApplySoftPrimaryKeys(
      { SchemaName: '__mj', TableName: 'PhysicalTbl', PrimaryKey: [{ FieldName: 'Year' }] },
      'e-phys',
      false,
      false,
    );
    expect(writtenPhysical).toBe(0);
    expect(mm.executedSQL).toHaveLength(0);

    // L3: UDT name containing apostrophe is SQL-escaped
    mm.executedSQL = [];
    await mm.RunManageSingleVirtualEntityField(
      entity,
      { FieldName: 'CustomCol', Type: "O'Brien", Length: 16, Precision: 0, Scale: 0, AllowsNull: true },
      4,
      false,
    );
    expect(mm.executedSQL[0]).toContain("'O''Brien'");
  });

  it('preserves external source nullability for a fallback primary key instead of forcing AllowsNull=false (Astra M4)', async () => {
    const entity = new EntityInfo({
      ID: 'e-ext',
      Name: 'Ext: NullableView',
      SchemaName: 'ext',
      BaseTable: 'vwNullable',
      BaseView: 'vwNullable',
      VirtualEntity: false,
      IncludeInAPI: true,
      EntityFields: [],
      EntityPermissions: [],
    });
    vi.spyOn(Metadata.prototype, 'EntityByName').mockReturnValue(entity);
    const mm = new TestableVirtualMetadata(new PostgreSQLCodeGenProvider(), new PostgreSQLDialect());
    await mm.RunManageSingleVirtualEntityField(
      entity,
      { FieldName: 'Col0', Type: 'nvarchar', Length: 100, Precision: 0, Scale: 0, AllowsNull: true },
      1,
      true,
      true,
      true,
      true, // fallback PK
    );
    expect(mm.executedSQL[0]).toMatch(/'nvarchar',\s*true,/i);
  });

  it('inserts new fields with apply-time MAX+1 then shifts and assigns contiguous 1..N ordinals for reordered keys and middle insertions (Astra Round 2 M11 + Round 3 M8)', async () => {
    // Composite key seeded as [Year (seq 1), RegionID (seq 2)], view projects [RegionID (1), MiddleCol (2), Year (3)]
    const entity = new EntityInfo({
      ID: 'e-comp-ve',
      Name: 'Monthly Region Sales',
      SchemaName: 'sales',
      BaseTable: 'vwMonthlyRegionSales',
      BaseView: 'vwMonthlyRegionSales',
      VirtualEntity: true,
      IncludeInAPI: true,
      EntityFields: [
        { ID: 'f-year', EntityID: 'e-comp-ve', Name: 'Year', Sequence: 1, Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: false, IsPrimaryKey: true, IsUnique: false },
        { ID: 'f-region', EntityID: 'e-comp-ve', Name: 'RegionID', Sequence: 2, Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: false, IsPrimaryKey: true, IsUnique: false },
      ],
      EntityPermissions: [],
    });
    vi.spyOn(Metadata.prototype, 'EntityByName').mockReturnValue(entity);
    const mm = new TestableVirtualMetadata(new PostgreSQLCodeGenProvider(), new PostgreSQLDialect());
    mm.queryRows = [
      { FieldName: 'RegionID', Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: true },
      { FieldName: 'MiddleCol', Type: 'decimal', Length: 9, Precision: 18, Scale: 2, AllowsNull: true },
      { FieldName: 'Year', Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: true },
    ];

    const res = await mm.RunManageSingleVirtualEntity(entity);
    expect(res.success).toBe(true);
    // 1) New field inserted first using apply-time COALESCE(MAX("Sequence"), 0) + 1
    const insertIdx = mm.executedSQL.findIndex((s) => s.includes('INSERT INTO') && s.includes("'MiddleCol'"));
    expect(insertIdx).toBe(0);
    // 2) Reordered fields (both existing and newly inserted) shifted into collision-free range
    const shiftIdx = mm.executedSQL.findIndex((s) => /SET\s+"Sequence"\s*=\s*"Sequence"\s*\+\s*100\d+/i.test(s));
    expect(shiftIdx).toBeGreaterThan(insertIdx);
    // 3) Final contiguous 1, 2, 3 ordinals assigned AFTER shift: RegionID=1, MiddleCol=2, Year=3
    const regionUpdateIdx = mm.executedSQL.findIndex((s) => s.includes("'f-region'") && /"?Sequence"?\s*=\s*1\b/i.test(s));
    const yearUpdateIdx = mm.executedSQL.findIndex((s) => s.includes("'f-year'") && /"?Sequence"?\s*=\s*3\b/i.test(s));
    const middleFinalIdx = mm.executedSQL.findIndex((s) => s.includes('UPDATE') && /"?Sequence"?\s*=\s*2\b/i.test(s) && !s.includes("'f-region'") && !s.includes("'f-year'"));
    expect(regionUpdateIdx).toBeGreaterThan(shiftIdx);
    expect(yearUpdateIdx).toBeGreaterThan(shiftIdx);
    expect(middleFinalIdx).toBeGreaterThan(shiftIdx);
  });

  it('M13 + L3: PostgreSQLCodeGenProvider.getViewColumnsSQL resolves recursive domain chains and decodes signed 11-bit numeric scale', () => {
    const pgProvider = new PostgreSQLCodeGenProvider();
    const sql = pgProvider.getViewColumnsSQL('sales', 'vwDomainTest');
    expect(sql).toContain('WITH RECURSIVE');
    expect(sql).toContain("typtype = 'd'");
    expect(sql).toContain('typbasetype');
    expect(sql).toContain('COALESCE(NULLIF(');
    expect(sql).toContain('AS eff_typmod');
    expect(sql).toContain('((tm.eff_typmod - 4) >> 16) & 65535');
    // L3: signed 11-bit scale decoding so numeric(3,-2) yields -2 instead of 2046
    expect(sql).toContain('& 2047');
    expect(sql).toContain('>= 1024');
    expect(sql).toContain('- 2048');
    expect(sql).not.toContain('(tm.eff_typmod - 4) & 65535');

    // Verify exact arithmetic of PG numeric typmod encoding/decoding for positive, zero, and negative scales
    const decodePgNumeric = (precision: number, scale: number) => {
      const typmod = ((precision << 16) | (scale & 0x7ff)) + 4;
      const decodedPrecision = ((typmod - 4) >> 16) & 65535;
      const rawScale = (typmod - 4) & 2047;
      const decodedScale = rawScale >= 1024 ? rawScale - 2048 : rawScale;
      return { decodedPrecision, decodedScale };
    };
    expect(decodePgNumeric(12, 2)).toEqual({ decodedPrecision: 12, decodedScale: 2 });
    expect(decodePgNumeric(10, 0)).toEqual({ decodedPrecision: 10, decodedScale: 0 });
    expect(decodePgNumeric(3, -2)).toEqual({ decodedPrecision: 3, decodedScale: -2 });
    expect(decodePgNumeric(5, -1000)).toEqual({ decodedPrecision: 5, decodedScale: -1000 });
  });

  it('M8: rolls back temporary sequence shift and publishes ZERO captured SQL when a final write fails on [A,B] -> [B,A] on both PostgreSQL and SQL Server', async () => {
    for (const { name, provider, dialect } of [
      { name: 'postgresql', provider: new PostgreSQLCodeGenProvider(), dialect: new PostgreSQLDialect() },
      { name: 'sqlserver', provider: new SQLServerCodeGenProvider(), dialect: new SQLServerDialect() },
    ]) {
      const committedState = new Map<string, number>([
        ['f-a', 1],
        ['f-b', 2],
      ]);
      let txState: Map<string, number> | null = null;
      let commitCount = 0;
      let rollbackCount = 0;

      const publishedSQL: string[] = [];
      let injectedFailureTriggered = false;

      const applyStatement = (sql: string, state: Map<string, number>): void => {
        const shiftMatch = sql.match(/SET\s+["\[]?Sequence["\]]?\s*=\s*["\[]?Sequence["\]]?\s*\+\s*(\d+)[\s\S]*WHERE\s+["\[]?ID["\]]?\s+IN\s*\(([^)]+)\)/i);
        if (shiftMatch) {
          const offset = Number(shiftMatch[1]);
          const ids = [...shiftMatch[2].matchAll(/'([^']+)'/g)].map((m) => m[1]);
          for (const id of ids) {
            state.set(id, (state.get(id) ?? 0) + offset);
          }
          return;
        }
        const assignMatch = sql.match(/["\[]?Sequence["\]]?\s*=\s*(\d+)[\s\S]*WHERE\s+["\[]?ID["\]]?\s*=\s*'([^']+)'/i);
        if (assignMatch) {
          const nextSeq = Number(assignMatch[1]);
          const id = assignMatch[2];
          if (id === 'f-a' && nextSeq === 2) {
            injectedFailureTriggered = true;
            throw new Error(`injected final-write failure for A on ${name}`);
          }
          state.set(id, nextSeq);
        }
      };

      const transactionalPool: CodeGenConnection = {
        Dialect: dialect,
        query: vi.fn(async (sql: string) => {
          applyStatement(sql, committedState);
          return { recordset: [] };
        }),
        queryWithParams: vi.fn(async () => ({ recordset: [] })),
        executeStoredProcedure: vi.fn(async () => ({ recordset: [] })),
        beginTransaction: vi.fn(async (): Promise<CodeGenTransaction> => {
          txState = new Map(committedState);
          return {
            query: async (sql: string) => {
              applyStatement(sql, txState!);
              return { recordset: [] };
            },
            commit: async () => {
              commitCount++;
              committedState.clear();
              for (const [k, v] of txState!) committedState.set(k, v);
              txState = null;
            },
            rollback: async () => {
              rollbackCount++;
              txState = null;
            },
          };
        }),
      };

      const entity = new EntityInfo({
        ID: `e-swap-${name}`,
        Name: `Swap View ${name}`,
        SchemaName: 'sales',
        BaseTable: 'vwSwap',
        BaseView: 'vwSwap',
        VirtualEntity: true,
        IncludeInAPI: true,
        EntityFields: [
          { ID: 'f-a', EntityID: `e-swap-${name}`, Name: 'A', Sequence: 1, Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: false, IsPrimaryKey: true, IsUnique: true },
          { ID: 'f-b', EntityID: `e-swap-${name}`, Name: 'B', Sequence: 2, Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: true, IsPrimaryKey: false, IsUnique: false },
        ],
        EntityPermissions: [],
      });
      vi.spyOn(Metadata.prototype, 'EntityByName').mockReturnValue(entity);

      const mm = new TestableVirtualMetadata(provider, dialect);
      const appendSpy = vi.spyOn(SQLLogging, 'AppendToSQLLogFile').mockImplementation(async (sql) => {
        publishedSQL.push(sql);
      });
      const logAndExecSpy = vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (p, sql) => {
        publishedSQL.push(sql);
        await p.query(sql);
        return [];
      });
      mm.queryRows = [
        { FieldName: 'B', Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: true },
        { FieldName: 'A', Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: false },
      ];

      const res = await mm.RunManageSingleVirtualEntityWithPool(transactionalPool, entity);
      expect(injectedFailureTriggered).toBe(true);
      expect(res.success).toBe(false);
      expect(res.updatedEntity).toBe(false);
      expect(rollbackCount).toBe(1);
      expect(commitCount).toBe(0);
      // A must remain at sequence 1 (rolled back), NOT stuck at 10003!
      expect(committedState.get('f-a')).toBe(1);
      expect(committedState.get('f-b')).toBe(2);
      // Zero partial SQL published to SQLLogging
      expect(publishedSQL).toEqual([]);
      appendSpy.mockRestore();
      logAndExecSpy.mockRestore();
    }
  });

  it('M8 (external entities): rolls back temporary sequence shift and publishes ZERO captured SQL when a final write fails on [A,B] -> [B,A]', async () => {
    const committedState = new Map<string, number>([
      ['ext-a', 1],
      ['ext-b', 2],
    ]);
    let txState: Map<string, number> | null = null;
    let commitCount = 0;
    let rollbackCount = 0;
    let injectedFailureTriggered = false;
    const publishedSQL: string[] = [];

    const applyStatement = (sql: string, state: Map<string, number>): void => {
      const shiftMatch = sql.match(/SET\s+["\[]?Sequence["\]]?\s*=\s*["\[]?Sequence["\]]?\s*\+\s*(\d+)[\s\S]*WHERE\s+["\[]?ID["\]]?\s+IN\s*\(([^)]+)\)/i);
      if (shiftMatch) {
        const offset = Number(shiftMatch[1]);
        const ids = [...shiftMatch[2].matchAll(/'([^']+)'/g)].map((m) => m[1]);
        for (const id of ids) state.set(id, (state.get(id) ?? 0) + offset);
        return;
      }
      const assignMatch = sql.match(/["\[]?Sequence["\]]?\s*=\s*(\d+)[\s\S]*WHERE\s+["\[]?ID["\]]?\s*=\s*'([^']+)'/i);
      if (assignMatch) {
        const nextSeq = Number(assignMatch[1]);
        const id = assignMatch[2];
        if (id === 'ext-a' && nextSeq === 2) {
          injectedFailureTriggered = true;
          throw new Error('injected final-write failure on external entity');
        }
        state.set(id, nextSeq);
      }
    };

    const pgDialect = new PostgreSQLDialect();
    const transactionalPool: CodeGenConnection = {
      Dialect: pgDialect,
      query: vi.fn(async () => ({ recordset: [] })),
      queryWithParams: vi.fn(async () => ({ recordset: [] })),
      executeStoredProcedure: vi.fn(async () => ({ recordset: [] })),
      beginTransaction: vi.fn(async (): Promise<CodeGenTransaction> => {
        txState = new Map(committedState);
        return {
          query: async (sql: string) => {
            applyStatement(sql, txState!);
            return { recordset: [] };
          },
          commit: async () => {
            commitCount++;
            committedState.clear();
            for (const [k, v] of txState!) committedState.set(k, v);
            txState = null;
          },
          rollback: async () => {
            rollbackCount++;
            txState = null;
          },
        };
      }),
    };

    const extEntity = new EntityInfo({
      ID: 'e-ext-swap',
      Name: 'Remote Swap',
      SchemaName: 'remote',
      BaseTable: 'RemoteSwap',
      BaseView: 'vwRemoteSwap',
      ExternalDataSourceID: 'ds-1',
      ExternalObjectName: 'RemoteSwap',
      VirtualEntity: false,
      EntityFields: [
        { ID: 'ext-a', EntityID: 'e-ext-swap', Name: 'A', Sequence: 1, Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: false, IsPrimaryKey: true, IsUnique: true },
        { ID: 'ext-b', EntityID: 'e-ext-swap', Name: 'B', Sequence: 2, Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: true, IsPrimaryKey: false, IsUnique: false },
      ],
    });
    vi.spyOn(Metadata.prototype, 'EntityByName').mockReturnValue(extEntity);

    class StubExternalRouter extends ExternalDataSourceReadRouter {
      public override async RunViewExternal<T = unknown>(
        _entity: EntityInfo,
        _params: RunViewParams,
        _contextUser?: UserInfo,
        _provider?: IMetadataProvider,
      ): Promise<RunViewResult<T>> {
        throw new Error('Not used in sequence rollback test');
      }

      public override async LoadExternalRecord<T = unknown>(
        _entity: EntityInfo,
        _compositeKey: CompositeKey,
        _contextUser?: UserInfo,
        _provider?: IMetadataProvider,
      ): Promise<RunViewResult<T>> {
        throw new Error('Not used in sequence rollback test');
      }

      public override async RunQueryExternal(
        _externalDataSourceID: string,
        _queryID: string,
        _queryName: string,
        _sql: string,
        _params: RunQueryParams,
        _contextUser?: UserInfo,
        _provider?: IMetadataProvider,
      ): Promise<RunQueryResult> {
        throw new Error('Not used in sequence rollback test');
      }

      public override async GetCacheTTLSeconds(): Promise<number> {
        return 0;
      }

      public override async IntrospectExternalSchema(): Promise<ExternalSchemaDescriptor> {
        return {
          Objects: [
            {
              Schema: 'remote',
              Name: 'RemoteSwap',
              ObjectType: 'table',
              Columns: [
                { Name: 'B', NativeType: 'int', Nullable: true, IsPrimaryKey: false },
                { Name: 'A', NativeType: 'int', Nullable: false, IsPrimaryKey: true },
              ],
              Relationships: [],
            },
          ],
        };
      }
    }
    const fakeRouter = new StubExternalRouter();

    const mm = new TestableVirtualMetadata(new PostgreSQLCodeGenProvider(), pgDialect);
    const appendSpy = vi.spyOn(SQLLogging, 'AppendToSQLLogFile').mockImplementation(async (sql) => {
      publishedSQL.push(sql);
    });
    const res = await mm.RunManageSingleExternalEntityWithPool(transactionalPool, extEntity, fakeRouter, new UserInfo());
    expect(injectedFailureTriggered).toBe(true);
    expect(res.success).toBe(false);
    expect(res.updatedEntity).toBe(false);
    expect(rollbackCount).toBe(1);
    expect(commitCount).toBe(0);
    expect(committedState.get('ext-a')).toBe(1);
    expect(committedState.get('ext-b')).toBe(2);
    expect(publishedSQL).toEqual([]);
    appendSpy.mockRestore();
  });

  it('M14: moving a virtual soft PK from A to B restores A nullability & clears IsUnique, promotes B with AllowsNull=false & IsUnique=true, and LLM composite PKs set AllowsNull=false with IsUnique=false', async () => {
    const pgProvider = new PostgreSQLCodeGenProvider();
    const pgDialect = new PostgreSQLDialect();
    const mm = new TestableVirtualMetadata(pgProvider, pgDialect);

    // 1) Simulate moving virtual soft PK from A -> B on PostgreSQL
    type FieldState = { Name: string; IsPrimaryKey: boolean; IsSoftPrimaryKey: boolean; IsUnique: boolean; AllowsNull: boolean };
    const fieldStates: FieldState[] = [
      { Name: 'A', IsPrimaryKey: true, IsSoftPrimaryKey: true, IsUnique: true, AllowsNull: false },
      { Name: 'B', IsPrimaryKey: false, IsSoftPrimaryKey: false, IsUnique: false, AllowsNull: true },
    ];
    const capturedSoftPkSQL: string[] = [];
    class DynamicSoftPKMetadata extends TestableVirtualMetadata {
      protected override async runQuery(_pool: CodeGenConnection, sql: string): Promise<CodeGenQueryResult> {
        if (sql.includes('pg_catalog.pg_class')) {
          return {
            recordset: [
              { FieldName: 'A', Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: true },
              { FieldName: 'B', Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: true },
            ],
          };
        }
        if (sql.includes('"Entity"') && sql.includes('BaseTable')) {
          return { recordset: [{ ID: 'e-move' }] };
        }
        const byField = sql.match(/"Name"\s*=\s*'([^']+)'/);
        if (byField) {
          return { recordset: fieldStates.filter((f) => f.Name === byField[1]) };
        }
        if (sql.includes('"EntityField"')) {
          return { recordset: fieldStates };
        }
        return { recordset: [] };
      }
    }

    const mover = new DynamicSoftPKMetadata(pgProvider, pgDialect);
    // Install spy AFTER constructing mover so TestableVirtualMetadata's constructor does not replace it
    const softPkSpy = vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (_pool, sql) => {
      capturedSoftPkSQL.push(sql);
      const nameMatch = sql.match(/"Name"\s*=\s*'([^']+)'/i);
      const f = fieldStates.find((x) => x.Name === nameMatch?.[1]);
      if (f) {
        if (/"IsPrimaryKey"\s*=\s*true/i.test(sql)) f.IsPrimaryKey = true;
        if (/"IsPrimaryKey"\s*=\s*false/i.test(sql)) f.IsPrimaryKey = false;
        if (/"IsSoftPrimaryKey"\s*=\s*true/i.test(sql)) f.IsSoftPrimaryKey = true;
        if (/"IsSoftPrimaryKey"\s*=\s*false/i.test(sql)) f.IsSoftPrimaryKey = false;
        if (/"IsUnique"\s*=\s*true/i.test(sql)) f.IsUnique = true;
        if (/"IsUnique"\s*=\s*false/i.test(sql)) f.IsUnique = false;
        if (/"AllowsNull"\s*=\s*true/i.test(sql)) f.AllowsNull = true;
        if (/"AllowsNull"\s*=\s*false/i.test(sql)) f.AllowsNull = false;
      }
      return [];
    });
    await mover.RunApplySoftKeysToTables(
      FAKE_POOL,
      [{ SchemaName: 'sales', TableName: 'vwMove', PrimaryKey: [{ FieldName: 'B' }] }],
      true,
    );
    softPkSpy.mockRestore();

    expect(fieldStates.find((f) => f.Name === 'B')).toEqual({
      Name: 'B',
      IsPrimaryKey: true,
      IsSoftPrimaryKey: true,
      IsUnique: true,
      AllowsNull: false,
    });
    expect(fieldStates.find((f) => f.Name === 'A')).toEqual({
      Name: 'A',
      IsPrimaryKey: false,
      IsSoftPrimaryKey: false,
      IsUnique: false,
      AllowsNull: true,
    });

    // 2) LLM-selected composite PK sets AllowsNull=false and IsUnique=false (NEVER individually IsUnique=true)
    const llmSQL: string[] = [];
    vi.spyOn(SQLLogging, 'LogSQLAndExecute').mockImplementation(async (_pool, sql) => {
      llmSQL.push(sql);
      return [];
    });
    const compositeEntity = new EntityInfo({
      ID: 'e-llm-comp',
      Name: 'Sales By Region Year',
      SchemaName: 'sales',
      BaseTable: 'vwSalesByRegionYear',
      BaseView: 'vwSalesByRegionYear',
      VirtualEntity: true,
      EntityFields: [
        { ID: 'f-0', EntityID: 'e-llm-comp', Name: 'DefaultFirstCol', Sequence: 1, Type: 'nvarchar', Length: 100, AllowsNull: false, IsPrimaryKey: true, IsSoftPrimaryKey: false, IsUnique: true },
        { ID: 'f-1', EntityID: 'e-llm-comp', Name: 'RegionID', Sequence: 2, Type: 'int', Length: 4, AllowsNull: true, IsPrimaryKey: false, IsSoftPrimaryKey: false, IsUnique: false },
        { ID: 'f-2', EntityID: 'e-llm-comp', Name: 'SaleYear', Sequence: 3, Type: 'int', Length: 4, AllowsNull: true, IsPrimaryKey: false, IsSoftPrimaryKey: false, IsUnique: false },
      ],
    });
    mm.queryRows = [
      { FieldName: 'DefaultFirstCol', Type: 'nvarchar', Length: 100, Precision: 0, Scale: 0, AllowsNull: true },
      { FieldName: 'RegionID', Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: true },
      { FieldName: 'SaleYear', Type: 'int', Length: 4, Precision: 10, Scale: 0, AllowsNull: true },
    ];
    await mm.RunApplyLLMPrimaryKeys(FAKE_POOL, compositeEntity, ['RegionID', 'SaleYear'], '__mj');
    const combinedComposite = llmSQL.join('\n');
    expect(combinedComposite).toMatch(/SET[\s\S]*"?IsPrimaryKey"?\s*=\s*true[\s\S]*"?IsUnique"?\s*=\s*false[\s\S]*"?AllowsNull"?\s*=\s*false[\s\S]*"?Name"?\s*=\s*'RegionID'/i);
    expect(combinedComposite).toMatch(/SET[\s\S]*"?IsPrimaryKey"?\s*=\s*true[\s\S]*"?IsUnique"?\s*=\s*false[\s\S]*"?AllowsNull"?\s*=\s*false[\s\S]*"?Name"?\s*=\s*'SaleYear'/i);
    // Retracted default PK restores AllowsNull=true
    expect(combinedComposite).toMatch(/SET[\s\S]*"?IsPrimaryKey"?\s*=\s*false[\s\S]*"?IsUnique"?\s*=\s*false[\s\S]*"?AllowsNull"?\s*=\s*true[\s\S]*"?Name"?\s*=\s*'DefaultFirstCol'/i);

    // 3) LLM-selected single-column PK sets AllowsNull=false AND IsUnique=true
    llmSQL.length = 0;
    await mm.RunApplyLLMPrimaryKeys(FAKE_POOL, compositeEntity, ['RegionID'], '__mj');
    const combinedSingle = llmSQL.join('\n');
    expect(combinedSingle).toMatch(/SET[\s\S]*"?IsPrimaryKey"?\s*=\s*true[\s\S]*"?IsUnique"?\s*=\s*true[\s\S]*"?AllowsNull"?\s*=\s*false[\s\S]*"?Name"?\s*=\s*'RegionID'/i);
  });
});
