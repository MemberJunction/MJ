---
"@memberjunction/ai-agents": patch
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

Implement relational MJ: AI Agent Note Sources lineage (Consolidated From and Supersedes) with legacy DerivedFromNoteIDs fallback, Two-Lane Canon/Dynamic selection, and 5-tier `<memory_policy>` precedence in AgentContextInjector, with unit tests and IT200 deterministic integration checks.

- Canonical note promotion is server-only for now (scope under review as finding 41, awaiting ruling): `MJAIAgentNoteEntityServer` ignores client-supplied `IsCanonical` / approval stamps, and clears the canonical stamps when a canonical note's material fields (`Note`, `Type`, agent/user/company, primary and secondary scopes) change.
- `ResolverBase` always loads the stored row for `MJ: AI Agent Notes`, so client-supplied old values cannot hide those edits.
- The memory manager annotates, rather than revokes, adapter-approved canonical notes that a same-scope merge would otherwise retire.
- The Dynamic lane boosts recent `Provisional` notes only when they belong to the current conversation or user (`GetNotesParams.conversationId`).
