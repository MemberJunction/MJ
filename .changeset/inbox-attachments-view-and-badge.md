---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-react": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/ng-dashboards": patch
---

Add sleek thread list attachment paperclip count badges (`📎 N`, strictly hidden when 0) and a first-class built-in `Attachments` view & `HasAttachmentsOnly` quick filter across `inbox-server`, `inbox-core`, `inbox-react`, `ng-inbox`, `ng-inbox-workspace`, and `ng-dashboards`. `InboxService.ListThreads` and `InboxService.GetViewCounts` batch-compute non-inline `AttachmentCount` and authoritative independent `Attachments` view counts under caller RLS/FLS without N+1 queries, and `InboxEngine` caches attachment-filtered slices cleanly without zeroing other view badges.
