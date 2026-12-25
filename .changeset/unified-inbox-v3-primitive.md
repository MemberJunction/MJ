---
"@memberjunction/actions": minor
"@memberjunction/actions-base": minor
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/inbox-server": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Introduce the Unified Inbox v3 Core Primitive schema (11 new tables with paired SQL Server and PostgreSQL migrations baked via `pg-migrate-v2`), generated entities and RO-3 operation bases, `@memberjunction/inbox-server` (4 plugin registries, 3-tier monotonic governance engine, Compose/Reply/Forward, `AudienceHash` TOCTOU guardrail, 10s Server Undo Outbox, deterministic rules, T0 HMAC `TextQuoteAnchor` linking with live RLS/FLS checks, `PrivateLink` vs. redacted `SharedSnapshot` promotions, swappable fast AI triage & draft services, 20 RO-3 operations, and 7 governance-enforced Actions), declarative metadata (channel types, entity resolvers, promotion sinks, categories, default org governance policy, prompts, polymorphic FK, RLS filters, permissions, `Inbox Management` AI skill), and skill-only attachment to `Chief of Staff`.
