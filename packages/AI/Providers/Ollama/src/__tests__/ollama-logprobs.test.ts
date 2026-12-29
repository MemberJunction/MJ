import { describe, it, expect, vi } from 'vitest';
import { ChatMessageRole, ChatParams } from '@memberjunction/ai';
import { OllamaLLM } from '../models/ollama-llm';

describe('OllamaLLM logprobs support', () => {
    it('forwards includeLogProbs and topLogProbs to Ollama chat API and maps response logprobs', async () => {
        const llm = new OllamaLLM();
        const mockChat = vi.fn().mockResolvedValue({
            model: 'gemma4:e2b',
            created_at: new Date(),
            message: { role: 'assistant', content: 'A' },
            done: true,
            done_reason: 'length',
            total_duration: 10_000_000,
            load_duration: 0,
            prompt_eval_count: 42,
            prompt_eval_duration: 8_000_000,
            eval_count: 1,
            eval_duration: 1_000_000,
            logprobs: [
                {
                    token: 'A',
                    logprob: -0.02,
                    top_logprobs: [
                        { token: 'A', logprob: -0.02 },
                        { token: 'B', logprob: -4.1 },
                        { token: 'none', logprob: -5.3 },
                    ],
                },
            ],
        });

        vi.spyOn(llm.OllamaClient, 'chat').mockImplementation(mockChat);

        const params = new ChatParams();
        params.model = 'gemma4:e2b';
        params.messages = [{ role: ChatMessageRole.user, content: 'Pick A or B' }];
        params.maxOutputTokens = 1;
        params.temperature = 0;
        params.includeLogProbs = true;
        params.topLogProbs = 20;

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        expect(mockChat).toHaveBeenCalledTimes(1);
        const sentRequest = mockChat.mock.calls[0][0] as { logprobs?: boolean; top_logprobs?: number };
        expect(sentRequest.logprobs).toBe(true);
        expect(sentRequest.top_logprobs).toBe(20);

        const logprobs = result.data.choices[0].logprobs;
        expect(logprobs?.content).toHaveLength(1);
        expect(logprobs?.content?.[0].token).toBe('A');
        expect(logprobs?.content?.[0].logprob).toBeCloseTo(-0.02, 5);
        expect(logprobs?.content?.[0].top_logprobs).toHaveLength(3);
        expect(logprobs?.content?.[0].top_logprobs?.[2]).toEqual({
            token: 'none',
            logprob: -5.3,
            bytes: null,
        });
    });

    it('omits logprobs fields when includeLogProbs is false', async () => {
        const llm = new OllamaLLM();
        const mockChat = vi.fn().mockResolvedValue({
            model: 'gemma4:e2b',
            created_at: new Date(),
            message: { role: 'assistant', content: 'Hello' },
            done: true,
            done_reason: 'stop',
            total_duration: 5_000_000,
            load_duration: 0,
            prompt_eval_count: 10,
            prompt_eval_duration: 3_000_000,
            eval_count: 1,
            eval_duration: 1_000_000,
        });

        vi.spyOn(llm.OllamaClient, 'chat').mockImplementation(mockChat);

        const params = new ChatParams();
        params.model = 'gemma4:e2b';
        params.messages = [{ role: ChatMessageRole.user, content: 'Hi' }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        const sentRequest = mockChat.mock.calls[0][0] as { logprobs?: boolean; top_logprobs?: number };
        expect(sentRequest.logprobs).toBeUndefined();
        expect(sentRequest.top_logprobs).toBeUndefined();
        expect(result.data.choices[0].logprobs).toBeUndefined();
    });
});
