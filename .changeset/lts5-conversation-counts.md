---
"@memberjunction/generic-database-provider": patch
"@memberjunction/core-entities-server": patch
---

Security fix in conversation access (counts). Conversation counts and pages are scoped in SQL to the conversations the caller can read, so `count_only` results and `TotalRowCount` count those rows and a grid can page through every one of them. A conversation count that was not scoped reports zero. Reads are not served from the server cache, and RunView aggregates are refused for every user but the system user.
