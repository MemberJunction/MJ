---
"@memberjunction/core": minor
"@memberjunction/ai": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/integration-test-suite": minor
---

Add Google's Gemini Decision 2 (`gemini-decision-2`, released 2026-12-15) to `metadata/ai-models/.gemini-decision-models.json`.

It is a `Decision` model at `PowerRank` 62, served by the existing `GeminiDecision` driver through the same Gemini Decisions API as Gemini Decision 1, so no code change is needed. It has a Google Model Developer row, one Google Inference Provider row (`APIName` `gemini-decision-2`, 262,144 input tokens), and an `Active` Realtime cost row at $0.10 per million input tokens and $0 output, the same price as Gemini Decision 1. It reads text, images, audio, video and PDFs. Its question, option and level limits are Gemini Decision 1's, because both models use the same API. It has no OpenRouter route yet, and MJ holds no calibration for it.

It is not bound to `Default Decision`. Like the other unbound decision models, it joins that prompt's power-matched fallback list, after Gemini Decision 1 (distance 5 from the target rank 57, against Gemini Decision 1's 4), so routing for existing hosts does not change. The `GeminiDecision` driver comments and the Gemini, Providers and Core READMEs now name both models, and the Gemini README's stale note that MJ sends Gemini decisions text only is corrected: media goes through `DecisionParams.Media`.
