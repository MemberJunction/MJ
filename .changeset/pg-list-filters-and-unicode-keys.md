---
"@memberjunction/core": patch
"@memberjunction/sql-dialect": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/ai-vector-sync": patch
"@memberjunction/ai-vector-dupe": patch
"@memberjunction/ng-list-detail-grid": patch
---

List membership filters and Unicode key literals now run cleanly on both SQL Server and PostgreSQL:

- `ListMembershipFilter` accepts an entity's key field list (`EntityInfo.PrimaryKeys`): single keys keep the `IN` form with `RecordID` cast to the key's type, and composite keys build `CONCAT('F1|', [F1], '||', 'F2|', [F2]) IN (SELECT RecordID ...)` instead of T-SQL `+` and `NVARCHAR(MAX)`. List detail grid, vector sync, and duplicate record detector (which now reads the configured core schema instead of `__mj`) all use it.
- `BuildUserViewRunExclusionSQL` quotes identifiers and GUID literals and casts `RecordID` through the provider's dialect.
- `MapTSQLCastTypesForPostgreSQL` maps `CAST(... AS uniqueidentifier)` to `CAST(... AS uuid)` in PostgreSQL client clauses (with `'UUID'` added to `REWRITE_WORDS` so `assertTransformAddsNoCode` accepts it) and in `ClientClauseScreen`.
- `PostgreSQLDeliberatelyUnquotedWords` formalizes the deliberately unquoted non-reserved words as data (excluding `SHARE`, which is in `PostgreSQLQuotingKeywords` for `FOR SHARE`) with test coverage.
- Key lookups (`RenderPrimaryKeyLiteral`, `RenderKeyValueLiteral`, soft-link dependency queries, IS-A sibling Record Change reads, `CompositeKey.ToWhereClause` with optional entity, and `SearchEntity` permission re-reads) apply `UnicodePrefix` (`N'…'`) for `nchar`/`nvarchar` keys on SQL Server, while PostgreSQL suppresses `KeyLiteralUnicodePrefix` and strips T-SQL `N'…'` prefixes at the string-literal span level in `TransformExternalSQLClause`.
