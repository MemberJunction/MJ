import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatMessageRole, ChatParams } from '@memberjunction/ai';
import { OpenRouterLLM } from '../models/openRouter';

interface FakeCompletionChunk {
    id: string;
    model: string;
    object: string;
    created: number;
    choices: Array<{
        index: number;
        finish_reason: string | null;
        delta?: { role?: string; content?: string };
        message?: { role: string; content: string };
    }>;
    usage?: {
        prompt_tokens: number;
        completion_tokens: number;
        completion_tokens_details?: { reasoning_tokens?: number | null };
        prompt_tokens_details?: { cached_tokens?: number | null };
        cost?: number;
    };
}

function makeFakeClient(createImpl: ReturnType<typeof vi.fn>) {
    return {
        chat: {
            completions: {
                create: createImpl,
            },
        },
    };
}

function buildParams(streaming: boolean): ChatParams {
    const params = new ChatParams();
    params.model = 'openai/o3-mini';
    params.messages = [{ role: ChatMessageRole.user, content: 'Think briefly.' }];
    params.streaming = streaming;
    return params;
}

describe('OpenRouterLLM thinkingTokens inheritance from OpenAILLM', () => {
    const mockCreate = vi.fn();
    let llm: OpenRouterLLM;

    beforeEach(() => {
        mockCreate.mockReset();
        llm = new OpenRouterLLM('or-test-key');
        // Swap only the OpenAI SDK client seam so the REAL OpenRouterLLM -> OpenAILLM -> BaseLLM
        // inheritance chain runs end-to-end.
        (llm as unknown as { _openAI: ReturnType<typeof makeFakeClient> })._openAI = makeFakeClient(mockCreate);
    });

    it('preserves reasoning_tokens on non-streaming responses, explicit 0, and undefined when absent', async () => {
        mockCreate.mockResolvedValueOnce({
            id: 'gen-1',
            model: 'openai/o3-mini',
            object: 'chat.completion',
            created: 1700000000,
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }],
            usage: {
                prompt_tokens: 100,
                completion_tokens: 240,
                completion_tokens_details: { reasoning_tokens: 160 },
                cost: 0.012,
            },
        } satisfies FakeCompletionChunk);

        const withThinking = await llm.ChatCompletion(buildParams(false));
        expect(withThinking.success).toBe(true);
        expect(withThinking.data.usage.promptTokens).toBe(100);
        expect(withThinking.data.usage.completionTokens).toBe(240);
        expect(withThinking.data.usage.thinkingTokens).toBe(160);
        expect(withThinking.data.usage.cost).toBe(0.012);

        mockCreate.mockResolvedValueOnce({
            id: 'gen-2',
            model: 'openai/o3-mini',
            object: 'chat.completion',
            created: 1700000001,
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }],
            usage: {
                prompt_tokens: 50,
                completion_tokens: 20,
                completion_tokens_details: { reasoning_tokens: 0 },
            },
        } satisfies FakeCompletionChunk);

        const withZero = await llm.ChatCompletion(buildParams(false));
        expect(withZero.data.usage.thinkingTokens).toBe(0);

        mockCreate.mockResolvedValueOnce({
            id: 'gen-3',
            model: 'openai/gpt-4o-mini',
            object: 'chat.completion',
            created: 1700000002,
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'plain' } }],
            usage: { prompt_tokens: 30, completion_tokens: 10 },
        } satisfies FakeCompletionChunk);

        const absent = await llm.ChatCompletion(buildParams(false));
        expect(absent.data.usage.thinkingTokens).toBeUndefined();
    });

    it('preserves reasoning_tokens on streaming responses through the real inherited OpenAILLM path', async () => {
        const chunks: FakeCompletionChunk[] = [
            {
                id: 'gen-s1',
                model: 'openai/o3-mini',
                object: 'chat.completion.chunk',
                created: 1700000003,
                choices: [{ index: 0, finish_reason: null, delta: { role: 'assistant', content: 'ans' } }],
            },
            {
                id: 'gen-s1',
                model: 'openai/o3-mini',
                object: 'chat.completion.chunk',
                created: 1700000003,
                choices: [{ index: 0, finish_reason: 'stop', delta: { content: 'wer' } }],
                usage: {
                    prompt_tokens: 80,
                    completion_tokens: 150,
                    completion_tokens_details: { reasoning_tokens: 105 },
                    cost: 0.008,
                },
            },
        ];

        mockCreate.mockResolvedValueOnce({
            async *[Symbol.asyncIterator]() {
                for (const c of chunks) {
                    yield c;
                }
            },
        });

        const params = buildParams(true);
        params.streamingCallbacks = {
            OnContent: () => {},
            OnComplete: () => {},
            OnError: () => {},
        };

        const streamed = await llm.ChatCompletion(params);
        expect(streamed.success).toBe(true);
        expect(streamed.data.choices[0].message.content).toBe('answer');
        expect(streamed.data.usage.promptTokens).toBe(80);
        expect(streamed.data.usage.completionTokens).toBe(150);
        expect(streamed.data.usage.thinkingTokens).toBe(105);
        expect(streamed.data.usage.cost).toBe(0.008);
    });
});
