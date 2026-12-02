/**
 * @fileoverview Server-side entity subclass and `PreRunView`/`PostRunView` read-security hooks
 * for `MJ: Search Scope Graphs` (Findings 404 & 406):
 *
 * 1. **Read security (Finding 404):** `vwSearchScopeGraphs` joins the bound graph's `Name`.
 *    Non-Owner, non-system callers may read a `MJ: Search Scope Graphs` row ONLY when they hold
 *    `Read` permission on `row.GraphID` OR hold `Manage` permission on `row.SearchScopeID` in
 *    `MJ: Search Scope Permissions` (direct user grant or role grant, respecting explicit direct
 *    user `'None'` deny). Enforced across `RunView` (including `count_only` and narrow `Fields`)
 *    and direct `InnerLoad`, failing closed on any permission-read error. Registered with
 *    `RegisterPostRunViewProtectedEntity` so raw SQL / saved queries / differential cache cannot
 *    bypass the hook.
 * 2. **Legacy `ScopeConfig.graphNames` removal on first governed row (Finding 406):** When a new
 *    `MJ: Search Scope Graphs` row is created, removes any legacy `graphNames` key from the parent
 *    `MJ: Search Scopes.ScopeConfig` inside the same database transaction so deleting the last
 *    governed row later can NEVER resurrect legacy `ScopeConfig.graphNames`.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    CompositeKey,
    EntitySaveOptions,
    GetDataHooks,
    IMetadataProvider,
    LogError,
    Metadata,
    PostRunViewHook,
    PreRunViewHook,
    RegisterDataHook,
    RegisterPostRunViewProtectedEntity,
    RunInEntityTransaction,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GraphEngine,
    MJSearchScopeEntity,
    MJSearchScopeGraphEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    EntityNamesMatch,
    ResolveTargetEntityNameAsync,
    StripSyntheticFieldsFromRow,
} from './ArtifactSecurityHookHelpers';
import { IsGraphOwnerUser } from './graphPermissionGuard';

const SEARCH_SCOPE_GRAPHS_ENTITY_NAME = 'MJ: Search Scope Graphs';
const SEARCH_SCOPES_ENTITY_NAME = 'MJ: Search Scopes';
const SEARCH_SCOPE_PERMISSIONS_ENTITY_NAME = 'MJ: Search Scope Permissions';
const REQUIRED_SECURITY_FIELDS = ['ID', 'SearchScopeID', 'GraphID'] as const;

const GLOBAL_KEY_INTERNAL_PARAMS = '__MJ_INTERNAL_SEARCH_SCOPE_GRAPH_SEC_PARAMS__';
const GLOBAL_KEY_ORIGINAL_FIELDS = '__MJ_ORIGINAL_SEARCH_SCOPE_GRAPH_FIELDS_BY_PARAMS__';

function getInternalParamsSet(): WeakSet<object> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_INTERNAL_PARAMS];
        if (existing instanceof WeakSet) {
            return existing;
        }
        const created = new WeakSet<object>();
        store[GLOBAL_KEY_INTERNAL_PARAMS] = created;
        return created;
    }
    return new WeakSet<object>();
}

function getOriginalFieldsMap(): WeakMap<RunViewParams, string[]> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_ORIGINAL_FIELDS];
        if (existing instanceof WeakMap) {
            return existing;
        }
        const created = new WeakMap<RunViewParams, string[]>();
        store[GLOBAL_KEY_ORIGINAL_FIELDS] = created;
        return created;
    }
    return new WeakMap<RunViewParams, string[]>();
}

function isExemptUser(user: UserInfo | undefined): boolean {
    if (!user) {
        return false;
    }
    if (IsGraphOwnerUser(user)) {
        return true;
    }
    const sysUser = UserCache.Instance.GetSystemUser();
    return Boolean(sysUser?.ID && user.ID && UUIDsEqual(user.ID, sysUser.ID));
}

function resolveProvider(hookProvider: IMetadataProvider | undefined): IMetadataProvider | null {
    return hookProvider ?? Metadata.Provider ?? null;
}

function readRowStringField(row: unknown, fieldName: 'ID' | 'SearchScopeID' | 'GraphID'): string {
    if (!row || typeof row !== 'object') {
        return '';
    }
    if (row instanceof MJSearchScopeGraphEntity) {
        if (fieldName === 'ID') return row.ID ?? '';
        if (fieldName === 'SearchScopeID') return row.SearchScopeID ?? '';
        return row.GraphID ?? '';
    }
    if (row instanceof BaseEntity) {
        const val = row.GetFieldByName(fieldName)?.Value;
        return typeof val === 'string' ? val.trim() : '';
    }
    const val = (row as Record<string, unknown>)[fieldName];
    return typeof val === 'string' ? val.trim() : '';
}

interface ScopePermissionRow {
    SearchScopeID: string;
    UserID: string | null;
    RoleID: string | null;
    PermissionLevel: string | null;
}

/**
 * Resolves the subset of `scopeIds` on which `user` holds `Manage` permission in
 * `MJ: Search Scope Permissions` (direct user grant or role grant, honoring explicit direct
 * user `'None'` deny). Fails closed (returns empty set) if the permission read fails.
 */
async function resolveManagedScopeIds(
    scopeIds: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const managed = new UUIDSet();
    const uniqueScopeIds = Array.from(new UUIDSet(scopeIds.filter((id) => id.trim().length > 0)));
    if (uniqueScopeIds.length === 0 || !user.ID) {
        return managed;
    }
    if (!provider.EntityByName(SEARCH_SCOPE_PERMISSIONS_ENTITY_NAME)) {
        return managed;
    }
    let systemUser: UserInfo | undefined;
    try {
        systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? undefined;
    } catch (err: unknown) {
        LogError(`SearchScopeGraphReadSecurityHook: failed resolving system user for scope admin check: ${err instanceof Error ? err.message : String(err)}`);
        return managed;
    }
    const readUser = systemUser ?? user;
    const inList = uniqueScopeIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const params: RunViewParams = {
        EntityName: SEARCH_SCOPE_PERMISSIONS_ENTITY_NAME,
        ExtraFilter: `[SearchScopeID] IN (${inList})`,
        Fields: ['SearchScopeID', 'UserID', 'RoleID', 'PermissionLevel'],
        ResultType: 'simple',
        IgnoreMaxRows: true,
    };
    getInternalParamsSet().add(params);
    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<ScopePermissionRow>(params, readUser);
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(`SearchScopeGraphReadSecurityHook: failed reading MJ: Search Scope Permissions; failing closed: ${res.ErrorMessage ?? 'unknown error'}`);
            return managed;
        }
        const userRoleIds = new UUIDSet(
            (user.UserRoles ?? [])
                .map((r) => r.RoleID)
                .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
        );
        const byScope = new UUIDMap<ScopePermissionRow[]>();
        for (const row of res.Results) {
            if (!row.SearchScopeID) continue;
            const list = byScope.Get(row.SearchScopeID) ?? [];
            list.push(row);
            byScope.Set(row.SearchScopeID, list);
        }
        const userIdSet = new UUIDSet([user.ID]);
        for (const [scopeId, rows] of byScope) {
            const directRows = rows.filter((r) => r.UserID != null && userIdSet.Has(r.UserID));
            if (directRows.some((r) => r.PermissionLevel === 'None')) {
                continue;
            }
            if (directRows.some((r) => r.PermissionLevel === 'Manage')) {
                managed.Add(scopeId);
                continue;
            }
            const roleManage = rows.some(
                (r) => !r.UserID && r.RoleID && userRoleIds.Has(r.RoleID) && r.PermissionLevel === 'Manage',
            );
            if (roleManage) {
                managed.Add(scopeId);
            }
        }
    } catch (err: unknown) {
        LogError(`SearchScopeGraphReadSecurityHook: exception reading MJ: Search Scope Permissions; failing closed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return managed;
}

/**
 * Evaluates which indices of `rows` the caller is allowed to see (`CanUserReadGraph(graphId)` OR
 * `Manage` permission on `scopeId`). Fails closed on any missing ID or permission check error.
 */
async function findDeniedSearchScopeGraphRowIndices(
    rows: readonly unknown[],
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<Set<number>> {
    const denied = new Set<number>();
    const parsed: Array<{ Index: number; ScopeID: string; GraphID: string }> = [];
    const distinctScopeIds = new UUIDSet();
    const distinctGraphIds = new UUIDSet();

    for (let i = 0; i < rows.length; i++) {
        const scopeId = readRowStringField(rows[i], 'SearchScopeID');
        const graphId = readRowStringField(rows[i], 'GraphID');
        if (!scopeId || !graphId) {
            denied.add(i);
            continue;
        }
        parsed.push({ Index: i, ScopeID: scopeId, GraphID: graphId });
        distinctScopeIds.Add(scopeId);
        distinctGraphIds.Add(graphId);
    }
    if (parsed.length === 0) {
        return denied;
    }

    const managedScopes = await resolveManagedScopeIds(Array.from(distinctScopeIds), user, provider);
    const graphReadCache = new UUIDMap<boolean>();
    for (const item of parsed) {
        if (managedScopes.Has(item.ScopeID)) {
            continue;
        }
        let canRead = graphReadCache.Get(item.GraphID);
        if (canRead === undefined) {
            try {
                canRead = await GraphEngine.Instance.CanUserReadGraph(user, item.GraphID, provider);
            } catch (err: unknown) {
                LogError(`SearchScopeGraphReadSecurityHook: graph read check failed for graph '${item.GraphID}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
                canRead = false;
            }
            graphReadCache.Set(item.GraphID, canRead);
        }
        if (!canRead) {
            denied.add(item.Index);
        }
    }
    return denied;
}

export const SearchScopeGraphPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewParams> => {
    if (!params || !contextUser || getInternalParamsSet().has(params) || isExemptUser(contextUser)) {
        return params;
    }
    const provider = resolveProvider(hookProvider);
    if (!provider || provider.ProviderType !== 'Database') {
        return params;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, SEARCH_SCOPE_GRAPHS_ENTITY_NAME, provider)) {
        return params;
    }
    if (!Array.isArray(params.Fields) || params.Fields.length === 0 || params.ResultType === 'count_only') {
        return params;
    }
    const existingLower = new Set(params.Fields.map((f) => f.trim().toLowerCase()));
    const missing = REQUIRED_SECURITY_FIELDS.filter((f) => !existingLower.has(f.toLowerCase()));
    if (missing.length === 0) {
        return params;
    }
    getOriginalFieldsMap().set(params, [...params.Fields]);
    return {
        ...params,
        Fields: [...params.Fields, ...missing],
    };
};

export const SearchScopeGraphPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewResult> => {
    if (!results?.Success || !params || !contextUser || getInternalParamsSet().has(params) || isExemptUser(contextUser)) {
        return results;
    }
    const provider = resolveProvider(hookProvider);
    if (!provider || provider.ProviderType !== 'Database') {
        return results;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, SEARCH_SCOPE_GRAPHS_ENTITY_NAME, provider)) {
        return results;
    }
    const originalFields = getOriginalFieldsMap().get(params);
    if (originalFields) {
        getOriginalFieldsMap().delete(params);
    }

    try {
        if (params.ResultType === 'count_only') {
            return await adjustCountOnlyResult(params, results, contextUser, provider);
        }
        const rows = Array.isArray(results.Results) ? (results.Results as unknown[]) : [];
        if (rows.length === 0) {
            return results;
        }
        const denied = await findDeniedSearchScopeGraphRowIndices(rows, contextUser, provider);
        const kept: unknown[] = [];
        for (let i = 0; i < rows.length; i++) {
            if (denied.has(i)) {
                continue;
            }
            const row = rows[i];
            kept.push(
                originalFields && row != null && typeof row === 'object'
                    ? StripSyntheticFieldsFromRow(row, originalFields)
                    : row,
            );
        }
        if (denied.size === 0 && !originalFields) {
            return results;
        }
        const removed = rows.length - kept.length;
        return {
            ...results,
            Results: kept,
            RowCount: kept.length,
            TotalRowCount: Math.max(
                kept.length,
                (results.TotalRowCount ?? results.RowCount ?? rows.length) - removed,
            ),
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`SearchScopeGraphPostRunViewHook failed; failing closed: ${msg}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
};

async function adjustCountOnlyResult(
    params: RunViewParams,
    results: RunViewResult,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<RunViewResult> {
    const rawCount = results.TotalRowCount ?? 0;
    if (rawCount <= 0) {
        return results;
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
    const probeParams: RunViewParams = {
        EntityName: SEARCH_SCOPE_GRAPHS_ENTITY_NAME,
        ExtraFilter: params.ExtraFilter,
        Fields: [...REQUIRED_SECURITY_FIELDS],
        ResultType: 'simple',
        IgnoreMaxRows: true,
    };
    getInternalParamsSet().add(probeParams);
    const probeRes = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(probeParams, systemUser);
    if (!probeRes.Success) {
        LogError(`SearchScopeGraphPostRunViewHook count_only probe failed; failing closed: ${probeRes.ErrorMessage}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    const probeRows = Array.isArray(probeRes.Results) ? probeRes.Results : [];
    if (probeRows.length === 0) {
        return { ...results, TotalRowCount: 0 };
    }
    const denied = await findDeniedSearchScopeGraphRowIndices(probeRows, user, provider);
    return {
        ...results,
        TotalRowCount: Math.max(0, probeRows.length - denied.size),
    };
}

/**
 * Registers the `MJ: Search Scope Graphs` `PreRunView`/`PostRunView` security hooks and marks the
 * entity as PostRunView-protected so differential cache and raw SQL cannot bypass row filtering.
 * Idempotent.
 */
export function EnsureSearchScopeGraphReadHookRegistered(): void {
    const existingPre = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!existingPre.includes(SearchScopeGraphPreRunViewHook)) {
        RegisterDataHook('PreRunView', SearchScopeGraphPreRunViewHook);
    }
    const existingPost = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!existingPost.includes(SearchScopeGraphPostRunViewHook)) {
        RegisterDataHook('PostRunView', SearchScopeGraphPostRunViewHook);
    }
    RegisterPostRunViewProtectedEntity(SEARCH_SCOPE_GRAPHS_ENTITY_NAME);
}

/**
 * Strips legacy `graphNames` from a scope's `ScopeConfig` JSON string when present.
 * Returns `{ Changed: false, NextConfig: raw }` when no `graphNames` key exists.
 */
export function StripLegacyGraphNamesFromScopeConfig(
    raw: string | null | undefined,
): { Changed: boolean; NextConfig: string | null } {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return { Changed: false, NextConfig: raw ?? null };
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { Changed: false, NextConfig: raw };
        }
        const obj = { ...(parsed as Record<string, unknown>) };
        if (!Object.prototype.hasOwnProperty.call(obj, 'graphNames')) {
            return { Changed: false, NextConfig: raw };
        }
        delete obj['graphNames'];
        const nextConfig = Object.keys(obj).length > 0 ? JSON.stringify(obj) : null;
        return { Changed: true, NextConfig: nextConfig };
    } catch (err: unknown) {
        LogError(`MJSearchScopeGraphEntityServer: could not parse parent ScopeConfig JSON while clearing legacy graphNames: ${err instanceof Error ? err.message : String(err)}`);
        return { Changed: false, NextConfig: raw };
    }
}

@RegisterClass(BaseEntity, SEARCH_SCOPE_GRAPHS_ENTITY_NAME)
export class MJSearchScopeGraphEntityServer extends MJSearchScopeGraphEntity {
    public override async InnerLoad(CompositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const loaded = await super.InnerLoad(CompositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const user = this.ContextCurrentUser;
        if (!user || isExemptUser(user)) {
            return true;
        }
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;
        if (!provider || provider.ProviderType !== 'Database') {
            return true;
        }
        const denied = await findDeniedSearchScopeGraphRowIndices([this], user, provider);
        if (denied.has(0)) {
            this.NewRecord();
            return false;
        }
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isCreate = !this.IsSaved;
        if (!isCreate) {
            return super.Save(options);
        }
        const provider = this.ProviderToUse as unknown as IMetadataProvider | undefined;
        if (!provider || provider.ProviderType !== 'Database') {
            return super.Save(options);
        }

        // Finding 406: creating a governed MJ: Search Scope Graphs row removes legacy
        // ScopeConfig.graphNames on the parent scope in the SAME transaction so deleting
        // the last governed row later can never resurrect legacy graphNames.
        return RunInEntityTransaction(this.ProviderToUse, async () => {
            const saved = await super.Save(options);
            if (!saved) {
                return false;
            }
            if (!this.SearchScopeID) {
                return true;
            }
            const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? this.ContextCurrentUser;
            const scope = await provider.GetEntityObject<MJSearchScopeEntity>(SEARCH_SCOPES_ENTITY_NAME, systemUser);
            const scopeLoaded = await scope.Load(this.SearchScopeID);
            if (!scopeLoaded) {
                LogError(`MJSearchScopeGraphEntityServer.Save: failed loading parent scope '${this.SearchScopeID}' to clear legacy ScopeConfig.graphNames.`);
                throw new Error(`Failed loading parent search scope '${this.SearchScopeID}' while clearing legacy graphNames.`);
            }
            const stripped = StripLegacyGraphNamesFromScopeConfig(scope.ScopeConfig);
            if (!stripped.Changed) {
                return true;
            }
            scope.ScopeConfig = stripped.NextConfig;
            const scopeSaved = await scope.Save();
            if (!scopeSaved) {
                const errMsg = scope.LatestResult?.CompleteMessage ?? 'unknown error';
                LogError(`MJSearchScopeGraphEntityServer.Save: failed clearing legacy ScopeConfig.graphNames on scope '${this.SearchScopeID}': ${errMsg}`);
                throw new Error(`Failed clearing legacy ScopeConfig.graphNames on scope '${this.SearchScopeID}': ${errMsg}`);
            }
            return true;
        });
    }
}

EnsureSearchScopeGraphReadHookRegistered();
