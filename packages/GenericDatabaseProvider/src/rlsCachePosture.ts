import {
    EntityPermissionType,
    type DatabasePlatform,
    type EntityInfo,
    type UserInfo,
} from '@memberjunction/core';
import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { SQLParser } from '@memberjunction/sql-parser';
import {
    ClientClauseScreen,
    type DeclaredRelationReferenceLookup,
} from './clientClauseScreen.js';
import {
    ContainsSessionOrVolatileFunction,
    NormalizeCatalogObjectKey,
    StripSQLStringsAndComments,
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

function isIdentChar(ch: string): boolean {
    const c = ch.charCodeAt(0);
    return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95;
}

function isIdentStart(ch: string): boolean {
    const c = ch.charCodeAt(0);
    return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

function isWhitespace(ch: string): boolean {
    return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function readIdentLeft(sql: string, dotIdx: number): string | null {
    let end = dotIdx - 1;
    while (end >= 0 && isWhitespace(sql[end])) end--;
    if (end < 0) return null;
    if (sql[end] === ']' || sql[end] === '"') {
        const open = sql[end] === ']' ? '[' : '"';
        const start = sql.lastIndexOf(open, end - 1);
        return start >= 0 ? sql.slice(start + 1, end).trim() : null;
    }
    let start = end;
    while (start >= 0 && isIdentChar(sql[start])) start--;
    const ident = sql.slice(start + 1, end + 1);
    return ident.length > 0 && isIdentStart(ident[0]) ? ident : null;
}

function readIdentRightFollowedByParen(sql: string, dotIdx: number): string | null {
    let start = dotIdx + 1;
    while (start < sql.length && isWhitespace(sql[start])) start++;
    if (start >= sql.length) return null;
    let ident: string;
    let after: number;
    if (sql[start] === '[' || sql[start] === '"') {
        const close = sql[start] === '[' ? ']' : '"';
        const end = sql.indexOf(close, start + 1);
        if (end < 0) return null;
        ident = sql.slice(start + 1, end).trim();
        after = end + 1;
    } else if (isIdentStart(sql[start])) {
        let end = start + 1;
        while (end < sql.length && isIdentChar(sql[end])) end++;
        ident = sql.slice(start, end);
        after = end;
    } else {
        return null;
    }
    while (after < sql.length && isWhitespace(sql[after])) after++;
    return after < sql.length && sql[after] === '(' && ident.length > 0 ? ident : null;
}

/**
 * Extracts non-system `schema.function(` calls from SQL text (after stripping strings/comments)
 * using a linear scan over `.` tokens (no polynomial regexes).
 * Adding these to the view-graph roots ensures scalar functions not present in `RLSViewGraph`
 * fail closed to per-user instead of being silently ignored.
 */
function extractSchemaQualifiedFunctionCalls(sql: string): string[] {
    const cleaned = StripSQLStringsAndComments(sql);
    const calls = new Set<string>();
    for (let i = 0; i < cleaned.length; i++) {
        if (cleaned[i] !== '.') continue;
        const schema = readIdentLeft(cleaned, i)?.toLowerCase();
        if (!schema || SYSTEM_FUNCTION_SCHEMAS.has(schema)) continue;
        const fnName = readIdentRightFollowedByParen(cleaned, i)?.toLowerCase();
        if (!fnName) continue;
        calls.add(NormalizeCatalogObjectKey(schema, fnName));
    }
    return Array.from(calls);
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
    dialect: SQLParserDialect,
    defaultSchema: string,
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
    for (const fnCall of extractSchemaQualifiedFunctionCalls(renderedSQL)) {
        roots.add(fnCall);
    }
    return Array.from(roots);
}

function collectFilterReferencedRoots(
    entity: EntityInfo,
    platform: DatabasePlatform,
    dialect: SQLParserDialect,
    defaultSchema: string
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
        for (const fnCall of extractSchemaQualifiedFunctionCalls(neutralized)) {
            filterRoots.add(fnCall);
        }
        const strippedFilter = StripSQLStringsAndComments(neutralized);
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
    if (input.RenderedSQL !== undefined && ContainsSessionOrVolatileFunction(input.RenderedSQL)) {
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
            Dialect,
            defaultSchema,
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
            const filterRoots = collectFilterReferencedRoots(current, Platform, Dialect, defaultSchema);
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
        if (ContainsSessionOrVolatileFunction(clause)) {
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
