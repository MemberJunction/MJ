---
"@memberjunction/sql-parser": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/server": patch
---

Handle four PostgreSQL constructs in `StrictFragmentValidator.ValidateReadOnlyStatement` and report clearer refusal reasons (#7602):

- Quote bare `dual`-prefixed identifiers in PostgreSQL table positions so `node-sql-parser` does not read them as Oracle `DUAL`.
- Rewrite SQL-standard `SUBSTRING(x FROM ... [FOR ...])` forms to comma arguments so columns and subqueries are still walked.
- Parenthesize unparenthesized nested `JOIN ... JOIN ... ON ... ON` clauses and walk `type: 'tables'` FROM groups in `CollectReads`.
- Exclude only `AS`-introduced aliases/types (when `AS` is not dot-qualified) and dot-qualified identifier parts from PostgreSQL CTE quoting-ambiguity checks so quoted column aliases (e.g. `AS "A"`) no longer shadow CTE names while ambiguous table references still fail closed.
- Prefix strict validator refusal reasons with their refusal kind and include line/column (and unexpected token when reported) on `Unparseable` failures.
- Propagate `StrictValidationResult.Reason` in `ClientClauseScreen.safeReadsOf` and `ResolverBase.strictReadOnlyStatementReads` while keeping the nested-write refusal and generic fallback when `Reason` is absent or empty.
