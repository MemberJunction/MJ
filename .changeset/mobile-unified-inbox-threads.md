---
"@memberjunction/mobile-app": patch
---

Upgrade Mobile Inbox to automatically load real Unified Inbox threads (`MJ: Inbox Threads`, `Status = 'Open' AND DeletionState = 'Active'`, ordered by `LastMessageAt DESC`) when installed on the connected tenant, add a mobile Thread Detail view reading `MJ: Inbox Messages` with quick Reply (`Inbox.QueueReply` / `Inbox.ReplyToThread` / `Inbox.SendMessage`), Mark Read, and Archive actions, and provide an `Inbox | Notifications` segmented toggle with graceful fallback to `MJ: User Notifications` on tenants without Unified Inbox.
