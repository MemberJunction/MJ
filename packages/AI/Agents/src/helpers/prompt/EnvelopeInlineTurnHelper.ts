/**
 * @fileoverview Helper that preserves user/assistant turn alternation when envelope-mode agents
 * dispatch inline tools or pipelines so multi-turn prompt histories stay well-formed across vendors.
 *
 * @module @memberjunction/ai-agents
 */

import type { BaseAgentNextStep, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import type { AgentRunContext } from '../AgentRunContext';

/**
 * Records an assistant JSON turn in conversation history before envelope-mode inline tool
 * or pipeline results are injected. Without this, Turn 2 receives consecutive `user` turns
 * (the request followed by `"Artifact tool result:"` with zero assistant turns), which causes
 * non-native models and Gemini role-alternation spacing to repeat the Turn 1 call on Turn 2+.
 */
export function AppendEnvelopeInlineCallTurn(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    nextStep: BaseAgentNextStep,
): void {
    if (nextStep.nativeTurn?.sendResultsNatively || !Array.isArray(params.conversationMessages)) {
        return;
    }
    const invocation: Record<string, unknown> = {};
    if (nextStep.artifactToolCalls?.length) {
        invocation.artifactToolCalls = nextStep.artifactToolCalls;
    }
    if (nextStep.conversationToolCalls?.length && ctx.ConversationToolManager.IsAvailable) {
        invocation.conversationToolCalls = nextStep.conversationToolCalls;
    }
    if (nextStep.memoryToolCalls?.length && ctx.MemoryToolManager?.IsAvailable) {
        invocation.memoryToolCalls = nextStep.memoryToolCalls;
    }
    if (nextStep.pipeline?.steps?.length) {
        invocation.nextStep = { type: 'Pipeline', pipeline: nextStep.pipeline };
    }
    if (Object.keys(invocation).length === 0) {
        return;
    }
    params.conversationMessages.push({
        role: 'assistant',
        content: JSON.stringify(invocation),
    });
}
