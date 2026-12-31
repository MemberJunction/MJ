---
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/generic-database-provider": patch
---

Declare a planner `COST` on generated PostgreSQL `fn_rls_*_check` helper functions so the planner stops seq-scanning small RLS-protected tables (calling the helper on every row) and uses index scans instead. Bumps `RLS_RULE_HASH_FORMAT_VERSION` so `mj rls reconcile` re-applies the helper DDL.
