import {
    DatabasePlatform,
    EntityInfo,
    EntityPermissionType,
    IMetadataProvider,
    IRunViewProvider,
    IsPostRunViewProtectedEntity,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import {
    MJQueryCategoryEntity,
    MJQueryEntity,
    MJQuerySQLEntity,
    MJSQLDialectEntity,
    QueryEngine,
} from '@memberjunction/core-entities';
import { ClientClauseScreen, GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GroupByUUID, IndexByUUID, NormalizeUUID, UUIDSet } from '@memberjunction/global';
import { GetQueryDialect, PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { MatchCompositionPath, QueryTemplate, TemplateSqlViews } from '@memberjunction/sql-parser';
import { AssertStoredColumnsPresent, StoredRowReadUser } from './approvalStamp';

/** Inputs required to verify that an approver can read every entity a Definer query touches in full. */
export interface DefinerApprovalCheckInput {
    readonly QueryID: string | null;
    readonly QueryName: string;
    readonly SQL: string | null | undefined;
    readonly SQLDialectID: string | null | undefined;
    readonly ExternalDataSourceID: string | null | undefined;
    readonly IsSaved: boolean;
    readonly Platform: DatabasePlatform;
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider & IRunViewProvider;
}

type StoredQuerySQLRow = Pick<MJQuerySQLEntity, 'SQLDialectID' | 'SQL'> & { QueryID?: string };
type StoredComposedQueryRow = Pick<MJQueryEntity, 'ID' | 'Name' | 'CategoryID' | 'SQL' | 'SQLDialectID' | 'ExternalDataSourceID'>;
type StoredCategoryRow = Pick<MJQueryCategoryEntity, 'ID' | 'Name' | 'ParentID'>;
type StoredDialectRow = Pick<MJSQLDialectEntity, 'ID' | 'PlatformKey'>;

interface QueryInspectionNode {
    readonly ID: string | null;
    readonly Name: string;
    readonly SQL: string | null | undefined;
    readonly SQLDialectID: string | null | undefined;
    readonly ExternalDataSourceID: string | null | undefined;
    readonly DialectRows?: readonly StoredQuerySQLRow[];
    readonly LoadDialectRows: boolean;
}

interface ComposedCandidate extends QueryInspectionNode {
    readonly ID: string;
    readonly CategoryPath: string;
}

interface SQLBodyToInspect {
    readonly SQL: string;
    readonly Platform: DatabasePlatform;
}

/**
 * Verifies that `input.User` may approve (or persist as Approved) a `SecurityMode = 'Definer'` query.
 *
 * Because a Definer query executes under the system user (bypassing caller RLS, FLS, and
 * PostRunView hooks), approving one effectively grants every role in `MJ: Query Permissions` access
 * to its underlying data. Therefore, a non-Owner approver MUST be able to read every entity touched
 * by the query's primary SQL, its `MJ: Query SQLs` dialect rows, and all transitively composed
 * queries (`{{ query:"..." }}`) **in full**:
 * - Entity-level `CanRead === true` (`EntityInfo.GetUserPermisions`),
 * - Unfiltered Read access (`EntityInfo.UserExemptFromRowLevelSecurity` AND empty
 *   `EntityInfo.GetEffectiveRowFilterWhereClause`),
 * - No Field-Level Security read denials (`EntityInfo.GetDeniedReadFields`),
 * - Not a `PostRunView`-protected, system-only, or record-access-index entity.
 *
 * Fails closed on empty SQL, unparseable SQL, dynamic SQL, unresolvable composed queries,
 * unrecognized relations, external data sources, or metadata read failures.
 *
 * `Owner`-type users are exempt, matching `UserCanApproveQueries` and MJ Owner superuser semantics.
 */
export async function AssertApproverCanReadDefinerQueryEntitiesAsync(input: DefinerApprovalCheckInput): Promise<void> {
    if (isOwnerUser(input.User)) {
        return;
    }
    if (input.ExternalDataSourceID) {
        throw new Error(
            `Approving SecurityMode = 'Definer' query '${input.QueryName}' against an external data source requires an Owner user because its external tables cannot be verified against MemberJunction entity permissions.`,
        );
    }

    const catalog = input.Provider.Entities ?? [];
    const readUser = StoredRowReadUser(input.User) ?? input.User;
    const dialectCache = new LazyDialectPlatformCache(input.Provider, readUser);
    const resolvedEntities = await collectAllReferencedEntitiesAsync(input, catalog, readUser, dialectCache);

    for (const entity of resolvedEntities.values()) {
        assertApproverHasFullReadOnEntity(entity, input.User, input.QueryName);
    }
}

function isOwnerUser(user: UserInfo): boolean {
    return user.Type?.trim().toLowerCase() === 'owner';
}

/**
 * Walks the target query and every transitively composed query, extracting every referenced
 * `EntityInfo` across primary SQL, dialect SQL rows, and all template branch variants.
 */
async function collectAllReferencedEntitiesAsync(
    input: DefinerApprovalCheckInput,
    catalog: readonly EntityInfo[],
    readUser: UserInfo,
    dialectCache: LazyDialectPlatformCache,
): Promise<Map<string, EntityInfo>> {
    const resolvedEntities = new Map<string, EntityInfo>();
    const visitedIDs = new UUIDSet();
    if (input.QueryID) {
        visitedIDs.Add(input.QueryID);
    }

    const queue: QueryInspectionNode[] = [
        {
            ID: input.QueryID,
            Name: input.QueryName,
            SQL: input.SQL,
            SQLDialectID: input.SQLDialectID,
            ExternalDataSourceID: input.ExternalDataSourceID,
            LoadDialectRows: input.IsSaved && Boolean(input.QueryID),
        },
    ];

    while (queue.length > 0) {
        const node = queue.shift()!;
        if (node.ExternalDataSourceID) {
            throw new Error(
                `Approving SecurityMode = 'Definer' query '${input.QueryName}' was refused: composed query '${node.Name}' targets an external data source, which requires an Owner user.`,
            );
        }

        const bodies = await collectSQLBodiesForNodeAsync(node, input, readUser, dialectCache);
        if (bodies.length === 0) {
            throw new Error(
                `Approving SecurityMode = 'Definer' query '${input.QueryName}' was refused: query '${node.Name}' has empty SQL, so its referenced entities cannot be verified.`,
            );
        }

        for (const body of bodies) {
            await inspectSQLBodyAsync(body, node, input, catalog, readUser, visitedIDs, queue, resolvedEntities);
        }
    }

    return resolvedEntities;
}

/** Collects deduplicated `(SQL, Platform)` bodies from a query node's primary SQL and `MJ: Query SQLs` rows. */
async function collectSQLBodiesForNodeAsync(
    node: QueryInspectionNode,
    input: DefinerApprovalCheckInput,
    readUser: UserInfo,
    dialectCache: LazyDialectPlatformCache,
): Promise<SQLBodyToInspect[]> {
    const bodies: SQLBodyToInspect[] = [];
    const seen = new Set<string>();
    const addBody = async (sql: string | null | undefined, dialectID: string | null | undefined): Promise<void> => {
        const trimmed = sql?.trim() ?? '';
        if (!trimmed) return;
        const platform = await resolvePlatformForDialectIDAsync(dialectID, input.Platform, dialectCache, input.QueryName, node.Name);
        const key = `${platform}\n${trimmed}`;
        if (seen.has(key)) return;
        seen.add(key);
        bodies.push({ SQL: trimmed, Platform: platform });
    };

    await addBody(node.SQL, node.SQLDialectID);

    const dialectRows = node.DialectRows !== undefined
        ? node.DialectRows
        : node.LoadDialectRows && node.ID
            ? await loadStoredDialectRowsAsync(node.ID, input.Provider, readUser)
            : [];
    for (const row of dialectRows) {
        await addBody(row.SQL, row.SQLDialectID);
    }
    return bodies;
}

/** Parses one SQL body: queues any composed queries and resolves all entities across every template branch. */
async function inspectSQLBodyAsync(
    body: SQLBodyToInspect,
    node: QueryInspectionNode,
    input: DefinerApprovalCheckInput,
    catalog: readonly EntityInfo[],
    readUser: UserInfo,
    visitedIDs: UUIDSet,
    queue: QueryInspectionNode[],
    resolvedEntities: Map<string, EntityInfo>,
): Promise<void> {
    const queryDialect = GetQueryDialect(body.Platform);
    const template = QueryTemplate.Parse(body.SQL, queryDialect);
    const compAnalysis = template.CompositionReferences();
    if (!compAnalysis.Complete) {
        throw new Error(
            `Approving SecurityMode = 'Definer' query '${input.QueryName}' was refused: composition references in '${node.Name}' could not be parsed completely.`,
        );
    }

    if (compAnalysis.Value.length > 0) {
        const names = [...new Set(compAnalysis.Value.map((r) => r.Name.trim().toLowerCase()))];
        const candidates = await loadCompositionCandidatesAsync(names, input.Provider, readUser);
        for (const ref of compAnalysis.Value) {
            const match = MatchCompositionPath(ref.CategoryPath, ref.Name, candidates);
            if (match.Kind !== 'Exact' && match.Kind !== 'PartialPath') {
                throw new Error(
                    `Approving SecurityMode = 'Definer' query '${input.QueryName}' was refused: composed query '${ref.FullPath}' referenced by '${node.Name}' could not be resolved.`,
                );
            }
            if (!visitedIDs.Has(match.Target.ID)) {
                visitedIDs.Add(match.Target.ID);
                queue.push(match.Target);
            }
        }
    }

    const sqlDialect = parserDialectForPlatform(body.Platform);
    const views = TemplateSqlViews(body.SQL, queryDialect);
    if (views.length === 0) {
        throw new Error(
            `Approving SecurityMode = 'Definer' query '${input.QueryName}' was refused: SQL in '${node.Name}' produced no parseable SQL views.`,
        );
    }

    for (const view of views) {
        if (!view.Complete) {
            throw new Error(
                `Approving SecurityMode = 'Definer' query '${input.QueryName}' was refused: SQL in '${node.Name}' could not be parsed completely.`,
            );
        }
        if (ClientClauseScreen.ContainsDynamicSQL(view.Text, sqlDialect)) {
            throw new Error(
                `Approving SecurityMode = 'Definer' query '${input.QueryName}' was refused: dynamic SQL in '${node.Name}' cannot be verified against entity permissions.`,
            );
        }
        const branchEntities = resolveBranchEntities(view.Text, catalog, sqlDialect, input.QueryName, node.Name);
        for (const entity of branchEntities) {
            resolvedEntities.set(NormalizeUUID(entity.ID) || entity.Name.toLowerCase(), entity);
        }
    }
}

function resolveBranchEntities(
    sqlText: string,
    catalog: readonly EntityInfo[],
    sqlDialect: SQLParserDialect,
    rootQueryName: string,
    nodeName: string,
): EntityInfo[] {
    try {
        return ClientClauseScreen.ResolveStatementEntities(
            sqlText,
            catalog,
            sqlDialect,
            `Definer query '${nodeName}'`,
            undefined,
            GenericDatabaseProvider.SavedQueryRelationOptions,
        );
    } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Approving SecurityMode = 'Definer' query '${rootQueryName}' was refused: ${detail}`);
    }
}

/**
 * Enforces that a non-Owner approver can read `entity` **in full**:
 * - Not a system-only, record-access-index, or PostRunView-protected entity,
 * - Entity-level `CanRead === true`,
 * - No Read RLS filter (exempt from role RLS AND empty effective row-filter clause),
 * - No Field-Level Security read denials.
 */
function assertApproverHasFullReadOnEntity(entity: EntityInfo, user: UserInfo, queryName: string): void {
    if (ClientClauseScreen.IsSystemOnlyEntity(entity.Name) || ClientClauseScreen.IsRecordAccessIndexEntity(entity.Name)) {
        throw new Error(
            `Approving SecurityMode = 'Definer' query '${queryName}' was refused: entity '${entity.Name}' is restricted to system callers and cannot be read in full by this user.`,
        );
    }
    if (IsPostRunViewProtectedEntity(entity.Name)) {
        throw new Error(
            `Approving SecurityMode = 'Definer' query '${queryName}' was refused: entity '${entity.Name}' enforces row-level access via server hooks, so approving a Definer query over it requires an Owner user.`,
        );
    }
    const perms = entity.GetUserPermisions(user);
    if (!perms?.CanRead) {
        throw new Error(
            `Approving SecurityMode = 'Definer' query '${queryName}' was refused: approver does not have Read permission on entity '${entity.Name}'.`,
        );
    }
    const exemptFromRoleRLS = entity.UserExemptFromRowLevelSecurity(user, EntityPermissionType.Read);
    const effectiveRowFilter = entity.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Read, '');
    if (!exemptFromRoleRLS || effectiveRowFilter.length > 0) {
        throw new Error(
            `Approving SecurityMode = 'Definer' query '${queryName}' was refused: approver has a row-level security filter on entity '${entity.Name}' and cannot read it in full.`,
        );
    }
    if (entity.FieldLevelSecurityApplies && entity.GetDeniedReadFields(user).size > 0) {
        throw new Error(
            `Approving SecurityMode = 'Definer' query '${queryName}' was refused: approver is denied one or more fields on entity '${entity.Name}' and cannot read it in full.`,
        );
    }
}

/** Loads stored `MJ: Query SQLs` dialect rows for one query, bypassing caches and failing closed on error. */
async function loadStoredDialectRowsAsync(
    queryID: string,
    provider: IRunViewProvider,
    readUser: UserInfo,
): Promise<StoredQuerySQLRow[]> {
    const res = await provider.RunView<StoredQuerySQLRow>(
        {
            EntityName: 'MJ: Query SQLs',
            ExtraFilter: `QueryID='${EscapeSQLString(queryID)}'`,
            Fields: ['SQLDialectID', 'SQL'],
            ResultType: 'simple',
            BypassCache: true,
            IgnoreMaxRows: true,
        },
        readUser,
    );
    if (!res.Success) {
        throw new Error(`Could not read dialect SQL rows for query ${queryID}: ${res.ErrorMessage || 'unknown error'}`);
    }
    const rows = res.Results ?? [];
    for (const row of rows) {
        AssertStoredColumnsPresent(row, ['SQLDialectID', 'SQL'], `dialect rows of query ${queryID}`);
    }
    return rows;
}

/**
 * Loads composed query candidates by name directly from the database (bypassing cache) and merges
 * any additional cached entries from `QueryEngine.Instance.Queries`. Fails closed on DB errors.
 */
async function loadCompositionCandidatesAsync(
    names: readonly string[],
    provider: IRunViewProvider,
    readUser: UserInfo,
): Promise<ComposedCandidate[]> {
    const nameList = names.map((n) => `'${EscapeSQLString(n)}'`).join(', ');
    const queryView: RunViewParams = {
        EntityName: 'MJ: Queries',
        ExtraFilter: `LOWER(Name) IN (${nameList})`,
        Fields: ['ID', 'Name', 'CategoryID', 'SQL', 'SQLDialectID', 'ExternalDataSourceID'],
        ResultType: 'simple',
        BypassCache: true,
        IgnoreMaxRows: true,
    };
    const categoryView: RunViewParams = {
        EntityName: 'MJ: Query Categories',
        ExtraFilter: '',
        Fields: ['ID', 'Name', 'ParentID'],
        ResultType: 'simple',
        BypassCache: true,
        IgnoreMaxRows: true,
    };

    const [queriesRes, categoriesRes] = await runViewsCompatAsync(provider, [queryView, categoryView], readUser);
    if (!queriesRes?.Success || !categoriesRes?.Success) {
        throw new Error(
            `Could not read composed queries for Definer approval check: ${queriesRes?.ErrorMessage || categoriesRes?.ErrorMessage || 'unknown error'}`,
        );
    }

    const queryRows = (queriesRes.Results ?? []) as StoredComposedQueryRow[];
    const categoryRows = (categoriesRes.Results ?? []) as StoredCategoryRow[];
    for (const row of queryRows) {
        AssertStoredColumnsPresent(row, ['ID', 'Name', 'SQL'], `composed query row ${row.ID ?? '(unknown)'}`);
    }

    let dialectRows: StoredQuerySQLRow[] = [];
    if (queryRows.length > 0) {
        const idList = queryRows.map((q) => `'${EscapeSQLString(q.ID)}'`).join(', ');
        const sqlsRes = await provider.RunView<StoredQuerySQLRow>(
            {
                EntityName: 'MJ: Query SQLs',
                ExtraFilter: `QueryID IN (${idList})`,
                Fields: ['QueryID', 'SQLDialectID', 'SQL'],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            readUser,
        );
        if (!sqlsRes.Success) {
            throw new Error(`Could not read dialect SQL rows of composed queries: ${sqlsRes.ErrorMessage || 'unknown error'}`);
        }
        dialectRows = sqlsRes.Results ?? [];
        for (const row of dialectRows) {
            AssertStoredColumnsPresent(row, ['QueryID', 'SQLDialectID', 'SQL'], `dialect rows of composed queries`);
        }
    }

    const dialectRowsByQueryID = GroupByUUID(dialectRows, (s) => s.QueryID);
    const dbCandidates: ComposedCandidate[] = queryRows.map((q) => ({
        ID: q.ID,
        Name: q.Name,
        CategoryPath: buildCategoryPath(q.CategoryID, categoryRows),
        SQL: q.SQL,
        SQLDialectID: q.SQLDialectID ?? null,
        ExternalDataSourceID: q.ExternalDataSourceID ?? null,
        DialectRows: dialectRowsByQueryID.Get(q.ID) ?? [],
        LoadDialectRows: false,
    }));

    return mergeWithCachedCandidates(dbCandidates);
}

/** Merges DB-loaded candidates with `QueryEngine.Instance.Queries` (DB rows take precedence on ID match). */
function mergeWithCachedCandidates(dbCandidates: ComposedCandidate[]): ComposedCandidate[] {
    const engine = QueryEngine.Instance;
    const cachedQueries = engine?.Queries ?? [];
    if (cachedQueries.length === 0) {
        return dbCandidates;
    }
    const dbIDs = new UUIDSet(dbCandidates.map((c) => c.ID));
    const cachedSQLsByQueryID = GroupByUUID(engine.QuerySQLs ?? [], (s) => s.QueryID);
    const extras: ComposedCandidate[] = [];
    for (const q of cachedQueries) {
        if (dbIDs.Has(q.ID)) continue;
        extras.push({
            ID: q.ID,
            Name: q.Name,
            CategoryPath: q.CategoryPath ?? '',
            SQL: q.SQL,
            SQLDialectID: q.SQLDialectID ?? null,
            ExternalDataSourceID: q.ExternalDataSourceID ?? null,
            DialectRows: (cachedSQLsByQueryID.Get(q.ID) ?? [])
                .map((s) => ({ QueryID: s.QueryID, SQLDialectID: s.SQLDialectID, SQL: s.SQL })),
            LoadDialectRows: false,
        });
    }
    return [...dbCandidates, ...extras];
}

/** Runs batched views when supported by `provider`, falling back to sequential `RunView` calls. */
async function runViewsCompatAsync(
    provider: IRunViewProvider,
    views: RunViewParams[],
    user: UserInfo,
): Promise<Array<{ Success: boolean; Results?: unknown[]; ErrorMessage?: string }>> {
    if (typeof provider.RunViews === 'function') {
        return provider.RunViews(views, user);
    }
    const results: Array<{ Success: boolean; Results?: unknown[]; ErrorMessage?: string }> = [];
    for (const view of views) {
        results.push(await provider.RunView(view, user));
    }
    return results;
}

function buildCategoryPath(categoryID: string | null | undefined, categories: readonly StoredCategoryRow[]): string {
    if (!categoryID) return '';
    const byID = IndexByUUID(categories);
    const segments: string[] = [];
    const seen = new UUIDSet();
    let current: string | null | undefined = categoryID;
    while (current && !seen.Has(current)) {
        seen.Add(current);
        const cat = byID.Get(current);
        if (!cat) break;
        segments.unshift(cat.Name);
        current = cat.ParentID;
    }
    return segments.join('/');
}

/** Lazily resolves `SQLDialectID -> PlatformKey` from `QueryEngine`, querying `MJ: SQL Dialects` only on demand. */
class LazyDialectPlatformCache {
    private readonly cache = new Map<string, string>();
    private loadedFromDB = false;

    constructor(
        private readonly provider: IRunViewProvider,
        private readonly readUser: UserInfo,
    ) {
        for (const d of QueryEngine.Instance?.SQLDialects ?? []) {
            if (d.ID && d.PlatformKey) {
                this.cache.set(NormalizeUUID(d.ID), d.PlatformKey.trim().toLowerCase());
            }
        }
    }

    public async GetPlatformKeyAsync(dialectID: string): Promise<string | undefined> {
        const key = NormalizeUUID(dialectID);
        const cached = this.cache.get(key);
        if (cached !== undefined) {
            return cached;
        }
        if (this.loadedFromDB) {
            return undefined;
        }
        this.loadedFromDB = true;
        const res = await this.provider.RunView<StoredDialectRow>(
            {
                EntityName: 'MJ: SQL Dialects',
                Fields: ['ID', 'PlatformKey'],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            this.readUser,
        );
        if (res.Success && res.Results) {
            for (const d of res.Results) {
                if (d.ID && d.PlatformKey) {
                    this.cache.set(NormalizeUUID(d.ID), d.PlatformKey.trim().toLowerCase());
                }
            }
        }
        return this.cache.get(key);
    }
}

async function resolvePlatformForDialectIDAsync(
    dialectID: string | null | undefined,
    fallbackPlatform: DatabasePlatform,
    dialectCache: LazyDialectPlatformCache,
    rootQueryName: string,
    nodeName: string,
): Promise<DatabasePlatform> {
    if (!dialectID) {
        return fallbackPlatform;
    }
    const platformKey = await dialectCache.GetPlatformKeyAsync(dialectID);
    if (!platformKey) {
        return fallbackPlatform;
    }
    if (platformKey === 'sqlserver' || platformKey === 'postgresql') {
        return platformKey;
    }
    throw new Error(
        `Approving SecurityMode = 'Definer' query '${rootQueryName}' was refused: SQL dialect '${platformKey}' in '${nodeName}' cannot be verified against MemberJunction entity permissions.`,
    );
}

function parserDialectForPlatform(platform: DatabasePlatform): SQLParserDialect {
    return platform === 'postgresql' ? new PostgreSQLDialect() : new SQLServerDialect();
}
