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

Add scheduled background sync for inbound-capable Unified Inbox accounts (Outlook, shared mailboxes, Microsoft Teams, Gmail, MJ Collaboration, and Agent Inboxes) with nine guarded SQL Server & PostgreSQL atomic lease, transactional write-fencing, bookkeeping, episode-fenced reauth notification claiming, reconnect reset, and revision-checked config stored procedures; strict per-owner/authorized-principal isolation; resumable Gmail and Teams pagination; bounded concurrency with jitter/backoff/Retry-After cooldown preservation; stage-tracked ingestion crash recovery; open-browser quiet coexistence with server-enforced automatic foreground fallback; Chief of Staff overnight briefing action (`Get Inbox Briefing Summary`); and fail-closed per-account `Work Surface Poll` overlap deduplication.
