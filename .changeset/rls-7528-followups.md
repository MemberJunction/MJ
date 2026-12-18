---
"@memberjunction/core": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/server": minor
"@memberjunction/sqlserver-dataprovider": minor
"@memberjunction/postgresql-dataprovider": minor
"@memberjunction/cli": minor
"@memberjunction/integration-test-suite": minor
---

Native RLS follow-ups (#7528):

- MJAPI no longer starts with only a warning when RLS is off (`mode: 'off'`) and its login cannot read the policy catalog. In that state it cannot confirm that no policies remain, and if any do, ordinary queries silently return 0 rows. It now refuses unless `rlsEnforcement.strictStartupCheck: false` is set explicitly. With stamping off the check inspects every schema that holds entities, not only the enforced ones, so a leftover policy in a custom schema is not missed.
- `mj sync push` refuses, instead of warning and continuing, when it cannot run the RLS login check because the MetadataSync configuration fails to load or lacks `dbHost`, `dbDatabase` or `dbUsername`.
- The SQL Server provider registers the RLS-aware `pool.query()` executor for `ExtendConnectionPoolWithQuery()` when its module loads, not only in `Config()`, so `pool.query()` no longer throws when it is called before any provider has been configured.
- On PostgreSQL, a login is reported as an elevated (table-owner) login only when it owns a table that row security protects (RLS enabled or an MJ `pol_rls_*` policy) or an MJ view-layer RLS wrapper view. Owning an unrelated table or view no longer makes MJAPI refuse to start.
- The Magic Link Baseline role's permissions on `MJ: Workspaces`, `MJ: User Favorites` and `MJ: Workspace Items` are now limited to the visitor's own rows. Before, an anonymous visitor could list every workspace. Anonymous visitors all share one Anonymous user, so Workspace Items (new filter `Magic Link: Own Workspace Items`) and User Favorites (new filter `Magic Link: Own Non-Anonymous Rows by UserID`) give them no rows; named magic-link users keep their own. `AllowCaching` is off for Workspace Items and User Favorites, as it already was for Workspaces.
- The startup-check unit tests moved from MJServer, where they ran against the built provider, into GenericDatabaseProvider and SQLServerDataProvider.
- IT02 (`runquery-cache`): the ambient-user permission check moves out of Q22 into its own check, Q23. Q23 reports a skip, instead of passing silently, when the role-less fixture user is missing, and it asserts the actual permission-refusal message rather than treating any thrown error as a denial.
