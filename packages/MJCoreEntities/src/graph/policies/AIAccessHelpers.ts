import {
    LogError,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type IRunViewProvider,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, MJGlobal, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentEntityType,
    MJAIAgentPermissionEntityType,
    MJAISkillEntityType,
    MJAISkillPermissionEntityType,
} from '../../generated/entities/__mj';

const AI_AGENT_PERMISSIONS_ENTITY = 'MJ: AI Agent Permissions';
const AI_SKILL_PERMISSIONS_ENTITY = 'MJ: AI Skill Permissions';
/** Upper bound on ACL rows one policy/provider call reads; past it the call fails closed. */
const MAX_ACL_ROWS = 5000;

type WithID = { ID: string };

/** Minimal `MJ: AI Agents` columns required to evaluate `IsRestricted` and 2x2 RBAC view access (Finding 231). */
export type AIAgentAccessRow = WithID & Pick<MJAIAgentEntityType, 'OwnerUserID' | 'BaseAgentID' | 'IsRestricted'>;
/** Minimal `MJ: AI Agent Permissions` columns required to evaluate view access. */
export type AIAgentPermissionAccessRow = WithID &
    Pick<
        MJAIAgentPermissionEntityType,
        'AgentID' | 'UserID' | 'RoleID' | 'CanView' | 'CanRun' | 'CanEdit' | 'CanDelete'
    >;
/** Minimal `MJ: AI Skills` columns required to evaluate view access (Finding 231). */
export type AISkillAccessRow = WithID & Pick<MJAISkillEntityType, 'CreatedByUserID'>;
/** Minimal `MJ: AI Skill Permissions` columns required to evaluate view access. */
export type AISkillPermissionAccessRow = WithID &
    Pick<
        MJAISkillPermissionEntityType,
        'SkillID' | 'UserID' | 'RoleID' | 'CanView' | 'CanRun' | 'CanEdit' | 'CanDelete'
    >;

/**
 * Pure view-access evaluator for `MJ: AI Agents` matching `AIAgentPermissionHelper`'s 2x2 RBAC
 * matrix plus `IsRestricted` gating (Finding 231):
 * - `IsRestricted === true` -> ALWAYS hidden from graph/user discovery.
 * - `OwnerUserID === principal.ID` -> visible.
 * - 0 ACL rows: root catalog agents (`BaseAgentID == null`) are open (`CanView` for all);
 *   derived agents (`BaseAgentID != null`) are private to `OwnerUserID`.
 * - >=1 ACL rows: visible only if a matching `UserID`/`RoleID` grant has any of
 *   `CanView | CanRun | CanEdit | CanDelete` (Delete -> Edit -> Run -> View hierarchy).
 */
export function EvaluateAIAgentViewAccess(
    agent: AIAgentAccessRow,
    agentPermissions: readonly AIAgentPermissionAccessRow[],
    principal: UserInfo,
    principalRoleIds: UUIDSet,
): boolean {
    if (agent.IsRestricted === true) {
        return false;
    }
    if (agent.OwnerUserID && UUIDsEqual(agent.OwnerUserID, principal.ID)) {
        return true;
    }
    if (agentPermissions.length === 0) {
        const isDerived = agent.BaseAgentID != null && String(agent.BaseAgentID).trim().length > 0;
        return !isDerived;
    }
    for (const perm of agentPermissions) {
        const matchesPrincipal =
            (perm.UserID != null && UUIDsEqual(perm.UserID, principal.ID)) ||
            (perm.RoleID != null && principalRoleIds.Has(perm.RoleID));
        if (matchesPrincipal && (perm.CanView || perm.CanRun || perm.CanEdit || perm.CanDelete)) {
            return true;
        }
    }
    return false;
}

/**
 * Pure view-access evaluator for `MJ: AI Skills` matching `AISkillPermissionHelper` (Finding 231):
 * - `CreatedByUserID === principal.ID` -> visible.
 * - 0 ACL rows -> open by default (`CanView` for all).
 * - >=1 ACL rows -> visible only if a matching `UserID`/`RoleID` grant has any of
 *   `CanView | CanRun | CanEdit | CanDelete` (Delete -> Edit -> Run -> View hierarchy).
 */
export function EvaluateAISkillViewAccess(
    skill: AISkillAccessRow,
    skillPermissions: readonly AISkillPermissionAccessRow[],
    principal: UserInfo,
    principalRoleIds: UUIDSet,
): boolean {
    if (skill.CreatedByUserID && UUIDsEqual(skill.CreatedByUserID, principal.ID)) {
        return true;
    }
    if (skillPermissions.length === 0) {
        return true;
    }
    for (const perm of skillPermissions) {
        const matchesPrincipal =
            (perm.UserID != null && UUIDsEqual(perm.UserID, principal.ID)) ||
            (perm.RoleID != null && principalRoleIds.Has(perm.RoleID));
        if (matchesPrincipal && (perm.CanView || perm.CanRun || perm.CanEdit || perm.CanDelete)) {
            return true;
        }
    }
    return false;
}

/**
 * Batch-evaluate `IsRestricted` + `MJ: AI Agent Permissions` (`CanView`) for a set of agents.
 * Returns `null` when the ACL read fails or hits the safety cap (caller fails closed).
 */
export async function FilterViewableAIAgentIds(
    agents: readonly AIAgentAccessRow[],
    principal: UserInfo,
    provider: IMetadataProvider & IRunViewProvider,
): Promise<UUIDSet | null> {
    const viewable = new UUIDSet();
    if (agents.length === 0) {
        return viewable;
    }
    const needAclIds: string[] = [];
    for (const agent of agents) {
        if (agent.IsRestricted === true) {
            continue;
        }
        if (agent.OwnerUserID && UUIDsEqual(agent.OwnerUserID, principal.ID)) {
            viewable.Add(agent.ID);
            continue;
        }
        needAclIds.push(agent.ID);
    }
    if (needAclIds.length === 0) {
        return viewable;
    }
    const aclRows = await readAclRows<AIAgentPermissionAccessRow>(
        provider,
        principal,
        AI_AGENT_PERMISSIONS_ENTITY,
        ['ID', 'AgentID', 'UserID', 'RoleID', 'CanView', 'CanRun', 'CanEdit', 'CanDelete'],
        buildIdInFilter(needAclIds, 'AgentID'),
    );
    if (!aclRows) {
        return null;
    }
    const permsByAgent = new UUIDMap<AIAgentPermissionAccessRow[]>();
    for (const row of aclRows) {
        const list = permsByAgent.Get(row.AgentID) ?? [];
        list.push(row);
        permsByAgent.Set(row.AgentID, list);
    }
    const principalRoleIds = collectPrincipalRoleIds(principal);
    for (const agent of agents) {
        if (viewable.Has(agent.ID) || agent.IsRestricted === true) {
            continue;
        }
        const perms = permsByAgent.Get(agent.ID) ?? [];
        if (EvaluateAIAgentViewAccess(agent, perms, principal, principalRoleIds)) {
            viewable.Add(agent.ID);
        }
    }
    return viewable;
}

/**
 * Batch-evaluate `MJ: AI Skill Permissions` (`CanView`) for a set of skills.
 * Returns `null` when the ACL read fails or hits the safety cap (caller fails closed).
 */
export async function FilterViewableAISkillIds(
    skills: readonly AISkillAccessRow[],
    principal: UserInfo,
    provider: IMetadataProvider & IRunViewProvider,
): Promise<UUIDSet | null> {
    const viewable = new UUIDSet();
    if (skills.length === 0) {
        return viewable;
    }
    const needAclIds: string[] = [];
    for (const skill of skills) {
        if (skill.CreatedByUserID && UUIDsEqual(skill.CreatedByUserID, principal.ID)) {
            viewable.Add(skill.ID);
            continue;
        }
        needAclIds.push(skill.ID);
    }
    if (needAclIds.length === 0) {
        return viewable;
    }
    const aclRows = await readAclRows<AISkillPermissionAccessRow>(
        provider,
        principal,
        AI_SKILL_PERMISSIONS_ENTITY,
        ['ID', 'SkillID', 'UserID', 'RoleID', 'CanView', 'CanRun', 'CanEdit', 'CanDelete'],
        buildIdInFilter(needAclIds, 'SkillID'),
    );
    if (!aclRows) {
        return null;
    }
    const permsBySkill = new UUIDMap<AISkillPermissionAccessRow[]>();
    for (const row of aclRows) {
        const list = permsBySkill.Get(row.SkillID) ?? [];
        list.push(row);
        permsBySkill.Set(row.SkillID, list);
    }
    const principalRoleIds = collectPrincipalRoleIds(principal);
    for (const skill of skills) {
        if (viewable.Has(skill.ID)) {
            continue;
        }
        const perms = permsBySkill.Get(skill.ID) ?? [];
        if (EvaluateAISkillViewAccess(skill, perms, principal, principalRoleIds)) {
            viewable.Add(skill.ID);
        }
    }
    return viewable;
}

function collectPrincipalRoleIds(principal: UserInfo): UUIDSet {
    return new UUIDSet(
        (principal.UserRoles ?? [])
            .map((ur) => ur.RoleID)
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
    );
}

async function resolveAclReadUser(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
    try {
        const source = MJGlobal.Instance.ClassFactory.CreateInstance<WellKnownUserSource>(WellKnownUserSource);
        const systemUser = await source?.GetSystemUser(provider);
        return systemUser ?? provider.CurrentUser ?? fallback;
    } catch {
        return provider.CurrentUser ?? fallback;
    }
}

async function readAclRows<T>(
    provider: IMetadataProvider & IRunViewProvider,
    principal: UserInfo,
    entityName: string,
    fields: string[],
    filter: string,
): Promise<T[] | null> {
    const readUser = await resolveAclReadUser(provider, principal);
    const rv = RunView.FromMetadataProvider(provider);
    const result: RunViewResult<T> = await rv.RunView<T>(
        { EntityName: entityName, Fields: fields, ExtraFilter: filter, MaxRows: MAX_ACL_ROWS + 1, ResultType: 'simple' },
        readUser,
    );
    if (!result.Success) {
        LogError(`Graph access policy: reading ${entityName} failed: ${result.ErrorMessage}`);
        return null;
    }
    const rows = result.Results ?? [];
    if (rows.length > MAX_ACL_ROWS) {
        LogError(`Graph access policy: ${entityName} returned more than ${MAX_ACL_ROWS} rows; hiding the affected nodes.`);
        return null;
    }
    return rows;
}

function buildIdInFilter(ids: readonly string[], field = 'ID'): string {
    if (ids.length === 0) {
        return '1 = 0';
    }
    const unique = Array.from(new Set(ids)).sort();
    return `[${field}] IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
}
