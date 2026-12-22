---
"@memberjunction/ai-openai": patch
"@memberjunction/ai-fireworks": patch
---

Backport `FireworksLLM extends OpenAILLM` (enabling native tool calling, `reasoning_effort`, `top_k`, and `cached_tokens` normalization on Fireworks.ai) and add OpenAI `/v1/responses` API fallback to `OpenAILLM` for reasoning-only models (such as `gpt-6.3-astra`) that reject tools+reasoning and `reasoning_effort: 'none'` on `/v1/chat/completions`.
