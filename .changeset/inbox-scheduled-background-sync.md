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

Add scheduled background sync for all Unified Inbox accounts (Outlook, shared mailboxes, Teams, Gmail, Slack, Collaboration, and Agent Inboxes) with atomic SQL Server & PostgreSQL account sync leases, strict per-owner principal isolation, bounded concurrency with jitter/backoff/Retry-After handling, once-only re-authentication alerting with automatic reset on reconnect, open-browser quiet coexistence, Chief of Staff overnight briefing action (`Get Inbox Briefing Summary`), and `Work Surface Poll` overlap deduplication.
