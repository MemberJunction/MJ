---
"@memberjunction/core": minor
---

AI model metadata refresh (weekly research run, 2026-12-08)

Changes to `metadata/ai-models/.ai-models.json` and `metadata/ai-vendors/.ai-vendors.json`:

- **GLM 5.4 (new):** Z.AI's flagship model. Its pay-as-you-go API opened on 2026-12-02. Adds a Z.AI
  route (`glm-5.4`, 1M input / 128K output) and an OpenRouter route (`z-ai/glm-5.4`). Z.AI cost row:
  $1.40/$4.40 per 1M tokens, cache read $0.26.
- **MiniMax-M4 (new):** MiniMax's flagship model, released 2026-12-03. Adds a MiniMax route
  (`MiniMax-M4`, 1M context / 131,072 output) and an OpenRouter route (`minimax/minimax-m4`).
  MiniMax cost row: $0.80/$3.10 per 1M tokens, cache read $0.05.
- **Amazon Ergo 1.0 (new):** Amazon's first open-weight model, released 2026-12-01. Adds an Amazon
  Bedrock route (`global.amazon.ergo-1.0`, 1M context / 131,072 output) with
  `SupportsNativeToolCalling: false` on the route, because the BedrockLLM driver cannot send tools.
  Cost row: $1/$3 per 1M tokens on the Global route, cache read $0.03, cache write $1.25.
- **Amazon (new vendor):** adds a Model Developer attribution row for Ergo.
- **GPT 5, GPT 5-mini, o3:** step 1 of the OpenAI retirement scheduled for 2026-12-11. Each OpenAI
  route is now `Deprecated`. The cost rows are not changed yet: the GPT-5 rows already carry
  `EndedAt: 2026-12-11`. Azure and OpenRouter routes are not affected.
- **GPT 5-nano:** the OpenAI route stays `Active`, because the deterministic integration tier pins it
  (prompt-eval-harness PE4 and the IT prompt fixtures). The description now records the pending
  2026-12-11 shutdown.

Full findings are in `reports/ai-model-research/2026-12-08-weekly-report.md`.
