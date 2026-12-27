---
"@memberjunction/sql-dialect": patch
---

Add `ROUTINE_SCHEMA`, `ROUTINE_NAME`, and `ROUTINE_TYPE` to `PostgreSQLQuotingKeywords` so `AutoQuotePostgreSQLIdentifiers` leaves `INFORMATION_SCHEMA.ROUTINES` columns unquoted on PostgreSQL (fixes `seedLegacyHierarchyConfiguration` failing with `column "ROUTINE_SCHEMA" does not exist` during CodeGen on PostgreSQL).
