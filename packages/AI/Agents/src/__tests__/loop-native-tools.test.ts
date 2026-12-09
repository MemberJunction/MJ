import { describe, it, expect, vi } from 'vitest';
import { LoopAgentType } from '../agent-types/loop-agent-type';
import type { ActionToolBinding } from '../native-tools/action-tool-builder';
import type { NativeToolBinding } from '../native-tools/control-tools';
import { BuildNativeToolSet } from '../native-tools/control-tools';
import { BuildActionToolSet } from '../native-tools/action-tool-builder';
import { BuildFrameworkTools, type FrameworkToolAvailability, type FrameworkToolHost } from '../native-tools/framework-tools';
import { ScratchpadManager } from '../ScratchpadManager';
import { BuildEmitUICommandsTool, BuildLoopControlTools, type LoopControlToolAvailability } from '../native-tools/loop-control-tools';
import { DEFAULT_NATIVE_CONTROL_CONFIG } from '../native-tools/native-control-config';
import { RecordToolCallingDecision, type ToolCallingMode } from '@memberjunction/ai-prompts';
import { CHAT_FINISH_REASON_MALFORMED_TOOL_CALL, type ChatResult } from '@memberjunction/ai';
import type { ActionableCommand, AgentChatMessage, AIPromptRunResult, AutomaticCommand, BaseAgentNextStep, ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import { BuildAssistantToolCallTurn } from '../native-tools/tool-result-turns';
import { AnswerNativeStepToolCall, DeliverPipelineResult, DrainQueuedCommands } from '../helpers/actions/NativeStepToolAnswer';
import { AgentRelatedSubAgentAndTaskGraphHelper } from '../helpers/subagents/AgentRelatedSubAgentAndTaskGraphHelper';
import { AgentStepExecutionHelper } from '../helpers/steps/AgentStepExecutionHelper';
import { RetryStepHandler } from '../helpers/steps/BuiltInAgentStepHandlers';
import { AgentActionExecutionHelper } from '../helpers/actions/AgentActionExecutionHelper';
import { AgentNativeToolsAndPrefixCacheHelper } from '../helpers/prompt/AgentNativeToolsAndPrefixCacheHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

/** Reaches the protected helper without executing a loop. */
class Probe extends LoopAgentType {
    public Call(
        result: AIPromptRunResult,
        bindings?: ReadonlyMap<string, NativeToolBinding>,
        relaxedTurnShapes = false,
        params?: ExecuteAgentParams
    ): BaseAgentNextStep | null {
        return this.nextStepFromNativeToolCalls(result, bindings, relaxedTurnShapes, params);
    }
}

const resultWithCalls = (calls: Array<{ name: string; arguments?: Record<string, unknown> }> | undefined): AIPromptRunResult =>
    ({ success: true, chatResult: { data: { choices: [{ message: { toolCalls: calls } }] } } } as unknown as AIPromptRunResult);

const binding = (toolName: string, actionName: string): ActionToolBinding =>
    ({ kind: 'action', toolName, action: { Name: actionName }, tool: { name: toolName, inputSchema: {} }, params: [] } as unknown as ActionToolBinding);

const bindings = new Map([['run_ad_hoc_query', binding('run_ad_hoc_query', 'Run Ad-hoc Query')]]);

describe('LoopAgentType — native tool calls as an Actions step (plan §8.1)', () => {
    it('returns null when the turn had no tool calls, so the envelope path runs', () => {
        expect(new Probe().Call(resultWithCalls(undefined), bindings)).toBeNull();
        expect(new Probe().Call(resultWithCalls([]), bindings)).toBeNull();
    });

    it('maps a tool call to an Actions step under the ACTION name, not the tool name', () => {
        // Downstream dispatch resolves by Action name; handing back 'run_ad_hoc_query' would
        // resolve to nothing.
        const step = new Probe().Call(
            resultWithCalls([{ name: 'run_ad_hoc_query', arguments: { Query: 'SELECT 1' } }]), bindings);
        expect(step?.step).toBe('Actions');
        expect(step?.terminate).toBe(false);
        expect(step?.actions).toEqual([{ name: 'Run Ad-hoc Query', params: { Query: 'SELECT 1' } }]);
    });

    it('carries several calls from one turn', () => {
        const two = new Map(bindings);
        two.set('get_weather', binding('get_weather', 'Get Weather'));
        const step = new Probe().Call(resultWithCalls([
            { name: 'run_ad_hoc_query', arguments: {} }, { name: 'get_weather', arguments: { city: 'Paris' } }
        ]), two);
        expect(step?.actions?.map((a) => a.name)).toEqual(['Run Ad-hoc Query', 'Get Weather']);
    });

    it('decodes a Simple Object argument the model sent as a JSON string before the Action sees it', () => {
        const withObjectParam = new Map([['test_sql_statement', {
            kind: 'action', toolName: 'test_sql_statement', action: { Name: 'Test SQL Statement' },
            tool: { name: 'test_sql_statement', inputSchema: {} },
            params: [{ Name: 'Parameters', ValueType: 'Simple Object', IsArray: false }]
        } as unknown as ActionToolBinding]]);
        const step = new Probe().Call(
            resultWithCalls([{ name: 'test_sql_statement', arguments: { SQL: 'SELECT 1', Parameters: '{"TopCount": 10}' } }]), withObjectParam);
        expect(step?.actions?.[0].params).toEqual({ SQL: 'SELECT 1', Parameters: { TopCount: 10 } });
    });

    it('defaults missing arguments to an empty params object', () => {
        const step = new Probe().Call(resultWithCalls([{ name: 'run_ad_hoc_query' }]), bindings);
        expect(step?.actions?.[0].params).toEqual({});
    });

    it('retries — never silently drops — a call naming an undeclared tool', () => {
        // Cerebras is documented to do this; measurement put it at ~1 forced call in 6 naming a
        // different tool. Silence would look like a hang.
        const step = new Probe().Call(resultWithCalls([{ name: 'not_a_tool' }]), bindings);
        expect(step?.step).toBe('Retry');
        // createRetryStep carries corrective feedback in errorMessage, as the envelope-parse retry does.
        expect(step?.errorMessage).toContain('not_a_tool');
    });

    it('retries when tool calls arrive on a turn that declared no tools', () => {
        const step = new Probe().Call(resultWithCalls([{ name: 'anything' }]), undefined);
        expect(step?.step).toBe('Retry');
    });
});

// ---------------------------------------------------------------------------------------------
// Implicit control flow — one test per row of the turn-reading table.
// ---------------------------------------------------------------------------------------------
const resultWith = (calls: Array<{ name: string; arguments?: Record<string, unknown> }> | undefined, mode: string = 'Native', text = '', opts: { toolResults?: boolean } = {}): AIPromptRunResult => {
    const withIds = calls?.map((c, i) => ({ id: `call_${i}`, ...c }));
    const chatResult = { data: { choices: [{ message: { toolCalls: withIds, content: text } }] } } as unknown as ChatResult;
    // The runner tags the chat result with its decision; the loop reads `toolResults` back from it.
    RecordToolCallingDecision(chatResult, { useNativeTools: mode !== 'Envelope', mode: mode as ToolCallingMode, controlFlow: mode === 'NativeImplicit' ? 'implicit' : 'envelope', toolResults: opts.toolResults === true });
    return { success: true, result: text, rawResult: text, promptRun: { ToolCallingMode: mode }, chatResult } as unknown as AIPromptRunResult;
};
const actionBinding = (toolName: string, actionName: string): NativeToolBinding =>
    ({ kind: 'action', toolName, action: { Name: actionName }, tool: { name: toolName, inputSchema: {} }, params: [] } as unknown as NativeToolBinding);
const subAgentBinding = (toolName: string, agentName: string): NativeToolBinding =>
    ({ kind: 'subAgent', toolName, agent: { Name: agentName }, tool: { name: toolName, inputSchema: {} } } as unknown as NativeToolBinding);
const full = new Map<string, NativeToolBinding>([
    ['run_ad_hoc_query', actionBinding('run_ad_hoc_query', 'Run Ad-hoc Query')],
    ['delegate_to_query_strategist', subAgentBinding('delegate_to_query_strategist', 'Query Strategist')],
    ['delegate_to_editor_agent', subAgentBinding('delegate_to_editor_agent', 'Editor Agent')],
    ['payload_change_request', { kind: 'payloadChange', toolName: 'payload_change_request', tool: { name: 'payload_change_request', inputSchema: {} } } as NativeToolBinding],
    ['ask_user', { kind: 'askUser', toolName: 'ask_user', tool: { name: 'ask_user', inputSchema: {} } } as NativeToolBinding],
    ['complete_task', { kind: 'complete', toolName: 'complete_task', tool: { name: 'complete_task', inputSchema: {} } } as NativeToolBinding]
]);

describe('LoopAgentType — implicit control flow routing (spec §2.1)', () => {
    const P = () => new Probe();
    it('ask_user alone → Chat, terminate, with the message', () => {
        const step = P().Call(resultWith([{ name: 'ask_user', arguments: { message: 'Which entity?' } }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Chat', terminate: true, message: 'Which entity?' });
    });
    it('ask_user with a responseForm → Chat carrying the form (results §16.7)', () => {
        const form = { title: 'Next step', questions: [{ id: 'nextAction', label: 'What next?', type: { type: 'buttongroup', options: [{ value: 'a', label: 'A' }] } }] };
        const step = P().Call(resultWith([{ name: 'ask_user', arguments: { message: 'Pick one', responseForm: form } }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Chat', terminate: true, message: 'Pick one', responseForm: form });
    });
    it('ask_user with a malformed responseForm (no questions) → Retry naming the rule', () => {
        const step = P().Call(resultWith([{ name: 'ask_user', arguments: { message: 'Pick one', responseForm: { title: 'x' } } }], 'NativeImplicit'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/responseForm/);
    });
    it('ask_user without a message → Retry', () => {
        expect(P().Call(resultWith([{ name: 'ask_user', arguments: {} }], 'NativeImplicit'), full)?.step).toBe('Retry');
    });
    it('ask_user with an Action → Retry: ask_user must be the only call on its turn', () => {
        const step = P().Call(resultWith([{ name: 'ask_user', arguments: { message: 'x' } }, { name: 'run_ad_hoc_query', arguments: {} }], 'NativeImplicit'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/ask_user must be the only call/);
        expect(step?.actions).toBeUndefined();
    });
    it('ask_user with a payload write → Retry, and the write is not applied', () => {
        const step = P().Call(resultWith([{ name: 'payload_change_request', arguments: { newElements: { a: 1 } } }, { name: 'ask_user', arguments: { message: 'x' } }], 'NativeImplicit'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/ask_user must be the only call/);
        expect(step?.payloadChangeRequest).toBeUndefined();
        expect(step?.agentToolCalls).toBeUndefined();
    });
    it('two ask_user calls → Retry', () => {
        const step = P().Call(resultWith([{ name: 'ask_user', arguments: { message: 'x' } }, { name: 'ask_user', arguments: { message: 'y' } }], 'NativeImplicit'), full);
        expect(step?.errorMessage).toMatch(/ask_user must be the only call/);
    });
    it('one sub-agent tool → Sub-Agent step with subAgent, terminateAfter defaulting false', () => {
        const step = P().Call(resultWith([{ name: 'delegate_to_query_strategist', arguments: { message: 'Plan it' } }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Sub-Agent', terminate: false, subAgent: { name: 'Query Strategist', message: 'Plan it', terminateAfter: false } });
        expect(step?.subAgents).toBeUndefined();
    });
    it('several sub-agent tools → parallel subAgents[]', () => {
        const step = P().Call(resultWith([
            { name: 'delegate_to_query_strategist', arguments: { message: 'a', terminateAfter: true } },
            { name: 'delegate_to_editor_agent', arguments: { message: 'b' } }], 'NativeImplicit'), full);
        expect(step?.subAgents?.map((s) => [s.name, s.terminateAfter])).toEqual([['Query Strategist', true], ['Editor Agent', false]]);
    });
    it('sub-agent tool call with resumeRunId copies resumeRunId onto AgentSubAgentRequest when non-empty string', () => {
        const step = P().Call(resultWith([
            {
                name: 'delegate_to_query_strategist',
                arguments: { message: 'Use table Users', resumeRunId: '33333333-4444-4555-8666-777777777777' }
            }
        ], 'NativeImplicit'), full);
        expect(step?.subAgent?.resumeRunId).toBe('33333333-4444-4555-8666-777777777777');
    });
    it('sub-agent + action in one turn → Retry: delegate or act', () => {
        const step = P().Call(resultWith([{ name: 'delegate_to_editor_agent', arguments: { message: 'b' } }, { name: 'run_ad_hoc_query', arguments: {} }], 'NativeImplicit'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/Delegate or act/);
    });
    it('several payload_change_request calls → Retry asking for one combined call', () => {
        const step = P().Call(resultWith([
            { name: 'payload_change_request', arguments: { newElements: { a: 1 } } },
            { name: 'payload_change_request', arguments: { updateElements: { a: 2 } } }
        ], 'NativeImplicit'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/at most once per turn; combine/);
        expect(step?.agentToolCalls).toBeUndefined();
    });
    it('payload_change_request alone → non-terminal Retry carrying the change and an instruction to continue', () => {
        const change = { newElements: { findings: [{ content: 'x' }] } };
        const step = P().Call(resultWith([{ name: 'payload_change_request', arguments: change }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Retry', terminate: false, payloadChangeRequest: change });
        expect(step?.retryInstructions).toMatch(/applied/i);
        expect(step?.errorMessage).toBeUndefined();
    });
    it('action + payload_change_request → Actions step with the change attached (mixed-decision turn)', () => {
        const change = { updateElements: { iterations: 2 } };
        const step = P().Call(resultWith([{ name: 'run_ad_hoc_query', arguments: { Query: 'SELECT 1' } }, { name: 'payload_change_request', arguments: change }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Actions', actions: [{ name: 'Run Ad-hoc Query', params: { Query: 'SELECT 1' } }], payloadChangeRequest: change });
    });
    it('complete_task → terminal Success carrying its payload change, message and call id (one turn, not two)', () => {
        const change = { updateElements: { query: { sql: 'SELECT 1' } } };
        const step = P().Call(resultWith([{ name: 'complete_task', arguments: { message: 'Done.', payloadChangeRequest: change } }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Success', terminate: true, message: 'Done.', payloadChangeRequest: change, payloadToolCallId: 'call_0' });
    });
    it('complete_task without a payload change → Success with no payloadChangeRequest', () => {
        const step = P().Call(resultWith([{ name: 'complete_task', arguments: { message: 'Answered.' } }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Success', message: 'Answered.' });
        expect(step?.payloadChangeRequest).toBeUndefined();
    });
    it('complete_task accepts a payloadChangeRequest the model JSON-encoded', () => {
        const change = { newElements: { a: 1 } };
        const step = P().Call(resultWith([{ name: 'complete_task', arguments: { message: 'x', payloadChangeRequest: JSON.stringify(change) } }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Success', payloadChangeRequest: change });
    });
    it('complete_task repairs a payloadChangeRequest whose layout the model wrote as escapes', () => {
        // Gemini 3.8 Flash on a forced final turn: after a long SQL value the closing braces came
        // as `\n    }\n  }\n}` escapes. Rejecting it turned a finished answer into a failed run.
        const encoded = '{\n  "updateElements": {\n    "query": {\n      "sql": "SELECT 1\\nORDER BY 1"\\n    }\\n  }\\n}';
        const step = P().Call(resultWith([{ name: 'complete_task', arguments: { message: 'Done.', payloadChangeRequest: encoded } }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Success', payloadChangeRequest: { updateElements: { query: { sql: 'SELECT 1\nORDER BY 1' } } } });
    });
    it('complete_task with an unparseable payloadChangeRequest → Retry quoting the parse error', () => {
        const step = P().Call(resultWith([{ name: 'complete_task', arguments: { message: 'x', payloadChangeRequest: '{"updateElements": {"query": }}' } }], 'NativeImplicit'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/payloadChangeRequest must be an object.*Problem: .*JSON/);
    });
    it.each(['', '   ', 'null'])('complete_task with payloadChangeRequest %j → Success, as if it were omitted', (value) => {
        const step = P().Call(resultWith([{ name: 'complete_task', arguments: { message: 'Done.', payloadChangeRequest: value } }], 'NativeImplicit'), full);
        expect(step).toMatchObject({ step: 'Success', message: 'Done.' });
        expect(step?.payloadChangeRequest).toBeUndefined();
    });
    it('complete_task with an unusable payloadChangeRequest → Retry naming the rule', () => {
        const step = P().Call(resultWith([{ name: 'complete_task', arguments: { message: 'x', payloadChangeRequest: 'not json' } }], 'NativeImplicit'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/payloadChangeRequest must be an object/);
    });
    it('complete_task with an Action → Retry: complete_task must be the only call on its turn', () => {
        const step = P().Call(resultWith([{ name: 'complete_task', arguments: { message: 'x' } }, { name: 'run_ad_hoc_query', arguments: {} }], 'NativeImplicit'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/complete_task must be the only call/);
    });
    it('complete_task after a payload write → Retry, and the write is not applied', () => {
        const step = P().Call(resultWith([
            { name: 'payload_change_request', arguments: { newElements: { a: 1 } } },
            { name: 'complete_task', arguments: { message: 'done' } }
        ], 'NativeImplicit'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/complete_task must be the only call/);
        expect(step?.payloadChangeRequest).toBeUndefined();
    });
    it('under the HYBRID mode complete_task is an undeclared tool → Retry', () => {
        expect(P().Call(resultWith([{ name: 'complete_task', arguments: { message: 'x' } }], 'Native'), full)?.step).toBe('Retry');
    });
    it('under the HYBRID mode a control-tool call is an undeclared tool → Retry (it was stripped from the request)', () => {
        const step = P().Call(resultWith([{ name: 'ask_user', arguments: { message: 'x' } }], 'Native'), full);
        expect(step?.step).toBe('Retry');
        expect(step?.errorMessage).toMatch(/not a tool/);
    });
});

describe('LoopAgentType — relaxed turn shapes (NativeControl.RelaxedTurnShapes)', () => {
    const R = () => new Probe();
    it('ask_user with an Action → the Action runs, and ask_user is answered as not run', () => {
        const step = R().Call(resultWith([{ name: 'ask_user', arguments: { message: 'x' } }, { name: 'run_ad_hoc_query', arguments: {} }], 'NativeImplicit'), full, true);
        expect(step?.step).toBe('Actions');
        expect(step?.actions?.map((a) => a.name)).toEqual(['Run Ad-hoc Query']);
        expect(step?.declinedToolCalls).toEqual([expect.objectContaining({ toolCallId: 'call_0', toolName: 'ask_user' })]);
    });
    it('ask_user with a payload write → the write is ordered with the question, answered on its own', () => {
        const step = R().Call(resultWith([{ name: 'payload_change_request', arguments: { newElements: { a: 1 } } }, { name: 'ask_user', arguments: { message: 'x' } }], 'NativeImplicit'), full, true);
        expect(step).toMatchObject({ step: 'Chat', message: 'x' });
        expect(step?.payloadChangeRequest).toBeUndefined();
        expect(step?.agentToolCalls).toEqual([{ toolCallId: 'call_0', toolName: 'payload_change_request', arguments: { newElements: { a: 1 } } }]);
    });
    it('two ask_user calls → Retry', () => {
        const step = R().Call(resultWith([{ name: 'ask_user', arguments: { message: 'x' } }, { name: 'ask_user', arguments: { message: 'y' } }], 'NativeImplicit'), full, true);
        expect(step?.errorMessage).toMatch(/at most once per turn/);
    });
    it('sub-agent + action in one turn → the Action runs, and the delegation is answered as not run', () => {
        const step = R().Call(resultWith([{ name: 'delegate_to_editor_agent', arguments: { message: 'b' } }, { name: 'run_ad_hoc_query', arguments: {} }], 'NativeImplicit'), full, true);
        expect(step?.step).toBe('Actions');
        expect(step?.subAgent).toBeUndefined();
        expect(step?.declinedToolCalls).toEqual([expect.objectContaining({ toolCallId: 'call_0', toolName: 'delegate_to_editor_agent' })]);
    });
    it('several payload_change_request calls → each one an ordered write, none on the step\'s own channel', () => {
        const step = R().Call(resultWith([
            { name: 'payload_change_request', arguments: { newElements: { a: 1 } } },
            { name: 'payload_change_request', arguments: { updateElements: { a: 2 } } }
        ], 'NativeImplicit'), full, true);
        expect(step?.step).toBe('Retry');
        expect(step?.payloadChangeRequest).toBeUndefined();
        expect(step?.agentToolCalls?.map((c) => [c.toolCallId, c.arguments])).toEqual([['call_0', { newElements: { a: 1 } }], ['call_1', { updateElements: { a: 2 } }]]);
    });
    it('complete_task with an Action → the Action runs, and complete_task is answered as not run', () => {
        const step = R().Call(resultWith([{ name: 'complete_task', arguments: { message: 'x' } }, { name: 'run_ad_hoc_query', arguments: {} }], 'NativeImplicit'), full, true);
        expect(step?.step).toBe('Actions');
        expect(step?.declinedToolCalls).toEqual([expect.objectContaining({ toolCallId: 'call_0', toolName: 'complete_task' })]);
        expect(step?.declinedToolCalls?.[0].reason).toMatch(/read their results/);
    });
    it('complete_task after payload writes → the writes run in order, then the task completes', () => {
        const step = R().Call(resultWith([
            { name: 'payload_change_request', arguments: { newElements: { a: 1 } } },
            { name: 'complete_task', arguments: { message: 'done' } }
        ], 'NativeImplicit'), full, true);
        expect(step).toMatchObject({ step: 'Success', message: 'done', payloadToolCallId: 'call_1' });
        expect(step?.agentToolCalls?.map((c) => c.toolName)).toEqual(['payload_change_request']);
    });
    it('complete_task carrying its own payload change after other writes → declined, so the writes keep their order', () => {
        const step = R().Call(resultWith([
            { name: 'payload_change_request', arguments: { newElements: { a: 1 } } },
            { name: 'complete_task', arguments: { message: 'done', payloadChangeRequest: { updateElements: { a: 2 } } } }
        ], 'NativeImplicit'), full, true);
        expect(step?.step).toBe('Retry');
        expect(step?.declinedToolCalls?.[0].reason).toMatch(/call complete_task again/);
    });
});

describe('LoopAgentType — plain text completes under implicit control flow', () => {
    const probe = new (class extends LoopAgentType {
        public Decide(result: AIPromptRunResult) { return this.DetermineNextStep(result, { agent: { Name: 'T' } } as never, {}, {}, full); }
    })();
    it('prose with no call → Success with the prose as the message (NativeImplicit)', async () => {
        const step = await probe.Decide(resultWith(undefined, 'NativeImplicit', 'Here is the report: revenue grew 12%.'));
        expect(step).toMatchObject({ step: 'Success', terminate: true, message: 'Here is the report: revenue grew 12%.' });
    });
    it('prose with no call under the hybrid → the existing JSON-only Retry', async () => {
        const step = await probe.Decide(resultWith(undefined, 'Native', 'Here is the report.'));
        expect(step.step).toBe('Retry');
    });
    it('a valid envelope under implicit is still honoured (fallback row)', async () => {
        const step = await probe.Decide(resultWith(undefined, 'NativeImplicit', '{"taskComplete":false,"nextStep":{"type":"Retry","reason":"x"}}'));
        expect(step.step).toBe('Retry');
    });
    it('unreadable JSON under implicit → Retry pointing at complete_task, never a completion that drops its payload', async () => {
        // Text that fails the envelope parse must not be accepted as the final answer, or its payload is lost.
        const step = await probe.Decide(resultWith(undefined, 'NativeImplicit', '{ "reasoning": "Tested the query", "payloadChangeRequest": { "updateElements": '));
        expect(step.step).toBe('Retry');
        expect(step.errorMessage).toMatch(/complete_task/);
    });
    it.each(['```sql\nSELECT 1\n```', '{curly} braces open this sentence.'])('prose that merely starts with a fence or a brace still completes (%j)', async (text) => {
        const step = await probe.Decide(resultWith(undefined, 'NativeImplicit', text));
        expect(step).toMatchObject({ step: 'Success', message: text });
    });
    it('a fenced JSON block that cannot be read under implicit → the same Retry', async () => {
        const step = await probe.Decide(resultWith(undefined, 'NativeImplicit', '```json\n{ "reasoning": "x"'));
        expect(step.step).toBe('Retry');
    });
    it('empty text and no call → the pre-existing Failed step ("Prompt execution failed"), even under implicit', async () => {
        const step = await probe.Decide(resultWith(undefined, 'NativeImplicit', ''));
        expect(step.step).toBe('Failed');
    });
});

describe('native turn threading', () => {
    it('an Actions step carries nativeTurn and each action its toolCallId', () => {
        const r = resultWith([{ name: 'run_ad_hoc_query', arguments: { Query: 'q' } }], 'NativeImplicit', 'checking', { toolResults: true });
        const step = new Probe().Call(r, full)!;
        expect(step.nativeTurn).toMatchObject({ text: 'checking', sendResultsNatively: true });
        expect(step.nativeTurn?.toolCalls.map((c) => c.id)).toEqual(['call_0']);
        expect(step.actions?.[0].toolCallId).toBe('call_0');
    });
    it('sub-agent requests carry their call ids; the payload-only retry carries payloadToolCallId', () => {
        const s1 = new Probe().Call(resultWith([{ name: 'delegate_to_query_strategist', arguments: { message: 'x' } }], 'NativeImplicit'), full)!;
        expect(s1.subAgent?.toolCallId).toBe('call_0');
        const s2 = new Probe().Call(resultWith([{ name: 'payload_change_request', arguments: { newElements: { a: 1 } } }], 'NativeImplicit'), full)!;
        expect(s2.payloadToolCallId).toBe('call_0');
        expect(s2.nativeTurn?.toolCalls).toHaveLength(1);
    });
    it('sendResultsNatively is false when the catalog did not ask', () => {
        const step = new Probe().Call(resultWith([{ name: 'run_ad_hoc_query', arguments: {} }], 'Native'), full)!;
        expect(step.nativeTurn?.sendResultsNatively).toBe(false);
    });
    it('a Retry for an unknown tool still carries the turn, so it too can be replayed', () => {
        const step = new Probe().Call(resultWith([{ name: 'nonexistent_tool', arguments: {} }], 'NativeImplicit'), full)!;
        expect(step.step).toBe('Retry');
        expect(step.nativeTurn?.toolCalls[0].name).toBe('nonexistent_tool');
    });
});

describe('LoopAgentType — a malformed native tool call is a corrective Retry (results §16.7)', () => {
    const malformed = (text: string, mode: string): AIPromptRunResult => {
        const r = resultWith(undefined, mode, text);
        (r.chatResult as unknown as { data: { choices: Array<{ finish_reason?: string }> } }).data.choices[0].finish_reason = CHAT_FINISH_REASON_MALFORMED_TOOL_CALL;
        return r;
    };
    it('under implicit, the leftover narration is NOT read as a completion', async () => {
        const step = await new LoopAgentType().DetermineNextStep(malformed('Let me write the payload with payload_change_request wi', 'NativeImplicit'), {} as never, {}, undefined, full);
        expect(step.step).toBe('Retry');
        expect(step.errorMessage).toMatch(/malformed function call/i);
    });
    it('under the hybrid, the same marker is a Retry too (not the generic JSON-only corrective)', async () => {
        const step = await new LoopAgentType().DetermineNextStep(malformed('some narration', 'Native'), {} as never, {}, undefined, full);
        expect(step.step).toBe('Retry');
        expect(step.errorMessage).toMatch(/malformed function call/i);
    });
});

describe('LoopAgentType — a tool call the provider rejected', () => {
    class RejectProbe extends LoopAgentType {
        public async Determine(result: AIPromptRunResult, bindings?: ReadonlyMap<string, NativeToolBinding>): Promise<BaseAgentNextStep> {
            return this.DetermineNextStep(result, { agent: { Name: 'Probe' } } as never, {}, {}, bindings);
        }
    }
    const rejected = (finish_reason: string, finishMessage?: string): AIPromptRunResult =>
        ({ success: true, result: '', chatResult: { data: { choices: [{ message: { content: '' }, finish_reason, finishMessage }] } } } as unknown as AIPromptRunResult);

    it('retries an unexpected call, naming the tools that are available and what the provider received', async () => {
        const step = await new RejectProbe().Determine(rejected('unexpected_tool_call', 'Unexpected tool call: delete_everything'), bindings);

        expect(step.step).toBe('Retry');
        expect(step.errorMessage).toContain('not available on this turn');
        expect(step.errorMessage).toContain('run_ad_hoc_query');
        expect(step.errorMessage).toContain('Unexpected tool call: delete_everything');
    });

    it('retries a malformed call, quoting what the provider received', async () => {
        const step = await new RejectProbe().Determine(rejected(CHAT_FINISH_REASON_MALFORMED_TOOL_CALL, 'The arguments of search_web were not a JSON object: {"q'), bindings);

        expect(step.errorMessage).toContain('malformed function call');
        expect(step.errorMessage).toContain('{"q');
    });
});

describe('LoopAgentType — corrective retries say only what this agent can do', () => {
    const withoutComplete = new Map([...full].filter(([name]) => name !== 'complete_task'));
    const decide = (result: AIPromptRunResult, bindings: ReadonlyMap<string, NativeToolBinding>, typeConfiguration: string | null = null) =>
        new (class extends LoopAgentType {
            public Decide() { return this.DetermineNextStep(result, { agent: { Name: 'T', TypeConfiguration: typeConfiguration } } as never, {}, {}, bindings); }
        })().Decide();
    const unexpected = (mode: string): AIPromptRunResult => {
        const result = resultWith(undefined, mode);
        const choice = result.chatResult!.data.choices[0] as unknown as { finish_reason: string };
        choice.finish_reason = 'unexpected_tool_call';
        return result;
    };

    it('an unknown tool under implicit control flow names complete_task, not the envelope', () => {
        const step = new Probe().Call(resultWith([{ name: 'not_a_tool' }], 'NativeImplicit'), full);
        expect(step?.errorMessage).toMatch(/call complete_task when the task is done/);
        expect(step?.errorMessage).not.toMatch(/JSON envelope/);
    });

    it('an unknown tool for a text-terminal agent says to reply in plain text', () => {
        const step = new Probe().Call(resultWith([{ name: 'not_a_tool' }], 'NativeImplicit'), withoutComplete);
        expect(step?.errorMessage).toMatch(/reply in plain text when the task is done/);
    });

    it('an unknown tool on a hybrid turn still points at the envelope', () => {
        const step = new Probe().Call(resultWith([{ name: 'not_a_tool' }], 'Native'), full);
        expect(step?.errorMessage).toMatch(/JSON envelope/);
    });

    it('unreadable JSON on a native-only, text-terminal turn names neither complete_task nor the envelope step types', async () => {
        const step = await decide(resultWith(undefined, 'NativeImplicit', '{"taskComplete": tru'), withoutComplete, JSON.stringify({ NativeControl: { NativeOnly: true, Terminal: 'text' } }));
        expect(step.step).toBe('Retry');
        expect(step.errorMessage).toMatch(/reply with your answer in plain text/);
        expect(step.errorMessage).toMatch(/do not write JSON/);
        expect(step.errorMessage).not.toMatch(/complete_task|nextStep/);
    });

    it('an unexpected-tool rejection on a hybrid turn lists only the tools that request carried', async () => {
        const step = await decide(unexpected('Native'), full);
        expect(step.errorMessage).toMatch(/available on this turn are: run_ad_hoc_query\./);
        expect(step.errorMessage).not.toMatch(/complete_task|ask_user|payload_change_request|delegate_to/);
        expect(step.errorMessage).toMatch(/respond with the JSON envelope/);
    });

    it('an unexpected-tool rejection under implicit control flow lists the control tools too', async () => {
        const step = await decide(unexpected('NativeImplicit'), full);
        expect(step.errorMessage).toMatch(/complete_task/);
        expect(step.errorMessage).toMatch(/reply in plain text/);
    });
});

describe('LoopAgentType — which turn shape the runner recorded', () => {
    const framework = new Map<string, NativeToolBinding>([...full, ['scratchpad_write', { kind: 'agentTool', toolName: 'scratchpad_write', tool: { name: 'scratchpad_write', inputSchema: {} } } as unknown as NativeToolBinding]]);

    it('a framework tool on a hybrid turn is an undeclared tool: the request did not carry it', () => {
        const step = new Probe().Call(resultWith([{ name: 'scratchpad_write', arguments: { notes: 'x' } }], 'Native'), framework);
        expect(step?.step).toBe('Retry');
        expect(step?.agentToolCalls).toBeUndefined();
        expect(step?.errorMessage).toMatch(/not a tool/);
    });

    it('reads the mode from the chat result, not the prompt-run record a late reload can reset', () => {
        const result = resultWith([{ name: 'ask_user', arguments: { message: 'Which entity?' } }], 'NativeImplicit');
        (result.promptRun as unknown as { ToolCallingMode: string | null }).ToolCallingMode = null;
        expect(new Probe().Call(result, full)).toMatchObject({ step: 'Chat', message: 'Which entity?' });
    });

    it('ask_user accepts variant="approval" with empty or omitted questions and strips forged agentRequestId', () => {
        const result = resultWith(
            [
                {
                    name: 'ask_user',
                    arguments: {
                        message: 'Approve enabling weekly digest?',
                        responseForm: {
                            variant: 'approval',
                            title: 'Enable Weekly Digest',
                            approval: {
                                actionLabel: 'Enable Agent Rhythm',
                                targetSummary: 'Fridays 9 AM',
                                agentRequestId: 'spoofed-llm-id',
                            },
                            questions: [],
                        },
                    },
                },
            ],
            'NativeImplicit'
        );
        const step = new Probe().Call(result, full);
        expect(step).toMatchObject({
            step: 'Chat',
            terminate: true,
            message: 'Approve enabling weekly digest?',
        });
        expect(step?.responseForm?.variant).toBe('approval');
        expect(step?.responseForm?.approval?.actionLabel).toBe('Enable Agent Rhythm');
        expect(step?.responseForm?.approval?.agentRequestId).toBeUndefined();
    });
});

// ---------------------------------------------------------------------------------------------
// Unified native Loop step-transition control plane + structured scratchpad mixed-turn execution
// ---------------------------------------------------------------------------------------------
const allLoopAvailability: LoopControlToolAvailability = {
    ActivateSkill: true,
    ForEach: true,
    While: true,
    Pipeline: true,
    Tasks: true,
    Handoff: true,
    Plan: true,
    ClientTools: true,
    ExpandMessage: true,
    Commands: true,
};
const allFrameworkAvailability: FrameworkToolAvailability = {
    Scratchpad: true,
    MemoryWrites: true,
    ArtifactTools: true,
    ConversationTools: true,
    Decisions: true,
};

function unifiedBindings(): ReadonlyMap<string, NativeToolBinding> {
    const fakeHost: FrameworkToolHost = {
        ApplyScratchpad: () => 'Scratchpad updated.',
        WriteMemory: async () => ({ Content: 'created', IsError: false }),
        RunArtifactTool: async () => ({ Content: 'ok', IsError: false }),
        RunConversationTool: async () => ({ Content: 'ok', IsError: false }),
        RunDecisions: async () => ({ Content: '[]', IsError: false }),
    };
    const action = { ID: 'a1', Name: 'Run Ad-hoc Query', Description: 'Query', Params: { Items: [] } } as never;
    const subAgent = { ID: 's1', Name: 'Research Specialist', Description: 'Researches topics' } as never;
    const set = BuildNativeToolSet(
        BuildActionToolSet([action], new Map([['a1', []]])),
        [subAgent],
        DEFAULT_NATIVE_CONTROL_CONFIG,
        [],
        BuildFrameworkTools(fakeHost, allFrameworkAvailability),
        undefined,
        {
            IncludeArtifactDirective: true,
            IncludeCommands: true,
            InlineControlTools: [BuildEmitUICommandsTool(() => 'queued')],
            LoopControlTools: BuildLoopControlTools(allLoopAvailability),
        }
    );
    return set.byToolName;
}

const enabledLoopParams = (): ExecuteAgentParams =>
    ({
        agent: { Name: 'Coordinator' },
        data: { __agentTypePromptParams: { enableTaskGraphs: true, enableHandoff: true } },
    } as unknown as ExecuteAgentParams);

describe('LoopAgentType — unified native Loop step-transition routing', () => {
    const bindingsMap = unifiedBindings();

    it('decodes activate_skill into a Skill step with stepToolCall', () => {
        const step = new Probe().Call(
            resultWith([{ name: 'activate_skill', arguments: { skills: [{ name: 'Data Prep', reason: 'Need SQL tips' }] } }], 'NativeImplicit'),
            bindingsMap,
            false,
            enabledLoopParams()
        );
        expect(step).toMatchObject({
            step: 'Skill',
            terminate: false,
            skillActivations: [{ name: 'Data Prep', reason: 'Need SQL tips' }],
            stepToolCall: { toolCallId: 'call_0', toolName: 'activate_skill' },
        });
    });

    it('decodes run_foreach with collectionPath, inline items, or object outputMapping coerced to JSON string', () => {
        const step = new Probe().Call(
            resultWith(
                [
                    {
                        name: 'run_foreach',
                        arguments: {
                            collectionPath: 'scratchpad.channels',
                            itemVariable: 'ch',
                            action: {
                                name: 'Fetch DM',
                                params: { ChannelID: 'ch' },
                                outputMapping: { Messages: 'scratchpad.dmMessages[]' },
                            },
                        },
                    },
                ],
                'NativeImplicit'
            ),
            bindingsMap,
            false,
            enabledLoopParams()
        );
        expect(step?.step).toBe('ForEach');
        expect(step?.forEach?.collectionPath).toBe('scratchpad.channels');
        expect(step?.forEach?.action?.outputMapping).toBe(JSON.stringify({ Messages: 'scratchpad.dmMessages[]' }));
        expect(step?.stepToolCall).toEqual({ toolCallId: 'call_0', toolName: 'run_foreach' });

        const inlineStep = new Probe().Call(
            resultWith(
                [
                    {
                        name: 'run_foreach',
                        arguments: { items: ['c1', 'c2'], action: { name: 'Fetch DM', params: { ChannelID: 'item' } } },
                    },
                ],
                'NativeImplicit'
            ),
            bindingsMap,
            false,
            enabledLoopParams()
        );
        expect(inlineStep?.step).toBe('ForEach');
        expect(inlineStep?.forEach?.collectionPath).toBe('');
        expect(inlineStep?.forEach?.items).toEqual(['c1', 'c2']);
        expect(inlineStep?.forEach?.itemVariable).toBe('item');
        expect(inlineStep?.forEach?.indexVariable).toBe('index');

        const omittedVarsStep = new Probe().Call(
            resultWith(
                [{ name: 'run_foreach', arguments: { collectionPath: 'scratchpad.ids', action: { name: 'Fetch DM', params: { ChannelID: '{{item}}' } } } }],
                'NativeImplicit'
            ),
            bindingsMap
        );
        expect(omittedVarsStep?.step).toBe('ForEach');
        expect(omittedVarsStep?.forEach?.itemVariable).toBe('item');
        expect(omittedVarsStep?.forEach?.indexVariable).toBe('index');
    });

    it('decodes run_while, run_pipeline, submit_plan, run_client_tools, and expand_message', () => {
        const whileStep = new Probe().Call(
            resultWith([{ name: 'run_while', arguments: { condition: 'scratchpad.cursor != null', action: { name: 'Page Next', params: {} } } }], 'NativeImplicit'),
            bindingsMap
        );
        expect(whileStep).toMatchObject({
            step: 'While',
            while: { condition: 'scratchpad.cursor != null', itemVariable: 'attempt' },
            stepToolCall: { toolName: 'run_while' },
        });

        const pipeStep = new Probe().Call(
            resultWith([{ name: 'run_pipeline', arguments: { steps: [{ tool: 'Run Ad-hoc Query', with: {} }, { count: true }] } }], 'NativeImplicit'),
            bindingsMap
        );
        expect(pipeStep).toMatchObject({
            step: 'Retry',
            terminate: false,
            pipeline: { steps: [{ tool: 'Run Ad-hoc Query', with: {} }, { count: true }] },
            stepToolCall: { toolName: 'run_pipeline' },
        });

        const planStep = new Probe().Call(
            resultWith([{ name: 'submit_plan', arguments: { plan: '1. Inspect\n2. Report', message: 'Review plan' } }], 'NativeImplicit'),
            bindingsMap
        );
        expect(planStep).toMatchObject({ step: 'Plan', planDetails: { plan: '1. Inspect\n2. Report' }, message: 'Review plan', stepToolCall: { toolName: 'submit_plan' } });

        const clientStep = new Probe().Call(
            resultWith([{ name: 'run_client_tools', arguments: { clientTools: [{ Name: 'OpenTab', Params: { id: 1 } }] } }], 'NativeImplicit'),
            bindingsMap
        );
        expect(clientStep).toMatchObject({ step: 'ClientTools', clientTools: [{ Name: 'OpenTab', Params: { id: 1 } }], stepToolCall: { toolName: 'run_client_tools' } });

        const expandStep = new Probe().Call(
            resultWith([{ name: 'expand_message', arguments: { messageIndex: 2, reason: 'Need IDs' } }], 'NativeImplicit'),
            bindingsMap
        );
        expect(expandStep).toMatchObject({ step: 'Retry', messageIndex: 2, expandReason: 'Need IDs', stepToolCall: { toolName: 'expand_message' } });
    });

    it('decodes submit_task_graph (both single-node folded and multi-node durable) and gates disabled TaskGraphs', () => {
        const singleNodeFold = new Probe().Call(
            resultWith(
                [
                    {
                        name: 'submit_task_graph',
                        arguments: {
                            workflowName: 'Single Research',
                            tasks: [
                                {
                                    tempId: 't1',
                                    name: 'Research',
                                    description: 'Investigate topic',
                                    kind: 'Agent',
                                    configuration: { agentName: 'Research Specialist' },
                                    dependsOn: [],
                                },
                            ],
                        },
                    },
                ],
                'NativeImplicit'
            ),
            bindingsMap,
            false,
            enabledLoopParams()
        );
        expect(singleNodeFold?.step).toBe('Sub-Agent');
        expect(singleNodeFold?.subAgent?.toolCallId).toBe('call_0');
        expect(singleNodeFold?.stepToolCall).toEqual({ toolCallId: 'call_0', toolName: 'submit_task_graph' });

        const disabled = new Probe().Call(
            resultWith(
                [
                    {
                        name: 'submit_task_graph',
                        arguments: {
                            workflowName: 'Single Research',
                            tasks: [
                                {
                                    tempId: 't1',
                                    name: 'Research',
                                    description: 'Investigate topic',
                                    kind: 'Agent',
                                    configuration: { agentName: 'Research Specialist' },
                                    dependsOn: [],
                                },
                            ],
                        },
                    },
                ],
                'NativeImplicit'
            ),
            bindingsMap,
            false,
            { agent: { Name: 'Coordinator' } } as ExecuteAgentParams
        );
        expect(disabled?.step).toBe('Retry');
        expect(disabled?.stepToolCall).toBeUndefined();
        expect(disabled?.errorMessage).toContain('not enabled');
    });

    it('decodes handoff_conversation when enabled and rejects when disabled', () => {
        const ok = new Probe().Call(
            resultWith([{ name: 'handoff_conversation', arguments: { agentName: 'Billing Agent', brief: 'Handle invoice #1', reason: 'Billing domain' } }], 'NativeImplicit'),
            bindingsMap,
            false,
            enabledLoopParams()
        );
        expect(ok).toMatchObject({
            step: 'Handoff',
            handoff: { agentName: 'Billing Agent', brief: 'Handle invoice #1', reason: 'Billing domain' },
            stepToolCall: { toolCallId: 'call_0', toolName: 'handoff_conversation' },
        });

        const disabled = new Probe().Call(
            resultWith([{ name: 'handoff_conversation', arguments: { agentName: 'Billing Agent', brief: 'Handle' } }], 'NativeImplicit'),
            bindingsMap,
            false,
            { agent: { Name: 'Coordinator' } } as ExecuteAgentParams
        );
        expect(disabled?.step).toBe('Retry');
        expect(disabled?.stepToolCall).toBeUndefined();
    });

    it('complete_task carries actionableCommands & automaticCommands and rejects malformed command entries', () => {
        const step = new Probe().Call(
            resultWith(
                [
                    {
                        name: 'complete_task',
                        arguments: {
                            message: 'Done',
                            actionableCommands: [{ type: 'open:resource', label: 'Open', resourceType: 'Record', entityName: 'Tasks', resourceId: '1' }],
                            automaticCommands: [{ type: 'notification', message: 'Saved', severity: 'success' }],
                        },
                    },
                ],
                'NativeImplicit'
            ),
            bindingsMap
        );
        expect(step).toMatchObject({
            step: 'Success',
            message: 'Done',
            actionableCommands: [{ type: 'open:resource', label: 'Open' }],
            automaticCommands: [{ type: 'notification', message: 'Saved' }],
        });

        const bad = new Probe().Call(
            resultWith([{ name: 'complete_task', arguments: { message: 'Done', automaticCommands: [{ message: 'no type' }] } }], 'NativeImplicit'),
            bindingsMap
        );
        expect(bad?.step).toBe('Retry');
        expect(bad?.errorMessage).toContain('automaticCommands');
    });

    it('allows same-turn scratchpad_write + run_foreach in strict mode and rejects invalid turn mixes', () => {
        const sameTurn = new Probe().Call(
            resultWith(
                [
                    { name: 'scratchpad_write', arguments: { data: { set: { channels: ['C1', 'C2'] } } } },
                    { name: 'run_foreach', arguments: { collectionPath: 'scratchpad.channels', action: { name: 'Run Ad-hoc Query', params: {} } } },
                ],
                'NativeImplicit'
            ),
            bindingsMap
        );
        expect(sameTurn?.step).toBe('ForEach');
        expect(sameTurn?.agentToolCalls).toEqual([
            { toolCallId: 'call_0', toolName: 'scratchpad_write', arguments: { data: { set: { channels: ['C1', 'C2'] } } } },
        ]);
        expect(sameTurn?.stepToolCall).toEqual({ toolCallId: 'call_1', toolName: 'run_foreach' });

        const mixedWithAction = new Probe().Call(
            resultWith(
                [
                    { name: 'run_ad_hoc_query', arguments: {} },
                    { name: 'run_foreach', arguments: { items: ['a'], action: { name: 'Run Ad-hoc Query', params: {} } } },
                ],
                'NativeImplicit'
            ),
            bindingsMap
        );
        expect(mixedWithAction?.step).toBe('Retry');
        expect(mixedWithAction?.errorMessage).toContain('cannot share a turn');

        const twoLoops = new Probe().Call(
            resultWith(
                [
                    { name: 'run_foreach', arguments: { items: ['a'], action: { name: 'Run Ad-hoc Query', params: {} } } },
                    { name: 'run_while', arguments: { condition: 'false', action: { name: 'Run Ad-hoc Query', params: {} } } },
                ],
                'NativeImplicit'
            ),
            bindingsMap
        );
        expect(twoLoops?.step).toBe('Retry');
        expect(twoLoops?.errorMessage).toContain('at most one Loop step-transition tool');

        const invalidTasksWithWrite = new Probe().Call(
            resultWith(
                [
                    { name: 'scratchpad_write', arguments: { notes: 'should not run before Retry' } },
                    { name: 'submit_task_graph', arguments: { workflowName: 'Blocked', tasks: [] } },
                ],
                'NativeImplicit'
            ),
            bindingsMap
        );
        expect(invalidTasksWithWrite?.step).toBe('Retry');
        expect(invalidTasksWithWrite?.agentToolCalls).toBeUndefined();
    });

    it('routeRelaxed honours step-transition tools cleanly and declines trailing complete_task/ask_user/extras', () => {
        const loopAndComplete = new Probe().Call(
            resultWith(
                [
                    { name: 'run_foreach', arguments: { items: ['x'], action: { name: 'Run Ad-hoc Query', params: {} } } },
                    { name: 'complete_task', arguments: { message: 'Premature' } },
                ],
                'NativeImplicit'
            ),
            bindingsMap,
            true
        );
        expect(loopAndComplete?.step).toBe('ForEach');
        expect(loopAndComplete?.declinedToolCalls).toEqual([
            expect.objectContaining({ toolCallId: 'call_1', toolName: 'complete_task' }),
        ]);

        const pipeAndAsk = new Probe().Call(
            resultWith(
                [
                    { name: 'run_pipeline', arguments: { steps: [{ tool: 'Run Ad-hoc Query', with: {} }] } },
                    { name: 'ask_user', arguments: { message: 'Wait?' } },
                ],
                'NativeImplicit'
            ),
            bindingsMap,
            true
        );
        expect(pipeAndAsk?.pipeline?.steps).toHaveLength(1);
        expect(pipeAndAsk?.stepToolCall?.toolName).toBe('run_pipeline');
        expect(pipeAndAsk?.declinedToolCalls).toEqual([
            expect.objectContaining({ toolCallId: 'call_1', toolName: 'ask_user' }),
        ]);
    });

    it('rejects Loop control tools and emit_ui_commands under HYBRID mode', () => {
        for (const name of ['run_foreach', 'submit_task_graph', 'emit_ui_commands']) {
            const step = new Probe().Call(resultWith([{ name, arguments: {} }], 'Native'), bindingsMap);
            expect(step?.step).toBe('Retry');
            expect(step?.errorMessage).toMatch(/not a tool/);
        }
    });
});

describe('Native step-transition tool reconciliation & queued UI commands', () => {
    it('answers AnswerNativeStepToolCall adjacent to assistant(toolCalls) alongside inline scratchpad_write with zero unanswered call IDs', () => {
        const ctx = CreateMockAgentRunContext({
            PromptTurnCount: 1,
            Hooks: {
                PushToolResultTurn: (p, msg) => {
                    p.conversationMessages!.push(msg);
                },
                InsertToolResultsAfterCallTurn: (msgs, at, res) => ctx.ActionsHelper.InsertToolResultsAfterCallTurn(ctx, msgs, at, res),
                PayloadToolResult: (d) => ctx.ActionsHelper.PayloadToolResult(ctx, d),
            },
        });
        const params = { conversationMessages: [] as AgentChatMessage[] } as ExecuteAgentParams;
        const turn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
            text: '',
            toolCalls: [
                { id: 'c_sp', name: 'scratchpad_write', arguments: { data: { set: { ids: [1, 2] } } } },
                { id: 'c_fe', name: 'run_foreach', arguments: { collectionPath: 'scratchpad.ids', action: { name: 'Run Query', params: {} } } },
            ],
            sendResultsNatively: true,
        };
        const decision: BaseAgentNextStep = {
            step: 'ForEach',
            terminate: false,
            stepToolCall: { toolCallId: 'c_fe', toolName: 'run_foreach' },
            nativeTurn: turn,
        };
        params.conversationMessages.push(BuildAssistantToolCallTurn(turn) as AgentChatMessage);
        ctx.PendingAgentToolResults = {
            results: [{ toolCallId: 'c_sp', toolName: 'scratchpad_write', content: 'Scratchpad updated.', isError: false }],
        };
        ctx.LastNativeTurnAppended = turn;
        ctx.ActionsHelper.AppendAgentToolResults(ctx, params, decision);

        const answered = AnswerNativeStepToolCall(ctx, params, decision, 'ForEach completed: 2 succeeded, 0 failed.', false);
        expect(answered).toBe(true);
        // Should merge into the SINGLE adjacent role:'tool' turn right after assistant
        expect(params.conversationMessages.map((m) => m.role)).toEqual(['assistant', 'tool']);
        const blocks = params.conversationMessages[1].content as Array<{ toolCallId: string; toolName: string; content: string }>;
        expect(blocks.map((b) => [b.toolCallId, b.toolName])).toEqual([
            ['c_sp', 'scratchpad_write'],
            ['c_fe', 'run_foreach'],
        ]);

        // ReconcileUnansweredToolCalls must add ZERO synthetic messages
        ctx.ActionsHelper.ReconcileUnansweredToolCalls(ctx, params);
        expect(params.conversationMessages).toHaveLength(2);
    });

    it('PushSubAgentConversationMessage uses submit_task_graph toolName for folded 1-node task graphs', () => {
        const ctx = CreateMockAgentRunContext({
            PromptTurnCount: 1,
            Hooks: {
                PushToolResultTurn: (p, msg) => ctx.ActionsHelper.PushToolResultTurn(ctx, p, msg),
                InsertToolResultsAfterCallTurn: (msgs, at, res) => ctx.ActionsHelper.InsertToolResultsAfterCallTurn(ctx, msgs, at, res),
                PayloadToolResult: (d) => ctx.ActionsHelper.PayloadToolResult(ctx, d),
            },
        });
        const params = { conversationMessages: [] as AgentChatMessage[] } as ExecuteAgentParams;
        const turn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
            text: '',
            toolCalls: [{ id: 'c_tg', name: 'submit_task_graph', arguments: { workflowName: 'Folded', tasks: [] } }],
            sendResultsNatively: true,
        };
        params.conversationMessages.push(BuildAssistantToolCallTurn(turn) as AgentChatMessage);

        const helper = new AgentRelatedSubAgentAndTaskGraphHelper();
        const decision: BaseAgentNextStep = {
            step: 'Sub-Agent',
            terminate: false,
            subAgent: { name: 'Research Specialist', message: 'Do work', terminateAfter: false, toolCallId: 'c_tg' },
            stepToolCall: { toolCallId: 'c_tg', toolName: 'submit_task_graph' },
            nativeTurn: turn,
        };
        helper.PushSubAgentConversationMessage(
            ctx,
            params,
            decision,
            decision.subAgent!,
            { ID: 'sa-1', Name: 'Research Specialist' } as never,
            'Sub-agent finished cleanly',
            'sub-agent-result',
            false
        );

        expect(params.conversationMessages.map((m) => m.role)).toEqual(['assistant', 'tool']);
        const blocks = params.conversationMessages[1].content as Array<{ toolCallId: string; toolName: string }>;
        expect(blocks[0]).toMatchObject({ toolCallId: 'c_tg', toolName: 'submit_task_graph' });
    });

    it('RetryStepHandler.Execute answers expand_message tool call natively without pushing fallback user message', async () => {
        const ctx = CreateMockAgentRunContext({
            PromptTurnCount: 2,
            Hooks: {
                InsertToolResultsAfterCallTurn: (msgs, at, res) => ctx.ActionsHelper.InsertToolResultsAfterCallTurn(ctx, msgs, at, res),
                PayloadToolResult: (d) => ctx.ActionsHelper.PayloadToolResult(ctx, d),
                ExecuteExpandMessageStep: () => null,
                ExecutePromptStep: vi.fn(async () => ({ step: 'Success' as const, terminate: true })),
            },
        });
        const params = { conversationMessages: [] as AgentChatMessage[] } as ExecuteAgentParams;
        const turn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
            text: '',
            toolCalls: [{ id: 'c_exp', name: 'expand_message', arguments: { messageIndex: 0 } }],
            sendResultsNatively: true,
        };
        params.conversationMessages.push(BuildAssistantToolCallTurn(turn) as AgentChatMessage);

        const handler = new RetryStepHandler();
        await handler.Execute(
            ctx,
            params,
            {} as never,
            {
                step: 'Retry',
                terminate: false,
                messageIndex: 0,
                stepToolCall: { toolCallId: 'c_exp', toolName: 'expand_message' },
                nativeTurn: turn,
            },
            1
        );

        expect(params.conversationMessages.map((m) => m.role)).toEqual(['assistant', 'tool']);
        const block = (params.conversationMessages[1].content as Array<{ toolCallId: string; toolName: string; isError: boolean }>)[0];
        expect(block).toMatchObject({ toolCallId: 'c_exp', toolName: 'expand_message', isError: false });
    });

    it('ProcessNextStep keeps active expand_message/run_pipeline Retry unhandled by AnswerNativeRetryTurn while answering rejected ones', async () => {
        const nativeHelper = new AgentNativeToolsAndPrefixCacheHelper();
        const ctx = CreateMockAgentRunContext({
            PromptTurnCount: 1,
            Hooks: {
                AppendNativeAssistantTurn: (p, s) => nativeHelper.AppendNativeAssistantTurn(ctx, p, s),
                AppendAgentToolResults: (p, s) => ctx.ActionsHelper.AppendAgentToolResults(ctx, p, s),
                InsertToolResultsAfterCallTurn: (msgs, at, res) => ctx.ActionsHelper.InsertToolResultsAfterCallTurn(ctx, msgs, at, res),
                ValidateNextStep: vi.fn(async (_p, s) => s),
                CheckExecutionGuardrails: vi.fn(async (_p, s) => s),
            },
        });
        const params = { agent: { Name: 'Coord' }, conversationMessages: [] as AgentChatMessage[] } as unknown as ExecuteAgentParams;
        const turn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
            text: '',
            toolCalls: [{ id: 'c_pipe', name: 'run_pipeline', arguments: { steps: [{ tool: 'Q' }] } }],
            sendResultsNatively: true,
        };
        const stepExec = new AgentStepExecutionHelper();
        const decision: BaseAgentNextStep = {
            step: 'Retry',
            terminate: false,
            pipeline: { steps: [{ tool: 'Q' }] },
            retryReason: 'Pipeline requested',
            stepToolCall: { toolCallId: 'c_pipe', toolName: 'run_pipeline' },
            nativeTurn: turn,
        };
        await stepExec.ProcessNextStep(ctx, decision, params, {} as never, {} as never, {}, {} as never);
        // ProcessNextStep should NOT have inserted a "Not executed." retry turn!
        expect(params.conversationMessages.map((m) => m.role)).toEqual(['assistant']);

        // Now AnswerNativeStepToolCall answers with actual pipeline output cleanly
        expect(AnswerNativeStepToolCall(ctx, params, decision, '{"count":5}', false)).toBe(true);
        expect(params.conversationMessages.map((m) => m.role)).toEqual(['assistant', 'tool']);
        expect((params.conversationMessages[1].content as Array<{ content: string }>)[0].content).toBe('{"count":5}');
    });

    it('ExecuteClientToolsStep skips plain assistant message and answers run_client_tools natively when sessionID missing', async () => {
        const ctx = CreateMockAgentRunContext({
            PromptTurnCount: 1,
            Hooks: {
                InsertToolResultsAfterCallTurn: (msgs, at, res) => ctx.ActionsHelper.InsertToolResultsAfterCallTurn(ctx, msgs, at, res),
                PayloadToolResult: (d) => ctx.ActionsHelper.PayloadToolResult(ctx, d),
                ExecutePromptStep: vi.fn(async () => ({ step: 'Success' as const, terminate: true })),
            },
        });
        const params = { agent: { Name: 'Coord' }, conversationMessages: [] as AgentChatMessage[] } as unknown as ExecuteAgentParams;
        const turn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
            text: '',
            toolCalls: [{ id: 'c_ct', name: 'run_client_tools', arguments: { clientTools: [{ Name: 'OpenTab', Params: {} }] } }],
            sendResultsNatively: true,
        };
        params.conversationMessages.push(BuildAssistantToolCallTurn(turn) as AgentChatMessage);

        const helper = new AgentActionExecutionHelper();
        await helper.ExecuteClientToolsStep(ctx, ctx.ActionsHelper, params, {} as never, {
            step: 'ClientTools',
            terminate: false,
            clientTools: [{ Name: 'OpenTab', Params: {} }],
            stepToolCall: { toolCallId: 'c_ct', toolName: 'run_client_tools' },
            nativeTurn: turn,
        });

        expect(params.conversationMessages.map((m) => m.role)).toEqual(['assistant', 'tool']);
        const block = (params.conversationMessages[1].content as Array<{ toolCallId: string; isError: boolean }>)[0];
        expect(block).toMatchObject({ toolCallId: 'c_ct', isError: true });
    });

    it('DrainQueuedCommands merges queued emit_ui_commands with terminal step commands and clears context', () => {
        const act1 = { type: 'open:resource', label: 'A', resourceType: 'Record', entityName: 'Tasks', resourceId: '1' } as unknown as ActionableCommand;
        const act2 = { type: 'open:url', label: 'B', url: 'https://example.com' } as unknown as ActionableCommand;
        const auto1 = { type: 'notification', message: 'Hi', severity: 'info' } as unknown as AutomaticCommand;
        const ctx = CreateMockAgentRunContext({
            QueuedActionableCommands: [act1],
            QueuedAutomaticCommands: [auto1],
        });
        const drained = DrainQueuedCommands(ctx, {
            step: 'Success',
            terminate: true,
            actionableCommands: [act2],
        });
        expect(drained.ActionableCommands).toEqual([act1, act2]);
        expect(drained.AutomaticCommands).toEqual([auto1]);
        expect(ctx.QueuedActionableCommands).toEqual([]);
        expect(ctx.QueuedAutomaticCommands).toEqual([]);
    });

    it('preserves and decouples payloadToolCallId vs stepToolCall across validation Retry and Failed guardrails/refusals', async () => {
        const nativeHelper = new AgentNativeToolsAndPrefixCacheHelper();
        const makeExecCtx = (validateImpl: (s: BaseAgentNextStep) => Promise<BaseAgentNextStep>, guardrailImpl?: (s: BaseAgentNextStep) => Promise<BaseAgentNextStep>) => {
            const c = CreateMockAgentRunContext({
                PromptTurnCount: 1,
                Hooks: {
                    AppendNativeAssistantTurn: (p, s) => nativeHelper.AppendNativeAssistantTurn(c, p, s),
                    AppendAgentToolResults: (p, s) => c.ActionsHelper.AppendAgentToolResults(c, p, s),
                    InsertToolResultsAfterCallTurn: (msgs, at, res) => c.ActionsHelper.InsertToolResultsAfterCallTurn(c, msgs, at, res),
                    PushToolResultTurn: (p, msg) => c.ActionsHelper.PushToolResultTurn(c, p, msg),
                    PayloadToolResult: (d) => c.ActionsHelper.PayloadToolResult(c, d),
                    ValidateNextStep: vi.fn(async (_p, s) => validateImpl(s)),
                    CheckExecutionGuardrails: vi.fn(async (_p, s) => (guardrailImpl ? guardrailImpl(s) : s)),
                },
            });
            return c;
        };

        // 1. Validation Retry on turn with already-applied payload_change_request + rejected activate_skill
        const stepExec = new AgentStepExecutionHelper();
        const retryTurn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
            text: '',
            toolCalls: [
                { id: 'c_pcr', name: 'payload_change_request', arguments: { newElements: { x: 1 } } },
                { id: 'c_sk', name: 'activate_skill', arguments: { skills: [{ name: 'UnknownSkill' }] } },
            ],
            sendResultsNatively: true,
        };
        const retryCtx = makeExecCtx(async () => ({
            step: 'Retry',
            terminate: false,
            errorMessage: "Skill 'UnknownSkill' not found",
        }));
        const retryParams = { agent: { Name: 'Coord' }, conversationMessages: [] as AgentChatMessage[] } as unknown as ExecuteAgentParams;
        await stepExec.ProcessNextStep(
            retryCtx,
            {
                step: 'Skill',
                terminate: false,
                payloadToolCallId: 'c_pcr',
                stepToolCall: { toolCallId: 'c_sk', toolName: 'activate_skill' },
                nativeTurn: retryTurn,
            },
            retryParams,
            {} as never,
            {} as never,
            {},
            {} as never
        );
        expect(retryParams.conversationMessages.map((m) => m.role)).toEqual(['assistant', 'tool']);
        const retryBlocks = retryParams.conversationMessages[1].content as Array<{ toolCallId: string; isError: boolean; content: string }>;
        expect(retryBlocks.find((b) => b.toolCallId === 'c_pcr')).toMatchObject({
            isError: false,
            content: 'Payload change applied.',
        });
        expect(retryBlocks.find((b) => b.toolCallId === 'c_sk')).toMatchObject({
            isError: true,
            content: expect.stringContaining("Skill 'UnknownSkill' not found"),
        });
        retryCtx.ActionsHelper.ReconcileUnansweredToolCalls(retryCtx, retryParams);
        expect(retryParams.conversationMessages).toHaveLength(2);

        // 2. Terminal Failed from ValidateNextStep refusal (with stepToolCall + payloadToolCallId)
        const failedStepCtx = makeExecCtx(async () => ({
            step: 'Failed',
            terminate: true,
            message: 'Sub-agent not allowed here.',
            errorMessage: 'Sub-agent not allowed here.',
        }));
        const failedStepTurn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
            text: '',
            toolCalls: [
                { id: 'c_pcr_f', name: 'payload_change_request', arguments: { newElements: { y: 2 } } },
                { id: 'c_tg_f', name: 'submit_task_graph', arguments: { workflowName: 'G', tasks: [] } },
            ],
            sendResultsNatively: true,
        };
        const failedStepParams = { agent: { Name: 'Coord' }, conversationMessages: [] as AgentChatMessage[] } as unknown as ExecuteAgentParams;
        const failedDecision: BaseAgentNextStep = {
            step: 'Tasks',
            terminate: false,
            payloadToolCallId: 'c_pcr_f',
            stepToolCall: { toolCallId: 'c_tg_f', toolName: 'submit_task_graph' },
            nativeTurn: failedStepTurn,
        };
        const outFailed = await stepExec.ProcessNextStep(
            failedStepCtx,
            failedDecision,
            failedStepParams,
            {} as never,
            {} as never,
            {},
            {} as never
        );
        expect(failedStepParams.conversationMessages.map((m) => m.role)).toEqual(['assistant', 'tool']);
        const failedStepBlocks = failedStepParams.conversationMessages[1].content as Array<{ toolCallId: string; isError: boolean; content: string }>;
        expect(failedStepBlocks.find((b) => b.toolCallId === 'c_pcr_f')).toMatchObject({ isError: false, content: 'Payload change applied.' });
        expect(failedStepBlocks.find((b) => b.toolCallId === 'c_tg_f')).toMatchObject({ isError: true, content: 'Sub-agent not allowed here.' });
        failedStepCtx.ActionsHelper.ReconcileUnansweredToolCalls(failedStepCtx, failedStepParams);
        expect(failedStepParams.conversationMessages).toHaveLength(2);
        // DeliverPipelineResult must NOT inject a fallback user message if stepToolCall was already answered on Failed
        DeliverPipelineResult(failedStepCtx, failedStepParams, outFailed, { success: true, finalOutput: null, steps: [], contextBytesSaved: 0 });
        expect(failedStepCtx.Hooks.InjectPipelineResultMessage).not.toHaveBeenCalled();

        // 3. Terminal Failed from CheckExecutionGuardrails WITHOUT stepToolCall (Actions + payload_change_request)
        const guardrailCtx = makeExecCtx(
            async (s) => s,
            async () => ({ step: 'Failed', terminate: true, errorMessage: 'Max iterations exceeded' })
        );
        const guardrailTurn: NonNullable<BaseAgentNextStep['nativeTurn']> = {
            text: '',
            toolCalls: [
                { id: 'c_pcr_g', name: 'payload_change_request', arguments: { newElements: { z: 3 } } },
                { id: 'c_act_g', name: 'run_ad_hoc_query', arguments: {} },
            ],
            sendResultsNatively: true,
        };
        const guardrailParams = { agent: { Name: 'Coord' }, conversationMessages: [] as AgentChatMessage[] } as unknown as ExecuteAgentParams;
        await stepExec.ProcessNextStep(
            guardrailCtx,
            {
                step: 'Actions',
                terminate: false,
                payloadToolCallId: 'c_pcr_g',
                actions: [{ name: 'Run Ad-hoc Query', params: {}, toolCallId: 'c_act_g' }],
                nativeTurn: guardrailTurn,
            },
            guardrailParams,
            {} as never,
            {} as never,
            {},
            {} as never
        );
        expect(guardrailParams.conversationMessages.map((m) => m.role)).toEqual(['assistant', 'tool']);
        const guardrailBlocks = guardrailParams.conversationMessages[1].content as Array<{ toolCallId: string; isError: boolean; content: string }>;
        expect(guardrailBlocks.find((b) => b.toolCallId === 'c_pcr_g')).toMatchObject({ isError: false, content: 'Payload change applied.' });
        expect(guardrailBlocks.find((b) => b.toolCallId === 'c_act_g')).toMatchObject({ isError: true, content: 'Not executed. Max iterations exceeded' });
        guardrailCtx.ActionsHelper.ReconcileUnansweredToolCalls(guardrailCtx, guardrailParams);
        expect(guardrailParams.conversationMessages).toHaveLength(2);
    });
});

describe('LoopAgentType — strict mode allows zero-turn inline writes alongside ask_user and complete_task', () => {
    const bindingsMap = unifiedBindings();

    it('allows emit_ui_commands, scratchpad_write, and memory_write alongside ask_user in strict mode', () => {
        const step = new Probe().Call(
            resultWith(
                [
                    { name: 'scratchpad_write', arguments: { taskList: { upsert: [{ id: 't1', title: 'Draft query', status: 'completed' }] } } },
                    { name: 'memory_write', arguments: { note: 'User prefers weekly breakdowns.', type: 'Preference' } },
                    { name: 'emit_ui_commands', arguments: { actionableCommands: [{ type: 'open:resource', label: 'Open', entityName: 'Queries', resourceId: 'q1' }] } },
                    { name: 'ask_user', arguments: { message: 'Should I save this query?' } },
                ],
                'NativeImplicit'
            ),
            bindingsMap,
            false,
            enabledLoopParams()
        );
        expect(step).toMatchObject({ step: 'Chat', terminate: true, message: 'Should I save this query?' });
        expect(step?.agentToolCalls?.map((c) => c.toolName)).toEqual(['scratchpad_write', 'memory_write', 'emit_ui_commands']);
    });

    it('allows scratchpad_write, memory_write, and emit_ui_commands alongside complete_task in strict mode', () => {
        const step = new Probe().Call(
            resultWith(
                [
                    { name: 'scratchpad_write', arguments: { taskList: { upsert: [{ id: 't1', title: 'Finish', status: 'completed' }] } } },
                    { name: 'memory_write', arguments: { note: 'User prefers concise tables.', type: 'Preference' } },
                    { name: 'emit_ui_commands', arguments: { automaticCommands: [{ type: 'notification', message: 'Done', severity: 'success' }] } },
                    { name: 'complete_task', arguments: { message: 'All done.' } },
                ],
                'NativeImplicit'
            ),
            bindingsMap,
            false,
            enabledLoopParams()
        );
        expect(step).toMatchObject({ step: 'Success', terminate: true, message: 'All done.' });
        expect(step?.agentToolCalls?.map((c) => c.toolName)).toEqual(['scratchpad_write', 'memory_write', 'emit_ui_commands']);
    });

    it.each(['artifact_tool', 'conversation_tool', 'ask_decisions', 'run_ad_hoc_query', 'delegate_to_research_specialist', 'run_foreach', 'payload_change_request'])(
        'still rejects %s alongside ask_user and complete_task in strict mode',
        (otherTool) => {
            const withAsk = new Probe().Call(
                resultWith(
                    [
                        { name: otherTool, arguments: {} },
                        { name: 'ask_user', arguments: { message: 'Confirm?' } },
                    ],
                    'NativeImplicit'
                ),
                bindingsMap,
                false,
                enabledLoopParams()
            );
            expect(withAsk?.step).toBe('Retry');
            expect(withAsk?.errorMessage).toMatch(/ask_user must be the only call/);
            expect(withAsk?.agentToolCalls).toBeUndefined();

            const withComplete = new Probe().Call(
                resultWith(
                    [
                        { name: otherTool, arguments: {} },
                        { name: 'complete_task', arguments: { message: 'Done.' } },
                    ],
                    'NativeImplicit'
                ),
                bindingsMap,
                false,
                enabledLoopParams()
            );
            expect(withComplete?.step).toBe('Retry');
            expect(withComplete?.errorMessage).toMatch(/complete_task must be the only call/);
            expect(withComplete?.agentToolCalls).toBeUndefined();
        }
    );

    it('does not attach inline writes when ask_user validation fails', () => {
        const step = new Probe().Call(
            resultWith(
                [
                    { name: 'emit_ui_commands', arguments: { automaticCommands: [{ type: 'notification', message: 'x', severity: 'info' }] } },
                    { name: 'ask_user', arguments: {} },
                ],
                'NativeImplicit'
            ),
            bindingsMap,
            false,
            enabledLoopParams()
        );
        expect(step?.step).toBe('Retry');
        expect(step?.agentToolCalls).toBeUndefined();
    });

    it('executes scratchpad_write taskList.upsert status-only updates against ScratchpadManager cleanly', async () => {
        const scratchpad = new ScratchpadManager();
        const host: FrameworkToolHost = {
            ApplyScratchpad: (changes) => {
                scratchpad.ApplyScratchpadChanges(changes);
                return `Scratchpad updated. ${scratchpad.GetTaskSummary()}`;
            },
            GetScratchpadTasks: () => scratchpad.GetTasks(),
            WriteMemory: async () => ({ Content: 'created', IsError: false }),
            RunArtifactTool: async () => ({ Content: 'ok', IsError: false }),
            RunConversationTool: async () => ({ Content: 'ok', IsError: false }),
            RunDecisions: async () => ({ Content: '[]', IsError: false }),
        };
        const scratchpadTool = BuildFrameworkTools(host, allFrameworkAvailability).find(
            (t) => t.Name === 'scratchpad_write'
        )!;
        const toolCtx = { CurrentPayload: {} } as never;

        // Seed task t1
        expect(
            (
                await scratchpadTool.Execute(
                    { taskList: { upsert: [{ id: 't1', title: 'Gather telemetry', status: 'in_progress' }] } },
                    toolCtx
                )
            ).IsError
        ).toBe(false);

        // (a) Status-only update with notes preserves original title
        const updated = await scratchpadTool.Execute(
            { taskList: { upsert: [{ id: 't1', status: 'completed', notes: 'Collected 14 metrics' }] } },
            toolCtx
        );
        expect(updated.IsError).toBe(false);
        expect(scratchpad.GetTasks()).toEqual([
            { id: 't1', title: 'Gather telemetry', status: 'completed', notes: 'Collected 14 metrics' },
        ]);

        // (b) Brand-new task omitting title derives fallback title from notes
        const derived = await scratchpadTool.Execute(
            { taskList: { upsert: [{ id: 't2', status: 'pending', notes: 'Verify downstream alert thresholds' }] } },
            toolCtx
        );
        expect(derived.IsError).toBe(false);
        expect(scratchpad.GetTasks().find((t) => t.id === 't2')).toEqual({
            id: 't2',
            title: 'Verify downstream alert thresholds',
            status: 'pending',
            notes: 'Verify downstream alert thresholds',
        });

        // (c) Brand-new task missing both title and notes fails validation cleanly
        const rejected = await scratchpadTool.Execute(
            { taskList: { upsert: [{ id: 't3', status: 'pending' }] } },
            toolCtx
        );
        expect(rejected.IsError).toBe(true);
    });
});
