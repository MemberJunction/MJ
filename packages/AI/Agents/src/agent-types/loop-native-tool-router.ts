/**
 * @fileoverview Native tool-call routing and Loop step-transition decoding for {@link LoopAgentType}.
 *
 * Extracted from `loop-agent-type.ts` so native tool dispatch, strict/relaxed turn-reading
 * shapes, and Loop step-transition decoders stay cohesive and keep `loop-agent-type.ts` concise.
 *
 * @module @memberjunction/ai-agents
 */

import {
    CHAT_FINISH_REASON_UNEXPECTED_TOOL_CALL,
    type ChatToolCall,
} from '@memberjunction/ai';
import {
    type AgentClientToolInvocation,
    type AgentHandoffRequest,
    type AgentPayloadChangeRequest,
    type AgentPipelineRequest,
    type AgentSkillActivationRequest,
    type AgentToolCallRequest,
    type AIPromptRunResult,
    type ArtifactDirective,
    type ArtifactJsonValue,
    type BaseAgentNextStep,
    type ExecuteAgentParams,
    type ForEachOperation,
    type TaskGraphSpec,
    type WhileOperation,
} from '@memberjunction/ai-core-plus';
import { LogStatusEx } from '@memberjunction/core';
import { GetToolCallingDecision } from '@memberjunction/ai-prompts';
import { CoerceActionArguments } from '../native-tools/action-tool-builder';
import { COMPLETE_TASK_TOOL, PAYLOAD_CHANGE_TOOL, type NativeToolBinding } from '../native-tools/control-tools';
import { FRAMEWORK_TOOL_NAMES, MEMORY_WRITE_TOOL, SCRATCHPAD_TOOL } from '../native-tools/framework-tools';
import { DecodeJSONArgument } from '../native-tools/json-argument';
import { EMIT_UI_COMMANDS_TOOL, ParseCommandArrayArgument } from '../native-tools/loop-control-tools';
import { TurnToolCallingMode } from '../native-tools/turn-mode';
import { ValidateAndSanitizeAskUserResponseForm } from '../helpers/AgentApprovalFormBridgeHelper';

/** A native tool call paired with the binding it resolved to. */
interface ResolvedNativeCall<B extends NativeToolBinding = NativeToolBinding> {
    call: ChatToolCall;
    binding: B;
}

/** A resolved turn's calls, grouped by what they ask the loop to do. */
interface GroupedNativeCalls {
    askUser: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'askUser' }>>[];
    complete: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'complete' }>>[];
    loopControls: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'loopControl' }>>[];
    subAgents: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'subAgent' }>>[];
    actions: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'action' }>>[];
    payloads: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'payloadChange' }>>[];
    /** Agent-tool and payload calls, in call order. */
    writes: ResolvedNativeCall[];
}

/** Step construction and gate/validation callbacks supplied by {@link LoopAgentType}. */
export interface LoopNativeToolHost {
    CreateNextStep: <P = unknown>(step: BaseAgentNextStep['step'], options?: Partial<BaseAgentNextStep<P>>) => BaseAgentNextStep<P>;
    CreateRetryStep: <P = unknown>(errorMessage: string, options?: Partial<BaseAgentNextStep<P>>) => BaseAgentNextStep<P>;
    CreateSuccessStep: <P = unknown>(options?: Partial<BaseAgentNextStep<P>>) => BaseAgentNextStep<P>;
    ApplyTasksStep: <P = unknown>(
        retVal: Partial<BaseAgentNextStep<P>>,
        spec: TaskGraphSpec | undefined,
        params: ExecuteAgentParams<unknown, P>
    ) => void;
    ApplyHandoffStep: <P = unknown>(
        retVal: Partial<BaseAgentNextStep<P>>,
        handoff: AgentHandoffRequest | undefined,
        topLevelMessage: string | undefined,
        params: ExecuteAgentParams<unknown, P>
    ) => void;
}

/**
 * Turns native tool calls on the turn into a {@link BaseAgentNextStep}, or returns null when there
 * were none (leaving the envelope / plain-text path to handle the reply).
 */
export function RouteLoopNativeToolCalls(
    promptResult: AIPromptRunResult,
    bindings: ReadonlyMap<string, NativeToolBinding> | undefined,
    relaxedTurnShapes: boolean,
    params: ExecuteAgentParams<unknown, unknown> | undefined,
    host: LoopNativeToolHost
): BaseAgentNextStep | null {
    const calls = promptResult.chatResult?.data?.choices?.[0]?.message?.toolCalls;
    if (!calls?.length) {
        return null;
    }
    if (!bindings) {
        return host.CreateRetryStep(
            'You returned a tool call, but no tools are available on this turn. Respond with the JSON envelope instead.'
        );
    }
    const implicit = TurnToolCallingMode(promptResult) === 'NativeImplicit';
    const message = promptResult.chatResult?.data?.choices?.[0]?.message;
    const nativeTurn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
        text: typeof message?.content === 'string' ? message.content : '',
        toolCalls: calls,
        sendResultsNatively: GetToolCallingDecision(promptResult.chatResult)?.toolResults === true,
        ...(message?.reasoning?.length ? { reasoning: message.reasoning } : {}),
    };
    const { resolved, unknown } = resolveNativeCalls(calls, bindings, implicit);
    if (unknown.length > 0) {
        return host.CreateRetryStep(
            `You called ${unknown.map((c) => `'${c.name}'`).join(', ')}, which ${unknown.length === 1 ? 'is not a tool' : 'are not tools'} ` +
                `available to you. ${unknownToolAdvice(implicit, bindings)}`,
            { nativeTurn }
        );
    }
    const completeTaskDeclared = bindings.has(COMPLETE_TASK_TOOL);
    const execParams = params ?? ({} as ExecuteAgentParams<unknown, unknown>);
    const step = relaxedTurnShapes
        ? routeRelaxed(resolved, completeTaskDeclared, execParams, host)
        : routeStrict(resolved, completeTaskDeclared, execParams, host);
    return { ...step, nativeTurn };
}

/**
 * Whether a binding runs on a hybrid turn (`Native` / `NativeRecovered`). Control, framework,
 * and loop-control tools are stripped on hybrid requests, so calls to them are undeclared there.
 */
export function DispatchableOnHybrid(binding: NativeToolBinding): boolean {
    return (
        binding.kind === 'action' ||
        (binding.kind === 'agentTool' &&
            !FRAMEWORK_TOOL_NAMES.includes(binding.toolName) &&
            binding.toolName !== EMIT_UI_COMMANDS_TOOL)
    );
}

/** Guidance sent after a provider-rejected tool call (malformed or unexpected tool). */
export function RejectedToolCallInstructions(
    reason: string,
    finishMessage: string | undefined,
    bindings: ReadonlyMap<string, NativeToolBinding> | undefined,
    implicit: boolean
): string {
    const sent = finishMessage
        ? ` What the provider received: ${finishMessage.length > 400 ? `${finishMessage.slice(0, 400)}…` : finishMessage}`
        : '';
    if (reason === CHAT_FINISH_REASON_UNEXPECTED_TOOL_CALL) {
        const declared = bindings
            ? [...bindings.values()].filter((b) => implicit || DispatchableOnHybrid(b)).map((b) => b.toolName)
            : [];
        const offered = declared.length
            ? ` The tools available on this turn are: ${declared.join(', ')}.`
            : ' No tools are available on this turn.';
        const otherwise = implicit ? 'reply in plain text' : 'respond with the JSON envelope';
        return `You called a tool that was not available on this turn.${offered} Call one of those, or ${otherwise}.${sent}`;
    }
    const split =
        bindings?.has(PAYLOAD_CHANGE_TOOL) === false
            ? 'split a large result into several smaller tool calls rather than one enormous call.'
            : 'write a large result to the payload in pieces across several payload_change_request calls rather than one enormous call.';
    return (
        'Your tool call could not be read by the provider (malformed function call). Call the tool again ' +
        `with valid JSON arguments, and keep them compact — ${split}${sent}`
    );
}

/** True when plain text opens a JSON object (bare or in a json fence) rather than normal prose. */
export function LooksLikeEnvelopeAttempt(text: string): boolean {
    return /^(?:```(?:json)?\s*)?\{\s*(?:"|$)/i.test(text);
}

/** Guidance shown on an unreadable JSON attempt under implicit control flow. */
export function EnvelopeAttemptInstructions(completeTaskDeclared: boolean, unifiedToolPlane: boolean): string {
    const finish = completeTaskDeclared
        ? 'To finish, call complete_task with your answer in message and any payload writes in payloadChangeRequest.'
        : 'To finish, reply with your answer in plain text, with no JSON around it.';
    const json = unifiedToolPlane
        ? 'Act only through your declared tools; do not write JSON.'
        : 'Write JSON only for the nextStep types listed in the response format.';
    return `Your reply looks like a JSON response, but it could not be read and plain text ends the task. ${finish} ${json}`;
}

function unknownToolAdvice(implicit: boolean, bindings: ReadonlyMap<string, NativeToolBinding>): string {
    if (!implicit) {
        return 'Call one of the declared tools, or respond with the JSON envelope if no tool applies.';
    }
    return bindings.has(COMPLETE_TASK_TOOL)
        ? 'Call one of the declared tools, or call complete_task when the task is done.'
        : 'Call one of the declared tools, or reply in plain text when the task is done.';
}

function resolveNativeCalls(
    calls: readonly ChatToolCall[],
    bindings: ReadonlyMap<string, NativeToolBinding>,
    implicit: boolean
): { resolved: ResolvedNativeCall[]; unknown: ChatToolCall[] } {
    const resolved: ResolvedNativeCall[] = [];
    const unknown: ChatToolCall[] = [];
    for (const call of calls) {
        const binding = bindings.get(call.name);
        if (binding && (implicit || DispatchableOnHybrid(binding))) {
            resolved.push({ call, binding });
        } else {
            unknown.push(call);
        }
    }
    return { resolved, unknown };
}

function groupResolvedCalls(resolved: ResolvedNativeCall[]): GroupedNativeCalls {
    const ofKind = <K extends NativeToolBinding['kind']>(kind: K) =>
        resolved.filter((r): r is ResolvedNativeCall<Extract<NativeToolBinding, { kind: K }>> => r.binding.kind === kind);
    return {
        askUser: ofKind('askUser'),
        complete: ofKind('complete'),
        loopControls: ofKind('loopControl'),
        subAgents: ofKind('subAgent'),
        actions: ofKind('action'),
        payloads: ofKind('payloadChange'),
        writes: resolved.filter((r) => r.binding.kind === 'agentTool' || r.binding.kind === 'payloadChange'),
    };
}

/**
 * Zero-turn inline write tools whose side effects (scratchpad updates, durable memories, queued UI
 * commands) do not return data the model must read before pausing or finishing, so they may execute
 * inline on the same turn as `ask_user` or `complete_task` without an extra LLM round-trip.
 * Read-oriented framework tools (`artifact_tool`, `conversation_tool`, `ask_decisions`) are
 * intentionally excluded because the model must observe their results on a follow-up turn.
 */
const INLINE_TERMINAL_WRITE_TOOLS: ReadonlySet<string> = new Set([
    SCRATCHPAD_TOOL,
    MEMORY_WRITE_TOOL,
    EMIT_UI_COMMANDS_TOOL,
]);

/**
 * When every call in `resolved` other than `terminalCall` is a zero-turn inline write tool,
 * returns those inline calls in order; otherwise returns `allowed: false` so strict routing rejects
 * mixing work/read calls with a terminal control call.
 */
function splitTerminalInlineWrites(
    resolved: ResolvedNativeCall[],
    terminalCall: ResolvedNativeCall
): { allowed: true; inlineWrites: ResolvedNativeCall[] } | { allowed: false } {
    const inlineWrites: ResolvedNativeCall[] = [];
    for (const entry of resolved) {
        if (entry === terminalCall) {
            continue;
        }
        if (entry.binding.kind === 'agentTool' && INLINE_TERMINAL_WRITE_TOOLS.has(entry.binding.toolName)) {
            inlineWrites.push(entry);
        } else {
            return { allowed: false };
        }
    }
    return { allowed: true, inlineWrites };
}

function routeStrict(
    resolved: ResolvedNativeCall[],
    completeTaskDeclared: boolean,
    params: ExecuteAgentParams<unknown, unknown>,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const calls = groupResolvedCalls(resolved);
    if (calls.askUser.length > 0) {
        if (calls.askUser.length > 1) {
            return host.CreateRetryStep('ask_user must be the only call on its turn: either ask the user, or do the work — not both at once.');
        }
        const split = splitTerminalInlineWrites(resolved, calls.askUser[0]);
        if (!split.allowed) {
            return host.CreateRetryStep('ask_user must be the only call on its turn: either ask the user, or do the work — not both at once.');
        }
        const chat = askUserStep(calls.askUser[0], host);
        if (chat.step !== 'Chat' || split.inlineWrites.length === 0) {
            return chat;
        }
        return { ...chat, ...agentToolCallRequests(split.inlineWrites) };
    }
    if (calls.complete.length > 0) {
        if (calls.complete.length > 1) {
            return host.CreateRetryStep('complete_task must be the only call on its turn. Finish any other tool calls first, then call complete_task on its own.');
        }
        const split = splitTerminalInlineWrites(resolved, calls.complete[0]);
        if (!split.allowed) {
            return host.CreateRetryStep('complete_task must be the only call on its turn. Finish any other tool calls first, then call complete_task on its own.');
        }
        const success = completeTaskStep(calls.complete[0], host);
        if (success.step !== 'Success' || split.inlineWrites.length === 0) {
            return success;
        }
        return { ...success, ...agentToolCallRequests(split.inlineWrites) };
    }
    if (calls.loopControls.length > 1) {
        return host.CreateRetryStep(
            'Call at most one Loop step-transition tool (`run_foreach`, `run_while`, `run_pipeline`, `activate_skill`, ' +
                '`submit_task_graph`, `handoff_conversation`, `submit_plan`, `run_client_tools`, `expand_message`) per turn.'
        );
    }
    if (calls.payloads.length > 1) {
        return host.CreateRetryStep('Call payload_change_request at most once per turn; combine your changes into one call.');
    }
    if (calls.loopControls.length === 1) {
        const loopCall = calls.loopControls[0];
        if (calls.actions.length > 0 || calls.subAgents.length > 0) {
            return host.CreateRetryStep(
                `${loopCall.call.name} cannot share a turn with Actions or Sub-Agent delegations. Execute ${loopCall.call.name} on its own (optionally alongside inline tools like scratchpad_write).`
            );
        }
        return loopControlWithInlineWrites(loopCall, calls, params, false, host);
    }
    if (calls.subAgents.length > 0 && calls.actions.length > 0) {
        return host.CreateRetryStep('Delegate or act — not both in one turn. Call the sub-agent tool(s) on their own, or the action tool(s) on their own.');
    }
    return workStep(calls, false, completeTaskDeclared, params, host) ?? payloadOnlyStep(undefined, undefined, completeTaskDeclared, host);
}

function routeRelaxed(
    resolved: ResolvedNativeCall[],
    completeTaskDeclared: boolean,
    params: ExecuteAgentParams<unknown, unknown>,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const calls = groupResolvedCalls(resolved);
    if (calls.askUser.length > 1 || calls.complete.length > 1) {
        return host.CreateRetryStep('Call ask_user or complete_task at most once per turn.');
    }
    const terminal = calls.askUser.length > 0 || calls.complete.length > 0;
    const work = workStep(calls, terminal, completeTaskDeclared, params, host);
    if (calls.askUser.length > 0) {
        return withAskUser(calls.askUser[0], work, host);
    }
    if (calls.complete.length > 0) {
        return withCompleteTask(calls.complete[0], work, host);
    }
    return work ?? payloadOnlyStep(undefined, undefined, completeTaskDeclared, host);
}

function workStep(
    calls: GroupedNativeCalls,
    terminal: boolean,
    completeTaskDeclared: boolean,
    params: ExecuteAgentParams<unknown, unknown>,
    host: LoopNativeToolHost
): BaseAgentNextStep | undefined {
    const ordered = calls.payloads.length > 1 || terminal;
    const payloadChangeRequest = ordered ? undefined : (calls.payloads[0]?.call.arguments as AgentPayloadChangeRequest | undefined);
    const payloadToolCallId = ordered ? undefined : calls.payloads[0]?.call.id;
    const writes = agentToolCallRequests(ordered ? calls.writes : calls.writes.filter((w) => w.binding.kind === 'agentTool'));
    if (calls.actions.length > 0) {
        const declined = [
            ...calls.subAgents.map(({ call }) => ({
                toolCallId: call.id,
                toolName: call.name,
                reason: 'Delegations are not run on a turn that also calls Actions. The Actions ran; read their results, then delegate on a turn of its own.',
            })),
            ...calls.loopControls.map(({ call }) => ({
                toolCallId: call.id,
                toolName: call.name,
                reason: `${call.name} was not run on a turn that also calls Actions. The Actions ran; read their results first.`,
            })),
        ];
        return {
            ...actionsStep(calls.actions, payloadChangeRequest, payloadToolCallId),
            ...writes,
            ...(declined.length ? { declinedToolCalls: declined } : {}),
        };
    }
    if (calls.subAgents.length > 0) {
        const declined = calls.loopControls.map(({ call }) => ({
            toolCallId: call.id,
            toolName: call.name,
            reason: `${call.name} was not run on a turn that also delegates to Sub-Agents. Read their results first.`,
        }));
        return {
            ...subAgentStep(calls.subAgents, payloadChangeRequest, payloadToolCallId, host),
            ...writes,
            ...(declined.length ? { declinedToolCalls: declined } : {}),
        };
    }
    if (calls.loopControls.length > 0) {
        const step = loopControlWithInlineWrites(calls.loopControls[0], calls, params, terminal, host);
        if (step.step === 'Retry' && !step.stepToolCall) {
            return step;
        }
        const declinedExtras = calls.loopControls.slice(1).map(({ call }) => ({
            toolCallId: call.id,
            toolName: call.name,
            reason: `Only one Loop step-transition tool runs per turn; '${calls.loopControls[0].call.name}' ran instead.`,
        }));
        return declinedExtras.length > 0
            ? { ...step, declinedToolCalls: [...(step.declinedToolCalls ?? []), ...declinedExtras] }
            : step;
    }
    if (writes.agentToolCalls) {
        return agentToolsStep(writes.agentToolCalls, payloadChangeRequest, payloadToolCallId, host);
    }
    return payloadChangeRequest ? payloadOnlyStep(payloadChangeRequest, payloadToolCallId, completeTaskDeclared, host) : undefined;
}

function loopControlWithInlineWrites(
    loopCall: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'loopControl' }>>,
    calls: GroupedNativeCalls,
    params: ExecuteAgentParams<unknown, unknown>,
    forceOrderedWrites: boolean,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const ordered = forceOrderedWrites || calls.payloads.length > 1;
    const payloadChangeRequest = ordered ? undefined : (calls.payloads[0]?.call.arguments as AgentPayloadChangeRequest | undefined);
    const payloadToolCallId = ordered ? undefined : calls.payloads[0]?.call.id;
    const writes = agentToolCallRequests(ordered ? calls.writes : calls.writes.filter((w) => w.binding.kind === 'agentTool'));
    const built = loopControlStep(loopCall, params, host);
    if (built.step === 'Retry' && !built.stepToolCall) {
        return built;
    }
    return {
        ...built,
        ...writes,
        ...(payloadChangeRequest !== undefined ? { payloadChangeRequest } : {}),
        ...(payloadToolCallId ? { payloadToolCallId } : {}),
    };
}

function loopControlStep(
    entry: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'loopControl' }>>,
    params: ExecuteAgentParams<unknown, unknown>,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const { call, binding } = entry;
    const args = (call.arguments ?? {}) as Record<string, unknown>;
    const stepToolCall = { toolCallId: call.id, toolName: call.name };

    switch (binding.controlKind) {
        case 'activateSkill':
            return decodeActivateSkillToolCall(args, stepToolCall, host);
        case 'forEach':
            return decodeForEachToolCall(args, stepToolCall, host);
        case 'while':
            return decodeWhileToolCall(args, stepToolCall, host);
        case 'pipeline':
            return decodePipelineToolCall(args, stepToolCall, host);
        case 'tasks':
            return decodeTasksToolCall(args, stepToolCall, params, host);
        case 'handoff':
            return decodeHandoffToolCall(args, stepToolCall, params, host);
        case 'plan':
            return decodePlanToolCall(args, stepToolCall, host);
        case 'clientTools':
            return decodeClientToolsToolCall(args, stepToolCall, host);
        case 'expandMessage':
            return decodeExpandMessageToolCall(args, stepToolCall, host);
    }
}

function decodeJsonField(raw: unknown): { Value?: unknown; Error?: string } {
    if (raw === undefined || raw === null) {
        return {};
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed === '' || trimmed === 'null') {
            return {};
        }
        const decoded = DecodeJSONArgument(raw);
        return 'Error' in decoded ? { Error: decoded.Error } : { Value: decoded.Value };
    }
    return { Value: raw };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeLoopBodyArguments(source: Record<string, unknown>): {
    action?: Record<string, unknown>;
    steps?: Array<Record<string, unknown>>;
    subAgent?: Record<string, unknown>;
    error?: string;
} {
    const normalizeOutputMappingField = (target: Record<string, unknown>): void => {
        if (isPlainRecord(target.outputMapping)) {
            target.outputMapping = JSON.stringify(target.outputMapping);
        }
    };

    const actionDecoded = decodeJsonField(source.action);
    if (actionDecoded.Error) return { error: `action: ${actionDecoded.Error}` };
    let action: Record<string, unknown> | undefined;
    if (actionDecoded.Value !== undefined) {
        if (!isPlainRecord(actionDecoded.Value)) {
            return { error: 'action must be an object ({ name, params, outputMapping? }).' };
        }
        action = { ...actionDecoded.Value };
        const paramsDecoded = decodeJsonField(action.params);
        if (paramsDecoded.Error) return { error: `action.params: ${paramsDecoded.Error}` };
        if (paramsDecoded.Value !== undefined) {
            if (!isPlainRecord(paramsDecoded.Value)) {
                return { error: 'action.params must be an object.' };
            }
            action.params = paramsDecoded.Value;
        }
        normalizeOutputMappingField(action);
    }

    const stepsDecoded = decodeJsonField(source.steps);
    if (stepsDecoded.Error) return { error: `steps: ${stepsDecoded.Error}` };
    let steps: Array<Record<string, unknown>> | undefined;
    if (stepsDecoded.Value !== undefined) {
        if (!Array.isArray(stepsDecoded.Value)) {
            return { error: 'steps must be an array of { id?, name, condition?, params, outputMapping? } items.' };
        }
        steps = [];
        for (let i = 0; i < stepsDecoded.Value.length; i++) {
            const rawStep = stepsDecoded.Value[i];
            if (!isPlainRecord(rawStep)) {
                return { error: `steps[${i}] must be an object.` };
            }
            const copy = { ...rawStep };
            const stepParams = decodeJsonField(copy.params);
            if (stepParams.Error) return { error: `steps[${i}].params: ${stepParams.Error}` };
            if (stepParams.Value !== undefined) {
                if (!isPlainRecord(stepParams.Value)) {
                    return { error: `steps[${i}].params must be an object.` };
                }
                copy.params = stepParams.Value;
            }
            normalizeOutputMappingField(copy);
            steps.push(copy);
        }
    }

    const subAgentDecoded = decodeJsonField(source.subAgent);
    if (subAgentDecoded.Error) return { error: `subAgent: ${subAgentDecoded.Error}` };
    let subAgent: Record<string, unknown> | undefined;
    if (subAgentDecoded.Value !== undefined) {
        if (!isPlainRecord(subAgentDecoded.Value)) {
            return { error: 'subAgent must be an object ({ name, message, templateParameters? }).' };
        }
        subAgent = { ...subAgentDecoded.Value };
    }

    return { action, steps, subAgent };
}

function decodeActivateSkillToolCall(
    args: Record<string, unknown>,
    stepToolCall: { toolCallId: string; toolName: string },
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const decoded = decodeJsonField(args.skills);
    if (decoded.Error) {
        return host.CreateRetryStep(`activate_skill.skills could not be parsed: ${decoded.Error}`);
    }
    const rawList = decoded.Value;
    if (!Array.isArray(rawList) || rawList.length === 0) {
        return host.CreateRetryStep('activate_skill requires a non-empty skills array of { name, reason? } entries.');
    }
    const skillActivations: AgentSkillActivationRequest[] = [];
    for (let i = 0; i < rawList.length; i++) {
        const entry = rawList[i];
        if (!isPlainRecord(entry) || typeof entry.name !== 'string' || entry.name.trim().length === 0) {
            return host.CreateRetryStep(`activate_skill.skills[${i}] must contain a non-empty string 'name'.`);
        }
        const reason = typeof entry.reason === 'string' && entry.reason.trim().length > 0 ? entry.reason.trim() : undefined;
        skillActivations.push({ name: entry.name.trim(), ...(reason ? { reason } : {}) });
    }
    return host.CreateNextStep('Skill', { terminate: false, skillActivations, stepToolCall });
}

function defaultLoopVar(raw: unknown, fallback: string): unknown {
    if (raw === undefined || raw === null) return fallback;
    return typeof raw === 'string' ? (raw.trim() || fallback) : raw;
}

function decodeForEachToolCall(
    args: Record<string, unknown>,
    stepToolCall: { toolCallId: string; toolName: string },
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const source =
        isPlainRecord(args.forEach) &&
        args.collectionPath === undefined &&
        args.items === undefined &&
        args.action === undefined &&
        args.steps === undefined &&
        args.subAgent === undefined
            ? args.forEach
            : args;

    const itemsDecoded = decodeJsonField(source.items);
    if (itemsDecoded.Error) {
        return host.CreateRetryStep(`run_foreach.items could not be parsed: ${itemsDecoded.Error}`);
    }
    if (itemsDecoded.Value !== undefined && !Array.isArray(itemsDecoded.Value)) {
        return host.CreateRetryStep('run_foreach.items must be an array.');
    }
    const collectionPath = typeof source.collectionPath === 'string' ? source.collectionPath.trim() : '';
    if (!collectionPath && !Array.isArray(itemsDecoded.Value)) {
        return host.CreateRetryStep('run_foreach requires either a non-empty collectionPath or an items array.');
    }

    const body = normalizeLoopBodyArguments(source);
    if (body.error) {
        return host.CreateRetryStep(`run_foreach.${body.error}`);
    }
    if (!body.action && (!body.steps || body.steps.length === 0) && !body.subAgent) {
        return host.CreateRetryStep('run_foreach requires an action, a non-empty steps array, or a subAgent.');
    }

    const forEachOp = {
        ...source,
        collectionPath,
        itemVariable: defaultLoopVar(source.itemVariable, 'item'),
        indexVariable: defaultLoopVar(source.indexVariable, 'index'),
        ...(Array.isArray(itemsDecoded.Value) ? { items: itemsDecoded.Value } : {}),
        ...(body.action ? { action: body.action } : {}),
        ...(body.steps ? { steps: body.steps } : {}),
        ...(body.subAgent ? { subAgent: body.subAgent } : {}),
    } as unknown as ForEachOperation;
    return host.CreateNextStep('ForEach', { terminate: false, forEach: forEachOp, stepToolCall });
}

function decodeWhileToolCall(
    args: Record<string, unknown>,
    stepToolCall: { toolCallId: string; toolName: string },
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const source =
        isPlainRecord(args.while) &&
        args.condition === undefined &&
        args.action === undefined &&
        args.steps === undefined &&
        args.subAgent === undefined
            ? args.while
            : args;

    const condition = typeof source.condition === 'string' ? source.condition.trim() : '';
    if (!condition) {
        return host.CreateRetryStep('run_while requires a non-empty condition expression.');
    }

    const body = normalizeLoopBodyArguments(source);
    if (body.error) {
        return host.CreateRetryStep(`run_while.${body.error}`);
    }
    if (!body.action && (!body.steps || body.steps.length === 0) && !body.subAgent) {
        return host.CreateRetryStep('run_while requires an action, a non-empty steps array, or a subAgent.');
    }

    const whileOp = {
        ...source,
        condition,
        itemVariable: defaultLoopVar(source.itemVariable, 'attempt'),
        ...(body.action ? { action: body.action } : {}),
        ...(body.steps ? { steps: body.steps } : {}),
        ...(body.subAgent ? { subAgent: body.subAgent } : {}),
    } as unknown as WhileOperation;
    return host.CreateNextStep('While', { terminate: false, while: whileOp, stepToolCall });
}

function decodePipelineToolCall(
    args: Record<string, unknown>,
    stepToolCall: { toolCallId: string; toolName: string },
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const source = isPlainRecord(args.pipeline) && args.steps === undefined ? args.pipeline : args;
    const stepsDecoded = decodeJsonField(source.steps);
    if (stepsDecoded.Error) {
        return host.CreateRetryStep(`run_pipeline.steps could not be parsed: ${stepsDecoded.Error}`);
    }
    const steps = stepsDecoded.Value;
    if (!Array.isArray(steps) || steps.length === 0) {
        return host.CreateRetryStep('run_pipeline requires a non-empty steps array.');
    }
    return host.CreateNextStep('Retry', {
        terminate: false,
        pipeline: { steps } as AgentPipelineRequest,
        retryReason: 'Pipeline requested',
        stepToolCall,
    });
}

function decodeTasksToolCall(
    args: Record<string, unknown>,
    stepToolCall: { toolCallId: string; toolName: string },
    params: ExecuteAgentParams<unknown, unknown>,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const source = isPlainRecord(args.tasks) && args.workflowName === undefined ? args.tasks : args;
    const tasksDecoded = decodeJsonField(source.tasks);
    if (tasksDecoded.Error) {
        return host.CreateRetryStep(`submit_task_graph.tasks could not be parsed: ${tasksDecoded.Error}`);
    }
    const normalizedSpec: TaskGraphSpec = {
        ...(source as unknown as TaskGraphSpec),
        ...(tasksDecoded.Value !== undefined ? { tasks: tasksDecoded.Value as TaskGraphSpec['tasks'] } : {}),
    };
    const retVal: Partial<BaseAgentNextStep> = { terminate: false, stepToolCall };
    host.ApplyTasksStep(retVal, normalizedSpec, params);
    if (retVal.step === 'Retry') {
        delete retVal.stepToolCall;
        return retVal as BaseAgentNextStep;
    }
    if (retVal.step === 'Sub-Agent' && retVal.subAgent) {
        retVal.subAgent = { ...retVal.subAgent, toolCallId: stepToolCall.toolCallId };
    }
    return retVal as BaseAgentNextStep;
}

function decodeHandoffToolCall(
    args: Record<string, unknown>,
    stepToolCall: { toolCallId: string; toolName: string },
    params: ExecuteAgentParams<unknown, unknown>,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const source =
        isPlainRecord(args.handoff) && args.agentName === undefined && args.brief === undefined ? args.handoff : args;
    const topLevelMessage = typeof args.message === 'string' && args.message.trim().length > 0 ? args.message.trim() : undefined;
    const retVal: Partial<BaseAgentNextStep> = { terminate: false, stepToolCall };
    host.ApplyHandoffStep(retVal, source as unknown as AgentHandoffRequest, topLevelMessage, params);
    if (retVal.step === 'Retry') {
        delete retVal.stepToolCall;
    }
    return retVal as BaseAgentNextStep;
}

function decodePlanToolCall(
    args: Record<string, unknown>,
    stepToolCall: { toolCallId: string; toolName: string },
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const plan = typeof args.plan === 'string' ? args.plan.trim() : '';
    if (!plan) {
        return host.CreateRetryStep('submit_plan requires a non-empty plan Markdown string.');
    }
    const message = typeof args.message === 'string' && args.message.trim().length > 0 ? args.message.trim() : undefined;
    return host.CreateNextStep('Plan', {
        terminate: false,
        planDetails: { plan },
        ...(message ? { message } : {}),
        stepToolCall,
    });
}

function decodeClientToolsToolCall(
    args: Record<string, unknown>,
    stepToolCall: { toolCallId: string; toolName: string },
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const decoded = decodeJsonField(args.clientTools);
    if (decoded.Error) {
        return host.CreateRetryStep(`run_client_tools.clientTools could not be parsed: ${decoded.Error}`);
    }
    const rawList = decoded.Value;
    if (!Array.isArray(rawList) || rawList.length === 0) {
        return host.CreateRetryStep('run_client_tools requires a non-empty clientTools array.');
    }
    const clientTools: AgentClientToolInvocation[] = [];
    for (let i = 0; i < rawList.length; i++) {
        const rawTool = rawList[i];
        if (!isPlainRecord(rawTool)) {
            return host.CreateRetryStep(`run_client_tools.clientTools[${i}] must be an object.`);
        }
        const nameVal =
            typeof rawTool.Name === 'string' ? rawTool.Name : typeof rawTool.name === 'string' ? rawTool.name : '';
        if (nameVal.trim().length === 0) {
            return host.CreateRetryStep(`run_client_tools.clientTools[${i}] requires a non-empty Name.`);
        }
        const rawParams = rawTool.Params ?? rawTool.params;
        const decodedParams = decodeJsonField(rawParams);
        if (decodedParams.Error) {
            return host.CreateRetryStep(`run_client_tools.clientTools[${i}].Params: ${decodedParams.Error}`);
        }
        const toolParams = isPlainRecord(decodedParams.Value) ? decodedParams.Value : {};
        const timeoutRaw = rawTool.TimeoutMs ?? rawTool.timeoutMs;
        const timeoutMs = typeof timeoutRaw === 'number' && Number.isFinite(timeoutRaw) ? timeoutRaw : undefined;
        const descRaw = rawTool.Description ?? rawTool.description;
        const description = typeof descRaw === 'string' && descRaw.trim().length > 0 ? descRaw.trim() : undefined;
        clientTools.push({
            Name: nameVal.trim(),
            Params: toolParams,
            ...(timeoutMs !== undefined ? { TimeoutMs: timeoutMs } : {}),
            ...(description !== undefined ? { Description: description } : {}),
        });
    }
    return host.CreateNextStep('ClientTools', { terminate: false, clientTools, stepToolCall });
}

function decodeExpandMessageToolCall(
    args: Record<string, unknown>,
    stepToolCall: { toolCallId: string; toolName: string },
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const idx = args.messageIndex;
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0) {
        return host.CreateRetryStep('expand_message requires a non-negative integer messageIndex.');
    }
    const reason = typeof args.reason === 'string' && args.reason.trim().length > 0 ? args.reason.trim() : undefined;
    return host.CreateNextStep('Retry', {
        terminate: false,
        messageIndex: idx,
        ...(reason ? { expandReason: reason } : {}),
        stepToolCall,
    });
}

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

function withAskUser(
    ask: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'askUser' }>>,
    work: BaseAgentNextStep | undefined,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const chat = askUserStep(ask, host);
    if (!work || chat.step !== 'Chat') {
        return chat;
    }
    if (isWritesOnly(work)) {
        return { ...chat, agentToolCalls: work.agentToolCalls };
    }
    const reason =
        'ask_user was called with other tools on the same turn. They ran first; read their results, then ask on a turn of its own if you still need to.';
    return withDeclined(work, { toolCallId: ask.call.id, toolName: ask.call.name, reason });
}

function withDeclined(
    step: BaseAgentNextStep,
    declined: NonNullable<BaseAgentNextStep['declinedToolCalls']>[number]
): BaseAgentNextStep {
    return { ...step, declinedToolCalls: [...(step.declinedToolCalls ?? []), declined] };
}

function withCompleteTask(
    complete: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'complete' }>>,
    work: BaseAgentNextStep | undefined,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const success = completeTaskStep(complete, host);
    if (!work || success.step !== 'Success') {
        return success;
    }
    if (isWritesOnly(work) && !success.payloadChangeRequest) {
        return { ...success, agentToolCalls: work.agentToolCalls };
    }
    const reason = isWritesOnly(work)
        ? 'complete_task was called with other writes on the same turn. They ran; call complete_task again, on its own, with its final payload change.'
        : 'complete_task was called with other tools on the same turn. They ran first; read their results, then call complete_task on its own if the task is done.';
    return withDeclined(work, { toolCallId: complete.call.id, toolName: complete.call.name, reason });
}

function agentToolCallRequests(calls: ResolvedNativeCall[]): { agentToolCalls?: AgentToolCallRequest[] } {
    if (calls.length === 0) {
        return {};
    }
    return {
        agentToolCalls: calls.map(({ call }) => ({ toolCallId: call.id, toolName: call.name, arguments: call.arguments ?? {} })),
    };
}

function agentToolsStep(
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

function askUserStep(
    ask: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'askUser' }>>,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const message = typeof ask.call.arguments?.message === 'string' ? ask.call.arguments.message.trim() : '';
    if (!message) {
        return host.CreateRetryStep('ask_user requires a message — the question or request for the user.');
    }
    const form = ask.call.arguments?.responseForm;
    if (form !== undefined && form !== null) {
        const { form: sanitizedForm, retryError } = ValidateAndSanitizeAskUserResponseForm(form);
        if (retryError) {
            return host.CreateRetryStep(retryError);
        }
        return host.CreateNextStep('Chat', { message, terminate: true, responseForm: sanitizedForm });
    }
    return host.CreateNextStep('Chat', { message, terminate: true });
}

function completeTaskStep(
    complete: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'complete' }>>,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const message = typeof complete.call.arguments?.message === 'string' ? complete.call.arguments.message.trim() : '';
    const decoded = decodePayloadChangeArgument(complete.call.arguments?.payloadChangeRequest);
    if ('error' in decoded) {
        return host.CreateRetryStep(
            'complete_task.payloadChangeRequest must be an object (newElements / updateElements / replaceElements / removeElements), or be omitted.' +
                ` Problem: ${decoded.error}`
        );
    }
    const directiveDecoded = decodeArtifactDirectiveArgument(
        complete.call.arguments?.artifactDirective as ArtifactJsonValue | ArtifactDirective | undefined
    );
    if ('error' in directiveDecoded) {
        return host.CreateRetryStep(
            'complete_task.artifactDirective must be an object ({ behavior, targetArtifactId?, name?, description? }), or be omitted.' +
                ` Problem: ${directiveDecoded.error}`
        );
    }
    const actionableDecoded = ParseCommandArrayArgument(complete.call.arguments?.actionableCommands, 'actionableCommands');
    if (actionableDecoded.Error) {
        return host.CreateRetryStep(`complete_task.${actionableDecoded.Error}`);
    }
    const automaticDecoded = ParseCommandArrayArgument(complete.call.arguments?.automaticCommands, 'automaticCommands');
    if (automaticDecoded.Error) {
        return host.CreateRetryStep(`complete_task.${automaticDecoded.Error}`);
    }
    return host.CreateSuccessStep({
        ...(message ? { message } : {}),
        payloadChangeRequest: decoded.payloadChangeRequest,
        ...(directiveDecoded.artifactDirective ? { artifactDirective: directiveDecoded.artifactDirective } : {}),
        ...(actionableDecoded.Commands?.length ? { actionableCommands: actionableDecoded.Commands } : {}),
        ...(automaticDecoded.Commands?.length ? { automaticCommands: automaticDecoded.Commands } : {}),
        payloadToolCallId: complete.call.id,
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

function subAgentStep(
    subAgents: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'subAgent' }>>[],
    payloadChangeRequest: AgentPayloadChangeRequest | undefined,
    payloadToolCallId: string | undefined,
    host: LoopNativeToolHost
): BaseAgentNextStep {
    const requests = subAgents.map(({ call, binding }) => {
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

function actionsStep(
    actions: ResolvedNativeCall<Extract<NativeToolBinding, { kind: 'action' }>>[],
    payloadChangeRequest: AgentPayloadChangeRequest | undefined,
    payloadToolCallId?: string
): BaseAgentNextStep {
    return {
        terminate: false,
        step: 'Actions',
        actions: actions.map(({ call, binding }) => ({
            name: binding.action.Name,
            params: CoerceActionArguments(binding.params, call.arguments),
            toolCallId: call.id,
        })),
        payloadChangeRequest,
        payloadToolCallId,
    };
}

function payloadOnlyStep(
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
