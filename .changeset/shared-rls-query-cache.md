---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/integration-test-suite": patch
---

Share `RunQuery` cache slots across callers whose effective row-level security posture matches, using a lazy-loaded live-catalog view dependency and policy graph on SQL Server and PostgreSQL, fail-closed posture verification, live cache-leak fixes (Record Changes, Enrichment, audit on hit, pre-cache `ServerParameters`/`TimeZone`, fail-closed column filter, narrowed-caller guards), and server-side wiring of `Query.CacheEnabled` / `Query.CacheTTLMinutes`.

**Behavior note:** Saved queries with `CacheEnabled = 1` (and no `CacheValidationSQL`) now automatically cache results on server-side `RunQuery` calls for `CacheTTLMinutes` (defaulting to 5 minutes when blank), unless the caller passes `CacheLocal: false`. Cache hits return the full `RunQueryResult` shape with mutable cloned rows; write-then-read freshness within the TTL window follows standard TTL semantics (invalidated on query definition edits).
