---
"@memberjunction/codegen-lib": patch
---

Add DB-free unit tests and live PostgreSQL integration tests verifying `ManageMetadataBase.uuidLit()` (`CAST('<uuid>' AS uuid)`) and `PostgreSQLCodeGenProvider.quoteSQLForExecution` across all `INSERT ... SELECT` and `INSERT ... VALUES` callers, and wire the PostgreSQL integration test into the PostgreSQL deterministic integration CI workflow.
