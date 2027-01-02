# @memberjunction/inbox-react

## 6.3.0-edge.9

### Minor Changes

- b50cb91: Add dedicated Agent Inboxes section in the Unified Inbox (excluded from Combined View by default, with `?account=` URL round-trip and quarantine/provenance banners), lift the Simple My Agents Overview into L0/L1 `@memberjunction/agent-ux-core`, L1R `@memberjunction/agent-ux-react`, and L3A `@memberjunction/ng-agents` with an ultra-thin L4A Explorer host, and back overview loading, handle updates, and safety preset application with server-enforced Remotable Operations (`AgentInbox.GetAgentOverview`, `AgentInbox.UpdateAgentHandle`, `AgentInbox.ApplyPolicyPreset`).

### Patch Changes

- ad93126: Add an instance-scoped L0 `CalendarWindowCache` and smart adjacent prefetch planner to `@memberjunction/calendar-core` and wire it into the Unified Inbox Calendar workspace (`@memberjunction/inbox-core`, `@memberjunction/inbox-react`, `@memberjunction/ng-inbox`, `@memberjunction/ng-inbox-workspace`) with merged window coverage, stable event deduplication, TTL + bounded LRU eviction, per-user/account scope isolation, in-flight request deduplication, mutation invalidation, and manual toolbar refresh.
- 3ffd2a8: Upgrade Unified Inbox attachment preview tiles to render real lazily hydrated raster image thumbnails (via `IntersectionObserver` and a bounded LRU object-URL cache with deterministic `URL.revokeObjectURL` teardown), inline `<video>` and `<audio>` players with single-active playback coordination and Preview Pane expansion across L0/L1 DOM, React 19 (`L1R`), and Angular (`L1A`/`L3A`), plus magic-byte raster thumbnail verification and expanded provider support across Teams `hostedContents`, Outlook, Gmail, OneDrive/SharePoint, and LocalJson.
- f076491: Add thread list multi-select (hover/active checkboxes, Cmd/Ctrl+Click, Shift+Click range, Select All visible, Esc clear), unobtrusive Bulk Action Bar, and capability-aware cross-provider Bulk Right-Click Context Menu; reconcile stale locally-unread Microsoft Teams threads ranked past the top-25 page and treat verified outbound-newest chats as read when Graph omits or lags viewpoint; and modernize and collapse Compose/Reply formatting toolbars by default behind a sleek metadata-driven `Aa` toggle while keeping rich-text keyboard shortcuts active.
- d914fb5: Switch Unified Inbox left-rail view badges to the standard unread-focused convention: show unread thread count (`InboxUnread`) on Inbox (hidden when `0`, subtly emphasized when `> 0`, with a `"<unread> unread · <total> total"` tooltip), show active counts on Needs Reply, Snoozed, and Starred only when `> 0`, and omit noisy left-rail badges on Archive, Sent, and Attachments while preserving counts in the center list header.
- 7559c6b: Unify Unified Inbox, Calendar, and Scheduling into a single-row 3-tab Option C morphing workspace switcher (`Inbox | Calendar | Scheduling`), removing the redundant outer `.mj-inbox-mode-strip` header while preserving single-click transitions, URL query-param round-trips, and `UserInfoEngine` preference persistence. Also add adaptive density formatting in `@memberjunction/calendar-core` so short (`<= 40 min`) timed calendar cards render as a crisp single horizontal row with comfortable `64px/hour` slot heights and automatic narrow-width title priority.
- f343fae: Add Core User Calendars in Unified Inbox across Microsoft Graph, Google Calendar, and LocalJson providers with capability-gated Week/Day/Agenda views, collapsible My Day split rail, live cross-calendar meeting invite conflict detection, read-only Meeting Prep Dossier, and React/Angular L0–L4A wrappers.
- a5054b0: Consolidate Data Viewing and Unified Inbox calendars onto a single canonical L0/L1 calendar stack (`@memberjunction/calendar-core`) with thin Angular (`@memberjunction/ng-calendar`, L1A) and React 19 (`@memberjunction/calendar-react`, L1R) adapters. Multi-account Inbox features (calendar sources sidebar, mini-month, conflict indicators, RSVP actions, live current-time line, loading skeleton, and Meeting Prep Dossier drawer) are strictly prop/event-gated and disabled by default so Data Viewing surfaces remain clean and 100% backwards-compatible. Eliminates duplicated calendar engines, DOM controllers, and CSS across `@memberjunction/inbox-core`, `@memberjunction/display-core`, `@memberjunction/inbox-react`, and `@memberjunction/mobile-app`, and documents the standing Lift-and-Gate anti-reinvention rule in `guides/UI_LAYERING_GUIDE.md`.
- Updated dependencies [b50cb91]
- Updated dependencies [ad93126]
- Updated dependencies [68dde59]
- Updated dependencies [c416f75]
- Updated dependencies [222197a]
- Updated dependencies [3ffd2a8]
- Updated dependencies [f60591d]
- Updated dependencies [f076491]
- Updated dependencies [d914fb5]
- Updated dependencies [e2e3f20]
- Updated dependencies [7559c6b]
- Updated dependencies [f343fae]
- Updated dependencies [345e3d8]
- Updated dependencies [84c62db]
- Updated dependencies [a5054b0]
  - @memberjunction/inbox-core@6.3.0-edge.9
  - @memberjunction/calendar-core@6.3.0-edge.9
  - @memberjunction/calendar-react@6.3.0-edge.9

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
