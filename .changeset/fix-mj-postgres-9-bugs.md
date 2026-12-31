---
"@memberjunction/core": patch
"@memberjunction/sql-dialect": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlglot-ts": patch
"@memberjunction/sql-converter": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/split-tests": patch
"@memberjunction/task-graph": patch
"@memberjunction/server": patch
"@memberjunction/cli": patch
---

Fix nine PostgreSQL runtime, migration-converter, CodeGen, workspace, and durable-execution bugs while maintaining full SQL Server parity:

- **PG-BUG-01 (`SqlLogger` & `PostgreSQLDialect`)**: Use dialect-aware `sql-formatter` (`postgresql` vs `tsql`), comment/string-aware T-SQL `BEGIN`/`END` post-processing, collision-free placeholder masking, and lexically sound `EscapeFlywayStringInterpolation` for dollar-quoted scalar strings and `DO`/`AS` bodies.
- **PG-BUG-02 & PG-BUG-09 (`SQLConverter`, `SQLGlotTS`, `MJCLI`)**: Emit quoted schema creation headers when converting `--split --schema <app>`, preserve `${flyway:defaultSchema}`, add scope- and schema-aware `BOOLEAN` `1`/`0` literal coercion across `INSERT ... SELECT`, `UNION`/`EXCEPT`/`INTERSECT`, `UPDATE`/`DELETE` joins, `ISNULL`/`COALESCE`, CTEs, correlated subqueries, and incremental cross-file DDL delta tracking without future-migration leakage.
- **PG-BUG-03, PG-BUG-04 & PG-BUG-08 (`CodeGenLib`)**: Preserve `AllowsNull = false` on virtual entity primary keys and soft PKs, recognize materialized views (`relkind IN ('v','m')`), harden case-insensitive/escaped `excludeTables`/`excludeSchemas` matching, detect base views missing newly-added physical table columns on PostgreSQL (`relkind = 'r'`), honor `baseViewExcludedFields` with `extraBaseTableColumns`, and keep `EntityField` sequence aligned after `ALTER TABLE ADD COLUMN`.
- **PG-BUG-05 (`MJCLI` `dev-workspace`)**: Respect `0.x` semver compatibility lines, prune excluded-importer and family-shadowed transitive subgraphs in both pnpm and npm lockfiles, and lift same-line resolutions within voting members so direct overrides never downgrade required transitive exports.
- **PG-BUG-06 (`SplitTests`, `MJCore`)**: Persist `SplitTestEngine.RecordExposure` events when `MJ: Engagement Events` sets `AllowCreateAPI = false` through full `BaseEntity.Save()` via a database-provider-only `AllowServerInternalCreate` / `AllowServerInternalUpdate` gate (keeping external GraphQL `AllowCreateAPI = false` closed), preserving Deny-wins role `CanCreate` + API-key scope, Create FLS suppression, Create RLS, validation, hooks, least-privilege stored procedures (`spUpdateSplitTestAssignment` + `spCreateEngagementEvent`), `RecordChange` audit history, transaction-scoped advisory/applock serialization, and post-commit privacy scrubbing.
- **PG-BUG-07 (`MJExplorer`)**: Declare direct `decimal.js` and `react-aria` dependencies in `packages/MJExplorer/package.json` for strict pnpm workspaces.
- **PG-PARITY-01 (`MJCore`, `TaskGraph`, `MJServer`)**: Enable `TaskGraphDispatcher` and `MJServerWorkQueueProviderSource` on PostgreSQL via `CreateIndependentInstance` / `ReleaseIndependentInstance`, drain nested transactions on release, serialize/drain task heartbeats, release failed execution providers before acquiring failure providers, guard `Stop()` during startup/recovery, and duck-type `mssql.ConnectionPool`.
