/**
 * @fileoverview Multi-level inheritance-aware sub-agent payload path resolution & validation helper.
 *
 * Extracted from {@link AgentSubAgentExecutionHelper} to keep it within the 1000-line file limit
 * while ensuring derived L2/L3 sub-agent templates validate and resolve `PayloadDownstreamPaths`
 * and `PayloadUpstreamPaths` identically to root sub-agents (preserving the PG9 malformed-JSON
 * fail-open contract across the full `BaseAgentID` inheritance chain).
 *
 * @module @memberjunction/ai-agents
 */

import {
    ParseAgentConfiguration,
    type AgentSubAgentRequest,
    type ExecuteAgentParams,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { UUIDsEqual } from '@memberjunction/global';
import { SafeResolveEffectiveAgentProperties } from '../AgentHelperResolver';
import type { AgentRunContext } from '../AgentRunContext';

function resolveSubAgentPayloadChainNodes(subAgentEntity: MJAIAgentEntityExtended): MJAIAgentEntityExtended[] {
    if (subAgentEntity.BaseAgentID && typeof AIEngine.Instance?.GetAgentInheritanceChain === 'function') {
        const ancestors = AIEngine.Instance.GetAgentInheritanceChain(subAgentEntity.BaseAgentID).filter(
            (a) => !UUIDsEqual(a.ID, subAgentEntity.ID)
        );
        if (ancestors.length > 0) {
            return [...ancestors, subAgentEntity];
        }
    }
    return [subAgentEntity];
}

function validateLegacyPayloadPathsChain(
    nodes: readonly MJAIAgentEntityExtended[],
    direction: 'downstream' | 'upstream'
): void {
    for (const node of nodes) {
        const cfg = ParseAgentConfiguration(node.Configuration);
        const canonicalValue =
            direction === 'downstream' ? cfg?.payload?.downstreamPaths : cfg?.payload?.upstreamPaths;
        const legacyRaw = direction === 'downstream' ? node.PayloadDownstreamPaths : node.PayloadUpstreamPaths;
        if (canonicalValue === undefined && legacyRaw) {
            JSON.parse(legacyRaw);
        }
    }
}

/**
 * Resolves effective downstream and upstream payload paths for `subAgentEntity` across its full
 * `BaseAgentID` inheritance chain, validating legacy JSON columns identically for root and derived
 * template sub-agents and failing open to `['*']` on malformed JSON.
 */
export function ComputeSubAgentUpstreamDownstreamPaths<SC = unknown>(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    subAgentEntity: MJAIAgentEntityExtended,
    subAgentRequest: AgentSubAgentRequest<SC>
): { downstreamPaths: string[]; upstreamPaths: string[] } {
    let downstreamPaths: string[] = ['*'];
    let upstreamPaths: string[] = ['*'];

    const effectivePayload = SafeResolveEffectiveAgentProperties(subAgentEntity);
    const chainNodes = resolveSubAgentPayloadChainNodes(subAgentEntity);
    try {
        validateLegacyPayloadPathsChain(chainNodes, 'downstream');
        if (effectivePayload?.PayloadDownstreamPaths) {
            downstreamPaths = effectivePayload.PayloadDownstreamPaths;
        } else if (subAgentEntity.PayloadDownstreamPaths) {
            downstreamPaths = JSON.parse(subAgentEntity.PayloadDownstreamPaths);
        }
        validateLegacyPayloadPathsChain(chainNodes, 'upstream');
        if (effectivePayload?.PayloadUpstreamPaths) {
            upstreamPaths = effectivePayload.PayloadUpstreamPaths;
        } else if (subAgentEntity.PayloadUpstreamPaths) {
            upstreamPaths = JSON.parse(subAgentEntity.PayloadUpstreamPaths);
        }
    } catch (parseError) {
        const errMsg = parseError instanceof Error ? parseError.message : String(parseError);
        ctx.Hooks.LogError(`Failed to parse payload paths for sub-agent ${subAgentRequest.name}: ${errMsg}`, {
            category: 'SubAgentExecution',
            metadata: {
                agentName: params.agent.Name,
                subAgentName: subAgentRequest.name,
                subAgentId: subAgentEntity.ID,
                downstreamPaths: subAgentEntity.PayloadDownstreamPaths,
                upstreamPaths: subAgentEntity.PayloadUpstreamPaths,
            },
        });
    }

    return { downstreamPaths, upstreamPaths };
}
