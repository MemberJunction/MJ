/**
 * loop-exemplar-conformance.test.ts — the shipped exemplars must match the type they teach.
 *
 * Every agent prompt under `metadata/prompts/` shows the model JSON examples of what to emit, and
 * models copy those shapes closely. When an exemplar contradicts `LoopAgentResponse`, the model
 * emits the contradiction and the framework rejects it — which reads as "the model produced a
 * malformed response" when it in fact produced exactly what we asked for. That is the failure
 * class the native-tool-calling plan calls out in §9.4, where a single corrected exemplar moved
 * one agent's malformed rate from ~35% to ~10%.
 *
 * The audit that introduced this file found twenty such defects across eight files, including
 * shapes that could never succeed:
 *   - `nextStep.message` on a Chat step (message is TOP-LEVEL; the runtime forces a Retry without it)
 *   - `"type": "Action"` / `"type": "chat"` — wrong word, wrong case; the dispatcher switches
 *      case-sensitively on the canonical spelling and falls through to Retry
 *   - `action: {name, input}` instead of `actions: [{name, params}]`
 *   - `nextStep: {type: "Success"}` alongside `taskComplete: true` — validation rejects it before
 *      the taskComplete short-circuit is ever reached
 *   - invented keys (`subAgent.payload`, `suggestedResponses`, `finalCode`) that are silently dropped
 *   - JSON that does not parse: a trailing comma, raw newlines inside a string, a `//` comment
 *
 * None of that is catchable by reading a prompt. It is catchable by parsing it, which is what this
 * does. The step-type list comes from {@link LOOP_NEXT_STEP_TYPES}, which is itself compile-time
 * bound to the interface — so adding a step type re-checks every exemplar rather than silently
 * widening what counts as valid.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { dirname, join, relative } from 'path';
import { fileURLToPath } from 'url';
import nunjucks from 'nunjucks';
import { LOOP_NEXT_STEP_TYPES } from '../agent-types/loop-agent-response-type';
import { ASK_USER_TOOL, COMPLETE_TASK_TOOL, PAYLOAD_CHANGE_TOOL, SUB_AGENT_TOOL_PREFIX } from '../native-tools/control-tools';
import {
    ACTIVATE_SKILL_TOOL, EMIT_UI_COMMANDS_TOOL, EXPAND_MESSAGE_TOOL, HANDOFF_CONVERSATION_TOOL,
    RUN_CLIENT_TOOLS_TOOL, RUN_FOREACH_TOOL, RUN_PIPELINE_TOOL, RUN_WHILE_TOOL,
    SUBMIT_PLAN_TOOL, SUBMIT_TASK_GRAPH_TOOL,
} from '../native-tools/loop-control-tools';
import {
    ARTIFACT_TOOL, CONVERSATION_TOOL, DECISION_TOOL, MEMORY_WRITE_TOOL, SCRATCHPAD_TOOL,
} from '../native-tools/framework-tools';
import { type AgentHandoffRequest, FormatValidationErrors, ValidateTaskGraphSpec } from '@memberjunction/ai-core-plus';

const __dirname_ = dirname(fileURLToPath(import.meta.url));
// src/__tests__/ → repo root is 5 levels up (Agents → AI → packages → root).
const REPO_ROOT = join(__dirname_, '../../../../..');
const TEMPLATES_DIR = join(REPO_ROOT, 'metadata/prompts/templates');
const OUTPUT_DIR = join(REPO_ROOT, 'metadata/prompts/output');

/** Top-level fields on `LoopAgentResponse`. Anything else is silently dropped at runtime. */
const TOP_LEVEL_FIELDS = new Set([
    'taskComplete', 'message', 'responseForm', 'actionableCommands', 'automaticCommands',
    'payloadChangeRequest', 'artifactDirective', 'scratchpad', 'artifactToolCalls', 'conversationToolCalls',
    'memoryWrites', 'reasoning', 'confidence', 'nextStep', 'decisions'
]);
const NEXT_STEP_FIELDS = new Set([
    'type', 'actions', 'pipeline', 'messageIndex', 'reason', 'subAgent', 'subAgents',
    'clientTools', 'forEach', 'while', 'skills', 'plan', 'tasks', 'taskGraph', 'handoff', 'finishIf'
]);
const ACTION_FIELDS = new Set(['name', 'params']);
const SUB_AGENT_FIELDS = new Set(['name', 'message', 'templateParameters', 'terminateAfter']);
const HANDOFF_FIELDS = new Set<keyof AgentHandoffRequest>(['agentName', 'brief', 'reason']);
const PAYLOAD_CHANGE_FIELDS = new Set(['newElements', 'updateElements', 'removeElements', 'replaceElements', 'reasoning']);

const VALID_STEP_TYPES = new Set<string>(LOOP_NEXT_STEP_TYPES);
const STEP_TYPES_BY_LOWERCASE = new Map(LOOP_NEXT_STEP_TYPES.map((t) => [t.toLowerCase(), t]));

interface Exemplar {
    /** `path:line` for templates, `path#exampleKey` for the output JSON files. */
    location: string;
    json: string;
}

function walk(dir: string, extension: string): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
            found.push(...walk(full, extension));
        } else if (entry.endsWith(extension)) {
            found.push(full);
        }
    }
    return found;
}

/** Index just past the object starting at `text[start]`, respecting strings and escapes. */
function endOfObject(text: string, start: number): number | null {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const char = text[i];
        if (escaped) {
            escaped = false;
        } else if (char === '\\' && inString) {
            escaped = true;
        } else if (char === '"') {
            inString = !inString;
        } else if (!inString) {
            if (char === '{') {
                depth++;
            } else if (char === '}' && --depth === 0) {
                return i + 1;
            }
        }
    }
    return null;
}

/**
 * Pulls brace-matched objects out of a markdown file.
 *
 * Brace matching rather than fence matching, and blockquote markers stripped first: several
 * exemplars live inside `>` quotes, and several embed a nested ``` fence inside a string value —
 * both of which defeat a naive fence regex, and both of which hid real defects until the audit
 * stopped using one.
 */
function exemplarsInMarkdown(file: string): Exemplar[] {
    const text = readFileSync(file, 'utf8').split('\n').map((line) => line.replace(/^\s*> ?/, '')).join('\n');
    const found: Exemplar[] = [];
    for (const match of text.matchAll(/^\{$/gm)) {
        const start = match.index ?? 0;
        const end = endOfObject(text, start);
        const body = end === null ? null : text.slice(start, end);
        if (body && (body.includes('taskComplete') || body.includes('"nextStep"'))) {
            found.push({ location: `${relative(REPO_ROOT, file)}:${text.slice(0, start).split('\n').length}`, json: body });
        }
    }
    return found;
}

/**
 * `OutputExample` files are either one response or a map of named examples. Both forms are shown
 * to the model verbatim, so both are held to the contract — the wrapper's own `description` keys
 * are the one documented exception.
 */
function exemplarsInOutputFile(file: string): Array<{ location: string; value: Record<string, unknown>; wrapped: boolean }> {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) {
        return [];
    }
    const root = parsed as Record<string, unknown>;
    const shortPath = relative(REPO_ROOT, file);
    const found: Array<{ location: string; value: Record<string, unknown>; wrapped: boolean }> = [];
    if ('taskComplete' in root || 'nextStep' in root) {
        found.push({ location: shortPath, value: root, wrapped: false });
    }
    for (const [key, value] of Object.entries(root)) {
        if (typeof value === 'object' && value !== null && ('taskComplete' in value || 'nextStep' in value)) {
            found.push({ location: `${shortPath}#${key}`, value: value as Record<string, unknown>, wrapped: true });
        }
    }
    return found;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Every way one exemplar can contradict `LoopAgentResponse`, as human-readable strings. */
function conformanceProblems(response: Record<string, unknown>, allowDescription: boolean): string[] {
    const problems: string[] = [];
    const unknownKeys = Object.keys(response).filter((k) => !TOP_LEVEL_FIELDS.has(k) && !(allowDescription && k === 'description'));
    for (const key of unknownKeys) {
        problems.push(`'${key}' is not a LoopAgentResponse field — it is silently dropped`);
    }
    if ('taskComplete' in response && typeof response.taskComplete !== 'boolean') {
        problems.push(`taskComplete must be a boolean, got ${JSON.stringify(response.taskComplete)}`);
    }
    const changeRequest = asRecord(response.payloadChangeRequest);
    for (const key of Object.keys(changeRequest ?? {})) {
        if (!PAYLOAD_CHANGE_FIELDS.has(key)) {
            problems.push(`payloadChangeRequest.${key} is not a change-request operation`);
        }
    }

    const nextStep = asRecord(response.nextStep);
    if (!nextStep) {
        return problems;
    }
    const type = nextStep.type;
    if (typeof type === 'string' && !VALID_STEP_TYPES.has(type)) {
        const canonical = STEP_TYPES_BY_LOWERCASE.get(type.toLowerCase());
        problems.push(canonical
            ? `nextStep.type '${type}' is the wrong case — the dispatcher switches on '${canonical}' and falls through to Retry`
            : `nextStep.type '${type}' is not a step type`);
    }
    for (const key of Object.keys(nextStep)) {
        if (!NEXT_STEP_FIELDS.has(key)) {
            problems.push(`nextStep.${key} is not a nextStep field${key === 'message' ? " — message is TOP-LEVEL, and a Chat step without it forces a Retry" : ''}`);
        }
    }
    const actions = Array.isArray(nextStep.actions) ? nextStep.actions : [];
    for (const action of actions) {
        for (const key of Object.keys(asRecord(action) ?? {})) {
            if (!ACTION_FIELDS.has(key)) {
                problems.push(`nextStep.actions[].${key} is not an action field (expected name/params)`);
            }
        }
    }
    const single = asRecord(nextStep.subAgent);
    const many = (Array.isArray(nextStep.subAgents) ? nextStep.subAgents : []).map(asRecord);
    for (const subAgent of [single, ...many]) {
        for (const key of Object.keys(subAgent ?? {})) {
            if (!SUB_AGENT_FIELDS.has(key)) {
                problems.push(`nextStep.subAgent.${key} is not a sub-agent field — the runtime maps only ${[...SUB_AGENT_FIELDS].join('/')}`);
            }
        }
    }
    const handoff = asRecord(nextStep.handoff);
    for (const key of Object.keys(handoff ?? {})) {
        if (!HANDOFF_FIELDS.has(key as keyof AgentHandoffRequest)) {
            problems.push(`nextStep.handoff.${key} is not a handoff field — expected ${[...HANDOFF_FIELDS].join('/')}`);
        }
    }
    return problems;
}

const templateExemplars = walk(TEMPLATES_DIR, '.md').flatMap(exemplarsInMarkdown);
const outputExemplars = walk(OUTPUT_DIR, '.json').flatMap(exemplarsInOutputFile);

const allParsedExemplars: Array<{ location: string; value: Record<string, unknown> }> = [
    ...templateExemplars.flatMap((e) => {
        try {
            const parsed = asRecord(JSON.parse(e.json));
            return parsed ? [{ location: e.location, value: parsed }] : [];
        } catch {
            return [];
        }
    }),
    ...outputExemplars.map((e) => ({ location: e.location, value: e.value })),
];

const tasksExemplars = allParsedExemplars.filter((e) => asRecord(e.value.nextStep)?.type === 'Tasks');
const handoffExemplars = allParsedExemplars.filter((e) => asRecord(e.value.nextStep)?.type === 'Handoff');

describe('shipped LoopAgentResponse exemplars', () => {
    it('finds exemplars to check — a silent zero would make every assertion below vacuous', () => {
        expect(templateExemplars.length).toBeGreaterThan(50);
        expect(outputExemplars.length).toBeGreaterThan(20);
        expect(tasksExemplars.length).toBeGreaterThanOrEqual(1);
        expect(handoffExemplars.length).toBeGreaterThanOrEqual(1);
    });

    it.each(templateExemplars.map((e) => [e.location, e] as const))('%s is valid JSON', (_location, exemplar) => {
        // A prompt exemplar that does not parse teaches the model to emit JSON that does not parse.
        expect(() => JSON.parse(exemplar.json) as unknown).not.toThrow();
    });

    it.each(templateExemplars.map((e) => [e.location, e] as const))('%s matches LoopAgentResponse', (_location, exemplar) => {
        const parsed = asRecord(JSON.parse(exemplar.json));
        expect(parsed).not.toBeNull();
        expect(conformanceProblems(parsed as Record<string, unknown>, false)).toEqual([]);
    });

    it.each(outputExemplars.map((e) => [e.location, e] as const))('%s matches LoopAgentResponse', (_location, exemplar) => {
        expect(conformanceProblems(exemplar.value, exemplar.wrapped)).toEqual([]);
    });

    it.each(tasksExemplars.map((e) => [e.location, e] as const))('%s Tasks exemplar passes ValidateTaskGraphSpec', (location, exemplar) => {
        const nextStep = asRecord(exemplar.value.nextStep);
        const spec = nextStep?.tasks;
        const result = ValidateTaskGraphSpec(spec);
        const formatted = result.Valid ? '' : `${location}:\n${FormatValidationErrors(result.Errors)}`;
        expect(formatted).toBe('');
    });

    it.each(handoffExemplars.map((e) => [e.location, e] as const))('%s Handoff exemplar has non-empty agentName and brief', (location, exemplar) => {
        const nextStep = asRecord(exemplar.value.nextStep);
        const handoff = asRecord(nextStep?.handoff);
        const problems: string[] = [];
        if (!handoff) {
            problems.push(`${location}: nextStep.handoff is missing or not an object`);
        } else {
            if (typeof handoff.agentName !== 'string' || handoff.agentName.trim().length === 0) {
                problems.push(`${location}: nextStep.handoff.agentName must be a non-empty string`);
            }
            if (typeof handoff.brief !== 'string' || handoff.brief.trim().length === 0) {
                problems.push(`${location}: nextStep.handoff.brief must be a non-empty string`);
            }
        }
        expect(problems).toEqual([]);
    });
});

describe('OutputExample files', () => {
    // AIPromptRunner parses OutputExample and validates the model's output against it. An
    // unparseable one fails EVERY run of a Strict prompt regardless of what the model produced —
    // which is exactly what `database-schema-designer.example.json` did before this audit.
    it.each(walk(OUTPUT_DIR, '.json').map((f) => [relative(REPO_ROOT, f), f] as const))('%s parses', (_short, file) => {
        expect(() => JSON.parse(readFileSync(file, 'utf8')) as unknown).not.toThrow();
    });
});

describe('Loop system prompt — unified implicit-mode control plane matches the code', () => {
    const templatePath = join(TEMPLATES_DIR, 'system/loop-agent-type-system-prompt.template.md');
    const resolveIncludes = (filePath: string): string =>
        readFileSync(filePath, 'utf8').replace(/\{@include\s+([^}]+)\}/g, (_match, rawRelPath: string) =>
            resolveIncludes(join(filePath, '..', rawRelPath.trim()))
        );
    const fullTemplate = resolveIncludes(templatePath);
    const rawTemplate = readFileSync(templatePath, 'utf8');
    const start = rawTemplate.indexOf('{% if _IMPLICIT -%}\n# How You Act');
    const end = rawTemplate.indexOf('{% else -%}\n# Response Format', start);
    const section = start >= 0 && end > start ? rawTemplate.slice(start, end) : '';
    const env = new nunjucks.Environment(null, { autoescape: false, throwOnUndefined: false, trimBlocks: false, lstripBlocks: false });
    const renderedImplicit = env.renderString(fullTemplate, {
        agentName: 'Implicit Agent',
        agentDescription: 'Unified implicit control plane test.',
        agentSpecificPrompt: 'Execute user tasks reliably.',
        parentAgentName: '',
        actionCount: 2,
        subAgentCount: 1,
        skillCount: 1,
        skillsCatalog: '- Skill A',
        clientToolDetails: '- OpenTab',
        _ARTIFACT_MANIFEST: '[[MANIFEST — envelope]]',
        _ARTIFACT_MANIFEST_NATIVE: '[[MANIFEST — native]]',
        _ARTIFACT_TOOLS: '[[ARTIFACT TOOLS]]',
        _CONVERSATION_TOOLS: '[[CONVERSATION TOOLS — envelope]]',
        _CONVERSATION_TOOLS_NATIVE: '[[CONVERSATION TOOLS — native]]',
        _PIPELINE_TOOLS: '[[PIPELINE TOOLS — envelope]]',
        _PIPELINE_TOOLS_NATIVE: '[[PIPELINE TOOLS — native]]',
        _MEMORY_WRITES_ENABLED: true,
        _ARTIFACTS_ENABLED: true,
        _NATIVE_TOOL_CALLING: true,
        _NATIVE_CONTROL_FLOW: 'implicit',
        _NATIVE_CONTROL: { Terminal: 'tool', PayloadChangeTool: true, AskUser: true },
        planModeActive: true,
        planApproved: false,
        __agentTypePromptParams: {
            includeResponseTypeDefinition: { tasks: true, handoff: true },
        },
    });

    it('has a unified # How You Act section covering _IMPLICIT', () => { expect(section.length).toBeGreaterThan(500); });
    it('names all control, framework, and Loop step-transition tools the code exports', () => {
        for (const tool of [
            ASK_USER_TOOL, PAYLOAD_CHANGE_TOOL, COMPLETE_TASK_TOOL,
            SCRATCHPAD_TOOL, MEMORY_WRITE_TOOL, ARTIFACT_TOOL, CONVERSATION_TOOL, DECISION_TOOL,
            ACTIVATE_SKILL_TOOL, SUBMIT_PLAN_TOOL, RUN_FOREACH_TOOL, RUN_WHILE_TOOL,
            RUN_PIPELINE_TOOL, SUBMIT_TASK_GRAPH_TOOL, HANDOFF_CONVERSATION_TOOL,
            RUN_CLIENT_TOOLS_TOOL, EXPAND_MESSAGE_TOOL, EMIT_UI_COMMANDS_TOOL,
        ]) {
            expect(section).toContain(`\`${tool}\``);
            expect(renderedImplicit).toContain(`\`${tool}\``);
        }
        expect(section).toContain(SUB_AGENT_TOOL_PREFIX);
    });
    it('tells the model plain text ends the turn', () => { expect(renderedImplicit).toMatch(/plain text/i); });
    it('tells the model complete_task stores the result and finishes in one call', () => {
        expect(renderedImplicit).toContain(`\`${COMPLETE_TASK_TOOL}\``);
        expect(renderedImplicit).toMatch(/Inline write tools .* may share this turn, but finish all Actions, sub-agents, step-transition tools, and read tools first/i);
    });
    it('tells the model not to ask when a sub-agent or Action can supply the answer', () => {
        expect(renderedImplicit).toMatch(/never for work a sub-agent or an Action can do/i);
    });
    it('rendered _IMPLICIT prompt eliminates the JSON envelope entirely (no LoopAgentResponse, taskComplete, nextStep, or finishIf instructions)', () => {
        for (const forbidden of ['LoopAgentResponse', '"taskComplete"', '"nextStep"', 'type: "Sub-Agent"', 'type: "Chat"', '## Finishing after an action or sub-agent', 'nextStep.finishIf']) {
            expect(renderedImplicit, forbidden).not.toContain(forbidden);
        }
        expect(renderedImplicit).toContain('[[PIPELINE TOOLS — native]]');
        expect(renderedImplicit).not.toContain('[[PIPELINE TOOLS — envelope]]');
    });
    it('drops Sub-Agent and Chat from the nextStep.type union in implicit mode', () => {
        expect(rawTemplate).toContain("{% if _NATIVE_CONTROL_FLOW != 'implicit' %}'Sub-Agent' | 'Chat' | {% endif %}");
    });
});

describe('Sage prompt template — Handoff teaching gated on includeResponseTypeDefinition.handoff', () => {
    const sageTemplatePath = join(TEMPLATES_DIR, 'sage/sage.template.md');
    const resolveIncludes = (filePath: string): string =>
        readFileSync(filePath, 'utf8').replace(/\{@include\s+([^}]+)\}/g, (_match, rawRelPath: string) =>
            resolveIncludes(join(filePath, '..', rawRelPath.trim()))
        );
    const sageTemplate = resolveIncludes(sageTemplatePath);
    const env = new nunjucks.Environment(null, { autoescape: false, throwOnUndefined: false, trimBlocks: false, lstripBlocks: false });

    it('renders Handoff teaching when includeResponseTypeDefinition.handoff is true', () => {
        const rendered = env.renderString(sageTemplate, {
            __agentTypePromptParams: {
                includeResponseTypeDefinition: { handoff: true },
            },
        });
        expect(rendered).toContain("#### Handoff (Default for Single-Agent Specialized Work)");
        expect(rendered).toContain('"type": "Handoff"');
        expect(rendered).toContain("Your own sub-agents (Workflow Planner, Form Builder) are called with `nextStep.type = 'Sub-Agent'`, never `Handoff`.");
        expect(rendered).toContain("call the **Workflow Planner** sub-agent (`Sub-Agent`)");
        expect(rendered).toContain("**call the Form Builder sub-agent (`Sub-Agent`)**");
    });

    it('renders no Handoff text and keeps the Tasks path when includeResponseTypeDefinition.handoff is false or withheld', () => {
        for (const data of [
            { __agentTypePromptParams: { includeResponseTypeDefinition: { handoff: false } } },
            {},
        ]) {
            const rendered = env.renderString(sageTemplate, data);
            expect(rendered).not.toMatch(/handoff/i);
            expect(rendered).not.toMatch(/hand off/i);
            expect(rendered).not.toMatch(/handing off/i);
            expect(rendered).toContain("#### Delegating with `Tasks` (v2 Shape Only)");
            expect(rendered).toContain('"type": "Tasks"');
            expect(rendered).toContain("Your own sub-agents (Workflow Planner, Form Builder) are called with `nextStep.type = 'Sub-Agent'`, never `Tasks`.");
            expect(rendered).toContain("call the **Workflow Planner** sub-agent (`Sub-Agent`)");
            expect(rendered).toContain("**call the Form Builder sub-agent (`Sub-Agent`)**");
        }
    });
});

