---
"@memberjunction/ai-mistral": patch
---

Extract text and structured `ThinkChunk` reasoning from `@mistralai/mistralai` `ContentChunk[]` arrays in both non-streaming and streaming responses instead of calling `.join()` on chunk objects (which stringified objects to `"[object Object]"`).
