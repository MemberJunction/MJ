/**
 * @fileoverview Control-flow tools for the implicit protocol (spec §2.2, §4): one tool per
 * sub-agent, `payload_change_request`, `ask_user`, `complete_task`. Built beside the Action tools so the reverse map
 * resolves every call the model can make.
 *
 * The agent declares these without knowing which model will answer. The prompt runner keeps them
 * only when the selected model's `LLM.NativeControlFlow` resolves to `'implicit'` and strips them
 * otherwise — see `AIPromptParams.controlFlowToolNames`.
 * @module @memberjunction/ai-agents
 */
import type { ChatTool } from '@memberjunction/ai';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { SanitizeToolName, MAX_TOOL_DESCRIPTION_LENGTH, CompareToolNames, type ActionToolBinding, type ActionToolSet } from './action-tool-builder';
import type { ParamValueSchema } from './action-param-schema';
import { DEFAULT_NATIVE_CONTROL_CONFIG, type CompleteTaskPayloadForm, type NativeControlConfig } from './native-control-config';
import { BuildAgentTool, type AgentToolDefinition } from './agent-tools';
import { FRAMEWORK_TOOL_NAMES } from './framework-tools';
import {
    LOOP_CONTROL_TOOL_NAMES,
    type LoopControlToolEntry,
    type LoopControlToolKind,
} from './loop-control-tools';

export const PAYLOAD_CHANGE_TOOL = 'payload_change_request';
export const ASK_USER_TOOL = 'ask_user';
export const COMPLETE_TASK_TOOL = 'complete_task';
export const SUB_AGENT_TOOL_PREFIX = 'delegate_to_';
/** The fixed control tools. Sub-agent tools are recognised by {@link SUB_AGENT_TOOL_PREFIX}. */
export const NATIVE_CONTROL_TOOL_NAMES: readonly string[] = [PAYLOAD_CHANGE_TOOL, ASK_USER_TOOL, COMPLETE_TASK_TOOL];
// ProtocolLimit: OpenAI / Anthropic / Gemini chat-completions function tool name maximum length is 64 characters
const MAX_TOOL_NAME_LENGTH = 64;

/** Every tool the agent can declare, and what a call to it means. Discriminated on `kind`. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export type NativeToolBinding =
    | ActionToolBinding
    | { kind: 'subAgent'; toolName: string; agent: MJAIAgentEntityExtended; tool: ChatTool }
    | { kind: 'payloadChange'; toolName: string; tool: ChatTool }
    | { kind: 'askUser'; toolName: string; tool: ChatTool }
    | { kind: 'complete'; toolName: string; tool: ChatTool }
    /** One of the agent's own tools (see `BaseAgent.GetAgentTools`). Dispatchable in every native mode, like an Action. */
    | { kind: 'agentTool'; toolName: string; tool: ChatTool; definition: AgentToolDefinition }
    /** A Loop step-transition control tool (`run_foreach`, `activate_skill`, `submit_task_graph`, etc.). */
    | { kind: 'loopControl'; controlKind: LoopControlToolKind; toolName: string; tool: ChatTool };

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NativeToolSet {
    tools: ChatTool[];
    /** Keyed by the declared tool name. */
    byToolName: Map<string, NativeToolBinding>;
    /** Every declared name that is NOT an Action — what the runner strips for hybrid models. */
    controlToolNames: string[];
}

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** `payload_change_request` — a state write that continues the loop (spec §3). */
export function BuildPayloadChangeTool(): ChatTool {
    const section = (what: string) => ({ type: 'object' as const, description: what });
    return {
        name: PAYLOAD_CHANGE_TOOL,
        description: clip(
            'Write to the shared payload. Call this when your work has produced results the payload contract says to store ' +
            '(findings, code, results, drafts). Use newElements for keys that do not exist yet, updateElements for surgical ' +
            'changes to keys that do (only the changing parts; arrays keep unchanged items as {}), replaceElements to swap a whole ' +
            'object, removeElements to delete keys. The change is applied and the loop continues — when the task is then finished, ' +
            'reply in plain text. Do not call this to report progress; only to store data.', MAX_TOOL_DESCRIPTION_LENGTH),
        inputSchema: {
            type: 'object',
            properties: {
                newElements: section('Keys and values to ADD that are not in the payload yet.'),
                updateElements: section('Existing keys to UPDATE — only the parts that change.'),
                replaceElements: section('Existing objects to REPLACE entirely.'),
                removeElements: section('Keys to REMOVE (value ignored).'),
                reasoning: { type: 'string', description: 'One sentence on why this change.' }
            },
            required: []
        }
    };
}

/** @deprecated Use {@link BuildPayloadChangeTool}. */
export function buildPayloadChangeTool(): ChatTool {
    return BuildPayloadChangeTool();
}

/** `ask_user` — the one explicit control tool: the run pauses as `Chat` / `AwaitingFeedback` (spec §1). */
export function BuildAskUserTool(): ChatTool {
    return {
        name: ASK_USER_TOOL,
        description: clip(
            'Stop and ask the user. Use only when you need something only the user can give you — a choice between ' +
            'options only they can make, a value that exists nowhere in the payload, conversation or tools, permission. ' +
            'If a declared sub-agent or an Action can supply what you need, use it instead of asking. The run pauses ' +
            'until the user answers. Do NOT use this to report results or say you are done: for that, reply in plain ' +
            'text with no tool call.', MAX_TOOL_DESCRIPTION_LENGTH),
        inputSchema: {
            type: 'object',
            properties: {
                message: { type: 'string', description: 'The question or request for the user, in plain language.' },
                responseForm: {
                    type: 'object',
                    description:
                        'Optional. A structured form for the answer — the same shape as `responseForm` in the Response Forms ' +
                        'section of your instructions: { variant?, title?, description?, submitLabel?, approval?, questions }. ' +
                        'Use variant: "approval" for human confirmation cards; omit responseForm for a free-text question.',
                    properties: {
                        variant: { type: 'string', enum: ['default', 'approval'] },
                        title: { type: 'string' },
                        description: { type: 'string' },
                        submitLabel: { type: 'string' },
                        approval: {
                            type: 'object',
                            properties: {
                                actionLabel: { type: 'string' },
                                targetSummary: { type: 'string' },
                                approveLabel: { type: 'string' },
                                rejectLabel: { type: 'string' }
                            }
                        },
                        questions: { type: 'array', items: { type: 'object' } }
                    }
                }
            },
            required: ['message']
        }
    };
}

/** @deprecated Use {@link BuildAskUserTool}. */
export function buildAskUserTool(): ChatTool {
    return BuildAskUserTool();
}

/** The four payload-change sections, as an object schema, for the object form of `complete_task`. */
function payloadChangeObjectSchema(): ParamValueSchema {
    const section = (what: string): ParamValueSchema => ({ type: 'object', description: what });
    return {
        type: 'object',
        description: 'Optional. Final payload changes, applied before the task completes — same shape as payload_change_request.',
        properties: {
            newElements: section('Keys and values to ADD that are not in the payload yet.'),
            updateElements: section('Existing keys to UPDATE — only the parts that change.'),
            replaceElements: section('Existing objects to REPLACE entirely.'),
            removeElements: section('Keys to REMOVE (value ignored).')
        }
    };
}

/** The `payloadChangeRequest` parameter of `complete_task`, in the declared form. */
function completeTaskPayloadParameter(form: CompleteTaskPayloadForm): ParamValueSchema {
    if (form === 'object') {
        return payloadChangeObjectSchema();
    }
    // A JSON string, not an object: complete_task is the call the framework forces on the
    // final turn, and a forced call is schema-constrained, so an object whose sections
    // declare no properties can only decode as `{}`. The loop decodes the string.
    return {
        type: 'string',
        description: 'Optional. Final payload changes as a JSON object string, applied before the task completes: '
            + '{"newElements"?: {...}, "updateElements"?: {...}, "replaceElements"?: {...}, "removeElements"?: {...}} — same shape as payload_change_request.'
    };
}

/** Schema for the optional `artifactDirective` argument on `complete_task`. */
function completeTaskArtifactDirectiveParameter(): ParamValueSchema {
    return {
        type: 'object',
        description:
            'Optional. Controls how the run creates or versions a standalone payload artifact on completion: ' +
            '{"behavior": "suppress" | "create-new" | "version-source", "targetArtifactId"?: string, "name"?: string, "description"?: string}.',
        properties: {
            behavior: {
                type: 'string',
                enum: ['suppress', 'create-new', 'version-source'],
                description: 'Whether to suppress payload artifact creation, create a new artifact, or version an existing target artifact.'
            },
            targetArtifactId: {
                type: 'string',
                description: 'Target artifact UUID or alpha ID when behavior is "version-source".'
            },
            name: {
                type: 'string',
                description: 'Optional display title for a newly created artifact.'
            },
            description: {
                type: 'string',
                description: 'Optional description for a newly created artifact.'
            }
        }
    };
}

/** How {@link BuildCompleteTaskTool} declares the tool. */
export interface CompleteTaskToolOptions {
    /** Whether the tool carries a final payload change at all. Default true. */
    IncludePayloadChange?: boolean;
    /** The form of that parameter. Default `'string'`. */
    PayloadForm?: CompleteTaskPayloadForm;
    /** When true, exposes `artifactDirective` on `complete_task` (for agents with artifact support). */
    IncludeArtifactDirective?: boolean;
    /** When true, exposes `actionableCommands` and `automaticCommands` on `complete_task`. */
    IncludeCommands?: boolean;
}

function completeTaskCommandsParameters(): Record<string, ParamValueSchema> {
    return {
        actionableCommands: {
            type: 'array',
            description: 'Optional. Navigation/CTA buttons attached to your final response (ActionableCommand[]: open:resource, open:url, client:capture-data-snapshot, etc.).',
            items: { type: 'object' }
        },
        automaticCommands: {
            type: 'array',
            description: 'Optional. Immediate UI triggers executed on completion (AutomaticCommand[]: refresh:data, notification).',
            items: { type: 'object' }
        }
    };
}

/**
 * `complete_task` — the terminal tool: apply the final payload write and finish, in ONE turn.
 *
 * Without it, implicit control flow finishes in two turns — `payload_change_request`, then a
 * plain-text reply — where the envelope finishes in one (`taskComplete` + `payloadChangeRequest`).
 * That costs an iteration on every run, and on the last permitted iteration there is no second
 * turn at all. Agent frameworks that need a structured result end on a designated tool for the
 * same reason (OpenAI Agents SDK `StopAtTools`, SWE-agent's `submit`). Plain text still ends the
 * turn, for agents whose answer is prose.
 */
export function BuildCompleteTaskTool(options: CompleteTaskToolOptions = {}): ChatTool {
    const includePayload = options.IncludePayloadChange !== false;
    const includeArtifactDirective = options.IncludeArtifactDirective === true;
    const includeCommands = options.IncludeCommands === true;
    const properties: Record<string, ParamValueSchema> = {
        message: { type: 'string', description: 'Your final answer or a brief summary of what you did.' },
        ...(includePayload ? { payloadChangeRequest: completeTaskPayloadParameter(options.PayloadForm ?? 'string') } : {}),
        ...(includeArtifactDirective ? { artifactDirective: completeTaskArtifactDirectiveParameter() } : {}),
        ...(includeCommands ? completeTaskCommandsParameters() : {})
    };
    const writes = includePayload
        ? 'put any final writes to the shared payload in payloadChangeRequest and your answer for the user or calling agent in message. The change is applied '
        : 'put your answer for the user or calling agent in message. ';
    return {
        name: COMPLETE_TASK_TOOL,
        description: clip(
            `Finish the task. Call this when your work is done and verified: ${writes}` +
            'and the run ends — unless the result fails validation, in which case you receive the reason and continue. ' +
            'Must be the only call on its turn.', MAX_TOOL_DESCRIPTION_LENGTH),
        inputSchema: { type: 'object', properties, required: ['message'] }
    };
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SubAgentToolOptions {
    /** When true, exposes `resumeRunId` in the tool's inputSchema so the parent can resume an open consult. */
    consultEnabled?: boolean;
    /** When non-empty, exposes `presetName` in the tool's inputSchema with these active preset names. */
    presetNames?: string[];
}

/** One tool per sub-agent: `delegate_to_<sanitized name>`, described by the agent's own description. */
export function BuildSubAgentTool(agent: MJAIAgentEntityExtended, options?: SubAgentToolOptions): ChatTool {
    const name = `${SUB_AGENT_TOOL_PREFIX}${SanitizeToolName(agent.Name)}`.slice(0, MAX_TOOL_NAME_LENGTH);
    return {
        name,
        description: clip(`Delegate to the ${agent.Name} sub-agent. ${agent.Description ?? ''}`.trim(), MAX_TOOL_DESCRIPTION_LENGTH),
        inputSchema: {
            type: 'object',
            properties: {
                message: { type: 'string', description: 'Instructions for the sub-agent — what to do. Not the payload; it receives that separately.' },
                terminateAfter: { type: 'boolean', description: 'true to end your own run when the sub-agent finishes; false (default) to continue with its result.' },
                ...(options?.consultEnabled === true
                    ? {
                        resumeRunId: {
                            type: 'string',
                            description: "Optional. The ID of this sub-agent's earlier run that ended with a question to you; set it only to answer that question and resume that run."
                        }
                    }
                    : {}),
                ...(options?.presetNames && options.presetNames.length > 0
                    ? {
                        presetName: {
                            type: 'string',
                            enum: options.presetNames,
                            description: 'Configuration preset for this sub-agent'
                        }
                    }
                    : {})
            },
            required: ['message']
        }
    };
}

/** @deprecated Use {@link BuildSubAgentTool}. */
export function buildSubAgentTool(agent: MJAIAgentEntityExtended, options?: SubAgentToolOptions): ChatTool {
    return BuildSubAgentTool(agent, options);
}

/**
 * The fixed control tools this agent declares, with their bindings — `payload_change_request`,
 * `ask_user` and `complete_task`, each unless its configuration turns it off.
 */
export type SubAgentOptionsResolver = (agent: MJAIAgentEntityExtended) => SubAgentToolOptions | undefined;

/** Options controlling optional control-tool parameters when building a native tool set. */
export interface NativeToolSetBuildOptions {
    /** When true, includes `artifactDirective` on `complete_task`. */
    IncludeArtifactDirective?: boolean;
    /** When true, includes `actionableCommands` and `automaticCommands` on `complete_task`. */
    IncludeCommands?: boolean;
    /** Additional inline control agent-tools (e.g. `emit_ui_commands`) stripped in hybrid mode. */
    InlineControlTools?: readonly AgentToolDefinition[];
    /** Loop step-transition control tools (`activate_skill`, `run_foreach`, `submit_task_graph`, etc.). */
    LoopControlTools?: readonly LoopControlToolEntry[];
}

function buildControlBindings(control: NativeControlConfig, options?: NativeToolSetBuildOptions): NativeToolBinding[] {
    const bindings: NativeToolBinding[] = [];
    if (control.PayloadChangeTool) {
        const payload = BuildPayloadChangeTool();
        bindings.push({ kind: 'payloadChange', toolName: payload.name, tool: payload });
    }
    if (control.AskUser) {
        const ask = BuildAskUserTool();
        bindings.push({ kind: 'askUser', toolName: ask.name, tool: ask });
    }
    if (control.Terminal === 'tool') {
        const complete = BuildCompleteTaskTool({
            IncludePayloadChange: control.PayloadChangeTool,
            PayloadForm: control.CompleteTaskPayload,
            IncludeArtifactDirective: options?.IncludeArtifactDirective,
            IncludeCommands: options?.IncludeCommands,
        });
        bindings.push({ kind: 'complete', toolName: complete.name, tool: complete });
    }
    return bindings;
}

/** How a binding is named in a collision error. */
function describeBinding(binding: NativeToolBinding): string {
    switch (binding.kind) {
        case 'action': return `Action '${binding.action.Name}'`;
        case 'subAgent': return `sub-agent '${binding.agent.Name}'`;
        case 'agentTool': return `agent tool '${binding.toolName}'`;
        default: return `'${binding.toolName}'`;
    }
}

/** Adds one binding, rejecting a name another tool already declared. */
function addBinding(set: NativeToolSet, binding: NativeToolBinding, isControl: boolean): void {
    const existing = set.byToolName.get(binding.toolName);
    if (existing) {
        throw new Error(`Tool name collision: ${describeBinding(binding)} and ${describeBinding(existing)} both declare '${binding.toolName}'. Rename one.`);
    }
    set.byToolName.set(binding.toolName, binding);
    set.tools.push(binding.tool);
    if (isControl) {
        set.controlToolNames.push(binding.toolName);
    }
}

/**
 * Actions, then sub-agents, then the agent's own tools, then the control tools its configuration
 * declares — one reverse map for all of them. Collisions and reserved-name clashes are hard
 * errors, exactly as Action/Action collisions are. A reserved name stays reserved when its tool is
 * turned off, so changing an agent's configuration can never make an Action's name collide.
 *
 * Agent tools are not control tools: like Actions, they are kept for every native model, hybrid
 * included, so they are not listed in `controlToolNames`. Framework tools (native-only mode) ARE
 * control tools: a hybrid model keeps the envelope fields they replace, so the runner strips them.
 */
export function BuildNativeToolSet(
    actionSet: ActionToolSet,
    subAgents: readonly MJAIAgentEntityExtended[],
    controlOrSubAgentOptions: NativeControlConfig | SubAgentOptionsResolver = DEFAULT_NATIVE_CONTROL_CONFIG,
    agentTools: readonly AgentToolDefinition[] = [],
    frameworkTools: readonly AgentToolDefinition[] = [],
    subAgentOptions?: SubAgentOptionsResolver,
    buildOptions?: NativeToolSetBuildOptions
): NativeToolSet {
    const control = typeof controlOrSubAgentOptions === 'function' ? DEFAULT_NATIVE_CONTROL_CONFIG : controlOrSubAgentOptions;
    const resolveSubAgentOptions = typeof controlOrSubAgentOptions === 'function' ? controlOrSubAgentOptions : subAgentOptions;
    for (const reserved of NATIVE_CONTROL_TOOL_NAMES) {
        const clash = actionSet.byToolName.get(reserved);
        if (clash) {
            throw new Error(`Action '${clash.action.Name}' sanitizes to '${reserved}', which is a reserved control-tool name. Rename the Action.`);
        }
    }
    for (const framework of frameworkTools) {
        const clash = actionSet.byToolName.get(framework.Name);
        if (clash) {
            throw new Error(`Action '${clash.action.Name}' sanitizes to '${framework.Name}', the framework control tool of that name. `
                + 'Rename the Action.');
        }
    }
    const inlineControlTools = buildOptions?.InlineControlTools ?? [];
    for (const inlineTool of inlineControlTools) {
        const clash = actionSet.byToolName.get(inlineTool.Name);
        if (clash) {
            throw new Error(`Action '${clash.action.Name}' sanitizes to '${inlineTool.Name}', the framework control tool of that name. `
                + 'Rename the Action.');
        }
    }
    const loopControlTools = buildOptions?.LoopControlTools ?? [];
    for (const entry of loopControlTools) {
        const clash = actionSet.byToolName.get(entry.Tool.name);
        if (clash) {
            throw new Error(`Action '${clash.action.Name}' sanitizes to '${entry.Tool.name}', the Loop control tool of that name. `
                + 'Rename the Action.');
        }
    }
    const set: NativeToolSet = { tools: [...actionSet.tools], byToolName: new Map<string, NativeToolBinding>(actionSet.byToolName), controlToolNames: [] };
    // Name order, as the action tools are: the sub-agents arrive in load order, and the declarations
    // have to read the same on every request for the provider's prompt cache to hold.
    for (const agent of [...subAgents].sort((a, b) => CompareToolNames(a.Name, b.Name))) {
        const tool = BuildSubAgentTool(agent, resolveSubAgentOptions?.(agent));
        addBinding(set, { kind: 'subAgent', toolName: tool.name, agent, tool }, true);
    }
    const reserved = [...NATIVE_CONTROL_TOOL_NAMES, ...FRAMEWORK_TOOL_NAMES, ...LOOP_CONTROL_TOOL_NAMES];
    for (const definition of agentTools) {
        const tool = BuildAgentTool(definition, reserved, SUB_AGENT_TOOL_PREFIX);
        addBinding(set, { kind: 'agentTool', toolName: tool.name, tool, definition }, false);
    }
    for (const definition of [...frameworkTools, ...inlineControlTools]) {
        const tool: ChatTool = { name: definition.Name, description: definition.Description, inputSchema: definition.InputSchema };
        addBinding(set, { kind: 'agentTool', toolName: tool.name, tool, definition }, true);
    }
    for (const entry of loopControlTools) {
        addBinding(set, { kind: 'loopControl', controlKind: entry.ControlKind, toolName: entry.Tool.name, tool: entry.Tool }, true);
    }
    for (const binding of buildControlBindings(control, buildOptions)) {
        addBinding(set, binding, true);
    }
    return set;
}

/** @deprecated Use {@link BuildNativeToolSet}. */
export function buildNativeToolSet(
    actionSet: ActionToolSet,
    subAgents: readonly MJAIAgentEntityExtended[],
    subAgentOptions?: SubAgentOptionsResolver
): NativeToolSet {
    return BuildNativeToolSet(actionSet, subAgents, subAgentOptions);
}
