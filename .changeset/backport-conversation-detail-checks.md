---
"@memberjunction/core-entities-server": patch
"@memberjunction/core-entities": patch
"@memberjunction/ai-agents": patch
"@memberjunction/server": patch
---

Security fix in conversation message checks.

- Conversation messages (`MJ: Conversation Details`) saved or deleted on the server now go through the conversation's permission check, the same as on 6.x: the user must own the conversation or hold an `Edit` or `Owner` resource permission on it, and only the owner may set `UserRating` or `UserFeedback`. Saves with no user context are unchanged.
- A refused save or delete now records the reason in `LatestResult`.
- When the user cannot read the conversation, the check looks it up as the system user and refuses the write if it exists.
- Web-widget guest chats write the conversation and the agent's reply as the guest, while the run's own records stay with the system user. `AgentRunner.RunAgentInConversation` takes an optional `ConversationWriter` for this, and `UserPayload.ElevatedFrom` names the guest.
- Realtime sessions write the hidden artifact anchor message as the caller.
- A saved message cannot be moved to another conversation, and its `ID`, `ConversationID`, `UserRating` and `UserFeedback` cannot take their values from a transaction variable.
- The server registers the system user lookup on every database platform, so the conversation lookup also works on PostgreSQL.

Upgrade note: code that saves a conversation message as a different user from the conversation's owner now needs that user to hold an `Edit` or `Owner` permission on the conversation. This includes answering an agent request that was reassigned to another user. Code that changes `ConversationID` on an existing message, or sets one of the fields above from a transaction variable, is now refused.
