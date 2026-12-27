import { describe, it, expect, vi, beforeEach } from 'vitest';

// Hoisted mock variables
const mockCreate = vi.hoisted(() => vi.fn());
const mockCustomFetch = vi.hoisted(
    () => vi.fn<() => ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | undefined>(() => undefined)
);
const MockCerebras = vi.hoisted(() => vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.chat = {
        completions: {
            create: mockCreate
        }
    };
}));

// Stand-in for the SDK's abort error class
const MockAPIUserAbortError = vi.hoisted(() => class MockAPIUserAbortError extends Error {
    constructor() {
        super('Request was aborted.');
        this.name = 'APIUserAbortError';
    }
});

// Mock the Cerebras SDK
vi.mock('@cerebras/cerebras_cloud_sdk', () => ({
    Cerebras: MockCerebras,
    APIUserAbortError: MockAPIUserAbortError
}));

// Mock @memberjunction/global
vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => (target: Function) => target,
    ToJSONSafe: (v: unknown) => (v == null ? null : JSON.parse(JSON.stringify(v)))
}));

// Mock @memberjunction/ai
// Imported by PATH rather than through the package barrel: the barrel pulls in the whole AI
// surface (and @memberjunction/global, which is mocked here), while this module depends only
// on chat.types. The helpers are pure functions, so the real ones are what the driver should
// be tested against — a mocked copy would be the second implementation the shared module exists to prevent.
import * as actualToolMapping from '../../../../Core/src/generic/openAICompatibleTools';
// The cancellation classification is likewise pure and shared, so the stand-in BaseLLM below builds
// its cancelled results from the real module rather than from a hand-copied shape.
import * as actualCancellation from '../../../../Core/src/generic/cancellation';

vi.mock('@memberjunction/ai', () => {
    class BaseModel {
        protected _apiKey: string;
        protected _additionalSettings: Record<string, unknown> = {};
        constructor(apiKey: string) {
            this._apiKey = apiKey;
        }
        protected get CustomFetch() {
            return mockCustomFetch();
        }
        protected BuildTransportClientOptions() {
            const customFetch = this.CustomFetch;
            return customFetch ? { fetch: customFetch } : {};
        }
    }
    class BaseLLM extends BaseModel {
        public get SupportsStreaming(): boolean { return false; }
        protected BuildNormalizedModelUsage(p: {
            rawPromptTokens: number;
            completionTokens: number;
            cacheReadTokens?: number;
            cacheWriteTokens?: number;
            thinkingTokens?: number;
            promptTokensAlreadyExcludesCache?: boolean;
        }) {
            const cacheRead = Math.max(0, p.cacheReadTokens ?? 0);
            const cacheWrite = Math.max(0, p.cacheWriteTokens ?? 0);
            const netPrompt = p.promptTokensAlreadyExcludesCache
                ? Math.max(0, p.rawPromptTokens ?? 0)
                : Math.max(0, (p.rawPromptTokens ?? 0) - cacheRead);
            const u = new ModelUsage(netPrompt, Math.max(0, p.completionTokens ?? 0));
            u.cacheReadTokens = cacheRead;
            u.cacheWriteTokens = cacheWrite;
            if (typeof p.thinkingTokens === 'number' && Number.isFinite(p.thinkingTokens)) {
                (u as ModelUsage & { thinkingTokens?: number }).thinkingTokens = Math.max(0, p.thinkingTokens);
            }
            return u;
        }
        protected FormatOpenAICompatibleTools(p: { tools?: unknown[] }) {
            return p.tools && p.tools.length > 0 ? actualToolMapping.BuildOpenAICompatibleTools(p.tools as never) : undefined;
        }
        protected FormatOpenAICompatibleToolChoice(p: { toolChoice?: unknown }) {
            return p.toolChoice !== undefined ? actualToolMapping.BuildOpenAICompatibleToolChoice(p.toolChoice as never) : undefined;
        }
        protected FormatOpenAICompatibleToolCalls(calls: unknown[]) {
            return actualToolMapping.BuildOpenAICompatibleToolCalls(calls as never);
        }
        protected FormatOpenAICompatibleToolResults(msg: unknown, providerName?: string) {
            return actualToolMapping.BuildOpenAICompatibleToolResults(msg as never, providerName ?? this.constructor.name);
        }
        protected ParseOpenAICompatibleToolCalls(raw: unknown, providerName?: string) {
            return actualToolMapping.ReadOpenAICompatibleToolCalls(raw as never, providerName ?? this.constructor.name);
        }
        protected thinkingStreamState: {
            accumulatedThinking: string;
            inThinkingBlock: boolean;
            pendingContent: string;
            thinkingComplete: boolean;
        } | null = null;
        protected extractThinkingFromContent(content: string): { content: string; thinking: string | undefined } {
            if (content.startsWith('<think>') && content.includes('</think>')) {
                const thinkStart = content.indexOf('<think>') + '<think>'.length;
                const thinkEnd = content.indexOf('</think>');
                return {
                    thinking: content.substring(thinkStart, thinkEnd).trim(),
                    content: content.substring(thinkEnd + '</think>'.length).trim()
                };
            }
            return { content, thinking: undefined };
        }
        protected initializeThinkingStreamState(): void {
            this.thinkingStreamState = {
                accumulatedThinking: '',
                inThinkingBlock: false,
                pendingContent: '',
                thinkingComplete: false
            };
        }
        protected processStreamChunkWithThinking(rawContent: string): string {
            if (!this.thinkingStreamState) return rawContent;
            return rawContent;
        }
        protected addThinkingToMessage(
            message: { role: string; content: string },
            thinking: string | undefined
        ): { role: string; content: string; thinking?: string } {
            if (thinking) {
                return { ...message, thinking };
            }
            return message;
        }
        /** Mirrors BaseLLM.IsCancellationError: an aborted signal or an abort-named error. */
        protected IsCancellationError(error: unknown, signal?: AbortSignal | null): boolean {
            return signal?.aborted === true || actualCancellation.IsAbortError(error);
        }
        /** Mirrors BaseLLM.BuildCancelledChatResult, classifying through the real shared module. */
        protected BuildCancelledChatResult(startTime: Date, options: { error?: unknown; signal?: AbortSignal | null; message?: string } = {}): ChatResult {
            const result = new ChatResult(false, startTime, new Date());
            result.data = { choices: [], usage: new ModelUsage(0, 0) };
            result.statusText = 'cancelled';
            result.errorMessage = options.message || actualCancellation.DescribeCancellation(options.signal);
            result.exception = options.error;
            result.errorInfo = actualCancellation.BuildCancellationErrorInfo({ error: options.error, signal: options.signal, provider: this.constructor.name });
            return result;
        }
    }
    class ModelUsage {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        cacheReadTokens: number = 0;
        cacheWriteTokens: number = 0;
        constructor(promptTokens: number, completionTokens: number) {
            this.promptTokens = promptTokens;
            this.completionTokens = completionTokens;
            this.totalTokens = promptTokens + completionTokens;
        }
    }
    class ChatResult {
        success: boolean;
        startTime: Date;
        endTime: Date;
        data: unknown;
        statusText: string | null = null;
        errorMessage: string | null = null;
        exception: unknown = null;
        errorInfo: unknown = null;
        modelSpecificResponseDetails: unknown = null;
        constructor(success: boolean, startTime: Date, endTime: Date) {
            this.success = success;
            this.startTime = startTime;
            this.endTime = endTime;
        }
    }
    const ChatMessageRole = {
        system: 'system' as const,
        user: 'user' as const,
        assistant: 'assistant' as const,
        tool: 'tool' as const
    };
    const toClassicChatMessageRole = (role: string): string => (role === 'tool' ? 'user' : role);
    class ChatParams {
        messages: Array<{ role: string; content: unknown }> = [];
        streaming?: boolean = false;
        effortLevel?: string;
        model: string = '';
    }
    return {
        // The OpenAI-shaped tool mapping is pure functions over plain data, and it lives in
        // @memberjunction/ai precisely so there is ONE implementation. Re-mocking it here would
        // recreate the drift the shared module exists to prevent, so use the real thing.
        buildOpenAICompatibleTools: actualToolMapping.buildOpenAICompatibleTools,
        buildOpenAICompatibleToolChoice: actualToolMapping.buildOpenAICompatibleToolChoice,
        buildOpenAICompatibleToolCalls: actualToolMapping.buildOpenAICompatibleToolCalls,
        buildOpenAICompatibleToolResults: actualToolMapping.buildOpenAICompatibleToolResults,
        extractOpenAICompatibleToolCalls: actualToolMapping.extractOpenAICompatibleToolCalls,
        ReadOpenAICompatibleToolCalls: actualToolMapping.ReadOpenAICompatibleToolCalls,
        CHAT_FINISH_REASON_MALFORMED_TOOL_CALL: 'malformed_tool_call',
        BaseLLM,
        ModelUsage,
        ChatResult,
        ChatMessageRole,
        toClassicChatMessageRole,
        ChatParams,
        ChatResultChoice: {} as unknown,
        SummarizeParams: ChatParams,
        SummarizeResult: class {},
        ClassifyParams: ChatParams,
        ClassifyResult: class {}
    };
});

import { CerebrasLLM } from '../models/cerebras';

describe('CerebrasLLM', () => {
    let instance: CerebrasLLM;

    beforeEach(() => {
        vi.clearAllMocks();
        instance = new CerebrasLLM('test-api-key');
    });

    describe('Constructor', () => {
        it('should create an instance with an apiKey', () => {
            expect(instance).toBeInstanceOf(CerebrasLLM);
            expect(MockCerebras).toHaveBeenCalledWith({ apiKey: 'test-api-key' });
        });

        it('should expose the Cerebras client via getters', () => {
            expect(instance.CerebrasClient).toBeDefined();
            expect(instance.client).toBeDefined();
            expect(instance.client).toBe(instance.CerebrasClient);
        });

        it('should forward BaseModel.CustomFetch to the Cerebras SDK constructor when configured (R2-9)', () => {
            const scopedFetch = vi.fn<() => Promise<Response>>();
            mockCustomFetch.mockReturnValueOnce(scopedFetch);
            MockCerebras.mockClear();

            new CerebrasLLM('scoped-key');
            expect(MockCerebras).toHaveBeenCalledWith({ apiKey: 'scoped-key', fetch: scopedFetch });
        });
    });

    describe('SupportsStreaming', () => {
        it('should return true', () => {
            expect(instance.SupportsStreaming).toBe(true);
        });
    });

    describe('supportsThinkingModels', () => {
        it('should return true', () => {
            const result = (instance as ReturnType<typeof Object.create>)['supportsThinkingModels']();
            expect(result).toBe(true);
        });
    });

    describe('setCerebrasParamsEffortLevel', () => {
        const callMethod = (cerebrasParams: Record<string, unknown>, params: { effortLevel?: string; model: string }): void => {
            (instance as ReturnType<typeof Object.create>)['setCerebrasParamsEffortLevel'](cerebrasParams, params);
        };

        describe('GPT-OSS models', () => {
            it('should map numeric 0 to "low"', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: '0', model: 'gpt-oss-v1' });
                expect(params.reasoning_effort).toBe('low');
            });

            it('should map numeric 33 to "low"', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: '33', model: 'gpt-oss-large' });
                expect(params.reasoning_effort).toBe('low');
            });

            it('should map numeric 34 to "medium"', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: '34', model: 'gpt-oss-large' });
                expect(params.reasoning_effort).toBe('medium');
            });

            it('should map numeric 66 to "medium"', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: '66', model: 'gpt-oss-large' });
                expect(params.reasoning_effort).toBe('medium');
            });

            it('should map numeric 67 to "high"', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: '67', model: 'gpt-oss-large' });
                expect(params.reasoning_effort).toBe('high');
            });

            it('should map numeric 100 to "high"', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: '100', model: 'gpt-oss-large' });
                expect(params.reasoning_effort).toBe('high');
            });

            it('should pass through string effort levels for GPT-OSS', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: 'high', model: 'gpt-oss-model' });
                expect(params.reasoning_effort).toBe('high');
            });
        });

        describe('Non-GPT-OSS models', () => {
            it('should not set reasoning_effort for llama models', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: '50', model: 'llama-3.3-70b' });
                expect(params.reasoning_effort).toBeUndefined();
            });

            it('should not set reasoning_effort for other models', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: 'high', model: 'deepseek-r1' });
                expect(params.reasoning_effort).toBeUndefined();
            });
        });

        describe('No effort level', () => {
            it('should not set reasoning_effort when effortLevel is undefined', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: undefined, model: 'gpt-oss-large' });
                expect(params.reasoning_effort).toBeUndefined();
            });

            it('should not set reasoning_effort when effortLevel is empty string', () => {
                const params: Record<string, unknown> = {};
                callMethod(params, { effortLevel: '', model: 'gpt-oss-large' });
                expect(params.reasoning_effort).toBeUndefined();
            });
        });
    });

    describe('Thinking extraction logic', () => {
        // This tests the extractThinkingFromContent base class method
        // used by Cerebras in nonStreamingChatCompletion

        it('should extract thinking from <think> tags', () => {
            const extractMethod = (instance as ReturnType<typeof Object.create>)['extractThinkingFromContent'].bind(instance);
            const result = extractMethod('<think>Let me analyze this</think>The actual response');
            expect(result.thinking).toBe('Let me analyze this');
            expect(result.content).toBe('The actual response');
        });

        it('should return content unchanged when no thinking tags', () => {
            const extractMethod = (instance as ReturnType<typeof Object.create>)['extractThinkingFromContent'].bind(instance);
            const result = extractMethod('Just a regular response');
            expect(result.thinking).toBeUndefined();
            expect(result.content).toBe('Just a regular response');
        });

        it('should handle empty content between think tags', () => {
            const extractMethod = (instance as ReturnType<typeof Object.create>)['extractThinkingFromContent'].bind(instance);
            const result = extractMethod('<think></think>Response here');
            expect(result.thinking).toBe('');
            expect(result.content).toBe('Response here');
        });

        it('should handle multiline thinking content', () => {
            const extractMethod = (instance as ReturnType<typeof Object.create>)['extractThinkingFromContent'].bind(instance);
            const result = extractMethod('<think>Line 1\nLine 2\nLine 3</think>Final answer');
            expect(result.thinking).toBe('Line 1\nLine 2\nLine 3');
            expect(result.content).toBe('Final answer');
        });
    });

    describe('processStreamingChunk', () => {
        const callMethod = (chunk: unknown): { content: string; finishReason?: string; usage: unknown } => {
            return (instance as ReturnType<typeof Object.create>)['processStreamingChunk'](chunk);
        };

        beforeEach(() => {
            // Initialize thinking stream state since supportsThinkingModels returns true
            (instance as ReturnType<typeof Object.create>)['initializeThinkingStreamState']();
        });

        it('should extract content from streaming chunk', () => {
            const chunk = {
                choices: [{
                    delta: { content: 'Hello from Cerebras' },
                    finish_reason: null
                }]
            };
            const result = callMethod(chunk);
            expect(result.content).toBe('Hello from Cerebras');
        });

        it('should detect finish reason', () => {
            const chunk = {
                choices: [{
                    delta: {},
                    finish_reason: 'stop'
                }]
            };
            const result = callMethod(chunk);
            expect(result.finishReason).toBe('stop');
        });

        it('should extract usage from final chunk', () => {
            const chunk = {
                choices: [{
                    delta: {},
                    finish_reason: 'stop'
                }],
                usage: {
                    prompt_tokens: 15,
                    completion_tokens: 25
                }
            };
            const result = callMethod(chunk);
            expect(result.usage).toBeDefined();
        });

        it('should return empty content for null chunk', () => {
            const result = callMethod(null);
            expect(result.content).toBe('');
        });

        it('should return empty content for chunk with no choices', () => {
            const result = callMethod({ choices: [] });
            expect(result.content).toBe('');
        });
    });

    describe('finalizeStreamingResponse', () => {
        const callMethod = (
            content: string | null | undefined,
            lastChunk: unknown,
            usage: unknown
        ): unknown => {
            return (instance as ReturnType<typeof Object.create>)['finalizeStreamingResponse'](content, lastChunk, usage);
        };

        it('should create a ChatResult with accumulated content', () => {
            (instance as ReturnType<typeof Object.create>)['initializeThinkingStreamState']();
            const result = callMethod('Final response text', null, null) as {
                data: { choices: Array<{ message: { content: string } }> };
                statusText: string;
            };
            expect(result.data.choices).toHaveLength(1);
            expect(result.data.choices[0].message.content).toBe('Final response text');
            expect(result.statusText).toBe('success');
        });

        it('should handle null content gracefully', () => {
            (instance as ReturnType<typeof Object.create>)['initializeThinkingStreamState']();
            const result = callMethod(null, null, null) as {
                data: { choices: Array<{ message: { content: string } }> };
            };
            expect(result.data.choices[0].message.content).toBe('');
        });

        it('should extract finish reason from lastChunk', () => {
            (instance as ReturnType<typeof Object.create>)['initializeThinkingStreamState']();
            const lastChunk = {
                choices: [{ finish_reason: 'length' }]
            };
            const result = callMethod('text', lastChunk, null) as {
                data: { choices: Array<{ finish_reason: string }> };
            };
            expect(result.data.choices[0].finish_reason).toBe('length');
        });
    });

    /**
     * The `tools` × `response_format` conflict: Cerebras answers
     * 400 `"tools" is incompatible with "response_format"`.
     * Native tool calling on GPT-OSS-120B/Cerebras is unusable without this, and the failure is
     * silent in unit terms — the request looks perfectly well formed right up to the API.
     */
    describe('response_format vs tools', () => {
        const callNonStreaming = (params: Record<string, unknown>): Promise<unknown> => {
            return (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']
                .bind(instance)(params) as Promise<unknown>;
        };
        const callCreateStream = (params: Record<string, unknown>): Promise<unknown> => {
            return (instance as ReturnType<typeof Object.create>)['createStreamingRequest']
                .bind(instance)(params) as Promise<unknown>;
        };
        const sentBody = (): Record<string, unknown> => mockCreate.mock.calls[0][0] as Record<string, unknown>;

        const tool = {
            name: 'get_weather',
            description: 'Look up the weather',
            parametersSchema: { type: 'object', properties: {} }
        };

        beforeEach(() => {
            mockCreate.mockResolvedValue({
                choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'stop', index: 0 }],
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
            });
        });

        it('sends response_format when no tools are declared', async () => {
            await callNonStreaming({ model: 'gpt-oss-120b', messages: [], responseFormat: 'JSON' });
            expect(sentBody().response_format).toEqual({ type: 'json_object' });
        });

        it('drops response_format when tools are declared', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            await callNonStreaming({ model: 'gpt-oss-120b', messages: [], responseFormat: 'JSON', tools: [tool] });

            expect(sentBody().response_format).toBeUndefined();
            expect(sentBody().tools).toBeDefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('response_format'));
            warn.mockRestore();
        });

        it('drops a ModelSpecific response_format too', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            await callNonStreaming({
                model: 'gpt-oss-120b',
                messages: [],
                responseFormat: 'ModelSpecific',
                modelSpecificResponseFormat: { type: 'json_schema' },
                tools: [tool]
            });

            expect(sentBody().response_format).toBeUndefined();
            warn.mockRestore();
        });

        it('applies the same rule on the streaming path', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            await callCreateStream({ model: 'gpt-oss-120b', messages: [], responseFormat: 'JSON', tools: [tool] });

            expect(sentBody().response_format).toBeUndefined();
            expect(sentBody().tools).toBeDefined();
            warn.mockRestore();
        });

        it('stays silent for a format that was never going to be sent', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            await callNonStreaming({ model: 'gpt-oss-120b', messages: [], responseFormat: 'Text', tools: [tool] });

            expect(sentBody().response_format).toBeUndefined();
            expect(warn).not.toHaveBeenCalled();
            warn.mockRestore();
        });
    });

    describe('cancellationToken', () => {
        type CancellableResult = {
            success: boolean;
            statusText: string | null;
            errorMessage: string | null;
            exception: unknown;
            errorInfo: { errorType: string; severity: string; canFailover: boolean; providerErrorCode?: string } | null;
        };

        const callNonStreaming = (params: Record<string, unknown>): Promise<CancellableResult> => {
            return (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']
                .bind(instance)(params) as Promise<CancellableResult>;
        };
        const callCreateStream = (params: Record<string, unknown>): Promise<AsyncIterable<unknown>> => {
            return (instance as ReturnType<typeof Object.create>)['createStreamingRequest']
                .bind(instance)(params) as Promise<AsyncIterable<unknown>>;
        };

        const baseParams = (signal: AbortSignal) => ({
            model: 'llama3.1-8b',
            messages: [{ role: 'user', content: 'Hello' }],
            cancellationToken: signal
        });

        it('should forward the cancellation token to the SDK on the non-streaming path', async () => {
            mockCreate.mockResolvedValue({
                choices: [{ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop', index: 0 }],
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
            });
            const controller = new AbortController();

            await callNonStreaming(baseParams(controller.signal));

            expect(mockCreate.mock.calls[0][1]).toEqual({ signal: controller.signal });
        });

        it('should return a Cancelled, non-failover-able result when the SDK raises an abort error', async () => {
            const abortError = new MockAPIUserAbortError();
            mockCreate.mockRejectedValue(abortError);

            const result = await callNonStreaming(baseParams(new AbortController().signal));

            expect(result.success).toBe(false);
            expect(result.statusText).toBe('cancelled');
            expect(result.errorMessage).toBe('Request was cancelled');
            expect(result.exception).toBe(abortError);
            expect(result.errorInfo?.errorType).toBe('Cancelled');
            expect(result.errorInfo?.severity).toBe('Fatal');
            expect(result.errorInfo?.canFailover).toBe(false);
            expect(result.errorInfo?.providerErrorCode).toBe('request_cancelled');
        });

        it('should rethrow a non-cancellation error from the non-streaming path', async () => {
            mockCreate.mockRejectedValue(new Error('boom'));

            await expect(callNonStreaming(baseParams(new AbortController().signal))).rejects.toThrow('boom');
        });

        it('should forward the token on the streaming path and hand the SDK stream back unwrapped', async () => {
            const controller = new AbortController();
            const sdkStream = {
                async *[Symbol.asyncIterator]() {
                    yield { choices: [{ delta: { content: 'partial' } }] };
                    controller.abort();
                    throw new MockAPIUserAbortError();
                }
            };
            mockCreate.mockResolvedValue(sdkStream);

            const stream = await callCreateStream(baseParams(controller.signal));

            expect(mockCreate.mock.calls[0][1]).toEqual({ signal: controller.signal });
            // The abort reaches BaseLLM's stream loop, which reports the request as cancelled.
            expect(stream).toBe(sdkStream);
        });
    });

    describe('thinkingTokens extraction', () => {
        interface ThinkingUsageView {
            promptTokens: number;
            completionTokens: number;
            thinkingTokens?: number;
        }
        interface ThinkingChatResult {
            data: { usage: ThinkingUsageView };
        }
        const callNonStreaming = (params: Record<string, unknown>): Promise<ThinkingChatResult> => {
            return (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']
                .bind(instance)(params) as Promise<ThinkingChatResult>;
        };
        const callProcessChunk = (chunk: unknown): { usage?: ThinkingUsageView } => {
            return (instance as ReturnType<typeof Object.create>)['processStreamingChunk']
                .bind(instance)(chunk) as { usage?: ThinkingUsageView };
        };
        const callFinalize = (content: string, lastChunk: unknown, usage: unknown): ThinkingChatResult => {
            return (instance as ReturnType<typeof Object.create>)['finalizeStreamingResponse']
                .bind(instance)(content, lastChunk, usage) as ThinkingChatResult;
        };

        it('extracts completion_tokens_details.reasoning_tokens on non-streaming and leaves undefined when absent', async () => {
            mockCreate.mockResolvedValueOnce({
                model: 'gpt-oss-120b',
                choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop', index: 0 }],
                usage: {
                    prompt_tokens: 100,
                    completion_tokens: 200,
                    completion_tokens_details: { reasoning_tokens: 120 },
                },
            });
            const withReasoning = await callNonStreaming({
                model: 'gpt-oss-120b',
                messages: [{ role: 'user', content: 'think' }],
            });
            expect(withReasoning.data.usage.promptTokens).toBe(100);
            expect(withReasoning.data.usage.completionTokens).toBe(200);
            expect(withReasoning.data.usage.thinkingTokens).toBe(120);

            mockCreate.mockResolvedValueOnce({
                model: 'gpt-oss-120b',
                choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop', index: 0 }],
                usage: {
                    prompt_tokens: 100,
                    completion_tokens: 40,
                    completion_tokens_details: { reasoning_tokens: 0 },
                },
            });
            const withZero = await callNonStreaming({
                model: 'gpt-oss-120b',
                messages: [{ role: 'user', content: 'no think' }],
            });
            expect(withZero.data.usage.thinkingTokens).toBe(0);

            mockCreate.mockResolvedValueOnce({
                model: 'llama3.1-8b',
                choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop', index: 0 }],
                usage: { prompt_tokens: 50, completion_tokens: 20 },
            });
            const absent = await callNonStreaming({
                model: 'llama3.1-8b',
                messages: [{ role: 'user', content: 'plain' }],
            });
            expect(absent.data.usage.thinkingTokens).toBeUndefined();
        });

        it('extracts completion_tokens_details.reasoning_tokens on streaming final chunk and leaves undefined when absent', () => {
            const finalChunk = {
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage: {
                    prompt_tokens: 80,
                    completion_tokens: 150,
                    completion_tokens_details: { reasoning_tokens: 90 },
                },
            };
            const processed = callProcessChunk(finalChunk);
            expect(processed.usage).toMatchObject({ promptTokens: 80, completionTokens: 150, thinkingTokens: 90 });

            const finalized = callFinalize('answer', finalChunk, processed.usage);
            expect(finalized.data.usage.promptTokens).toBe(80);
            expect(finalized.data.usage.completionTokens).toBe(150);
            expect(finalized.data.usage.thinkingTokens).toBe(90);

            const noReasoningChunk = {
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage: { prompt_tokens: 20, completion_tokens: 10 },
            };
            const noReasoningProcessed = callProcessChunk(noReasoningChunk);
            expect(noReasoningProcessed.usage?.thinkingTokens).toBeUndefined();
            const noReasoningFinal = callFinalize('plain', noReasoningChunk, noReasoningProcessed.usage);
            expect(noReasoningFinal.data.usage.thinkingTokens).toBeUndefined();
        });
    });
});
