import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    ChatMessageRole,
    ChatParams,
    CHAT_FINISH_REASON_MALFORMED_TOOL_CALL,
    CHAT_FINISH_REASON_TOOL_CALLS,
    type ChatTool,
} from '@memberjunction/ai';
import { OpenAILLM } from '../models/openAI';

const WEATHER_TOOL: ChatTool = {
    name: 'get_weather',
    description: 'Get the weather for a city',
    inputSchema: {
        type: 'object',
        properties: {
            city: { type: 'string' },
            units: { type: 'string' },
        },
        required: ['city'],
    },
};

function make400(message: string): Error & { status: number } {
    return Object.assign(new Error(message), { status: 400 });
}

function makeToolsConflictError(): Error & { status: number } {
    return make400(
        "On this model, function tools conflict with the requested 'reasoning_effort' in Chat Completions. " +
        'For reasoning across tool turns, check whether /v1/responses supports your model and settings.'
    );
}

function makeNoneUnsupportedError(): Error & { status: number } {
    return make400(
        "Unsupported value: 'reasoning_effort' does not support 'none' with this model. " +
        "Supported values are: 'low', 'medium', 'high', and 'xhigh'."
    );
}

function makeResponsesSuccess(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id: 'resp_test_1',
        model: 'gpt-6.3-astra',
        created_at: 1700000000,
        status: 'completed',
        output: [
            {
                type: 'function_call',
                id: 'fc_1',
                call_id: 'call_1',
                name: 'get_weather',
                arguments: '{"city":"Chicago"}',
            },
        ],
        usage: {
            input_tokens: 1000,
            output_tokens: 120,
            total_tokens: 1120,
            input_tokens_details: { cached_tokens: 400 },
            output_tokens_details: { reasoning_tokens: 80 },
        },
        ...overrides,
    };
}

describe('OpenAILLM — Responses API fallback & normalization', () => {
    let chatCreate: ReturnType<typeof vi.fn>;
    let responsesCreate: ReturnType<typeof vi.fn>;
    let llm: OpenAILLM;

    beforeEach(() => {
        chatCreate = vi.fn();
        responsesCreate = vi.fn();
        llm = new OpenAILLM('test-key');
        (llm as unknown as { _openAI: Record<string, unknown> })._openAI = {
            baseURL: 'https://api.openai.com/v1',
            chat: { completions: { create: chatCreate } },
            responses: { create: responsesCreate },
        };
    });

    it('promotes a reasoning-only model to /v1/responses when Chat Completions rejects tools+reasoning AND rejects none, preserving requested effort', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        chatCreate
            .mockRejectedValueOnce(makeToolsConflictError())
            .mockRejectedValueOnce(makeNoneUnsupportedError());
        responsesCreate.mockResolvedValueOnce(makeResponsesSuccess());

        const params = new ChatParams();
        params.model = 'astra-promote-1';
        params.messages = [{ role: ChatMessageRole.user, content: 'Weather in Chicago?' }];
        params.tools = [WEATHER_TOOL];
        params.effortLevel = '50';
        params.temperature = 0.7;
        params.topP = 0.9;
        params.maxOutputTokens = 4096;

        const result = await llm.ChatCompletion(params);

        expect(chatCreate).toHaveBeenCalledTimes(2);
        expect(responsesCreate).toHaveBeenCalledTimes(1);

        const req = responsesCreate.mock.calls[0][0] as Record<string, unknown>;
        expect(req.model).toBe('astra-promote-1');
        expect(req.store).toBe(false);
        expect(req.reasoning).toEqual({ effort: 'medium' });
        expect(req.max_output_tokens).toBe(4096);
        // Reasoning models reject temperature/top_p on /v1/responses
        expect(req.temperature).toBeUndefined();
        expect(req.top_p).toBeUndefined();
        // Function tools MUST set strict: false (Responses API defaults strict: true)
        expect(req.tools).toEqual([
            {
                type: 'function',
                name: 'get_weather',
                description: 'Get the weather for a city',
                parameters: WEATHER_TOOL.inputSchema,
                strict: false,
            },
        ]);

        expect(result.success).toBe(true);
        expect(result.data.choices[0].finish_reason).toBe(CHAT_FINISH_REASON_TOOL_CALLS);
        expect(result.data.choices[0].message.toolCalls).toEqual([
            { id: 'call_1', name: 'get_weather', arguments: { city: 'Chicago' } },
        ]);
        expect(result.modelSpecificResponseDetails).toMatchObject({
            provider: 'openai',
            api: 'responses',
            id: 'resp_test_1',
        });

        // Subsequent tool-calling turn goes straight to /v1/responses (0 new chat.completions calls)
        responsesCreate.mockResolvedValueOnce(makeResponsesSuccess({
            output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'It is 34F.' }] }],
        }));
        const second = await llm.ChatCompletion(params);
        expect(chatCreate).toHaveBeenCalledTimes(2);
        expect(responsesCreate).toHaveBeenCalledTimes(2);
        expect(second.data.choices[0].message.content).toBe('It is 34F.');
        expect(second.data.choices[0].finish_reason).toBe('stop');

        // A later turn WITHOUT tools still uses Chat Completions cleanly
        chatCreate.mockResolvedValueOnce({
            id: 'chatcmpl_no_tools',
            object: 'chat.completion',
            created: 1700000001,
            model: 'astra-promote-1',
            choices: [{ index: 0, message: { role: 'assistant', content: 'Plain answer' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
        });
        const noToolParams = new ChatParams();
        noToolParams.model = 'astra-promote-1';
        noToolParams.messages = [{ role: ChatMessageRole.user, content: 'Hi' }];
        const plain = await llm.ChatCompletion(noToolParams);
        expect(chatCreate).toHaveBeenCalledTimes(3);
        expect(responsesCreate).toHaveBeenCalledTimes(2);
        expect(plain.data.choices[0].message.content).toBe('Plain answer');
        warn.mockRestore();
    });

    it('escalates immediately when toolsRequireNoReasoning is set on a model that rejects none', async () => {
        chatCreate.mockRejectedValueOnce(makeNoneUnsupportedError());
        responsesCreate.mockResolvedValueOnce(makeResponsesSuccess());

        const params = new ChatParams();
        params.model = 'astra-catalog-flag';
        params.messages = [{ role: ChatMessageRole.user, content: 'Weather?' }];
        params.tools = [WEATHER_TOOL];
        params.toolsRequireNoReasoning = true;

        const result = await llm.ChatCompletion(params);
        expect(chatCreate).toHaveBeenCalledTimes(1);
        expect(responsesCreate).toHaveBeenCalledTimes(1);
        expect(result.success).toBe(true);
        expect(result.data.choices[0].message.toolCalls).toHaveLength(1);
    });

    it('routes Responses-only models to /v1/responses even without tools and remembers them', async () => {
        chatCreate.mockRejectedValueOnce(
            make400('This model is only supported in v1/responses and not in v1/chat/completions.')
        );
        responsesCreate.mockResolvedValue(makeResponsesSuccess({
            output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Responses only!' }] }],
        }));

        const params = new ChatParams();
        params.model = 'gpt-responses-only-1';
        params.messages = [{ role: ChatMessageRole.user, content: 'Hello' }];
        params.temperature = 0.2;

        const first = await llm.ChatCompletion(params);
        expect(chatCreate).toHaveBeenCalledTimes(1);
        expect(responsesCreate).toHaveBeenCalledTimes(1);
        // No reasoning active and not in toolsRequireResponsesModels -> temperature passes through
        expect((responsesCreate.mock.calls[0][0] as Record<string, unknown>).temperature).toBe(0.2);
        expect(first.data.choices[0].message.content).toBe('Responses only!');

        await llm.ChatCompletion(params);
        expect(chatCreate).toHaveBeenCalledTimes(1);
        expect(responsesCreate).toHaveBeenCalledTimes(2);
    });

    it('never routes OpenAI-compatible gateway subclasses (SupportsResponsesAPI=false) to /v1/responses', async () => {
        class CompatGatewayLLM extends OpenAILLM {}
        const gw = new CompatGatewayLLM('gw-key', 'https://api.fireworks.ai/inference/v1');
        const gwChatCreate = vi.fn()
            .mockRejectedValueOnce(makeToolsConflictError())
            .mockRejectedValueOnce(makeNoneUnsupportedError());
        const gwResponsesCreate = vi.fn();
        (gw as unknown as { _openAI: Record<string, unknown> })._openAI = {
            baseURL: 'https://api.fireworks.ai/inference/v1',
            chat: { completions: { create: gwChatCreate } },
            responses: { create: gwResponsesCreate },
        };

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const params = new ChatParams();
        params.model = 'compat-model';
        params.messages = [{ role: ChatMessageRole.user, content: 'Weather?' }];
        params.tools = [WEATHER_TOOL];

        await expect(gw.ChatCompletion(params)).rejects.toThrow(/does not support 'none'/);
        expect(gwResponsesCreate).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it('subtracts BOTH cached_tokens and cache_write_tokens from input_tokens so promptTokens stays strictly disjoint', async () => {
        chatCreate
            .mockRejectedValueOnce(makeToolsConflictError())
            .mockRejectedValueOnce(makeNoneUnsupportedError());
        responsesCreate.mockResolvedValueOnce(makeResponsesSuccess({
            usage: {
                input_tokens: 10000,
                output_tokens: 800,
                total_tokens: 10800,
                input_tokens_details: {
                    cached_tokens: 6000,
                    cache_write_tokens: 3500,
                },
                output_tokens_details: {
                    reasoning_tokens: 500,
                },
            },
        }));

        const params = new ChatParams();
        params.model = 'astra-usage-accounting';
        params.messages = [{ role: ChatMessageRole.user, content: 'Weather?' }];
        params.tools = [WEATHER_TOOL];

        const result = await llm.ChatCompletion(params);
        expect(result.data.usage.promptTokens).toBe(500);
        expect(result.data.usage.cacheReadTokens).toBe(6000);
        expect(result.data.usage.cacheWriteTokens).toBe(3500);
        expect(result.data.usage.completionTokens).toBe(800);
        expect(result.data.usage.thinkingTokens).toBe(500);
        expect(result.cacheInfo).toEqual({ cacheHit: true, cachedTokenCount: 6000 });
    });

    it('converts multi-turn system, multimodal user, assistant tool calls, and tool_result blocks (including errors)', async () => {
        chatCreate
            .mockRejectedValueOnce(makeToolsConflictError())
            .mockRejectedValueOnce(makeNoneUnsupportedError());
        responsesCreate.mockResolvedValueOnce(makeResponsesSuccess({
            output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Done' }] }],
        }));

        const params = new ChatParams();
        params.model = 'astra-multiturn';
        params.tools = [WEATHER_TOOL];
        params.toolChoice = { type: 'tool', name: 'get_weather' };
        params.parallelToolCalls = false;
        params.responseFormat = 'JSON';
        params.messages = [
            { role: ChatMessageRole.system, content: 'You are a weather helper.' },
            {
                role: ChatMessageRole.user,
                content: [
                    { type: 'text', content: 'Look at this sky' },
                    { type: 'image_url', content: 'https://example.com/sky.png' },
                    { type: 'file_url', content: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
                ],
            },
            {
                role: ChatMessageRole.assistant,
                content: 'Checking now.',
                toolCalls: [
                    { id: 'call_1', name: 'get_weather', arguments: { city: 'Chicago' } },
                    { id: 'call_2', name: 'get_weather', arguments: { city: 'Boston' } },
                ],
            },
            {
                role: ChatMessageRole.tool,
                content: [
                    { type: 'tool_result', toolCallId: 'call_1', content: '34F' },
                    { type: 'tool_result', toolCallId: 'call_2', content: 'timeout', isError: true },
                ],
            },
        ];

        await llm.ChatCompletion(params);

        const req = responsesCreate.mock.calls[0][0] as Record<string, unknown>;
        expect(req.tool_choice).toEqual({ type: 'function', name: 'get_weather' });
        expect(req.parallel_tool_calls).toBe(false);
        expect(req.text).toEqual({ format: { type: 'json_object' } });
        expect(req.input).toEqual([
            { role: 'developer', content: 'You are a weather helper.' },
            {
                role: 'user',
                content: [
                    { type: 'input_text', text: 'Look at this sky' },
                    { type: 'input_image', image_url: 'https://example.com/sky.png', detail: 'auto' },
                    { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'auto' },
                ],
            },
            {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: 'Checking now.', annotations: [] }],
            },
            {
                type: 'function_call',
                call_id: 'call_1',
                name: 'get_weather',
                arguments: '{"city":"Chicago"}',
            },
            {
                type: 'function_call',
                call_id: 'call_2',
                name: 'get_weather',
                arguments: '{"city":"Boston"}',
            },
            {
                type: 'function_call_output',
                call_id: 'call_1',
                output: '34F',
            },
            {
                type: 'function_call_output',
                call_id: 'call_2',
                output: 'ERROR: timeout',
            },
        ]);
    });

    it('reports malformed function_call JSON arguments as malformed_tool_call with toolCalls undefined', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        chatCreate
            .mockRejectedValueOnce(makeToolsConflictError())
            .mockRejectedValueOnce(makeNoneUnsupportedError());
        responsesCreate.mockResolvedValueOnce(makeResponsesSuccess({
            output: [
                {
                    type: 'function_call',
                    id: 'fc_bad',
                    call_id: 'call_bad',
                    name: 'get_weather',
                    arguments: '{not valid json',
                },
            ],
        }));

        const params = new ChatParams();
        params.model = 'astra-malformed';
        params.messages = [{ role: ChatMessageRole.user, content: 'Weather?' }];
        params.tools = [WEATHER_TOOL];

        const result = await llm.ChatCompletion(params);
        expect(result.data.choices[0].message.toolCalls).toBeUndefined();
        expect(result.data.choices[0].finish_reason).toBe(CHAT_FINISH_REASON_MALFORMED_TOOL_CALL);
        expect(result.data.choices[0].finishMessage).toContain('get_weather');
        warn.mockRestore();
    });

    it('extracts reasoning summary into thinking and maps incomplete status to finish_reason=length', async () => {
        chatCreate
            .mockRejectedValueOnce(makeToolsConflictError())
            .mockRejectedValueOnce(makeNoneUnsupportedError());
        responsesCreate.mockResolvedValueOnce(makeResponsesSuccess({
            status: 'incomplete',
            output: [
                {
                    type: 'reasoning',
                    id: 'rs_1',
                    summary: [{ type: 'summary_text', text: 'Weighed two options.' }],
                },
                {
                    type: 'message',
                    role: 'assistant',
                    status: 'incomplete',
                    content: [{ type: 'output_text', text: 'Partial answer...' }],
                },
            ],
        }));

        const params = new ChatParams();
        params.model = 'astra-incomplete';
        params.messages = [{ role: ChatMessageRole.user, content: 'Explain' }];
        params.tools = [WEATHER_TOOL];

        const result = await llm.ChatCompletion(params);
        expect(result.data.choices[0].message.thinking).toBe('Weighed two options.');
        expect(result.data.choices[0].message.content).toBe('Partial answer...');
        expect(result.data.choices[0].finish_reason).toBe('length');
    });

    it('forwards cancellationToken AbortSignal to responses.create and returns a cancelled ChatResult on abort', async () => {
        const controller = new AbortController();
        chatCreate
            .mockRejectedValueOnce(makeToolsConflictError())
            .mockRejectedValueOnce(makeNoneUnsupportedError());
        responsesCreate.mockImplementationOnce(() => {
            controller.abort();
            const err = new Error('Request was aborted.');
            err.name = 'APIUserAbortError';
            throw err;
        });

        const params = new ChatParams();
        params.model = 'astra-cancel';
        params.messages = [{ role: ChatMessageRole.user, content: 'Weather?' }];
        params.tools = [WEATHER_TOOL];
        params.cancellationToken = controller.signal;

        const result = await llm.ChatCompletion(params);
        expect(responsesCreate).toHaveBeenCalledWith(expect.anything(), { signal: controller.signal });
        expect(result.success).toBe(false);
        expect(result.statusText).toBe('cancelled');
    });

    it('never invokes responses.create when the Chat Completions reasoning_effort=none retry succeeds (GPT-6 Luna path)', async () => {
        chatCreate
            .mockRejectedValueOnce(makeToolsConflictError())
            .mockResolvedValueOnce({
                id: 'chatcmpl_luna',
                object: 'chat.completion',
                created: 1700000002,
                model: 'luna-compat',
                choices: [{
                    index: 0,
                    message: {
                        role: 'assistant',
                        content: null,
                        tool_calls: [{ id: 'call_luna', type: 'function', function: { name: 'get_weather', arguments: '{"city":"NYC"}' } }],
                    },
                    finish_reason: 'tool_calls',
                }],
                usage: { prompt_tokens: 20, completion_tokens: 10 },
            });

        const params = new ChatParams();
        params.model = 'luna-compat';
        params.messages = [{ role: ChatMessageRole.user, content: 'Weather in NYC?' }];
        params.tools = [WEATHER_TOOL];

        const result = await llm.ChatCompletion(params);
        expect(chatCreate).toHaveBeenCalledTimes(2);
        expect(responsesCreate).not.toHaveBeenCalled();
        expect(result.success).toBe(true);
        expect(result.data.choices[0].message.toolCalls?.[0]?.arguments).toEqual({ city: 'NYC' });
    });
});
