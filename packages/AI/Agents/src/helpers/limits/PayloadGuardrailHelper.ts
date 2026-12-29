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

/**
 * Safely produces a JSON fingerprint (or truncated snippet) of an in-flight payload ONLY
 * when bounded traversal confirms the payload fits under `maxBytes`, avoiding an unbounded
 * `JSON.stringify()` allocation on oversized payloads during progress detection.
 */
export function SafeBoundedPayloadFingerprint(
    payload: unknown,
    maxBytes?: number,
    maxChars?: number
): string | undefined {
    if (payload === undefined) {
        return undefined;
    }
    const evalRes = PayloadSizeGuard.Evaluate(payload, maxBytes);
    if (evalRes.exceeded) {
        return `[payload-exceeded:${evalRes.currentBytes}]`;
    }
    const raw = JSON.stringify(payload);
    return maxChars !== undefined ? raw.slice(0, maxChars) : raw;
}

/**
 * Guards a tool-execution outcome before `SerializePayloadAtEnd`: if `outcome.payload`
 * breaches per-run or tree payload ceilings, reverts to `fallbackPayload` and marks
 * the tool outcome as an error so oversized mutations never reach persistence.
 */
export function GuardToolPayloadOutcome<P>(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    outcome: { payload: P; content: string; isError: boolean },
    fallbackPayload: P
): { payload: P; content: string; isError: boolean } {
    const guard = EvaluateContextPayloadGuardrail(ctx, params, outcome.payload);
    if (guard.Exceeded) {
        return {
            payload: fallbackPayload,
            content: guard.Reason ?? 'Maximum payload size limit exceeded',
            isError: true,
        };
    }
    return outcome;
}
