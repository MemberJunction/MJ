import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseLLM,
    CHAT_FINISH_REASON_MALFORMED_TOOL_CALL,
    CHAT_FINISH_REASON_TOOL_CALLS,
    ChatParams,
    OpenAICompatibleProviderSettings,
} from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';
import { CreateOpenAICompatibleSeamMock, OpenAICompatibleChatClient } from '@memberjunction/unit-testing';
import { OpenAILLM } from '../models/openAI';
import {
    OpenAICompatibleLLM,
    ParseOpenAICompatibleCredential,
    ValidateOpenAICompatibleBaseURL,
} from '../models/openAICompatible';

const seam = CreateOpenAICompatibleSeamMock();

const SUBQ_CONFIG: OpenAICompatibleProviderSettings = {
    BaseURL: 'https://api.subq.ai/v1',
    APIKeyEnvSuffix: 'SubQ',
    FixedTemperature: 1,
    RejectsLegacyFunctions: true,
};

function createLLM(
    apiKey: string = 'test-subq-key',
    config: OpenAICompatibleProviderSettings = SUBQ_CONFIG
): OpenAICompatibleLLM {
    const llm = new OpenAICompatibleLLM(apiKey, config);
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

describe('OpenAICompatibleLLM', () => {
    const savedOpenAIKey = process.env.OPENAI_API_KEY;

    beforeEach(() => {
        vi.restoreAllMocks();
        seam.ScriptNonStreamingSuccess('ok', { PromptTokens: 10, CompletionTokens: 4 });
    });

    afterEach(() => {
        if (savedOpenAIKey === undefined) {
            delete process.env.OPENAI_API_KEY;
        } else {
            process.env.OPENAI_API_KEY = savedOpenAIKey;
        }
    });

    describe('Instantiation, Configuration & Registration', () => {
        it('extends OpenAILLM and targets the configured BaseURL', () => {
            const llm = new OpenAICompatibleLLM('test-key', SUBQ_CONFIG);
            expect(llm).toBeInstanceOf(OpenAILLM);
            expect(llm.OpenAI.baseURL).toBe('https://api.subq.ai/v1');
            expect(llm.ConfiguredBaseURL).toBe('https://api.subq.ai/v1');
            expect(llm.SupportsStreaming).toBe(true);
            expect(llm.SupportsTools).toBe(true);
        });

        it('registers with MJGlobal ClassFactory under BaseLLM as OpenAICompatibleLLM', () => {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(
                BaseLLM,
                'OpenAICompatibleLLM',
                'factory-test-key',
                SUBQ_CONFIG
            );
            expect(instance).toBeInstanceOf(OpenAICompatibleLLM);
            expect((instance as OpenAICompatibleLLM).OpenAI.baseURL).toBe('https://api.subq.ai/v1');
        });
    });

    describe('BaseURL & Credential Security', () => {
        it('accepts https:// URLs and rejects insecure non-loopback http:// URLs', () => {
            expect(ValidateOpenAICompatibleBaseURL('https://api.subq.ai/v1')).toBe('https://api.subq.ai/v1');
            expect(() => ValidateOpenAICompatibleBaseURL('http://api.subq.ai/v1')).toThrow(/insecure HTTP/i);
            expect(() => ValidateOpenAICompatibleBaseURL('http://api.subq.ai/v1', true)).toThrow(/insecure HTTP/i);
            expect(() => ValidateOpenAICompatibleBaseURL('ftp://api.subq.ai/v1')).toThrow(/unsupported BaseURL protocol/i);
            expect(() => ValidateOpenAICompatibleBaseURL('not-a-url')).toThrow(/invalid BaseURL/i);
        });

        it('permits loopback http:// only when AllowInsecureLocalHTTP is true', () => {
            expect(() => ValidateOpenAICompatibleBaseURL('http://localhost:8000/v1', false)).toThrow(/insecure HTTP/i);
            expect(ValidateOpenAICompatibleBaseURL('http://localhost:8000/v1', true)).toBe('http://localhost:8000/v1');
            expect(ValidateOpenAICompatibleBaseURL('http://127.0.0.1:8000/v1', true)).toBe('http://127.0.0.1:8000/v1');
        });

        it('unpacks MJ: Credentials JSON payloads (apiKey and optional endpoint)', () => {
            const parsed = ParseOpenAICompatibleCredential(
                JSON.stringify({ apiKey: 'sk-from-mj-cred', endpoint: 'https://custom.subq.ai/v1' })
            );
            expect(parsed).toEqual({ APIKey: 'sk-from-mj-cred', Endpoint: 'https://custom.subq.ai/v1' });

            const llm = new OpenAICompatibleLLM(
                JSON.stringify({ apiKey: 'sk-from-mj-cred', endpoint: 'https://custom.subq.ai/v1' }),
                { BaseURL: 'https://api.subq.ai/v1' }
            );
            expect(llm.OpenAI.baseURL).toBe('https://custom.subq.ai/v1');
            expect(llm.OpenAI.apiKey).toBe('sk-from-mj-cred');
        });

        it('fails closed on empty API key and never falls back to OPENAI_API_KEY', () => {
            process.env.OPENAI_API_KEY = 'sk-openai-should-never-leak';
            expect(() => new OpenAICompatibleLLM('', SUBQ_CONFIG)).toThrow(/AI_VENDOR_API_KEY__SUBQ/);
            expect(() => new OpenAICompatibleLLM('   ', SUBQ_CONFIG)).toThrow(/never falls back to OpenAI/i);
        });

        it('fails closed on malformed JSON credentials without echoing secret text', () => {
            expect(() => ParseOpenAICompatibleCredential('{secret-value-not-json')).toThrow(/not valid JSON/);
            try {
                ParseOpenAICompatibleCredential('{secret-value-not-json');
            } catch (e) {
                expect((e as Error).message).not.toContain('secret-value-not-json');
            }
        });

        it('refuses to execute ChatCompletion when BaseURL is missing so third-party keys never hit api.openai.com', async () => {
            const llm = createLLM('third-party-key', {});
            await expect(llm.ChatCompletion(makeParams())).rejects.toThrow(/without a configured BaseURL/i);
        });
    });

    describe('Request Adaptations (FixedTemperature, MirrorMaxTokens, Capabilities)', () => {
        it('normalizes non-matching temperature to FixedTemperature on non-streaming and streaming requests', async () => {
            const create = vi.spyOn(seam.Client.chat.completions, 'create');
            await createLLM().ChatCompletion(makeParams({ temperature: 0.2 }));
            expect(create.mock.calls[0][0]).toMatchObject({ model: 'subq-savant-1.5', temperature: 1 });

            seam.ScriptStreamingSuccess(['ok'], { PromptTokens: 5, CompletionTokens: 1 });
            await createLLM().ChatCompletion(makeParams({
                temperature: 0.7,
                streaming: true,
                streamingCallbacks: { OnContent: () => { /* no-op */ } },
            }));
            expect(create.mock.calls[1][0]).toMatchObject({
                temperature: 1,
                stream: true,
                stream_options: { include_usage: true },
            });
        });

        it('leaves temperature undefined when omitted', async () => {
            const create = vi.spyOn(seam.Client.chat.completions, 'create');
            await createLLM().ChatCompletion(makeParams({ temperature: undefined }));
            expect(create.mock.calls[0][0].temperature).toBeUndefined();
        });

        it('mirrors maxOutputTokens onto max_tokens when MirrorMaxTokens is true', async () => {
            const create = vi.spyOn(seam.Client.chat.completions, 'create');
            await createLLM('key', { BaseURL: 'https://api.example.com/v1', MirrorMaxTokens: true })
                .ChatCompletion(makeParams({ maxOutputTokens: 2048 }));
            expect(create.mock.calls[0][0]).toMatchObject({
                max_completion_tokens: 2048,
                max_tokens: 2048,
            });
        });

        it('drops response_format when tools are present and SupportsResponseFormatWithTools is false', async () => {
            const create = vi.spyOn(seam.Client.chat.completions, 'create');
            await createLLM('key', { BaseURL: 'https://api.example.com/v1', SupportsResponseFormatWithTools: false })
                .ChatCompletion(makeParams({
                    responseFormat: 'JSON',
                    tools: [{
                        name: 'lookup',
                        description: 'Lookup item',
                        inputSchema: { type: 'object', properties: {} },
                    }],
                }));
            expect(create.mock.calls[0][0]).not.toHaveProperty('response_format');
            expect(create.mock.calls[0][0]).not.toHaveProperty('functions');
            expect(create.mock.calls[0][0]).not.toHaveProperty('function_call');
        });
    });

    describe('Usage, Prompt Caching, Reasoning & Combined Streaming Deltas', () => {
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
                        reasoning: '17 * 23 = 391',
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
            expect(result.data.choices[0].message.thinking).toBe('17 * 23 = 391');
            expect(result.data.usage.promptTokens).toBe(100);
            expect(result.data.usage.cacheReadTokens).toBe(256);
            expect(result.data.usage.thinkingTokens).toBe(40);
            expect(result.cacheInfo).toEqual({ cacheHit: true, cachedTokenCount: 256 });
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
        it('forwards modern tools/tool_choice (never legacy functions) and normalizes finish_reason', async () => {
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
                        tool_calls: [{
                            id: 'call_abc123',
                            type: 'function',
                            function: { name: 'get_weather', arguments: '{"city":"Austin"}' },
                        }],
                    },
                    finish_reason: 'stop',
                }],
                usage: { prompt_tokens: 150, completion_tokens: 25, total_tokens: 175 },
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
                tools: [{ type: 'function', function: { name: 'get_weather' } }],
                tool_choice: { type: 'function', function: { name: 'get_weather' } },
            });
            expect(create.mock.calls[0][0]).not.toHaveProperty('functions');
            expect(create.mock.calls[0][0]).not.toHaveProperty('function_call');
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
            expect(result.data.choices[0].finish_reason).toBe(CHAT_FINISH_REASON_MALFORMED_TOOL_CALL);
        });
    });
});
