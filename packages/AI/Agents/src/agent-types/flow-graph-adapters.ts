/**
 * @fileoverview Adapters binding the pure traversal engine to MJ's design-time flow storage.
 *
 * `GraphTraversalEngine` knows nothing about entities, `AIEngine`, or expression evaluators — that
 * is what lets the durable dispatcher share it. These two adapters supply the missing halves for
 * the in-run executor: where the graph lives, and how a condition is evaluated.
 *
 * Both are deliberately thin. Any logic that creeps in here is logic the two executors no longer
 * share, which is the exact drift the extraction was meant to end.
 *
 * @module @memberjunction/ai-agents
 */
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { SafeExpressionEvaluator, UUIDsEqual } from '@memberjunction/global';
import type { GraphEdge, GraphNode, IConditionEvaluator, IGraphRepository } from '@memberjunction/graph';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIAgentStepEntity, MJAIAgentStepPathEntity } from '@memberjunction/core-entities';
import {
    EnsureProviderScopedAICatalog,
    GetProviderScopedActions,
    GetProviderScopedAIEngine,
    IsEngineBoundToProvider,
} from '../learning/CanonLearningPromptUtils';
import type { AgentAction } from '@memberjunction/ai-core-plus';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';

/** Agent action enriched with the originating Flow step's provider-scoped `ActionID` (Astra R9-H1). */
export type FlowScopedAgentAction = AgentAction & { actionId?: string };

/**
 * Resolves an action entity across `primaryPool` (provider-scoped Flow step actions) and
 * `fallbackPool` (agent effective actions):
 * - When an explicit `actionId` is present on a Flow action step, treats `actionId` as strictly
 *   authoritative across both pools and NEVER falls through to name/fuzzy matching if that ID is
 *   missing or disabled (Astra R10-H6).
 * - When no `actionId` is supplied, checks exact case-insensitive name matches across BOTH pools
 *   before falling back to sanitized/fuzzy matching so a fuzzy Flow-step match never shadows an
 *   exact match in the agent's own actions (Opus R10-L1).
 */
export function ResolveScopedActionEntity(
    action: AgentAction | null | undefined,
    primaryPool: readonly MJActionEntityExtended[],
    fallbackPool: readonly MJActionEntityExtended[],
    resolveByName: (name: string | null | undefined, pool: readonly MJActionEntityExtended[]) => MJActionEntityExtended | undefined,
): MJActionEntityExtended | undefined {
    const scopedId = (action as FlowScopedAgentAction | null | undefined)?.actionId?.trim();
    if (scopedId) {
        if (primaryPool.length > 0) {
            const byId = primaryPool.find((a) => UUIDsEqual(a.ID, scopedId));
            if (byId) return byId;
        }
        if (fallbackPool.length > 0) {
            const byId = fallbackPool.find((a) => UUIDsEqual(a.ID, scopedId));
            if (byId) return byId;
        }
        return undefined;
    }

    const trimmedLower = typeof action?.name === 'string' ? action.name.trim().toLowerCase() : '';
    if (trimmedLower) {
        if (primaryPool.length > 0) {
            const exactPrimary = primaryPool.find(
                (a) => typeof a.Name === 'string' && a.Name.trim().toLowerCase() === trimmedLower,
            );
            if (exactPrimary) return exactPrimary;
        }
        if (fallbackPool.length > 0) {
            const exactFallback = fallbackPool.find(
                (a) => typeof a.Name === 'string' && a.Name.trim().toLowerCase() === trimmedLower,
            );
            if (exactFallback) return exactFallback;
        }
    }
    if (primaryPool.length > 0) {
        const byName = resolveByName(action?.name, primaryPool);
        if (byName) return byName;
    }
    if (fallbackPool.length > 0) {
        return resolveByName(action?.name, fallbackPool);
    }
    return undefined;
}

/** Projects a step entity onto the engine's node shape. */
function toNode(step: MJAIAgentStepEntity): GraphNode {
    return {
        id: step.ID,
        name: step.Name,
        type: step.StepType,
        status: step.Status,
        isStartNode: step.StartingStep === true,
    };
}

/** Projects a step-path entity onto the engine's edge shape. */
function toEdge(path: MJAIAgentStepPathEntity): GraphEdge {
    return {
        id: path.ID,
        originNodeId: path.OriginStepID,
        destinationNodeId: path.DestinationStepID,
        condition: path.Condition,
        priority: path.Priority,
    };
}

/**
 * Ensures step & path metadata is loaded for `provider` when `provider` targets a different
 * database connection than the process-wide `AIEngine.Instance` (Astra R5-H3).
 */
export async function EnsureFlowStepCatalogForProvider(
    provider: IMetadataProvider | undefined,
    contextUser?: UserInfo,
): Promise<void> {
    if (provider && !IsEngineBoundToProvider(AIEngine.Instance, provider)) {
        await EnsureProviderScopedAICatalog(provider, contextUser);
    }
}

/**
 * Returns the step/path catalog bound to `provider` (falling back to `AIEngine.Instance` only
 * when `provider` is absent or matches `AIEngine.Instance.ProviderToUse`).
 */
export function GetFlowStepCatalogForProvider(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): ReturnType<typeof GetProviderScopedAIEngine> {
    return GetProviderScopedAIEngine(provider, contextUser);
}

/**
 * Returns the action catalog bound to `provider` (and `contextUser`) for Flow step / loop-body lookup (Astra R7-M1 / R10-H5).
 */
export function GetFlowStepActionsForProvider(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): MJActionEntityExtended[] {
    return GetProviderScopedActions(provider, contextUser);
}

/**
 * Serves a design-time flow's structure out of the provider-scoped AI catalog (`AIEngine.Instance`
 * when bound to the same connection, or the provider's isolated snapshot otherwise — Astra R5-H3).
 */
export class AIEngineGraphRepository implements IGraphRepository {
    private readonly steps: MJAIAgentStepEntity[];
    private readonly paths: MJAIAgentStepPathEntity[];
    private readonly catalog: ReturnType<typeof GetFlowStepCatalogForProvider>;

    constructor(private readonly agentId: string, provider?: IMetadataProvider, contextUser?: UserInfo) {
        this.catalog = GetFlowStepCatalogForProvider(provider, contextUser);
        this.steps = this.catalog.GetAgentSteps(agentId) ?? [];
        this.paths = this.steps.flatMap((s) => this.catalog.GetPathsFromStep(s.ID) ?? []);
    }

    public GetNode(nodeId: string): GraphNode | null {
        const step = this.catalog.GetAgentStepByID(nodeId);
        return step ? toNode(step) : null;
    }

    public GetOutgoingEdges(nodeId: string): GraphEdge[] {
        return (this.catalog.GetPathsFromStep(nodeId) ?? []).map(toEdge);
    }

    public GetIncomingEdges(nodeId: string): GraphEdge[] {
        return this.paths.filter((p) => UUIDsEqual(p.DestinationStepID, nodeId)).map(toEdge);
    }

    public GetStartNodes(): GraphNode[] {
        // Sorted by name, preserving the original's tiebreak. It is an arbitrary rule, but it is a
        // STABLE arbitrary rule, and changing it would silently re-point every multi-start flow.
        return this.steps
            .filter((s) => s.StartingStep === true && s.Status === 'Active')
            .sort((a, b) => a.Name.localeCompare(b.Name))
            .map(toNode);
    }

    /** The underlying entity for a node, for callers that need more than the projection. */
    public GetStepEntity(nodeId: string): MJAIAgentStepEntity | null {
        return this.catalog.GetAgentStepByID(nodeId) ?? null;
    }
}

/**
 * Wraps `SafeExpressionEvaluator` in the engine's evaluator contract.
 *
 * A thrown error becomes a reported failure rather than an escaped exception. The engine treats
 * that as `ConditionError` — the edge is not followed, but the reason survives, which is what lets
 * a stalled graph explain itself instead of looking like a normal completion.
 */
export class SafeConditionEvaluator implements IConditionEvaluator {
    private readonly evaluator = new SafeExpressionEvaluator();

    public Evaluate(expression: string, context: Record<string, unknown>): { Success: boolean; Value?: unknown; ErrorMessage?: string } {
        try {
            const result = this.evaluator.evaluate(expression, context);
            return result.success
                ? { Success: true, Value: result.value }
                : { Success: false, ErrorMessage: String(result.error ?? 'condition evaluation failed') };
        } catch (e) {
            return { Success: false, ErrorMessage: e instanceof Error ? e.message : String(e) };
        }
    }
}
