---
"@memberjunction/sqlglot-ts": patch
"@memberjunction/sql-converter": patch
"@memberjunction/cli": patch
---

Harden the PostgreSQL migration converter toolchain across both the split/AST (`mj_postgres.py`, `MJPostgresTranspiler`, `MigrationConverter`) and legacy rule-based (`SQLConverter` rules) paths:

- Translate `SWITCHOFFSET`, clamp `DATETIME2` / `DATETIMEOFFSET` precision to PostgreSQL's 6-digit limit (mapping `CAST(... AS DATETIME2)` to naive `TIMESTAMP`), and rewrite matching-base `DATEADD`/`DATEDIFF` truncation idioms to `date_trunc(...)` (#7675).
- Preserve column types and multi-word PostgreSQL types in legacy `AlterTableRule` `ALTER COLUMN`, add dependent-view drop preludes for `ALTER COLUMN ... TYPE` / `DROP COLUMN`, and separate adjacent semicolon-less `ALTER TABLE` statements (#5539, #6252, #3345).
- Capture and restore dependent views, dependent functions/procedures, and view/routine grants around `ViewRule` `42P16` `CASCADE` rebuilds, and emit `RAISE WARNING` diagnostics on `CASCADE` routine drops (#5835).
- Add configurable `--transpile-timeout` CLI flags on `mj migrate convert` and `mj migrate rebake` plus `MJ_SQLGLOT_TIMEOUT_MS` environment override (#5363).
- Replace polynomial-ReDoS regexes in `ProcedureToFunctionRule`, `TriggerRule`, `TypeResolver`, and `mj_postgres.py` with linear scans (#6479).
- Protect string literals from SQL type replacement via `TransformCodeOnly`, harden `DECLARE` + bare `IF` blocks, support `IF COL_LENGTH` + `sys.default_constraints` sequences, and align Open App schema registration literals with PostgreSQL case folding (#5567).
- Make constraint catalog lookups case-insensitive, emit dual-case `DROP CONSTRAINT IF EXISTS` for mixed-case baseline constraints, and recover gracefully on missing entities during `--bake-codegen` / `rebake` (#6252).
- Emit visible `sp_refreshview` warnings in split `.pg.sql` output, guard dependent `SET NOT NULL` after unhandled `UPDATE` statements by promoting to `needs-hand-authoring`, and unwrap `CONVERT(VARBINARY, ...)` inside `HASHBYTES` (#6538).
- Harden `AddNullsNotDistinct` for expression indexes with nested parentheses and inline column `UNIQUE`, coerce unparenthesized boolean comparisons in filtered unique index `WHERE` clauses (#5194), and preserve hand-authored `.pg.sql` files without baker markers during `rebake` (#3345).
- Update `scripts/ss-pg-view-equivalence.mjs` to discover all `migrations/v*/` eras (#5015) and add the base-view non-virtual column exposure invariant to `scripts/pg-migrate-only-invariants.sql` (#3869).
