import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as actualChatTypes from '../../../../Core/src/generic/chat.types';

// Hoisted mock variables
const mockStream = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());
const mockCompletionsCreate = vi.hoisted(() => vi.fn());
const MockAnthropic = vi.hoisted(() => vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.messages = {
        stream: mockStream,
        create: mockCreate
    };
    this.completions = {
        create: mockCompletionsCreate
    };
}));

// Mock the Anthropic SDK
/** Stand-in for the SDK's abort error class, which the SDK module exports. */
const MockAPIUserAbortError = vi.hoisted(() => class MockAPIUserAbortError extends Error {
    constructor() {
        super('Request was aborted.');
        this.name = 'APIUserAbortError';
    }
});

vi.mock('@anthropic-ai/sdk', () => ({
    Anthropic: MockAnthropic,
    APIUserAbortError: MockAPIUserAbortError
}));

// Mock @memberjunction/global
vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => (target: Function) => target,
    // The driver stamps the full native response onto modelSpecificResponseDetails; without this the
    // success path throws and every result-shape assertion silently sees the error result instead.
    ToJSONSafe: (value: unknown) => value
}));

const mockCustomFetch = vi.hoisted(() => vi.fn<() => ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | undefined>(() => undefined));

// Mock @memberjunction/ai
vi.mock('@memberjunction/ai', () => {
    class BaseModel {
        protected _apiKey: string;
        protected _additionalSettings: Record<string, unknown> = {};
        constructor(apiKey: string) {
            this._apiKey = apiKey;
        }
        protected get apiKey(): string {
            return this._apiKey;
        }
        public get AdditionalSettings(): Record<string, unknown> {
            return this._additionalSettings;
        }
        public SetAdditionalSettings(settings: Record<string, unknown>): void {
            this._additionalSettings = { ...this._additionalSettings, ...settings };
            this.OnAdditionalSettingsChanged();
        }
        public ClearAdditionalSettings(): void {
            this._additionalSettings = {};
            this.OnAdditionalSettingsChanged();
        }
        protected OnAdditionalSettingsChanged(): void {}
        protected get CustomFetch() {
            return mockCustomFetch();
        }
        protected BuildTransportClientOptions() {
            const customFetch = this.CustomFetch;
            return customFetch ? { fetch: customFetch } : {};
        }
    }
    class BaseLLM extends BaseModel {
        public get SupportsStreaming(): boolean { return false; }
        protected BuildNormalizedModelUsage(p: {
            rawPromptTokens: number;
            completionTokens: number;
            cacheReadTokens?: number;
            cacheWriteTokens?: number;
            thinkingTokens?: number;
            cost?: number;
            costCurrency?: string;
            promptTokensAlreadyExcludesCache?: boolean;
        }) {
            const cacheRead = Math.max(0, p.cacheReadTokens ?? 0);
            const cacheWrite = Math.max(0, p.cacheWriteTokens ?? 0);
            const netPrompt = p.promptTokensAlreadyExcludesCache
                ? Math.max(0, p.rawPromptTokens ?? 0)
                : Math.max(0, (p.rawPromptTokens ?? 0) - cacheRead);
            const u = new ModelUsage(netPrompt, Math.max(0, p.completionTokens ?? 0));
            u.cacheReadTokens = cacheRead;
            u.cacheWriteTokens = cacheWrite;
            if (typeof p.thinkingTokens === 'number' && Number.isFinite(p.thinkingTokens)) u.thinkingTokens = Math.max(0, p.thinkingTokens);
            if (p.cost !== undefined) u.cost = p.cost;
            if (p.costCurrency !== undefined) u.costCurrency = p.costCurrency;
            return u;
        }
        // The trailing volatile-state seam, mirroring @memberjunction/ai's BaseLLM: the base test is
        // the metadata flag alone; AnthropicLLM's override adds its tag-literal fallback on top.
        protected isVolatileStateMessage(message?: { metadata?: { volatileState?: boolean } }): boolean {
            return message?.metadata?.volatileState === true;
        }
        protected trailingVolatileStateIndex(messages: Array<{ role: string; content: unknown }>): number {
            const last = messages.length - 1;
            if (last >= 1 && this.isVolatileStateMessage(messages[last])) { return last; }
            if (last >= 2 && messages[last].role === 'assistant' && this.isVolatileStateMessage(messages[last - 1])) { return last - 1; }
            return -1;
        }
        protected splitTrailingVolatileState(messages: Array<{ role: string; content: unknown }>): { head: unknown[]; tail: unknown[] } | null {
            const index = this.trailingVolatileStateIndex(messages);
            return index < 1 ? null : { head: messages.slice(0, index), tail: messages.slice(index) };
        }
    }
    class ModelUsage {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        cacheReadTokens: number = 0;
        cacheWriteTokens: number = 0;
        cost?: number;
        costCurrency?: string;
        constructor(promptTokens: number, completionTokens: number) {
            this.promptTokens = promptTokens;
            this.completionTokens = completionTokens;
            this.totalTokens = promptTokens + completionTokens;
        }
    }
    class ChatResult {
        success: boolean;
        startTime: Date;
        endTime: Date;
        data: unknown;
        statusText: string | null = null;
        errorMessage: string | null = null;
        exception: unknown = null;
        modelSpecificResponseDetails: unknown = null;
        cacheInfo: unknown = null;
        constructor(success: boolean, startTime: Date, endTime: Date) {
            this.success = success;
            this.startTime = startTime;
            this.endTime = endTime;
        }
    }
    const ChatMessageRole = {
        system: 'system' as const,
        user: 'user' as const,
        assistant: 'assistant' as const,
        tool: 'tool' as const
    };
    class ChatParams {
        messages: Array<{ role: string; content: unknown }> = [];
        streaming?: boolean = false;
        effortLevel?: string;
        enableCaching?: boolean = true;
    }
    class SummarizeResult {
        constructor(
            public userMessage: unknown,
            public summaryText: string | null,
            public success: boolean,
            public startTime: Date,
            public endTime: Date
        ) {}
    }
    return {
        BaseLLM,
        ModelUsage,
        ChatResult,
        ChatMessageRole,
        ChatParams,
        ChatMessage: {} as unknown,
        ChatMessageContent: {} as unknown,
        ChatMessageContentBlock: {} as unknown,
        ChatToolCall: {} as unknown,
        CHAT_FINISH_REASON_TOOL_CALLS: 'tool_calls',
        SummarizeParams: ChatParams,
        SummarizeResult,
        ClassifyParams: ChatParams,
        ClassifyResult: class {},
        StreamingChatCallbacks: {} as unknown,
        ErrorAnalyzer: { analyzeError: vi.fn() },
        GetUserMessageFromChatParams: (p: { messages: Array<{ role: string; content: unknown }> }) =>
            p.messages.find((m: { role: string }) => m.role === 'user')?.content,
        GetSystemPromptFromChatParams: (p: { messages: Array<{ role: string; content: unknown }> }) =>
            p.messages.find((m: { role: string }) => m.role === 'system')?.content,
        parseBase64DataUrl: (dataUrl: string) => {
            const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
            if (match) {
                return { mediaType: match[1], data: match[2] };
            }
            return null;
        },
        NormalizeFinishReason: actualChatTypes.NormalizeFinishReason,
    };
});

import { AnthropicLLM, ANTHROPIC_CACHE_BREAKPOINT } from '../models/anthropic';
import { ChatMessageRole } from '@memberjunction/ai';

describe('AnthropicLLM', () => {
    let instance: AnthropicLLM;

    beforeEach(() => {
        vi.clearAllMocks();
        instance = new AnthropicLLM('test-api-key');
    });

    describe('Constructor', () => {
        it('should create an instance with an apiKey', () => {
            expect(instance).toBeInstanceOf(AnthropicLLM);
            expect(MockAnthropic).toHaveBeenCalledWith({ apiKey: 'test-api-key' });
        });

        it('should expose the Anthropic client via getter', () => {
            expect(instance.AnthropicClient).toBeDefined();
            expect(instance.AnthropicClient.messages).toBeDefined();
        });

        it('should forward BaseModel.CustomFetch to the Anthropic SDK constructor when configured (B6 / R2-15)', async () => {
            const scopedFetch = vi.fn(async () => new Response('ok'));
            mockCustomFetch.mockReturnValueOnce(scopedFetch);
            vi.clearAllMocks();
            new AnthropicLLM('test-key');
            expect(MockAnthropic).toHaveBeenCalledTimes(1);
            const passedOptions = MockAnthropic.mock.calls[0]?.[0] as { apiKey?: string; fetch?: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> };
            expect(passedOptions.apiKey).toBe('test-key');
            expect(passedOptions.fetch).toBeTypeOf('function');
            await passedOptions.fetch!('https://api.anthropic.com/v1/messages', { method: 'POST' });
            expect(scopedFetch).toHaveBeenCalledWith('https://api.anthropic.com/v1/messages', { method: 'POST' });
        });
    });

    describe('SupportsStreaming', () => {
        it('should return true', () => {
            expect(instance.SupportsStreaming).toBe(true);
        });
    });

    describe('ConvertMJToAnthropicRole', () => {
        it('should map "assistant" to "assistant"', () => {
            expect(instance.ConvertMJToAnthropicRole('assistant')).toBe('assistant');
        });

        it('should map "user" to "user"', () => {
            expect(instance.ConvertMJToAnthropicRole('user')).toBe('user');
        });

        it('should map "system" to "user" (default)', () => {
            expect(instance.ConvertMJToAnthropicRole('system')).toBe('user');
        });

        it('should map unknown roles to "user" (default)', () => {
            expect(instance.ConvertMJToAnthropicRole('unknown' as 'user')).toBe('user');
        });
    });

    describe('formatContentWithCaching', () => {
        const callMethod = (content: unknown, enableCaching: boolean = true): unknown[] => {
            return (instance as ReturnType<typeof Object.create>)['formatContentWithCaching'](content, enableCaching);
        };

        it('should wrap string content in a text block with cache_control', () => {
            const result = callMethod('Hello world');
            expect(result).toHaveLength(1);
            expect(result[0]).toEqual({
                type: 'text',
                text: 'Hello world',
                cache_control: { type: 'ephemeral' }
            });
        });

        it('should wrap string content without cache_control when caching disabled', () => {
            const result = callMethod('Hello world', false);
            expect(result).toHaveLength(1);
            expect(result[0]).toEqual({
                type: 'text',
                text: 'Hello world'
            });
        });

        it('should process array content and only add cache_control to last block', () => {
            const content = [
                { type: 'text', content: 'First block' },
                { type: 'text', content: 'Second block' }
            ];
            const result = callMethod(content);
            expect(result).toHaveLength(2);
            // First block should NOT have cache_control
            expect(result[0]).toEqual({ type: 'text', text: 'First block' });
            // Last block should have cache_control
            expect(result[1]).toEqual({
                type: 'text',
                text: 'Second block',
                cache_control: { type: 'ephemeral' }
            });
        });

        it('should process array with single text block and add cache_control', () => {
            const content = [
                { type: 'text', content: 'Only block' }
            ];
            const result = callMethod(content);
            expect(result).toHaveLength(1);
            expect(result[0]).toEqual({
                type: 'text',
                text: 'Only block',
                cache_control: { type: 'ephemeral' }
            });
        });

        it('should handle image_url blocks in array content', () => {
            const content = [
                { type: 'text', content: 'Describe this' },
                { type: 'image_url', content: 'https://example.com/image.jpg' }
            ];
            const result = callMethod(content);
            expect(result).toHaveLength(2);
            expect(result[0]).toEqual({ type: 'text', text: 'Describe this' });
            // Image block should be formatted by formatImageBlock
            expect(result[1]).toBeDefined();
            expect(result[1].type).toBe('image');
        });

        it('should handle non-string, non-array content as fallback', () => {
            const result = callMethod(12345);
            expect(result).toHaveLength(1);
            expect(result[0]).toEqual({
                type: 'text',
                text: '12345',
                cache_control: { type: 'ephemeral' }
            });
        });

        it('should not add cache_control to array items when caching is disabled', () => {
            const content = [
                { type: 'text', content: 'First' },
                { type: 'text', content: 'Last' }
            ];
            const result = callMethod(content, false);
            expect(result).toHaveLength(2);
            expect(result[0]).toEqual({ type: 'text', text: 'First' });
            expect(result[1]).toEqual({ type: 'text', text: 'Last' });
        });

        it('should split a string on a cache-breakpoint marker, caching the stable prefix only', () => {
            const result = callMethod(`STABLE PREFIX${ANTHROPIC_CACHE_BREAKPOINT}VOLATILE TAIL`) as Array<Record<string, unknown>>;
            expect(result).toHaveLength(2);
            // Stable prefix gets the breakpoint; marker text is removed.
            expect(result[0]).toEqual({ type: 'text', text: 'STABLE PREFIX', cache_control: { type: 'ephemeral' } });
            // Volatile tail is left uncached so it never poisons the cached prefix.
            expect(result[1]).toEqual({ type: 'text', text: 'VOLATILE TAIL' });
        });

        it('should strip the marker (no breakpoints) when caching is disabled', () => {
            const result = callMethod(`STABLE${ANTHROPIC_CACHE_BREAKPOINT}VOLATILE`, false) as Array<Record<string, unknown>>;
            expect(result).toHaveLength(2);
            expect(result[0]).toEqual({ type: 'text', text: 'STABLE' });
            expect(result[1]).toEqual({ type: 'text', text: 'VOLATILE' });
            expect(result.some((b) => 'cache_control' in b)).toBe(false);
        });

        it('should cap cache_control breakpoints at 4 even with many markers', () => {
            const text = ['a', 'b', 'c', 'd', 'e', 'f'].join(ANTHROPIC_CACHE_BREAKPOINT);
            const result = callMethod(text) as Array<Record<string, unknown>>;
            const breakpoints = result.filter((b) => 'cache_control' in b).length;
            expect(breakpoints).toBeLessThanOrEqual(4);
            // Marker text must not leak into any block.
            expect(result.every((b) => !(b.text as string).includes(ANTHROPIC_CACHE_BREAKPOINT))).toBe(true);
        });
    });

    describe('resetStreamingState (private)', () => {
        it('should reset all state fields', () => {
            const resetMethod = (instance as ReturnType<typeof Object.create>)['resetStreamingState'].bind(instance);
            const getState = () => (instance as ReturnType<typeof Object.create>)['_streamingState'];

            // Modify the state first
            const state = getState();
            state.accumulatedThinking = 'some thinking';
            state.inThinkingBlock = true;
            state.pendingContent = 'pending';
            state.thinkingComplete = true;

            // Reset and verify
            resetMethod();
            const resetState = getState();
            expect(resetState.accumulatedThinking).toBe('');
            expect(resetState.inThinkingBlock).toBe(false);
            expect(resetState.pendingContent).toBe('');
            expect(resetState.thinkingComplete).toBe(false);
        });
    });

    describe('extractThinkingContent (via nonStreamingChatCompletion content processing)', () => {
        // Since the actual thinking extraction happens inline in nonStreamingChatCompletion,
        // we test the logic by simulating the response content block processing.

        it('should extract thinking from thinking-type content blocks', () => {
            // Simulates what the nonStreamingChatCompletion does when iterating content blocks
            const contentBlocks = [
                { type: 'thinking', thinking: 'I need to analyze this carefully' },
                { type: 'text', text: 'Here is my answer' }
            ];

            let content = '';
            let thinkingContent: string | undefined = undefined;

            for (const block of contentBlocks) {
                if (block.type === 'thinking') {
                    thinkingContent = (block as { type: string; thinking: string }).thinking;
                } else if (block.type === 'text') {
                    content += (block as { type: string; text: string }).text;
                }
            }

            expect(thinkingContent).toBe('I need to analyze this carefully');
            expect(content).toBe('Here is my answer');
        });

        it('should handle content with only text blocks (no thinking)', () => {
            const contentBlocks = [
                { type: 'text', text: 'Just a regular response' }
            ];

            let content = '';
            let thinkingContent: string | undefined = undefined;

            for (const block of contentBlocks) {
                if (block.type === 'thinking') {
                    thinkingContent = (block as { type: string; thinking: string }).thinking;
                } else if (block.type === 'text') {
                    content += (block as { type: string; text: string }).text;
                }
            }

            expect(thinkingContent).toBeUndefined();
            expect(content).toBe('Just a regular response');
        });

        it('should handle fallback thinking tags in content', () => {
            // This tests the fallback logic when thinking is embedded as tags in text content
            let content = '<thinking>Let me think about this</thinking>The actual response';
            let thinkingContent: string | undefined = undefined;

            if (!thinkingContent && content.startsWith('<thinking>') && content.includes('</thinking>')) {
                const thinkStart = content.indexOf('<thinking>') + '<thinking>'.length;
                const thinkEnd = content.indexOf('</thinking>');
                thinkingContent = content.substring(thinkStart, thinkEnd).trim();
                content = content.substring(0, content.indexOf('<thinking>')) +
                         content.substring(thinkEnd + '</thinking>'.length);
                content = content.trim();
            }

            expect(thinkingContent).toBe('Let me think about this');
            expect(content).toBe('The actual response');
        });

        it('should handle multiple text blocks concatenation', () => {
            const contentBlocks = [
                { type: 'text', text: 'Part 1 ' },
                { type: 'text', text: 'Part 2' }
            ];

            let content = '';
            for (const block of contentBlocks) {
                if (block.type === 'text') {
                    content += (block as { type: string; text: string }).text;
                }
            }

            expect(content).toBe('Part 1 Part 2');
        });
    });

    describe('processStreamingChunk', () => {
        const callMethod = (chunk: unknown): { content: string; finishReason?: string; usage: unknown } => {
            return (instance as ReturnType<typeof Object.create>)['processStreamingChunk'](chunk);
        };

        it('should handle content_block_delta thinking_delta chunks by accumulating delta.thinking', () => {
            // Reset streaming state first
            (instance as ReturnType<typeof Object.create>)['resetStreamingState']();

            const first = callMethod({
                type: 'content_block_delta',
                index: 0,
                delta: { type: 'thinking_delta', thinking: 'Thinking ' }
            });
            const second = callMethod({
                type: 'content_block_delta',
                index: 0,
                delta: { type: 'thinking_delta', thinking: 'about it...' }
            });
            expect(first.content).toBe('');
            expect(first.usage).toBeNull();
            expect(second.content).toBe('');
            expect(second.usage).toBeNull();

            const state = (instance as ReturnType<typeof Object.create>)['_streamingState'];
            expect(state.accumulatedThinking).toBe('Thinking about it...');
        });

        it('should handle content_block_delta chunks with text', () => {
            // Reset streaming state
            (instance as ReturnType<typeof Object.create>)['resetStreamingState']();
            // Set thinkingComplete to true so content passes through
            const state = (instance as ReturnType<typeof Object.create>)['_streamingState'];
            state.thinkingComplete = true;

            const chunk = {
                type: 'content_block_delta',
                delta: { text: 'Hello world' }
            };
            const result = callMethod(chunk);
            expect(result.content).toBe('Hello world');
        });

        it('should handle message_stop chunks', () => {
            (instance as ReturnType<typeof Object.create>)['resetStreamingState']();
            const chunk = { type: 'message_stop' };
            const result = callMethod(chunk);
            expect(result.finishReason).toBe('stop');
        });

        it('should return empty content for null/undefined chunks', () => {
            (instance as ReturnType<typeof Object.create>)['resetStreamingState']();
            const result = callMethod(null);
            expect(result.content).toBe('');
        });
    });

    describe('formatMessagesWithCaching', () => {
        interface FormattedBlock { type: string; text?: string; cache_control?: { type: string } }
        interface FormattedMessage { role: string; content: FormattedBlock[] }
        const callMethod = (messages: Array<{ role: string; content: unknown; metadata?: { volatileState?: boolean } }>, enableCaching: boolean = true): FormattedMessage[] => {
            return (instance as ReturnType<typeof Object.create>)['formatMessagesWithCaching'](messages, enableCaching);
        };

        it('should format a single user message', () => {
            const messages = [
                { role: 'user' as const, content: 'Hello' }
            ];
            const result = callMethod(messages);
            expect(result).toHaveLength(1);
            expect(result[0].role).toBe('user');
        });

        it('should insert assistant filler when same roles appear back-to-back', () => {
            const messages = [
                { role: 'user' as const, content: 'First question' },
                { role: 'user' as const, content: 'Second question' }
            ];
            const result = callMethod(messages);
            // Should have inserted an assistant message between the two user messages
            expect(result).toHaveLength(3);
            expect(result[1].role).toBe('assistant');
            expect(result[1].content).toEqual([{ type: 'text', text: 'OK' }]);
        });

        it('should place cache_control on penultimate message when trailing message is volatileState fragment', () => {
            const messages = [
                { role: 'user' as const, content: 'User instruction' },
                { role: 'assistant' as const, content: 'Assistant response' },
                { role: 'user' as const, content: '<mj-runtime-state>\nDate: 2026-09-21\n</mj-runtime-state>', metadata: { volatileState: true } }
            ];
            const result = callMethod(messages, true);
            // Roles: user -> assistant -> user (no filler needed between assistant and user)
            expect(result).toHaveLength(3);
            // Penultimate message (assistant response) should have cache_control
            expect(result[1].content).toEqual([
                { type: 'text', text: 'Assistant response', cache_control: { type: 'ephemeral' } }
            ]);
            // Final message (volatile state) should NOT have cache_control
            expect(result[2].content).toEqual([
                { type: 'text', text: '<mj-runtime-state>\nDate: 2026-09-21\n</mj-runtime-state>' }
            ]);
        });

        it('should preserve role alternation with OK filler when last real message and volatile fragment are both user turns', () => {
            const messages = [
                { role: 'user' as const, content: 'Initial user turn' },
                { role: 'user' as const, content: '<mj-runtime-state>\nDate: 2026-09-21\n</mj-runtime-state>', metadata: { volatileState: true } }
            ];
            const result = callMethod(messages, true);
            // user -> assistant OK -> user fragment
            expect(result).toHaveLength(3);
            expect(result[0].role).toBe('user');
            expect(result[0].content).toEqual([
                { type: 'text', text: 'Initial user turn', cache_control: { type: 'ephemeral' } }
            ]);
            expect(result[1].role).toBe('assistant');
            expect(result[1].content).toEqual([{ type: 'text', text: 'OK' }]);
            expect(result[2].role).toBe('user');
            expect(result[2].content).toEqual([
                { type: 'text', text: '<mj-runtime-state>\nDate: 2026-09-21\n</mj-runtime-state>' }
            ]);
        });

        it('should recognize <mj-runtime-state> text prefix without explicit metadata flag', () => {
            const messages = [
                { role: 'user' as const, content: 'Initial user turn' },
                { role: 'user' as const, content: '<mj-runtime-state>\nSome state\n</mj-runtime-state>' }
            ];
            const result = callMethod(messages, true);
            expect(result).toHaveLength(3);
            expect(result[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
            expect(result[2].content[0].cache_control).toBeUndefined();
        });

        it('should recognize <mj-runtime-state> inside content block array without explicit metadata flag', () => {
            const messages = [
                { role: 'user' as const, content: 'Initial user turn' },
                { role: 'user' as const, content: [{ type: 'text', content: '<mj-runtime-state>\nSome state\n</mj-runtime-state>' }] }
            ];
            const result = callMethod(messages, true);
            expect(result).toHaveLength(3);
            expect(result[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
            expect(result[2].content[0].cache_control).toBeUndefined();
        });

        it('should keep the breakpoint before the volatile fragment when an assistant prefill follows it', () => {
            const messages = [
                { role: 'user' as const, content: 'User instruction' },
                { role: 'assistant' as const, content: 'Assistant response' },
                { role: 'user' as const, content: '<mj-runtime-state>\nDate: 2026-09-21\n</mj-runtime-state>', metadata: { volatileState: true } },
                { role: 'assistant' as const, content: '```json' }
            ];
            const result = callMethod(messages, true);
            // user -> assistant -> user fragment -> assistant prefill: no fillers needed
            expect(result).toHaveLength(4);
            expect(result[1].content).toEqual([
                { type: 'text', text: 'Assistant response', cache_control: { type: 'ephemeral' } }
            ]);
            expect(result[2].content[0].cache_control).toBeUndefined();
            expect(result[3].role).toBe('assistant');
            expect(result[3].content).toEqual([{ type: 'text', text: '```json' }]);
        });

        it('should still insert the OK filler before the fragment when a prefill follows and the last real turn is a user turn', () => {
            const messages = [
                { role: 'user' as const, content: 'Initial user turn' },
                { role: 'user' as const, content: '<mj-runtime-state>\nSome state\n</mj-runtime-state>', metadata: { volatileState: true } },
                { role: 'assistant' as const, content: '{' }
            ];
            const result = callMethod(messages, true);
            // user (cached) -> assistant OK -> user fragment -> assistant prefill
            expect(result.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
            expect(result[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
            expect(result[1].content).toEqual([{ type: 'text', text: 'OK' }]);
            expect(result[2].content[0].cache_control).toBeUndefined();
            expect(result[3].content[0].cache_control).toBeUndefined();
        });

        it('should not add cache_control when enableCaching is false even with volatile state fragment', () => {
            const messages = [
                { role: 'user' as const, content: 'Initial user turn' },
                { role: 'user' as const, content: '<mj-runtime-state>\nSome state\n</mj-runtime-state>', metadata: { volatileState: true } }
            ];
            const result = callMethod(messages, false);
            expect(result[0].content[0].cache_control).toBeUndefined();
            expect(result[result.length - 1].content[0].cache_control).toBeUndefined();
        });
    });

    describe('assistantPrefill', () => {
        describe('appendPrefillMessage (private)', () => {
            const callMethod = (messages: Array<{ role: string; content: unknown }>, prefill: string | undefined): Array<{ role: string; content: unknown }> => {
                return (instance as ReturnType<typeof Object.create>)['appendPrefillMessage'](messages, prefill);
            };

            it('should return the original messages array when prefill is undefined', () => {
                const messages = [
                    { role: ChatMessageRole.user, content: 'Hello' }
                ];
                const result = callMethod(messages, undefined);
                expect(result).toBe(messages); // same reference, not a copy
                expect(result).toHaveLength(1);
            });

            it('should return the original messages array when prefill is empty string', () => {
                const messages = [
                    { role: ChatMessageRole.user, content: 'Hello' }
                ];
                const result = callMethod(messages, '');
                expect(result).toBe(messages); // same reference, not a copy
                expect(result).toHaveLength(1);
            });

            it('should append an assistant message when prefill is provided', () => {
                const messages = [
                    { role: ChatMessageRole.user, content: 'Hello' }
                ];
                const result = callMethod(messages, '{"result":');
                expect(result).toHaveLength(2);
                expect(result[0]).toEqual({ role: ChatMessageRole.user, content: 'Hello' });
                expect(result[1]).toEqual({ role: ChatMessageRole.assistant, content: '{"result":' });
            });

            it('should not mutate the original messages array', () => {
                const messages = [
                    { role: ChatMessageRole.user, content: 'Hello' }
                ];
                const result = callMethod(messages, 'prefill text');
                expect(messages).toHaveLength(1); // original unchanged
                expect(result).toHaveLength(2); // new array has the prefill
            });
        });

        describe('nonStreamingChatCompletion with assistantPrefill', () => {
            it('should include prefill in messages sent to the Anthropic API', async () => {
                // Set up the mock to return a valid stream-like object
                const mockFinalMessage = vi.fn().mockResolvedValue({
                    content: [{ type: 'text', text: 'completed response' }],
                    usage: { input_tokens: 10, output_tokens: 5 },
                    stop_reason: 'end_turn'
                });
                const mockOn = vi.fn().mockReturnValue({ finalMessage: mockFinalMessage });
                mockStream.mockReturnValue({ on: mockOn });

                const params = {
                    messages: [
                        { role: ChatMessageRole.user, content: 'Generate JSON' }
                    ],
                    model: 'claude-sonnet-4-20250514',
                    maxOutputTokens: 1024,
                    assistantPrefill: '{"data":',
                    enableCaching: false
                };

                await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params);

                // Verify mockStream (messages.stream) was called
                expect(mockStream).toHaveBeenCalledTimes(1);
                const callArgs = mockStream.mock.calls[0][0];

                // The messages passed to the API should include the prefill as the last message
                const apiMessages = callArgs.messages;
                const lastMessage = apiMessages[apiMessages.length - 1];
                expect(lastMessage.role).toBe('assistant');
                // The content is formatted through formatMessagesWithCaching. enableCaching: false is
                // honoured, so the prefill carries no cache breakpoint.
                expect(lastMessage.content).toEqual([{ type: 'text', text: '{"data":' }]);
            });

            it('caches by default when enableCaching is not set', async () => {
                const mockFinalMessage = vi.fn().mockResolvedValue({
                    content: [{ type: 'text', text: 'completed response' }],
                    usage: { input_tokens: 10, output_tokens: 5 },
                    stop_reason: 'end_turn'
                });
                mockStream.mockReturnValue({ on: vi.fn().mockReturnValue({ finalMessage: mockFinalMessage }) });

                await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({
                    messages: [{ role: ChatMessageRole.user, content: 'Generate JSON' }],
                    model: 'claude-sonnet-4-20250514',
                    maxOutputTokens: 1024,
                    assistantPrefill: '{"data":'
                });

                const apiMessages = mockStream.mock.calls[0][0].messages;
                expect(apiMessages[apiMessages.length - 1].content).toEqual([{ type: 'text', text: '{"data":', cache_control: { type: 'ephemeral' } }]);
            });

            it('should not add prefill message when assistantPrefill is not set', async () => {
                const mockFinalMessage = vi.fn().mockResolvedValue({
                    content: [{ type: 'text', text: 'response' }],
                    usage: { input_tokens: 10, output_tokens: 5 },
                    stop_reason: 'end_turn'
                });
                const mockOn = vi.fn().mockReturnValue({ finalMessage: mockFinalMessage });
                mockStream.mockReturnValue({ on: mockOn });

                const params = {
                    messages: [
                        { role: ChatMessageRole.user, content: 'Hello' }
                    ],
                    model: 'claude-sonnet-4-20250514',
                    maxOutputTokens: 1024,
                    enableCaching: false
                };

                await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params);

                expect(mockStream).toHaveBeenCalledTimes(1);
                const callArgs = mockStream.mock.calls[0][0];
                const apiMessages = callArgs.messages;

                // Should only have the user message, no assistant prefill
                expect(apiMessages).toHaveLength(1);
                expect(apiMessages[0].role).toBe('user');
            });

            it('should omit prefill message when thinking is enabled (non-streaming)', async () => {
                const mockFinalMessage = vi.fn().mockResolvedValue({
                    content: [{ type: 'text', text: 'response' }],
                    usage: { input_tokens: 10, output_tokens: 5 },
                    stop_reason: 'end_turn'
                });
                const mockOn = vi.fn().mockReturnValue({ finalMessage: mockFinalMessage });
                mockStream.mockReturnValue({ on: mockOn });

                const params = {
                    messages: [
                        { role: ChatMessageRole.user, content: 'Hello' }
                    ],
                    model: 'claude-sonnet-4-20250514',
                    effortLevel: 'medium',
                    reasoningBudgetTokens: 2048,
                    assistantPrefill: '```json',
                    enableCaching: false
                };

                await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params);

                const callArgs = mockStream.mock.calls[0][0];
                const apiMessages = callArgs.messages;
                // Last message must be user, prefill must be omitted
                expect(apiMessages[apiMessages.length - 1].role).toBe('user');
            });

            it('should omit prefill message when model uses adaptive thinking (Claude 5)', async () => {
                const mockFinalMessage = vi.fn().mockResolvedValue({
                    content: [{ type: 'text', text: 'response' }],
                    usage: { input_tokens: 10, output_tokens: 5 },
                    stop_reason: 'end_turn'
                });
                const mockOn = vi.fn().mockReturnValue({ finalMessage: mockFinalMessage });
                mockStream.mockReturnValue({ on: mockOn });

                const params = {
                    messages: [
                        { role: ChatMessageRole.user, content: 'Hello' }
                    ],
                    model: 'claude-sonnet-5',
                    assistantPrefill: '```json',
                    enableCaching: false
                };

                await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion'](params);

                const callArgs = mockStream.mock.calls[0][0];
                const apiMessages = callArgs.messages;
                expect(apiMessages[apiMessages.length - 1].role).toBe('user');
            });
        });

        describe('createStreamingRequest with assistantPrefill', () => {
            // Docs: https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility ("Response prefill and forced tool use")
            const lastRole = (): string => {
                const apiMessages = mockCreate.mock.calls[0][0].messages;
                return apiMessages[apiMessages.length - 1].role;
            };

            it('includes the prefill on a pre-4.6 model with thinking off', async () => {
                mockCreate.mockResolvedValue({});
                await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({
                    messages: [{ role: ChatMessageRole.user, content: 'Generate JSON' }],
                    model: 'claude-sonnet-4-5',
                    assistantPrefill: '{"data":',
                    enableCaching: false
                });
                expect(lastRole()).toBe('assistant');
                expect(mockCreate.mock.calls[0][0].thinking).toBeUndefined();
            });

            it('omits the prefill on a pre-4.6 model when budget-form thinking is on', async () => {
                mockCreate.mockResolvedValue({});
                await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({
                    messages: [{ role: ChatMessageRole.user, content: 'Generate JSON' }],
                    model: 'claude-sonnet-4-5',
                    effortLevel: 'medium',
                    reasoningBudgetTokens: 2048,
                    maxOutputTokens: 8000,
                    assistantPrefill: '{"data":',
                    enableCaching: false
                });
                expect(mockCreate.mock.calls[0][0].thinking).toBeDefined();
                expect(lastRole()).toBe('user');
            });

            it('omits the prefill on a Claude 4.6+ model even with thinking off', async () => {
                mockCreate.mockResolvedValue({});
                await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({
                    messages: [{ role: ChatMessageRole.user, content: 'Generate JSON' }],
                    model: 'claude-sonnet-4-6',
                    assistantPrefill: '{"data":',
                    enableCaching: false
                });
                expect(mockCreate.mock.calls[0][0].thinking).toBeUndefined();
                expect(lastRole()).toBe('user');
            });
        });
    });

    describe('sampling parameters (temperature, top_p, top_k)', () => {
        // Docs: https://platform.claude.com/docs/en/build-with-claude/thinking#limits-and-feature-compatibility ("Sampling parameters")
        //
        // Two distinct rules, with different model sets:
        //   (a) ALWAYS-REJECT models (Claude Opus 4.7/4.8, every Claude 5, Mythos Preview) return 400 for any
        //       non-default temperature / top_p / top_k on every request, thinking or not — and for temperature
        //       plus top_p together even at their defaults.
        //   (b) older models reject temperature and top_k only while thinking is on, and allow top_p in [0.95, 1].
        // Claude Opus 4.6 and Sonnet 4.6 are in neither list: they take adaptive thinking but keep accepting
        // sampling parameters while thinking is off.
        const okStream = (): void => {
            const finalMessage = vi.fn().mockResolvedValue({
                content: [{ type: 'text', text: 'response' }],
                usage: { input_tokens: 10, output_tokens: 5 },
                stop_reason: 'end_turn'
            });
            mockStream.mockReturnValue({ on: vi.fn().mockReturnValue({ finalMessage }) });
        };
        const userMessages = [{ role: ChatMessageRole.user, content: 'Hello' }];
        type SamplingParams = { model: string; effortLevel?: string; reasoningBudgetTokens?: number; maxOutputTokens?: number; temperature?: number; topP?: number; topK?: number };
        const sentNonStreaming = async (params: SamplingParams): Promise<Record<string, unknown>> => {
            okStream();
            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({ messages: userMessages, enableCaching: false, ...params });
            return mockStream.mock.calls[0][0];
        };
        const sentStreaming = async (params: SamplingParams): Promise<Record<string, unknown>> => {
            mockCreate.mockResolvedValue({});
            await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({ messages: userMessages, enableCaching: false, ...params });
            return mockCreate.mock.calls[0][0];
        };
        // Budget-form thinking on a pre-4.6 model. Non-streaming defaults the budget; streaming needs ≥ 1024 from the caller.
        const budgetThinking = { effortLevel: 'medium', reasoningBudgetTokens: 2048, maxOutputTokens: 8000 };

        describe('temperature', () => {
            it('drops a non-default temperature on an always-reject model even when no thinking block is sent (non-streaming)', async () => {
                // No effortLevel → BuildAnthropicThinking returns {} → no `thinking` in the request. The API still
                // rejects non-default temperature on Claude 4.7+/5 "regardless of whether thinking is used".
                const sent = await sentNonStreaming({ model: 'claude-sonnet-5', temperature: 0.3 });
                expect(sent.thinking).toBeUndefined();
                expect(sent.temperature).toBeUndefined();
            });

            it('drops a non-default temperature on an always-reject model even when no thinking block is sent (streaming)', async () => {
                const sent = await sentStreaming({ model: 'claude-opus-4-7', temperature: 0.3 });
                expect(sent.thinking).toBeUndefined();
                expect(sent.temperature).toBeUndefined();
            });

            // The review finding on PR #6046: 4.6 takes adaptive thinking but is NOT in the always-reject list, and
            // thinking is off there until asked for. A tuned temperature must reach the API.
            it.each(['claude-opus-4-6', 'claude-sonnet-4-6'])('keeps a non-default temperature on %s with thinking off (non-streaming)', async (model) => {
                const sent = await sentNonStreaming({ model, temperature: 0.3 });
                expect(sent.thinking).toBeUndefined();
                expect(sent.temperature).toBe(0.3);
            });

            it.each(['claude-opus-4-6', 'claude-sonnet-4-6'])('keeps a non-default temperature on %s with thinking off (streaming)', async (model) => {
                const sent = await sentStreaming({ model, temperature: 0.3 });
                expect(sent.thinking).toBeUndefined();
                expect(sent.temperature).toBe(0.3);
            });

            it('keeps a non-default temperature on a pre-4.6 model when thinking is off', async () => {
                const sent = await sentNonStreaming({ model: 'claude-sonnet-4-5', temperature: 0.3 });
                expect(sent.temperature).toBe(0.3);
            });

            // The case the original guard (claude-opus-4-5 + thinking) existed for, on both paths.
            it('drops a non-default temperature on a pre-4.6 model when budget-form thinking is on (non-streaming)', async () => {
                const sent = await sentNonStreaming({ model: 'claude-opus-4-5', effortLevel: 'medium', temperature: 0.3 });
                expect(sent.thinking).toBeDefined();
                expect(sent.temperature).toBeUndefined();
            });

            it('drops a non-default temperature on a pre-4.6 model when budget-form thinking is on (streaming)', async () => {
                const sent = await sentStreaming({ model: 'claude-sonnet-4-5', ...budgetThinking, temperature: 0.3 });
                expect(sent.thinking).toBeDefined();
                expect(sent.temperature).toBeUndefined();
            });

            it('keeps temperature 1 (the default) when thinking is on (non-streaming)', async () => {
                const sent = await sentNonStreaming({ model: 'claude-sonnet-5', effortLevel: 'medium', temperature: 1 });
                expect(sent.thinking).toBeDefined();
                expect(sent.temperature).toBe(1);
            });

            it('keeps temperature 1 (the default) when thinking is on (streaming)', async () => {
                const sent = await sentStreaming({ model: 'claude-sonnet-5', effortLevel: 'medium', temperature: 1 });
                expect(sent.thinking).toBeDefined();
                expect(sent.temperature).toBe(1);
            });
        });

        describe('top_k', () => {
            it('is sent on a pre-4.6 model with thinking off (both paths)', async () => {
                expect((await sentNonStreaming({ model: 'claude-sonnet-4-5', topK: 40 })).top_k).toBe(40);
                expect((await sentStreaming({ model: 'claude-sonnet-4-5', topK: 40 })).top_k).toBe(40);
            });

            it('is dropped on a pre-4.6 model while thinking is on (both paths)', async () => {
                expect((await sentNonStreaming({ model: 'claude-sonnet-4-5', effortLevel: 'medium', topK: 40 })).top_k).toBeUndefined();
                expect((await sentStreaming({ model: 'claude-sonnet-4-5', ...budgetThinking, topK: 40 })).top_k).toBeUndefined();
            });

            it('is dropped on an always-reject model even with thinking off (both paths)', async () => {
                expect((await sentNonStreaming({ model: 'claude-sonnet-5', topK: 40 })).top_k).toBeUndefined();
                expect((await sentStreaming({ model: 'claude-opus-4-8', topK: 40 })).top_k).toBeUndefined();
            });

            it('is sent on Claude 4.6 with thinking off', async () => {
                expect((await sentNonStreaming({ model: 'claude-opus-4-6', topK: 40 })).top_k).toBe(40);
            });
        });

        describe('top_p', () => {
            it('is sent on a pre-4.6 model with thinking off (both paths)', async () => {
                expect((await sentNonStreaming({ model: 'claude-sonnet-4-5', topP: 0.9 })).top_p).toBe(0.9);
                expect((await sentStreaming({ model: 'claude-sonnet-4-5', topP: 0.9 })).top_p).toBe(0.9);
            });

            it('is dropped on an always-reject model even with thinking off (both paths)', async () => {
                // The docs: non-default top_p is a 400, and so is temperature plus top_p together even at their
                // defaults — so the driver sends no top_p at all to these models.
                expect((await sentNonStreaming({ model: 'claude-sonnet-5', topP: 0.9 })).top_p).toBeUndefined();
                expect((await sentStreaming({ model: 'claude-sonnet-5', topP: 0.9 })).top_p).toBeUndefined();
            });

            it('is dropped alongside temperature 1 on an always-reject model (the both-at-defaults case)', async () => {
                const sent = await sentNonStreaming({ model: 'claude-sonnet-5', temperature: 1, topP: 0.99 });
                expect(sent.temperature).toBe(1);
                expect(sent.top_p).toBeUndefined();
            });

            it('is kept in [0.95, 1] on a pre-4.6 model while thinking is on', async () => {
                expect((await sentNonStreaming({ model: 'claude-sonnet-4-5', effortLevel: 'medium', topP: 0.97 })).top_p).toBe(0.97);
                expect((await sentStreaming({ model: 'claude-sonnet-4-5', ...budgetThinking, topP: 1 })).top_p).toBe(1);
            });

            it('is dropped below 0.95 on a pre-4.6 model while thinking is on (both paths)', async () => {
                expect((await sentNonStreaming({ model: 'claude-sonnet-4-5', effortLevel: 'medium', topP: 0.9 })).top_p).toBeUndefined();
                expect((await sentStreaming({ model: 'claude-sonnet-4-5', ...budgetThinking, topP: 0.9 })).top_p).toBeUndefined();
            });
        });
    });

    describe('cancellationToken', () => {
        const baseParams = {
            messages: [{ role: ChatMessageRole.user, content: 'Hello' }],
            model: 'claude-sonnet-4-20250514',
            maxOutputTokens: 1024,
            enableCaching: false
        };

        const mockOkStream = () => {
            const finalMessage = vi.fn().mockResolvedValue({
                content: [{ type: 'text', text: 'response' }],
                usage: { input_tokens: 10, output_tokens: 5 },
                stop_reason: 'end_turn'
            });
            mockStream.mockReturnValue({ on: vi.fn().mockReturnValue({ finalMessage }) });
        };

        it('should forward the token to messages.stream as the `signal` request option', async () => {
            mockOkStream();
            const controller = new AbortController();

            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({
                ...baseParams,
                cancellationToken: controller.signal
            });

            expect(mockStream.mock.calls[0][1]).toEqual({ signal: controller.signal });
        });

        it('should forward the token to messages.create as the `signal` request option (streaming)', async () => {
            mockCreate.mockResolvedValue({});
            const controller = new AbortController();

            await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({
                ...baseParams,
                cancellationToken: controller.signal
            });

            expect(mockCreate.mock.calls[0][1]).toEqual({ signal: controller.signal });
        });
    });
});

// =============================================================================
// Native tool calling — request mapping + response normalization (plan §5)
// =============================================================================

describe('AnthropicLLM — native tool calling', () => {
    let instance: AnthropicLLM;

    /** Points the mocked SDK at one canned response and hands back the stream spy. */
    const stubResponse = (response: Record<string, unknown>): void => {
        const finalMessage = vi.fn().mockResolvedValue({
            usage: { input_tokens: 10, output_tokens: 5 },
            stop_reason: 'end_turn',
            ...response
        });
        mockStream.mockReturnValue({ on: vi.fn().mockReturnValue({ finalMessage }) });
    };

    /** Invokes the protected driver entry point the way the base class would. */
    const run = async (params: Record<string, unknown>): Promise<Record<string, unknown>> =>
        (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({
            model: 'claude-sonnet-4-20250514',
            enableCaching: false,
            ...params
        });

    const WEATHER_TOOL = {
        name: 'get_weather',
        description: 'Call this when the user asks about weather.',
        inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
    };

    beforeEach(() => {
        vi.clearAllMocks();
        instance = new AnthropicLLM('test-api-key');
        stubResponse({ content: [{ type: 'text', text: 'hello' }] });
    });

    it('declares SupportsTools', () => {
        expect(instance.SupportsTools).toBe(true);
    });

    describe('request mapping', () => {
        it('maps tool declarations onto Anthropic input_schema', async () => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'weather?' }], tools: [WEATHER_TOOL] });

            expect(mockStream.mock.calls[0][0].tools).toEqual([{
                name: 'get_weather',
                description: 'Call this when the user asks about weather.',
                input_schema: WEATHER_TOOL.inputSchema
            }]);
        });

        it('places a cache breakpoint on the last tool when caching is on and a breakpoint is spare', async () => {
            const otherTool = { ...WEATHER_TOOL, name: 'get_forecast' };
            await run({ messages: [{ role: ChatMessageRole.user, content: 'weather?' }], tools: [WEATHER_TOOL, otherTool], enableCaching: true });

            const tools = mockStream.mock.calls[0][0].tools;
            expect(tools[0].cache_control).toBeUndefined();
            expect(tools[1].cache_control).toEqual({ type: 'ephemeral' });
        });

        it('leaves the tools unmarked when caching is off', async () => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'weather?' }], tools: [WEATHER_TOOL] });

            expect(mockStream.mock.calls[0][0].tools[0].cache_control).toBeUndefined();
        });

        it('leaves the tools unmarked when the system and message segments already use all four breakpoints', async () => {
            // Three markers in the system prompt → three breakpoints there; the last user message takes the fourth.
            const system = ['a', 'b', 'c', 'd'].join(ANTHROPIC_CACHE_BREAKPOINT);
            await run({
                messages: [{ role: ChatMessageRole.system, content: system }, { role: ChatMessageRole.user, content: 'weather?' }],
                tools: [WEATHER_TOOL],
                enableCaching: true
            });

            const request = mockStream.mock.calls[0][0];
            const systemBreakpoints = request.system.filter((b: { cache_control?: { type: string } }) => b.cache_control).length;
            expect(systemBreakpoints).toBe(3);
            expect(request.tools[0].cache_control).toBeUndefined();
        });

        it('sends no tool fields at all when the caller declares none', async () => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'hi' }] });

            const request = mockStream.mock.calls[0][0];
            expect(request.tools).toBeUndefined();
            expect(request.tool_choice).toBeUndefined();
        });

        it.each([
            ['auto', { type: 'auto' }],
            ['none', { type: 'none' }],
            ['required', { type: 'any' }]
        ])("maps toolChoice '%s' onto Anthropic's vocabulary", async (choice, expected) => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL], toolChoice: choice });

            expect(mockStream.mock.calls[0][0].tool_choice).toEqual(expected);
        });

        it('maps a named tool choice onto the tool form', async () => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL], toolChoice: { name: 'get_weather' } });

            expect(mockStream.mock.calls[0][0].tool_choice).toEqual({ type: 'tool', name: 'get_weather' });
        });

        it('expresses parallelToolCalls=false as disable_parallel_tool_use, synthesizing the auto choice', async () => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL], parallelToolCalls: false });

            expect(mockStream.mock.calls[0][0].tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
        });

        it("never hangs the parallelism flag on a 'none' choice — there are no calls to serialize", async () => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL], toolChoice: 'none', parallelToolCalls: false });

            expect(mockStream.mock.calls[0][0].tool_choice).toEqual({ type: 'none' });
        });

        it('downgrades a named choice to auto when the request uses budget thinking, which rejects forced tool use', async () => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL], toolChoice: { name: 'get_weather' }, model: 'claude-haiku-4-5-20251001', effortLevel: '50' });

            const request = mockStream.mock.calls[0][0];
            expect(request.thinking?.type).toBe('enabled');
            expect(request.tool_choice).toEqual({ type: 'auto' });
        });

        it("downgrades 'required' to auto under budget thinking too", async () => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL], toolChoice: 'required', model: 'claude-haiku-4-5-20251001', effortLevel: '50' });

            expect(mockStream.mock.calls[0][0].tool_choice).toEqual({ type: 'auto' });
        });

        it('keeps a named choice forced under adaptive thinking, which accepts it', async () => {
            await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL], toolChoice: { name: 'get_weather' }, model: 'claude-sonnet-4-6', effortLevel: '50' });

            const request = mockStream.mock.calls[0][0];
            expect(request.thinking?.type).toBe('adaptive');
            expect(request.tool_choice).toEqual({ type: 'tool', name: 'get_weather' });
        });
    });

    describe('conversation round-tripping (§5.3)', () => {
        it('replays a prior assistant turn as tool_use blocks', async () => {
            await run({
                messages: [
                    { role: ChatMessageRole.user, content: 'weather?' },
                    { role: ChatMessageRole.assistant, content: '', toolCalls: [{ id: 'toolu_1', name: 'get_weather', arguments: { city: 'NYC' } }] },
                    { role: ChatMessageRole.tool, content: [{ type: 'tool_result', content: '72F', toolCallId: 'toolu_1' }] }
                ],
                tools: [WEATHER_TOOL]
            });

            const messages = mockStream.mock.calls[0][0].messages;
            expect(messages[1].role).toBe('assistant');
            expect(messages[1].content).toEqual([{ type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'NYC' } }]);
        });

        it('sends tool results as tool_result blocks in a user turn', async () => {
            await run({
                messages: [
                    { role: ChatMessageRole.user, content: 'weather?' },
                    { role: ChatMessageRole.assistant, content: '', toolCalls: [{ id: 'toolu_1', name: 'get_weather', arguments: {} }] },
                    { role: ChatMessageRole.tool, content: [{ type: 'tool_result', content: '72F', toolCallId: 'toolu_1' }] }
                ],
                tools: [WEATHER_TOOL]
            });

            const messages = mockStream.mock.calls[0][0].messages;
            expect(messages[2].role).toBe('user');
            expect(messages[2].content).toEqual([{ type: 'tool_result', tool_use_id: 'toolu_1', content: '72F' }]);
        });

        it('marks a failed result with is_error', async () => {
            await run({
                messages: [
                    { role: ChatMessageRole.assistant, content: '', toolCalls: [{ id: 'toolu_1', name: 'get_weather', arguments: {} }] },
                    { role: ChatMessageRole.tool, content: [{ type: 'tool_result', content: 'boom', toolCallId: 'toolu_1', isError: true }] }
                ],
                tools: [WEATHER_TOOL]
            });

            const messages = mockStream.mock.calls[0][0].messages;
            expect(messages[messages.length - 1].content[0]).toMatchObject({ is_error: true });
        });

        it('coalesces consecutive tool turns into ONE user turn, with no filler between them', async () => {
            await run({
                messages: [
                    { role: ChatMessageRole.user, content: 'both please' },
                    {
                        role: ChatMessageRole.assistant,
                        content: '',
                        toolCalls: [
                            { id: 'toolu_1', name: 'get_weather', arguments: {} },
                            { id: 'toolu_2', name: 'get_time', arguments: {} }
                        ]
                    },
                    { role: ChatMessageRole.tool, content: [{ type: 'tool_result', content: '72F', toolCallId: 'toolu_1' }] },
                    { role: ChatMessageRole.tool, content: [{ type: 'tool_result', content: '10:30', toolCallId: 'toolu_2' }] }
                ],
                tools: [WEATHER_TOOL]
            });

            const messages = mockStream.mock.calls[0][0].messages;
            // user, assistant(tool_use x2), user(tool_result x2) — and crucially no "OK" filler.
            expect(messages).toHaveLength(3);
            expect(messages[2].content.map((b: { tool_use_id: string }) => b.tool_use_id)).toEqual(['toolu_1', 'toolu_2']);
            expect(JSON.stringify(messages)).not.toContain('"OK"');
        });

        it('drops the empty text block on a tool-call turn — Anthropic rejects those', async () => {
            await run({
                messages: [
                    { role: ChatMessageRole.user, content: 'weather?' },
                    { role: ChatMessageRole.assistant, content: '', toolCalls: [{ id: 'toolu_1', name: 'get_weather', arguments: {} }] }
                ],
                tools: [WEATHER_TOOL]
            });

            const assistantTurn = mockStream.mock.calls[0][0].messages[1];
            expect(assistantTurn.content.every((b: { type: string }) => b.type !== 'text')).toBe(true);
        });

        it('keeps prose alongside tool_use when the model produced both', async () => {
            await run({
                messages: [
                    { role: ChatMessageRole.user, content: 'weather?' },
                    { role: ChatMessageRole.assistant, content: 'Let me check.', toolCalls: [{ id: 'toolu_1', name: 'get_weather', arguments: {} }] }
                ],
                tools: [WEATHER_TOOL]
            });

            const assistantTurn = mockStream.mock.calls[0][0].messages[1];
            expect(assistantTurn.content).toHaveLength(2);
            expect(assistantTurn.content[0]).toMatchObject({ type: 'text', text: 'Let me check.' });
        });
    });

    describe('response normalization (§5.2)', () => {
        it('normalizes tool_use blocks into toolCalls with parsed arguments', async () => {
            stubResponse({
                content: [{ type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'NYC' } }],
                stop_reason: 'tool_use'
            });

            const result = await run({ messages: [{ role: ChatMessageRole.user, content: 'weather?' }], tools: [WEATHER_TOOL] });

            expect(result.data.choices[0].message.toolCalls).toEqual([
                { id: 'toolu_1', name: 'get_weather', arguments: { city: 'NYC' } }
            ]);
        });

        it("reports finish_reason 'tool_calls' on a tool-call turn", async () => {
            stubResponse({
                content: [{ type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: {} }],
                stop_reason: 'tool_use'
            });

            const result = await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL] });

            expect(result.data.choices[0].finish_reason).toBe('tool_calls');
        });

        it('surfaces text AND tool calls together — never either/or', async () => {
            stubResponse({
                content: [
                    { type: 'text', text: 'Let me check.' },
                    { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: {} }
                ],
                stop_reason: 'tool_use'
            });

            const result = await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL] });

            expect(result.data.choices[0].message.content).toBe('Let me check.');
            expect(result.data.choices[0].message.toolCalls).toHaveLength(1);
        });

        it("leaves toolCalls undefined and reports 'stop' on an ordinary turn", async () => {
            const result = await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }] });

            expect(result.data.choices[0].message.toolCalls).toBeUndefined();
            expect(result.data.choices[0].finish_reason).toBe('stop');
        });

        it("normalizes stop_reason max_tokens to 'length' (#4335)", async () => {
            stubResponse({ content: [{ type: 'text', text: 'cut off' }], stop_reason: 'max_tokens' });
            const result = await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }] });

            expect(result.data.choices[0].finish_reason).toBe('length');
        });

        it("reads the streamed message_delta stop_reason (max_tokens -> 'length')", () => {
            const driver = instance as unknown as {
                processStreamingChunk(chunk: unknown): unknown;
                finalizeStreamingResponse(content: string, last: unknown, usage: unknown): { data: { choices: Array<{ finish_reason: string }> } };
            };
            driver.processStreamingChunk({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 4 } });
            const result = driver.finalizeStreamingResponse('cut off', null, null);
            expect(result.data.choices[0].finish_reason).toBe('length');
        });

        it('normalizes a malformed tool_use input to an empty argument set rather than passing a non-object', async () => {
            stubResponse({
                content: [{ type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: 'not-an-object' }],
                stop_reason: 'tool_use'
            });

            const result = await run({ messages: [{ role: ChatMessageRole.user, content: 'x' }], tools: [WEATHER_TOOL] });

            expect(result.data.choices[0].message.toolCalls[0].arguments).toEqual({});
        });
    });

    /**
     * Regression: every Claude 5 request that carried an effort level was rejected
     * with HTTP 400 `"thinking.type.enabled" is not supported for this model` because the driver
     * only knew the budget form of thinking. Claude 4.5 (Haiku) accepted the budget form, which is
     * why the defect surfaced as an 80% infrastructure loss on one model and nothing on the other.
     */
    describe('thinking form per model family (adaptive vs budget)', () => {
        let instance: AnthropicLLM;
        const okStream = () => {
            const finalMessage = vi.fn().mockResolvedValue({
                content: [{ type: 'text', text: 'response' }],
                usage: { input_tokens: 10, output_tokens: 5 },
                stop_reason: 'end_turn'
            });
            mockStream.mockReturnValue({ on: vi.fn().mockReturnValue({ finalMessage }) });
        };
        const base = { messages: [{ role: ChatMessageRole.user, content: 'Hello' }], maxOutputTokens: 1024, enableCaching: false };

        beforeEach(() => {
            vi.clearAllMocks();
            instance = new AnthropicLLM('test-api-key');
        });

        it('Claude 5 + effort level → adaptive thinking with output_config.effort and no budget_tokens (non-streaming)', async () => {
            okStream();
            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({ ...base, model: 'claude-sonnet-5', effortLevel: '1' });

            const sent = mockStream.mock.calls[0][0];
            expect(sent.thinking).toEqual({ type: 'adaptive' });
            expect(sent.output_config).toEqual({ effort: 'low' });
            expect(JSON.stringify(sent)).not.toContain('budget_tokens');
            // No budget, so no max_tokens bump either.
            expect(sent.max_tokens).toBe(1024);
        });

        it('Claude 4.5 + effort level → budget-form thinking with the default budget and a max_tokens bump (non-streaming)', async () => {
            okStream();
            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({ ...base, model: 'claude-haiku-4-5-20251001', effortLevel: '1' });

            const sent = mockStream.mock.calls[0][0];
            expect(sent.thinking).toEqual({ type: 'enabled', budget_tokens: 31000 });
            expect(sent.output_config).toBeUndefined();
            expect(sent.max_tokens).toBe(32000);
        });

        it('Claude 5 without an effort level → no thinking fields at all (non-streaming)', async () => {
            okStream();
            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({ ...base, model: 'claude-sonnet-5' });

            const sent = mockStream.mock.calls[0][0];
            expect(sent.thinking).toBeUndefined();
            expect(sent.output_config).toBeUndefined();
        });

        it('Claude 5 + effort level → adaptive thinking on the streaming path too', async () => {
            mockCreate.mockResolvedValue({});
            await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({ ...base, model: 'claude-sonnet-5', effortLevel: '50', reasoningBudgetTokens: 4096 });

            const sent = mockCreate.mock.calls[0][0];
            expect(sent.thinking).toEqual({ type: 'adaptive' });
            expect(sent.output_config).toEqual({ effort: 'medium' });
            expect(JSON.stringify(sent)).not.toContain('budget_tokens');
        });

        it('Claude 4.5 + effort level + budget → budget-form thinking on the streaming path (with max_tokens > budget_tokens)', async () => {
            mockCreate.mockResolvedValue({});
            await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({ ...base, model: 'claude-haiku-4-5-20251001', effortLevel: '50', reasoningBudgetTokens: 4096 });

            const sent = mockCreate.mock.calls[0][0];
            expect(sent.thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
            expect(sent.max_tokens).toBe(5096);
            expect(sent.output_config).toBeUndefined();
        });

        it('Claude 4.5 + effort level without reasoningBudgetTokens → defaults budget_tokens on streaming like non-streaming', async () => {
            mockCreate.mockResolvedValue({});
            await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({ ...base, model: 'claude-haiku-4-5-20251001', effortLevel: '50' });

            const sent = mockCreate.mock.calls[0][0];
            expect(sent.thinking).toEqual({ type: 'enabled', budget_tokens: 31000 });
            expect(sent.max_tokens).toBe(32000);
            expect(sent.output_config).toBeUndefined();
        });

        it('omits temperature when thinking is enabled with non-1 temperature (non-streaming)', async () => {
            okStream();
            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({ ...base, model: 'claude-sonnet-5', effortLevel: 'medium', temperature: 0.2 });

            const sent = mockStream.mock.calls[0][0];
            expect(sent.thinking).toEqual({ type: 'adaptive' });
            expect(sent.temperature).toBeUndefined();
        });

        it('omits temperature when thinking is enabled with non-1 temperature (streaming)', async () => {
            mockCreate.mockResolvedValue({});
            await (instance as ReturnType<typeof Object.create>)['createStreamingRequest']({ ...base, model: 'claude-sonnet-5', effortLevel: '50', temperature: 0.2 });

            const sent = mockCreate.mock.calls[0][0];
            expect(sent.thinking).toEqual({ type: 'adaptive' });
            expect(sent.temperature).toBeUndefined();
        });

        it('preserves temperature when thinking is off on a pre-4.6 model (adaptive-thinking models reject it regardless; see the temperature suite)', async () => {
            okStream();
            await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({ ...base, model: 'claude-sonnet-4-5', temperature: 0.7 });

            const sent = mockStream.mock.calls[0][0];
            expect(sent.thinking).toBeUndefined();
            expect(sent.temperature).toBe(0.7);
        });
    });

    describe('thinkingTokens extraction (non-streaming and streaming)', () => {
        const base = { messages: [{ role: ChatMessageRole.user, content: 'think' }] };

        it('captures usage.output_tokens_details.thinking_tokens on non-streaming and leaves undefined when absent', async () => {
            mockStream.mockReturnValueOnce({
                on: vi.fn().mockReturnValue({
                    finalMessage: vi.fn().mockResolvedValue({
                        id: 'msg_think',
                        type: 'message',
                        role: 'assistant',
                        model: 'claude-sonnet-4-5',
                        content: [{ type: 'text', text: 'answer' }],
                        stop_reason: 'end_turn',
                        stop_sequence: null,
                        usage: {
                            input_tokens: 100,
                            output_tokens: 300,
                            output_tokens_details: { thinking_tokens: 210 },
                        },
                    }),
                }),
            });
            const withThinking = await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({ ...base, model: 'claude-sonnet-4-5' });
            expect(withThinking.data.usage.completionTokens).toBe(300);
            expect(withThinking.data.usage.thinkingTokens).toBe(210);
            expect(withThinking.modelSpecificResponseDetails?.usage?.thinking_tokens).toBe(210);

            mockStream.mockReturnValueOnce({
                on: vi.fn().mockReturnValue({
                    finalMessage: vi.fn().mockResolvedValue({
                        id: 'msg_no_think',
                        type: 'message',
                        role: 'assistant',
                        model: 'claude-sonnet-4-5',
                        content: [{ type: 'text', text: 'answer' }],
                        stop_reason: 'end_turn',
                        stop_sequence: null,
                        usage: { input_tokens: 100, output_tokens: 40 },
                    }),
                }),
            });
            const withoutThinking = await (instance as ReturnType<typeof Object.create>)['nonStreamingChatCompletion']({ ...base, model: 'claude-sonnet-4-5' });
            expect(withoutThinking.data.usage.completionTokens).toBe(40);
            expect(withoutThinking.data.usage.thinkingTokens).toBeUndefined();
            expect(withoutThinking.modelSpecificResponseDetails?.usage?.thinking_tokens).toBeUndefined();
        });

        it('tracks usage.output_tokens_details.thinking_tokens in streaming state and resets between requests', () => {
            const internals = instance as unknown as {
                resetStreamingState(): void;
                processStreamingChunk(chunk: unknown): unknown;
                finalizeStreamingResponse(content: string, lastChunk: unknown, usage: unknown): {
                    data: { usage: { completionTokens: number; thinkingTokens?: number } };
                    modelSpecificResponseDetails?: { usage?: { thinking_tokens?: number } };
                };
            };

            internals.resetStreamingState();
            internals.processStreamingChunk({
                type: 'message_start',
                message: {
                    usage: {
                        input_tokens: 50,
                        output_tokens: 0,
                        output_tokens_details: { thinking_tokens: 12 },
                    },
                },
            });
            internals.processStreamingChunk({
                type: 'message_delta',
                usage: {
                    output_tokens: 140,
                    output_tokens_details: { thinking_tokens: 95 },
                },
                delta: { stop_reason: 'end_turn' },
            });
            const first = internals.finalizeStreamingResponse('answer', null, null);
            expect(first.data.usage.completionTokens).toBe(140);
            expect(first.data.usage.thinkingTokens).toBe(95);
            expect(first.modelSpecificResponseDetails?.usage?.thinking_tokens).toBe(95);

            // Reset clears thinkingTokens so the next request without output_tokens_details reports undefined
            internals.resetStreamingState();
            internals.processStreamingChunk({
                type: 'message_start',
                message: { usage: { input_tokens: 25, output_tokens: 0 } },
            });
            internals.processStreamingChunk({
                type: 'message_delta',
                usage: { output_tokens: 30 },
                delta: { stop_reason: 'end_turn' },
            });
            const second = internals.finalizeStreamingResponse('plain', null, null);
            expect(second.data.usage.thinkingTokens).toBeUndefined();
        });
    });
});

describe('AnthropicLLM — keys not scoped to a workspace', () => {
    // Anthropic rejects a key that is not scoped to a workspace unless every request names one:
    // "This API key is not scoped to a workspace, so this request must include the
    // anthropic-workspace-id header". The driver sends it when a workspace is configured.
    const HEADER = 'anthropic-workspace-id';

    beforeEach(() => {
        MockAnthropic.mockClear();
        vi.stubEnv('ANTHROPIC_WORKSPACE_ID', '');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('sends no workspace header when none is configured', () => {
        new AnthropicLLM('test-api-key');
        expect(MockAnthropic).toHaveBeenCalledWith({ apiKey: 'test-api-key' });
    });

    it('names the workspace from ANTHROPIC_WORKSPACE_ID on every request', () => {
        vi.stubEnv('ANTHROPIC_WORKSPACE_ID', ' wrkspc_01 ');
        new AnthropicLLM('test-api-key');
        expect(MockAnthropic).toHaveBeenCalledWith({
            apiKey: 'test-api-key',
            defaultHeaders: { [HEADER]: 'wrkspc_01' },
        });
    });

    it('takes a workspaceId setting over the environment, and rebuilds the client with it', () => {
        vi.stubEnv('ANTHROPIC_WORKSPACE_ID', 'wrkspc_env');
        const llm = new AnthropicLLM('test-api-key');
        const before = llm.AnthropicClient;

        llm.SetAdditionalSettings({ workspaceId: 'wrkspc_setting' });

        expect(MockAnthropic).toHaveBeenLastCalledWith({
            apiKey: 'test-api-key',
            defaultHeaders: { [HEADER]: 'wrkspc_setting' },
        });
        expect(llm.AnthropicClient).not.toBe(before);
    });

    it('goes back to the environment when the settings are cleared or name no workspace', () => {
        vi.stubEnv('ANTHROPIC_WORKSPACE_ID', 'wrkspc_env');
        const llm = new AnthropicLLM('test-api-key');

        llm.SetAdditionalSettings({ workspaceId: 'wrkspc_setting' });
        llm.SetAdditionalSettings({ workspaceId: '  ' });
        expect(MockAnthropic).toHaveBeenLastCalledWith(
            expect.objectContaining({ defaultHeaders: { [HEADER]: 'wrkspc_env' } }),
        );

        llm.SetAdditionalSettings({ workspaceId: 'wrkspc_setting' });
        llm.ClearAdditionalSettings();
        expect(MockAnthropic).toHaveBeenLastCalledWith(
            expect.objectContaining({ defaultHeaders: { [HEADER]: 'wrkspc_env' } }),
        );
    });

    it('keeps a custom transport when it adds the header', () => {
        const customFetch = vi.fn(async () => new Response());
        mockCustomFetch.mockReturnValue(customFetch);
        try {
            const llm = new AnthropicLLM('test-api-key');
            llm.SetAdditionalSettings({ workspaceId: 'wrkspc_01' });
            expect(MockAnthropic).toHaveBeenLastCalledWith({
                apiKey: 'test-api-key',
                fetch: expect.any(Function),
                defaultHeaders: { [HEADER]: 'wrkspc_01' },
            });
        } finally {
            mockCustomFetch.mockReturnValue(undefined);
        }
    });
});
