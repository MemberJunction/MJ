import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as actualChatTypes from '../../../../Core/src/generic/chat.types';

/* ------------------------------------------------------------------ */
/*  Hoisted mocks                                                     */
/* ------------------------------------------------------------------ */
const mockSend = vi.hoisted(() => vi.fn());

vi.mock('@aws-sdk/client-bedrock-runtime', () => {
  return {
    BedrockRuntimeClient: class MockBedrockRuntimeClient {
      send = mockSend;
      constructor(_opts: Record<string, unknown>) {}
    },
    InvokeModelCommand: class MockInvokeModelCommand {
      modelId: string;
      body: string;
      contentType: string;
      accept: string;
      constructor(params: Record<string, string>) {
        this.modelId = params.modelId;
        this.body = params.body;
        this.contentType = params.contentType;
        this.accept = params.accept;
      }
    },
    InvokeModelWithResponseStreamCommand: class MockInvokeModelWithResponseStreamCommand {
      constructor(params: Record<string, string>) { Object.assign(this, params); }
    },
  };
});

vi.mock('@memberjunction/global', () => ({
  RegisterClass: () => (_target: unknown) => {},
}));

vi.mock('@memberjunction/ai', () => {
  class MockBaseLLM {
    protected _additionalSettings: Record<string, unknown> = {};
    constructor(_apiKey: string) {}
    get SupportsStreaming() { return true; }
    // Cancellation itself is covered against the real BaseLLM in BedrockLLM.cancellation.test.ts.
    protected IsCancellationError(_error: unknown, signal?: AbortSignal | null): boolean { return signal?.aborted === true; }
    protected resetStreamingState(): void {}
  }
  class MockChatResult {
    success: boolean;
    statusText: string = '';
    data: unknown;
    errorMessage: string | null = null;
    exception: unknown = null;
    errorInfo: unknown = null;
    startTime: Date;
    endTime: Date;
    timeElapsed: number;
    constructor(success: boolean, start: Date, end: Date) {
      this.success = success;
      this.startTime = start;
      this.endTime = end;
      this.timeElapsed = end.getTime() - start.getTime();
    }
  }
  class MockModelUsage {
    promptTokens: number;
    completionTokens: number;
    constructor(prompt: number, completion: number) {
      this.promptTokens = prompt;
      this.completionTokens = completion;
    }
  }
  return {
    BaseLLM: MockBaseLLM,
    ChatResult: MockChatResult,
    ChatResultChoice: class {},
    ChatMessageRole: { user: 'user', assistant: 'assistant', system: 'system' },
    ModelUsage: MockModelUsage,
    ChatParams: class {},
    ChatMessage: class {},
    ChatMessageContentBlock: class {},
    ClassifyParams: class {},
    ClassifyResult: class {},
    SummarizeParams: class {},
    SummarizeResult: class {},
    ErrorAnalyzer: { analyzeError: vi.fn().mockReturnValue({ category: 'unknown' }) },
    parseBase64DataUrl: vi.fn().mockImplementation((input: string) => {
      const match = input.match(/^data:([^;]+);base64,(.+)$/);
      if (match) return { mediaType: match[1], data: match[2] };
      return null;
    }),
    NormalizeFinishReason: actualChatTypes.NormalizeFinishReason,
  };
});

import { ChatParams, type ChatResult } from '@memberjunction/ai';
import { BedrockLLM } from '../models/bedrockLLM';

/* ------------------------------------------------------------------ */
/*  Tests                                                              */
/* ------------------------------------------------------------------ */
describe('BedrockLLM', () => {
  let llm: BedrockLLM;

  beforeEach(() => {
    vi.clearAllMocks();
    llm = new BedrockLLM('access-key:secret-key');
  });

  /* ---- Constructor ---- */
  describe('constructor', () => {
    it('should create an instance', () => {
      expect(llm).toBeInstanceOf(BedrockLLM);
    });

    it('should default region to us-east-1', () => {
      expect((llm as unknown as Record<string, unknown>)['_region']).toBe('us-east-1');
    });

    it('should accept custom region', () => {
      const custom = new BedrockLLM('key:secret', 'eu-west-1');
      expect((custom as unknown as Record<string, unknown>)['_region']).toBe('eu-west-1');
    });

    it('should expose Client getter', () => {
      expect(llm.Client).toBeDefined();
    });
  });

  /* ---- SupportsStreaming ---- */
  describe('SupportsStreaming', () => {
    it('should return true', () => {
      expect(llm.SupportsStreaming).toBe(true);
    });
  });

  /* ---- nonStreamingChatCompletion – Anthropic model ---- */
  describe('nonStreamingChatCompletion', () => {
    it('should handle Anthropic model format', async () => {
      const mockResponse = {
        body: new TextEncoder().encode(JSON.stringify({
          content: [{ text: 'Hello from Claude!' }],
          usage: { input_tokens: 10, output_tokens: 20 },
        })),
      };
      mockSend.mockResolvedValueOnce(mockResponse);

      const params = {
        model: 'anthropic.claude-v2',
        messages: [{ role: 'user', content: 'Hello' }],
        temperature: 0.7,
        maxOutputTokens: 1024,
      };

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      const result = await fn(params) as Record<string, unknown>;
      expect(result.success).toBe(true);
      const data = result.data as { choices: Array<{ message: { content: string } }>; usage: { promptTokens: number } };
      expect(data.choices[0].message.content).toBe('Hello from Claude!');
      expect(data.usage.promptTokens).toBe(10);
    });

    it('should handle AI21 model format', async () => {
      const mockResponse = {
        body: new TextEncoder().encode(JSON.stringify({
          completions: [{ data: { text: 'AI21 response' } }],
          prompt_tokens: 5,
          completion_tokens: 10,
        })),
      };
      mockSend.mockResolvedValueOnce(mockResponse);

      const params = {
        model: 'ai21.j2-ultra',
        messages: [{ role: 'user', content: 'Hello' }],
      };

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      const result = await fn(params) as Record<string, unknown>;
      expect(result.success).toBe(true);
    });

    it('should handle Amazon Titan model format', async () => {
      const mockResponse = {
        body: new TextEncoder().encode(JSON.stringify({
          results: [{ outputText: 'Titan response' }],
          inputTextTokenCount: 8,
          outputTextTokenCount: 12,
        })),
      };
      mockSend.mockResolvedValueOnce(mockResponse);

      const params = {
        model: 'amazon.titan-text-express-v1',
        messages: [{ role: 'user', content: 'Hello' }],
      };

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      const result = await fn(params) as Record<string, unknown>;
      expect(result.success).toBe(true);
    });

    it('should handle Meta Llama model format', async () => {
      const mockResponse = {
        body: new TextEncoder().encode(JSON.stringify({
          generation: 'Llama response',
        })),
      };
      mockSend.mockResolvedValueOnce(mockResponse);

      const params = {
        model: 'meta.llama2-70b',
        messages: [{ role: 'user', content: 'Hello' }],
      };

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      const result = await fn(params) as Record<string, unknown>;
      expect(result.success).toBe(true);
    });

    it('should throw for unsupported model provider', async () => {
      const params = {
        model: 'unsupported.model-v1',
        messages: [{ role: 'user', content: 'Hello' }],
      };

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      const result = await fn(params) as Record<string, unknown>;
      expect(result.success).toBe(false);
      expect(result.errorMessage).toContain('Unsupported model provider');
    });

    it('should return error result on API failure', async () => {
      mockSend.mockRejectedValueOnce(new Error('AWS error'));

      const params = {
        model: 'anthropic.claude-v2',
        messages: [{ role: 'user', content: 'Hello' }],
      };

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      const result = await fn(params) as Record<string, unknown>;
      expect(result.success).toBe(false);
    });
  });

  /* ---- convertMessagesToPrompt ---- */
  describe('convertMessagesToPrompt', () => {
    it('should convert messages to prompt string', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => string>)['convertMessagesToPrompt']
        .bind(llm);
      const result = fn([
        { role: 'system', content: 'Be helpful' },
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
      ]);
      expect(result).toContain('System: Be helpful');
      expect(result).toContain('User: Hi');
      expect(result).toContain('Assistant: Hello');
    });
  });

  /* ---- mapRole ---- */
  describe('mapRole', () => {
    it('should map system to system', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => string>)['mapRole'].bind(llm);
      expect(fn('system')).toBe('system');
    });

    it('should map assistant to assistant', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => string>)['mapRole'].bind(llm);
      expect(fn('assistant')).toBe('assistant');
    });

    it('should default to user', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => string>)['mapRole'].bind(llm);
      expect(fn('unknown')).toBe('user');
    });
  });

  /* ---- formatImageForBedrock ---- */
  describe('formatImageForBedrock', () => {
    it('should handle data URL format', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => unknown>)['formatImageForBedrock']
        .bind(llm);
      const result = fn({ type: 'image_url', content: 'data:image/png;base64,abc123' }) as Record<string, unknown>;
      expect(result).not.toBeNull();
      expect(result.type).toBe('image');
    });

    it('should handle raw base64 with mimeType', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => unknown>)['formatImageForBedrock']
        .bind(llm);
      const result = fn({ type: 'image_url', content: 'rawbase64data', mimeType: 'image/jpeg' }) as Record<string, unknown>;
      expect(result).not.toBeNull();
      const source = (result as Record<string, Record<string, string>>).source;
      expect(source.media_type).toBe('image/jpeg');
    });

    it('should return null for HTTP URLs', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => unknown>)['formatImageForBedrock']
        .bind(llm);
      const result = fn({ type: 'image_url', content: 'https://example.com/img.png' });
      expect(result).toBeNull();
    });
  });

  /* ---- Unsupported methods ---- */
  describe('unsupported methods', () => {
    it('SummarizeText should throw', async () => {
      await expect(llm.SummarizeText({} as never)).rejects.toThrow('Method not implemented.');
    });

    it('ClassifyText should throw', async () => {
      await expect(llm.ClassifyText({} as never)).rejects.toThrow('Method not implemented.');
    });
  });

  /* ---- stopSequences ---- */
  describe('stopSequences', () => {
    const mockAnthropicResponse = {
      body: new TextEncoder().encode(JSON.stringify({
        content: [{ text: 'response' }],
        usage: { input_tokens: 5, output_tokens: 10 },
      })),
    };
    const mockAI21Response = {
      body: new TextEncoder().encode(JSON.stringify({
        completions: [{ data: { text: 'response' } }],
        prompt_tokens: 5,
        completion_tokens: 10,
      })),
    };
    const mockTitanResponse = {
      body: new TextEncoder().encode(JSON.stringify({
        results: [{ outputText: 'response' }],
        inputTextTokenCount: 5,
        outputTextTokenCount: 10,
      })),
    };
    const mockLlamaResponse = {
      body: new TextEncoder().encode(JSON.stringify({
        generation: 'response',
      })),
    };

    const callNonStreaming = async (model: string, stopSequences: string[]) => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion'].bind(llm);
      await fn({
        model,
        messages: [{ role: 'user', content: 'Hello' }],
        stopSequences,
      });
      const sentBody = JSON.parse(mockSend.mock.calls[0][0].body as string);
      return sentBody;
    };

    it('should pass stop_sequences for Anthropic models', async () => {
      mockSend.mockResolvedValueOnce(mockAnthropicResponse);
      const body = await callNonStreaming('anthropic.claude-v2', ['STOP', 'END']);
      expect(body.stop_sequences).toEqual(['STOP', 'END']);
    });

    it('should pass stopSequences for AI21 models', async () => {
      mockSend.mockResolvedValueOnce(mockAI21Response);
      const body = await callNonStreaming('ai21.j2-ultra', ['STOP', 'END']);
      expect(body.stopSequences).toEqual(['STOP', 'END']);
    });

    it('should pass stopSequences inside textGenerationConfig for Amazon Titan models', async () => {
      mockSend.mockResolvedValueOnce(mockTitanResponse);
      const body = await callNonStreaming('amazon.titan-text-express-v1', ['STOP', 'END']);
      expect(body.textGenerationConfig.stopSequences).toEqual(['STOP', 'END']);
    });

    it('should NOT include stop sequences for Meta Llama models', async () => {
      mockSend.mockResolvedValueOnce(mockLlamaResponse);
      const body = await callNonStreaming('meta.llama2-70b', ['STOP', 'END']);
      expect(body.stop_sequences).toBeUndefined();
      expect(body.stopSequences).toBeUndefined();
    });

    it('should omit stop_sequences for Anthropic when array is empty', async () => {
      mockSend.mockResolvedValueOnce(mockAnthropicResponse);
      const body = await callNonStreaming('anthropic.claude-v2', []);
      expect(body.stop_sequences).toBeUndefined();
    });
  });

  /* ---- assistantPrefill ---- */
  describe('assistantPrefill', () => {
    const mockAnthropicResponse = {
      body: new TextEncoder().encode(JSON.stringify({
        content: [{ text: 'completed prefill' }],
        usage: { input_tokens: 5, output_tokens: 10 },
      })),
    };

    const callWithPrefill = async (model: string, assistantPrefill: string | undefined) => {
      const mockResponse = {
        body: new TextEncoder().encode(JSON.stringify(
          model.startsWith('anthropic.')
            ? { content: [{ text: 'response' }], usage: { input_tokens: 5, output_tokens: 10 } }
            : model.startsWith('ai21.')
              ? { completions: [{ data: { text: 'response' } }], prompt_tokens: 5, completion_tokens: 10 }
              : model.startsWith('amazon.titan-')
                ? { results: [{ outputText: 'response' }], inputTextTokenCount: 5, outputTextTokenCount: 10 }
                : { generation: 'response' }
        )),
      };
      mockSend.mockResolvedValueOnce(mockResponse);

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion'].bind(llm);
      await fn({
        model,
        messages: [{ role: 'user', content: 'Hello' }],
        assistantPrefill,
      });
      const sentBody = JSON.parse(mockSend.mock.calls[0][0].body as string);
      return sentBody;
    };

    it('should append assistant message with prefill text for Anthropic models', async () => {
      const body = await callWithPrefill('anthropic.claude-v2', '{"result":');
      const messages = body.messages;
      expect(messages[messages.length - 1]).toEqual({ role: 'assistant', content: '{"result":' });
    });

    it('should not append assistant message when assistantPrefill is undefined for Anthropic', async () => {
      const body = await callWithPrefill('anthropic.claude-v2', undefined);
      const messages = body.messages;
      // Only the user message should be present (no trailing assistant)
      expect(messages.length).toBe(1);
      expect(messages[0].role).toBe('user');
    });

    it('should not include prefill in AI21 request body', async () => {
      const body = await callWithPrefill('ai21.j2-ultra', '{"result":');
      // AI21 uses prompt string, not messages array — no assistant prefill
      expect(body.messages).toBeUndefined();
      expect(body.prompt).toBeDefined();
      expect(body.prompt).not.toContain('{"result":');
    });

    it('should not include prefill in Amazon Titan request body', async () => {
      const body = await callWithPrefill('amazon.titan-text-express-v1', '{"result":');
      expect(body.messages).toBeUndefined();
      expect(body.inputText).toBeDefined();
      expect(body.inputText).not.toContain('{"result":');
    });

    it('should not include prefill in Meta Llama request body', async () => {
      const body = await callWithPrefill('meta.llama2-70b', '{"result":');
      expect(body.messages).toBeUndefined();
      expect(body.prompt).toBeDefined();
      expect(body.prompt).not.toContain('{"result":');
    });
  });

  /* ---- processStreamingChunk ---- */
  describe('processStreamingChunk', () => {
    it('should extract content from delta.text format', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => unknown>)['processStreamingChunk']
        .bind(llm);
      const chunk = {
        chunk: {
          bytes: new TextEncoder().encode(JSON.stringify({
            delta: { text: 'streaming text' },
          })),
        },
      };
      const result = fn(chunk) as { content: string };
      expect(result.content).toBe('streaming text');
    });

    it('should handle empty chunk', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => unknown>)['processStreamingChunk']
        .bind(llm);
      const result = fn({}) as { content: string };
      expect(result.content).toBe('');
    });
  });

  /* ---- finalizeStreamingResponse ---- */
  describe('finalizeStreamingResponse', () => {
    it('should create a ChatResult from accumulated content', () => {
      const fn = (llm as unknown as Record<string, (...args: unknown[]) => unknown>)['finalizeStreamingResponse']
        .bind(llm);
      const result = fn('accumulated text', null, null) as Record<string, unknown>;
      expect(result.success).toBe(true);
      const data = result.data as { choices: Array<{ message: { content: string } }> };
      expect(data.choices[0].message.content).toBe('accumulated text');
    });
  });

  /* ---- cancellationToken ---- */
  describe('cancellationToken', () => {
    const baseParams = {
      model: 'anthropic.claude-v2',
      messages: [{ role: 'user', content: 'Hello' }],
      maxOutputTokens: 1024,
    };

    it('should forward the token to send() as abortSignal (non-streaming)', async () => {
      mockSend.mockResolvedValueOnce({
        body: new TextEncoder().encode(JSON.stringify({
          content: [{ text: 'Hi' }],
          usage: { input_tokens: 1, output_tokens: 1 },
        })),
      });
      const controller = new AbortController();

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      await fn({ ...baseParams, cancellationToken: controller.signal });

      // AWS SDK uses `abortSignal` (NOT `signal`) on the send() http options
      expect(mockSend.mock.calls[0][1]).toEqual({ abortSignal: controller.signal });
    });

    it('should forward the token to send() as abortSignal (streaming)', async () => {
      mockSend.mockResolvedValueOnce({ body: [] });
      const controller = new AbortController();

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['createStreamingRequest']
        .bind(llm);
      await fn({ ...baseParams, cancellationToken: controller.signal });

      expect(mockSend.mock.calls[0][1]).toEqual({ abortSignal: controller.signal });
    });
  });

  /* ---- Prompt Caching & Trailing Volatile State ---- */
  describe('prompt caching and trailing volatile state', () => {
    const mockAnthropicSuccess = () => {
      mockSend.mockResolvedValueOnce({
        body: new TextEncoder().encode(JSON.stringify({
          content: [{ text: 'Cached response' }],
          usage: {
            input_tokens: 15,
            output_tokens: 25,
            cache_read_input_tokens: 800,
            cache_creation_input_tokens: 50,
          },
        })),
      });
    };

    it('should extract system messages and append cachePoint to system and last history message by default', async () => {
      mockAnthropicSuccess();

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      const result = await fn({
        model: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
        messages: [
          { role: 'system', content: 'Stable system instructions' },
          { role: 'user', content: 'First question' },
        ],
      }) as Record<string, unknown>;

      const sentBody = JSON.parse(mockSend.mock.calls[0][0].body as string);
      expect(sentBody.system).toEqual([
        { type: 'text', text: 'Stable system instructions' },
        { cachePoint: { type: 'default' } },
      ]);
      expect(sentBody.messages).toEqual([
        {
          role: 'user',
          content: [
            { type: 'text', text: 'First question' },
            { cachePoint: { type: 'default' } },
          ],
        },
      ]);
      expect(result.cacheInfo).toEqual({ cacheHit: true, cachedTokenCount: 800 });
    });

    it('should support cross-region inference profile model IDs (e.g. us.anthropic.claude-*)', async () => {
      mockAnthropicSuccess();

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      const result = await fn({
        model: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
        messages: [
          { role: 'system', content: 'System prompt' },
          { role: 'user', content: 'Hello' },
        ],
      }) as Record<string, unknown>;

      expect(result.success).toBe(true);
      const sentBody = JSON.parse(mockSend.mock.calls[0][0].body as string);
      expect(sentBody.system).toEqual([
        { type: 'text', text: 'System prompt' },
        { cachePoint: { type: 'default' } },
      ]);
    });

    it('should omit cachePoint blocks when enableCaching is false', async () => {
      mockAnthropicSuccess();

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      await fn({
        model: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
        enableCaching: false,
        messages: [
          { role: 'system', content: 'Stable system instructions' },
          { role: 'user', content: 'First question' },
        ],
      });

      const sentBody = JSON.parse(mockSend.mock.calls[0][0].body as string);
      expect(sentBody.system).toEqual([
        { type: 'text', text: 'Stable system instructions' },
      ]);
      expect(sentBody.messages).toEqual([
        {
          role: 'user',
          content: [{ type: 'text', text: 'First question' }],
        },
      ]);
    });

    it('should place cachePoint on stable history head and leave trailing <mj-runtime-state> uncached (with assistant OK bridge turn when adjacent user roles occur)', async () => {
      mockAnthropicSuccess();

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      await fn({
        model: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
        messages: [
          { role: 'system', content: 'Stable LoopAgent system prompt' },
          { role: 'user', content: 'Analyze the sales data' },
          {
            role: 'user',
            content: '<mj-runtime-state>\n## Current Date/Time\n2026-04-16\n</mj-runtime-state>',
            metadata: { volatileState: true },
          },
        ],
      });

      const sentBody = JSON.parse(mockSend.mock.calls[0][0].body as string);
      // System has a cachePoint
      expect(sentBody.system).toEqual([
        { type: 'text', text: 'Stable LoopAgent system prompt' },
        { cachePoint: { type: 'default' } },
      ]);
      // Messages:
      // 0: stable user turn with cachePoint
      // 1: assistant 'OK' bridge turn to preserve user/assistant alternation
      // 2: trailing <mj-runtime-state> user turn WITHOUT cachePoint
      expect(sentBody.messages).toEqual([
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Analyze the sales data' },
            { cachePoint: { type: 'default' } },
          ],
        },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'OK' }],
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: '<mj-runtime-state>\n## Current Date/Time\n2026-04-16\n</mj-runtime-state>' },
          ],
        },
      ]);
    });

    it('should recognize <mj-runtime-state> via XML tag fallback even without metadata and not insert bridge turn when head ends with assistant', async () => {
      mockAnthropicSuccess();

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      await fn({
        model: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
        messages: [
          { role: 'user', content: 'Turn 1 user' },
          { role: 'assistant', content: 'Turn 1 assistant' },
          { role: 'user', content: '<mj-runtime-state>\n{"step":2}\n</mj-runtime-state>' },
        ],
      });

      const sentBody = JSON.parse(mockSend.mock.calls[0][0].body as string);
      expect(sentBody.messages).toEqual([
        {
          role: 'user',
          content: [{ type: 'text', text: 'Turn 1 user' }],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Turn 1 assistant' },
            { cachePoint: { type: 'default' } },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'text', text: '<mj-runtime-state>\n{"step":2}\n</mj-runtime-state>' }],
        },
      ]);
    });

    it('should preserve cachePoint on stable history head when trailing <mj-runtime-state> is followed by assistant prefill', async () => {
      mockAnthropicSuccess();

      const fn = (llm as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['nonStreamingChatCompletion']
        .bind(llm);
      await fn({
        model: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
        assistantPrefill: '{"taskComplete":',
        messages: [
          { role: 'user', content: 'Turn 1 user' },
          { role: 'assistant', content: 'Turn 1 assistant' },
          {
            role: 'user',
            content: '<mj-runtime-state>\n{"step":2}\n</mj-runtime-state>',
            metadata: { volatileState: true },
          },
        ],
      });

      const sentBody = JSON.parse(mockSend.mock.calls[0][0].body as string);
      expect(sentBody.messages).toEqual([
        {
          role: 'user',
          content: [{ type: 'text', text: 'Turn 1 user' }],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Turn 1 assistant' },
            { cachePoint: { type: 'default' } },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'text', text: '<mj-runtime-state>\n{"step":2}\n</mj-runtime-state>' }],
        },
        {
          role: 'assistant',
          content: '{"result":'.startsWith('{') ? '{"taskComplete":' : '',
        },
      ]);
    });
  });
});

/** Reaches the protected request paths through a subclass, so a test sees the exact InvokeModel body. */
class RequestCapturingBedrockLLM extends BedrockLLM {
  public SendNonStreaming(params: ChatParams): Promise<ChatResult> { return this.nonStreamingChatCompletion(params); }
  public SendStreaming(params: ChatParams): Promise<unknown> { return this.createStreamingRequest(params); }
}
/** Chat params from a partial literal; `ChatParams` is mocked, so the instance carries only what is given. */
const chatParams = (o: Partial<ChatParams>): ChatParams => Object.assign(new ChatParams(), o);
/** The JSON body of the most recent command sent to the mocked Bedrock client. */
const lastSentBody = (): Record<string, unknown> => JSON.parse(mockSend.mock.calls[mockSend.mock.calls.length - 1][0].body as string);

describe('BedrockLLM parameter fidelity', () => {
  const families: Array<[string, (body: Record<string, unknown>) => unknown]> = [
    ['anthropic.claude-3-haiku-20240307-v1:0', (b) => b.temperature],
    ['ai21.j2-ultra-v1', (b) => b.temperature],
    ['amazon.titan-text-express-v1', (b) => (b.textGenerationConfig as Record<string, unknown>).temperature],
    ['meta.llama3-8b-instruct-v1:0', (b) => b.temperature],
  ];
  it.each(families)('%s sends a configured temperature of 0 as 0', async (model, read) => {
    mockSend.mockResolvedValueOnce({ body: new TextEncoder().encode(JSON.stringify({})) });
    await new RequestCapturingBedrockLLM('a:b').SendNonStreaming(chatParams({ model, messages: [{ role: 'user', content: 'x' }], temperature: 0 }));
    expect(read(lastSentBody())).toBe(0);
  });
  it('a streaming request sends a configured temperature of 0 as 0', async () => {
    mockSend.mockResolvedValueOnce({ body: [] });
    await new RequestCapturingBedrockLLM('a:b').SendStreaming(chatParams({ model: 'anthropic.claude-3-haiku-20240307-v1:0', messages: [{ role: 'user', content: 'x' }], temperature: 0 }));
    expect(lastSentBody().temperature).toBe(0);
  });
});

describe('BedrockLLM thinkingTokens extraction', () => {
  it('captures usage.output_tokens_details.thinking_tokens on Anthropic non-streaming responses and leaves undefined when absent', async () => {
    const driver = new RequestCapturingBedrockLLM('a:b');
    mockSend.mockResolvedValueOnce({
      body: new TextEncoder().encode(JSON.stringify({
        content: [{ text: 'done' }],
        stop_reason: 'end_turn',
        usage: {
          input_tokens: 100,
          output_tokens: 200,
          output_tokens_details: { thinking_tokens: 140 },
        },
      })),
    });
    const withThinking = await driver.SendNonStreaming(chatParams({ model: 'anthropic.claude-sonnet-4-5-v1:0', messages: [{ role: 'user', content: 'x' }] }));
    expect(withThinking.data.usage.completionTokens).toBe(200);
    expect(withThinking.data.usage.thinkingTokens).toBe(140);

    mockSend.mockResolvedValueOnce({
      body: new TextEncoder().encode(JSON.stringify({
        content: [{ text: 'done' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      })),
    });
    const withoutThinking = await driver.SendNonStreaming(chatParams({ model: 'anthropic.claude-sonnet-4-5-v1:0', messages: [{ role: 'user', content: 'x' }] }));
    expect(withoutThinking.data.usage.completionTokens).toBe(50);
    expect(withoutThinking.data.usage.thinkingTokens).toBeUndefined();
  });

  it('captures and preserves usage.output_tokens_details.thinking_tokens across streaming chunks that omit it', () => {
    const driver = new BedrockLLM('a:b') as unknown as {
      resetStreamingState(): void;
      processStreamingChunk(chunk: unknown): { usage: { completionTokens: number; thinkingTokens?: number } | null };
      finalizeStreamingResponse(content: string, lastChunk: unknown, usage: unknown): { data: { usage: { completionTokens: number; thinkingTokens?: number } } };
    };
    const encode = (obj: unknown) => ({ chunk: { bytes: new TextEncoder().encode(JSON.stringify(obj)) } });

    driver.resetStreamingState();
    driver.processStreamingChunk(encode({
      usage: { input_tokens: 50, output_tokens: 0, output_tokens_details: { thinking_tokens: 90 } },
    }));
    const usageChunk = driver.processStreamingChunk(encode({ usage: { input_tokens: 50, output_tokens: 150 } }));
    expect(usageChunk.usage?.completionTokens).toBe(150);
    expect(usageChunk.usage?.thinkingTokens).toBe(90);

    const finalized = driver.finalizeStreamingResponse('answer', null, usageChunk.usage);
    expect(finalized.data.usage.completionTokens).toBe(150);
    expect(finalized.data.usage.thinkingTokens).toBe(90);

    driver.resetStreamingState();
    const afterReset = driver.processStreamingChunk(encode({ usage: { input_tokens: 20, output_tokens: 40 } }));
    expect(afterReset.usage?.thinkingTokens).toBeUndefined();
  });
});

describe('BedrockLLM effortLevel and thinking (#5530)', () => {
  it('sends adaptive thinking and output_config.effort for Claude 4.6+ / 5.x (including cross-region prefixes) on non-streaming and streaming', async () => {
    const driver = new RequestCapturingBedrockLLM('a:b');
    const claudeResponse = {
      body: new TextEncoder().encode(JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'step one' },
          { type: 'text', text: 'final answer' },
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 20 },
      })),
    };

    mockSend.mockResolvedValueOnce(claudeResponse);
    const result = await driver.SendNonStreaming(chatParams({
      model: 'global.anthropic.claude-fable-5-2',
      messages: [{ role: 'user', content: 'solve' }],
      effortLevel: '90',
      temperature: 0.4,
      assistantPrefill: '{',
    }));
    const nonStreamBody = lastSentBody();
    expect(nonStreamBody.thinking).toEqual({ type: 'adaptive' });
    expect(nonStreamBody.output_config).toEqual({ effort: 'high' });
    expect(nonStreamBody.temperature).toBeUndefined();
    expect(nonStreamBody.top_p).toBeUndefined();
    expect((nonStreamBody.messages as Array<{ role: string }>).some(m => m.role === 'assistant')).toBe(false);
    expect(result.data.choices[0].message.content).toBe('final answer');
    expect(result.data.choices[0].message.thinking).toBe('step one');

    mockSend.mockResolvedValueOnce({ body: [] });
    await driver.SendStreaming(chatParams({
      model: 'us.anthropic.claude-opus-4-6-v1',
      messages: [{ role: 'user', content: 'solve' }],
      effortLevel: 'xhigh',
      temperature: 0.5,
    }));
    const streamBody = lastSentBody();
    expect(streamBody.thinking).toEqual({ type: 'adaptive' });
    expect(streamBody.output_config).toEqual({ effort: 'max' });
    expect(streamBody.temperature).toBeUndefined();
    expect(streamBody.top_p).toBeUndefined();
  });

  it('sends budget-form thinking and raises max_tokens above budget_tokens for Claude 4.5 models on both paths', async () => {
    const driver = new RequestCapturingBedrockLLM('a:b');
    mockSend.mockResolvedValueOnce({
      body: new TextEncoder().encode(JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'deliberating' },
          { type: 'text', text: 'ok' },
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 5, output_tokens: 10 },
      })),
    });

    await driver.SendNonStreaming(chatParams({
      model: 'anthropic.claude-sonnet-4-5-20250929-v1:0',
      messages: [{ role: 'user', content: 'solve' }],
      effortLevel: '50',
      temperature: 0.7,
    }));
    const defaultBudgetBody = lastSentBody();
    expect(defaultBudgetBody.thinking).toEqual({ type: 'enabled', budget_tokens: 31000 });
    expect(defaultBudgetBody.max_tokens).toBe(32000);
    expect(defaultBudgetBody.output_config).toBeUndefined();
    expect(defaultBudgetBody.temperature).toBeUndefined();
    expect(defaultBudgetBody.top_p).toBeUndefined();

    mockSend.mockResolvedValueOnce({ body: [] });
    await driver.SendStreaming(chatParams({
      model: 'anthropic.claude-haiku-4-5-20251001-v1:0',
      messages: [{ role: 'user', content: 'solve' }],
      effortLevel: '50',
      reasoningBudgetTokens: 4096,
    }));
    const explicitBudgetBody = lastSentBody();
    expect(explicitBudgetBody.thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
    expect(explicitBudgetBody.max_tokens).toBe(5096);
  });

  it('accumulates streaming thinking_delta chunks separately from text content and resets between streams', () => {
    const driver = new BedrockLLM('a:b') as unknown as {
      resetStreamingState(): void;
      processStreamingChunk(chunk: unknown): { content: string };
      finalizeStreamingResponse(content: string, lastChunk: unknown, usage: unknown): { data: { choices: Array<{ message: { content: string; thinking?: string } }> } };
    };
    const encode = (obj: unknown) => ({ chunk: { bytes: new TextEncoder().encode(JSON.stringify(obj)) } });

    driver.resetStreamingState();
    expect(driver.processStreamingChunk(encode({ delta: { type: 'thinking_delta', thinking: 'First ' } })).content).toBe('');
    expect(driver.processStreamingChunk(encode({ delta: { type: 'thinking_delta', thinking: 'thought.' } })).content).toBe('');
    expect(driver.processStreamingChunk(encode({ delta: { type: 'text_delta', text: 'Answer' } })).content).toBe('Answer');

    const finalized = driver.finalizeStreamingResponse('Answer', null, null);
    expect(finalized.data.choices[0].message.content).toBe('Answer');
    expect(finalized.data.choices[0].message.thinking).toBe('First thought.');

    driver.resetStreamingState();
    const afterReset = driver.finalizeStreamingResponse('Next', null, null);
    expect(afterReset.data.choices[0].message.thinking).toBeUndefined();
  });

  it('warns when effortLevel is supplied for non-Anthropic or unimplemented Bedrock models', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const driver = new RequestCapturingBedrockLLM('a:b');
    try {
      mockSend.mockResolvedValueOnce({
        body: new TextEncoder().encode(JSON.stringify({ generation: 'hi', stop_reason: 'stop' })),
      });
      await driver.SendNonStreaming(chatParams({
        model: 'meta.llama3-70b-instruct-v1:0',
        messages: [{ role: 'user', content: 'hi' }],
        effortLevel: 'high',
      }));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('meta.llama3-70b-instruct-v1:0'));

      warnSpy.mockClear();
      const res = await driver.SendNonStreaming(chatParams({
        model: 'mistral.magistral-medium-2509-v1:0',
        messages: [{ role: 'user', content: 'hi' }],
        effortLevel: 'high',
      }));
      expect(res.success).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('mistral.magistral-medium-2509-v1:0'));
    } finally {
      warnSpy.mockRestore();
    }
  });
});
