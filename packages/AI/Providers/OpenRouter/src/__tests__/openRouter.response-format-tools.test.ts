/**
 * End-to-end unit test running REAL OpenRouterLLM + REAL OpenAILLM (mocking only the OpenAI SDK
 * client seam) to verify that OpenRouterLLM omits `response_format` when native `tools` are
 * declared and preserves `response_format` when no tools are declared.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatParams, ChatMessageRole } from '@memberjunction/ai';
import { OpenRouterLLM } from '../models/openRouter';

describe('OpenRouterLLM — response_format + tools mutual exclusion (real OpenAILLM inheritance)', () => {
    const tool = { name: 'get_weather', inputSchema: { type: 'object', properties: {} } };
    let createMock: ReturnType<typeof vi.fn>;
    let llm: OpenRouterLLM;

    beforeEach(() => {
        createMock = vi.fn().mockResolvedValue({
            choices: [{ message: { role: 'assistant', content: '{"ok":true}' }, finish_reason: 'stop', index: 0 }],
            usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        });
        llm = new OpenRouterLLM('test-openrouter-key');
        (llm as unknown as { _openAI: { chat: { completions: { create: typeof createMock } } } })._openAI = {
            chat: { completions: { create: createMock } },
        };
    });

    it('drops JSON response_format when tools are declared', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const params = new ChatParams();
        params.model = 'google/gemini-4-hydrogen';
        params.responseFormat = 'JSON';
        params.tools = [tool];
        params.messages = [{ role: ChatMessageRole.user, content: 'Weather?' }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        const sent = createMock.mock.calls[0][0] as Record<string, unknown>;
        expect(sent.tools).toBeDefined();
        expect(sent.response_format).toBeUndefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('OpenRouterLLM'));
        warn.mockRestore();
    });

    it('keeps JSON response_format when no tools are declared', async () => {
        const params = new ChatParams();
        params.model = 'google/gemini-4-hydrogen';
        params.responseFormat = 'JSON';
        params.messages = [{ role: ChatMessageRole.user, content: 'Return JSON' }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        const sent = createMock.mock.calls[0][0] as Record<string, unknown>;
        expect(sent.tools).toBeUndefined();
        expect(sent.response_format).toEqual({ type: 'json_object' });
    });
});
