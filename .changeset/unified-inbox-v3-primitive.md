---
"@memberjunction/actions": minor
"@memberjunction/actions-base": minor
"@memberjunction/ai-agents": minor
"@memberjunction/codegen-lib": minor
"@memberjunction/communication-engine": minor
"@memberjunction/communication-ms-graph": minor
"@memberjunction/communication-types": minor
"@memberjunction/core": minor
"@memberjunction/core-actions": minor
"@memberjunction/core-entities": minor
"@memberjunction/inbox-core": minor
"@memberjunction/inbox-react": minor
"@memberjunction/inbox-server": minor
"@memberjunction/ng-bootstrap": minor
"@memberjunction/ng-bootstrap-lite": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/ng-explorer-core": minor
"@memberjunction/ng-inbox": minor
"@memberjunction/ng-inbox-workspace": minor
"@memberjunction/record-preview-core": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/testing-integration": minor
---

Introduce the Unified Inbox v3 Core Primitive schema (11 new tables + additive outbox claim/send-auth migration `V202612250200` with paired SQL Server and PostgreSQL migrations), generated entities and RO-3 operation bases, multi-`To` delivery support on communication providers (`@memberjunction/communication-types`, `MSGraphProvider`, `LocalJsonCommunicationProvider`), disk-backed multi-source JSON fixtures across Email, Calendar, Slack, and Teams with in-memory overlay vs. atomic disk write-back modes and Loom continuous-append helpers (`AppendLocalJsonItems`, `.chunks/*.json`, `.append.ndjson`) in `@memberjunction/communication-engine`, `@memberjunction/inbox-server` (4 plugin registries, multi-source `LocalJsonMultiSourceInboxProvider` with per-source capabilities and bidirectional `ApplyAction` write-back, 3-tier monotonic governance engine, Compose/Reply/Forward, `AudienceHash` TOCTOU guardrail, Server Undo Outbox with atomic DB claim & MJServer startup dispatcher, content-bound single-use approvals, deterministic rules, T0 HMAC `TextQuoteAnchor` linking with keyset pagination & live RLS/FLS checks, `PrivateLink` vs. CRLF-safe redacted `SharedSnapshot` promotions, swappable fast AI triage & draft services, 24 RO-3 operations including `Inbox.PreviewAudience`, `Inbox.SetStarred`, `Inbox.SendDraft`, and `Inbox.ListSnapshotsForRecord`, and 7 governance-enforced Actions), strict textbook `L0 -> L5` `Inbox` UI stack (`@memberjunction/inbox-core` L0 headless engines & semantic `--mj-*` CSS + L1 Vanilla DOM controllers, `@memberjunction/inbox-react` L1R React 19 wrappers + live `Inbox` tab in `@memberjunction/react-display-showcase`, `@memberjunction/ng-inbox` L1A Angular wrappers mounting the exact same L1 DOM controllers, `@memberjunction/ng-inbox-workspace` L3A RO-3 connected workspace & `<mj-inbox-record-timeline>`, and `InboxDashboardResourceComponent` L4A Explorer app with default-install persistent top-right icon via `metadata/applications/.inbox-application.json`), dedicated Unified Inbox v3 Integration Test World & deterministic live-DB integration suite, declarative metadata (channel types with local fixture seeded inactive, entity resolvers, promotion sinks, categories, default org governance policy, prompts, polymorphic FK, RLS filters, permissions, `Inbox Management` AI skill), and skill-only attachment to `Chief of Staff`.
