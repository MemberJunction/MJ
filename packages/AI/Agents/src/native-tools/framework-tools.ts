/**
 * @fileoverview The framework's own capabilities as native tools, for the native-only control
 * plane (`NativeControl.NativeOnly`).
 *
 * Under the hybrid prompt the scratchpad, durable memory, artifact tools, conversation-history
 * tools and decisions are fields of the JSON envelope. A turn that calls a tool skips envelope
 * parsing, so a model that is calling tools cannot use any of them on that turn, and it is taught
 * two protocols at once. Native-only mode declares each enabled capability as a tool instead, and
 * every call is answered by its own tool result on the same turn.
 *
 * The tools are built on the agent-tool contract ({@link AgentToolDefinition}); the agent supplies
 * the capability behind each through {@link FrameworkToolHost}.
 * @module @memberjunction/ai-agents
 */
import type {
    AgentDecisionRequest,
    AgentScratchpad,
    AgentTask,
    ArtifactJsonValue,
    ArtifactToolArgs,
    ScratchpadDataChanges,
} from '@memberjunction/ai-core-plus';
import type { AgentToolDefinition, AgentToolResult } from './agent-tools';
import { DeriveFallbackTaskTitle } from '../ScratchpadManager';
import { IsUnsafeObjectKey, StripUnsafeObjectKeys } from '../unsafe-object-keys';

export const SCRATCHPAD_TOOL = 'scratchpad_write';
export const MEMORY_WRITE_TOOL = 'memory_write';
export const ARTIFACT_TOOL = 'artifact_tool';
export const CONVERSATION_TOOL = 'conversation_tool';
export const DECISION_TOOL = 'ask_decisions';
/** Every framework tool name — reserved, like the control tools. */
export const FRAMEWORK_TOOL_NAMES: readonly string[] = [SCRATCHPAD_TOOL, MEMORY_WRITE_TOOL, ARTIFACT_TOOL, CONVERSATION_TOOL, DECISION_TOOL];

/** Which framework capabilities this turn offers. */
export interface FrameworkToolAvailability {
    Scratchpad: boolean;
    MemoryWrites: boolean;
    ArtifactTools: boolean;
    ConversationTools: boolean;
    Decisions: boolean;
}

/** The capabilities behind the framework tools, supplied by the running agent. Each returns the text the model reads. */
export interface FrameworkToolHost {
    ApplyScratchpad(changes: AgentScratchpad): string;
    /** Optional accessor for the current scratchpad task list so status-only upserts can preserve existing titles. */
    GetScratchpadTasks?(): readonly AgentTask[];
    WriteMemory(note: string, type: 'Preference' | 'Context', scopeHint: 'user' | 'agent' | undefined): Promise<AgentToolResult>;
    RunArtifactTool(artifactId: string, tool: string, input: ArtifactToolArgs): Promise<AgentToolResult>;
    RunConversationTool(tool: string, input: ArtifactToolArgs): Promise<AgentToolResult>;
    RunDecisions(requests: AgentDecisionRequest[], payload: object): Promise<AgentToolResult>;
}

const isRecord = (value: ArtifactJsonValue | object | null | undefined): value is ArtifactToolArgs =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (Content: string): AgentToolResult => ({ Content, IsError: true });

function scratchpadTool(host: FrameworkToolHost): AgentToolDefinition {
    return {
        Name: SCRATCHPAD_TOOL,
        Description: 'Write to your private scratchpad (`notes`, `taskList`, and structured working `data` readable as `scratchpad.<key>` in ForEach/While/Decisions). '
            + 'On any multi-step workflow (2+ actions, sub-agents, or analysis stages), proactively call this in parallel alongside your first Action/Sub-Agent call to create a `taskList` '
            + 'and update task statuses (`in_progress` -> `completed`) alongside subsequent tool calls (including `complete_task` or `ask_user`). '
            + 'Keep notes lean; store intermediate IDs/arrays in `data` instead of polluting `payload`. Persists across turns and is never shared or emitted as an artifact.',
        InputSchema: {
            type: 'object',
            properties: {
                notes: { type: 'string', description: 'Replaces your notes. Omit to leave them as they are.' },
                taskList: {
                    type: 'object',
                    description: 'Task changes: `upsert` adds or updates tasks by id; `remove` deletes tasks by id.',
                    properties: {
                        upsert: {
                            type: 'array',
                            items: {
                                type: 'object',
                                properties: {
                                    id: { type: 'string' },
                                    title: {
                                        type: 'string',
                                        description: 'Brief task title. Required for new tasks unless notes is provided; optional when updating an existing task id.'
                                    },
                                    status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'blocked'] },
                                    notes: { type: 'string' }
                                },
                                required: ['id', 'status']
                            }
                        },
                        remove: { type: 'array', items: { type: 'string' } }
                    }
                },
                data: {
                    type: 'object',
                    description: 'Structured key-value working data (`set`, `replace`, `remove`) readable via `scratchpad.<key>` in ForEach/While/Decisions.',
                    properties: {
                        set: { type: 'object', description: 'Merge/set top-level keys in working data.' },
                        replace: { type: 'object', description: 'Replace the entire working data object before `set`/`remove`.' },
                        remove: { type: 'array', items: { type: 'string' }, description: 'Delete top-level keys from working data.' }
                    }
                }
            }
        },
        Execute: async (args: ArtifactToolArgs) => {
            const existingTasks = host.GetScratchpadTasks ? host.GetScratchpadTasks() : [];
            const changes = readScratchpadChanges(args, existingTasks);
            return typeof changes === 'string' ? fail(changes) : { Content: host.ApplyScratchpad(changes), IsError: false };
        }
    };
}

const TASK_STATUSES: readonly string[] = ['pending', 'in_progress', 'completed', 'blocked'];

/** Resolves the title for a `taskList.upsert` entry from explicit `title`, existing task title, or fallback `notes`. */
function resolveTaskTitle(
    raw: ArtifactToolArgs,
    id: string,
    existingTitleById: ReadonlyMap<string, string>
): string | undefined {
    if (raw.title !== undefined && typeof raw.title !== 'string') {
        return undefined;
    }
    if (typeof raw.title === 'string' && raw.title.trim().length > 0) {
        return raw.title;
    }
    const existingTitle = existingTitleById.get(id);
    if (existingTitle) {
        return existingTitle;
    }
    if (typeof raw.notes === 'string' && raw.notes.trim().length > 0) {
        return DeriveFallbackTaskTitle(raw.notes);
    }
    return undefined;
}

/** One task from `taskList.upsert`, or undefined when it lacks an id, a known status, or a resolvable title. */
function readTask(
    raw: ArtifactJsonValue | undefined,
    existingTitleById: Map<string, string>
): AgentTask | undefined {
    if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim() || typeof raw.status !== 'string') {
        return undefined;
    }
    const status = TASK_STATUSES.find((s) => s === raw.status) as AgentTask['status'] | undefined;
    if (!status) {
        return undefined;
    }
    const title = resolveTaskTitle(raw, raw.id, existingTitleById);
    if (!title) {
        return undefined;
    }
    existingTitleById.set(raw.id, title);
    return { id: raw.id, title, status, ...(typeof raw.notes === 'string' ? { notes: raw.notes } : {}) };
}

/** Validates and strips unsafe prototype keys from a `data.replace` or `data.set` object. */
function readScratchpadDataObject(
    raw: ArtifactJsonValue | undefined,
    fieldName: string
): Record<string, unknown> | string {
    if (!isRecord(raw)) {
        return `scratchpad_write.data.${fieldName} must be a plain JSON object.`;
    }
    const sanitized: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(raw)) {
        if (IsUnsafeObjectKey(key)) {
            return `scratchpad_write.data.${fieldName} cannot modify reserved prototype key '${key}'.`;
        }
        const copy = val !== null && typeof val === 'object' ? JSON.parse(JSON.stringify(val)) as unknown : val;
        StripUnsafeObjectKeys(copy);
        sanitized[key] = copy;
    }
    return sanitized;
}

/** Validates `scratchpad_write.data` (`set`, `replace`, `remove`) or returns a concise validation error string. */
function readScratchpadDataChanges(rawData: ArtifactJsonValue | undefined): ScratchpadDataChanges | string {
    if (!isRecord(rawData)) {
        return 'scratchpad_write.data must be an object with optional replace, set, or remove fields.';
    }
    const out: ScratchpadDataChanges = {};
    if (rawData.replace !== undefined) {
        const replaceObj = readScratchpadDataObject(rawData.replace, 'replace');
        if (typeof replaceObj === 'string') return replaceObj;
        out.replace = replaceObj;
    }
    if (rawData.set !== undefined) {
        const setObj = readScratchpadDataObject(rawData.set, 'set');
        if (typeof setObj === 'string') return setObj;
        out.set = setObj;
    }
    if (rawData.remove !== undefined) {
        if (!Array.isArray(rawData.remove) || !rawData.remove.every((k): k is string => typeof k === 'string')) {
            return 'scratchpad_write.data.remove must be an array of key strings.';
        }
        const unsafeKey = rawData.remove.find((k) => IsUnsafeObjectKey(k));
        if (unsafeKey) {
            return `scratchpad_write.data.remove cannot target reserved prototype key '${unsafeKey}'.`;
        }
        out.remove = [...rawData.remove];
    }
    return out;
}

/** The scratchpad changes in a call's arguments, or a message saying what is wrong with them. */
function readScratchpadChanges(
    args: ArtifactToolArgs,
    existingTasks: readonly AgentTask[] = []
): AgentScratchpad | string {
    if (args.notes !== undefined && typeof args.notes !== 'string') {
        return 'scratchpad_write.notes must be a string.';
    }
    const list = isRecord(args.taskList) ? args.taskList : {};
    const remove = Array.isArray(list.remove) ? list.remove.filter((id): id is string => typeof id === 'string') : [];
    const removedIds = new Set(remove);
    const existingTitleById = new Map<string, string>();
    for (const task of existingTasks) {
        if (task.id && task.title && !removedIds.has(task.id)) {
            existingTitleById.set(task.id, task.title);
        }
    }
    const upsertRaw = Array.isArray(list.upsert) ? list.upsert : [];
    const upsert = upsertRaw.map((item) => readTask(item, existingTitleById));
    if (upsert.some((t) => t === undefined)) {
        return "Every task in taskList.upsert needs an id, a status of 'pending', 'in_progress', 'completed' or 'blocked', and a title (or notes for a new task; title may be omitted when updating an existing task id).";
    }
    let dataChanges: ScratchpadDataChanges | undefined;
    if (args.data !== undefined) {
        const parsed = readScratchpadDataChanges(args.data);
        if (typeof parsed === 'string') return parsed;
        if (parsed.replace !== undefined || parsed.set !== undefined || parsed.remove !== undefined) {
            dataChanges = parsed;
        }
    }
    return {
        ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
        ...(upsert.length || remove.length ? { taskList: { upsert: upsert as AgentTask[], remove } } : {}),
        ...(dataChanges ? { data: dataChanges } : {})
    };
}

function memoryTool(host: FrameworkToolHost): AgentToolDefinition {
    return {
        Name: MEMORY_WRITE_TOOL,
        Description: 'Record one durable memory that persists across runs: an atomic, third-person fact such as "User prefers bar charts over pie charts." '
            + 'Call this the moment the user states a lasting preference or fact. Not for task state (use the scratchpad) and not for instructions.',
        InputSchema: {
            type: 'object',
            properties: {
                note: { type: 'string', description: 'The fact, as one declarative sentence.' },
                type: { type: 'string', enum: ['Preference', 'Context'], description: 'Preference: likes, dislikes, choices. Context: situational facts.' },
                scopeHint: { type: 'string', enum: ['user', 'agent'], description: "Optional. 'agent' stores it without tying it to the current user." }
            },
            required: ['note', 'type']
        },
        Execute: async (args: ArtifactToolArgs) => {
            const type = args.type === 'Preference' || args.type === 'Context' ? args.type : undefined;
            if (typeof args.note !== 'string' || !args.note.trim() || !type) {
                return fail("memory_write needs a non-empty note and a type of 'Preference' or 'Context'.");
            }
            const scope = args.scopeHint === 'user' || args.scopeHint === 'agent' ? args.scopeHint : undefined;
            return host.WriteMemory(args.note, type, scope);
        }
    };
}

const WORKSPACE_ARTIFACT_TOOLS: ReadonlySet<string> = new Set([
    'create_artifact',
    'create_workflow_draft',
    'open_artifact',
    'list_workspace_artifacts',
    'create_synthesized_artifact',
    'refresh_and_snapshot_artifact',
]);

function artifactTool(host: FrameworkToolHost): AgentToolDefinition {
    return {
        Name: ARTIFACT_TOOL,
        Description: 'Run one artifact or workspace tool (for example `create_artifact`, `open_artifact`, `list_workspace_artifacts`, `create_synthesized_artifact`, `refresh_and_snapshot_artifact`, or a domain tool like `upsert_live_table` / `write_cells` / `insert_block_after` / `add_slide` on an artifact in Available Artifacts). Call with `tool`, optional `artifactId` (A, B, … — required for domain tools, optional for workspace tools), and `input`.',
        InputSchema: {
            type: 'object',
            properties: {
                artifactId: { type: 'string', description: 'The artifact alpha ID from Available Artifacts (such as "A"), or "workspace" / omitted for workspace-level tools like `create_artifact`.' },
                tool: { type: 'string', description: 'The artifact or workspace tool to run, as listed under Artifact Tools.' },
                input: { type: 'object', description: "The tool's input parameters." }
            },
            required: ['tool']
        },
        Execute: async (args: ArtifactToolArgs) => {
            if (typeof args.tool !== 'string' || !args.tool.trim()) {
                return fail('artifact_tool needs a tool name.');
            }
            const toolName = args.tool.trim();
            const hasExplicitArtifactId = typeof args.artifactId === 'string' && args.artifactId.trim().length > 0;
            if (!hasExplicitArtifactId && !WORKSPACE_ARTIFACT_TOOLS.has(toolName)) {
                return fail('artifact_tool needs an artifactId for domain tools (or use a workspace tool: create_artifact, open_artifact, list_workspace_artifacts, create_synthesized_artifact).');
            }
            const artifactId = hasExplicitArtifactId ? (args.artifactId as string).trim() : 'workspace';
            return host.RunArtifactTool(artifactId, toolName, isRecord(args.input) ? args.input : {});
        }
    };
}

function conversationTool(host: FrameworkToolHost): AgentToolDefinition {
    return {
        Name: CONVERSATION_TOOL,
        Description: 'Read stored conversation history: page exact messages back in by sequence number, search the history, or summarize a range. '
            + 'Call this when you need exact wording, identifiers or numbers that a summary may have lost.',
        InputSchema: {
            type: 'object',
            properties: {
                tool: { type: 'string', enum: ['getMessageBySequence', 'getMessagesByRange', 'searchConversation', 'summarizeRange'] },
                input: { type: 'object', description: 'The input for that tool, as listed under Conversation History Tools.' }
            },
            required: ['tool', 'input']
        },
        Execute: async (args: ArtifactToolArgs) => {
            if (typeof args.tool !== 'string') {
                return fail('conversation_tool needs a tool name.');
            }
            return host.RunConversationTool(args.tool, isRecord(args.input) ? args.input : {});
        }
    };
}

function decisionTool(host: FrameworkToolHost): AgentToolDefinition {
    return {
        Name: DECISION_TOOL,
        Description: 'Ask typed decision questions (Likelihood, Choice, Score) answered by a fast decision model; the answers are returned to you on this turn. '
            + 'Call this for classification, triage, relevance or threshold judgments over a small answer space — not for writing or open-ended reasoning.',
        InputSchema: {
            type: 'object',
            properties: {
                decisions: {
                    type: 'array',
                    description: 'Decision requests, the same shape as described under Decisions.',
                    items: { type: 'object' }
                }
            },
            required: ['decisions']
        },
        Execute: async (args, context) => {
            if (!Array.isArray(args.decisions) || args.decisions.length === 0) {
                return fail('ask_decisions needs a non-empty decisions array.');
            }
            return host.RunDecisions(args.decisions as AgentDecisionRequest[], context.CurrentPayload);
        }
    };
}

/**
 * The framework tools this turn offers, in a fixed order.
 *
 * @param host The capabilities behind the tools
 * @param availability Which capabilities are enabled for this agent and turn
 */
export function BuildFrameworkTools(host: FrameworkToolHost, availability: FrameworkToolAvailability): AgentToolDefinition[] {
    const tools: AgentToolDefinition[] = [];
    if (availability.Scratchpad) tools.push(scratchpadTool(host));
    if (availability.MemoryWrites) tools.push(memoryTool(host));
    if (availability.ArtifactTools) tools.push(artifactTool(host));
    if (availability.ConversationTools) tools.push(conversationTool(host));
    if (availability.Decisions) tools.push(decisionTool(host));
    return tools;
}
