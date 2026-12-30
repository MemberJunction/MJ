/**
 * @fileoverview Centralized runtime enforcement helper for server-persisted
 * `AgentCapabilityEnvelope` on `MJ: AI Agent Runs`.
 *
 * Guarantees:
 * - Monotonic intersection across parent runs, continued prior runs (`lastRunId`),
 *   checkpoint restores, and incoming caller envelopes.
 * - Envelope-wins merging of `BoundActionParams` (caller params can never override
 *   server-enforced envelope parameter bindings).
 * - Consistent propagation to `ctx.ActiveCapabilityEnvelope`, `params.CapabilityEnvelope`,
 *   `params.boundActionParams`, and `agentRun.CapabilityEnvelopeJSON`.
 * - Action and sub-agent refusal helpers that never attach the parent run as a child run.
 *
 * @module @memberjunction/ai-agents
 */
import {
    type AgentCapabilityEnvelope,
    CAPABILITY_ENVELOPE_DENIED,
    type ExecuteAgentParams,
    type ExecuteAgentResult,
    IntersectCapabilityEnvelopes,
    IsActionAllowedByCapabilityEnvelope,
    IsSubAgentAllowedByCapabilityEnvelope,
    MergeEnvelopeBoundActionParams,
    ParseCapabilityEnvelopeJSON,
    type MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { ActionResult, MJActionEntityExtended } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import type { AgentRunContext } from './AgentRunContext';

export interface CapabilityEnvelopeCarrier {
    CapabilityEnvelopeJSON?: string | null;
    BoundActionParams?: string | null;
    SetServerBoundActionParams?: (json: string | null) => void;
}

/**
 * Resolves, monotonically intersects, and applies the effective `AgentCapabilityEnvelope`
 * from optional parent run, continued prior run, checkpointed run, and incoming params.
 * Fails closed on any corrupt persisted `CapabilityEnvelopeJSON`.
 */
export function ResolveAndApplyCapabilityEnvelope(options: {
    ctx: AgentRunContext;
    params: ExecuteAgentParams;
    targetRun: CapabilityEnvelopeCarrier;
    parentRunRaw?: string | null;
    priorRunRaw?: string | null;
    storedRunRaw?: string | null;
    contextLabel: 'run initialization' | 'checkpoint resume';
}): AgentCapabilityEnvelope | null {
    const { ctx, params, targetRun, parentRunRaw, priorRunRaw, storedRunRaw, contextLabel } = options;
    let effective: AgentCapabilityEnvelope | null = params.CapabilityEnvelope ?? null;

    const parseAndIntersect = (raw: string | null | undefined, sourceLabel: string): void => {
        if (!raw) {
            return;
        }
        const parsed = ParseCapabilityEnvelopeJSON(raw);
        if (!parsed.Ok) {
            throw new Error(
                `Refusing ${contextLabel} fail-closed: invalid ${sourceLabel} CapabilityEnvelopeJSON: ${parsed.Error}`
            );
        }
        if (parsed.Envelope) {
            effective = effective
                ? IntersectCapabilityEnvelopes(parsed.Envelope, effective)
                : parsed.Envelope;
        }
    };

    parseAndIntersect(parentRunRaw, 'parent');
    parseAndIntersect(priorRunRaw, 'prior');
    parseAndIntersect(storedRunRaw, 'stored');

    if (effective) {
        ctx.ActiveCapabilityEnvelope = effective;
        const resolved = ctx.ActiveCapabilityEnvelope ?? effective;
        params.CapabilityEnvelope = resolved;
        if (resolved.BoundActionParams) {
            params.boundActionParams = MergeEnvelopeBoundActionParams(
                params.boundActionParams,
                resolved.BoundActionParams
            );
            if (params.boundActionParams) {
                const serializedBound = JSON.stringify(params.boundActionParams, (_k, v) =>
                    v === undefined ? null : v
                );
                if (typeof targetRun.SetServerBoundActionParams === 'function') {
                    targetRun.SetServerBoundActionParams(serializedBound);
                } else {
                    targetRun.BoundActionParams = serializedBound;
                }
            }
        }
        targetRun.CapabilityEnvelopeJSON = JSON.stringify(resolved);
        return resolved;
    }

    return ctx.ActiveCapabilityEnvelope ?? null;
}

/** Seeds run-level taint if the active CapabilityEnvelope marks the run as tainted. */
export function ApplyCapabilityEnvelopeTaint(
    ctx: AgentRunContext,
    params: ExecuteAgentParams
): AgentCapabilityEnvelope | null {
    const capEnv = ctx.ActiveCapabilityEnvelope ?? params.CapabilityEnvelope ?? null;
    if (capEnv?.IsRunTainted) {
        ctx.TaintedSources.push({
            stepNumber: 0,
            sourceName: 'capability-envelope',
            trustLevel: 'Untrusted',
        });
    }
    return capEnv;
}

/** Returns true if the active run is executing under `IsolationMode === 'CleanContext'`. */
export function IsCleanContextEnvelope(ctx: AgentRunContext, params: ExecuteAgentParams): boolean {
    const env = ctx.ActiveCapabilityEnvelope ?? params.CapabilityEnvelope ?? null;
    return env?.IsolationMode === 'CleanContext';
}

/** Enforces the active `CapabilityEnvelope` before executing a single action. */
export function CheckActionCapabilityEnvelope(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    actionEntity: MJActionEntityExtended,
    contextUser?: UserInfo
): ActionResult | null {
    const activeCapEnv = ctx.ActiveCapabilityEnvelope ?? params.CapabilityEnvelope ?? null;
    if (activeCapEnv && !IsActionAllowedByCapabilityEnvelope(activeCapEnv, actionEntity.ID, actionEntity.Name)) {
        return {
            Success: false,
            ResultCode: CAPABILITY_ENVELOPE_DENIED,
            Message: `Action '${actionEntity.Name}' is not permitted by this run's CapabilityEnvelope.`,
            Params: [],
            RunParams: {
                Action: actionEntity,
                ContextUser: contextUser ?? params.contextUser,
                Params: [],
                Filters: [],
            },
        };
    }
    return null;
}

/**
 * Enforces the active `CapabilityEnvelope` before spawning a sub-agent.
 * Never attaches the parent run as the refused child `agentRun`.
 */
export function CheckSubAgentCapabilityEnvelope<SR>(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    subAgent: MJAIAgentEntityExtended,
    payload: unknown
): ExecuteAgentResult<SR> | null {
    const activeCapEnv = ctx.ActiveCapabilityEnvelope ?? params.CapabilityEnvelope ?? null;
    if (activeCapEnv && !IsSubAgentAllowedByCapabilityEnvelope(activeCapEnv, subAgent.ID)) {
        return {
            success: false,
            agentRun: undefined as unknown as ExecuteAgentResult<SR>['agentRun'],
            payload: payload as SR,
            errorMessage: `${CAPABILITY_ENVELOPE_DENIED}: Sub-agent '${subAgent.Name}' is not permitted by this run's CapabilityEnvelope.`,
        };
    }
    return null;
}
