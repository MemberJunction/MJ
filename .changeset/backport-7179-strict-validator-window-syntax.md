---
"@memberjunction/sql-parser": patch
---

The strict read-only validator reads GROUPING SETS and PostgreSQL window and CTE syntax (an expression list in `PARTITION BY`, `[NOT] MATERIALIZED`, a refined named window, `FILTER (WHERE …) OVER`), so valid ad-hoc SQL is no longer refused as unparseable. Backport of #7179.
