---
"@memberjunction/core": minor
---

Add the 38 expanded OpenAI Live voices and deactivate 5 deprecated/superseded Realtime models.

- Adds all 38 OpenAI Live voices documented in `live-conversations.md` to `metadata/ai-personas/.ai-personas.json` and `metadata/ai-persona-vendors/.ai-persona-vendors.json` (OpenAI Audio bindings), and links all 38 to both `GPT-Live 1.2` and `GPT-Live 1.1` in `metadata/ai-model-personas/.ai-model-personas.json` (verified live over `wss://api.openai.com/v1/live/sessions`: 38/38 on both models).
- Sets `IsActive: false` (hiding from both `BuildRealtimeModelOptions` and `GetRealtimeModelVoices` pickers, which already filter on `IsActive`) and adds deprecation notices to 5 older Realtime models: `GPT-Live 1` (shuts down June 1, 2027), `GPT Realtime 2` (shuts down June 1, 2027), `Grok Voice Think Fast 2.0` (deprecated October 14, 2026), `Grok Voice` (superseded 1st-gen), and `AssemblyAI Voice Agent` (retires February 1, 2027).
