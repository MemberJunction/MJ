---
"@memberjunction/ai-xai": patch
"@memberjunction/ai-elevenlabs": patch
---

Add `BaseRealtimeEventProcessor` to the `@memberjunction/ai` mock in the xAI and ElevenLabs realtime tests. `OpenAILiveEventProcessor` now extends it (#7885), so both test files failed to load.
