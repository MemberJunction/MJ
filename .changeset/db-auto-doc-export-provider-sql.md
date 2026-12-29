---
"@memberjunction/db-auto-doc": patch
---

Fix `db-auto-doc export`, `DBAutoDocAPI.Export`, and `AnalysisOrchestrator.Execute` to resolve the target database provider through a shared helper (`--provider` / explicit option > `state.database.provider` > `config.database.provider` > `sqlserver`) and pass it consistently to `SQLGenerator`, `AdditionalSchemaInfoGenerator`, and `--apply`, so PostgreSQL SQL exports emit `COMMENT ON` statements instead of SQL Server `sp_addextendedproperty`. Also fail fast with a clear error when `--apply` is used with `--state-file` (where no database config file is loaded).
