---
"@memberjunction/ai-gemini": patch
"@memberjunction/ai-vertex": patch
"@memberjunction/ai-agents": patch
"@memberjunction/core-entities": patch
---

Fix Gemini volatile-state turn spacing, subclass payload redaction in trailing runtime state, and orphaned leading assistant turns in capped conversation windows:
- `@memberjunction/ai-gemini` / `@memberjunction/ai-vertex`: merge trailing framework volatile-state (`<mj-runtime-state>` / `<mj-agent-specialization>`) user messages (by `metadata.volatileState` or tag-prefix fallback matching `AnthropicLLM`/`BedrockLLM`) into a preceding plain user turn instead of inserting a synthetic `'OK'` model separator between a user's question and runtime state (while keeping volatile-state turns separate after `functionResponse` turns for Vertex AI compatibility).
- `@memberjunction/ai-agents`: honor subclass payload redaction recorded in `promptParams.data._CURRENT_PAYLOAD` during `PreparePromptParams` when building or refreshing the trailing `<mj-runtime-state>` message in `FinalizePromptParams` and `RefreshRelocatedSpecialization` (while letting `buildVolatileStateMessage` overrides still pass a transformed `payload` to `super`).
- `@memberjunction/core-entities`: drop orphaned leading `assistant` messages when `ConversationEngine.AssembleContextWindow` slices a transcript with `maxTailMessages`, so long-conversation windows open cleanly on a `user` turn while preserving 2-message `[assistant, user]` and all-assistant windows.
