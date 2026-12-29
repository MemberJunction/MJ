---
"@memberjunction/sql-converter": minor
"@memberjunction/sqlglot-ts": minor
---

`mj migrate convert --split` converts `sp_updateextendedproperty` to `COMMENT ON`, like `sp_addextendedproperty`. Before, a migration that only updated descriptions became an empty "no DDL to translate" marker, and the updates in any other migration were reported as unhandled.
