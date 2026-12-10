---
"@memberjunction/global": patch
"@memberjunction/core": patch
"@memberjunction/core-entities": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/installer": patch
"@memberjunction/metadata-sync": patch
"@memberjunction/server": patch
"@memberjunction/cli": patch
---

Harden Native Row-Level Security (RLS) runtime isolation, startup checks, installer roles, and SQL Server pool hygiene (#7528, #7509):

> **Breaking Upgrade Note for Existing Installations:** MJAPI now **refuses startup** under strict RLS startup checks (`rlsEnforcement.mode = 'sensitive'` [default] or `'all'`) whenever its runtime database login holds `db_owner`, `sysadmin`, or PostgreSQL `SUPERUSER` privileges (`HasElevatedDDLPrivilege`), and **always refuses startup** (even with `strictStartupCheck: false`) when active `sp_rls_*` / `pol_rls_*` policies exist while `rlsEnforcement.mode` is `'off'`. Existing installations configured under legacy `DEPLOYMENT.md` instructions that granted `db_owner` to `MJ_Connect` MUST transition `MJ_Connect` to least-privilege grants (`db_datareader` + `db_datawriter` + `cdp_UI` + `GRANT EXECUTE` + `GRANT VIEW DEFINITION ON SCHEMA::[__mj]`, never `db_owner` or `mj_rls_bypass`) or explicitly run `mj rls reconcile --mode off` before booting with `rlsEnforcement.mode: 'off'`.

- **Caller-scoped `RunQuery` caching (`@memberjunction/core`, `@memberjunction/generic-database-provider`):** Unify caller identity resolution (`RLSSessionContext.ResolveExecutionUser`, never falling back to privileged `CurrentUser`) and unify the shared row-scoped query predicate across `ProviderBase.RunQuery` (`CacheLocal` / Redis), `runExternalQueryWithCache`, and lazy `queryResultCacheSlot` so row-scoped queries stay isolated per caller while non-row-scoped queries (e.g. config lookups) preserve shared cache hits.
- **`ArtifactMetadataEngine` server cache isolation (`@memberjunction/core-entities`):** Bypass process-global `_artifactCache`, `_versionCache`, and `_versionsByArtifact` memoization on server `Database` providers while preserving client `Network` caching (including explicit `Network` provider overrides).
- **Startup fail-closed RLS guards (`@memberjunction/generic-database-provider`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/server`):** Refuse MJAPI startup unconditionally (even when `strictStartupCheck` is `false`) whenever live DB RLS policies exist while session stamping is disabled, and detect SQL Server `db_owner`/`sysadmin` and PostgreSQL `SUPERUSER` privileges via `HasElevatedDDLPrivilege` (fatal under `strictStartupCheck: true`, loud warning when `false`).
- **SQL Server pool cleanliness & raw pool guard (`@memberjunction/sqlserver-dataprovider`, `@memberjunction/server`, `@memberjunction/cli`, `@memberjunction/global`):** Pin physical connections on non-transactional batches when hygiene pinning applies, evict any timed-out/cancelled held connection (`wasStamped` or not), clear all 11 `mj.*` `SESSION_CONTEXT` keys on stamped batch failure before returning to the pool, inherit RLS stamping in `ExecuteSQLBatchStatic`, consolidate `RegisterPoolQueryExecutor` to a single registration and storage slot, and enforce `RawSqlPoolCompliance.test.ts` (including `pool.query()` and direct `mssql` `Request` imports) in `check:guards`.
- **`RunView` / Native RLS parity & fail-closed token hygiene (`@memberjunction/core`, `@memberjunction/generic-database-provider`):** Align anonymous magic-link/widget-guest resolution (`ResolveRLSScopeResourceID`) without breaking unfiltered lookup entities, collapse unresolved inline/unquoted `{{User*}}` tokens for fail-closed users to `(1=0)`, and verify parity across standard, `Deny`+`Exempt`, lookup, and anonymous callers.
- **CLI & installer hardening (`@memberjunction/cli`, `@memberjunction/metadata-sync`, `@memberjunction/installer`):** Share `BuildMetadataSyncSqlServerPoolConfig` so `mj sync push` checks `LoadMJConfig().dbUsername` (#7509) with identical TLS/named-instance settings and surfaces guard connection errors loudly, apply strict hostname suffix validation in `IsAzureSqlHostName`, reset PostgreSQL `row_security` session state between migrations on pooled managed-host connections (`WrapPostgresProviderForSessionReset`), grant `mj_rls_bypass` to `MJ_CodeGen` and least-privilege grants including `VIEW DEFINITION ON SCHEMA::[__mj]` (never `db_owner`) to `MJ_Connect` in `DatabaseProvisionPhase`, and align SQL Server `SESSION_CONTEXT`/RLS documentation.
