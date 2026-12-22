---
"@memberjunction/core-entities": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/ng-conversations": patch
---

Security fix in conversation access (view clauses). Client filters, sorts and aggregates that name the conversation or message base views directly are refused for every caller, including the system user, so server jobs that run saved views or ad-hoc SQL over these views need to read the entities with RunView instead. Conversation message search is limited to the user's conversations (owned or shared, as the conversation list shows them) and filters messages by those conversation IDs in batches. `ConversationEngine.GetVisibleConversationsFilter` returns the conversation list's filter for reuse.
