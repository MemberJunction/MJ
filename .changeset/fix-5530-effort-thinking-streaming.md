---
"@memberjunction/ai-gemini": patch
"@memberjunction/ai-anthropic": patch
"@memberjunction/ai-bedrock": patch
"@memberjunction/ai-azure": patch
"@memberjunction/ai-mistral": patch
"@memberjunction/ai-groq": patch
---

Fixes remaining effort-level and thinking gaps from #5530 across LLM providers:
- `GeminiLLM.createStreamingRequest` forwards `tools` and `toolConfig` via `applyToolParams` (matching non-streaming and preserving `thinkingConfig`).
- `AnthropicLLM` captures real `@anthropic-ai/sdk` `content_block_delta` / `thinking_delta` (`delta.thinking`) streaming chunks and shares budget-form `thinking.budget_tokens` and `max_tokens` resolution between streaming and non-streaming.
- `BedrockLLM` maps `effortLevel` / `reasoningBudgetTokens` onto Claude adaptive (`thinking: { type: 'adaptive' }` + `output_config.effort`) and budget-form (`thinking: { type: 'enabled', budget_tokens }` with `max_tokens > budget_tokens`) requests, gates incompatible sampling parameters and assistant prefill, parses all response content blocks (instead of only `content[0].text`), accumulates streaming `thinking_delta` chunks, and warns when `effortLevel` is passed for non-Anthropic or unimplemented Bedrock model families (`mistral.magistral-*`, `xai.grok-*`).
- `AzureLLM` forwards `reasoning_effort` with the `extra-parameters: pass-through` header required by `@azure-rest/ai-inference` on both non-streaming and streaming paths (OpenAI 3-band/named scale for GPT-5*, Inception 4-tier scale for Mercury-2).
- `MistralLLM` maps non-`'none'`/`'0'` `effortLevel` to `promptMode: 'reasoning'` only for `magistral-*` models; for non-Magistral models (`mistral-small-2603`, `mistral-medium-3-5`) it omits `promptMode` and warns because those models use `reasoning_effort` (stripped by `@mistralai/mistralai` v1.14.0) and reject `prompt_mode`.
- `GroqLLM` fixes `Number.isNaN(string)` parsing so named effort levels on Qwen map to `'default'` (with a warning) instead of `'none'`, and captures streaming `delta.reasoning` chunks.
