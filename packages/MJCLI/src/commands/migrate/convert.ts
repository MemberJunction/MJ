import { Command, Flags } from '@oclif/core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  convertFile,
  getRulesForDialects,
  createConversionStats,
  deduplicateEntityFieldSequences,
  convertMigration,
  IncrementalBaker,
  BakeApplyError,
  SelectBakeableEntities,
  DiffFieldDefaults,
  SplitMigration,
  CollectTSQLBitColumns,
  NormalizePgPhysicalSchemaName,
  QuotePgSchemaIdent,
} from '@memberjunction/sql-converter';
import type {
  BatchConverterConfig,
  BatchConverterResult,
  ConversionStats,
  MigrationConversionResult,
  BakedMigrationResult,
  BakerWorkingDB,
  CapturedEntitySQL,
  EntityFieldDefault,
  TableColumnRegistry,
} from '@memberjunction/sql-converter';
import {
  MJPostgresTranspiler,
  type BitColumnRef,
  type SchemaColumnDelta,
  type TableColumnOrderRef,
} from '@memberjunction/sqlglot-ts';
// Type-only import: erased at runtime, so the heavy codegen-lib value graph is NOT loaded
// by a plain `convert --split` — only the dynamic import() inside buildBaker() loads it.
import type { DataSourceResult } from '@memberjunction/codegen-lib';

/**
 * MJ core's schema — where the boolean columns an Open App migration seeds (EntityField.AllowsNull
 * and friends) actually live. The app's own schema is read from `--schema`.
 */
const MJ_CORE_SCHEMA = '__mj';

/**
 * The fields runSplit consumes from a per-migration conversion, shared by the transpile-only
 * path (`convertMigration` → no `mode`) and the inline-baking path (`IncrementalBaker` → carries
 * `mode`). An INTERSECTION (not a bare `Pick`) because `MigrationConversionResult` has no `mode`
 * field — the baker's `mode`/`reconciliation` are optional here (issue #3252 Phase 4b).
 */
type ConvertedShape = Pick<MigrationConversionResult, 'status' | 'pgSQL' | 'unhandled' | 'handProcedural' | 'warnings'> & {
  mode?: BakedMigrationResult['mode'];
  reconciliation?: MigrationConversionResult['reconciliation'];
  MissingEntities?: string[];
};

/** Unhandled gap kind recorded by `IncrementalBaker` when a bake entity is missing from metadata. */
export const BAKE_ENTITY_NOT_FOUND_KIND = 'BAKE-ENTITY-NOT-FOUND';

/** Unhandled gap kind recorded when a prior migration's DDL delta extraction failed (H10). */
export const REGISTRY_COVERAGE_INCOMPLETE_KIND = 'REGISTRY-COVERAGE-INCOMPLETE';

/** One prior schema source whose DDL delta extraction failed during cross-file discovery. */
export interface RegistryErrorEntry {
  File: string;
  Error: string;
}

/** Result of evaluating cross-file registry completeness before converting/baking a migration (H10). */
export interface RegistryCompletenessEvaluation {
  IsComplete: boolean;
  Gaps: Array<{ kind: string; snippet: string }>;
  Reason: string;
}

/** One row returned by `information_schema.columns` during live PG catalog refreshes. */
export interface LiveCatalogColumnRow {
  TableSchema: string;
  TableName: string;
  ColumnName: string;
  DataType: string;
}

/** Result of refreshing cross-file column types from the live working PostgreSQL catalog. */
export interface LiveCatalogRefreshResult {
  HasAuthoritativeSnapshot: boolean;
  Error: RegistryErrorEntry | null;
  BitColumnCount: number;
}

/** PostgreSQL `information_schema.columns.data_type` values classified as numeric for BIT coercion. */
const PG_NUMERIC_CATALOG_TYPES: ReadonlySet<string> = new Set([
  'smallint',
  'integer',
  'bigint',
  'numeric',
  'decimal',
  'real',
  'double precision',
  'money',
]);

/**
 * Refresh the transpiler's schema column registries from the live working PostgreSQL catalog
 * (`information_schema.columns`). On query failure, returns `HasAuthoritativeSnapshot: false`
 * together with a non-null `Error` entry so `--bake-codegen` reports `REGISTRY-COVERAGE-INCOMPLETE`
 * and halts instead of silently continuing with a stale or empty BIT registry (Opus R5 Low #18).
 */
export async function RefreshLiveCatalogColumnRegistry(args: {
  QueryColumns: (sql: string) => Promise<ReadonlyArray<LiveCatalogColumnRow>>;
  ReplaceSchemaColumnTypes: MJPostgresTranspiler['ReplaceSchemaColumnTypes'];
  Schema: string;
  CoreSchema: string;
  Initial: boolean;
  Warn: (message: string) => void;
}): Promise<LiveCatalogRefreshResult> {
  try {
    const physicalCore = NormalizePgPhysicalSchemaName(args.CoreSchema);
    const physicalTarget = NormalizePgPhysicalSchemaName(args.Schema);
    const physicalSchemas = [...new Set([physicalCore, physicalTarget])];
    const schemaList = physicalSchemas.map((n) => `'${n.replaceAll("'", "''")}'`).join(', ');
    const rows = await args.QueryColumns(
      `SELECT table_schema, table_name, column_name, data_type, ordinal_position
         FROM information_schema.columns
        WHERE table_schema IN (${schemaList})
        ORDER BY table_schema, table_name, ordinal_position`,
    );
    const managedSchemas = new Set<string>([
      '',
      args.CoreSchema.toLowerCase(),
      args.Schema.toLowerCase(),
      physicalCore.toLowerCase(),
      physicalTarget.toLowerCase(),
      '__mj_flyway_default_schema__',
      '__mj_flyway_mjschema__',
    ]);
    const catalogBitCols: BitColumnRef[] = [];
    const catalogNonBitCols: BitColumnRef[] = [];
    const catalogNumericCols: BitColumnRef[] = [];
    const tableOrderMap = new Map<string, { Schema: string; Table: string; Columns: string[] }>();
    const pushWithAliases = (bucket: BitColumnRef[], rawSchema: string, t: string, c: string): void => {
      const s = rawSchema.toLowerCase();
      bucket.push([t, c, s]);
      if (rawSchema === physicalTarget) {
        bucket.push([t, c, '__mj_flyway_default_schema__']);
      }
      if (rawSchema === physicalCore) {
        bucket.push([t, c, '__mj_flyway_mjschema__']);
      }
    };
    const recordOrderedCol = (s: string, t: string, origCol: string): void => {
      const key = `${s}\0${t}`;
      let entry = tableOrderMap.get(key);
      if (!entry) {
        entry = { Schema: s, Table: t, Columns: [] };
        tableOrderMap.set(key, entry);
      }
      entry.Columns.push(origCol);
    };
    for (const r of rows) {
      const rawS = r.TableSchema;
      const sLow = rawS.toLowerCase();
      const t = r.TableName.toLowerCase();
      const origC = r.ColumnName;
      const c = origC.toLowerCase();
      const dt = r.DataType.toLowerCase();
      recordOrderedCol(sLow, t, origC);
      if (rawS === physicalTarget) {
        recordOrderedCol('__mj_flyway_default_schema__', t, origC);
      }
      if (rawS === physicalCore) {
        recordOrderedCol('__mj_flyway_mjschema__', t, origC);
      }
      if (dt === 'boolean') {
        pushWithAliases(catalogBitCols, rawS, t, c);
      } else {
        pushWithAliases(catalogNonBitCols, rawS, t, c);
        if (PG_NUMERIC_CATALOG_TYPES.has(dt)) {
          pushWithAliases(catalogNumericCols, rawS, t, c);
        }
      }
    }
    const catalogTableCols: TableColumnOrderRef[] = [...tableOrderMap.values()].map((e) => [
      e.Table,
      e.Columns,
      e.Schema,
    ]);
    args.ReplaceSchemaColumnTypes(
      managedSchemas,
      catalogBitCols,
      catalogNonBitCols,
      catalogNumericCols,
      catalogTableCols,
    );
    if (args.Initial && catalogBitCols.length === 0) {
      args.Warn('No boolean columns found in the working database — bit/boolean coercion will rely on the baseline registry alone.');
    }
    return {
      HasAuthoritativeSnapshot: rows.length > 0,
      Error: null,
      BitColumnCount: catalogBitCols.length,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    args.Warn(
      `Could not read boolean columns from the working database (${msg}). ` +
        'Reporting REGISTRY-COVERAGE-INCOMPLETE rather than continuing with a stale or empty BIT registry.',
    );
    return {
      HasAuthoritativeSnapshot: false,
      Error: { File: '<live PG catalog>', Error: msg },
      BitColumnCount: 0,
    };
  }
}

/**
 * Evaluate whether the cross-file schema registry is complete BEFORE converting or baking a
 * migration (H10). An authoritative live PostgreSQL catalog snapshot replaces missing static
 * baseline coverage; otherwise any prior extraction or live-catalog failure returns
 * `IsComplete: false` with `REGISTRY-COVERAGE-INCOMPLETE` gaps so the caller quarantines output
 * as `.needs-hand` and halts dependent bakes without invoking conversion/baking.
 */
export function EvaluateRegistryCompleteness(
  registryErrors: ReadonlyArray<RegistryErrorEntry>,
  hasAuthoritativeLiveSnapshot: boolean,
  liveCatalogError?: RegistryErrorEntry | null,
): RegistryCompletenessEvaluation {
  const effectiveErrors: RegistryErrorEntry[] = liveCatalogError
    ? [...registryErrors, liveCatalogError]
    : [...registryErrors];
  if ((hasAuthoritativeLiveSnapshot && !liveCatalogError) || effectiveErrors.length === 0) {
    return { IsComplete: true, Gaps: [], Reason: '' };
  }
  const gaps = effectiveErrors.map((e) => ({
    kind: REGISTRY_COVERAGE_INCOMPLETE_KIND,
    snippet: `Prior schema source ${e.File} failed delta extraction (${e.Error}); BIT/INT coercion coverage is incomplete. Increase --transpile-timeout or resolve the source DDL.`,
  }));
  const reason = effectiveErrors.map((e) => `${e.File}: ${e.Error}`).join('; ');
  return { IsComplete: false, Gaps: gaps, Reason: reason };
}

/** SQL queries built for `--bake-codegen` live EntityField default synchronization (M27). */
export interface FieldDefaultSyncQueries {
  SnapshotQuery: string;
  SyncQuery: string;
}

/**
 * Build the PostgreSQL queries used by `--bake-codegen` to snapshot and synchronize
 * `EntityField.DefaultValue` rows after applying a migration (M27). Quotes `coreSchema` via
 * `QuotePgSchemaIdent` at every identifier position while escaping SQL string literals.
 */
export function BuildFieldDefaultSyncQueries(
  coreSchema: string,
  entityIds: readonly string[],
  excludedSchemas: readonly string[],
): FieldDefaultSyncQueries {
  const quotedCore = QuotePgSchemaIdent(coreSchema);
  const lit = (v: string): string => `'${v.replaceAll("'", "''")}'`;
  const excluded = excludedSchemas.join(',');
  return {
    SnapshotQuery:
      `SELECT f."ID", e."Name" AS "EntityName", f."Name" AS "FieldName", f."DefaultValue"\n` +
      `  FROM ${quotedCore}."EntityField" f JOIN ${quotedCore}."Entity" e ON e."ID" = f."EntityID"\n` +
      ` WHERE f."EntityID" IN (${entityIds.map(lit).join(', ')})\n` +
      ` ORDER BY e."Name", f."Sequence"`,
    SyncQuery: `SELECT * FROM ${quotedCore}."spUpdateExistingEntityFieldsFromSchema"(${lit(excluded)}, ${lit(entityIds.join(','))})`,
  };
}

/** Native PG CodeGen captured for one entity, optionally marked when missing in working-DB metadata. */
export type CapturedEntityBakeResult = CapturedEntitySQL & {
  Missing?: boolean;
};

/**
 * Extract missing entity names from a bake result, checking `MissingEntities` first and falling
 * back to any `BAKE-ENTITY-NOT-FOUND` entries in `unhandled`. Pure.
 */
export function CollectMissingBakeEntities(
  result: Pick<ConvertedShape, 'unhandled' | 'MissingEntities'>,
): string[] {
  const fromField = (result.MissingEntities ?? []).map((name) => name.trim()).filter((name) => name.length > 0);
  if (fromField.length > 0) {
    return [...new Set(fromField)];
  }
  const fromUnhandled = result.unhandled
    .filter((u) => u.kind === BAKE_ENTITY_NOT_FOUND_KIND)
    .map((u) => u.snippet.trim())
    .filter((snippet) => snippet.length > 0);
  return [...new Set(fromUnhandled)];
}

/**
 * Decide how to write and gate one per-migration conversion result (issue #3252 Phase 4d).
 * Pure — no I/O — so the write/halt policy is unit-testable apart from the oclif command.
 *
 * - `writeAsNeedsHand`: a needs-hand-authoring file, any bake-mode `gap-no-bake` result, OR a
 *   bake-mode result with missing CodeGen entities (`BAKE-ENTITY-NOT-FOUND` / `MissingEntities`)
 *   is written `<name>.pg.sql.needs-hand` (never a discoverable `.pg.sql`), so an incomplete
 *   migration stays visibly unconverted. A non-bake `converted`+unhandled file keeps the
 *   existing behavior (a discoverable `.pg.sql` with embedded gap comments).
 * - `isGap`: needs-hand, any unhandled statement, missing bake entities, or a bake `gap-no-bake` —
 *   anything that must fail the run unless `--allow-gaps` (which is disallowed in bake mode, 4f).
 * - `haltBake`: gated on the baker's `mode`, NOT on `isGap`. Only `mode === 'gap-no-bake'` means the
 *   working DB was NOT advanced past this migration (a gappy FORWARD migration the baker refused to
 *   apply); halting there stops later bakes from running against a stale schema. A baseline the baker
 *   exempts to `mode: 'baked'` despite a `needs-hand-authoring` status (its pre-seeded metadata made
 *   the capture complete — IncrementalBaker baseline path) DID advance the DB, so it must be written
 *   `.needs-hand` and reported as a gap yet must NOT halt — otherwise every subsequent migration is
 *   blocked from baking at the baseline. Keying off `status`/`unhandled` would wrongly halt it.
 */
export function DecideConvertWrite(
  // Strongly typed via ConvertedShape — `status` is MigrationConversionResult['status'] and `mode`
  // is BakedMigrationResult['mode'], NOT `string`. Widening either to `string` would let an invalid
  // state compile and bypass the write/halt policy below (issue #3252 code review — Standards 2).
  result: Pick<ConvertedShape, 'status' | 'unhandled' | 'mode' | 'MissingEntities'>,
  bakeCodegen: boolean,
): { isGap: boolean; writeAsNeedsHand: boolean; haltBake: boolean } {
  const isNoBakeGate = result.mode === 'gap-no-bake';
  const hasMissingBakeEntity =
    (result.MissingEntities?.length ?? 0) > 0 ||
    result.unhandled.some((u) => u.kind === BAKE_ENTITY_NOT_FOUND_KIND);
  const hasIncompleteRegistry = result.unhandled.some(
    (u) => u.kind === REGISTRY_COVERAGE_INCOMPLETE_KIND,
  );
  const writeAsNeedsHand =
    result.status === 'needs-hand-authoring' ||
    isNoBakeGate ||
    hasIncompleteRegistry ||
    (bakeCodegen && hasMissingBakeEntity);
  const isGap = writeAsNeedsHand || result.unhandled.length > 0 || hasMissingBakeEntity;
  return { isGap, writeAsNeedsHand, haltBake: bakeCodegen && (isNoBakeGate || hasIncompleteRegistry) };
}

/** @deprecated Use {@link DecideConvertWrite}. */
export function decideConvertWrite(
  // Strongly typed via ConvertedShape — `status` is MigrationConversionResult['status'] and `mode`
  // is BakedMigrationResult['mode'], NOT `string`. Widening either to `string` would let an invalid
  // state compile and bypass the write/halt policy below (issue #3252 code review — Standards 2).
  result: Pick<ConvertedShape, 'status' | 'unhandled' | 'mode' | 'MissingEntities'>,
  bakeCodegen: boolean,
): { isGap: boolean; writeAsNeedsHand: boolean; haltBake: boolean } {
  return DecideConvertWrite(result, bakeCodegen);
}

/**
 * Build the `.needs-hand` file body for a conversion FAILURE (issue #3252 review P2 / Phase 4e).
 * Pure — no I/O — so the "never emit a bare stub over a useful artifact" policy is unit-testable.
 *
 * A bake working-DB apply/capture failure carries the already-transpiled body (via BakeApplyError):
 * the transpiled DDL is the expensive artifact, so it is PRESERVED under a failure banner for a
 * human to finish. Any other failure (missing transpiler, pre-transpile infra) has no body — a
 * blank/whitespace `preservedBody` falls back to the plain hand-author stub with no misleading
 * "preserved DDL below" banner over nothing.
 */
export function BuildConversionFailureArtifact(sourceFile: string, message: string, preservedBody: string): string {
  const preserved = preservedBody.trim();
  if (!preserved) {
    return `-- CONVERSION FAILED for ${sourceFile}\n-- ${message}\n-- Hand-author the PostgreSQL form, then rename to .pg.sql.\n`;
  }
  return (
    `-- CONVERSION FAILED (working-DB apply/capture) for ${sourceFile}\n-- ${message}\n` +
    `-- The transpiled DDL below is PRESERVED for hand-finishing; complete it, then rename to .pg.sql.\n\n` +
    `${preserved}\n`
  );
}

/** @deprecated Use {@link BuildConversionFailureArtifact}. */
export function buildConversionFailureArtifact(sourceFile: string, message: string, preservedBody: string): string {
  return BuildConversionFailureArtifact(sourceFile, message, preservedBody);
}

/**
 * Decide whether a legacy (non---split) convert run fails, and with what message (issue #3857).
 * Pure — no I/O — so the exit policy is unit-testable apart from the oclif command.
 *
 * A GAP is a marker comment the converter wrote into the output where it knowingly could not
 * produce SQL (`-- Could not parse: @RoleID …`). Unlike an ERROR — a throw the converter caught —
 * a gap leaves the batch counted as converted, so before this gate the legacy path reported
 * `Files: 1 (1 OK, 0 errors)` and exited 0 over a file PostgreSQL rejects, and nothing short of
 * applying it to a real PG database caught it.
 *
 * Errors always fail. Gaps fail too, unless the caller explicitly accepts them with --allow-gaps
 * (which until now had effect only on the --split path).
 */
export function DecideLegacyConvertExit(args: {
  errorCount: number;
  gapCount: number;
  gapFileCount: number;
  allowGaps: boolean;
}): { fail: true; message: string } | { fail: false; message: null } {
  const reasons: string[] = [];
  if (args.errorCount > 0) reasons.push(`errors in ${args.errorCount} file(s)`);
  const gapsFail = args.gapCount > 0 && !args.allowGaps;
  if (gapsFail) reasons.push(`${args.gapCount} conversion gap(s) in ${args.gapFileCount} file(s)`);
  if (reasons.length === 0) return { fail: false, message: null };

  const advice = gapsFail
    ? ' A gap is a marker comment (e.g. "-- Could not parse: …") left where the converter could not ' +
      'produce SQL — PostgreSQL will reject the output. Resolve the gaps (rewrite the source migration ' +
      'declaratively, hand-author the PG form, or fix the converter rule), or pass --allow-gaps to ' +
      'accept them for now.'
    : '';
  return { fail: true, message: `Conversion completed with ${reasons.join(' and ')}.${advice}` };
}

/** @deprecated Use {@link DecideLegacyConvertExit}. */
export function decideLegacyConvertExit(args: {
  errorCount: number;
  gapCount: number;
  gapFileCount: number;
  allowGaps: boolean;
}): { fail: true; message: string } | { fail: false; message: null } {
  return DecideLegacyConvertExit(args);
}

/** A T-SQL baseline migration file (`B<version>__….sql`), not a PG counterpart. */
function isBaselineSource(file: string): boolean {
  return /^B\d.*\.sql$/.test(file) && !file.endsWith('.pg.sql') && !file.endsWith('.pg-only.sql');
}

/**
 * The version key of a migration file name:
 * - `V202602131500__…` → `202602131500`
 * - `V1.10__…` → `1.10`
 * - `B1.2.3__…` → `1.2.3`
 * Preserves dotted multi-segment Flyway versions instead of truncating at the first dot.
 */
function migrationVersion(file: string): string {
  return (file.match(/^[VB](\d+(?:\.\d+)*)(?=__|\.sql$|$)/) ?? file.match(/^[VB](\d+(?:\.\d+)*)/) ?? [])[1] ?? '';
}

/**
 * Compare two numeric or dotted Flyway migration version strings by arbitrary-precision numeric
 * segments (`BigInt`), so `B9 < V10`, `V1.9 < V1.10`, `B1.2 < V1.3`, and 14-digit timestamp
 * versions compare accurately without precision loss.
 */
export function CompareMigrationVersions(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const dotted = /^\d+(?:\.\d+)*$/;
  if (dotted.test(a) && dotted.test(b)) {
    const segA = a.split('.');
    const segB = b.split('.');
    const len = Math.max(segA.length, segB.length);
    for (let i = 0; i < len; i++) {
      const va = BigInt(segA[i] ?? '0');
      const vb = BigInt(segB[i] ?? '0');
      if (va !== vb) return va < vb ? -1 : 1;
    }
    return 0;
  }
  return a.localeCompare(b);
}

/**
 * Compare two migration file names in chronological Flyway order:
 * 1. Versioned files (`B*` / `V*`, non-empty version) always sort BEFORE unversioned and repeatable (`R__*`) files
 *    so repeatable migrations run after all versioned schema changes and inherit the full BIT registry (Opus R5 Med #8).
 * 2. Among versioned files: numeric version first, baselines (`B*`) before versioned (`V*`) on equal version.
 * 3. Among non-versioned files: ad-hoc unversioned files before `R__*` repeatables, then filename tiebreak.
 */
export function CompareMigrationFileNames(a: string, b: string): number {
  const va = migrationVersion(a);
  const vb = migrationVersion(b);
  if (va && !vb) return -1;
  if (!va && vb) return 1;
  if (!va && !vb) {
    const aRep = /^R__/i.test(a) ? 1 : 0;
    const bRep = /^R__/i.test(b) ? 1 : 0;
    if (aRep !== bRep) return aRep - bRep;
    return a.localeCompare(b);
  }
  const cmp = CompareMigrationVersions(va, vb);
  if (cmp !== 0) return cmp;
  const aBase = /^B/i.test(a) ? 0 : 1;
  const bBase = /^B/i.test(b) ? 0 : 1;
  if (aBase !== bBase) return aBase - bBase;
  return a.localeCompare(b);
}

/** The newest T-SQL baseline among `files`, or undefined. */
export function LatestBaseline(files: string[]): string | undefined {
  return files.filter(isBaselineSource).sort(CompareMigrationFileNames).at(-1);
}

/** Normalize an optional baseline floor (`B202606011200__…`, `B202606011200`, or `202606011200`) to its digit key. */
function normalizeVersionFloor(value: string | undefined): string {
  if (!value) return '';
  return /^[VB]\d/.test(value) ? migrationVersion(value) : value;
}

/**
 * Splits T-SQL migration files into those to consider for conversion and the `V…` files at or
 * older than the highest `B*` baseline (#3345 item 1). A baseline is a cumulative snapshot, so any
 * migration at or below the highest baseline (in `files` or supplied via `baselineFloor` from a
 * sibling era folder) is already inside it and has no counterpart to write; counting it as
 * unconverted halted every bake chain. Baselines and every `V…` file strictly after the highest
 * baseline are kept; with no baseline in `files` and no `baselineFloor`, every file is kept. Pure.
 */
export function FilterPreBaselineMigrations(
  files: string[],
  baselineFloor?: string,
): { kept: string[]; skipped: string[] } {
  const baselines = files.filter(isBaselineSource).map(migrationVersion).filter((v) => v);
  const externalFloor = normalizeVersionFloor(baselineFloor);
  if (externalFloor) baselines.push(externalFloor);
  baselines.sort(CompareMigrationVersions);
  const floor = baselines.at(-1);
  if (!floor) return { kept: [...files], skipped: [] };
  const kept: string[] = [];
  const skipped: string[] = [];
  for (const f of files) {
    const version = migrationVersion(f);
    if (/^V/.test(f) && version && CompareMigrationVersions(version, floor) <= 0) skipped.push(f);
    else kept.push(f);
  }
  return { kept, skipped };
}

/** A discovered T-SQL baseline migration and its containing directory. */
export interface DiscoveredBaseline {
  Dir: string;
  File: string;
  FullPath: string;
  Version: string;
}

/**
 * Resolve the era directories to inspect for baselines: always includes `dir`, plus any sibling
 * `v<N>` era directories under `path.dirname(dir)` (sorted numerically) when `dir` itself is a
 * `v<N>` era folder (e.g. `migrations/v6` also inspects `migrations/v5`).
 */
function eraDirectoriesFor(dir: string): string[] {
  const resolved = path.resolve(dir);
  if (!/^v(\d+)$/.test(path.basename(resolved))) return [resolved];

  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent)) return [resolved];

  const siblings = fs
    .readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^v(\d+)$/.test(entry.name))
    .sort((a, b) => Number(a.name.slice(1)) - Number(b.name.slice(1)))
    .map((entry) => path.join(parent, entry.name));

  return siblings.length > 0 ? siblings : [resolved];
}

/**
 * Discover all T-SQL `B*` baselines in `sourceDir` and (when `sourceDir` is a `v<N>` era folder)
 * its sibling `v*` era directories, sorted from oldest to newest by numeric version (#3345 item 1).
 */
export function DiscoverSiblingBaselines(sourceDir: string): DiscoveredBaseline[] {
  const found: DiscoveredBaseline[] = [];
  for (const dir of eraDirectoriesFor(sourceDir)) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!isBaselineSource(file)) continue;
      found.push({
        Dir: dir,
        File: file,
        FullPath: path.join(dir, file),
        Version: migrationVersion(file),
      });
    }
  }
  return found.sort((a, b) => CompareMigrationVersions(a.Version, b.Version) || a.File.localeCompare(b.File));
}

/**
 * Return the newest T-SQL `B*` baseline across `sourceDir` and sibling `v*` era directories,
 * or `undefined` when no baseline exists (#3345 item 1).
 */
export function FindLatestBaselineAcrossEras(sourceDir: string): DiscoveredBaseline | undefined {
  return DiscoverSiblingBaselines(sourceDir).at(-1);
}

/** A T-SQL versioned migration file (`V<version>__….sql`), excluding PG counterparts and artifacts. */
function isVersionedSource(file: string): boolean {
  return /^V\d.*\.sql$/.test(file) && !file.endsWith('.pg.sql') && !file.endsWith('.pg-only.sql');
}

/**
 * Strip `--` line comments and nested `/* ... *\/` block comments from T-SQL while respecting
 * single-quoted string literals, replacing comments with a single space so tokens separated by
 * comments (e.g. `CREATE /*note*\/ TABLE`) remain whitespace-separated for DDL detection.
 */
function stripSqlCommentsForDdlScan(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : '';
    if (ch === "'") {
      out += ch;
      i++;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === "'") {
          if (i + 1 < sql.length && sql[i + 1] === "'") {
            out += sql[i + 1];
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      continue;
    }
    if (ch === '-' && next === '-') {
      out += ' ';
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      out += ' ';
      i += 2;
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && i + 1 < sql.length && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** True when `sql` contains a `CREATE TABLE`, `ALTER TABLE`, or `DROP TABLE` outside comments. */
function containsTableDdl(sql: string): boolean {
  return /\b(?:CREATE|ALTER|DROP)\s+TABLE\b/i.test(stripSqlCommentsForDdlScan(sql));
}

/** Optional schema alias context for canonicalizing Flyway placeholders across migrations (H11). */
export interface SchemaColumnStateOptions {
  DefaultSchema?: string;
  CoreSchema?: string;
}

function normalizeSchemaAliasOption(raw: string | undefined): string {
  const cleaned = (raw ?? '').trim().replace(/^[\["]|[\]"]$/g, '').toLowerCase();
  if (
    !cleaned ||
    cleaned === '${flyway:defaultschema}' ||
    cleaned === '__mj_flyway_default_schema__' ||
    cleaned === '${mjschema}' ||
    cleaned === '__mj_flyway_mjschema__'
  ) {
    return '';
  }
  return cleaned;
}

/** Incremental schema-aware BIT / numeric / non-BIT column and ordered-column state built across migrations. */
export class MigrationSchemaColumnState {
  private readonly bitCols = new Map<string, BitColumnRef>();
  private readonly nonBitCols = new Map<string, BitColumnRef>();
  private readonly numericCols = new Map<string, BitColumnRef>();
  private readonly tableColsOrder = new Map<string, { Schema: string; Table: string; Columns: string[] }>();
  private readonly defaultSchema: string;
  private readonly coreSchema: string;
  /** Prior migration sources whose DDL delta extraction failed (M28: never silently ignored). */
  public readonly FailedSources: Array<RegistryErrorEntry> = [];

  constructor(options?: SchemaColumnStateOptions) {
    this.defaultSchema = normalizeSchemaAliasOption(options?.DefaultSchema);
    this.coreSchema = normalizeSchemaAliasOption(options?.CoreSchema);
  }

  public RecordFailedSource(file: string, error: string): void {
    this.FailedSources.push({ File: file, Error: error });
  }

  private canonicalizeSchema(raw: string): string {
    const s = raw.trim().replace(/^[\["]|[\]"]$/g, '').toLowerCase();
    if (!s) return '';
    if (s === '__mj_flyway_default_schema__' || s === '${flyway:defaultschema}') {
      return this.defaultSchema || '__mj_flyway_default_schema__';
    }
    if (s === '__mj_flyway_mjschema__' || s === '${mjschema}') {
      return this.coreSchema || '__mj_flyway_mjschema__';
    }
    return s;
  }

  private static key(table: string, col: string, schema: string): string {
    return `${schema.toLowerCase()}\0${table.toLowerCase()}\0${col.toLowerCase()}`;
  }

  private static tableKey(table: string, schema: string): string {
    return `${schema.toLowerCase()}\0${table.toLowerCase()}`;
  }

  private static toRef(table: string, col: string, schema: string): BitColumnRef {
    const t = table.toLowerCase();
    const c = col.toLowerCase();
    const s = schema.toLowerCase();
    return s ? [t, c, s] : [t, c];
  }

  private schemasOwningTable(t: string): Set<string> {
    const schemas = new Set<string>();
    for (const map of [this.bitCols, this.nonBitCols, this.numericCols]) {
      for (const ref of map.values()) {
        if (ref[0] === t) schemas.add((ref[2] ?? '').toLowerCase());
      }
    }
    for (const entry of this.tableColsOrder.values()) {
      if (entry.Table === t) schemas.add(entry.Schema);
    }
    return schemas;
  }

  private schemasOwningColumn(t: string, c: string): Set<string> {
    const schemas = new Set<string>();
    for (const map of [this.bitCols, this.nonBitCols, this.numericCols]) {
      for (const ref of map.values()) {
        if (ref[0] === t && ref[1] === c) schemas.add((ref[2] ?? '').toLowerCase());
      }
    }
    return schemas;
  }

  private resolveOrderEntryKey(t: string, s: string): string | null {
    const exactKey = MigrationSchemaColumnState.tableKey(t, s);
    if (this.tableColsOrder.has(exactKey)) return exactKey;
    if (!s) {
      if (this.defaultSchema) {
        const defKey = MigrationSchemaColumnState.tableKey(t, this.defaultSchema);
        if (this.tableColsOrder.has(defKey)) return defKey;
      }
      const matching = [...this.tableColsOrder.entries()].filter(([, e]) => e.Table === t);
      if (matching.length === 1) return matching[0][0];
    } else if (s === this.defaultSchema) {
      const bareKey = MigrationSchemaColumnState.tableKey(t, '');
      if (this.tableColsOrder.has(bareKey)) return bareKey;
    }
    return null;
  }

  private appendOrderedColumn(t: string, s: string, rawCol: string): void {
    if (!rawCol) return;
    const entryKey = this.resolveOrderEntryKey(t, s);
    if (!entryKey) return;
    const entry = this.tableColsOrder.get(entryKey);
    if (!entry) return;
    const cLow = rawCol.toLowerCase();
    if (!entry.Columns.some((existing) => existing.toLowerCase() === cLow)) {
      entry.Columns.push(rawCol);
    }
  }

  public ApplyDeltas(deltas: readonly SchemaColumnDelta[]): void {
    for (const [op, rawTable, rawCol, rawSchema] of deltas) {
      const t = rawTable.toLowerCase();
      const c = rawCol.toLowerCase();
      const s = this.canonicalizeSchema(rawSchema);
      if (op === 'create_table') {
        this.tableColsOrder.set(MigrationSchemaColumnState.tableKey(t, s), {
          Schema: s,
          Table: t,
          Columns: [],
        });
      } else if (op === 'drop_table') {
        if (s) {
          for (const map of [this.bitCols, this.nonBitCols, this.numericCols]) {
            for (const [k, ref] of map) {
              if (ref[0] === t && (ref[2] ?? '').toLowerCase() === s) {
                map.delete(k);
              }
            }
          }
          this.tableColsOrder.delete(MigrationSchemaColumnState.tableKey(t, s));
        } else {
          // Conservative unqualified DROP TABLE matching Python's `_apply_column_deltas`:
          // drop unqualified entries first; next prefer active defaultSchema; only drop a
          // schema-qualified table when unambiguously a single schema owns `t`.
          const schemas = this.schemasOwningTable(t);
          const targetSchema = schemas.has('')
            ? ''
            : this.defaultSchema && schemas.has(this.defaultSchema)
              ? this.defaultSchema
              : schemas.size === 1
                ? [...schemas][0]
                : null;
          if (targetSchema !== null) {
            for (const map of [this.bitCols, this.nonBitCols, this.numericCols]) {
              for (const [k, ref] of map) {
                if (ref[0] === t && (ref[2] ?? '').toLowerCase() === targetSchema) {
                  map.delete(k);
                }
              }
            }
            this.tableColsOrder.delete(MigrationSchemaColumnState.tableKey(t, targetSchema));
          }
        }
      } else if (op === 'drop_col') {
        if (s) {
          const k = MigrationSchemaColumnState.key(t, c, s);
          this.bitCols.delete(k);
          this.nonBitCols.delete(k);
          this.numericCols.delete(k);
          const orderEntry = this.tableColsOrder.get(MigrationSchemaColumnState.tableKey(t, s));
          if (orderEntry) {
            orderEntry.Columns = orderEntry.Columns.filter((col) => col.toLowerCase() !== c);
          }
        } else {
          const schemas = this.schemasOwningColumn(t, c);
          const targetSchema = schemas.has('')
            ? ''
            : this.defaultSchema && schemas.has(this.defaultSchema)
              ? this.defaultSchema
              : schemas.size === 1
                ? [...schemas][0]
                : null;
          if (targetSchema !== null) {
            const k = MigrationSchemaColumnState.key(t, c, targetSchema);
            this.bitCols.delete(k);
            this.nonBitCols.delete(k);
            this.numericCols.delete(k);
            const orderEntry = this.tableColsOrder.get(MigrationSchemaColumnState.tableKey(t, targetSchema));
            if (orderEntry) {
              orderEntry.Columns = orderEntry.Columns.filter((col) => col.toLowerCase() !== c);
            }
          }
        }
      } else if (op === 'bit') {
        const k = MigrationSchemaColumnState.key(t, c, s);
        this.nonBitCols.delete(k);
        this.numericCols.delete(k);
        this.bitCols.set(k, MigrationSchemaColumnState.toRef(t, c, s));
        this.appendOrderedColumn(t, s, rawCol);
      } else if (op === 'numeric') {
        const k = MigrationSchemaColumnState.key(t, c, s);
        const ref = MigrationSchemaColumnState.toRef(t, c, s);
        this.bitCols.delete(k);
        this.nonBitCols.set(k, ref);
        this.numericCols.set(k, ref);
        this.appendOrderedColumn(t, s, rawCol);
      } else if (op === 'non_bit') {
        const k = MigrationSchemaColumnState.key(t, c, s);
        this.bitCols.delete(k);
        this.numericCols.delete(k);
        this.nonBitCols.set(k, MigrationSchemaColumnState.toRef(t, c, s));
        this.appendOrderedColumn(t, s, rawCol);
      } else if (op === 'unknown_col') {
        const k = MigrationSchemaColumnState.key(t, c, s);
        this.bitCols.delete(k);
        this.nonBitCols.delete(k);
        this.numericCols.delete(k);
        this.appendOrderedColumn(t, s, rawCol);
      } else if (op === 'invalidate_table_order') {
        if (s) {
          this.tableColsOrder.delete(MigrationSchemaColumnState.tableKey(t, s));
        } else {
          const bareKey = MigrationSchemaColumnState.tableKey(t, '');
          const defKey = this.defaultSchema ? MigrationSchemaColumnState.tableKey(t, this.defaultSchema) : '';
          if (this.tableColsOrder.has(bareKey)) {
            this.tableColsOrder.delete(bareKey);
          } else if (defKey && this.tableColsOrder.has(defKey)) {
            this.tableColsOrder.delete(defKey);
          } else {
            for (const [entryKey, entry] of [...this.tableColsOrder.entries()]) {
              if (entry.Table === t) {
                this.tableColsOrder.delete(entryKey);
              }
            }
          }
        }
      }
    }
  }

  public AddBitColumns(cols: readonly BitColumnRef[]): void {
    for (const ref of cols) {
      const s = this.canonicalizeSchema(ref[2] ?? '');
      const k = MigrationSchemaColumnState.key(ref[0], ref[1], s);
      this.nonBitCols.delete(k);
      this.numericCols.delete(k);
      this.bitCols.set(k, MigrationSchemaColumnState.toRef(ref[0], ref[1], s));
    }
  }

  public GetBitColumns(): BitColumnRef[] {
    return [...this.bitCols.values()];
  }

  public GetNonBitColumns(): BitColumnRef[] {
    return [...this.nonBitCols.values()];
  }

  public GetNumericColumns(): BitColumnRef[] {
    return [...this.numericCols.values()];
  }

  /** Ordered original-case column lists per table for cross-file `SELECT *` expansion (M20). */
  public GetTableColumns(): TableColumnOrderRef[] {
    const out: TableColumnOrderRef[] = [];
    for (const entry of this.tableColsOrder.values()) {
      if (entry.Columns.length === 0) continue;
      out.push(
        entry.Schema
          ? [entry.Table, [...entry.Columns], entry.Schema]
          : [entry.Table, [...entry.Columns]],
      );
    }
    return out;
  }
}

/** One ordered T-SQL migration file discovered for cross-file schema-type tracking. */
export interface OrderedMigrationSource {
  File: string;
  FullPath: string;
  Version: string;
  IsBaseline: boolean;
}

/** Pre-indexed schema timeline built once per conversion invocation (L2). */
export interface SchemaTimelineIndex {
  GetSourcesBefore(beforeFile?: string): OrderedMigrationSource[];
}

/**
 * Scan and sort `sourceDir` (and prior sibling `v*` era directories) ONCE into an in-memory index
 * so multi-file split conversions never re-read or re-sort the directory tree per target file (L2).
 */
export function CreateSchemaTimelineIndex(sourceDir: string): SchemaTimelineIndex {
  const resolvedSource = path.resolve(sourceDir);
  const allEras = eraDirectoriesFor(resolvedSource);
  const sourceEraIdx = allEras.findIndex((d) => path.resolve(d) === resolvedSource);
  const relevantEras = sourceEraIdx >= 0 ? allEras.slice(0, sourceEraIdx + 1) : [resolvedSource];

  const allBaselines = DiscoverSiblingBaselines(resolvedSource);
  const allVersioned: OrderedMigrationSource[] = [];
  for (const dir of relevantEras) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!isVersionedSource(file)) continue;
      allVersioned.push({
        File: file,
        FullPath: path.join(dir, file),
        Version: migrationVersion(file),
        IsBaseline: false,
      });
    }
  }
  allVersioned.sort((a, b) => CompareMigrationFileNames(a.File, b.File));

  return {
    GetSourcesBefore(beforeFile?: string): OrderedMigrationSource[] {
      const targetVer = beforeFile ? migrationVersion(beforeFile) : '';
      const eligibleBaselines = targetVer
        ? allBaselines.filter((b) => !b.Version || CompareMigrationVersions(b.Version, targetVer) <= 0)
        : allBaselines;
      const selectedBaseline = eligibleBaselines.at(-1);
      const floor = selectedBaseline?.Version ?? '';
      const timeline: OrderedMigrationSource[] = [];
      if (selectedBaseline) {
        timeline.push({
          File: selectedBaseline.File,
          FullPath: selectedBaseline.FullPath,
          Version: selectedBaseline.Version,
          IsBaseline: true,
        });
      }
      for (const entry of allVersioned) {
        if (floor && entry.Version && CompareMigrationVersions(entry.Version, floor) <= 0) continue;
        timeline.push(entry);
      }
      return timeline;
    },
  };
}

/**
 * Discover the ordered T-SQL schema timeline for `sourceDir`:
 * 1. The newest `B*` baseline across `sourceDir` and sibling `v*` era folders whose version is
 *    eligible for `options.beforeFile` (i.e. `<= beforeFile`'s version when specified, never
 *    leaking a newer baseline like `B9` backward into `--file V8`),
 * 2. Every `V*` migration strictly newer than that selected baseline across sibling era folders
 *    up to and including `sourceDir`, sorted in numeric Flyway version order.
 */
export function DiscoverOrderedSchemaSources(
  sourceDir: string,
  options?: { beforeFile?: string },
): OrderedMigrationSource[] {
  return CreateSchemaTimelineIndex(sourceDir).GetSourcesBefore(options?.beforeFile);
}

/** Probe surface for cross-file BIT/non-BIT column discovery (supports delta or legacy bit-only probes). */
export type BitColumnProbe = Pick<MJPostgresTranspiler, 'collectBitColumns'> &
  Partial<Pick<MJPostgresTranspiler, 'CollectColumnDeltas'>>;

/**
 * Collect the cross-file BIT/BOOLEAN (and optionally non-BIT) column registry for `sourceDir`:
 * 1. The newest eligible `B*` baseline (`<= options.beforeFile` when supplied) across `sourceDir`
 *    and sibling `v*` era folders.
 * 2. Every `V*` migration strictly newer than that baseline and strictly before `options.beforeFile`
 *    across sibling era folders up to and including `sourceDir`.
 */
export async function CollectPriorMigrationBitColumns(
  sourceDir: string,
  probe: BitColumnProbe,
  warn: (message: string) => void,
  options?: { beforeFile?: string; defaultSchema?: string; coreSchema?: string },
): Promise<BitColumnRef[]> {
  const state = await CollectPriorMigrationColumnState(sourceDir, probe, warn, options);
  return state.GetBitColumns();
}

/** Collect BIT, numeric, and non-BIT column state up to (strictly before) `options.beforeFile`. */
export async function CollectPriorMigrationColumnState(
  sourceDir: string,
  probe: BitColumnProbe,
  warn: (message: string) => void,
  options?: { beforeFile?: string; defaultSchema?: string; coreSchema?: string },
): Promise<MigrationSchemaColumnState> {
  const state = new MigrationSchemaColumnState({
    DefaultSchema: options?.defaultSchema,
    CoreSchema: options?.coreSchema,
  });
  const beforeFile = options?.beforeFile;
  const timeline = DiscoverOrderedSchemaSources(sourceDir, { beforeFile });

  for (const entry of timeline) {
    if (beforeFile && CompareMigrationFileNames(entry.File, beforeFile) >= 0) {
      break;
    }
    const content = fs.readFileSync(entry.FullPath, 'utf8');
    // For non-baseline versioned files, only invoke sqlglot when comment-stripped SQL contains
    // table DDL (`CREATE`/`ALTER`/`DROP TABLE`) — avoids subprocess spawns on DML-only files
    // while still catching `CREATE /*note*/ TABLE`, `DROP TABLE`, and `ALTER COLUMN`.
    if (!entry.IsBaseline && !containsTableDdl(content)) {
      continue;
    }
    try {
      const callOpts =
        options?.defaultSchema || options?.coreSchema
          ? { DefaultSchema: options?.defaultSchema, CoreSchema: options?.coreSchema }
          : undefined;
      if (probe.CollectColumnDeltas) {
        const deltas = await probe.CollectColumnDeltas(content, callOpts);
        state.ApplyDeltas(deltas);
      } else {
        if (!entry.IsBaseline && !/\b(?:BIT|BOOLEAN)\b/i.test(stripSqlCommentsForDdlScan(content))) {
          continue;
        }
        const cols = await probe.collectBitColumns(content, callOpts);
        state.AddBitColumns(cols);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      state.RecordFailedSource(entry.File, msg);
      warn(`Bit-column collection failed for ${entry.File}: ${msg}`);
    }
  }

  return state;
}

/**
 * Validate `--transpile-timeout` (#5363): when provided, must be a positive integer (> 0).
 * Returns an error message when invalid, or `null` when valid/omitted. Pure.
 */
export function ValidateTranspileTimeout(timeoutMs: number | undefined): string | null {
  if (timeoutMs === undefined) return null;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    return `--transpile-timeout must be a positive integer (milliseconds), got: ${timeoutMs}`;
  }
  return null;
}

/**
 * Look up an entity by display name during inline CodeGen baking (#6252 item 3).
 *
 * 1. Check the in-memory metadata provider first.
 * 2. On a miss, refresh metadata once and retry — handles entities newly registered by the
 *    just-applied migration.
 * 3. If still missing (for example, entity registration rides a later migration), emit a clear
 *    warning and return `undefined` so the caller can mark the entity as missing and record a
 *    counted bake gap without crashing mid-capture.
 */
export async function ResolveEntityForBake<TEntity>(args: {
  name: string;
  lookup: (name: string) => TEntity | null | undefined;
  refreshMetadata: () => Promise<void>;
  warn: (message: string) => void;
  context: string;
}): Promise<TEntity | undefined> {
  let entity = args.lookup(args.name);
  if (entity != null) return entity;

  await args.refreshMetadata();
  entity = args.lookup(args.name);
  if (entity != null) return entity;

  args.warn(
    `${args.context}: entity "${args.name}" not found in working-DB metadata after refresh — skipping CodeGen capture and recording a bake gap.`,
  );
  return undefined;
}

/**
 * Resolve an entity (with one metadata-refresh retry) and capture its native PG CodeGen SQL
 * (#6252 item 3). When the entity is still missing after refresh, emits a warning naming the
 * entity and returns `{ sql: '', permissionsSQL: '', Missing: true }` so `IncrementalBaker` and
 * the CLI surface a counted `BAKE-ENTITY-NOT-FOUND` gap instead of silently reporting a clean bake.
 */
export async function CaptureEntityForBake<TEntity>(args: {
  name: string;
  lookup: (name: string) => TEntity | null | undefined;
  refreshMetadata: () => Promise<void>;
  capture: (entity: TEntity) => Promise<CapturedEntitySQL>;
  warn: (message: string) => void;
  context: string;
}): Promise<CapturedEntityBakeResult> {
  const entity = await ResolveEntityForBake(args);
  if (!entity) return { sql: '', permissionsSQL: '', Missing: true };
  return args.capture(entity);
}

/** A CodeGen CRUD procedure definition, e.g. `CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateX]`. */
const CODEGEN_CRUD_PROCEDURE = /\bCREATE\s+(?:OR\s+ALTER\s+)?PROC(?:EDURE)?\s+(?:\S*\.)?\[?(sp(?:Create|Update|Delete)\w+)\]?/gi;

/**
 * Names of the CodeGen CRUD procedures (`spCreate*`, `spUpdate*`, `spDelete*`) in a migration's
 * CodeGen block, in file order. Hand-written procedures above the block are not included.
 */
export function FindCodeGenProcedures(sql: string): string[] {
  const block = SplitMigration(sql).codeGenBlock;
  return [...new Set([...block.matchAll(CODEGEN_CRUD_PROCEDURE)].map((m) => m[1]))];
}

/** The CodeGen CRUD procedures found in one source migration. */
export interface CodeGenProcedureFile {
  File: string;
  Procedures: string[];
}

/**
 * The warning for a legacy (non---split) run over migrations that contain CodeGen CRUD procedures,
 * or null when none do. Pure — no I/O.
 *
 * The legacy path transpiles these procedures from T-SQL. A transpiled procedure that calls another
 * (a spDelete cascade calling spUpdate) can install cleanly and still fail when it runs.
 * `--split --bake-codegen` writes them with native PostgreSQL CodeGen instead.
 */
export function BuildLegacyCodeGenWarning(files: CodeGenProcedureFile[]): string | null {
  const withProcedures = files.filter((f) => f.Procedures.length > 0);
  if (withProcedures.length === 0) return null;
  const list = withProcedures.map((f) => `  ${f.File} (${f.Procedures.length} procedure(s))`).join('\n');
  return (
    `${withProcedures.length} migration(s) contain CodeGen CRUD procedures, which the legacy path transpiles from T-SQL:\n` +
    `${list}\n` +
    'A transpiled procedure that calls another (for example a spDelete cascade) can install cleanly and fail ' +
    'only when it runs. Convert schema migrations with --split --bake-codegen so that CodeGen writes these ' +
    'procedures natively for PostgreSQL.'
  );
}

/**
 * CLI command to discover and convert T-SQL migrations to PostgreSQL.
 *
 * Scans the SQL Server migrations directory, identifies files that don't
 * have a corresponding .pg.sql counterpart in the PG migrations directory,
 * and converts them.
 *
 * Two strategies:
 * - `--split` (split-and-regenerate, the standard path): classify content by the
 *   generator that produced it, transpile only hand-written DDL via the AST dialect
 *   (sqlglot `mj_postgres.py`), drop CodeGen objects (regenerated by `mj codegen`)
 *   and mj-sync metadata (re-seeded by `mj sync push`), and surface every gap loudly.
 *   Requires Python 3 with sqlglot (`pip install sqlglot`; set MJ_SQLGLOT_PYTHON if
 *   not `python3` on PATH).
 * - default (legacy): the regex-based BatchConverter rule pipeline, which converts
 *   everything including appended CodeGen output. Retained for compatibility. Warns
 *   when a migration contains CodeGen CRUD procedures.
 *
 * Usage:
 *   mj migrate convert --split                       # Standard split-and-regenerate conversion
 *   mj migrate convert --split --file V20260401__foo.sql
 *   mj migrate convert --split --dry-run
 *   mj migrate convert                               # Legacy regex pipeline
 */
export default class MigrateConvert extends Command {
  static description = 'Convert T-SQL migrations to PostgreSQL';

  static examples = [
    '<%= config.bin %> migrate convert --split',
    '<%= config.bin %> migrate convert --split --dry-run',
    '<%= config.bin %> migrate convert --split --file V202604060452__v5.24.x__KnowledgeHub.sql',
    '<%= config.bin %> migrate convert --source-dir ./migrations/v5 --output-dir ./migrations-pg/v5',
    '<%= config.bin %> migrate convert --verbose',
  ];

  static flags = {
    'source-dir': Flags.string({
      description: 'Source T-SQL migrations directory',
      default: './migrations/v5',
    }),
    'output-dir': Flags.string({
      description: 'Output PG migrations directory',
      default: './migrations-pg/v5',
    }),
    file: Flags.string({
      description: 'Convert a specific file (filename only, looked up in source-dir)',
    }),
    schema: Flags.string({
      description: 'Target schema name',
      default: MJ_CORE_SCHEMA,
    }),
    'core-schema': Flags.string({
      description:
        "MJ core schema substituted for ${mjSchema} (default __mj). Distinct from --schema, which is the app's OWN schema: an Open App migration references core as ${mjSchema} and itself as ${flyway:defaultSchema}, and for every app those differ.",
      default: MJ_CORE_SCHEMA,
    }),
    'preserve-schema-placeholder': Flags.boolean({
      description:
        'With --split: preserve ${flyway:defaultSchema} verbatim in emitted PostgreSQL SQL (including the CREATE SCHEMA / search_path header) instead of substituting a literal --schema value. Incompatible with --bake-codegen.',
      default: false,
    }),
    'dry-run': Flags.boolean({
      description: 'Show what would be converted without writing files',
      default: false,
    }),
    'no-header': Flags.boolean({
      description: 'Skip PG header (extensions, schema, implicit cast)',
      default: false,
    }),
    verbose: Flags.boolean({
      char: 'v',
      description: 'Show per-statement progress',
      default: false,
    }),
    split: Flags.boolean({
      description:
        'Split-and-regenerate (the standard path): transpile only hand-written DDL via the AST ' +
        'dialect; CodeGen objects are regenerated by `mj codegen`; an mj-sync log converts inline ' +
        '(one DO block per save); every conversion gap is surfaced and fails the run unless --allow-gaps.',
      default: false,
    }),
    'allow-gaps': Flags.boolean({
      description:
        'Exit 0 even when migrations have conversion gaps — with --split: hand-authoring needed or ' +
        'unhandled statements; on the legacy path: "-- Could not parse" / "-- ERROR converting batch" ' +
        'markers in the output. Gaps are still embedded as comments and listed in the summary.',
      default: false,
    }),
    'bake-codegen': Flags.boolean({
      description:
        'With --split: bake native PG CodeGen objects inline per migration (Path C), so the set ' +
        'deploys with `mj migrate` alone — no `mj codegen` step. Requires a LIVE working PG database ' +
        '(DB_PLATFORM=postgresql + PG_* env, same as `mj codegen`) seeded to the state just BEFORE ' +
        'the migrations being converted (typically the latest baseline); the converter brings it ' +
        'forward in committed order as it bakes. Not compatible with --dry-run.',
      default: false,
    }),
    'transpile-timeout': Flags.integer({
      description:
        'Timeout in milliseconds for each Python sqlglot transpile invocation (overrides MJ_SQLGLOT_TIMEOUT_MS, default 120000)',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(MigrateConvert);

    const timeoutErr = ValidateTranspileTimeout(flags['transpile-timeout']);
    if (timeoutErr) this.error(timeoutErr);

    const preserveSchemaPlaceholder =
      flags['preserve-schema-placeholder'] || flags.schema === '${flyway:defaultSchema}';

    if (flags['preserve-schema-placeholder'] && !flags.split) {
      this.error('--preserve-schema-placeholder requires --split.');
    }

    if (flags['bake-codegen']) {
      if (!flags.split) this.error('--bake-codegen requires --split.');
      if (flags['dry-run']) this.error('--bake-codegen mutates a live working DB and is incompatible with --dry-run.');
      if (preserveSchemaPlaceholder) {
        this.error('--bake-codegen applies SQL to a live database and cannot preserve ${flyway:defaultSchema} placeholders.');
      }
      // A baked set must deploy standalone via `mj migrate` alone, so it cannot ship with
      // accepted gaps — `--allow-gaps` contradicts the bake contract (issue #3252 Phase 4f).
      if (flags['allow-gaps'])
        this.error('--bake-codegen produces standalone migrations and cannot accept gaps; --allow-gaps is incompatible. Resolve the gaps and re-run.');
    }

    if (flags.split) {
      await this.runSplit(flags);
      return;
    }

    const sourceDir = path.resolve(flags['source-dir']);
    const outputDir = path.resolve(flags['output-dir']);

    // Verify directories exist
    if (!fs.existsSync(sourceDir)) {
      this.error(`Source directory not found: ${sourceDir}`);
    }
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
      this.log(`Created output directory: ${outputDir}`);
    }

    // Load conversion rules
    const rules = getRulesForDialects('tsql', 'postgres');
    if (rules.length === 0) {
      this.error('No conversion rules found for tsql -> postgres');
    }

    // Discover migrations
    const unconverted = this.discoverUnconverted(sourceDir, outputDir, flags.file);

    if (unconverted.length === 0) {
      this.log('All migrations are already converted. Nothing to do.');
      return;
    }

    this.log(`Found ${unconverted.length} migration(s) to convert:\n`);
    for (const m of unconverted) {
      this.log(`  ${m.SourceFile} → ${m.OutputFile}`);
    }
    this.warnOnCodeGenProcedures(sourceDir, unconverted);

    if (flags['dry-run']) {
      this.log('\nDry run — no files written.');
      return;
    }

    this.log('');

    // One boolean-column registry for the whole run (#5016): the latest baseline's tables, then each
    // converted file's own, so a view over a table an earlier migration created converts `= 1`.
    const tableColumns = this.buildLegacyColumnRegistry(sourceDir);

    // Convert each file
    let successCount = 0;
    let errorCount = 0;
    const gapFiles: string[] = [];
    const totalStats: ConversionStats = createConversionStats();

    for (const migration of unconverted) {
      this.log(`Converting: ${migration.SourceFile}`);

      const config: BatchConverterConfig = {
        Source: path.join(sourceDir, migration.SourceFile),
        SourceIsFile: true,
        OutputFile: path.join(outputDir, migration.OutputFile),
        Rules: rules,
        Schema: flags.schema,
        SourceDialect: 'tsql',
        TargetDialect: 'postgres',
        IncludeHeader: !flags['no-header'],
        EnablePostProcess: true,
        OnProgress: flags.verbose ? (msg: string) => this.log(`  ${msg}`) : undefined,
        TableColumns: tableColumns,
      };

      const result: BatchConverterResult = convertFile(config);
      this.mergeStats(totalStats, result.Stats);

      if (result.Stats.Errors > 0) {
        errorCount++;
        this.logToStderr(`  ERRORS: ${result.Stats.Errors} in ${migration.SourceFile}`);
        for (const err of result.Stats.ErrorBatches) {
          this.logToStderr(`    ${err.substring(0, 200)}`);
        }
      }
      // Gaps are listed the same way errors are — the whole point of issue #3857 is that a file
      // the converter knowingly could not finish must not be reported as "OK".
      if (result.Stats.Gaps > 0) {
        gapFiles.push(migration.SourceFile);
        this.logToStderr(`  GAPS: ${result.Stats.Gaps} unconverted statement(s) in ${migration.SourceFile}`);
        for (const gap of result.Stats.GapBatches) {
          this.logToStderr(`    ${gap.substring(0, 200)}`);
        }
      }
      if (result.Stats.Errors === 0 && result.Stats.Gaps === 0) {
        successCount++;
        this.log(`  OK (${result.Stats.Converted} batches, ${result.Stats.TotalBatches - result.Stats.Converted} skipped)`);
      }
    }

    // Print summary
    this.log('');
    this.log('=== Conversion Summary ===');
    this.log(`  Files:       ${unconverted.length} (${successCount} OK, ${errorCount} errors, ${gapFiles.length} with gaps)`);
    this.log(`  Batches:     ${totalStats.TotalBatches} total, ${totalStats.Converted} converted, ${totalStats.Skipped} skipped, ${totalStats.Errors} errors, ${totalStats.Gaps} gaps`);
    this.log(`  Tables:      ${totalStats.TablesCreated}`);
    this.log(`  Views:       ${totalStats.ViewsCreated}`);
    this.log(`  Procedures:  ${totalStats.ProceduresConverted}`);
    this.log(`  Functions:   ${totalStats.FunctionsConverted}`);
    this.log(`  Triggers:    ${totalStats.TriggersConverted}`);
    this.log(`  Indexes:     ${totalStats.IndexesCreated}`);
    this.log(`  Inserts:     ${totalStats.InsertsConverted}`);
    this.log(`  Grants:      ${totalStats.GrantsConverted}`);
    this.printWarnings(totalStats.Warnings);

    // Post-conversion: deduplicate EntityField Sequence values across files
    // to prevent UQ_EntityField_EntityID_Sequence violations on PG
    // Only the files written by THIS run may be edited: every other .pg.sql in the folder is
    // committed history that may already be applied, so a fix lands on the side of a collision
    // that this run produced (issue #3166).
    this.log('\nRunning EntityField Sequence deduplication...');
    const writtenThisRun = new Set(unconverted.map((m) => path.basename(m.OutputFile)));
    const dedupResult = deduplicateEntityFieldSequences(outputDir, false, writtenThisRun);
    if (dedupResult.fixes.length > 0) {
      this.log(`  Fixed ${dedupResult.fixes.length} sequence collision(s) in files written by this run:`);
      for (const fix of dedupResult.fixes) {
        this.log(`    ${fix.file} line ${fix.line}: ${fix.originalSequence} → ${fix.newSequence}`);
      }
    }
    if (dedupResult.committedCollisions.length > 0) {
      this.log(`  Left ${dedupResult.committedCollisions.length} collision(s) between committed files unchanged.`);
    }
    if (dedupResult.totalCollisions === 0) {
      this.log(`  No collisions found (${dedupResult.totalInserts} EntityField INSERTs scanned).`);
    }

    // Gate LAST, after the sequence dedup fixup. `this.error` throws, and the files are already
    // written: gating before the fixup would leave every output un-deduped, and a re-run skips
    // them (they now have a .pg.sql counterpart), so the fixup would never get another chance.
    // Errors gate here as they always did; gaps now gate too unless --allow-gaps (issue #3857).
    const exit = DecideLegacyConvertExit({
      errorCount,
      gapCount: totalStats.Gaps,
      gapFileCount: gapFiles.length,
      allowGaps: flags['allow-gaps'],
    });
    if (exit.fail) {
      this.error(exit.message);
    }
  }

  /**
   * Split-and-regenerate conversion (the standard path). Classification routes
   * content by the generator that produced it; the AST dialect transpiles what's
   * kept. Contract: nothing is dropped silently —
   * - needs-hand migrations are written as `<name>.pg.sql.needs-hand` (NOT a
   *   discoverable `.pg.sql`, so the migration stays visibly unconverted until a
   *   human finishes it) and fail the run;
   * - statements the dialect couldn't emit are embedded as gap comments in the
   *   output, listed in the summary, and fail the run unless --allow-gaps.
   *
   * See plans/pg-migration-architecture/SPLIT_AND_REGENERATE_PROPOSAL.md.
   */
  private async runSplit(flags: {
    'source-dir': string;
    'output-dir': string;
    file?: string;
    schema: string;
    'core-schema': string;
    'preserve-schema-placeholder': boolean;
    'dry-run': boolean;
    'no-header': boolean;
    'allow-gaps': boolean;
    'bake-codegen': boolean;
    'transpile-timeout': number | undefined;
  }): Promise<void> {
    const sourceDir = path.resolve(flags['source-dir']);
    const outputDir = path.resolve(flags['output-dir']);
    if (!fs.existsSync(sourceDir)) this.error(`Source directory not found: ${sourceDir}`);
    if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

    const unconverted = this.discoverUnconverted(sourceDir, outputDir, flags.file);
    if (unconverted.length === 0) {
      this.log('All migrations are already converted. Nothing to do.');
      return;
    }

    const { transpiler, advanceRegistryBefore, getRegistryErrors } = await this.buildIncrementalTranspiler(
      sourceDir,
      flags['transpile-timeout'],
      unconverted[0]?.SourceFile,
      flags.schema,
      flags['core-schema'],
    );

    // Select the per-migration conversion: inline-baking (live DB, CodeGen baked natively) or
    // the default transpile-only path (CodeGen regenerated by `mj codegen` at deploy).
    const bakeCodegen = flags['bake-codegen'];
    const bakeDriver = bakeCodegen ? await this.buildBaker(transpiler, flags.schema, flags['core-schema']) : null;
    const baker = bakeDriver?.baker ?? null;
    const convertOne = (sql: string, fileName: string): Promise<ConvertedShape> =>
      baker
        ? baker.bakeMigration(sql, fileName)
        : convertMigration(sql, fileName, {
            schema: flags.schema,
            coreSchema: flags['core-schema'],
            preserveSchemaPlaceholder: flags['preserve-schema-placeholder'] || flags.schema === '${flyway:defaultSchema}',
            includeHeader: !flags['no-header'],
            transpiler,
          });
    if (bakeCodegen) this.log(`\nInline CodeGen baking ENABLED — bringing the working DB forward as each migration bakes.`);

    const converted: string[] = [];
    const regenReseed: string[] = [];
    const needsHand: { file: string; routines: string[] }[] = [];
    const withUnhandled: { file: string; count: number }[] = [];
    const missingBakeEntities: Array<{ File: string; Entities: string[] }> = [];
    const warnings: string[] = [];
    const gapReport: {
      sourceFile: string;
      outputFile: string;
      status: string;
      handProcedural: string[];
      unhandled: { kind: string; snippet: string }[];
    }[] = [];

    // Set when a bake-mode gap or a conversion failure halts the batch: the working DB was
    // NOT advanced past this migration, so later bakes must not run against a stale schema.
    let halted: { file: string; reason: string } | null = null;

    for (const m of unconverted) {
      // Advance the version-aware BIT/non-BIT/ordered-columns schema registry strictly up to
      // (not including) `m`, so future DROP/ALTER/CREATE changes never leak backward into `m`.
      if (!bakeCodegen) {
        await advanceRegistryBefore(m.SourceFile);
      }

      // H10: Evaluate registry completeness BEFORE invoking conversion or baking! Unless an
      // authoritative live PG catalog snapshot replaced missing baseline coverage, quarantine
      // immediately as `.needs-hand` and halt dependent bakes without writing `.pg.sql` or
      // mutating the working database.
      const registryCheck = EvaluateRegistryCompleteness(
        getRegistryErrors(),
        bakeDriver?.hasLiveCatalogSnapshot() ?? false,
        bakeDriver?.getLiveCatalogError() ?? null,
      );
      let result: ConvertedShape;
      if (!registryCheck.IsComplete) {
        result = {
          status: 'needs-hand-authoring',
          pgSQL: BuildConversionFailureArtifact(
            m.SourceFile,
            `Incomplete cross-file schema registry (${registryCheck.Reason}); conversion skipped to prevent silent BIT/INT drift.`,
            '',
          ),
          unhandled: registryCheck.Gaps,
          handProcedural: [],
          warnings: [],
          ...(bakeCodegen ? { mode: 'gap-no-bake' as const } : {}),
        };
      } else {
        const sql = fs.readFileSync(path.join(sourceDir, m.SourceFile), 'utf8');
        try {
          result = await convertOne(sql, m.SourceFile);
        } catch (err) {
          // NEVER `this.error` with zero artifacts (issue #3252 Phase 4e). Whatever threw
          // (missing transpiler, a working-DB apply/capture failure in bake mode, infra), write
          // a .needs-hand file carrying the error + record the gap, THEN halt after the loop.
          const msg = err instanceof Error ? err.message : String(err);
          const failName = `${m.OutputFile}.needs-hand`;
          const failPath = path.join(outputDir, failName);
          // A bake working-DB apply/capture failure carries the already-transpiled body (issue #3252
          // review P2): preserve it under a failure banner so a human can finish it, instead of
          // discarding the useful artifact for a bare stub. Other failures have no body → plain stub.
          const preserved = err instanceof BakeApplyError ? err.transpiledBody : '';
          const failBody = BuildConversionFailureArtifact(m.SourceFile, msg, preserved);
          // Same "never clobber on re-run" guard as the normal write path — a human may have
          // started hand-authoring the file from a prior failed run; use atomic O_EXCL ('wx')
          // so there is no check-then-write TOCTOU race.
          if (!flags['dry-run']) {
            try {
              fs.writeFileSync(failPath, failBody, { flag: 'wx' });
            } catch (writeErr) {
              if ((writeErr as NodeJS.ErrnoException)?.code !== 'EEXIST') throw writeErr;
            }
          }
          gapReport.push({
            sourceFile: m.SourceFile,
            outputFile: failName,
            status: 'conversion-failed',
            handProcedural: [],
            unhandled: [{ kind: 'CONVERSION-ERROR', snippet: msg.slice(0, 300) }],
          });
          withUnhandled.push({ file: m.SourceFile, count: 1 });
          halted = { file: m.SourceFile, reason: msg };
          break;
        }
      }

      warnings.push(...result.warnings);
      const missingEntities = CollectMissingBakeEntities(result);
      if (missingEntities.length > 0) {
        missingBakeEntities.push({ File: m.SourceFile, Entities: missingEntities });
      }
      const hasBakeNotFoundInUnhandled = result.unhandled.some((u) => u.kind === BAKE_ENTITY_NOT_FOUND_KIND);
      const effectiveUnhandled: ConvertedShape['unhandled'] =
        missingEntities.length > 0 && !hasBakeNotFoundInUnhandled
          ? [
              ...result.unhandled,
              ...missingEntities.map((entityName) => ({
                kind: BAKE_ENTITY_NOT_FOUND_KIND,
                snippet: entityName,
              })),
            ]
          : result.unhandled;
      const decision = DecideConvertWrite(result, bakeCodegen);
      // The working DB advanced past this file: pick up the boolean columns it added (#6348).
      if (bakeDriver && !decision.haltBake) await bakeDriver.refreshBitColumns();
      // A needs-hand / gap-no-bake migration is NEVER written as a discoverable .pg.sql — that
      // would mark it converted forever and let Skyway apply an incomplete file. The .needs-hand
      // artifact carries the transpiled DDL + gap comments for a human (or LLM pass) to finish.
      const outName = decision.writeAsNeedsHand ? `${m.OutputFile}.needs-hand` : m.OutputFile;
      const outPath = path.join(outputDir, outName);
      if (!flags['dry-run']) {
        if (decision.writeAsNeedsHand) {
          // Someone may be mid-edit on the artifact — use atomic O_EXCL ('wx') so a re-run never
          // clobbers it and avoids a check-then-write TOCTOU race.
          try {
            fs.writeFileSync(outPath, result.pgSQL, { flag: 'wx' });
          } catch (writeErr) {
            if ((writeErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
              this.warn(`${outName} already exists — not overwritten (delete it to regenerate).`);
            } else {
              throw writeErr;
            }
          }
        } else {
          fs.writeFileSync(outPath, result.pgSQL);
        }
      }

      // Bucket by the WRITE decision, not the raw status: a bake-mode `gap-no-bake` or missing-entity
      // file can carry status 'converted' yet is written .needs-hand, so it must be summarized as a
      // gap and never counted as a clean transpile (issue #3252).
      if (decision.writeAsNeedsHand) {
        const routines =
          result.handProcedural.length > 0
            ? result.handProcedural
            : missingEntities.map((entityName) => `missing entity: ${entityName}`);
        needsHand.push({ file: m.SourceFile, routines });
      } else if (result.status === 'reseed-or-regen-only') {
        regenReseed.push(m.SourceFile);
      } else {
        converted.push(m.SourceFile);
      }
      if (effectiveUnhandled.length > 0) {
        withUnhandled.push({ file: m.SourceFile, count: effectiveUnhandled.length });
      }
      if (decision.isGap) {
        gapReport.push({
          sourceFile: m.SourceFile,
          outputFile: outName,
          status: result.status,
          handProcedural: result.handProcedural,
          unhandled: effectiveUnhandled,
        });
      }

      // Halt-at-first-gap in bake mode (issue #3252 Phase 4d): the working DB was not advanced
      // past this migration, so continuing would bake later migrations against a stale schema.
      if (decision.haltBake) {
        halted = { file: m.SourceFile, reason: 'conversion gap — the working DB was not advanced past this migration' };
        break;
      }
    }

    // The consolidated gap artifact — everything a build engineer (or an LLM pass they
    // drive) needs to finish the conversion, in one machine-readable file.
    if (!flags['dry-run']) {
      const reportPath = path.join(outputDir, 'conversion-gaps.report.json');
      if (gapReport.length > 0) {
        fs.writeFileSync(
          reportPath,
          JSON.stringify({ generatedAt: new Date().toISOString(), sourceDir, gaps: gapReport }, null, 2),
        );
        this.log(`\nGap report written: ${reportPath}`);
      } else {
        fs.rmSync(reportPath, { force: true }); // clean run — stale report would misreport state
      }
    }

    this.printSplitSummary(converted, regenReseed, needsHand, withUnhandled, flags['dry-run'], bakeCodegen);
    this.printWarnings(warnings);

    // A halt (bake-mode gap or a conversion failure) ALWAYS ends the run non-zero, BEFORE the
    // unconditional `process.exit(0)` below — otherwise a bake run could exit 0 despite a gap
    // (issue #3252 Phase 4d, MAJOR-2). this.error throws a CLIError → non-zero exit.
    if (halted) {
      this.error(
        `Halted at ${halted.file}: ${halted.reason}. Resolve the gap (see conversion-gaps.report.json ` +
          'and the .needs-hand file), apply the finished .pg.sql to the working DB, then re-run ' +
          '(already-converted files are skipped).',
      );
    }

    const gapCount = needsHand.length + withUnhandled.length;
    if (gapCount > 0 && !flags['allow-gaps']) {
      // In bake mode the working DB pools are open; this.error → oclif force-exits anyway.
      const missingNote =
        missingBakeEntities.length > 0
          ? ` Missing CodeGen entities: ${missingBakeEntities.map((entry) => `${entry.File} (${entry.Entities.join(', ')})`).join('; ')}.`
          : '';
      const resolution = bakeCodegen
        ? 'Resolve the gaps (see conversion-gaps.report.json and the .needs-hand file(s)), then re-run.'
        : 'Resolve the gaps (conversion-gaps.report.json + comments in the output files), or pass --allow-gaps to accept them for now.';
      this.error(
        `${needsHand.length} migration(s) need hand-authoring and ${withUnhandled.length} have ` +
          `unhandled statements.${missingNote} ${resolution}`,
      );
    }

    // setupDataSource() opened pg pools that keep the event loop alive, and CodeGenConnection
    // exposes no close(). Mirror the `mj codegen` command (runCodeGen.ts) and exit explicitly so
    // the CLI terminates after a clean bake.
    if (bakeCodegen) process.exit(0);
  }

  /**
   * The legacy path's run-wide boolean-column registry, seeded from the latest baseline across
   * `sourceDir` (and sibling `v*` era directories when applicable) — a cumulative schema snapshot,
   * so it declares every table that exists before the files being converted. Empty when no
   * baseline is found.
   */
  private buildLegacyColumnRegistry(sourceDir: string): TableColumnRegistry {
    const latest = FindLatestBaselineAcrossEras(sourceDir);
    if (!latest) return new Map();
    return CollectTSQLBitColumns(fs.readFileSync(latest.FullPath, 'utf8'));
  }

  /**
   * Construct the AST transpiler together with a version-aware incremental schema cursor.
   * Before transpiling each migration `targetFile`, `advanceRegistryBefore(targetFile)` applies
   * deltas from the latest baseline and every prior migration strictly older than `targetFile`
   * (across sibling era folders up to `sourceDir`), so future DROP/CREATE/ALTER changes never
   * bleed backward into earlier migrations.
   */
  private async buildTranspiler(sourceDir: string, timeoutMs?: number): Promise<MJPostgresTranspiler> {
    const probe = new MJPostgresTranspiler({ timeoutMs });
    try {
      await probe.preflight();
    } catch (err) {
      this.error(err instanceof Error ? err.message : String(err));
    }

    const state = await CollectPriorMigrationColumnState(sourceDir, probe, (msg) => this.warn(msg));
    const nonBits = state.GetNonBitColumns();
    const numerics = state.GetNumericColumns();
    const tableCols = state.GetTableColumns();
    return new MJPostgresTranspiler({
      extraBitColumns: state.GetBitColumns(),
      ...(nonBits.length > 0 ? { extraNonBitColumns: nonBits } : {}),
      ...(numerics.length > 0 ? { extraNumericColumns: numerics } : {}),
      ...(tableCols.length > 0 ? { ExtraTableColumns: tableCols } : {}),
      timeoutMs,
    });
  }

  private async buildIncrementalTranspiler(
    sourceDir: string,
    timeoutMs?: number,
    initialTargetFile?: string,
    defaultSchema?: string,
    coreSchema?: string,
  ): Promise<{
    transpiler: MJPostgresTranspiler;
    advanceRegistryBefore: (targetFile: string) => Promise<void>;
    getRegistryErrors: () => ReadonlyArray<RegistryErrorEntry>;
  }> {
    const probe = new MJPostgresTranspiler({ timeoutMs, defaultSchema, coreSchema });
    try {
      await probe.preflight();
    } catch (err) {
      this.error(err instanceof Error ? err.message : String(err));
    }

    // L2: Index the migration timeline once per invocation instead of rescanning and re-sorting
    // the era directories on every target migration.
    const timelineIndex = CreateSchemaTimelineIndex(sourceDir);
    let timeline = timelineIndex.GetSourcesBefore(initialTargetFile);
    let loadedBaselineFile = timeline[0]?.IsBaseline ? timeline[0].File : '';
    let state = new MigrationSchemaColumnState({ DefaultSchema: defaultSchema, CoreSchema: coreSchema });
    let cursor = 0;

    const applyEntry = async (entry: OrderedMigrationSource): Promise<boolean> => {
      const content = fs.readFileSync(entry.FullPath, 'utf8');
      if (!entry.IsBaseline && !containsTableDdl(content)) {
        return false;
      }
      try {
        if (typeof probe.CollectColumnDeltas === 'function') {
          const deltas = await probe.CollectColumnDeltas(content, { DefaultSchema: defaultSchema, CoreSchema: coreSchema });
          if (deltas.length > 0) {
            state.ApplyDeltas(deltas);
            return true;
          }
          return false;
        }
        state.AddBitColumns(await probe.collectBitColumns(content, { DefaultSchema: defaultSchema, CoreSchema: coreSchema }));
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        state.RecordFailedSource(entry.File, msg);
        this.warn(`Bit-column collection failed for ${entry.File}: ${msg}`);
        return false;
      }
    };

    // Seed the eligible prior baseline (`< initialTargetFile` when provided) upfront so bake mode
    // starts with baseline columns without ever inheriting a newer baseline like `B9` for `V8` or
    // double-extracting a baseline that is itself the conversion target.
    if (
      timeline.length > 0 &&
      timeline[0].IsBaseline &&
      (!initialTargetFile || CompareMigrationFileNames(timeline[0].File, initialTargetFile) < 0)
    ) {
      cursor = 1;
      await applyEntry(timeline[0]);
    }

    const initNonBits = state.GetNonBitColumns();
    const initNumerics = state.GetNumericColumns();
    const initTableCols = state.GetTableColumns();
    const transpiler = new MJPostgresTranspiler({
      extraBitColumns: state.GetBitColumns(),
      ...(initNonBits.length > 0 ? { extraNonBitColumns: initNonBits } : {}),
      ...(initNumerics.length > 0 ? { extraNumericColumns: initNumerics } : {}),
      ...(initTableCols.length > 0 ? { ExtraTableColumns: initTableCols } : {}),
      timeoutMs,
      defaultSchema,
      coreSchema,
    });

    const advanceRegistryBefore = async (targetFile: string): Promise<void> => {
      const targetTimeline = timelineIndex.GetSourcesBefore(targetFile);
      const targetBaseline = targetTimeline[0]?.IsBaseline ? targetTimeline[0].File : '';
      let changed = false;

      if (targetBaseline !== loadedBaselineFile) {
        timeline = targetTimeline;
        loadedBaselineFile = targetBaseline;
        state = new MigrationSchemaColumnState({ DefaultSchema: defaultSchema, CoreSchema: coreSchema });
        cursor = 0;
        changed = true;
      }

      while (cursor < timeline.length) {
        const entry = timeline[cursor];
        if (CompareMigrationFileNames(entry.File, targetFile) >= 0) {
          break;
        }
        cursor++;
        if (await applyEntry(entry)) {
          changed = true;
        }
      }
      if (changed) {
        transpiler.SetExtraColumnTypes(
          state.GetBitColumns(),
          state.GetNonBitColumns(),
          state.GetNumericColumns(),
          state.GetTableColumns(),
        );
      }
    };

    return { transpiler, advanceRegistryBefore, getRegistryErrors: () => state.FailedSources };
  }

  /**
   * Build the inline-baking driver: connect to the live working PG database (the same
   * config/env `mj codegen` uses) and wire its apply / metadata-refresh / per-entity capture
   * into an IncrementalBaker.
   *
   * The codegen engine + data-provider stack is heavy and only this opt-in path needs it, so
   * the value graph is loaded with a dynamic import here (Rule 8 case 3 — bundle-size deferral;
   * codegen-lib + core are declared MJCLI deps) to keep a plain `convert --split` light. The
   * matching `import type` at the top is erased at runtime, so it does not defeat the deferral.
   */
  private async buildBaker(
    transpiler: MJPostgresTranspiler,
    schema: string,
    coreSchema: string,
  ): Promise<{
    baker: IncrementalBaker;
    refreshBitColumns: () => Promise<void>;
    hasLiveCatalogSnapshot: () => boolean;
    getLiveCatalogError: () => RegistryErrorEntry | null;
  }> {
    const { RunCodeGenBase, SQLCodeGenBase, PostgreSQLCodeGenProvider, initializeConfig, dbPlatform, configInfo } = await import('@memberjunction/codegen-lib');

    if (dbPlatform() !== 'postgresql') {
      this.error('--bake-codegen requires DB_PLATFORM=postgresql with PG_* connection env (the working DB CodeGen objects are captured from).');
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
        `--bake-codegen could not connect/load metadata from the working PG database: ${err instanceof Error ? err.message : String(err)}. ` +
          'Seed the working DB to the baseline (its __mj views + metadata must exist) before baking.',
      );
    }

    // Seed the BIT/BOOLEAN registry from the LIVE catalog (issue #3839).
    //
    // buildTranspiler() collects BIT columns from the migration set's own baseline, which declares
    // the app's tables and never MJ core's. A migration that seeds `__mj.EntityField` therefore had
    // no type information for AllowsNull / IsVirtual / IsPrimaryKey, so BIT 0/1 reached a
    // PostgreSQL BOOLEAN column and the apply failed with
    //   column "AllowsNull" is of type boolean but expression is of type integer
    // which — because the bake applies as it advances — halted the whole chain.
    //
    // The working database is authoritative and version-correct, which a checked-in column map is
    // not: the copies in the bizapps repos are generated against core 5.37 and already miss columns
    // that exist in 6.x. Failure to read the catalog degrades coercion rather than stopping the
    // run, so it warns loudly instead of aborting.
    // The catalog is read again after every applied migration (#6348): a column a migration in this
    // run adds is boolean in the working DB from then on, and a later file's view compares it.
    let liveCatalogAuthoritative = false;
    let liveCatalogError: RegistryErrorEntry | null = null;
    const refreshBitColumns = async (initial: boolean): Promise<void> => {
      const refreshed = await RefreshLiveCatalogColumnRegistry({
        QueryColumns: async (querySql: string) => {
          const { recordset } = await ds.connection.query(querySql);
          return recordset.map((r) => ({
            TableSchema: String(r.table_schema),
            TableName: String(r.table_name),
            ColumnName: String(r.column_name),
            DataType: String(r.data_type ?? ''),
          }));
        },
        ReplaceSchemaColumnTypes: transpiler.ReplaceSchemaColumnTypes.bind(transpiler),
        Schema: schema,
        CoreSchema: coreSchema,
        Initial: initial,
        Warn: (msg) => this.warn(msg),
      });
      liveCatalogAuthoritative = refreshed.HasAuthoritativeSnapshot;
      liveCatalogError = refreshed.Error;
    };
    await refreshBitColumns(true);

    const sqlGen = new SQLCodeGenBase();
    const db: BakerWorkingDB = {
      apply: async (sql: string) => {
        await ds.connection.query(sql);
      },
      refreshMetadata: async () => {
        await ds.provider.Refresh();
      },
      captureEntity: async (name: string) =>
        CaptureEntityForBake({
          name,
          lookup: (n) => ds.provider.EntityByName(n),
          refreshMetadata: async () => {
            await ds.provider.Refresh();
          },
          warn: (msg) => this.warn(msg),
          context: '--bake-codegen',
          capture: async (entity) => {
            const r = await sqlGen.generateSingleEntitySQLToSeparateFiles({
              pool: ds.connection,
              entity,
              directory: os.tmpdir(), // inert — writeFiles is false
              onlyPermissions: false,
              writeFiles: false,
              skipExecution: false,
            });
            // generateSingleEntitySQLToSeparateFiles only GENERATES — it never executes, whatever
            // skipExecution says. Apply the captured objects here so the working DB stays current:
            // a later migration in the same run selects from these views and calls these routines,
            // and without this its bake runs against a database that has none of them.
            if (r.sql?.trim()) {
              await ds.connection.query(r.sql);
            }
            return { sql: r.sql ?? '', permissionsSQL: r.permissionsSQL ?? '' };
          },
        }),
      // The CodeGen entity set for the baker's target schema — mirrors sql_codegen.ts's baseline
      // filter (`IncludeInAPI`, minus configured excludeSchemas), scoped to that schema so an Open
      // App's baseline does not capture core's or its dependencies' objects (issue #5364).
      // Per-object guards (VirtualEntity / AllowCreate|Update|DeleteAPI / spXGenerated) live inside
      // generateSingleEntitySQLToSeparateFiles, so this only gates at the entity level.
      // Provider order is name-sorted (PostProcessEntityMetadata), matching a full run.
      listBakeableEntities: async (targetSchema: string) =>
        SelectBakeableEntities(ds.provider.Entities, targetSchema, configInfo.excludeSchemas ?? []),
      // PostgreSQL's field sync for the migration's entities, between apply and capture (issue
      // #5650): a default added to an existing column reaches the metadata the baked spCreate is
      // generated from. CodeGen's support objects are ensured first, as `mj codegen` does, since
      // the sync with an entity-ID scope is one of them.
      syncFieldDefaults: async (entityNames: string[]) => {
        const ids = entityNames
          .map((n) => ds.provider.EntityByName(n)?.ID)
          .filter((id): id is string => typeof id === 'string');
        if (ids.length === 0) return [];
        const support = new PostgreSQLCodeGenProvider().getMetadataSupportObjectsSQL(coreSchema);
        if (support) await ds.connection.query(support);
        const queries = BuildFieldDefaultSyncQueries(coreSchema, ids, configInfo.excludeSchemas ?? []);
        const snapshot = async (): Promise<EntityFieldDefault[]> => {
          const { recordset } = await ds.connection.query(queries.SnapshotQuery);
          return recordset.map((r) => ({
            ID: String(r.ID),
            EntityName: String(r.EntityName),
            FieldName: String(r.FieldName),
            DefaultValue: r.DefaultValue === null || r.DefaultValue === undefined ? null : String(r.DefaultValue),
          }));
        };
        const before = await snapshot();
        await ds.connection.query(queries.SyncQuery);
        return DiffFieldDefaults(before, await snapshot());
      },
    };
    return {
      baker: new IncrementalBaker({ transpiler, db, schema, coreSchema }),
      refreshBitColumns: () => refreshBitColumns(false),
      hasLiveCatalogSnapshot: () => liveCatalogAuthoritative,
      getLiveCatalogError: () => liveCatalogError,
    };
  }

  /**
   * Print the named, non-blocking warnings (issue #5649): work the converter cannot do that a
   * person finishes by hand. They do not fail the run or stop a bake.
   */
  private printWarnings(warnings: string[]): void {
    if (warnings.length === 0) return;
    this.logToStderr(`\n  ⚠ ${warnings.length} warning(s) to finish by hand (the run is not failed):`);
    for (const w of warnings) this.logToStderr(`    ${w}`);
  }

  /** Warn when the legacy path is about to transpile CodeGen CRUD procedures. */
  private warnOnCodeGenProcedures(sourceDir: string, migrations: Array<{ SourceFile: string }>): void {
    const warning = BuildLegacyCodeGenWarning(
      migrations.map((m) => ({
        File: m.SourceFile,
        Procedures: FindCodeGenProcedures(fs.readFileSync(path.join(sourceDir, m.SourceFile), 'utf8')),
      })),
    );
    if (warning) this.warn(warning);
  }

  /** Print the split-and-regenerate run summary and the mandatory next steps. */
  private printSplitSummary(
    converted: string[],
    regenReseed: string[],
    needsHand: { file: string; routines: string[] }[],
    withUnhandled: { file: string; count: number }[],
    dryRun: boolean,
    bakeCodegen = false,
  ): void {
    this.log(`\n=== Split-and-Regenerate Summary${bakeCodegen ? ' (inline CodeGen baking)' : ''} ===`);
    this.log(`  transpiled (DDL):        ${converted.length}`);
    const regenNote = bakeCodegen ? 'CodeGen baked inline; metadata via mj sync push' : 'handled by mj codegen + mj sync push';
    this.log(`  regen/reseed only:       ${regenReseed.length}  (${regenNote})`);
    this.log(`  needs hand-authoring:    ${needsHand.length}`);
    this.log(`  with unhandled stmts:    ${withUnhandled.length}`);
    if (dryRun) this.log('  (dry run — no files written)');

    if (needsHand.length > 0) {
      this.logToStderr('\n  ⚠ Hand-written procedural SQL — written as .needs-hand files; finish and rename to .pg.sql:');
      for (const h of needsHand) this.logToStderr(`    ${h.file} — ${h.routines.slice(0, 5).join(', ')}`);
    }
    if (withUnhandled.length > 0) {
      this.logToStderr('\n  ⚠ Statements the AST transpiler could not emit (embedded as comments in the output):');
      for (const u of withUnhandled) this.logToStderr(`    ${u.file} — ${u.count} statement(s)`);
    }

    this.log('\nNext steps to complete the PG migration set (run against a fresh PG database):');
    if (bakeCodegen) {
      this.log('  1. resolve any gaps above (hand-author or LLM last-mile, then rename .needs-hand)');
      this.log('  2. mj migrate                  # apply DDL + inline-baked CodeGen objects (no codegen step)');
      this.log('  3. mj sync push                # re-seed mj-sync metadata');
      this.log('  4. schema/row-count diff vs a fresh SQL Server build to confirm parity');
    } else {
      this.log('  1. resolve any gaps above (hand-author or LLM last-mile, then rename .needs-hand)');
      this.log('  2. mj migrate                  # apply the transpiled DDL (.pg.sql)');
      this.log('  3. mj codegen                  # regenerate CodeGen SQL objects natively (DB_PLATFORM=postgresql)');
      this.log('  4. mj sync push                # re-seed mj-sync metadata');
      this.log('  5. schema/row-count diff vs a fresh SQL Server build to confirm parity');
    }
  }

  /**
   * Discovers T-SQL migrations that don't have a corresponding PG counterpart.
   *
   * A T-SQL file like `V202604060452__v5.24.x__Foo.sql` maps to
   * `V202604060452__v5.24.x__Foo.pg.sql` in the output directory; a `.pg-only.sql`
   * variant also counts as a counterpart (manual PG-specific override). Counterpart
   * presence is the only filter — baselines (B__) convert like any other file when
   * their `.pg.sql` is missing (statement-mode classification handles them).
   * `.needs-hand` artifacts are deliberately NOT counterparts: a migration stays
   * unconverted until its gaps are resolved and the file is renamed to `.pg.sql`.
   */
  private discoverUnconverted(
    sourceDir: string,
    outputDir: string,
    specificFile: string | undefined,
  ): Array<{ SourceFile: string; OutputFile: string }> {
    const allSourceFiles = fs.readdirSync(sourceDir)
      .filter((f: string) => f.endsWith('.sql') && !f.endsWith('.pg.sql') && !f.endsWith('.pg-only.sql'))
      .sort(CompareMigrationFileNames);

    if (specificFile && !allSourceFiles.includes(specificFile)) {
      this.error(`--file ${specificFile} not found in ${sourceDir}`);
    }

    // A named --file is converted as asked; otherwise migrations at or older than the highest
    // baseline (across sibling v* era folders when applicable) are already inside it and are
    // not candidates (#3345 item 1).
    const latestBaseline = specificFile ? undefined : FindLatestBaselineAcrossEras(sourceDir);
    const { kept, skipped } = specificFile
      ? { kept: allSourceFiles, skipped: [] as string[] }
      : FilterPreBaselineMigrations(allSourceFiles, latestBaseline?.Version);
    if (skipped.length > 0) {
      this.log(`Skipped ${skipped.length} migration(s) at or older than the latest baseline (already inside it).`);
    }
    const sourceFiles = kept;

    const outputFiles = new Set(
      fs.readdirSync(outputDir)
        .filter((f: string) => f.endsWith('.pg.sql') || f.endsWith('.pg-only.sql'))
    );

    const unconverted: Array<{ SourceFile: string; OutputFile: string }> = [];

    for (const sourceFile of sourceFiles) {
      // If a specific file was requested, only convert that one
      if (specificFile && sourceFile !== specificFile) {
        continue;
      }

      // Generate expected PG filename: replace .sql with .pg.sql
      const pgFileName = sourceFile.replace(/\.sql$/, '.pg.sql');

      // Check if PG version already exists
      if (!outputFiles.has(pgFileName)) {
        // Also check if a .pg-only.sql variant exists (manual PG-specific override)
        const pgOnlyFileName = sourceFile.replace(/\.sql$/, '.pg-only.sql');
        if (!outputFiles.has(pgOnlyFileName)) {
          unconverted.push({
            SourceFile: sourceFile,
            OutputFile: pgFileName,
          });
        }
      }
    }

    return unconverted;
  }

  private mergeStats(target: ConversionStats, source: ConversionStats): void {
    target.TotalBatches += source.TotalBatches;
    target.Converted += source.Converted;
    target.Skipped += source.Skipped;
    target.Errors += source.Errors;
    target.TablesCreated += source.TablesCreated;
    target.ViewsCreated += source.ViewsCreated;
    target.ProceduresConverted += source.ProceduresConverted;
    target.FunctionsConverted += source.FunctionsConverted;
    target.TriggersConverted += source.TriggersConverted;
    target.IndexesCreated += source.IndexesCreated;
    target.InsertsConverted += source.InsertsConverted;
    target.GrantsConverted += source.GrantsConverted;
    target.FKConstraints += source.FKConstraints;
    target.CheckConstraints += source.CheckConstraints;
    target.CommentsConverted += source.CommentsConverted;
    target.Gaps += source.Gaps;
    target.ErrorBatches.push(...source.ErrorBatches);
    target.SkippedBatches.push(...source.SkippedBatches);
    target.GapBatches.push(...source.GapBatches);
    target.Warnings.push(...source.Warnings);
  }
}
