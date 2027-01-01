import {
    IsAnonymousPrincipal,
    IsOwnerOrSystemUser,
    LogError,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type IRunViewProvider,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentEntityType,
    MJAIAgentPermissionEntityType,
    MJAISkillEntityType,
    MJAISkillPermissionEntityType,
} from '../../generated/entities/__mj';
import { BuildSqlInClause } from '../BaseGraphEdgeProvider';

const AI_AGENTS_ENTITY = 'MJ: AI Agents';
const AI_AGENT_PERMISSIONS_ENTITY = 'MJ: AI Agent Permissions';
const AI_SKILL_PERMISSIONS_ENTITY = 'MJ: AI Skill Permissions';
/** Chunk size for `[AgentID|SkillID] IN (...)` ACL batch reads so large candidate sets never exceed SQL parameter limits or hit a silent row cap (Finding 308). */
const ACL_ID_BATCH_SIZE = 200;

type WithID = { ID: string };

/** Effective direct permission flags shared across `AIAgentPermissionHelper`, `AISkillPermissionHelper`, and graph access policies (Finding 308). */
export interface EffectiveDirectAIPermissions {
    canView: boolean;
    canRun: boolean;
    canEdit: boolean;
    canDelete: boolean;
    isOwner: boolean;
}

/** Effective direct permission flags for `MJ: AI Agents`, extending {@link EffectiveDirectAIPermissions} with `canInstantiate`. */
export interface EffectiveDirectAIAgentPermissions extends EffectiveDirectAIPermissions {
    canInstantiate: boolean;
}

/** Minimal `MJ: AI Agents` columns required to evaluate 2x2 RBAC permissions (shared with `AIAgentPermissionHelper`). */
export type AIAgentPermissionSubject = WithID &
    Pick<MJAIAgentEntityType, 'OwnerUserID'> &
    Partial<Pick<MJAIAgentEntityType, 'BaseAgentID'>>;

/** Minimal `MJ: AI Agents` columns required to evaluate `IsRestricted` and 2x2 RBAC view access (Findings 231 & 308). */
export type AIAgentAccessRow = WithID &
    Pick<MJAIAgentEntityType, 'OwnerUserID' | 'BaseAgentID'> & {
        /** Explicit `false` required; `true` or `undefined` (FLS-hidden) fails closed (Finding 308). */
        IsRestricted?: MJAIAgentEntityType['IsRestricted'];
    };

/** Minimal `MJ: AI Agent Permissions` columns required to evaluate permissions. */
export type AIAgentPermissionAccessRow = Pick<
    MJAIAgentPermissionEntityType,
    'AgentID' | 'UserID' | 'RoleID' | 'CanView' | 'CanRun' | 'CanEdit' | 'CanDelete'
> &
    Partial<Pick<MJAIAgentPermissionEntityType, 'Type' | 'CanInstantiate'>>;

/** Minimal `MJ: AI Skills` columns required to evaluate permissions (shared with `AISkillPermissionHelper`). */
export type AISkillAccessRow = WithID & Pick<MJAISkillEntityType, 'CreatedByUserID'>;

/** Minimal `MJ: AI Skill Permissions` columns required to evaluate permissions. */
export type AISkillPermissionAccessRow = Pick<
    MJAISkillPermissionEntityType,
    'SkillID' | 'UserID' | 'RoleID' | 'CanView' | 'CanRun' | 'CanEdit' | 'CanDelete'
> &
    Partial<Pick<MJAISkillPermissionEntityType, 'Type'>>;

/**
 * Single source of truth for direct `MJ: AI Agents` default-deny RBAC permission evaluation:
 * - Absent principal -> all false.
 * - `IsOwnerOrSystemUser(principal)` or `OwnerUserID === principal.ID` -> all permissions.
 * - 0 ACL rows for `agent.ID` -> default-deny (all false) for both root and derived agents.
 * - >=1 ACL rows for `agent.ID` -> OR-aggregated across matching `Everyone` (non-anonymous only),
 *   `UserID`, and `RoleID` rows with hierarchy `Delete -> Edit -> Run -> View`.
 */
export function ComputeDirectAIAgentPermissions(
    agent: AIAgentPermissionSubject,
    allPermissions: readonly AIAgentPermissionAccessRow[],
    principal: UserInfo,
    principalRoleIds?: UUIDSet,
): EffectiveDirectAIAgentPermissions {
    if (!principal) {
        return {
            canView: false,
            canRun: false,
            canEdit: false,
            canDelete: false,
            canInstantiate: false,
            isOwner: false,
        };
    }
    const isRecordOwner = Boolean(agent.OwnerUserID && UUIDsEqual(agent.OwnerUserID, principal.ID));
    if (isRecordOwner || IsOwnerOrSystemUser(principal)) {
        return {
            canView: true,
            canRun: true,
            canEdit: true,
            canDelete: true,
            canInstantiate: true,
            isOwner: isRecordOwner,
        };
    }

    const agentPermissions = allPermissions.filter((p) => UUIDsEqual(p.AgentID, agent.ID));
    if (agentPermissions.length === 0) {
        return {
            canView: false,
            canRun: false,
            canEdit: false,
            canDelete: false,
            canInstantiate: false,
            isOwner: false,
        };
    }

    const roleIds = principalRoleIds ?? collectPrincipalRoleIds(principal);
    return aggregateAgentHierarchyPermissions(agentPermissions, principal, roleIds);
}

/**
 * Single source of truth for `MJ: AI Skills` default-deny permission evaluation:
 * - Absent principal -> all false.
 * - `IsOwnerOrSystemUser(principal)` or `CreatedByUserID === principal.ID` -> all permissions.
 * - 0 ACL rows for `skill.ID` -> default-deny (all false).
 * - >=1 ACL rows for `skill.ID` -> OR-aggregated across matching `Everyone` (non-anonymous only),
 *   `UserID`, and `RoleID` rows with hierarchy `Delete -> Edit -> Run -> View`.
 */
export function ComputeDirectAISkillPermissions(
    skill: AISkillAccessRow,
    allPermissions: readonly AISkillPermissionAccessRow[],
    principal: UserInfo,
    principalRoleIds?: UUIDSet,
): EffectiveDirectAIPermissions {
    if (!principal) {
        return {
            canView: false,
            canRun: false,
            canEdit: false,
            canDelete: false,
            isOwner: false,
        };
    }
    const isRecordOwner = Boolean(skill.CreatedByUserID && UUIDsEqual(skill.CreatedByUserID, principal.ID));
    if (isRecordOwner || IsOwnerOrSystemUser(principal)) {
        return {
            canView: true,
            canRun: true,
            canEdit: true,
            canDelete: true,
            isOwner: isRecordOwner,
        };
    }

    const skillPermissions = allPermissions.filter((p) => UUIDsEqual(p.SkillID, skill.ID));
    if (skillPermissions.length === 0) {
        return {
            canView: false,
            canRun: false,
            canEdit: false,
            canDelete: false,
            isOwner: false,
        };
    }

    const roleIds = principalRoleIds ?? collectPrincipalRoleIds(principal);
    return aggregateHierarchyPermissions(skillPermissions, principal, roleIds);
}

function readPermissionType(perm: Pick<AIAgentPermissionAccessRow, 'Type'>): AIAgentPermissionAccessRow['Type'] {
    try {
        return perm.Type;
    } catch {
        return undefined;
    }
}

function aggregateAgentHierarchyPermissions(
    rows: readonly AIAgentPermissionAccessRow[],
    principal: UserInfo,
    roleIds: UUIDSet,
): EffectiveDirectAIAgentPermissions {
    let hasDelete = false;
    let hasEdit = false;
    let hasRun = false;
    let hasView = false;
    let hasInstantiate = false;
    const isAnon = IsAnonymousPrincipal(principal);
    for (const perm of rows) {
        const matchesPrincipal =
            (readPermissionType(perm) === 'Everyone' && !isAnon) ||
            (perm.UserID != null && UUIDsEqual(perm.UserID, principal.ID)) ||
            (perm.RoleID != null && roleIds.Has(perm.RoleID));
        if (!matchesPrincipal) {
            continue;
        }
        if (perm.CanDelete === true) hasDelete = true;
        if (perm.CanEdit === true) hasEdit = true;
        if (perm.CanRun === true) hasRun = true;
        if (perm.CanView === true) hasView = true;
        if (perm.CanInstantiate === true) hasInstantiate = true;
    }
    return {
        canDelete: hasDelete,
        canEdit: hasDelete || hasEdit,
        canRun: hasDelete || hasEdit || hasRun,
        canInstantiate: hasDelete || hasEdit || hasInstantiate,
        canView: hasDelete || hasEdit || hasRun || hasView || hasInstantiate,
        isOwner: false,
    };
}

function aggregateHierarchyPermissions(
    rows: readonly Pick<AIAgentPermissionAccessRow, 'Type' | 'UserID' | 'RoleID' | 'CanView' | 'CanRun' | 'CanEdit' | 'CanDelete'>[],
    principal: UserInfo,
    roleIds: UUIDSet,
): EffectiveDirectAIPermissions {
    let hasDelete = false;
    let hasEdit = false;
    let hasRun = false;
    let hasView = false;
    const isAnon = IsAnonymousPrincipal(principal);
    for (const perm of rows) {
        const matchesPrincipal =
            (readPermissionType(perm) === 'Everyone' && !isAnon) ||
            (perm.UserID != null && UUIDsEqual(perm.UserID, principal.ID)) ||
            (perm.RoleID != null && roleIds.Has(perm.RoleID));
        if (!matchesPrincipal) {
            continue;
        }
        if (perm.CanDelete === true) hasDelete = true;
        if (perm.CanEdit === true) hasEdit = true;
        if (perm.CanRun === true) hasRun = true;
        if (perm.CanView === true) hasView = true;
    }
    return {
        canDelete: hasDelete,
        canEdit: hasDelete || hasEdit,
        canRun: hasDelete || hasEdit || hasRun,
        canView: hasDelete || hasEdit || hasRun || hasView,
        isOwner: false,
    };
}

/**
 * Pure view-access evaluator for `MJ: AI Agents` (Findings 231 & 308):
 * - Fails closed unless `agent.IsRestricted === false` (so `true`, `null`, or FLS-hidden `undefined`
 *   all hide the agent from graph/user discovery).
 * - Delegates RBAC evaluation to {@link ComputeDirectAIAgentPermissions}.
 */
export function EvaluateAIAgentViewAccess(
    agent: AIAgentAccessRow,
    agentPermissions: readonly AIAgentPermissionAccessRow[],
    principal: UserInfo,
    principalRoleIds: UUIDSet,
): boolean {
    if (agent.IsRestricted !== false) {
        return false;
    }
    return ComputeDirectAIAgentPermissions(agent, agentPermissions, principal, principalRoleIds).canView;
}

/**
 * Pure view-access evaluator for `MJ: AI Skills` (Findings 231 & 308):
 * delegates to {@link ComputeDirectAISkillPermissions}.
 */
export function EvaluateAISkillViewAccess(
    skill: AISkillAccessRow,
    skillPermissions: readonly AISkillPermissionAccessRow[],
    principal: UserInfo,
    principalRoleIds: UUIDSet,
): boolean {
    return ComputeDirectAISkillPermissions(skill, skillPermissions, principal, principalRoleIds).canView;
}

const AI_SKILLS_ENTITY = 'MJ: AI Skills';
const AI_AGENT_DECISION_FIELDS = ['IsRestricted', 'BaseAgentID', 'OwnerUserID'] as const;
const AI_SKILL_DECISION_FIELDS = ['CreatedByUserID'] as const;

function areAllDecisionFieldsReadable(
    entity: ReturnType<IMetadataProvider['EntityByName']>,
    fieldNames: readonly string[],
    principal: UserInfo,
): boolean {
    if (!entity) {
        // Fail closed when the entity is absent from metadata (Wave 2 Review 18 note).
        return false;
    }
    if (typeof entity.IsFieldReadableByUser !== 'function') {
        return true;
    }
    return fieldNames.every((fieldName) => entity.IsFieldReadableByUser(fieldName, principal));
}

/**
 * Batch-evaluate `IsRestricted` + `MJ: AI Agent Permissions` (`CanView`) for a set of agents.
 *
 * Fail-closed guarantees (Findings 308 & 341):
 * - If FLS hides ANY field the access decision uses (`IsRestricted`, `BaseAgentID`, `OwnerUserID`)
 *   from `principal` — or `agent.IsRestricted !== false` — hides the agent.
 * - Reads `MJ: AI Agent Permissions` strictly as the MJ system user in `IN (...)` batches with no
 *   silent row cap. When no system user is available (e.g. browser) or any batch read fails, returns
 *   `null` so callers fail closed and hide all affected agents.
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
    const agentEntity = provider.EntityByName(AI_AGENTS_ENTITY);
    if (!areAllDecisionFieldsReadable(agentEntity, AI_AGENT_DECISION_FIELDS, principal)) {
        return viewable;
    }

    const needAclIds: string[] = [];
    for (const agent of agents) {
        if (agent.IsRestricted !== false) {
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
    const aclRows = await readAclRowsInBatches<AIAgentPermissionAccessRow>(
        provider,
        AI_AGENT_PERMISSIONS_ENTITY,
        ['ID', 'AgentID', 'Type', 'UserID', 'RoleID', 'CanView', 'CanRun', 'CanEdit', 'CanDelete', 'CanInstantiate'],
        'AgentID',
        needAclIds,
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
        if (viewable.Has(agent.ID) || agent.IsRestricted !== false) {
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
 *
 * Fail-closed guarantee (Finding 308): reads `MJ: AI Skill Permissions` strictly as the MJ system
 * user in `IN (...)` batches with no silent row cap. When no system user is available (e.g. browser)
 * or any batch read fails, returns `null` so callers fail closed and hide all affected skills.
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
    const skillEntity = provider.EntityByName(AI_SKILLS_ENTITY);
    if (!areAllDecisionFieldsReadable(skillEntity, AI_SKILL_DECISION_FIELDS, principal)) {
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
    const aclRows = await readAclRowsInBatches<AISkillPermissionAccessRow>(
        provider,
        AI_SKILL_PERMISSIONS_ENTITY,
        ['ID', 'SkillID', 'Type', 'UserID', 'RoleID', 'CanView', 'CanRun', 'CanEdit', 'CanDelete'],
        'SkillID',
        needAclIds,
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

/**
 * Resolve the MJ system user for reading ACL grant tables.
 * NEVER falls back to the caller or `provider.CurrentUser` (Finding 308): if RLS hides another
 * user's grant rows from a caller, reading as the caller would see 0 rows and misclassify a
 * restricted agent/skill as open. Returns `null` when unavailable so the caller fails closed.
 */
async function resolveSystemUserForAclRead(provider: IMetadataProvider): Promise<UserInfo | null> {
    try {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`Graph access policy: failed resolving MJ system user for ACL read: ${msg}`);
        return null;
    }
}

async function readAclRowsInBatches<T>(
    provider: IMetadataProvider & IRunViewProvider,
    entityName: string,
    fields: string[],
    idColumn: string,
    candidateIds: readonly string[],
): Promise<T[] | null> {
    const systemUser = await resolveSystemUserForAclRead(provider);
    if (!systemUser) {
        LogError(
            `Graph access policy: MJ system user unavailable for reading ${entityName}; failing closed and hiding affected nodes.`,
        );
        return null;
    }
    const uniqueIds = Array.from(new Set(candidateIds)).sort();
    const rv = RunView.FromMetadataProvider(provider);
    const allRows: T[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += ACL_ID_BATCH_SIZE) {
        const chunk = uniqueIds.slice(offset, offset + ACL_ID_BATCH_SIZE);
        const result: RunViewResult<T> = await rv.RunView<T>(
            {
                EntityName: entityName,
                Fields: fields,
                ExtraFilter: BuildSqlInClause(idColumn, chunk),
                OrderBy: '[ID]',
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            systemUser,
        );
        if (!result.Success) {
            LogError(`Graph access policy: reading ${entityName} failed: ${result.ErrorMessage}`);
            return null;
        }
        if (Array.isArray(result.Results)) {
            allRows.push(...result.Results);
        }
    }
    return allRows;
}
