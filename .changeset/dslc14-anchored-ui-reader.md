---
"@memberjunction/integration-test-suite": patch
"@memberjunction/sql-parser": patch
"@memberjunction/testing-integration": patch
---

Support TransactSQL multi-column `FOR JSON` / `FOR XML` scalar subqueries, PostgreSQL aggregate `ORDER BY` clauses, bare `at` identifiers, and `AT TIME ZONE '<literal>'` in `StrictFragmentValidator` grammar-gap rewrites so non-Owner callers (including ordinary `UI` users) can run shipped conversation and artifact stored queries through `RunQuery`'s relation gate. `StrictFragmentValidator` now refuses text holding an unterminated string, quoted identifier, block comment or dollar quote before parsing it, on every parse path. Also run DSLC14's anchored-conversation step (B3) as a seeded UI-role reader (`it-artifact-ui-reader@integration.test`), assert that its anchored conversation saves instead of silently skipping, verify the owner sees the message so the non-owner's 0-row result tests the anchor gate, prefer `SEEDED_CACHEABLE_RLS_ENTITY` (`MJ: User Roles`) and `SEEDED_RLS_ENTITY` (`MJ: AI Agent Runs`) in `DiscoverRlsFixture`, and make `rls-isolation-client.RLS7` seed a self-cleaning row when targeting `SEEDED_RLS_ENTITY`, use a unique cold filter, and wait for the async client `RunViewCache` write to settle.
