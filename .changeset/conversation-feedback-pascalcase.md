---
"@memberjunction/ng-explorer-core": patch
---

Rename the `FeedbackRow` members exported from the Conversation Feedback resource to PascalCase (`RatingID`, `Rating`, `Comments`, `CreatedAt`, `RaterName`, `RaterEmail`, `ConversationDetailID`, `ConversationID`, `ConversationName`, `MessageText`, `MessageSnippet`, `MessageRole`, `AgentID`, `AgentName`), matching the `ListConversationDetailFeedback` query's columns. This clears the 14 `naming-conventions` errors that fail `check:standards` on `next` and on every pull request.
