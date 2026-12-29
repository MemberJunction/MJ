import { describe, it, expect, vi, beforeEach } from 'vitest';

// Hoist mock variables so they can be referenced inside vi.mock() factories
const mockModelClientFn = vi.hoisted(() => vi.fn());
const mockAzureKeyCredential = vi.hoisted(() => vi.fn());
const mockDefaultAzureCredential = vi.hoisted(() => vi.fn());

// Mock external SDK dependencies
vi.mock('@azure-rest/ai-inference', () => ({
    default: mockModelClientFn,
}));

vi.mock('@azure/core-auth', () => ({
    AzureKeyCredential: mockAzureKeyCredential,
}));

vi.mock('@azure/identity', () => ({
    DefaultAzureCredential: mockDefaultAzureCredential,
}));

vi.mock('@memberjunction/global', () => {
    // This suite imports the REAL @memberjunction/ai, so the mock must cover everything
    // that package reaches for at module load — not just what azure.ts itself uses.
    // BaseSingleton is one of those; omitting it fails the whole file at import time.
    const store = new Map<string, unknown>();
    class BaseSingleton<T> {
        public static getInstance<T>(this: new () => T): T {
            const key = this.name;
            if (!store.has(key)) {
                store.set(key, new this());
            }
            return store.get(key) as T;
        }
    }
    return {
        RegisterClass: () => (target: Function) => target,
        ToJSONSafe: (value: unknown) => value,
        BaseSingleton,
    };
});

import { AzureLLM } from '../models/azure';
import { ChatMessageRole, ChatParams, ChatResult } from '@memberjunction/ai';

describe('AzureLLM', () => {
    let instance: AzureLLM;
    const testApiKey = 'test-azure-api-key';

    beforeEach(() => {
        vi.clearAllMocks();
        mockModelClientFn.mockReturnValue({
            path: vi.fn().mockReturnValue({
                post: vi.fn(),
            }),
        });
        mockAzureKeyCredential.mockImplementation(function (this: Record<string, string>, key: string) {
            this.key = key;
        });
        mockDefaultAzureCredential.mockImplementation(function (this: Record<string, string>) {
            this.type = 'default';
        });
        instance = new AzureLLM(testApiKey);
    });

    describe('Constructor', () => {
        it('should create an instance with the provided API key', () => {
            expect(instance).toBeInstanceOf(AzureLLM);
        });

        it('should not initialize client until SetAdditionalSettings is called', () => {
            expect(() => (instance as ReturnType<typeof Object.create>)['Client']).toThrow(
                'Azure client not initialized'
            );
        });
    });

    describe('SupportsStreaming', () => {
        it('should return true', () => {
            expect(instance.SupportsStreaming).toBe(true);
        });
    });

    describe('SetAdditionalSettings', () => {
        it('should throw when endpoint is missing', () => {
            expect(() => instance.SetAdditionalSettings({})).toThrow(
                'Azure AI requires an endpoint URL'
            );
        });

        it('should initialize client with AzureKeyCredential when endpoint is provided', () => {
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });
            expect(mockModelClientFn).toHaveBeenCalledWith(
                'https://my-endpoint.azure.com',
                expect.objectContaining({ key: testApiKey })
            );
        });

        it('should initialize client with DefaultAzureCredential when useAzureAD is true', () => {
            instance.SetAdditionalSettings({
                endpoint: 'https://my-endpoint.azure.com',
                useAzureAD: true,
            });
            expect(mockDefaultAzureCredential).toHaveBeenCalled();
            expect(mockModelClientFn).toHaveBeenCalledWith(
                'https://my-endpoint.azure.com',
                expect.objectContaining({ type: 'default' })
            );
        });
    });

    describe('ClearAdditionalSettings', () => {
        it('should reset the client to null', () => {
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });
            instance.ClearAdditionalSettings();
            expect(() => (instance as ReturnType<typeof Object.create>)['Client']).toThrow(
                'Azure client not initialized'
            );
        });
    });

    describe('Endpoint getter', () => {
        it('should return the endpoint when set', () => {
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });
            expect(instance.Endpoint).toBe('https://my-endpoint.azure.com');
        });

        it('should throw when endpoint is not set', () => {
            expect(() => instance.Endpoint).toThrow('Azure endpoint URL not set');
        });
    });

    describe('nonStreamingChatCompletion', () => {
        it('should throw when client is not initialized', async () => {
            const params = {
                model: 'gpt-4',
                messages: [{ role: 'user' as const, content: 'Hello' }],
                temperature: 0.7,
                maxOutputTokens: 100,
            };

            await expect(
                (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params)
            ).rejects.toThrow('Azure client not initialized');
        });

        it('should make a successful request and return mapped response', async () => {
            const mockPost = vi.fn().mockResolvedValue({
                body: {
                    choices: [
                        {
                            index: 0,
                            message: { role: 'assistant', content: 'Hello there!' },
                            finish_reason: 'stop',
                        },
                    ],
                    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
                },
            });

            mockModelClientFn.mockReturnValue({
                path: vi.fn().mockReturnValue({ post: mockPost }),
            });

            instance = new AzureLLM(testApiKey);
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const params = {
                model: 'gpt-4',
                messages: [{ role: 'user' as const, content: 'Hello' }],
                temperature: 0.7,
                maxOutputTokens: 100,
            };

            const result = await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params);
            expect(result.success).toBe(true);
            expect(result.data.choices).toHaveLength(1);
            expect(result.data.choices[0].message.content).toBe('Hello there!');
            expect(result.data.choices[0].message.role).toBe('assistant');
        });

        it('should map response format JSON correctly', async () => {
            const mockPost = vi.fn().mockResolvedValue({
                body: {
                    choices: [
                        { index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' },
                    ],
                    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
                },
            });

            mockModelClientFn.mockReturnValue({
                path: vi.fn().mockReturnValue({ post: mockPost }),
            });

            instance = new AzureLLM(testApiKey);
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const params = {
                model: 'gpt-4',
                messages: [{ role: 'user' as const, content: 'Give JSON' }],
                temperature: 0.5,
                maxOutputTokens: 50,
                responseFormat: 'JSON' as const,
            };

            const result = await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params);
            expect(result.success).toBe(true);
            const requestBody = mockPost.mock.calls[0][0].body;
            expect(requestBody.response_format).toEqual({ type: 'json_object' });
        });

        it('should apply optional parameters (topP, frequencyPenalty, presencePenalty, seed, stopSequences)', async () => {
            const mockPost = vi.fn().mockResolvedValue({
                body: {
                    choices: [
                        { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
                    ],
                    usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
                },
            });

            mockModelClientFn.mockReturnValue({
                path: vi.fn().mockReturnValue({ post: mockPost }),
            });

            instance = new AzureLLM(testApiKey);
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const params = {
                model: 'gpt-4',
                messages: [{ role: 'user' as const, content: 'Test' }],
                temperature: 0.5,
                maxOutputTokens: 50,
                topP: 0.8,
                frequencyPenalty: 0.3,
                presencePenalty: 0.5,
                seed: 42,
                stopSequences: ['STOP'],
            };

            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params);
            const requestBody = mockPost.mock.calls[0][0].body;
            expect(requestBody.top_p).toBe(0.8);
            expect(requestBody.frequency_penalty).toBe(0.3);
            expect(requestBody.presence_penalty).toBe(0.5);
            expect(requestBody.seed).toBe(42);
            expect(requestBody.stop).toEqual(['STOP']);
        });

        it('should default top_p to 0.95 when not provided', async () => {
            const mockPost = vi.fn().mockResolvedValue({
                body: {
                    choices: [
                        { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
                    ],
                    usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
                },
            });

            mockModelClientFn.mockReturnValue({
                path: vi.fn().mockReturnValue({ post: mockPost }),
            });

            instance = new AzureLLM(testApiKey);
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const params = {
                model: 'gpt-4',
                messages: [{ role: 'user' as const, content: 'Test' }],
                temperature: 0.5,
                maxOutputTokens: 50,
            };

            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params);
            const requestBody = mockPost.mock.calls[0][0].body;
            expect(requestBody.top_p).toBe(0.95);
        });

        it('should return error result on API failure', async () => {
            const mockPost = vi.fn().mockRejectedValue(new Error('API unavailable'));

            mockModelClientFn.mockReturnValue({
                path: vi.fn().mockReturnValue({ post: mockPost }),
            });

            instance = new AzureLLM(testApiKey);
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const params = {
                model: 'gpt-4',
                messages: [{ role: 'user' as const, content: 'Hello' }],
                temperature: 0.7,
                maxOutputTokens: 100,
            };

            const result = await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params);
            expect(result.success).toBe(false);
            expect(result.errorMessage).toBe('API unavailable');
        });
    });

    describe('processStreamingChunk', () => {
        it('should extract content from a valid chunk', () => {
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const chunk = {
                choices: [
                    {
                        delta: { content: 'Hello' },
                        finish_reason: null,
                        index: 0,
                    },
                ],
            };

            const result = (instance as ReturnType<typeof Object.create>)['processStreamingChunk'](chunk);
            expect(result.content).toBe('Hello');
            expect(result.finishReason).toBeUndefined();
        });

        it('should return empty content when no delta content', () => {
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const chunk = {
                choices: [
                    {
                        delta: {},
                        finish_reason: 'stop',
                        index: 0,
                    },
                ],
            };

            const result = (instance as ReturnType<typeof Object.create>)['processStreamingChunk'](chunk);
            expect(result.content).toBe('');
            expect(result.finishReason).toBe('stop');
        });

        it('should extract usage from chunk when available', () => {
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const chunk = {
                choices: [{ delta: { content: '' }, finish_reason: 'stop', index: 0 }],
                usage: { prompt_tokens: 10, completion_tokens: 5 },
            };

            const result = (instance as ReturnType<typeof Object.create>)['processStreamingChunk'](chunk);
            expect(result.usage).toBeDefined();
        });
    });

    describe('finalizeStreamingResponse', () => {
        it('should create a successful ChatResult from accumulated content', () => {
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const result = (instance as ReturnType<typeof Object.create>)['finalizeStreamingResponse'](
                'Hello there!',
                { choices: [{ finish_reason: 'stop' }] },
                null
            );

            expect(result.data.choices).toHaveLength(1);
            expect(result.data.choices[0].message.content).toBe('Hello there!');
            expect(result.data.choices[0].message.role).toBe('assistant');
            expect(result.data.choices[0].finish_reason).toBe('stop');
        });

        it('should handle empty accumulated content', () => {
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const result = (instance as ReturnType<typeof Object.create>)['finalizeStreamingResponse'](
                null,
                null,
                null
            );

            expect(result.data.choices[0].message.content).toBe('');
        });
    });

    describe('getStringFromChatMessageContent', () => {
        it('should return string content as-is', () => {
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            const result = (instance as ReturnType<typeof Object.create>)['getStringFromChatMessageContent']('Hello world');
            expect(result).toBe('Hello world');
        });

        it('should join text blocks from array content', () => {
            const blocks = [
                { type: 'text', content: 'First part' },
                { type: 'text', content: 'Second part' },
                { type: 'image_url', content: 'data:image/png;base64,...' },
            ];

            const result = (instance as ReturnType<typeof Object.create>)['getStringFromChatMessageContent'](blocks);
            expect(result).toBe('First part\n\nSecond part');
        });

        it('should return empty string for non-string non-array content', () => {
            const result = (instance as ReturnType<typeof Object.create>)['getStringFromChatMessageContent'](42);
            expect(result).toBe('');
        });
    });

    describe('cancellation (ChatParams.cancellationToken)', () => {
        /** Typed view of the protected members exercised below — avoids `any`. */
        type AzureLLMInternals = {
            nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult>;
            createStreamingRequest(params: ChatParams): Promise<unknown>;
            finalizeStreamingResponse(content: string | null, lastChunk: unknown, usage: unknown): ChatResult;
        };

        let internals: AzureLLMInternals;
        let mockPost: ReturnType<typeof vi.fn>;

        const buildChatParams = (cancellationToken?: AbortSignal): ChatParams => {
            const params = new ChatParams();
            params.model = 'gpt-4o';
            params.messages = [{ role: ChatMessageRole.user, content: 'hello' }];
            params.cancellationToken = cancellationToken;
            return params;
        };

        beforeEach(() => {
            mockPost = vi.fn();
            mockModelClientFn.mockReturnValue({
                path: vi.fn().mockReturnValue({ post: mockPost }),
            });
            instance = new AzureLLM(testApiKey);
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });
            internals = instance as unknown as AzureLLMInternals;
        });

        it('passes the token as the `abortSignal` request option on the non-streaming path', async () => {
            const controller = new AbortController();
            mockPost.mockResolvedValueOnce({
                body: {
                    choices: [{ message: { content: 'hi' }, finish_reason: 'stop', index: 0 }],
                    usage: { prompt_tokens: 4, completion_tokens: 1 },
                },
            });

            await internals.nonStreamingChatCompletion(buildChatParams(controller.signal));

            expect(mockPost).toHaveBeenCalledWith(
                expect.objectContaining({ abortSignal: controller.signal })
            );
        });

        it('passes the token as the `abortSignal` request option on the streaming path', async () => {
            const controller = new AbortController();
            mockPost.mockResolvedValueOnce({ body: {} });

            await internals.createStreamingRequest(buildChatParams(controller.signal));

            expect(mockPost).toHaveBeenCalledWith(
                expect.objectContaining({ abortSignal: controller.signal })
            );
        });

        it('returns a clean, non-failover-able failure when the non-streaming request is aborted', async () => {
            const controller = new AbortController();
            const abortError = new Error('The operation was aborted.');
            abortError.name = 'AbortError';
            mockPost.mockRejectedValueOnce(abortError);
            controller.abort();

            const result = await internals.nonStreamingChatCompletion(buildChatParams(controller.signal));

            expect(result.success).toBe(false);
            expect(result.statusText).toBe('cancelled');
            expect(result.errorMessage).toMatch(/^Request was cancelled/);
            expect(result.exception).toBe(abortError);
            expect(result.errorInfo?.errorType).toBe('Cancelled');
            expect(result.errorInfo?.severity).toBe('Fatal');
            expect(result.errorInfo?.canFailover).toBe(false);
            expect(result.errorInfo?.providerErrorCode).toBe('request_cancelled');
        });

        it('makes no request when the token is already aborted', async () => {
            const controller = new AbortController();
            controller.abort();

            const result = await instance.ChatCompletion(buildChatParams(controller.signal));

            expect(mockPost).not.toHaveBeenCalled();
            expect(result.statusText).toBe('cancelled');
            expect(result.errorInfo?.errorType).toBe('Cancelled');
        });

        it('resolves a stream aborted mid-flight as cancelled rather than a truncated success', async () => {
            const controller = new AbortController();
            async function* abortedStream(): AsyncGenerator<{ choices: Array<{ delta: { content: string }; index: number }> }> {
                yield { choices: [{ delta: { content: 'partial ' }, index: 0 }] };
                // The pipeline ends the body silently once the signal fires.
                controller.abort();
            }
            mockPost.mockResolvedValueOnce({ body: abortedStream() });
            const onComplete = vi.fn();
            const params = buildChatParams(controller.signal);
            params.streaming = true;
            params.streamingCallbacks = { OnContent: vi.fn(), OnComplete: onComplete };

            const result = await instance.ChatCompletion(params);

            expect(result.success).toBe(false);
            expect(result.statusText).toBe('cancelled');
            expect(result.errorInfo?.errorType).toBe('Cancelled');
            expect(result.errorInfo?.canFailover).toBe(false);
            expect(onComplete).toHaveBeenCalledWith(result);
        });

        it('finalizes a normal stream as a success', async () => {
            mockPost.mockResolvedValueOnce({ body: {} });
            await internals.createStreamingRequest(buildChatParams());

            const result = internals.finalizeStreamingResponse('all done', null, null);
            expect(result.success).toBe(true);
            expect(result.statusText).toBe('success');
        });
    });

    describe('thinkingTokens extraction', () => {
        const internals = () => instance as unknown as {
            processStreamingChunk(chunk: unknown): { content: string; usage: { promptTokens: number; completionTokens: number; thinkingTokens?: number } | null };
            finalizeStreamingResponse(content: string, lastChunk: unknown, usage: unknown): ChatResult;
            buildUsageFromAzure(usage: unknown): { promptTokens: number; completionTokens: number; cacheReadTokens?: number; thinkingTokens?: number; totalTokens: number };
        };

        it('extracts completion_tokens_details.reasoning_tokens in buildUsageFromAzure and preserves undefined/0', () => {
            const withReasoning = internals().buildUsageFromAzure({
                prompt_tokens: 100,
                completion_tokens: 220,
                prompt_tokens_details: { cached_tokens: 30 },
                completion_tokens_details: { reasoning_tokens: 150 },
            });
            expect(withReasoning.promptTokens).toBe(70);
            expect(withReasoning.completionTokens).toBe(220);
            expect(withReasoning.cacheReadTokens).toBe(30);
            expect(withReasoning.thinkingTokens).toBe(150);
            expect(withReasoning.totalTokens).toBe(290);

            const withZero = internals().buildUsageFromAzure({
                prompt_tokens: 100,
                completion_tokens: 20,
                completion_tokens_details: { reasoning_tokens: 0 },
            });
            expect(withZero.thinkingTokens).toBe(0);

            const absent = internals().buildUsageFromAzure({ prompt_tokens: 100, completion_tokens: 20 });
            expect(absent.thinkingTokens).toBeUndefined();
        });

        it('captures reasoning_tokens from a trailing usage-only streaming chunk (choices: [])', () => {
            const processed = internals().processStreamingChunk({
                choices: [],
                usage: {
                    prompt_tokens: 60,
                    completion_tokens: 90,
                    completion_tokens_details: { reasoning_tokens: 45 },
                },
            });
            expect(processed.usage?.completionTokens).toBe(90);
            expect(processed.usage?.thinkingTokens).toBe(45);
            const result = internals().finalizeStreamingResponse('done', { choices: [] }, processed.usage);
            expect(result.data.usage.thinkingTokens).toBe(45);
        });
    });

    describe('effortLevel / reasoning_effort (#5530)', () => {
        it('sends reasoning_effort with extra-parameters: pass-through header on both non-streaming and streaming GPT-5 requests', async () => {
            const mockPost = vi.fn().mockResolvedValue({
                body: {
                    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
                    usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
                },
            });
            mockModelClientFn.mockReturnValue({
                path: vi.fn().mockReturnValue({ post: mockPost }),
            });

            instance = new AzureLLM(testApiKey);
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({
                model: 'gpt-5-mini',
                messages: [{ role: 'user' as const, content: 'Think' }],
                effortLevel: '90',
            });
            expect(mockPost.mock.calls[0][0].body.reasoning_effort).toBe('high');
            expect(mockPost.mock.calls[0][0].headers).toEqual({ 'extra-parameters': 'pass-through' });

            mockPost.mockResolvedValueOnce({ body: {} });
            await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({
                model: 'gpt-5',
                messages: [{ role: 'user' as const, content: 'Think' }],
                effortLevel: 'max',
            });
            expect(mockPost.mock.calls[1][0].body.reasoning_effort).toBe('xhigh');
            expect(mockPost.mock.calls[1][0].headers).toEqual({ 'extra-parameters': 'pass-through' });
        });

        it('maps mercury-2 effortLevel using the 4-tier Inception scale and omits reasoning_effort when unset', async () => {
            const mockPost = vi.fn().mockResolvedValue({
                body: {
                    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
                    usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
                },
            });
            mockModelClientFn.mockReturnValue({
                path: vi.fn().mockReturnValue({ post: mockPost }),
            });

            instance = new AzureLLM(testApiKey);
            instance.SetAdditionalSettings({ endpoint: 'https://my-endpoint.azure.com' });

            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({
                model: 'mercury-2',
                messages: [{ role: 'user' as const, content: 'Fast' }],
                effortLevel: '20',
            });
            expect(mockPost.mock.calls[0][0].body.reasoning_effort).toBe('instant');
            expect(mockPost.mock.calls[0][0].headers).toEqual({ 'extra-parameters': 'pass-through' });

            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({
                model: 'gpt-5',
                messages: [{ role: 'user' as const, content: 'Plain' }],
            });
            expect(mockPost.mock.calls[1][0].body.reasoning_effort).toBeUndefined();
            expect(mockPost.mock.calls[1][0].headers).toBeUndefined();
        });
    });
});
