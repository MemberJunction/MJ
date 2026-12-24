import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatMessageRole, ChatParams } from '@memberjunction/ai';
import { OpenAILLM } from '../models/openAI';

/**
 * Models that accept only their default temperature (the gpt-5 family and other reasoning models)
 * answer any other value — 0 included — with a 400. The driver resends once without `temperature`
 * and remembers the model, on the non-streaming, streaming and /v1/responses paths alike.
 * Each test uses its own model name because the learned set is process-wide.
 */

function make400(message: string): Error & { status: number } {
    return Object.assign(new Error(message), { status: 400 });
}

/** The rejection OpenAI sends for temperature 0 on such a model. */
function makeDefaultTemperatureOnlyError(): Error & { status: number } {
    return make400(
        "400 Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported."
    );
}

const CHAT_OK = {
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hello' } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
    model: 'm',
};

const RESPONSES_OK = {
    id: 'resp_1',
    object: 'response',
    status: 'completed',
    model: 'm',
    output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hi' }] }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
};

function makeParams(model: string, temperature?: number): ChatParams {
    const params = new ChatParams();
    params.model = model;
    params.messages = [{ role: ChatMessageRole.user, content: 'Hello' }];
    if (temperature !== undefined) {
        params.temperature = temperature;
    }
    return params;
}

describe('OpenAILLM — models that accept only their default temperature', () => {
    let chatCreate: ReturnType<typeof vi.fn>;
    let responsesCreate: ReturnType<typeof vi.fn>;
    let llm: OpenAILLM;
    let warn: ReturnType<typeof vi.spyOn>;

    /** The body of the i-th Chat Completions request. */
    const sentChat = (i: number): Record<string, unknown> => chatCreate.mock.calls[i][0] as Record<string, unknown>;

    beforeEach(() => {
        chatCreate = vi.fn();
        responsesCreate = vi.fn();
        llm = new OpenAILLM('test-key');
        (llm as unknown as { _openAI: Record<string, unknown> })._openAI = {
            baseURL: 'https://api.openai.com/v1',
            chat: { completions: { create: chatCreate } },
            responses: { create: responsesCreate },
        };
        warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
        warn.mockRestore();
    });

    it('resends a request whose temperature 0 was refused once without temperature, and returns the result', async () => {
        chatCreate.mockRejectedValueOnce(makeDefaultTemperatureOnlyError()).mockResolvedValueOnce(CHAT_OK);

        const result = await llm.ChatCompletion(makeParams('fixed-temp-a', 0));

        expect(chatCreate).toHaveBeenCalledTimes(2);
        expect(sentChat(0).temperature).toBe(0);
        expect('temperature' in sentChat(1)).toBe(false);
        expect(result.success).toBe(true);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('accepts only its default temperature'));
    });

    it("leaves temperature out of the model's later requests without another rejection", async () => {
        chatCreate.mockRejectedValueOnce(makeDefaultTemperatureOnlyError()).mockResolvedValue(CHAT_OK);
        await llm.ChatCompletion(makeParams('fixed-temp-b', 0));

        await llm.ChatCompletion(makeParams('fixed-temp-b', 0.3));

        expect(chatCreate).toHaveBeenCalledTimes(3);
        expect('temperature' in sentChat(2)).toBe(false);
    });

    it('leaves a model that accepts temperature 0 unchanged', async () => {
        chatCreate.mockResolvedValue(CHAT_OK);

        await llm.ChatCompletion(makeParams('gpt-4o-temp-ok', 0));

        expect(chatCreate).toHaveBeenCalledTimes(1);
        expect(sentChat(0).temperature).toBe(0);
    });

    it('rethrows any other 400 without a resend', async () => {
        chatCreate.mockRejectedValueOnce(make400("400 Invalid value for 'max_completion_tokens'"));

        await expect(llm.ChatCompletion(makeParams('fixed-temp-c', 0))).rejects.toThrow(/max_completion_tokens/);

        expect(chatCreate).toHaveBeenCalledTimes(1);
    });

    it('does not resend when the refused request carried no temperature', async () => {
        chatCreate.mockRejectedValueOnce(makeDefaultTemperatureOnlyError());

        await expect(llm.ChatCompletion(makeParams('fixed-temp-d'))).rejects.toThrow(/Only the default \(1\) value/);

        expect(chatCreate).toHaveBeenCalledTimes(1);
    });

    it("sends temperature 1 for 'gpt-5' when the caller asked for 0, with no rejection round trip", async () => {
        chatCreate.mockResolvedValue(CHAT_OK);

        await llm.ChatCompletion(makeParams('gpt-5', 0));

        expect(chatCreate).toHaveBeenCalledTimes(1);
        expect(sentChat(0).temperature).toBe(1);
    });

    describe('a model that accepts a temperature only at reasoning effort none (gpt-5.2, gpt-5.4)', () => {
        /** A Chat Completions stand-in that follows that rule, and refuses tools unless effort is none. */
        const followEffortRule = (body: Record<string, unknown>): Promise<typeof CHAT_OK> => {
            const effort = body.reasoning_effort as string | undefined;
            const reasoningOn = effort != null && effort !== 'none';
            if (reasoningOn && Array.isArray(body.tools) && body.tools.length > 0) {
                return Promise.reject(make400(
                    `400 Function tools with reasoning_effort are not supported for ${String(body.model)} in /v1/chat/completions. ` +
                    `To use function tools, use /v1/responses or set reasoning_effort to 'none'.`
                ));
            }
            if (reasoningOn && body.temperature != null && body.temperature !== 1) {
                return Promise.reject(makeDefaultTemperatureOnlyError());
            }
            return Promise.resolve(CHAT_OK);
        };
        const withEffort = (model: string, effortLevel: string): ChatParams => {
            const params = makeParams(model, 0);
            params.effortLevel = effortLevel;
            return params;
        };

        it('keeps temperature 0 on effort-none calls after a high-effort call was refused, and skips the refusal on later high calls', async () => {
            chatCreate.mockImplementation(followEffortRule);
            const model = 'effort-rule-a';

            await llm.ChatCompletion(withEffort(model, 'none'));
            await llm.ChatCompletion(withEffort(model, 'high'));
            await llm.ChatCompletion(withEffort(model, 'none'));
            await llm.ChatCompletion(withEffort(model, 'high'));

            expect(chatCreate).toHaveBeenCalledTimes(5);
            expect(sentChat(0)).toMatchObject({ reasoning_effort: 'none', temperature: 0 });
            expect(sentChat(1)).toMatchObject({ reasoning_effort: 'high', temperature: 0 });
            expect(sentChat(2).reasoning_effort).toBe('high');
            expect('temperature' in sentChat(2)).toBe(false);
            expect(sentChat(3)).toMatchObject({ reasoning_effort: 'none', temperature: 0 });
            expect(sentChat(4).reasoning_effort).toBe('high');
            expect('temperature' in sentChat(4)).toBe(false);
        });

        it("keys on the effort actually sent: a tools call resent at 'none' keeps its temperature", async () => {
            chatCreate.mockImplementation(followEffortRule);
            const params = withEffort('effort-rule-b', 'high');
            params.tools = [{ name: 'get_weather', description: 'Weather', inputSchema: { type: 'object', properties: {} } }];

            await llm.ChatCompletion(params);

            expect(chatCreate).toHaveBeenCalledTimes(2);
            expect(sentChat(1)).toMatchObject({ reasoning_effort: 'none', temperature: 0 });
        });
    });

    it('resends a refused streaming request without temperature', async () => {
        const stream = { [Symbol.asyncIterator]: async function* () { /* no chunks */ } };
        chatCreate.mockRejectedValueOnce(makeDefaultTemperatureOnlyError()).mockResolvedValueOnce(stream);
        const createStreamingRequest = (llm as unknown as { createStreamingRequest(p: ChatParams): Promise<unknown> })
            .createStreamingRequest.bind(llm);

        const returned = await createStreamingRequest(makeParams('fixed-temp-stream', 0));

        expect(chatCreate).toHaveBeenCalledTimes(2);
        expect(sentChat(0).temperature).toBe(0);
        expect(sentChat(1).stream).toBe(true);
        expect('temperature' in sentChat(1)).toBe(false);
        expect(returned).toBe(stream);
    });

    it('resends a refused /v1/responses request without temperature', async () => {
        chatCreate.mockRejectedValueOnce(make400('This model is only supported in v1/responses and not in v1/chat/completions.'));
        responsesCreate.mockRejectedValueOnce(makeDefaultTemperatureOnlyError()).mockResolvedValueOnce(RESPONSES_OK);

        const result = await llm.ChatCompletion(makeParams('fixed-temp-responses', 0));

        expect(responsesCreate).toHaveBeenCalledTimes(2);
        expect((responsesCreate.mock.calls[0][0] as Record<string, unknown>).temperature).toBe(0);
        expect('temperature' in (responsesCreate.mock.calls[1][0] as Record<string, unknown>)).toBe(false);
        expect(result.success).toBe(true);
    });
});
