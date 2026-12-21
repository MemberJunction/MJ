---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-gemini": minor
---

Add Google's Gemini Helium (`gemini-helium`, released December 18, 2026) to `metadata/ai-models/.ai-models.json`.

- LLM model at `PowerRank` 27, `SpeedRank` 12, `CostRank` 7, with `PriorVersionID` referencing `Gemini 4 Hydrogen`.
- Adds Google (`GeminiLLM`: `gemini-helium`, priority 1), Vertex AI (`VertexLLM`: `gemini-helium`, priority 1), OpenRouter (`OpenRouterLLM`: `google/gemini-helium`, priority 50), and Antigravity CLI (`AntigravityHarnessLLM`: `gemini-helium`, priority 0) vendor bindings with `1,048,576` max input tokens, `65,536` max output tokens, `Any, JSON` response formats, `SupportsEffortLevel: true`, and `SupportsStreaming: true`.
- Adds Google and Vertex AI Realtime token cost rows at \$1.50/1M input, \$7.50/1M output, and \$0.075/1M cache read.
- Verified `gemini-helium` responds directly via `generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent` (including `thinkingConfig: { thinkingLevel: "LOW" }`).
