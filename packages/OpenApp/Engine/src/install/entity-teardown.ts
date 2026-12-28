/**
 * FK-graph cascade teardown for an Open App's MJ (`__mj`) entity metadata.
 *
 * When an app is removed (or its schema is reset), every `__mj` row that FK-depends on the
 * app's `Entity` rows must be cleared BEFORE the entities themselves — otherwise the base-table
 * FKs (which are NO ACTION, not CASCADE) block the delete. The naive entity-layer approach
 * (RunView + per-row `Delete()`) UNDER-deletes: RunView reads base VIEWS (e.g. `vwRecordChanges`
 * INNER JOINs to `[User]`/`[Entity]`), so rows whose join is orphaned are invisible while the
 * base-TABLE FK still enforces them. This module instead enumerates the LIVE FK graph and clears
 * every one of `Entity`'s dependents — deepest-first, set-based, in ONE atomic transaction.
 *
 * **Dialect-neutral (SQL Server + PostgreSQL).** The FK-graph catalog query and identifier
 * quoting come from the provider's {@link SQLDialect} (`ForeignKeyGraphSQL` / `QuoteSchema` /
 * `QuoteIdentifier`), so the same walk runs on either backend. Only the atomic-batch session
 * preamble (SQL Server `SET …` pragmas vs. PostgreSQL `BEGIN`/`COMMIT`) is branched per platform,
 * because there is no dialect API for session setup. Callers that pass NO provider still get the
 * legacy entity-layer path (see `RemoveAppEntityMetadata` in `install-orchestrator.ts`).
 */
import type { DatabaseProviderBase } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import type { AppInstallCallbacks } from '../types/open-app-types.js';

/**
 * A single-column foreign key within the MJ core schema: `childTable.childCol` references
 * `parentTable.parentRefCol`. `childNullable` is whether the child column allows NULL (which
 * decides SET NULL vs. DELETE during the walk).
 */
export interface FkEdge {
  parentTable: string;
  parentRefCol: string;
  childTable: string;
  childCol: string;
  childNullable: boolean;
}

/**
 * A single planned teardown operation: either DELETE the dependent rows, or SET NULL the
 * nullable FK column (unlinking the dependent so a shared row survives).
 */
export interface TeardownPlanItem {
  op: 'delete' | 'setnull';
  table: string;
  col: string | null;
  where: string;
}

/**
 * The result of {@link buildEntityTeardownPlan}: the plain `statements` (in dependency order), the
 * `batchStatements` that {@link RunFkGraphTeardown} executes, the structured `plan` (for a dry-run
 * report), and any `warnings` (e.g. FK cycles).
 */
export interface TeardownPlan {
  statements: string[];
  /**
   * The same work in the same order as `statements`, but on SQL Server each block of statements is
   * skipped when no row matches it (see {@link skipBlockWhenNoRows}). Identical to `statements` on
   * PostgreSQL.
   */
  batchStatements: string[];
  plan: TeardownPlanItem[];
  warnings: string[];
}

/**
 * Nullable FK edges (`parentTable.childTable.childCol`) whose referencing rows must be deleted
 * rather than unlinked via `SET NULL` on teardown to preserve table-level CHECK constraints and
 * avoid orphaned provenance/scope records.
 */
const DELETE_ON_NULLABLE_FK: ReadonlySet<string> = new Set([
  'Entity.PrincipalGroupMember.SourceEntityID',
  'Entity.RecordAccessGrant.SourceEntityID',
  'Entity.EntityAccessPolicy.SourceEntityID',
  'EntityField.EntityIndexField.EntityFieldID',
  'Entity.AIAgentContextItem.ItemEntityID',
  'Entity.AIAgentLearningCycleProposalSource.SourceEntityID',
  'Entity.AIAgentLearningCycleProposal.PrimaryScopeEntityID',
  'Entity.ScopedNotificationConfig.PrimaryScopeEntityID',
  'Entity.EntityAction.ScopeEntityID',
  'Entity.EntityFormContribution.RelatedEntityID',
  'Entity.FormChromeRule.RelatedEntityID',
  'CommunicationPrincipalPreference.CommunicationConsentAuditLog.CommunicationPrincipalPreferenceID',
  'CommunicationSuppression.CommunicationConsentAuditLog.CommunicationSuppressionID',
  'GraphEdge.AIAgentLearningCycleProposalSource.SourceGraphEdgeID',
]);

/**
 * Companion columns that must be cleared alongside a nullable FK column on unlink to satisfy
 * table-level CHECK constraints (e.g. `CK_Conversation_LinkBinding`, `CK_AIAgentSession_LinkBinding`,
 * `CK_RubricEvaluation_ContextPair`).
 */
const PAIRED_NULL_COLUMNS_ON_UNLINK: Readonly<Record<string, readonly string[]>> = {
  'Entity.AIAgentLearningCycleProposal.AppliedEntityID': ['AppliedRecordID'],
  'Entity.AIAgentSession.LinkedEntityID': ['LinkedRecordID'],
  'Entity.Artifact.DelegateEntityID': ['DelegateRecordID'],
  'Entity.CommunicationLog.EntityID': ['RecordID'],
  'Entity.CommunicationSuppression.EntityID': ['RecordID'],
  'Entity.Conversation.LinkedEntityID': ['LinkedRecordID', 'AnchorType', 'AnchorKey', 'AnchorMetadata'],
  'Entity.ConversationDetail.SourceEntityID': ['SourceRecordID'],
  'Entity.FieldSuggestion.EvidenceEntityID': ['EvidenceRecordID', 'EvidencePassageRef'],
  'Entity.NotetakerSession.HostEntityID': ['HostRecordID'],
  'Entity.NotetakerSessionParticipant.ParticipantEntityID': ['ParticipantRecordID'],
  'Entity.RubricEvaluation.ContextEntityID': ['ContextRecordID'],
  'Entity.Transcript.HostEntityID': ['HostRecordID'],
  'Entity.TranscriptSegment.SpeakerEntityID': ['SpeakerRecordID'],
  'Entity.WorkActivity.SourceEntityID': ['SourceRecordID'],
};

interface UnlinkAssignment {
  column: string;
  valueSql: (dialect: SQLDialect) => string;
}

/**
 * Additional column assignments applied when unlinking a nullable FK (for example, marking
 * `MetadataOverride` rows as `Orphaned` when their target entity is removed).
 */
const EXTRA_UNLINK_ASSIGNMENTS: Readonly<Record<string, readonly UnlinkAssignment[]>> = {
  'Entity.MetadataOverride.EntityID': [
    { column: 'Status', valueSql: (d) => d.QuoteStringLiteral('Orphaned') },
    { column: 'ValidationErrorMessage', valueSql: (d) => d.QuoteStringLiteral('Target entity was retired.') },
    { column: 'LastCoreChangeDetectedAt', valueSql: (d) => (d.PlatformKey === 'postgresql' ? 'NOW()' : d.CurrentTimestampUTC()) },
  ],
};

function hasTableColumn(
  existingTableColumns: ReadonlyMap<string, ReadonlySet<string>> | undefined,
  table: string,
  column: string,
): boolean {
  if (!existingTableColumns) {
    return true;
  }
  const tableCols = existingTableColumns.get(table) ?? existingTableColumns.get(table.toLowerCase());
  if (!tableCols) {
    return true;
  }
  return tableCols.has(column) || tableCols.has(column.toLowerCase());
}

function buildUnlinkSetClause(
  parentTable: string,
  edge: FkEdge,
  dialect: SQLDialect,
  existingTableColumns?: ReadonlyMap<string, ReadonlySet<string>>,
): string {
  const key = `${parentTable}.${edge.childTable}.${edge.childCol}`;
  const col = (c: string): string => dialect.QuoteIdentifier(c);
  const companions = PAIRED_NULL_COLUMNS_ON_UNLINK[key] ?? [];
  const validCompanions = companions.filter((c) => hasTableColumn(existingTableColumns, edge.childTable, c));
  const assignments = [edge.childCol, ...validCompanions].map((name) => `${col(name)} = NULL`);

  const extras = EXTRA_UNLINK_ASSIGNMENTS[key] ?? [];
  for (const extra of extras) {
    if (hasTableColumn(existingTableColumns, edge.childTable, extra.column)) {
      assignments.push(`${col(extra.column)} = ${extra.valueSql(dialect)}`);
    }
  }
  return assignments.join(', ');
}

function commsAuditEraseStatements(dialect: SQLDialect): { enable: string; clear: string } {
  if (dialect.PlatformKey === 'postgresql') {
    return {
      enable: `SELECT set_config('mj.comms_audit_erase', '1', true)`,
      clear: `SELECT set_config('mj.comms_audit_erase', '', true)`,
    };
  }
  return {
    enable: `EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = 1`,
    clear: `EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL`,
  };
}

function shouldDeleteChildEdge(parentTable: string, edge: FkEdge): boolean {
  if (!edge.childNullable) {
    return true;
  }
  return DELETE_ON_NULLABLE_FK.has(`${parentTable}.${edge.childTable}.${edge.childCol}`);
}

/**
 * On SQL Server, wraps `block` so it is compiled and run only when `table` has a row matching
 * `where`. Every statement in the block must be a no-op when there is no such row. Other platforms
 * get `block` back unchanged.
 *
 * An app rarely has rows in more than a few of the 150+ dependent tables, but SQL Server compiles
 * every statement of a batch before running any of it, and an UPDATE or DELETE that matches nothing
 * still fires (and compiles) the table's triggers. That was nearly all of the batch's run time, and
 * on a slow server it exceeded the driver's 15-second request timeout. `EXEC` defers the compile
 * until the check passes. PostgreSQL plans the whole batch in milliseconds, so it needs no check.
 *
 * READCOMMITTEDLOCK makes the check wait for another session's uncommitted row, as the DELETE or
 * UPDATE itself does. Without it, a database using READ_COMMITTED_SNAPSHOT would skip that row.
 */
function skipBlockWhenNoRows(dialect: SQLDialect, table: string, where: string, block: string[]): string[] {
  if (dialect.PlatformKey !== 'sqlserver' || block.length === 0) {
    return block;
  }
  const body = block.join(';\n').replace(/'/g, "''");
  return [`IF EXISTS (SELECT 1 FROM ${table} WITH (READCOMMITTEDLOCK) WHERE ${where}) EXEC(N'${body}')`];
}

/**
 * Builds the FULL FK-dependent teardown for the doomed `Entity` rows, deepest-first. PURE — no DB.
 *
 * Recursively clears all of `Entity`'s FK-dependents via set-based DELETE (NOT-NULL FK or
 * provenance `SourceEntityID` FK -> the row can't exist meaningfully without the source entity ->
 * delete + recurse into ITS dependents) or UPDATE … SET NULL (nullable reference FK -> the row
 * stands alone -> unlink, no recursion, so shared objects like Conversation/User survive). Then
 * the `Entity` rows, then `SchemaInfo`. Each level is scoped by a nested subquery rooted at the
 * doomed entities. Self-refs (nullable → unlink; NOT NULL → covered by the table's own set-delete)
 * and cross-table cycles (path guard) are handled.
 *
 * @param fkEdges the single-column FK edges of the MJ core schema (from {@link EnumerateMjEntityFkGraph})
 * @param dialect the provider's {@link SQLDialect}, used to quote identifiers (`[x]` vs. `"x"`)
 * @param mjSchema the MJ core schema name (e.g. `__mj`)
 * @param rootDoomedPredicate the predicate selecting the doomed `Entity` rows (already dialect-quoted)
 * @param existingTableColumns optional table -> column-name lookup used to omit paired companion columns that do not exist on older MJ schemas
 */
export function BuildEntityTeardownPlan(
  fkEdges: FkEdge[],
  dialect: SQLDialect,
  mjSchema: string,
  rootDoomedPredicate: string,
  existingTableColumns?: ReadonlyMap<string, ReadonlySet<string>>,
): TeardownPlan {
  const byParent = new Map<string, FkEdge[]>();
  for (const e of fkEdges) {
    if (!byParent.has(e.parentTable)) byParent.set(e.parentTable, []);
    byParent.get(e.parentTable)!.push(e);
  }
  const statements: string[] = [];
  const plan: TeardownPlanItem[] = [];
  const warnings: string[] = [];
  const emitted = new Set<string>();
  const q = (t: string): string => dialect.QuoteSchema(mjSchema, t);
  const col = (c: string): string => dialect.QuoteIdentifier(c);
  const batchStatements: string[] = [];
  const push = (block: string[], sql: string, op: 'delete' | 'setnull', table: string, colName: string | null, where: string): void => {
    if (emitted.has(sql)) return;
    emitted.add(sql);
    const toRun = [sql];
    if (op === 'delete' && table === 'CommunicationConsentAuditLog') {
      const { enable, clear } = commsAuditEraseStatements(dialect);
      toRun.unshift(enable);
      toRun.push(clear);
    }
    statements.push(...toRun);
    block.push(...toRun);
    plan.push({ op, table, col: colName, where });
  };
  /** Adds one operation to `block`, together with the `dependents` that must be cleared before it. */
  const pushBlock = (
    block: string[],
    sql: string,
    op: 'delete' | 'setnull',
    table: string,
    colName: string,
    where: string,
    dependents: string[] = [],
  ): void => {
    push(dependents, sql, op, table, colName, where);
    block.push(...skipBlockWhenNoRows(dialect, q(table), where, dependents));
  };
  // Appends to `block`. Everything it adds is scoped by `parentDoomed`, so all of it is a no-op when
  // no `parentTable` row matches: the caller can put the whole walk behind that one check.
  const walk = (parentTable: string, parentDoomed: string, path: Set<string>, block: string[]): void => {
    const rawChildren = byParent.get(parentTable) ?? [];
    // Execute DELETE provenance edges before nullable SET NULL unlinks on the same parent/child
    // table (e.g. PrincipalGroupMember.SourceEntityID DELETE before PrincipalHierarchyEntityID NULL).
    const children = [...rawChildren].sort(
      (a, b) => Number(shouldDeleteChildEdge(parentTable, b)) - Number(shouldDeleteChildEdge(parentTable, a)),
    );
    for (const c of children) {
      const where = `${col(c.childCol)} IN (SELECT ${col(c.parentRefCol)} FROM ${q(parentTable)} WHERE ${parentDoomed})`;
      const setNullClause = buildUnlinkSetClause(parentTable, c, dialect, existingTableColumns);
      const setNull = `UPDATE ${q(c.childTable)} SET ${setNullClause} WHERE ${where}`;
      const del = `DELETE FROM ${q(c.childTable)} WHERE ${where}`;

      // CommunicationSuppression rows that also target an endpoint survive with their principal
      // link cleared; principal-only rows are deleted along with their consent audit entries.
      if (
        parentTable === 'Entity' &&
        c.childTable === 'CommunicationSuppression' &&
        c.childCol === 'EntityID' &&
        hasTableColumn(existingTableColumns, 'CommunicationSuppression', 'CommunicationEndpointID')
      ) {
        const endpointCol = col('CommunicationEndpointID');
        const unlinkWhere = `${where} AND ${endpointCol} IS NOT NULL`;
        const deleteWhere = `${where} AND ${endpointCol} IS NULL`;
        pushBlock(block, `UPDATE ${q(c.childTable)} SET ${setNullClause} WHERE ${unlinkWhere}`, 'setnull', c.childTable, c.childCol, unlinkWhere);
        const next = new Set(path);
        next.add(c.childTable);
        const dependents: string[] = [];
        walk(c.childTable, deleteWhere, next, dependents);
        pushBlock(block, `DELETE FROM ${q(c.childTable)} WHERE ${deleteWhere}`, 'delete', c.childTable, c.childCol, deleteWhere, dependents);
        continue;
      }

      const deleteEdge = shouldDeleteChildEdge(parentTable, c);
      if (c.childTable === parentTable) {
        if (!deleteEdge) pushBlock(block, setNull, 'setnull', c.childTable, c.childCol, where);
        continue; // self-ref; NOT NULL covered by the table's own set-delete
      }
      if (path.has(c.childTable)) {
        warnings.push(`FK cycle at ${c.childTable} via ${parentTable}.${c.childCol} — cleared edge without recursing`);
        if (deleteEdge) pushBlock(block, del, 'delete', c.childTable, c.childCol, where);
        else pushBlock(block, setNull, 'setnull', c.childTable, c.childCol, where);
        continue;
      }
      if (!deleteEdge) {
        pushBlock(block, setNull, 'setnull', c.childTable, c.childCol, where); // row survives -> no recursion
      } else {
        const next = new Set(path);
        next.add(c.childTable);
        const dependents: string[] = [];
        walk(c.childTable, where, next, dependents); // grandchildren first
        pushBlock(block, del, 'delete', c.childTable, c.childCol, where, dependents);
      }
    }
  };
  walk('Entity', rootDoomedPredicate, new Set<string>(['Entity']), batchStatements);
  push(batchStatements, `DELETE FROM ${q('Entity')} WHERE ${rootDoomedPredicate}`, 'delete', 'Entity', null, rootDoomedPredicate);
  push(batchStatements, `DELETE FROM ${q('SchemaInfo')} WHERE ${rootDoomedPredicate}`, 'delete', 'SchemaInfo', null, rootDoomedPredicate);
  return { statements, batchStatements, plan, warnings };
}

/** @deprecated Use {@link BuildEntityTeardownPlan}. */
export function buildEntityTeardownPlan(
  fkEdges: FkEdge[],
  dialect: SQLDialect,
  mjSchema: string,
  rootDoomedPredicate: string,
): TeardownPlan {
  return BuildEntityTeardownPlan(fkEdges, dialect, mjSchema, rootDoomedPredicate);
}

/**
 * Builds the dialect-quoted predicate that selects the doomed `Entity` rows for `appSchema`
 * (`SchemaName = '<appSchema>'`). Shared by the caller (to seed the walk root) and used verbatim
 * as `rootDoomedPredicate`. Kept here so the quoting stays owned by this module + the dialect.
 */
export function BuildRootDoomedPredicate(dialect: SQLDialect, appSchema: string): string {
  // Case-INSENSITIVE match. PostgreSQL folds unquoted identifiers, so an app whose manifest declares
  // schema `__mj_BizAppsTasks` is created + registered on the `Entity` rows as `__mj_bizappstasks`,
  // while the `OpenApp` install record keeps the manifest's mixed casing — a case-sensitive `=` on PG
  // then matches ZERO rows and the teardown silently clears nothing. SQL Server preserves case but
  // compares case-insensitively by default. `LOWER()` on both sides matches regardless of how the
  // dialect folded the identifier (and never over-matches — app schema names don't collide by case).
  return `LOWER(${dialect.QuoteIdentifier('SchemaName')}) = LOWER(${dialect.QuoteStringLiteral(appSchema)})`;
}

/** @deprecated Use {@link BuildRootDoomedPredicate}. */
export function buildRootDoomedPredicate(dialect: SQLDialect, appSchema: string): string {
  return BuildRootDoomedPredicate(dialect, appSchema);
}

/**
 * Enumerates every SINGLE-column FK within the MJ core schema (parent + child both in `mjSchema`).
 *
 * Composite FKs (a constraint spanning >1 column) are excluded and warned — `Entity` references
 * are all single-column, so this is safe. The catalog query comes from the provider's dialect
 * ({@link SQLDialect.ForeignKeyGraphSQL}), so this works on both SQL Server and PostgreSQL; the
 * normalized row shape (`parentTable, parentRefCol, childTable, childCol, childNullable, fkName,
 * colCount`) is identical across dialects.
 *
 * LIMITATION: the query filters BOTH ends to `mjSchema`, so a FK from a table in ANOTHER schema
 * into `mjSchema.Entity` is not enumerated. Such a cross-schema dependent would still FK-block the
 * final `Entity` delete → clean `XACT_ABORT`/transaction rollback, removal reported as failed
 * (nothing partially deleted). Accepted as rare; documented so the next person who hits it knows why.
 */
export async function EnumerateMjEntityFkGraph(
  dbProvider: DatabaseProviderBase,
  mjSchema: string,
  callbacks?: AppInstallCallbacks,
): Promise<FkEdge[]> {
  const sql = dbProvider.Dialect.ForeignKeyGraphSQL(mjSchema);
  const rows = await dbProvider.ExecuteSQL<Record<string, unknown>>(
    sql,
    undefined,
    { description: 'OpenApp enumerate FK graph' },
    dbProvider.CurrentUser,
  );
  const edges: FkEdge[] = [];
  const composite = new Set<string>();
  for (const r of rows ?? []) {
    if (Number(r.colCount) !== 1) {
      composite.add(`${String(r.fkName)} (${String(r.childTable)})`);
      continue;
    }
    edges.push({
      parentTable: String(r.parentTable),
      parentRefCol: String(r.parentRefCol),
      childTable: String(r.childTable),
      childCol: String(r.childCol),
      childNullable: r.childNullable === true || r.childNullable === 1,
    });
  }
  if (composite.size) {
    callbacks?.OnWarn?.(
      'Metadata',
      `Skipped composite FK(s) (handle manually if any reference Entity): ${[...composite].join(', ')}`,
    );
  }
  return edges;
}

/**
 * Dry-run: COUNTs each planned op's target rows (read-only) and emits ONE concise progress line
 * summarizing what the destructive batch will clear — a safety net that surfaces any surprising
 * target before {@link ExecTeardownBatch} runs. A per-count failure is folded into the summary
 * line; it never throws.
 */
export async function ReportTeardownPlan(
  dbProvider: DatabaseProviderBase,
  dialect: SQLDialect,
  mjSchema: string,
  plan: TeardownPlanItem[],
  callbacks?: AppInstallCallbacks,
): Promise<void> {
  let total = 0;
  const lines: string[] = [];
  for (const p of plan) {
    try {
      const rows = await dbProvider.ExecuteSQL<Record<string, unknown>>(
        `SELECT COUNT(*) AS n FROM ${dialect.QuoteSchema(mjSchema, p.table)} WHERE ${p.where}`,
        undefined,
        { description: `OpenApp teardown count ${p.table}` },
        dbProvider.CurrentUser,
      );
      const n = rows && rows[0] ? Number(rows[0].n) : 0;
      if (n > 0) {
        total += n;
        lines.push(`${p.op} ${p.table}${p.col ? `.${p.col}` : ''} x${n}`);
      }
    } catch (e: unknown) {
      lines.push(`(count failed for ${p.table}: ${e instanceof Error ? e.message : String(e)})`);
    }
  }
  callbacks?.OnProgress?.(
    'Metadata',
    `Teardown plan: ${lines.length ? lines.join('; ') : 'nothing to clear'} (total ${total} row(s))`,
  );
}

/**
 * Wraps the teardown statements in ONE atomic transaction for the given dialect. PURE (no DB).
 *
 * The platform-specific session/transaction setup is owned by the dialect
 * ({@link SQLDialect.AtomicBatchScript}) — SQL Server emits `SET QUOTED_IDENTIFIER/ANSI_NULLS/XACT_ABORT`
 * + `BEGIN/COMMIT TRANSACTION`; PostgreSQL emits plain `BEGIN … COMMIT`. This thin wrapper stays for
 * the pure-function test seam. Returns an empty string for an empty statement list.
 */
export function BuildTeardownBatchScript(dialect: SQLDialect, statements: string[]): string {
  return dialect.AtomicBatchScript(statements);
}

/** @deprecated Use {@link BuildTeardownBatchScript}. */
export function buildTeardownBatchScript(dialect: SQLDialect, statements: string[]): string {
  return BuildTeardownBatchScript(dialect, statements);
}

/**
 * Executes all teardown statements as ONE batch inside a single transaction, using the dialect's
 * session/transaction wrapper ({@link buildTeardownBatchScript}). No-op on an empty statement list.
 */
export async function ExecTeardownBatch(
  dbProvider: DatabaseProviderBase,
  dialect: SQLDialect,
  statements: string[],
): Promise<void> {
  const script = BuildTeardownBatchScript(dialect, statements);
  if (!script) return;
  await dbProvider.ExecuteSQL<Record<string, unknown>>(
    script,
    undefined,
    { isMutation: true, description: 'OpenApp entity metadata teardown batch' },
    dbProvider.CurrentUser,
  );
}

/**
 * Enumerates table -> column names in `mjSchema` via `information_schema.columns` so
 * paired-column unlink updates only reference columns that exist on the target database.
 */
async function enumerateSchemaTableColumns(
  dbProvider: DatabaseProviderBase,
  mjSchema: string,
): Promise<Map<string, Set<string>> | undefined> {
  try {
    const schemaLiteral = dbProvider.Dialect.QuoteStringLiteral(mjSchema);
    const rows = await dbProvider.ExecuteSQL<Record<string, unknown>>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE LOWER(table_schema) = LOWER(${schemaLiteral})`,
      undefined,
      { description: 'OpenApp enumerate schema columns for teardown' },
      dbProvider.CurrentUser,
    );
    const map = new Map<string, Set<string>>();
    for (const r of rows ?? []) {
      const table = String(r.table_name ?? r.TABLE_NAME ?? '');
      const column = String(r.column_name ?? r.COLUMN_NAME ?? '');
      if (!table || !column) continue;
      let cols = map.get(table);
      if (!cols) {
        cols = new Set<string>();
        map.set(table, cols);
        map.set(table.toLowerCase(), cols);
      }
      cols.add(column);
      cols.add(column.toLowerCase());
    }
    return map.size > 0 ? map : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Orchestrates the full FK-graph teardown for the doomed entities of a schema:
 * enumerate the live FK graph → build the plan → surface any warnings → dry-run report →
 * execute the atomic batch. Runs on SQL Server or PostgreSQL (dialect-driven).
 *
 * WARNING: this executes raw set-based SQL and deliberately does NOT go through the `BaseEntity`
 * pipeline — so it writes no RecordChange audit rows, fires no `*EntityServer` delete hooks, and
 * fires no BaseEntity events, which means provider/`BaseEngine` metadata caches are NOT invalidated.
 * That is correct for `mj app remove` (the CLI process exits immediately after), but a caller that
 * invokes this inside a long-running process (e.g. MJAPI) must refresh metadata afterward or its
 * cached entity metadata will be stale.
 */
export async function RunFkGraphTeardown(
  dbProvider: DatabaseProviderBase,
  mjSchema: string,
  rootDoomedPredicate: string,
  callbacks?: AppInstallCallbacks,
): Promise<void> {
  const dialect = dbProvider.Dialect;
  const fkEdges = await EnumerateMjEntityFkGraph(dbProvider, mjSchema, callbacks);
  const existingTableColumns = await enumerateSchemaTableColumns(dbProvider, mjSchema);
  const planned = BuildEntityTeardownPlan(fkEdges, dialect, mjSchema, rootDoomedPredicate, existingTableColumns);
  for (const w of planned.warnings) callbacks?.OnWarn?.('Metadata', `Teardown: ${w}`);
  await ReportTeardownPlan(dbProvider, dialect, mjSchema, planned.plan, callbacks);
  await ExecTeardownBatch(dbProvider, dialect, planned.batchStatements);
}
