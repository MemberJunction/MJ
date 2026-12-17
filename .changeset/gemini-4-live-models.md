---
"@memberjunction/ai-gemini": minor
"@memberjunction/ai-realtime-client": minor
"@memberjunction/core": minor
---

Add Gemini 4 Live (`gemini-4-live`) to the AI model catalog, and make the Gemini Live driver follow what the model accepts at the session's thinking level. The profile table gets a `gemini-4-live` row whose BLOCKING tools and idle signal depend on its thinking level (BLOCKING is refused above minimal thinking, where only `interactionStatus` IDLE means idle). A model id now takes a row only for its own id or a version of it, so `gemini-4-live-translate` no longer inherits `gemini-4-live`'s facts. A model with no row no longer sends `enableAffectiveDialog`, and `proactiveAudio: false` is never sent, since every current model closes the setup on both. Gemini 4 Live gets the Puck, Charon, Kore, Fenrir and Aoede voice personas (not Ben, which Google refuses on this model). Gemini 4 Live Translate is not added: it ignores tools and text input, so it cannot serve a voice agent. A server-bridged session on a model whose idle signal is `interactionStatus` (Gemini 4 Live above minimal thinking, 3.8 Live Extended Thinking) now holds the turn at `turnComplete` + `IN_PROGRESS` and ends it at `IDLE`, as the browser client does, instead of releasing queued sends while Google is still working.
