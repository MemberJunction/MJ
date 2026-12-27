import {
    GranteeType,
    IMetadataProvider,
    IRunViewProvider,
    LogError,
    Metadata,
    NormalizedPermission,
    PermissionAction,
    PermissionCheckResult,
    PermissionProviderBase,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, MJGlobal, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MJGraphPermissionEntity } from '../../generated/entity_subclasses';

/**
 * Canonical mapping from `MJ: Graph Permissions.PermissionLevel` to normalized
 * {@link PermissionAction} values. Exported so graph-level enforcement callers
 * (e.g., Wave 3 RLS and service guards) check the exact same action tokens.
 */
export const GRAPH_PERMISSION_LEVEL_ACTIONS: Readonly<
    Record<MJGraphPermissionEntity['PermissionLevel'], readonly PermissionAction[]>
> = {
    None: [],
    Read: ['Read'],
    Use: ['Read', 'Execute'],
    Approve: ['Read', 'Execute', 'Admin'],
};

interface GraphPermissionRow {
    ID: string;
    GraphID: string;
    RoleID: string | null;
    UserID: string | null;
    Role?: string | null;
    User?: string | null;
    Graph?: string | null;
    PermissionLevel: MJGraphPermissionEntity['PermissionLevel'];
}

interface EvaluatedUserGraphPermissions {
    actions: PermissionAction[];
    deniedByRow: GraphPermissionRow | null;
}

function isRunViewProvider(provider: IMetadataProvider | undefined): provider is IMetadataProvider & IRunViewProvider {
    return provider != null && 'RunView' in provider && typeof provider.RunView === 'function';
}

/** ClassFactory registration key for {@link GraphPermissionProvider} and downstream subclasses. */
export const GRAPH_PERMISSION_PROVIDER_KEY = 'MJGraphPermissionProvider';

let defaultGraphPermissionProvider: GraphPermissionProvider | null = null;

/**
 * Returns `true` when a downstream subclass/override of {@link GraphPermissionProvider} is
 * registered in `MJGlobal.Instance.ClassFactory` under {@link GRAPH_PERMISSION_PROVIDER_KEY}
 * (i.e., the highest-priority registration resolves to a constructor other than stock
 * {@link GraphPermissionProvider}).
 *
 * Used by RLS-equivalence fast-paths (`GraphEngine` stored-edge preload and `CanonGraphEngine`
 * graph listing) to fall back to `RunView` / `FilterNodesForUser` whenever a custom provider is
 * active, guaranteeing host `PreRunView` security hooks run rather than being bypassed by the
 * stock `[__mj].[GraphPermission]`-equivalence assumption.
 */
export function HasCustomGraphPermissionProvider(): boolean {
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(
        PermissionProviderBase,
        GRAPH_PERMISSION_PROVIDER_KEY,
    );
    return registration != null && registration.SubClass !== GraphPermissionProvider;
}

/**
 * Resolves the active {@link GraphPermissionProvider} via `MJGlobal.Instance.ClassFactory`,
 * allowing downstream multi-tenant layers to subclass and re-register under
 * {@link GRAPH_PERMISSION_PROVIDER_KEY} without modifying MJ core. Falls back to the stock
 * {@link GraphPermissionProvider} when no override is registered.
 *
 * Uses `TryCreateInstance` because {@link PermissionProviderBase} is decorated with
 * `@RequiresSubclass()`, which causes `CreateInstance` to throw when no subclass is
 * registered for {@link GRAPH_PERMISSION_PROVIDER_KEY}. Registered overrides should be
 * stateless with respect to request/tenant context (all methods accept `contextUser`).
 *
 * Runtime contracts for downstream subclasses:
 * - **Generic `RunView` reads (both narrowing and widening):** Generic entity reads on
 *   `MJ: Graphs`, `MJ: Graph Links`, `MJ: Graph Concepts`, `MJ: Graph Edges`, and
 *   `MJ: Graph Contradiction Sweep Verdicts` are governed in SQL by the stock filters in
 *   `GRAPH_SUBSUMED_READ_RLS_FILTER_IDS` (which query `[__mj].[GraphPermission]` directly and do
 *   not invoke this provider). A TypeScript subclass alone only governs code paths that resolve
 *   `GetGraphPermissionProvider()` (graph permission checks, `GraphEngine`, `CanonGraphEngine`,
 *   and server hooks calling this helper). For generic `RunView` entity reads, **both narrowing
 *   and widening** require either matching `[__mj].[GraphPermission]` rows or a trusted host
 *   `PreRunView` security predicate (`AttachServerSecurityPredicate(..., { ReplacesAppLayerRoleFilter: true, SubsumedRoleFilterIDs: GRAPH_SUBSUMED_READ_RLS_FILTER_IDS })` when native DB RLS is off).
 * - **RLS-equivalence fast-paths:** Registering a `GraphPermissionProvider` subclass is the switch
 *   that turns the fast-paths off ({@link HasCustomGraphPermissionProvider} returns `true`), causing
 *   `GraphEngine` stored-edge preload and `CanonGraphEngine` graph-listing paths to fall back to
 *   `RunView` / `FilterNodesForUser` so host `PreRunView` hooks always run. A host that attaches a
 *   `PreRunView` predicate while keeping the stock `GraphPermissionProvider` still takes the
 *   fast-paths unless it registers a subclass.
 * - **Owner & Admin semantics:** `Type === 'Owner'` bypasses `GetGraphPermissionProvider()`
 *   entirely, and `IsGraphAdminUser(user)` returns `true` unless the custom provider returns
 *   `MatchedPermission: { Effect: 'Deny' }`.
 * - **Single `ClassFactory` slot & shape check:** The highest-priority registration wins; if
 *   multiple downstream packages independently register under {@link GRAPH_PERMISSION_PROVIDER_KEY}
 *   in the same host, they must chain subclasses or back access with shared SQL rows. Any registered
 *   class must extend {@link GraphPermissionProvider} (otherwise `GetGraphPermissionProvider()`
 *   throws immediately instead of failing at a call site).
 */
export function GetGraphPermissionProvider(): GraphPermissionProvider {
    const resolution = MJGlobal.Instance.ClassFactory.TryCreateInstance<PermissionProviderBase>(
        PermissionProviderBase,
        GRAPH_PERMISSION_PROVIDER_KEY,
    );
    if (resolution.Resolved && resolution.Instance) {
        if (!(resolution.Instance instanceof GraphPermissionProvider)) {
            const actualName = resolution.Instance.constructor?.name ?? typeof resolution.Instance;
            throw new Error(
                `ClassFactory registration for '${GRAPH_PERMISSION_PROVIDER_KEY}' resolved to '${actualName}', which does not extend GraphPermissionProvider.`,
            );
        }
        return resolution.Instance;
    }
    if (!defaultGraphPermissionProvider) {
        defaultGraphPermissionProvider = new GraphPermissionProvider();
    }
    return defaultGraphPermissionProvider;
}

/**
 * Wraps `MJ: Graph Permissions` behind the unified {@link PermissionProviderBase} contract.
 *
 * `GraphPermission` rows grant either a `User` (via `UserID`) or a `Role` (via `RoleID`),
 * enforced by `CK_GraphPermission_Principal`, with hierarchical `PermissionLevel` values:
 * - `'None'`    -> `[]` (no access; a user-direct `'None'` row acts as an explicit deny that beats any role grant, matching `SearchScopePermissionResolver`)
 * - `'Read'`    -> `['Read']`
 * - `'Use'`     -> `['Read', 'Execute']`
 * - `'Approve'` -> `['Read', 'Execute', 'Admin']`
 *
 * When no user-direct `'None'` row applies, User+Role grants for the same user are OR-aggregated across matching rows.
 * `resourceType` is `'Graphs'`; `resourceId` is the `MJ: Graphs` ID.
 */
@RegisterClass(PermissionProviderBase, GRAPH_PERMISSION_PROVIDER_KEY)
export class GraphPermissionProvider extends PermissionProviderBase {
    readonly DomainName = 'Graph Permissions';
    readonly Description =
        'User- or role-level permissions on semantic graphs (MJ: Graph Permissions). Hierarchical levels: None, Read (Read), Use (Read, Execute), and Approve (Read, Execute, Admin). Closed by default for new graphs until granted; MJ Canon ships with Read for the UI role.';
    readonly SupportedGranteeTypes: GranteeType[] = ['User', 'Role'];
    readonly SupportedActions: PermissionAction[] = ['Read', 'Execute', 'Admin'];
    readonly SupportsDeny = true;

    public override GetResourceTypes(): string[] {
        return ['Graphs'];
    }

    public async GetDirectUserDeniedGraphIds(
        user: UserInfo,
        graphIds: readonly string[],
        provider?: IMetadataProvider
    ): Promise<UUIDSet> {
        const unique = Array.from(new UUIDSet(graphIds.filter((g) => typeof g === 'string' && g.trim().length > 0)));
        if (unique.length === 0) {
            return new UUIDSet();
        }
        if (this.validateActiveUser(user)) {
            return new UUIDSet(unique);
        }
        const escapedUserId = EscapeSQLString(user.ID);
        const inList = unique.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const rows = await this.runGraphPermissionView(
            `UserID='${escapedUserId}' AND PermissionLevel='None' AND GraphID IN (${inList})`,
            ['ID', 'GraphID', 'UserID', 'PermissionLevel'],
            'GetDirectUserDeniedGraphIds',
            provider,
            user
        );
        const denied = new UUIDSet();
        for (const row of rows) {
            if (this.isUserDirectDeny(user, row)) {
                denied.Add(row.GraphID);
            }
        }
        return denied;
    }

    public async CheckPermission(
        user: UserInfo,
        _resourceType: string,
        resourceId: string | null,
        action: PermissionAction,
        provider?: IMetadataProvider
    ): Promise<PermissionCheckResult> {
        const userDenyReason = this.validateActiveUser(user);
        if (userDenyReason) {
            return {
                Allowed: false,
                DomainName: this.DomainName,
                Reason: userDenyReason,
            };
        }

        if (!resourceId) {
            return {
                Allowed: false,
                DomainName: this.DomainName,
                Reason: 'Graph permissions require a specific graph ID',
            };
        }

        const rows = (await this.fetchPermissionsForGraph(resourceId, provider, user)).filter((r) =>
            UUIDsEqual(r.GraphID, resourceId),
        );
        const { actions, deniedByRow } = this.evaluateUserRows(user, rows);
        if (deniedByRow) {
            return {
                Allowed: false,
                DomainName: this.DomainName,
                Reason: `User has an explicit 'None' deny on graph '${resourceId}'`,
                MatchedPermission: this.buildNormalizedPermission({
                    resourceType: 'Graphs',
                    resourceId,
                    resourceName: deniedByRow.Graph ?? undefined,
                    granteeType: 'User',
                    granteeId: user.ID,
                    granteeName: user.Name,
                    actions: [...this.SupportedActions],
                    effect: 'Deny',
                    sourceRecordId: deniedByRow.ID,
                }),
            };
        }

        const allowed = actions.includes(action);
        return {
            Allowed: allowed,
            DomainName: this.DomainName,
            Reason: allowed
                ? `User has ${action} via user or role grant on graph '${resourceId}'`
                : `User has no ${action} permission on graph '${resourceId}'`,
        };
    }

    public async GetEffectivePermissions(
        user: UserInfo,
        _resourceType: string,
        resourceId: string,
        provider?: IMetadataProvider
    ): Promise<NormalizedPermission[]> {
        if (this.validateActiveUser(user)) {
            return [];
        }

        const rows = (await this.fetchPermissionsForGraph(resourceId, provider, user)).filter((r) =>
            UUIDsEqual(r.GraphID, resourceId),
        );
        const { actions, deniedByRow } = this.evaluateUserRows(user, rows);
        if (deniedByRow || actions.length === 0) {
            return [];
        }

        const resourceName = rows.find((row) => row.Graph)?.Graph ?? undefined;
        return [
            this.buildNormalizedPermission({
                resourceType: 'Graphs',
                resourceId,
                resourceName,
                granteeType: 'User',
                granteeId: user.ID,
                granteeName: user.Name,
                actions,
            }),
        ];
    }

    public async GetUserResources(
        user: UserInfo,
        resourceType?: string,
        provider?: IMetadataProvider
    ): Promise<NormalizedPermission[]> {
        if (this.validateActiveUser(user)) {
            return [];
        }
        if (resourceType && resourceType !== 'Graphs') {
            return [];
        }

        const rows = await this.fetchUserGraphRows(user, provider);
        const byGraph = this.groupRowsByGraph(user, rows);
        if (byGraph.Size === 0) {
            return [];
        }

        return this.buildUserResourceResults(user, byGraph);
    }

    public async GetResourcePermissions(
        resourceType: string,
        resourceId: string,
        provider?: IMetadataProvider
    ): Promise<NormalizedPermission[]> {
        if (resourceType !== 'Graphs') {
            return [];
        }

        const rows = await this.fetchPermissionsForGraph(resourceId, provider);
        if (rows.length === 0) {
            return [];
        }

        const md = provider ?? Metadata.Provider;
        const resourceName = rows.find((row) => row.Graph)?.Graph ?? undefined;
        return this.mapResourceRows(rows, resourceId, resourceName, md);
    }

    private validateActiveUser(user: UserInfo | null | undefined): string | null {
        if (!user || !user.ID) {
            return 'A valid active user is required to check graph permissions';
        }
        if (user.IsActive === false) {
            return `User '${user.Name ?? user.ID}' is inactive and denied graph access`;
        }
        return null;
    }

    private async resolveSystemUser(provider?: IMetadataProvider): Promise<UserInfo | null> {
        try {
            const source = MJGlobal.Instance.ClassFactory.CreateInstance<WellKnownUserSource>(WellKnownUserSource);
            return (await source?.GetSystemUser(provider)) ?? null;
        } catch (error) {
            LogError(
                `${this.constructor.name}.resolveSystemUser: failed to resolve server system user: ${error instanceof Error ? error.message : String(error)}`
            );
            return null;
        }
    }

    private async runGraphPermissionView(
        extraFilter: string,
        fields: string[],
        methodName: string,
        provider?: IMetadataProvider,
        contextUser?: UserInfo
    ): Promise<GraphPermissionRow[]> {
        const rv = isRunViewProvider(provider) ? new RunView(provider) : new RunView();
        // Resolve the server-side System user when available so checking permissions for a restricted
        // principal does not fail with "does not have read permissions on MJ: Graph Permissions".
        const systemUser = await this.resolveSystemUser(provider);
        const runViewUser = systemUser ?? provider?.CurrentUser ?? contextUser;
        const result = await rv.RunView<GraphPermissionRow>(
            {
                EntityName: 'MJ: Graph Permissions',
                ExtraFilter: extraFilter,
                Fields: fields,
                ResultType: 'simple',
                // Finding 526: explicitly unbounded so users with many graph grants are never silently capped.
                IgnoreMaxRows: true,
            },
            runViewUser
        );
        if (!result.Success) {
            const errMsg = `${this.constructor.name}.${methodName}: ${result.ErrorMessage || 'RunView failed'}`;
            LogError(errMsg);
            // Finding 373: fail closed loudly so callers (explicit None deny checks, allow checks,
            // and graph guards) never mistake a transient read error for "no deny / empty table".
            throw new Error(errMsg);
        }
        return result.Results ?? [];
    }

    private async fetchPermissionsForGraph(
        graphId: string,
        provider?: IMetadataProvider,
        contextUser?: UserInfo
    ): Promise<GraphPermissionRow[]> {
        const escapedGraphId = EscapeSQLString(graphId);
        return this.runGraphPermissionView(
            `GraphID='${escapedGraphId}'`,
            ['ID', 'GraphID', 'RoleID', 'UserID', 'Role', 'User', 'Graph', 'PermissionLevel'],
            'fetchPermissionsForGraph',
            provider,
            contextUser
        );
    }

    private async fetchUserGraphRows(
        user: UserInfo,
        provider?: IMetadataProvider
    ): Promise<GraphPermissionRow[]> {
        const escapedUserId = EscapeSQLString(user.ID);
        const userFilter = `UserID='${escapedUserId}'`;
        const userRoleIds = (user.UserRoles ?? [])
            .map((ur) => ur.RoleID)
            .filter((rid): rid is string => typeof rid === 'string' && rid.trim().length > 0);
        const roleFilter =
            userRoleIds.length > 0
                ? `RoleID IN (${userRoleIds.map((r) => `'${EscapeSQLString(r)}'`).join(',')})`
                : null;
        const combinedFilter = roleFilter ? `(${userFilter}) OR (${roleFilter})` : userFilter;

        return this.runGraphPermissionView(
            combinedFilter,
            ['ID', 'GraphID', 'RoleID', 'UserID', 'Graph', 'PermissionLevel'],
            'GetUserResources',
            provider,
            user
        );
    }

    private isUserDirectDeny(user: UserInfo, row: GraphPermissionRow): boolean {
        return row.PermissionLevel === 'None' && row.UserID != null && UUIDsEqual(row.UserID, user.ID);
    }

    private groupRowsByGraph(
        user: UserInfo,
        rows: readonly GraphPermissionRow[]
    ): UUIDMap<{ graphId: string; actions: Set<PermissionAction>; sourceIds: string[]; graphName?: string }> {
        const deniedGraphs = new UUIDSet();
        for (const row of rows) {
            if (this.isUserDirectDeny(user, row)) {
                deniedGraphs.Add(row.GraphID);
            }
        }

        const byGraph = new UUIDMap<{
            graphId: string;
            actions: Set<PermissionAction>;
            sourceIds: string[];
            graphName?: string;
        }>();
        for (const row of rows) {
            if (deniedGraphs.Has(row.GraphID)) {
                continue;
            }
            const actions = this.actionsForLevel(row.PermissionLevel);
            if (actions.length === 0) {
                continue;
            }
            const existing = byGraph.Get(row.GraphID) ?? {
                graphId: row.GraphID,
                actions: new Set<PermissionAction>(),
                sourceIds: [],
                graphName: row.Graph ?? undefined,
            };
            if (!existing.graphName && row.Graph) {
                existing.graphName = row.Graph;
            }
            for (const a of actions) {
                existing.actions.add(a);
            }
            existing.sourceIds.push(row.ID);
            byGraph.Set(row.GraphID, existing);
        }
        return byGraph;
    }

    private buildUserResourceResults(
        user: UserInfo,
        byGraph: UUIDMap<{ graphId: string; actions: Set<PermissionAction>; sourceIds: string[]; graphName?: string }>
    ): NormalizedPermission[] {
        const results: NormalizedPermission[] = [];
        for (const [, bucket] of byGraph) {
            if (bucket.actions.size === 0) {
                continue;
            }
            results.push(
                this.buildNormalizedPermission({
                    resourceType: 'Graphs',
                    resourceId: bucket.graphId,
                    resourceName: bucket.graphName,
                    granteeType: 'User',
                    granteeId: user.ID,
                    granteeName: user.Name,
                    actions: Array.from(bucket.actions),
                    sourceRecordId: bucket.sourceIds.length === 1 ? bucket.sourceIds[0] : undefined,
                })
            );
        }
        return results;
    }

    private mapResourceRows(
        rows: readonly GraphPermissionRow[],
        resourceId: string,
        resourceName: string | undefined,
        md: IMetadataProvider | undefined
    ): NormalizedPermission[] {
        const rolesById = md?.Roles ? IndexByUUID(md.Roles, (r) => r.ID) : null;
        const results: NormalizedPermission[] = [];
        for (const row of rows) {
            const isUser = row.UserID != null;
            if (row.PermissionLevel === 'None') {
                if (isUser) {
                    results.push(
                        this.buildNormalizedPermission({
                            resourceType: 'Graphs',
                            resourceId,
                            resourceName,
                            granteeType: 'User',
                            granteeId: row.UserID,
                            granteeName: row.User ?? undefined,
                            actions: [...this.SupportedActions],
                            effect: 'Deny',
                            sourceRecordId: row.ID,
                        })
                    );
                }
                continue;
            }

            const actions = this.actionsForLevel(row.PermissionLevel);
            if (actions.length === 0) {
                continue;
            }
            const roleName =
                !isUser && row.RoleID && rolesById
                    ? rolesById.Get(row.RoleID)?.Name
                    : undefined;
            results.push(
                this.buildNormalizedPermission({
                    resourceType: 'Graphs',
                    resourceId,
                    resourceName,
                    granteeType: isUser ? 'User' : 'Role',
                    granteeId: isUser ? row.UserID : row.RoleID,
                    granteeName: isUser ? row.User ?? undefined : roleName ?? row.Role ?? undefined,
                    actions,
                    sourceRecordId: row.ID,
                })
            );
        }
        return results;
    }

    private evaluateUserRows(user: UserInfo, rows: readonly GraphPermissionRow[]): EvaluatedUserGraphPermissions {
        for (const row of rows) {
            if (this.isUserDirectDeny(user, row)) {
                return { actions: [], deniedByRow: row };
            }
        }

        const roleIds = new UUIDSet(
            (user.UserRoles ?? [])
                .map((ur) => ur.RoleID)
                .filter((rid): rid is string => typeof rid === 'string' && rid.length > 0)
        );
        const set = new Set<PermissionAction>();
        for (const row of rows) {
            const matches =
                (row.UserID && UUIDsEqual(row.UserID, user.ID)) ||
                (row.RoleID && roleIds.Has(row.RoleID));
            if (!matches) {
                continue;
            }
            for (const action of this.actionsForLevel(row.PermissionLevel)) {
                set.add(action);
            }
        }
        return { actions: Array.from(set), deniedByRow: null };
    }

    private actionsForLevel(level: MJGraphPermissionEntity['PermissionLevel'] | null | undefined): PermissionAction[] {
        if (!level) {
            return [];
        }
        const mapped = GRAPH_PERMISSION_LEVEL_ACTIONS[level];
        return mapped ? [...mapped] : [];
    }
}
