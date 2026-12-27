---
"@memberjunction/db-auto-doc": patch
---

Fix `db-auto-doc export` to resolve the target database provider once (`--provider` > `state.database.provider` > `config.database.provider` > `sqlserver`) and pass it consistently to `SQLGenerator` and `--apply`, so `--state-file` SQL exports for PostgreSQL emit `COMMENT ON` statements instead of SQL Server `sp_addextendedproperty`. Also fail fast with a clear error when `--apply` is used with `--state-file` (where no database config file is loaded).
