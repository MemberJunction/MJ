---
"@memberjunction/ai-realtime-client": patch
---

Finalize any pending user transcript at the start of `GeminiRealtimeClient.handleToolCallFrame` (after the empty-batch guard) so user speech is emitted and saved before tool calls when the model's reply begins with a tool call, without flipping `responseActive` or breaking blocking-mode floor release.
