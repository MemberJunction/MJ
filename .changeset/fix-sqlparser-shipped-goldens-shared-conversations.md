---
"@memberjunction/sql-parser": patch
---

Refresh the shipped legacy-golden snapshots for the three conversation queries (`get-conversation-complete`, `get-conversation-artifacts-map`, `get-conversation-artifacts-for-agent`, SQL Server and PostgreSQL) whose SQL changed in #7563. Test-only; parser output on every unchanged corpus entry is identical.
