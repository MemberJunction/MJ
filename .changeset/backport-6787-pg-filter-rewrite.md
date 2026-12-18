---
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/global": patch
---

Security fix in PostgreSQL filter handling (#6787).

- The PostgreSQL provider rewrites client filter and order clauses (field-name quoting, bracket identifiers, date functions, boolean literals) in code only. String literals, `E''` and dollar-quoted strings, quoted identifiers and comments stay as written.
- It refuses a clause that PostgreSQL cannot read, or whose rewritten code words are not the original code words in the same order (apart from the words the rewrites add). A filter or order clause that only worked by accident before may now be refused.

- `ScanSQLForScreening` in `@memberjunction/global` now also returns the list of tokens it read (`Tokens`), which the provider uses for the boolean rewrite.
