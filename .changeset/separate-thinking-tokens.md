---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ai": minor
"@memberjunction/ai-gemini": minor
"@memberjunction/ai-vertex": minor
"@memberjunction/ai-openai": minor
"@memberjunction/ai-openrouter": minor
"@memberjunction/ai-inception": minor
"@memberjunction/ai-azure": minor
"@memberjunction/ai-groq": minor
"@memberjunction/ai-cerebras": minor
"@memberjunction/ai-anthropic": minor
"@memberjunction/ai-bedrock": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-reranker": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-agent-harness": minor
---

Record model thinking/reasoning tokens separately across AI prompt runs and agent runs (`TokensThinking`, `TokensThinkingRollup`, and `TotalThinkingTokensUsed`).

- Adds optional `ModelUsage.thinkingTokens?: number` (left `undefined` when unreported so unreported stays distinguishable from an explicit `0`), documented as a **subset** of `completionTokens` (not added to `totalTokens` or `cost`).
- Extracts reported thinking/reasoning token counts in both non-streaming and streaming paths across Gemini, Vertex (inherited), OpenAI (and inheriting gateways including OpenRouter), Inception, Azure, Groq, Cerebras, Anthropic (`usage.output_tokens_details.thinking_tokens`), and Bedrock (`usage.output_tokens_details.thinking_tokens`).
- Persists `TokensThinking` / `TokensThinkingRollup` on `MJ: AI Prompt Runs` (including validation retries, consolidated parallel parents, parallel child leaves, decision/media runners, reranker rollups, and harness turns) and rolls up `TotalThinkingTokensUsed` on `MJ: AI Agent Runs`, preserving `null` when no child run reported thinking tokens separately. Related to #6807.
