/**
 * Classifies SQL batches into statement types for routing to appropriate conversion rules.
 * Ported from Python classify_batch() function.
 */
import type { StatementType } from './types.js';
import { ExtractCodeOnly, StripComments } from './ExpressionHelpers.js';

/** Session SET commands that are SQL Server-specific and should be skipped */
const SESSION_SETTINGS = [
  'NUMERIC_ROUNDABORT', 'ANSI_PADDING', 'ANSI_WARNINGS',
  'CONCAT_NULL_YIELDS_NULL', 'ARITHABORT', 'QUOTED_IDENTIFIER',
  'ANSI_NULLS', 'XACT_ABORT', 'NOCOUNT', 'NOEXEC',
];

/** SQL Server system patterns that indicate a proc should be skipped */
const SQLSERVER_PROC_PATTERNS = [
  'CAREFUL_MOVE', 'SYS.TABLES', 'SYS.FOREIGN_KEY', 'SYS.CHECK_CONSTRAINT',
  'SYS.COLUMNS', 'SYS.OBJECTS', 'SYS.SCHEMAS', 'SYS.VIEWS',
  'SP_REFRESHVIEW', 'QUOTENAME',
];

/** `EXEC sp_refreshview '<view>'` (optionally `sys.`, `@viewname =`, `N'…'`); group 1 is the view. */
export const SP_REFRESHVIEW_CALL = /\bEXEC(?:UTE)?\s+(?:\[?sys\]?\.)?\[?sp_refreshview\]?\s+(?:@viewname\s*=\s*)?N?'([^']+)'/gi;

/**
 * The warning for one `sp_refreshview` (issue #5649, decision pg.5). CodeGen writes the call after
 * every column change to a view's table. PostgreSQL has no equivalent (a view keeps the column list
 * it was created with), so the view must be rebuilt by hand, or `spDeleteUnneededEntityFields`
 * later deletes the new fields' EntityField rows. Before, the call was skipped without a trace.
 */
export function DescribeRefreshView(view: string): string {
  return `sp_refreshview '${view}' has no PostgreSQL equivalent; rebuild the view with CREATE OR REPLACE VIEW so it carries the new columns`;
}

/**
 * Classify a SQL batch into a statement type.
 * Tests patterns in priority order matching the Python classify_batch() logic.
 */
export function ClassifyBatch(batch: string): StatementType {
  const rawUpper = batch.trimStart().toUpperCase();
  // Strip leading comments to detect the real SQL keyword
  const upper = stripLeadingComments(batch).trimStart().toUpperCase() || rawUpper;

  // Session settings: strip them from the batch start and re-classify the remainder.
  // Previously we returned SKIP_SESSION for the entire batch, but that caused real
  // DML statements after SET NOCOUNT ON to be silently dropped.
  const sessionPattern = new RegExp(
    `^SET\\s+(${SESSION_SETTINGS.join('|')})\\b[^\\n]*;?`, 'i'
  );
  if (sessionPattern.test(upper)) {
    const remainder = stripSessionSettings(batch);
    if (!remainder.trim()) {
      return 'SKIP_SESSION';
    }
    // Re-classify the remainder (which no longer starts with a session setting)
    return ClassifyBatch(remainder);
  }

  // Error handling to skip
  if (upper.startsWith('IF @@ERROR')) {
    return 'SKIP_ERROR';
  }

  // IF OBJECT_ID ... DROP PROCEDURE/FUNCTION → skip (CREATE OR REPLACE handles it).
  // A guarded grant (`IF OBJECT_ID('…vwX', 'V') IS NOT NULL EXEC sp_executesql N'GRANT …'`,
  // which CodeGen writes for layered base views) goes to GrantRule instead (issue #5567).
  if (/^IF\s+OBJECT_ID\s*\(/i.test(upper)) {
    return grantsInside(batch) ? 'GRANT' : 'SKIP_SQLSERVER';
  }

  // IF DATABASE_PRINCIPAL_ID(N'x') IS NULL ... EXEC('CREATE ROLE ...') → the SQL Server
  // idiom for "create role if absent". Convert role creation to a PG pg_roles DO block;
  // user/login creation has no PG equivalent and is skipped.
  if (/^IF\s+DATABASE_PRINCIPAL_ID\s*\(/i.test(upper)) {
    return /CREATE\s+ROLE\b/i.test(upper) ? 'CONDITIONAL_DDL' : 'SKIP_SQLSERVER';
  }

  // IF IS_ROLEMEMBER(...) = 0 ALTER ROLE ... ADD MEMBER → SS role-membership grants for
  // SS logins/users that are not created in PG; no PG equivalent, so skip them.
  if (/^IF\s+IS_ROLEMEMBER\s*\(/i.test(upper)) {
    return 'SKIP_SQLSERVER';
  }

  // IF EXISTS (without NOT) — SQL Server pre-flight checks (drop extended property, etc.)
  if (/^IF\s+EXISTS\s*\(/i.test(upper) && !/^IF\s+NOT\s/i.test(upper)) {
    // ...except a guarded constraint drop, which has a direct PG equivalent
    // (DROP CONSTRAINT IF EXISTS). Skipping it loses the DROP, and the paired
    // ADD CONSTRAINT later in the same migration then fails with "already exists".
    if (/\bDROP\s+CONSTRAINT\b/i.test(upper)) {
      return 'CONDITIONAL_DDL';
    }
    // ...and a guarded index drop (`IF EXISTS (SELECT … FROM sys.indexes …) DROP INDEX`), which
    // becomes DROP INDEX IF EXISTS. Skipping it lost the drop without a trace (issue #3166).
    if (/\bDROP\s+INDEX\b/i.test(upper)) {
      return 'CONDITIONAL_DDL';
    }
    // ...and a guarded grant (`IF EXISTS (… sys.database_principals …) EXEC sp_executesql
    // N'GRANT …'`). Skipped, the grant was lost without a gap (issue #5567).
    if (grantsInside(batch)) return 'GRANT';
    return 'SKIP_SQLSERVER';
  }

  // IF COL_LENGTH('schema.Table', 'Column') IS NULL ... → the SQL Server idiom for "add the column
  // if it is missing". ConditionalDDLRule rewrites the probe to a PostgreSQL catalog check; left
  // UNKNOWN it was passed through untranslated into the trailing "Other" section, after the CHECK,
  // backfill and seed statements that use the column (issue #5364 item 3).
  if (/^IF\s+COL_LENGTH\s*\(/i.test(upper)) {
    return 'CONDITIONAL_DDL';
  }

  // IF NOT EXISTS ... → conditional DDL or SKIP depending on body content
  if (/^IF\s+NOT\s+EXISTS\s*\(/i.test(upper)) {
    // CREATE ROLE conditional: convert to PG-compatible DO block
    if (upper.includes('SYS.DATABASE_PRINCIPAL') && /CREATE\s+ROLE\b/i.test(upper)) {
      return 'CONDITIONAL_DDL';
    }
    // Skip IF NOT EXISTS blocks that use SQL Server system features
    if (upper.includes('SERVERPROPERTY') || upper.includes('CREATE LOGIN') ||
        upper.includes('SYS.SERVER_PRINCIPAL') || upper.includes('SYS.DATABASE_PRINCIPAL')) {
      return !upper.includes('CREATE LOGIN') && grantsInside(batch) ? 'GRANT' : 'SKIP_SQLSERVER';
    }
    return 'CONDITIONAL_DDL';
  }

  // User/role creation blocks (SQL Server-specific). Check code only so mentions inside
  // comments or stored query literals (e.g. an mj-sync Queries save) do not skip the whole batch.
  const codeUpper = ExtractCodeOnly(batch).toUpperCase();
  if (codeUpper.includes('SERVERPROPERTY') || codeUpper.replace(/\s/g, '').includes('SP_EXECUTESQL')) {
    // A grant run through sp_executesql is converted (or reported as a gap) by GrantRule.
    return !codeUpper.includes('SERVERPROPERTY') && grantsInside(batch) ? 'GRANT' : 'SKIP_SQLSERVER';
  }
  if (/^DECLARE\s+@/i.test(upper)) {
    // DECLARE blocks with EXEC calls to schema procedures → convert as EXEC_BLOCK
    // These are metadata sync patterns: DECLARE vars, SET values, EXEC spProc
    if (/\bEXEC\s+\[?\w+\]?\s*\.\s*\[?\w+\]?\s/i.test(upper)) {
      return 'EXEC_BLOCK';
    }
    // DECLARE blocks with DML (UPDATE/INSERT/DELETE) → need conversion to DO $$ block
    // Example: DECLARE @var; SELECT @var = ...; UPDATE ... WHERE col = @var;
    if (/\b(?:UPDATE\s+\w+|INSERT\s+INTO\b|DELETE\s+FROM\b)/i.test(upper)) {
      return 'DECLARE_DML_BLOCK';
    }
    // DECLARE blocks with dynamic EXEC('...') → also DECLARE_DML_BLOCK
    // Example: DECLARE @n; SELECT @n = ...; IF @n IS NOT NULL EXEC('ALTER ... ' + @n);
    if (/\bEXEC\s*\(/i.test(upper)) {
      return 'DECLARE_DML_BLOCK';
    }
    // DECLARE blocks without EXEC or DML → SQL Server-specific variable declarations
    return 'SKIP_SQLSERVER';
  }

  // CREATE TABLE
  if (/^CREATE\s+TABLE\s/i.test(upper)) {
    return 'CREATE_TABLE';
  }

  // CREATE VIEW
  if (/^CREATE\s+(?:OR\s+ALTER\s+)?VIEW\s/i.test(upper)) {
    return 'CREATE_VIEW';
  }

  // CREATE/ALTER PROCEDURE (both full and short form)
  // ALTER PROCEDURE is treated the same as CREATE — PG uses CREATE OR REPLACE FUNCTION
  if (/^(?:CREATE\s+OR\s+ALTER|CREATE|ALTER)\s+PROC(?:EDURE)?\s/i.test(upper)) {
    return classifyProcedure(batch, upper);
  }

  // CREATE/ALTER FUNCTION — PG uses CREATE OR REPLACE FUNCTION
  if (/^(?:CREATE\s+OR\s+ALTER|CREATE|ALTER)\s+FUNCTION\s/i.test(upper)) {
    return 'CREATE_FUNCTION';
  }

  // CREATE [OR ALTER] TRIGGER. The OR ALTER form (hand-written triggers) was UNKNOWN and passed
  // through as live T-SQL (issue #5364 item 7).
  if (/^CREATE\s+(?:OR\s+ALTER\s+)?TRIGGER\s/i.test(upper)) {
    return 'CREATE_TRIGGER';
  }

  // ALTER VIEW — PG uses CREATE OR REPLACE VIEW
  if (/^ALTER\s+VIEW\s/i.test(upper)) {
    return 'CREATE_VIEW';
  }

  // CREATE TYPE — table types don't exist in PG
  if (/^CREATE\s+TYPE\s/i.test(upper)) {
    return 'SKIP_SQLSERVER';
  }

  // CREATE SCHEMA — already handled by the converter header (CREATE SCHEMA IF NOT EXISTS)
  if (/^CREATE\s+SCHEMA\s/i.test(upper)) {
    return 'SKIP_SQLSERVER';
  }

  // ALTER TABLE sub-classification
  if (/^ALTER\s+TABLE\s/i.test(upper)) {
    return classifyAlterTable(upper);
  }

  // CREATE INDEX
  if (/^CREATE\s+(?:UNIQUE\s+)?(?:NONCLUSTERED\s+)?INDEX\s/i.test(upper)) {
    return 'CREATE_INDEX';
  }

  // DROP INDEX — T-SQL's `DROP INDEX name ON table` is not PostgreSQL; CreateIndexRule rewrites
  // it. Unclassified, it passed through unchanged (issue #5955).
  if (/^DROP\s+INDEX\b/i.test(upper)) {
    return 'DROP_INDEX';
  }

  // ;WITH CTE ... DML — T-SQL idiom where ;WITH is used to safely terminate the prior statement
  // Classify based on the DML statement that follows the CTE definition
  if (/^;?\s*WITH\s+\w+\s+AS\s*\(/i.test(upper)) {
    if (/\bDELETE\s/i.test(upper)) return 'DELETE';
    if (/\bINSERT\s/i.test(upper)) return 'INSERT';
    if (/\bUPDATE\s/i.test(upper)) return 'UPDATE';
    // SELECT-only CTE — treat as a query (skip)
    return 'SKIP_SQLSERVER';
  }

  // DML — but skip table variable operations (INSERT INTO @var, SELECT FROM @var)
  if (/^INSERT\s+INTO\s+@/i.test(upper)) return 'SKIP_SQLSERVER';
  if (/^SELECT\b[\s\S]*\bFROM\s+@/i.test(upper)) return 'SKIP_SQLSERVER';
  if (/^INSERT\s+(?:INTO\s+)?/i.test(upper)) return 'INSERT';
  if (/^UPDATE\s/i.test(upper)) return 'UPDATE';
  if (/^DELETE\s/i.test(upper)) return 'DELETE';

  // DCL
  if (/^GRANT\s/i.test(upper)) return 'GRANT';
  if (/^DENY\s/i.test(upper)) return 'DENY';
  if (/^REVOKE\s/i.test(upper)) return 'REVOKE';

  // PRINT
  if (/^PRINT[\s(]/i.test(upper)) return 'SKIP_PRINT';

  // Extended properties (add, update, and drop variants)
  if (upper.includes('SP_ADDEXTENDEDPROPERTY') || upper.includes('SP_UPDATEEXTENDEDPROPERTY') || upper.includes('SP_DROPEXTENDEDPROPERTY')) return 'EXTENDED_PROPERTY';

  // DROP VIEW/PROCEDURE/FUNCTION/TRIGGER — skip because ViewRule, ProcedureToFunctionRule and
  // TriggerRule generate their own DROP statements automatically.
  // A T-SQL `DROP TRIGGER [schema].[name]` cannot pass through: PG trigger names are not
  // schema-qualified and PG requires `ON <table>`, which the statement does not carry
  // (V202611140845 failed with `syntax error at or near "."`). TriggerRule emits
  // `DROP TRIGGER IF EXISTS "<name>" ON <table>` ahead of every CREATE TRIGGER it converts, and
  // every bare DROP TRIGGER in migrations/v5 and v6 is followed by a CREATE of the same name.
  // DROP TABLE with temp objects (#name) — SQL Server temp tables don't exist in PG.
  if (/^DROP\s+(?:VIEW|PROCEDURE|PROC|FUNCTION|TRIGGER)\s/i.test(upper)) return 'SKIP_SQLSERVER';
  if (/^DROP\s+TABLE\s/i.test(upper)) return 'SKIP_SQLSERVER';

  // Bare mj-sync CRUD sp calls → EXEC_BLOCK. mj-sync emits record DELETIONS as a
  // bare `EXEC [schema].[spDeleteX] @ID = '<uuid>'` with no DECLARE block
  // (creates/updates always carry one), so before this carve-out they fell
  // through to the bare-EXEC skip below and were dropped without a trace — the
  // v5.45 Metadata_Sync spDeleteComponentRegistry drop (issue #3253). The
  // sp-name prefix alone cannot discriminate: CodeGen maintenance procs also
  // start with spUpdate/spDelete (spUpdateEntityFieldRelatedEntityNameFieldMap,
  // spDeleteUnneededEntityFields) and must keep skipping — so the match requires
  // mj-sync's full delete signature: a single `@ID = '<uuid literal>'` argument.
  //
  // Anchoring to end-of-batch keeps that signature tight, at the cost of falling back to
  // a silent skip for near-miss shapes mj-sync does not currently emit (a trailing
  // comment, a second parameter, a composite key). That is covered rather than ignored:
  // the delete-parity gate in scripts/check-pg-migration-content.mjs counts SS deletions
  // with a pattern that is NOT end-anchored, so anything this classifier declines to
  // convert still fails the build instead of vanishing. Loosening this regex without
  // checking that gate would trade a caught failure for a silent one.
  if (/^EXEC\s+\[?\w+\]?\s*\.\s*\[?sp(?:Create|Update|Delete)\w*\]?\s+@ID\s*=\s*N?'[0-9A-F-]{36}'\s*;?\s*$/i.test(upper)) {
    return 'EXEC_BLOCK';
  }

  // sp_refreshview → a named warning, not a silent skip (issue #5649)
  if (/^EXEC(?:UTE)?\s+(?:\[?SYS\]?\.)?\[?SP_REFRESHVIEW\]?\s/i.test(upper)) return 'REFRESH_VIEW';

  // EXEC calls (not sp_addextendedproperty, which is handled above) → skip
  if (/^EXEC\s/i.test(upper)) return 'SKIP_SQLSERVER';

  // Comment-only batches (use rawUpper to detect comment-prefixed text)
  if (isCommentOnly(batch, rawUpper)) return 'COMMENT_ONLY';

  // BEGIN TRY wrapping extended properties
  if (rawUpper.includes('BEGIN TRY') && (rawUpper.includes('SP_ADDEXTENDEDPROPERTY') || rawUpper.includes('SP_UPDATEEXTENDEDPROPERTY') || rawUpper.includes('SP_DROPEXTENDEDPROPERTY'))) {
    return 'EXTENDED_PROPERTY';
  }

  // CREATE USER — SQL Server-specific (skip)
  if (/^CREATE\s+USER\s/i.test(upper)) {
    return 'SKIP_SQLSERVER';
  }
  // CREATE ROLE — valid in both SQL Server and PostgreSQL (convert via CONDITIONAL_DDL)
  if (/^CREATE\s+ROLE\s/i.test(upper)) {
    return 'CONDITIONAL_DDL';
  }

  // ALTER ROLE ... ADD/DROP MEMBER — valid in PostgreSQL, treat as GRANT
  if (/^ALTER\s+ROLE\s/i.test(upper)) {
    return 'GRANT';
  }

  // Orphaned control flow fragments from sub-splitting, and standalone BEGIN blocks
  // (T-SQL transaction/control flow blocks without IF wrapper)
  if (/^(BEGIN\b|END|ELSE\s+IF|ELSE)\b/i.test(upper)) {
    return 'SKIP_SQLSERVER';
  }

  // USE database — SQL Server-specific, not needed in PG
  if (/^USE\s+/i.test(upper)) {
    return 'SKIP_SQLSERVER';
  }

  return 'UNKNOWN';
}

/** @deprecated Use {@link ClassifyBatch}. */
export function classifyBatch(batch: string): StatementType {
  return ClassifyBatch(batch);
}

/**
 * Whether a batch the classifier would otherwise skip as SQL Server-only carries a GRANT, REVOKE
 * or DENY, in code or in the string handed to `sp_executesql`. Such a batch goes to GrantRule,
 * which converts the guarded forms it reads and reports the rest as a gap, so a grant is never
 * dropped silently. Comments are ignored.
 */
function grantsInside(batch: string): boolean {
  return /\b(?:GRANT|REVOKE|DENY)\s/i.test(StripComments(batch));
}

/** Classify a CREATE PROCEDURE batch — may be skipped if it uses SQL Server system features */
function classifyProcedure(batch: string, upper: string): StatementType {
  // Skip procs that deeply use SQL Server system tables
  for (const pat of SQLSERVER_PROC_PATTERNS) {
    if (upper.includes(pat)) return 'SKIP_SQLSERVER';
  }
  // Skip procs using temp tables (SELECT INTO #table, INSERT INTO #table)
  if (/INTO\s+#\w+/i.test(batch)) return 'SKIP_SQLSERVER';
  // Skip procs using complex table variables, but allow @InsertedRow TABLE (simple output capture)
  if (/@\w+\s+TABLE\s*\(/i.test(batch) && !/@InsertedRow\s+TABLE\s*\(/i.test(batch)) {
    return 'SKIP_SQLSERVER';
  }
  // Skip procs using STRING_SPLIT
  if (upper.includes('STRING_SPLIT')) return 'SKIP_SQLSERVER';

  return 'CREATE_PROCEDURE';
}

/** Sub-classify ALTER TABLE statements */
function classifyAlterTable(upper: string): StatementType {
  if (upper.includes('ADD CONSTRAINT') && upper.includes('FOREIGN KEY')) return 'FK_CONSTRAINT';
  if (upper.includes('ADD CONSTRAINT') && upper.includes('PRIMARY KEY')) return 'PK_CONSTRAINT';
  if (upper.includes('ADD CONSTRAINT') && upper.includes('CHECK')) return 'CHECK_CONSTRAINT';
  if (upper.includes('ADD CONSTRAINT') && upper.includes('UNIQUE')) return 'UNIQUE_CONSTRAINT';
  if (upper.includes('WITH CHECK CHECK CONSTRAINT')) return 'ENABLE_CONSTRAINT';
  if (upper.includes('NOCHECK CONSTRAINT')) return 'SKIP_NOCHECK';
  return 'ALTER_TABLE';
}

/** Strip leading single-line (--) and block comments from SQL text */
function stripLeadingComments(sql: string): string {
  let s = sql.trimStart();
  while (s.length > 0) {
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n');
      s = nl < 0 ? '' : s.slice(nl + 1).trimStart();
    } else if (s.startsWith('/*')) {
      const end = s.indexOf('*/');
      s = end < 0 ? '' : s.slice(end + 2).trimStart();
    } else {
      break;
    }
  }
  return s;
}

/** Strip leading comments and SET session-setting lines from a batch, returning the remainder */
function stripSessionSettings(batch: string): string {
  const sessionPattern = new RegExp(
    `^\\s*SET\\s+(${SESSION_SETTINGS.join('|')})\\b[^\\n]*;?\\s*`, 'i'
  );
  // First strip leading comments so we can find the session settings
  let result = stripLeadingComments(batch);
  // Strip one session setting line at a time (there may be several stacked)
  while (sessionPattern.test(result)) {
    result = result.replace(sessionPattern, '');
    // Strip any comments between session settings
    result = stripLeadingComments(result);
  }
  return result.trim();
}

/** Check if batch is comment-only (no SQL after removing comments) */
function isCommentOnly(batch: string, upper: string): boolean {
  if (!/^(\/\*|--)/.test(upper)) return false;
  // Remove block and line comments, check if anything meaningful remains
  const stripped = batch
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\n]*/g, '')
    .trim()
    .toUpperCase();
  return !/^(CREATE|ALTER|INSERT|UPDATE|DELETE|GRANT|EXEC|USE)/.test(stripped);
}
