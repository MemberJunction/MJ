---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/ai": minor
"@memberjunction/ai-openai": minor
"@memberjunction/aiengine": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add the metadata-driven `OpenAICompatibleLLM` driver inside `@memberjunction/ai-openai` (with `LLM.OpenAICompatible` configuration schema in `@memberjunction/ai`, `MJ: Credentials` + per-vendor `APIKeyEnvSuffix` resolution in `@memberjunction/ai-prompts` and `@memberjunction/aiengine`), and onboard **SubQ Savant 1.5** (`subq-savant-1.5`, 4M-token context window) under the `Subquadratic` vendor as its first metadata-driven user.
