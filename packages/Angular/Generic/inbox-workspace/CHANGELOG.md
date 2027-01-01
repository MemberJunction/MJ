# @memberjunction/ng-inbox-workspace

## 6.3.0-edge.9

### Minor Changes

- b50cb91: Add dedicated Agent Inboxes section in the Unified Inbox (excluded from Combined View by default, with `?account=` URL round-trip and quarantine/provenance banners), lift the Simple My Agents Overview into L0/L1 `@memberjunction/agent-ux-core`, L1R `@memberjunction/agent-ux-react`, and L3A `@memberjunction/ng-agents` with an ultra-thin L4A Explorer host, and back overview loading, handle updates, and safety preset application with server-enforced Remotable Operations (`AgentInbox.GetAgentOverview`, `AgentInbox.UpdateAgentHandle`, `AgentInbox.ApplyPolicyPreset`).
- b09fde2: Declared (virtual) columns: an entity's `Configuration.AdditionalSchemaInfo` (or `additionalSchemaInfo.json`) can declare columns CodeGen calculates in the base view or adds to the table, and settings for existing fields.
  - Eleven junction and action entities gain a `RecordName` name field, and four entities gain an `EntityAction` name column.
  - A name field someone pinned by hand stays the name, also when an upgrade adds a declared one; CodeGen warns about it.
  - A declared column is hidden from users who may not read what it is built from, and from everyone when it reads a server-only field, or an encrypted field the API may not decrypt.
  - CodeGen applies and retracts value lists, and materializes base views, only for entities in the schemas it manages.
  - A comment that quotes a hidden declared column or is anchored to one is hidden from the same users, and a comment is refused when the server cannot read the record to check it.
  - `spDeleteUnneededEntityFields` keeps the field of every declared column until CodeGen has finished removing the column.
  - Only a metadata push may set `Entity.Configuration.AdditionalSchemaInfo`, and only CodeGen may set `EntityField.Configuration.DeclaredColumn`.
  - `GetEntityRecordNames` makes one query per entity batch and reports a failed lookup separately from "no name".
  - `baseViewExcludedFields` no longer leaves out other computed columns.
  - On PostgreSQL, user search covers a declared text column that is marked searchable, although its field has no recorded length.
  - On PostgreSQL, rewriting a base view keeps the grants and the comment a database administrator gave it.
  - Sort, date and total pickers in views no longer offer fields hidden from the user.

- 8722e04: Fix type errors in the inbox user-preference tests, and write the Pages action metadata IDs in uppercase so the CodeGen drift gate passes.
- f60591d: Add opt-in mailbox snooze folder/label mirroring (`MJ Snoozed`) across Microsoft Graph (Outlook), Gmail, and LocalJson providers with metadata-driven `SupportsSnoozeFolderMirror` capability, user preference `Inbox.MirrorSnoozeToFolder` (default `false`), durable per-message reconciliation, and deterministic integration test coverage (`IT262`).
- e2e3f20: Add scheduled background sync for inbound-capable Unified Inbox accounts (Outlook, shared mailboxes, Microsoft Teams, Gmail, MJ Collaboration, and Agent Inboxes) with ten guarded SQL Server & PostgreSQL atomic lease, transactional write-fencing, bookkeeping, claim-fenced ACID reauth notification delivery, reconnect reset, and live-anchor config stored procedures plus `TR_InboxAccount_GuardOperationalUpdate`; strict per-owner and scoped background principal isolation; resumable Gmail and Teams pagination with anchored watermarks; bounded concurrency with jitter/backoff/Retry-After cooldown preservation; explicit stage-tracked ingestion crash recovery; open-browser quiet coexistence with generated `InboxSyncAccountInput.Automatic` foreground fallback; Chief of Staff overnight briefing action (`Get Inbox Briefing Summary`); and fail-closed batched `Work Surface Poll` overlap deduplication.
- c9e096d: Add Unified Multi-Account Availability, Governed AI Agent Scheduling Actions, and MJ Pages Public & Team Booking Links (`/book/{profile}/{event}`).
  - **Dual-DB Schema & Stored Busy Projection (`migrations/v6/` + `migrations-pg/v6/*.pg.sql`)**: Introduces 7 scheduling & booking tables (`CalendarAvailabilityAccount`, `CalendarAvailabilityProjection`, `AvailabilitySchedule`, `SchedulingHostPool`, `SchedulingHostPoolMember`, `SchedulingEventType`, `SchedulingBooking`) and extends `PublicEndpoint.ResourceType` with `'Booking'`. Maintains privacy-stripped `{ StartAt, EndAt, BusyStatus }` windows across opted-in accounts (`Both` | `PublicOnly` | `OwnerOnly`) without storing or exposing event titles or attendees.
  - **L0/L1/L1R/L3A Scheduling & Booking UI (`@memberjunction/scheduling-core`, `@memberjunction/scheduling-react`, `@memberjunction/ng-inbox-workspace`, `@memberjunction/ng-dashboards`, `@memberjunction/react-display-showcase`)**: Adds DST-safe IANA timezone & interval availability math, Owner vs Colleague privacy-projected Team Scheduling Assistant inside Unified Inbox (`?view=scheduling`), and One-on-One / Collective / Round-Robin booking widget in Angular, React 19, and React Display Showcase.
  - **Governed AI Agent Scheduling Actions & Concurrency-Safe Booking Engine (`@memberjunction/inbox-server`)**: Adds `Find Unified Availability`, `Find Mutual Meeting Times`, `Schedule Calendar Invite`, and `Reschedule or Cancel Booking` actions plus 6 Inbox scheduling Remote Operations. Enforces per-host `ConsentStatus` + `PolicyRevision`, sorted transaction-scoped DB locks (`sp_getapplock` / `pg_advisory_xact_lock`), Hold-First + Risk-Based 6-digit OTP verification, two-phase host-only calendar dispatch, async conferencing fallback, and single-use HMAC-SHA256 revision-bound manage links.
  - **Public & Team Booking Edge (`@memberjunction/server`)**: Mounts pre-auth `/book/:profile/:event` SSR booking pages and `/booking/v1/*` + `/booking/page-island.js` endpoints (strictly separate from `/meet/*`), serving anonymous slot queries exclusively from Stored Busy Projection with per-request nonce CSP, rate limiting, honeypot protection, and zero-leak slot payloads.
  - **3-Layer Testing (`IT266` + `T203`)**: Adds deterministic SQL Server & PostgreSQL integration checks (Functional, Concurrency Lock Race, Cyber/AuthZ/Consent/Zero-Leak) and MJ Explorer regression test `T203`.

### Patch Changes

- ad93126: Add an instance-scoped L0 `CalendarWindowCache` and smart adjacent prefetch planner to `@memberjunction/calendar-core` and wire it into the Unified Inbox Calendar workspace (`@memberjunction/inbox-core`, `@memberjunction/inbox-react`, `@memberjunction/ng-inbox`, `@memberjunction/ng-inbox-workspace`) with merged window coverage, stable event deduplication, TTL + bounded LRU eviction, per-user/account scope isolation, in-flight request deduplication, mutation invalidation, and manual toolbar refresh.
- 68dde59: Persist all Unified Inbox and Calendar per-user UI preferences inside the strongly-typed `InboxUserSettings` JSON document stored in `MJ: User Settings` (`Inbox/UserSettings`) via `UserInfoEngine`:
  - Add `Stream` (`UnreadOnly`, `HasAttachmentsOnly`, `ActiveView`, `ActiveUserViewID`, `ChannelTypeID`), `Calendar` (`ViewMode`, `ShowMyDayRail`, `HiddenCalendarSourceIDs`, `SchedulingOpen`, `SchedulingSubView`), and `Layout.ListCollapsed` to `InboxUserSettings` and `InboxWorkspaceLayoutPrefs`, and fix `ParseInboxUserSettings` / `SerializeInboxUserSettings` so `ShowMyDayRail` and `CalendarViewMode` are no longer dropped on serialize/parse.
  - Wire every Inbox & Calendar UI toggle in `MJInboxWorkspaceController` and `MJInboxConnectedWorkspaceComponent` to persist via `UserInfoEngine` with JSON deduplication, synchronous-when-loaded hydration before initial fetch, `pagehide`/`visibilitychange`/`ngOnDestroy` flush via `FlushPendingSettings()`, explicit URL deep-link precedence, and graceful handling of stale saved IDs.
  - Delegate server-side `InboxUserSettings` parsing/serialization in `@memberjunction/inbox-server` to `@memberjunction/inbox-core` so server-side triage steering updates never strip client UI preferences.

- c416f75: Fix remaining #8601 test-type and Source guards CI failures for the edge.9 release:
  - Update `InboxAccountRow` and `InboxMessageRow` mock fixtures in `@memberjunction/ng-inbox-workspace` (`mj-inbox-workspace.dom.test.ts`) and typed mock internals in `@memberjunction/ng-dashboards` (`agent-inbox-1e-simple-my-agents.test.ts`) so `test:types` passes cleanly with zero errors.
  - Move the three `*.dom.test.ts` suites out of `__tests__/` into `src/dom/` in `@memberjunction/agent-ux-core`, `@memberjunction/filter-core`, and `@memberjunction/inbox-core` (and include `src/**/*.dom.test.ts` in `packages/UI/inbox-core/vitest.config.ts`) so `check-dom-spec-placement.mjs` passes and all DOM suites execute.
  - Add solid `.component.dom.test.ts` suites for all five new `#8601` Angular Generic components in `@memberjunction/ng-agents` (`MJAgentGuidedSetupWizardComponent`, `MJAgentRuleBuilderSimulatorComponent`, `MJAgentSetupHelperComponent`, `MJAgentSimpleOverviewComponent`, and `MJCommsTurnkeySetupComponent`), bringing the Generic DOM coverage ratchet down from 137 to 132 (within the `--max-none=134` gate).

- 222197a: Fix top-left Calendar workspace switcher pill requiring two clicks on initial transition from Inbox. Clear the active Inbox thread selection when entering Calendar mode (and restore it on return to Inbox), prevent `ApplyNavigationState` and async initial data settlement from snapping Calendar back to a thread view via `ThreadMatchesView`, keep `MJInboxConnectedWorkspaceComponent` input trackers aligned with emitted view state while skipping thread queries in Calendar mode, and clear `?thread=` query parameters for Calendar view in `InboxDashboardResourceComponent`.
- db29064: Fix Scheduling tab connected calendar availability, default profile slug derivation, and Create Booking Link form layout and bindings:
  - Automatically include active connected M365/Google calendars from `MJ: User Connected Accounts` (and active calendar `MJ: Inbox Accounts`) in Unified Availability with live privacy-stripped free/busy fallback and best-effort busy-only projection when no projection rows exist yet.
  - Prefer the user's display name (`SanitizeBookingSlug(name)`) over email local-part in `DeriveDefaultProfileSlug`.
  - Fix Duration `<select>` default selection binding (`30 minutes`), make the Create Booking Link form grid wrap cleanly without right-edge clipping, and harden Host Pool lookup/reuse and save error reporting.
- 953f32c: Remove hardcoded ICF demo fixtures from `<mj-inbox-scheduling-panel>` and wire both Unified Availability & Team Scheduler and Public & Team Booking Links (`/book`) to 100% real live MJ data via `this.ProviderToUse`, including loading skeletons, real empty states with `OpenConnectedAccountsRequested` CTA, real connected calendar discovery/enablement, colleague search with consent handling, and real `MJ: Scheduling Event Types` booking link management and live preview.
- 3ffd2a8: Upgrade Unified Inbox attachment preview tiles to render real lazily hydrated raster image thumbnails (via `IntersectionObserver` and a bounded LRU object-URL cache with deterministic `URL.revokeObjectURL` teardown), inline `<video>` and `<audio>` players with single-active playback coordination and Preview Pane expansion across L0/L1 DOM, React 19 (`L1R`), and Angular (`L1A`/`L3A`), plus magic-byte raster thumbnail verification and expanded provider support across Teams `hostedContents`, Outlook, Gmail, OneDrive/SharePoint, and LocalJson.
- f076491: Add thread list multi-select (hover/active checkboxes, Cmd/Ctrl+Click, Shift+Click range, Select All visible, Esc clear), unobtrusive Bulk Action Bar, and capability-aware cross-provider Bulk Right-Click Context Menu; reconcile stale locally-unread Microsoft Teams threads ranked past the top-25 page and treat verified outbound-newest chats as read when Graph omits or lags viewpoint; and modernize and collapse Compose/Reply formatting toolbars by default behind a sleek metadata-driven `Aa` toggle while keeping rich-text keyboard shortcuts active.
- d914fb5: Switch Unified Inbox left-rail view badges to the standard unread-focused convention: show unread thread count (`InboxUnread`) on Inbox (hidden when `0`, subtly emphasized when `> 0`, with a `"<unread> unread · <total> total"` tooltip), show active counts on Needs Reply, Snoozed, and Starred only when `> 0`, and omit noisy left-rail badges on Archive, Sent, and Attachments while preserving counts in the center list header.
- 7559c6b: Unify Unified Inbox, Calendar, and Scheduling into a single-row 3-tab Option C morphing workspace switcher (`Inbox | Calendar | Scheduling`), removing the redundant outer `.mj-inbox-mode-strip` header while preserving single-click transitions, URL query-param round-trips, and `UserInfoEngine` preference persistence. Also add adaptive density formatting in `@memberjunction/calendar-core` so short (`<= 40 min`) timed calendar cards render as a crisp single horizontal row with comfortable `64px/hour` slot heights and automatic narrow-width title priority.
- f343fae: Add Core User Calendars in Unified Inbox across Microsoft Graph, Google Calendar, and LocalJson providers with capability-gated Week/Day/Agenda views, collapsible My Day split rail, live cross-calendar meeting invite conflict detection, read-only Meeting Prep Dossier, and React/Angular L0–L4A wrappers.
- a5054b0: Consolidate Data Viewing and Unified Inbox calendars onto a single canonical L0/L1 calendar stack (`@memberjunction/calendar-core`) with thin Angular (`@memberjunction/ng-calendar`, L1A) and React 19 (`@memberjunction/calendar-react`, L1R) adapters. Multi-account Inbox features (calendar sources sidebar, mini-month, conflict indicators, RSVP actions, live current-time line, loading skeleton, and Meeting Prep Dossier drawer) are strictly prop/event-gated and disabled by default so Data Viewing surfaces remain clean and 100% backwards-compatible. Eliminates duplicated calendar engines, DOM controllers, and CSS across `@memberjunction/inbox-core`, `@memberjunction/display-core`, `@memberjunction/inbox-react`, and `@memberjunction/mobile-app`, and documents the standing Lift-and-Gate anti-reinvention rule in `guides/UI_LAYERING_GUIDE.md`.
- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [b50cb91]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [ad93126]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [c416f75]
- Updated dependencies [222197a]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [953f32c]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [3ffd2a8]
- Updated dependencies [f60591d]
- Updated dependencies [f076491]
- Updated dependencies [d914fb5]
- Updated dependencies [e2e3f20]
- Updated dependencies [7559c6b]
- Updated dependencies [f343fae]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [345e3d8]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [84c62db]
- Updated dependencies [a5054b0]
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/inbox-core@6.3.0-edge.9
  - @memberjunction/ng-inbox@6.3.0-edge.9
  - @memberjunction/calendar-core@6.3.0-edge.9
  - @memberjunction/scheduling-core@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ng-base-types@6.3.0-edge.9
  - @memberjunction/ng-connected-accounts@6.3.0-edge.9
  - @memberjunction/record-preview-core@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- e46f23a: Unified Inbox Live UX Wave 2 improvements:
  1. **Inline Markdown shortcuts & outbound HTML normalization:** Live composer shortcuts for `` `code` ``, ` ```code``` `, `**bold**`, and `*italic*` plus outbound HTML normalization (`NormalizeOutboundInboxHtml`) so code pills render cleanly in Inbox bubbles and Microsoft Teams/Outlook/Gmail recipients.
  2. **Outlook attachment metadata fix, auto-backfill & tight email height:** Fixed Microsoft Graph OData v4 `$select` to use `microsoft.graph.fileAttachment/contentId` (with base-`$select` HTTP 400 fallback, `LogError` logging, `Prefer: IdType="ImmutableId"`, Shared Mailbox attachment wiring, and automatic `AttachmentsJSON IS NULL` backfill) and eliminated excess blank vertical space at the bottom of HTML emails.
  3. **Compact queued message cards:** Removed excess shaded highlight padding and empty height on pending/undo-window email and chat cards.
  4. **Fail-closed Outlook Email reactions:** `OutlookGraphInboxProvider` and `SharedMailboxInboxProvider` now report `{ Supported: false }` for email reactions (eliminating Graph HTTP 400 `/setReaction` errors) while keeping Teams, Slack, and MJ Collaboration reactions active.
  5. **Outlook-style linger before marking read (`AutoMarkReadDelaySeconds`):** Configurable cancellable linger timer (default `2s`; `Instant`, `1s`, `2s`, `3s`, `5s`, `10s`) persisted via `UserInfoEngine` (`InboxUserSettings`).
  6. **Teams-style document thumbnail cards & slide-in side-by-side preview pane:** Upgraded attachment cards with lazy Graph DriveItem / raster thumbnails backed by a per-user `UserScopedCacheKey` LRU server cache (`Inbox.GetAttachmentContent` `Variant: 'thumbnail'`) and a resizable slide-in side-by-side document preview pane.
  7. **Sync lookback window + org governance cap:** Added per-account `SyncLookbackDays` presets (`7d`, `30d`, `90d`, `1 year`) and on-demand "Load older history" backfill across Outlook, Shared Mailbox, Teams, and Gmail, strictly clamped server-side by the new `MJ: Application Settings` key `Inbox.MaxSyncLookbackDays` (seeded default `365`).

- eb48f51: Add Extensible Inbox Triage, Declarative Provider Actions, Agent-Compiled Workflow Engine, Unified `InboxUserSettings` (`Inbox/UserSettings`), Conversational Coach lifecycle (`SimulateTriagePlan`, `ApplyTriagePlan`, `RollbackTriagePlan`, `ExplainThreadTriage`, `ExecuteProviderAction`), and L1/L2 Triage Provenance & Dry-Run Replay UI surfaces (zero DB migrations).
- 5b4b46c: Implement MJ Inbox Front Door (Phase 1 & Phase 2):
  - **Phase 1 (Deterministic Front Door & `MJ: User Views`):** Metadata-driven `ExtendedType = Email` sender matching (`DeterministicT0Resolver`, zero `bizapps-common` coupling), `$0` deterministic `<150ms` sender fact strip, docked `MJRecordPreviewCardController` cards, explicit cross-system discrepancy badges, inline sender disambiguation (`State = Confirmed` persistence), and `MJ: User Views`-backed Inbox views (`Inbox`, `Needs Reply`, `Starred`, `Snoozed`, `Archive`, `Sent`, plus custom Filter Builder / Smart Filters under Advanced).
  - **Phase 2 (User-Scoped Personal Graph, Pre-Filtered Semantic Search & Revocation):** Strict User RLS SQL Server & PostgreSQL migrations (`V202612280600`, `V202612280605`), outbound-only edge invariant, derived `InboxEntityLinkEdgeProvider`, composable `Personal Context Graph` skill + actions (`Query Personal Graph`, `Record Personal Context`, `Traverse User Context`), unbypassable entity-layer `AgentExecutionContext` binding guard on `MJGraphEntityServer` & `MJGraphEdgeEntityServer`, mandatory native pre-filtered zero-prose semantic search with non-`Off` PII redaction & self-contained durable vector deletion, `SpaceGrantRevoked` end-to-end cache/vector/graph/DOM revocation wiring, and the permanent live dual-DB (PostgreSQL & SQL Server) Permission-Revocation Killer integration check.
- 85a5a81: Inbox can identify exact references to records, documents, policies and previous conversations when AI triage is enabled. Confirming or dismissing a suggestion updates the reader's personal graph. The server rechecks access before displaying a suggestion and keeps the message text out of Decision and Search execution records.

  Inbox marks exact references with category icons and dotted or solid underlines. Readers can inspect a match, confirm or dismiss it, and preview supported documents alongside the conversation.

- 424f1c8: Inbox Wave 3.5 pre-build hotfixes:
  - Split forked/forwarded email side-branches (`::branch:<hash>`) deterministically across Exchange/Outlook and Gmail so dropped-recipient private forwards never merge with full group threads, while stripping branch suffixes on upstream reply dispatch and isolating branch recipients.
  - Add `Files.Read.All` to Microsoft 365 delegated OAuth defaults, allowlist, catalog, and metadata for OneDrive/SharePoint inline previews, updating the fallback prompt and Enterprise Deployment Guide.
  - Expand Document Preview Pane (`⤢`) to 100% of the reading workspace with `Back to Split View` (`⤡`) and `Esc` collapse-first behavior.
  - Anchor Server Undo toasts bottom-left with zero overlap, add an inline `Undo` button inside Queued message status banners, and cap wide-screen chat streams to a left-aligned 960px reading lane while keeping email full-width.
  - Auto-scroll and highlight `⌘K` deep-linked `?thread=<id>` rows in the thread list, fetching off-page threads and clearing conflicting custom/unread filters when needed.
- 05c4a9f: Introduce the Unified Inbox v3 Core Primitive schema (11 new tables + additive outbox claim/send-auth migration `V202612250200` with paired SQL Server and PostgreSQL migrations), generated entities and RO-3 operation bases, multi-`To` delivery support on communication providers (`@memberjunction/communication-types`, `MSGraphProvider`, `LocalJsonCommunicationProvider`), disk-backed multi-source JSON fixtures across Email, Calendar, Slack, and Teams with in-memory overlay vs. atomic disk write-back modes and Loom continuous-append helpers (`AppendLocalJsonItems`, `.chunks/*.json`, `.append.ndjson`) in `@memberjunction/communication-engine`, `@memberjunction/inbox-server` (4 plugin registries, multi-source `LocalJsonMultiSourceInboxProvider` with per-source capabilities and bidirectional `ApplyAction` write-back, 3-tier monotonic governance engine, Compose/Reply/Forward, `AudienceHash` TOCTOU guardrail, Server Undo Outbox with atomic DB claim & MJServer startup dispatcher, content-bound single-use approvals, deterministic rules, T0 HMAC `TextQuoteAnchor` linking with keyset pagination & live RLS/FLS checks, `PrivateLink` vs. CRLF-safe redacted `SharedSnapshot` promotions, swappable fast AI triage & draft services, 24 RO-3 operations including `Inbox.PreviewAudience`, `Inbox.SetStarred`, `Inbox.SendDraft`, and `Inbox.ListSnapshotsForRecord`, and 7 governance-enforced Actions), strict textbook `L0 -> L5` `Inbox` UI stack (`@memberjunction/inbox-core` L0 headless engines & semantic `--mj-*` CSS + L1 Vanilla DOM controllers, `@memberjunction/inbox-react` L1R React 19 wrappers + live `Inbox` tab in `@memberjunction/react-display-showcase`, `@memberjunction/ng-inbox` L1A Angular wrappers mounting the exact same L1 DOM controllers, `@memberjunction/ng-inbox-workspace` L3A RO-3 connected workspace & `<mj-inbox-record-timeline>`, and `InboxDashboardResourceComponent` L4A Explorer app with default-install persistent top-right icon via `metadata/applications/.inbox-application.json`), dedicated Unified Inbox v3 Integration Test World & deterministic live-DB integration suite, declarative metadata (channel types with local fixture seeded inactive, entity resolvers, promotion sinks, categories, default org governance policy, prompts, polymorphic FK, RLS filters, permissions, `Inbox Management` AI skill), and skill-only attachment to `Chief of Staff`.

### Patch Changes

- 62d2b48: De-duplicate email thread headers, add smart inline `cid:` and remote image privacy controls, lift low-luminance HTML colors in dark mode, collapse embedded HTML quoted chains, add right-click context menus for thread rows and messages, add Outlook-style auto-mark-read and trusted image sender settings persisted via `UserInfoEngine`, and fix the email composer Reply / Reply All / Forward toggle with editable Cc chips.
- 5148e7d: Add generic, provider-capability-driven Message Reactions for MJ Unified Inbox (`InboxReactionCapabilities` contract, `BaseInboxChannelProvider.GetReactionCapabilities` / `AddMessageReaction` / `RemoveMessageReaction`, Microsoft 365 Outlook Email 6-emoji reactions with Graph `reactions[]` / `OwnerReactionType` syncing and graceful 400/403/404 handling, Microsoft Teams chat & channel reactions, Slack `reactions.add`/`reactions.remove`, Native MJ Collaboration unrestricted reactions, Gmail/unsupported fail-closed behavior, server-side capability validation, hydration of per-provider capabilities, and generic UI reaction bar/picker with inline rollback error notices).
- d8be849: Replace duplicate multi-line cross-system discrepancy cards in the Inbox center thread header with a compact single-line warning pill (`1 cross-system conflict` / `N cross-system conflicts`), render Connected Records cards first in the right rail, and tuck cross-system discrepancies into a collapsed-by-default expandable disclosure row (`N field notes`) that expands and focuses when clicked directly or via the center header pill.
- 07374c4: Implement true two-way read/unread synchronization across Microsoft Teams (`viewpoint.lastMessageReadDateTime` watermark + `markChatReadForUser`/`markChatUnreadForUser` write-back), Outlook, Gmail, and multi-source channels, trigger optimistic `MarkRead` on opening unread threads, establish a crisp native system UI font stack and unlayered heading typography shield in `.mj-inbox-root`, and stretch expanded chat/email composers to full panel height with docked bottom actions.
- 7b2fb89: Fix two Unified Inbox issues affecting Microsoft Teams and outbound thread previews:
  1. **Microsoft Teams file attachments:** Parse `chatMessage.attachments[]` (including SharePoint/OneDrive `contentType: "reference"` links with URL space/apostrophe normalization, Adaptive Cards, code snippets, forwarded messages, and `hostedContents` inline images) during `TeamsDelegatedChatInboxProvider.SyncAccount`, implement `GetAttachmentContent` for hosted images and Graph `/shares/` downloads (with streaming 25 MiB cap, timeout, Microsoft redirect allowlist, and safe `https://` `ExternalUrl` fallback), strip `<attachment>` placeholders and dead `hostedContents` `<img>` tags in linear time without backtracking, backfill pre-existing rows on re-sync, and render semantic-token file attachment cards with safe `target="_blank" rel="noopener noreferrer"` open links.
  2. **Middle-rail outbound preview attribution & unread state:** Track `LastMessageDirection`, `LastMessageSenderName`, `LastMessageSenderAddress`, and `LastMessageIsCurrentUser` for the latest committed (`None` / `Sent`) message across `InboxService.ListThreads`, `InboxRemoteDataAdapter`, and `MJInboxThreadListController` so self-sent replies display `"You: <snippet>"` without misattributing `Org Shared` teammate replies or queued/failed drafts, and ensure verified self-sent outbound messages never falsely mark threads unread (while preserving manual "Mark unread" on subsequent syncs and resisting forged `From` headers).

- 68bc425: Fix Unified Inbox `AudienceHash` verification and TOCTOU recovery for Microsoft Teams, Slack, and Email replies so preview, queue, draft send, and dispatch compute identical driver-classified hashes and surface actionable external confirmation when audiences change.
- 3e3aceb: Smoke-test UX polish across Inbox and MobileApp: elevate Teams/Slack multi-party group-chat titles as primary in thread list rows with vendor channel icon badge, unread count pill, and speaker-prefixed snippets; allow Teams re-sync to upgrade legacy `"Teams: ..."` / generic thread subjects to clean chat topics or non-self participant titles; add a 250ms hover-close grace timer and popover hover bridge to slim-rail flyouts (`Accounts`, `Views`, `Channels & Folders`); and register native `InboxResource`, `ChatConversationsResource`, and `ChatCollectionsResource` drivers in MobileApp so **Apps → Inbox** and **Apps → Chat** open natively instead of falling back to "opens on desktop".
- acba28a: Add sleek thread list attachment paperclip count badges (`📎 N`, strictly hidden when 0) and a first-class built-in `Attachments` view & `HasAttachmentsOnly` quick filter across `inbox-server`, `inbox-core`, `inbox-react`, `ng-inbox`, `ng-inbox-workspace`, and `ng-dashboards`. `InboxService.ListThreads` and `InboxService.GetViewCounts` batch-compute non-inline `AttachmentCount` and authoritative independent `Attachments` view counts under caller RLS/FLS without N+1 queries, and `InboxEngine` caches attachment-filtered slices cleanly without zeroing other view badges.
- 4ac72bb: Add metadata-driven outbound file attachments (button + drag-and-drop) to both Compose and thread Reply/Forward composers, a dynamic From/Account provider selector in Compose, provider-scoped smart recipient autocomplete (`Inbox.SearchRecipients`), and remove the duplicate floating Queued toast notification in favor of the inline Queued Undo card.
- 6c0dde4: Add L0/L1 inline Attachment Preview Modal (provider-abstracted via `Inbox.GetAttachmentContent` with safe image/SVG, sandboxed PDF, TextDecoder text/JSON/code, zero-dep DOCX paragraph extraction, unsupported binary fallback, download, hidden-iframe print, and Escape dismissal) and ship 4 Inbox Front Door Phase 0 fixes: include `From` sender (`SenderAddress`/`SenderName`) in `DeterministicT0Resolver` across all providers, extract Microsoft Graph `from.emailAddress.name` into `SenderName` for Outlook Graph and Shared Mailbox sync, replace naive full-table scans and substring `indexOf` matching in `DeterministicT0Resolver` with targeted batched `IN (...)` `ExtraFilter` queries and word-boundary matching, and auto-clear hidden channel filters back to All (Unified Inbox).
- 5ac2250: Add strictly sandboxed HTML and formatted Markdown attachment previews with a Preview | Source toggle across Inbox L0–L5 and React wrappers, reuse a shared L2 Connected Account OAuth dialog directly inside Unified Inbox, and upgrade the post-connect binding step to surface both Applications (with Unified Inbox channel toggles) and AI Agents.
- 34471cd: Add generic Outlook-caliber Meeting Invite Scheduling Cards across Unified Inbox email providers (Microsoft Graph `eventMessageRequest` / `eventMessage` OData subtype casts, linear RFC 5545 `.ics` / `text/calendar` parsing with CLDR Windows timezone + `VTIMEZONE` fallback for Gmail and external invites, and `LocalJsonMultiSource` fixtures) with live 1-click RSVP (`Inbox.RespondToMeetingInvite`) on calendar-backed providers (Outlook Graph, Shared Mailboxes, and `LocalJsonMultiSource`), persisted in `MJ: Inbox Messages.MetadataJSON.meetingInvite` with zero schema changes.
- 0b517b5: Add Axis 5 pluggable downstream `BaseInboxMessageAction` and `InboxMessageActionRegistry` to `@memberjunction/inbox-server` with generic `Inbox.ListMessageActions` and `Inbox.ExecuteMessageAction` remotable operations (enforcing RLS, `#8324` `AgentExecutionContext` connected-account bindings, `TriggerEntityNames` fast-path filtering, per-plugin timeout/error isolation, and server-side eligibility re-evaluation). Surface contextual Suggested Actions with subtle App badges in the Inbox Connected Records right rail, message action dropdowns, and one shared generic typed input popover in `@memberjunction/inbox-core` and `@memberjunction/ng-inbox-workspace` with automatic Connected Records refresh and downstream action chaining.
- 85cfe54: Mount `@memberjunction/html-editor-core/dom` (`MJHtmlEditorController`) directly inside Inbox's inline Reply composer and New Message Compose modal for true WYSIWYG formatting (bold, italic, underline, strikethrough, inline code, bullet/numbered lists, blockquote, inline link popover, paste fidelity, dual `BodyHTML` + `BodyPlainText` output, and `Cmd/Ctrl+Enter` send), forward `BodyHTML` through `@memberjunction/ng-inbox-workspace`, and add an XSS-safe L0 Markdown-to-HTML / Slack `mrkdwn` fallback engine (`@memberjunction/inbox-core` + `@memberjunction/inbox-server`) so Teams (`contentType: 'html'`), Outlook (`HTMLBody`), Gmail (`multipart/alternative`), Slack (`mrkdwn`), and persisted outbound `MJ: Inbox Messages` rows always render crisp rich formatting for both WYSIWYG and plain-text/Markdown callers.
- 9ce862f: Inbox Wave 3 polish and architecture upgrades:
  - Inline PDF.js canvas + unsandboxed `%PDF-`-validated blob viewer fixing Chromium sad-page PDF previews.
  - Server-side OneDrive/SharePoint Graph Shares API inline preview resolution (including `?format=pdf` for Word/PowerPoint documents and multi-hop allowlisted Microsoft redirects with `Files.Read` fallback messaging).
  - Native inline multi-sheet spreadsheet previewer (`.xlsx`, `.xls`, `.csv`, `.tsv`) with sticky headers and semantic design tokens.
  - Decluttered thread header with compact `📎 N` attachments popover, zero-chrome Tag icon + searchable tag picker (`L` shortcut), and hidden empty `⚡ Actions` buttons.
  - 100% provider-metadata-driven channel capabilities (`ConversationModel`, `SupportedReplyModes`, `SupportsRecipientEditing`, `SupportsSubjectEditing`, `SupportsReactions`, `ReactionPalette`, `SupportsQuoteReply`, `SupportsCalendar`), compact Teams composer with inline expand, and user preferences (`DefaultEmailReplyMode`, `AlwaysShowEmailComposer`, `ReadingPaneWidth`, `BumpOnOwnReply`) persisted via `UserInfoEngine`.
  - Teams-style upper-right message hover pill with quick reactions on all messages, `⋯` overflow menu, and unclipped Queued/Draft outbox card bottom borders.
  - Authoritative independent per-view sidebar counts (`Inbox.GetViewCounts` + `Inbox.ListThreads` `IncludeViewCounts`), user-scoped `InboxEngine` client cache, background next-page prefetch with seamless `IntersectionObserver` infinite scroll, Teams 1:1 DM & 2/3/4-quadrant composite avatars with `48x48` base64 caching, and accurate outbound `SenderName` resolution.

- 74d8174: Eliminate periodic Unified Inbox visual flash during background auto-sync and non-destructive list/detail updates by adding deterministic L0 thread/message fingerprinting, keyed in-place thread list DOM reconciliation with delegated click handling, detail-pane and workspace rail/topbar fingerprint guards, and coalesced diff-checked in-place sync refreshes.
- 247b8ba: Add reusable L0/L1 `MJRelatedContextPanelController` widget to `@memberjunction/record-preview-core` (displaying Decision-Model-classified sections — Similar Issues, Related Docs & Storage, Policies & Canon, Personal Memory — with 1-line rationales, epistemic tier badges, live Confirm edge-type/weight updates, Dismiss suppression, and instant Record/Doc Preview), wire it into Unified Inbox's right rail alongside Connected Records, and add the Generalized Graph & Related Context architecture guide.
- Updated dependencies [d0ba4d4]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [143d79a]
- Updated dependencies [62d2b48]
- Updated dependencies [5148e7d]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [f185101]
- Updated dependencies [d8be849]
- Updated dependencies [e46f23a]
- Updated dependencies [07374c4]
- Updated dependencies [7b2fb89]
- Updated dependencies [68bc425]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [3e3aceb]
- Updated dependencies [acba28a]
- Updated dependencies [4ac72bb]
- Updated dependencies [6a2990d]
- Updated dependencies [eb48f51]
- Updated dependencies [6c0dde4]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [5ac2250]
- Updated dependencies [c31fdd7]
- Updated dependencies [34471cd]
- Updated dependencies [0b517b5]
- Updated dependencies [85cfe54]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [9ce862f]
- Updated dependencies [74d8174]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [07f701b]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [eb9c69d]
- Updated dependencies [8d4c404]
- Updated dependencies [cd5a96a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [247b8ba]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [7d98275]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ng-base-types@6.3.0-edge.8
  - @memberjunction/ng-connected-accounts@6.3.0-edge.8
  - @memberjunction/inbox-core@6.3.0-edge.8
  - @memberjunction/ng-inbox@6.3.0-edge.8
  - @memberjunction/record-preview-core@6.3.0-edge.8
