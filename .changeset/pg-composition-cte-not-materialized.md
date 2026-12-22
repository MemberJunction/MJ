---
"@memberjunction/sql-dialect": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/integration-test-suite": patch
---

On PostgreSQL, a composed query (`{{query:"Category/Name"}}`) now writes each dependency's CTE as `AS NOT MATERIALIZED (`. PostgreSQL computes a CTE read more than once in full and stores it without indexes, so a saved query referenced twice (for example in a `LATERAL` join and an `EXISTS` filter) used to scan its whole table and ignore the outer query's filters. It now plans like a subquery and uses the table's indexes. A dependency that caps its rows anywhere (`LIMIT`, `OFFSET`, `FETCH`) is written `AS MATERIALIZED` instead, so every reference sees the same rows when its `ORDER BY` has ties. A dependency's own CTEs and the outer query's CTEs are unchanged, and SQL Server output is byte-for-byte the same. The new `DialectGrammar.InlineCTEKeyword` and `DialectGrammar.MaterializeCTEKeyword` facets hold the keywords (`'NOT MATERIALIZED'` and `'MATERIALIZED'` on PostgreSQL, `null` elsewhere).
