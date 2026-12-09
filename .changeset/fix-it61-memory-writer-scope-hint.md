---
"@memberjunction/integration-test-suite": patch
---

Align `IT: Memory Writer` prompt template and `agent-memory-guards` (`IT61` `MG3`) test harness on `scopeHint` (matching `MemoryWriteRequest.scopeHint`) instead of `scope`, so agent-scoped writes preserve `UserID = null` cleanly without collapsing into user-scoped notes.
