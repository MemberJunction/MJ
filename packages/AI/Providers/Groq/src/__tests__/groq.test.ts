import { describe, it, expect, vi, beforeEach } from 'vitest';

// Hoisted mock variables
const mockCreate = vi.hoisted(() => vi.fn());
const mockCustomFetch = vi.hoisted(
    () => vi.fn<() => ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | undefined>(() => undefined)
);
const MockGroq = vi.hoisted(() => vi.fn().mockImplementation(function (this: Record<string, unknown>) {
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

// Mock the groq-sdk
vi.mock('groq-sdk', () => ({
    default: MockGroq,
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
import { toClassicChatMessageRole as actualToClassicChatMessageRole } from '../../../../Core/src/generic/chat.types';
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
            cost?: number;
            costCurrency?: string;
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
            if (p.thinkingTokens !== undefined) u.thinkingTokens = Math.max(0, p.thinkingTokens);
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
        queueTime?: number;
        promptTime?: number;
        completionTime?: number;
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
        assistant: 'assistant' as const
    };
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
        CHAT_FINISH_REASON_TOOL_CALLS: 'tool_calls',
        // Narrows a `tool` role to the classic trio; the driver relies on it, so use the real one.
        toClassicChatMessageRole: actualToClassicChatMessageRole,
        BaseLLM,
        ModelUsage,
        ChatResult,
        ChatMessageRole,
        ChatParams,
        ChatResultChoice: {} as unknown,
        ChatMessage: {} as unknown,
        ChatMessageContentBlock: {} as unknown,
        SummarizeParams: ChatParams,
        SummarizeResult: class {},
        ClassifyParams: ChatParams,
        ClassifyResult: class {},
        ErrorAnalyzer: { analyzeError: vi.fn() }
    };
});

import { GroqLLM } from '../models/groq';
import { ChatMessageRole } from '@memberjunction/ai';

describe('GroqLLM', () => {
    let instance: GroqLLM;

    beforeEach(() => {
        vi.clearAllMocks();
        instance = new GroqLLM('test-api-key');
    });

    describe('Constructor', () => {
        it('should create an instance with an apiKey', () => {
            expect(instance).toBeInstanceOf(GroqLLM);
            expect(MockGroq).toHaveBeenCalledWith({ apiKey: 'test-api-key' });
        });

        it('should expose the Groq client via getters', () => {
            expect(instance.GroqClient).toBeDefined();
            expect(instance.client).toBeDefined();
            expect(instance.client).toBe(instance.GroqClient);
        });

        it('should forward BaseModel.CustomFetch to the Groq SDK constructor when configured (R2-9)', () => {
            const scopedFetch = vi.fn<() => Promise<Response>>();
            mockCustomFetch.mockReturnValueOnce(scopedFetch);
            MockGroq.mockClear();

            new GroqLLM('scoped-key');
            expect(MockGroq).toHaveBeenCalledWith({ apiKey: 'scoped-key', fetch: scopedFetch });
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

    describe('setGroqParamsEffortLevel', () => {
        const callMethod = (groqParams: Record<string, unknown>, params: { effortLevel?: string; model: string }): void => {
            (instance as ReturnType<typeof Object.create>)['setGroqParamsEffortLevel'](groqParams, params);
        };

        describe('GPT-OSS models', () => {
            it('should map numeric 0 to "low"', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '0', model: 'gpt-oss-large' });
                expect(groqParams.reasoning_effort).toBe('low');
            });

            it('should map numeric 33 to "low"', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '33', model: 'gpt-oss-large' });
                expect(groqParams.reasoning_effort).toBe('low');
            });

            it('should map numeric 34 to "medium"', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '34', model: 'gpt-oss-large' });
                expect(groqParams.reasoning_effort).toBe('medium');
            });

            it('should map numeric 66 to "medium"', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '66', model: 'gpt-oss-large' });
                expect(groqParams.reasoning_effort).toBe('medium');
            });

            it('should map numeric 67 to "high"', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '67', model: 'gpt-oss-large' });
                expect(groqParams.reasoning_effort).toBe('high');
            });

            it('should map numeric 100 to "high"', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '100', model: 'gpt-oss-large' });
                expect(groqParams.reasoning_effort).toBe('high');
            });

            it('should pass through string effort levels for GPT-OSS', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: 'medium', model: 'gpt-oss-model' });
                expect(groqParams.reasoning_effort).toBe('medium');
            });
        });

        describe('Qwen models', () => {
            it('should map numeric 0 to "none"', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '0', model: 'qwen-2.5-72b' });
                expect(groqParams.reasoning_effort).toBe('none');
            });

            it('should map non-zero numeric to "default"', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '50', model: 'qwen-model' });
                expect(groqParams.reasoning_effort).toBe('default');
            });

            it('should keep "default" string value as "default"', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: 'default', model: 'qwen-large' });
                expect(groqParams.reasoning_effort).toBe('default');
            });

            it('should map named effort levels ("low", "medium", "high") to "default" on Qwen instead of "none"', () => {
                const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
                try {
                    for (const level of ['low', 'medium', 'high']) {
                        const groqParams: Record<string, unknown> = {};
                        callMethod(groqParams, { effortLevel: level, model: 'qwen/qwen3-32b' });
                        expect(groqParams.reasoning_effort).toBe('default');
                    }
                    const noneParams: Record<string, unknown> = {};
                    callMethod(noneParams, { effortLevel: 'none', model: 'qwen/qwen3-32b' });
                    expect(noneParams.reasoning_effort).toBe('none');
                    expect(warnSpy).toHaveBeenCalledTimes(3);
                } finally {
                    warnSpy.mockRestore();
                }
            });
        });

        describe('Other models', () => {
            it('should not set reasoning_effort for non-GPT-OSS and non-Qwen models', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '50', model: 'llama-3.1-70b' });
                expect(groqParams.reasoning_effort).toBeUndefined();
            });

            it('should not set reasoning_effort for mixtral models', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: 'high', model: 'mixtral-8x7b' });
                expect(groqParams.reasoning_effort).toBeUndefined();
            });
        });

        describe('No effort level', () => {
            it('should not set reasoning_effort when effortLevel is undefined', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: undefined, model: 'gpt-oss-large' });
                expect(groqParams.reasoning_effort).toBeUndefined();
            });

            it('should not set reasoning_effort when effortLevel is empty string', () => {
                const groqParams: Record<string, unknown> = {};
                callMethod(groqParams, { effortLevel: '', model: 'gpt-oss-large' });
                expect(groqParams.reasoning_effort).toBeUndefined();
            });
        });
    });

    describe('assistantPrefill', () => {
        const callNonStreaming = async (params: Record<string, unknown>): Promise<unknown> => {
            return (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'].bind(instance)(params);
        };

        beforeEach(() => {
            mockCreate.mockResolvedValue({
                choices: [{ message: { role: 'assistant', content: 'response text' } }],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, queue_time: 0, prompt_time: 0, completion_time: 0 }
            });
        });

        it('should append an assistant message with prefill text when assistantPrefill is set', async () => {
            await callNonStreaming({
                model: 'llama-3.1-70b',
                messages: [
                    { role: ChatMessageRole.system, content: 'You are helpful' },
                    { role: ChatMessageRole.user, content: 'Hello' }
                ],
                assistantPrefill: 'Sure, here is'
            });

            const sentMessages = mockCreate.mock.calls[0][0].messages;
            expect(sentMessages).toHaveLength(3);
            expect(sentMessages[2]).toEqual({ role: 'assistant', content: 'Sure, here is' });
        });

        it('should NOT append a dummy OK user message when assistantPrefill is set and last message is from user', async () => {
            await callNonStreaming({
                model: 'llama-3.1-70b',
                messages: [
                    { role: ChatMessageRole.user, content: 'Hello' }
                ],
                assistantPrefill: 'Let me help'
            });

            const sentMessages = mockCreate.mock.calls[0][0].messages;
            // Should have original user message + assistant prefill, no dummy OK
            expect(sentMessages).toHaveLength(2);
            expect(sentMessages[0]).toEqual({ role: 'user', content: 'Hello' });
            expect(sentMessages[1]).toEqual({ role: 'assistant', content: 'Let me help' });
        });

        it('should NOT append a dummy OK user message when assistantPrefill is set and last message is from assistant', async () => {
            await callNonStreaming({
                model: 'llama-3.1-70b',
                messages: [
                    { role: ChatMessageRole.user, content: 'Hello' },
                    { role: ChatMessageRole.assistant, content: 'Previous reply' }
                ],
                assistantPrefill: 'Continuing from'
            });

            const sentMessages = mockCreate.mock.calls[0][0].messages;
            // Should have original messages + assistant prefill, no dummy OK
            expect(sentMessages).toHaveLength(3);
            expect(sentMessages[0]).toEqual({ role: 'user', content: 'Hello' });
            expect(sentMessages[1]).toEqual({ role: 'assistant', content: 'Previous reply' });
            expect(sentMessages[2]).toEqual({ role: 'assistant', content: 'Continuing from' });
        });

        it('should append dummy OK user message when assistantPrefill is NOT set and last message is not from user', async () => {
            await callNonStreaming({
                model: 'llama-3.1-70b',
                messages: [
                    { role: ChatMessageRole.user, content: 'Hello' },
                    { role: ChatMessageRole.assistant, content: 'Hi there' }
                ]
            });

            const sentMessages = mockCreate.mock.calls[0][0].messages;
            // Should have original messages + dummy OK user message
            expect(sentMessages).toHaveLength(3);
            expect(sentMessages[0]).toEqual({ role: 'user', content: 'Hello' });
            expect(sentMessages[1]).toEqual({ role: 'assistant', content: 'Hi there' });
            expect(sentMessages[2]).toEqual({ role: 'user', content: 'OK' });
        });

        it('should NOT append dummy OK user message when last message is already from user and no prefill', async () => {
            await callNonStreaming({
                model: 'llama-3.1-70b',
                messages: [
                    { role: ChatMessageRole.system, content: 'You are helpful' },
                    { role: ChatMessageRole.user, content: 'Hello' }
                ]
            });

            const sentMessages = mockCreate.mock.calls[0][0].messages;
            // Should have only the original messages, no extras
            expect(sentMessages).toHaveLength(2);
            expect(sentMessages[0]).toEqual({ role: 'system', content: 'You are helpful' });
            expect(sentMessages[1]).toEqual({ role: 'user', content: 'Hello' });
        });
    });

    describe('convertToGroqMessages', () => {
        const callMethod = (messages: Array<{ role: string; content: unknown }>): unknown[] => {
            return (instance as ReturnType<typeof Object.create>)['convertToGroqMessages'](messages);
        };

        it('should convert simple string messages', () => {
            const messages = [
                { role: 'system', content: 'You are helpful' },
                { role: 'user', content: 'Hello' }
            ];
            const result = callMethod(messages);
            expect(result).toHaveLength(2);
            expect(result[0]).toEqual({ role: 'system', content: 'You are helpful' });
            expect(result[1]).toEqual({ role: 'user', content: 'Hello' });
        });

        it('should convert multimodal content blocks', () => {
            const messages = [
                {
                    role: 'user',
                    content: [
                        { type: 'text', content: 'What is this?' },
                        { type: 'image_url', content: 'https://example.com/img.png' }
                    ]
                }
            ];
            const result = callMethod(messages) as Array<{ role: string; content: unknown }>;
            expect(result).toHaveLength(1);
            const content = result[0].content as Array<{ type: string }>;
            expect(content).toHaveLength(2);
            expect(content[0]).toEqual({ type: 'text', text: 'What is this?' });
            expect(content[1]).toEqual({ type: 'image_url', image_url: { url: 'https://example.com/img.png' } });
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

        const callNonStreaming = async (params: Record<string, unknown>): Promise<CancellableResult> => {
            return (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'].bind(instance)(params) as Promise<CancellableResult>;
        };
        const callCreateStream = async (params: Record<string, unknown>): Promise<AsyncIterable<unknown>> => {
            return (instance as ReturnType<typeof Object.create>)['createStreamingRequest'].bind(instance)(params) as Promise<AsyncIterable<unknown>>;
        };

        const baseParams = (signal: AbortSignal) => ({
            model: 'llama-3.1-70b',
            messages: [{ role: ChatMessageRole.user, content: 'Hello' }],
            cancellationToken: signal
        });

        it('should forward the cancellation token to the SDK on the non-streaming path', async () => {
            mockCreate.mockResolvedValue({
                choices: [{ message: { role: 'assistant', content: 'hi' } }],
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

        it('should rethrow non-cancellation SDK errors on the non-streaming path', async () => {
            mockCreate.mockRejectedValue(new Error('boom'));

            await expect(callNonStreaming(baseParams(new AbortController().signal))).rejects.toThrow('boom');
        });

        it('should forward the cancellation token on the streaming path and hand the SDK stream back unwrapped', async () => {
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

    describe('tool_use_failed recovery (#5847)', () => {
        type RecoveredResult = {
            success: boolean;
            ToolCallsRecovered?: boolean;
            data: { choices: Array<{ finish_reason: string; message: { content: string; toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }> } }> };
        };
        const callNonStreaming = async (params: Record<string, unknown>): Promise<RecoveredResult> => {
            return (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'].bind(instance)(params) as Promise<RecoveredResult>;
        };
        /** The shape groq-sdk throws for a 400: the response body is kept on `error`. */
        const toolUseFailed = (failedGeneration: string): Error & { status: number; error: unknown } =>
            Object.assign(new Error('400 tool call validation failed'), {
                status: 400,
                error: { error: { message: 'tool call validation failed', type: 'invalid_request_error', code: 'tool_use_failed', failed_generation: failedGeneration } }
            });
        const withTools = {
            model: 'qwen/qwen3.6-27b',
            messages: [{ role: ChatMessageRole.user, content: 'Draw a chart' }],
            tools: [{ name: 'create_svg_chart', inputSchema: { type: 'object', properties: { ShowGrid: { type: 'boolean' } } } }]
        };
        const qwenGeneration = '<tool_call>\n<function=create_svg_chart>\n<parameter=ChartType>\nbar\n</parameter>\n<parameter=ShowGrid>\ntrue\n</parameter>\n</function>\n</tool_call>';

        it('returns the rejected call as a tool call flagged ToolCallsRecovered', async () => {
            mockCreate.mockRejectedValue(toolUseFailed(qwenGeneration));

            const result = await callNonStreaming(withTools);

            expect(result.success).toBe(true);
            expect(result.ToolCallsRecovered).toBe(true);
            const choice = result.data.choices[0];
            expect(choice.finish_reason).toBe('tool_calls');
            expect(choice.message.toolCalls).toHaveLength(1);
            expect(choice.message.toolCalls?.[0].name).toBe('create_svg_chart');
            // The model's own values: coercion is the action layer's job, not the driver's.
            expect(choice.message.toolCalls?.[0].arguments).toEqual({ ChartType: 'bar', ShowGrid: 'true' });
            expect(choice.message.toolCalls?.[0].id).toMatch(/^call_recovered_/);
        });

        it('rethrows when the rejected call names a tool the request did not declare', async () => {
            const error = toolUseFailed('{"name": "json", "arguments": {"answer": 1}}');
            mockCreate.mockRejectedValue(error);

            await expect(callNonStreaming(withTools)).rejects.toBe(error);
        });

        it('rethrows when the request declared no tools', async () => {
            const error = toolUseFailed(qwenGeneration);
            mockCreate.mockRejectedValue(error);

            await expect(callNonStreaming({ ...withTools, tools: undefined })).rejects.toBe(error);
        });

        it('rethrows a 400 that is not tool_use_failed', async () => {
            const error = Object.assign(new Error('400 bad'), { status: 400, error: { error: { code: 'invalid_request', failed_generation: qwenGeneration } } });
            mockCreate.mockRejectedValue(error);

            await expect(callNonStreaming(withTools)).rejects.toBe(error);
        });

        it('rethrows when the failed generation cannot be parsed', async () => {
            const error = toolUseFailed('I would like to draw a chart but cannot.');
            mockCreate.mockRejectedValue(error);

            await expect(callNonStreaming(withTools)).rejects.toBe(error);
        });
    });

    describe('response_format + tools mutual exclusion', () => {
        const tool = { name: 'get_weather', inputSchema: { type: 'object', properties: {} } };
        const sentBody = (): Record<string, unknown> => mockCreate.mock.calls[0][0] as Record<string, unknown>;
        const callNonStreaming = async (params: Record<string, unknown>): Promise<unknown> =>
            (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'].bind(instance)(params);
        const callCreateStream = async (params: Record<string, unknown>): Promise<unknown> =>
            (instance as ReturnType<typeof Object.create>)['createStreamingRequest'].bind(instance)(params);

        beforeEach(() => {
            mockCreate.mockReset();
            mockCreate.mockResolvedValue({
                choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop', index: 0 }],
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
            });
        });

        it('sends response_format when no tools are declared', async () => {
            await callNonStreaming({ model: 'llama-3.3-70b-versatile', messages: [], responseFormat: 'JSON' });
            expect(sentBody().response_format).toEqual({ type: 'json_object' });
        });

        it('drops JSON response_format when tools are declared (non-streaming)', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            await callNonStreaming({ model: 'llama-3.3-70b-versatile', messages: [], responseFormat: 'JSON', tools: [tool] });

            expect(sentBody().response_format).toBeUndefined();
            expect(sentBody().tools).toBeDefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('response_format'));
            warn.mockRestore();
        });

        it('drops ModelSpecific response_format when tools are declared (non-streaming)', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            await callNonStreaming({
                model: 'llama-3.3-70b-versatile',
                messages: [],
                responseFormat: 'ModelSpecific',
                modelSpecificResponseFormat: { type: 'json_schema' },
                tools: [tool]
            });

            expect(sentBody().response_format).toBeUndefined();
            expect(sentBody().tools).toBeDefined();
            warn.mockRestore();
        });

        it('applies the same rule on the streaming path', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            await callCreateStream({ model: 'llama-3.3-70b-versatile', messages: [], responseFormat: 'JSON', tools: [tool] });

            expect(sentBody().response_format).toBeUndefined();
            expect(sentBody().tools).toBeDefined();
            warn.mockRestore();
        });
    });

    describe('thinkingTokens extraction', () => {
        it('extracts completion_tokens_details.reasoning_tokens on non-streaming and leaves undefined when absent', async () => {
            mockCreate.mockResolvedValueOnce({
                choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
                usage: {
                    prompt_tokens: 50,
                    completion_tokens: 120,
                    completion_tokens_details: { reasoning_tokens: 80 },
                },
            });
            const callNonStreaming = (instance as unknown as Record<string, (p: unknown) => Promise<{ data: { usage: { completionTokens: number; thinkingTokens?: number } } }>>)['nonStreamingChatCompletion'].bind(instance);
            const withReasoning = await callNonStreaming({
                model: 'deepseek-r1-distill-llama-70b',
                messages: [{ role: ChatMessageRole.user, content: 'hi' }],
            });
            expect(withReasoning.data.usage.completionTokens).toBe(120);
            expect(withReasoning.data.usage.thinkingTokens).toBe(80);

            mockCreate.mockResolvedValueOnce({
                choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 50, completion_tokens: 30 },
            });
            const withoutReasoning = await callNonStreaming({
                model: 'llama-3.3-70b-versatile',
                messages: [{ role: ChatMessageRole.user, content: 'hi' }],
            });
            expect(withoutReasoning.data.usage.completionTokens).toBe(30);
            expect(withoutReasoning.data.usage.thinkingTokens).toBeUndefined();
        });

        it('extracts reasoning_tokens on streaming when x_groq.usage or usage is present', () => {
            const processChunk = (instance as unknown as Record<string, (c: unknown) => { usage: Record<string, unknown> | null }>)['processStreamingChunk'].bind(instance);
            const finalize = (instance as unknown as Record<string, (c: string, l: unknown, u: unknown) => { data: { usage: { completionTokens: number; thinkingTokens?: number } } }>)['finalizeStreamingResponse'].bind(instance);

            const processed = processChunk({
                choices: [{ delta: { content: '' }, finish_reason: 'stop' }],
                x_groq: { usage: { prompt_tokens: 20, completion_tokens: 70, completion_tokens_details: { reasoning_tokens: 45 } } },
            });
            const finalized = finalize('done', { choices: [{ finish_reason: 'stop' }] }, processed.usage);
            expect(finalized.data.usage.completionTokens).toBe(70);
            expect(finalized.data.usage.thinkingTokens).toBe(45);

            const noUsage = processChunk({ choices: [{ delta: { content: 'hi' } }] });
            expect(noUsage.usage).toBeNull();
            expect(finalize('hi', { choices: [] }, undefined).data.usage.thinkingTokens).toBeUndefined();
        });

        it('captures delta.reasoning chunks into thinkingStreamState on streaming', () => {
            let accumulated = '';
            const target = instance as unknown as {
                _thinkingExtractor: { AppendThinking(chunk: string): void } | null;
                thinkingStreamState: { accumulatedThinking: string } | null;
                processStreamingChunk(chunk: unknown): { content: string };
            };
            target._thinkingExtractor = {
                AppendThinking(chunk: string) {
                    accumulated += chunk;
                    target.thinkingStreamState = { accumulatedThinking: accumulated };
                },
            };

            const res = target.processStreamingChunk({
                choices: [{ delta: { reasoning: 'Step 1. ' } }],
            });
            expect(res.content).toBe('');
            target.processStreamingChunk({
                choices: [{ delta: { reasoning: 'Step 2.', content: 'Answer' } }],
            });
            expect(target.thinkingStreamState?.accumulatedThinking).toBe('Step 1. Step 2.');
        });
    });
});
