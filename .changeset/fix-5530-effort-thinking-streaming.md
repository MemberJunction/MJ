---
"@memberjunction/ai-gemini": patch
"@memberjunction/ai-anthropic": patch
---

Fixes remaining streaming gaps from #5530: `GeminiLLM.createStreamingRequest` now forwards `tools` and `toolConfig` via `applyToolParams` (matching non-streaming and preserving `thinkingConfig`), and `AnthropicLLM` now captures real `@anthropic-ai/sdk` `content_block_delta` / `thinking_delta` (`delta.thinking`) streaming chunks and shares budget-form `thinking.budget_tokens` and `max_tokens` resolution between streaming and non-streaming.
