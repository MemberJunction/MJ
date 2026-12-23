---
"@memberjunction/sql-parser": patch
---

Refuse `U&"..."` identifiers whose `UESCAPE` literal is not one character in the SQL function and object checks, as PostgreSQL does, and read `UESCAPE` dollar-quoted literals with any tag the lexer accepts.
