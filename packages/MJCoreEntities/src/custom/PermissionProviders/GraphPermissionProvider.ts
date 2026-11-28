import {
    GranteeType,
    IMetadataProvider,
    Metadata,
    NormalizedPermission,
    PermissionAction,
    PermissionCheckResult,
    PermissionProviderBase,
    UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MJGraphPermissionEntity } from '../../generated/entity_subclasses';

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

/**
 * Wraps `MJ: Graph Permissions` behind the unified {@link PermissionProviderBase} contract.
 *
 * `GraphPermission` rows grant either a `User` (via `UserID`) or a `Role` (via `RoleID`),
 * enforced by `CK_GraphPermission_Principal`, with hierarchical `PermissionLevel` values:
 * - `'None'`    -> `[]` (no access)
 * - `'Read'`    -> `['Read']`
 * - `'Use'`     -> `['Read', 'Execute']`
 * - `'Approve'` -> `['Read', 'Execute', 'Admin']`
 *
 * User+Role grants for the same user are OR-aggregated across matching rows.
 * `resourceType` is `'Graphs'`; `resourceId` is the `MJ: Graphs` ID.
 */
@RegisterClass(PermissionProviderBase, 'MJGraphPermissionProvider')
export class GraphPermissionProvider extends PermissionProviderBase {
    readonly DomainName = 'Graph Permissions';
    readonly Description =
        'User- or role-level permissions on semantic graphs (MJ: Graph Permissions). Hierarchical levels: None, Read (Read), Use (Read, Execute), and Approve (Read, Execute, Admin). Closed by default for new graphs until granted; MJ Canon ships with Read for the UI role.';
    readonly SupportedGranteeTypes: GranteeType[] = ['User', 'Role'];
    readonly SupportedActions: PermissionAction[] = ['Read', 'Execute', 'Admin'];
    readonly SupportsDeny = false;

    public override GetResourceTypes(): string[] {
        return ['Graphs'];
    }

    public async CheckPermission(
        user: UserInfo,
        _resourceType: string,
        resourceId: string | null,
        action: PermissionAction,
        _provider?: IMetadataProvider
    ): Promise<PermissionCheckResult> {
        if (!resourceId) {
            return {
                Allowed: false,
                DomainName: this.DomainName,
                Reason: 'Graph permissions require a specific graph ID',
            };
        }

        const rows = await this.fetchPermissionsForGraph(resourceId);
        const actions = this.actionsForUser(user, rows);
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
        _provider?: IMetadataProvider
    ): Promise<NormalizedPermission[]> {
        const rows = await this.fetchPermissionsForGraph(resourceId);
        const actions = this.actionsForUser(user, rows);
        if (actions.length === 0) {
            return [];
        }

        const nameMap = await this.bulkLookupNames('MJ: Graphs', [resourceId]);
        return [
            this.buildNormalizedPermission({
                resourceType: 'Graphs',
                resourceId,
                resourceName: nameMap.get(resourceId) ?? rows[0]?.Graph ?? undefined,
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
        _provider?: IMetadataProvider
    ): Promise<NormalizedPermission[]> {
        if (resourceType && resourceType !== 'Graphs') {
            return [];
        }

        const rows = await this.fetchUserGraphRows(user);
        const byGraph = this.groupRowsByGraph(rows);
        if (byGraph.Size === 0) {
            return [];
        }

        const graphIds = Array.from(byGraph.Values()).map((bucket) => bucket.graphId);
        const nameMap = await this.bulkLookupNames('MJ: Graphs', graphIds);
        return this.buildUserResourceResults(user, byGraph, nameMap);
    }

    public async GetResourcePermissions(
        resourceType: string,
        resourceId: string,
        provider?: IMetadataProvider
    ): Promise<NormalizedPermission[]> {
        if (resourceType !== 'Graphs') {
            return [];
        }

        const rows = await this.fetchPermissionsForGraph(resourceId);
        if (rows.length === 0) {
            return [];
        }

        const md = provider ?? Metadata.Provider;
        const nameMap = await this.bulkLookupNames('MJ: Graphs', [resourceId]);
        const resourceName = nameMap.get(resourceId) ?? rows[0]?.Graph ?? undefined;
        return this.mapResourceRows(rows, resourceId, resourceName, md);
    }

    private async fetchPermissionsForGraph(graphId: string): Promise<GraphPermissionRow[]> {
        const escapedGraphId = EscapeSQLString(graphId);
        return this.fetchRows<GraphPermissionRow>(
            'MJ: Graph Permissions',
            `GraphID='${escapedGraphId}'`,
            ['ID', 'GraphID', 'RoleID', 'UserID', 'Role', 'User', 'Graph', 'PermissionLevel'],
            'fetchPermissionsForGraph'
        );
    }

    private async fetchUserGraphRows(user: UserInfo): Promise<GraphPermissionRow[]> {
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

        return this.fetchRows<GraphPermissionRow>(
            'MJ: Graph Permissions',
            combinedFilter,
            ['ID', 'GraphID', 'RoleID', 'UserID', 'Graph', 'PermissionLevel'],
            'GetUserResources'
        );
    }

    private groupRowsByGraph(
        rows: readonly GraphPermissionRow[]
    ): UUIDMap<{ graphId: string; actions: Set<PermissionAction>; sourceIds: string[]; graphName?: string }> {
        const byGraph = new UUIDMap<{
            graphId: string;
            actions: Set<PermissionAction>;
            sourceIds: string[];
            graphName?: string;
        }>();
        for (const row of rows) {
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
        byGraph: UUIDMap<{ graphId: string; actions: Set<PermissionAction>; sourceIds: string[]; graphName?: string }>,
        nameMap: Map<string, string>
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
                    resourceName: nameMap.get(bucket.graphId) ?? bucket.graphName,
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
            const actions = this.actionsForLevel(row.PermissionLevel);
            if (actions.length === 0) {
                continue;
            }
            const isUser = row.UserID != null;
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

    private actionsForUser(user: UserInfo, rows: readonly GraphPermissionRow[]): PermissionAction[] {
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
        return Array.from(set);
    }

    private actionsForLevel(level: MJGraphPermissionEntity['PermissionLevel'] | null | undefined): PermissionAction[] {
        switch (level) {
            case 'Approve':
                return ['Read', 'Execute', 'Admin'];
            case 'Use':
                return ['Read', 'Execute'];
            case 'Read':
                return ['Read'];
            case 'None':
            default:
                return [];
        }
    }
}
