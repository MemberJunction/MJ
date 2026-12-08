---
"@memberjunction/ai-prompts": patch
"@memberjunction/ai-gemini": patch
---

Fix Gemini `MALFORMED_FUNCTION_CALL` / non-JSON failures on Loop agent prompts by inheriting `modelSelectionPrompt.ResponseFormat` (e.g. `'JSON'`) in `AIPromptRunner` when the executing system prompt uses `'Any'`, guarding against combining JSON mode with native tools (`NativeImplicit` in `AIPromptRunner` and `responseMimeType` + `tools` in `GeminiLLM`), and adding a single cache-preserving non-streaming recovery retry in `GeminiLLM` when a no-tools request terminates with `MALFORMED_FUNCTION_CALL` or `UNEXPECTED_TOOL_CALL`.
