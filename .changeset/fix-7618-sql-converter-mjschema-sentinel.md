---
"@memberjunction/sqlglot-ts": patch
"@memberjunction/sql-converter": patch
---

Protect `${mjSchema}` (exact and composed sibling-app schema qualifiers such as `${mjSchema}_BizAppsCommon`) with an AST-safe sentinel inside `mj_postgres.py` alongside `${flyway:defaultSchema}`, keeping composed column and table names double-quoted (`"__mj_CreatedAt"`), restoring sentinels before gap-snippet truncation, adding symmetrical sentinel safety-net replacement in `MigrationConverter` and `IncrementalBaker`, and updating `CastBooleanInsertValues` to tolerate double-quoted schema qualifiers and skip SQL comments containing apostrophes (#7618).
