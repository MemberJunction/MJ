---
"@memberjunction/global": patch
"@memberjunction/core": patch
"@memberjunction/core-entities": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/installer": patch
"@memberjunction/server": patch
"@memberjunction/cli": patch
---

Harden Native Row-Level Security (RLS) runtime isolation, startup checks, installer roles, and SQL Server pool hygiene (#7528, #7509):

- **Caller-scoped `RunQuery` caching (`@memberjunction/core`, `@memberjunction/generic-database-provider`):** Include canonical caller identity, sorted roles, anonymous/magic-link scope, widget-guest binding, and API-key row filters in `LocalCacheManager.GenerateRunQueryFingerprint`, `ProviderBase.RunQuery` `CacheLocal` keys, and `GenericDatabaseProvider` query cache slots so cached query rows never leak across users or Redis nodes.
- **`ArtifactMetadataEngine` server cache isolation (`@memberjunction/core-entities`):** Bypass process-global `_artifactCache`, `_versionCache`, and `_versionsByArtifact` memoization on server `Database` providers while preserving client `Network` caching.
- **Startup fail-closed RLS guards (`@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/server`):** Refuse MJAPI startup unconditionally (even when `strictStartupCheck` is `false`) whenever live DB RLS policies exist while session stamping is disabled, and detect SQL Server `db_owner`/`sysadmin` and PostgreSQL `SUPERUSER` privileges via `HasElevatedDDLPrivilege` (fatal under `strictStartupCheck: true`, loud warning when `false`).
- **SQL Server pool cleanliness & raw pool guard (`@memberjunction/sqlserver-dataprovider`, `@memberjunction/server`, `@memberjunction/cli`, `@memberjunction/global`):** Pin physical connections on stamped non-transactional batches and clear all 11 `mj.*` `SESSION_CONTEXT` keys on batch error (evicting timed-out/unrecoverable connections), inherit RLS stamping in `ExecuteSQLBatchStatic`, migrate server/CLI callers off direct `sql.Request`, and enforce `RawSqlPoolCompliance.test.ts` in `check:guards`.
- **`RunView` / Native RLS parity & anonymous scope consistency (`@memberjunction/core`, `@memberjunction/generic-database-provider`):** Align anonymous magic-link/widget-guest resolution (`ResolveRLSScopeResourceID`) and add an invariant parity test suite covering standard, `Deny`+`Exempt`, and anonymous callers.
- **CLI & installer hardening (`@memberjunction/cli`, `@memberjunction/installer`):** Check `LoadMJConfig().dbUsername` rather than `CODEGEN_DB_USERNAME` in `mj sync push` (#7509), apply strict hostname suffix validation in `IsAzureSqlHost`, reset PostgreSQL `row_security` session state between migrations on pooled managed-host connections (`WrapPostgresProviderForSessionReset`), grant `mj_rls_bypass` to `MJ_CodeGen` and least-privilege grants including `VIEW DEFINITION ON SCHEMA::[__mj]` (never `db_owner`) to `MJ_Connect` in `DatabaseProvisionPhase`, and align SQL Server `SESSION_CONTEXT`/RLS documentation.
