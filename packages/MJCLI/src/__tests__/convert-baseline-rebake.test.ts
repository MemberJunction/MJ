import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import MigrateConvert, {
  BAKE_ENTITY_NOT_FOUND_KIND,
  CaptureEntityForBake,
  CollectMissingBakeEntities,
  DecideConvertWrite,
  DiscoverSiblingBaselines,
  FilterPreBaselineMigrations,
  FindLatestBaselineAcrossEras,
  LatestBaseline,
  ValidateTranspileTimeout,
} from '../commands/migrate/convert.js';
import MigrateRebake, {
  DecideRebakeOutcome,
  DecideRebakeWrites,
  FindLatestPgBaselineFloor,
} from '../commands/migrate/rebake.js';

function withTempDir(fn: (root: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mjcli-baseline-test-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('FilterPreBaselineMigrations (#3345 item 1)', () => {
  const files = [
    'B202602151200__v5.0__Baseline.sql',
    'B202606011200__v5.30__Baseline.sql',
    'V202602131500__v4.x__Old.sql',
    'V202602141421__v4.x__Older.sql',
    'V202602151300__v5.0.x__BetweenBaselines.sql',
    'V202606011200__v5.30__AtLatestBaseline.sql',
    'V202611011200__v6.x__New.sql',
  ];

  it('skips V files at or older than the HIGHEST baseline and keeps baselines + newer V files', () => {
    const r = FilterPreBaselineMigrations(files);
    expect(r.skipped).toEqual([
      'V202602131500__v4.x__Old.sql',
      'V202602141421__v4.x__Older.sql',
      'V202602151300__v5.0.x__BetweenBaselines.sql',
      'V202606011200__v5.30__AtLatestBaseline.sql',
    ]);
    expect(r.kept).toEqual([
      'B202602151200__v5.0__Baseline.sql',
      'B202606011200__v5.30__Baseline.sql',
      'V202611011200__v6.x__New.sql',
    ]);
  });

  it('applies an external baselineFloor when the folder itself has no baseline (e.g. v6 using v5 baseline)', () => {
    const v6Files = [
      'V202605011200__v5.x__PreBaseline.sql',
      'V202607091514__v5.46.x__AtBaseline.sql',
      'V202608041347__v6.1.x__PostBaseline.sql',
    ];
    const r = FilterPreBaselineMigrations(v6Files, 'B202607091514__v5.46.x__Baseline.sql');
    expect(r.skipped).toEqual([
      'V202605011200__v5.x__PreBaseline.sql',
      'V202607091514__v5.46.x__AtBaseline.sql',
    ]);
    expect(r.kept).toEqual(['V202608041347__v6.1.x__PostBaseline.sql']);
  });

  it('uses the highest baseline across local files and external baselineFloor', () => {
    const r = FilterPreBaselineMigrations(files, '202610010000');
    expect(r.skipped).toEqual([
      'V202602131500__v4.x__Old.sql',
      'V202602141421__v4.x__Older.sql',
      'V202602151300__v5.0.x__BetweenBaselines.sql',
      'V202606011200__v5.30__AtLatestBaseline.sql',
    ]);
    expect(r.kept).toContain('V202611011200__v6.x__New.sql');

    const rNewer = FilterPreBaselineMigrations(files, '202612010000');
    expect(rNewer.skipped).toContain('V202611011200__v6.x__New.sql');
  });

  it('keeps everything when the folder has no baseline and no external floor', () => {
    expect(FilterPreBaselineMigrations(['V1__a.sql', 'V2__b.sql']).skipped).toEqual([]);
  });

  it('LatestBaseline picks the newest T-SQL baseline, never a PG counterpart', () => {
    expect(LatestBaseline([...files, 'B209901011200__x.pg.sql'])).toBe('B202606011200__v5.30__Baseline.sql');
    expect(LatestBaseline(['V1__a.sql'])).toBeUndefined();
  });
});

describe('Multi-era baseline discovery (#3345 item 1)', () => {
  it('discovers sibling v5 baseline when converting migrations/v6', () => {
    withTempDir((root) => {
      const v5 = path.join(root, 'migrations', 'v5');
      const v6 = path.join(root, 'migrations', 'v6');
      fs.mkdirSync(v5, { recursive: true });
      fs.mkdirSync(v6, { recursive: true });
      fs.writeFileSync(path.join(v5, 'B202602151200__v5.0__Baseline.sql'), '-- old');
      fs.writeFileSync(path.join(v5, 'B202607091514__v5.46.x__Baseline.sql'), '-- latest');
      fs.writeFileSync(path.join(v6, 'V202608041347__v6.1.x__Feature.sql'), '-- v6');

      const all = DiscoverSiblingBaselines(v6);
      expect(all.map((b) => b.File)).toEqual([
        'B202602151200__v5.0__Baseline.sql',
        'B202607091514__v5.46.x__Baseline.sql',
      ]);

      const latest = FindLatestBaselineAcrossEras(v6);
      expect(latest?.Dir).toBe(v5);
      expect(latest?.File).toBe('B202607091514__v5.46.x__Baseline.sql');
      expect(latest?.FullPath).toBe(path.join(v5, 'B202607091514__v5.46.x__Baseline.sql'));
      expect(latest?.Version).toBe('202607091514');
    });
  });

  it('picks the highest baseline across v5 + v6 + v10 eras in numeric order', () => {
    withTempDir((root) => {
      const v5 = path.join(root, 'migrations', 'v5');
      const v6 = path.join(root, 'migrations', 'v6');
      const v10 = path.join(root, 'migrations', 'v10');
      fs.mkdirSync(v5, { recursive: true });
      fs.mkdirSync(v6, { recursive: true });
      fs.mkdirSync(v10, { recursive: true });
      fs.writeFileSync(path.join(v5, 'B202607091514__v5.46.x__Baseline.sql'), '-- v5');
      fs.writeFileSync(path.join(v6, 'B202610011200__v6.5__Baseline.sql'), '-- v6');
      fs.writeFileSync(path.join(v10, 'B202701011200__v10.0__Baseline.sql'), '-- v10');

      const latestFromV5 = FindLatestBaselineAcrossEras(v5);
      expect(latestFromV5?.File).toBe('B202701011200__v10.0__Baseline.sql');
      expect(latestFromV5?.Dir).toBe(v10);
      expect(latestFromV5?.FullPath).toBe(path.join(v10, 'B202701011200__v10.0__Baseline.sql'));
      expect(latestFromV5?.Version).toBe('202701011200');
    });
  });

  it('does not scan sibling directories when sourceDir is not a v<N> era folder', () => {
    withTempDir((root) => {
      const appDir = path.join(root, 'custom-migrations');
      const siblingV5 = path.join(root, 'v5');
      fs.mkdirSync(appDir, { recursive: true });
      fs.mkdirSync(siblingV5, { recursive: true });
      fs.writeFileSync(path.join(siblingV5, 'B202607091514__v5.46.x__Baseline.sql'), '-- unrelated');

      expect(FindLatestBaselineAcrossEras(appDir)).toBeUndefined();
    });
  });

  it('FindLatestPgBaselineFloor uses outputDir when present and falls back to sibling v* eras', () => {
    withTempDir((root) => {
      const pgV5 = path.join(root, 'migrations-pg', 'v5');
      const pgV6 = path.join(root, 'migrations-pg', 'v6');
      fs.mkdirSync(pgV5, { recursive: true });
      fs.mkdirSync(pgV6, { recursive: true });
      fs.writeFileSync(path.join(pgV5, 'B202602151200__v5.0__Baseline.pg.sql'), '-- old');
      fs.writeFileSync(path.join(pgV5, 'B202607091514__v5.46.x__Baseline.pg.sql'), '-- latest');

      // v6 has no B*.pg.sql directly → falls back to sibling v5
      expect(FindLatestPgBaselineFloor(pgV6)).toBe('B202607091514');
      // v5 has its own B*.pg.sql directly
      expect(FindLatestPgBaselineFloor(pgV5)).toBe('B202607091514');

      // Once v6 gets its own baseline, v6 resolves directly to it
      fs.writeFileSync(path.join(pgV6, 'B202610151200__v6.2__Baseline.pg.sql'), '-- v6');
      expect(FindLatestPgBaselineFloor(pgV6)).toBe('B202610151200');
    });
  });

  it('FindLatestPgBaselineFloor returns undefined when no PG baselines exist', () => {
    withTempDir((root) => {
      const pgV6 = path.join(root, 'migrations-pg', 'v6');
      fs.mkdirSync(pgV6, { recursive: true });
      expect(FindLatestPgBaselineFloor(pgV6)).toBeUndefined();
    });
  });
});

describe('DecideRebakeWrites (#3345 item 4)', () => {
  it('a full re-bake is a dry run unless --write', () => {
    expect(DecideRebakeWrites({ write: false, dryRun: false })).toBe(false);
    expect(DecideRebakeWrites({ write: true, dryRun: false })).toBe(true);
  });

  it('a single --file re-bake writes', () => {
    expect(DecideRebakeWrites({ file: 'V1__a.sql', write: false, dryRun: false })).toBe(true);
  });

  it('--dry-run never writes', () => {
    expect(DecideRebakeWrites({ file: 'V1__a.sql', write: true, dryRun: true })).toBe(false);
  });
});

describe('CaptureEntityForBake (#6252 item 3)', () => {
  interface StubEntity {
    Name: string;
  }

  it('(a) immediate hit: captures entity without refreshing metadata or warning', async () => {
    const entity: StubEntity = { Name: 'MJ: Widgets' };
    const refreshMetadata = vi.fn(async () => {});
    const warn = vi.fn();
    const capture = vi.fn(async (e: StubEntity) => ({
      sql: `CREATE VIEW __mj."vw${e.Name}" AS SELECT 1;`,
      permissionsSQL: 'GRANT SELECT ON __mj."vwWidgets" TO PUBLIC;',
    }));

    const result = await CaptureEntityForBake<StubEntity>({
      name: 'MJ: Widgets',
      lookup: (n) => (n === 'MJ: Widgets' ? entity : undefined),
      refreshMetadata,
      capture,
      warn,
      context: '--bake-codegen',
    });

    expect(result.sql).toContain('CREATE VIEW');
    expect(result.permissionsSQL).toContain('GRANT SELECT');
    expect(refreshMetadata).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledWith(entity);
  });

  it('(b) miss -> refresh -> hit: refreshes metadata once and captures newly created entity', async () => {
    const newEntity: StubEntity = { Name: 'MJ: New Table' };
    let refreshed = false;
    const refreshMetadata = vi.fn(async () => {
      refreshed = true;
    });
    const warn = vi.fn();
    const capture = vi.fn(async () => ({
      sql: 'CREATE VIEW __mj."vwNewTables" AS SELECT 1;',
      permissionsSQL: '',
    }));

    const result = await CaptureEntityForBake<StubEntity>({
      name: 'MJ: New Table',
      lookup: () => (refreshed ? newEntity : undefined),
      refreshMetadata,
      capture,
      warn,
      context: '--bake-codegen',
    });

    expect(refreshMetadata).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(newEntity);
    expect(warn).not.toHaveBeenCalled();
    expect(result.sql).toContain('vwNewTables');
  });

  it('(c) miss -> refresh -> still missing: warns and returns Missing: true without throwing', async () => {
    const refreshMetadata = vi.fn(async () => {});
    const warn = vi.fn();
    const capture = vi.fn(async () => ({
      sql: 'SHOULD NOT RUN',
      permissionsSQL: 'SHOULD NOT RUN',
    }));

    const result = await CaptureEntityForBake<StubEntity>({
      name: 'MJ: Deferred Entity',
      lookup: () => undefined,
      refreshMetadata,
      capture,
      warn,
      context: 'migrate rebake',
    });

    expect(refreshMetadata).toHaveBeenCalledTimes(1);
    expect(capture).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('MJ: Deferred Entity');
    expect(warn.mock.calls[0][0]).toContain('migrate rebake');
    expect(result).toEqual({ sql: '', permissionsSQL: '', Missing: true });
  });
});

describe('Missing-entity bake gap surfacing (#6252 item 3)', () => {
  it('DecideConvertWrite treats a baked migration with BAKE-ENTITY-NOT-FOUND as a gap and writes .needs-hand', () => {
    const decision = DecideConvertWrite(
      {
        status: 'converted',
        mode: 'baked',
        unhandled: [{ kind: BAKE_ENTITY_NOT_FOUND_KIND, snippet: 'MJ: Deferred Entity' }],
      },
      true,
    );
    expect(decision).toEqual({ isGap: true, writeAsNeedsHand: true, haltBake: false });
  });

  it('DecideConvertWrite treats a baked migration with MissingEntities as a gap even without unhandled entries', () => {
    const decision = DecideConvertWrite(
      {
        status: 'converted',
        mode: 'baked',
        unhandled: [],
        MissingEntities: ['MJ: Deferred Entity'],
      },
      true,
    );
    expect(decision).toEqual({ isGap: true, writeAsNeedsHand: true, haltBake: false });
  });

  it('CollectMissingBakeEntities prefers MissingEntities and falls back to BAKE-ENTITY-NOT-FOUND unhandled entries', () => {
    expect(
      CollectMissingBakeEntities({
        unhandled: [{ kind: BAKE_ENTITY_NOT_FOUND_KIND, snippet: 'Entity "MJ: Deferred" missing' }],
        MissingEntities: ['MJ: Deferred', 'MJ: Deferred'],
      }),
    ).toEqual(['MJ: Deferred']);

    expect(
      CollectMissingBakeEntities({
        unhandled: [
          { kind: 'OTHER', snippet: 'ignore me' },
          { kind: BAKE_ENTITY_NOT_FOUND_KIND, snippet: 'MJ: Missing Widget' },
        ],
      }),
    ).toEqual(['MJ: Missing Widget']);
  });

  it('DecideRebakeOutcome preserves committed file and reports missing entities instead of writing an incomplete bake', () => {
    const fromField = DecideRebakeOutcome({
      mode: 'baked',
      unhandled: [{ kind: BAKE_ENTITY_NOT_FOUND_KIND, snippet: 'MJ: Deferred Entity' }],
      MissingEntities: ['MJ: Deferred Entity'],
    });
    expect(fromField).toEqual({
      Action: 'preserve-missing-entities',
      MissingEntities: ['MJ: Deferred Entity'],
    });

    const fromUnhandledOnly = DecideRebakeOutcome({
      mode: 'baked',
      unhandled: [{ kind: BAKE_ENTITY_NOT_FOUND_KIND, snippet: 'MJ: Orphan Entity' }],
    });
    expect(fromUnhandledOnly).toEqual({
      Action: 'preserve-missing-entities',
      MissingEntities: ['MJ: Orphan Entity'],
    });

    expect(DecideRebakeOutcome({ mode: 'baked', unhandled: [] })).toEqual({
      Action: 'write',
      MissingEntities: [],
    });

    expect(DecideRebakeOutcome({ mode: 'preserved', unhandled: [] })).toEqual({
      Action: 'preserve-gap',
      MissingEntities: [],
    });
  });
});

describe('--transpile-timeout flag & validation (#5363)', () => {
  it('declares --transpile-timeout as an integer flag on both convert and rebake', () => {
    const convertFlag = MigrateConvert.flags['transpile-timeout'];
    const rebakeFlag = MigrateRebake.flags['transpile-timeout'];
    expect(convertFlag).toBeDefined();
    expect(rebakeFlag).toBeDefined();
    expect(convertFlag.type).toBe('option');
    expect(rebakeFlag.type).toBe('option');
    expect(convertFlag.description).toContain('MJ_SQLGLOT_TIMEOUT_MS');
    expect(rebakeFlag.description).toContain('MJ_SQLGLOT_TIMEOUT_MS');
  });

  it('accepts omitted or positive integer timeouts and rejects zero/negative/non-integer values', () => {
    expect(ValidateTranspileTimeout(undefined)).toBeNull();
    expect(ValidateTranspileTimeout(1)).toBeNull();
    expect(ValidateTranspileTimeout(120_000)).toBeNull();
    expect(ValidateTranspileTimeout(600_000)).toBeNull();

    expect(ValidateTranspileTimeout(0)).toContain('positive integer');
    expect(ValidateTranspileTimeout(-500)).toContain('positive integer');
    expect(ValidateTranspileTimeout(12.5)).toContain('positive integer');
    expect(ValidateTranspileTimeout(Number.NaN)).toContain('positive integer');
  });
});
