---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/integration-test-suite": patch
---

Share `RunQuery` cache slots across callers whose effective row-level security posture matches, using a live-catalog view dependency and policy graph on SQL Server and PostgreSQL, fail-closed posture verification, live cache-leak fixes (Record Changes, Enrichment, audit on hit, pre-cache `ServerParameters`/`TimeZone`, fail-closed column filter, narrowed-caller guards), and server-side wiring of `Query.CacheEnabled` / `Query.CacheTTLMinutes`.
