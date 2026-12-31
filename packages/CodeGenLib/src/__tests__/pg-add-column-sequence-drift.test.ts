import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, Metadata } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import type { SQLDialect } from '@memberjunction/sql-dialect';

vi.mock('mssql', () => ({}));
vi.mock('../Config/config', () => {
  const cfg = {
    dbPlatform: 'postgresql',
    excludeSchemas: ['sys', 'staging'],
    baseViewExcludedFields: [] as string[],
    mjCoreSchema: '__mj',
  };
  return {
    configInfo: cfg,
    currentWorkingDirectory: '/tmp',
    GetSettingValue: vi.fn(),
    MjCoreSchema: () => cfg.mjCoreSchema,
    DbPlatform: () => cfg.dbPlatform,
    OutputDir: () => '/tmp',
  };
});
vi.mock('../Misc/status_logging', () => ({
  logError: vi.fn(),
  LogMessage: vi.fn(),
  logStatus: vi.fn(),
  LogWarning: vi.fn(),
  StartSpinner: vi.fn(),
  UpdateSpinner: vi.fn(),
  SucceedSpinner: vi.fn(),
}));
vi.mock('../Misc/advanced_generation', () => ({ AdvancedGeneration: class {} }));
vi.mock('../Misc/sql_logging', () => ({ SQLLogging: { LogSQLAndExecute: vi.fn(async () => undefined) } }));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: class {} }));

import { ManageMetadataBase } from '../Database/manage-metadata';
import { SQLUtilityBase } from '../Database/sql';
import { EntitiesNotInExcludedSchemas } from '../Database/schema-filters';
import { OutOfScopeISAChildrenWithInScopeParent } from '../Database/sql_codegen';
import { EntityInCustomBaseViewRefreshScope } from '../Database/schema-filters';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { BuildMetadataSupportObjectsSQL } from '../Database/providers/postgresql/metadataSupportObjects';
import { BuildHealSchemaRoutineParams } from '../Database/heal-schema-params';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { configInfo } from '../Config/config';
import {
  ResetBaseViewExclusionsPermitted,
  SetBaseViewExclusionsPermitted,
  type CodeGenConnection,
  type CodeGenDatabaseProvider,
  type CodeGenQueryResult,
  type CodeGenTransaction,
} from '../Database/codeGenDatabaseProvider';

function makeFakeConnection(
  queryImpl: (sql: string) => Promise<CodeGenQueryResult>,
  dialect: SQLDialect = new PostgreSQLDialect(),
): CodeGenConnection {
  return {
    Dialect: dialect,
    query: queryImpl,
    queryWithParams: vi.fn(async () => ({ recordset: [] })),
    executeStoredProcedure: vi.fn(async () => ({ recordset: [] })),
    beginTransaction: vi.fn(async () => ({} as CodeGenTransaction)),
  };
}

class TestableSequenceDriftProbe extends ManageMetadataBase {
  public lastSQL = '';
  public rows: Record<string, unknown>[] = [];
  public shouldThrow = false;
  constructor(private readonly _testDialect: SQLDialect) {
    super();
  }
  protected override get dialect(): SQLDialect {
    return this._testDialect;
  }
  protected override async runQuery(_pool: CodeGenConnection, sql: string): Promise<CodeGenQueryResult> {
    this.lastSQL = sql;
    if (this.shouldThrow) {
      throw new Error('simulated catalog failure');
    }
    return { recordset: this.rows } as CodeGenQueryResult;
  }
}

describe('PG-BUG-08: ALTER TABLE ADD COLUMN on table with virtual FK columns keeps EntityField sequence aligned', () => {
  it('RecompileAllBaseViews on PostgreSQL detects base views missing newly-added physical table columns, includes them when baseViewExcludedFields is set, and tracks repaired views (PG-BUG-08 + Astra H7/M12/M13/M14/L4)', async () => {
    const origExclusions = configInfo.baseViewExcludedFields;
    try {
      SetBaseViewExclusionsPermitted(true);
      configInfo.baseViewExcludedFields = ['MJ Quant: Day Trades.Hidden,Comma'];
      const dayTradeEntity = new EntityInfo({
        ID: 'e-daytrade',
        Name: 'MJ Quant: Day Trades',
        SchemaName: 'mj_quant',
        BaseTable: 'DayTrade',
        BaseTableCodeName: 'DayTrade',
        BaseView: 'vwDayTrades',
        BaseViewGenerated: true,
        VirtualEntity: false,
        IncludeInAPI: true,
        EntityFields: [
          { ID: 'f1', Name: 'ID', Sequence: 1, IsVirtual: false, IsPrimaryKey: true },
          { ID: 'f2', Name: 'AccountID', Sequence: 2, IsVirtual: false },
          { ID: 'f3', Name: 'Hidden,Comma', Sequence: 3, IsVirtual: false },
          { ID: 'f4', Name: 'Account', Sequence: 4, IsVirtual: true },
        ],
        EntityPermissions: [],
      });
      const excludedSchemaEntity = new EntityInfo({
        ID: 'e-excluded',
        Name: 'Excluded App: Notes',
        SchemaName: 'app_temp',
        BaseTable: 'Note',
        BaseTableCodeName: 'Note',
        BaseView: 'vwNotes',
        BaseViewGenerated: true,
        VirtualEntity: false,
        IncludeInAPI: true,
        EntityFields: [{ ID: 'fn1', Name: 'ID', Sequence: 1, IsVirtual: false, IsPrimaryKey: true }],
        EntityPermissions: [],
      });

      vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([dayTradeEntity, excludedSchemaEntity]);

      const pgProvider = new PostgreSQLCodeGenProvider();
      const regenerated: Array<{ name: string; sql: string }> = [];
      pgProvider.regenerateBaseView = vi.fn(async (entity: EntityInfo, viewSQL: string) => {
        regenerated.push({ name: entity.Name, sql: viewSQL });
      });

      const util = new SQLUtilityBase();
      util.DBProvider = pgProvider as CodeGenDatabaseProvider;

      let driftQuerySeen = '';
      const fakePool = makeFakeConnection(
        vi.fn(async (sql: string) => {
          if (sql.includes('LIMIT 0')) {
            return { recordset: [] };
          }
          if (sql.includes('pg_attribute')) {
            driftQuerySeen = sql;
            return {
              recordset: [
                {
                  SchemaName: 'mj_quant',
                  ViewName: 'vwDayTrades',
                  EntityName: 'MJ Quant: Day Trades',
                  MissingColumn: 'Hidden,Comma',
                },
                {
                  SchemaName: 'mj_quant',
                  ViewName: 'vwDayTrades',
                  EntityName: 'MJ Quant: Day Trades',
                  MissingColumn: 'BookEpoch',
                },
              ],
            };
          }
          return { recordset: [] };
        }),
      );

      // Case-insensitive + wildcard excludeSchemas ('APP_%') must exclude app_temp (M14)
      const ok = await util.RecompileAllBaseViews(fakePool, ['SYS', 'APP_%'], false);
      expect(ok).toBe(true);
      // H7: restricts base tables to ordinary tables ('r'), matching vwSQLTablesAndEntities
      expect(driftQuerySeen).toContain("bt.relkind = 'r'");
      expect(driftQuerySeen).not.toContain("'p'");
      // M14: app_temp was excluded so it was never queried
      expect(driftQuerySeen).not.toContain('app_temp');
      // M12: regenerated view SQL includes the newly-added physical column BookEpoch even with baseViewExcludedFields
      expect(regenerated).toHaveLength(1);
      expect(regenerated[0].name).toBe('MJ Quant: Day Trades');
      expect(regenerated[0].sql).toContain('"BookEpoch"');
      expect(regenerated[0].sql).not.toContain('"Hidden,Comma"');
      // M13: repaired entity is recorded so Step 2 force-logs its CREATE VIEW SQL
      expect(SQLUtilityBase.RepairedBaseViewEntityNames.has('MJ Quant: Day Trades')).toBe(true);
    } finally {
      ResetBaseViewExclusionsPermitted();
      configInfo.baseViewExcludedFields = origExclusions;
      SQLUtilityBase.RepairedBaseViewEntityNames.clear();
    }
  });

  it('RecompileAllBaseViews marks bSuccess=false when stale-view catalog probe throws (Astra M15)', async () => {
    const entity = new EntityInfo({
      ID: 'e-probe-err',
      Name: 'MJ Quant: Positions',
      SchemaName: 'mj_quant',
      BaseTable: 'Position',
      BaseTableCodeName: 'Position',
      BaseView: 'vwPositions',
      BaseViewGenerated: true,
      VirtualEntity: false,
      IncludeInAPI: true,
      EntityFields: [{ ID: 'p1', Name: 'ID', Sequence: 1, IsVirtual: false, IsPrimaryKey: true }],
      EntityPermissions: [],
    });
    vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([entity]);

    const pgProvider = new PostgreSQLCodeGenProvider();
    const util = new SQLUtilityBase();
    util.DBProvider = pgProvider as CodeGenDatabaseProvider;

    const failingPool = makeFakeConnection(
      vi.fn(async (sql: string) => {
        if (sql.includes('pg_attribute')) {
          throw new Error('permission denied for pg_catalog');
        }
        return { recordset: [] };
      }),
    );

    const ok = await util.RecompileAllBaseViews(failingPool, [], false);
    expect(ok).toBe(false);
    expect(util.LastRecompileHadHardFailure).toBe(true);
  });

  it('Med #6: Pass 1 base-view regeneration failure stays non-fatal (LastRecompileHadHardFailure=false) on PG and SQL Server, while catalog probe errors remain hard failures', async () => {
    const entity = new EntityInfo({
      ID: 'e-soft-delete-transition',
      Name: 'MJ Quant: SoftDeleteTransition',
      SchemaName: 'mj_quant',
      BaseTable: 'SoftDeleteTransition',
      BaseTableCodeName: 'SoftDeleteTransition',
      BaseView: 'vwSoftDeleteTransitions',
      BaseViewGenerated: true,
      VirtualEntity: false,
      IncludeInAPI: true,
      EntityFields: [
        { ID: 'sd1', Name: 'ID', Sequence: 1, IsVirtual: false, IsPrimaryKey: true },
        { ID: 'sd2', Name: 'HiddenCol', Sequence: 2, IsVirtual: false },
      ],
      EntityPermissions: [],
    });
    vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([entity]);

    // 1. PostgreSQL Pass 1 view regeneration error (e.g. __mj_DeletedAt not added yet) must NOT set LastRecompileHadHardFailure
    const pgProvider = new PostgreSQLCodeGenProvider();
    pgProvider.regenerateBaseView = vi.fn(async () => {
      throw new Error('column b.__mj_DeletedAt does not exist');
    });
    const pgUtil = new SQLUtilityBase();
    pgUtil.DBProvider = pgProvider as CodeGenDatabaseProvider;
    const pgPool = makeFakeConnection(
      vi.fn(async (sql: string) => {
        if (sql.includes('pg_attribute')) {
          return {
            recordset: [
              { SchemaName: 'mj_quant', ViewName: 'vwSoftDeleteTransitions', EntityName: 'MJ Quant: SoftDeleteTransition', MissingColumn: 'NewCol' },
            ],
          };
        }
        return { recordset: [] };
      }),
    );
    const pgOk = await pgUtil.RecompileAllBaseViews(pgPool, [], false);
    expect(pgOk).toBe(false);
    expect(pgUtil.LastRecompileHadHardFailure).toBe(false);
    expect(SQLUtilityBase.RepairedBaseViewEntityNames.has('MJ Quant: SoftDeleteTransition')).toBe(false);

    // 2. SQL Server Pass 1 view regeneration failure must NOT set LastRecompileHadHardFailure
    const ssProvider = new SQLServerCodeGenProvider();
    const ssUtil = new SQLUtilityBase();
    ssUtil.DBProvider = ssProvider as CodeGenDatabaseProvider;
    vi.spyOn(ssUtil, 'ExecuteSQLScript').mockResolvedValue(false);
    const ssRegenFailPool = makeFakeConnection(
      vi.fn(async (sql: string) => {
        if (sql.includes('vwSoftDeleteTransitions')) {
          throw new Error('Invalid column name __mj_DeletedAt');
        }
        return { recordset: [] };
      }),
      new SQLServerDialect(),
    );
    const ssRegenOk = await ssUtil.RecompileAllBaseViews(ssRegenFailPool, [], false);
    expect(ssRegenOk).toBe(false);
    expect(ssUtil.LastRecompileHadHardFailure).toBe(false);
    expect(SQLUtilityBase.RepairedBaseViewEntityNames.has('MJ Quant: SoftDeleteTransition')).toBe(false);

    // 3. SQL Server catalog drift probe failure MUST still set LastRecompileHadHardFailure=true
    const origExclusions = configInfo.baseViewExcludedFields;
    try {
      SetBaseViewExclusionsPermitted(true);
      configInfo.baseViewExcludedFields = ['MJ Quant: SoftDeleteTransition.HiddenCol'];
      const ssProbeUtil = new SQLUtilityBase();
      ssProbeUtil.DBProvider = new SQLServerCodeGenProvider() as CodeGenDatabaseProvider;
      vi.spyOn(ssProbeUtil, 'ExecuteSQLScript').mockResolvedValue(true);
      const ssProbeFailPool = makeFakeConnection(
        vi.fn(async (sql: string) => {
          if (sql.includes('sys.columns')) {
            throw new Error('VIEW DEFINITION permission denied on sys.columns');
          }
          return { recordset: [] };
        }),
        new SQLServerDialect(),
      );
      const ssProbeOk = await ssProbeUtil.RecompileAllBaseViews(ssProbeFailPool, [], false);
      expect(ssProbeOk).toBe(false);
      expect(ssProbeUtil.LastRecompileHadHardFailure).toBe(true);
    } finally {
      ResetBaseViewExclusionsPermitted();
      configInfo.baseViewExcludedFields = origExclusions;
      SQLUtilityBase.RepairedBaseViewEntityNames.clear();
    }
  });

  it('FindPass2DriftEntities filters VirtualEntity=false, supports case-insensitive wildcard excludeSchemas, and surfaces probeFailed (Astra M14/M15/L5)', async () => {
    const pg = new TestableSequenceDriftProbe(new PostgreSQLDialect());
    pg.rows = [{ Entity: 'MJ Quant: Day Trades' }];
    const res = await pg.FindPass2DriftEntities(makeFakeConnection(async () => ({ recordset: [] })), ['SYS', 'app_%']);
    expect(res).toEqual({ entities: ['MJ Quant: Day Trades'], probeFailed: false });
    expect(pg.lastSQL).toContain('"EntityFieldSequence" <> v."Sequence"');
    expect(pg.lastSQL).toContain('"VirtualEntity" = false');
    expect(pg.lastSQL).toContain("LOWER(v.\"SchemaName\") <> LOWER('SYS')");
    expect(pg.lastSQL).toContain("NOT ILIKE 'app\\_%' ESCAPE '\\'");

    const ss = new TestableSequenceDriftProbe(new SQLServerDialect());
    ss.rows = [{ Entity: 'MJ Quant: Day Trades' }];
    const ssDrifted = await ss.FindSequenceDriftEntities(makeFakeConnection(async () => ({ recordset: [] }), new SQLServerDialect()), ['sys', 'tmp_[a]%']);
    expect(ssDrifted).toEqual(['MJ Quant: Day Trades']);
    expect(ss.lastSQL).toContain('[EntityFieldSequence] <> v.[Sequence]');
    expect(ss.lastSQL).toContain('[VirtualEntity] = 0');
    expect(ss.lastSQL).toContain("NOT LIKE 'tmp\\_\\[a]%' ESCAPE '\\'");

    pg.shouldThrow = true;
    const failedRes = await pg.FindPass2DriftEntities(makeFakeConnection(async () => ({ recordset: [] })), []);
    expect(failedRes).toEqual({ entities: [], probeFailed: true });
  });

  it('routes wildcard excludeSchemas consistently across all CodeGen phases (Astra Round 2 M13)', () => {
    const excludeSchemas = ['APP_%'];
    const appTemp = new EntityInfo({ ID: 'e-1', Name: 'Temp', SchemaName: 'app_temp', BaseTable: 'Temp', BaseView: 'vwTemp', IncludeInAPI: true });
    const appProd = new EntityInfo({ ID: 'e-2', Name: 'Prod', SchemaName: 'sales', BaseTable: 'Prod', BaseView: 'vwProd', IncludeInAPI: true });

    expect(EntityInCustomBaseViewRefreshScope('app_temp', excludeSchemas)).toBe(false);
    expect(EntityInCustomBaseViewRefreshScope('sales', excludeSchemas)).toBe(true);
    expect(EntitiesNotInExcludedSchemas([appTemp, appProd], excludeSchemas).map((e) => e.Name)).toEqual(['Prod']);

    // IS-A child in wildcard-excluded schema with in-scope parent must be recognized as out-of-scope
    const childInExcluded = new EntityInfo({ ID: 'e-c', Name: 'Child', SchemaName: 'app_temp', BaseTable: 'Child', BaseView: 'vwChild', IncludeInAPI: true });
    Object.defineProperties(childInExcluded, {
      IsChildType: { get: () => true, configurable: true },
      ParentChain: { get: () => [appProd], configurable: true },
    });
    expect(OutOfScopeISAChildrenWithInScopeParent([appProd, childInExcluded], excludeSchemas).map((e) => e.Name)).toEqual(['Child']);
  });

  it('probes missing PG views via LEFT JOIN ordered by attnum and marks hard failure when ExecuteSQLScript returns false (Astra Round 2 M14/M15)', async () => {
    const entity = new EntityInfo({
      ID: 'e-missing-vw',
      Name: 'MJ Quant: MissingView',
      SchemaName: 'mj_quant',
      BaseTable: 'MissingTbl',
      BaseTableCodeName: 'MissingTbl',
      BaseView: 'vwMissingTbls',
      BaseViewGenerated: true,
      VirtualEntity: false,
      IncludeInAPI: true,
      EntityFields: [{ ID: 'f1', Name: 'ID', Sequence: 1, IsVirtual: false, IsPrimaryKey: true }],
      EntityPermissions: [],
    });
    vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([entity]);

    // M14: missing PG view (test query throws) is still included in LEFT JOIN drift SQL ordered by attnum
    let capturedDriftSql = '';
    const pgProvider = new PostgreSQLCodeGenProvider();
    pgProvider.regenerateBaseView = vi.fn(async () => undefined);
    const pgUtil = new SQLUtilityBase();
    pgUtil.DBProvider = pgProvider as CodeGenDatabaseProvider;
    const pgPool = makeFakeConnection(
      vi.fn(async (sql: string) => {
        if (sql.includes('LIMIT 0')) {
          throw new Error('relation "mj_quant"."vwMissingTbls" does not exist');
        }
        if (sql.includes('pg_attribute')) {
          capturedDriftSql = sql;
          return {
            recordset: [
              { SchemaName: 'mj_quant', ViewName: 'vwMissingTbls', EntityName: 'MJ Quant: MissingView', MissingColumn: 'ID' },
              { SchemaName: 'mj_quant', ViewName: 'vwMissingTbls', EntityName: 'MJ Quant: MissingView', MissingColumn: 'AddedCol' },
            ],
          };
        }
        return { recordset: [] };
      }),
    );
    const pgOk = await pgUtil.RecompileAllBaseViews(pgPool, [], false);
    expect(pgOk).toBe(true);
    expect(capturedDriftSql).toContain('LEFT JOIN pg_catalog.pg_class vw');
    expect(capturedDriftSql).toContain('ORDER BY t."EntityName", a.attnum');

    // M15 + Med #6: SQL Server regeneration returning false from ExecuteSQLScript returns false
    // and never marks repaired, while keeping LastRecompileHadHardFailure=false so later phases can repair it
    const ssProvider = new SQLServerCodeGenProvider();
    const ssUtil = new SQLUtilityBase();
    ssUtil.DBProvider = ssProvider as CodeGenDatabaseProvider;
    vi.spyOn(ssUtil, 'ExecuteSQLScript').mockResolvedValue(false);
    const ssPool = makeFakeConnection(
      vi.fn(async (sql: string) => {
        if (sql.includes('vwMissingTbls')) {
          throw new Error('Invalid object name');
        }
        return { recordset: [] };
      }),
      new SQLServerDialect(),
    );
    const ssOk = await ssUtil.RecompileAllBaseViews(ssPool, [], false);
    expect(ssOk).toBe(false);
    expect(ssUtil.LastRecompileHadHardFailure).toBe(false);
    expect(SQLUtilityBase.RepairedBaseViewEntityNames.has('MJ Quant: MissingView')).toBe(false);
  });

  it('excludes ExternalDataSourceID entities from local base-view probes and regeneration (Astra Round 3 M11)', async () => {
    const extEntity = new EntityInfo({
      ID: 'e-ext-ds',
      Name: 'Remote: Contacts',
      SchemaName: 'remote_crm',
      BaseTable: 'Contacts',
      BaseTableCodeName: 'Contacts',
      BaseView: 'vwContacts',
      BaseViewGenerated: true,
      VirtualEntity: false,
      ExternalDataSourceID: '00000000-0000-0000-0000-000000000009',
      IncludeInAPI: true,
      EntityFields: [{ ID: 'ef1', Name: 'ID', Sequence: 1, IsVirtual: false, IsPrimaryKey: true }],
      EntityPermissions: [],
    });
    vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([extEntity]);

    const pgProvider = new PostgreSQLCodeGenProvider();
    const regenSpy = vi.fn(async () => undefined);
    pgProvider.regenerateBaseView = regenSpy;
    const util = new SQLUtilityBase();
    util.DBProvider = pgProvider as CodeGenDatabaseProvider;

    const querySpy = vi.fn(async () => ({ recordset: [] }));
    const ok = await util.RecompileAllBaseViews(makeFakeConnection(querySpy), [], false);
    expect(ok).toBe(true);
    expect(querySpy).not.toHaveBeenCalled();
    expect(regenSpy).not.toHaveBeenCalled();
  });

  it('SQL Server probes explicit-projection baseViewExcludedFields views for added physical columns (Astra Round 3 M12)', async () => {
    const origExclusions = configInfo.baseViewExcludedFields;
    const origPlatform = configInfo.dbPlatform;
    try {
      configInfo.dbPlatform = 'sqlserver';
      SetBaseViewExclusionsPermitted(true);
      configInfo.baseViewExcludedFields = ['MJ Quant: ExplicitView.HiddenCol'];
      const entity = new EntityInfo({
        ID: 'e-ss-excl',
        Name: 'MJ Quant: ExplicitView',
        SchemaName: 'mj_quant',
        BaseTable: 'ExplicitTbl',
        BaseTableCodeName: 'ExplicitTbl',
        BaseView: 'vwExplicitTbls',
        BaseViewGenerated: true,
        VirtualEntity: false,
        IncludeInAPI: true,
        EntityFields: [
          { ID: 'sf1', Name: 'ID', Sequence: 1, IsVirtual: false, IsPrimaryKey: true },
          { ID: 'sf2', Name: 'HiddenCol', Sequence: 2, IsVirtual: false },
        ],
        EntityPermissions: [],
      });
      vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([entity]);

      const ssProvider = new SQLServerCodeGenProvider();
      const ssUtil = new SQLUtilityBase();
      ssUtil.DBProvider = ssProvider as CodeGenDatabaseProvider;
      const execSpy = vi.spyOn(ssUtil, 'ExecuteSQLScript').mockResolvedValue(true);

      let ssCatalogQuerySeen = '';
      const ssPool = makeFakeConnection(
        vi.fn(async (sql: string) => {
          if (sql.includes('sys.columns')) {
            ssCatalogQuerySeen = sql;
            return {
              recordset: [
                { SchemaName: 'mj_quant', ViewName: 'vwExplicitTbls', EntityName: 'MJ Quant: ExplicitView', MissingColumn: 'HiddenCol' },
                { SchemaName: 'mj_quant', ViewName: 'vwExplicitTbls', EntityName: 'MJ Quant: ExplicitView', MissingColumn: 'VisibleAdded' },
              ],
            };
          }
          return { recordset: [] };
        }),
        new SQLServerDialect(),
      );

      const ok = await ssUtil.RecompileAllBaseViews(ssPool, [], false);
      expect(ok).toBe(true);
      expect(ssCatalogQuerySeen).toContain('sys.columns');
      expect(execSpy).toHaveBeenCalled();
      const regeneratedScript = execSpy.mock.calls.map((c) => String(c[1])).join('\n');
      expect(regeneratedScript).toContain('[VisibleAdded]');
      expect(regeneratedScript).not.toContain('[HiddenCol]');
      expect(SQLUtilityBase.RepairedBaseViewEntityNames.has('MJ Quant: ExplicitView')).toBe(true);
    } finally {
      configInfo.dbPlatform = origPlatform;
      ResetBaseViewExclusionsPermitted();
      configInfo.baseViewExcludedFields = origExclusions;
      SQLUtilityBase.RepairedBaseViewEntityNames.clear();
    }
  });

  it('encodes protected field names with commas as JSON arrays, compacts excluded-field tail sequences, and applies wildcard excludeSchemas in PG support routines (Astra Round 3 H13/M9/M10)', () => {
    // M10: comma-containing field names serialize as JSON array; plain names keep CSV
    const withComma = BuildHealSchemaRoutineParams({
      authoredExclude: ['sys'],
      protectedFieldNames: ['Hidden,Comma', 'Plain'],
    });
    const protIdx = withComma.Names.indexOf('ProtectedFieldNames');
    expect(protIdx).toBeGreaterThan(-1);
    expect(withComma.Values[protIdx]).toBe('\'["Hidden,Comma","Plain"]\'');

    const plainOnly = BuildHealSchemaRoutineParams({
      authoredExclude: ['sys'],
      protectedFieldNames: ['Snapshot', 'BlobData'],
    });
    expect(plainOnly.Values[plainOnly.Names.indexOf('ProtectedFieldNames')]).toBe("'Snapshot,BlobData'");

    // M9 + M10 + H13 in PG metadata support objects DDL
    const ddl = BuildMetadataSupportObjectsSQL('__mj');
    expect(ddl).toContain('jsonb_array_elements_text(p_ProtectedFieldNames::jsonb)');
    expect(ddl).toContain('tail.live_max + tail.rn');
    expect(ddl).toContain("WHEN POSITION('%' IN ex.schema_name) > 0");
    expect(ddl).toContain('ELSE LOWER(e."SchemaName"::text) = LOWER(ex.schema_name)');

    // L6 + M9: use the public getPendingEntityFieldsSQL API (no `as unknown as` cast) and verify
    // wildcard + case-insensitive excludeSchemas semantics across SQL Server & PostgreSQL phases.
    const pgProvider = new PostgreSQLCodeGenProvider();
    const pendingSql = pgProvider.getPendingEntityFieldsSQL('__mj', undefined, ['APP_%', 'Staging']);
    expect(pendingSql).toContain("NOT ILIKE 'APP\\_%' ESCAPE '\\'");
    expect(pendingSql).toContain("LOWER(e.\"SchemaName\") <> LOWER('Staging')");
  });

  it('M9: applies identical wildcard, escaping, and case-insensitive excludeSchemas semantics across SQL Server pending fields, PG virtual nullability, and ManageMetadataBase.isSchemaExcluded', () => {
    const ssProvider = new SQLServerCodeGenProvider();
    const ssPendingSql = ssProvider.getPendingEntityFieldsSQL('__mj', undefined, ['APP_%', 'Staging']);
    expect(ssPendingSql).toContain("e.SchemaName NOT LIKE 'APP\\_%' ESCAPE '\\'");
    expect(ssPendingSql).toContain("e.SchemaName NOT IN ('Staging')");
    expect(ssPendingSql).not.toContain("NOT IN ('APP_%'");

    const ssCheckFilter = ssProvider.getCheckConstraintsSchemaFilter(['APP_%', "O'Brien"]);
    expect(ssCheckFilter).toContain("SchemaName NOT LIKE 'APP\\_%' ESCAPE '\\'");
    expect(ssCheckFilter).toContain("SchemaName NOT IN ('O''Brien')");

    const pgProvider = new PostgreSQLCodeGenProvider();
    const pgNullabilitySql = pgProvider.getFixVirtualFieldNullabilitySQL('__mj', ['APP_%', 'Staging']);
    expect(pgNullabilitySql).toContain("e.\"SchemaName\" NOT ILIKE 'APP\\_%' ESCAPE '\\'");
    expect(pgNullabilitySql).toContain("LOWER(e.\"SchemaName\") <> LOWER('Staging')");
    expect(pgNullabilitySql).not.toContain("NOT IN ('APP_%'");

    class SchemaExclusionProbe extends ManageMetadataBase {
      public CheckExcluded(schemaName: string, excludes: string[]): boolean {
        return this.isSchemaExcluded(schemaName, excludes);
      }
    }
    const probe = new SchemaExclusionProbe();
    expect(probe.CheckExcluded('app_temp', ['APP_%'])).toBe(true);
    expect(probe.CheckExcluded('APP_TEMP', ['app_%'])).toBe(true);
    expect(probe.CheckExcluded('appXtemp', ['APP_%'])).toBe(false);
    expect(probe.CheckExcluded('sales', ['APP_%'])).toBe(false);
  });
});
