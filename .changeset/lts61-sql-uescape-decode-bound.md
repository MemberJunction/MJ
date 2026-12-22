---
"@memberjunction/sql-parser": patch
"@memberjunction/sql-dialect": patch
---

Refuse `U&"..."` identifiers whose `UESCAPE` literal is not one character in SQL function checks, as PostgreSQL does, read `UESCAPE` dollar-quoted literals with any tag the lexer accepts, and add set_config and set_session_authorization to the PostgreSQL function list.
