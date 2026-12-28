---
"@memberjunction/ai-openai": minor
"@memberjunction/ai-fireworks": patch
---

Add OpenAI `/v1/responses` API fallback to `OpenAILLM` for non-streaming calls on reasoning-only models (such as `gpt-6.3-astra`) that reject combining function tools with reasoning on `/v1/chat/completions` and also reject `reasoning_effort: 'none'`, as well as Responses-only models.

- Automatically promotes models to `/v1/responses` (remembered per endpoint + model) while preserving the caller's requested `reasoning_effort`, setting `store: false` and `strict: false` on function tools, flattening `json_schema` `response_format` objects into `text.format`, omitting sampling parameters (`temperature`/`top_p`) when reasoning is active, handling `status: 'failed'` / `error` payloads, `content_filter` incomplete reasons, and `refusal` output blocks, and subtracting both `cached_tokens` and `cache_write_tokens` from `input_tokens` so `ModelUsage.promptTokens` stays strictly disjoint.
- Note: streaming calls without tools on Responses-only models are not yet routed to `/v1/responses` (tool-calling turns suppress streaming in `BaseLLM.ChatCompletion` and use the non-streaming `/v1/responses` fallback).
- Guards `/v1/responses` behind `SupportsResponsesAPI` (`this.constructor === OpenAILLM`), keeping OpenAI-compatible gateway subclasses (`OpenRouterLLM`, `FireworksLLM`, etc.) unaffected, and avoids mutating caller message objects when applying GPT-OSS system-prompt reasoning effort.
- Adds unit test coverage for `OpenAILLM` Responses API routing/normalization and `FireworksLLM` default base URL, native tool calling (gated by model metadata `SupportsNativeToolCalling` when invoked via `AIPromptRunner`), `reasoning_effort` forwarding, and cache-token normalization.
