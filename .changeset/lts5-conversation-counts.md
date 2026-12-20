---
"@memberjunction/generic-database-provider": patch
---

Security fix in conversation access (counts). On conversations and conversation messages, `count_only` results and `TotalRowCount` now count only the rows the caller can read, and RunView aggregates are refused for every user but the system user.
