/**
 * @fileoverview Native Loop step-transition & UI-command control tools (`activate_skill`,
 * `run_foreach`, `run_while`, `run_pipeline`, `submit_task_graph`, `handoff_conversation`,
 * `submit_plan`, `run_client_tools`, `expand_message`, and `emit_ui_commands`).
 *
 * All declared loop control tools are added to `AIPromptParams.controlFlowToolNames`, so the
 * prompt runner retains them under `NativeImplicit` control flow and strips them for hybrid
 * or envelope models. Under `_IMPLICIT` mode, this eliminates the hybrid JSON-envelope bridge:
 * every Loop primitive executes on one unified native tool plane.
 *
 * @module @memberjunction/ai-agents
 */
import type { ChatTool } from '@memberjunction/ai';
import type { ActionableCommand, AutomaticCommand } from '@memberjunction/ai-core-plus';
import { IsPlainObject } from '@memberjunction/global';
import { MAX_TOOL_DESCRIPTION_LENGTH } from './action-tool-builder';
import type { AgentToolDefinition, AgentToolResult } from './agent-tools';
import { DecodeJSONArgument } from './json-argument';

export const ACTIVATE_SKILL_TOOL = 'activate_skill';
export const RUN_FOREACH_TOOL = 'run_foreach';
export const RUN_WHILE_TOOL = 'run_while';
export const RUN_PIPELINE_TOOL = 'run_pipeline';
export const SUBMIT_TASK_GRAPH_TOOL = 'submit_task_graph';
export const HANDOFF_CONVERSATION_TOOL = 'handoff_conversation';
export const SUBMIT_PLAN_TOOL = 'submit_plan';
export const RUN_CLIENT_TOOLS_TOOL = 'run_client_tools';
export const EXPAND_MESSAGE_TOOL = 'expand_message';
export const EMIT_UI_COMMANDS_TOOL = 'emit_ui_commands';

/** Step-transition Loop control tool names mapped to `BaseAgentNextStep`. */
export const LOOP_STEP_TOOL_NAMES: readonly string[] = [
    ACTIVATE_SKILL_TOOL,
    RUN_FOREACH_TOOL,
    RUN_WHILE_TOOL,
    RUN_PIPELINE_TOOL,
    SUBMIT_TASK_GRAPH_TOOL,
    HANDOFF_CONVERSATION_TOOL,
    SUBMIT_PLAN_TOOL,
    RUN_CLIENT_TOOLS_TOOL,
    EXPAND_MESSAGE_TOOL,
];

/** Every Loop control tool name (step-transition primitives + inline UI commands), reserved alongside framework/control tools. */
export const LOOP_CONTROL_TOOL_NAMES: readonly string[] = [
    ...LOOP_STEP_TOOL_NAMES,
    EMIT_UI_COMMANDS_TOOL,
];

/** Discriminant identifying which Loop step-transition tool was called. */
export type LoopControlToolKind =
    | 'activateSkill'
    | 'forEach'
    | 'while'
    | 'pipeline'
    | 'tasks'
    | 'handoff'
    | 'plan'
    | 'clientTools'
    | 'expandMessage';

/** Which Loop control tools this turn offers based on agent config, capabilities, and turn state. */
export interface LoopControlToolAvailability {
    ActivateSkill: boolean;
    ForEach: boolean;
    While: boolean;
    Pipeline: boolean;
    Tasks: boolean;
    Handoff: boolean;
    Plan: boolean;
    ClientTools: boolean;
    ExpandMessage: boolean;
    Commands: boolean;
}

/** Paired kind + schema entry built by {@link BuildLoopControlTools}. */
export interface LoopControlToolEntry {
    ControlKind: LoopControlToolKind;
    Tool: ChatTool;
}

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

function sharedLoopBodySchemaProperties(): Record<string, unknown> {
    return {
        action: {
            type: 'object',
            description: 'Single action to execute per iteration: `{ name, params, outputMapping? }`. Provide either `action`, `steps`, or `subAgent`.',
            properties: {
                name: { type: 'string', description: 'Action name or native tool name.' },
                params: { type: 'object', description: 'Action parameters; supports `item.*`, `scratchpad.*`, `payload.*`, and `{{expr}}` templates.' },
                outputMapping: { type: 'string', description: 'Optional JSON object string mapping action outputs to `payload` or `scratchpad.<key>[]`.' }
            },
            required: ['name', 'params']
        },
        steps: {
            type: 'array',
            description: 'Multi-step action chain per iteration (alternative to `action`). Upstream outputs flow via `steps.<id>.<Field>`.',
            items: {
                type: 'object',
                properties: {
                    id: { type: 'string', description: 'Optional step identifier used by downstream `steps.<id>.*` expressions.' },
                    name: { type: 'string', description: 'Action name or native tool name.' },
                    condition: { type: 'string', description: 'Optional JS condition expression referencing `steps.*`, item variable, `scratchpad.*`, `payload.*`.' },
                    params: { type: 'object', description: 'Action parameter object.' },
                    outputMapping: { type: 'string', description: 'Optional JSON string mapping outputs to `payload` or `scratchpad.<key>[]`.' }
                },
                required: ['name', 'params']
            }
        },
        subAgent: {
            type: 'object',
            description: 'Optional sub-agent to execute per iteration (alternative to `action`/`steps`).',
            properties: {
                name: { type: 'string' },
                message: { type: 'string' },
                templateParameters: { type: 'object' }
            },
            required: ['name', 'message']
        }
    };
}

function buildActivateSkillTool(): LoopControlToolEntry {
    return {
        ControlKind: 'activateSkill',
        Tool: {
            name: ACTIVATE_SKILL_TOOL,
            description: clip(
                'Activate one or more skills from the Skills catalog by exact Name. Appends the skill instructions to your context ' +
                'and enables any bundled Actions/sub-agents for the rest of this run.',
                MAX_TOOL_DESCRIPTION_LENGTH
            ),
            inputSchema: {
                type: 'object',
                properties: {
                    skills: {
                        type: 'array',
                        description: 'Non-empty list of skills to activate.',
                        items: {
                            type: 'object',
                            properties: {
                                name: { type: 'string', description: 'Exact skill Name from the Skills catalog.' },
                                reason: { type: 'string', description: 'Brief one-sentence reason explaining why the task needs this skill.' }
                            },
                            required: ['name']
                        }
                    }
                },
                required: ['skills']
            }
        }
    };
}

function buildRunForEachTool(): LoopControlToolEntry {
    return {
        ControlKind: 'forEach',
        Tool: {
            name: RUN_FOREACH_TOOL,
            description: clip(
                'Iterate over an array (`collectionPath` in `payload` / `scratchpad.<key>`, or inline `items`) and execute an `action`, ' +
                'multi-step `steps[]` chain, or `subAgent` for every item in a single turn. Map outputs cleanly to `scratchpad.<key>[]` or `payload` via `outputMapping`.',
                MAX_TOOL_DESCRIPTION_LENGTH
            ),
            inputSchema: {
                type: 'object',
                properties: {
                    collectionPath: {
                        type: 'string',
                        description: 'Path to array (e.g., `"customers"`, `"payload.items"`, `"scratchpad.channelIds"`, or `"static:[...]"`). Omit only when `items` is provided.'
                    },
                    items: {
                        type: 'array',
                        description: 'Optional literal array of items to iterate over instead of `collectionPath`.'
                    },
                    itemVariable: { type: 'string', description: 'Loop variable name for each element (default: `"item"`).' },
                    indexVariable: { type: 'string', description: 'Loop counter variable name (default: `"index"`).' },
                    executionMode: { type: 'string', enum: ['sequential', 'parallel'], description: 'Default `"sequential"`; use `"parallel"` for independent iterations.' },
                    maxConcurrency: { type: 'integer', description: 'Maximum parallel workers when `executionMode` is `"parallel"` (default: 10).' },
                    delayBetweenIterationsMs: { type: 'integer', description: 'Optional delay between sequential iterations/batches in ms.' },
                    maxIterations: { type: 'integer', description: 'Optional ceiling on iterations.' },
                    continueOnError: { type: 'boolean', description: 'Continue iterating remaining items when an item fails.' },
                    ...sharedLoopBodySchemaProperties()
                },
                required: []
            }
        }
    };
}

function buildRunWhileTool(): LoopControlToolEntry {
    return {
        ControlKind: 'while',
        Tool: {
            name: RUN_WHILE_TOOL,
            description: clip(
                'Loop while a JavaScript condition holds (`condition`, evaluated against `payload` and `scratchpad`), executing an `action`, ' +
                'multi-step `steps[]` chain, or `subAgent` on each pass. Ideal for polling, pagination, or iterative convergence.',
                MAX_TOOL_DESCRIPTION_LENGTH
            ),
            inputSchema: {
                type: 'object',
                properties: {
                    condition: { type: 'string', description: 'JavaScript boolean expression (e.g. `"payload.status === \'pending\'"` or `"scratchpad.cursor != null"`).' },
                    itemVariable: { type: 'string', description: 'Attempt context variable name (default: `"attempt"`).' },
                    delayBetweenIterationsMs: { type: 'integer', description: 'Wait duration between passes in milliseconds (useful for polling).' },
                    maxIterations: { type: 'integer', description: 'Safety cap on loop passes.' },
                    continueOnError: { type: 'boolean', description: 'Continue looping if an iteration fails.' },
                    ...sharedLoopBodySchemaProperties()
                },
                required: ['condition']
            }
        }
    };
}

function buildRunPipelineTool(): LoopControlToolEntry {
    return {
        ControlKind: 'pipeline',
        Tool: {
            name: RUN_PIPELINE_TOOL,
            description: clip(
                'Run a linear server-side dataflow pipeline (`steps` array of capability calls `{ tool, with?, pipeInto? }` and pure operators like ' +
                '`where`, `select`, `sort`, `first`, `map`, `let`, `count`) so only the final stage value enters context.',
                MAX_TOOL_DESCRIPTION_LENGTH
            ),
            inputSchema: {
                type: 'object',
                properties: {
                    steps: {
                        type: 'array',
                        description: 'Ordered pipeline stages executed left-to-right.',
                        items: { type: 'object' }
                    }
                },
                required: ['steps']
            }
        }
    };
}

function buildSubmitTaskGraphTool(): LoopControlToolEntry {
    return {
        ControlKind: 'tasks',
        Tool: {
            name: SUBMIT_TASK_GRAPH_TOOL,
            description: clip(
                'Submit a durable dependency-ordered task graph (DAG of Agent, Action, ForEach, While, Decision, Prompt, or Human steps) ' +
                'to execute outside this turn. Ends your current turn when submitted durably.',
                MAX_TOOL_DESCRIPTION_LENGTH
            ),
            inputSchema: {
                type: 'object',
                properties: {
                    workflowName: { type: 'string', description: 'Short descriptive workflow title.' },
                    reasoning: { type: 'string', description: 'Optional rationale for the graph.' },
                    tasks: {
                        type: 'array',
                        description: 'Acyclic list of tasks with unique `tempId`, `name`, `description`, `kind`, `configuration`, and `dependsOn`.',
                        items: { type: 'object' }
                    },
                    continuation: { type: 'string', enum: ['message', 'reinvoke', 'none'], description: 'Wakeup mode after graph completion.' },
                    durable: { type: 'boolean', description: 'Force durable Task rows even for a single-agent graph.' },
                    failureSemantics: { type: 'string', enum: ['block', 'edges'], description: 'Default "block"; use "edges" for explicit recovery branches.' }
                },
                required: ['workflowName', 'tasks']
            }
        }
    };
}

function buildHandoffConversationTool(): LoopControlToolEntry {
    return {
        ControlKind: 'handoff',
        Tool: {
            name: HANDOFF_CONVERSATION_TOOL,
            description: clip(
                'Transfer this conversation permanently to another agent better suited to own the request. Ends your run so the target agent replies directly.',
                MAX_TOOL_DESCRIPTION_LENGTH
            ),
            inputSchema: {
                type: 'object',
                properties: {
                    agentName: { type: 'string', description: 'Exact runnable target agent Name.' },
                    brief: { type: 'string', description: 'Complete context and instructions for the receiving agent.' },
                    reason: { type: 'string', description: 'Reason for transferring ownership.' },
                    message: { type: 'string', description: 'Optional brief message shown alongside the handoff.' }
                },
                required: ['agentName', 'brief']
            }
        }
    };
}

function buildSubmitPlanTool(): LoopControlToolEntry {
    return {
        ControlKind: 'plan',
        Tool: {
            name: SUBMIT_PLAN_TOOL,
            description: clip(
                'Present your proposed execution plan to the user for approval (required when Plan Mode is active before calling Actions or delegating to sub-agents).',
                MAX_TOOL_DESCRIPTION_LENGTH
            ),
            inputSchema: {
                type: 'object',
                properties: {
                    plan: { type: 'string', description: 'Rich Markdown plan summary (no JSON or code blocks).' },
                    message: { type: 'string', description: 'Optional intro message for the user.' }
                },
                required: ['plan']
            }
        }
    };
}

function buildRunClientToolsTool(): LoopControlToolEntry {
    return {
        ControlKind: 'clientTools',
        Tool: {
            name: RUN_CLIENT_TOOLS_TOOL,
            description: clip(
                'Execute one or more browser-side client UI tools (navigation, opening tabs/records, dashboard snapshots) in the user session.',
                MAX_TOOL_DESCRIPTION_LENGTH
            ),
            inputSchema: {
                type: 'object',
                properties: {
                    clientTools: {
                        type: 'array',
                        description: 'Client UI tools to invoke in order.',
                        items: {
                            type: 'object',
                            properties: {
                                Name: { type: 'string', description: 'Exact registered client tool name.' },
                                Params: { type: 'object', description: 'Tool arguments object.' },
                                TimeoutMs: { type: 'integer', description: 'Optional per-tool timeout in milliseconds.' },
                                Description: { type: 'string', description: 'Optional short progress description.' }
                            },
                            required: ['Name']
                        }
                    }
                },
                required: ['clientTools']
            }
        }
    };
}

function buildExpandMessageTool(): LoopControlToolEntry {
    return {
        ControlKind: 'expandMessage',
        Tool: {
            name: EXPAND_MESSAGE_TOOL,
            description: clip(
                'Expand a compacted conversation message by its 0-based `messageIndex` so you can read its full uncompacted content.',
                MAX_TOOL_DESCRIPTION_LENGTH
            ),
            inputSchema: {
                type: 'object',
                properties: {
                    messageIndex: { type: 'integer', description: '0-based index of the compacted message in conversationMessages.' },
                    reason: { type: 'string', description: 'Why you need the full message content.' }
                },
                required: ['messageIndex']
            }
        }
    };
}

/** Builds the enabled Loop step-transition control tools in a deterministic cache-safe order. */
export function BuildLoopControlTools(availability: LoopControlToolAvailability): LoopControlToolEntry[] {
    const entries: LoopControlToolEntry[] = [];
    if (availability.ActivateSkill) entries.push(buildActivateSkillTool());
    if (availability.ForEach) entries.push(buildRunForEachTool());
    if (availability.While) entries.push(buildRunWhileTool());
    if (availability.Pipeline) entries.push(buildRunPipelineTool());
    if (availability.Tasks) entries.push(buildSubmitTaskGraphTool());
    if (availability.Handoff) entries.push(buildHandoffConversationTool());
    if (availability.Plan) entries.push(buildSubmitPlanTool());
    if (availability.ClientTools) entries.push(buildRunClientToolsTool());
    if (availability.ExpandMessage) entries.push(buildExpandMessageTool());
    return entries;
}

/** Type helper mapping each UI command array field name to its concrete command union. */
export type CommandForField<F extends 'actionableCommands' | 'automaticCommands'> =
    F extends 'actionableCommands' ? ActionableCommand : AutomaticCommand;

/** Validates an array of UI command objects (accepting JSON string or native array). */
export function ParseCommandArrayArgument<F extends 'actionableCommands' | 'automaticCommands'>(
    raw: unknown,
    fieldName: F
): { Commands?: Array<CommandForField<F>>; Error?: string } {
    if (raw === undefined || raw === null) {
        return {};
    }
    if (typeof raw === 'string' && (raw.trim() === '' || raw.trim() === 'null')) {
        return {};
    }
    let candidate: unknown = raw;
    if (typeof raw === 'string') {
        const decoded = DecodeJSONArgument(raw);
        if ('Error' in decoded) {
            return { Error: `${fieldName}: ${decoded.Error}` };
        }
        candidate = decoded.Value;
    }
    if (!Array.isArray(candidate)) {
        return { Error: `${fieldName} must be an array of command objects.` };
    }
    const valid: Array<CommandForField<F>> = [];
    for (let i = 0; i < candidate.length; i++) {
        const item = candidate[i];
        if (!IsPlainObject(item) || typeof item['type'] !== 'string' || item['type'].trim().length === 0) {
            return { Error: `${fieldName}[${i}] must be a command object with a non-empty string 'type'.` };
        }
        valid.push(item as unknown as CommandForField<F>);
    }
    return { Commands: valid };
}

/**
 * Builds the `emit_ui_commands` inline control tool so agents with `Terminal: 'text'` or
 * intermediate turns needing UI refreshes/notifications can emit commands natively.
 */
export function BuildEmitUICommandsTool(
    queueCommands: (actionable: ActionableCommand[], automatic: AutomaticCommand[]) => string
): AgentToolDefinition {
    return {
        Name: EMIT_UI_COMMANDS_TOOL,
        Description: clip(
            'Queue UI navigation buttons (`actionableCommands`, e.g. `open:resource`, `open:url`, `client:capture-data-snapshot`) ' +
            'and/or automatic UI triggers (`automaticCommands`, e.g. `refresh:data`, `notification`) delivered with your response.',
            MAX_TOOL_DESCRIPTION_LENGTH
        ),
        UsesCircuitBreaker: false,
        InputSchema: {
            type: 'object',
            properties: {
                actionableCommands: {
                    type: 'array',
                    description: 'Clickable buttons/links attached to your response (ActionableCommand[]).',
                    items: { type: 'object' }
                },
                automaticCommands: {
                    type: 'array',
                    description: 'Immediate UI triggers such as data cache refreshes or toast notifications (AutomaticCommand[]).',
                    items: { type: 'object' }
                }
            }
        },
        Execute: async (args: Record<string, unknown>): Promise<AgentToolResult> => {
            const act = ParseCommandArrayArgument(args['actionableCommands'], 'actionableCommands');
            if (act.Error) return { Content: act.Error, IsError: true };
            const auto = ParseCommandArrayArgument(args['automaticCommands'], 'automaticCommands');
            if (auto.Error) return { Content: auto.Error, IsError: true };

            const actionable = (act.Commands ?? []) as ActionableCommand[];
            const automatic = (auto.Commands ?? []) as AutomaticCommand[];
            if (actionable.length === 0 && automatic.length === 0) {
                return {
                    Content: 'emit_ui_commands requires at least one non-empty actionableCommands or automaticCommands entry.',
                    IsError: true,
                };
            }
            return { Content: queueCommands(actionable, automatic), IsError: false };
        }
    };
}
