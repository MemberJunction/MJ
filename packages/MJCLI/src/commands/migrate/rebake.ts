import { Command, Flags } from '@oclif/core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IncrementalBaker, SelectBakeableEntities } from '@memberjunction/sql-converter';
import type { BakedMigrationResult, BakerWorkingDB } from '@memberjunction/sql-converter';
import { MJPostgresTranspiler } from '@memberjunction/sqlglot-ts';
import type { BitColumnRef } from '@memberjunction/sqlglot-ts';
// Type-only: erased at runtime so a non-bake CLI invocation never loads the heavy codegen graph.
import type { DataSourceResult } from '@memberjunction/codegen-lib';
import {
  CaptureEntityForBake,
  CollectMissingBakeEntities,
  FindLatestBaselineAcrossEras,
  ValidateTranspileTimeout,
} from './convert.js';

/**
 * Re-bake the post-baseline PG migration set with INLINE NATIVE CodeGen (Path C), so the set
 * deploys with `mj migrate` alone — no `mj codegen` step.
 *
 * Unlike `convert --bake-codegen` (which bakes UNCONVERTED migrations forward), `rebake` re-bakes
 * migrations that already have a committed `.pg.sql`: it advances a live working DB by applying
 * each migration's known-good committed file in order (which keeps dependent views consistent and
 * registers new entities), then captures native CodeGen read-only and writes the baked file. A
 * migration with a transpile gap (unhandled statement / hand-procedural) keeps its committed file.
 *
 * Requires a LIVE working PG database (DB_PLATFORM=postgresql + PG_* env, as `mj codegen`) seeded
 * to the latest baseline; the command brings it forward as it re-bakes.
 */
/**
 * Whether `mj migrate rebake` writes files (#3345 item 4). A single `--file` re-bake writes; a full
 * re-bake of every committed counterpart after the baseline writes only with `--write`, since those
 * files are an applied ledger. `--dry-run` never writes. Pure.
 */
export function DecideRebakeWrites(args: { file?: string; write: boolean; dryRun: boolean }): boolean {
  if (args.dryRun) return false;
  return Boolean(args.file) || args.write;
}

/** Outcome of evaluating one rebaked migration result for write and gap reporting. */
export interface RebakeOutcome {
  Action: 'write' | 'preserve-gap' | 'preserve-missing-entities';
  MissingEntities: string[];
}

/**
 * Decide whether a rebaked migration result should overwrite the committed `.pg.sql` or preserve
 * it because of a transpile gap or missing CodeGen entities (#6252 item 3). Pure.
 */
export function DecideRebakeOutcome(
  result: Pick<BakedMigrationResult, 'mode' | 'unhandled'> & { MissingEntities?: string[] },
): RebakeOutcome {
  const missingEntities = CollectMissingBakeEntities(result);
  if (missingEntities.length > 0) {
    return { Action: 'preserve-missing-entities', MissingEntities: missingEntities };
  }
  if (result.mode === 'baked') {
    return { Action: 'write', MissingEntities: [] };
  }
  return { Action: 'preserve-gap', MissingEntities: [] };
}

/**
 * Find the highest `B<version>__….pg.sql` baseline version key (`B<version>`) for `outputDir`
 * (#3345 item 1). Checks `outputDir` first; when no `B*.pg.sql` exists directly in `outputDir`
 * and `outputDir` is a `v<N>` era folder (e.g. `migrations-pg/v6`), inspects sibling `v*` era
 * folders under its parent in numeric era order (e.g. `migrations-pg/v5`).
 */
export function FindLatestPgBaselineFloor(outputDir: string): string | undefined {
  const pgBaselinesIn = (dir: string): string[] => {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => /^B\d.*\.pg\.sql$/.test(f)).sort();
  };

  const local = pgBaselinesIn(outputDir);
  if (local.length > 0) {
    return local[local.length - 1].split('__')[0];
  }

  const resolved = path.resolve(outputDir);
  if (!/^v(\d+)$/.test(path.basename(resolved))) return undefined;

  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent)) return undefined;

  const siblings = fs
    .readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^v(\d+)$/.test(entry.name))
    .sort((a, b) => Number(a.name.slice(1)) - Number(b.name.slice(1)))
    .map((entry) => path.join(parent, entry.name));

  const acrossEras: string[] = [];
  for (const dir of siblings) {
    acrossEras.push(...pgBaselinesIn(dir));
  }
  acrossEras.sort();
  const latest = acrossEras.at(-1);
  return latest ? latest.split('__')[0] : undefined;
}

export default class MigrateRebake extends Command {
  static description = 'Re-bake the post-baseline PG migration set with inline native CodeGen';

  static examples = [
    '<%= config.bin %> migrate rebake',
    '<%= config.bin %> migrate rebake --baseline-floor V202605291452 --dry-run',
    '<%= config.bin %> migrate rebake --write',
    '<%= config.bin %> migrate rebake --file V202611031700__v0.10.x__Foo.sql --capture-only',
  ];

  static flags = {
    'source-dir': Flags.string({ description: 'Source T-SQL migrations directory', default: './migrations/v5' }),
    'output-dir': Flags.string({ description: 'PG migrations directory (committed files read here + baked output written here)', default: './migrations-pg/v5' }),
    schema: Flags.string({ description: 'Target schema name', default: '__mj' }),
    'core-schema': Flags.string({
      description:
        "MJ core schema substituted for ${mjSchema} (default __mj). Distinct from --schema, which is the app's OWN schema: an Open App migration references core as ${mjSchema} and itself as ${flyway:defaultSchema}, and for every app those differ.",
      default: '__mj',
    }),
    'baseline-floor': Flags.string({ description: 'Re-bake migrations strictly AFTER this version key (default: the latest B* in output-dir)' }),
    'dry-run': Flags.boolean({ description: 'Report what would be re-baked without writing files', default: false }),
    file: Flags.string({
      description:
        'Re-bake one migration (filename in source-dir), whatever the baseline floor. Writes its counterpart. ' +
        'The committed hand region of a baked file is kept byte for byte; only the CodeGen section is replaced.',
    }),
    'capture-only': Flags.boolean({
      description:
        'With --file: do not apply the migration; it is already applied to the working DB (a capture that ' +
        'failed after the apply, or a hand-finished file applied by hand). Capture its CodeGen only.',
      default: false,
    }),
    write: Flags.boolean({
      description: 'Without --file: write the re-baked files. Without it, a full re-bake is a dry run.',
      default: false,
    }),
    'transpile-timeout': Flags.integer({
      description:
        'Timeout in milliseconds for each Python sqlglot transpile invocation (overrides MJ_SQLGLOT_TIMEOUT_MS, default 120000)',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(MigrateRebake);
    const timeoutErr = ValidateTranspileTimeout(flags['transpile-timeout']);
    if (timeoutErr) this.error(timeoutErr);
    const sourceDir = path.resolve(flags['source-dir']);
    const outputDir = path.resolve(flags['output-dir']);
    if (!fs.existsSync(sourceDir)) this.error(`Source directory not found: ${sourceDir}`);
    if (!fs.existsSync(outputDir)) this.error(`Output directory not found: ${outputDir}`);

    if (flags['capture-only'] && !flags.file) this.error('--capture-only requires --file.');
    const dryRun = !DecideRebakeWrites({ file: flags.file, write: flags.write, dryRun: flags['dry-run'] });
    if (dryRun && !flags['dry-run']) {
      this.log('No --file or --write: dry run (committed counterparts are not rewritten).');
    }

    let migrations: Array<{ source: string; outName: string }>;
    if (flags.file) {
      if (!fs.existsSync(path.join(sourceDir, flags.file))) this.error(`--file ${flags.file} not found in ${sourceDir}`);
      migrations = [{ source: flags.file, outName: flags.file.replace(/\.sql$/, '.pg.sql') }];
    } else {
      const floor = flags['baseline-floor'] ?? this.latestBaselineFloor(outputDir);
      this.log(`Re-baking migrations after baseline floor: ${floor}`);
      migrations = this.postBaselineMigrations(sourceDir, floor);
    }
    if (migrations.length === 0) {
      this.log('No post-baseline migrations to re-bake.');
      return;
    }
    this.log(`${migrations.length} post-baseline migration(s) to re-bake.\n`);

    const transpiler = await this.buildTranspiler(sourceDir, flags['transpile-timeout']);
    const { baker, dispose } = await this.buildBaker(transpiler, flags.schema, flags['core-schema']);

    const summary = {
      baked: [] as string[],
      preserved: [] as string[],
      skipped: [] as string[],
      gaps: [] as Array<{ File: string; MissingEntities: string[] }>,
    };
    try {
      for (const m of migrations) {
        const ssSql = fs.readFileSync(path.join(sourceDir, m.source), 'utf8');
        const committedPath = this.committedCounterpart(outputDir, m.outName, m.source);
        if (!committedPath) {
          this.warn(`${m.source}: no committed PG counterpart in output-dir — skipped (use convert --bake-codegen for new migrations).`);
          summary.skipped.push(m.source);
          continue;
        }
        // mj-sync metadata is owned by `mj sync push`, not CodeGen — preserve it verbatim.
        if (/Metadata_Sync/i.test(m.source)) {
          summary.preserved.push(m.source);
          this.log(`  kept    ${m.source}  (metadata-sync — committed preserved)`);
          continue;
        }
        const committed = fs.readFileSync(committedPath, 'utf8');
        try {
          const result: BakedMigrationResult & { MissingEntities?: string[] } = await baker.bakeMigration(
            ssSql,
            m.source,
            committed,
            { CaptureOnly: flags['capture-only'] },
          );
          const outcome = DecideRebakeOutcome(result);
          if (outcome.Action === 'write') {
            if (!dryRun) fs.writeFileSync(committedPath, result.pgSQL);
            summary.baked.push(m.source);
            this.log(`  baked   ${m.source}  (E(M)=${result.affectedEntities.length})`);
          } else if (outcome.Action === 'preserve-missing-entities') {
            summary.preserved.push(m.source);
            summary.gaps.push({ File: m.source, MissingEntities: outcome.MissingEntities });
            this.warn(
              `${m.source}: missing CodeGen entity metadata (${outcome.MissingEntities.join(', ')}) — committed file preserved (not overwritten with incomplete bake).`,
            );
            this.log(`  gap     ${m.source}  (missing entities: ${outcome.MissingEntities.join(', ')} — committed preserved)`);
          } else {
            summary.preserved.push(m.source); // transpile gap — committed left in place
            this.log(`  kept    ${m.source}  (transpile gap — committed preserved)`);
          }
        } catch (err) {
          // Advancing or capturing this migration failed (e.g. a committed file that only applies
          // under Skyway). Keep the committed file as-is and carry on so one migration can't abort
          // the whole re-bake; the working DB simply lacks this migration's (non-schema) change.
          summary.preserved.push(m.source);
          this.warn(`${m.source}: re-bake failed (${err instanceof Error ? err.message : String(err)}) — committed preserved.`);
        }
      }
    } finally {
      await dispose();
    }

    this.log('\n=== Re-bake Summary ===');
    this.log(`  baked native:        ${summary.baked.length}`);
    this.log(`  preserved committed: ${summary.preserved.length}`);
    this.log(`  skipped (no PG):     ${summary.skipped.length}`);
    if (summary.gaps.length > 0) {
      this.log(`  missing-entity gaps: ${summary.gaps.length}`);
      for (const gap of summary.gaps) {
        this.logToStderr(`    ${gap.File}: ${gap.MissingEntities.join(', ')}`);
      }
    }
    if (dryRun) this.log('  (dry run — no files written)');

    if (summary.gaps.length > 0) {
      const details = summary.gaps
        .map((gap) => `${gap.File} (${gap.MissingEntities.join(', ')})`)
        .join('; ');
      this.error(
        `Re-bake completed with missing CodeGen entities in ${summary.gaps.length} migration(s): ${details}. ` +
          'Committed files were preserved rather than overwritten with incomplete CodeGen. ' +
          'Ensure entity metadata is present in the working DB and re-run.',
      );
    }

    this.log('\nDeploy: mj migrate  +  mj sync push   (no mj codegen step)');

    // setupDataSource opened pg pools that keep the event loop alive; mirror `mj codegen`.
    process.exit(0);
  }

  /** Highest `B<version>__...` baseline in output-dir (or sibling `v*` eras) → its version key is the floor. */
  private latestBaselineFloor(outputDir: string): string {
    const floor = FindLatestPgBaselineFloor(outputDir);
    if (!floor) this.error('No baseline (B*.pg.sql) found in output-dir (or sibling v* directories); pass --baseline-floor.');
    return floor;
  }

  /** SS V-migrations whose version key sorts strictly after the floor (committed order). */
  private postBaselineMigrations(sourceDir: string, floor: string): Array<{ source: string; outName: string }> {
    const floorKey = floor.replace(/^B/, 'V'); // baseline keys start with B; migrations with V
    return fs
      .readdirSync(sourceDir)
      .filter((f) => /^V.*\.sql$/.test(f) && !f.endsWith('.pg.sql') && !f.endsWith('.pg-only.sql'))
      .filter((f) => f.split('__')[0] > floorKey)
      .sort()
      .map((source) => ({ source, outName: source.replace(/\.sql$/, '.pg.sql') }));
  }

  /** Committed PG counterpart: `.pg.sql` preferred, else a hand-authored `.pg-only.sql`. */
  private committedCounterpart(outputDir: string, outName: string, source: string): string | null {
    const pg = path.join(outputDir, outName);
    if (fs.existsSync(pg)) return pg;
    const pgOnly = path.join(outputDir, source.replace(/\.sql$/, '.pg-only.sql'));
    return fs.existsSync(pgOnly) ? pgOnly : null;
  }

  /** AST transpiler with the cross-file BIT-column registry from the latest baseline (see convert.ts). */
  private async buildTranspiler(sourceDir: string, timeoutMs?: number): Promise<MJPostgresTranspiler> {
    const probe = new MJPostgresTranspiler({ timeoutMs });
    try {
      await probe.preflight();
    } catch (err) {
      this.error(err instanceof Error ? err.message : String(err));
    }
    const latestBaseline = FindLatestBaselineAcrossEras(sourceDir);
    const bitColumns: BitColumnRef[] = [];
    if (latestBaseline) {
      try {
        bitColumns.push(...(await probe.collectBitColumns(fs.readFileSync(latestBaseline.FullPath, 'utf8'))));
      } catch (err) {
        this.warn(`Bit-column collection failed for ${latestBaseline.File}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return new MJPostgresTranspiler({ extraBitColumns: bitColumns, timeoutMs });
  }

  /**
   * Wire the working-DB capabilities to a live PG connection. The codegen engine is loaded with a
   * dynamic import (Rule 8 case 3 — heavy module, opt-in path only); the matching `import type` is
   * erased at runtime so it does not defeat the deferral.
   */
  private async buildBaker(
    transpiler: MJPostgresTranspiler,
    schema: string,
    coreSchema: string,
  ): Promise<{ baker: IncrementalBaker; dispose: () => Promise<void> }> {
    const { RunCodeGenBase, SQLCodeGenBase, initializeConfig, dbPlatform, configInfo } = await import('@memberjunction/codegen-lib');

    if (dbPlatform() !== 'postgresql') {
      this.error('migrate rebake requires DB_PLATFORM=postgresql with PG_* connection env (the working DB CodeGen is captured from).');
    }
    initializeConfig(process.cwd());
    // The bake's artifact is the migration it writes, and CodeGen's own CodeGen_Run log is never
    // opened here. With SQLOutput enabled (the default), CodeGen's no-artifact guard therefore
    // refuses every metadata statement the capture executes, including the layered base-view
    // setup, and the error is logged rather than thrown, so the bake reports success with
    // views missing from both the working DB and the captured output.
    if (configInfo.SQLOutput) configInfo.SQLOutput.enabled = false;

    let ds: DataSourceResult;
    try {
      ds = await new RunCodeGenBase().setupDataSource();
    } catch (err) {
      this.error(
        `migrate rebake could not connect/load metadata from the working PG database: ${err instanceof Error ? err.message : String(err)}. ` +
          'Seed the working DB to the latest baseline before re-baking.',
      );
    }
    this.log(`  working DB: ${ds.connectionInfo}\n`);

    const sqlGen = new SQLCodeGenBase();
    const db: BakerWorkingDB = {
      // Committed files may still carry the `${flyway:defaultSchema}` and `${mjSchema}` macros
      // (Skyway substitutes them at deploy); raw pg.query can't, so substitute before applying to
      // advance the working DB. BOTH are required: `${mjSchema}` names MJ core rather than the
      // app's own schema, and leaving it unresolved fails the apply with
      // `relation "${mjSchema}.Entity" does not exist` (issue #3838). Replacement FUNCTIONS, not
      // strings, so a '$' in a schema name is inserted rather than expanded (issue #3171).
      apply: async (sql: string) => {
        await ds.connection.query(
          sql.replaceAll('${flyway:defaultSchema}', () => schema).replaceAll('${mjSchema}', () => coreSchema),
        );
      },
      refreshMetadata: async () => { await ds.provider.Refresh(); },
      captureEntity: async (name: string) =>
        CaptureEntityForBake({
          name,
          lookup: (n) => ds.provider.EntityByName(n),
          refreshMetadata: async () => {
            await ds.provider.Refresh();
          },
          warn: (msg) => this.warn(msg),
          context: 'migrate rebake',
          capture: async (entity) => {
            const r = await sqlGen.generateSingleEntitySQLToSeparateFiles({
              pool: ds.connection,
              entity,
              directory: os.tmpdir(),
              onlyPermissions: false,
              writeFiles: false,
              skipExecution: true, // READ-ONLY: capture only; the committed file advances the working DB
            });
            return { sql: r.sql ?? '', permissionsSQL: r.permissionsSQL ?? '' };
          },
        }),
      // Only exercised for baseline bakes (rebake advances via committedPgSql, not this path);
      // the same target-schema selection as `migrate convert --bake-codegen` (issue #5364).
      listBakeableEntities: async (targetSchema: string) =>
        SelectBakeableEntities(ds.provider.Entities, targetSchema, configInfo.excludeSchemas ?? []),
    };
    return { baker: new IncrementalBaker({ transpiler, db, schema, coreSchema }), dispose: async () => {} };
  }
}
