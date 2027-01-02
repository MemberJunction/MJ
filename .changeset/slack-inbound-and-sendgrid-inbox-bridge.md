---
"@memberjunction/inbox-server": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/server": minor
---

Implement live Slack inbound sync (`conversations.list`, `conversations.history`, `conversations.replies`, channel subscription policies, incremental per-conversation cursors, `429 Retry-After` throttling, and per-channel error isolation), add the active declarative `Slack` channel type metadata entry and include Slack in Inbox Background Sync, and bridge inbound SendGrid email webhooks in `CommsWorkQueueHandlers` through `SendGridInboxChannelProvider.IngestInboundEmail()` with Tier-0 sanitization, trust rating, quarantine suppression, strict per-owner isolation, and duplicate delivery idempotency.
