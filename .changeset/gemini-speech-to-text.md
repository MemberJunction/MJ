---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add Google Gemini speech-to-text (`GeminiSpeechToText`) driver support in `@memberjunction/ai-gemini`, register it in the server bootstrap manifests, add active Google Gemini STT catalog models (`Gemini 3.8 Flash (Speech to Text)` and `Gemini 3.5 Flash-Lite (Speech to Text)`), and wire `Gemini 3.8 Flash (Speech to Text)` as the top-priority candidate in the `Default Speech To Text` prompt with automatic failover to Groq and OpenAI Whisper.
