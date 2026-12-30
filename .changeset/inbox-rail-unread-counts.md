---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-react": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/inbox-server": patch
---

Switch Unified Inbox left-rail view badges to the standard unread-focused convention: show unread thread count (`InboxUnread`) on Inbox (hidden when `0`, subtly emphasized when `> 0`, with a `"<unread> unread · <total> total"` tooltip), show active counts on Needs Reply, Snoozed, and Starred only when `> 0`, and omit noisy left-rail badges on Archive, Sent, and Attachments while preserving counts in the center list header.
