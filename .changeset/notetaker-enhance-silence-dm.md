---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
---

Seed the built-in `Notetaker: Enhance Meeting Notes` AI Prompt and wire `Standard Notetaker.EnhancementPromptID` (with graceful name-lookup fallback), add a PCM16 WAV silence gate (`IsSilentPcm16Wav`) in `BaseNotetaker.FinalizeAndTranscribe` to eliminate Whisper hallucinations on silent tracks, and have `List My Connected Chat Channels` automatically honor the caller's `IncludeDirectMessages` Work Surface preference when omitted.
