---
"@memberjunction/core": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-agent-manager": minor
"@memberjunction/database-designer-core": minor
"@memberjunction/core-actions": minor
"@memberjunction/templates": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/predictive-studio": minor
---

Extract 10 P1 runtime prompt/directive/judge sites (12 `MJ: AI Prompts` records and Nunjucks `.template.md` files, including `OutputExample` JSON for `Content Pipeline - Answer Eval Pairwise Judge`) into declarative `metadata/prompts/` with a shared synchronous `AIEngine` lookup/render helper (`RenderMetadataPromptTemplate` / `ResolveActivePromptTemplate`), minimal DB-less fallbacks, and byte-for-byte parity unit tests. Four architecturally constrained items (`ai-bridge-base`, `ai-bridge-server`, `ai-openai`, and Layer-1 `computer-use` default header) are documented as intentionally deferred.
