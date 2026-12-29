---
"@memberjunction/core": minor
---

AI model metadata refresh (weekly research run, 2026-12-01)

Changes to `metadata/ai-models/.ai-models.json`:

- **Claude 4.5 Sonnet:** finishes the retirement. Anthropic retired `claude-sonnet-4-5-20250929` on
  2026-11-30. The Anthropic route is now `Inactive` and its cost row is `Expired` (it already had
  `EndedAt: 2026-11-30`). The Bedrock and OpenRouter routes are unchanged.
- **GPT 4.o Image 1.5:** OpenAI shut down `gpt-image-1.5` on 2026-12-01. The OpenAI route is now
  `Inactive` and its cost row is `Expired`, with `EndedAt: 2026-12-01`. OpenAI was the model's only
  provider, so the model is now `IsActive: false`.
- **Gemini 2.5 Pro and Gemini 2.5 Flash:** Google shut down both on the Gemini API on 2026-12-01 and
  now reroutes their requests to `gemini-3.8-flash` and `gemini-3.5-flash-lite`. On each model the
  Google route is now `Inactive` and the Google cost row is `Expired`, with `EndedAt: 2026-12-01`.
  The Vertex AI and OpenRouter routes are unchanged.
- **GPT-6.2 Astra and GPT-6.2 Sol:** adds Amazon Bedrock routes (`openai.gpt-6.2-astra` and
  `openai.gpt-6.2-sol`) and cost rows priced from the AWS model cards: $8/$40 and $2/$10 per 1M
  tokens, global cross-Region pricing.

Full findings are in `reports/ai-model-research/2026-12-01-weekly-report.md`.
