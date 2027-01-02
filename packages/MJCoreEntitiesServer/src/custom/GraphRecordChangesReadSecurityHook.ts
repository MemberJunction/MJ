import {
    AttachServerSecurityPredicate, EntityInfo, FormatVisibilityNodeKey, GetDataHooks,
    GetServerSecurityPredicates, IMetadataProvider, IsPlatformSQL, LogError, Metadata,
    type PlatformSQL, PostRunViewHook, PreRunViewHook, RegisterDataHook, RegisterPostRunViewProtectedEntity,
    RegisterRecordChangeQueryRowFilter, ResolveVisibility, RunView, RunViewParams, RunViewResult,
    UserInfo, WellKnownUserSource, type RecordChangeQueryRowFilterResult, type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, IsValidUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GraphEngine,
    GetGraphPermissionProvider,
    LoadCoreVisibilityRules,
    PROPOSAL_BLIND_REVIEW_ENTITY,
} from '@memberjunction/core-entities';
import {
    LEARNING_CYCLE_PROPOSALS_ENTITY,
    LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
} from './CanonProposalAndContextReadSecurityHooks';
import {
    EvaluateProposalRelatedRecordChangeRows,
    StripAppliedGraphConceptFromRecordChangePayload,
    type ProposalRelatedRecordChangeInput,
} from './GraphProposalRecordChangesHelper';
import { EntityNamesMatch, ExtractSingleUuidFieldFromFilter, ResolveTargetEntityNameAsync, StripSyntheticFieldsFromRow } from './ArtifactSecurityHookHelpers';
import {
    DoesRunViewQueryProbeRestrictedColumns,
    IsAsciiSqlIdentStart,
    IsAsciiSqlWhitespace,
    IsProtectedHookExemptUser,
    IsProtectedHookSystemUser,
    QuoteSqlColumnForProvider,
    ReadSqlIdentifierAt,
    ResolveProtectedEntityProbeMaxRows,
    SkipSqlWhitespace,
    StripSqlCommentsAndLiteralsVariants,
} from './ProtectedEntityReadHookHelper';
import { BLIND_REVIEW_ACCESS_DENIED_MESSAGE, FilterBlindReviewRecordChangeRows } from './CanonProposalBlindSampleRedactor';
import {
    BuildRecordChangeEntityFieldNamesSet, ExtractConceptEndpointsFromEdgeChangePayloads, ExtractGraphIdsFromRecordChangePayloads,
    ExtractParentIdsFromConceptChangePayloads, ExtractSingleRecordIdFromChange, ReadRecordChangeRowField,
    RECORD_CHANGE_SECURITY_FIELDS, REDACTED_RECORD_CHANGE_ALLOWED_FIELDS, RedactRecordChangeRowByAllowList,
    SanitizeGraphRecordChangeQueryRow, SanitizeNonGraphRecordChangeQueryRow, StripParentNameFromRecordChangePayload,
} from './GraphRecordChangePayloadHelpers';
import {
    BuildRecordChangeEntityPermissionSqlPredicate,
    CanUserReadRecordChangeTargetEntity,
    EnsureRecordChangeSingleRecordReadCheckerRegistered,
    EvaluateRecordChangeTargetAccess,
    IsFastPathSingleUnrestrictedEntityQuery,
    IsRecordChangeReadSecurityExemptUser,
    ProviderHasConfiguredPermissions,
    RECORD_CHANGE_UNIVERSAL_REQUIRED_FIELDS,
    RegisterGraphRecordChangeDelegate,
    SafeGetProviderEntities,
    TargetEntityRequiresRowVerification,
} from './RecordChangesReadSecurityHook';

export { ExtractGraphIdsFromRecordChangePayloads, ExtractSingleRecordIdFromChange, REDACTED_RECORD_CHANGE_ALLOWED_FIELDS };

const RECORD_CHANGES_ENTITY_NAME = 'MJ: Record Changes';

/**
 * Entities whose `MJ: Record Changes` audit rows contain graph-scoped state (link targets,
 * concept text, edge descriptions, graph metadata) and therefore require `Read` permission
 * on the owning graph before a non-admin caller can read those change rows (Finding 298 / D70).
 */
export const GRAPH_SCOPED_RECORD_CHANGE_ENTITIES = [
    'MJ: Graphs',
    'MJ: Graph Concepts',
    'MJ: Graph Edges',
    'MJ: Graph Links',
    'MJ: Graph Scorecard Runs',
    'MJ: Graph Scorecard Measures',
    'MJ: Graph Extraction Evaluation Runs',
    'MJ: Graph Extraction Evaluation Items',
    'MJ: Graph Metric Triggers',
    'MJ: Graph Metric Trigger Events',
    LEARNING_CYCLE_PROPOSALS_ENTITY,
    LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
] as const;

const PROPOSAL_RELATED_RECORD_CHANGE_ENTITY_NAMES: ReadonlySet<string> = new Set([
    LEARNING_CYCLE_PROPOSALS_ENTITY,
    LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
]);

const CHILD_TO_PARENT_GRAPH_TABLE: Readonly<Record<string, { readonly ForeignKeyField: string; readonly ParentEntityName: string }>> = {
    'MJ: Graph Scorecard Measures': { ForeignKeyField: 'ScorecardRunID', ParentEntityName: 'MJ: Graph Scorecard Runs' },
    'MJ: Graph Extraction Evaluation Items': { ForeignKeyField: 'EvaluationRunID', ParentEntityName: 'MJ: Graph Extraction Evaluation Runs' },
};

const REQUIRED_SECURITY_FIELDS = RECORD_CHANGE_SECURITY_FIELDS;

const GLOBAL_KEY_INTERNAL_PARAMS = '__MJ_INTERNAL_GRAPH_RC_SECURITY_PARAMS__';
const GLOBAL_KEY_ORIGINAL_FIELDS = '__MJ_ORIGINAL_GRAPH_RC_FIELDS_BY_PARAMS__';
const GLOBAL_KEY_BLIND_BLOCKED_RC_PARAMS = '__MJ_BLIND_BLOCKED_GRAPH_RC_PARAMS__';
const GLOBAL_KEY_REDACTED_RC_ROWS = '__MJ_C15_REDACTED_RECORD_CHANGE_ROWS__';

const SAFE_RECORD_CHANGE_SQL_KEYWORDS = new Set<string>([
    'and', 'or', 'not', 'in', 'is', 'null', 'like', 'between',
    'lower', 'upper', 'trim', 'ltrim', 'rtrim', 'cast', 'convert',
    'nvarchar', 'varchar', 'char', 'nchar', 'text', 'uuid', 'uniqueidentifier',
    'true', 'false', 'asc', 'desc', 'escape', 'where', 'order', 'by', 'having',
    'group', 'limit', 'offset', 'top', 'distinct', 'fetch', 'next', 'rows', 'only',
]);

function getRedactedRecordChangeRowsSet(): WeakSet<object> {
    const store = GetGlobalObjectStore();
    if (!store) return new WeakSet<object>();
    if (!(store[GLOBAL_KEY_REDACTED_RC_ROWS] instanceof WeakSet)) {
        store[GLOBAL_KEY_REDACTED_RC_ROWS] = new WeakSet<object>();
    }
    return store[GLOBAL_KEY_REDACTED_RC_ROWS] as WeakSet<object>;
}

const FROM_DISALLOWED_ALIAS_KEYWORDS = new Set<string>([
    'where', 'join', 'inner', 'left', 'right', 'full', 'cross', 'outer',
    'natural', 'apply', 'pivot', 'unpivot', 'lateral', 'tablesample',
    'group', 'having', 'order', 'union', 'intersect', 'except',
    'limit', 'offset', 'fetch', 'for', 'option', 'with', 'on', 'using',
    'into', 'set', 'values', 'as',
]);
const ALLOWED_REMAINDER_START_KEYWORDS = new Set<string>([
    'where', 'group', 'having', 'order', 'offset', 'fetch', 'limit',
]);
const PAGINATION_ALLOWED_KEYWORDS = new Set<string>([
    'first', 'next', 'row', 'rows', 'only',
]);

interface ParsedQualifiedSqlName {
    readonly Segments: string[];
    readonly Wildcard: boolean;
    readonly End: number;
}

function parseQualifiedSqlNameAt(
    sql: string,
    pos: number,
    maxSegments: number,
    allowTrailingWildcard: boolean,
): ParsedQualifiedSqlName | null {
    const segments: string[] = [];
    let cursor = SkipSqlWhitespace(sql, pos);
    if (allowTrailingWildcard && cursor < sql.length && sql[cursor] === '*') {
        return { Segments: [], Wildcard: true, End: cursor + 1 };
    }
    const first = ReadSqlIdentifierAt(sql, cursor);
    if (!first) {
        return null;
    }
    segments.push(first.RawLower);
    cursor = first.End;

    while (segments.length < maxSegments) {
        const afterWs = SkipSqlWhitespace(sql, cursor);
        if (afterWs >= sql.length || sql[afterWs] !== '.') {
            break;
        }
        const afterDot = SkipSqlWhitespace(sql, afterWs + 1);
        if (allowTrailingWildcard && afterDot < sql.length && sql[afterDot] === '*') {
            return { Segments: segments, Wildcard: true, End: afterDot + 1 };
        }
        const nextIdent = ReadSqlIdentifierAt(sql, afterDot);
        if (!nextIdent) {
            return null;
        }
        segments.push(nextIdent.RawLower);
        cursor = nextIdent.End;
    }
    return { Segments: segments, Wildcard: false, End: cursor };
}

function isFromTargetBoundary(sql: string, pos: number): boolean {
    if (pos >= sql.length) {
        return true;
    }
    const ch = sql[pos];
    return IsAsciiSqlWhitespace(ch) || ch === ',' || ch === ';';
}

function isSelectItemAllowed(item: string): boolean {
    const qname = parseQualifiedSqlNameAt(item, 0, 3, true);
    if (!qname) {
        return false;
    }
    let pos = SkipSqlWhitespace(item, qname.End);
    if (qname.Wildcard) {
        return qname.Segments.length <= 2 && pos === item.length;
    }
    if (pos === item.length) {
        return true; // Plain column or qualified column (bare restricted columns are redacted per-row)
    }
    // Stripped constant literal alias: `'lit' AS alias` -> `AS alias`
    if (qname.Segments.length === 1 && qname.Segments[0] === 'as' && !item.startsWith('"') && !item.startsWith('[')) {
        const litAlias = ReadSqlIdentifierAt(item, pos);
        return Boolean(litAlias && SkipSqlWhitespace(item, litAlias.End) === item.length);
    }
    // Plain column with optional `[AS] alias`
    const nextToken = ReadSqlIdentifierAt(item, pos);
    if (!nextToken) {
        return false;
    }
    let aliasIdent = nextToken;
    if (!nextToken.Quoted && nextToken.RawLower === 'as') {
        const afterAs = SkipSqlWhitespace(item, nextToken.End);
        const explicitAlias = ReadSqlIdentifierAt(item, afterAs);
        if (!explicitAlias) {
            return false;
        }
        aliasIdent = explicitAlias;
    }
    if (SkipSqlWhitespace(item, aliasIdent.End) !== item.length) {
        return false;
    }
    const srcCol = qname.Segments[qname.Segments.length - 1];
    const aliasCol = aliasIdent.RawLower;
    return aliasCol === srcCol || REDACTED_RECORD_CHANGE_ALLOWED_FIELDS.has(srcCol);
}

function selectListHasRestrictedExpressionOrRename(strippedSql: string, fromIndex: number | null): boolean {
    const rawSelect = fromIndex != null ? strippedSql.slice(0, fromIndex) : strippedSql;
    const selectClause = rawSelect
        .replace(/^\s*SELECT\b(?:\s+(?:ALL|DISTINCT))?(?:\s+TOP\s+(?:\(\s*\d+\s*\)|\d+)(?:\s+PERCENT)?(?:\s+WITH\s+TIES)?)?/i, '')
        .trim();
    if (!selectClause) {
        return false;
    }
    if (selectClause.includes('(') || selectClause.includes(')')) {
        return true;
    }
    for (const rawItem of selectClause.split(',')) {
        const item = rawItem.trim();
        if (!item) {
            continue; // Stripped constant string literal (e.g. SELECT 'uuid' AS EntityID)
        }
        if (!isSelectItemAllowed(item)) {
            return true;
        }
    }
    return false;
}

function findFirstUnquotedFromStart(sql: string, startPos: number): { Start: number; End: number } | null {
    let i = startPos;
    while (i < sql.length) {
        const ch = sql[i];
        if (ch === '[' || ch === '"' || IsAsciiSqlIdentStart(ch)) {
            const ident = ReadSqlIdentifierAt(sql, i);
            if (!ident) {
                return null;
            }
            if (!ident.Quoted && ident.RawLower === 'from') {
                return { Start: ident.Start, End: ident.End };
            }
            i = ident.End;
            continue;
        }
        i++;
    }
    return null;
}

function remainderProbesRestrictedTokens(
    remainder: string,
    tableAlias: string | null,
    tableBaseName: string,
): boolean {
    const firstIdent = ReadSqlIdentifierAt(remainder, 0);
    if (!firstIdent || firstIdent.Quoted || !ALLOWED_REMAINDER_START_KEYWORDS.has(firstIdent.RawLower)) {
        return true;
    }
    if ((firstIdent.RawLower === 'group' || firstIdent.RawLower === 'order')) {
        const byStart = SkipSqlWhitespace(remainder, firstIdent.End);
        const byIdent = ReadSqlIdentifierAt(remainder, byStart);
        if (!byIdent || byIdent.Quoted || byIdent.RawLower !== 'by') {
            return true;
        }
    }

    let clauseMode: 'standard' | 'order_or_group_by' | 'pagination' = 'standard';
    let i = 0;
    while (i < remainder.length) {
        const ch = remainder[i];
        if (IsAsciiSqlWhitespace(ch)) {
            i++;
            continue;
        }
        if (ch === '@') {
            return true;
        }
        if (ch >= '0' && ch <= '9') {
            if (clauseMode === 'order_or_group_by') {
                return true;
            }
            while (i < remainder.length && remainder[i] >= '0' && remainder[i] <= '9') {
                i++;
            }
            continue;
        }
        if (ch === '[' || ch === '"' || IsAsciiSqlIdentStart(ch)) {
            const first = ReadSqlIdentifierAt(remainder, i);
            if (!first) {
                return true;
            }
            const afterFirst = SkipSqlWhitespace(remainder, first.End);
            if (afterFirst < remainder.length && remainder[afterFirst] === '.') {
                if (clauseMode === 'pagination') {
                    return true;
                }
                const afterDot = SkipSqlWhitespace(remainder, afterFirst + 1);
                const col = ReadSqlIdentifierAt(remainder, afterDot);
                if (!col) {
                    return true;
                }
                if (first.RawLower !== tableAlias && first.RawLower !== tableBaseName) {
                    return true;
                }
                if (!REDACTED_RECORD_CHANGE_ALLOWED_FIELDS.has(col.RawLower)) {
                    return true;
                }
                i = col.End;
                continue;
            }

            const raw = first.RawLower;
            if (!first.Quoted) {
                if (raw === 'order' || raw === 'group') {
                    const afterKeyword = SkipSqlWhitespace(remainder, first.End);
                    const nextToken = ReadSqlIdentifierAt(remainder, afterKeyword);
                    if (nextToken && !nextToken.Quoted && nextToken.RawLower === 'by') {
                        clauseMode = 'order_or_group_by';
                        i = nextToken.End;
                        continue;
                    }
                    return true;
                }
                if (raw === 'offset' || raw === 'fetch' || raw === 'limit') {
                    clauseMode = 'pagination';
                    i = first.End;
                    continue;
                }
                if (raw === 'where' || raw === 'having') {
                    clauseMode = 'standard';
                    i = first.End;
                    continue;
                }
                if (clauseMode === 'pagination') {
                    if (!PAGINATION_ALLOWED_KEYWORDS.has(raw)) {
                        return true;
                    }
                    i = first.End;
                    continue;
                }
                if (SAFE_RECORD_CHANGE_SQL_KEYWORDS.has(raw) || REDACTED_RECORD_CHANGE_ALLOWED_FIELDS.has(raw)) {
                    i = first.End;
                    continue;
                }
                return true;
            }
            if (clauseMode === 'pagination' || !REDACTED_RECORD_CHANGE_ALLOWED_FIELDS.has(raw)) {
                return true;
            }
            i = first.End;
            continue;
        }
        if (clauseMode === 'pagination') {
            return true;
        }
        i++;
    }
    return false;
}

function doesSingleSqlVariantProbeRestrictedColumns(stripped: string): boolean {
    let trimmed = stripped.trim();
    if (trimmed.endsWith(';')) {
        trimmed = trimmed.slice(0, -1).trim();
    }
    if (!trimmed) {
        return false;
    }
    if (trimmed.includes(';')) {
        return true;
    }
    const leadingIdent = ReadSqlIdentifierAt(trimmed, 0);
    if (!leadingIdent || leadingIdent.Quoted || leadingIdent.RawLower !== 'select') {
        return true;
    }
    const fromSpan = findFirstUnquotedFromStart(trimmed, leadingIdent.End);
    if (selectListHasRestrictedExpressionOrRename(trimmed, fromSpan ? fromSpan.Start : null)) {
        return true;
    }
    if (!fromSpan) {
        return false;
    }
    const afterFrom = trimmed.slice(fromSpan.End).trim();
    const tableTarget = parseQualifiedSqlNameAt(afterFrom, 0, 3, false);
    if (!tableTarget || !isFromTargetBoundary(afterFrom, tableTarget.End)) {
        return true;
    }
    const tableBaseName = tableTarget.Segments[tableTarget.Segments.length - 1];
    let remPos = SkipSqlWhitespace(afterFrom, tableTarget.End);

    let tableAlias: string | null = null;
    const maybeAliasOrKeyword = ReadSqlIdentifierAt(afterFrom, remPos);
    if (maybeAliasOrKeyword && isFromTargetBoundary(afterFrom, maybeAliasOrKeyword.End)) {
        if (!maybeAliasOrKeyword.Quoted && maybeAliasOrKeyword.RawLower === 'as') {
            const afterAs = SkipSqlWhitespace(afterFrom, maybeAliasOrKeyword.End);
            const explicitAlias = ReadSqlIdentifierAt(afterFrom, afterAs);
            if (!explicitAlias || !isFromTargetBoundary(afterFrom, explicitAlias.End)) {
                return true;
            }
            tableAlias = explicitAlias.RawLower;
            remPos = SkipSqlWhitespace(afterFrom, explicitAlias.End);
        } else if (maybeAliasOrKeyword.Quoted || !FROM_DISALLOWED_ALIAS_KEYWORDS.has(maybeAliasOrKeyword.RawLower)) {
            tableAlias = maybeAliasOrKeyword.RawLower;
            remPos = SkipSqlWhitespace(afterFrom, maybeAliasOrKeyword.End);
        }
    }

    const remainder = afterFrom.slice(remPos).trim();
    if (remainder.length === 0) {
        return false;
    }
    return remainderProbesRestrictedTokens(remainder, tableAlias, tableBaseName);
}

/**
 * Returns `true` when `params` filters, searches, views, or sorts `MJ: Record Changes` on any
 * column outside {@link REDACTED_RECORD_CHANGE_ALLOWED_FIELDS} (such as `FullRecordJSON`,
 * `ChangesJSON`, `ChangesDescription`, `Comments`, `User`, or `Entity`), where retaining
 * `Redacted` rows would create an existence oracle (Finding 1258 / C15).
 */
export function DoesRecordChangeQueryProbeRestrictedColumns(params: RunViewParams): boolean {
    return DoesRunViewQueryProbeRestrictedColumns(params, REDACTED_RECORD_CHANGE_ALLOWED_FIELDS);
}

/**
 * Returns `true` when a saved SQL query over `MJ: Record Changes` filters, joins, `CROSS APPLY`s,
 * `PIVOT`s, subqueries, paginates with expressions, groups, sorts (including positional
 * `ORDER BY <ordinal>` / `GROUP BY <ordinal>`), computes `SELECT`-list functions/expressions, or
 * renames a restricted column to an alias outside {@link REDACTED_RECORD_CHANGE_ALLOWED_FIELDS},
 * where retaining `Redacted` rows would turn the query into an existence or sort oracle (Finding
 * 1258 / C15). Evaluated under both PostgreSQL nested and T-SQL non-nested block-comment rules.
 */
export function DoesRecordChangeSqlProbeRestrictedColumns(sql: string): boolean {
    if (typeof sql !== 'string' || sql.trim().length === 0) {
        return false;
    }
    return StripSqlCommentsAndLiteralsVariants(sql).some((stripped) =>
        doesSingleSqlVariantProbeRestrictedColumns(stripped),
    );
}

function getInternalParamsSet(): WeakSet<object> {
    const store = GetGlobalObjectStore();
    if (!store) return new WeakSet<object>();
    if (!(store[GLOBAL_KEY_INTERNAL_PARAMS] instanceof WeakSet)) store[GLOBAL_KEY_INTERNAL_PARAMS] = new WeakSet<object>();
    return store[GLOBAL_KEY_INTERNAL_PARAMS] as WeakSet<object>;
}

function getBlindBlockedRecordChangesSet(): WeakSet<RunViewParams> {
    const store = GetGlobalObjectStore();
    if (!store) return new WeakSet<RunViewParams>();
    if (!(store[GLOBAL_KEY_BLIND_BLOCKED_RC_PARAMS] instanceof WeakSet)) store[GLOBAL_KEY_BLIND_BLOCKED_RC_PARAMS] = new WeakSet<RunViewParams>();
    return store[GLOBAL_KEY_BLIND_BLOCKED_RC_PARAMS] as WeakSet<RunViewParams>;
}

function getOriginalFieldsMap(): WeakMap<RunViewParams, string[]> {
    const store = GetGlobalObjectStore();
    if (!store) return new WeakMap<RunViewParams, string[]>();
    if (!(store[GLOBAL_KEY_ORIGINAL_FIELDS] instanceof WeakMap)) store[GLOBAL_KEY_ORIGINAL_FIELDS] = new WeakMap<RunViewParams, string[]>();
    return store[GLOBAL_KEY_ORIGINAL_FIELDS] as WeakMap<RunViewParams, string[]>;
}

function resolveProvider(hookProvider: IMetadataProvider | undefined, contextUser: UserInfo | undefined): IMetadataProvider | null {
    return (
        hookProvider ??
        contextUser?.OwningProvider ??
        Metadata.Provider ?? // global-provider-ok: fallback when provider is not attached to user
        null
    );
}

function isExemptUser(user: UserInfo | undefined): boolean {
    return IsRecordChangeReadSecurityExemptUser(user);
}

interface GraphScopedEntityIndex {
    readonly GraphsEntityID: string | null;
    readonly ConceptsEntityID: string | null;
    readonly EdgesEntityID: string | null;
    readonly ByEntityId: UUIDMap<EntityInfo>;
}

function buildGraphScopedEntityIndex(provider: IMetadataProvider): GraphScopedEntityIndex {
    const byId = new UUIDMap<EntityInfo>();
    let graphsEntityId: string | null = null;
    let conceptsEntityId: string | null = null;
    let edgesEntityId: string | null = null;
    for (const name of GRAPH_SCOPED_RECORD_CHANGE_ENTITIES) {
        const ent = provider.EntityByName(name);
        if (ent) {
            byId.Set(ent.ID, ent);
            if (name === 'MJ: Graphs') {
                graphsEntityId = ent.ID;
            } else if (name === 'MJ: Graph Concepts') {
                conceptsEntityId = ent.ID;
            } else if (name === 'MJ: Graph Edges') {
                edgesEntityId = ent.ID;
            }
        }
    }
    return { GraphsEntityID: graphsEntityId, ConceptsEntityID: conceptsEntityId, EdgesEntityID: edgesEntityId, ByEntityId: byId };
}

async function loadUserReadableGraphIds(
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    if (!provider.EntityByName('MJ: Graph Permissions')) {
        return new UUIDSet();
    }
    try {
        const permProvider = GetGraphPermissionProvider();
        const resources = await permProvider.GetUserResources(user, 'Graphs', provider);
        return new UUIDSet(resources.filter((r) => r.Actions.includes('Read')).map((r) => r.ResourceID));
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphRecordChangesReadSecurityHook: failed loading graph permissions for user '${user.ID}': ${msg}`);
        return new UUIDSet();
    }
}

async function lookupLiveEdgeConceptEndpoints(
    edgeRecordIds: readonly string[],
    conceptsEntityId: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<UUIDMap<{ Found: boolean; ConceptIds: string[]; UpdatedAtMs: number | null }>> {
    const out = new UUIDMap<{ Found: boolean; ConceptIds: string[]; UpdatedAtMs: number | null }>();
    const unique = Array.from(new Set(edgeRecordIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return out;
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
    const params: RunViewParams = {
        EntityName: 'MJ: Graph Edges',
        ExtraFilter: `${QuoteSqlColumnForProvider(provider, 'ID')} IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        Fields: ['ID', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID', '__mj_UpdatedAt'],
        ResultType: 'simple',
        BypassCache: true,
    };
    getInternalParamsSet().add(params);
    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(params, systemUser);
        if (!res.Success) {
            // Finding 437: always log failed live edge lookup (never silently return empty).
            LogError(`GraphRecordChangesReadSecurityHook: live edge endpoint lookup failed; failing closed: ${res.ErrorMessage ?? 'unknown error'}`);
            return out;
        }
        if (Array.isArray(res.Results)) {
            for (const row of res.Results) {
                const edgeId = typeof row['ID'] === 'string' ? row['ID'].trim() : '';
                if (!edgeId) {
                    continue;
                }
                const cids: string[] = [];
                const srcEntity = row['SourceEntityID'];
                const srcRec = row['SourceRecordID'];
                const tgtEntity = row['TargetEntityID'];
                const tgtRec = row['TargetRecordID'];
                if (typeof srcEntity === 'string' && UUIDsEqual(srcEntity, conceptsEntityId) && typeof srcRec === 'string' && srcRec.trim().length > 0) {
                    cids.push(srcRec.trim());
                }
                if (typeof tgtEntity === 'string' && UUIDsEqual(tgtEntity, conceptsEntityId) && typeof tgtRec === 'string' && tgtRec.trim().length > 0) {
                    cids.push(tgtRec.trim());
                }
                const rawUpdated = row['__mj_UpdatedAt'];
                const updatedAtMs = rawUpdated instanceof Date
                    ? rawUpdated.getTime()
                    : typeof rawUpdated === 'string' && rawUpdated.trim().length > 0
                        ? Date.parse(rawUpdated)
                        : Number.NaN;
                out.Set(edgeId, {
                    Found: true,
                    ConceptIds: cids,
                    UpdatedAtMs: Number.isNaN(updatedAtMs) ? null : updatedAtMs,
                });
            }
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphRecordChangesReadSecurityHook: live edge endpoint lookup failed; failing closed: ${msg}`);
    }
    return out;
}

async function lookupLiveGraphIdsByRecordIds(
    entity: EntityInfo,
    recordIds: readonly string[],
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<UUIDMap<string>> {
    const out = new UUIDMap<string>();
    const unique = Array.from(new Set(recordIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return out;
    }
    const pkName = entity.FirstPrimaryKey?.Name; // first-pk-ok: Graph entities all use single GUID PK 'ID'
    if (!pkName) {
        return out;
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
    const childParentSpec = CHILD_TO_PARENT_GRAPH_TABLE[entity.Name];
    if (childParentSpec) {
        // Resolve child evidence rows (e.g. Scorecard Measures, Extraction Evaluation Items) via parent run's GraphID (A55).
        const childParams: RunViewParams = {
            EntityName: entity.Name,
            ExtraFilter: `${QuoteSqlColumnForProvider(provider, pkName)} IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: [pkName, childParentSpec.ForeignKeyField],
            ResultType: 'simple',
            BypassCache: true,
        };
        getInternalParamsSet().add(childParams);
        try {
            const childRes = await RunView.FromMetadataProvider(provider).RunView<Record<string, string | null>>(childParams, systemUser);
            if (!childRes.Success || !Array.isArray(childRes.Results)) {
                return out;
            }
            const parentIds: string[] = [];
            const parentIdByChild = new UUIDMap<string>();
            for (const row of childRes.Results) {
                const cid = row[pkName];
                const pid = row[childParentSpec.ForeignKeyField];
                if (typeof cid === 'string' && typeof pid === 'string' && pid.trim().length > 0) {
                    parentIdByChild.Set(cid, pid.trim());
                    parentIds.push(pid.trim());
                }
            }
            const uniqueParents = Array.from(new Set(parentIds));
            if (uniqueParents.length === 0) {
                return out;
            }
            const parentParams: RunViewParams = {
                EntityName: childParentSpec.ParentEntityName,
                ExtraFilter: `${QuoteSqlColumnForProvider(provider, 'ID')} IN (${uniqueParents.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                Fields: ['ID', 'GraphID'],
                ResultType: 'simple',
                BypassCache: true,
            };
            getInternalParamsSet().add(parentParams);
            const parentRes = await RunView.FromMetadataProvider(provider).RunView<Record<string, string | null>>(parentParams, systemUser);
            if (parentRes.Success && Array.isArray(parentRes.Results)) {
                const graphByParent = new UUIDMap<string>();
                for (const row of parentRes.Results) {
                    if (typeof row['ID'] === 'string' && typeof row['GraphID'] === 'string' && row['GraphID'].trim().length > 0) {
                        graphByParent.Set(row['ID'], row['GraphID'].trim());
                    }
                }
                for (const [cid, pid] of parentIdByChild) {
                    const gid = graphByParent.Get(pid);
                    if (gid) {
                        out.Set(cid, gid);
                    }
                }
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphRecordChangesReadSecurityHook: live parent GraphID lookup failed for '${entity.Name}': ${msg}`);
        }
        return out;
    }
    const params: RunViewParams = {
        EntityName: entity.Name,
        ExtraFilter: `${QuoteSqlColumnForProvider(provider, pkName)} IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        Fields: [pkName, 'GraphID'],
        ResultType: 'simple',
        BypassCache: true,
    };
    getInternalParamsSet().add(params);
    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<Record<string, string | null>>(params, systemUser);
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                const recId = row[pkName];
                const graphId = row['GraphID'];
                if (typeof recId === 'string' && typeof graphId === 'string' && graphId.trim().length > 0) {
                    out.Set(recId, graphId.trim());
                }
            }
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphRecordChangesReadSecurityHook: live GraphID lookup failed for '${entity.Name}': ${msg}`);
    }
    return out;
}

interface RecordChangeVisibilityEvaluation {
    readonly Denied: Set<number>;
    readonly Redacted: Set<number>;
    readonly StripParentFromPayload: Set<number>;
    readonly StripAppliedConceptFromPayload: Set<number>;
}

/**
 * Evaluates which rows in `rows` (`MJ: Record Changes` rows) belong to a graph-scoped entity
 * and fail either the caller's per-graph `Read` check (Finding 298) OR — for `MJ: Graph Concepts`
 * rows — core `ResolveVisibility` (Finding 375: drop when `Hidden`, strip `FullRecordJSON` /
 * `ChangesJSON` / `ChangesDescription` when `Redacted`).
 */
async function evaluateGraphRecordChangeRows(
    rows: readonly unknown[],
    index: GraphScopedEntityIndex,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<RecordChangeVisibilityEvaluation> {
    const graphRows: Array<{
        RowIndex: number;
        Entity: EntityInfo;
        RecordId: string | null;
        GraphIds: string[];
    }> = [];
    const proposalVerdictItems: ProposalRelatedRecordChangeInput[] = [];

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const entityId = String(ReadRecordChangeRowField(row, 'EntityID') ?? '').trim();
        if (!entityId) {
            continue;
        }
        const entity = index.ByEntityId.Get(entityId);
        if (!entity) {
            continue;
        }
        const rawRecordId = ReadRecordChangeRowField(row, 'RecordID');
        const recordId = ExtractSingleRecordIdFromChange(entity, typeof rawRecordId === 'string' ? rawRecordId : null);
        if (PROPOSAL_RELATED_RECORD_CHANGE_ENTITY_NAMES.has(entity.Name)) {
            proposalVerdictItems.push({
                RowIndex: i,
                EntityName: entity.Name,
                RecordId: recordId,
                RawRow: row,
            });
            // Also extract any GraphID values directly present in payloads so admin deny lookups cover them
            const fullJson = ReadRecordChangeRowField(row, 'FullRecordJSON');
            const changesJson = ReadRecordChangeRowField(row, 'ChangesJSON');
            const directGraphs = ExtractGraphIdsFromRecordChangePayloads(
                typeof fullJson === 'string' ? fullJson : null,
                typeof changesJson === 'string' ? changesJson : null,
            );
            if (directGraphs.length > 0) {
                graphRows.push({ RowIndex: i, Entity: entity, RecordId: recordId, GraphIds: directGraphs });
            }
            continue;
        }
        let graphIds: string[] = [];
        if (index.GraphsEntityID && UUIDsEqual(entity.ID, index.GraphsEntityID)) {
            if (recordId) {
                graphIds = [recordId];
            }
        } else {
            const fullJson = ReadRecordChangeRowField(row, 'FullRecordJSON');
            const changesJson = ReadRecordChangeRowField(row, 'ChangesJSON');
            graphIds = ExtractGraphIdsFromRecordChangePayloads(
                typeof fullJson === 'string' ? fullJson : null,
                typeof changesJson === 'string' ? changesJson : null,
            );
        }
        graphRows.push({ RowIndex: i, Entity: entity, RecordId: recordId, GraphIds: graphIds });
    }

    if (graphRows.length === 0 && proposalVerdictItems.length === 0) {
        return {
            Denied: new Set<number>(),
            Redacted: new Set<number>(),
            StripParentFromPayload: new Set<number>(),
            StripAppliedConceptFromPayload: new Set<number>(),
        };
    }

    // Batch live lookups for any non-Graph rows whose JSON payloads omitted GraphID
    const missingByEntity = new UUIDMap<{ Entity: EntityInfo; RecordIds: string[] }>();
    for (const item of graphRows) {
        if (
            !PROPOSAL_RELATED_RECORD_CHANGE_ENTITY_NAMES.has(item.Entity.Name) &&
            item.GraphIds.length === 0 &&
            item.RecordId &&
            (!index.GraphsEntityID || !UUIDsEqual(item.Entity.ID, index.GraphsEntityID))
        ) {
            const bucket = missingByEntity.Get(item.Entity.ID) ?? { Entity: item.Entity, RecordIds: [] };
            bucket.RecordIds.push(item.RecordId);
            missingByEntity.Set(item.Entity.ID, bucket);
        }
    }
    const liveGraphByEntityAndRecord = new UUIDMap<UUIDMap<string>>();
    for (const [entityId, bucket] of missingByEntity) {
        liveGraphByEntityAndRecord.Set(
            entityId,
            await lookupLiveGraphIdsByRecordIds(bucket.Entity, bucket.RecordIds, provider, user),
        );
    }

    // Finding 385: resolve all distinct graph IDs in ONE batched permission read per request.
    const allDistinctGraphIds = new UUIDSet();
    for (const item of graphRows) {
        for (const gid of item.GraphIds) {
            allDistinctGraphIds.Add(gid);
        }
        if (item.GraphIds.length === 0 && item.RecordId) {
            const liveGraphId = liveGraphByEntityAndRecord.Get(item.Entity.ID)?.Get(item.RecordId);
            if (liveGraphId) {
                allDistinctGraphIds.Add(liveGraphId);
            }
        }
    }
    // Finding 400: NEVER skip concept/edge visibility for holders of Graph: Approve Edges
    // (which includes the Developer role). Owner and system user are already exempt via isExemptUser();
    // every other reader must pass ResolveVisibility for concept and edge change history.
    const isAdminRole = GraphEngine.Instance.IsGraphAdminUser(user);
    const readableGraphIds = isAdminRole ? null : await loadUserReadableGraphIds(user, provider);
    let adminDeniedGraphs: UUIDSet | null = null;
    if (isAdminRole && allDistinctGraphIds.Size > 0) {
        if (!provider.EntityByName('MJ: Graph Permissions')) {
            adminDeniedGraphs = new UUIDSet();
        } else {
            try {
                const permProvider = GetGraphPermissionProvider();
                adminDeniedGraphs = await permProvider.GetDirectUserDeniedGraphIds(user, Array.from(allDistinctGraphIds), provider);
            } catch (err: unknown) {
                LogError(`GraphRecordChangesReadSecurityHook: failed checking admin graph denies for '${user.ID}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
                adminDeniedGraphs = new UUIDSet(Array.from(allDistinctGraphIds));
            }
        }
    }
    const checkedAdminGraphs = new UUIDSet(Array.from(allDistinctGraphIds));
    const canReadGraph = async (graphId: string): Promise<boolean> => {
        if (readableGraphIds !== null) {
            return readableGraphIds.Has(graphId);
        }
        if (isAdminRole && !checkedAdminGraphs.Has(graphId) && provider.EntityByName('MJ: Graph Permissions')) {
            checkedAdminGraphs.Add(graphId);
            try {
                const permProvider = GetGraphPermissionProvider();
                const extraDenied = await permProvider.GetDirectUserDeniedGraphIds(user, [graphId], provider);
                if (!adminDeniedGraphs) {
                    adminDeniedGraphs = new UUIDSet();
                }
                for (const id of extraDenied) {
                    adminDeniedGraphs.Add(id);
                }
            } catch (err: unknown) {
                LogError(`GraphRecordChangesReadSecurityHook: failed checking admin graph deny for '${graphId}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
                if (!adminDeniedGraphs) adminDeniedGraphs = new UUIDSet();
                adminDeniedGraphs.Add(graphId);
            }
        }
        return adminDeniedGraphs ? !adminDeniedGraphs.Has(graphId) : true;
    };

    const denied = new Set<number>();
    const redacted = new Set<number>();
    const survivingConceptRows: Array<{ RowIndex: number; RecordId: string }> = [];
    const survivingEdgeRows: Array<{ RowIndex: number; ConceptIds: string[]; ParseError: boolean }> = [];
    const edgesNeedingLiveLookup: Array<{ RowIndex: number; RecordId: string | null; ExistingConceptIds: string[] }> = [];

    for (const item of graphRows) {
        if (PROPOSAL_RELATED_RECORD_CHANGE_ENTITY_NAMES.has(item.Entity.Name)) {
            continue;
        }
        let effectiveGraphIds = item.GraphIds;
        if (effectiveGraphIds.length === 0 && item.RecordId) {
            const liveGraphId = liveGraphByEntityAndRecord.Get(item.Entity.ID)?.Get(item.RecordId);
            if (liveGraphId) {
                effectiveGraphIds = [liveGraphId];
            }
        }
        // Fail closed: if GraphID cannot be established OR any referenced graph is unreadable, drop row.
        let allReadable = effectiveGraphIds.length > 0;
        if (allReadable) {
            for (const gid of effectiveGraphIds) {
                if (!(await canReadGraph(gid))) {
                    allReadable = false;
                    break;
                }
            }
        }
        if (!allReadable) {
            denied.add(item.RowIndex);
            continue;
        }
        if (index.ConceptsEntityID && UUIDsEqual(item.Entity.ID, index.ConceptsEntityID)) {
            if (!item.RecordId) {
                denied.add(item.RowIndex);
            } else {
                survivingConceptRows.push({ RowIndex: item.RowIndex, RecordId: item.RecordId });
            }
        } else if (index.EdgesEntityID && index.ConceptsEntityID && UUIDsEqual(item.Entity.ID, index.EdgesEntityID)) {
            // Findings 397 & 411: check concept endpoint visibility for MJ: Graph Edges change rows so
            // edge Descriptions/Attributes never quote a Hidden or Redacted concept's name. When the
            // change payload omits either endpoint's EntityID, look up the live edge (failing closed
            // if the edge no longer exists or cannot be resolved).
            const rawRow = rows[item.RowIndex];
            const fullJson = ReadRecordChangeRowField(rawRow, 'FullRecordJSON');
            const changesJson = ReadRecordChangeRowField(rawRow, 'ChangesJSON');
            const epInfo = ExtractConceptEndpointsFromEdgeChangePayloads(
                typeof fullJson === 'string' ? fullJson : null,
                typeof changesJson === 'string' ? changesJson : null,
                index.ConceptsEntityID,
            );
            if (epInfo.ParseError) {
                survivingEdgeRows.push({
                    RowIndex: item.RowIndex,
                    ConceptIds: epInfo.ConceptIds,
                    ParseError: true,
                });
            } else if (!epInfo.HasBothEndpointEntities) {
                edgesNeedingLiveLookup.push({
                    RowIndex: item.RowIndex,
                    RecordId: item.RecordId,
                    ExistingConceptIds: epInfo.ConceptIds,
                });
            } else if (epInfo.ConceptIds.length > 0) {
                survivingEdgeRows.push({
                    RowIndex: item.RowIndex,
                    ConceptIds: epInfo.ConceptIds,
                    ParseError: false,
                });
            }
        }
    }

    if (edgesNeedingLiveLookup.length > 0 && index.ConceptsEntityID) {
        const lookupIds = edgesNeedingLiveLookup
            .map((e) => e.RecordId)
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
        const liveEdgeEndpoints = await lookupLiveEdgeConceptEndpoints(lookupIds, index.ConceptsEntityID, provider, user);
        for (const pending of edgesNeedingLiveLookup) {
            if (!pending.RecordId) {
                denied.add(pending.RowIndex);
                continue;
            }
            const live = liveEdgeEndpoints.Get(pending.RecordId);
            if (!live || !live.Found) {
                // Fail closed: change payload omitted endpoints and live edge could not be resolved.
                denied.add(pending.RowIndex);
                continue;
            }
            // Findings 437 & 446: an endpoint-less edge change row MUST carry a valid ChangedAt timestamp
            // so we can verify the live edge was not re-pointed after this change row was recorded.
            // If ChangedAt is missing or unparseable, OR if the live edge was modified after ChangedAt,
            // fail closed and deny (never fall through to checking current endpoints without ChangedAt).
            const rawChangedAt = ReadRecordChangeRowField(rows[pending.RowIndex], 'ChangedAt');
            const changedAtMs = rawChangedAt instanceof Date
                ? rawChangedAt.getTime()
                : typeof rawChangedAt === 'string' && rawChangedAt.trim().length > 0
                    ? Date.parse(rawChangedAt)
                    : Number.NaN;
            if (Number.isNaN(changedAtMs)) {
                denied.add(pending.RowIndex);
                continue;
            }
            if (live.UpdatedAtMs != null && live.UpdatedAtMs > changedAtMs + 1000) {
                denied.add(pending.RowIndex);
                continue;
            }
            const mergedIds = Array.from(new Set([...pending.ExistingConceptIds, ...live.ConceptIds]));
            if (mergedIds.length > 0) {
                survivingEdgeRows.push({
                    RowIndex: pending.RowIndex,
                    ConceptIds: mergedIds,
                    ParseError: false,
                });
            }
        }
    }

    // Findings 375, 394 & 397: resolve provenance/source visibility for surviving concept change rows,
    // ParentIDs referenced in Allowed concept payloads, AND concept endpoints referenced in surviving
    // edge change rows in ONE batched ResolveVisibility call.
    const stripParentFromPayload = new Set<number>();
    if ((survivingConceptRows.length > 0 || survivingEdgeRows.length > 0) && index.ConceptsEntityID) {
        LoadCoreVisibilityRules();
        const refs: VisibilityNodeRef[] = [];
        const seenConceptIds = new Set<string>();
        const addRef = (id: string): void => {
            const norm = id.toLowerCase();
            if (!seenConceptIds.has(norm)) {
                seenConceptIds.add(norm);
                refs.push({
                    EntityName: 'MJ: Graph Concepts',
                    EntityID: index.ConceptsEntityID!,
                    RecordID: id,
                });
            }
        };
        const parentInfoByRowIndex = new Map<number, { ParentIds: string[]; ParseError: boolean }>();
        for (const entry of survivingConceptRows) {
            addRef(entry.RecordId);
            const rawRow = rows[entry.RowIndex];
            const fullJson = ReadRecordChangeRowField(rawRow, 'FullRecordJSON');
            const changesJson = ReadRecordChangeRowField(rawRow, 'ChangesJSON');
            const pInfo = ExtractParentIdsFromConceptChangePayloads(
                typeof fullJson === 'string' ? fullJson : null,
                typeof changesJson === 'string' ? changesJson : null,
            );
            parentInfoByRowIndex.set(entry.RowIndex, pInfo);
            for (const pid of pInfo.ParentIds) {
                addRef(pid);
            }
        }
        for (const edgeEntry of survivingEdgeRows) {
            for (const cid of edgeEntry.ConceptIds) {
                addRef(cid);
            }
        }
        const decisions =
            refs.length > 0
                ? await ResolveVisibility(refs, user, {
                      Provider: provider,
                      Caller: 'GraphRecordChangesReadSecurityHook',
                  })
                : new Map();
        const outcomeOf = (id: string) =>
            decisions.get(
                FormatVisibilityNodeKey(
                    { EntityName: 'MJ: Graph Concepts', EntityID: index.ConceptsEntityID!, RecordID: id },
                    provider,
                ),
            )?.Outcome;

        for (const entry of survivingConceptRows) {
            const outcome = outcomeOf(entry.RecordId);
            if (!outcome || outcome === 'Hidden') {
                denied.add(entry.RowIndex);
            } else if (outcome === 'Redacted') {
                redacted.add(entry.RowIndex);
            } else {
                const pInfo = parentInfoByRowIndex.get(entry.RowIndex);
                if (pInfo && (pInfo.ParseError || pInfo.ParentIds.some((pid) => outcomeOf(pid) !== 'Allowed'))) {
                    stripParentFromPayload.add(entry.RowIndex);
                }
            }
        }
        for (const edgeEntry of survivingEdgeRows) {
            if (edgeEntry.ParseError) {
                denied.add(edgeEntry.RowIndex);
                continue;
            }
            let hasRedacted = false;
            let hasHidden = false;
            for (const cid of edgeEntry.ConceptIds) {
                const outcome = outcomeOf(cid);
                if (!outcome || outcome === 'Hidden') {
                    hasHidden = true;
                    break;
                }
                if (outcome === 'Redacted') {
                    hasRedacted = true;
                }
            }
            if (hasHidden) {
                denied.add(edgeEntry.RowIndex);
            } else if (hasRedacted) {
                redacted.add(edgeEntry.RowIndex);
            }
        }
    }

    // Decision C15 / Finding 1258: evaluate proposal and proposal-source rows.
    const c15Eval = await EvaluateProposalRelatedRecordChangeRows(
        proposalVerdictItems,
        user,
        provider,
        (p) => getInternalParamsSet().add(p),
    );
    for (const idx of c15Eval.Denied) denied.add(idx);
    for (const idx of c15Eval.Redacted) redacted.add(idx);

    return {
        Denied: denied,
        Redacted: redacted,
        StripParentFromPayload: stripParentFromPayload,
        StripAppliedConceptFromPayload: c15Eval.StripAppliedConceptFromPayload,
    };
}

/**
 * Server-side `PreRunView` hook for `MJ: Record Changes` (Finding 298).
 * Ensures `EntityID`, `RecordID`, `FullRecordJSON`, and `ChangesJSON` are projected when a
 * non-admin caller specifies a narrow `Fields` list, so `PostRunView` can filter graph-scoped
 * change history without mutating the caller's requested shape afterward.
 */
export const GraphRecordChangesPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewParams> => {
    if (!params || !contextUser || getInternalParamsSet().has(params) || IsProtectedHookSystemUser(contextUser)) {
        return params;
    }
    const provider = resolveProvider(hookProvider, contextUser);
    if (!provider || provider.ProviderType !== 'Database') {
        return params;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, RECORD_CHANGES_ENTITY_NAME, provider)) {
        return params;
    }
    // Decision A50 (Findings 752, 771 & 810): block any Record Changes query explicitly targeting the
    // server-only blind review entity via clean neutralization (never throwing out of PreRunView),
    // AND unconditionally exclude blind-review rows in SQL for EVERY non-system caller (including
    // Owner and count_only / ChangesJSON probes!).
    const blindEntity = provider.EntityByName(PROPOSAL_BLIND_REVIEW_ENTITY);
    const filteredEntityId = ExtractSingleUuidFieldFromFilter(params.ExtraFilter, 'EntityID');
    if (blindEntity && filteredEntityId && UUIDsEqual(filteredEntityId, blindEntity.ID)) {
        const blocked: RunViewParams = { ...params, ExtraFilter: '1 = 0', MaxRows: 0, BypassCache: true };
        getBlindBlockedRecordChangesSet().add(blocked);
        return blocked;
    }
    let updatedParams: RunViewParams = { ...params };
    if (blindEntity) {
        const entityIdCol = QuoteSqlColumnForProvider(provider, 'EntityID');
        const excludeBlindClause = `(${entityIdCol} <> '${EscapeSQLString(blindEntity.ID)}')`;
        updatedParams = AttachServerSecurityPredicate(updatedParams, excludeBlindClause);
    }

    const isExemptOwner = isExemptUser(contextUser);
    if (!isExemptOwner) {
        const permPredicate = BuildRecordChangeEntityPermissionSqlPredicate(updatedParams, contextUser, provider);
        if (permPredicate) {
            updatedParams = AttachServerSecurityPredicate(updatedParams, permPredicate);
        }
    }

    if (!Array.isArray(updatedParams.Fields) || updatedParams.Fields.length === 0 || updatedParams.ResultType === 'count_only') {
        return updatedParams;
    }
    if (isExemptOwner) {
        // Owner only needs EntityID projected when blindEntity exists so PostRunView can drop any stray blind-review rows.
        if (!blindEntity || filteredEntityId) {
            return updatedParams;
        }
        const existingLower = new Set(updatedParams.Fields.map((f) => f.trim().toLowerCase()));
        if (existingLower.has('entityid')) {
            return updatedParams;
        }
        getOriginalFieldsMap().set(updatedParams, [...updatedParams.Fields]);
        updatedParams.Fields = [...updatedParams.Fields, 'EntityID'];
        return updatedParams;
    }

    const index = buildGraphScopedEntityIndex(provider);
    if (IsFastPathSingleUnrestrictedEntityQuery(updatedParams, contextUser, provider, new UUIDSet(index.ByEntityId.Keys()))) {
        // Finding 367: skip projecting extra columns when ExtraFilter explicitly targets a single
        // readable, unrestricted, non-graph EntityID (zero overhead for ordinary entity queries).
        return updatedParams;
    }

    const requiredFields: readonly string[] =
        filteredEntityId && !index.ByEntityId.Has(filteredEntityId)
            ? RECORD_CHANGE_UNIVERSAL_REQUIRED_FIELDS
            : REQUIRED_SECURITY_FIELDS;
    const existingLower = new Set(updatedParams.Fields.map((f) => f.trim().toLowerCase()));
    const missing = requiredFields.filter((f) => !existingLower.has(f.toLowerCase()));
    if (missing.length === 0) {
        return updatedParams;
    }
    getOriginalFieldsMap().set(updatedParams, [...updatedParams.Fields]);
    updatedParams.Fields = [...updatedParams.Fields, ...missing];
    return updatedParams;
};

/**
 * Server-side `PostRunView` hook for `MJ: Record Changes` (Findings 298 & 752 / Decision A50).
 * Filters out change-history rows for `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edges`, and
 * `MJ: Graph Links` whenever the caller lacks `Read` permission on the owning graph (including
 * `count_only` queries), AND drops any `MJ: AI Agent Proposal Blind Reviews` audit rows for ALL
 * non-system callers (including `Owner`). Never mutates `results.Results` in place.
 */
export const GraphRecordChangesPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewResult> => {
    const originalFieldsMap = getOriginalFieldsMap();
    const originalFields = originalFieldsMap.get(params);
    originalFieldsMap.delete(params);

    if (params && getBlindBlockedRecordChangesSet().has(params)) {
        getBlindBlockedRecordChangesSet().delete(params);
        return {
            ...results,
            Success: false,
            ErrorMessage: BLIND_REVIEW_ACCESS_DENIED_MESSAGE,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
        };
    }

    if (!results?.Success || getInternalParamsSet().has(params)) {
        return results;
    }

    const provider = resolveProvider(hookProvider, contextUser);
    if (!provider || provider.ProviderType !== 'Database') {
        return results;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, RECORD_CHANGES_ENTITY_NAME, provider)) {
        return results;
    }
    if (!contextUser) {
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    if (isExemptUser(contextUser)) {
        return await filterExemptBlindReviewRecordChanges(params, results, contextUser, provider, originalFields);
    }

    const index = buildGraphScopedEntityIndex(provider);
    const graphEntityIds = new UUIDSet(index.ByEntityId.Keys());
    const fastPathSingleUnrestricted = IsFastPathSingleUnrestrictedEntityQuery(params, contextUser, provider, graphEntityIds);

    try {
        if (params.ResultType === 'count_only') {
            if (fastPathSingleUnrestricted) {
                return results;
            }
            return await adjustCountOnlyResult(params, results, index, graphEntityIds, contextUser, provider);
        }

        const rows = Array.isArray(results.Results) ? (results.Results as unknown[]) : [];
        const rawTotal = results.TotalRowCount ?? results.RowCount ?? rows.length;
        const startRow = typeof params.StartRow === 'number' && params.StartRow > 0 ? params.StartRow : 0;
        const maxRows = typeof params.MaxRows === 'number' && params.MaxRows > 0 ? params.MaxRows : 0;
        const isPagedQuery =
            !fastPathSingleUnrestricted &&
            (startRow > 0 || (maxRows > 0 && (rawTotal > rows.length || rows.length >= maxRows)));
        const isPagedOrEmptyWithTotal =
            !fastPathSingleUnrestricted &&
            rawTotal > 0 &&
            (rawTotal > rows.length ||
                (!params.SkipTotalRowCount &&
                    (startRow > 0 || (maxRows > 0 && rows.length >= maxRows))));

        if (rows.length === 0) {
            if (!isPagedOrEmptyWithTotal) {
                return results;
            }
            if (startRow > 0 && !params.AfterKey) {
                return await refillPagedRecordChangeResult(
                    params,
                    results,
                    index,
                    graphEntityIds,
                    contextUser,
                    provider,
                    originalFields,
                );
            }
            // Finding 1369: empty pages (e.g. StartRow past end / count-leaking filters) must never
            // leak raw SQL TotalRowCount over denied or oracle-probed redacted rows.
            return await adjustCountOnlyResult(params, results, index, graphEntityIds, contextUser, provider);
        }

        // Offset pagination (StartRow > 0, non-keyset) can be shifted by hidden rows prior to StartRow;
        // compute exact visible slice + exact TotalRowCount via bounded ordered refill.
        if (startRow > 0 && !params.AfterKey && isPagedQuery) {
            return await refillPagedRecordChangeResult(
                params,
                results,
                index,
                graphEntityIds,
                contextUser,
                provider,
                originalFields,
            );
        }

        const probeRestricted = DoesRecordChangeQueryProbeRestrictedColumns(params);
        const globalRedactedSet = getRedactedRecordChangeRowsSet();
        const evaluated = fastPathSingleUnrestricted
            ? {
                  WorkingRows: rows,
                  SecurityChanged: false,
                  DeniedCount: 0,
                  BlindRemovedCount: 0,
                  RedactedWorkingSet: new WeakSet<object>(),
              }
            : await evaluateAndFilterRecordChangeRows(
                  rows,
                  index,
                  graphEntityIds,
                  contextUser,
                  provider,
                  probeRestricted,
                  globalRedactedSet,
              );

        // When offset page 1 (StartRow === 0, MaxRows > 0, non-keyset) dropped rows while additional
        // rows exist in the DB, refill from a bounded ordered scan so the page is not silently under-filled.
        // Keyset pagination (AfterKey) MUST NOT route here because buildForwardedProbeBase omits AfterKey.
        if (
            isPagedQuery &&
            !params.AfterKey &&
            maxRows > 0 &&
            rawTotal > rows.length &&
            (evaluated.DeniedCount > 0 || evaluated.BlindRemovedCount > 0 || evaluated.WorkingRows.length < rows.length)
        ) {
            return await refillPagedRecordChangeResult(
                params,
                results,
                index,
                graphEntityIds,
                contextUser,
                provider,
                originalFields,
            );
        }

        const removedCount = rows.length - evaluated.WorkingRows.length;
        const finalRows = stripRowsSyntheticFields(
            evaluated.WorkingRows,
            originalFields,
            evaluated.RedactedWorkingSet,
            globalRedactedSet,
        );

        let visibleTotal: number;
        if (isPagedOrEmptyWithTotal) {
            const adjusted = await adjustCountOnlyResult(
                params,
                { ...results, TotalRowCount: rawTotal },
                index,
                graphEntityIds,
                contextUser,
                provider,
            );
            if (!adjusted.Success) {
                return adjusted;
            }
            visibleTotal = Math.max(finalRows.length, adjusted.TotalRowCount ?? finalRows.length);
        } else {
            visibleTotal = Math.max(finalRows.length, rawTotal - removedCount);
        }

        if (!evaluated.SecurityChanged && evaluated.BlindRemovedCount === 0 && !originalFields && visibleTotal === rawTotal) {
            return results;
        }

        return {
            ...results,
            Results: finalRows,
            RowCount: finalRows.length,
            TotalRowCount: visibleTotal,
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphRecordChangesPostRunViewHook failed; failing closed: ${msg}`);
        return { ...results, Success: false, ErrorMessage: msg, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
};

/**
 * Enforces Decision A50 blind-review `MJ: Record Changes` isolation for `Owner` / exempt
 * non-system callers, subtracting matching `MJ: AI Agent Proposal Blind Reviews` change rows
 * across the entire query filter (not just the current page) on `count_only`, empty, and
 * bounded/paged reads (Finding 1382).
 */
async function filterExemptBlindReviewRecordChanges(
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    originalFields: string[] | undefined,
): Promise<RunViewResult> {
    if (IsProtectedHookSystemUser(contextUser)) {
        return stripSyntheticFieldsIfNeeded(results, originalFields);
    }
    const origRows = Array.isArray(results.Results) ? (results.Results as unknown[]) : [];
    const rawTotal = results.TotalRowCount ?? results.RowCount ?? origRows.length;
    const isCountOnly = params.ResultType === 'count_only';
    const filtered =
        !isCountOnly && origRows.length > 0
            ? FilterBlindReviewRecordChangeRows(origRows, contextUser, provider)
            : { Rows: origRows, RemovedCount: 0 };

    const startRow = typeof params.StartRow === 'number' && params.StartRow > 0 ? params.StartRow : 0;
    const maxRows = typeof params.MaxRows === 'number' && params.MaxRows > 0 ? params.MaxRows : 0;
    const blindEntity = provider.EntityByName?.(PROPOSAL_BLIND_REVIEW_ENTITY);
    const filteredEntityId = ExtractSingleUuidFieldFromFilter(params.ExtraFilter, 'EntityID');
    const mayMatchBlind = Boolean(blindEntity && !(filteredEntityId && !UUIDsEqual(filteredEntityId, blindEntity.ID)));
    const needsGlobalBlindCheck =
        mayMatchBlind &&
        rawTotal > 0 &&
        (isCountOnly ||
            origRows.length === 0 ||
            rawTotal > origRows.length ||
            startRow > 0 ||
            (maxRows > 0 && origRows.length >= maxRows));

    let globalBlindCount = filtered.RemovedCount;
    if (needsGlobalBlindCheck && blindEntity) {
        try {
            const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
            const blindFilterClause = `${QuoteSqlColumnForProvider(provider, 'EntityID')} = '${EscapeSQLString(blindEntity.ID)}'`;
            const countProbe = await runBoundedRecordChangeProbe<Record<string, unknown>>(
                params,
                {
                    ...buildForwardedProbeBase(params),
                    ExtraFilter: buildExtraFilterWithPredicate(params.ExtraFilter, blindFilterClause),
                    Fields: ['ID', 'EntityID'],
                    ResultType: 'simple',
                },
                'blind-review visibility count probe',
                systemUser,
                provider,
                results,
            );
            if (countProbe.Failure) {
                return countProbe.Failure;
            }
            const probedBlind = FilterBlindReviewRecordChangeRows(countProbe.Rows, contextUser, provider).RemovedCount;
            globalBlindCount = Math.max(filtered.RemovedCount, probedBlind);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphRecordChangesPostRunViewHook: exempt blind-review probe failed; failing closed: ${msg}`);
            return { ...results, Success: false, ErrorMessage: msg, Results: [], RowCount: 0, TotalRowCount: 0 };
        }
    }

    if (globalBlindCount === 0 && filtered.RemovedCount === 0) {
        return stripSyntheticFieldsIfNeeded(results, originalFields);
    }

    if (isCountOnly) {
        return {
            ...results,
            TotalRowCount: Math.max(0, rawTotal - globalBlindCount),
        };
    }

    const needsOffsetRefill =
        !params.AfterKey &&
        globalBlindCount > 0 &&
        rawTotal > origRows.length &&
        ((startRow === 0 && maxRows > 0 && filtered.RemovedCount > 0) || startRow > 0);
    if (needsOffsetRefill) {
        try {
            const refillFields = buildProbeFieldsWithRequired(params.Fields, ['EntityID']);
            const refillProbe = await runBoundedRecordChangeProbe<unknown>(
                params,
                {
                    ...buildForwardedProbeBase(params),
                    ExtraFilter: params.ExtraFilter,
                    OrderBy: params.OrderBy,
                    Fields: refillFields,
                    ResultType: params.ResultType === 'entity_object' ? 'entity_object' : 'simple',
                },
                'blind-review paged refill',
                contextUser,
                provider,
                results,
            );
            if (refillProbe.Failure) {
                return refillProbe.Failure;
            }
            const allVisible = FilterBlindReviewRecordChangeRows(refillProbe.Rows, contextUser, provider).Rows;
            const sliced = maxRows > 0 ? allVisible.slice(startRow, startRow + maxRows) : allVisible.slice(startRow);
            const stripped = stripSyntheticFieldsIfNeeded({ ...results, Results: sliced }, originalFields);
            const finalRows = Array.isArray(stripped.Results) ? (stripped.Results as unknown[]) : sliced;
            return {
                ...stripped,
                Results: finalRows,
                RowCount: finalRows.length,
                TotalRowCount: allVisible.length,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphRecordChangesPostRunViewHook: exempt blind-review refill failed; failing closed: ${msg}`);
            return { ...results, Success: false, ErrorMessage: msg, Results: [], RowCount: 0, TotalRowCount: 0 };
        }
    }

    return stripSyntheticFieldsIfNeeded(
        {
            ...results,
            Results: filtered.Rows,
            RowCount: filtered.Rows.length,
            TotalRowCount: Math.max(filtered.Rows.length, rawTotal - globalBlindCount),
        },
        originalFields,
    );
}

interface EvaluatedRecordChangeBatch {
    readonly WorkingRows: unknown[];
    readonly SecurityChanged: boolean;
    readonly DeniedCount: number;
    readonly BlindRemovedCount: number;
    readonly RedactedWorkingSet: WeakSet<object>;
}

function stripRowsSyntheticFields(
    rows: readonly unknown[],
    originalFields: string[] | undefined,
    redactedWorkingSet: WeakSet<object>,
    globalRedactedSet: WeakSet<object>,
): unknown[] {
    if (!originalFields) {
        return [...rows];
    }
    return rows.map((row) => {
        const stripped = stripRowSyntheticFields(row, originalFields);
        if (
            row != null &&
            typeof row === 'object' &&
            redactedWorkingSet.has(row) &&
            stripped != null &&
            typeof stripped === 'object'
        ) {
            globalRedactedSet.add(stripped);
        }
        return stripped;
    });
}

async function evaluateAndFilterRecordChangeRows(
    rows: readonly unknown[],
    index: GraphScopedEntityIndex,
    graphEntityIds: UUIDSet,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    probeRestricted: boolean,
    globalRedactedSet: WeakSet<object>,
): Promise<EvaluatedRecordChangeBatch> {
    const denied = await EvaluateRecordChangeTargetAccess(rows, contextUser, provider, graphEntityIds);
    let redacted = new Set<number>();
    let stripParent = new Set<number>();
    let stripAppliedConcept = new Set<number>();

    if (index.ByEntityId.Size > 0) {
        const graphEval = await evaluateGraphRecordChangeRows(rows, index, contextUser, provider);
        for (const idx of graphEval.Denied) {
            denied.add(idx);
        }
        redacted = graphEval.Redacted;
        stripParent = graphEval.StripParentFromPayload;
        stripAppliedConcept = graphEval.StripAppliedConceptFromPayload;
    }

    const redactedWorkingSet = new WeakSet<object>();
    let survivingRows: unknown[] = [...rows];
    const securityChanged = denied.size > 0 || redacted.size > 0 || stripParent.size > 0 || stripAppliedConcept.size > 0;
    if (securityChanged) {
        survivingRows = [];
        for (let idx = 0; idx < rows.length; idx++) {
            if (denied.has(idx) || (probeRestricted && redacted.has(idx))) {
                continue;
            }
            let row = rows[idx];
            if (redacted.has(idx)) {
                row = RedactRecordChangeRowByAllowList(row);
                if (row != null && typeof row === 'object') {
                    redactedWorkingSet.add(row);
                    globalRedactedSet.add(row);
                }
            } else {
                if (stripParent.has(idx)) {
                    row = StripParentNameFromRecordChangePayload(row);
                }
                if (stripAppliedConcept.has(idx)) {
                    row = StripAppliedGraphConceptFromRecordChangePayload(row);
                }
            }
            survivingRows.push(row);
        }
    }

    const blindFiltered = FilterBlindReviewRecordChangeRows(survivingRows, contextUser, provider);
    const workingRows = blindFiltered.RemovedCount > 0 ? blindFiltered.Rows : survivingRows;
    return {
        WorkingRows: workingRows,
        SecurityChanged: securityChanged,
        DeniedCount: denied.size,
        BlindRemovedCount: blindFiltered.RemovedCount,
        RedactedWorkingSet: redactedWorkingSet,
    };
}

/**
 * Copies every query-shaping clause from `params` onto an internal visibility/refill probe,
 * explicitly excluding `AfterKey` (keyset cursor) so total-count and offset probes cover the
 * full logical view rather than a single cursor suffix.
 */
function buildForwardedProbeBase(params: RunViewParams): Partial<RunViewParams> {
    const forwarded: Partial<RunViewParams> = {
        EntityName: RECORD_CHANGES_ENTITY_NAME,
        UserSearchString: params.UserSearchString,
        ViewID: params.ViewID,
        ViewName: params.ViewName,
        ViewEntity: params.ViewEntity,
        DataSource: params.DataSource,
        AlternateBaseView: params.AlternateBaseView,
        Filter: params.Filter,
        Parameters: params.Parameters,
        ExcludeUserViewRunID: params.ExcludeUserViewRunID,
        ExcludeDataFromAllPriorViewRuns: params.ExcludeDataFromAllPriorViewRuns,
        OverrideExcludeFilter: params.OverrideExcludeFilter,
    };
    return forwarded;
}

function attachExistingSecurityPredicates(source: RunViewParams, target: RunViewParams): RunViewParams {
    let next = target;
    for (const pred of GetServerSecurityPredicates(source)) {
        next = AttachServerSecurityPredicate(next, pred);
    }
    return next;
}

interface BoundedProbeResult<T> {
    readonly Rows: T[];
    readonly Failure: RunViewResult | null;
}

function buildProbeFieldsWithRequired(
    fields: string[] | undefined,
    requiredFields: readonly string[],
): string[] | undefined {
    if (!Array.isArray(fields) || fields.length === 0) {
        return undefined;
    }
    const next = [...fields];
    const existingLower = new Set(next.map((f) => f.trim().toLowerCase()));
    for (const reqField of requiredFields) {
        if (!existingLower.has(reqField.toLowerCase())) {
            next.push(reqField);
        }
    }
    return next;
}

async function runBoundedRecordChangeProbe<T>(
    sourceParams: RunViewParams,
    probeParamsInput: RunViewParams,
    probeLabel: string,
    asUser: UserInfo,
    provider: IMetadataProvider,
    baseResults: RunViewResult,
): Promise<BoundedProbeResult<T>> {
    const maxProbeRows = ResolveProtectedEntityProbeMaxRows();
    let probeParams: RunViewParams = {
        ...probeParamsInput,
        MaxRows: maxProbeRows + 1,
        BypassCache: true,
    };
    probeParams = attachExistingSecurityPredicates(sourceParams, probeParams);
    getInternalParamsSet().add(probeParams);
    const probeRes = await RunView.FromMetadataProvider(provider).RunView<T>(probeParams, asUser);
    if (!probeRes.Success) {
        const msg = `MJ: Record Changes ${probeLabel} failed: ${probeRes.ErrorMessage || 'unknown error'}`;
        LogError(`GraphRecordChangesPostRunViewHook: ${msg}`);
        return {
            Rows: [],
            Failure: { ...baseResults, Success: false, ErrorMessage: msg, Results: [], RowCount: 0, TotalRowCount: 0 },
        };
    }
    const rows = Array.isArray(probeRes.Results) ? probeRes.Results : [];
    const total = typeof probeRes.TotalRowCount === 'number' ? probeRes.TotalRowCount : rows.length;
    if (rows.length > maxProbeRows || total > rows.length) {
        const msg =
            `MJ: Record Changes ${probeLabel} exceeded maximum of ${maxProbeRows} rows or was truncated ` +
            `(${rows.length} returned of ${total} total); narrow query filters (for example by EntityID or date range).`;
        LogError(`GraphRecordChangesPostRunViewHook: ${msg}`);
        return {
            Rows: [],
            Failure: { ...baseResults, Success: false, ErrorMessage: msg, Results: [], RowCount: 0, TotalRowCount: 0 },
        };
    }
    return { Rows: rows, Failure: null };
}

async function refillPagedRecordChangeResult(
    params: RunViewParams,
    results: RunViewResult,
    index: GraphScopedEntityIndex,
    graphEntityIds: UUIDSet,
    user: UserInfo,
    provider: IMetadataProvider,
    originalFields: string[] | undefined,
): Promise<RunViewResult> {
    const startRow = typeof params.StartRow === 'number' && params.StartRow > 0 ? params.StartRow : 0;
    const maxRows = typeof params.MaxRows === 'number' && params.MaxRows > 0 ? params.MaxRows : 0;
    const refillFields = buildProbeFieldsWithRequired(params.Fields, REQUIRED_SECURITY_FIELDS);

    // Run as `user` (not systemUser) so target-entity FLS projection (`RecordChangeFieldSecurityProjector`)
    // and caller role boundaries apply identically to the refilled page rows.
    const refillProbe = await runBoundedRecordChangeProbe<unknown>(
        params,
        {
            ...buildForwardedProbeBase(params),
            ExtraFilter: params.ExtraFilter,
            OrderBy: params.OrderBy,
            Fields: refillFields,
            ResultType: params.ResultType === 'entity_object' ? 'entity_object' : 'simple',
        },
        'paged visibility refill',
        user,
        provider,
        results,
    );
    if (refillProbe.Failure) {
        return refillProbe.Failure;
    }

    const probeRestricted = DoesRecordChangeQueryProbeRestrictedColumns(params);
    const globalRedactedSet = getRedactedRecordChangeRowsSet();
    const evaluated = await evaluateAndFilterRecordChangeRows(
        refillProbe.Rows,
        index,
        graphEntityIds,
        user,
        provider,
        probeRestricted,
        globalRedactedSet,
    );
    const allVisible = evaluated.WorkingRows;
    const sliced = maxRows > 0 ? allVisible.slice(startRow, startRow + maxRows) : allVisible.slice(startRow);
    const finalRows = stripRowsSyntheticFields(sliced, originalFields, evaluated.RedactedWorkingSet, globalRedactedSet);

    return {
        ...results,
        Results: finalRows,
        RowCount: finalRows.length,
        TotalRowCount: allVisible.length,
    };
}

function stripRowSyntheticFields(row: unknown, originalFields: string[]): unknown {
    return row != null && typeof row === 'object' ? StripSyntheticFieldsFromRow(row, originalFields) : row;
}

function stripSyntheticFieldsIfNeeded(
    results: RunViewResult,
    originalFields: string[] | undefined,
): RunViewResult {
    if (!originalFields || !Array.isArray(results.Results)) {
        return results;
    }
    return {
        ...results,
        Results: (results.Results as unknown[]).map((row) => stripRowSyntheticFields(row, originalFields)),
    };
}

function buildExtraFilterWithPredicate(
    existingFilter: string | PlatformSQL | undefined,
    predicate: string,
): string | PlatformSQL {
    if (typeof existingFilter === 'string' && existingFilter.trim().length > 0) {
        return `(${existingFilter}) AND (${predicate})`;
    }
    if (IsPlatformSQL(existingFilter)) {
        return {
            default: existingFilter.default?.trim()
                ? `(${existingFilter.default}) AND (${predicate})`
                : predicate,
            ...(existingFilter.sqlserver?.trim()
                ? { sqlserver: `(${existingFilter.sqlserver}) AND (${predicate})` }
                : {}),
            ...(existingFilter.postgresql?.trim()
                ? { postgresql: `(${existingFilter.postgresql}) AND (${predicate})` }
                : {}),
        };
    }
    return predicate;
}

function collectRestrictedRecordChangeTargetEntityIds(
    provider: IMetadataProvider,
    user: UserInfo,
    graphEntityIds: UUIDSet,
): string[] {
    const hasPerms = ProviderHasConfiguredPermissions(provider);
    const ids: string[] = [];
    const seen = new UUIDSet();
    for (const id of graphEntityIds) {
        seen.Add(id);
        ids.push(id);
    }
    const blindEntity = provider.EntityByName?.(PROPOSAL_BLIND_REVIEW_ENTITY);
    if (blindEntity && !seen.Has(blindEntity.ID)) {
        seen.Add(blindEntity.ID);
        ids.push(blindEntity.ID);
    }
    for (const ent of SafeGetProviderEntities(provider)) {
        if (seen.Has(ent.ID)) {
            continue;
        }
        const unreadable = !CanUserReadRecordChangeTargetEntity(ent, user, hasPerms);
        const rowRestricted = !unreadable && TargetEntityRequiresRowVerification(ent, user, hasPerms);
        if (unreadable || rowRestricted) {
            seen.Add(ent.ID);
            ids.push(ent.ID);
        }
    }
    return ids;
}

/**
 * Recomputes `TotalRowCount` over the visible set across `count_only`, empty pages, and bounded
 * paged queries by probing restricted/graph-scoped target rows without paging limits and
 * subtracting denied rows plus oracle-probed redacted rows (Finding 1369 + universal RC security).
 */
async function adjustCountOnlyResult(
    params: RunViewParams,
    results: RunViewResult,
    index: GraphScopedEntityIndex,
    graphEntityIds: UUIDSet,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<RunViewResult> {
    const rawCount = results.TotalRowCount ?? 0;
    if (rawCount <= 0) {
        return results;
    }
    const restrictedIds = collectRestrictedRecordChangeTargetEntityIds(provider, user, graphEntityIds);
    if (restrictedIds.length === 0) {
        return results;
    }

    const entityIdList = restrictedIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const restrictedEntityFilter = `${QuoteSqlColumnForProvider(provider, 'EntityID')} IN (${entityIdList})`;
    const callerFilter = buildExtraFilterWithPredicate(params.ExtraFilter, restrictedEntityFilter);
    const probeRestricted = DoesRecordChangeQueryProbeRestrictedColumns(params);

    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
    const probe = await runBoundedRecordChangeProbe<Record<string, unknown>>(
        params,
        {
            ...buildForwardedProbeBase(params),
            ExtraFilter: callerFilter,
            Fields: [...REQUIRED_SECURITY_FIELDS],
            ResultType: 'simple',
        },
        'visibility count probe',
        systemUser,
        provider,
        results,
    );
    if (probe.Failure) {
        return probe.Failure;
    }
    const probedRows = probe.Rows;
    if (probedRows.length === 0) {
        return results;
    }

    const denied = await EvaluateRecordChangeTargetAccess(probedRows, user, provider, graphEntityIds);
    let hiddenCount = denied.size;
    if (index.ByEntityId.Size > 0) {
        const graphEval = await evaluateGraphRecordChangeRows(probedRows, index, user, provider);
        for (const idx of graphEval.Denied) {
            denied.add(idx);
        }
        hiddenCount = denied.size;
        if (probeRestricted) {
            for (const idx of graphEval.Redacted) {
                if (!denied.has(idx)) {
                    denied.add(idx);
                    hiddenCount++;
                }
            }
        }
    }
    const remainingRows = probedRows.filter((_, idx) => !denied.has(idx));
    const blindFiltered = FilterBlindReviewRecordChangeRows(remainingRows, user, provider);
    hiddenCount += blindFiltered.RemovedCount;

    if (hiddenCount === 0) {
        return results;
    }
    return {
        ...results,
        TotalRowCount: Math.max(0, rawCount - hiddenCount),
    };
}

function extractNonEmptyRowId(row: Record<string, unknown>): string | null {
    const rawId = ReadRecordChangeRowField(row, 'ID');
    if (typeof rawId !== 'string') {
        return null;
    }
    const trimmed = rawId.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * Maximum number of unique `MJ: Record Changes` IDs per authoritative `RunView` re-read chunk
 * during saved-query row filtering (Finding 498 / A39).
 */
export const RECORD_CHANGE_QUERY_REREAD_CHUNK_SIZE = 500;

/**
 * Saved-query row filter for `MJ: Record Changes` (Findings 428, 442, 469, 498 & 752):
 * validates UUID IDs, re-reads in chunks as `contextUser`, and rebuilds surviving rows authoritatively.
 */
export async function EvaluateGraphRecordChangeQueryRows(
    rows: readonly Record<string, unknown>[],
    _sql: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RecordChangeQueryRowFilterResult> {
    if (isExemptUser(contextUser)) {
        // Decision A50 (Finding 752): drop any stray blind-review change rows even for Owner.
        const filtered = FilterBlindReviewRecordChangeRows(rows, contextUser, provider);
        return { Allowed: true, Rows: filtered.Rows as Record<string, unknown>[] };
    }
    const index = buildGraphScopedEntityIndex(provider);
    if (rows.length === 0) {
        return { Allowed: true, Rows: [] };
    }

    const rowIds: string[] = [];
    const uniqueIds: string[] = [];
    const seenLowerIds = new Set<string>();
    for (const row of rows) {
        const id = row != null && typeof row === 'object' ? extractNonEmptyRowId(row) : null;
        if (!id || !IsValidUUID(id)) {
            return {
                Allowed: false,
                Rows: [],
                RefusalReason:
                    'Saved queries over MJ: Record Changes for non-Owner callers require a valid UUID ID column on every row and do not permit aggregates.',
            };
        }
        rowIds.push(id);
        const lower = id.toLowerCase();
        if (!seenLowerIds.has(lower)) {
            seenLowerIds.add(lower);
            uniqueIds.push(id);
        }
    }

    try {
        const rereadById = new Map<string, Record<string, unknown>>();
        const rv = RunView.FromMetadataProvider(provider);
        const qId = QuoteSqlColumnForProvider(provider, 'ID');
        const chunkParams: RunViewParams[] = [];
        for (let offset = 0; offset < uniqueIds.length; offset += RECORD_CHANGE_QUERY_REREAD_CHUNK_SIZE) {
            const chunk = uniqueIds.slice(offset, offset + RECORD_CHANGE_QUERY_REREAD_CHUNK_SIZE);
            chunkParams.push({
                EntityName: RECORD_CHANGES_ENTITY_NAME,
                ExtraFilter: `${qId} IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                BypassCache: true,
            });
        }
        // Finding 527: dispatch all chunked authoritative re-reads in ONE batched RunViews call.
        const rereadResults = await rv.RunViews<Record<string, unknown>>(chunkParams, contextUser);
        if (!Array.isArray(rereadResults) || rereadResults.length !== chunkParams.length) {
            const detail = `expected ${chunkParams.length} chunk results, got ${Array.isArray(rereadResults) ? rereadResults.length : 0}`;
            LogError(`EvaluateGraphRecordChangeQueryRows: authoritative RunViews re-read failed; failing closed: ${detail}`);
            return {
                Allowed: false,
                Rows: [],
                RefusalReason: `Failed to verify MJ: Record Changes row visibility: ${detail}`,
            };
        }
        for (const rereadRes of rereadResults) {
            if (!rereadRes?.Success || !Array.isArray(rereadRes.Results)) {
                const detail = rereadRes?.ErrorMessage || 'unknown error';
                LogError(`EvaluateGraphRecordChangeQueryRows: authoritative RunViews re-read failed; failing closed: ${detail}`);
                return {
                    Allowed: false,
                    Rows: [],
                    RefusalReason: `Failed to verify MJ: Record Changes row visibility: ${detail}`,
                };
            }
            for (const rec of rereadRes.Results) {
                if (!rec || typeof rec !== 'object') {
                    continue;
                }
                const id = extractNonEmptyRowId(rec);
                if (id) {
                    rereadById.set(id.toLowerCase(), rec);
                }
            }
        }

        const recordChangeFieldsLower = BuildRecordChangeEntityFieldNamesSet(
            provider.EntityByName(RECORD_CHANGES_ENTITY_NAME),
        );
        const probeSqlRestricted = DoesRecordChangeSqlProbeRestrictedColumns(_sql);
        const globalRedactedSet = getRedactedRecordChangeRowsSet();
        const filtered: Record<string, unknown>[] = [];
        for (let idx = 0; idx < rows.length; idx++) {
            const rereadRow = rereadById.get(rowIds[idx].toLowerCase());
            if (!rereadRow) {
                continue;
            }
            const rawEntityId = ReadRecordChangeRowField(rereadRow, 'EntityID');
            const rereadEntityId = typeof rawEntityId === 'string' ? rawEntityId.trim() : '';
            if (!rereadEntityId) {
                continue;
            }
            if (index.ByEntityId.Has(rereadEntityId)) {
                if (probeSqlRestricted && globalRedactedSet.has(rereadRow)) {
                    continue;
                }
                filtered.push(SanitizeGraphRecordChangeQueryRow(rows[idx], rereadRow));
            } else {
                filtered.push(SanitizeNonGraphRecordChangeQueryRow(rows[idx], rereadRow, recordChangeFieldsLower));
            }
        }
        return { Allowed: true, Rows: filtered };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`EvaluateGraphRecordChangeQueryRows failed; failing closed: ${msg}`);
        return { Allowed: false, Rows: [], RefusalReason: msg };
    }
}

async function evaluateSingleGraphRecordChangeRow(
    row: unknown,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<'Allow' | 'Deny' | 'Redact' | 'StripParent' | 'StripAppliedConcept'> {
    const index = buildGraphScopedEntityIndex(provider);
    if (index.ByEntityId.Size === 0) {
        return 'Allow';
    }
    const evalResult = await evaluateGraphRecordChangeRows([row], index, contextUser, provider);
    if (evalResult.Denied.has(0)) {
        return 'Deny';
    }
    if (evalResult.Redacted.has(0)) {
        return 'Redact';
    }
    if (evalResult.StripParentFromPayload.has(0)) {
        return 'StripParent';
    }
    if (evalResult.StripAppliedConceptFromPayload.has(0)) {
        return 'StripAppliedConcept';
    }
    return 'Allow';
}

/**
 * Ensures {@link GraphRecordChangesPreRunViewHook} and {@link GraphRecordChangesPostRunViewHook}
 * are registered, registers the saved-query row filter (Finding 428) and single-record checker,
 * wires the graph delegate for direct `InnerLoad` checks, and marks `MJ: Record Changes`
 * as protected from differential-cache / raw-view bypasses. Idempotent.
 */
export function EnsureGraphRecordChangesReadHookRegistered(): void {
    const existingPre = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!existingPre.includes(GraphRecordChangesPreRunViewHook)) {
        RegisterDataHook('PreRunView', GraphRecordChangesPreRunViewHook);
    }
    const existingPost = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!existingPost.includes(GraphRecordChangesPostRunViewHook)) {
        RegisterDataHook('PostRunView', GraphRecordChangesPostRunViewHook);
    }
    RegisterGraphRecordChangeDelegate(
        (provider) => new UUIDSet(buildGraphScopedEntityIndex(provider).ByEntityId.Keys()),
        evaluateSingleGraphRecordChangeRow,
    );
    EnsureRecordChangeSingleRecordReadCheckerRegistered();
    RegisterRecordChangeQueryRowFilter(EvaluateGraphRecordChangeQueryRows);
    RegisterPostRunViewProtectedEntity(RECORD_CHANGES_ENTITY_NAME);
}

// Auto-register when @memberjunction/core-entities-server is loaded
EnsureGraphRecordChangesReadHookRegistered();
