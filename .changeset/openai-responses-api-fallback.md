---
"@memberjunction/ai-openai": minor
"@memberjunction/ai-fireworks": patch
---

Add OpenAI `/v1/responses` API fallback to `OpenAILLM` for reasoning-only models (such as `gpt-6.3-astra`) that reject combining function tools with reasoning on `/v1/chat/completions` and also reject `reasoning_effort: 'none'`, as well as Responses-only models.

- Automatically promotes models to `/v1/responses` (remembered per endpoint + model) while preserving the caller's requested `reasoning_effort`, setting `store: false` and `strict: false` on function tools, omitting sampling parameters (`temperature`/`top_p`) when reasoning is active, and subtracting both `cached_tokens` and `cache_write_tokens` from `input_tokens` so `ModelUsage.promptTokens` stays strictly disjoint.
- Guards `/v1/responses` behind `SupportsResponsesAPI` (`this.constructor === OpenAILLM`), keeping OpenAI-compatible gateway subclasses (`OpenRouterLLM`, `FireworksLLM`, etc.) unaffected.
- Adds unit test coverage for `OpenAILLM` Responses API routing/normalization and `FireworksLLM` native tool calling, `reasoning_effort` forwarding, and cache-token normalization.
