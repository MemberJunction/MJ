/**
 * @fileoverview Server-side entity subclass and `PreRunView`/`PostRunView` read-security hooks
 * for `MJ: Search Scope Graphs` (Findings 404, 406, 430, 431, 432, 435):
 *
 * 1. **Read security (Findings 404 & 431):** Built on the shared {@link CreateProtectedEntityReadHooks}
 *    helper so non-Owner, non-system callers see ONLY rows whose graph they can `Read` OR whose
 *    scope they `Manage` (honoring explicit direct-user `'None'` deny), with exact visible
 *    `TotalRowCount` on paged, empty-page, and `count_only` queries, direct `InnerLoad` checks,
 *    and fail-closed behavior.
 * 2. **Write & delete authorization (Finding 430):** In `ValidateAsync()` (create, or any change
 *    to `GraphID`/`SearchScopeID`), `Save()` (bypass guard), and `Delete()`, requires `Manage` on
 *    every affected scope AND `Read` on every affected graph (both old and new on a move), refuses
 *    transaction-variable bindings on `GraphID`/`SearchScopeID`, and returns ONE neutral error
 *    message for missing and unreadable targets alike.
 * 3. **Permanent legacy `graphNames` retirement (Findings 406 & 432):** On create OR move into a
 *    scope, sets `ScopeConfig.hasGovernedGraphRows = true` and deletes legacy `graphNames` on the
 *    parent `MJ: Search Scopes` row in the SAME transaction — ONLY AFTER write authorization passes.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    RunView,
    RunViewParams,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    GraphEngine,
    MJSearchScopeEntity,
    MJSearchScopeGraphEntity,
    SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY,
} from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import {
    CreateProtectedEntityReadHooks,
    IsProtectedHookExemptUser,
    type ProtectedRowDecision,
    ReadProtectedRowStringField,
} from './ProtectedEntityReadHookHelper';

const SEARCH_SCOPE_GRAPHS_ENTITY_NAME = 'MJ: Search Scope Graphs';
const SEARCH_SCOPES_ENTITY_NAME = 'MJ: Search Scopes';
const SEARCH_SCOPE_PERMISSIONS_ENTITY_NAME = 'MJ: Search Scope Permissions';
const REQUIRED_SECURITY_FIELDS = ['ID', 'SearchScopeID', 'GraphID'] as const;

/** Neutral authorization refusal returned for missing, unreadable, or unmanageable scopes/graphs (Finding 430). */
export const SEARCH_SCOPE_GRAPH_ACCESS_DENIED_MESSAGE =
    'The specified search scope or graph does not exist or you do not have permission to modify its binding.';

interface ScopePermissionRow {
    SearchScopeID: string;
    UserID: string | null;
    RoleID: string | null;
    PermissionLevel: string | null;
}

function isMetadataProvider(value: unknown): value is IMetadataProvider {
    return Boolean(value && typeof value === 'object' && 'ProviderType' in value && 'EntityByName' in value);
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
    markInternal: (p: RunViewParams) => void,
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
    markInternal(params);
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

const searchScopeGraphHooks = CreateProtectedEntityReadHooks({
    EntityName: SEARCH_SCOPE_GRAPHS_ENTITY_NAME,
    LogTag: 'SearchScopeGraphReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => REQUIRED_SECURITY_FIELDS,
    EvaluateRows: async (rows, _params, user, provider): Promise<ProtectedRowDecision[]> => {
        const parsed: Array<{ ScopeID: string | null; GraphID: string | null }> = [];
        const distinctScopeIds = new UUIDSet();

        for (const row of rows) {
            const scopeId = ReadProtectedRowStringField(row, 'SearchScopeID');
            const graphId = ReadProtectedRowStringField(row, 'GraphID');
            parsed.push({ ScopeID: scopeId, GraphID: graphId });
            if (scopeId) {
                distinctScopeIds.Add(scopeId);
            }
        }

        const managedScopes = await resolveManagedScopeIds(
            Array.from(distinctScopeIds),
            user,
            provider,
            (p) => searchScopeGraphHooks.MarkInternalParams(p),
        );
        const graphReadCache = new UUIDMap<boolean>();

        const decisions: ProtectedRowDecision[] = [];
        for (const item of parsed) {
            if (!item.ScopeID || !item.GraphID) {
                decisions.push({ Action: 'Drop' });
                continue;
            }
            if (managedScopes.Has(item.ScopeID)) {
                decisions.push({ Action: 'Keep' });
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
            decisions.push(canRead ? { Action: 'Keep' } : { Action: 'Drop' });
        }
        return decisions;
    },
});

export const SearchScopeGraphPreRunViewHook = searchScopeGraphHooks.PreRunViewHook;
export const SearchScopeGraphPostRunViewHook = searchScopeGraphHooks.PostRunViewHook;

/**
 * Registers the `MJ: Search Scope Graphs` `PreRunView`/`PostRunView` security hooks and marks the
 * entity as PostRunView-protected so differential cache and raw SQL cannot bypass row filtering.
 * Idempotent.
 */
export function EnsureSearchScopeGraphReadHookRegistered(): void {
    searchScopeGraphHooks.EnsureRegistered();
}

/**
 * Marks `ScopeConfig` JSON with `hasGovernedGraphRows: true` AND strips any legacy `graphNames`
 * key (Findings 406 & 432). Always sets `Changed: true` unless `hasGovernedGraphRows` is already
 * `true` and `graphNames` is absent.
 */
export function StripLegacyGraphNamesFromScopeConfig(
    raw: string | null | undefined,
): { Changed: boolean; NextConfig: string | null; ParseError?: string } {
    let baseObj: Record<string, unknown> = {};
    if (typeof raw === 'string' && raw.trim().length > 0) {
        try {
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                const msg = 'Parent ScopeConfig JSON must be a JSON object.';
                LogError(`MJSearchScopeGraphEntityServer: ${msg}`);
                return { Changed: false, NextConfig: raw, ParseError: msg };
            }
            baseObj = { ...(parsed as Record<string, unknown>) };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`MJSearchScopeGraphEntityServer: could not parse parent ScopeConfig JSON while marking governed graph rows: ${msg}`);
            return { Changed: false, NextConfig: raw, ParseError: msg };
        }
    }
    const hadGraphNames = Object.prototype.hasOwnProperty.call(baseObj, 'graphNames');
    const alreadyMarked = baseObj[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] === true;
    if (!hadGraphNames && alreadyMarked) {
        return { Changed: false, NextConfig: raw ?? null };
    }
    delete baseObj['graphNames'];
    baseObj[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] = true;
    return { Changed: true, NextConfig: JSON.stringify(baseObj) };
}

async function authorizeScopeAndGraphAccess(
    scopeIds: readonly string[],
    graphIds: readonly string[],
    user: UserInfo | undefined,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (!user) {
        return SEARCH_SCOPE_GRAPH_ACCESS_DENIED_MESSAGE;
    }
    if (IsProtectedHookExemptUser(user, true)) {
        return null;
    }
    const uniqueScopes = Array.from(new UUIDSet(scopeIds.filter((id) => id.trim().length > 0)));
    const uniqueGraphs = Array.from(new UUIDSet(graphIds.filter((id) => id.trim().length > 0)));
    if (uniqueScopes.length === 0 || uniqueGraphs.length === 0) {
        return SEARCH_SCOPE_GRAPH_ACCESS_DENIED_MESSAGE;
    }

    const managedScopes = await resolveManagedScopeIds(
        uniqueScopes,
        user,
        provider,
        (p) => searchScopeGraphHooks.MarkInternalParams(p),
    );
    for (const sid of uniqueScopes) {
        if (!managedScopes.Has(sid)) {
            return SEARCH_SCOPE_GRAPH_ACCESS_DENIED_MESSAGE;
        }
    }

    for (const gid of uniqueGraphs) {
        try {
            const canRead = await GraphEngine.Instance.CanUserReadGraph(user, gid, provider);
            if (!canRead) {
                return SEARCH_SCOPE_GRAPH_ACCESS_DENIED_MESSAGE;
            }
        } catch (err: unknown) {
            LogError(`MJSearchScopeGraphEntityServer: CanUserReadGraph failed for '${gid}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
            return SEARCH_SCOPE_GRAPH_ACCESS_DENIED_MESSAGE;
        }
    }

    return null;
}

@RegisterClass(BaseEntity, SEARCH_SCOPE_GRAPHS_ENTITY_NAME)
export class MJSearchScopeGraphEntityServer extends MJSearchScopeGraphEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Search Scope Graphs' has single GUID PK 'ID'
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(CompositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const loaded = await super.InnerLoad(CompositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        return searchScopeGraphHooks.EnforceDirectLoad(this, this.ContextCurrentUser, provider);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const authError = await this.evaluateWriteAuthorizationAsync();
        if (authError) {
            result.Errors.push(authError);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isCreate = !this.IsSaved;
        const scopeIdField = this.GetFieldByName('SearchScopeID');
        const scopeMoved = !isCreate && scopeIdField?.Dirty === true;
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;

        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const authError = await this.evaluateWriteAuthorizationAsync();
            if (authError) {
                return this.refuseOperation(isCreate ? 'create' : 'update', authError.Message);
            }
        }

        if (!provider || provider.ProviderType !== 'Database' || (!isCreate && !scopeMoved)) {
            return super.Save(options);
        }

        // Finding 430: authorize BEFORE entering the system-user parent scope config update.
        const authError = await this.evaluateWriteAuthorizationAsync();
        if (authError) {
            return this.refuseOperation(isCreate ? 'create' : 'update', authError.Message);
        }

        // Findings 406 & 432: creating a governed row OR moving one into a scope marks
        // ScopeConfig.hasGovernedGraphRows = true and strips legacy graphNames in the SAME transaction.
        return RunInEntityTransaction(this.ProviderToUse, async () => {
            const saved = await super.Save(options);
            if (!saved) {
                return false;
            }
            if (!this.SearchScopeID) {
                return true;
            }
            await this.markParentScopeGovernedAsync(this.SearchScopeID, provider);
            return true;
        });
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider && provider.ProviderType === 'Database') {
            const storedScopeId = this.storedFieldString('SearchScopeID');
            const storedGraphId = this.storedFieldString('GraphID');
            const denial = await authorizeScopeAndGraphAccess(
                storedScopeId ? [storedScopeId] : [],
                storedGraphId ? [storedGraphId] : [],
                this.ContextCurrentUser,
                provider,
            );
            if (denial) {
                return this.refuseOperation('delete', denial);
            }
            if (storedScopeId) {
                // Finding 447: ensure pre-marker scopes also have hasGovernedGraphRows=true persisted
                // atomically when their governed row is deleted so legacy graphNames cannot resurrect.
                return RunInEntityTransaction(this.ProviderToUse, async () => {
                    await this.markParentScopeGovernedAsync(storedScopeId, provider);
                    return super.Delete(options);
                });
            }
        }
        return super.Delete(options);
    }

    private async evaluateWriteAuthorizationAsync(): Promise<ValidationErrorInfo | null> {
        if (IsSetByTransactionVariable(this, ['GraphID', 'SearchScopeID'])) {
            return new ValidationErrorInfo(
                'GraphID',
                'GraphID and SearchScopeID on MJ: Search Scope Graphs cannot be bound via transaction variables.',
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (!provider || provider.ProviderType !== 'Database') {
            return null;
        }
        const scopeField = this.GetFieldByName('SearchScopeID');
        const graphField = this.GetFieldByName('GraphID');
        const requiresAuth = !this.IsSaved || scopeField?.Dirty === true || graphField?.Dirty === true;
        if (!requiresAuth) {
            return null;
        }

        const affectedScopes: string[] = [];
        if (this.SearchScopeID) affectedScopes.push(this.SearchScopeID);
        if (this.IsSaved && typeof scopeField?.OldValue === 'string' && scopeField.OldValue.trim().length > 0) {
            affectedScopes.push(scopeField.OldValue);
        }

        const affectedGraphs: string[] = [];
        if (this.GraphID) affectedGraphs.push(this.GraphID);
        if (this.IsSaved && typeof graphField?.OldValue === 'string' && graphField.OldValue.trim().length > 0) {
            affectedGraphs.push(graphField.OldValue);
        }

        const denial = await authorizeScopeAndGraphAccess(
            affectedScopes,
            affectedGraphs,
            this.ContextCurrentUser,
            provider,
        );
        if (!denial) {
            return null;
        }
        return new ValidationErrorInfo('GraphID', denial, this.GraphID, ValidationErrorType.Failure);
    }

    private storedFieldString(fieldName: 'SearchScopeID' | 'GraphID'): string | null {
        const field = this.GetFieldByName(fieldName);
        if (this.IsSaved && typeof field?.OldValue === 'string' && field.OldValue.trim().length > 0) {
            return field.OldValue.trim();
        }
        const current = fieldName === 'SearchScopeID' ? this.SearchScopeID : this.GraphID;
        return typeof current === 'string' && current.trim().length > 0 ? current.trim() : null;
    }

    private async markParentScopeGovernedAsync(scopeId: string, provider: IMetadataProvider): Promise<void> {
        const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? this.ContextCurrentUser;
        const scope = await provider.GetEntityObject<MJSearchScopeEntity>(SEARCH_SCOPES_ENTITY_NAME, systemUser);
        const scopeLoaded = await scope.Load(scopeId);
        if (!scopeLoaded) {
            LogError(`MJSearchScopeGraphEntityServer.Save: failed loading parent scope '${scopeId}' to mark governed graph rows.`);
            throw new Error(`Failed loading parent search scope '${scopeId}' while marking governed graph rows.`);
        }
        const updated = StripLegacyGraphNamesFromScopeConfig(scope.ScopeConfig);
        if (updated.ParseError) {
            throw new Error(`Cannot mark parent search scope '${scopeId}' as governed because its ScopeConfig JSON is invalid: ${updated.ParseError}`);
        }
        if (!updated.Changed) {
            return;
        }
        scope.ScopeConfig = updated.NextConfig;
        const scopeSaved = await scope.Save();
        if (!scopeSaved) {
            const errMsg = scope.LatestResult?.CompleteMessage ?? 'unknown error';
            LogError(`MJSearchScopeGraphEntityServer.Save: failed updating parent ScopeConfig on scope '${scopeId}': ${errMsg}`);
            throw new Error(`Failed updating parent ScopeConfig on scope '${scopeId}': ${errMsg}`);
        }
    }

    private refuseOperation(type: BaseEntityResult['Type'], message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}

EnsureSearchScopeGraphReadHookRegistered();
