---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/search-engine": minor
"@memberjunction/server": minor
---

Extract the 3 remaining core server-side hardcoded LLM system prompts into governed `metadata/prompts/` records executed via `AIPromptRunner`:

- `Search OpenAI Rerank Judge` (`metadata/prompts/.search-openai-rerank-judge-prompt.json`) used by `OpenAIReRanker` instead of a hardcoded `SYSTEM_PROMPT` and direct `fetch` call.
- `Multi-Artifact Synthesis` (`metadata/prompts/.artifact-synthesis-prompt.json`) used by `SynthesizeArtifactFromSourcesServerOperation` (via `AIPromptRunner` for direct synthesis and `TemplateEngineServer.RenderTemplateSimple` for `@AgentHandle` runs), removing the hardcoded system prompt prose from the isomorphic `ArtifactSynthesisEngine`.
- `Integration Primary Key Inference` (`metadata/prompts/.integration-pk-inference-prompt.json`) used by `BuildIntegrationLLMPKCallback` via `AIPromptRunner` while preserving highest-`PowerRank` model selection and graceful fallback.
