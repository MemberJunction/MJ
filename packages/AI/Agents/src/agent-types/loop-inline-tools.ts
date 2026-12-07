import { BaseAgentNextStep } from '@memberjunction/ai-core-plus';
import { LimitsConfigResolver, LogError, LogStatusEx } from '@memberjunction/core';
import { LoopAgentResponse } from './loop-agent-response-type';

/** Mutable per-run counters governing inline tool pre-emptions and bare-tool fallbacks. */
export interface LoopInlineToolState {
    ConsecutiveReadToolPreemptions: number;
    ConsecutiveBareInlineToolRetries: number;
}

/** Creates initial per-run inline tool state counters. */
export function CreateLoopInlineToolState(): LoopInlineToolState {
    return {
        ConsecutiveReadToolPreemptions: 0,
        ConsecutiveBareInlineToolRetries: 0,
    };
}

/**
 * Subset of `LoopAgentResponse` inline-tool fields forwarded into a `BaseAgentNextStep`
 * when executing bare inline tools or pre-empting a terminal step so results can be observed.
 */
export function ExtractLoopInlineFields(response: LoopAgentResponse): Pick<
    BaseAgentNextStep,
    'decisions' | 'scratchpad' | 'artifactToolCalls' | 'conversationToolCalls' | 'memoryToolCalls' | 'memoryWrites'
> {
    return {
        decisions: response.decisions,
        scratchpad: response.scratchpad,
        artifactToolCalls: response.artifactToolCalls,
        conversationToolCalls: response.conversationToolCalls,
        memoryToolCalls: response.memoryToolCalls,
        memoryWrites: response.memoryWrites,
    };
}

/**
 * True when `response` carries any inline yield/await tool or decision call whose results
 * must arrive on a subsequent Loop turn (`artifactToolCalls`, `conversationToolCalls`,
 * `memoryToolCalls`, or `decisions`).
 */
export function HasLoopInlineToolCalls(response: LoopAgentResponse): boolean {
    return (
        (response.artifactToolCalls?.length || 0) +
        (response.conversationToolCalls?.length || 0) +
        (response.memoryToolCalls?.length || 0) +
        (response.decisions?.length || 0)
    ) > 0;
}

/**
 * Handles the terminal-step-plus-inline-read-tools combination. Inline yield/await tools
 * (artifact/conversation/memory/decisions) deliver results on the NEXT turn, so a terminal
 * step in the same response would orphan them. Forces one non-terminal Retry turn up to
 * `MaxConsecutiveReadToolPreemptions` consecutive turns, then honors the terminal step.
 */
export function EvaluateLoopReadToolPreemption<P>(
    response: LoopAgentResponse,
    hasClientTools: boolean,
    state: LoopInlineToolState,
    buildRetryStep: () => BaseAgentNextStep<P>,
): BaseAgentNextStep<P> | null {
    const wantsTerminalStep = response.nextStep?.type === 'Chat' || (response.taskComplete === true && !hasClientTools);
    if (!(HasLoopInlineToolCalls(response) && wantsTerminalStep)) {
        state.ConsecutiveReadToolPreemptions = 0;
        return null;
    }
    const maxPreemptions = LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxConsecutiveReadToolPreemptions;
    if (state.ConsecutiveReadToolPreemptions >= maxPreemptions) {
        LogStatusEx({
            message: `⚠️ Loop Agent: terminal step + inline read tools recurred ${maxPreemptions} consecutive turns — honoring the terminal step instead of forcing another turn`,
        });
        return null;
    }
    state.ConsecutiveReadToolPreemptions++;
    LogStatusEx({
        message: '🔁 Loop Agent: inline tool call(s) combined with a terminal step — forcing one more turn so the results can be read',
        verboseOnly: true,
    });
    return buildRetryStep();
}

/**
 * Promotes a bare inline-tool response (omitted `nextStep` or `nextStep.type` alongside inline tool calls)
 * to `nextStep = { type: 'Retry' }`, bounded by `MaxConsecutiveReadToolPreemptions` consecutive turns.
 * Logs every fallback and returns a non-null validation error message once the cap is exhausted.
 */
export function TryPromoteBareLoopInlineToolsToRetry(
    response: LoopAgentResponse,
    reason: string,
    state: LoopInlineToolState,
): string | null {
    const maxRetries = LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxConsecutiveReadToolPreemptions;
    if (state.ConsecutiveBareInlineToolRetries >= maxRetries) {
        const message =
            `Loop Agent: inline tool call(s) returned with ${reason} for ${maxRetries} consecutive turns — ` +
            `stopping fallback retries; the tool calls on this turn were NOT executed. ` +
            `Supply an explicit nextStep (for example nextStep: { type: 'Retry' }) or complete with taskComplete=true`;
        LogError(message);
        return message;
    }
    state.ConsecutiveBareInlineToolRetries++;
    LogStatusEx({
        message: `🔁 Loop Agent: inline tool call(s) returned with ${reason} — defaulting nextStep.type to 'Retry' (${state.ConsecutiveBareInlineToolRetries}/${maxRetries}) so results can be observed`,
    });
    if (!response.nextStep) {
        response.nextStep = { type: 'Retry' };
    } else {
        response.nextStep.type = 'Retry';
    }
    return null;
}
