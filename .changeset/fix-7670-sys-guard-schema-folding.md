---
"@memberjunction/sqlglot-ts": patch
---

Resolve catalog-guard schema names in `mj_postgres.py` via PostgreSQL's `to_regnamespace()` and DDL-aligned `to_regclass()` quoting across all six guard sites (`sys.columns`, `sys.indexes`, `sys.objects`, `sys.tables`, routine DCL, and table/view DCL) so unquoted macro-composed schemas (such as `${mjSchema}_BizAppsCommon`) fold to lowercase consistently with DDL while literal mixed-case schemas (such as `[__mj_UDT]`) remain double-quoted and case-preserved (#7670).
