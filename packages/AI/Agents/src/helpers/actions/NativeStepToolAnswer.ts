/**
 * @fileoverview Shared helper answering a native step-transition tool call (`run_foreach`,
 * `run_while`, `run_pipeline`, `activate_skill`, `submit_task_graph`, `handoff_conversation`,
 * `submit_plan`, `run_client_tools`, `expand_message`) with a matching `tool_result` block
 * directly after the `assistant` turn that emitted it.
 *
 * Keeps provider conversation history valid (`assistant(toolCalls) -> tool(tool_result) -> ...`)
 * so `ReconcileUnansweredToolCalls` never inserts a false "Not executed" error block for a
 * Loop control call that actually ran.
 *
 * @module @memberjunction/ai-agents
 */
import type {
    ActionableCommand,
    AgentChatMessage,
    AgentChatMessageMetadata,
    AutomaticCommand,
    BaseAgentNextStep,
    ExecuteAgentParams,
} from '@memberjunction/ai-core-plus';
import type { PipelineExecutionResult } from '../../pipeline';
import { BuildToolResultTurn } from '../../native-tools/tool-result-turns';
import type { AgentRunContext } from '../AgentRunContext';
import { AgentMessagingHelper } from '../messaging/AgentMessagingHelper';

/**
 * Inserts (or merges into the adjacent `role: 'tool'` turn) a `tool_result` block for
 * `step.stepToolCall` when the turn expects native tool results. Returns true when a
 * native result was delivered, false when the step had no `stepToolCall`, native results
 * were off, no matching assistant call turn was present, or the call id was already answered.
 */
export function AnswerNativeStepToolCall(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    step: BaseAgentNextStep,
    content: string,
    isError: boolean,
    metadata?: AgentChatMessageMetadata
): boolean {
    const stepCall = step.stepToolCall;
    if (!stepCall || !step.nativeTurn?.sendResultsNatively) {
        return false;
    }
    const messages = params.conversationMessages;
    const at = ctx.ActionsHelper.LastToolCallTurnIndex(messages);
    if (at < 0) {
        return false;
    }
    const answered = ctx.ActionsHelper.ToolCallIdsAnsweredAfter(messages, at);
    if (answered.has(stepCall.toolCallId)) {
        return false;
    }
    const pendingPayloadResults =
        step.payloadToolCallId && !answered.has(step.payloadToolCallId)
            ? ctx.Hooks.PayloadToolResult(step)
            : [];
    ctx.Hooks.InsertToolResultsAfterCallTurn(
        messages,
        at,
        BuildToolResultTurn(
            [
                ...pendingPayloadResults,
                {
                    toolCallId: stepCall.toolCallId,
                    toolName: stepCall.toolName,
                    content,
                    isError,
                },
            ],
            metadata ?? { turnAdded: ctx.PromptTurnCount, messageType: 'action-result' }
        ) as AgentChatMessage
    );
    return true;
}

/**
 * Merges and clears any UI commands queued via `emit_ui_commands` on `ctx` with commands on `step`.
 */
export function DrainQueuedCommands(
    ctx: AgentRunContext,
    step: BaseAgentNextStep
): {
    ActionableCommands?: ActionableCommand[];
    AutomaticCommands?: AutomaticCommand[];
} {
    const queuedAct = Array.isArray(ctx.QueuedActionableCommands) ? ctx.QueuedActionableCommands : [];
    const queuedAuto = Array.isArray(ctx.QueuedAutomaticCommands) ? ctx.QueuedAutomaticCommands : [];
    const mergedActionable = [...queuedAct, ...(step.actionableCommands ?? [])];
    const mergedAutomatic = [...queuedAuto, ...(step.automaticCommands ?? [])];
    if (Array.isArray(ctx.QueuedActionableCommands)) {
        ctx.QueuedActionableCommands = [];
    }
    if (Array.isArray(ctx.QueuedAutomaticCommands)) {
        ctx.QueuedAutomaticCommands = [];
    }
    return {
        ...(mergedActionable.length > 0 ? { ActionableCommands: mergedActionable } : {}),
        ...(mergedAutomatic.length > 0 ? { AutomaticCommands: mergedAutomatic } : {}),
    };
}

/**
 * Answers a native `run_pipeline` tool call when present; otherwise falls back to injecting the
 * pipeline result as a conversation message.
 */
export function DeliverPipelineResult(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    step: BaseAgentNextStep,
    pipelineResult: PipelineExecutionResult
): void {
    const answered = AnswerNativeStepToolCall(
        ctx,
        params,
        step,
        AgentMessagingHelper.FormatPipelineResultContent(pipelineResult),
        !pipelineResult.success,
        AgentMessagingHelper.BuildPipelineResultMetadata(ctx.PromptTurnCount)
    );
    if (!answered) {
        const alreadyAnsweredNatively =
            Boolean(step.stepToolCall && step.nativeTurn?.sendResultsNatively) &&
            ((): boolean => {
                const at = ctx.ActionsHelper.LastToolCallTurnIndex(params.conversationMessages);
                return (
                    at >= 0 &&
                    ctx.ActionsHelper.ToolCallIdsAnsweredAfter(params.conversationMessages, at).has(
                        step.stepToolCall!.toolCallId
                    )
                );
            })();
        if (!alreadyAnsweredNatively) {
            ctx.Hooks.InjectPipelineResultMessage(params, pipelineResult);
        }
    }
}

/**
 * Answers a native `run_client_tools` skip/error call, falling back to a plain user message when
 * requested (used when `sessionID` is missing on non-native turns).
 */
export function AnswerOrPushClientToolError(
    ctx: AgentRunContext,
    params: ExecuteAgentParams,
    step: BaseAgentNextStep,
    message: string,
    pushUserFallback: boolean = false
): void {
    const answered = AnswerNativeStepToolCall(ctx, params, step, message, true);
    if (!answered && pushUserFallback) {
        params.conversationMessages.push({ role: 'user', content: message });
    }
}
