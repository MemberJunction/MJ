/**
 * Layer 3/4 wiring on the REAL AIPromptRunner: does the gate's decision actually reach the outgoing
 * `ChatParams`, is the mode recorded for the prompt run, and does a tools-specific failure — and
 * only a tools-specific failure — trigger the single envelope retry?
 *
 * The gate's own decision table is covered in nativeToolCallingGate.test.ts. This file covers the
 * seams the gate cannot: reading the model/vendor catalog through AIEngine, resolving the model
 * VENDOR ROW from the vendor id the runner threads around, and classifying provider failures.
 *
 * Only the AIEngine catalog boundary is mocked; the runner's own methods are the real ones.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AIModelConfiguration, ChatParams, ChatResult } from '@memberjunction/ai';

/** The catalog configuration the mocked engine will return, swapped per test. */
const engineState: {
    configuration: AIModelConfiguration | null;
    lastCall?: { modelID: string; vendorRowID?: string };
} = { configuration: null };

vi.mock('@memberjunction/aiengine', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        AIEngine: {
            Instance: {
                // Keyed on TypeID, as AIEngineBase does. Referenced lazily from inside the method
                // body, so the constants below are initialized by the time a test calls it.
                IsInferenceProvider(mv: { TypeID?: string }) {
                    return mv?.TypeID === INFERENCE_TYPE_ID;
                },
                GetEffectiveModelConfiguration(modelID: string, vendorRowID?: string) {
                    engineState.lastCall = { modelID, vendorRowID };
                    return engineState.configuration;
                }
            }
        }
    };
});

import { AIPromptRunner } from '../AIPromptRunner';
import { GetToolCallingMode, GetToolCallingDecision, RecordToolCallingDecision, NativeToolCallingDecision } from '../nativeToolCallingGate';
import type { AIPromptParams } from '@memberjunction/ai-core-plus';

const VENDOR_ID = 'A1111111-1111-1111-1111-111111111111';
const VENDOR_ROW_ID = 'B2222222-2222-2222-2222-222222222222';
const DEVELOPER_ROW_ID = 'D4444444-4444-4444-4444-444444444444';
const INFERENCE_TYPE_ID = 'E5555555-5555-5555-5555-555555555555';
const DEVELOPER_TYPE_ID = 'F6666666-6666-6666-6666-666666666666';

type RunnerInternals = {
    applyNativeToolCalling(
        chatParams: ChatParams,
        prompt: unknown,
        params: unknown,
        model: unknown,
        vendorId: string | null,
        promptModelConfiguration?: unknown
    ): void;
    isToolSpecificFailure(result: ChatResult): boolean;
    isToolSpecificFailureText(text: string): boolean;
};
const priv = (r: AIPromptRunner): RunnerInternals => r as unknown as RunnerInternals;

const model = () => ({
    ID: 'C3333333-3333-3333-3333-333333333333',
    Name: 'Test Model',
    // Mirrors the real catalog: 148 of 193 shipped models carry TWO rows for the same VendorID,
    // with the Model Developer row listed FIRST. ModelVendors has no guaranteed order, so the gate
    // has to select the Inference Provider row rather than trusting position.
    ModelVendors: [
        { ID: DEVELOPER_ROW_ID, VendorID: VENDOR_ID, Status: 'Active', TypeID: DEVELOPER_TYPE_ID },
        { ID: VENDOR_ROW_ID, VendorID: VENDOR_ID, Status: 'Active', TypeID: INFERENCE_TYPE_ID }
    ]
});

const prompt = (useNative?: boolean) => ({
    Name: 'Test Prompt',
    PromptConfigurationObject: useNative === undefined ? null : { LLM: { UseNativeToolCalling: useNative } }
});

const WEATHER_TOOL = { name: 'get_weather', inputSchema: { type: 'object' } };

const failedResult = (errorMessage: string): ChatResult => {
    const r = new ChatResult(false, new Date(), new Date());
    r.data = { choices: [], usage: undefined as never };
    r.statusText = 'error';
    r.errorMessage = errorMessage;
    return r;
};

let runner: AIPromptRunner;
beforeEach(() => {
    runner = new AIPromptRunner();
    engineState.configuration = null;
    engineState.lastCall = undefined;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('applyNativeToolCalling — filling the outgoing request', () => {
    it('copies tools, choice and parallelism onto ChatParams when the gate opens', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true } };
        const chatParams = new ChatParams();

        priv(runner).applyNativeToolCalling(
            chatParams,
            prompt(true),
            { tools: [WEATHER_TOOL], toolChoice: 'required', parallelToolCalls: false },
            model(),
            VENDOR_ID
        );

        expect(chatParams.tools).toEqual([WEATHER_TOOL]);
        expect(chatParams.toolChoice).toBe('required');
        expect(chatParams.parallelToolCalls).toBe(false);
        expect(GetToolCallingMode(chatParams)).toBe('Native');
    });

    it('keeps control tools and records NativeImplicit when the catalog asks for implicit control flow', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true, NativeControlFlow: 'implicit' } };
        const chatParams = new ChatParams();
        const tools = [{ name: 'run_ad_hoc_query', description: 'x', inputSchema: { type: 'object' } }, { name: 'ask_user', description: 'y', inputSchema: { type: 'object' } }];
        priv(runner).applyNativeToolCalling(chatParams, prompt(), { tools, controlFlowToolNames: ['ask_user'] }, model(), VENDOR_ID);
        expect(chatParams.tools?.map((t) => t.name)).toEqual(['run_ad_hoc_query', 'ask_user']);
        expect(GetToolCallingMode(chatParams)).toBe('NativeImplicit');
    });

    it('records toolResults from the catalog alongside the mode', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true, NativeToolResults: true } };
        const chatParams = new ChatParams();
        priv(runner).applyNativeToolCalling(chatParams, prompt(), { tools: [WEATHER_TOOL] }, model(), VENDOR_ID);
        expect(GetToolCallingDecision(chatParams)).toMatchObject({ mode: 'Native', toolResults: true });
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true } };
        const again = new ChatParams();
        priv(runner).applyNativeToolCalling(again, prompt(), { tools: [WEATHER_TOOL] }, model(), VENDOR_ID);
        expect(GetToolCallingDecision(again)?.toolResults).toBe(false);
    });

    it('strips control tools and records Native for a hybrid model', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true } };
        const chatParams = new ChatParams();
        const tools = [{ name: 'run_ad_hoc_query', description: 'x', inputSchema: { type: 'object' } }, { name: 'ask_user', description: 'y', inputSchema: { type: 'object' } }];
        priv(runner).applyNativeToolCalling(chatParams, prompt(), { tools, controlFlowToolNames: ['ask_user'] }, model(), VENDOR_ID);
        expect(chatParams.tools?.map((t) => t.name)).toEqual(['run_ad_hoc_query']);
        expect(GetToolCallingMode(chatParams)).toBe('Native');
    });

    it('keeps a forced complete_task when the implicit model receives it', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true, NativeControlFlow: 'implicit' } };
        const chatParams = new ChatParams();
        const tools = [{ name: 'run_ad_hoc_query', description: 'x', inputSchema: { type: 'object' } }, { name: 'complete_task', description: 'y', inputSchema: { type: 'object' } }];
        priv(runner).applyNativeToolCalling(chatParams, prompt(), { tools, controlFlowToolNames: ['complete_task'], toolChoice: { name: 'complete_task' } }, model(), VENDOR_ID);
        expect(chatParams.toolChoice).toEqual({ name: 'complete_task' });
    });

    it("sends 'auto' in place of a forced complete_task to a model whose catalog rejects forced tool choice", () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true, NativeControlFlow: 'implicit', SupportsForcedToolChoice: false } };
        const chatParams = new ChatParams();
        const tools = [{ name: 'run_ad_hoc_query', description: 'x', inputSchema: { type: 'object' } }, { name: 'complete_task', description: 'y', inputSchema: { type: 'object' } }];
        priv(runner).applyNativeToolCalling(chatParams, prompt(), { tools, controlFlowToolNames: ['complete_task'], toolChoice: { name: 'complete_task' } }, model(), VENDOR_ID);
        expect(chatParams.tools?.map((t) => t.name)).toEqual(['run_ad_hoc_query', 'complete_task']);
        expect(chatParams.toolChoice).toBe('auto');
    });

    it('passes the catalog flag ChatCompletionsToolsRequireNoReasoning to ChatParams when tools go out (#6210)', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true, ChatCompletionsToolsRequireNoReasoning: true } };
        const chatParams = new ChatParams();
        priv(runner).applyNativeToolCalling(chatParams, prompt(), { tools: [WEATHER_TOOL] }, model(), VENDOR_ID);
        expect(chatParams.toolsRequireNoReasoning).toBe(true);
    });

    it('leaves toolsRequireNoReasoning unset without the flag, and on the envelope path', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true } };
        const unflagged = new ChatParams();
        priv(runner).applyNativeToolCalling(unflagged, prompt(), { tools: [WEATHER_TOOL] }, model(), VENDOR_ID);
        expect(unflagged.toolsRequireNoReasoning).toBeUndefined();

        engineState.configuration = { LLM: { SupportsNativeToolCalling: false, ChatCompletionsToolsRequireNoReasoning: true } };
        const envelope = new ChatParams();
        priv(runner).applyNativeToolCalling(envelope, prompt(true), { tools: [WEATHER_TOOL] }, model(), VENDOR_ID);
        expect(envelope.toolsRequireNoReasoning).toBeUndefined();
    });

    it("downgrades a forced complete_task to 'none' on a hybrid model, which never receives it", () => {
        // A named choice for an undeclared tool is rejected by every provider; the hybrid's terminal
        // answer is the envelope, which 'none' asks for.
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true } };
        const chatParams = new ChatParams();
        const tools = [{ name: 'run_ad_hoc_query', description: 'x', inputSchema: { type: 'object' } }, { name: 'complete_task', description: 'y', inputSchema: { type: 'object' } }];
        priv(runner).applyNativeToolCalling(chatParams, prompt(), { tools, controlFlowToolNames: ['complete_task'], toolChoice: { name: 'complete_task' } }, model(), VENDOR_ID);
        expect(chatParams.tools?.map((t) => t.name)).toEqual(['run_ad_hoc_query']);
        expect(chatParams.toolChoice).toBe('none');
    });

    it('an orchestrator with only control tools sends nothing on a hybrid model (Envelope)', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true } };
        const chatParams = new ChatParams();
        const tools = [{ name: 'delegate_to_copywriter_agent', description: 'x', inputSchema: { type: 'object' } }, { name: 'ask_user', description: 'y', inputSchema: { type: 'object' } }];
        priv(runner).applyNativeToolCalling(chatParams, prompt(), { tools, controlFlowToolNames: tools.map((t) => t.name) }, model(), VENDOR_ID);
        expect(chatParams.tools).toBeUndefined();
        expect(GetToolCallingMode(chatParams)).toBe('Envelope');
    });

    it('leaves the request untouched when capability refuses, and records Envelope', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: false } };
        const chatParams = new ChatParams();

        priv(runner).applyNativeToolCalling(
            chatParams, prompt(true), { tools: [WEATHER_TOOL] }, model(), VENDOR_ID
        );

        expect(chatParams.tools).toBeUndefined();
        expect(GetToolCallingMode(chatParams)).toBe('Envelope');
        expect(console.warn).toHaveBeenCalled();
    });

    it('records Envelope and sends nothing when the prompt never opts in', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true } };
        const chatParams = new ChatParams();

        priv(runner).applyNativeToolCalling(
            chatParams, prompt(), { tools: [WEATHER_TOOL] }, model(), VENDOR_ID
        );

        expect(chatParams.tools).toBeUndefined();
        expect(GetToolCallingMode(chatParams)).toBe('Envelope');
        expect(console.warn).not.toHaveBeenCalled();
    });

    it('resolves the model VENDOR ROW id, not the vendor id, for the catalog lookup', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true } };

        priv(runner).applyNativeToolCalling(
            new ChatParams(), prompt(true), { tools: [WEATHER_TOOL] }, model(), VENDOR_ID
        );

        expect(engineState.lastCall?.vendorRowID).toBe(VENDOR_ROW_ID);
        // Never the Model Developer row that precedes it — that row carries no ModelConfiguration,
        // so resolving it would silently drop every per-serving-path LLM.* knob, including the
        // SupportsNativeToolCalling kill switch the rollout depends on.
        expect(engineState.lastCall?.vendorRowID).not.toBe(DEVELOPER_ROW_ID);
    });

    it('ignores an inactive inference-provider row', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true } };
        const deactivated = {
            ...model(),
            ModelVendors: [{ ID: VENDOR_ROW_ID, VendorID: VENDOR_ID, Status: 'Inactive', TypeID: INFERENCE_TYPE_ID }]
        };

        priv(runner).applyNativeToolCalling(
            new ChatParams(), prompt(true), { tools: [WEATHER_TOOL] }, deactivated, VENDOR_ID
        );

        // No usable vendor row: the vendor layer is omitted rather than merged from a dead row.
        expect(engineState.lastCall?.vendorRowID).toBeUndefined();
    });

    it('omits the vendor layer entirely when no vendor was selected', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true } };

        priv(runner).applyNativeToolCalling(
            new ChatParams(), prompt(true), { tools: [WEATHER_TOOL] }, model(), null
        );

        expect(engineState.lastCall?.vendorRowID).toBeUndefined();
    });

    it('lets a prompt-model bag override the prompt bag', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true } };
        const chatParams = new ChatParams();

        priv(runner).applyNativeToolCalling(
            chatParams,
            prompt(true),
            { tools: [WEATHER_TOOL] },
            model(),
            VENDOR_ID,
            { LLM: { UseNativeToolCalling: false } }
        );

        expect(chatParams.tools).toBeUndefined();
        expect(GetToolCallingMode(chatParams)).toBe('Envelope');
    });

    it('degrades to the envelope path instead of throwing when the catalog cannot be read', () => {
        // A run that would otherwise succeed must never be failed by the gate.
        const brokenModel = { ID: 'x', Name: 'Broken', get ModelVendors(): never { throw new Error('engine not loaded'); } };
        const chatParams = new ChatParams();

        expect(() => priv(runner).applyNativeToolCalling(
            chatParams, prompt(true), { tools: [WEATHER_TOOL] }, brokenModel, VENDOR_ID
        )).not.toThrow();

        expect(chatParams.tools).toBeUndefined();
        expect(GetToolCallingMode(chatParams)).toBe('Envelope');
    });

    it('clears inherited JSON responseFormat under NativeImplicit mode, while preserving it on Envelope mode', () => {
        engineState.configuration = {
            LLM: { SupportsNativeToolCalling: true, NativeControlFlow: 'implicit', NativeToolResults: true },
        };
        const implicitParams = new ChatParams();
        implicitParams.responseFormat = 'JSON';
        priv(runner).applyNativeToolCalling(
            implicitParams,
            prompt(true),
            { tools: [WEATHER_TOOL, { name: 'complete_task', inputSchema: { type: 'object', properties: {} } }], controlFlowToolNames: ['complete_task'] },
            model(),
            VENDOR_ID
        );
        expect(GetToolCallingMode(implicitParams)).toBe('NativeImplicit');
        expect(implicitParams.responseFormat).toBeUndefined();

        const envelopeParams = new ChatParams();
        envelopeParams.responseFormat = 'JSON';
        priv(runner).applyNativeToolCalling(
            envelopeParams,
            prompt(false),
            { tools: [WEATHER_TOOL] },
            model(),
            VENDOR_ID
        );
        expect(GetToolCallingMode(envelopeParams)).toBe('Envelope');
        expect(envelopeParams.responseFormat).toBe('JSON');
    });
});

describe('hierarchical runs — the child (agent) prompt is a layer of the cascade', () => {
    // An agent runs its agent type's system prompt as the parent, with its own prompt as the first
    // child. The cascade is parent → child → AI Prompt Model row.
    const withChild = (childUseNative?: boolean) => ({
        tools: [WEATHER_TOOL],
        childPrompts: [{ childPrompt: { prompt: prompt(childUseNative) }, parentPlaceholder: 'agentPrompt' }]
    });
    const decide = (parent: ReturnType<typeof prompt>, params: unknown, row?: unknown) =>
        runner.ResolveNativeToolCallingDecision(
            parent as never, params as never, model() as never, VENDOR_ID, row as never
        );

    beforeEach(() => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: true } };
    });

    it('opens the gate when only the child prompt opts in', () => {
        expect(decide(prompt(), withChild(true)).useNativeTools).toBe(true);
    });

    it('lets the prompt-model row override the child', () => {
        expect(decide(prompt(), withChild(true), { LLM: { UseNativeToolCalling: false } }).useNativeTools).toBe(false);
    });

    it('lets the child override the parent, including an explicit false', () => {
        expect(decide(prompt(true), withChild(false)).useNativeTools).toBe(false);
    });

    it('inherits the parent when the child sets nothing', () => {
        expect(decide(prompt(true), withChild()).useNativeTools).toBe(true);
    });

    it('still loses to capability, with the warning', () => {
        engineState.configuration = { LLM: { SupportsNativeToolCalling: false } };
        const decision = decide(prompt(), withChild(true));
        expect(decision.useNativeTools).toBe(false);
        expect(decision.warning).toContain('SupportsNativeToolCalling');
    });
});

describe('isToolSpecificFailure — what earns the one envelope retry', () => {
    it('ignores a successful result', () => {
        const ok = new ChatResult(true, new Date(), new Date());
        expect(priv(runner).isToolSpecificFailure(ok)).toBe(false);
    });

    it.each([
        ['tools payload rejected', 'Invalid request: unexpected field `tools`'],
        ['tool_choice rejected', 'tool_choice: unsupported value'],
        ['Gemini malformed call', 'finishReason: MALFORMED_FUNCTION_CALL'],
        ['Anthropic schema rejection', 'tools.0.input_schema: invalid JSON Schema'],
        ['function-call wording', 'The model attempted a function call that could not be parsed']
    ])('retries on a tool-specific failure: %s', (_name, message) => {
        expect(priv(runner).isToolSpecificFailure(failedResult(message))).toBe(true);
    });

    it.each([
        ['rate limit', '429 Too Many Requests — rate limit exceeded'],
        ['context length', 'This model supports at most 8192 tokens'],
        ['network', 'socket hang up'],
        ['auth', '401 Unauthorized: invalid api key']
    ])('does NOT retry on an unrelated failure: %s', (_name, message) => {
        expect(priv(runner).isToolSpecificFailure(failedResult(message))).toBe(false);
    });

    it.each([
        ['prose that mentions tools', 'The assistant could not finish: the tools it needed were busy, try again later'],
        ['prose that mentions a tool call', 'Internal error while streaming the tool call response'],
    ])('does NOT retry on text that only mentions tools: %s', (_name, message) => {
        expect(priv(runner).isToolSpecificFailure(failedResult(message))).toBe(false);
    });

    it('does NOT retry on a rate limit even when its message names a tool field', () => {
        const limited = failedResult('Rate limit reached for requests with tool_use blocks');
        limited.errorInfo = { errorType: 'RateLimit', severity: 'Retriable', canFailover: true, context: {}, error: new Error('429') };
        expect(priv(runner).isToolSpecificFailure(limited)).toBe(false);
    });

    it('retries a classified request error that names a tool field', () => {
        const rejected = failedResult('tools.0.input_schema: invalid JSON Schema');
        rejected.errorInfo = { errorType: 'InvalidRequest', severity: 'Fatal', canFailover: false, context: {}, error: new Error('400') };
        expect(priv(runner).isToolSpecificFailure(rejected)).toBe(true);
    });

    it.each([
        ['a balance-named tool, classified as no credit', 'NoCredit', 'tools.2.input_schema: Get_Account_Balance has an invalid property'],
        ['a timeout-named property, classified as network', 'NetworkError', "tools.0.input_schema.properties.TimeoutMS: 'integer' is not valid here"]
    ])('retries a 400 schema rejection whatever the classifier called it: %s', (_name, errorType, message) => {
        const rejected = failedResult(message);
        rejected.errorInfo = { httpStatusCode: 400, errorType: errorType as 'NoCredit' | 'NetworkError', severity: 'Retriable', canFailover: true, context: {}, error: new Error('400') };
        expect(priv(runner).isToolSpecificFailure(rejected)).toBe(true);
    });

    it('retries an unclassified-status server error that names a tool field', () => {
        const rejected = failedResult('tool calling is not supported for this model');
        rejected.errorInfo = { errorType: 'ServiceUnavailable', severity: 'Retriable', canFailover: true, context: {}, error: new Error('x') };
        expect(priv(runner).isToolSpecificFailure(rejected)).toBe(true);
    });

    it('does NOT retry an authentication failure, even one naming a tool field', () => {
        const denied = failedResult('Your key is not allowed to use tool_choice');
        denied.errorInfo = { httpStatusCode: 403, errorType: 'Authentication', severity: 'Fatal', canFailover: true, context: {}, error: new Error('403') };
        expect(priv(runner).isToolSpecificFailure(denied)).toBe(false);
    });

    it('never treats a cancellation as a tool failure', () => {
        const cancelled = failedResult('Request was aborted');
        cancelled.errorInfo = {
            errorType: 'Unknown',
            severity: 'Fatal',
            canFailover: false,
            providerErrorCode: 'request_cancelled',
            context: {},
            error: new Error('aborted')
        };
        expect(priv(runner).isToolSpecificFailure(cancelled)).toBe(false);
    });
});

/**
 * Not every provider reports a rejected tools payload as a failed result. OpenAI's SDK RAISES the
 * 400, so the returned-result check never runs and a native call that should degrade to the
 * envelope hard-fails the whole prompt instead. Observed on gpt-5.6-luna at xhigh:
 * `Function tools with reasoning_effort are not supported ... in /v1/chat/completions`.
 */
describe('isToolSpecificFailureText — the thrown-rejection path', () => {
    it.each([
        ['OpenAI tools+reasoning rejection', 'Function tools with reasoning_effort are not supported for gpt-5.6-luna in /v1/chat/completions.'],
        ['Cerebras format conflict', '"tools" is incompatible with "response_format"'],
        ['bare tools rejection', 'Unrecognized request argument supplied: tools'],
        ['tool calling unsupported (Groq, Together, llama.cpp servers)', 'tool calling is not supported for this model'],
        ['Anthropic tools-list rejection', 'tools: Input should be a valid list'],
        ['llama.cpp without --jinja', '400 tools param requires --jinja flag'],
        ['llama.cpp unsupported param', '400 Unsupported param: tools'],
        ['model without tools', 'tools is not supported with this model']
    ])('recognizes %s', (_name, message) => {
        expect(priv(runner).isToolSpecificFailureText(message)).toBe(true);
    });

    it.each([
        ['rate limit', '429 Too Many Requests'],
        ['abort', 'Request was aborted.'],
        ['auth', '401 Incorrect API key provided']
    ])('leaves %s to the existing retry/failover machinery', (_name, message) => {
        expect(priv(runner).isToolSpecificFailureText(message)).toBe(false);
    });
});

/**
 * The envelope retry stripped the declarations but kept
 * the functionCall / tool_result turns, so the provider refused the retry for a second reason and
 * the loop burned its remaining attempts on the same request. The retry must see the history the
 * envelope path has always seen.
 */
describe('retryWithToolsStripped — the retry sees an envelope-shaped history', () => {
    type RetryInternals = {
        retryWithToolsStripped(
            llm: unknown,
            chatParams: ChatParams,
            bound: { Signal?: AbortSignal; TimeoutMS?: number; TimedOut: () => boolean; Dispose: () => void },
            model: unknown,
            vendorId: string | null,
            prompt: unknown,
            reason: string,
            params: AIPromptParams,
            renderedPrompt: string,
            firstRenderedPrompt: string
        ): Promise<ChatResult>;
    };
    it('re-encodes tool turns as text, strips the declarations, and records the NativeFallback mode', async () => {
        const runner = new AIPromptRunner();
        let seen: ChatParams | undefined;
        const ok = new ChatResult(true, new Date(), new Date());
        ok.data = { choices: [{ message: { role: 'assistant', content: '{"taskComplete": true}' }, finish_reason: 'stop', index: 0 }], usage: undefined as never };
        const llm = { ChatCompletion: async (p: ChatParams) => { seen = p; return ok; } };
        const chatParams = new ChatParams();
        chatParams.messages = [
            { role: 'system', content: 'The whole task is in here.' },
            { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'get_entity_details', arguments: { entityName: 'Members' } }] },
            { role: 'tool', content: [{ type: 'tool_result', toolCallId: 'call_1', toolName: 'get_entity_details', isError: false, content: '# Members' }] }
        ];
        chatParams.tools = [WEATHER_TOOL];
        chatParams.toolChoice = 'auto';
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const result = await (runner as unknown as RetryInternals).retryWithToolsStripped(
            llm, chatParams, { TimedOut: () => false, Dispose: () => undefined }, model(), VENDOR_ID, prompt(true), 'provider said no',
            { data: {} } as AIPromptParams, 'The whole task is in here.', 'The whole task is in here.'
        );
        warn.mockRestore();
        expect(result).toBe(ok);
        expect(GetToolCallingMode(result)).toBe('NativeFallback');
        expect(seen?.tools).toBeUndefined();
        expect(seen?.toolChoice).toBeUndefined();
        // The call survives as text, so the retry still sees what was asked for.
        expect(seen?.messages.map((m) => m.role)).toEqual(['system', 'assistant', 'user']);
        expect(seen?.messages[1].content).toBe('[Called get_entity_details({"entityName":"Members"})]');
        expect(seen?.messages[2].content).toBe('[Action Result] get_entity_details succeeded. # Members');
        expect(seen?.messages.some((m) => m.toolCalls || m.role === 'tool')).toBe(false);
    });
});

/**
 * #5963: a failover that ends in failure returns an error result the loop builds itself, after the
 * last attempt. It must carry that attempt's tool-calling decision, or the prompt run records NULL.
 */
describe('executeModelWithFailover — the last attempt\'s mode reaches the error result', () => {
    type FailoverInternals = {
        executeModelWithFailover(...args: unknown[]): Promise<ChatResult>;
        executeModel(...args: unknown[]): Promise<ChatResult>;
        HasCredentialsAvailable(...args: unknown[]): boolean;
    };
    const decision = (mode: NativeToolCallingDecision['mode']): NativeToolCallingDecision => ({
        useNativeTools: mode !== 'Envelope',
        mode,
        controlFlow: mode === 'NativeImplicit' ? 'implicit' : 'envelope',
        toolResults: false
    });
    const candidate = (id: string, vendorId: string) => ({
        model: { ID: id, Name: id, ModelVendors: [] },
        vendorId, vendorName: vendorId, driverClass: 'TestDriver', apiName: id,
        isPreferredVendor: false, priority: 1, source: 'prompt-model'
    });
    const eligibleFailure = (message: string, mode: NativeToolCallingDecision['mode']): ChatResult => {
        const r = failedResult(message);
        r.errorInfo = { canFailover: true, errorType: 'NetworkError', severity: 'Retriable' };
        RecordToolCallingDecision(r, decision(mode));
        return r;
    };
    const run = (r: AIPromptRunner): Promise<ChatResult> => {
        const candidates = [candidate('m-1', 'v-1'), candidate('m-2', 'v-2')];
        return (r as unknown as FailoverInternals).executeModelWithFailover(
            candidates[0].model, 'rendered prompt',
            { ID: 'p-1', Name: 'Failover Prompt', FailoverStrategy: 'NextBestModel', MaxRetries: 0, RetryDelayMS: 0 },
            { verbose: false }, 'v-1', undefined, 'system', undefined, candidates, undefined,
            'TestDriver', 'm-1', false, undefined
        );
    };
    const stub = (r: AIPromptRunner, attempts: Array<() => Promise<ChatResult>>): void => {
        const internals = r as unknown as FailoverInternals;
        vi.spyOn(internals, 'HasCredentialsAvailable').mockReturnValue(true);
        const execute = vi.spyOn(internals, 'executeModel');
        for (const attempt of attempts) {
            execute.mockImplementationOnce(attempt);
        }
    };

    it('records the mode of the last returned failure, not the first', async () => {
        stub(runner, [
            async () => eligibleFailure('fetch failed', 'Native'),
            async () => eligibleFailure('socket hang up', 'NativeImplicit')
        ]);
        vi.spyOn(console, 'log').mockImplementation(() => undefined);

        const result = await run(runner);

        expect(result.success).toBe(false);
        expect(GetToolCallingMode(result)).toBe('NativeImplicit');
        expect(GetToolCallingDecision(result)?.controlFlow).toBe('implicit');
    });

    it('records the mode a thrown non-tool error was tagged with', async () => {
        const thrown = new Error('connect ECONNREFUSED 10.0.0.5:443');
        RecordToolCallingDecision(thrown, decision('Native'));
        stub(runner, [
            async () => eligibleFailure('fetch failed', 'Envelope'),
            async () => { throw thrown; }
        ]);
        vi.spyOn(console, 'log').mockImplementation(() => undefined);

        const result = await run(runner);

        expect(result.success).toBe(false);
        expect(GetToolCallingMode(result)).toBe('Native');
    });

    it('records no mode when the last attempt failed before reaching the gate', async () => {
        stub(runner, [
            async () => eligibleFailure('fetch failed', 'Native'),
            async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:443'); }
        ]);
        vi.spyOn(console, 'log').mockImplementation(() => undefined);

        const result = await run(runner);

        expect(result.success).toBe(false);
        expect(GetToolCallingMode(result)).toBeUndefined();
    });
});
