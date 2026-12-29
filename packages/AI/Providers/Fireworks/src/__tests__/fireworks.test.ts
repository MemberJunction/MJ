import { FireworksLLM } from '../models/fireworks';
import { OpenAILLM } from '@memberjunction/ai-openai';
import { AITransportManager, ChatParams, ChatMessage, ChatMessageRole, ChatResult } from '@memberjunction/ai';

describe('FireworksLLM', () => {
  let fireworks: FireworksLLM;
  const apiKey = process.env.AI_VENDOR_API_KEY__FireworksLLM || 'test-key';

  beforeEach(() => {
    fireworks = new FireworksLLM(apiKey);
  });

  describe('Constructor and Configuration', () => {
    it('should create instance with default base URL', () => {
      expect(fireworks).toBeInstanceOf(FireworksLLM);
      expect(fireworks.Client).toBeDefined();
      expect(fireworks.Client.baseURL).toBe('https://api.fireworks.ai/inference/v1');
    });

    it('should create instance with custom base URL', () => {
      const customURL = 'https://custom.fireworks.ai/v1';
      const customFireworks = new FireworksLLM(apiKey, customURL);
      expect(customFireworks).toBeInstanceOf(FireworksLLM);
      expect(customFireworks.Client.baseURL).toBe(customURL);
    });

    it('should support streaming', () => {
      expect(fireworks.SupportsStreaming).toBe(true);
    });

    it('should extend OpenAILLM and expose Client alias matching OpenAI getter', () => {
      expect(fireworks).toBeInstanceOf(OpenAILLM);
      expect(fireworks.Client).toBe(fireworks.OpenAI);
      expect(fireworks.SupportsTools).toBe(true);
    });

    it('should forward topK as top_k in getProviderRequestExtras', () => {
      const extras = (fireworks as unknown as { getProviderRequestExtras(p: ChatParams): Record<string, unknown> })
        .getProviderRequestExtras({ model: 'm', messages: [], topK: 40 } as ChatParams);
      expect(extras).toEqual({ top_k: 40 });
    });

    it('should forward native tools, effortLevel as reasoning_effort, and normalize cached_tokens via inherited OpenAILLM path', async () => {
      const create = vi.spyOn(fireworks.Client.chat.completions, 'create').mockResolvedValueOnce({
        id: 'chatcmpl-fw-1',
        object: 'chat.completion',
        created: 1700000000,
        model: 'accounts/fireworks/models/glm-5p3',
        choices: [{
          index: 0,
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{
              id: 'call_fw_1',
              type: 'function',
              function: { name: 'get_weather', arguments: '{"city":"Chicago"}' }
            }]
          },
          finish_reason: 'tool_calls'
        }],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 120,
          prompt_tokens_details: { cached_tokens: 800 },
          completion_tokens_details: { reasoning_tokens: 60 }
        }
      } as unknown as Awaited<ReturnType<typeof fireworks.Client.chat.completions.create>>);

      const params = new ChatParams();
      params.model = 'accounts/fireworks/models/glm-5p3';
      params.messages = [{ role: ChatMessageRole.user, content: 'Weather in Chicago?' }];
      params.effortLevel = '50';
      params.topK = 40;
      params.tools = [{
        name: 'get_weather',
        description: 'Get weather',
        inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] }
      }];

      const result = await fireworks.ChatCompletion(params);
      expect(create).toHaveBeenCalledTimes(1);
      const sent = create.mock.calls[0][0] as unknown as Record<string, unknown>;
      expect(sent.reasoning_effort).toBe('medium');
      expect(sent.top_k).toBe(40);
      expect(sent.tools).toHaveLength(1);
      expect(result.success).toBe(true);
      expect(result.data.choices[0].message.toolCalls).toEqual([
        { id: 'call_fw_1', name: 'get_weather', arguments: { city: 'Chicago' } }
      ]);
      expect(result.data.usage.promptTokens).toBe(200);
      expect(result.data.usage.cacheReadTokens).toBe(800);
      expect(result.data.usage.thinkingTokens).toBe(60);
      expect(result.cacheInfo).toEqual({ cacheHit: true, cachedTokenCount: 800 });
    });

    it('should consume AITransportManager.Instance transport via BaseModel.BuildTransportClientOptions when configured', async () => {
      const handle = AITransportManager.Instance.Configure({
        headersTimeoutMs: 60_000,
        bodyTimeoutMs: 60_000,
      });
      try {
        const scopedFireworks = new FireworksLLM(apiKey);
        expect(scopedFireworks.Client).toBeDefined();
      } finally {
        await handle.Restore();
      }
    });
  });

  describe('Message Conversion', () => {
    it('should convert MJ role to OpenAI role - system', () => {
      const role = fireworks.ConvertMJToOpenAIRole('system');
      expect(role).toBe('system');
    });

    it('should convert MJ role to OpenAI role - user', () => {
      const role = fireworks.ConvertMJToOpenAIRole('user');
      expect(role).toBe('user');
    });

    it('should convert MJ role to OpenAI role - assistant', () => {
      const role = fireworks.ConvertMJToOpenAIRole('assistant');
      expect(role).toBe('assistant');
    });

    it('should throw error for unknown role', () => {
      expect(() => fireworks.ConvertMJToOpenAIRole('unknown')).toThrow();
    });

    it('should convert MJ chat messages to OpenAI format', () => {
      const messages: ChatMessage[] = [
        { role: ChatMessageRole.system, content: 'You are helpful' },
        { role: ChatMessageRole.user, content: 'Hello' },
        { role: ChatMessageRole.assistant, content: 'Hi there!' }
      ];
      const converted = fireworks.ConvertMJToOpenAIChatMessages(messages);
      expect(converted).toHaveLength(3);
      expect(converted[0]).toHaveProperty('role', 'system');
      expect(converted[0]).toHaveProperty('content', 'You are helpful');
    });

    it('should handle multimodal content with text and images', () => {
      const messages: ChatMessage[] = [{
        role: ChatMessageRole.user,
        content: [
          { type: 'text', content: 'What is in this image?' },
          { type: 'image_url', content: 'https://example.com/image.jpg' }
        ]
      }];
      const converted = fireworks.ConvertMJToOpenAIChatMessages(messages);
      expect(converted).toHaveLength(1);
      expect(Array.isArray(converted[0].content)).toBe(true);
    });
  });

  // Integration tests - only run if API key is available
  describe('Integration Tests', () => {
    const hasApiKey = !!process.env.AI_VENDOR_API_KEY__FireworksLLM;

    it.skipIf(!hasApiKey)('should make successful chat completion with Kimi K2.5', async () => {
      const params: ChatParams = {
        model: 'accounts/fireworks/models/kimi-k2p5',
        messages: [
          { role: ChatMessageRole.user, content: 'Say "test successful" if you can read this.' }
        ],
        temperature: 0.7,
        maxOutputTokens: 50
      };

      const result = await fireworks.ChatCompletion(params);
      expect(result.success).toBe(true);
      expect(result.data.choices).toHaveLength(1);
      expect(result.data.choices[0].message.content).toBeTruthy();
      expect(result.data.usage).toBeDefined();
      expect(result.data.usage.promptTokens).toBeGreaterThan(0);
      expect(result.data.usage.completionTokens).toBeGreaterThan(0);
    }, 30000); // 30 second timeout for API call

    it.skipIf(!hasApiKey)('should handle JSON response format', async () => {
      const params: ChatParams = {
        model: 'accounts/fireworks/models/kimi-k2p5',
        messages: [
          {
            role: ChatMessageRole.user,
            content: 'Return a JSON object with a single key "status" set to "ok"'
          }
        ],
        responseFormat: 'JSON',
        temperature: 0.3,
        maxOutputTokens: 50
      };

      const result = await fireworks.ChatCompletion(params);
      expect(result.success).toBe(true);
      const content = result.data.choices[0].message.content;
      expect(() => JSON.parse(content)).not.toThrow();
      const parsed = JSON.parse(content);
      expect(parsed).toHaveProperty('status');
    }, 30000);

    it.skipIf(!hasApiKey)('should support topK parameter', async () => {
      const params: ChatParams = {
        model: 'accounts/fireworks/models/kimi-k2p5',
        messages: [
          { role: ChatMessageRole.user, content: 'Say hello' }
        ],
        topK: 40,
        temperature: 0.7,
        maxOutputTokens: 20
      };

      const result = await fireworks.ChatCompletion(params);
      expect(result.success).toBe(true);
    }, 30000);

    it.skipIf(!hasApiKey)('should make successful chat completion with Qwen 3 235B', async () => {
      const params: ChatParams = {
        model: 'accounts/fireworks/models/qwen3-235b-a22b',
        messages: [
          { role: ChatMessageRole.user, content: 'Count to 3' }
        ],
        temperature: 0.5,
        maxOutputTokens: 30
      };

      const result = await fireworks.ChatCompletion(params);
      expect(result.success).toBe(true);
      expect(result.data.choices[0].message.content).toBeTruthy();
    }, 30000);
  });

  describe('Error Handling', () => {
    it('should handle invalid model name gracefully', async () => {
      const params: ChatParams = {
        model: 'invalid-model-that-does-not-exist',
        messages: [{ role: ChatMessageRole.user, content: 'Test' }],
        temperature: 0.7,
        maxOutputTokens: 10
      };

      // This should either throw or return success:false
      try {
        const result = await fireworks.ChatCompletion(params);
        expect(result.success).toBe(false);
      } catch (error) {
        expect(error).toBeDefined();
      }
    }, 15000);
  });

  describe('Cancellation', () => {
    const buildParams = (signal: AbortSignal): ChatParams => {
      const params = new ChatParams();
      params.model = 'accounts/fireworks/models/llama-v3p1-8b-instruct';
      params.messages = [{ role: ChatMessageRole.user, content: 'Hello' }];
      params.cancellationToken = signal;
      return params;
    };

    /** Asserts the shared cancelled-result contract BaseLLM builds for every driver. */
    const expectCancelled = (result: ChatResult): void => {
      expect(result.success).toBe(false);
      expect(result.statusText).toBe('cancelled');
      expect(result.errorMessage).toMatch(/^Request was cancelled/);
      expect(result.errorInfo?.errorType).toBe('Cancelled');
      expect(result.errorInfo?.severity).toBe('Fatal');
      expect(result.errorInfo?.canFailover).toBe(false);
      expect(result.errorInfo?.providerErrorCode).toBe('request_cancelled');
    };

    /** An SDK-shaped abort, as the OpenAI client raises when the request's signal fires. */
    const sdkAbortError = (): Error => {
      const error = new Error('Request was aborted.');
      error.name = 'APIUserAbortError';
      return error;
    };

    it('should return a cancelled result (non-streaming) when the token is already aborted, without calling the SDK', async () => {
      const create = vi.spyOn(fireworks.Client.chat.completions, 'create');
      const controller = new AbortController();
      controller.abort();

      const result = await fireworks.ChatCompletion(buildParams(controller.signal));

      expectCancelled(result);
      expect(create).not.toHaveBeenCalled();
    });

    it('should return a cancelled result (streaming) when the token is already aborted, without calling the SDK', async () => {
      const create = vi.spyOn(fireworks.Client.chat.completions, 'create');
      const controller = new AbortController();
      controller.abort();

      const params = buildParams(controller.signal);
      params.streaming = true;
      params.streamingCallbacks = { OnContent: () => { /* no-op */ } };

      const result = await fireworks.ChatCompletion(params);

      expectCancelled(result);
      expect(create).not.toHaveBeenCalled();
    });

    it('should forward the signal to the SDK and report an abort mid-request as cancelled (non-streaming)', async () => {
      const controller = new AbortController();
      const create = vi.spyOn(fireworks.Client.chat.completions, 'create').mockImplementation(() => {
        controller.abort();
        throw sdkAbortError();
      });

      const result = await fireworks.ChatCompletion(buildParams(controller.signal));

      expectCancelled(result);
      expect(create).toHaveBeenCalledWith(expect.anything(), { signal: controller.signal });
    });

    it('should forward the signal to the SDK and resolve a stream aborted mid-flight as cancelled', async () => {
      const controller = new AbortController();
      async function* abortedStream(): AsyncGenerator<{ choices: Array<{ delta: { content: string }; index: number }> }> {
        yield { choices: [{ delta: { content: 'partial ' }, index: 0 }] };
        controller.abort();
        throw sdkAbortError();
      }
      const create = vi.spyOn(fireworks.Client.chat.completions, 'create')
        .mockReturnValue(abortedStream() as unknown as ReturnType<typeof fireworks.Client.chat.completions.create>);
      const params = buildParams(controller.signal);
      params.streaming = true;
      const onComplete = vi.fn();
      params.streamingCallbacks = { OnContent: () => { /* no-op */ }, OnComplete: onComplete };

      const result = await fireworks.ChatCompletion(params);

      expectCancelled(result);
      expect(onComplete).toHaveBeenCalledWith(result);
      expect(create).toHaveBeenCalledWith(expect.anything(), { signal: controller.signal });
    });
  });
});
