---
"@memberjunction/ai-openai": patch
"@memberjunction/ai-fireworks": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Backport `FireworksLLM extends OpenAILLM` (adding driver-level native tool calling — still gated by model metadata `SupportsNativeToolCalling` when invoked via `AIPromptRunner` — plus `reasoning_effort`, `top_k`, and `cached_tokens` normalization on Fireworks.ai), add OpenAI `/v1/responses` API fallback to `OpenAILLM` for non-streaming calls on reasoning-only models (such as `gpt-6.3-astra`) that reject tools+reasoning and `reasoning_effort: 'none'` on `/v1/chat/completions` as well as Responses-only models (note: streaming without tools on Responses-only models is not routed to `/v1/responses` yet), and regenerate server bootstrap class-registration manifests for the updated `ai-fireworks` -> `ai-openai` dependency order.
