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
import { type EffectiveAgentProperties } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import { UUIDsEqual } from '@memberjunction/global';
import {
    GetProviderScopedAIEngine,
    IsEngineBoundToProvider,
    ResolveProviderScopedEffectiveAgentProperties,
} from '../../learning/CanonProviderCatalogCache';
import type { ProviderScopedEffectiveAgentProperties } from '../../learning/CanonProviderAgentCascade';
import type { AgentRunContext } from '../AgentRunContext';

function resolveSubAgentPayloadChainNodes(
    subAgentEntity: MJAIAgentEntityExtended,
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
): { readonly Nodes: MJAIAgentEntityExtended[]; readonly MissingSecondaryAncestor: boolean } {
    const activeProvider = params.provider ?? ctx?.ProviderToUse ?? ctx?.ActiveProvider;
    const isSecondary = Boolean(activeProvider && !IsEngineBoundToProvider(AIEngine.Instance, activeProvider));
    if (subAgentEntity.BaseAgentID) {
        if (isSecondary) {
            const scoped = GetProviderScopedAIEngine(activeProvider, params.contextUser);
            const fullChain = scoped.GetAgentInheritanceChain?.(subAgentEntity.BaseAgentID) ?? [];
            const ancestors = (fullChain as MJAIAgentEntityExtended[]).filter((a) => !UUIDsEqual(a.ID, subAgentEntity.ID));
            const rootAncestor = ancestors[0];
            // Astra R14-H3 / R15-H3: A derived sub-agent whose immediate parent OR any higher
            // grandparent ancestor is missing or cyclic in the secondary catalog MUST fail closed
            // (`[]`) instead of broadening payload access to ['*']!
            const hasCompleteChain =
                ancestors.length > 0 &&
                !rootAncestor?.BaseAgentID?.trim() &&
                fullChain.length === ancestors.length;
            if (hasCompleteChain) {
                return { Nodes: [...ancestors, subAgentEntity], MissingSecondaryAncestor: false };
            }
            return { Nodes: [subAgentEntity], MissingSecondaryAncestor: true };
        }
        if (typeof AIEngine.Instance?.GetAgentInheritanceChain === 'function') {
            const ancestors = AIEngine.Instance.GetAgentInheritanceChain(subAgentEntity.BaseAgentID).filter(
                (a) => !UUIDsEqual(a.ID, subAgentEntity.ID)
            );
            if (ancestors.length > 0) {
                return { Nodes: [...ancestors, subAgentEntity], MissingSecondaryAncestor: false };
            }
        }
    }
    return { Nodes: [subAgentEntity], MissingSecondaryAncestor: false };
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
    effectivePayload: ProviderScopedEffectiveAgentProperties | EffectiveAgentProperties | null,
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
    effectivePayload: ProviderScopedEffectiveAgentProperties | EffectiveAgentProperties | null,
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
    const activeProvider = params.provider ?? ctx?.ProviderToUse ?? ctx?.ActiveProvider;
    const effectivePayload = ResolveProviderScopedEffectiveAgentProperties(subAgentEntity, activeProvider, params.contextUser);

    if (subAgentEntity.BaseAgentID) {
        const { Nodes: chainNodes, MissingSecondaryAncestor } = resolveSubAgentPayloadChainNodes(subAgentEntity, ctx, params);
        if (MissingSecondaryAncestor) {
            logPayloadPathParseError(
                ctx,
                params,
                subAgentEntity,
                subAgentRequest,
                effectivePayload,
                new Error(`BaseAgentID '${subAgentEntity.BaseAgentID}' not found in secondary provider catalog; failing closed to empty payload paths.`),
            );
            return { downstreamPaths: [], upstreamPaths: [] };
        }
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
