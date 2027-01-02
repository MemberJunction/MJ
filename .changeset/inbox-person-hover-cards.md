---
"@memberjunction/inbox-core": patch
"@memberjunction/inbox-server": patch
"@memberjunction/ng-inbox": patch
"@memberjunction/ng-inbox-workspace": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Add Outlook/Teams-style Person Hover Cards across Unified Inbox (email senders and recipients, thread participant headers, Teams chats, Teams channel posts, and threaded replies), backed by the new `Inbox.GetPersonProfile` remote operation with fail-soft Microsoft Graph, Google People, and Slack enrichment, user-scoped TTL caching, FLS/RLS-safe MemberJunction linked record resolution, 1-click clipboard copy feedback, quick compose actions, and the reusable `<mj-person-hover-card>` Angular component.
