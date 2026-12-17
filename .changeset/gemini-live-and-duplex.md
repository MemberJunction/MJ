---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/ai-gemini-live-protocol": minor
"@memberjunction/ai-openai": minor
"@memberjunction/ai-openai-live-protocol": minor
"@memberjunction/ai-realtime-client": minor
"@memberjunction/realtime-runtime": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
---

Prefer Gemini Live 1 for automatic realtime voice calls when a Google credential is available. Keep existing agent preferences and avatar routing, and offer Gemini Live Duplex 1 in the voice model picker. Live 1 supports typed and spoken turns. Duplex 1 lets both speakers talk at once and supports camera or screen input, overlapping captions and asynchronous tool calls.

Share realtime transcript and usage handling in AI Core. Keep Gemini Duplex and GPT Live event processing in separate browser-safe provider packages used by the browser and server drivers.

Keep an active voice call accessible outside Chat with an elapsed timer. Minimizing and reopening the floating controls preserves the call and restores the usual chat button when the session ends.
