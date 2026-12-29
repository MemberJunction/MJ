import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJPostgresTranspiler, type BitColumnRef, type SchemaColumnDelta } from '@memberjunction/sqlglot-ts';
import {
  CollectPriorMigrationBitColumns,
  CollectPriorMigrationColumnState,
  CompareMigrationFileNames,
  CompareMigrationVersions,
  CreateSchemaTimelineIndex,
  DiscoverOrderedSchemaSources,
  MigrationSchemaColumnState,
} from '../commands/migrate/convert.js';

const pythonPath = process.env.MJ_SQLGLOT_PYTHON ?? 'python3';
const hasSqlGlotPython = (() => {
  try {
    execFileSync(pythonPath, ['-c', 'import sqlglot'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

describe('PG-BUG-09: cross-file BIT column discovery for OpenApp migrations without B* baselines', () => {
  let tmpDir: string | null = null;

  afterEach(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  it('collects BIT columns from V* migrations in sourceDir so later migrations coerce BOOLEAN 1/0 literals', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-convert-bitcols-'));
    fs.writeFileSync(
      path.join(tmpDir, 'V202612280100__v1.0.x__Schema.sql'),
      `CREATE TABLE [\${flyway:defaultSchema}].[ResearchProposal] (
        [ID] UNIQUEIDENTIFIER NOT NULL,
        [Approved] BIT NOT NULL DEFAULT 0,
        [Priority] INT NOT NULL DEFAULT 1
      );`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'V202612280200__v1.0.x__Seed.sql'),
      `INSERT INTO [\${flyway:defaultSchema}].[ResearchProposal] ([ID], [Approved], [Priority]) VALUES ('11111111-1111-4111-8111-111111111111', 1, 1);`,
    );

    const collected: BitColumnRef[] = [];
    const probe = {
      collectBitColumns: async (sql: string): Promise<BitColumnRef[]> => {
        if (sql.includes('[Approved] BIT')) {
          return [['researchproposal', 'approved']];
        }
        return [];
      },
    };

    const cols = await CollectPriorMigrationBitColumns(tmpDir, probe, () => undefined);
    collected.push(...cols);
    expect(collected).toContainEqual(['researchproposal', 'approved']);
  });

  it('applies column deltas incrementally with beforeFile so future BIT migrations never leak backward into earlier INT migrations (M24)', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-convert-bitcols-'));
    fs.writeFileSync(
      path.join(tmpDir, 'V202612280100__v1.0.x__InitInt.sql'),
      `CREATE TABLE [app].[Metric] ([ID] INT NOT NULL, [Flag] INT NOT NULL);`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'V202612280200__v1.0.x__SwapToBit.sql'),
      `DROP TABLE [app].[Metric]; CREATE TABLE [app].[Metric] ([ID] INT NOT NULL, [Flag] BIT NOT NULL);`,
    );
    fs.writeFileSync(
      path.join(tmpDir, 'V202612280300__v1.0.x__AlterBackToInt.sql'),
      `ALTER TABLE [app].[Metric] ALTER COLUMN [Flag] INT NOT NULL;`,
    );

    const probe = {
      collectBitColumns: async (): Promise<BitColumnRef[]> => [],
      CollectColumnDeltas: async (sql: string): Promise<SchemaColumnDelta[]> => {
        if (sql.includes('DROP TABLE [app].[Metric]')) {
          return [
            ['drop_table', 'metric', '', 'app'],
            ['non_bit', 'metric', 'id', 'app'],
            ['bit', 'metric', 'flag', 'app'],
          ];
        }
        if (sql.includes('ALTER COLUMN [Flag] INT')) {
          return [['non_bit', 'metric', 'flag', 'app']];
        }
        return [
          ['non_bit', 'metric', 'id', 'app'],
          ['non_bit', 'metric', 'flag', 'app'],
        ];
      },
    };

    // Before V1: empty state — V2's BIT never leaks backward
    const beforeV1 = await CollectPriorMigrationColumnState(tmpDir, probe, () => undefined, {
      beforeFile: 'V202612280100__v1.0.x__InitInt.sql',
    });
    expect(beforeV1.GetBitColumns()).toEqual([]);

    // Before V2: Flag is INT (non-BIT), NOT BIT
    const beforeV2 = await CollectPriorMigrationColumnState(tmpDir, probe, () => undefined, {
      beforeFile: 'V202612280200__v1.0.x__SwapToBit.sql',
    });
    expect(beforeV2.GetBitColumns()).toEqual([]);
    expect(beforeV2.GetNonBitColumns()).toContainEqual(['metric', 'flag', 'app']);

    // Before V3: Flag is BIT (V2 replaced it)
    const beforeV3 = await CollectPriorMigrationColumnState(tmpDir, probe, () => undefined, {
      beforeFile: 'V202612280300__v1.0.x__AlterBackToInt.sql',
    });
    expect(beforeV3.GetBitColumns()).toContainEqual(['metric', 'flag', 'app']);
    expect(beforeV3.GetNonBitColumns()).not.toContainEqual(['metric', 'flag', 'app']);

    // After V3: ALTER COLUMN INT moved Flag back to non-BIT
    const afterAll = await CollectPriorMigrationColumnState(tmpDir, probe, () => undefined);
    expect(afterAll.GetBitColumns()).toEqual([]);
    expect(afterAll.GetNonBitColumns()).toContainEqual(['metric', 'flag', 'app']);
  });

  it('orders migration versions numerically (B9 < V10), strips inline comments before DDL prefilter, and scans prior sibling eras (M26)', async () => {
    expect(CompareMigrationVersions('9', '10')).toBeLessThan(0);
    expect(CompareMigrationFileNames('B9__base.sql', 'V10__next.sql')).toBeLessThan(0);

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-convert-eras-'));
    const v5Dir = path.join(tmpDir, 'v5');
    const v6Dir = path.join(tmpDir, 'v6');
    fs.mkdirSync(v5Dir);
    fs.mkdirSync(v6Dir);

    fs.writeFileSync(
      path.join(v5Dir, 'B9__v5.0__Base.sql'),
      `CREATE TABLE [__mj].[BaseItem] ([ID] INT NOT NULL, [Enabled] BIT NOT NULL);`,
    );
    fs.writeFileSync(
      path.join(v5Dir, 'V10__v5.1__CommentedDdl.sql'),
      `CREATE /* inline note */ TABLE [__mj].[CommentedTbl] ([ID] INT NOT NULL, [Ready] BIT NOT NULL);`,
    );
    fs.writeFileSync(
      path.join(v6Dir, 'V11__v6.0__Seed.sql'),
      `INSERT INTO [__mj].[CommentedTbl] ([ID], [Ready]) VALUES (1, 1);`,
    );

    const timeline = DiscoverOrderedSchemaSources(v6Dir);
    expect(timeline.map((t) => t.File)).toEqual([
      'B9__v5.0__Base.sql',
      'V10__v5.1__CommentedDdl.sql',
      'V11__v6.0__Seed.sql',
    ]);

    const probedFiles: string[] = [];
    const probe = {
      collectBitColumns: async (): Promise<BitColumnRef[]> => [],
      CollectColumnDeltas: async (sql: string): Promise<SchemaColumnDelta[]> => {
        probedFiles.push(sql);
        if (sql.includes('CommentedTbl')) {
          return [['bit', 'commentedtbl', 'ready', '__mj']];
        }
        return [['bit', 'baseitem', 'enabled', '__mj']];
      },
    };

    const stateBeforeV11 = await CollectPriorMigrationColumnState(v6Dir, probe, () => undefined, {
      beforeFile: 'V11__v6.0__Seed.sql',
    });
    expect(probedFiles).toHaveLength(2);
    expect(stateBeforeV11.GetBitColumns()).toContainEqual(['baseitem', 'enabled', '__mj']);
    expect(stateBeforeV11.GetBitColumns()).toContainEqual(['commentedtbl', 'ready', '__mj']);
  });

  it('compares dotted Flyway versions without truncation, selects baseline <= targetVersion, and keeps unqualified DROP conservative across schemas (Astra Round 2 M8/M9/L2)', () => {
    // L2: dotted Flyway version comparison
    expect(CompareMigrationVersions('1.9', '1.10')).toBeLessThan(0);
    expect(CompareMigrationVersions('1.2', '1.3')).toBeLessThan(0);
    expect(CompareMigrationVersions('1.2.0', '1.2')).toBe(0);
    expect(CompareMigrationFileNames('V1.9__A.sql', 'V1.10__B.sql')).toBeLessThan(0);
    expect(CompareMigrationFileNames('B1.2__Base.sql', 'V1.3__Next.sql')).toBeLessThan(0);

    // M9: unqualified DROP TABLE T must NOT wipe unrelated schemas (`app.t` and `dbo.t`)
    const state = new MigrationSchemaColumnState();
    state.ApplyDeltas([
      ['bit', 't', 'f', 'app'],
      ['numeric', 't', 'f', 'dbo'],
      ['drop_table', 't', '', ''],
    ]);
    expect(state.GetBitColumns()).toContainEqual(['t', 'f', 'app']);
    expect(state.GetNonBitColumns()).toContainEqual(['t', 'f', 'dbo']);
    expect(state.GetNumericColumns()).toContainEqual(['t', 'f', 'dbo']);

    // M8: DiscoverOrderedSchemaSources for V8 selects B1 (not newer B9)
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-convert-bitcols-'));
    const dir = path.join(tmpDir, 'baseline-floor');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'B1__Base.sql'), 'CREATE TABLE dbo.T (Flag BIT);');
    fs.writeFileSync(path.join(dir, 'V5__Add.sql'), 'ALTER TABLE dbo.T ADD Extra BIT;');
    fs.writeFileSync(path.join(dir, 'V8__Fix.sql'), 'UPDATE dbo.T SET Flag = 1;');
    fs.writeFileSync(path.join(dir, 'B9__LaterBase.sql'), 'CREATE TABLE dbo.T (Flag INT);');

    const sourcesForV8 = DiscoverOrderedSchemaSources(dir, { beforeFile: 'V8__Fix.sql' });
    expect(sourcesForV8[0].File).toBe('B1__Base.sql');
    expect(sourcesForV8.map((s) => s.File)).not.toContain('B9__LaterBase.sql');
  });

  it('canonicalizes physical schema names and Flyway sentinels across files and records failed registry sources explicitly (Astra Round 3 H11/M28)', async () => {
    // H11: DDL in `app.T` and subsequent ALTER/DROP via `${flyway:defaultSchema}.T` share one canonical schema key
    const state = new MigrationSchemaColumnState({ DefaultSchema: 'app', CoreSchema: '__mj' });
    state.ApplyDeltas([
      ['bit', 't', 'flag', 'app'],
      ['numeric', 't', 'qty', '__mj_flyway_default_schema__'],
      ['bit', 'entityfield', 'allowsnull', '__mj_flyway_mjschema__'],
    ]);
    expect(state.GetBitColumns()).toContainEqual(['t', 'flag', 'app']);
    expect(state.GetNumericColumns()).toContainEqual(['t', 'qty', 'app']);
    expect(state.GetBitColumns()).toContainEqual(['entityfield', 'allowsnull', '__mj']);

    // ALTER/DROP via Flyway sentinel removes the column originally registered under physical `app`
    state.ApplyDeltas([['drop_col', 't', 'flag', '__mj_flyway_default_schema__']]);
    expect(state.GetBitColumns().some((c) => c[0] === 't' && c[1] === 'flag')).toBe(false);

    // M28: CollectPriorMigrationColumnState records delta-extraction failures explicitly on state.FailedSources
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-convert-fail-'));
    fs.writeFileSync(
      path.join(tmpDir, 'V1__BrokenSchema.sql'),
      'CREATE TABLE [app].[T] ([Flag] BIT NOT NULL);',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'V2__Seed.sql'),
      'INSERT INTO [app].[T] ([Flag]) VALUES (1);',
    );
    const warnings: string[] = [];
    const failingProbe = {
      collectBitColumns: async (): Promise<BitColumnRef[]> => [],
      CollectColumnDeltas: async (): Promise<SchemaColumnDelta[]> => {
        throw new Error('dialect invocation timed out after 120000ms');
      },
    };
    const failState = await CollectPriorMigrationColumnState(
      tmpDir,
      failingProbe,
      (m) => warnings.push(m),
      { beforeFile: 'V2__Seed.sql', defaultSchema: 'app', coreSchema: '__mj' },
    );
    expect(failState.FailedSources).toHaveLength(1);
    expect(failState.FailedSources[0].File).toBe('V1__BrokenSchema.sql');
    expect(failState.FailedSources[0].Error).toContain('timed out');
    expect(warnings).toHaveLength(1);
  });

  it.skipIf(!hasSqlGlotPython)(
    'carries ordered original-case table columns across V1 -> V2 so SELECT * into BIT coerces cleanly with zero BOOL-INT-RESIDUAL (Astra R4 M20)',
    async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-convert-m20-'));
      fs.writeFileSync(
        path.join(tmpDir, 'V1__Tables.sql'),
        'CREATE TABLE I(A INT);\nCREATE TABLE B(F BIT);',
      );
      fs.writeFileSync(
        path.join(tmpDir, 'V2__Copy.sql'),
        'INSERT INTO B(F) SELECT * FROM I;',
      );

      const probe = new MJPostgresTranspiler({ pythonPath });
      const priorState = await CollectPriorMigrationColumnState(tmpDir, probe, () => undefined, {
        beforeFile: 'V2__Copy.sql',
      });
      expect(priorState.GetTableColumns()).toContainEqual(['i', ['A']]);
      expect(priorState.GetTableColumns()).toContainEqual(['b', ['F']]);

      const transpiler = new MJPostgresTranspiler({
        pythonPath,
        extraBitColumns: priorState.GetBitColumns(),
        extraNonBitColumns: priorState.GetNonBitColumns(),
        extraNumericColumns: priorState.GetNumericColumns(),
        ExtraTableColumns: priorState.GetTableColumns(),
      });
      const res = await transpiler.Transpile('INSERT INTO B(F) SELECT * FROM I;');
      expect(res.unhandled).toEqual([]);
      expect(res.sql.join(' ')).toMatch(/SELECT\s*\(\s*"A"\s*<>\s*0\s*\)\s*FROM\s*"I"/);
    },
    30000,
  );

  it('indexes ordered schema sources once per invocation without rescanning directories per target file (Astra R4 L2)', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-convert-l2-'));
    fs.writeFileSync(path.join(tmpDir, 'B1__Base.sql'), 'CREATE TABLE T(ID INT);');
    fs.writeFileSync(path.join(tmpDir, 'V2__A.sql'), 'ALTER TABLE T ADD A INT;');
    fs.writeFileSync(path.join(tmpDir, 'V3__B.sql'), 'ALTER TABLE T ADD B INT;');
    fs.writeFileSync(path.join(tmpDir, 'B4__Base2.sql'), 'CREATE TABLE T(ID INT, A INT, B INT);');
    fs.writeFileSync(path.join(tmpDir, 'V5__C.sql'), 'ALTER TABLE T ADD C INT;');

    const readdirSpy = vi.spyOn(fs, 'readdirSync');
    try {
      const index = CreateSchemaTimelineIndex(tmpDir);
      const callsAfterInit = readdirSpy.mock.calls.length;
      expect(callsAfterInit).toBeGreaterThan(0);

      const beforeV3 = index.GetSourcesBefore('V3__B.sql');
      const beforeV5 = index.GetSourcesBefore('V5__C.sql');
      const all = index.GetSourcesBefore();

      expect(beforeV3.map((s) => s.File)).toEqual(['B1__Base.sql', 'V2__A.sql', 'V3__B.sql', 'V5__C.sql']);
      expect(beforeV5.map((s) => s.File)).toEqual(['B4__Base2.sql', 'V5__C.sql']);
      expect(all.map((s) => s.File)).toEqual(['B4__Base2.sql', 'V5__C.sql']);
      // Zero additional filesystem scans during repeated per-file lookups
      expect(readdirSpy.mock.calls.length).toBe(callsAfterInit);
    } finally {
      readdirSpy.mockRestore();
    }
  });

  it('sorts R__ and unversioned files AFTER all B* and V* migrations and loads full BIT registry for them (Opus R5 Med #8)', async () => {
    expect(CompareMigrationFileNames('B1__Base.sql', 'R__Seed.sql')).toBeLessThan(0);
    expect(CompareMigrationFileNames('V1__Init.sql', 'R__Seed.sql')).toBeLessThan(0);
    expect(CompareMigrationFileNames('V202612280100__Schema.sql', 'R__Seed.sql')).toBeLessThan(0);
    expect(CompareMigrationFileNames('V1__Init.sql', 'CustomSeed.sql')).toBeLessThan(0);
    expect(CompareMigrationFileNames('R__Seed.sql', 'V1__Init.sql')).toBeGreaterThan(0);

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-convert-r-files-'));
    fs.writeFileSync(
      path.join(tmpDir, 'V1__Init.sql'),
      'CREATE TABLE [app].[Item] ([ID] INT NOT NULL, [IsActive] BIT NOT NULL);',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'R__Seed.sql'),
      'INSERT INTO [app].[Item] ([ID], [IsActive]) VALUES (1, 1), (2, 0);',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'CustomSeed.sql'),
      'INSERT INTO [app].[Item] ([ID], [IsActive]) VALUES (3, 1);',
    );

    const probe = {
      collectBitColumns: async (): Promise<BitColumnRef[]> => [],
      CollectColumnDeltas: async (sql: string): Promise<SchemaColumnDelta[]> => {
        if (sql.includes('[IsActive] BIT')) {
          return [
            ['create_table', 'item', '', 'app'],
            ['numeric', 'item', 'ID', 'app'],
            ['bit', 'item', 'IsActive', 'app'],
          ];
        }
        return [];
      },
    };

    const stateForRepeatable = await CollectPriorMigrationColumnState(tmpDir, probe, () => undefined, {
      beforeFile: 'R__Seed.sql',
      defaultSchema: 'app',
    });
    expect(stateForRepeatable.GetBitColumns()).toContainEqual(['item', 'isactive', 'app']);

    const stateForUnversioned = await CollectPriorMigrationColumnState(tmpDir, probe, () => undefined, {
      beforeFile: 'CustomSeed.sql',
      defaultSchema: 'app',
    });
    expect(stateForUnversioned.GetBitColumns()).toContainEqual(['item', 'isactive', 'app']);
  });

  it('retains computed columns via unknown_col and invalidates table order on invalidate_table_order (Opus R5 High #2)', () => {
    const state = new MigrationSchemaColumnState({ DefaultSchema: 'app' });
    state.ApplyDeltas([
      ['create_table', 'c1', '', 'app'],
      ['numeric', 'c1', 'A', 'app'],
      ['unknown_col', 'c1', 'B', 'app'],
      ['bit', 'c1', 'F', 'app'],
    ]);
    expect(state.GetTableColumns()).toContainEqual(['c1', ['A', 'B', 'F'], 'app']);
    expect(state.GetBitColumns()).toContainEqual(['c1', 'f', 'app']);
    expect(state.GetNonBitColumns().some((c) => c[1] === 'b')).toBe(false);

    // Unparseable ALTER TABLE ADD invalidates ordered column list while preserving known BIT columns
    state.ApplyDeltas([['invalidate_table_order', 'c1', '', 'app']]);
    expect(state.GetTableColumns()).toEqual([]);
    expect(state.GetBitColumns()).toContainEqual(['c1', 'f', 'app']);
  });

  it.skipIf(!hasSqlGlotPython)(
    'converts R__Seed.sql inserting 1/0 into a V1 BIT column to TRUE/FALSE end-to-end (Opus R5 Med #8)',
    async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-convert-r-e2e-'));
      fs.writeFileSync(
        path.join(tmpDir, 'V1__Init.sql'),
        'CREATE TABLE [app].[Item] ([ID] INT NOT NULL, [IsActive] BIT NOT NULL);',
      );
      const seedSql = 'INSERT INTO [app].[Item] ([ID], [IsActive]) VALUES (1, 1), (2, 0);';
      fs.writeFileSync(path.join(tmpDir, 'R__Seed.sql'), seedSql);

      const probe = new MJPostgresTranspiler({ pythonPath, defaultSchema: 'app' });
      const priorState = await CollectPriorMigrationColumnState(tmpDir, probe, () => undefined, {
        beforeFile: 'R__Seed.sql',
        defaultSchema: 'app',
      });
      expect(priorState.GetBitColumns()).toContainEqual(['item', 'isactive', 'app']);

      const transpiler = new MJPostgresTranspiler({
        pythonPath,
        defaultSchema: 'app',
        extraBitColumns: priorState.GetBitColumns(),
        extraNonBitColumns: priorState.GetNonBitColumns(),
        extraNumericColumns: priorState.GetNumericColumns(),
        ExtraTableColumns: priorState.GetTableColumns(),
      });
      const res = await transpiler.Transpile(seedSql);
      expect(res.unhandled).toEqual([]);
      expect(res.sql.join(' ')).toMatch(/VALUES\s*\(1,\s*TRUE\),\s*\(2,\s*FALSE\)/i);
    },
    30000,
  );
});
