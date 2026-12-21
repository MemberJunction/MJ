---
"@memberjunction/sql-parser": patch
---

Handle four PostgreSQL constructs in `StrictFragmentValidator.ValidateReadOnlyStatement` and report clearer refusal reasons (#7602):

- Quote bare `dual`-prefixed identifiers in PostgreSQL table positions so `node-sql-parser` does not read them as Oracle `DUAL`.
- Rewrite SQL-standard `SUBSTRING(x FROM ... [FOR ...])` forms to comma arguments so columns and subqueries are still walked.
- Parenthesize unparenthesized nested `JOIN ... JOIN ... ON ... ON` clauses and walk `type: 'tables'` FROM groups in `CollectReads`.
- Restrict PostgreSQL CTE quoting-ambiguity detection to unqualified FROM/JOIN table-position tokens so quoted column aliases (e.g. `AS "A"`) no longer shadow CTE names.
- Prefix strict validator refusal reasons with their refusal kind and include line/column (and unexpected token when reported) on `Unparseable` failures.
