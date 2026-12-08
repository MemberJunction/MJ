---
"@memberjunction/ai-prompts": patch
"@memberjunction/ai-gemini": patch
"@memberjunction/ai-groq": patch
"@memberjunction/ai-openai": patch
"@memberjunction/ai-openrouter": patch
---

Fix Gemini `MALFORMED_FUNCTION_CALL` / non-JSON failures on Loop agent prompts by inheriting `modelSelectionPrompt.ResponseFormat` (e.g. `'JSON'`) in `AIPromptRunner` when the executing system prompt uses `'Any'`, guarding against combining JSON/structured response formats with native tools (`NativeImplicit` in `AIPromptRunner`, `responseMimeType`/`responseSchema`/`responseJsonSchema` + `tools` in `GeminiLLM`, and `response_format` + `tools` in `GroqLLM` and `OpenRouterLLM` via `OpenAILLM.SupportsResponseFormatWithTools`), and adding a single cache-preserving non-streaming recovery retry in `GeminiLLM` when a no-tools request terminates with `MALFORMED_FUNCTION_CALL` or `UNEXPECTED_TOOL_CALL`.
