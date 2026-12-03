---
"@memberjunction/core": patch
"@memberjunction/sql-dialect": patch
"@memberjunction/sql-parser": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/server": patch
---

Add the Wave 2a native database Row-Level Security (RLS) session identity stamping substrate and dual-database proof slice (switched off by default via `GenericDatabaseProvider.EnableRLSSessionStamping = false`).

- **`@memberjunction/core`**: Add canonical 8-key `RLS_SESSION_KEYS`, `BuildRLSSessionStamp`, fail-closed `EMPTY_RLS_SESSION_STAMP`, `RLSSessionContext` singleton, and `ExecuteSQLOptions.skipRLSSessionStamp`.
- **`@memberjunction/generic-database-provider`**: Install `NodeAsyncRLSIdentityTracker` (`AsyncLocalStorage`-backed) on `RLSSessionContext` and add opt-in `EnableRLSSessionStamping` (default `false`), `LogUnstampedRLSStatements`, and `OnUnstampedRLSStatement`.
- **`@memberjunction/sqlserver-dataprovider`**: Add same-batch parameterized `sp_set_session_context` stamping (`NVARCHAR(4000)`, `@read_only = 0`) with `IsSQLServerBatchFirstDDL` protection.
- **`@memberjunction/postgresql-dataprovider`**: Add transaction-local single-round-trip 8-key `SELECT set_config(..., true)` stamping for single statements, ambient transactions, `DescribeStatement`, and amortized `ExecuteSQLBatch` calls; forward optional `providerToUse` in `Config` and `ConfigWithSharedPool`.
- **`@memberjunction/server`**: Bind authenticated HTTP and GraphQL WebSocket/subscription requests into `RLSSessionContext.Instance.RunWithUser(...)`.
- **`@memberjunction/sql-dialect` & `@memberjunction/sql-parser`**: Block unseparated T-SQL `REVERT`/`SETUSER` statements and decode PostgreSQL `U&"..."` / `UESCAPE` Unicode-escaped identifiers in `FindForbiddenFunctionCalls`.
- **Docs & Integration Tests**: Add `guides/NATIVE_RLS_GUIDE.md`, `plans/chief-of-staff-home-thread/wave-2a-proof-slice-results.md`, and live dual-DB integration suite `IT217 - Native RLS Proof Slice` (`NRP1`–`NRP8`).
