import { describe, it, expect, afterEach } from 'vitest';
import { ChatMessageRole, type ChatParams } from '@memberjunction/ai';
import { LMStudioLLM } from '../models/lm-studio';

/**
 * Real-SDK regression guard (L3 / IT114):
 * Without an explicit baseUrl, `@lmstudio/sdk`'s `LMStudioClient` constructor triggers
 * `guessBaseUrl()` and creates seven derived `.then()` promises with no rejection handler,
 * crashing the Node process with `UnhandledPromiseRejection` whenever the local LM Studio
 * daemon is not running.
 *
 * This suite intentionally uses the real `@lmstudio/sdk` pointed at an unreachable localhost
 * port to verify zero unhandled rejections on instantiation and on failed chat completions.
 */
describe('LMStudioLLM real-SDK connection failure safety (L3)', () => {
  const originalBaseUrl = process.env.LMSTUDIO_BASE_URL;

  afterEach(() => {
    if (originalBaseUrl === undefined) {
      delete process.env.LMSTUDIO_BASE_URL;
    } else {
      process.env.LMSTUDIO_BASE_URL = originalBaseUrl;
    }
  });

  it('does not leak unhandled promise rejections when instantiated or called with no local daemon running', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      // Port 1 on loopback is guaranteed closed without needing to bind a socket.
      process.env.LMSTUDIO_BASE_URL = 'ws://127.0.0.1:1';
      const llm = new LMStudioLLM('unused-key');

      // Allow any constructor-spawned async work to settle before making a request.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);

      const params: ChatParams = {
        model: 'nonexistent-local-model',
        messages: [{ role: ChatMessageRole.user, content: 'Hello' }],
      };
      const result = await llm.ChatCompletion(params);

      // Give WebSocket teardown a tick to flush any late rejections.
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(result.success).toBe(false);
      expect(result.errorMessage).toBeTruthy();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
