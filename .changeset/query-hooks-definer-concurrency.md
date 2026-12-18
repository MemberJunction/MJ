---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/generic-database-provider": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
---

Add `PreRunQuery` / `PostRunQuery` data hooks, opt-in `Query.SecurityMode` (`Invoker` | `Definer`), and bounded concurrency for batch query execution:

- **Query data hooks (`PreRunQuery` / `PostRunQuery`)**: Added to `@memberjunction/core` (`dataHooks.ts`, `ProviderBase`), `@memberjunction/generic-database-provider` (`RunQueriesWithCacheCheck`), and `@memberjunction/server` (`BaseServerMiddleware` and middleware registration). `PreRunQuery` runs before cache fingerprinting and execution so server middleware can enforce tenant access and populate `params.ServerParameters`; `PostRunQuery` runs on both cache misses and cache hits without mutating cached rows.
- **Approved Query `SecurityMode` (`Invoker` | `Definer`)**: Added `Query.SecurityMode` column (default `'Invoker'`) with SQL Server and PostgreSQL migrations and regenerated entity/GraphQL/form metadata. Opting into `'Definer'` requires `Queries: Approve`, is fingerprinted in `ComputeQueryFingerprintAsync` (preserving existing `'Invoker'` fingerprints unchanged), and applies only when `SecurityMode = 'Definer'`, `Status = 'Approved'`, explicit `MJ: Query Permissions` exist, and the caller holds a permitted role. Dynamic SQL (Finding 809), server-only entities (Decision A50), magic-link restrictions, disabled alternate base views, Record Changes filtering, and caller hooks remain unconditionally enforced.
- **Bounded batch query concurrency**: Added `RunWithConcurrency` in `@memberjunction/core` and wired `databaseSettings.maxConcurrentBatchQueries` (default `5`) through `ProviderConfigDataBase.MaxConcurrentBatchQueries` to `GenericDatabaseProvider.InternalRunQueries` and `RunQueriesWithCacheCheck`.
