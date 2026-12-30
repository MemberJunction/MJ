// Tests for ci/append-release-line.mjs — run with: node --test ci/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyChannel,
  stripSqlComments,
  classifyDbImpact,
  appendRelease,
  assertOnlyMechanicalChange,
  parseCliArgs,
  MAX_MIGRATION_FILES,
  readMigrationAtRef,
  reconcileDbImpact,
} from './append-release-line.mjs';

const doc = () => ({
  edge: { newest: null },
  eras: { 5: { platform: { angular: '21.1.3' } } },
  lines: {
    '5.51': {
      status: 'certified',
      certifiedBuild: '5.51.0',
      newest: '5.51.1',
      certifiedDate: '2026-08-14',
      upgradeImpact: 'none',
      releases: { '5.51.1': { dbImpact: 'none' } },
      scorecard: 'certifications/5.51.0.md',
    },
  },
});

test('classifyChannel routes edge, line, and garbage', () => {
  assert.deepEqual(classifyChannel('6.1.0-edge.3'), { kind: 'edge' });
  assert.deepEqual(classifyChannel('5.51.2'), { kind: 'line', lineKey: '5.51' });
  assert.deepEqual(classifyChannel('10.0.0'), { kind: 'line', lineKey: '10.0' });
  assert.throws(() => classifyChannel('6.1.0-beta.1'), /neither X\.Y\.Z nor/);
  assert.throws(() => classifyChannel(''), /version is required/);
  assert.throws(() => classifyChannel(undefined), /version is required/);
});

test('stripSqlComments removes line and block comments', () => {
  assert.match(stripSqlComments('-- DROP TABLE x\nSELECT 1'), /^\s+\nSELECT 1$/);
  assert.equal(stripSqlComments('/* ALTER TABLE y */').trim(), '');
});

test('classifyDbImpact: no migrations means none', () => {
  assert.deepEqual(classifyDbImpact([], () => ''), { dbImpact: 'none', evidence: [] });
});

test('classifyDbImpact: data-only migrations mean metadata', () => {
  const v = classifyDbImpact(['migrations/v5/a.sql'], () => "INSERT INTO __mj.Entity (Name) VALUES ('x');");
  assert.equal(v.dbImpact, 'metadata');
  assert.equal(v.evidence.length, 1);
});

test('classifyDbImpact: DDL means schema, and names the file and keyword', () => {
  const v = classifyDbImpact(['migrations/v5/b.sql'], () => 'ALTER TABLE __mj.Entity ADD Foo INT;');
  assert.equal(v.dbImpact, 'schema');
  assert.deepEqual(v.evidence, ['migrations/v5/b.sql: ALTER']);
});

test('classifyDbImpact: a DDL keyword inside a comment does not trip it', () => {
  const v = classifyDbImpact(['migrations/v5/c.sql'], () => '-- we will DROP this next era\nUPDATE __mj.Entity SET Name=1;');
  assert.equal(v.dbImpact, 'metadata');
});

test('classifyDbImpact: the file cap is enforced, not just documented', () => {
  const many = Array.from({ length: MAX_MIGRATION_FILES + 1 }, (_, i) => `migrations/v5/${i}.sql`);
  assert.throws(() => classifyDbImpact(many, () => ''), /over the .* cap/);
});

test('appendRelease records an edge release and moves edge.newest', () => {
  const out = appendRelease(doc(), '6.1.0-edge.4', 'schema');
  assert.equal(out.edge.newest, '6.1.0-edge.4');
  assert.deepEqual(out.edge.releases, { '6.1.0-edge.4': { dbImpact: 'schema' } });
});

test('appendRelease records a line release without disturbing the existing ledger', () => {
  const out = appendRelease(doc(), '5.51.2', 'none');
  assert.equal(out.lines['5.51'].newest, '5.51.2');
  assert.deepEqual(out.lines['5.51'].releases, {
    '5.51.1': { dbImpact: 'none' },
    '5.51.2': { dbImpact: 'none' },
  });
});

test('appendRelease leaves certification fields alone', () => {
  const out = appendRelease(doc(), '5.51.2', 'none');
  assert.equal(out.lines['5.51'].status, 'certified');
  assert.equal(out.lines['5.51'].certifiedBuild, '5.51.0');
  assert.equal(out.lines['5.51'].certifiedDate, '2026-08-14');
});

test('appendRelease does not mutate its input', () => {
  const before = doc();
  appendRelease(before, '5.51.2', 'none');
  assert.equal(before.lines['5.51'].newest, '5.51.1');
});

test('appendRelease refuses an unknown line rather than inventing one', () => {
  assert.throws(() => appendRelease(doc(), '6.2.0', 'none'), /line 6\.2 is not in release-lines\.json/);
});

test('appendRelease rejects a dbImpact outside the enum', () => {
  assert.throws(() => appendRelease(doc(), '5.51.2', 'huge'), /not one of none\|metadata\|repair\|schema/);
});

test('assertOnlyMechanicalChange accepts a mechanical append', () => {
  const before = doc();
  assertOnlyMechanicalChange(before, appendRelease(before, '5.51.2', 'none'));
});

test('assertOnlyMechanicalChange rejects a status or date move', () => {
  const before = doc();
  const status = appendRelease(before, '5.51.2', 'none');
  status.lines['5.51'].status = 'eol';
  assert.throws(() => assertOnlyMechanicalChange(before, status), /non-mechanical field changed/);

  const dated = appendRelease(before, '5.51.2', 'none');
  dated.lines['5.51'].certifiedDate = '2026-01-01';
  assert.throws(() => assertOnlyMechanicalChange(before, dated), /non-mechanical field changed/);
});

test('parseCliArgs defaults, requires a version, and rejects typos', () => {
  assert.deepEqual(parseCliArgs(['--version', '5.51.2']), {
    version: '5.51.2', dbImpact: null, file: 'release-lines.json', since: null, until: 'HEAD', dryRun: false,
  });
  assert.deepEqual(parseCliArgs(['--version', '5.51.2', '--db-impact', 'metadata', '--since', 'v5.51.1', '--until', 'v5.51.2', '--dry-run']), {
    version: '5.51.2', dbImpact: 'metadata', file: 'release-lines.json', since: 'v5.51.1', until: 'v5.51.2', dryRun: true,
  });
  assert.throws(() => parseCliArgs([]), /--version is required/);
  assert.throws(() => parseCliArgs(['--dbimpact', 'none', '--version', 'x']), /unknown argument "--dbimpact"/);
});

test('readMigrationAtRef turns an ENOBUFS into an actionable message', () => {
  const boom = () => { const e = new Error('spawnSync git ENOBUFS'); e.code = 'ENOBUFS'; throw e; };
  assert.throws(
    () => readMigrationAtRef('HEAD', 'migrations/v5/huge.sql', boom),
    /exceeds the \d+-byte read cap — classify by hand with --db-impact/,
  );
});

test('readMigrationAtRef passes a maxBuffer through, and rethrows anything else', () => {
  let seen = null;
  readMigrationAtRef('HEAD', 'migrations/v5/a.sql', (_f, _a, opts) => { seen = opts; return 'SELECT 1'; });
  assert.ok(seen.maxBuffer > 1024 * 1024, 'maxBuffer must exceed 1MB or metadata syncs blow up');

  const other = () => { const e = new Error('not a git repo'); e.code = 'ENOENT'; throw e; };
  assert.throws(() => readMigrationAtRef('HEAD', 'x.sql', other), /not a git repo/);
});

test('reconcileDbImpact refuses a "none" claim when migrations actually shipped', () => {
  assert.throws(() => reconcileDbImpact('none', 'schema'), /contradicts the release contents/);
  assert.throws(() => reconcileDbImpact('none', 'metadata'), /contradicts the release contents/);
});

test('reconcileDbImpact allows a human to override the tripwire in the safe directions', () => {
  assert.equal(reconcileDbImpact('repair', 'schema'), 'repair');
  assert.equal(reconcileDbImpact('schema', 'metadata'), 'schema');
  assert.equal(reconcileDbImpact('none', 'none'), 'none');
});

// --- Streaming large-file (>8 MiB) and monotonic newest tests -------------------------
import { Readable } from 'node:stream';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  classifyDbImpactStream,
  compareReleaseVersions,
  createSqlDdlScanner,
  scanSqlStreamForDdl,
  writeReleaseLinesAtomic,
} from './append-release-line.mjs';

test('classifyDbImpact handles a 10+ MiB metadata-only SQL migration without hitting an 8 MiB cap', () => {
  const line = "INSERT INTO __mj.Entity (Name, Description) VALUES ('Item', 'safe text CREATE DROP ALTER');\n";
  const repeatCount = Math.ceil((10 * 1024 * 1024) / line.length);
  const bigSql = line.repeat(repeatCount);
  assert.ok(bigSql.length > 10 * 1024 * 1024, 'fixture must exceed 10 MiB');
  const verdict = classifyDbImpact(['migrations/v6/V202612300001__Metadata_Sync.sql'], () => bigSql);
  assert.equal(verdict.dbImpact, 'metadata');
});

test('classifyDbImpactStream catches DDL at the tail of a 10+ MiB streamed SQL file', async () => {
  const chunk = "INSERT INTO __mj.Entity (Name) VALUES ('row');\n".repeat(2000); // ~88 KiB per chunk
  const totalChunks = 120; // >10.5 MiB total
  async function* generateLargeSql() {
    for (let i = 0; i < totalChunks; i++) {
      yield Buffer.from(chunk, 'utf8');
    }
    // Split keyword across two final chunks
    yield Buffer.from('\nCRE', 'utf8');
    yield Buffer.from('ATE TABLE __mj.NewTable (ID INT);\n', 'utf8');
  }
  const verdict = await classifyDbImpactStream(
    ['migrations/v6/V202612300002__Big_And_Schema.sql'],
    () => generateLargeSql()
  );
  assert.equal(verdict.dbImpact, 'schema');
  assert.deepEqual(verdict.evidence, ['migrations/v6/V202612300002__Big_And_Schema.sql: CREATE']);
});

test('scanSqlStreamForDdl ignores DDL keywords split across chunk boundaries inside comments and strings', async () => {
  const parts = [
    "/* block comment start ",
    "DROP TABLE foo; ",
    "ALTER TABLE bar; *",
    "/\n-- line comment ",
    "TRUNCATE TABLE baz\n",
    "INSERT INTO __mj.X VALUES ('CREATE ",
    "TABLE fake''DROP');\n",
    "UPDATE __mj.X SET A = 1;",
  ];
  const hit = await scanSqlStreamForDdl(Readable.from(parts.map((p) => Buffer.from(p, 'utf8'))));
  assert.equal(hit, null);
});

test('createSqlDdlScanner detects DDL immediately after closing comment or string literal', () => {
  const scanner = createSqlDdlScanner();
  scanner.feed("/* c */");
  scanner.feed("'str'");
  scanner.feed("ALTER TABLE x ADD y INT;");
  assert.equal(scanner.end(), 'ALTER');
});

test('compareReleaseVersions orders edge and stable tuples numerically', () => {
  assert.equal(compareReleaseVersions('6.3.0-edge.10', '6.3.0-edge.9'), 1);
  assert.equal(compareReleaseVersions('6.3.0', '6.3.0-edge.9'), 1);
  assert.equal(compareReleaseVersions('6.2.8', '6.2.10'), -1);
  assert.equal(compareReleaseVersions('6.2.8', '6.2.8'), 0);
});

test('appendRelease advances newest monotonically and never regresses on out-of-order backfill', () => {
  const d = doc();
  d.edge.newest = '6.3.0-edge.10';
  d.edge.releases = { '6.3.0-edge.10': { dbImpact: 'schema' } };
  const afterBackfill = appendRelease(d, '6.3.0-edge.9', 'metadata');
  assert.equal(afterBackfill.edge.newest, '6.3.0-edge.10', 'newest must not regress');
  assert.deepEqual(afterBackfill.edge.releases['6.3.0-edge.9'], { dbImpact: 'metadata' });

  const afterNext = appendRelease(afterBackfill, '6.3.0-edge.11', 'none');
  assert.equal(afterNext.edge.newest, '6.3.0-edge.11');
});

test('writeReleaseLinesAtomic serializes and atomically writes large release-lines.json documents', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mj-append-release-'));
  try {
    const file = join(dir, 'release-lines.json');
    const bigDoc = doc();
    bigDoc.edge.releases = {};
    for (let i = 0; i < 5000; i++) {
      bigDoc.edge.releases[`6.3.0-edge.${i}`] = { dbImpact: i % 2 === 0 ? 'metadata' : 'schema' };
    }
    writeReleaseLinesAtomic(file, bigDoc);
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(Object.keys(parsed.edge.releases).length, 5000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('classifyDbImpact catches DDL inside dynamic SQL EXEC and sp_executesql strings (M4)', () => {
  const execDdl = classifyDbImpact(
    ['migrations/v6/V202612300003__Dynamic.sql'],
    () => "EXEC('ALTER TABLE __mj.Entity ADD Extra INT');"
  );
  assert.equal(execDdl.dbImpact, 'schema');
  assert.deepEqual(execDdl.evidence, ['migrations/v6/V202612300003__Dynamic.sql: ALTER']);

  const spExec = classifyDbImpact(
    ['migrations/v6/V202612300004__SpExec.sql'],
    () => "EXEC sp_executesql N'DROP VIEW __mj.vwOld';"
  );
  assert.equal(spExec.dbImpact, 'schema');
  assert.deepEqual(spExec.evidence, ['migrations/v6/V202612300004__SpExec.sql: DROP']);
});

test('R2-L3: ordinary EXEC stored proc calls with DDL words inside string args stay metadata while dynamic EXEC/sp_executesql stay schema', () => {
    const procCallSql = "EXEC [__mj].[spCreateRecord] @Name = 'Demo', @Description = 'Allows users to CREATE or DROP dashboards';";
    const rProc = classifyDbImpact(['migrations/v6/V20261230__metadata_proc.sql'], () => procCallSql);
    assert.equal(rProc.dbImpact, 'metadata');

    const dynamicCases = [
        "EXEC('ALTER TABLE [__mj].[Foo] ADD Bar INT');",
        "EXECUTE 'DROP TABLE [__mj].[OldTemp]';",
        "EXECUTE N'CREATE INDEX IX_Foo ON [__mj].[Foo](ID)';",
        "EXECUTE format('ALTER TABLE %I ADD COLUMN x int', tbl);",
        "DECLARE @sql NVARCHAR(MAX) = N'ALTER TABLE [__mj].[Foo] ADD Z INT'; EXEC dbo.sp_executesql @sql;",
    ];
    for (const sql of dynamicCases) {
        const res = classifyDbImpact(['migrations/v6/V20261230__dyn.sql'], () => sql);
        assert.equal(res.dbImpact, 'schema', `expected schema for: ${sql}`);
    }
});
