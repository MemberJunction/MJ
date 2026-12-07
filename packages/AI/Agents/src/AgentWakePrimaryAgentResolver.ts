/**
 * @fileoverview 3-level+ primary user agent resolution & L2 template fallback helper for
 * {@link AgentWakeTriggerService}.
 *
 * Extracted into a dedicated module to keep `AgentWakeTriggerService.ts` within the
 * file-line-limit ratchet while cleanly encapsulating:
 * - Hot-cache resolution (`AIEngine.Instance.ResolvePrimaryUserAgentInstance` +
 *   `ResolveNearestTemplateFallback`)
 * - Cold-cache / isolated-provider DB fallback (multi-hop up to `MAX_AGENT_INHERITANCE_DEPTH`,
 *   strictly excluding templates from personal primary matches and surfacing L2 template fallbacks)
 * - Explicit concrete leaf pinning (secondary siblings stay pinned when addressed directly)
 *
 * @module @memberjunction/ai-agents
 */

import { IMetadataProvider, IRunViewProvider, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { MAX_AGENT_INHERITANCE_DEPTH } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { UserCache } from '@memberjunction/generic-database-provider';

/**
 * Outcome returned when resolving a user's personal agent instance or descendant template fallback.
 */
export interface ResolvedPrimaryUserAgentResult {
    ID: string;
    Name: string | null;
    /** True when the target resolved to a `'Required'` descendant template and the user has not onboarded yet. */
    OnboardingRequired?: boolean;
    /** Human-readable diagnostic when {@link OnboardingRequired} is `true`. */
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
    IsPrimaryInstance?: boolean;
    InstantiationMode?: string | null;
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

async function resolveTargetUserForRouting(
    userId: string,
    contextUser: UserInfo | undefined
): Promise<UserInfo | undefined> {
    try {
        if (typeof UserCache.Instance?.FindUser === 'function') {
            const cached = await UserCache.Instance.FindUser({ ID: userId });
            if (cached) {
                return cached;
            }
        }
    } catch {
        // Ignore cache errors in isolated unit tests
    }
    if (contextUser && UUIDsEqual(contextUser.ID, userId)) {
        return contextUser;
    }
    return undefined;
}

async function resolveFromCache(
    trimmed: string,
    userId: string,
    contextUser: UserInfo | undefined,
    fallbackName?: string | null
): Promise<ResolvedPrimaryUserAgentResult | null> {
    try {
        if (typeof AIEngine.Instance?.ResolvePrimaryUserAgentInstance !== 'function') {
            return null;
        }
        const targetAgent =
            typeof AIEngine.Instance.GetAgentByID === 'function'
                ? AIEngine.Instance.GetAgentByID(trimmed)
                : undefined;

        // Explicit concrete leaf instance (e.g., secondary sibling Cato) stays pinned
        if (targetAgent && targetAgent.BaseAgentID && (targetAgent.InstantiationMode ?? 'None') === 'None') {
            return { ID: targetAgent.ID, Name: targetAgent.Name ?? fallbackName ?? null };
        }

        const primary = AIEngine.Instance.ResolvePrimaryUserAgentInstance(trimmed, userId);
        if (primary && (primary.InstantiationMode ?? 'None') === 'None') {
            return { ID: primary.ID, Name: primary.Name ?? fallbackName ?? null };
        }

        // When cache knows the target root/template and user has no personal instance yet,
        // never bypass an L2 org template to execute raw L1.
        if (targetAgent && typeof AIEngine.Instance.ResolveNearestTemplateFallback === 'function') {
            const targetUser = await resolveTargetUserForRouting(userId, contextUser);
            const nearestTemplate = AIEngine.Instance.ResolveNearestTemplateFallback(targetAgent.ID, targetUser);
            if (nearestTemplate) {
                return buildTemplateFallbackResult(nearestTemplate, fallbackName);
            }
            return { ID: targetAgent.ID, Name: targetAgent.Name ?? fallbackName ?? null };
        }
    } catch {
        // Fall through to DB lookup when AIEngine is not configured in unit tests
    }
    return null;
}

async function resolveFromDatabase(
    trimmed: string,
    userId: string,
    contextUser: UserInfo | undefined,
    md: IMetadataProvider,
    fallbackName?: string | null
): Promise<ResolvedPrimaryUserAgentResult | null> {
    try {
        if (!IsValidUUID(trimmed) || typeof (md as Partial<IRunViewProvider>).RunView !== 'function') {
            return null;
        }
        const rv = RunView.FromMetadataProvider(md);
        const safeRoot = EscapeSQLString(trimmed);
        const safeUser = EscapeSQLString(userId);

        // 1. Fast path DB lookup: direct 1-hop or RootBaseAgentID match (strictly excluding templates)
        const directRes = await rv.RunView<AgentRoutingRow>(
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `OwnerUserID='${safeUser}' AND Status='Active' AND BaseAgentID IS NOT NULL AND (InstantiationMode IS NULL OR InstantiationMode='None') AND (RootBaseAgentID='${safeRoot}' OR BaseAgentID='${safeRoot}')`,
                OrderBy: 'IsPrimaryInstance DESC, Name ASC',
                Fields: ['ID', 'Name', 'BaseAgentID', 'RootBaseAgentID', 'IsPrimaryInstance', 'InstantiationMode'],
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
                    Fields: ['ID', 'Name', 'BaseAgentID', 'RootBaseAgentID', 'IsPrimaryInstance', 'InstantiationMode'],
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                contextUser
            ),
            rv.RunView<AgentRoutingRow>(
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `Status='Active' AND (ID='${safeRoot}' OR (BaseAgentID IS NOT NULL AND InstantiationMode IN ('Required','Optional')))`,
                    Fields: ['ID', 'Name', 'BaseAgentID', 'RootBaseAgentID', 'InstantiationMode'],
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

        const targetRow = rowsById.Get(trimmed);
        if (targetRow && targetRow.BaseAgentID && (targetRow.InstantiationMode ?? 'None') === 'None') {
            return { ID: targetRow.ID, Name: targetRow.Name ?? fallbackName ?? null };
        }

        const descendsFromTarget = (row: AgentRoutingRow): number => {
            let cursorBase = row.BaseAgentID ?? null;
            const visited = new UUIDSet([row.ID]);
            for (let hops = 1; cursorBase && hops <= MAX_AGENT_INHERITANCE_DEPTH; hops++) {
                if (UUIDsEqual(cursorBase, trimmed)) {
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

        const descendantTemplates = templateRows
            .filter(
                (r) =>
                    !UUIDsEqual(r.ID, trimmed) &&
                    (r.InstantiationMode === 'Required' || r.InstantiationMode === 'Optional')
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
    } catch {
        // Graceful fallback to original targetAgentIdOrName
    }
    return null;
}

/**
 * Resolves a user's primary personal agent instance (`(InstantiationMode ?? 'None') === 'None'`)
 * descending from `targetAgentIdOrName` across up to `MAX_AGENT_INHERITANCE_DEPTH` hops, or falls
 * back to the nearest descendant L2 template when the user has not instantiated a personal instance yet.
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

    const cachedOutcome = await resolveFromCache(trimmed, userId, contextUser, fallbackName);
    if (cachedOutcome) {
        return cachedOutcome;
    }

    const dbOutcome = await resolveFromDatabase(trimmed, userId, contextUser, md, fallbackName);
    if (dbOutcome) {
        return dbOutcome;
    }

    return { ID: trimmed, Name: fallbackName ?? null };
}
