---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/server-bootstrap": patch
---

Add generic, provider-capability-driven Message Reactions for MJ Unified Inbox (`InboxReactionCapabilities` contract, `BaseInboxChannelProvider.GetReactionCapabilities` / `AddMessageReaction` / `RemoveMessageReaction`, Microsoft 365 Outlook Email 6-emoji reactions with Graph `reactions[]` / `OwnerReactionType` syncing and graceful 400/403/404 handling, Microsoft Teams chat & channel reactions, Slack `reactions.add`/`reactions.remove`, Native MJ Collaboration unrestricted reactions, Gmail/unsupported fail-closed behavior, server-side capability validation, hydration of per-provider capabilities, and generic UI reaction bar/picker with inline rollback error notices).
