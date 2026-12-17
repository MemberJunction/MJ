---
"@memberjunction/sql-parser": patch
"@memberjunction/core": patch
"@memberjunction/query-processor": patch
"@memberjunction/server": patch
---

The strict read-only SQL check now accepts `GROUP BY GROUPING SETS` (SQL Server and PostgreSQL) and, on PostgreSQL, `WITH … AS [NOT] MATERIALIZED`, `FILTER (WHERE …) OVER …`, expressions in a window's `PARTITION BY` (in `OVER (…)` or a `WINDOW` clause) and a window refining a named one, so ad-hoc, data-context and Test SQL that use them are no longer refused as unparseable. The `sqlBoolean` filter and boolean query parameters now read `true` / `false` / `1` / `0`, as values or text in any case, and refuse any other value instead of guessing; blank text counts as a value not given, so a boolean parameter's template default applies.
