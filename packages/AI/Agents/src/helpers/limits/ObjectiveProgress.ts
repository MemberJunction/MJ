import type { AgentRunContext } from '../AgentRunContext';
import type { ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { IsValidUUID, NormalizeUUID } from '@memberjunction/global';
import { GetCurrentObjectiveProgressPolicy, type ObjectiveProgressPolicy } from '@memberjunction/actions';
import { ResolveAgentRunLimits, type ResolveAgentRunLimitsInput } from '@memberjunction/ai-core-plus';
import type { MJLimitsConfig, MJLimitsResolutionResult } from '@memberjunction/core';

type ApprovedWorkCount = (payload: Readonly<Record<string, unknown>>) => number;
interface RegisteredAgent extends ObjectiveProgressPolicy { ApprovedWhileCount?: ApprovedWorkCount }
const agents = new Map<string, RegisteredAgent>();

/** A caller cannot opt into scope-based loops by serializing a limits object. */
const scopes = new WeakMap<MJLimitsConfig, {
    ForEachCeiling?: number;
    WhileCeiling?: number;
    ApprovedWhileCount?: ApprovedWorkCount;
}>();

/** Dispatcher-only lookup on a fresh, trusted limits resolution. */
export function GetObjectiveLoopScope(limits: MJLimitsConfig) {
    return scopes.get(limits);
}


/**
 * Trusted host bootstrap only. Workers must register the same agent IDs independently.
 * Neither a workflow definition nor execution inputs can enable this behavior.
 */
export function RegisterObjectiveProgressAgent(agentId: string, policy: ObjectiveProgressPolicy, approvedWhileCount?: ApprovedWorkCount): void {
    if (!IsValidUUID(agentId)) throw new Error('A valid agent ID is required.');
    if (!Number.isSafeInteger(policy.InactivityTimeoutMs) || policy.InactivityTimeoutMs <= 0) {
        throw new Error('An objective progress window must be a positive integer in milliseconds.');
    }
    agents.set(NormalizeUUID(agentId), Object.freeze({ InactivityTimeoutMs: policy.InactivityTimeoutMs, ApprovedWhileCount: approvedWhileCount }));
}

export function ObjectiveProgressForAgent(agentId?: string): ObjectiveProgressPolicy | undefined {
    if (!agentId || !agents.size) return undefined;
    const registered = agents.get(NormalizeUUID(agentId));
    return registered ? GetCurrentObjectiveProgressPolicy() ?? registered : undefined;
}

/**
 * Override only the code fallback layer, before resolving configured policies.
 * Explicit time limits remain ceilings even when a higher tier requests longer.
 */
export function ResolveProgressAwareLimits(agentId: string | undefined, input: ResolveAgentRunLimitsInput): MJLimitsResolutionResult {
    const policy = ObjectiveProgressForAgent(agentId);
    if (!policy || !input.Agent) return ResolveAgentRunLimits(input);
    const resolved = ResolveAgentRunLimits({
        ...input,
        CodeFallback: {
            Budgets: { PerRun: { MaxWallClockMs: null } },
            Liveness: { InactivityTimeoutMs: policy.InactivityTimeoutMs },
        },
    });
    for (const key of ['Budgets.PerRun.MaxWallClockMs', 'Liveness.OuterMaxWallClockMs', 'Liveness.InactivityTimeoutMs'] as const) {
        const provenance = resolved.Provenance[key];
        for (const tier of ['MjConfig', 'AgentOrWorkflowMetadata', 'UserAgentPolicy', 'RunOverride'] as const) {
            const value = provenance.TierValues[tier];
            if (typeof value !== 'number' || (provenance.IsOverridden && typeof provenance.Value === 'number' && provenance.Value <= value)) continue;
            provenance.Value = value;
            provenance.IsOverridden = true;
            provenance.SourceTier = tier;
            provenance.WasClampedByPolicyCeiling = true;
            if (key === 'Budgets.PerRun.MaxWallClockMs') resolved.Limits.Budgets.PerRun.MaxWallClockMs = value;
            else if (key === 'Liveness.OuterMaxWallClockMs') resolved.Limits.Liveness.OuterMaxWallClockMs = value;
            else resolved.Limits.Liveness.InactivityTimeoutMs = value;
        }
    }
    const explicit = (key: 'ForEachMaxIterations' | 'WhileLoopMaxIterations') => {
        const values = resolved.Provenance[key].TierValues;
        const requested = [values.MjConfig, values.AgentOrWorkflowMetadata, values.UserAgentPolicy, values.RunOverride]
            .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
        return requested.length ? Math.min(...requested) : undefined;
    };
    scopes.set(resolved.Limits, Object.freeze({
        ForEachCeiling: explicit('ForEachMaxIterations'),
        WhileCeiling: explicit('WhileLoopMaxIterations'),
        ApprovedWhileCount: agentId ? agents.get(NormalizeUUID(agentId))?.ApprovedWhileCount : undefined,
    }));
    return resolved;
}

/** A zero watchdog ceiling means no absolute timer. The separate receipt window remains active. */
export function ObjectiveProgressDeadline(resolved: MJLimitsResolutionResult, ...caps: Array<number | undefined>): number {
    const outer = resolved.Provenance['Liveness.OuterMaxWallClockMs'];
    const candidates = [...caps, outer.IsOverridden ? resolved.Limits.Liveness.OuterMaxWallClockMs : undefined]
        .filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms > 0);
    return candidates.length ? Math.min(...candidates) : 0;
}

// Clamp MaxTimePerRun across the full BaseAgentID ancestor chain so derived instances
// cannot loosen an ancestor's finite MaxTimePerRun ceiling via null or larger values.
export function AgentTimeCeilingSeconds(ctx: AgentRunContext, agent: ExecuteAgentParams['agent']): number | undefined {
    if (!agent) return undefined;
    const candidates: number[] = [];
    if (typeof agent.MaxTimePerRun === 'number' && agent.MaxTimePerRun > 0) {
        candidates.push(agent.MaxTimePerRun);
    }
    try {
        if (agent.BaseAgentID && typeof AIEngine.Instance?.GetAgentByID === 'function') {
            let curId: string | null | undefined = agent.BaseAgentID;
            const seen = new Set<string>([agent.ID.toLowerCase()]);
            while (curId) {
                const key = curId.toLowerCase();
                if (seen.has(key)) break;
                seen.add(key);
                const anc = AIEngine.Instance.GetAgentByID(curId);
                if (!anc) break;
                if (typeof anc.MaxTimePerRun === 'number' && anc.MaxTimePerRun > 0) {
                    candidates.push(anc.MaxTimePerRun);
                }
                curId = anc.BaseAgentID;
            }
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isUnconfigured = !AIEngine.Instance?.Loaded || /not configured|Config\(\)/i.test(msg);
        if (!isUnconfigured) {
            ctx.Hooks.LogError(
                `ExecuteRun: failed walking BaseAgentID ancestor MaxTimePerRun for '${agent.Name ?? agent.ID}': ${msg}`,
                { agent, category: 'AgentLimits' }
            );
        }
    }
    return candidates.length > 0 ? Math.min(...candidates) : undefined;
}
