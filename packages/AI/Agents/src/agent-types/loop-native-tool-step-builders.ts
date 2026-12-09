/**
 * @fileoverview Step-builder helpers for {@link RouteLoopNativeToolCalls}.
 *
 * Extracted from `loop-native-tool-router.ts` to keep native tool step construction
 * (`ask_user`, `complete_task`, `subAgent`, `actions`, `agentTools`, and payload-only
 * retries) cohesive and well within the file line budget.
 *
 * @module @memberjunction/ai-agents
 */

import {
    type AgentPayloadChangeRequest,
    type AgentToolCallRequest,
    type ArtifactDirective,
    type ArtifactJsonValue,
    type BaseAgentNextStep,
} from '@memberjunction/ai-core-plus';
import { LogStatusEx } from '@memberjunction/core';
import { CoerceActionArguments } from '../native-tools/action-tool-builder';
import { type NativeToolBinding } from '../native-tools/control-tools';
import { DecodeJSONArgument } from '../native-tools/json-argument';
import { ParseCommandArrayArgument } from '../native-tools/loop-control-tools';
import { ValidateAndSanitizeAskUserResponseForm } from '../helpers/AgentApprovalFormBridgeHelper';
import type { LoopNativeToolHost, ResolvedNativeCall } from './loop-native-tool-router';

function isWritesOnly(step: BaseAgentNextStep): boolean {
    return (
        step.step === 'Retry' &&
        !step.actions?.length &&
        !step.subAgent &&
        !step.subAgents?.length &&
        !step.pipeline &&
        step.messageIndex === undefined &&
        !step.stepToolCall
    );
}

function withDeclined(
    step: BaseAgentNextStep,
    declined: NonNullable<BaseAgentNextStep['declinedToolCalls']>[number]
): BaseAgentNextStep {
    return { ...step, declinedToolCalls: [...(step.declinedToolCalls ?? []), declined] };
}

export function BuildWithAskUserStep(
    ask: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'askUser' }>>,
    work: BaseAgentNextStep | undefined,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const chat = BuildAskUserStep(ask, host);
    if (!work || chat.step !== 'Chat') {
        return chat;
    }
    if (isWritesOnly(work)) {
        return { ...chat, agentToolCalls: work.agentToolCalls };
    }
    const reason =
        'ask_user was called with other tools on the same turn. They ran first; read their results, then ask on a turn of its own if you still need to.';
    return withDeclined(work, { toolCallId: ask.Call.id, toolName: ask.Call.name, reason });
}

export function BuildWithCompleteTaskStep(
    complete: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'complete' }>>,
    work: BaseAgentNextStep | undefined,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const success = BuildCompleteTaskStep(complete, host);
    if (!work || success.step !== 'Success') {
        return success;
    }
    if (isWritesOnly(work) && !success.payloadChangeRequest) {
        return { ...success, agentToolCalls: work.agentToolCalls };
    }
    const reason = isWritesOnly(work)
        ? 'complete_task was called with other writes on the same turn. They ran; call complete_task again, on its own, with its final payload change.'
        : 'complete_task was called with other tools on the same turn. They ran first; read their results, then call complete_task on its own if the task is done.';
    return withDeclined(work, { toolCallId: complete.Call.id, toolName: complete.Call.name, reason });
}

export function BuildAgentToolCallRequests(calls: ResolvedNativeCall[]): { agentToolCalls?: AgentToolCallRequest[] } {
    if (calls.length === 0) {
        return {};
    }
    return {
        agentToolCalls: calls.map(({ Call: call }) => ({ toolCallId: call.id, toolName: call.name, arguments: call.arguments ?? {} })),
    };
}

export function BuildAgentToolsStep(
    agentToolCalls: AgentToolCallRequest[],
    payloadChangeRequest: AgentPayloadChangeRequest | undefined,
    payloadToolCallId: string | undefined,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    return host.CreateNextStep('Retry', {
        terminate: false,
        agentToolCalls,
        payloadChangeRequest,
        payloadToolCallId,
        retryReason: 'Agent tools ran',
    });
}

export function BuildAskUserStep(
    ask: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'askUser' }>>,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const message = typeof ask.Call.arguments?.message === 'string' ? ask.Call.arguments.message.trim() : '';
    if (!message) {
        return host.CreateRetryStep('ask_user requires a message — the question or request for the user.');
    }
    const form = ask.Call.arguments?.responseForm;
    if (form !== undefined && form !== null) {
        const { form: sanitizedForm, retryError } = ValidateAndSanitizeAskUserResponseForm(form);
        if (retryError) {
            return host.CreateRetryStep(retryError);
        }
        return host.CreateNextStep('Chat', { message, terminate: true, responseForm: sanitizedForm });
    }
    return host.CreateNextStep('Chat', { message, terminate: true });
}

export function BuildCompleteTaskStep(
    complete: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'complete' }>>,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const message = typeof complete.Call.arguments?.message === 'string' ? complete.Call.arguments.message.trim() : '';
    const decoded = decodePayloadChangeArgument(complete.Call.arguments?.payloadChangeRequest);
    if ('error' in decoded) {
        return host.CreateRetryStep(
            'complete_task.payloadChangeRequest must be an object (newElements / updateElements / replaceElements / removeElements), or be omitted.' +
                ` Problem: ${decoded.error}`
        );
    }
    const directiveDecoded = decodeArtifactDirectiveArgument(
        complete.Call.arguments?.artifactDirective as ArtifactJsonValue | ArtifactDirective | undefined
    );
    if ('error' in directiveDecoded) {
        return host.CreateRetryStep(
            'complete_task.artifactDirective must be an object ({ behavior, targetArtifactId?, name?, description? }), or be omitted.' +
                ` Problem: ${directiveDecoded.error}`
        );
    }
    const actionableDecoded = ParseCommandArrayArgument(complete.Call.arguments?.actionableCommands, 'actionableCommands');
    if (actionableDecoded.Error) {
        return host.CreateRetryStep(`complete_task.${actionableDecoded.Error}`);
    }
    const automaticDecoded = ParseCommandArrayArgument(complete.Call.arguments?.automaticCommands, 'automaticCommands');
    if (automaticDecoded.Error) {
        return host.CreateRetryStep(`complete_task.${automaticDecoded.Error}`);
    }
    return host.CreateSuccessStep({
        ...(message ? { message } : {}),
        payloadChangeRequest: decoded.payloadChangeRequest,
        ...(directiveDecoded.artifactDirective ? { artifactDirective: directiveDecoded.artifactDirective } : {}),
        ...(actionableDecoded.Commands?.length ? { actionableCommands: actionableDecoded.Commands } : {}),
        ...(automaticDecoded.Commands?.length ? { automaticCommands: automaticDecoded.Commands } : {}),
        payloadToolCallId: complete.Call.id,
    });
}

function decodeArtifactDirectiveArgument(
    value: ArtifactJsonValue | ArtifactDirective | undefined
): { artifactDirective?: ArtifactDirective } | { error: string } {
    if (value === undefined || value === null) {
        return {};
    }
    if (typeof value === 'string' && (value.trim() === '' || value.trim() === 'null')) {
        return {};
    }
    let candidate: ArtifactJsonValue | ArtifactDirective | undefined = value;
    if (typeof value === 'string') {
        const decoded = DecodeJSONArgument(value);
        if ('Error' in decoded) {
            return { error: decoded.Error };
        }
        candidate = decoded.Value as ArtifactJsonValue;
    }
    if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
        return { error: 'the value is not a JSON object' };
    }
    return { artifactDirective: candidate as ArtifactDirective };
}

function decodePayloadChangeArgument(value: unknown): { payloadChangeRequest?: AgentPayloadChangeRequest } | { error: string } {
    if (value === undefined || value === null) {
        return {};
    }
    if (typeof value === 'string' && (value.trim() === '' || value.trim() === 'null')) {
        return {};
    }
    let candidate: unknown = value;
    if (typeof value === 'string') {
        const decoded = DecodeJSONArgument(value);
        if ('Error' in decoded) {
            return { error: decoded.Error };
        }
        if (decoded.Repaired) {
            LogStatusEx({ message: '🩹 Loop Agent: complete_task.payloadChangeRequest had layout escapes outside its strings — repaired' });
        }
        candidate = decoded.Value;
    }
    return candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)
        ? { payloadChangeRequest: candidate as AgentPayloadChangeRequest }
        : { error: 'the value is not a JSON object' };
}

export function BuildSubAgentStep(
    subAgents: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'subAgent' }>>[],
    payloadChangeRequest: AgentPayloadChangeRequest | undefined,
    payloadToolCallId: string | undefined,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const requests = subAgents.map(({ Call: call, Binding: binding }) => {
        const rawResumeRunId = call.arguments?.resumeRunId;
        const resumeRunId =
            typeof rawResumeRunId === 'string' && rawResumeRunId.trim().length > 0 ? rawResumeRunId.trim() : undefined;
        const rawPresetName = call.arguments?.presetName;
        const presetName =
            typeof rawPresetName === 'string' && rawPresetName.trim().length > 0 ? rawPresetName.trim() : undefined;
        return {
            name: binding.agent.Name,
            message: typeof call.arguments?.message === 'string' ? call.arguments.message : '',
            terminateAfter: call.arguments?.terminateAfter === true,
            ...(resumeRunId ? { resumeRunId } : {}),
            ...(presetName ? { presetName } : {}),
            toolCallId: call.id,
        };
    });
    return host.CreateNextStep('Sub-Agent', {
        terminate: false,
        ...(requests.length === 1 ? { subAgent: requests[0] } : { subAgents: requests }),
        payloadChangeRequest,
        payloadToolCallId,
    });
}

export function BuildActionsStep(
    actions: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'action' }>>[],
    payloadChangeRequest: AgentPayloadChangeRequest | undefined,
    payloadToolCallId?: string
): BaseAgentNextStep {
    return {
        terminate: false,
        step: 'Actions',
        actions: actions.map(({ Call: call, Binding: binding }) => ({
            name: binding.action.Name,
            params: CoerceActionArguments(binding.params, call.arguments),
            toolCallId: call.id,
        })),
        payloadChangeRequest,
        payloadToolCallId,
    };
}

export function BuildPayloadOnlyStep(
    payloadChangeRequest: AgentPayloadChangeRequest | undefined,
    payloadToolCallId: string | undefined,
    completeTaskDeclared: boolean,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const finish = completeTaskDeclared ? 'call complete_task' : 'reply in plain text';
    return host.CreateNextStep('Retry', {
        terminate: false,
        payloadChangeRequest,
        payloadToolCallId,
        retryReason: 'Payload change applied',
        retryInstructions: `Your payload change was applied. Continue: call another tool if there is more to do, or ${finish} when the task is complete.`,
    });
}
