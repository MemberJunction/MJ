---
"@memberjunction/core": minor
"@memberjunction/ai-realtime-client": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/desktop-app": minor
---

Polish the Electron desktop app, Gemini Live audio-turn handling, and opt-in Desktop Control end-to-end:

- **DesktopApp**: allow `blob:` in `script-src` for `AudioWorklet.addModule(blobUrl)`, fix `:host` flex containment and rail scrolling, make the entire empty titlebar draggable with macOS `hiddenInset` overflow safety, and add collapsible/drag-resizable primary rail and Conversations panels persisted via `UserInfoEngine`.
- **GeminiRealtimeClient**: default omitted scheduling on non-blocking tool responses with scheduling support to `WHEN_IDLE`, queue DeepThinking non-blocking tool results behind active speech unless `'interrupt'` is explicit, and defer queued sends until buffered PCM playout finishes.
- **Desktop Control & voice session ergonomics**: remove the arbitrary step cap in favor of lease TTL / mouse-takeover / abort / repeat guards, add deterministic micro-batch action planning, parallelize `snapshot` + `getActiveWindowInfo`, lower default planner effort to `'minimal'`, promote `Gemini 3.5 Flash-Lite` ahead of `Gemini Helium` (with auto-escalation to `Gemini Helium` at `'minimal'` effort on near-duplicate clicks), add closed-loop `visualGuidance`, wake the live realtime session on `pending → active` / `denied` consent transitions, add `stop` verb and `stop_screen_share`, expose `EndVoiceCall` via `ContextTool` across web and desktop calls, and tighten narration guidance in realtime prompt templates.
