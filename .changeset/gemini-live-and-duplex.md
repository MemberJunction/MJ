---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/ai-gemini-live-protocol": minor
"@memberjunction/ai-openai": minor
"@memberjunction/ai-openai-live-protocol": minor
"@memberjunction/ai-realtime-client": minor
"@memberjunction/realtime-runtime": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-app": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
---

Prefer Gemini Live 1 for automatic realtime voice calls when a Google credential is available. Keep existing agent preferences and avatar routing, and offer Gemini Live Duplex 1 in the voice model picker. Live 1 supports typed and spoken turns. Duplex 1 lets both speakers talk at once and supports camera or screen input, overlapping captions and asynchronous tool calls.

Share realtime transcript and usage handling in AI Core. Keep Gemini Duplex and GPT Live event processing in separate browser-safe provider packages used by the browser and server drivers.

Keep an active voice call accessible outside Chat with a movable timer. Expand opens the floating controls. Minimize preserves the call, and ending it restores the usual chat button. Users can also minimize the screen share preview while continuing to share.

During guided tours, check the current MJ view at each stop and offer screen sharing once when the call supports it. The user chooses what to share.

Let agents find and open saved views directly from Data Explorer Home, including pinned views. Ask for a choice when multiple accessible views share a name.

While sharing the current Explorer tab in a supported browser, users can separately allow agent navigation, typing in search and filter fields, and scrolling. Control ends when revoked, when the tab is hidden, or when the share changes or ends.
