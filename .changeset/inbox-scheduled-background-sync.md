---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/inbox-core": minor
"@memberjunction/inbox-server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/scheduling-engine": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add scheduled background sync for inbound-capable Unified Inbox accounts (Outlook, shared mailboxes, Microsoft Teams, Gmail, MJ Collaboration, and Agent Inboxes) with ten guarded SQL Server & PostgreSQL atomic lease, transactional write-fencing, bookkeeping, claim-fenced ACID reauth notification delivery, reconnect reset, and live-anchor config stored procedures plus `TR_InboxAccount_GuardOperationalUpdate`; strict per-owner and scoped background principal isolation; resumable Gmail and Teams pagination with anchored watermarks; bounded concurrency with jitter/backoff/Retry-After cooldown preservation; explicit stage-tracked ingestion crash recovery; open-browser quiet coexistence with generated `InboxSyncAccountInput.Automatic` foreground fallback; Chief of Staff overnight briefing action (`Get Inbox Briefing Summary`); and fail-closed batched `Work Surface Poll` overlap deduplication.
