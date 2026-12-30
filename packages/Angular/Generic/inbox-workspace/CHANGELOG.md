# @memberjunction/ng-inbox-workspace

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
