---
"@memberjunction/generic-database-provider": patch
"@memberjunction/ng-conversations": patch
---

Security fix in conversation access (view clauses). Client filters, sorts and aggregates that name the conversation or message base views directly are refused; read those entities with RunView and filter by an ID list instead. Conversation message search now filters by the conversation IDs it reads.
