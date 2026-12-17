/**
 * @fileoverview D46 Governing Policy Pre-Action Middleware Hook (Wave 6 / Slice 6.3, D46).
 *
 * When `canon.action.governingPoliciesEnabled` is turned ON (ships **OFF** by default), this
 * `BeforeAction` hook resolves every **Approved** `Policy` concept connected by an **Approved**
 * `Governs` edge (`MJ: Graph Concepts` -> `MJ: Actions`) to the action about to run, filters
 * strictly through per-graph `Use` permissions and `ResolveVisibility` for `contextUser` (and
 * shared-room `AudienceReaders` when present), and injects the visible policies into the agent's
 * and action's context with D11 citations.
 *
 * D46 invariants enforced:
 * - Ships switched OFF (`GoverningPoliciesBeforeActionEnabled = false`).
 * - Shown, NEVER enforced: NEVER blocks an action or sends it for approval (`Blocked: false`).
 * - Zero visibility leaks: any policy the user (or any audience reader) cannot see (`Hidden` OR
 *   `Redacted`) is NEVER injected — neither its name, description, nor specification.
 *
 * @module @memberjunction/ai-agents
 */

import {
    FormatVisibilityNodeKey,
    LogError,
    ResolveVisibility,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import {
    GraphEngine,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, GetGlobalObjectStore, UUIDMap, UUIDSet } from '@memberjunction/global';
import { ResolveCanonContextConfig } from '../canon/CanonContextConfig';
import {
    AgentMiddlewareHookRegistry,
    BaseAgentMiddlewareHook,
    type AgentBeforeActionHookContext,
    type AgentBeforeActionHookResult,
} from './BaseAgentMiddlewareHook';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const ACTIONS_ENTITY = 'MJ: Actions';

/** Key written into action `Context` metadata containing resolved visible governing policies. */
export const D46_GOVERNING_POLICIES_CONTEXT_KEY = 'governingPolicies';

/** A visible, approved governing Policy concept resolved for an action under D46. */
export interface ResolvedGoverningPolicy {
    readonly ConceptID: string;
    readonly GraphID: string;
    readonly Name: string;
    readonly Description: string | null;
    readonly Specification: string | null;
    readonly CitationToken: string;
}

type EdgeLookupRow = Pick<MJGraphEdgeEntity, 'ID' | 'GraphID' | 'SourceRecordID'>;
type PolicyConceptRow = Pick<
    MJGraphConceptEntity,
    'ID' | 'GraphID' | 'Name' | 'ConceptType' | 'Description' | 'Specification' | 'Status' | 'EffectiveFrom' | 'EffectiveTo'
>;

function isPolicyEffectiveNow(row: PolicyConceptRow, nowMs: number = Date.now()): boolean {
    if (row.EffectiveFrom) {
        const fromMs = new Date(row.EffectiveFrom).getTime();
        if (Number.isFinite(fromMs) && nowMs < fromMs) return false;
    }
    if (row.EffectiveTo) {
        const toMs = new Date(row.EffectiveTo).getTime();
        if (Number.isFinite(toMs) && nowMs > toMs) return false;
    }
    return true;
}

function formatD11ConceptCitation(id: string, name: string): string {
    const safeName = (name || id).replace(/[|\[\]]/g, '').trim() || id;
    return `[[MJ: Graph Concepts|${id}|${safeName}]]`;
}

/** Formats visible governing policies as a concise pre-action advisory block (never blocking). */
export function FormatGoverningPoliciesContext(
    actionName: string,
    policies: readonly ResolvedGoverningPolicy[],
): string {
    if (policies.length === 0) {
        return '';
    }
    const lines: string[] = [
        `Governing Canon Policies for action "${actionName}" (advisory — review before proceeding):`,
    ];
    for (const policy of policies) {
        const detail = (policy.Specification?.trim() || policy.Description?.trim() || '').replace(/\s+/g, ' ');
        lines.push(
            detail
                ? `- ${policy.CitationToken}: ${detail}`
                : `- ${policy.CitationToken}`,
        );
    }
    return lines.join('\n');
}

/**
 * Resolves all visible, Approved `Policy` concepts that have an Approved `Governs` edge targeting
 * `actionId`, enforcing per-graph `Use` access and unified `ResolveVisibility` across `principals`.
 */
export async function ResolveVisibleGoverningPoliciesForAction(
    actionId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    audienceReaders?: readonly UserInfo[],
): Promise<ResolvedGoverningPolicy[]> {
    const conceptsEntityId = provider.EntityByName?.(GRAPH_CONCEPTS_ENTITY)?.ID;
    const actionsEntityId = provider.EntityByName?.(ACTIONS_ENTITY)?.ID;
    if (!conceptsEntityId || !actionsEntityId || !actionId?.trim()) {
        return [];
    }

    const principals = buildPrincipalsWithCaller(contextUser, audienceReaders);
    const platform = (provider as { PlatformKey?: string }).PlatformKey;
    const targetMatch =
        platform === 'postgresql'
            ? `LOWER([TargetRecordID]) = '${EscapeSQLString(actionId.trim().toLowerCase())}'`
            : `[TargetRecordID] = '${EscapeSQLString(actionId.trim())}'`;

    const rv = RunView.FromMetadataProvider(provider);
    const edgeRes = await rv.RunView<EdgeLookupRow>(
        {
            EntityName: GRAPH_EDGES_ENTITY,
            Fields: ['ID', 'GraphID', 'SourceRecordID'],
            ExtraFilter:
                `[EdgeType] = 'Governs'` +
                ` AND [Status] = 'Approved'` +
                ` AND [SourceEntityID] = '${EscapeSQLString(conceptsEntityId)}'` +
                ` AND [TargetEntityID] = '${EscapeSQLString(actionsEntityId)}'` +
                ` AND ${targetMatch}`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        contextUser,
    );
    if (!edgeRes.Success || !edgeRes.Results?.length) {
        if (!edgeRes.Success) {
            LogError(`CanonD46GoverningPolicyHook: failed querying Governs edges: ${edgeRes.ErrorMessage}`);
        }
        return [];
    }

    // Filter candidate graphs to those EVERY principal has Use permission on.
    const graphUsableCache = new UUIDMap<boolean>();
    const candidateConceptIds = new UUIDSet();
    for (const edge of edgeRes.Results) {
        if (!edge.GraphID || !edge.SourceRecordID?.trim()) continue;
        let allCanUse = graphUsableCache.Get(edge.GraphID);
        if (allCanUse === undefined) {
            allCanUse = true;
            for (const principal of principals) {
                const canUse = await GraphEngine.Instance.CanUserUseGraph(principal, edge.GraphID, provider);
                if (!canUse) {
                    allCanUse = false;
                    break;
                }
            }
            graphUsableCache.Set(edge.GraphID, allCanUse);
        }
        if (allCanUse) {
            candidateConceptIds.Add(edge.SourceRecordID.trim());
        }
    }

    if (candidateConceptIds.Size === 0) {
        return [];
    }

    // D6/D7/D46 strict visibility check: ONLY Outcome === 'Allowed' may be shown (Hidden & Redacted are excluded).
    const candidateIdArray = Array.from(candidateConceptIds);
    const visibility = await ResolveVisibility(
        candidateIdArray.map((id) => ({ EntityName: GRAPH_CONCEPTS_ENTITY, RecordID: id })),
        principals,
        { Provider: provider, Caller: 'CanonD46GoverningPolicyHook.BeforeAction' },
    );
    const allowedIds = candidateIdArray.filter(
        (id) => visibility.get(FormatVisibilityNodeKey({ EntityName: GRAPH_CONCEPTS_ENTITY, RecordID: id }, provider))?.Outcome === 'Allowed',
    );
    if (allowedIds.length === 0) {
        return [];
    }

    const inClause = allowedIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const conceptRes = await rv.RunView<PolicyConceptRow>(
        {
            EntityName: GRAPH_CONCEPTS_ENTITY,
            Fields: ['ID', 'GraphID', 'Name', 'ConceptType', 'Description', 'Specification', 'Status', 'EffectiveFrom', 'EffectiveTo'],
            ExtraFilter: `[ID] IN (${inClause}) AND [Status] = 'Approved'`,
            OrderBy: 'Name ASC, ID ASC',
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        contextUser,
    );
    if (!conceptRes.Success || !conceptRes.Results?.length) {
        return [];
    }

    const nowMs = Date.now();
    const policies: ResolvedGoverningPolicy[] = [];
    for (const row of conceptRes.Results) {
        if ((row.ConceptType ?? '').trim().toLowerCase() !== 'policy') {
            continue;
        }
        if (!isPolicyEffectiveNow(row, nowMs)) {
            continue;
        }
        policies.push({
            ConceptID: row.ID,
            GraphID: row.GraphID,
            Name: row.Name,
            Description: row.Description ?? null,
            Specification: row.Specification ?? null,
            CitationToken: formatD11ConceptCitation(row.ID, row.Name),
        });
    }
    return policies;
}

/**
 * D46 pre-action middleware hook that injects visible Approved `Policy` concepts governing an
 * action into context before the action executes. Off as shipped (`canon.action.governingPoliciesEnabled`).
 */
export class CanonD46GoverningPolicyHook extends BaseAgentMiddlewareHook {
    public readonly Name = 'CanonD46GoverningPolicyHook';
    public override readonly Priority = 50;

    public override async BeforeAction(
        context: AgentBeforeActionHookContext,
    ): Promise<AgentBeforeActionHookResult | void> {
        const contextUser = context.ContextUser ?? context.Params.contextUser;
        const provider = context.Provider ?? context.Params.provider ?? contextUser?.OwningProvider;
        if (!contextUser || !provider || !context.ActionEntity?.ID) {
            return;
        }

        const config = await ResolveCanonContextConfig(contextUser, provider);
        if (!config.GoverningPoliciesBeforeActionEnabled) {
            return;
        }

        const policies = await ResolveVisibleGoverningPoliciesForAction(
            context.ActionEntity.ID,
            contextUser,
            provider,
            context.AudienceReaders,
        );
        if (policies.length === 0) {
            return;
        }

        const formatted = FormatGoverningPoliciesContext(
            context.ActionEntity.Name || context.Action.name,
            policies,
        );
        return {
            InjectedContext: formatted,
            Metadata: {
                [D46_GOVERNING_POLICIES_CONTEXT_KEY]: policies,
            },
            Blocked: false,
        };
    }
}

const D46_HOOKS_BOOTSTRAPPED_KEY = '___MJ_CANON_D46_HOOKS_BOOTSTRAPPED';

function buildPrincipalsWithCaller(
    contextUser: UserInfo,
    audienceReaders?: readonly UserInfo[],
): readonly UserInfo[] {
    if (!audienceReaders?.length) {
        return [contextUser];
    }
    const seen = new UUIDSet();
    const result: UserInfo[] = [];
    for (const principal of [contextUser, ...audienceReaders]) {
        if (!principal?.ID || !seen.Has(principal.ID)) {
            if (principal?.ID) seen.Add(principal.ID);
            result.push(principal);
        }
    }
    return result;
}

/**
 * Registers the built-in D46 governing policy hook once per process in
 * {@link AgentMiddlewareHookRegistry} so subsequent host `UnregisterHook()` calls are respected.
 */
export function EnsureCanonMiddlewareHooksLoaded(): void {
    const store = GetGlobalObjectStore();
    if (store[D46_HOOKS_BOOTSTRAPPED_KEY]) {
        return;
    }
    store[D46_HOOKS_BOOTSTRAPPED_KEY] = true;
    AgentMiddlewareHookRegistry.Instance.RegisterHook(new CanonD46GoverningPolicyHook());
}

/** Explicitly registers (or re-registers) the built-in D46 governing policy hook. */
export function LoadCanonMiddlewareHooks(): void {
    const store = GetGlobalObjectStore();
    store[D46_HOOKS_BOOTSTRAPPED_KEY] = true;
    AgentMiddlewareHookRegistry.Instance.RegisterHook(new CanonD46GoverningPolicyHook());
}
