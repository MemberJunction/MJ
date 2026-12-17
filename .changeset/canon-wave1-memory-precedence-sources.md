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
- Automated memory maintenance never retires an adapter-approved canonical note. `RetireAgentNoteAsync` (`canonical-note-protection.ts`) is the only code in the package that sets a note to `Archived` or `Revoked`: it loads the row, checks the loaded row with the `MJ: AI Agent Notes` canon member adapter, and only then changes the status and saves; a load or check that throws refuses. Contradiction resolution, consolidation, expiry, decay, stale-reference pruning, hardening dedupe, merge revocation and the legacy cleanup agent all go through it, and a source-scan test fails if any other code assigns those statuses to a note. Contradiction resolution also refuses a decision naming any note outside the compared pair, and when the revoke target loads as an approved canonical note it flags the pair for a person instead. Candidate lists drop approved canonical notes before their row caps, so they cannot crowd out other expirations.
