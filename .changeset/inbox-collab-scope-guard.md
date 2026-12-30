---
"@memberjunction/inbox-server": patch
---

Enforce strict `MJ: Conversations` `ApplicationScope` isolation in `MJCollaborationInboxProvider` and `InboxService`: exclude application-scoped (`ApplicationScope = 'Application'`), application-bound (`ApplicationScope = 'Both'` or non-null `ApplicationID`), and `SystemUser`-owned conversations during sync, and fail closed across read-through (`GetThread`, `ListThreads`, `Search`), audience resolution, reactions, draft updates, and outbound reply dispatch — including for pre-existing legacy threads — while preserving global ad-hoc shared conversations.
