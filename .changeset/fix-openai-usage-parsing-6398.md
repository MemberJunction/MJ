---
"@memberjunction/ai-openai": patch
---

Parse both Chat Completions (`prompt_tokens` / `completion_tokens`) and Responses API (`input_tokens` / `output_tokens`, including nested `response.usage`) usage payloads in `OpenAILLM` for both non-streaming and streaming calls, ignore empty `{}` usage objects that would overwrite valid streamed totals, and fall back to character-based token estimation (~4 chars/token) flagged with `usage_estimated: true` in `modelSpecificResponseDetails` when a successful response omits usage or reports all zeros on a non-empty exchange (#6398).
