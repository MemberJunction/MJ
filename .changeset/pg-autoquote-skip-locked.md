---
"@memberjunction/sql-dialect": patch
---

Leave the contextual pair `SKIP LOCKED` unquoted in `AutoQuotePostgreSQLIdentifiers` so PostgreSQL row-locking clauses such as `FOR UPDATE SKIP LOCKED` are not rewritten to `FOR UPDATE "SKIP" LOCKED`, while keeping standalone, mixed-case, dot-qualified, and comment-separated `SKIP` and `Locked` identifiers quoted.
