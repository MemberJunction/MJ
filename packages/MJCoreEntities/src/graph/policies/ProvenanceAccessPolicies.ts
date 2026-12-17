/**
 * @fileoverview Provenance and record-level graph node access policies backed by core
 * {@link ResolveVisibility} (U3 / D6).
 *
 * `GraphEngine.resolveVisibleNodes` invokes {@link ResolveVisibility} directly once per batch across
 * the full audience. These thin {@link BaseGraphNodeAccessPolicy} registrations remain registered
 * in {@link GraphAccessPolicyRegistry} so callers that inspect `GetNodePolicy(entityName)` (such as
 * `MJGraphLinkEntityServer`) or invoke `FilterNodes` directly continue to work through the exact
 * same unified `ResolveVisibility` rule with zero duplicated security logic.
 *
 * @module @memberjunction/core-entities
 */

import { ResolveVisibility, type VisibilityOutcome } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseGraphNodeAccessPolicy,
    type GraphAccessPolicyContext,
    type GraphNodeAccessDecision,
    type GraphPolicyNode,
} from '../GraphAccessPolicy';
import { LoadCoreVisibilityRules } from './CoreVisibilityRules';

const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const ARTIFACTS_ENTITY = 'MJ: Artifacts';
const AI_AGENTS_ENTITY = 'MJ: AI Agents';
const AI_SKILLS_ENTITY = 'MJ: AI Skills';

function toGraphDecision(outcome: VisibilityOutcome | undefined): GraphNodeAccessDecision {
    if (outcome === 'Allowed') return 'Visible';
    if (outcome === 'Redacted') return 'Redacted';
    return 'Hidden';
}

abstract class CoreVisibilityBackedNodePolicy extends BaseGraphNodeAccessPolicy {
    /** Marker checked by `GraphEngine` so built-in rules run once in the unified batch instead of twice. */
    public readonly IsCoreVisibilityBacked = true;

    public async FilterNodes(
        nodes: readonly GraphPolicyNode[],
        ctx: GraphAccessPolicyContext,
    ): Promise<Map<string, GraphNodeAccessDecision>> {
        LoadCoreVisibilityRules();
        const decisions = new Map<string, GraphNodeAccessDecision>();
        if (nodes.length === 0) {
            return decisions;
        }
        const resolved = await ResolveVisibility(
            nodes.map((n) => n.Ref),
            ctx.Principal,
            {
                Provider: ctx.Provider,
                Caller: 'GraphAccessPolicy',
                IncludeProposed: ctx.IncludeProposed,
                SkipBaseRowCheck: true,
                SkipAuditLog: true,
            },
        );
        for (const node of nodes) {
            decisions.set(node.Key, toGraphDecision(resolved.get(node.Key)?.Outcome));
        }
        return decisions;
    }
}

/**
 * Returns `true` when `policy` is one of the built-in core policies already executed inside
 * `ResolveVisibility` (custom host/test subclasses return `false` and run normally).
 */
export function IsCoreVisibilityBackedPolicy(policy: BaseGraphNodeAccessPolicy): boolean {
    return policy instanceof CoreVisibilityBackedNodePolicy && policy.IsCoreVisibilityBacked === true;
}

/** Content item provenance policy — delegates to unified {@link ResolveVisibility}. */
@RegisterClass(BaseGraphNodeAccessPolicy, CONTENT_ITEMS_ENTITY)
export class ContentItemProvenancePolicy extends CoreVisibilityBackedNodePolicy {}

/** Content chunk provenance policy — delegates to unified {@link ResolveVisibility}. */
@RegisterClass(BaseGraphNodeAccessPolicy, CONTENT_CHUNKS_ENTITY)
export class ContentChunkProvenancePolicy extends CoreVisibilityBackedNodePolicy {}

/** Graph concept provenance & D31 policy — delegates to unified {@link ResolveVisibility}. */
@RegisterClass(BaseGraphNodeAccessPolicy, GRAPH_CONCEPTS_ENTITY)
export class GraphConceptProvenancePolicy extends CoreVisibilityBackedNodePolicy {}

/** Delegated document / artifact access policy (MJ 6970) — delegates to unified {@link ResolveVisibility}. */
@RegisterClass(BaseGraphNodeAccessPolicy, ARTIFACTS_ENTITY)
export class ArtifactAccessPolicy extends CoreVisibilityBackedNodePolicy {}

/** AI Agent access policy — delegates to unified {@link ResolveVisibility}. */
@RegisterClass(BaseGraphNodeAccessPolicy, AI_AGENTS_ENTITY)
export class AIAgentAccessPolicy extends CoreVisibilityBackedNodePolicy {}

/** AI Skill access policy — delegates to unified {@link ResolveVisibility}. */
@RegisterClass(BaseGraphNodeAccessPolicy, AI_SKILLS_ENTITY)
export class AISkillAccessPolicy extends CoreVisibilityBackedNodePolicy {}

/** Tree-shaking anchor for the provenance, delegated-artifact, and agent/skill access policies. */
export function LoadProvenanceAccessPolicies(): void {
    LoadCoreVisibilityRules();
    void ContentItemProvenancePolicy;
    void ContentChunkProvenancePolicy;
    void GraphConceptProvenancePolicy;
    void ArtifactAccessPolicy;
    void AIAgentAccessPolicy;
    void AISkillAccessPolicy;
}
