/**
 * @fileoverview Shared helpers for enforcing `PayloadSizeGuard` ceilings at
 * agent execution and persistence boundaries while keeping helper modules concise.
 *
 * @module @memberjunction/ai-agents
 */

import type { BaseAgentNextStep, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import type { AgentGuardrailCheckResult } from '../../AgentTreeBudgetTracker';
import { PayloadSizeGuard } from '../../payload-size-guard';
import type { AgentRunContext } from '../AgentRunContext';

/**
 * Evaluates per-run and tree payload ceilings against `payload` using the run context's
 * shared budget tracker (falling back to direct `PayloadSizeGuard.Evaluate` when a lightweight
 * test context omits `BudgetTracker` or `EnsureTreeBudget`) and updates `ctx.TreeBudget`.
 */
export function EvaluateContextPayloadGuardrail(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    payload: unknown
): AgentGuardrailCheckResult {
    const tracker = ctx.BudgetTracker;
    if (!tracker) {
        const evalRes = PayloadSizeGuard.Evaluate(payload, params.maxPayloadBytes);
        return evalRes.exceeded
            ? {
                Exceeded: true,
                Type: 'payload',
                Limit: evalRes.limitBytes,
                Current: evalRes.currentBytes,
                Reason: evalRes.reason,
            }
            : { Exceeded: false };
    }
    const budget = typeof ctx.Hooks?.EnsureTreeBudget === 'function'
        ? ctx.Hooks.EnsureTreeBudget(params)
        : tracker.EnsureTreeBudget(params, ctx.TreeBudget, ctx.ExecuteParams);
    ctx.TreeBudget = budget;
    return tracker.EvaluatePayloadGuardrail(
        params,
        budget,
        payload,
        undefined,
        Date.now(),
        {
            SourceScope: 'AgentTree',
            AgentName: params.agent?.Name,
            RunID: ctx.AgentRun?.ID,
        }
    );
}

/**
 * Constructs a terminal failed step for a payload guardrail breach, explicitly omitting
 * the rejected oversized payload so it never reaches persistence or downstream serialization.
 */
export function BuildPayloadGuardrailFailureStep<P>(
    baseStep: Partial<BaseAgentNextStep<P>>,
    reason?: string
): BaseAgentNextStep<P> {
    const msg = reason ?? 'Maximum payload size limit exceeded';
    return {
        ...baseStep,
        step: 'Failed',
        terminate: true,
        newPayload: undefined,
        message: msg,
        errorMessage: msg,
    } as BaseAgentNextStep<P>;
}
