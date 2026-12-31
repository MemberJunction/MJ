import {
    EntityPermissionType,
    type DatabasePlatform,
    type EntityInfo,
    type UserInfo,
} from '@memberjunction/core';
import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { LexSQL, SignificantTokens, SQLParser, type SQLLexToken } from '@memberjunction/sql-parser';
import {
    ClientClauseScreen,
    type DeclaredRelationReferenceLookup,
} from './clientClauseScreen.js';
import {
    ContainsSessionOrVolatileFunction,
    NormalizeCatalogObjectKey,
    StripSQLStringsAndComments,
    UnquoteSQLIdentifier,
    type RLSViewGraph,
} from './rlsViewGraph.js';

/** Classification of a caller's effective RLS cache posture for a query or view. */
export type RLSCachePostureKind = 'nothing-protected' | 'exempt-everywhere' | 'filtered' | 'per-user';

/** Result of {@link ComputeRLSCachePosture}. */
export interface RLSCachePostureResult {
    readonly Kind: RLSCachePostureKind;
    /**
     * Canonical scope segment for shared cache keys (`nothing-protected`, `exempt-everywhere`,
     * or `filtered`). Undefined when `Kind === 'per-user'` (caller must use per-user scope).
     */
    readonly PostureKey?: string;
    /** Diagnostic reason when `Kind === 'per-user'`. */
    readonly PerUserReason?: string;
    /** Sorted names of database-filtered entities whose policies contributed to this posture. */
    readonly ProtectedEntities: readonly string[];
}

/** Input to {@link ComputeRLSCachePosture}. */
export interface ComputeRLSCachePostureInput {
    readonly Platform: DatabasePlatform;
    readonly Dialect: SQLParserDialect;
    readonly Entities: readonly EntityInfo[];
    readonly User: UserInfo | undefined;
    readonly ViewGraph: RLSViewGraph | null;
    /** Entities whose live native table Read policy hash was verified against current metadata. */
    readonly VerifiedNativeReadEntities: ReadonlySet<string>;
    /** Entities whose live RLS wrapper view hash was verified against current metadata. */
    readonly VerifiedViewReadEntities: ReadonlySet<string>;
    /** Entities marked as needing RLS reconciliation in this process. */
    readonly DriftEntities: ReadonlySet<string>;
    /** Rendered SQL to analyze (for saved queries). Omit when passing `RootRelations` directly. */
    readonly RenderedSQL?: string;
    /** Explicit `schema.object` roots to include (e.g. `QueryEntities` or a RunView base view). */
    readonly RootRelations?: readonly string[];
    /** Catalog references for declared query relations (e.g. `vwAIUsageFacts`). */
    readonly DeclaredRelationReferences?: DeclaredRelationReferenceLookup;
    /** True when the caller carries narrowing session claims (API key filters, acting context, etc.). */
    readonly IsCallerNarrowed: boolean;
    /** Default schema when a relation in SQL is written unqualified (typically `'__mj'`). */
    readonly DefaultSchema?: string;
}

interface EntityCatalogIndex {
    readonly ByTableKey: ReadonlyMap<string, EntityInfo>;
    readonly ByViewKey: ReadonlyMap<string, EntityInfo>;
    readonly KnownBaseTables: ReadonlySet<string>;
}

const catalogIndexCache = new WeakMap<readonly EntityInfo[], EntityCatalogIndex>();
const effectiveClauseCache = new WeakMap<readonly EntityInfo[], WeakMap<UserInfo, Map<string, string>>>();

function getCatalogIndex(entities: readonly EntityInfo[]): EntityCatalogIndex {
    const existing = catalogIndexCache.get(entities);
    if (existing) {
        return existing;
    }
    const byTableKey = new Map<string, EntityInfo>();
    const byViewKey = new Map<string, EntityInfo>();
    const knownBaseTables = new Set<string>();
    for (const entity of entities) {
        if (entity.SchemaName && entity.BaseTable) {
            const tableKey = NormalizeCatalogObjectKey(entity.SchemaName, entity.BaseTable);
            byTableKey.set(tableKey, entity);
            knownBaseTables.add(tableKey);
        }
        if (entity.SchemaName && entity.BaseView) {
            byViewKey.set(NormalizeCatalogObjectKey(entity.SchemaName, entity.BaseView), entity);
        }
    }
    const built: EntityCatalogIndex = {
        ByTableKey: byTableKey,
        ByViewKey: byViewKey,
        KnownBaseTables: knownBaseTables,
    };
    catalogIndexCache.set(entities, built);
    return built;
}

/**
 * Computes and memoizes the effective read row-filter clause for `(entities, user, platform, entity)`.
 * Memoization keys by the `Entities` catalog array and the `UserInfo` object reference (never user ID)
 * so per-request acting context, magic-link scope, or metadata reloads never collide.
 */
export function GetMemoizedEffectiveReadClause(
    entities: readonly EntityInfo[],
    entity: EntityInfo,
    user: UserInfo,
    platform: DatabasePlatform
): string {
    let byUser = effectiveClauseCache.get(entities);
    if (!byUser) {
        byUser = new WeakMap<UserInfo, Map<string, string>>();
        effectiveClauseCache.set(entities, byUser);
    }
    let byEntity = byUser.get(user);
    if (!byEntity) {
        byEntity = new Map<string, string>();
        byUser.set(user, byEntity);
    }
    const cacheKey = `${platform}|${entity.ID}`;
    const cached = byEntity.get(cacheKey);
    if (cached !== undefined) {
        return cached;
    }

    // No read grant must never collapse into '' (which is identical to an exempt user).
    const perms = entity.GetUserPermisions(user);
    const clause = !perms?.CanRead
        ? '(1=0)'
        : entity.GetEffectiveRowFilterWhereClause(
            user,
            EntityPermissionType.Read,
            '',
            undefined,
            platform,
            { HasNativePolicy: true }
        );
    byEntity.set(cacheKey, clause);
    return clause;
}

function perUser(reason: string, protectedEntities: readonly string[] = []): RLSCachePostureResult {
    return { Kind: 'per-user', PerUserReason: reason, ProtectedEntities: protectedEntities };
}

const SYSTEM_FUNCTION_SCHEMAS = new Set(['pg_catalog', 'sys', 'information_schema']);

const SQL_NON_FUNCTION_PAREN_KEYWORDS = new Set([
    'select', 'from', 'where', 'and', 'or', 'not', 'in', 'exists', 'any', 'some', 'all',
    'as', 'on', 'using', 'values', 'over', 'with', 'union', 'except', 'intersect',
    'when', 'then', 'else', 'case', 'having', 'order', 'group', 'by', 'into', 'set',
    'join', 'apply', 'lateral', 'only', 'distinct', 'return', 'returns', 'table',
    'between', 'like', 'ilike', 'similar', 'is', 'limit', 'offset', 'fetch', 'top',
    'partition', 'range', 'rows', 'groups', 'filter', 'within', 'escape', 'collate',
]);

const COMMON_SAFE_BUILTIN_FUNCTIONS: readonly string[] = [
    // Standard aggregates & window functions
    'count', 'sum', 'avg', 'min', 'max', 'string_agg',
    'row_number', 'rank', 'dense_rank', 'ntile', 'lag', 'lead', 'first_value', 'last_value',
    'nth_value', 'percent_rank', 'cume_dist', 'grouping', 'grouping_id',
    // Null & conditional
    'coalesce', 'nullif', 'greatest', 'least',
    // Conversion & casting
    'cast',
    // String functions common to both SQL Server & PostgreSQL
    'lower', 'upper', 'trim', 'ltrim', 'rtrim', 'substring', 'left', 'right',
    'replace', 'translate', 'concat', 'concat_ws', 'reverse', 'ascii', 'char',
    // Numeric & math
    'abs', 'ceil', 'ceiling', 'floor', 'round', 'sign', 'power', 'sqrt',
    'exp', 'ln', 'log', 'log10', 'mod', 'pi', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
    'atan2', 'degrees', 'radians',
    // Standard SQL type specifiers appearing in CAST
    'varchar', 'char', 'binary', 'decimal', 'numeric', 'float', 'real',
    'int', 'integer', 'bigint', 'smallint', 'date', 'time', 'timestamp',
];

const SQLSERVER_SAFE_BUILTIN_FUNCTIONS = new Set<string>([
    ...COMMON_SAFE_BUILTIN_FUNCTIONS,
    'isnull', 'iif', 'choose', 'try_cast', 'convert', 'try_convert', 'parse', 'try_parse', 'format',
    'len', 'datalength', 'charindex', 'patindex', 'replicate', 'space', 'stuff', 'string_split',
    'nchar', 'unicode', 'quotename', 'hashbytes', 'stdev', 'stdevp', 'var', 'varp', 'isnumeric',
    'dateadd', 'datediff', 'datediff_big', 'datepart', 'datename', 'datetrunc',
    'year', 'month', 'day', 'eomonth', 'datefromparts', 'datetimefromparts', 'datetime2fromparts',
    'isdate', 'switchoffset', 'todatetimeoffset',
    'json_value', 'json_query', 'json_modify', 'isjson', 'openjson',
    'nvarchar', 'varbinary', 'tinyint', 'bit', 'ntext', 'datetime', 'datetime2', 'smalldatetime',
    'datetimeoffset', 'money', 'smallmoney', 'uniqueidentifier', 'xml',
]);

const POSTGRESQL_SAFE_BUILTIN_FUNCTIONS = new Set<string>([
    ...COMMON_SAFE_BUILTIN_FUNCTIONS,
    'array_agg', 'bool_and', 'bool_or', 'every', 'json_agg', 'jsonb_agg', 'json_object_agg', 'jsonb_object_agg',
    'stddev', 'stddev_pop', 'stddev_samp', 'variance', 'var_pop', 'var_samp',
    'to_char', 'to_number', 'to_date', 'to_timestamp',
    'btrim', 'length', 'char_length', 'character_length', 'octet_length', 'substr', 'strpos', 'position',
    'repeat', 'split_part', 'regexp_replace', 'regexp_match', 'regexp_matches', 'initcap',
    'lpad', 'rpad', 'chr', 'quote_ident', 'quote_literal', 'md5', 'encode', 'decode',
    'trunc', 'pow', 'div', 'width_bucket', 'isfinite',
    'date_trunc', 'date_part', 'extract', 'make_date', 'make_time', 'make_timestamp',
    'make_timestamptz', 'make_interval', 'age',
    'json_build_object', 'jsonb_build_object', 'json_build_array', 'jsonb_build_array',
    'json_extract_path', 'json_extract_path_text', 'jsonb_extract_path', 'jsonb_extract_path_text',
    'json_array_length', 'jsonb_array_length', 'json_typeof', 'jsonb_typeof',
    'json_array_elements', 'jsonb_array_elements', 'json_array_elements_text', 'jsonb_array_elements_text',
    'json_each', 'jsonb_each', 'json_each_text', 'jsonb_each_text',
    'unnest', 'array_length', 'cardinality', 'array_position', 'array_to_string', 'string_to_array',
    'text', 'boolean', 'bool', 'uuid', 'json', 'jsonb', 'timestamptz', 'interval', 'bytea',
    'character', 'varying', 'double', 'precision',
]);

function safeBuiltinsForPlatform(platform: DatabasePlatform): ReadonlySet<string> {
    return platform === 'postgresql' ? POSTGRESQL_SAFE_BUILTIN_FUNCTIONS : SQLSERVER_SAFE_BUILTIN_FUNCTIONS;
}

function isCteColumnList(tokens: readonly SQLLexToken[], identIdx: number): boolean {
    const openTok = tokens[identIdx + 1];
    if (openTok?.Kind !== 'open') {
        return false;
    }
    const targetDepth = openTok.Depth;
    for (let j = identIdx + 2; j < tokens.length; j++) {
        if (tokens[j].Kind === 'close' && tokens[j].Depth === targetDepth) {
            const afterClose = tokens[j + 1];
            const afterAs = tokens[j + 2];
            return (
                afterClose?.Kind === 'word' &&
                afterClose.Text.toUpperCase() === 'AS' &&
                afterAs?.Kind === 'open'
            );
        }
    }
    return false;
}

interface SQLFunctionInspection {
    SchemaQualifiedCalls: string[];
    UnrecognizedCall: string | null;
}

/**
 * Inspects every function call in `sql` using {@link LexSQL}:
 * - Non-system `schema.function(` calls are returned in `SchemaQualifiedCalls` so `RLSViewGraph`
 *   resolves them or fails closed.
 * - Unqualified calls (`fn(` or `"fn"(`) and system-schema calls (`pg_catalog.fn(`) must appear
 *   in {@link SAFE_BUILTIN_FUNCTIONS}; any other call fails closed via `UnrecognizedCall`.
 */
function inspectSQLFunctionCalls(
    sql: string,
    dialect: SQLParserDialect,
    platform: DatabasePlatform,
    viewGraph?: RLSViewGraph | null
): SQLFunctionInspection {
    const rawTokens = LexSQL(sql, dialect);
    for (const token of rawTokens) {
        if (token.Unterminated) {
            return { SchemaQualifiedCalls: [], UnrecognizedCall: '<unterminated>' };
        }
    }
    const safeBuiltins = safeBuiltinsForPlatform(platform);
    const customFunctions = viewGraph?.CustomFunctionNames;
    const compositeArgFunctions = viewGraph?.CompositeArgFunctionNames;
    const tokens = SignificantTokens(rawTokens);
    const schemaQualified = new Set<string>();
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (
            token.Kind === 'word' &&
            token.Text.toUpperCase() === 'U' &&
            tokens[i + 1]?.Text === '&' &&
            tokens[i + 2]?.Kind === 'identifier'
        ) {
            return { SchemaQualifiedCalls: [], UnrecognizedCall: 'unicode-escaped-identifier' };
        }
        if (token.Kind !== 'word' && token.Kind !== 'identifier') {
            continue;
        }
        const identLower = (token.Kind === 'identifier' ? UnquoteSQLIdentifier(token.Text) : token.Text).toLowerCase();
        // PostgreSQL dot-notation function call (`r.my_fn` invokes `my_fn(r)` without parentheses).
        if (
            platform === 'postgresql' &&
            tokens[i - 1]?.Kind === 'dot' &&
            tokens[i + 1]?.Kind !== 'open' &&
            compositeArgFunctions?.has(identLower)
        ) {
            return { SchemaQualifiedCalls: [], UnrecognizedCall: `.${identLower}` };
        }
        if (tokens[i + 1]?.Kind !== 'open') {
            continue;
        }
        const fnName = identLower;
        if (tokens[i - 1]?.Kind === 'dot') {
            const schemaTok = tokens[i - 2];
            if (!schemaTok || (schemaTok.Kind !== 'word' && schemaTok.Kind !== 'identifier')) {
                return { SchemaQualifiedCalls: [], UnrecognizedCall: fnName };
            }
            const schema = (schemaTok.Kind === 'identifier' ? UnquoteSQLIdentifier(schemaTok.Text) : schemaTok.Text).toLowerCase();
            if (SYSTEM_FUNCTION_SCHEMAS.has(schema)) {
                if (!safeBuiltins.has(fnName)) {
                    return { SchemaQualifiedCalls: [], UnrecognizedCall: `${schema}.${fnName}` };
                }
            } else {
                schemaQualified.add(NormalizeCatalogObjectKey(schema, fnName));
            }
            continue;
        }
        if (token.Kind === 'word' && SQL_NON_FUNCTION_PAREN_KEYWORDS.has(fnName)) {
            continue;
        }
        if (isCteColumnList(tokens, i)) {
            continue;
        }
        if (customFunctions?.has(fnName) || !safeBuiltins.has(fnName)) {
            return { SchemaQualifiedCalls: [], UnrecognizedCall: fnName };
        }
    }
    return { SchemaQualifiedCalls: Array.from(schemaQualified), UnrecognizedCall: null };
}

/**
 * Replaces `{{...}}` RLS filter tokens with a syntactically valid literal so the SQL parser can
 * parse both quoted (`'{{UserID}}'`) and unquoted (`{{UserID}}`) tokens cleanly.
 */
function neutralizeFilterTokens(filterText: string): string {
    const placeholder = '00000000-0000-0000-0000-000000000000';
    let out = '';
    let i = 0;
    let inString = false;
    while (i < filterText.length) {
        const ch = filterText[i];
        if (ch === "'") {
            if (inString && filterText[i + 1] === "'") {
                out += "''";
                i += 2;
                continue;
            }
            inString = !inString;
            out += ch;
            i++;
            continue;
        }
        if (ch === '{' && filterText[i + 1] === '{') {
            const closeIdx = filterText.indexOf('}}', i + 2);
            if (closeIdx !== -1) {
                out += inString ? placeholder : `'${placeholder}'`;
                i = closeIdx + 2;
                continue;
            }
        }
        out += ch;
        i++;
    }
    return out;
}

function collectSQLRoots(
    renderedSQL: string,
    entities: readonly EntityInfo[],
    platform: DatabasePlatform,
    dialect: SQLParserDialect,
    defaultSchema: string,
    viewGraph: RLSViewGraph,
    declaredRefs?: DeclaredRelationReferenceLookup
): string[] | null {
    let resolvedEntities: EntityInfo[];
    try {
        resolvedEntities = ClientClauseScreen.ResolveStatementEntities(
            renderedSQL,
            entities,
            dialect,
            'RunQuery',
            undefined,
            {
                AllowDeclaredRelations: true,
                DeclaredRelationReferences: declaredRefs,
            }
        );
    } catch {
        return null;
    }

    const roots = new Set<string>();
    for (const ent of resolvedEntities) {
        if (ent.SchemaName && ent.BaseView) {
            roots.add(NormalizeCatalogObjectKey(ent.SchemaName, ent.BaseView));
        }
    }
    const parser = new SQLParser(renderedSQL, dialect);
    const reads = ClientClauseScreen.CollectStatementReads(parser);
    if (!reads) {
        return null;
    }
    for (const rel of reads.Relations) {
        if (rel.IsCTEReference) {
            continue;
        }
        const objName = rel.TableName || rel.FunctionName;
        if (!objName) {
            continue;
        }
        const schema = rel.SchemaName && rel.SchemaName.trim().length > 0 ? rel.SchemaName : defaultSchema;
        roots.add(NormalizeCatalogObjectKey(schema, objName));
    }
    const fnInspection = inspectSQLFunctionCalls(renderedSQL, dialect, platform, viewGraph);
    if (fnInspection.UnrecognizedCall !== null) {
        return null;
    }
    for (const fnCall of fnInspection.SchemaQualifiedCalls) {
        roots.add(fnCall);
    }
    return Array.from(roots);
}

function collectFilterReferencedRoots(
    entity: EntityInfo,
    platform: DatabasePlatform,
    dialect: SQLParserDialect,
    defaultSchema: string,
    viewGraph: RLSViewGraph
): string[] | null {
    const roots = new Set<string>();
    for (const perm of entity.Permissions ?? []) {
        if (!perm.CanRead || !perm.ReadRLSFilterID) {
            continue;
        }
        const filterObj = perm.ReadRLSFilterObject;
        const rawFilterText = filterObj
            ? (typeof filterObj.GetPlatformFilterText === 'function'
                ? filterObj.GetPlatformFilterText(platform)
                : filterObj.FilterText)
            : undefined;
        if (!rawFilterText || rawFilterText.trim().length === 0) {
            continue;
        }
        const neutralized = neutralizeFilterTokens(rawFilterText);
        const parser = new SQLParser(`SELECT 1 FROM __mj_dummy WHERE ${neutralized}`, dialect);
        const reads = ClientClauseScreen.CollectStatementReads(parser);
        if (!reads) {
            return null;
        }
        const filterRoots = new Set<string>();
        for (const rel of reads.Relations) {
            if (rel.IsCTEReference) {
                continue;
            }
            const objName = rel.TableName || rel.FunctionName;
            if (!objName || objName.toLowerCase() === '__mj_dummy') {
                continue;
            }
            const schema = rel.SchemaName && rel.SchemaName.trim().length > 0 ? rel.SchemaName : defaultSchema;
            filterRoots.add(NormalizeCatalogObjectKey(schema, objName));
        }
        const filterFnInspection = inspectSQLFunctionCalls(neutralized, dialect, platform, viewGraph);
        if (filterFnInspection.UnrecognizedCall !== null) {
            return null;
        }
        for (const fnCall of filterFnInspection.SchemaQualifiedCalls) {
            filterRoots.add(fnCall);
        }
        const strippedFilter = StripSQLStringsAndComments(neutralized, dialect);
        const subquerySelectMatches = strippedFilter.match(/\bselect\b/gi);
        const expectedSelects = 1 + (subquerySelectMatches?.length ?? 0);
        if (reads.SelectCount < expectedSelects || ((subquerySelectMatches?.length ?? 0) > 0 && filterRoots.size === 0)) {
            return null;
        }
        for (const root of filterRoots) {
            roots.add(root);
        }
    }
    return Array.from(roots);
}

function collectProtectedEntitiesFromResolution(
    resolution: ReturnType<RLSViewGraph['ResolveReachable']>,
    viewGraph: RLSViewGraph,
    index: EntityCatalogIndex,
    verifiedNativeReadEntities: ReadonlySet<string>,
    verifiedViewReadEntities: ReadonlySet<string>,
    driftEntities: ReadonlySet<string>,
    protectedEntities: Map<string, EntityInfo>
): string | null {
    if (resolution.HasUnresolvable) {
        return 'unresolvable-view-graph-node';
    }
    if (resolution.UsesSessionOrVolatileFunction) {
        return 'view-session-or-volatile-fn';
    }
    if (resolution.HasCustomPolicy) {
        return 'custom-security-policy';
    }
    for (const tableKey of resolution.ReachableTables) {
        if (!viewGraph.TablesWithAnyPolicy.has(tableKey)) {
            continue;
        }
        const entity = index.ByTableKey.get(tableKey);
        if (!entity) {
            return 'protected-table-without-entity';
        }
        if (driftEntities.has(entity.Name) || !verifiedNativeReadEntities.has(entity.Name)) {
            return 'unverified-or-drifted-policy';
        }
        protectedEntities.set(entity.Name, entity);
    }
    for (const wrapperKey of resolution.ReachableRLSWrapperViews) {
        const entity = index.ByViewKey.get(wrapperKey);
        if (!entity) {
            return 'wrapper-view-without-entity';
        }
        if (driftEntities.has(entity.Name) || !verifiedViewReadEntities.has(entity.Name)) {
            return 'unverified-or-drifted-wrapper-view';
        }
        protectedEntities.set(entity.Name, entity);
    }
    return null;
}

/**
 * Computes the effective RLS cache posture for a caller and a set of read relations / rendered SQL.
 * Reusable across both `RunQuery` and `RunView` cache fingerprinting.
 *
 * Fails closed to `Kind: 'per-user'` whenever any relation is unresolvable, any policy is
 * unverified/drifted/custom, or any SQL/view/filter uses session-context or volatile functions.
 */
export function ComputeRLSCachePosture(input: ComputeRLSCachePostureInput): RLSCachePostureResult {
    const { User, ViewGraph, Entities, Platform, Dialect, IsCallerNarrowed } = input;
    if (!User) {
        return perUser('no-user');
    }
    if (IsCallerNarrowed) {
        return perUser('caller-narrowed');
    }
    if (!ViewGraph) {
        return perUser('no-view-graph');
    }
    if (ViewGraph.HasIncompletePolicyVisibility) {
        return perUser('incomplete-policy-visibility');
    }
    if (input.RenderedSQL !== undefined && ContainsSessionOrVolatileFunction(input.RenderedSQL, Dialect)) {
        return perUser('sql-session-or-volatile-fn');
    }

    const defaultSchema = input.DefaultSchema ?? '__mj';
    const rootSet = new Set<string>();
    for (const root of input.RootRelations ?? []) {
        if (root.trim().length > 0) {
            rootSet.add(root.trim().toLowerCase());
        }
    }
    if (input.RenderedSQL !== undefined) {
        const sqlRoots = collectSQLRoots(
            input.RenderedSQL,
            Entities,
            Platform,
            Dialect,
            defaultSchema,
            ViewGraph,
            input.DeclaredRelationReferences
        );
        if (sqlRoots === null) {
            return perUser('unresolvable-sql-relation');
        }
        for (const root of sqlRoots) {
            rootSet.add(root);
        }
    }
    if (rootSet.size === 0) {
        return perUser('empty-root-set');
    }

    const index = getCatalogIndex(Entities);
    const protectedEntities = new Map<string, EntityInfo>();
    const initialRes = ViewGraph.ResolveReachable(Array.from(rootSet), index.KnownBaseTables);
    const initialError = collectProtectedEntitiesFromResolution(
        initialRes,
        ViewGraph,
        index,
        input.VerifiedNativeReadEntities,
        input.VerifiedViewReadEntities,
        input.DriftEntities,
        protectedEntities
    );
    if (initialError) {
        return perUser(initialError);
    }

    // PostgreSQL cascades RLS policies on tables referenced inside another table's RLS filter.
    if (Platform === 'postgresql' && protectedEntities.size > 0) {
        const expanded = new Set<string>();
        const pending = Array.from(protectedEntities.values());
        while (pending.length > 0) {
            const current = pending.shift()!;
            if (expanded.has(current.Name)) {
                continue;
            }
            expanded.add(current.Name);
            const filterRoots = collectFilterReferencedRoots(current, Platform, Dialect, defaultSchema, ViewGraph);
            if (filterRoots === null) {
                return perUser('pg-cascade:unparseable-filter');
            }
            if (filterRoots.length === 0) {
                continue;
            }
            const cascadeRes = ViewGraph.ResolveReachable(filterRoots, index.KnownBaseTables);
            const beforeCount = protectedEntities.size;
            const cascadeError = collectProtectedEntitiesFromResolution(
                cascadeRes,
                ViewGraph,
                index,
                input.VerifiedNativeReadEntities,
                input.VerifiedViewReadEntities,
                input.DriftEntities,
                protectedEntities
            );
            if (cascadeError) {
                return perUser(`pg-cascade:${cascadeError}`);
            }
            if (protectedEntities.size > beforeCount) {
                for (const ent of protectedEntities.values()) {
                    if (!expanded.has(ent.Name)) {
                        pending.push(ent);
                    }
                }
            }
        }
    }

    if (protectedEntities.size === 0) {
        return {
            Kind: 'nothing-protected',
            PostureKey: `nothing-protected|stamp:${ViewGraph.CatalogStamp}`,
            ProtectedEntities: [],
        };
    }

    const sortedEntities = Array.from(protectedEntities.values()).sort((a, b) => a.Name.localeCompare(b.Name));
    const protectedNames = sortedEntities.map(e => e.Name);
    const clauseEntries: Array<[string, string]> = [];
    let allExempt = true;

    for (const entity of sortedEntities) {
        const clause = GetMemoizedEffectiveReadClause(Entities, entity, User, Platform);
        if (ContainsSessionOrVolatileFunction(clause, Dialect)) {
            return perUser('filter-session-or-volatile-fn', protectedNames);
        }
        if (clause.length > 0) {
            allExempt = false;
        }
        clauseEntries.push([entity.Name, clause]);
    }

    if (allExempt) {
        return {
            Kind: 'exempt-everywhere',
            PostureKey: `exempt-everywhere|stamp:${ViewGraph.CatalogStamp}`,
            ProtectedEntities: protectedNames,
        };
    }

    return {
        Kind: 'filtered',
        PostureKey: `filtered|${JSON.stringify(clauseEntries)}|stamp:${ViewGraph.CatalogStamp}`,
        ProtectedEntities: protectedNames,
    };
}
