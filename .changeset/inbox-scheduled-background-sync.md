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

Add scheduled background sync for inbound-capable Unified Inbox accounts (Outlook, shared mailboxes, Microsoft Teams, Gmail, MJ Collaboration, and Agent Inboxes) with seven guarded SQL Server & PostgreSQL atomic lease/bookkeeping/reauth/config stored procedures, strict per-owner/authorized-principal isolation, bounded concurrency with jitter/backoff/Retry-After cooldown preservation, durable once-only re-authentication alerting and reconnect self-healing, full crash-recovery ingestion replay, open-browser quiet coexistence, Chief of Staff overnight briefing action (`Get Inbox Briefing Summary`), and per-account `Work Surface Poll` overlap deduplication.
