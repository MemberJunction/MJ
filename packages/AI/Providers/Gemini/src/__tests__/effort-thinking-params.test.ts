/**
 * Wire-level regression tests for #5530 covering `GeminiLLM` streaming and non-streaming
 * request parameters (`tools`, `toolConfig`, `responseMimeType`, and `thinkingConfig`).
 *
 * Uses the real `@google/genai` SDK against a local HTTP server so the assertions inspect the
 * actual JSON request body sent on the wire rather than a mocked chat session.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { GoogleGenAI } from '@google/genai';
import type { ChatParams, ChatResult, ChatTool } from '@memberjunction/ai';
import { GeminiLLM } from '../index';

/** GeminiLLM subclass redirecting the real SDK client to a local recording HTTP server. */
class RecordingGeminiLLM extends GeminiLLM {
    constructor(private readonly baseUrl: string) {
        super('test-key');
    }

    protected override async createClient(): Promise<GoogleGenAI> {
        return new GoogleGenAI({ apiKey: this.apiKey, httpOptions: { baseUrl: this.baseUrl } });
    }

    /**
     * Calls `createStreamingRequest` directly so tool-bearing streaming requests are not
     * short-circuited to `nonStreamingChatCompletion` by `BaseLLM.ChatCompletion`.
     */
    public async RunCreateStreamingRequest(params: ChatParams): Promise<void> {
        const stream = (await this.createStreamingRequest(params)) as AsyncIterable<unknown>;
        const iterator = stream[Symbol.asyncIterator]();
        while (!(await iterator.next()).done) {
            // Drain the SSE response so the wire request completes cleanly before assertions run.
        }
    }
}

interface RecordedWireRequest {
    Path: string;
    Body: {
        tools?: Array<{ functionDeclarations?: Array<{ name?: string; description?: string; parametersJsonSchema?: Record<string, unknown> }> }>;
        toolConfig?: { functionCallingConfig?: { mode?: string; allowedFunctionNames?: string[] } };
        generationConfig?: {
            thinkingConfig?: Record<string, unknown>;
            responseMimeType?: string;
        };
    };
}

const WEATHER_TOOL: ChatTool = {
    name: 'get_weather',
    description: 'Returns the current weather for a city.',
    inputSchema: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
    },
};

const OK_RESPONSE = {
    candidates: [{ content: { role: 'model', parts: [{ text: 'reasoning step', thought: true }, { text: 'sunny' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, thoughtsTokenCount: 7 },
};

const recordedRequests: RecordedWireRequest[] = [];
let server: http.Server;
let baseUrl: string;

function handleRequest(req: http.IncomingMessage, res: http.ServerResponse, rawBody: string): void {
    const body = JSON.parse(rawBody) as RecordedWireRequest['Body'];
    recordedRequests.push({ Path: req.url ?? '', Body: body });

    if ((req.url ?? '').includes(':streamGenerateContent')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify(OK_RESPONSE)}\r\n\r\n`);
        return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(OK_RESPONSE));
}

beforeAll(async () => {
    server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk: Buffer) => { raw += chunk.toString(); });
        req.on('end', () => handleRequest(req, res, raw));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
    recordedRequests.length = 0;
});

async function sendChat(overrides: Partial<ChatParams> & Pick<ChatParams, 'model'>): Promise<ChatResult> {
    const streaming = Boolean(overrides.streaming);
    return new RecordingGeminiLLM(baseUrl).ChatCompletion({
        messages: [{ role: 'user', content: 'What is the weather in NYC?' }],
        streaming,
        streamingCallbacks: streaming ? { OnContent: () => {} } : undefined,
        ...overrides,
    });
}

async function sendStreamingRequestDirect(overrides: Partial<ChatParams> & Pick<ChatParams, 'model'>): Promise<void> {
    return new RecordingGeminiLLM(baseUrl).RunCreateStreamingRequest({
        messages: [{ role: 'user', content: 'What is the weather in NYC?' }],
        streaming: true,
        ...overrides,
    });
}

describe('GeminiLLM #5530 — effort, thinkingConfig, and tool params on the wire', () => {
    it.each([false, true])('sends tools, toolConfig, and thinkingConfig on the per-request wire body (streaming: %s)', async (streaming) => {
        if (streaming) {
            await sendStreamingRequestDirect({
                model: 'gemini-3.8-flash',
                effortLevel: '90',
                tools: [WEATHER_TOOL],
                toolChoice: 'required',
            });
        } else {
            const result = await sendChat({
                model: 'gemini-3.8-flash',
                effortLevel: '90',
                tools: [WEATHER_TOOL],
                toolChoice: 'required',
                streaming: false,
            });
            expect(result.success).toBe(true);
        }

        expect(recordedRequests).toHaveLength(1);
        const body = recordedRequests[0].Body;
        expect(recordedRequests[0].Path).toContain(streaming ? ':streamGenerateContent' : ':generateContent');
        expect(body.generationConfig?.thinkingConfig).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true });
        expect(body.tools).toEqual([{
            functionDeclarations: [{
                name: 'get_weather',
                description: WEATHER_TOOL.description,
                parametersJsonSchema: WEATHER_TOOL.inputSchema,
            }],
        }]);
        expect(body.toolConfig).toEqual({ functionCallingConfig: { mode: 'ANY' } });
    });

    it('sends named toolChoice and thinkingBudget while omitting JSON responseMimeType when streaming Gemini 2.5', async () => {
        await sendStreamingRequestDirect({
            model: 'gemini-2.5-flash',
            effortLevel: '50',
            responseFormat: 'JSON',
            tools: [WEATHER_TOOL],
            toolChoice: { name: 'get_weather' },
        });

        expect(recordedRequests).toHaveLength(1);
        expect(recordedRequests[0].Path).toContain(':streamGenerateContent');
        const body = recordedRequests[0].Body;
        expect(body.generationConfig?.thinkingConfig).toEqual({ thinkingBudget: 8192, includeThoughts: true });
        expect(body.generationConfig?.responseMimeType).toBeUndefined();
        expect(body.tools).toHaveLength(1);
        expect(body.toolConfig).toEqual({
            functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['get_weather'] },
        });
    });

    it.each([false, true])('omits thinkingConfig for non-Gemini models like gemma-3-27b-it (streaming: %s)', async (streaming) => {
        const result = await sendChat({
            model: 'gemma-3-27b-it',
            effortLevel: '90',
            streaming,
        });

        expect(result.success).toBe(true);
        expect(recordedRequests).toHaveLength(1);
        expect(recordedRequests[0].Body.generationConfig?.thinkingConfig).toBeUndefined();
    });

    it('counts thoughtsTokenCount in completionTokens and exposes thinking text on streaming responses', async () => {
        const result = await sendChat({
            model: 'gemini-3.8-flash',
            effortLevel: 'high',
            streaming: true,
        });

        expect(result.success).toBe(true);
        expect(result.data.choices[0].message).toMatchObject({ content: 'sunny', thinking: 'reasoning step' });
        expect(result.data.usage).toMatchObject({ promptTokens: 10, completionTokens: 9, thinkingTokens: 7 });
    });
});
