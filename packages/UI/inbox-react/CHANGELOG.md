# @memberjunction/inbox-react

## 6.3.0-edge.8

### Minor Changes

- 424f1c8: Inbox Wave 3.5 pre-build hotfixes:
  - Split forked/forwarded email side-branches (`::branch:<hash>`) deterministically across Exchange/Outlook and Gmail so dropped-recipient private forwards never merge with full group threads, while stripping branch suffixes on upstream reply dispatch and isolating branch recipients.
  - Add `Files.Read.All` to Microsoft 365 delegated OAuth defaults, allowlist, catalog, and metadata for OneDrive/SharePoint inline previews, updating the fallback prompt and Enterprise Deployment Guide.
  - Expand Document Preview Pane (`⤢`) to 100% of the reading workspace with `Back to Split View` (`⤡`) and `Esc` collapse-first behavior.
  - Anchor Server Undo toasts bottom-left with zero overlap, add an inline `Undo` button inside Queued message status banners, and cap wide-screen chat streams to a left-aligned 960px reading lane while keeping email full-width.
  - Auto-scroll and highlight `⌘K` deep-linked `?thread=<id>` rows in the thread list, fetching off-page threads and clearing conflicting custom/unread filters when needed.
- 05c4a9f: Introduce the Unified Inbox v3 Core Primitive schema (11 new tables + additive outbox claim/send-auth migration `V202612250200` with paired SQL Server and PostgreSQL migrations), generated entities and RO-3 operation bases, multi-`To` delivery support on communication providers (`@memberjunction/communication-types`, `MSGraphProvider`, `LocalJsonCommunicationProvider`), disk-backed multi-source JSON fixtures across Email, Calendar, Slack, and Teams with in-memory overlay vs. atomic disk write-back modes and Loom continuous-append helpers (`AppendLocalJsonItems`, `.chunks/*.json`, `.append.ndjson`) in `@memberjunction/communication-engine`, `@memberjunction/inbox-server` (4 plugin registries, multi-source `LocalJsonMultiSourceInboxProvider` with per-source capabilities and bidirectional `ApplyAction` write-back, 3-tier monotonic governance engine, Compose/Reply/Forward, `AudienceHash` TOCTOU guardrail, Server Undo Outbox with atomic DB claim & MJServer startup dispatcher, content-bound single-use approvals, deterministic rules, T0 HMAC `TextQuoteAnchor` linking with keyset pagination & live RLS/FLS checks, `PrivateLink` vs. CRLF-safe redacted `SharedSnapshot` promotions, swappable fast AI triage & draft services, 24 RO-3 operations including `Inbox.PreviewAudience`, `Inbox.SetStarred`, `Inbox.SendDraft`, and `Inbox.ListSnapshotsForRecord`, and 7 governance-enforced Actions), strict textbook `L0 -> L5` `Inbox` UI stack (`@memberjunction/inbox-core` L0 headless engines & semantic `--mj-*` CSS + L1 Vanilla DOM controllers, `@memberjunction/inbox-react` L1R React 19 wrappers + live `Inbox` tab in `@memberjunction/react-display-showcase`, `@memberjunction/ng-inbox` L1A Angular wrappers mounting the exact same L1 DOM controllers, `@memberjunction/ng-inbox-workspace` L3A RO-3 connected workspace & `<mj-inbox-record-timeline>`, and `InboxDashboardResourceComponent` L4A Explorer app with default-install persistent top-right icon via `metadata/applications/.inbox-application.json`), dedicated Unified Inbox v3 Integration Test World & deterministic live-DB integration suite, declarative metadata (channel types with local fixture seeded inactive, entity resolvers, promotion sinks, categories, default org governance policy, prompts, polymorphic FK, RLS filters, permissions, `Inbox Management` AI skill), and skill-only attachment to `Chief of Staff`.

### Patch Changes

- acba28a: Add sleek thread list attachment paperclip count badges (`📎 N`, strictly hidden when 0) and a first-class built-in `Attachments` view & `HasAttachmentsOnly` quick filter across `inbox-server`, `inbox-core`, `inbox-react`, `ng-inbox`, `ng-inbox-workspace`, and `ng-dashboards`. `InboxService.ListThreads` and `InboxService.GetViewCounts` batch-compute non-inline `AttachmentCount` and authoritative independent `Attachments` view counts under caller RLS/FLS without N+1 queries, and `InboxEngine` caches attachment-filtered slices cleanly without zeroing other view badges.
- 4ac72bb: Add metadata-driven outbound file attachments (button + drag-and-drop) to both Compose and thread Reply/Forward composers, a dynamic From/Account provider selector in Compose, provider-scoped smart recipient autocomplete (`Inbox.SearchRecipients`), and remove the duplicate floating Queued toast notification in favor of the inline Queued Undo card.
- 5ac2250: Add strictly sandboxed HTML and formatted Markdown attachment previews with a Preview | Source toggle across Inbox L0–L5 and React wrappers, reuse a shared L2 Connected Account OAuth dialog directly inside Unified Inbox, and upgrade the post-connect binding step to surface both Applications (with Unified Inbox channel toggles) and AI Agents.
- Updated dependencies [143d79a]
- Updated dependencies [62d2b48]
- Updated dependencies [5148e7d]
- Updated dependencies [d8be849]
- Updated dependencies [e46f23a]
- Updated dependencies [07374c4]
- Updated dependencies [7b2fb89]
- Updated dependencies [68bc425]
- Updated dependencies [0e177fd]
- Updated dependencies [3e3aceb]
- Updated dependencies [acba28a]
- Updated dependencies [4ac72bb]
- Updated dependencies [6a2990d]
- Updated dependencies [eb48f51]
- Updated dependencies [6c0dde4]
- Updated dependencies [5b4b46c]
- Updated dependencies [5ac2250]
- Updated dependencies [c31fdd7]
- Updated dependencies [34471cd]
- Updated dependencies [0b517b5]
- Updated dependencies [85cfe54]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [9ce862f]
- Updated dependencies [74d8174]
- Updated dependencies [eb9c69d]
- Updated dependencies [66701e9]
- Updated dependencies [247b8ba]
- Updated dependencies [05c4a9f]
  - @memberjunction/inbox-core@6.3.0-edge.8
