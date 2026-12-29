/**
 * Core types for the SQL conversion rule system.
 *
 * Each rule can pre-process (before sqlglot), post-process (after sqlglot),
 * or bypass sqlglot entirely for statement types it handles natively.
 */

import { SeedCoreMetadataBooleanColumns } from './CoreMetadataBooleanColumns.js';

/** Classification labels for SQL batches/statements */
export type StatementType =
  | 'CREATE_TABLE'
  | 'CREATE_VIEW'
  | 'CREATE_INDEX'
  | 'DROP_INDEX'
  | 'CREATE_PROCEDURE'
  | 'CREATE_FUNCTION'
  | 'CREATE_TRIGGER'
  | 'INSERT'
  | 'UPDATE'
  | 'DELETE'
  | 'ALTER_TABLE'
  | 'FK_CONSTRAINT'
  | 'PK_CONSTRAINT'
  | 'CHECK_CONSTRAINT'
  | 'UNIQUE_CONSTRAINT'
  | 'ENABLE_CONSTRAINT'
  | 'CONDITIONAL_DDL'
  | 'EXEC_BLOCK'
  | 'DECLARE_DML_BLOCK'
  | 'GRANT'
  | 'DENY'
  | 'REVOKE'
  | 'EXTENDED_PROPERTY'
  | 'COMMENT_ONLY'
  | 'SKIP_SESSION'
  | 'SKIP_ERROR'
  | 'SKIP_SQLSERVER'
  | 'SKIP_NOCHECK'
  | 'SKIP_PRINT'
  | 'REFRESH_VIEW'
  | 'UNKNOWN';

/**
 * Shared context passed through the conversion pipeline.
 * Accumulates state (e.g., column types from CREATE TABLE for boolean casting).
 */
export interface ConversionContext {
  /** Source SQL dialect (e.g., 'tsql') */
  SourceDialect: string;
  /** Target SQL dialect (e.g., 'postgres') */
  TargetDialect: string;
  /** Target schema name (e.g., '__mj') */
  Schema: string;
  /**
   * Accumulated column type info from CREATE TABLE statements.
   * Used by INSERT rules for boolean casting (0→false, 1→true for BOOLEAN columns).
   * Map: tableName (lowercase) → Map(columnName lowercase → pgType uppercase)
   */
  TableColumns: Map<string, Map<string, string>>;
  /** Hand-written function replacements keyed by lowercase function name */
  HandWrittenFunctions: Map<string, string>;
  /**
   * Set of function/procedure names that were successfully converted (not skipped).
   * Used by GrantRule to skip grants on functions that don't exist.
   * Names are stored as-is (case-sensitive, without schema prefix).
   */
  CreatedFunctions: Set<string>;
  /**
   * Set of view names that were successfully converted (not skipped).
   * Used by GrantRule to skip grants on views that don't exist.
   */
  CreatedViews: Set<string>;
  /**
   * Whether the source file contains DDL changes (ALTER TABLE, CREATE TABLE)
   * that could change view column lists. When true, ViewRule emits
   * DROP VIEW CASCADE before CREATE OR REPLACE VIEW. When false, it only
   * emits CREATE OR REPLACE VIEW to avoid cascade-dropping dependent functions.
   */
  HasDDLChanges: boolean;
}

/**
 * Interface for a single conversion rule.
 *
 * Rules are applied to statements that match their AppliesTo list.
 * They can pre-process (before sqlglot), post-process (after sqlglot),
 * or fully bypass sqlglot by setting BypassSqlglot = true.
 */
export interface IConversionRule {
  /** Human-readable name for logging/debugging */
  Name: string;
  /** Source SQL dialect this rule converts from (e.g., 'tsql') */
  SourceDialect: string;
  /** Target SQL dialect this rule converts to (e.g., 'postgres') */
  TargetDialect: string;
  /** Statement types this rule applies to */
  AppliesTo: StatementType[];
  /** Priority — lower numbers run first (default: 100) */
  Priority: number;
  /**
   * Transform SQL BEFORE sqlglot transpilation.
   * Return the modified SQL string.
   */
  PreProcess?(sql: string, context: ConversionContext): string;
  /**
   * Transform SQL AFTER sqlglot transpilation.
   * @param sql - The sqlglot-transpiled SQL (or original if BypassSqlglot)
   * @param originalSQL - The original T-SQL statement
   * @param context - Shared conversion context
   * @returns The final converted SQL
   */
  PostProcess?(sql: string, originalSQL: string, context: ConversionContext): string;
  /**
   * If true, this rule handles conversion entirely — skip sqlglot.
   * The PostProcess method receives the original SQL as both parameters.
   */
  BypassSqlglot?: boolean;
  /**
   * If `BypassSqlglot` is true, this field documents WHY sqlglot is bypassed.
   * Intended audience: future maintainers deciding whether the bypass is still
   * needed (e.g., after a sqlglot upgrade). Should describe:
   *   - What sqlglot fails to handle for this statement type
   *   - The specific T-SQL → PG transformation we need that sqlglot doesn't produce
   *   - A link to an upstream sqlglot issue if applicable
   *
   * Required when `BypassSqlglot` is true. Helps with the architecture goal of
   * "SQLGlot handles >90% of statements" by making the bypass surface auditable.
   */
  BypassJustification?: string;
}

/** DeclareDmlBlockRule: a `DECLARE @var TYPE` item whose shape the rule cannot read. */
export const GAP_MARKER_UNPARSED = '-- Could not parse';

/** BatchConverter: a batch whose conversion threw; the error text stands in for the SQL. */
export const GAP_MARKER_BATCH_ERROR = '-- ERROR converting batch';

/** ExecBlockRule: a metadata save it could not convert; the block stands in as comments. */
export const GAP_MARKER_EXEC_SKIPPED = '-- SKIPPED: EXEC block';

/**
 * ProcedureToFunctionRule / TriggerRule: a routine in an Open App schema that is not CodeGen
 * output (a hand-written trigger or procedure). The whole source is written as comments under
 * this marker so a person can author the PostgreSQL version (issue #5364 items 7 and 8).
 */
export const GAP_MARKER_NEEDS_HAND_AUTHORING = '-- NEEDS HAND AUTHORING';

/**
 * BatchConverter: the output holds fewer converted saves than the mj-sync log's `-- Save …`
 * markers announce, so some saves vanished without a marker of their own (issue #6097).
 */
export const GAP_MARKER_MISSING_SAVES = '-- MISSING SAVES';

/**
 * Marker comments the converter writes into its own output at the points where it
 * KNOWINGLY could not produce real SQL. Single source of truth: every emitter writes
 * one of these strings and `convertFile`'s gap scan looks for exactly these, so an
 * emitter and the scan can never drift apart (a drifted marker would be invisible
 * again — the failure mode of issue #3857).
 *
 * Adding a marker here is all a new rule needs to have its gaps counted and reported.
 */
export const CONVERSION_GAP_MARKERS = [
  GAP_MARKER_UNPARSED,
  GAP_MARKER_BATCH_ERROR,
  GAP_MARKER_NEEDS_HAND_AUTHORING,
  GAP_MARKER_EXEC_SKIPPED,
  GAP_MARKER_MISSING_SAVES,
] as const;

/** Conversion statistics tracking */
export interface ConversionStats {
  TotalBatches: number;
  Converted: number;
  Skipped: number;
  Errors: number;
  /**
   * Count of gap markers found in the assembled output (see CONVERSION_GAP_MARKERS).
   *
   * DISTINCT from `Errors` on purpose. An error is a throw the converter CAUGHT — the
   * batch failed loudly and was already counted as a failure. A gap is output the
   * converter knowingly could NOT produce: the rule returned normally, so the batch is
   * counted as `Converted` and nothing downstream ever learns the file is unusable.
   * Both mean the output is not applicable to PostgreSQL; only the second was invisible
   * (issue #3857 — `Files: 1 (1 OK, 0 errors)` over SQL that PG rejects).
   *
   * An errored batch also leaves a marker, so it is counted in BOTH channels. That
   * overlap is deliberate: the scan reports what is actually IN the file, and keeping
   * it marker-driven is what makes it future-proof for rules not yet written.
   */
  Gaps: number;
  TablesCreated: number;
  ViewsCreated: number;
  ProceduresConverted: number;
  FunctionsConverted: number;
  TriggersConverted: number;
  InsertsConverted: number;
  GrantsConverted: number;
  FKConstraints: number;
  CheckConstraints: number;
  IndexesCreated: number;
  CommentsConverted: number;
  SkippedBatches: string[];
  ErrorBatches: string[];
  /** The marker lines themselves, so a caller can print WHICH statements were not converted. */
  GapBatches: string[];
  /**
   * Named, non-blocking warnings: work the converter cannot do that a person finishes by hand,
   * which does not fail the run (today: one per `sp_refreshview`, issue #5649).
   */
  Warnings: string[];
}

/** Groups for ordering the output */
export interface OutputGroups {
  Tables: string[];
  HelperFunctions: string[];
  Views: string[];
  StoredProcedures: string[];
  Triggers: string[];
  Data: string[];
  FKConstraints: string[];
  Grants: string[];
  Comments: string[];
  Other: string[];
}

/** Create a fresh ConversionContext */
export function CreateConversionContext(
  sourceDialect: string,
  targetDialect: string,
  schema: string = '__mj',
  seedCoreMetadataBooleans: boolean = true,
): ConversionContext {
  // Seed boolean column types for MJ's long-lived core metadata tables (Entity,
  // EntityField, EntityPermission, …). CodeGen emits metadata INSERTs into these
  // baseline tables from inside migrations that never re-create them, so without
  // this seed InsertRule can't know to rewrite BIT 0/1 literals to FALSE/TRUE.
  // Callers that apply schema-scoped core metadata coercion downstream (e.g.
  // convertSyncLogInline) pass `seedCoreMetadataBooleans = false` so non-core tables
  // sharing a core table name (e.g. `app."Entity"`) are never coerced blindly.
  const tableColumns = new Map<string, Map<string, string>>();
  if (seedCoreMetadataBooleans) {
    SeedCoreMetadataBooleanColumns(tableColumns);
  }

  return {
    SourceDialect: sourceDialect,
    TargetDialect: targetDialect,
    Schema: schema,
    TableColumns: tableColumns,
    HandWrittenFunctions: new Map(),
    CreatedFunctions: new Set(),
    CreatedViews: new Set(),
    HasDDLChanges: false,
  };
}

/** @deprecated Use {@link CreateConversionContext}. */
export function createConversionContext(
  sourceDialect: string,
  targetDialect: string,
  schema: string = '__mj'
): ConversionContext {
  return CreateConversionContext(sourceDialect, targetDialect, schema);
}

/** Create empty conversion stats */
export function CreateConversionStats(): ConversionStats {
  return {
    TotalBatches: 0,
    Converted: 0,
    Skipped: 0,
    Errors: 0,
    Gaps: 0,
    TablesCreated: 0,
    ViewsCreated: 0,
    ProceduresConverted: 0,
    FunctionsConverted: 0,
    TriggersConverted: 0,
    InsertsConverted: 0,
    GrantsConverted: 0,
    FKConstraints: 0,
    CheckConstraints: 0,
    IndexesCreated: 0,
    CommentsConverted: 0,
    SkippedBatches: [],
    ErrorBatches: [],
    GapBatches: [],
    Warnings: [],
  };
}

/** @deprecated Use {@link CreateConversionStats}. */
export function createConversionStats(): ConversionStats {
  return CreateConversionStats();
}

/** Create empty output groups */
export function CreateOutputGroups(): OutputGroups {
  return {
    Tables: [],
    HelperFunctions: [],
    Views: [],
    StoredProcedures: [],
    Triggers: [],
    Data: [],
    FKConstraints: [],
    Grants: [],
    Comments: [],
    Other: [],
  };
}

/** @deprecated Use {@link CreateOutputGroups}. */
export function createOutputGroups(): OutputGroups {
  return CreateOutputGroups();
}
