/**
 * Regression tests for #6398: GPT 5.5 Instant (`gpt-5.5`) prompt runs recording 0 tokens / $0 cost.
 *
 * Verifies the real OpenAILLM driver across both non-streaming and streaming paths when:
 * - A response returns Responses API usage fields (`input_tokens` / `output_tokens` /
 *   `input_tokens_details.cached_tokens` / `output_tokens_details.reasoning_tokens`)
 * - A response nests usage under `response.usage` with an absent or empty top-level `usage`
 * - A response omits `usage`, returns `{}`, or returns all-zero counters on a non-empty call
 *   (falls back to ~4 chars/token estimation and flags `usage_estimated: true`)
 * - Standard Chat Completions usage and 100% cache hits remain exact and unflagged
 */
import { describe, it, expect } from 'vitest';
import { ChatMessageRole, ChatParams } from '@memberjunction/ai';
import { OpenAILLM } from '../models/openAI';

interface MockOpenAIClient {
    chat: {
        completions: {
            create: () => Promise<unknown>;
        };
    };
}

function createDriverWithResponse(response: unknown): OpenAILLM {
    const llm = new OpenAILLM('test-key');
    const seamClient: MockOpenAIClient = {
        chat: {
            completions: {
                create: async () => response,
            },
        },
    };
    (llm as unknown as { _openAI: MockOpenAIClient })._openAI = seamClient;
    return llm;
}

function createStreamingDriver(chunks: unknown[]): OpenAILLM {
    const llm = new OpenAILLM('test-key');
    const seamClient: MockOpenAIClient = {
        chat: {
            completions: {
                create: async () => ({
                    async *[Symbol.asyncIterator]() {
                        for (const chunk of chunks) {
                            yield chunk;
                        }
                    },
                }),
            },
        },
    };
    (llm as unknown as { _openAI: MockOpenAIClient })._openAI = seamClient;
    return llm;
}

function buildParams(model = 'gpt-5.5', content = 'Summarize the quarterly financial results in three bullets.'): ChatParams {
    const params = new ChatParams();
    params.model = model;
    params.messages = [{ role: ChatMessageRole.user, content }];
    return params;
}

function buildStreamingParams(model = 'gpt-5.5', content = 'Summarize the quarterly financial results in three bullets.'): ChatParams {
    const params = buildParams(model, content);
    params.streaming = true;
    params.streamingCallbacks = {
        OnContent: () => {},
        OnComplete: () => {},
    };
    return params;
}

describe('OpenAILLM usage parsing and fallback estimation (#6398)', () => {
    describe('non-streaming', () => {
        it('extracts Responses API usage fields (input_tokens / output_tokens / details)', async () => {
            const llm = createDriverWithResponse({
                id: 'resp-6398',
                object: 'chat.completion',
                created: 1760000000,
                model: 'gpt-5.5',
                choices: [{ index: 0, message: { role: 'assistant', content: 'Summary text.' }, finish_reason: 'stop' }],
                usage: {
                    input_tokens: 200,
                    output_tokens: 90,
                    input_tokens_details: { cached_tokens: 50 },
                    output_tokens_details: { reasoning_tokens: 30 },
                },
            });

            const result = await llm.ChatCompletion(buildParams());

            expect(result.success).toBe(true);
            expect(result.data.usage.promptTokens).toBe(150);
            expect(result.data.usage.cacheReadTokens).toBe(50);
            expect(result.data.usage.totalInputTokens).toBe(200);
            expect(result.data.usage.completionTokens).toBe(90);
            expect(result.data.usage.totalTokens).toBe(240);
            expect(result.data.usage.thinkingTokens).toBe(30);
            expect(result.cacheInfo).toEqual({ cacheHit: true, cachedTokenCount: 50 });
            expect(result.modelSpecificResponseDetails?.usage_estimated).toBeUndefined();
        });

        it('extracts usage nested under response.usage when top-level usage is empty', async () => {
            const llm = createDriverWithResponse({
                id: 'resp-nested-6398',
                object: 'response',
                created: 1760000000,
                model: 'gpt-5.5',
                choices: [{ index: 0, message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }],
                usage: {},
                response: {
                    usage: {
                        input_tokens: 120,
                        output_tokens: 45,
                    },
                },
            });

            const result = await llm.ChatCompletion(buildParams());

            expect(result.data.usage.promptTokens).toBe(120);
            expect(result.data.usage.completionTokens).toBe(45);
            expect(result.data.usage.totalTokens).toBe(165);
            expect(result.modelSpecificResponseDetails?.usage_estimated).toBeUndefined();
        });

        it('estimates tokens and flags usage_estimated when usage is missing', async () => {
            const promptText = 'A'.repeat(40);
            const completionText = 'B'.repeat(20);
            const llm = createDriverWithResponse({
                id: 'chatcmpl-missing-usage',
                object: 'chat.completion',
                created: 1760000000,
                model: 'gpt-5.5',
                choices: [{ index: 0, message: { role: 'assistant', content: completionText }, finish_reason: 'stop' }],
            });

            const result = await llm.ChatCompletion(buildParams('gpt-5.5', promptText));

            expect(result.success).toBe(true);
            expect(result.data.usage.promptTokens).toBe(10);
            expect(result.data.usage.completionTokens).toBe(5);
            expect(result.data.usage.totalTokens).toBe(15);
            expect(result.modelSpecificResponseDetails?.usage_estimated).toBe(true);
            expect(result.modelSpecificResponseDetails?.usage_details).toMatchObject({
                usage_estimated: true,
                usage_source: 'char_estimate',
            });
        });

        it('estimates tokens and flags usage_estimated when usage is empty {} or all zero on a non-empty call', async () => {
            const promptText = 'P'.repeat(80);
            const completionText = 'C'.repeat(40);

            for (const usagePayload of [{}, { prompt_tokens: 0, completion_tokens: 0 }, { input_tokens: 0, output_tokens: 0 }]) {
                const llm = createDriverWithResponse({
                    id: 'chatcmpl-zero-usage',
                    object: 'chat.completion',
                    created: 1760000000,
                    model: 'gpt-5.5',
                    choices: [{ index: 0, message: { role: 'assistant', content: completionText }, finish_reason: 'stop' }],
                    usage: usagePayload,
                });

                const result = await llm.ChatCompletion(buildParams('gpt-5.5', promptText));

                expect(result.data.usage.promptTokens).toBe(20);
                expect(result.data.usage.completionTokens).toBe(10);
                expect(result.data.usage.totalTokens).toBe(30);
                expect(result.modelSpecificResponseDetails?.usage_estimated).toBe(true);
            }
        });

        it('estimates completion tokens from tool calls when usage is absent and content is null', async () => {
            const llm = createDriverWithResponse({
                id: 'chatcmpl-tool-missing-usage',
                object: 'chat.completion',
                created: 1760000000,
                model: 'gpt-5.5',
                choices: [{
                    index: 0,
                    message: {
                        role: 'assistant',
                        content: null,
                        tool_calls: [{
                            id: 'call_1',
                            type: 'function',
                            function: { name: 'lookup_account', arguments: '{"accountId":"acct-12345"}' },
                        }],
                    },
                    finish_reason: 'tool_calls',
                }],
            });

            const result = await llm.ChatCompletion(buildParams('gpt-5.5', 'Look up acct-12345.'));

            expect(result.data.usage.promptTokens).toBeGreaterThan(0);
            expect(result.data.usage.completionTokens).toBeGreaterThan(0);
            expect(result.modelSpecificResponseDetails?.usage_estimated).toBe(true);
        });

        it('preserves standard Chat Completions usage and 100% cache hits without estimating', async () => {
            const llm = createDriverWithResponse({
                id: 'chatcmpl-cached-6398',
                object: 'chat.completion',
                created: 1760000000,
                model: 'gpt-5.5',
                choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
                usage: {
                    prompt_tokens: 100,
                    completion_tokens: 0,
                    prompt_tokens_details: { cached_tokens: 100 },
                },
            });

            const result = await llm.ChatCompletion(buildParams('gpt-5.5', 'Cached prompt.'));

            expect(result.data.usage.promptTokens).toBe(0);
            expect(result.data.usage.cacheReadTokens).toBe(100);
            expect(result.data.usage.completionTokens).toBe(0);
            expect(result.modelSpecificResponseDetails?.usage_estimated).toBeUndefined();
        });
    });

    describe('streaming', () => {
        it('extracts Responses API usage from the trailing streaming chunk', async () => {
            const llm = createStreamingDriver([
                { model: 'gpt-5.5', choices: [{ index: 0, delta: { content: 'Hello ' }, finish_reason: null }] },
                { model: 'gpt-5.5', choices: [{ index: 0, delta: { content: 'world.' }, finish_reason: 'stop' }] },
                {
                    model: 'gpt-5.5',
                    choices: [],
                    usage: {
                        input_tokens: 160,
                        output_tokens: 40,
                        input_tokens_details: { cached_tokens: 60 },
                        output_tokens_details: { reasoning_tokens: 12 },
                    },
                },
            ]);

            const result = await llm.ChatCompletion(buildStreamingParams());

            expect(result.success).toBe(true);
            expect(result.data.usage.promptTokens).toBe(100);
            expect(result.data.usage.cacheReadTokens).toBe(60);
            expect(result.data.usage.completionTokens).toBe(40);
            expect(result.data.usage.thinkingTokens).toBe(12);
            expect(result.modelSpecificResponseDetails?.usage_estimated).toBeUndefined();
        });

        it('falls back to char estimation when a stream ends without any usage chunk', async () => {
            const promptText = 'X'.repeat(60);
            const llm = createStreamingDriver([
                { model: 'gpt-5.5', choices: [{ index: 0, delta: { content: 'Y'.repeat(16) }, finish_reason: null }] },
                { model: 'gpt-5.5', choices: [{ index: 0, delta: { content: 'Z'.repeat(8) }, finish_reason: 'stop' }] },
            ]);

            const result = await llm.ChatCompletion(buildStreamingParams('gpt-5.5', promptText));

            expect(result.success).toBe(true);
            expect(result.data.usage.promptTokens).toBe(15);
            expect(result.data.usage.completionTokens).toBe(6);
            expect(result.data.usage.totalTokens).toBe(21);
            expect(result.modelSpecificResponseDetails?.usage_estimated).toBe(true);
            expect(result.modelSpecificResponseDetails?.usage_details).toMatchObject({
                usage_estimated: true,
                usage_source: 'char_estimate',
            });
        });

        it('does not overwrite valid streamed usage with a trailing empty usage object', async () => {
            const llm = createStreamingDriver([
                { model: 'gpt-5.5', choices: [{ index: 0, delta: { content: 'Answer.' }, finish_reason: 'stop' }] },
                { model: 'gpt-5.5', choices: [], usage: { prompt_tokens: 90, completion_tokens: 25 } },
                { model: 'gpt-5.5', choices: [], usage: {} },
            ]);

            const result = await llm.ChatCompletion(buildStreamingParams());

            expect(result.data.usage.promptTokens).toBe(90);
            expect(result.data.usage.completionTokens).toBe(25);
            expect(result.modelSpecificResponseDetails?.usage_estimated).toBeUndefined();
        });
    });
});
