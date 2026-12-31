import {
    IMetadataProvider,
    LogStatus,
    RunView,
    SYSTEM_USER_ID,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJAIAgentPermissionEntity,
    MJAISkillPermissionEntity,
} from '@memberjunction/core-entities';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';

/** Snapshot of existing `MJ: AI Agents` and `MJ: AI Skills` IDs captured before an app install/upgrade or metadata sync push. */
export interface CatalogAgentAndSkillSnapshot {
    ExistingAgentIDs: UUIDSet;
    ExistingSkillIDs: UUIDSet;
}

/** Result summary of newly added catalog agents and skills that received an auto-backfilled `Everyone` grant. */
export interface CatalogPermissionBackfillResult {
    BackfilledAgents: Array<{ ID: string; Name: string }>;
    BackfilledSkills: Array<{ ID: string; Name: string }>;
    Warnings: string[];
}

interface AgentRow {
    ID: string;
    Name: string;
    BaseAgentID: string | null;
    OwnerUserID: string | null;
}

interface SkillRow {
    ID: string;
    Name: string;
    CreatedByUserID: string | null;
}

interface AgentPermIdRow {
    AgentID: string;
}

interface SkillPermIdRow {
    SkillID: string;
}

const BACKFILL_COMMENT =
    'Auto-backfilled Everyone grant on catalog install/sync; declare explicit permissions in app metadata';

function resolveRunView(provider: IMetadataProvider): RunView | null {
    const rv =
        typeof RunView.FromMetadataProvider === 'function'
            ? RunView.FromMetadataProvider(provider)
            : new RunView();
    return typeof rv.RunViews === 'function' ? rv : null;
}

/**
 * Captures the current set of `MJ: AI Agents` and `MJ: AI Skills` IDs before an Open App
 * install/upgrade or `mj sync push` so post-operation backfilling only touches newly added
 * catalog records and never re-opens previously locked-down records.
 */
export async function SnapshotExistingCatalogAgentsAndSkills(
    provider: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<CatalogAgentAndSkillSnapshot> {
    const snapshot: CatalogAgentAndSkillSnapshot = {
        ExistingAgentIDs: new UUIDSet(),
        ExistingSkillIDs: new UUIDSet(),
    };
    const user = contextUser ?? (await WellKnownUserSource.Instance.GetSystemUser(provider));
    if (!user) {
        return snapshot;
    }

    const rv = resolveRunView(provider);
    if (!rv) {
        return snapshot;
    }
    const [agentsRes, skillsRes] = await rv.RunViews<{ ID: string }>(
        [
            { EntityName: 'MJ: AI Agents', Fields: ['ID'], IgnoreMaxRows: true, ResultType: 'simple' },
            { EntityName: 'MJ: AI Skills', Fields: ['ID'], IgnoreMaxRows: true, ResultType: 'simple' },
        ],
        user,
    );
    if (agentsRes?.Success && Array.isArray(agentsRes.Results)) {
        for (const r of agentsRes.Results) snapshot.ExistingAgentIDs.Add(r.ID);
    }
    if (skillsRes?.Success && Array.isArray(skillsRes.Results)) {
        for (const r of skillsRes.Results) snapshot.ExistingSkillIDs.Add(r.ID);
    }
    return snapshot;
}

function isCatalogOwner(ownerId: string | null | undefined): boolean {
    return ownerId == null || String(ownerId).trim().length === 0 || UUIDsEqual(ownerId, SYSTEM_USER_ID);
}

/**
 * After an Open App install/upgrade or `mj sync push`, checks for newly added root catalog
 * agents (`BaseAgentID IS NULL` and `OwnerUserID IS NULL | SYSTEM_USER_ID`) and catalog skills
 * (`CreatedByUserID IS NULL | SYSTEM_USER_ID`) that were NOT in `preSnapshot` and currently have
 * zero permission rows, inserts an explicit `Type = 'Everyone'` permission row for each, and
 * returns deprecation warnings naming each backfilled record.
 */
export async function BackfillNewlyAddedCatalogAgentAndSkillPermissions(
    provider: IMetadataProvider,
    preSnapshot: CatalogAgentAndSkillSnapshot,
    contextUser?: UserInfo,
    logWarn?: (message: string) => void,
): Promise<CatalogPermissionBackfillResult> {
    const out: CatalogPermissionBackfillResult = {
        BackfilledAgents: [],
        BackfilledSkills: [],
        Warnings: [],
    };
    const user = contextUser ?? (await WellKnownUserSource.Instance.GetSystemUser(provider));
    if (!user) {
        return out;
    }

    const rv = resolveRunView(provider);
    if (!rv) {
        return out;
    }
    const [agentsRes, agentPermsRes, skillsRes, skillPermsRes] = await rv.RunViews<
        AgentRow | AgentPermIdRow | SkillRow | SkillPermIdRow
    >(
        [
            {
                EntityName: 'MJ: AI Agents',
                Fields: ['ID', 'Name', 'BaseAgentID', 'OwnerUserID'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: AI Agent Permissions',
                Fields: ['AgentID'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: AI Skills',
                Fields: ['ID', 'Name', 'CreatedByUserID'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: AI Skill Permissions',
                Fields: ['SkillID'],
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
        ],
        user,
    );

    const agentsWithPerms = new UUIDSet(
        ((agentPermsRes?.Success ? agentPermsRes.Results : []) as AgentPermIdRow[]).map((r) => r.AgentID),
    );
    const skillsWithPerms = new UUIDSet(
        ((skillPermsRes?.Success ? skillPermsRes.Results : []) as SkillPermIdRow[]).map((r) => r.SkillID),
    );

    const agents = (agentsRes?.Success ? agentsRes.Results : []) as AgentRow[];
    for (const agent of agents) {
        if (preSnapshot.ExistingAgentIDs.Has(agent.ID)) continue;
        if (agent.BaseAgentID != null && String(agent.BaseAgentID).trim().length > 0) continue;
        if (!isCatalogOwner(agent.OwnerUserID)) continue;
        if (agentsWithPerms.Has(agent.ID)) continue;

        const perm = await provider.GetEntityObject<MJAIAgentPermissionEntity>('MJ: AI Agent Permissions', user);
        perm.NewRecord();
        perm.AgentID = agent.ID;
        perm.Type = 'Everyone';
        perm.RoleID = null;
        perm.UserID = null;
        perm.CanView = true;
        perm.CanRun = true;
        perm.CanInstantiate = true;
        perm.CanEdit = false;
        perm.CanDelete = false;
        perm.Comments = BACKFILL_COMMENT;
        if (await perm.Save()) {
            out.BackfilledAgents.push({ ID: agent.ID, Name: agent.Name });
            const warn =
                `[DEPRECATION] Auto-backfilled Everyone (CanView/CanRun/CanInstantiate) permission for newly added catalog AI Agent '${agent.Name}' (${agent.ID}). Declare explicit MJ: AI Agent Permissions in app metadata.`;
            out.Warnings.push(warn);
            (logWarn ?? LogStatus)(warn);
        }
    }

    const skills = (skillsRes?.Success ? skillsRes.Results : []) as SkillRow[];
    for (const skill of skills) {
        if (preSnapshot.ExistingSkillIDs.Has(skill.ID)) continue;
        if (!isCatalogOwner(skill.CreatedByUserID)) continue;
        if (skillsWithPerms.Has(skill.ID)) continue;

        const perm = await provider.GetEntityObject<MJAISkillPermissionEntity>('MJ: AI Skill Permissions', user);
        perm.NewRecord();
        perm.SkillID = skill.ID;
        perm.Type = 'Everyone';
        perm.RoleID = null;
        perm.UserID = null;
        perm.CanView = true;
        perm.CanRun = true;
        perm.CanEdit = false;
        perm.CanDelete = false;
        perm.Comments = BACKFILL_COMMENT;
        if (await perm.Save()) {
            out.BackfilledSkills.push({ ID: skill.ID, Name: skill.Name });
            const warn =
                `[DEPRECATION] Auto-backfilled Everyone (CanView/CanRun) permission for newly added catalog AI Skill '${skill.Name}' (${skill.ID}). Declare explicit MJ: AI Skill Permissions in app metadata.`;
            out.Warnings.push(warn);
            (logWarn ?? LogStatus)(warn);
        }
    }

    return out;
}
