import { Injectable } from '@angular/core';
import { IMetadataProvider, Metadata, RoleInfo, RunView } from '@memberjunction/core';
import { MJAIAgentPermissionEntity, MJUserEntity } from '@memberjunction/core-entities';
import { IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import {
    AgentAccessNode,
    AncestorRunGate,
    IsDerivedAgent,
    SummarizeAncestorRunGate,
} from '../components/agent-access-summary.model';

/**
 * Enriched permission row for display in the permissions panel.
 * Includes resolved names and computed effective permissions.
 */
export interface PermissionRow {
    ID: string;
    AgentID: string;
    UserID: string | null;
    RoleID: string | null;
    GrantedToName: string;
    GrantType: 'user' | 'role';
    CanView: boolean;
    CanRun: boolean;
    CanEdit: boolean;
    CanDelete: boolean;
    CanInstantiate: boolean;
    EffectiveCanView: boolean;
    EffectiveCanRun: boolean;
    EffectiveCanEdit: boolean;
    EffectiveCanDelete: boolean;
    EffectiveCanInstantiate: boolean;
    Comments: string | null;
    /** The underlying entity object for save/delete operations */
    Entity: MJAIAgentPermissionEntity;
}

/**
 * Service for loading and managing AI Agent permission data.
 * Decoupled from UI components so it can be reused across
 * panel, dialog, and slideover variants.
 *
 * Multi-provider note: callers under a non-default provider should set
 * `service.Provider = component.ProviderToUse` before invoking any methods.
 */
@Injectable()
export class AgentPermissionsService {
    private users: MJUserEntity[] = [];
    private roles: RoleInfo[] = [];
    private permissions: MJAIAgentPermissionEntity[] = [];

    public get Users(): MJUserEntity[] { return this.users; }
    public get Roles(): RoleInfo[] { return this.roles; }
    public get Permissions(): MJAIAgentPermissionEntity[] { return this.permissions; }

    private _provider: IMetadataProvider | null = null;

    public get Provider(): IMetadataProvider {
        return this._provider ?? Metadata.Provider;
    }
    public set Provider(value: IMetadataProvider | null) {
        this._provider = value;
    }

    /**
     * Load all data needed for the permissions panel.
     * Fetches permissions, users, and roles in parallel.
     * @throws When the agent's permission rows cannot be read — an empty list would otherwise be
     *   indistinguishable from "no rows", which the panel presents as an access level.
     */
    public async LoadAll(agentId: string): Promise<PermissionRow[]> {
        const [perms] = await Promise.all([
            this.loadPermissions(agentId),
            this.loadUsers(),
            this.loadRoles()
        ]);
        this.permissions = perms;
        return this.buildRows();
    }

    /**
     * Reload just the permissions for the given agent.
     * @throws When the agent's permission rows cannot be read.
     */
    public async RefreshPermissions(agentId: string): Promise<PermissionRow[]> {
        this.permissions = await this.loadPermissions(agentId);
        return this.buildRows();
    }

    /**
     * Save a new or existing permission record.
     */
    public async SavePermission(
        agent: MJAIAgentEntityExtended,
        grantType: 'user' | 'role',
        granteeId: string,
        canView: boolean,
        canRun: boolean,
        canEdit: boolean,
        canDelete: boolean,
        comments: string | null,
        existingEntity?: MJAIAgentPermissionEntity,
        canInstantiate: boolean = false
    ): Promise<boolean> {
        const md = this.Provider;
        const entity = existingEntity ||
            await md.GetEntityObject<MJAIAgentPermissionEntity>('MJ: AI Agent Permissions', md.CurrentUser);

        entity.AgentID = agent.ID;
        entity.UserID = grantType === 'user' ? granteeId : null;
        entity.RoleID = grantType === 'role' ? granteeId : null;
        entity.CanView = canView;
        entity.CanRun = canRun;
        entity.CanEdit = canEdit;
        entity.CanDelete = canDelete;
        entity.CanInstantiate = canInstantiate;
        entity.Comments = comments;

        return entity.Save();
    }

    /**
     * Finds the built-in `'UI'` role in metadata (case-insensitive) for the public-root
     * lockdown baseline safeguard.
     */
    public FindUIRole(): RoleInfo | null {
        return this.roles.find(r => (r.Name ?? '').trim().toLowerCase() === 'ui') ?? null;
    }

    /**
     * Delete a permission record.
     */
    public async DeletePermission(entity: MJAIAgentPermissionEntity): Promise<boolean> {
        return entity.Delete();
    }

    /**
     * Resolve the owner name for a given user ID.
     */
    public async ResolveOwnerName(ownerUserId: string | null): Promise<string> {
        if (!ownerUserId) return 'Not Set';
        const cached = this.users.find(u => UUIDsEqual(u.ID, ownerUserId));
        if (cached) return cached.Name;
        const md = this.Provider;
        const userEntity = await md.GetEntityObject<MJUserEntity>('MJ: Users', md.CurrentUser);
        const loaded = await userEntity.Load(ownerUserId);
        return loaded ? userEntity.Name : 'Unknown';
    }

    /**
     * Summarizes how the agent's `BaseAgentID` ancestors limit who can run it. Never throws: a failed
     * read reports `unknown` rather than implying the ancestors impose nothing.
     */
    public async LoadAncestorRunGate(agent: AgentAccessNode & { BaseAgentIDPath?: string | null }): Promise<AncestorRunGate> {
        if (!IsDerivedAgent(agent)) {
            return { Kind: 'none' };
        }
        try {
            const idList = ancestorIdsOf(agent).map((id) => `'${id}'`).join(',');
            const rv = RunView.FromMetadataProvider(this.Provider);
            const [ancestors, permissions] = await Promise.all([
                rv.RunView<AgentAccessNode>({ EntityName: 'MJ: AI Agents', ExtraFilter: `ID IN (${idList})`, Fields: ['ID', 'Name', 'BaseAgentID'], ResultType: 'simple' }),
                rv.RunView<Pick<MJAIAgentPermissionEntity, 'AgentID'>>({ EntityName: 'MJ: AI Agent Permissions', ExtraFilter: `AgentID IN (${idList})`, Fields: ['AgentID'], ResultType: 'simple' }),
            ]);
            if (!ancestors.Success || !permissions.Success) {
                return { Kind: 'unknown' };
            }
            return SummarizeAncestorRunGate(agent, ancestors.Results, permissions.Results.map((p) => p.AgentID));
        } catch {
            return { Kind: 'unknown' };
        }
    }

    private async loadPermissions(agentId: string): Promise<MJAIAgentPermissionEntity[]> {
        const rv = RunView.FromMetadataProvider(this.Provider);
        const result = await rv.RunView<MJAIAgentPermissionEntity>({
            EntityName: 'MJ: AI Agent Permissions',
            ExtraFilter: `AgentID='${agentId}'`,
            ResultType: 'entity_object'
        });
        if (!result.Success) {
            throw new Error(`Could not load this agent's permissions: ${result.ErrorMessage || 'the request failed'}`);
        }
        return result.Results || [];
    }

    private async loadUsers(): Promise<void> {
        const rv = RunView.FromMetadataProvider(this.Provider);
        const result = await rv.RunView<MJUserEntity>({
            EntityName: 'MJ: Users',
            ExtraFilter: 'IsActive=1',
            OrderBy: 'Name',
            ResultType: 'entity_object'
        });
        if (result.Success && result.Results) {
            this.users = result.Results;
        }
    }

    private async loadRoles(): Promise<void> {
        const md = this.Provider;
        this.roles = md.Roles;
    }

    private buildRows(): PermissionRow[] {
        // Indexed once: permissions and users both grow with the user base.
        const usersByID = IndexByUUID(this.users);
        const rolesByID = IndexByUUID(this.roles);
        return this.permissions.map(p => {
            const grantType: 'user' | 'role' = p.UserID ? 'user' : 'role';
            const grantedToName = p.UserID
                ? usersByID.Get(p.UserID)?.Name || 'Unknown User'
                : rolesByID.Get(p.RoleID)?.Name || 'Unknown Role';

            const effectiveCanDelete = p.CanDelete || false;
            const effectiveCanEdit = effectiveCanDelete || (p.CanEdit || false);
            const effectiveCanRun = effectiveCanEdit || (p.CanRun || false);
            const effectiveCanInstantiate = effectiveCanEdit || (p.CanInstantiate || false);
            const effectiveCanView = effectiveCanRun || effectiveCanInstantiate || (p.CanView || false);

            return {
                ID: p.ID,
                AgentID: p.AgentID,
                UserID: p.UserID,
                RoleID: p.RoleID,
                GrantedToName: grantedToName,
                GrantType: grantType,
                CanView: p.CanView || false,
                CanRun: p.CanRun || false,
                CanEdit: p.CanEdit || false,
                CanDelete: p.CanDelete || false,
                CanInstantiate: p.CanInstantiate || false,
                EffectiveCanView: effectiveCanView,
                EffectiveCanRun: effectiveCanRun,
                EffectiveCanEdit: effectiveCanEdit,
                EffectiveCanDelete: effectiveCanDelete,
                EffectiveCanInstantiate: effectiveCanInstantiate,
                Comments: p.Comments || null,
                Entity: p
            };
        });
    }
}

/**
 * Every ancestor ID of a derived agent: the IDs on its `BaseAgentIDPath` (root first, self last)
 * plus its direct `BaseAgentID`, so a missing path still yields the parent.
 */
function ancestorIdsOf(agent: AgentAccessNode & { BaseAgentIDPath?: string | null }): string[] {
    const fromPath = (agent.BaseAgentIDPath ?? '')
        .split('/')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && !UUIDsEqual(id, agent.ID));
    const ids = agent.BaseAgentID ? [...fromPath, agent.BaseAgentID] : fromPath;
    return [...new Set(ids.map((id) => id.toLowerCase()))];
}
