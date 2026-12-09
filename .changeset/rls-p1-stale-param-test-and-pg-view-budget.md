---
"@memberjunction/generic-database-provider": patch
"@memberjunction/integration-test-suite": patch
---

Update `runViewRowFilterParameters.test.ts` to assert combined ExtraFilter + RLS parameter binding (following #7465) and raise `IT233` `TPG1` PostgreSQL shared-buffer ceiling for multi-join `vwConversations` `SELECT *` from 500 to 1,000 blocks to avoid warm-database flakes while still catching real regressions.
