/**
 * @fileoverview Multi-level inheritance-aware sub-agent payload path resolution & validation helper.
 *
 * Extracted from {@link AgentSubAgentExecutionHelper} to keep it within the 1000-line file limit
 * while ensuring:
 * - Root sub-agents (`BaseAgentID == null`) preserve the IT56/PG9 malformed-JSON fail-open
 *   contract (`['*']`).
 * - Derived L2/L3 sub-agent templates (`BaseAgentID != null`) NEVER fail open to `['*']` when a
 *   node in the inheritance chain has malformed legacy JSON — malformed directions fail closed to
 *   `[]` (strictly within any inherited ancestor restriction) while valid directions preserve their
 *   effective inherited paths.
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

function parseLegacyPathArray(raw: string): string[] {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === 'string')) {
        throw new Error('Payload paths JSON must be an array of strings');
    }
    return parsed;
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
        if (canonicalValue === undefined && legacyRaw && legacyRaw.trim().length > 0) {
            parseLegacyPathArray(legacyRaw);
        }
    }
}

function logPayloadPathParseError<SC>(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    subAgentEntity: MJAIAgentEntityExtended,
    subAgentRequest: AgentSubAgentRequest<SC>,
    effectivePayload: ReturnType<typeof SafeResolveEffectiveAgentProperties>,
    parseError: unknown
): void {
    const errMsg = parseError instanceof Error ? parseError.message : String(parseError);
    ctx.Hooks.LogError(`Failed to parse payload paths for sub-agent ${subAgentRequest.name}: ${errMsg}`, {
        category: 'SubAgentExecution',
        metadata: {
            agentName: params.agent.Name,
            subAgentName: subAgentRequest.name,
            subAgentId: subAgentEntity.ID,
            downstreamPaths: effectivePayload?.PayloadDownstreamPaths ?? subAgentEntity.PayloadDownstreamPaths,
            upstreamPaths: effectivePayload?.PayloadUpstreamPaths ?? subAgentEntity.PayloadUpstreamPaths,
        },
    });
}

function resolveDerivedDirectionPaths<SC>(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    subAgentEntity: MJAIAgentEntityExtended,
    subAgentRequest: AgentSubAgentRequest<SC>,
    chainNodes: readonly MJAIAgentEntityExtended[],
    effectivePayload: ReturnType<typeof SafeResolveEffectiveAgentProperties>,
    direction: 'downstream' | 'upstream'
): string[] {
    const effectivePaths =
        direction === 'downstream'
            ? effectivePayload?.PayloadDownstreamPaths
            : effectivePayload?.PayloadUpstreamPaths;
    const legacyRaw =
        direction === 'downstream' ? subAgentEntity.PayloadDownstreamPaths : subAgentEntity.PayloadUpstreamPaths;
    try {
        validateLegacyPayloadPathsChain(chainNodes, direction);
        if (effectivePaths) {
            return effectivePaths;
        }
        if (legacyRaw && legacyRaw.trim().length > 0) {
            return parseLegacyPathArray(legacyRaw);
        }
        return ['*'];
    } catch (parseError) {
        logPayloadPathParseError(ctx, params, subAgentEntity, subAgentRequest, effectivePayload, parseError);
        // Derived agents MUST fail closed on malformed path JSON so a child can never widen
        // past inherited ancestor restrictions to ['*'].
        return [];
    }
}

/**
 * Resolves effective downstream and upstream payload paths for `subAgentEntity` across its full
 * `BaseAgentID` inheritance chain. Root sub-agents preserve IT56/PG9 fail-open behavior on
 * malformed JSON; derived L2/L3 sub-agents fail closed per direction so malformed JSON can never
 * bypass inherited ancestor payload path restrictions.
 */
export function ComputeSubAgentUpstreamDownstreamPaths<SC = unknown>(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    subAgentEntity: MJAIAgentEntityExtended,
    subAgentRequest: AgentSubAgentRequest<SC>
): { downstreamPaths: string[]; upstreamPaths: string[] } {
    const effectivePayload = SafeResolveEffectiveAgentProperties(subAgentEntity);

    if (subAgentEntity.BaseAgentID) {
        const chainNodes = resolveSubAgentPayloadChainNodes(subAgentEntity);
        const downstreamPaths = resolveDerivedDirectionPaths(
            ctx,
            params,
            subAgentEntity,
            subAgentRequest,
            chainNodes,
            effectivePayload,
            'downstream'
        );
        const upstreamPaths = resolveDerivedDirectionPaths(
            ctx,
            params,
            subAgentEntity,
            subAgentRequest,
            chainNodes,
            effectivePayload,
            'upstream'
        );
        return { downstreamPaths, upstreamPaths };
    }

    // Root sub-agent path (no inherited ancestor ceiling): preserves IT56/PG9 contract.
    let downstreamPaths: string[] = ['*'];
    let upstreamPaths: string[] = ['*'];
    try {
        validateLegacyPayloadPathsChain([subAgentEntity], 'downstream');
        if (effectivePayload?.PayloadDownstreamPaths) {
            downstreamPaths = effectivePayload.PayloadDownstreamPaths;
        } else if (subAgentEntity.PayloadDownstreamPaths) {
            downstreamPaths = JSON.parse(subAgentEntity.PayloadDownstreamPaths);
        }
        validateLegacyPayloadPathsChain([subAgentEntity], 'upstream');
        if (effectivePayload?.PayloadUpstreamPaths) {
            upstreamPaths = effectivePayload.PayloadUpstreamPaths;
        } else if (subAgentEntity.PayloadUpstreamPaths) {
            upstreamPaths = JSON.parse(subAgentEntity.PayloadUpstreamPaths);
        }
    } catch (parseError) {
        logPayloadPathParseError(ctx, params, subAgentEntity, subAgentRequest, effectivePayload, parseError);
    }

    return { downstreamPaths, upstreamPaths };
}
