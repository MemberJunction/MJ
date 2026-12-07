---
"@memberjunction/core": patch
"@memberjunction/sql-dialect": patch
"@memberjunction/sql-parser": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/server": patch
"@memberjunction/scheduling-engine": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/a2aserver": patch
"@memberjunction/component-registry-server": patch
---

Add the Wave 2a native database Row-Level Security (RLS) session identity stamping substrate and dual-database proof slice (switched off by default via `GenericDatabaseProvider.EnableRLSSessionStamping = false`).

- **`@memberjunction/core`**: Add canonical 8-key `RLS_SESSION_KEYS`, `BuildRLSSessionStamp`, fail-closed `EMPTY_RLS_SESSION_STAMP`, `RLSSessionContext` singleton, internal Symbol-keyed `MarkInternalRLSSessionStampSkip` / `GetInternalRLSSessionStampSkipMode`, System-user isolation for process-global metadata/engine cache loads (`ProviderBase.GetAllMetadata`, `ReadRemoteMetadataTimestamps`, `reloadScopedMetadata`, `BaseEngine.Load`/`LoadSingleConfig`), and ALS user binding on `DatabaseProviderBase.Save`/`Delete` when called outside an ambient request scope.
- **`@memberjunction/generic-database-provider`**: Install `NodeAsyncRLSIdentityTracker` (`AsyncLocalStorage`-backed) on `RLSSessionContext`, add opt-in `EnableRLSSessionStamping` (default `false`), `LogUnstampedRLSStatements`, and `OnUnstampedRLSStatement`, bind `UserCache` (with cold-boot role resolution via `WellKnownUserSource`) and `DatabaseWellKnownUserSource` to explicit System identity, and preserve ambient RLS identity across `RunAfterCommit` / `ScheduleAfterCommit` (`RunDetached`) callbacks.
- **`@memberjunction/sqlserver-dataprovider`**: Add same-batch parameterized `sp_set_session_context` stamping (`NVARCHAR(4000)`, `@read_only = 0`) with `IsSQLServerBatchFirstDDL` protection, `ApplySQLServerSessionStampForSkipMode` (wiping all 8 keys on non-DDL / `'clear-only'` skipped statements), per-request `ConfigureFromGlobalSync` and `ExecuteSQLWithPool` inheritance, and user-identifying fail-closed diagnostics when `mj.role_ids` exceeds the 4,000-character (~108-role) `sql_variant` ceiling.
- **`@memberjunction/postgresql-dataprovider`**: Add folded 1-RTT `BEGIN [READ ONLY]; SELECT set_config(..., true);` transaction-local 8-key stamping for single statements, ambient transactions, `DescribeStatement`, and amortized `ExecuteSQLBatch` calls; add `IsPostgreSQLNonTransactionalDDL` guard; propagate stamping config in `ConfigureFromGlobalSync`; forward optional `providerToUse` in `Config` and `ConfigWithSharedPool`.
- **`@memberjunction/server`, `@memberjunction/scheduling-engine`, `@memberjunction/ai-agents`, `@memberjunction/ai-mcp-server`, `@memberjunction/a2aserver`, `@memberjunction/component-registry-server`**: Bind authenticated HTTP, GraphQL WebSocket/subscription, per-request/read-only providers, scheduled jobs (`StartPolling`, poll ticks, `ExecuteScheduledJobs`, `ExecuteScheduledJob`), `BaseAgent.Execute`, MCP tools, A2A server, and Component Registry routes into `RLSSessionContext.Instance.RunWithUser(...)`, and route `MJServer`'s PostgreSQL `ExecuteSQLWithPool` compatibility shim through `PostgreSQLDataProvider.ExecuteSQL` when stamping is enabled.
- **`@memberjunction/sql-dialect` & `@memberjunction/sql-parser`**: Block unseparated T-SQL `REVERT`/`SETUSER` statements and decode PostgreSQL `U&"..."` / `UESCAPE` Unicode-escaped identifiers in `FindForbiddenFunctionCalls`.
- **Docs & Integration Tests**: Add `guides/NATIVE_RLS_GUIDE.md`, `plans/complete/chief-of-staff-home-thread/wave-2a-proof-slice-results.md`, and live dual-DB integration suite `IT217 - Native RLS Proof Slice` (`NRP1`–`NRP10`).
