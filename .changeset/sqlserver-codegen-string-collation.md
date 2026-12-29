---
"@memberjunction/codegen-lib": patch
"@memberjunction/cli": patch
---

Pin `COLLATE SQL_Latin1_General_CP1_CI_AS` on SQL Server character-family columns (`NVARCHAR`, `VARCHAR`, `NCHAR`, `CHAR`) emitted by `SQLServerCodeGenProvider` (`generateMaterializedTableSQL`, `addColumnSQL`, and `alterColumnTypeAndNullabilitySQL`) when no explicit `COLLATE` clause is already declared. This closes the remaining CodeGen gap for #6111 alongside the existing `migration-string-collation` standard and `migrations/CLAUDE.md` rule.
