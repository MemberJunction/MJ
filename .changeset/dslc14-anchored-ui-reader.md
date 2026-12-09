---
"@memberjunction/integration-test-suite": patch
"@memberjunction/sql-parser": patch
"@memberjunction/testing-integration": patch
---

Support TransactSQL multi-column `FOR JSON` / `FOR XML` scalar subqueries, PostgreSQL aggregate `ORDER BY` clauses, bare `at` identifiers, and `AT TIME ZONE '<literal>'` in `StrictFragmentValidator` grammar-gap rewrites so non-Owner callers (including ordinary `UI` users) can run shipped conversation and artifact stored queries through `RunQuery`'s relation gate. Also run DSLC14's anchored-conversation step (B3) as a seeded UI-role reader (`it-artifact-ui-reader@integration.test`), assert that its anchored conversation saves instead of silently skipping, verify the owner sees the message so the non-owner's 0-row result tests the anchor gate, and prefer `SEEDED_RLS_ENTITY` (`MJ: AI Agent Runs`) in `DiscoverRlsFixture` so adding a second `UI`-role fixture user does not divert RLS7 onto an empty table.
