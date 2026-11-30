---
"@memberjunction/ai-agents": patch
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

Implement relational MJ: AI Agent Note Sources lineage (Consolidated From and Supersedes) with legacy DerivedFromNoteIDs fallback, Two-Lane Canon/Dynamic selection, and 5-tier `<memory_policy>` precedence in AgentContextInjector, with unit tests and IT200 deterministic integration checks.

- D54: before wave 5 only server code inside the promotion operation may set or clear `IsCanonical`: `MJAIAgentNoteEntityServer` refuses client writes to `IsCanonical` and the approval stamps, and clears the canonical stamps when a canonical note's material fields (`Note`, `Type`, agent/user/company, primary and secondary scopes) change. The note adapter treats an unflagged note as not a Canon member, whatever its status.
- `ResolverBase` always loads the stored row for `MJ: AI Agent Notes`, so client-supplied old values cannot hide those edits.
- The memory manager annotates, rather than revokes, adapter-approved canonical notes that a same-scope merge would otherwise retire.
- The Dynamic lane boosts recent `Provisional` notes only when they were created for the current user, or come from the current conversation when the caller passes `GetNotesParams.conversationId` (the agent run path passes the user only, so it fails closed to the user match).
- Automated memory maintenance never retires an adapter-approved canonical note: contradiction resolution refuses a decision naming any note outside the compared pair and skips a canonical revoke target, and expiry and the legacy cleanup agent skip approved canonical notes (`canonical-note-protection.ts`).
