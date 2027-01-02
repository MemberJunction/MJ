---
"@memberjunction/inbox-server": patch
"@memberjunction/inbox-core": patch
"@memberjunction/notifications-core": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/mobile-app": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Implement provider-capability-driven Archive, Delete, Restore, Permanent Delete, aggregated Deleted (Trash) view, and cross-provider Empty Deleted across Unified Inbox server providers (Outlook, Shared Mailbox, Gmail, SendGrid, LocalJson, Teams DMs/Channels, Slack, MJ Collaboration), L0/L1 UI controllers, Angular workspace adapter, and MobileApp. Archive and Delete actions are strictly gated by declared provider capability flags (hiding Archive on chat/channel providers like Teams DMs/Channels and Slack), and the left-rail Deleted view and Empty Deleted confirmation modal appear only when at least one connected account supports Trash / Empty Trash.
