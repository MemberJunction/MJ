---
"@memberjunction/generic-database-provider": patch
---

Security fix in conversation access (counts). On conversations and conversation messages, `count_only` results and `TotalRowCount` count the rows the caller can read, reads are not served from the server cache, and RunView aggregates are refused for every user but the system user.
