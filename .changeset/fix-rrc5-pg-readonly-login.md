---
"@memberjunction/integration-test-suite": patch
---

Use PostgreSQL `current_user` / `session_user` (instead of SQL Server `SUSER_SNAME()`) and fall back to `PG_READ_ONLY_USERNAME` on PostgreSQL when `DB_READ_ONLY_USERNAME` is unset in `runquery-rendering-client.RRC5`.
