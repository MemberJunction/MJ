---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/server": patch
"@memberjunction/graphql-dataprovider": patch
"@memberjunction/interactive-component-types": patch
"@memberjunction/react-runtime": patch
"@memberjunction/ng-react": patch
"@memberjunction/react-linter": patch
"@memberjunction/viewing-core": patch
"@memberjunction/ng-data-viewer": patch
"@memberjunction/ng-query-viewer": patch
---

Add structured `OrderBy?: { Field: string; Direction: 'ASC' | 'DESC' }[]` support across `RunQueryParams`, `QueryPagingEngine` (uniform derived-table wrapping to prevent SQL Server `Msg 209` ambiguous column errors across JOINs while keeping inner row caps intact), `RenderPipeline`, `GenericDatabaseProvider` (`DescribeStatement`-backed output-column validation, uniform oracle-free FLS refusal, cache-key partitioning across all cache layers, materialized reads with `[__mj_MaterializedRowID]` tie-breaker, ad-hoc SQL, and external data sources), GraphQL (`MJServer` + rolling-deploy-safe `GraphQLDataProvider`), InteractiveComponents / React runtime / sandbox bridge / React linter, `SavedQueryDataSource` (`SupportsServerSort: true`), and Angular `<mj-query-viewer>` / `<mj-data-viewer>` server-sorted pagination.
