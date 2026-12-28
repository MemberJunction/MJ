---
"@memberjunction/integration-test-suite": patch
---

Allow expected PostgreSQL-only skips for SQL-Server-specific mutation checks (`content-vectorization.CV9`/`CV10`, `transaction-groups-batched.TGB1`–`TGB5`) when the nightly deterministic tier runs with `RUN_MUTATION_TESTS=1`.
