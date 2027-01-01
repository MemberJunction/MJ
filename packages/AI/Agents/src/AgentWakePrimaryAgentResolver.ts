/**
 * @fileoverview 3-level+ primary user agent resolution & L2 template fallback helper for
 * {@link AgentWakeTriggerService}.
 *
 * Extracted into a dedicated module to keep `AgentWakeTriggerService.ts` within the
 * file-line-limit ratchet while cleanly encapsulating:
 * - Hot-cache resolution (`AIEngine.Instance.ResolvePrimaryUserAgentInstance` +
 *   `ResolveNearestTemplateFallback` + direct `Required` L2 onboarding gate)
 * - Cold-cache / isolated-provider DB fallback (multi-hop up to `MAX_AGENT_INHERITANCE_DEPTH`,
 *   strictly excluding templates from personal primary matches, enforcing full ancestor RBAC on
 *   template candidates, and surfacing L2 template fallbacks / onboarding gates)
 * - Explicit concrete leaf pinning (secondary siblings stay pinned when addressed directly)
 *
 * @module @memberjunction/ai-agents
 */

import { IMetadataProvider, IRunViewProvider, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import { ComputeDirectAIAgentPermissions, type AIAgentPermissionAccessRow } from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, IsValidUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { MAX_AGENT_INHERITANCE_DEPTH } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { UserCache } from '@memberjunction/generic-database-provider';

/**
 * Outcome returned when resolving a user's personal agent instance or descendant template fallback.
 */
export interface ResolvedPrimaryUserAgentResult {
    ID: string;
    Name: string | null;
    /** True when the target resolved to a `'Required'` template and the user has not onboarded yet (or lacks run access). */
    OnboardingRequired?: boolean;
    /** True when the target user cannot be verified or lacks run permission on a derived template target. */
    PermissionDenied?: boolean;
    /** Human-readable diagnostic when {@link OnboardingRequired} or {@link PermissionDenied} is `true`. */
    OnboardingRequiredMessage?: string;
    /** ID of the required template when {@link OnboardingRequired} is `true`. */
    RequiredTemplateID?: string;
    /** Name of the required template when {@link OnboardingRequired} is `true`. */
    RequiredTemplateName?: string | null;
}

interface AgentRoutingRow {
    ID: string;
    Name?: string | null;
    BaseAgentID?: string | null;
    RootBaseAgentID?: string | null;
    OwnerUserID?: string | null;
    IsPrimaryInstance?: boolean;
    InstantiationMode?: string | null;
}

interface ActiveUserIdRow {
    ID: string;
}

interface UserRoleIdRow {
    RoleID: string;
}

function buildTemplateFallbackResult(
    template: { ID: string; Name?: string | null; InstantiationMode?: string | null },
    fallbackName?: string | null
): ResolvedPrimaryUserAgentResult {
    if (template.InstantiationMode === 'Required') {
        const label = template.Name ?? fallbackName ?? template.ID;
        return {
            ID: template.ID,
            Name: template.Name ?? fallbackName ?? null,
            OnboardingRequired: true,
            RequiredTemplateID: template.ID,
            RequiredTemplateName: template.Name ?? null,
            OnboardingRequiredMessage: `User has not onboarded required template '${label}'`,
        };
    }
    return { ID: template.ID, Name: template.Name ?? fallbackName ?? null };
}

function buildPermissionDeniedTemplateResult(
    template: { ID: string; Name?: string | null; InstantiationMode?: string | null },
    fallbackName?: string | null
): ResolvedPrimaryUserAgentResult {
    const label = template.Name ?? fallbackName ?? template.ID;
    const kind = template.InstantiationMode === 'Required' ? 'required template' : 'template';
    return {
        ID: template.ID,
        Name: template.Name ?? fallbackName ?? null,
        PermissionDenied: true,
        OnboardingRequired: true,
        RequiredTemplateID: template.ID,
        RequiredTemplateName: template.Name ?? null,
        OnboardingRequiredMessage: `User does not have permission to run ${kind} '${label}'`,
    };
}

async function resolveTargetUserForRouting(
    userId: string,
    contextUser: UserInfo | undefined,
    md?: IMetadataProvider
): Promise<UserInfo | undefined> {
    if (contextUser && UUIDsEqual(contextUser.ID, userId)) {
        return contextUser;
    }
    try {
        if (typeof UserCache.Instance?.FindUser === 'function') {
            const cached = await UserCache.Instance.FindUser({ ID: userId });
            if (cached) {
                return cached;
            }
        }
    } catch {
        // Ignore cache errors in isolated unit tests and try DB fallback
    }
    try {
        if (md && IsValidUUID(userId) && typeof (md as Partial<IRunViewProvider>).RunView === 'function') {
            const rv = RunView.FromMetadataProvider(md);
            const safeUser = EscapeSQLString(userId);
            const [userRes, rolesRes] = await Promise.all([
                rv.RunView<ActiveUserIdRow>(
                    {
                        EntityName: 'MJ: Users',
                        ExtraFilter: `ID='${safeUser}' AND IsActive=1`,
                        Fields: ['ID'],
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'simple',
                    },
                    contextUser
                ),
                rv.RunView<UserRoleIdRow>(
                    {
                        EntityName: 'MJ: User Roles',
                        ExtraFilter: `UserID='${safeUser}'`,
                        Fields: ['RoleID'],
                        SkipTotalRowCount: true,
                        ResultType: 'simple',
                    },
                    contextUser
                ),
            ]);
            if (userRes.Success && Array.isArray(userRes.Results) && userRes.Results.length > 0 && rolesRes.Success) {
                const roleRows = Array.isArray(rolesRes.Results) ? rolesRes.Results : [];
                return new UserInfo(md, {
                    ID: userId,
                    UserRoles: roleRows.map((r) => new UserRoleInfo({ UserID: userId, RoleID: r.RoleID })),
                });
            }
        }
    } catch {
        // Fail closed when target user roles cannot be resolved
    }
    return undefined;
}

async function resolveFromCache(
    trimmed: string,
    userId: string,
    contextUser: UserInfo | undefined,
    md: IMetadataProvider,
    fallbackName?: string | null
): Promise<ResolvedPrimaryUserAgentResult | null> {
    try {
        if (typeof AIEngine.Instance?.ResolvePrimaryUserAgentInstance !== 'function') {
            return null;
        }
        const targetAgent =
            (typeof AIEngine.Instance.GetAgentByID === 'function'
                ? AIEngine.Instance.GetAgentByID(trimmed)
                : undefined) ??
            (typeof AIEngine.Instance.GetAgentByName === 'function'
                ? AIEngine.Instance.GetAgentByName(trimmed)
                : undefined);

        // Explicit concrete leaf instance (e.g., secondary sibling Cato) stays pinned
        if (targetAgent && targetAgent.BaseAgentID && (targetAgent.InstantiationMode ?? 'None') === 'None') {
            return { ID: targetAgent.ID, Name: targetAgent.Name ?? fallbackName ?? null };
        }

        const targetKey = targetAgent?.ID ?? trimmed;
        const primary = AIEngine.Instance.ResolvePrimaryUserAgentInstance(targetKey, userId);
        if (primary && (primary.InstantiationMode ?? 'None') === 'None') {
            return { ID: primary.ID, Name: primary.Name ?? fallbackName ?? null };
        }

        // When cache knows the target root/template and user has no personal instance yet,
        // never bypass an L2 org template to execute raw L1 or an un-onboarded Required L2 template.
        if (targetAgent) {
            const targetUser = await resolveTargetUserForRouting(userId, contextUser, md);
            if (targetUser && typeof AIEngine.Instance.ResolveNearestTemplateFallback === 'function') {
                const nearestTemplate = AIEngine.Instance.ResolveNearestTemplateFallback(targetAgent.ID, targetUser);
                if (nearestTemplate) {
                    return buildTemplateFallbackResult(nearestTemplate, fallbackName);
                }
            }
            if (targetAgent.BaseAgentID && targetAgent.InstantiationMode === 'Required') {
                const canRunTarget =
                    targetUser != null &&
                    (typeof AIEngine.Instance.CanUserRunAgentSync === 'function'
                        ? AIEngine.Instance.CanUserRunAgentSync(targetAgent, targetUser)
                        : true);
                if (!canRunTarget) {
                    return buildPermissionDeniedTemplateResult(targetAgent, fallbackName);
                }
                return buildTemplateFallbackResult(targetAgent, fallbackName);
            }
            if (targetAgent.BaseAgentID && targetAgent.InstantiationMode === 'Optional') {
                const canRunTarget =
                    targetUser != null &&
                    (typeof AIEngine.Instance.CanUserRunAgentSync === 'function'
                        ? AIEngine.Instance.CanUserRunAgentSync(targetAgent, targetUser)
                        : true);
                if (!canRunTarget) {
                    return buildPermissionDeniedTemplateResult(targetAgent, fallbackName);
                }
            }
            return { ID: targetAgent.ID, Name: targetAgent.Name ?? fallbackName ?? null };
        }
    } catch {
        // Fall through to DB lookup when AIEngine is not configured in unit tests
    }
    return null;
}

async function hydrateMissingAncestors(
    rv: RunView,
    rowsById: UUIDMap<AgentRoutingRow>,
    contextUser: UserInfo | undefined
): Promise<void> {
    for (let depth = 0; depth < MAX_AGENT_INHERITANCE_DEPTH; depth++) {
        const missingIds = new UUIDSet();
        for (const row of rowsById.Values()) {
            if (row.BaseAgentID && !rowsById.Has(row.BaseAgentID)) {
                missingIds.Add(row.BaseAgentID);
            }
        }
        if (missingIds.Size === 0) {
            break;
        }
        const idList = Array.from(missingIds).map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const ancRes = await rv.RunView<AgentRoutingRow>(
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `Status='Active' AND ID IN (${idList})`,
                Fields: ['ID', 'Name', 'BaseAgentID', 'RootBaseAgentID', 'OwnerUserID', 'InstantiationMode'],
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!ancRes.Success || !Array.isArray(ancRes.Results) || ancRes.Results.length === 0) {
            break;
        }
        for (const anc of ancRes.Results) {
            rowsById.Set(anc.ID, anc);
        }
    }
}

async function loadPermissionsByAgentId(
    rv: RunView,
    agentIds: string[],
    contextUser: UserInfo | undefined
): Promise<UUIDMap<AIAgentPermissionAccessRow[]> | null> {
    const byAgent = new UUIDMap<AIAgentPermissionAccessRow[]>();
    if (agentIds.length === 0) {
        return byAgent;
    }
    const idList = agentIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const permRes = await rv.RunView<AIAgentPermissionAccessRow>(
        {
            EntityName: 'MJ: AI Agent Permissions',
            ExtraFilter: `AgentID IN (${idList})`,
            Fields: ['AgentID', 'Type', 'UserID', 'RoleID', 'CanView', 'CanRun', 'CanEdit', 'CanDelete', 'CanInstantiate'],
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        contextUser
    );
    if (!permRes.Success || !Array.isArray(permRes.Results)) {
        return null;
    }
    for (const perm of permRes.Results) {
        const list = byAgent.Get(perm.AgentID) ?? [];
        list.push(perm);
        byAgent.Set(perm.AgentID, list);
    }
    return byAgent;
}

function canUserRunAgentRowChain(
    row: AgentRoutingRow,
    rowsById: UUIDMap<AgentRoutingRow>,
    permsByAgentId: UUIDMap<AIAgentPermissionAccessRow[]> | null,
    targetUser: UserInfo | undefined,
    userRoleIds: UUIDSet
): boolean {
    if (!targetUser || !permsByAgentId) {
        return false;
    }
    let cursor: AgentRoutingRow | undefined = row;
    const visited = new UUIDSet();
    for (let depth = 0; cursor && depth <= MAX_AGENT_INHERITANCE_DEPTH; depth++) {
        if (visited.Has(cursor.ID)) {
            return false;
        }
        visited.Add(cursor.ID);
        const direct = ComputeDirectAIAgentPermissions(
            {
                ID: cursor.ID,
                OwnerUserID: cursor.OwnerUserID ?? null,
                BaseAgentID: cursor.BaseAgentID ?? null,
            },
            permsByAgentId.Get(cursor.ID) ?? [],
            targetUser,
            userRoleIds
        );
        if (!direct.canRun) {
            return false;
        }
        if (!cursor.BaseAgentID) {
            return true;
        }
        cursor = rowsById.Get(cursor.BaseAgentID);
        if (!cursor) {
            // Fail closed when an ancestor in the inheritance chain is missing or inactive
            return false;
        }
    }
    return false;
}

async function resolveFromDatabase(
    trimmed: string,
    userId: string,
    contextUser: UserInfo | undefined,
    md: IMetadataProvider,
    fallbackName?: string | null
): Promise<ResolvedPrimaryUserAgentResult | null> {
    try {
        if (typeof (md as Partial<IRunViewProvider>).RunView !== 'function') {
            return null;
        }
        const rv = RunView.FromMetadataProvider(md);
        let targetId = trimmed;
        if (!IsValidUUID(trimmed)) {
            const byNameRes = await rv.RunView<AgentRoutingRow>(
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `Status='Active' AND LOWER(LTRIM(RTRIM(Name)))='${EscapeSQLString(trimmed.toLowerCase())}'`,
                    Fields: ['ID', 'Name', 'BaseAgentID', 'RootBaseAgentID', 'OwnerUserID', 'InstantiationMode'],
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                contextUser
            );
            if (!byNameRes.Success || !Array.isArray(byNameRes.Results) || byNameRes.Results.length === 0) {
                return null;
            }
            const nameMatches = byNameRes.Results;
            const preferredMatch =
                nameMatches.find((r) => !r.BaseAgentID) ??
                nameMatches.find((r) => (r.InstantiationMode ?? 'None') !== 'None') ??
                nameMatches.find((r) => r.OwnerUserID != null && UUIDsEqual(r.OwnerUserID, userId));
            if (!preferredMatch) {
                return null;
            }
            targetId = preferredMatch.ID;
        }

        const safeRoot = EscapeSQLString(targetId);
        const safeUser = EscapeSQLString(userId);

        // 1. Fast path DB lookup: direct 1-hop or RootBaseAgentID match (strictly excluding templates)
        const directRes = await rv.RunView<AgentRoutingRow>(
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `OwnerUserID='${safeUser}' AND Status='Active' AND BaseAgentID IS NOT NULL AND (InstantiationMode IS NULL OR InstantiationMode='None') AND (RootBaseAgentID='${safeRoot}' OR BaseAgentID='${safeRoot}')`,
                OrderBy: 'IsPrimaryInstance DESC, Name ASC',
                Fields: ['ID', 'Name', 'BaseAgentID', 'RootBaseAgentID', 'OwnerUserID', 'IsPrimaryInstance', 'InstantiationMode'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser
        );
        const directRows =
            directRes.Success && Array.isArray(directRes.Results)
                ? directRes.Results.filter((r) => (r.InstantiationMode ?? 'None') === 'None')
                : [];
        if (directRows.length > 0) {
            return { ID: directRows[0].ID, Name: directRows[0].Name ?? fallbackName ?? null };
        }

        // 2. Multi-hop (depth <= 5 intermediate template target) & L2 descendant template fallback
        const [ownedRes, tplRes] = await Promise.all([
            rv.RunView<AgentRoutingRow>(
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `OwnerUserID='${safeUser}' AND Status='Active' AND BaseAgentID IS NOT NULL AND (InstantiationMode IS NULL OR InstantiationMode='None')`,
                    OrderBy: 'IsPrimaryInstance DESC, Name ASC',
                    Fields: ['ID', 'Name', 'BaseAgentID', 'RootBaseAgentID', 'OwnerUserID', 'IsPrimaryInstance', 'InstantiationMode'],
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                contextUser
            ),
            rv.RunView<AgentRoutingRow>(
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `Status='Active' AND (ID='${safeRoot}' OR (BaseAgentID IS NOT NULL AND InstantiationMode IN ('Required','Optional')))`,
                    Fields: ['ID', 'Name', 'BaseAgentID', 'RootBaseAgentID', 'OwnerUserID', 'InstantiationMode'],
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                contextUser
            ),
        ]);
        const personalRows =
            ownedRes.Success && Array.isArray(ownedRes.Results)
                ? ownedRes.Results.filter((r) => (r.InstantiationMode ?? 'None') === 'None')
                : [];
        const templateRows = tplRes.Success && Array.isArray(tplRes.Results) ? tplRes.Results : [];
        const rowsById = IndexByUUID(templateRows);

        const targetRow = rowsById.Get(targetId);
        if (targetRow && targetRow.BaseAgentID && (targetRow.InstantiationMode ?? 'None') === 'None') {
            return { ID: targetRow.ID, Name: targetRow.Name ?? fallbackName ?? null };
        }

        const descendsFromTarget = (row: AgentRoutingRow): number => {
            let cursorBase = row.BaseAgentID ?? null;
            const visited = new UUIDSet([row.ID]);
            for (let hops = 1; cursorBase && hops <= MAX_AGENT_INHERITANCE_DEPTH; hops++) {
                if (UUIDsEqual(cursorBase, targetId)) {
                    return hops;
                }
                if (visited.Has(cursorBase)) {
                    break;
                }
                visited.Add(cursorBase);
                const parent = rowsById.Get(cursorBase);
                cursorBase = parent?.BaseAgentID ?? null;
            }
            return 0;
        };

        const multiHopPersonal = personalRows.find((r) => descendsFromTarget(r) > 0);
        if (multiHopPersonal) {
            return { ID: multiHopPersonal.ID, Name: multiHopPersonal.Name ?? fallbackName ?? null };
        }

        // Hydrate any missing ancestors up to root and verify per-user RBAC across the full chain
        // (fail closed whenever target user or permissions cannot be resolved).
        await hydrateMissingAncestors(rv, rowsById, contextUser);
        const [targetUser, permsByAgentId] = await Promise.all([
            resolveTargetUserForRouting(userId, contextUser, md),
            loadPermissionsByAgentId(rv, Array.from(rowsById.Keys()), contextUser),
        ]);
        const userRoleIds = new UUIDSet(targetUser?.UserRoles?.map((ur) => ur.RoleID) ?? []);

        const descendantTemplates = templateRows
            .filter(
                (r) =>
                    !UUIDsEqual(r.ID, targetId) &&
                    (r.InstantiationMode === 'Required' || r.InstantiationMode === 'Optional') &&
                    canUserRunAgentRowChain(r, rowsById, permsByAgentId, targetUser, userRoleIds)
            )
            .map((r) => ({ row: r, depth: descendsFromTarget(r) }))
            .filter((entry) => entry.depth > 0)
            .sort((a, b) => {
                if (a.depth !== b.depth) return b.depth - a.depth;
                const aReq = a.row.InstantiationMode === 'Required' ? 1 : 0;
                const bReq = b.row.InstantiationMode === 'Required' ? 1 : 0;
                if (aReq !== bReq) return bReq - aReq;
                return (a.row.Name ?? '').localeCompare(b.row.Name ?? '');
            });
        if (descendantTemplates.length > 0) {
            return buildTemplateFallbackResult(descendantTemplates[0].row, fallbackName);
        }

        // Direct derived Required template target with no deeper template below it:
        // verify run permission and ALWAYS gate with OnboardingRequired rather than running directly.
        if (targetRow && targetRow.BaseAgentID && targetRow.InstantiationMode === 'Required') {
            if (!canUserRunAgentRowChain(targetRow, rowsById, permsByAgentId, targetUser, userRoleIds)) {
                return buildPermissionDeniedTemplateResult(targetRow, fallbackName);
            }
            return buildTemplateFallbackResult(targetRow, fallbackName);
        }
        if (
            targetRow &&
            targetRow.BaseAgentID &&
            targetRow.InstantiationMode === 'Optional' &&
            !canUserRunAgentRowChain(targetRow, rowsById, permsByAgentId, targetUser, userRoleIds)
        ) {
            return buildPermissionDeniedTemplateResult(targetRow, fallbackName);
        }
        if (targetRow) {
            return { ID: targetRow.ID, Name: targetRow.Name ?? fallbackName ?? null };
        }
    } catch {
        // Graceful fallback to original targetAgentIdOrName
    }
    return null;
}

/**
 * Resolves a user's primary personal agent instance (`(InstantiationMode ?? 'None') === 'None'`)
 * descending from `targetAgentIdOrName` across up to `MAX_AGENT_INHERITANCE_DEPTH` hops, or falls
 * back to the nearest permitted descendant L2 template when the user has not instantiated a
 * personal instance yet.
 */
export async function ResolvePrimaryUserAgentForWakeTarget(
    targetAgentIdOrName: string,
    userId: string,
    contextUser: UserInfo | undefined,
    md: IMetadataProvider,
    fallbackName?: string | null
): Promise<ResolvedPrimaryUserAgentResult> {
    const trimmed = (targetAgentIdOrName ?? '').trim();
    if (!trimmed || !userId) {
        return { ID: trimmed, Name: fallbackName ?? null };
    }

    const cachedOutcome = await resolveFromCache(trimmed, userId, contextUser, md, fallbackName);
    if (cachedOutcome) {
        return cachedOutcome;
    }

    const dbOutcome = await resolveFromDatabase(trimmed, userId, contextUser, md, fallbackName);
    if (dbOutcome) {
        return dbOutcome;
    }

    return { ID: trimmed, Name: fallbackName ?? null };
}
