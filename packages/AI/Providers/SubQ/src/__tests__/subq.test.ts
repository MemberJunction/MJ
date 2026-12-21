import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    BaseLLM,
    CHAT_FINISH_REASON_MALFORMED_TOOL_CALL,
    CHAT_FINISH_REASON_TOOL_CALLS,
    ChatParams,
} from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';
import { OpenAILLM } from '@memberjunction/ai-openai';
import { CreateOpenAICompatibleSeamMock, OpenAICompatibleChatClient } from '@memberjunction/unit-testing';
import { SubQLLM } from '../models/subq';

const seam = CreateOpenAICompatibleSeamMock();

function createLLM(baseURL?: string): SubQLLM {
    const llm = new SubQLLM('test-key', baseURL);
    (llm as unknown as { _openAI: OpenAICompatibleChatClient })._openAI = seam.Client;
    return llm;
}

function makeParams(overrides: Partial<ChatParams> = {}): ChatParams {
    const params = new ChatParams();
    params.model = 'subq-savant-1.5';
    params.messages = [{ role: 'user', content: 'hi' }];
    Object.assign(params, overrides);
    return params;
}

describe('SubQLLM', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        seam.ScriptNonStreamingSuccess('ok', { PromptTokens: 10, CompletionTokens: 4 });
    });

    describe('Instantiation, Configuration & Registration', () => {
        it('extends OpenAILLM and defaults baseURL to https://api.subq.ai/v1', () => {
            const llm = new SubQLLM('test-key');
            expect(llm).toBeInstanceOf(OpenAILLM);
            expect(llm.OpenAI.baseURL).toBe('https://api.subq.ai/v1');
            expect(llm.SupportsStreaming).toBe(true);
            expect(llm.SupportsTools).toBe(true);
        });

        it('accepts a custom baseURL override', () => {
            const llm = new SubQLLM('test-key', 'https://proxy.example.com/subq/v1');
            expect(llm.OpenAI.baseURL).toBe('https://proxy.example.com/subq/v1');
        });

        it('registers with MJGlobal ClassFactory under BaseLLM as SubQLLM', () => {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(
                BaseLLM,
                'SubQLLM',
                'factory-test-key'
            );
            expect(instance).toBeInstanceOf(SubQLLM);
            expect((instance as SubQLLM).OpenAI.baseURL).toBe(SubQLLM.DEFAULT_BASE_URL);
        });
    });

    describe('Temperature Normalization', () => {
        it('normalizes non-1 temperatures to 1 on non-streaming requests', async () => {
            const create = vi.spyOn(seam.Client.chat.completions, 'create');
            const result = await createLLM().ChatCompletion(makeParams({ temperature: 0.2 }));

            expect(result.success).toBe(true);
            expect(create.mock.calls[0][0]).toMatchObject({ model: 'subq-savant-1.5', temperature: 1 });
        });

        it('normalizes temperature 0 to 1 on non-streaming requests', async () => {
            const create = vi.spyOn(seam.Client.chat.completions, 'create');
            await createLLM().ChatCompletion(makeParams({ temperature: 0 }));

            expect(create.mock.calls[0][0]).toMatchObject({ temperature: 1 });
        });

        it('preserves temperature 1 as 1', async () => {
            const create = vi.spyOn(seam.Client.chat.completions, 'create');
            await createLLM().ChatCompletion(makeParams({ temperature: 1 }));

            expect(create.mock.calls[0][0]).toMatchObject({ temperature: 1 });
        });

        it('leaves temperature undefined when omitted', async () => {
            const create = vi.spyOn(seam.Client.chat.completions, 'create');
            await createLLM().ChatCompletion(makeParams({ temperature: undefined }));

            expect(create.mock.calls[0][0].temperature).toBeUndefined();
        });

        it('normalizes non-1 temperatures to 1 on streaming requests and requests usage', async () => {
            seam.ScriptStreamingSuccess(['hel', 'lo'], { PromptTokens: 12, CompletionTokens: 3 });
            const create = vi.spyOn(seam.Client.chat.completions, 'create');
            const params = makeParams({
                temperature: 0.7,
                streaming: true,
                streamingCallbacks: { OnContent: () => { /* no-op */ } },
            });

            const result = await createLLM().ChatCompletion(params);

            expect(result.success).toBe(true);
            expect(result.data.choices[0].message.content).toBe('hello');
            expect(create.mock.calls[0][0]).toMatchObject({
                temperature: 1,
                stream: true,
                stream_options: { include_usage: true },
            });
        });
    });

    describe('Usage, Prompt Caching & Reasoning Metrics', () => {
        it('surfaces cached_tokens, reasoning_tokens, and message.reasoning on non-streaming responses', async () => {
            const mockResponse = {
                id: 'chatcmpl-subq-1',
                object: 'chat.completion',
                created: 1797880439,
                model: 'subq-savant-1.5',
                choices: [{
                    index: 0,
                    message: {
                        role: 'assistant',
                        content: '391',
                        reasoning: '17 * 20 = 340, 17 * 3 = 51, 340 + 51 = 391',
                    },
                    finish_reason: 'stop',
                }],
                usage: {
                    prompt_tokens: 356,
                    completion_tokens: 49,
                    total_tokens: 405,
                    prompt_tokens_details: { cached_tokens: 256 },
                    completion_tokens_details: { reasoning_tokens: 40 },
                },
            };
            vi.spyOn(seam.Client.chat.completions, 'create').mockResolvedValueOnce(
                mockResponse as unknown as Awaited<ReturnType<OpenAICompatibleChatClient['chat']['completions']['create']>>
            );

            const result = await createLLM().ChatCompletion(makeParams({ effortLevel: 'low' }));

            expect(result.success).toBe(true);
            expect(result.data.choices[0].message.content).toBe('391');
            expect(result.data.choices[0].message.thinking).toBe('17 * 20 = 340, 17 * 3 = 51, 340 + 51 = 391');
            expect(result.data.usage.promptTokens).toBe(100); // 356 total - 256 cached
            expect(result.data.usage.cacheReadTokens).toBe(256);
            expect(result.data.usage.completionTokens).toBe(49);
            expect(result.data.usage.thinkingTokens).toBe(40);
            expect(result.cacheInfo).toEqual({ cacheHit: true, cachedTokenCount: 256 });
        });

        it('surfaces cached_tokens, reasoning_tokens, and streamed reasoning deltas on streaming responses', async () => {
            async function* streamChunks(): AsyncGenerator<Record<string, unknown>> {
                yield {
                    id: 'chatcmpl-subq-stream',
                    model: 'subq-savant-1.5',
                    choices: [{ index: 0, delta: { role: 'assistant', reasoning: 'thinking...' }, finish_reason: null }],
                };
                yield {
                    id: 'chatcmpl-subq-stream',
                    model: 'subq-savant-1.5',
                    choices: [{ index: 0, delta: { content: '42' }, finish_reason: null }],
                };
                yield {
                    id: 'chatcmpl-subq-stream',
                    model: 'subq-savant-1.5',
                    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                };
                yield {
                    id: 'chatcmpl-subq-stream',
                    model: 'subq-savant-1.5',
                    choices: [],
                    usage: {
                        prompt_tokens: 200,
                        completion_tokens: 30,
                        total_tokens: 230,
                        prompt_tokens_details: { cached_tokens: 120 },
                        completion_tokens_details: { reasoning_tokens: 20 },
                    },
                };
            }
            vi.spyOn(seam.Client.chat.completions, 'create').mockResolvedValueOnce(
                streamChunks() as unknown as Awaited<ReturnType<OpenAICompatibleChatClient['chat']['completions']['create']>>
            );

            const chunks: string[] = [];
            const result = await createLLM().ChatCompletion(makeParams({
                streaming: true,
                streamingCallbacks: { OnContent: (c) => chunks.push(c) },
            }));

            expect(result.success).toBe(true);
            expect(chunks.join('')).toBe('42');
            expect(result.data.choices[0].message.content).toBe('42');
            expect(result.data.choices[0].message.thinking).toBe('thinking...');
            expect(result.data.usage.promptTokens).toBe(80); // 200 - 120 cached
            expect(result.data.usage.cacheReadTokens).toBe(120);
            expect(result.data.usage.thinkingTokens).toBe(20);
            expect(result.cacheInfo).toEqual({ cacheHit: true, cachedTokenCount: 120 });
        });

        it('preserves delta.content when delta.reasoning arrives in the same streaming chunk', async () => {
            async function* combinedStreamChunks(): AsyncGenerator<Record<string, unknown>> {
                yield {
                    id: 'chatcmpl-subq-combined',
                    model: 'subq-savant-1.5',
                    choices: [{
                        index: 0,
                        delta: { content: 'alpha', reasoning: 'rt1.1.opaque-reasoning-token' },
                        finish_reason: null,
                    }],
                };
                yield {
                    id: 'chatcmpl-subq-combined',
                    model: 'subq-savant-1.5',
                    choices: [{ index: 0, delta: { content: ' beta gamma' }, finish_reason: null }],
                };
                yield {
                    id: 'chatcmpl-subq-combined',
                    model: 'subq-savant-1.5',
                    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                };
                yield {
                    id: 'chatcmpl-subq-combined',
                    model: 'subq-savant-1.5',
                    choices: [],
                    usage: {
                        prompt_tokens: 109,
                        completion_tokens: 17,
                        total_tokens: 126,
                        prompt_tokens_details: { cached_tokens: 0 },
                        completion_tokens_details: { reasoning_tokens: 12 },
                    },
                };
            }
            vi.spyOn(seam.Client.chat.completions, 'create').mockResolvedValueOnce(
                combinedStreamChunks() as unknown as Awaited<ReturnType<OpenAICompatibleChatClient['chat']['completions']['create']>>
            );

            const chunks: string[] = [];
            const result = await createLLM().ChatCompletion(makeParams({
                streaming: true,
                streamingCallbacks: { OnContent: (c) => chunks.push(c) },
            }));

            expect(result.success).toBe(true);
            expect(chunks.join('')).toBe('alpha beta gamma');
            expect(result.data.choices[0].message.content).toBe('alpha beta gamma');
            expect(result.data.choices[0].message.thinking).toBe('rt1.1.opaque-reasoning-token');
        });
    });

    describe('Tool Calling Normalization', () => {
        it('forwards tools and named tool_choice and normalizes tool_calls even when finish_reason is stop', async () => {
            const mockResponse = {
                id: 'chatcmpl-subq-tool',
                object: 'chat.completion',
                created: 1797880439,
                model: 'subq-savant-1.5',
                choices: [{
                    index: 0,
                    message: {
                        role: 'assistant',
                        content: '',
                        reasoning: 'Need to call get_weather.',
                        tool_calls: [{
                            id: 'call_abc123',
                            type: 'function',
                            function: { name: 'get_weather', arguments: '{"city":"Austin"}' },
                        }],
                    },
                    finish_reason: 'stop',
                }],
                usage: {
                    prompt_tokens: 150,
                    completion_tokens: 25,
                    total_tokens: 175,
                    prompt_tokens_details: { cached_tokens: 0 },
                    completion_tokens_details: { reasoning_tokens: 10 },
                },
            };
            const create = vi.spyOn(seam.Client.chat.completions, 'create').mockResolvedValueOnce(
                mockResponse as unknown as Awaited<ReturnType<OpenAICompatibleChatClient['chat']['completions']['create']>>
            );

            const result = await createLLM().ChatCompletion(makeParams({
                tools: [{
                    name: 'get_weather',
                    description: 'Get weather for a city',
                    inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
                }],
                toolChoice: { type: 'tool', name: 'get_weather' },
            }));

            expect(create.mock.calls[0][0]).toMatchObject({
                tools: [{
                    type: 'function',
                    function: {
                        name: 'get_weather',
                        description: 'Get weather for a city',
                    },
                }],
                tool_choice: { type: 'function', function: { name: 'get_weather' } },
            });
            expect(result.success).toBe(true);
            expect(result.data.choices[0].finish_reason).toBe(CHAT_FINISH_REASON_TOOL_CALLS);
            expect(result.data.choices[0].message.toolCalls).toEqual([{
                id: 'call_abc123',
                name: 'get_weather',
                arguments: { city: 'Austin' },
            }]);
        });

        it('reports malformed tool call JSON instead of dropping it', async () => {
            const mockResponse = {
                id: 'chatcmpl-subq-bad-tool',
                object: 'chat.completion',
                created: 1797880439,
                model: 'subq-savant-1.5',
                choices: [{
                    index: 0,
                    message: {
                        role: 'assistant',
                        content: '',
                        tool_calls: [{
                            id: 'call_bad',
                            type: 'function',
                            function: { name: 'get_weather', arguments: '{not-json' },
                        }],
                    },
                    finish_reason: 'tool_calls',
                }],
                usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
            };
            vi.spyOn(seam.Client.chat.completions, 'create').mockResolvedValueOnce(
                mockResponse as unknown as Awaited<ReturnType<OpenAICompatibleChatClient['chat']['completions']['create']>>
            );

            const result = await createLLM().ChatCompletion(makeParams());

            expect(result.success).toBe(true);
            expect(result.data.choices[0].finish_reason).toBe(CHAT_FINISH_REASON_MALFORMED_TOOL_CALL);
        });
    });

    describe('Error Handling', () => {
        it('propagates API errors from the SDK seam', async () => {
            vi.spyOn(seam.Client.chat.completions, 'create').mockRejectedValueOnce(
                new Error('429 rate limit exceeded')
            );
            await expect(createLLM().ChatCompletion(makeParams())).rejects.toThrow('429 rate limit exceeded');
        });
    });
});
