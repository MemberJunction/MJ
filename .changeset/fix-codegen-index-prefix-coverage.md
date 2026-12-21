---
"@memberjunction/codegen-lib": patch
---

Align `SQLCodeGenBase` missing-index detection with the leading-key-column prefix coverage checks in SQL Server and PostgreSQL `IF NOT EXISTS` index DDL so CodeGen does not falsely force-log FK or soft-PK index scripts when an existing unfiltered, enabled, non-hypothetical index already leads with the required key columns.
