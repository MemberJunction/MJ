---
"@memberjunction/core": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/server": patch
---

IS-A soft-delete groundwork (#6805 PR 1, #3607):
- Add ancestor soft-delete `WHERE` filters to IS-A child base views in CodeGen (shared across SQL Server and PostgreSQL via `CodeGenDatabaseProvider.buildSoftDeleteWhereClause` and `ISAParentJoinAlias`), emit PK-only `<BaseView>_IncludeDeleted` views with `SELECT` grants for view-only runtime accounts, and warn on out-of-scope or custom IS-A child views missing ancestor soft-delete filters.
- Route `includeDeleted` IS-A child discovery through `<BaseView>_IncludeDeleted` (never `BaseTable`) across SQL Server, PostgreSQL, `GraphQLDataProvider`, and `ISAEntityResolver`.
- Fix IS-A soft-delete parent/child delete behavior (soft parent with soft-deleted child, soft child under hard disjoint parent, overlapping soft parent with only soft-deleted siblings, and actionable hard-parent error message).
