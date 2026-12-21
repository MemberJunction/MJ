---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ai": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/ai-vertex": minor
"@memberjunction/ai-openai": minor
"@memberjunction/ai-inception": minor
"@memberjunction/ai-azure": minor
"@memberjunction/ai-groq": minor
"@memberjunction/ai-anthropic": minor
"@memberjunction/ai-bedrock": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-agents": minor
---

Record model thinking/reasoning tokens separately across AI prompt runs and agent runs (`TokensThinking`, `TokensThinkingRollup`, and `TotalThinkingTokensUsed`).

- Adds optional `ModelUsage.thinkingTokens?: number` (left `undefined` when unreported so unreported stays distinguishable from an explicit `0`), documented as a **subset** of `completionTokens` (not added to `totalTokens` or `cost`).
- Extracts reported thinking/reasoning token counts in both non-streaming and streaming paths across Gemini, Vertex (inherited), OpenAI (and inheriting gateways), Inception, Azure, Groq, Anthropic, and Bedrock.
- Persists `TokensThinking` / `TokensThinkingRollup` on `MJ: AI Prompt Runs` (including consolidated parallel parents) and rolls up `TotalThinkingTokensUsed` on `MJ: AI Agent Runs`, preserving `null` when no child run reported thinking tokens separately. Related to #6807.
