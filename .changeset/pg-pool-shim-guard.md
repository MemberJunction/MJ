---
"@memberjunction/server": patch
---

`ExtendConnectionPoolWithQuery` (now deprecated) checks `pool instanceof sql.ConnectionPool` and leaves non-mssql pools (such as the PostgreSQL compatibility pool) unchanged instead of overwriting their `query` method. Removed an unused `mssql` import from `FileCategoryResolver` and added regression tests ensuring hand-written resolvers do not import `mssql` or instantiate `sql.Request` directly.
