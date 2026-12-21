import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseLLM, type NormalizedModelUsageParams } from '../generic/baseLLM';
import { ChatMessage, ChatParams, ChatResult, ChatResultData, ChatToolCall } from '../generic/chat.types';
import { ClassifyParams, ClassifyResult } from '../generic/classify.types';
import { SummarizeParams, SummarizeResult } from '../generic/summarize.types';
import { ThinkingStreamExtractor } from '../generic/thinkingStreamExtractor';

// Concrete test implementation of BaseLLM
class TestLLM extends BaseLLM {
    public mockChatResult: ChatResult;

    constructor(apiKey: string = 'test-key') {
        super(apiKey);
        const start = new Date();
        const end = new Date();
        this.mockChatResult = new ChatResult(true, start, end);
        this.mockChatResult.data = {
            choices: [{ message: { role: 'assistant', content: 'test response' }, finish_reason: 'stop', index: 0 }],
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } as never
        };
    }

    protected async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        return this.mockChatResult;
    }

    protected async createStreamingRequest(params: ChatParams): Promise<AsyncIterable<string>> {
        return {
            async *[Symbol.asyncIterator]() {
                yield 'chunk1';
                yield 'chunk2';
            }
        };
    }

    protected processStreamingChunk(chunk: string): { content: string; finishReason?: string; usage?: null } {
        return { content: chunk, finishReason: undefined, usage: null };
    }

    protected finalizeStreamingResponse(
        accumulatedContent: string | null | undefined,
        lastChunk: string | null | undefined,
        usage: Record<string, number> | null | undefined
    ): ChatResult {
        const result = new ChatResult(true, new Date(), new Date());
        result.data = {
            choices: [{ message: { role: 'assistant', content: accumulatedContent || '' }, finish_reason: 'stop', index: 0 }],
            usage: usage as never
        };
        return result;
    }

    public async ClassifyText(params: ClassifyParams): Promise<ClassifyResult> {
        throw new Error('Not implemented');
    }

    public async SummarizeText(params: SummarizeParams): Promise<SummarizeResult> {
        throw new Error('Not implemented');
    }
}

/** A driver that DOES implement the tool mapping, for exercising the tool-aware base-class paths. */
class ToolCapableTestLLM extends TestLLM {
    public override get SupportsStreaming(): boolean {
        return true;
    }
    public override get SupportsTools(): boolean {
        return true;
    }
}

describe('BaseLLM', () => {
    let llm: TestLLM;

    beforeEach(() => {
        llm = new TestLLM();
    });

    describe('AdditionalSettings', () => {
        it('should start with empty additional settings', () => {
            expect(llm.AdditionalSettings).toEqual({});
        });

        it('should merge additional settings', () => {
            llm.SetAdditionalSettings({ key1: 'value1' });
            llm.SetAdditionalSettings({ key2: 'value2' });

            expect(llm.AdditionalSettings).toEqual({ key1: 'value1', key2: 'value2' });
        });

        it('should override existing settings with same key', () => {
            llm.SetAdditionalSettings({ key1: 'value1' });
            llm.SetAdditionalSettings({ key1: 'new-value' });

            expect(llm.AdditionalSettings.key1).toBe('new-value');
        });

        it('should clear all settings', () => {
            llm.SetAdditionalSettings({ key1: 'value1', key2: 'value2' });
            llm.ClearAdditionalSettings();

            expect(llm.AdditionalSettings).toEqual({});
        });
    });

    describe('SupportsStreaming', () => {
        it('should default to false', () => {
            expect(llm.SupportsStreaming).toBe(false);
        });
    });

    describe('ChatCompletion', () => {
        it('should complete a non-streaming chat request', async () => {
            const params = new ChatParams();
            params.model = 'test-model';
            params.messages = [{ role: 'user', content: 'Hello' }];

            const result = await llm.ChatCompletion(params);

            expect(result.success).toBe(true);
            expect(result.data.choices[0].message.content).toBe('test response');
        });

        it('should default enableCaching to true', async () => {
            const params = new ChatParams();
            params.model = 'test-model';
            params.messages = [{ role: 'user', content: 'Hello' }];

            await llm.ChatCompletion(params);

            expect(params.enableCaching).toBe(true);
        });

        it('should respect explicit enableCaching=false', async () => {
            const params = new ChatParams();
            params.model = 'test-model';
            params.messages = [{ role: 'user', content: 'Hello' }];
            params.enableCaching = false;

            await llm.ChatCompletion(params);

            expect(params.enableCaching).toBe(false);
        });
    });

    describe('ChatCompletions (parallel)', () => {
        it('should return empty array for empty input', async () => {
            const results = await llm.ChatCompletions([]);

            expect(results).toEqual([]);
        });

        it('should return empty array for null input', async () => {
            const results = await llm.ChatCompletions(null as unknown as ChatParams[]);

            expect(results).toEqual([]);
        });

        it('should process multiple requests in parallel', async () => {
            const params1 = new ChatParams();
            params1.model = 'test-model';
            params1.messages = [{ role: 'user', content: 'Hello 1' }];

            const params2 = new ChatParams();
            params2.model = 'test-model';
            params2.messages = [{ role: 'user', content: 'Hello 2' }];

            const results = await llm.ChatCompletions([params1, params2]);

            expect(results).toHaveLength(2);
            expect(results[0].success).toBe(true);
            expect(results[1].success).toBe(true);
        });

        it('should call OnCompletion callback for each result', async () => {
            const onCompletion = vi.fn();
            const params = new ChatParams();
            params.model = 'test-model';
            params.messages = [{ role: 'user', content: 'Hello' }];

            await llm.ChatCompletions([params], { OnCompletion: onCompletion });

            expect(onCompletion).toHaveBeenCalledTimes(1);
            expect(onCompletion).toHaveBeenCalledWith(expect.objectContaining({ success: true }), 0);
        });

        it('should call OnAllCompleted callback', async () => {
            const onAllCompleted = vi.fn();
            const params = new ChatParams();
            params.model = 'test-model';
            params.messages = [{ role: 'user', content: 'Hello' }];

            await llm.ChatCompletions([params], { OnAllCompleted: onAllCompleted });

            expect(onAllCompleted).toHaveBeenCalledTimes(1);
            expect(onAllCompleted).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ success: true })]));
        });
    });

    describe('Thinking model support', () => {
        it('should default supportsThinkingModels to false', () => {
            // Access through casting since it's protected
            expect((llm as Record<string, unknown>)['supportsThinkingModels']()).toBe(false);
        });

        it('should return default thinking tag format', () => {
            const tags = (llm as Record<string, unknown>)['getThinkingTagFormat']() as { open: string; close: string };

            expect(tags.open).toBe('<think>');
            expect(tags.close).toBe('</think>');
        });

        it('should extract thinking content from non-streaming content', () => {
            const result = (llm as Record<string, unknown>)['extractThinkingFromContent'](
                '<think>My reasoning here</think>Actual response'
            ) as { content: string; thinking?: string };

            expect(result.thinking).toBe('My reasoning here');
            expect(result.content).toBe('Actual response');
        });

        it('should handle content without thinking tags', () => {
            const result = (llm as Record<string, unknown>)['extractThinkingFromContent'](
                'Just a normal response'
            ) as { content: string; thinking?: string };

            expect(result.thinking).toBeUndefined();
            expect(result.content).toBe('Just a normal response');
        });

        it('should handle null/empty content in extractThinkingFromContent', () => {
            const result = (llm as Record<string, unknown>)['extractThinkingFromContent'](
                ''
            ) as { content: string; thinking?: string };

            expect(result.content).toBe('');
            expect(result.thinking).toBeUndefined();
        });

        it('should add thinking to a message', () => {
            const message = { role: 'assistant' as const, content: 'response' };
            const result = (llm as Record<string, unknown>)['addThinkingToMessage'](
                message,
                'My thinking'
            ) as { role: string; content: string; thinking?: string };

            expect(result.thinking).toBe('My thinking');
        });
    });

    describe('Streaming thinking-tag boundary handling (bug A5)', () => {
        // Helper: feed a sequence of chunks through processStreamChunkWithThinking and
        // return the concatenated user-visible emission + the captured thinking.
        function stream(instance: TestLLM, chunks: string[]): { emitted: string; thinking: string } {
            const obj = instance as unknown as Record<string, (arg?: unknown) => unknown>;
            obj['initializeThinkingStreamState']();
            let emitted = '';
            for (const c of chunks) {
                emitted += obj['processStreamChunkWithThinking'](c) as string;
            }
            // Mirror the orchestrator's end-of-stream flush: any content held back waiting for more
            // chunks (a trailing partial-tag fragment that turned out to be real content) is emitted.
            emitted += obj['flushThinkingStreamRemainder']() as string;
            const state = (instance as unknown as { thinkingStreamState: { accumulatedThinking: string } }).thinkingStreamState;
            return { emitted, thinking: state.accumulatedThinking };
        }

        it('does not leak a partial open tag split across chunk boundaries', () => {
            // "<think>" arrives split as "Hello <thi" | "nk>reasoning</think> World"
            const { emitted, thinking } = stream(llm, ['Hello <thi', 'nk>reasoning</think> World']);
            expect(emitted).not.toContain('<thi');
            expect(emitted).not.toContain('<think');
            expect(emitted).toBe('Hello  World');
            expect(thinking).toBe('reasoning');
        });

        it('does not leak a partial close tag split across chunk boundaries', () => {
            // "</think>" arrives split as "...text</thi" | "nk>answer"
            const { emitted, thinking } = stream(llm, ['<think>reasoning</thi', 'nk>answer']);
            expect(emitted).toBe('answer');
            expect(thinking).toBe('reasoning');
        });

        it('emits normal content that merely contains a lone "<" without holding it forever', () => {
            const { emitted } = stream(llm, ['a < b and c ', '> d']);
            expect(emitted).toBe('a < b and c > d');
        });

        it('passes through content unchanged when there is no thinking block', () => {
            const { emitted, thinking } = stream(llm, ['plain ', 'streamed ', 'text']);
            expect(emitted).toBe('plain streamed text');
            expect(thinking).toBe('');
        });

        it('flushes a trailing partial open-tag fragment as real content at end of stream (bug A5 tail)', () => {
            // The stream ENDS on "answer <". Mid-stream the "<" is held back (it could begin "<think>"),
            // but with no further chunk it is real content and must be emitted — not silently dropped.
            const { emitted, thinking } = stream(llm, ['answer <']);
            expect(emitted).toBe('answer <');
            expect(thinking).toBe('');
        });

        it('flushes a longer trailing tag-prefix fragment split across chunks at end of stream', () => {
            // "<thi" spans the chunk boundary and never completes into "<think>" — it is the real tail.
            const { emitted } = stream(llm, ['done ', '<thi']);
            expect(emitted).toBe('done <thi');
        });

        it('does not surface an unterminated thinking block as visible content', () => {
            // An open "<think>" with no closing tag before the stream ends: the buffered text is
            // reasoning, so it stays as thinking and is NOT flushed to the user-visible output.
            const { emitted, thinking } = stream(llm, ['<think>still thinking']);
            expect(emitted).toBe('');
            expect(thinking).toBe('still thinking');
        });
    });

    describe('Streaming state reset (memory-leak fix R2-C5)', () => {
        // Subclass that tracks resetStreamingState calls + accumulates buffer
        // so we can assert the base orchestrator resets it on success AND error.
        class StateTrackingLLM extends TestLLM {
            public resetCallCount = 0;
            public bufferAtFinalize: string | null = null;
            public buffer = '';
            public throwOnStream = false;

            public override get SupportsStreaming(): boolean {
                return true;
            }

            constructor() {
                super('test-key');
            }

            protected resetStreamingState(): void {
                this.resetCallCount++;
                this.buffer = '';
            }

            protected processStreamingChunk(chunk: string): { content: string } {
                this.buffer += chunk;
                return { content: chunk };
            }

            protected async createStreamingRequest(): Promise<AsyncIterable<string>> {
                if (this.throwOnStream) {
                    throw new Error('boom');
                }
                const self = this;
                return {
                    async *[Symbol.asyncIterator]() {
                        yield 'a';
                        yield 'b';
                    }
                };
            }

            protected finalizeStreamingResponse(
                accumulatedContent: string | null | undefined,
                _lastChunk: string | null | undefined,
                _usage: Record<string, number> | null | undefined
            ): ChatResult {
                // Capture the accumulated buffer BEFORE the finally clears it.
                this.bufferAtFinalize = this.buffer;
                const r = new ChatResult(true, new Date(), new Date());
                r.data = {
                    choices: [{ message: { role: 'assistant', content: accumulatedContent || '' }, finish_reason: 'stop', index: 0 }],
                    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } as never
                };
                return r;
            }
        }

        it('resets state at start AND in finally on success', async () => {
            const trackingLlm = new StateTrackingLLM();
            const params = new ChatParams();
            params.model = 'test-model';
            params.messages = [{ role: 'user', content: 'hi' }];
            params.streaming = true;
            params.streamingCallbacks = { OnContent: () => {} };

            await trackingLlm.ChatCompletion(params);

            // Two resets: one at the start, one in finally.
            expect(trackingLlm.resetCallCount).toBe(2);
            // finalizeStreamingResponse saw the accumulated buffer before the reset.
            expect(trackingLlm.bufferAtFinalize).toBe('ab');
            // After the request, the buffer is cleared.
            expect(trackingLlm.buffer).toBe('');
        });

        it('resets state in finally even when the stream throws', async () => {
            const trackingLlm = new StateTrackingLLM();
            trackingLlm.throwOnStream = true;
            const params = new ChatParams();
            params.model = 'test-model';
            params.messages = [{ role: 'user', content: 'hi' }];
            params.streaming = true;
            params.streamingCallbacks = { OnContent: () => {}, OnError: () => {} };

            // handleStreamingChatCompletion rejects with a ChatResult on stream errors.
            const result = await trackingLlm.ChatCompletion(params).catch((r: ChatResult) => r);

            expect(result.success).toBe(false);
            // Reset called both at start (before throw) and in finally.
            expect(trackingLlm.resetCallCount).toBe(2);
            expect(trackingLlm.buffer).toBe('');
        });

        it('does NOT bleed state across consecutive requests on the same instance', async () => {
            const trackingLlm = new StateTrackingLLM();
            const params = new ChatParams();
            params.model = 'test-model';
            params.messages = [{ role: 'user', content: 'hi' }];
            params.streaming = true;
            params.streamingCallbacks = { OnContent: () => {} };

            await trackingLlm.ChatCompletion(params);
            const bufferAfterFirst = trackingLlm.buffer;
            await trackingLlm.ChatCompletion(params);

            // Buffer was cleared between requests by the finally block.
            expect(bufferAfterFirst).toBe('');
            expect(trackingLlm.buffer).toBe('');
            // 4 total resets across 2 requests (start + finally each).
            expect(trackingLlm.resetCallCount).toBe(4);
        });

        it('default base-class resetStreamingState is a no-op', () => {
            // Calling reset on a vanilla TestLLM doesn't throw and has no observable effect.
            expect(() => (llm as unknown as { resetStreamingState(): void }).resetStreamingState()).not.toThrow();
        });
    });

    describe('OO BaseLLM helpers (BuildNormalizedModelUsage, BuildErrorChatResult, OpenAI tool helpers, ThinkingStreamExtractor)', () => {
        it('BuildNormalizedModelUsage subtracts cacheReadTokens by default and preserves raw promptTokens when promptTokensAlreadyExcludesCache=true', () => {
            const buildUsage = (p: NormalizedModelUsageParams) =>
                (llm as unknown as { BuildNormalizedModelUsage(p: NormalizedModelUsageParams): ReturnType<BaseLLM['BuildNormalizedModelUsage']> }).BuildNormalizedModelUsage(p);

            // Inclusive provider (OpenAI / Groq / Cerebras)
            const inclusive = buildUsage({
                rawPromptTokens: 1000,
                completionTokens: 200,
                cacheReadTokens: 750,
                cost: 0.012,
                costCurrency: 'USD',
            });
            expect(inclusive.promptTokens).toBe(250);
            expect(inclusive.completionTokens).toBe(200);
            expect(inclusive.cacheReadTokens).toBe(750);
            expect(inclusive.cacheWriteTokens).toBe(0);
            expect(inclusive.totalInputTokens).toBe(1000);
            expect(inclusive.cost).toBe(0.012);
            expect(inclusive.costCurrency).toBe('USD');

            // Clamped at 0 when cacheReadTokens exceeds rawPromptTokens
            const clamped = buildUsage({ rawPromptTokens: 100, completionTokens: 10, cacheReadTokens: 250 });
            expect(clamped.promptTokens).toBe(0);

            // Exclusive provider (Anthropic)
            const exclusive = buildUsage({
                rawPromptTokens: 300,
                completionTokens: 150,
                cacheReadTokens: 1200,
                cacheWriteTokens: 400,
                promptTokensAlreadyExcludesCache: true,
            });
            expect(exclusive.promptTokens).toBe(300);
            expect(exclusive.cacheReadTokens).toBe(1200);
            expect(exclusive.cacheWriteTokens).toBe(400);
            expect(exclusive.thinkingTokens).toBeUndefined();
            expect(exclusive.totalTokens).toBe(450);

            // Thinking tokens are a subset of completionTokens and must NOT alter totalTokens or default to 0
            const withThinking = buildUsage({
                rawPromptTokens: 1000,
                completionTokens: 500,
                cacheReadTokens: 200,
                thinkingTokens: 320,
            });
            expect(withThinking.thinkingTokens).toBe(320);
            expect(withThinking.completionTokens).toBe(500);
            expect(withThinking.totalTokens).toBe(1300);

            const withZeroThinking = buildUsage({
                rawPromptTokens: 100,
                completionTokens: 50,
                thinkingTokens: 0,
            });
            expect(withZeroThinking.thinkingTokens).toBe(0);
            expect(withZeroThinking.totalTokens).toBe(150);

            const withNegativeThinking = buildUsage({
                rawPromptTokens: 100,
                completionTokens: 50,
                thinkingTokens: -5,
            });
            expect(withNegativeThinking.thinkingTokens).toBe(0);
            expect(exclusive.totalInputTokens).toBe(1900);
        });

        it('BuildErrorChatResult builds a standardized error ChatResult with ErrorAnalyzer classification', () => {
            const start = new Date('2026-01-01T00:00:00Z');
            const err = new Error('Upstream 503 unavailable');
            const result = (llm as unknown as { BuildErrorChatResult(s: Date, e: unknown, st?: string): ChatResult })
                .BuildErrorChatResult(start, err, 'Error');

            expect(result.success).toBe(false);
            expect(result.statusText).toBe('Error');
            expect(result.errorMessage).toBe('Upstream 503 unavailable');
            expect(result.data.choices).toEqual([]);
            expect(result.data.usage.promptTokens).toBe(0);
            expect(result.errorInfo).toBeDefined();
        });

        it('FormatOpenAICompatibleTools / ToolChoice / ToolCalls / ToolResults / ParseOpenAICompatibleToolCalls wrap wire mapping cleanly', () => {
            const helpers = llm as unknown as {
                FormatOpenAICompatibleTools(p: ChatParams): unknown;
                FormatOpenAICompatibleToolChoice(p: ChatParams): unknown;
                FormatOpenAICompatibleToolCalls(c: ChatToolCall[]): unknown;
                FormatOpenAICompatibleToolResults(m: ChatMessage): unknown;
                ParseOpenAICompatibleToolCalls(raw: unknown): { Calls?: ChatToolCall[]; Malformed?: string };
                CreateThinkingStreamExtractor(): ThinkingStreamExtractor;
            };

            const params = new ChatParams();
            expect(helpers.FormatOpenAICompatibleTools(params)).toBeUndefined();
            expect(helpers.FormatOpenAICompatibleToolChoice(params)).toBeUndefined();

            params.tools = [{ name: 'search', description: 'Search docs', inputSchema: { type: 'object' } }];
            params.toolChoice = { type: 'tool', name: 'search' };
            expect(helpers.FormatOpenAICompatibleTools(params)).toEqual([
                { type: 'function', function: { name: 'search', description: 'Search docs', parameters: { type: 'object' } } },
            ]);
            expect(helpers.FormatOpenAICompatibleToolChoice(params)).toEqual({
                type: 'function',
                function: { name: 'search' },
            });

            const parsed = helpers.ParseOpenAICompatibleToolCalls([
                { id: 'c1', type: 'function', function: { name: 'search', arguments: '{"q":"mj"}' } },
            ]);
            expect(parsed.Calls).toEqual([{ id: 'c1', name: 'search', arguments: { q: 'mj' } }]);

            const extractor = helpers.CreateThinkingStreamExtractor();
            expect(extractor).toBeInstanceOf(ThinkingStreamExtractor);
        });
    });
});

describe('BaseLLM — native tool calling', () => {
    describe('SupportsTools', () => {
        it('defaults to false so a driver without the mapping never receives tools', () => {
            expect(new TestLLM().SupportsTools).toBe(false);
        });

        it('is true on a driver that implements the mapping', () => {
            expect(new ToolCapableTestLLM().SupportsTools).toBe(true);
        });
    });

    describe('streaming + tools (non-streaming only)', () => {
        const toolParams = (): ChatParams => {
            const params = new ChatParams();
            params.messages = [{ role: 'user', content: 'hi' }];
            params.tools = [{ name: 'get_weather', inputSchema: { type: 'object' } }];
            params.streaming = true;
            params.streamingCallbacks = { OnContent: vi.fn(), OnComplete: vi.fn(), OnError: vi.fn() };
            return params;
        };

        it('takes the non-streaming path and flags the downgrade when tools are declared', async () => {
            const llm = new ToolCapableTestLLM();
            const result = await llm.ChatCompletion(toolParams());

            expect(result.data.choices[0].message.content).toBe('test response');
            expect(result.modelSpecificResponseDetails?.streamingSuppressedForTools).toBe(true);
        });

        it('does not invoke the streaming callbacks when it downgrades', async () => {
            const llm = new ToolCapableTestLLM();
            const params = toolParams();
            await llm.ChatCompletion(params);

            expect(params.streamingCallbacks!.OnContent).not.toHaveBeenCalled();
            expect(params.streamingCallbacks!.OnComplete).not.toHaveBeenCalled();
        });

        it('still streams when no tools are declared', async () => {
            const llm = new ToolCapableTestLLM();
            const params = toolParams();
            params.tools = undefined;

            const result = await llm.ChatCompletion(params);

            expect(result.data.choices[0].message.content).toBe('chunk1chunk2');
            expect(result.modelSpecificResponseDetails?.streamingSuppressedForTools).toBeUndefined();
        });

        it('still streams when the driver cannot map tools — its tools are ignored, not a reason to downgrade', async () => {
            class StreamingOnlyLLM extends TestLLM {
                public override get SupportsStreaming(): boolean {
                    return true;
                }
            }
            const params = toolParams();

            const result = await new StreamingOnlyLLM().ChatCompletion(params);

            expect(result.data.choices[0].message.content).toBe('chunk1chunk2');
        });

        it('leaves a non-streaming tool request unflagged — nothing was downgraded', async () => {
            const params = toolParams();
            params.streaming = false;

            const result = await new ToolCapableTestLLM().ChatCompletion(params);

            expect(result.modelSpecificResponseDetails?.streamingSuppressedForTools).toBeUndefined();
        });
    });
});

describe('BaseLLM — trailing volatile-state seam', () => {
    /** Exposes the protected extension points so the contract can be asserted without a provider. */
    class SeamLLM extends TestLLM {
        public IsVolatile(message: ChatMessage | undefined): boolean { return this.isVolatileStateMessage(message); }
        public Index(messages: ChatMessage[]): number { return this.trailingVolatileStateIndex(messages); }
        public Split(messages: ChatMessage[]): { head: ChatMessage[]; tail: ChatMessage[] } | null { return this.splitTrailingVolatileState(messages); }
    }
    const volatile: ChatMessage = { role: 'user', content: '<mj-runtime-state>...</mj-runtime-state>', metadata: { volatileState: true } };
    const plain = (content: string, role: 'user' | 'assistant' = 'user'): ChatMessage => ({ role, content });

    it('recognises a message only by the volatileState metadata flag (text is not inspected here)', () => {
        const llm = new SeamLLM();
        expect(llm.IsVolatile(volatile)).toBe(true);
        expect(llm.IsVolatile(plain('<mj-runtime-state>looks volatile</mj-runtime-state>'))).toBe(false);
        expect(llm.IsVolatile({ role: 'user', content: 'x', metadata: { volatileState: false } })).toBe(false);
        expect(llm.IsVolatile(undefined)).toBe(false);
    });

    it('finds the fragment last, or second-last under an assistant prefill, and never at index 0', () => {
        const llm = new SeamLLM();
        expect(llm.Index([plain('history'), volatile])).toBe(1);
        expect(llm.Index([plain('history'), plain('more'), volatile, plain('{', 'assistant')])).toBe(2);
        // Nothing precedes it: no stable history to cache ahead of the fragment.
        expect(llm.Index([volatile])).toBe(-1);
        expect(llm.Index([volatile, plain('{', 'assistant')])).toBe(-1);
        // A user message after the fragment is not a prefill; the fragment is then not trailing.
        expect(llm.Index([plain('history'), volatile, plain('later')])).toBe(-1);
        expect(llm.Index([plain('history'), plain('no fragment')])).toBe(-1);
    });

    it('splits into the cacheable head and the volatile tail without copying messages', () => {
        const llm = new SeamLLM();
        const h1 = plain('h1'); const h2 = plain('h2', 'assistant'); const prefill = plain('{', 'assistant');
        const split = llm.Split([h1, h2, volatile, prefill]);
        expect(split).not.toBeNull();
        expect(split!.head).toEqual([h1, h2]);
        expect(split!.tail).toEqual([volatile, prefill]);
        expect(split!.head[0]).toBe(h1);
        expect(llm.Split([h1, h2])).toBeNull();
        expect(llm.Split([volatile])).toBeNull();
    });
});

describe('BaseLLM — driver capability flags and keyless construction', () => {
    class KeylessOptInLLM extends TestLLM {
        public static override readonly RequiresAPIKey: boolean = false;
        public static override readonly RequiresExplicitVendorOptIn: boolean = true;
    }

    class KeylessChildLLM extends KeylessOptInLLM {}

    it('defaults RequiresAPIKey to true and RequiresExplicitVendorOptIn to false', () => {
        expect(BaseLLM.RequiresAPIKey).toBe(true);
        expect(BaseLLM.RequiresExplicitVendorOptIn).toBe(false);
        const standard = new TestLLM('sk-test');
        expect(standard.RequiresAPIKey).toBe(true);
        expect(standard.RequiresExplicitVendorOptIn).toBe(false);
    });

    it('exposes subclass overrides via both static properties and instance getters', () => {
        expect(KeylessOptInLLM.RequiresAPIKey).toBe(false);
        expect(KeylessOptInLLM.RequiresExplicitVendorOptIn).toBe(true);
        const keyless = new KeylessOptInLLM('');
        expect(keyless.RequiresAPIKey).toBe(false);
        expect(keyless.RequiresExplicitVendorOptIn).toBe(true);

        const child = new KeylessChildLLM('');
        expect(child.RequiresAPIKey).toBe(false);
        expect(child.RequiresExplicitVendorOptIn).toBe(true);
    });

    it('suppresses empty API key console.warn for keyless subclasses while preserving it for standard drivers', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            new KeylessOptInLLM('');
            new KeylessChildLLM('   ');
            expect(warnSpy).not.toHaveBeenCalled();

            new TestLLM('');
            expect(warnSpy).toHaveBeenCalledTimes(1);
            expect(warnSpy).toHaveBeenCalledWith(
                'BaseModel: API key is empty, this might cause issues with model execution'
            );
        } finally {
            warnSpy.mockRestore();
        }
    });
});
