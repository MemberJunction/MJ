---
"@memberjunction/core-actions": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/server": patch
---

Fix Microsoft Teams connected chat Graph `/me/joinedTeams` (`$top`) and `/me/chats` (`$filter`) HTTP 400 errors, decouple Teams/non-mailbox delegated OAuth connect & token resolution and capability reports from `EmailChannelMode='SendAsAgent'` / `UtilityMailboxesOnly` mailbox gates, improve redacted Graph API error diagnostics, and prevent unchanged agent payload artifacts (including reordered JSON keys) from creating duplicate `ConversationDetailArtifact` links or re-rendering identical cards on subsequent chat turns.
