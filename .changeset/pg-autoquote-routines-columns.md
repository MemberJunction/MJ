---
"@memberjunction/sql-dialect": patch
---

Add `ROUTINE_SCHEMA`, `ROUTINE_NAME`, `ROUTINE_TYPE`, `PARAMETERS`, `PARAMETER_NAME`, `PARAMETER_MODE`, `SPECIFIC_SCHEMA`, and `SPECIFIC_NAME` to `PostgreSQLQuotingKeywords` so `AutoQuotePostgreSQLIdentifiers` leaves CodeGen's `INFORMATION_SCHEMA.ROUTINES` and `INFORMATION_SCHEMA.PARAMETERS` catalog queries unquoted on PostgreSQL (fixes `seedLegacyHierarchyConfiguration` failing with `column "ROUTINE_SCHEMA" does not exist` and `pruneSupportsProtectedFieldNames` failing to probe `spDeleteUnneededEntityFields` parameters during CodeGen on PostgreSQL).
