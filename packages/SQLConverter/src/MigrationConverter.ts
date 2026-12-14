/**
 * MigrationConverter — the split-and-regenerate conversion of a single SQL Server
 * migration into its PostgreSQL `.pg.sql` counterpart.
 *
 * See `plans/pg-migration-architecture/SPLIT_AND_REGENERATE_PROPOSAL.md`.
 *
 * It does NOT try to translate everything. Content is routed by which generator
 * produced it:
 *   - Category A (CodeGen objects)      → DROPPED; regenerated natively by `mj codegen` on PG.
 *   - Category M (mj-sync metadata)     → an mj-sync log file is converted inline through the
 *     legacy rule pipeline's EXEC-block conversion (one `DO` block per save), so a migrate-only
 *     install (an Open App) gets its seed rows (#5543). Metadata DML inside a schema migration
 *     is still dropped as before.
 *   - Category B (regular hand DDL/DML) → transpiled via the AST dialect (sqlglot `mj_postgres.py`).
 *   - Category C (hand-written procedural SQL) → schema DDL still transpiled; the
 *     procedural routines are surfaced as NEEDS-HAND-AUTHORING gaps.
 *
 * The contract of this module is **nothing is dropped silently**: every statement
 * either (a) lands in the transpiled output, (b) is dropped because a generator
 * reproduces it natively on PG (counted + named in `notes`/`droppedObjects`), or
 * (c) is surfaced as a gap (`unhandled` / `handProcedural`, embedded as comments in
 * the output). Gap consumers — a human build engineer or an LLM last-mile pass —
 * work from those artifacts.
 *
 * Classification (TypeScript, this file + MigrationSplitter/MigrationStatementSplitter)
 * is deliberately separated from transpilation (the Python AST dialect), bridged by
 * the `TSQLToPGTranspiler` interface so classification stays unit-testable without
 * a Python runtime.
 */
import { SplitMigration, type MigrationSplitResult, type MigrationRegionKind } from './MigrationSplitter.js';
import { SplitByStatement, type StatementBatch, type StatementKind } from './MigrationStatementSplitter.js';
import { CastBooleanInsertValues, ConvertBooleanLiteralComparisons, MakeDropDefaultConstraintIdempotent, StripComments } from './rules/ExpressionHelpers.js';
import { SeedCoreMetadataBooleanColumns } from './rules/CoreMetadataBooleanColumns.js';
import { BuildPgExtensionStatements } from './rules/DialectHeaderBuilder.js';
import { SP_REFRESHVIEW_CALL, DescribeRefreshView } from './rules/StatementClassifier.js';
import { GetPGCatalogViewDefinition } from './rules/CatalogViewRule.js';
import { ConvertFile } from './rules/BatchConverter.js';
import { GetTSQLToPostgresRules } from './rules/TSQLToPostgresRules.js';
import { FoldSchemaRegistrationLiterals } from './rules/InsertRule.js';

export type ConversionStatus =
  /** Category-B content was transpiled into `pgSQL`. */
  | 'converted'
  /** File is purely regenerated/re-seeded — no DDL to translate; `pgSQL` is a marker only. */
  | 'reseed-or-regen-only'
  /** File contains hand-written procedural SQL — transpiled DDL is emitted, but a human must author the routines. */
  | 'needs-hand-authoring';

/** One statement the AST transpiler refused to emit — a reported gap. */
export interface UnhandledStatement {
  /** What the dialect saw (e.g. 'Command', 'Declare', 'sys-guard'). */
  kind: string;
  /** The offending T-SQL (possibly truncated by the dialect). */
  snippet: string;
}

/** Result of transpiling kept T-SQL to PostgreSQL. */
export interface MJTranspileResult {
  /** The emitted PostgreSQL statements, in order. */
  sql: string[];
  /** Per-statement T-SQL the transpiler refused to emit — the gap report. */
  unhandled: UnhandledStatement[];
  /**
   * Statements the dialect INTENTIONALLY discarded (batch-control noise, an actionless ALTER,
   * a swallowed routine `END`, …) — accounted, not vanished (issue #3252 1d). Optional so a test
   * stub can omit it; when absent it is treated as empty.
   */
  dropped?: UnhandledStatement[];
}

/**
 * The transpiler seam between classification (TS) and AST transpilation (Python
 * sqlglot dialect). Production implementation: `MJPostgresTranspiler` in
 * `@memberjunction/sqlglot-ts`. Tests inject a stub.
 */
export interface TSQLToPGTranspiler {
  transpile(tsql: string): Promise<MJTranspileResult>;
}

/**
 * The kept (T-SQL, NOT yet transpiled) content of a migration after classification —
 * codegen objects and mj-sync metadata dropped, hand-procedural flagged. This is the
 * single source of truth for what survives the split; `convertMigration` consumes it.
 */
export interface KeptTSQL {
  fileName: string;
  status: ConversionStatus;
  /** The kept SQL-Server SQL to transpile. '' when nothing to keep. */
  tsql: string;
  /** Hand-written routines that need a human PG version (names/evidence). */
  handProcedural: string[];
  /** Names of objects dropped for native regeneration (audit trail; statement mode). */
  droppedObjects: string[];
  /** Human-readable notes describing what was dropped/kept and why. */
  notes: string[];
  /** The underlying banner split (boundary, regions, routing) for transparency. */
  split: MigrationSplitResult;
  /** Lines of Category-A CodeGen output dropped (regenerated natively instead). */
  droppedCodeGenLines: number;
  /**
   * Content classification itself dropped that nothing reproduces on PostgreSQL, reported as gaps
   * (`METADATA-DML-DROPPED`). ConvertMigration adds these to `unhandled`, so a bake halts with a
   * named reason instead of writing a file that silently lacks them.
   */
  classificationGaps: UnhandledStatement[];
}

/**
 * A coarse source→output statement-count reconciliation for one migration (issue #3252
 * Phase 3, fix direction #2). Deliberately NOT an exact per-statement byte-balance — the
 * dialect emits multi-statement `DO $$…$$` expansions and GO-batching changes chunk counts,
 * so an exact balance is fragile and false-positive-prone (matches the design of the external
 * `check-pg-migration-content.mjs` detector, which also counts coarsely). The load-bearing
 * signal is `suspiciousEmptyOutput`: substantive T-SQL went to the dialect but nothing came
 * back — the RC1/RC2 silent-drop signature — which the caller surfaces as a gap.
 */
export interface ConversionReconciliation {
  /** Content (non-noise) source statements in the whole file, GO-batch granularity. */
  sourceStatements: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Content statements in the emitted PG body (coarse chunk count; 0 for a marker). */
  emittedStatements: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Statements surfaced as gaps for a human: `unhandled.length + handProcedural.length`. */
  gaps: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** The dialect's own per-call self-check reported an ACCOUNTING-LEAK (a missed drop site). */
  accountingLeak: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /**
   * The classifier fed SUBSTANTIVE T-SQL to the dialect, yet the dialect emitted nothing AND
   * reported no gap — content vanished without a trace. Belt-and-suspenders beyond the dialect's
   * own EMPTY-EMISSION guard; when true the caller appends a `RECONCILIATION-EMPTY-OUTPUT` gap.
   */
  suspiciousEmptyOutput: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface MigrationConversionResult {
  fileName: string;
  status: ConversionStatus;
  /** The `.pg.sql` body to write. For `reseed-or-regen-only` this is a marker comment. */
  pgSQL: string;
  /** The underlying split (boundary, regions, routing) for transparency/reporting. */
  split: MigrationSplitResult;
  /** Lines of Category-A CodeGen output dropped (regenerated natively instead). */
  droppedCodeGenLines: number;
  /** Per-statement T-SQL the AST dialect refused to emit — also embedded as gap comments in `pgSQL`. */
  unhandled: UnhandledStatement[];
  /** Hand-written routines needing a human PG version — also embedded as gap comments. */
  handProcedural: string[];
  /** Names of objects dropped as codegen-regenerated (audit trail). */
  droppedObjects: string[];
  /** Human-readable notes describing what happened to each category. */
  notes: string[];
  /** Coarse source→output statement-count reconciliation (issue #3252 Phase 3). */
  reconciliation: ConversionReconciliation;
  /**
   * Named, non-blocking warnings: work the converter cannot do that a person must finish by hand,
   * which does not stop the file converting or baking. Today: one per `sp_refreshview` (see
   * {@link RefreshViewWarnings}).
   */
  warnings: string[];
}

export interface ConvertMigrationOptions {
  /** Target schema substituted for `${flyway:defaultSchema}` in the output (default '__mj'). */
  schema?: string;
  /**
   * MJ core schema substituted for `${mjSchema}` in the output (default '__mj').
   *
   * Distinct from `schema`: an Open App migration says `${flyway:defaultSchema}` for its OWN
   * schema and `${mjSchema}` for core, and the two differ for every app (e.g.
   * `__mj_bizappscommon` vs `__mj`). Both must be resolved, because committed `.pg.sql` files
   * carry literal schemas — Flyway placeholder substitution is not relied on for PostgreSQL —
   * and because `--bake-codegen` executes the converted body against the working database as it
   * goes, where an unresolved macro is a hard error (`relation "${mjSchema}.Entity" does not
   * exist`) that halts the whole bake chain.
   */
  coreSchema?: string;
  /** Emit the standard `.pg.sql` provenance header (default true). */
  includeHeader?: boolean;
  /**
   * The AST transpiler. Required whenever the migration has kept T-SQL to translate;
   * pure regen/reseed files convert without it.
   */
  transpiler?: TSQLToPGTranspiler;
}

/**
 * One warning per `EXEC sp_refreshview` in a migration, hand region or CodeGen block alike
 * (issue #5649, decision pg.5; see {@link DescribeRefreshView}). The split path drops the CodeGen
 * block before transpiling and the dialect only accounts the call, so the source is scanned here.
 */
export function RefreshViewWarnings(sql: string, fileName: string): string[] {
  return [...StripComments(sql).matchAll(SP_REFRESHVIEW_CALL)].map((m) => `${fileName}: ${DescribeRefreshView(m[1])}`);
}

/** Statement kinds that survive statement-mode classification and flow to the transpiler. */
const STATEMENT_MODE_KEEP: ReadonlySet<StatementKind> = new Set<StatementKind>([
  'schema-ddl',
  'comment',
  'role-setup',
  // Unclassifiable batches are NEVER silently dropped — the AST transpiler either
  // emits them or reports them in `unhandled`.
  'unknown',
  // Hand routines stay in the stream too: the dialect transpiles any plain DDL around
  // them and routes the routine bodies to `unhandled`, while we flag the file.
  'hand-procedural',
]);

/**
 * Batch-evidence prefixes that mark a GENUINE squashed snapshot (baseline / old-style file):
 * a generated VIEW or CRUD PROCEDURE/FUNCTION. `MigrationStatementSplitter` sets a codegen-object
 * batch's `evidence` to `"<KEYWORD> <name>"` (e.g. `"VIEW vwFoo"`, `"PROCEDURE spCreateFoo"`),
 * so this keys off the keyword. Triggers and auto-FK indexes are deliberately EXCLUDED — they are
 * not sufficient evidence of a snapshot (issue #3252 RC2).
 */
const SNAPSHOT_CODEGEN_OBJECT = /^(?:VIEW|PROCEDURE|PROC|FUNCTION)\b/i;

/** Classify a migration and return the kept T-SQL to transpile — the single classification entry point. */
export function ExtractKeptTSQL(sql: string, fileName: string): KeptTSQL {
  const split = SplitMigration(sql, fileName);
  const droppedCodeGenLines = split.codeGenBlock ? split.codeGenBlock.split('\n').length : 0;
  const handWrittenViews = ViewsAreHandWritten(split, sql);

  // Baselines and old-style migrations have NO banner but DO contain generated
  // objects (squashed snapshots). Banner-based splitting can't separate them — use
  // statement-level classification instead.
  //
  // A genuine snapshot always carries generated VIEWS and CRUD PROCEDURES/FUNCTIONS. We gate
  // the statement-mode flip on the presence of such an object — matched on the batch EVIDENCE
  // string (a `kind` of 'codegen-object' alone can't discriminate: it also covers triggers and
  // auto-FK indexes). This stops a LONE codegen-named trigger/index in an otherwise
  // hand-authored file from flipping the whole file into statement-mode, where its other
  // batches would be dropped (issue #3252 RC2 defense-in-depth). Such a file stays banner-mode,
  // where a stray hand routine is flagged needs-hand-authoring instead of silently dropped.
  const stmts = SplitByStatement(sql, { HandWrittenViews: handWrittenViews });
  const isUnbanneredSnapshot =
    split.boundaryMethod === 'no-codegen-block' &&
    stmts.some((s) => s.kind === 'codegen-object' && SNAPSHOT_CODEGEN_OBJECT.test(s.evidence));
  if (isUnbanneredSnapshot) {
    return classifyStatementMode(split, stmts, droppedCodeGenLines);
  }

  return classifyBannerMode(split, droppedCodeGenLines, handWrittenViews);
}

/**
 * Whether the views in a migration are the author's own rather than CodeGen output: true for a
 * non-baseline file with no CodeGen banner and no CodeGen-named routine. CodeGen writes its
 * banner, so an unbannered `vw…` view there is hand-written (issue #5551, a layered wrapper
 * view; also MJ's own hand-maintained views such as `vwEntityFieldsWithCheckConstraints`).
 * Baselines (`B…`) are squashed snapshots whose generated views carry no banner, and an older
 * file that pasted CodeGen's CRUD routines without the banner (spCreate…/trgUpdate…) holds its
 * generated view too, so both keep the name-based rule.
 */
export function ViewsAreHandWritten(split: MigrationSplitResult, sql: string): boolean {
  if (/^B\d/.test(split.fileName) || split.boundaryMethod !== 'no-codegen-block') return false;
  return !SplitByStatement(sql).some(
    (s) => s.kind === 'codegen-object' && /^(?:PROCEDURE|PROC|FUNCTION|TRIGGER)\b/i.test(s.evidence),
  );
}

/** @deprecated Use {@link ExtractKeptTSQL}. */
export function extractKeptTSQL(sql: string, fileName: string): KeptTSQL {
  return ExtractKeptTSQL(sql, fileName);
}

/** Banner-split path: feature migrations with (or without) a CodeGen block. */
function classifyBannerMode(
  split: MigrationSplitResult,
  droppedCodeGenLines: number,
  handWrittenViews: boolean,
): KeptTSQL {
  const has = (k: MigrationRegionKind) => split.handAuthoredRegions.some((r) => r.kind === k);
  const handProcedural =
    split.routing === 'needs-hand-authoring'
      ? split.handAuthoredRegions
          .filter((r) => r.kind === 'hand-procedural')
          .map((r) => `${r.evidence}@${r.line}`)
      : [];

  // Transpile when there is real schema DDL, data DML that isn't an mj-sync seed, or
  // hand-procedural content (whose surrounding DDL must still be emitted — the dialect
  // routes the routine bodies themselves to `unhandled`).
  // A hand-written view or standalone DCL grant/revoke migration counts as translatable:
  // without a CodeGen banner or generated routines, nothing regenerates hand-authored views
  // (issue #5551) or explicit REVOKE/GRANT hardening scripts.
  const handStripped = StripComments(split.handAuthored);
  const handView = handWrittenViews && /\bCREATE\s+(?:OR\s+ALTER\s+)?VIEW\b/i.test(handStripped);
  const handDcl = handWrittenViews && /^\s*(?:GRANT|REVOKE|DENY)\b/im.test(handStripped);
  const translatable =
    handProcedural.length > 0 || has('schema-ddl') || handView || handDcl || (has('data-dml') && !has('metadata-sync'));

  // Recover entity-REGISTRATION INSERTs from the dropped CodeGen block. On SQL Server,
  // CodeGen's schema-introspection sprocs (spUpdateExistingEntitiesFromSchema, …) recreate
  // these rows from the live schema, so dropping them is safe. PostgreSQL has no such
  // sprocs (they're T-SQL-only), so a new entity's registration rows have NO other source:
  // dropping them leaves the entity absent from metadata and `mj codegen` then emits no
  // view/sproc for it. The AST transpiler already KEEPS these INSERTs (its _METADATA_TABLES
  // matcher is disabled for exactly this reason) — but a file whose CodeGen output sits
  // below an explicit `-- CODE GEN RUN` banner (e.g. KnowledgeHub) never gets them to the
  // transpiler, because the splitter routes the whole post-banner block to codeGenBlock.
  // Files with no banner (e.g. Magic_Link) keep these registration INSERTs inline already;
  // this recovery makes the bannered case match — and applies to needs-hand files too
  // (e.g. IsComputed_To_EntityField, whose registration rows sit below the banner).
  const recovered = split.codeGenBlock ? recoverEntityRegistrationInserts(split.codeGenBlock) : '';
  const baseTsql = translatable ? split.handAuthored : '';
  const tsql = recovered ? (baseTsql ? `${baseTsql}\nGO\n${recovered}` : recovered) : baseTsql;

  const notes = regenReseedNotes(split, droppedCodeGenLines);
  if (recovered) {
    notes.push('Recovered entity-registration INSERTs from the dropped CodeGen block (no PG-side introspection recreates them).');
  }

  return {
    fileName: split.fileName,
    status: handProcedural.length > 0 ? 'needs-hand-authoring' : tsql ? 'converted' : 'reseed-or-regen-only',
    tsql,
    handProcedural,
    droppedObjects: [],
    notes,
    split,
    droppedCodeGenLines,
    classificationGaps: [],
  };
}

/** Statement-mode path: unbannered snapshots (baselines) classified per GO batch. */
function classifyStatementMode(
  split: MigrationSplitResult,
  stmts: StatementBatch[],
  droppedCodeGenLines: number,
): KeptTSQL {
  // BASELINES keep their metadata DML: a baseline is the system's point-in-time
  // metadata source of truth — codegen can't even boot on a fresh PG database without
  // Entity/EntityField rows, and `mj sync push` only owns the curated subset. Dropping
  // the seed here is what forced fresh installs to depend on an external fixture DB.
  // Non-baseline unbannered files keep the drop: their seeds ARE reproduced by sync push.
  const isBaseline = /^B\d/.test(split.fileName);
  const kept = stmts.filter(
    (s) => STATEMENT_MODE_KEEP.has(s.kind) || (isBaseline && s.kind === 'metadata-dml'),
  );
  const hand = stmts.filter((s) => s.kind === 'hand-procedural');
  const unknown = stmts.filter((s) => s.kind === 'unknown');
  const droppedRegen = stmts.filter((s) => s.kind === 'codegen-object' || s.kind === 'grant');
  const droppedMeta = isBaseline ? [] : stmts.filter((s) => s.kind === 'metadata-dml');
  // "Re-seeded by `mj sync push`" holds for MJ's own metadata logs, not for an Open App's
  // migrations, which are installed from migrations alone (issues #5551, #5543). Outside an
  // mj-sync log each dropped metadata batch is a named gap.
  const isSyncLog =
    /Metadata_Sync/i.test(split.fileName) || split.handAuthoredRegions.some((r) => r.kind === 'metadata-sync');
  const classificationGaps: UnhandledStatement[] = isSyncLog
    ? []
    : droppedMeta.map((s) => ({ kind: 'METADATA-DML-DROPPED', snippet: s.sql.slice(0, 300) }));

  const notes = [
    `Statement-mode (unbannered snapshot): kept ${kept.length} batches ` +
      `(schema DDL/comments/roles${isBaseline ? '/metadata seed' : ''}, ${unknown.length} unclassified → transpiler decides), ` +
      `dropped ${droppedRegen.length} CodeGen objects/grants (regenerated by \`mj codegen\`)` +
      (isBaseline ? '.' : ` and ${droppedMeta.length} metadata DML batches (re-seeded by \`mj sync push\`).`),
  ];
  if (hand.length > 0) {
    notes.push(
      `⚠ ${hand.length} hand-written routine(s) need a human PG version: ` +
        hand.map((h) => h.evidence).slice(0, 20).join(', '),
    );
  }

  return {
    fileName: split.fileName,
    status: hand.length > 0 ? 'needs-hand-authoring' : 'converted',
    tsql: kept.map((s) => s.sql).join('\nGO\n'),
    handProcedural: hand.map((h) => h.evidence),
    droppedObjects: droppedRegen.map((s) => s.evidence),
    notes,
    split,
    droppedCodeGenLines: droppedRegen.concat(droppedMeta).reduce((n, s) => n + s.sql.split('\n').length, 0),
    classificationGaps,
  };
}

/**
 * Convert one SQL Server migration to its PG form via split-and-regenerate.
 * No file I/O — the caller decides whether/where to write `pgSQL`.
 *
 * Classification comes from `extractKeptTSQL` (the single source of truth);
 * transpilation goes through `options.transpiler` (the AST dialect). Throws when
 * kept T-SQL exists but no transpiler was provided — content is never dropped
 * because a backend was missing.
 */
export async function ConvertMigration(
  sql: string,
  fileName: string,
  options: ConvertMigrationOptions = {},
): Promise<MigrationConversionResult> {
  const kept = ExtractKeptTSQL(sql, fileName);
  const warnings = RefreshViewWarnings(sql, fileName);
  if (IsMetadataSyncLog(kept)) {
    return convertSyncLogInline(sql, kept, warnings, options);
  }
  const stmts = SplitByStatement(sql, { HandWrittenViews: ViewsAreHandWritten(kept.split, sql) });
  const sourceStatements = stmts.filter((s) => s.kind !== 'noise').length;

  if (!kept.tsql.trim()) {
    // Marker path: the classifier found nothing translatable. The emptiness is USUALLY explained
    // by CodeGen-block / metadata-sync / baseline routing (which the classifier owns) — but the
    // marker must not be accepted BLINDLY, or a hand-authored statement dropped to a "clean"
    // marker is exactly the RC1 silent-drop class (issue #3252). Reconcile before trusting it:
    // a `schema-ddl` batch, or a `hand-procedural` routine beyond those already reported, that
    // vanished into an empty marker is content NEITHER `mj codegen` NOR `mj sync push` reproduces.
    // Objects named to a CodeGen convention (vw*/spCreate*/fn*…) are deliberately EXCLUDED — they
    // classify as `codegen-object` and ARE regenerated; a hand-authored object that collides with
    // those names is governed by MigrationStatementSplitter's HAND_WRITTEN_OBJECT_ALLOWLIST, not
    // this net (surfacing every convention-named drop would false-flag every baseline snapshot).
    const unreportedHand = Math.max(
      0,
      stmts.filter((s) => s.kind === 'hand-procedural').length - kept.handProcedural.length,
    );
    const droppedSchemaDdl = stmts.filter((s) => s.kind === 'schema-ddl').length;
    const suspiciousEmptyOutput = unreportedHand + droppedSchemaDdl > 0;

    const unhandled: UnhandledStatement[] = [...kept.classificationGaps];
    const notes = [...kept.notes];
    for (const w of warnings) notes.push(`WARNING: ${w}`);
    if (suspiciousEmptyOutput) {
      unhandled.push({
        kind: 'RECONCILIATION-EMPTY-OUTPUT',
        snippet:
          `${unreportedHand + droppedSchemaDdl} hand-authored statement(s) were routed to an empty marker ` +
          'with no PG output and no reported gap — CodeGen/sync push will not reproduce them; hand-author the PG form.',
      });
      notes.push(
        'Reconciliation: hand-authored DDL was dropped to an empty marker with no output or gap — surfaced as a conversion gap.',
      );
    }

    const baseMarker = suspiciousEmptyOutput
      ? emptyDropGapMarker(kept, stmts)
      : unhandled.length > 0
        ? `${regenOnlyMarker(kept)}\n${gapCommentBlock(unhandled)}`
        : regenOnlyMarker(kept);
    const warnBlock = warningComments(warnings);
    const markerPgSQL = warnBlock ? `${baseMarker}${warnBlock}\n` : baseMarker;

    return {
      fileName: kept.fileName,
      // A silent-drop marker must NOT masquerade as a clean reseed/regen file: promote it to
      // needs-hand-authoring so the CLI writes `.needs-hand` (never a discoverable `.pg.sql` that
      // Skyway could apply) and the bake batch halts on it.
      status: suspiciousEmptyOutput || unhandled.length > 0 ? 'needs-hand-authoring' : kept.status,
      pgSQL: markerPgSQL,
      split: kept.split,
      droppedCodeGenLines: kept.droppedCodeGenLines,
      unhandled,
      handProcedural: kept.handProcedural,
      droppedObjects: kept.droppedObjects,
      notes,
      reconciliation: {
        sourceStatements,
        emittedStatements: 0,
        gaps: kept.handProcedural.length + unhandled.length,
        accountingLeak: false,
        suspiciousEmptyOutput,
      },
      warnings,
    };
  }

  if (!options.transpiler) {
    throw new Error(
      `convertMigration: ${fileName} has kept T-SQL to translate but no transpiler was provided. ` +
        'Pass options.transpiler (e.g. MJPostgresTranspiler from @memberjunction/sqlglot-ts).',
    );
  }

  const schema = options.schema ?? '__mj';
  const coreSchema = options.coreSchema ?? '__mj';
  // MJ's catalog wrapper views read `sys.*`; the AST dialect cannot translate them, so they take the
  // legacy CatalogViewRule's hand-written PG text, and any other view over `sys.*` is a gap (#6538).
  const catalog = ExtractCatalogViews(kept.tsql, coreSchema);
  const astResult = catalog.tsql.trim()
    ? await options.transpiler.transpile(catalog.tsql)
    : { sql: [], unhandled: [], dropped: [] };
  const transpiled: MJTranspileResult = {
    ...astResult,
    sql: [...astResult.sql, ...catalog.pgViews],
    unhandled: [...catalog.unhandled, ...astResult.unhandled],
  };

  const emittedStatements = transpiled.sql.filter((s) => s.trim().length > 0).length;
  const accountingLeak = transpiled.unhandled.some((u) => u.kind === 'ACCOUNTING-LEAK');
  // The RC1/RC2 signature: substantive T-SQL went in, nothing came out, nothing was reported,
  // AND nothing was intentionally dropped — the content VANISHED. An all-dropped file (e.g. a
  // lone actionless ALTER PG discards) legitimately emits nothing and must NOT be flagged, so
  // the guard also requires zero drops. The dialect's EMPTY-EMISSION guard should make a true
  // vanish impossible; this is the second net that surfaces a gap so the run fails loudly.
  const suspiciousEmptyOutput =
    emittedStatements === 0 && transpiled.unhandled.length === 0 && (transpiled.dropped?.length ?? 0) === 0;

  const unhandled: UnhandledStatement[] = [...kept.classificationGaps, ...transpiled.unhandled];
  const notes = [...kept.notes];
  for (const w of warnings) notes.push(`WARNING: ${w}`);
  if (suspiciousEmptyOutput) {
    unhandled.push({
      kind: 'RECONCILIATION-EMPTY-OUTPUT',
      snippet: `${sourceStatements} source statement(s) classified as translatable produced NO PG output and NO reported gap — content vanished; hand-author the PG form.`,
    });
    notes.push('Reconciliation: kept T-SQL produced empty output with no reported gap — surfaced as a conversion gap.');
  }

  // Detect ALTER TABLE <T> ... SET NOT NULL depending on an unhandled UPDATE backfill on the
  // same table (issue #6538 item 2). Also honors DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE
  // emitted directly by the AST dialect.
  const dependentNotNullGaps = detectDependentNotNullAfterUnhandledUpdate(unhandled, transpiled.sql);
  if (dependentNotNullGaps.length > 0) {
    unhandled.push(...dependentNotNullGaps);
  }
  const hasDependentNotNull = unhandled.some(
    (u) => u.kind === 'DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE',
  );
  if (hasDependentNotNull) {
    notes.push(
      'Reconciliation: ALTER TABLE ... SET NOT NULL depends on an unhandled UPDATE backfill on the same table — ' +
        'written as .needs-hand rather than a .pg.sql that would fail on NOT NULL violation.',
    );
  }

  /**
   * HOLLOW: every translatable statement became a gap, so the emitted body is a header and a gap
   * banner over nothing (issue #3840).
   *
   * This is the third distinct way `emittedStatements === 0` arises, and the only one that was
   * unguarded:
   *   • nothing reported, nothing dropped → content VANISHED  (suspiciousEmptyOutput, above)
   *   • the dialect intentionally DROPPED it → legitimately empty, must stay `converted`
   *   • everything became a GAP           → hollow, handled here
   *
   * Keyed on `transpiled.unhandled`, NOT on the local `unhandled`, which the vanish guard above
   * has already appended its synthetic RECONCILIATION-EMPTY-OUTPUT row to. Reading the local one
   * would fold the vanish case in here and label it with a note that misdescribes it — nothing
   * "became a gap"; the reconciliation layer manufactured one. Vanish is promoted on its own
   * terms below, the same way the empty-marker path does it.
   *
   * Left as `converted`, the CLI writes it as a discoverable `.pg.sql`. That artifact is the worst
   * shape this pipeline can produce: it satisfies filename parity, contains no T-SQL to trip a
   * contamination scan, applies to a PostgreSQL host without error, and does nothing — so the
   * migration is recorded as applied while the schema change never happens. Observed on
   * bizapps-common's `Layered_Base_Views_People_Organizations`, whose whole body sat inside two
   * `IF NOT OBJECT_ID(...)` blocks.
   *
   * Promoting the status routes it to `.needs-hand` exactly as the empty-marker path above already
   * does, and for the same stated reason: never a discoverable `.pg.sql` that Skyway could apply.
   * The transpiled artifact is still written (under the `.needs-hand` name) so the gap comments and
   * any partial DDL survive for whoever finishes the port.
   */
  const fullyGapped = emittedStatements === 0 && transpiled.unhandled.length > 0;
  if (fullyGapped) {
    notes.push(
      'Reconciliation: every translatable statement became a conversion gap, leaving no executable SQL — ' +
        'written as .needs-hand rather than a .pg.sql that would apply cleanly and do nothing.',
    );
  }

  const pgSQL = assemblePgSQL(
    kept,
    { ...transpiled, unhandled },
    schema,
    options.includeHeader ?? true,
    coreSchema,
    warnings,
  );

  return {
    fileName: kept.fileName,
    // A hollow body must not masquerade as a clean conversion — see `fullyGapped` above. Vanished
    // content and dependent SET NOT NULL after an unhandled UPDATE backfill are promoted for the
    // same reason so they are written as `.needs-hand` rather than a broken/incomplete `.pg.sql`.
    status: fullyGapped || suspiciousEmptyOutput || hasDependentNotNull ? 'needs-hand-authoring' : kept.status,
    pgSQL,
    split: kept.split,
    droppedCodeGenLines: kept.droppedCodeGenLines,
    unhandled,
    handProcedural: kept.handProcedural,
    droppedObjects: kept.droppedObjects,
    notes,
    reconciliation: {
      sourceStatements,
      emittedStatements,
      gaps: unhandled.length + kept.handProcedural.length,
      accountingLeak,
      suspiciousEmptyOutput,
    },
    warnings,
  };
}

/**
 * Whether a migration is an mj-sync log: named `…Metadata_Sync…`, or with nothing but mj-sync
 * metadata regions and nothing for the AST transpiler. Such a file is converted inline
 * ({@link convertSyncLogInline}) instead of becoming a "re-seeded by `mj sync push`" marker.
 */
export function IsMetadataSyncLog(kept: KeptTSQL): boolean {
  if (/Metadata_Sync/i.test(kept.fileName)) return true;
  const regions = kept.split.handAuthoredRegions;
  return !kept.tsql.trim() && regions.length > 0 && regions.every((r) => r.kind === 'metadata-sync');
}

/**
 * Convert an mj-sync log on the split path through the legacy rule pipeline, which turns each
 * save's `DECLARE … EXEC [schema].spX …` block into a `DO $mj$` block (#5543 item 1).
 *
 * The split path used to write a marker saying the metadata is re-seeded by `mj sync push`. That
 * holds for MJ core's release, but the Open App installer runs migrations only, so a PostgreSQL
 * install of an app had none of its seed rows or entity settings. There is no CodeGen in a sync
 * log, so there is nothing to bake. The legacy pipeline's own checks still apply: a save with no
 * converted block is a `-- MISSING SAVES` gap, and every gap marker is reported here as unhandled.
 */
/** What the legacy pipeline writes for an EXEC it skips as SQL Server-only. */
const SKIPPED_EXEC_NOTE = '-- SKIPPED EXEC (not supported in PG)';
/** The legacy pipeline's catch-all output section. */
const OTHER_SECTION_HEADER = '-- ===================== Other =====================';

/** True when the legacy output's catch-all section holds anything but comments (the session footer). */
function hasCodeInOtherSection(output: string): boolean {
  const start = output.indexOf(OTHER_SECTION_HEADER);
  if (start < 0) return false;
  const rest = output.slice(start + OTHER_SECTION_HEADER.length);
  const next = rest.search(/^-- =====================/m);
  const section = next < 0 ? rest : rest.slice(0, next);
  return section.split('\n').some((line) => line.trim() !== '' && !line.trim().startsWith('--'));
}

function convertSyncLogInline(
  sql: string,
  kept: KeptTSQL,
  warnings: string[],
  options: ConvertMigrationOptions,
): MigrationConversionResult {
  const schema = options.schema ?? '__mj';
  const coreSchema = options.coreSchema ?? '__mj';
  const result = ConvertFile({
    Source: sql,
    SourceIsFile: false,
    Rules: GetTSQLToPostgresRules(),
    Schema: schema,
    IncludeHeader: false,
    EnablePostProcess: true,
  });
  const unhandled: UnhandledStatement[] = [
    ...result.Stats.GapBatches.map((g) => ({ kind: 'SYNC-LOG-GAP', snippet: g })),
    ...result.Stats.ErrorBatches.map((e) => ({ kind: 'SYNC-LOG-ERROR', snippet: e })),
  ];
  // A sync log holds save blocks and nothing else. A batch the legacy pipeline skipped as
  // SQL Server-only, or routed to its catch-all section, is a save it did not convert.
  if (result.OutputSQL.includes(SKIPPED_EXEC_NOTE)) {
    unhandled.push({ kind: 'SYNC-LOG-EXEC-SKIPPED', snippet: 'an EXEC in the mj-sync log was skipped as SQL Server-only' });
  }
  if (hasCodeInOtherSection(result.OutputSQL)) {
    unhandled.push({ kind: 'SYNC-LOG-UNCLASSIFIED', snippet: 'part of the mj-sync log is not a save block and was passed through unconverted' });
  }
  const body = result.OutputSQL.trim()
    // Same substitution as the transpiled path (assemblePgSQL): `${mjSchema}` is MJ core, and
    // `--bake-codegen` executes this body against the working database (#3838).
    .replaceAll('${mjSchema}', () => coreSchema);
  const parts: string[] = [];
  if (options.includeHeader ?? true) parts.push(pgHeader(kept.fileName, body));
  const warnBlock = warningComments(warnings);
  if (warnBlock) parts.push(warnBlock);
  const gaps = gapComments([], unhandled);
  if (gaps) parts.push(gaps);
  parts.push(`-- mj-sync log converted inline (one DO block per save).\n${body}`);
  const emittedStatements = (body.match(/^DO \$mj\$/gm) ?? []).length;
  return {
    fileName: kept.fileName,
    status: unhandled.length > 0 ? 'needs-hand-authoring' : 'converted',
    pgSQL: parts.join('\n\n') + '\n',
    split: kept.split,
    droppedCodeGenLines: 0,
    unhandled,
    handProcedural: [],
    droppedObjects: [],
    notes: [
      `mj-sync log converted inline: ${emittedStatements} save block(s).`,
      ...warnings.map((w) => `WARNING: ${w}`),
    ],
    reconciliation: {
      sourceStatements: (sql.match(/^[ \t]*-- Save\b/gm) ?? []).length,
      emittedStatements,
      gaps: unhandled.length,
      accountingLeak: false,
      suspiciousEmptyOutput: false,
    },
    warnings,
  };
}

/** The catalog views found in kept T-SQL, and what is left for the AST transpiler. */
export interface CatalogViewExtraction {
  /** The kept T-SQL without the catalog-view batches. */
  tsql: string;
  /** PostgreSQL definitions for the catalog views that were removed. */
  pgViews: string[];
  /** A `CREATE VIEW` over `sys.*` that is not one of MJ's catalog views. */
  unhandled: UnhandledStatement[];
}

const CREATE_VIEW_NAME = /\bCREATE\s+(?:OR\s+ALTER\s+)?VIEW\s+(?:(?:\[[^\]]+\]|"[^"]+"|[\w${}:]+)\.)?(?:\[([^\]]+)\]|"([^"]+)"|(\w+))/i;

/**
 * Splits MJ's catalog wrapper views (`vwSQLColumnsAndEntityFields`, `vwTableUniqueKeys`, …) out of
 * kept T-SQL batches: each becomes the legacy {@link GetPGCatalogViewDefinition} text. Any other
 * `CREATE VIEW` that reads `sys.*` is removed and reported, since its transpile would reach
 * PostgreSQL naming SQL Server's catalog.
 */
export function ExtractCatalogViews(tsql: string, coreSchema: string = '__mj'): CatalogViewExtraction {
  const keptBatches: string[] = [];
  const pgViews: string[] = [];
  const unhandled: UnhandledStatement[] = [];
  for (const batch of tsql.split(/^[ \t]*GO[ \t]*(?:;[ \t]*)?\r?$/im)) {
    const code = StripComments(batch);
    const m = code.match(CREATE_VIEW_NAME);
    if (m) {
      const name = m[1] ?? m[2] ?? m[3];
      const pg = GetPGCatalogViewDefinition(name, coreSchema);
      if (pg !== undefined) {
        pgViews.push(pg.trim());
        continue;
      }
      if (/\bsys\.\w+/i.test(code)) {
        unhandled.push({ kind: 'CATALOG-VIEW-UNMAPPED', snippet: `CREATE VIEW ${name} reads sys.* and has no PostgreSQL definition` });
        continue;
      }
    }
    keptBatches.push(batch);
  }
  return { tsql: keptBatches.join('\nGO\n'), pgViews, unhandled };
}

/** @deprecated Use {@link ConvertMigration}. */
export async function convertMigration(
  sql: string,
  fileName: string,
  options: ConvertMigrationOptions = {},
): Promise<MigrationConversionResult> {
  return ConvertMigration(sql, fileName, options);
}

/** Assemble the final `.pg.sql` text: header, warnings, gap comments, transpiled body. */
function assemblePgSQL(
  kept: KeptTSQL,
  transpiled: MJTranspileResult,
  schema: string,
  includeHeader: boolean,
  coreSchema: string,
  warnings: string[] = [],
): string {
  const body = transpiled.sql
    .map((s) => (s.trim().endsWith(';') ? s : `${s};`))
    .join('\n\n');

  const parts: string[] = [];
  // Built from the body so it emits only the extensions the body calls into.
  if (includeHeader) parts.push(pgHeader(kept.fileName, body));

  const warnBlock = warningComments(warnings);
  if (warnBlock) parts.push(warnBlock);

  const gaps = gapComments(kept.handProcedural, transpiled.unhandled);
  if (gaps) parts.push(gaps);

  parts.push(body);

  // Committed .pg.sql files use the literal schema (Flyway placeholder substitution
  // is not relied on for PG). Replace both the macro and the dialect's internal
  // sentinel, should it ever leak.
  const rendered = parts
    .join('\n\n')
    // Replacement FUNCTIONS, not strings: a string replacement expands $$, $&, $` , $' and
    // $1-$99, so any '$' in a schema name would be executed rather than inserted (issue #3171).
    // A schema name is unlikely to carry one, but the function form costs nothing and removes
    // the question.
    .replaceAll('${flyway:defaultSchema}', () => schema)
    .replaceAll('__mj_flyway_default_schema__', () => schema)
    // `${mjSchema}` names MJ CORE, not the app's own schema, so it resolves to a different value
    // and was previously left in the output — surviving into the file AND into the SQL that
    // `--bake-codegen` executes against the working database (issue #3838, #7618).
    .replaceAll('${mjSchema}', () => coreSchema)
    .replaceAll('__mj_flyway_mjschema__', () => coreSchema);

  // Boolean coercion runs AFTER schema substitution, not before. The INSERT matcher keys on a
  // `schema.Table` reference whose schema is word characters; until the replacements above run,
  // the table is still `${flyway:defaultSchema}."Entity"`, which is not a word-character token, so
  // an earlier call matches nothing and silently returns the body unchanged.
  return FoldSchemaRegistrationLiterals(
    castCoreMetadataBooleans(MakeDropDefaultConstraintIdempotent(rendered)),
  ).concat('\n');
}

/** Render non-blocking conversion warnings (e.g. `sp_refreshview`) as `-- WARNING: ...` lines (#6538 item 1). */
function warningComments(warnings: string[]): string {
  if (warnings.length === 0) return '';
  return warnings.map((w) => `-- WARNING: ${w}`).join('\n');
}

/**
 * Extract the target table name (lowercased) from an unhandled UPDATE snippet, handling both
 * direct `UPDATE [s].[Table] SET ...` and aliased `UPDATE t SET ... FROM [s].[Table] [AS] t ...`.
 */
function extractUpdateTargetTable(snippet: string): string | null {
  const code = StripComments(snippet).trim();
  const updateHead = code.match(
    /\bUPDATE\s+(?:TOP\s*\([^)]*\)\s+)?((?:(?:\[[^\]]+\]|"[^"]+"|[\w${}:.-]+)\.)?(?:\[[^\]]+\]|"[^"]+"|\w+))\s+SET\b/i,
  );
  if (!updateHead) return null;
  const rawTarget = updateHead[1];
  const dotIdx = rawTarget.lastIndexOf('.');
  if (dotIdx >= 0) {
    return rawTarget.slice(dotIdx + 1).replace(/^[\["]|[\]"]$/g, '').toLowerCase();
  }
  const bareTarget = rawTarget.replace(/^[\["]|[\]"]$/g, '');
  const escapedAlias = bareTarget.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Bare name may be a FROM-clause alias (e.g. `UPDATE t SET ... FROM [s].[MyTable] t LEFT JOIN ...`)
  const aliasFrom = code.match(
    new RegExp(
      `\\bFROM\\s+(?:(?:\\[[^\\]]+\\]|"[^"]+"|[\\w\${}:.-]+)\\.)?(?:\\[([^\\]]+)\\]|"([^"]+)"|(\\w+))\\s+(?:AS\\s+)?${escapedAlias}\\b`,
      'i',
    ),
  );
  if (aliasFrom) {
    return (aliasFrom[1] ?? aliasFrom[2] ?? aliasFrom[3]).toLowerCase();
  }
  return bareTarget.toLowerCase();
}

/**
 * Detect when an unhandled UPDATE backfill targeting table `T` is followed by
 * `ALTER TABLE T ... SET NOT NULL` in the transpiled PG SQL (issue #6538 item 2).
 * Applying the SET NOT NULL without the backfill fails with a NOT NULL violation, so we record
 * a `DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE` gap (if not already emitted by the dialect) so
 * the migration promotes to `needs-hand-authoring` (`.needs-hand`).
 */
function detectDependentNotNullAfterUnhandledUpdate(
  unhandled: UnhandledStatement[],
  emittedSql: string[],
): UnhandledStatement[] {
  if (unhandled.some((u) => u.kind === 'DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE')) {
    return [];
  }
  const unhandledUpdateTables = new Set<string>();
  for (const u of unhandled) {
    const isUpdateKind = /\bUPDATE\b/i.test(u.kind);
    const stripped = StripComments(u.snippet).trim();
    const startsWithUpdate = /^(?:;?\s*WITH\b[\s\S]*?\b)?UPDATE\b/i.test(stripped);
    if (!isUpdateKind && !startsWithUpdate) continue;
    const table = extractUpdateTargetTable(u.snippet);
    if (table) unhandledUpdateTables.add(table);
  }
  if (unhandledUpdateTables.size === 0) return [];

  const setNotNullRe =
    /\bALTER\s+TABLE\s+(?:ONLY\s+)?(?:(?:"[^"]+"|\[[^\]]+\]|[\w${}:.-]+)\.)?(?:"([^"]+)"|\[([^\]]+)\]|(\w+))\s+[\s\S]*?\bSET\s+NOT\s+NULL\b/gi;
  const reported = new Set<string>();
  const gaps: UnhandledStatement[] = [];
  for (const stmt of emittedSql) {
    let m: RegExpExecArray | null;
    setNotNullRe.lastIndex = 0;
    while ((m = setNotNullRe.exec(stmt)) !== null) {
      const displayName = m[1] ?? m[2] ?? m[3];
      const lower = displayName.toLowerCase();
      if (unhandledUpdateTables.has(lower) && !reported.has(lower)) {
        reported.add(lower);
        gaps.push({
          kind: 'DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE',
          snippet:
            `ALTER TABLE "${displayName}" ... SET NOT NULL depends on an unhandled UPDATE backfill on the same table — ` +
            'applying without the backfill fails with a NOT NULL violation; hand-author the UPDATE and apply together.',
        });
      }
    }
  }
  return gaps;
}

/**
 * Rewrite SQL Server BIT literals (`0`/`1`) to `FALSE`/`TRUE` in the entity-registration
 * INSERTs that deliberately survive the split (see ENTITY_REGISTRATION_TABLES).
 *
 * Those rows are CodeGen output against `Entity`, `EntityField`, `EntityPermission` and friends
 * — long-lived core-metadata tables that no migration re-creates, so the AST dialect never sees a
 * CREATE TABLE for them and has no column types to infer from. It therefore transpiles a BIT
 * literal as the integer it looks like, and PostgreSQL rejects the INSERT with
 * `column "IncludeInAPI" is of type boolean but expression is of type integer` — a failure that
 * appears only when the migration is APPLIED, which is why the converter's own "0 gaps" summary
 * cannot catch it. The rule-based (legacy) path already seeds this catalog via
 * `createConversionContext`; the split path assembles its output from the transpiler directly and
 * so bypassed it, meaning every migration registering a NEW entity produced a file that failed on
 * its first apply.
 *
 * Only exact `0`/`1` values at known-boolean ordinal positions are rewritten, so an already-TRUE
 * literal, a NULL, a quoted string containing a comma, and any non-boolean integer column
 * (`UserViewMaxRows`, `Sequence`) all pass through untouched — making this safe to run over the
 * whole assembled body rather than a single statement.
 */
function castCoreMetadataBooleans(body: string): string {
  const coreMetadataColumns = new Map<string, Map<string, string>>();
  SeedCoreMetadataBooleanColumns(coreMetadataColumns);
  // Two distinct shapes, both of which reach PostgreSQL as `boolean` vs `integer`:
  //   INSERT … VALUES (…, 1, 0, …)        → castBooleanInsertValues  (by ordinal position)
  //   UPDATE … SET "Col" = 1 / WHERE = 0  → convertBooleanLiteralComparisons  (by column name)
  // The rule-based path applies both; this path applied only the first, so a CodeGen UPDATE against
  // a core-metadata table still failed at apply time with `operator does not exist: boolean =
  // integer` — the same class of defect as the INSERT case, at a different syntactic site.
  return ConvertBooleanLiteralComparisons(
    CastBooleanInsertValues(body, coreMetadataColumns),
    coreMetadataColumns,
  );
}

/**
 * The standard committed-`.pg.sql` provenance header.
 *
 * @param fileName - The source migration's file name.
 * @param body - The converted body the header precedes; it decides which extensions are emitted.
 */
function pgHeader(fileName: string, body: string): string {
  return [
    '-- ============================================================================',
    `-- MemberJunction PostgreSQL Migration — ${fileName}`,
    '-- Generated by the split-and-regenerate pipeline (AST dialect transpile of',
    '-- hand-written DDL; CodeGen objects regenerated natively; metadata re-seeded).',
    '-- ============================================================================',
    '',
    BuildPgExtensionStatements(body),
    'CREATE SCHEMA IF NOT EXISTS __mj;',
    'SET search_path TO __mj, public;',
    'SET standard_conforming_strings = on;',
  ].join('\n');
}

/**
 * Render the gap report as SQL comments embedded at the top of the output, so a
 * reviewer (human or LLM last-mile pass) sees exactly what still needs authoring.
 * This is the loud counterpart to the legacy pipeline's silent drops.
 */
function gapComments(handProcedural: string[], unhandled: UnhandledStatement[]): string {
  if (handProcedural.length === 0 && unhandled.length === 0) return '';
  const lines: string[] = ['-- ╔══ CONVERSION GAPS — resolve before relying on this migration ══╗'];
  if (handProcedural.length > 0) {
    lines.push(`-- NEEDS HAND-AUTHORING (${handProcedural.length} hand-written routine(s)):`);
    for (const h of handProcedural) lines.push(`--   • ${h}`);
    lines.push('--   Author the PostgreSQL equivalent of each routine and add it below.');
  }
  if (unhandled.length > 0) {
    lines.push(`-- UNHANDLED BY THE AST TRANSPILER (${unhandled.length} statement(s)):`);
    unhandled.forEach((u, i) => {
      const snippet = u.snippet.replace(/\s+/g, ' ').trim();
      const truncated = snippet.length > 300 ? `${snippet.slice(0, 300)} …[truncated]` : snippet;
      lines.push(`--   [${i + 1}] (${u.kind}) ${truncated}`);
    });
    lines.push('--   Each statement above was REPORTED, not silently dropped — port it manually.');
  }
  lines.push('-- ╚════════════════════════════════════════════════════════════════╝');
  return lines.join('\n');
}

/**
 * The CodeGen-emitted entity-registration tables. These define a new entity in MJ metadata
 * and have no schema-introspection equivalent on PostgreSQL, so they must survive the split.
 * Deliberately excludes base-table seed rows (e.g. the entity's own sample data) and any
 * generated views/sprocs/grants — those ARE regenerated by `mj codegen` on PG.
 */
const ENTITY_REGISTRATION_TABLES = [
  'Entity',
  'EntityField',
  'EntityFieldValue',
  'ApplicationEntity',
  'EntityRelationship',
  'EntityPermission',
  // AdvancedGeneration field-categorization output (FieldCategoryIcons/Info) — emitted
  // into the CodeGen block on SQL Server; PG codegen runs without AdvancedGeneration,
  // so these rows have no other source on PG (live hit: 12 eSignature settings).
  'EntitySetting',
  // CodeGen's validator functions (CodeGen: Validators). PG CodeGen runs without the AI pass,
  // so a baked baseline has no other source for them (issue #5550).
  'GeneratedCode',
];

/**
 * Pull every `INSERT INTO <core>.<RegistrationTable> …` statement out of a dropped CodeGen
 * block, in original order, and return them GO-separated for the transpiler. The core schema is
 * `${flyway:defaultSchema}` in MJ's own migrations and `${mjSchema}` in an Open App's, where
 * the app's own schema is the default; matching only the first dropped every UPDATE, EntitySetting
 * and GeneratedCode row of an Open App baseline (issue #5550).
 */
function recoverEntityRegistrationInserts(codeGenBlock: string): string {
  const tableAlt = ENTITY_REGISTRATION_TABLES.join('|');
  const qualifiedTable = String.raw`\[?\$\{(?:flyway:defaultSchema|mjSchema)\}\]?\s*\.\s*\[?(?:${tableAlt})\]?\b`;
  // Three CodeGen shapes target a registration table:
  //   (a) a bare `INSERT INTO <schema>.<RegTable> …` (the Entity / ApplicationEntity rows),
  //   (b) an idempotent `IF NOT EXISTS (SELECT … FROM <schema>.<RegTable> …) BEGIN INSERT … END`
  //       guard (the EntityField / EntityFieldValue / EntityRelationship rows), and
  //   (c) a bare `UPDATE <schema>.<RegTable> …` — the AdvancedGeneration curation tail
  //       (EntityField.Category / GeneratedFormSection, Entity.Icon). These run as one
  //       un-GO'd batch with the EntitySetting INSERTs; PG codegen runs without
  //       AdvancedGeneration, so this curation has no other source on PG.
  // The AST transpiler keeps all three (its metadata-drop matcher is disabled and it lowers
  // the IF-EXISTS-BEGIN guard to a PG DO block), so recovering these forms is sufficient.
  const headRe = new RegExp(
    String.raw`^\s*(?:INSERT\s+INTO\s+${qualifiedTable}` +
      String.raw`|UPDATE\s+${qualifiedTable}` +
      String.raw`|IF\s+(?:NOT\s+)?EXISTS\s*\([^)]*\b(?:${tableAlt})\b)`,
    'i',
  );
  // Special date fields (__mj_CreatedAt / __mj_UpdatedAt) for NEW entities must also be
  // recovered: CodeGen emits their ADD/backfill/DEFAULT statements in the dropped block,
  // and PG codegen does NOT reliably re-add them when the recovered EntityField metadata
  // already lists the fields (observed: __mj_CreatedAt added, __mj_UpdatedAt skipped on
  // ClusterAnalysisCluster). Each statement carries an exact provenance comment —
  // `/* SQL text to add special date field … */` — which is the recovery anchor.
  // The anchor is the `/* … */` provenance comment itself, so only `--` line comments
  // (e.g. the `-- CODE GEN RUN` delimiter heading the first batch) are stripped first.
  const specialDateField = /^\s*\/\* SQL text to add special date field/i;
  const afterLineComments = (sql: string) => sql.replace(/^(?:\s*--[^\n]*\n)*\s*/, '');
  // Classify by our own head-regex against the comment-stripped SQL, NOT the splitter's
  // `kind`: a CodeGen registration statement is preceded by `-- CODE GEN RUN` + a `/* … */`
  // provenance comment, which the statement splitter doesn't strip, so it lands as 'unknown'
  // rather than 'metadata-dml'. We only emit batches whose first real keyword targets a
  // registration table, so misclassification upstream doesn't cause us to miss or over-keep.
  // GO separators are NOT guaranteed inside a CodeGen block — real files contain long
  // GO-less runs where GRANTs, registration INSERTs, and curation UPDATEs share one
  // batch (live hit: eSignature's whole tail headed by a GRANT, dropping the virtual
  // EntityField registrations and EntitySettings with it). CodeGen does, however,
  // prefix every emitted item with a `/* … */` provenance comment at line start —
  // segment on those so each item is classified independently of its batch-mates.
  return SplitByStatement(codeGenBlock)
    .flatMap((s) => s.sql.split(/\n(?=\s*\/\*)/))
    .filter((seg) => headRe.test(stripLeadingCommentsAndNoise(seg)) || specialDateField.test(afterLineComments(seg)))
    .map((seg) => truncateAtGeneratedObject(seg))
    .join('\nGO\n');
}

/**
 * A registration GO-batch can have a generated-object section (a view/sproc regeneration)
 * appended without a `GO` separator — CodeGen emits the EntityField inserts and the
 * `----- BASE VIEW FOR ENTITY …` / `IF OBJECT_ID(...,'V') DROP VIEW … CREATE VIEW …` block
 * back-to-back in one batch. `splitByStatement` only splits on `GO`, so the whole thing
 * arrives as one statement. Keep only the registration prefix: truncate at the first
 * generated-object boundary (the CodeGen ruler banner, an OBJECT_ID view-existence guard,
 * or a bare DROP/CREATE VIEW/FUNCTION/PROC/TRIGGER / GRANT). Those objects are regenerated
 * natively by `mj codegen` on PG, so dropping them here is exactly what we want.
 */
function truncateAtGeneratedObject(batch: string): string {
  const boundary = batch.search(
    /(?:^|\n)\s*(?:-----+\s*BASE (?:VIEW|TABLE)\b|IF\s+OBJECT_ID\s*\(|DROP\s+VIEW\b|CREATE\s+(?:OR\s+(?:ALTER|REPLACE)\s+)?(?:VIEW|FUNCTION|PROC(?:EDURE)?|TRIGGER)\b|GRANT\b)/i,
  );
  return boundary === -1 ? batch : batch.slice(0, boundary);
}

/** Strip leading `--` / `/* … *​/` comments, PRINT, and blank lines so the first real keyword is visible. */
function stripLeadingCommentsAndNoise(batch: string): string {
  let s = batch;
  let changed = true;
  while (changed) {
    changed = false;
    const trimmed = s.replace(/^\s+/, '');
    if (trimmed.startsWith('--')) {
      s = trimmed.replace(/^--[^\n]*\n?/, '');
      changed = true;
    } else if (trimmed.startsWith('/*')) {
      const end = trimmed.indexOf('*/');
      s = end === -1 ? '' : trimmed.slice(end + 2);
      changed = true;
    } else if (/^PRINT\b/i.test(trimmed)) {
      s = trimmed.replace(/^PRINT[^\n]*\n?/i, '');
      changed = true;
    } else {
      s = trimmed;
    }
  }
  return s;
}

/** Notes describing the dropped Category-A / re-seeded Category-M content. */
function regenReseedNotes(split: MigrationSplitResult, droppedCodeGenLines: number): string[] {
  const notes: string[] = [];
  if (droppedCodeGenLines > 0) {
    notes.push(`Dropped ${droppedCodeGenLines} lines of CodeGen output — regenerated natively via \`mj codegen\` on PG.`);
  }
  if (split.handAuthoredRegions.some((r) => r.kind === 'metadata-sync')) {
    notes.push('Contains mj-sync metadata — re-seeded via `mj sync push` against PG.');
  }
  return notes;
}

/** Marker `.pg.sql` body for files with nothing to translate. */
/** Comment lines naming each gap, for a marker file that has no transpiled body to carry them. */
function gapCommentBlock(gaps: UnhandledStatement[]): string {
  return [
    `-- CONVERSION GAPS (${gaps.length}):`,
    ...gaps.map((g, i) => `--   [${i + 1}] (${g.kind}) ${g.snippet.replace(/\s+/g, ' ').trim().slice(0, 200)}`),
    '',
  ].join('\n');
}

function regenOnlyMarker(kept: KeptTSQL): string {
  const lines = [`-- ${kept.fileName} — no DDL to translate.`];
  if (kept.split.codeGenBlock) lines.push('-- CodeGen objects are regenerated natively via `mj codegen` on PG.');
  if (kept.split.handAuthoredRegions.some((r) => r.kind === 'metadata-sync')) {
    lines.push('-- Metadata is re-seeded via `mj sync push` against PG.');
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * Gap-marker body for a file whose ONLY content is hand-authored DDL the classifier dropped to an
 * empty marker without transpiling or reporting it (the reconciliation net in `convertMigration`).
 * Names each dropped statement so a human can author the PG form — never a misleading "no DDL to
 * translate" marker over content that silently vanished.
 */
function emptyDropGapMarker(kept: KeptTSQL, stmts: StatementBatch[]): string {
  const dropped = stmts.filter((s) => s.kind === 'schema-ddl' || s.kind === 'hand-procedural');
  return [
    `-- ${kept.fileName} — CONVERSION GAP: hand-authored DDL dropped with no PG translation.`,
    '-- `mj codegen` / `mj sync push` do NOT reproduce the following; author the PG form by hand:',
    ...dropped.map((s) => `--   • ${s.evidence}`),
    '',
  ].join('\n');
}
