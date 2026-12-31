---
"@memberjunction/codegen-lib": patch
---

`mj migrate` and `mj codegen` no longer fail when a deadlock interrupts the row-level security step. If PostgreSQL (SQLSTATE 40P01) or SQL Server (error 1205) cancels the transaction that applies an entity's policies or its declarative access triggers, for example because autovacuum was running, the transaction is rolled back and retried up to three times. Other errors are still reported at once.
