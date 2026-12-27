/**
 * Tests for GeminiLLM's handling of:
 * 1. Single cache-preserving non-streaming recovery when a no-tools request terminates with
 *    `MALFORMED_FUNCTION_CALL` or `UNEXPECTED_TOOL_CALL` and zero visible text (as observed on
 *    Gemini 4 Hydrogen streaming Loop Agent turns).
 * 2. Omitting `responseMimeType: 'application/json'` when native `tools` are declared (Gemini
 *    rejects the combination with HTTP 400), while preserving non-MIME options like `thinkingConfig`.
 *
 * Uses the REAL BaseLLM + GeminiLLM execution path, mocking only the `@google/genai` client seam.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatParams, ChatResult, CHAT_FINISH_REASON_MALFORMED_TOOL_CALL } from '@memberjunction/ai';
import { GeminiLLM } from '../index';

type CapturedCreate = { model: string; history: Array<{ role: string; parts: Array<Record<string, unknown>> }> };
type CapturedSend = { message: Array<Record<string, unknown>>; config: Record<string, unknown> };

interface StreamChunk {
    candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean; thoughtSignature?: string }> };
        finishReason?: string;
    }>;
    usageMetadata?: {
        promptTokenCount?: number;
        cachedContentTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
    };
}

function makeAsyncStream(chunks: StreamChunk[]): AsyncIterable<StreamChunk> {
    return {
        async *[Symbol.asyncIterator]() {
            for (const chunk of chunks) {
                yield chunk;
            }
        },
    };
}

describe('GeminiLLM — MALFORMED_FUNCTION_CALL / UNEXPECTED_TOOL_CALL recovery & JSON+tools guard', () => {
    let createCalls: CapturedCreate[];
    let sendMessageCalls: CapturedSend[];
    let sendMessageStreamCalls: CapturedSend[];
    let sendMessageMock: ReturnType<typeof vi.fn>;
    let sendMessageStreamMock: ReturnType<typeof vi.fn>;
    let llm: GeminiLLM;

    beforeEach(() => {
        createCalls = [];
        sendMessageCalls = [];
        sendMessageStreamCalls = [];
        sendMessageMock = vi.fn(async (req: CapturedSend) => {
            sendMessageCalls.push(req);
            return {
                candidates: [{
                    content: { parts: [{ text: '{"taskComplete":true,"message":"Done"}' }] },
                    finishReason: 'STOP',
                }],
                usageMetadata: {
                    promptTokenCount: 42000,
                    cachedContentTokenCount: 40000,
                    candidatesTokenCount: 15,
                    thoughtsTokenCount: 80,
                },
            };
        });
        sendMessageStreamMock = vi.fn(async (req: CapturedSend) => {
            sendMessageStreamCalls.push(req);
            return makeAsyncStream([]);
        });

        const seamClient = {
            chats: {
                create: (opts: CapturedCreate) => {
                    createCalls.push(opts);
                    return {
                        sendMessage: sendMessageMock,
                        sendMessageStream: sendMessageStreamMock,
                    };
                },
            },
        };

        llm = new GeminiLLM('test-gemini-key');
        (llm as unknown as { _gemini: typeof seamClient })._gemini = seamClient;
    });

    it('recovers once via cache-preserving non-streaming retry when streaming no-tools call returns MALFORMED_FUNCTION_CALL', async () => {
        sendMessageStreamMock.mockImplementationOnce(async (req: CapturedSend) => {
            sendMessageStreamCalls.push(req);
            return makeAsyncStream([
                {
                    candidates: [{ content: { parts: [{ text: 'Thinking about Update Task...', thought: true }] } }],
                },
                {
                    candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }],
                    usageMetadata: {
                        promptTokenCount: 42000,
                        cachedContentTokenCount: 40000,
                        candidatesTokenCount: 113,
                        thoughtsTokenCount: 228,
                    },
                },
            ]);
        });

        const streamedChunks: Array<{ content: string; isComplete: boolean }> = [];
        const completedResults: ChatResult[] = [];
        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.responseFormat = 'JSON';
        params.streaming = true;
        params.streamingCallbacks = {
            OnContent: (content: string, isComplete: boolean) => {
                streamedChunks.push({ content, isComplete });
            },
            OnComplete: (result: ChatResult) => {
                completedResults.push(result);
            },
        };
        params.messages = [
            { role: 'system', content: '# Loop Agent System Prompt\nRespond in JSON.' },
            { role: 'user', content: 'Mark the TRG task as complete.' },
            { role: 'user', content: '<mj-runtime-state>\nCurrent Date: 2026-12-07\n</mj-runtime-state>', metadata: { volatileState: true } },
        ];

        const originalLastMessage = params.messages[2].content;
        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        expect(result.data.choices[0].message.content).toBe('{"taskComplete":true,"message":"Done"}');
        expect(sendMessageStreamMock).toHaveBeenCalledTimes(1);
        expect(sendMessageMock).toHaveBeenCalledTimes(1);

        // System instruction and history are byte-identical across attempt 1 and recovery retry (preserving 40K implicit cache).
        expect(sendMessageCalls[0].config.systemInstruction).toBe(sendMessageStreamCalls[0].config.systemInstruction);
        expect(sendMessageCalls[0].config.responseMimeType).toBe('application/json');
        expect(createCalls[1].history).toEqual(createCalls[0].history);

        // Recovery note is appended to the final user turn (merged with volatile state), never mutating caller params.
        const retryMessageText = sendMessageCalls[0].message
            .map(p => (typeof p.text === 'string' ? p.text : ''))
            .join('\n');
        expect(retryMessageText).toContain('Native function/tool calling is disabled for this request');
        expect(params.messages[2].content).toBe(originalLastMessage);

        // Usage combines both attempts: (2000 + 2000) net prompt, (341 + 95) completion, (40000 + 40000) cached.
        expect(result.data.usage.promptTokens).toBe(4000);
        expect(result.data.usage.completionTokens).toBe(113 + 228 + 15 + 80);
        expect(result.data.usage.cacheReadTokens).toBe(80000);
        expect(result.cacheInfo).toEqual({ cacheHit: true, cachedTokenCount: 80000 });

        // Streaming callbacks fire cleanly once with recovered text and terminal signal.
        expect(streamedChunks).toEqual([
            { content: '{"taskComplete":true,"message":"Done"}', isComplete: false },
            { content: '', isComplete: true },
        ]);
        expect(completedResults).toHaveLength(1);
        expect(completedResults[0].success).toBe(true);

        // Diagnostics capture the recovery metadata.
        expect(result.modelSpecificResponseDetails).toMatchObject({
            malformedFunctionCallRetry: true,
            initialFinishReason: 'MALFORMED_FUNCTION_CALL',
        });
    });

    it('recovers once when streaming no-tools call returns UNEXPECTED_TOOL_CALL', async () => {
        sendMessageStreamMock.mockImplementationOnce(async (req: CapturedSend) => {
            sendMessageStreamCalls.push(req);
            return makeAsyncStream([
                {
                    candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }] }, finishReason: 'UNEXPECTED_TOOL_CALL' }],
                    usageMetadata: { promptTokenCount: 38736, candidatesTokenCount: 9, thoughtsTokenCount: 277 },
                },
            ]);
        });

        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.streaming = true;
        params.streamingCallbacks = { OnContent: () => undefined };
        params.messages = [{ role: 'user', content: 'Update task status.' }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        expect(sendMessageStreamMock).toHaveBeenCalledTimes(1);
        expect(sendMessageMock).toHaveBeenCalledTimes(1);
        expect(result.modelSpecificResponseDetails).toMatchObject({
            malformedFunctionCallRetry: true,
            initialFinishReason: 'UNEXPECTED_TOOL_CALL',
        });
    });

    it('recovers once on non-streaming no-tools MALFORMED_FUNCTION_CALL', async () => {
        sendMessageMock
            .mockImplementationOnce(async (req: CapturedSend) => {
                sendMessageCalls.push(req);
                return {
                    candidates: [{ content: { parts: [{ text: 'planning', thought: true }] }, finishReason: 'MALFORMED_FUNCTION_CALL' }],
                    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 20, thoughtsTokenCount: 50 },
                };
            })
            .mockImplementationOnce(async (req: CapturedSend) => {
                sendMessageCalls.push(req);
                return {
                    candidates: [{ content: { parts: [{ text: '{"ok":true}' }] }, finishReason: 'STOP' }],
                    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 5, thoughtsTokenCount: 10 },
                };
            });

        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.messages = [
            { role: 'system', content: 'Return JSON.' },
            { role: 'user', content: [{ type: 'text', content: 'Go.' }] },
        ];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        expect(result.data.choices[0].message.content).toBe('{"ok":true}');
        expect(sendMessageMock).toHaveBeenCalledTimes(2);
        expect(params.messages[1].content).toEqual([{ type: 'text', content: 'Go.' }]);
        expect(result.data.usage.promptTokens).toBe(2000);
        expect(result.data.usage.completionTokens).toBe(85);
        expect(result.data.usage.thinkingTokens).toBe(60);
    });

    it('stops after one recovery retry and returns failure with terminal callbacks when retry also fails', async () => {
        sendMessageStreamMock.mockImplementationOnce(async (req: CapturedSend) => {
            sendMessageStreamCalls.push(req);
            return makeAsyncStream([
                {
                    candidates: [{ content: { parts: [{ text: 'thought', thought: true }] }, finishReason: 'MALFORMED_FUNCTION_CALL' }],
                    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, thoughtsTokenCount: 20 },
                },
            ]);
        });
        sendMessageMock.mockImplementationOnce(async (req: CapturedSend) => {
            sendMessageCalls.push(req);
            return {
                candidates: [{ content: { parts: [{ text: 'thought 2', thought: true }] }, finishReason: 'MALFORMED_FUNCTION_CALL' }],
                usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 12, thoughtsTokenCount: 25 },
            };
        });

        const streamedChunks: Array<{ content: string; isComplete: boolean }> = [];
        const completedResults: ChatResult[] = [];
        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.streaming = true;
        params.streamingCallbacks = {
            OnContent: (content: string, isComplete: boolean) => streamedChunks.push({ content, isComplete }),
            OnComplete: (result: ChatResult) => completedResults.push(result),
        };
        params.messages = [{ role: 'user', content: 'Do the thing.' }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(false);
        expect(result.errorMessage).toContain('No output received from model');
        expect(sendMessageStreamMock).toHaveBeenCalledTimes(1);
        expect(sendMessageMock).toHaveBeenCalledTimes(1);
        expect(result.modelSpecificResponseDetails).toMatchObject({
            malformedFunctionCallRetry: true,
            initialFinishReason: 'MALFORMED_FUNCTION_CALL',
        });
        expect(streamedChunks).toEqual([{ content: '', isComplete: true }]);
        expect(completedResults).toHaveLength(1);
        expect(completedResults[0].success).toBe(false);
    });

    it('does NOT trigger no-tools recovery retry for thought-only STOP responses', async () => {
        sendMessageStreamMock.mockImplementationOnce(async (req: CapturedSend) => {
            sendMessageStreamCalls.push(req);
            return makeAsyncStream([
                {
                    candidates: [{ content: { parts: [{ text: 'thought', thought: true }] }, finishReason: 'STOP' }],
                    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 0, thoughtsTokenCount: 200 },
                },
            ]);
        });

        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.streaming = true;
        params.streamingCallbacks = { OnContent: () => undefined };
        params.messages = [{ role: 'user', content: 'Hello' }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(false);
        expect(sendMessageStreamMock).toHaveBeenCalledTimes(1);
        expect(sendMessageMock).not.toHaveBeenCalled();
    });

    it('does NOT trigger recovery retry when native tools are declared (preserves malformed_tool_call contract)', async () => {
        sendMessageMock.mockImplementationOnce(async (req: CapturedSend) => {
            sendMessageCalls.push(req);
            return {
                candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL', finishMessage: 'bad call' }],
                usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 0 },
            };
        });

        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.messages = [{ role: 'user', content: 'Search' }];
        params.tools = [{ name: 'search_web', inputSchema: { type: 'object', properties: {} } }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        expect(result.data.choices[0].finish_reason).toBe(CHAT_FINISH_REASON_MALFORMED_TOOL_CALL);
        expect(sendMessageMock).toHaveBeenCalledTimes(1);
    });

    it('omits responseMimeType=application/json when tools are declared while keeping non-MIME options like thinkingConfig', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.responseFormat = 'JSON';
        params.modelSpecificResponseFormat = { thinkingConfig: { thinkingLevel: 'LOW' } };
        params.messages = [{ role: 'user', content: 'Check weather' }];
        params.tools = [{ name: 'get_weather', inputSchema: { type: 'object', properties: {} } }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        expect(sendMessageCalls[0].config.tools).toBeDefined();
        expect(sendMessageCalls[0].config.responseMimeType).toBeUndefined();
        expect(sendMessageCalls[0].config.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
        warnSpy.mockRestore();
    });

    it('sets responseMimeType=application/json for responseFormat=JSON when no tools are declared', async () => {
        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.responseFormat = 'JSON';
        params.messages = [{ role: 'user', content: 'Return JSON' }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        expect(sendMessageCalls[0].config.responseMimeType).toBe('application/json');
    });

    it('omits responseMimeType, responseSchema, and responseJsonSchema on ModelSpecific when tools are declared while keeping thinkingConfig', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.responseFormat = 'ModelSpecific';
        params.modelSpecificResponseFormat = {
            responseMimeType: 'application/json',
            responseSchema: { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } } },
            responseJsonSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
            thinkingConfig: { thinkingLevel: 'LOW' },
        };
        params.messages = [{ role: 'user', content: 'Check weather' }];
        params.tools = [{ name: 'get_weather', inputSchema: { type: 'object', properties: {} } }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(true);
        expect(sendMessageCalls[0].config.tools).toBeDefined();
        expect(sendMessageCalls[0].config.responseMimeType).toBeUndefined();
        expect(sendMessageCalls[0].config.responseSchema).toBeUndefined();
        expect(sendMessageCalls[0].config.responseJsonSchema).toBeUndefined();
        expect(sendMessageCalls[0].config.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
        warnSpy.mockRestore();
    });

    it('returns cancelled result and does NOT emit OnContent("", true) when cancellation fires during recovery retry', async () => {
        const abortController = new AbortController();
        sendMessageStreamMock.mockImplementationOnce(async (req: CapturedSend) => {
            sendMessageStreamCalls.push(req);
            return makeAsyncStream([
                {
                    candidates: [{ content: { parts: [{ text: 'thought', thought: true }] }, finishReason: 'MALFORMED_FUNCTION_CALL' }],
                    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, thoughtsTokenCount: 20 },
                },
            ]);
        });
        sendMessageMock.mockImplementationOnce(async (req: CapturedSend) => {
            sendMessageCalls.push(req);
            abortController.abort(new Error('caller cancelled'));
            return {
                candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }],
                usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 0, thoughtsTokenCount: 5 },
            };
        });

        const streamedChunks: Array<{ content: string; isComplete: boolean }> = [];
        const completedResults: ChatResult[] = [];
        const params = new ChatParams();
        params.model = 'gemini-4-hydrogen';
        params.streaming = true;
        params.cancellationToken = abortController.signal;
        params.streamingCallbacks = {
            OnContent: (content: string, isComplete: boolean) => streamedChunks.push({ content, isComplete }),
            OnComplete: (result: ChatResult) => completedResults.push(result),
        };
        params.messages = [{ role: 'user', content: 'Do the thing.' }];

        const result = await llm.ChatCompletion(params);

        expect(result.success).toBe(false);
        expect(result.statusText).toBe('cancelled');
        expect(streamedChunks).toEqual([]);
        expect(completedResults).toHaveLength(1);
        expect(completedResults[0].statusText).toBe('cancelled');
    });
});
