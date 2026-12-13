---
"@memberjunction/core": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/server": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/cli": minor
---

Native RLS follow-ups (#7528):

- MJAPI no longer starts with only a warning when RLS is off (`mode: 'off'`) and its login cannot read the policy catalog. In that state it cannot confirm that no policies remain, and if any do, ordinary queries silently return 0 rows. It now refuses unless `rlsEnforcement.strictStartupCheck: false` is set explicitly.
- `mj sync push` refuses, instead of warning and continuing, when it cannot run the RLS login check because the MetadataSync configuration is missing or lacks `dbHost`, `dbDatabase` or `dbUsername`.
- The SQL Server provider registers the RLS-aware `pool.query()` executor for `ExtendConnectionPoolWithQuery()` when its module loads, not only in `Config()`, so `pool.query()` no longer throws when it is called before any provider has been configured.
- On PostgreSQL, a login is reported as an elevated (table-owner) login only when it owns a table that row security protects (RLS enabled or an MJ `pol_rls_*` policy). Owning an unrelated table no longer makes MJAPI refuse to start.
- The Magic Link Baseline role's permissions on `MJ: Workspaces`, `MJ: User Favorites` and `MJ: Workspace Items` are now limited to the visitor's own rows (new filter `Magic Link: Own Workspace Items`). Before, an anonymous visitor could list every workspace.
- The startup-check unit tests moved from MJServer, where they ran against the built provider, into GenericDatabaseProvider and SQLServerDataProvider.
