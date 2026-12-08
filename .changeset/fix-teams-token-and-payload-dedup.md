---
"@memberjunction/core-actions": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ng-conversations": patch
---

Fix Microsoft Teams connected chat Graph `/me/joinedTeams` HTTP 400 error (remove unsupported `$top` query option), decouple Teams/non-mailbox delegated OAuth and communication capability reports from `EmailChannelMode='SendAsAgent'` utility-mailbox gating, improve redacted Graph API error diagnostics, and prevent unchanged agent payload artifacts from creating duplicate `ConversationDetailArtifact` links or re-rendering identical cards on subsequent chat turns.
