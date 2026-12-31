---
"@memberjunction/integration-test-suite": patch
---

Fix all 6 remaining PostgreSQL KnownFailures (`ciphertext-cache.CT0`, `rls-isolation.RF1`, `rls-security-pentest.PT1`, `rubrics.R8`, `rubrics.R9`, `rubrics.W1`) for full SQL Server + PostgreSQL dual-DBMS parity, add dependency-ordered sharding (`--shard=K/N`) to `test-harnesses/integration.mjs`, wire sharded DB and Live-API harness tiers into both SQL Server and PostgreSQL CI lanes, and harden the Playwright E2E gate with a non-vacuity receipt check.
