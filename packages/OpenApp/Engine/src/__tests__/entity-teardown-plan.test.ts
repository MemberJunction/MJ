/**
 * Unit tests for the PURE FK-graph teardown planner (`buildEntityTeardownPlan`) and the atomic
 * batch wrapper (`buildTeardownBatchScript`).
 *
 * These validate the recursion / ordering / null-vs-delete logic the teardown relies on, without a
 * DB. The suite is PARAMETRIZED over both dialects (SQL Server + PostgreSQL) so we prove the SAME
 * walk emits correctly-quoted SQL on either backend (`[__mj].[X]` vs. `"__mj"."X"`). Real TS imports
 * (no `Function()` extraction) since the planner is a normal export.
 *
 * Polymorphic-key note: MJ's polymorphic tables (RecordChange, TaggedItem, …) carry a REAL
 * single-column FK on their `EntityID` discriminator, so the FK-graph reaches them here. A NOT-NULL
 * `EntityID` (e.g. RecordChange) is DELETEd; a nullable `EntityID` (e.g. AuditLog) is SET NULL and
 * the row survives — both are correct at teardown granularity. The FK-less `RecordID` string half
 * has no constraint and only dangles on single-record deletes, which is a separate spDelete concern.
 */
import { describe, it, expect, vi } from 'vitest';
import type { DatabaseProviderBase } from '@memberjunction/core';
import { GetDialect, type SQLDialect } from '@memberjunction/sql-dialect';
import {
  BuildEntityTeardownPlan,
  BuildTeardownBatchScript,
  BuildRootDoomedPredicate,
  RunFkGraphTeardown,
  type FkEdge,
} from '../install/entity-teardown.js';

const dialects: Array<[string, SQLDialect]> = [
  ['SQLServer', GetDialect('sqlserver')],
  ['PostgreSQL', GetDialect('postgresql')],
];

const at = (s: string[], t: string): number => s.findIndex((x) => x.includes(t));

/** Splits a block body on `;\n`, ignoring separators inside string literals. */
function splitStatements(body: string): string[] {
  const out: string[] = [];
  let inLiteral = false;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "'") inLiteral = !inLiteral;
    else if (!inLiteral && body.startsWith(';\n', i)) {
      out.push(body.slice(start, i));
      start = i + 2;
    }
  }
  out.push(body.slice(start));
  return out;
}

/** Reads `IF EXISTS (SELECT 1 FROM <table> WITH (…) WHERE <where>) EXEC(N'<body>')`, or null for a plain statement. */
function parseBlock(sql: string): { table: string; where: string; body: string[] } | null {
  const m = /^IF EXISTS \(SELECT 1 FROM (\S+)(?: WITH \(\w+\))? WHERE ([\s\S]*?)\) EXEC\(N'([\s\S]*)'\)$/.exec(sql);
  return m ? { table: m[1], where: m[2], body: splitStatements(m[3].replace(/''/g, "'")) } : null;
}

/** The statements that run when every check passes, in execution order. */
function flattenBlocks(statements: string[]): string[] {
  return statements.flatMap((s) => {
    const block = parseBlock(s);
    return block ? flattenBlocks(block.body) : [s];
  });
}

/** Every checked block, at any depth. */
function collectBlocks(statements: string[]): Array<{ table: string; where: string; body: string[] }> {
  return statements.flatMap((s) => {
    const block = parseBlock(s);
    return block ? [block, ...collectBlocks(block.body)] : [];
  });
}

describe.each(dialects)('buildEntityTeardownPlan (pure FK-walk) [%s]', (_name, dialect) => {
  const q = (t: string): string => dialect.QuoteSchema('__mj', t);
  const col = (c: string): string => dialect.QuoteIdentifier(c);
  const ROOT = BuildRootDoomedPredicate(dialect, 'x');

  it('NOT-NULL polymorphic dependent (RecordChange) is DELETEd, scoped by a nested subquery, before Entity before SchemaInfo', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'RecordChange', childCol: 'EntityID', childNullable: false },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);
    const rc = at(statements, `DELETE FROM ${q('RecordChange')}`);
    const ent = at(statements, `DELETE FROM ${q('Entity')} WHERE`);
    const si = at(statements, `DELETE FROM ${q('SchemaInfo')}`);
    expect(rc).toBeGreaterThan(-1);
    expect(rc).toBeLessThan(ent);
    expect(ent).toBeLessThan(si);
    expect(statements[rc]).toContain(`${col('EntityID')} IN (SELECT ${col('ID')} FROM ${q('Entity')} WHERE ${ROOT})`);
  });

  it('transitive NOT-NULL chain: grandchild deleted before child before Entity', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'A', childCol: 'EntityID', childNullable: false },
      { parentTable: 'A', parentRefCol: 'ID', childTable: 'B', childCol: 'AID', childNullable: false },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);
    expect(at(statements, `DELETE FROM ${q('B')}`)).toBeLessThan(at(statements, `DELETE FROM ${q('A')}`));
    expect(at(statements, `DELETE FROM ${q('A')}`)).toBeLessThan(at(statements, `DELETE FROM ${q('Entity')} WHERE`));
  });

  it('nullable link → SET NULL (row survives), and does NOT recurse into its children', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'Conversation', childCol: 'LinkedEntityID', childNullable: true },
      { parentTable: 'Conversation', parentRefCol: 'ID', childTable: 'ConversationDetail', childCol: 'ConversationID', childNullable: false },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);
    expect(statements.some((s) => s.includes(`UPDATE ${q('Conversation')} SET ${col('LinkedEntityID')} = NULL`))).toBe(true);
    expect(statements.some((s) => s.includes(q('ConversationDetail')))).toBe(false);
  });

  it('nullable polymorphic discriminator (AuditLog.EntityID) → SET NULL, row survives (safe orphan)', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'AuditLog', childCol: 'EntityID', childNullable: true },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);
    expect(statements.some((s) => s.includes(`UPDATE ${q('AuditLog')} SET ${col('EntityID')} = NULL`))).toBe(true);
    expect(statements.some((s) => s.startsWith(`DELETE FROM ${q('AuditLog')}`))).toBe(false);
  });

  it('self-ref nullable (Entity.ParentID) → SET NULL before the Entity delete; terminates', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'Entity', childCol: 'ParentID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'RecordChange', childCol: 'EntityID', childNullable: false },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);
    const setNull = at(statements, `UPDATE ${q('Entity')} SET ${col('ParentID')} = NULL`);
    expect(setNull).toBeGreaterThan(-1);
    expect(setNull).toBeLessThan(at(statements, `DELETE FROM ${q('Entity')} WHERE`));
  });

  it('cross-table cycle A→B→A terminates and warns (no stack overflow)', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'A', childCol: 'EntityID', childNullable: false },
      { parentTable: 'A', parentRefCol: 'ID', childTable: 'B', childCol: 'AID', childNullable: false },
      { parentTable: 'B', parentRefCol: 'ID', childTable: 'A', childCol: 'BID', childNullable: false },
    ];
    const { statements, warnings } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);
    expect(warnings.some((w) => w.toLowerCase().includes('cycle'))).toBe(true);
    // still terminates with the Entity + SchemaInfo deletes present
    expect(at(statements, `DELETE FROM ${q('Entity')} WHERE`)).toBeGreaterThan(-1);
    expect(at(statements, `DELETE FROM ${q('SchemaInfo')}`)).toBeGreaterThan(-1);
  });

  it('record-access SourceEntityID nullable FKs DELETE orphaned provenance rows before SET NULL hierarchy links and Entity delete', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'PrincipalGroupMember', childCol: 'PrincipalHierarchyEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'PrincipalGroupMember', childCol: 'SourceEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'RecordHierarchyClosure', childCol: 'EntityID', childNullable: false },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'RecordAccessGrant', childCol: 'EntityID', childNullable: false },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'RecordAccessGrant', childCol: 'SourceEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'EntityAccessPolicy', childCol: 'EntityID', childNullable: false },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'EntityAccessPolicy', childCol: 'SourceEntityID', childNullable: true },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);
    const pgmDelSource = at(statements, `DELETE FROM ${q('PrincipalGroupMember')} WHERE ${col('SourceEntityID')}`);
    const pgmNullHier = at(statements, `UPDATE ${q('PrincipalGroupMember')} SET ${col('PrincipalHierarchyEntityID')} = NULL`);
    const ragDelTarget = at(statements, `DELETE FROM ${q('RecordAccessGrant')} WHERE ${col('EntityID')}`);
    const ragDelSource = at(statements, `DELETE FROM ${q('RecordAccessGrant')} WHERE ${col('SourceEntityID')}`);
    const rhcDel = at(statements, `DELETE FROM ${q('RecordHierarchyClosure')} WHERE ${col('EntityID')}`);
    const eapDelTarget = at(statements, `DELETE FROM ${q('EntityAccessPolicy')} WHERE ${col('EntityID')}`);
    const eapDelSource = at(statements, `DELETE FROM ${q('EntityAccessPolicy')} WHERE ${col('SourceEntityID')}`);
    const entityDel = at(statements, `DELETE FROM ${q('Entity')} WHERE`);

    expect(pgmDelSource).toBeGreaterThan(-1);
    expect(pgmNullHier).toBeGreaterThan(pgmDelSource);
    expect(ragDelTarget).toBeGreaterThan(-1);
    expect(ragDelSource).toBeGreaterThan(-1);
    expect(rhcDel).toBeGreaterThan(-1);
    expect(eapDelTarget).toBeGreaterThan(-1);
    expect(eapDelSource).toBeGreaterThan(-1);
    expect(entityDel).toBeGreaterThan(Math.max(pgmNullHier, ragDelTarget, ragDelSource, rhcDel, eapDelTarget, eapDelSource));
    expect(statements.some((s) => s.includes(`SET ${col('SourceEntityID')} = NULL`))).toBe(false);
  });

  it('EntityIndexField.EntityFieldID nullable FK DELETEs rows before EntityField delete instead of SET NULL (#7575)', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'EntityField', childCol: 'EntityID', childNullable: false },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'EntityIndex', childCol: 'EntityID', childNullable: false },
      { parentTable: 'EntityField', parentRefCol: 'ID', childTable: 'EntityIndexField', childCol: 'EntityFieldID', childNullable: true },
      { parentTable: 'EntityIndex', parentRefCol: 'ID', childTable: 'EntityIndexField', childCol: 'EntityIndexID', childNullable: false },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);

    // Must NEVER SET NULL on EntityIndexField.EntityFieldID (violates CK_EntityIndexField_ColumnOrExpression on column indexes).
    expect(statements.some((s) => s.includes(`UPDATE ${q('EntityIndexField')}`) && s.includes(`SET ${col('EntityFieldID')} = NULL`))).toBe(false);

    const eifByFieldDel = at(statements, `DELETE FROM ${q('EntityIndexField')} WHERE ${col('EntityFieldID')}`);
    const efDel = at(statements, `DELETE FROM ${q('EntityField')} WHERE ${col('EntityID')}`);
    const eifByIndexDel = at(statements, `DELETE FROM ${q('EntityIndexField')} WHERE ${col('EntityIndexID')}`);
    const eiDel = at(statements, `DELETE FROM ${q('EntityIndex')} WHERE ${col('EntityID')}`);
    const entityDel = at(statements, `DELETE FROM ${q('Entity')} WHERE`);

    expect(eifByFieldDel).toBeGreaterThan(-1);
    expect(eifByFieldDel).toBeLessThan(efDel);
    expect(eifByIndexDel).toBeGreaterThan(-1);
    expect(eifByIndexDel).toBeLessThan(eiDel);
    expect(entityDel).toBeGreaterThan(Math.max(efDel, eiDel));
  });

  it('clears paired CHECK-constrained columns together on nullable Entity unlink (Conversation, AIAgentSession, RubricEvaluation, etc.)', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'Conversation', childCol: 'LinkedEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'AIAgentSession', childCol: 'LinkedEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'RubricEvaluation', childCol: 'ContextEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'FieldSuggestion', childCol: 'EvidenceEntityID', childNullable: true },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);

    const convSql = statements.find((s) => s.includes(`UPDATE ${q('Conversation')}`));
    expect(convSql).toBeDefined();
    expect(convSql).toContain(`${col('LinkedEntityID')} = NULL`);
    expect(convSql).toContain(`${col('LinkedRecordID')} = NULL`);
    expect(convSql).toContain(`${col('AnchorType')} = NULL`);
    expect(convSql).toContain(`${col('AnchorKey')} = NULL`);
    expect(convSql).toContain(`${col('AnchorMetadata')} = NULL`);

    const sessionSql = statements.find((s) => s.includes(`UPDATE ${q('AIAgentSession')}`));
    expect(sessionSql).toContain(`${col('LinkedEntityID')} = NULL, ${col('LinkedRecordID')} = NULL`);

    const rubricSql = statements.find((s) => s.includes(`UPDATE ${q('RubricEvaluation')}`));
    expect(rubricSql).toContain(`${col('ContextEntityID')} = NULL, ${col('ContextRecordID')} = NULL`);

    const suggestionSql = statements.find((s) => s.includes(`UPDATE ${q('FieldSuggestion')}`));
    expect(suggestionSql).toContain(`${col('EvidenceEntityID')} = NULL, ${col('EvidenceRecordID')} = NULL, ${col('EvidencePassageRef')} = NULL`);
  });

  it('omits companion columns absent from existingTableColumns so older MJ schemas stay compatible', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'Conversation', childCol: 'LinkedEntityID', childNullable: true },
    ];
    const existingColumns = new Map<string, ReadonlySet<string>>([
      ['Conversation', new Set(['ID', 'LinkedEntityID', 'LinkedRecordID'])],
    ]);
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT, existingColumns);

    const convSql = statements.find((s) => s.includes(`UPDATE ${q('Conversation')}`));
    expect(convSql).toContain(`${col('LinkedEntityID')} = NULL, ${col('LinkedRecordID')} = NULL`);
    expect(convSql).not.toContain('AnchorType');
    expect(convSql).not.toContain('AnchorKey');
    expect(convSql).not.toContain('AnchorMetadata');
  });

  it('DELETEs remaining CHECK-constrained nullable Entity edges instead of single-column SET NULL', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'AIAgentContextItem', childCol: 'ItemEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'AIAgentLearningCycleProposalSource', childCol: 'SourceEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'AIAgentLearningCycleProposal', childCol: 'PrimaryScopeEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'AIAgentLearningCycleProposal', childCol: 'AppliedEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'ScopedNotificationConfig', childCol: 'PrimaryScopeEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'EntityAction', childCol: 'ScopeEntityID', childNullable: true },
      { parentTable: 'EntityAction', parentRefCol: 'ID', childTable: 'EntityActionParam', childCol: 'EntityActionID', childNullable: false },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'EntityFormContribution', childCol: 'RelatedEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'FormChromeRule', childCol: 'RelatedEntityID', childNullable: true },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);

    const expectedDeletes: Array<[string, string]> = [
      ['AIAgentContextItem', 'ItemEntityID'],
      ['AIAgentLearningCycleProposalSource', 'SourceEntityID'],
      ['AIAgentLearningCycleProposal', 'PrimaryScopeEntityID'],
      ['ScopedNotificationConfig', 'PrimaryScopeEntityID'],
      ['EntityAction', 'ScopeEntityID'],
      ['EntityFormContribution', 'RelatedEntityID'],
      ['FormChromeRule', 'RelatedEntityID'],
    ];

    for (const [table, fkCol] of expectedDeletes) {
      expect(statements.some((s) => s.startsWith(`DELETE FROM ${q(table)} WHERE ${col(fkCol)}`))).toBe(true);
      expect(statements.some((s) => s.includes(`UPDATE ${q(table)}`) && s.includes(`SET ${col(fkCol)} = NULL`))).toBe(false);
    }

    // Children of deleted EntityAction rows are cleared before EntityAction itself.
    expect(at(statements, `DELETE FROM ${q('EntityActionParam')}`)).toBeLessThan(
      at(statements, `DELETE FROM ${q('EntityAction')} WHERE ${col('ScopeEntityID')}`),
    );
    // Proposal PrimaryScopeEntityID delete runs before AppliedEntityID unlink.
    expect(at(statements, `DELETE FROM ${q('AIAgentLearningCycleProposal')} WHERE ${col('PrimaryScopeEntityID')}`)).toBeLessThan(
      at(statements, `UPDATE ${q('AIAgentLearningCycleProposal')} SET ${col('AppliedEntityID')} = NULL`),
    );
  });

  it('splits CommunicationSuppression into endpoint unlink and principal-only delete, erasing consent audit rows with session key', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'CommunicationSuppression', childCol: 'EntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'CommunicationPrincipalPreference', childCol: 'EntityID', childNullable: false },
      { parentTable: 'CommunicationSuppression', parentRefCol: 'ID', childTable: 'CommunicationConsentAuditLog', childCol: 'CommunicationSuppressionID', childNullable: true },
      { parentTable: 'CommunicationPrincipalPreference', parentRefCol: 'ID', childTable: 'CommunicationConsentAuditLog', childCol: 'CommunicationPrincipalPreferenceID', childNullable: true },
    ];
    const { statements } = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);

    const unlinkEndpointIdx = statements.findIndex(
      (s) =>
        s.includes(`UPDATE ${q('CommunicationSuppression')} SET ${col('EntityID')} = NULL, ${col('RecordID')} = NULL`) &&
        s.includes(`${col('CommunicationEndpointID')} IS NOT NULL`),
    );
    const deletePrincipalOnlyIdx = statements.findIndex(
      (s) =>
        s.startsWith(`DELETE FROM ${q('CommunicationSuppression')} WHERE `) &&
        s.includes(`${col('CommunicationEndpointID')} IS NULL`),
    );
    const auditDelBySuppIdx = statements.findIndex(
      (s) =>
        s.startsWith(`DELETE FROM ${q('CommunicationConsentAuditLog')} WHERE ${col('CommunicationSuppressionID')}`) &&
        s.includes(`${col('CommunicationEndpointID')} IS NULL`),
    );
    const auditDelByPrefIdx = statements.findIndex(
      (s) => s.startsWith(`DELETE FROM ${q('CommunicationConsentAuditLog')} WHERE ${col('CommunicationPrincipalPreferenceID')}`),
    );

    expect(unlinkEndpointIdx).toBeGreaterThan(-1);
    expect(deletePrincipalOnlyIdx).toBeGreaterThan(-1);
    expect(auditDelBySuppIdx).toBeGreaterThan(-1);
    expect(auditDelBySuppIdx).toBeLessThan(deletePrincipalOnlyIdx);
    expect(auditDelByPrefIdx).toBeGreaterThan(-1);
    expect(auditDelByPrefIdx).toBeLessThan(at(statements, `DELETE FROM ${q('CommunicationPrincipalPreference')}`));
    expect(statements.some((s) => s.includes(`UPDATE ${q('CommunicationConsentAuditLog')}`))).toBe(false);

    // Append-only trigger session key is enabled before and cleared after each audit delete.
    const enableMarker = dialect.PlatformKey === 'postgresql'
      ? "set_config('mj.comms_audit_erase', '1', true)"
      : "sp_set_session_context @key = N'MJ.CommsAuditErase', @value = 1";
    const clearMarker = dialect.PlatformKey === 'postgresql'
      ? "set_config('mj.comms_audit_erase', '', true)"
      : "sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL";
    expect(statements[auditDelBySuppIdx - 1]).toContain(enableMarker);
    expect(statements[auditDelBySuppIdx + 1]).toContain(clearMarker);
    expect(statements[auditDelByPrefIdx - 1]).toContain(enableMarker);
    expect(statements[auditDelByPrefIdx + 1]).toContain(clearMarker);
  });

  it('marks MetadataOverride as Orphaned when unlinking EntityID and filters absent columns on older schemas', () => {
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'MetadataOverride', childCol: 'EntityID', childNullable: true },
    ];
    const full = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);
    const fullSql = full.statements.find((s) => s.includes(`UPDATE ${q('MetadataOverride')}`));
    expect(fullSql).toContain(`${col('EntityID')} = NULL`);
    expect(fullSql).toContain(`${col('Status')} = 'Orphaned'`);
    expect(fullSql).toContain(`${col('ValidationErrorMessage')} = 'Target entity was retired.'`);
    expect(fullSql).toContain(`${col('LastCoreChangeDetectedAt')} = `);

    const olderCols = new Map<string, ReadonlySet<string>>([
      ['MetadataOverride', new Set(['ID', 'EntityID', 'Status'])],
    ]);
    const older = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT, olderCols);
    const olderSql = older.statements.find((s) => s.includes(`UPDATE ${q('MetadataOverride')}`));
    expect(olderSql).toContain(`${col('EntityID')} = NULL`);
    expect(olderSql).toContain(`${col('Status')} = 'Orphaned'`);
    expect(olderSql).not.toContain('ValidationErrorMessage');
    expect(olderSql).not.toContain('LastCoreChangeDetectedAt');
  });

  describe('batchStatements — skips blocks that match no rows on SQL Server', () => {
    // Entity -> EntityAction -> EntityActionParam (two levels of delete), an unlink at each level, a
    // cycle back to EntityAction, and the audit-erase bracket: every shape the walk can emit.
    const edges: FkEdge[] = [
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'EntityAction', childCol: 'EntityID', childNullable: false },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'Conversation', childCol: 'LinkedEntityID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'Entity', childCol: 'ParentID', childNullable: true },
      { parentTable: 'Entity', parentRefCol: 'ID', childTable: 'CommunicationSuppression', childCol: 'EntityID', childNullable: true },
      { parentTable: 'EntityAction', parentRefCol: 'ID', childTable: 'EntityActionParam', childCol: 'EntityActionID', childNullable: false },
      { parentTable: 'EntityAction', parentRefCol: 'ID', childTable: 'ActionExecutionLog', childCol: 'EntityActionID', childNullable: true },
      { parentTable: 'EntityActionParam', parentRefCol: 'ID', childTable: 'EntityAction', childCol: 'DefaultParamID', childNullable: false },
      { parentTable: 'CommunicationSuppression', parentRefCol: 'ID', childTable: 'CommunicationConsentAuditLog', childCol: 'CommunicationSuppressionID', childNullable: true },
    ];
    const isSqlServer = dialect.PlatformKey === 'sqlserver';
    const built = BuildEntityTeardownPlan(edges, dialect, '__mj', ROOT);

    it('runs exactly `statements`, in the same order, once every check passes', () => {
      expect(flattenBlocks(built.batchStatements)).toEqual(built.statements);
      expect(built.statements.length).toBeGreaterThan(built.plan.length); // the audit-erase bracket is in there
    });

    it('checks each block with the predicate of the statement it protects, and leaves PostgreSQL unchanged', () => {
      if (!isSqlServer) {
        expect(built.batchStatements).toEqual(built.statements);
        return;
      }
      const blocks = collectBlocks(built.batchStatements);
      const guarded = built.plan.filter((p) => p.col !== null);
      expect(blocks.map((b) => `${b.table} WHERE ${b.where}`).sort()).toEqual(guarded.map((p) => `${q(p.table)} WHERE ${p.where}`).sort());
      for (const b of blocks) {
        // The protected statement is the block's last one (the audit log's is followed by its bracket).
        expect(b.body.some((s) => s.endsWith(` WHERE ${b.where}`))).toBe(true);
      }
    });

    it('puts dependents behind their parent row check, so a whole subtree costs one check', () => {
      const topLevel = built.batchStatements;
      if (!isSqlServer) return;
      // EntityAction, Conversation, Entity.ParentID, the two suppression halves, then Entity + SchemaInfo.
      expect(topLevel).toHaveLength(7);
      expect(topLevel.filter((s) => s.startsWith('IF EXISTS'))).toHaveLength(5);
      const action = topLevel.find((s) => s.startsWith(`IF EXISTS (SELECT 1 FROM ${q('EntityAction')} `));
      expect(action).toContain(`DELETE FROM ${q('EntityActionParam')}`);
      expect(action).toContain(`UPDATE ${q('ActionExecutionLog')}`);
    });

    it('waits for uncommitted rows, and always deletes Entity and SchemaInfo themselves', () => {
      if (isSqlServer) {
        for (const s of built.batchStatements.slice(0, -2)) expect(s).toContain(' WITH (READCOMMITTEDLOCK) WHERE ');
      }
      expect(built.batchStatements.slice(-2)).toEqual([`DELETE FROM ${q('Entity')} WHERE ${ROOT}`, `DELETE FROM ${q('SchemaInfo')} WHERE ${ROOT}`]);
    });

    it('keeps a quote in the schema name intact at every nesting depth', () => {
      const quoted = BuildEntityTeardownPlan(edges, dialect, '__mj', BuildRootDoomedPredicate(dialect, "a'b"));
      expect(flattenBlocks(quoted.batchStatements)).toEqual(quoted.statements);
    });
  });

  it('RunFkGraphTeardown forwards existingTableColumns from information_schema.columns into the executed batch', async () => {
    const executedSql: string[] = [];
    const executeSQL = vi.fn(async (sql: string) => {
      executedSql.push(sql);
      if (sql === dialect.ForeignKeyGraphSQL('__mj')) {
        return [
          {
            parentTable: 'Entity',
            parentRefCol: 'ID',
            childTable: 'Conversation',
            childCol: 'LinkedEntityID',
            childNullable: true,
            fkName: 'FK_Conversation_LinkedEntity',
            colCount: 1,
          },
        ];
      }
      if (sql.includes('information_schema.columns')) {
        return [
          { table_name: 'Conversation', column_name: 'ID' },
          { table_name: 'Conversation', column_name: 'LinkedEntityID' },
          { table_name: 'Conversation', column_name: 'LinkedRecordID' },
        ];
      }
      if (sql.startsWith('SELECT COUNT(*)')) {
        return [{ n: 0 }];
      }
      return [];
    });
    const fakeProvider = {
      Dialect: dialect,
      CurrentUser: undefined,
      ExecuteSQL: executeSQL,
    } as unknown as DatabaseProviderBase;

    await RunFkGraphTeardown(fakeProvider, '__mj', ROOT);

    const batchSql = executedSql[executedSql.length - 1];
    // The executed batch is the one that skips empty blocks, not the plain statement list.
    expect(batchSql.includes(`IF EXISTS (SELECT 1 FROM ${q('Conversation')}`)).toBe(dialect.PlatformKey === 'sqlserver');
    expect(batchSql).toContain(`UPDATE ${q('Conversation')} SET ${col('LinkedEntityID')} = NULL, ${col('LinkedRecordID')} = NULL`);
    expect(batchSql).not.toContain('AnchorType');
    expect(batchSql).not.toContain('AnchorKey');
    expect(batchSql).not.toContain('AnchorMetadata');
  });
});

describe('buildRootDoomedPredicate — dialect-quoted, case-insensitive', () => {
  it('SQL Server brackets the column and lowercases both sides', () => {
    expect(BuildRootDoomedPredicate(GetDialect('sqlserver'), 'app_x')).toBe("LOWER([SchemaName]) = LOWER('app_x')");
  });
  it('PostgreSQL double-quotes the column and lowercases both sides (folded-identifier match)', () => {
    expect(BuildRootDoomedPredicate(GetDialect('postgresql'), 'app_x')).toBe('LOWER("SchemaName") = LOWER(\'app_x\')');
  });
  it('matches regardless of case — the manifest casing finds the PG-folded Entity rows', () => {
    expect(BuildRootDoomedPredicate(GetDialect('postgresql'), '__mj_BizAppsTasks')).toBe('LOWER("SchemaName") = LOWER(\'__mj_BizAppsTasks\')');
  });
  it("escapes a single-quote in the schema name (no injection)", () => {
    expect(BuildRootDoomedPredicate(GetDialect('sqlserver'), "a'b")).toBe("LOWER([SchemaName]) = LOWER('a''b')");
  });
});

describe('buildTeardownBatchScript — per-dialect atomic wrapper', () => {
  it('empty statement list → empty script (no-op)', () => {
    expect(BuildTeardownBatchScript(GetDialect('sqlserver'), [])).toBe('');
    expect(BuildTeardownBatchScript(GetDialect('postgresql'), [])).toBe('');
  });
  it('SQL Server wraps with SET pragmas + BEGIN/COMMIT TRANSACTION', () => {
    const s = BuildTeardownBatchScript(GetDialect('sqlserver'), ['DELETE FROM [__mj].[A] WHERE 1=1']);
    expect(s).toContain('SET QUOTED_IDENTIFIER ON;');
    expect(s).toContain('SET ANSI_NULLS ON;');
    expect(s).toContain('SET XACT_ABORT ON;');
    expect(s).toContain('BEGIN TRANSACTION;');
    expect(s).toContain('COMMIT TRANSACTION;');
  });
  it('PostgreSQL wraps with plain BEGIN/COMMIT and NO SQL-Server pragmas', () => {
    const s = BuildTeardownBatchScript(GetDialect('postgresql'), ['DELETE FROM "__mj"."A" WHERE 1=1']);
    expect(s.startsWith('BEGIN;')).toBe(true);
    expect(s.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(s).not.toContain('QUOTED_IDENTIFIER');
    expect(s).not.toContain('XACT_ABORT');
  });
});
