---
"@memberjunction/sql-parser": patch
---

The strict read-only validator reads GROUPING SETS, PostgreSQL window and CTE syntax (an expression list in `PARTITION BY`, `[NOT] MATERIALIZED`, a refined named window, `FILTER (WHERE …) OVER`), `FOR JSON` subqueries, PostgreSQL aggregate `ORDER BY` and bare `AT` aliases, so valid ad-hoc SQL is no longer refused as unparseable. The grammar-gap rewrites are hardened against unterminated literals, token gluing and non-aggregate calls, and text holding an unterminated string, quoted identifier, block comment or dollar quote is refused before parsing. Backport of #7179 and the strict-validator fixes in #7501.
