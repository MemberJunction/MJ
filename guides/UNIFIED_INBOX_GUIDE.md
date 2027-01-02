# MemberJunction Unified Inbox Guide

MemberJunction **Unified Inbox** is an AI-native, multi-channel communication workspace built directly on the MJ metadata, permission, and connected-account platform. It brings personal and shared **Microsoft 365 Outlook & Teams**, **Gmail**, **Slack**, **native MJ Collaboration Spaces**, and pluggable custom channels into a single zero-flash workspace — grounded deterministically against your live entity data with zero hardcoded business-app coupling.

> **Companion guides:**
> - [Unified Inbox Enterprise Stage & Production Deployment Guide](INBOX_ENTERPRISE_DEPLOYMENT_GUIDE.md) — Azure Entra ID app registration, Graph permissions matrix, Key Vault / env var mapping, `InternalDomains` & `External` badge setup, Vector DB setup, VPN/WAF/multi-replica checklist, and troubleshooting.
> - [Extensible Inbox Triage, Declarative Provider Actions & Compiled Workflow Engine](INBOX_EXTENSIBLE_TRIAGE_GUIDE.md) — AI triage decision envelopes, org safety ceilings, provider write-back actions, compiled `MJ: Inbox Rules`, and the Conversational Coach lifecycle.
> - [User Connected Accounts & OAuth Architecture](USER_CONNECTED_ACCOUNTS_GUIDE.md) — PKCE OAuth 2.0 custody, polymorphic agent bindings, scope intersection, and enterprise admin rollout.

---

## 1. Architecture & Layered Package Map

Unified Inbox strictly follows MemberJunction's [UI Layering Guide](UI_LAYERING_GUIDE.md): pure TypeScript state and diffing live at L0, framework-agnostic Vanilla DOM controllers live at L1, thin Angular hosts live at L2, and all security, Front Door context, semantic search, and entity guards execute server-side inside `@memberjunction/inbox-server`.

| Layer | Package | Responsibilities |
|---|---|---|
| **Server Core** | `@memberjunction/inbox-server` | `InboxService`, Front Door context engine (`front-door-context.ts`), `MJ: User Views` compiler (`inbox-user-views.ts`), `BaseInboxChannelProvider`, `BaseInboxEntityResolver`, `BaseInboxMessageAction`, `BaseInboxAgentExtension`, `BaseInboxPromotionSink`, pre-filtered zero-prose semantic search (`inbox-semantic-search.ts`), `SpaceGrantRevoked` invalidation, and unbypassable `MJInbox*EntityServer` binding guards. |
| **L0 + L1 UI** | `@memberjunction/inbox-core` | Pure TypeScript models + L1 Vanilla DOM controllers (`MJInboxWorkspaceController`, `MJInboxThreadListController`, `MJInboxThreadDetailController`, `MJInboxComposerController`, `MJInboxComposeModalController`, `MJInboxAttachmentPreviewModalController`, `MJInboxMessageActionPopoverController`, `MJInboxViewsAdvancedModalController`, `MJInboxRulesController`). Zero Angular imports. |
| **L2 Angular** | `@memberjunction/ng-inbox-workspace` | `<mj-inbox-connected-workspace>` and `<mj-inbox-record-timeline>` thin Angular shells wiring `InboxRemoteAdapter` (`ExecuteRemoteOperation`) to L1 controllers. |
| **Rich Editor** | `@memberjunction/html-editor-core/dom` | `MJHtmlEditorController` mounted inside both the inline Reply composer and New Message Compose modal, emitting sanitized `BodyHTML` + plain-text `BodyPlainText` formatted natively per outbound channel. |

```mermaid
flowchart LR
  subgraph Channels["Connected Channels (BaseInboxChannelProvider)"]
    M365["Microsoft 365<br/>Outlook & Teams"]
    Gmail["Gmail OAuth"]
    Slack["Slack"]
    Collab["MJ Collaboration<br/>Spaces"]
  end

  subgraph Server["@memberjunction/inbox-server"]
    Sync["Incremental Sync &<br/>Outbox Dispatcher"]
    FrontDoor["Deterministic $0<br/>Front Door Engine"]
    Views["MJ: User Views<br/>Filter Compiler"]
    Actions["BaseInboxMessageAction<br/>Registry"]
    Graph["User-Scoped Personal<br/>Context Graph & Vector Index"]
    Guard["Entity-Layer Agent<br/>Binding Guard"]
  end

  subgraph UI["L1 @memberjunction/inbox-core + L2 @memberjunction/ng-inbox-workspace"]
    List["Zero-Flash Thread List"]
    Detail["Thread Detail +<br/>WYSIWYG Composer +<br/>Attachment Modal"]
    Rail["Right Rail:<br/>Docked Record Cards &<br/>Contextual Actions"]
  end

  Channels <--> Sync
  Sync --> Guard
  FrontDoor --> Rail
  Views --> List
  Actions --> Rail
  Graph --> FrontDoor
  Sync --> Detail
```

![Unified Inbox workspace showing multi-channel threads, Front Door verified sender strip, docked record cards, and contextual message actions](images/unified-inbox/01-unified-inbox-front-door-workspace.png)

---

## 2. Multi-Channel Ingestion & Zero-Flash Sync Diffing

### Channel Providers (`BaseInboxChannelProvider`)

Each channel implements `BaseInboxChannelProvider` (registered via `@RegisterClass`) and binds to a user's delegated OAuth or virtual account in `MJ: User Connected Accounts`:

- **Microsoft 365 Outlook & Microsoft Teams** — delegated Microsoft Graph scopes (`User.ReadBasic.All` and `Files.Read.All` baseline plus optional shared-mailbox and Teams chat scopes), channel-native HTML delivery so bullet lists, quotes, and links render cleanly in Teams and Outlook instead of collapsing to flat text, and deterministic email side-branch splitting.
- **Gmail (`GmailOAuth`)** — incremental history sync, label write-back, HTML/MIME outbound formatting, and deterministic email side-branch splitting.
- **Google Chat (`GoogleChat`)** — opt-in Google Workspace channel via Google Chat REST API v1 (`https://chat.googleapis.com/v1`), reusing the user's existing Google OAuth connection alongside Gmail and Google Calendar. Ships **disabled by default at the org level** (`MJ: Inbox Channel Types.IsActive = 0`) because Google Chat API requires a Google Workspace domain with the Chat API enabled in Google Cloud Console (personal `@gmail.com` accounts are not supported). Once enabled by an org admin in **My Connected Accounts → Organization Connectors → Google**, users can opt in to Google Chat Spaces (`channel-threaded` layout with Space eyebrow pill + thread subject + `"Open in Google Chat"` deep link), Group Chats & 1:1 Direct Messages (`chat-stream`), threaded replies, Space/DM subscription filtering, and full Unicode emoji reactions (`spaces.messages.reactions.create`/`delete`).
- **Slack** — workspace channels, DMs, thread grouping, and Block Kit / mrkdwn conversion.
- **MJ Collaboration Spaces (`MJCollaboration`)** — native virtual accounts surfacing internal MJ Collaboration Spaces side-by-side with external mail and chat.
- **Local Multi-Source Fixtures (`LocalJsonMultiSource`)** — deterministic disk-backed multi-channel fixtures (`MJ_MOCK_COMM_DIR`) for offline demos and integration tests.

### Privacy-Preserving Email Thread Fork & Side-Branch Splitting (`inbox-email-branching.ts`)

Exchange (`conversationId`) and Gmail (`threadId`) intentionally share a single root conversation ID across forwards and private side-branches — which would otherwise lump a private 3-person forwarded sub-thread into a 7-person group thread and risk replying to the wrong audience. During email ingestion (`PersistNormalizedSyncItems`), Unified Inbox runs a deterministic, provider-agnostic partitioner (`packages/Communication/inbox-server/src/registries/inbox-email-branching.ts`):

- **Canonical Participant Cohort** — Computes sorted lowercased unique `from ∪ to ∪ cc` addresses (`ComputeCanonicalParticipantCohort`, stripping display names and excluding BCC).
- **Automatic Side-Branch Isolation** — Forks a message onto `${baseConversationId}::branch:${hash}` whenever an explicit forward (`Fwd:` / `Fw:`) changes the participant cohort OR whenever a reply drops participants from an existing multi-party branch (preserving `In-Reply-To` / `References` parent branch inheritance and legitimate single-branch CC additions with zero dropped recipients).
- **Safe Upstream Reply Dispatch** — Both `OutlookGraphInboxProvider` and `GmailOAuthInboxProvider` strip `::branch:...` (`StripEmailThreadBranchSuffix`) before invoking Microsoft Graph or Gmail APIs, preserve the branch `ProviderThreadID` on the persisted receipt (`PreserveEmailBranchThreadIdOnReceipt`), and derive reply recipients strictly from that branch's messages so main-thread audiences never leak into private side-branches.

### Zero-Flash Sync Diffing

Background incremental syncs never wipe or flash the thread list or active reading pane:

- `MJInboxThreadListController` and `MJInboxWorkspaceController` reconcile incoming sync payloads by canonical thread and message IDs, updating only changed rows, unread badges, and timestamps in place while preserving scroll offset, open composer drafts, and active keyboard focus.
- Outbound sends run through the undoable outbox (`Inbox.SendMessage` / `Inbox.ReplyToThread` / `Inbox.CancelUndoOutbox`), letting users cancel dispatch during the undo window without losing newer compose drafts.

---

## 3. Deterministic Front Door Context Panel (`$0`, `<150ms`)

Inbox Core deliberately includes **zero LLM brief generation**. Every time a user opens a thread, `@memberjunction/inbox-server` computes deterministic, live-verified context in under `150ms` at `$0` LLM cost (`packages/Communication/inbox-server/src/front-door/front-door-context.ts`). Generative executive briefs remain strictly agent territory via `BaseInboxAgentExtension` in `RightRailSlot`.

### Metadata-Driven `ExtendedType = 'Email'` Discovery (Zero BizApps Coupling)

`DeterministicT0Resolver` (`packages/Communication/inbox-server/src/registries/base-entity-resolver.ts`) discovers matching domain records dynamically from `Metadata.Entities`:

1. Scans every entity readable by the signed-in caller (`ContextUser`) that defines at least one non-FLS-denied field with `ExtendedType = 'Email'` (for example, CRM `People`, `Organizations`, `Contacts`, or any custom app entity — with **zero compile-time dependency** on `bizapps-common` or any Open App).
2. Prefers rich domain entities over `MJ: Users` when an exact verified match exists.
3. Enforces live caller RLS and FLS on every single candidate field via `ResolveEntityHovercard` before surfacing any fact.

### What Renders in the Front Door

Deterministic links take precedence in the message body. With AI enabled, a separate resolver can also link exact references to policies, documents and prior issues. See [Inbox semantic mentions](INBOX_SEMANTIC_MENTIONS_GUIDE.md) for the visual grammar and placement rules.

- **1-Line Verified Sender Fact Strip** — Concise verified facts (capped at 3 items, 80 chars each, using an explicit external-safe label allowlist) directly under the sender header; suppressed automatically when the sender is ambiguous or unverified.
- **Docked Universal Record Cards** — Universal `MJRecordPreviewCardController` cards docked in the Right Rail for every confirmed or matched `MJ: Inbox Entity Links` record on the thread (People, Organizations, Orders, Deals, Contracts, Cases).
- **Inline Sender Disambiguation** — When `>1` distinct records match a sender (or a shared-role address such as `billing@`), the Front Door displays an inline disambiguation picker backed by `MetadataJSON.senderCandidates`. Confirming a choice persists `State = 'Confirmed'` and saves the resolution to `MJ: User Settings` (`Inbox/ConfirmedSenderResolutions`) so the user answers once.
- **Explicit Cross-System Discrepancy Badges** — Whenever two or more linked records disagree on comparable facts (for example, differing account status or organization name across CRM and Orders), Inbox Core renders an explicit discrepancy badge naming both sources rather than silently smoothing over the conflict.

![Front Door right rail with docked record preview cards, verified sender context, and contextual downstream actions](images/unified-inbox/02-front-door-cards-and-actions.png)

---

## 4. `MJ: User Views` Filtering & Advanced Custom Views

Inbox views are backed directly by MemberJunction's standard **`MJ: User Views`** entity (`Entity = 'MJ: Inbox Threads'`), compiled server-side in `packages/Communication/inbox-server/src/engine/inbox-user-views.ts`:

- **6 Built-In Standard Views** — `Inbox`, `Needs Reply`, `Starred`, `Snoozed`, `Archive`, and `Sent`, identified by seeded IDs or trusted shared `DisplayState` metadata (never matched loosely by mutable view name). Effective snooze predicates compile in SQL prior to pagination and badge counting.
- **Advanced Custom Views (`MJInboxViewsAdvancedModalController`)** — Users create, save, and switch custom filtered views across channel, account, sender, unread/starred state, priority, category, and linked entity status.
- **Strict SQL & FLS Safety** — Custom views always compile from allowlisted structured `FilterState` validated against the caller's live FLS `GetDeniedReadFields(user)` on every execution. Raw stored `WhereClause` / `SmartFilterWhereClause` SQL is never executed blindly, and sort orders always include a deterministic `ID ASC` tie-breaker mirrored identically during multi-account merges.

---

## 5. Downstream Extensibility (`BaseInboxMessageAction`)

Downstream MemberJunction Open Apps (`bizapps-common`, `bizapps-sales`, `bizapps-orders`, or your own vertical app) plug contextual 1-click and typed-input actions directly into the Inbox UI with **zero custom GraphQL resolvers, Remotable Operations, or Angular UI code**:

```typescript
import { RegisterClass } from '@memberjunction/global';
import {
  BaseInboxMessageAction,
  type InboxMessageActionContext,
  type InboxMessageActionDescriptor,
  type InboxMessageActionExecutionResult,
} from '@memberjunction/inbox-server';

@RegisterClass(BaseInboxMessageAction, 'MyApp.LinkToDeal')
export class LinkToDealInboxAction extends BaseInboxMessageAction {
  public readonly ActionKey = 'MyApp.LinkToDeal';
  public readonly TriggerEntityNames = ['MJ_BizApps_Common: People', 'MJ_BizApps_Common: Organizations'];

  public async Evaluate(ctx: InboxMessageActionContext): Promise<InboxMessageActionDescriptor | null> {
    // Runs in parallel with a 4,000ms per-plugin timeout and full error isolation.
    // Skipped automatically unless a prerequisite TriggerEntityNames link exists on the thread.
    return {
      ActionKey: this.ActionKey,
      Label: 'Link to Deal',
      Icon: 'fa-solid fa-handshake',
      Kind: 'form',
      Fields: [/* typed lookup/text/select fields rendered by MJInboxMessageActionPopoverController */],
    };
  }

  public async Execute(
    ctx: InboxMessageActionContext,
    input: Record<string, unknown>,
  ): Promise<InboxMessageActionExecutionResult> {
    // Server automatically re-runs Evaluate() and validates typed input before Execute() is called.
    const link = await ctx.CreateConfirmedLink!({
      EntityName: 'MJ_BizApps_Sales: Deals',
      RecordID: String(input.DealID),
    });
    return { Success: true, Message: 'Linked thread to deal.', CreatedLinks: [link] };
  }
}
```

Key architectural guarantees in `packages/Communication/inbox-server/src/registries/base-message-action.ts`:

- **Fast-Path `TriggerEntityNames` Gating** — Downstream actions (such as `bizapps-sales` `Link to Deal`) are skipped automatically until a prerequisite entity (`People` or `Organizations`) is linked to the thread.
- **Parallel Evaluation & Timeout Isolation** — `InboxMessageActionRegistry` evaluates plugins in parallel (`DEFAULT_MESSAGE_ACTION_TIMEOUT_MS = 4000`) so a slow plugin never stalls the reading pane.
- **Server-Side Re-Validation & Principal-Scoped Linking** — `ExecuteAction()` re-checks eligibility and validates typed inputs on the server, and `ctx.CreateConfirmedLink()` verifies live caller RLS/FLS (`ResolveEntityHovercard`) before writing `MJ: Inbox Entity Links` inside `RunInInboxServerWriteScope`.

---

## 6. User-Scoped Personal Context Graph, Semantic Search & Revocation

### Strict User-Scoped Personal Context Graph

Confirming an inline suggestion approves an outbound relation in the reader’s graph. Dismissing it suppresses the target for that reader’s Inbox. The workspace refreshes Related Context after either write. See [feedback and preview](INBOX_SEMANTIC_MENTIONS_GUIDE.md#human-feedback-and-document-preview).

Unified Inbox projects personal communication relationships into a **user-scoped Personal Context Graph** governed by two hard database and runtime invariants:

1. **Strict User Row-Level Security** (`V202612280600__v6.3.x__Personal_Graph_Strict_User_RLS.sql`) — Personal graph nodes and edges are strictly isolated to their owning `UserID`. No other user (and no unbound agent) can traverse or infer edges from another user's private mailbox.
2. **One-Way Outbound-Only Edge Invariant** — Personal Inbox nodes may point *outbound* to shared enterprise records (`InboxMessage -> Deal`, `InboxMessage -> Organization`), but shared enterprise graph nodes never receive inbound edges from private mailboxes that could leak private correspondence into shared org graph traversals.

### Zero-Prose Pre-Filtered Semantic Search & PII Policy

`packages/Communication/inbox-server/src/search/inbox-semantic-search.ts` enforces four non-negotiable security invariants for `Inbox.Search`:

1. **Mandatory Native Vector Pre-Filtering** — `OwnerUserID` and authorized `AccountID` predicates are pushed down into the vector index **before** similarity `topK` truncation, so unauthorized neighbors never displace authorized hits or leak existence.
2. **Zero-Prose Vector Metadata** — Shared vector records store strictly opaque routing keys (`EntityName`, `RecordID`, `ThreadID`, `AccountID`, `OwnerUserID`, `ReceivedAtMs`, plus `AttachmentID` / `SegmentIndex` for attachments). **Zero subject, snippet, or body prose** is ever written to vector metadata.
3. **Mandatory Non-`'Off'` PII Redaction Policy** — Both message indexing and attachment `ContentPipeline` ingestion (`ScrubPII -> Segment -> Embed -> Graph`) bind an explicit active PII `RedactionModeID` (defaulting to `Redact`) and fail closed if the policy cannot be verified.
4. **Durable Vector Deletion & `SpaceGrantRevoked` Invalidation** — Deleting a message/attachment or invoking `Inbox.NotifySpaceGrantRevoked` (or receiving the `MJ:Inbox:SpaceGrantRevoked` event on role/space/account revocation) deterministically deletes all message and attachment vector segments across fresh worker processes, retracts derived Personal Context Graph edges, invalidates cached Front Door strips, and notifies subscribed `BaseInboxAgentExtension` plugins so withdrawn evidence disappears immediately from search, context cards, and future AI drafts.

---

## 7. Unbypassable Entity-Layer Agent Binding Guard

Allowing an AI agent to run as the signed-in user must **never** silently grant that agent read access to the user's personal email or DMs. Unified Inbox enforces defense-in-depth across three layers (`packages/Communication/inbox-server/src/entities/inbox-agent-binding-entity-guard.ts`):

1. **Action-Layer Gate** — Inbox actions (`InboxService` + `inbox-actions.ts`) verify an explicit per-user Connected Account Agent Binding in `MJ: User Connected Account Bindings`.
2. **Ambient `AgentExecutionContext`** — Browser-safe singleton in `@memberjunction/core` backed by Node `AsyncLocalStorage` (`GenericDatabaseProvider`), partitioning `RunViews` in-flight deduplication caches by active `AgentID` so a human UI call can never replay Inbox rows into an agent call.
3. **Unbypassable Entity & `RunView` Interception** — `MJInbox*EntityServer` subclasses (`MJ: Inbox Threads`, `MJ: Inbox Messages`, `MJ: Inbox Entity Links`, `MJ: Inbox Accounts`, `MJ: Inbox Rules`) plus `PreRunView` / `PostRunView` / single-record read checkers intercept **every** `BaseEntity.Load`, `RunView`, `Scoped Search`, `Get Record`, `User View`, and `MJ: Record Changes` path:
   - Human UI calls (no active `AgentExecutionContext`) bypass with `O(1)` overhead.
   - Bound agents see **only** the specific Inbox accounts bound to their own `AgentID` (sub-agents never inherit another agent's bindings).
   - Unbound agents receive a structured fail-closed denial — closing generic entity-query bypasses completely.

See [Extensible Inbox Triage Guide §9](INBOX_EXTENSIBLE_TRIAGE_GUIDE.md#9-agent-inbox-binding-gate-action-layer--unbypassable-entity-layer) for the full binding table and code flow.

---

## 8. WYSIWYG Rich Composer, Side-by-Side Document Preview & Reading Controls

### Channel-Native Rich Composer (`@memberjunction/html-editor-core/dom`)

Both the inline Reply composer (`MJInboxComposerController`) and the New Message Compose modal (`MJInboxComposeModalController`) embed MemberJunction's framework-agnostic `MJHtmlEditorController` via `packages/UI/inbox-core/src/dom/inbox-rich-editor.ts`:

- **Toolbar & Live Inline Markdown Shortcuts** — Bold (`Cmd/Ctrl+B` or `**bold**`), Italic (`Cmd/Ctrl+I` or `*italic*`), Underline (`Cmd/Ctrl+U`), Strikethrough, Inline Code (`` `code` `` → `<code>`), Fenced Code Blocks (```` ```code``` ```` → `<pre><code>`), Bulleted List, Numbered List, Blockquote, Inline Link Popover (`Cmd/Ctrl+K`), Clear Formatting, and `Cmd/Ctrl+Enter` send.
- **Dual Output & Outbound HTML Normalization** — Emits sanitized `BodyHTML` alongside clean `BodyPlainText`. Both client submission (`NormalizeOutboundInboxHtml`) and server dispatch convert any remaining literal backtick spans or fenced blocks into semantic `<code>` / `<pre><code>` markup so our rendered bubbles and Microsoft Teams/Outlook/Gmail recipients display formatted code cleanly.
- **Tight Email Framing, Wide-Screen Chat Reading Lane & Non-Overlapping Undo** — Outlook HTML emails remain full-width and strip trailing empty spacers (`TrimTrailingEmptyHtmlSpacers`). Chat-stream threads (`Teams`, `Slack`, `MJ Collaboration`) right-align outgoing bubbles cleanly on narrow screens (`<= 960px`) and cap the chat lane at `max-width: 960px` (left-aligned within the reading pane) on wide screens (`> 960px`) so outgoing bubbles sit comfortably indented rather than flung across ultrawide monitors. Floating 10-second Server Undo toasts anchor bottom-left (never overlapping message bubbles or the composer), paired with an inline **`Undo`** button directly inside every Queued message's status banner.
- **⌘K Deep-Link Thread List Auto-Scroll & Highlight** — Opening a deep-linked `?thread=<id>` (from Explorer `⌘K` Universal Search or a direct URL) automatically releases conflicting custom/unread filters, fetches off-page threads on demand (`FetchThreadByID`), renders them in the middle thread list, and smoothly centers and highlights the active row (`scrollIntoView({ block: 'center', behavior: 'smooth' })`).
- **AI Draft Preservation** — Supports AI draft insertion (`SetDraftBody` / `InsertDraftText`) and retains in-progress drafts across reply/reply-all/forward mode switches.

![WYSIWYG rich composer with formatting toolbar and inline reply controls](images/unified-inbox/03-wysiwyg-rich-composer-and-views.png)

### Teams-Style Document Thumbnail Cards & Full-Width Slide-In Preview Pane (`⤢` / `⤡` / `Esc`)

Attachment cards in both chat bubbles and email threads render as rich document cards (`.mj-inbox-att-doc-card`) with file-type badges, cloud source pills, and lazy raster thumbnails fetched via `Inbox.GetAttachmentContent` (`Variant: 'thumbnail'`) backed by Microsoft Graph DriveItem `/thumbnails` (for SharePoint/OneDrive files via `Files.Read.All`) and bounded raster image thumbnails in a per-user `UserScopedCacheKey` LRU server cache (`InboxAttachmentThumbnailCache`).

Clicking any attachment opens a **resizable slide-in side-by-side Document Preview Pane** alongside the conversation (auto-hiding and restoring the Inspector rail), complete with open-in-source link, download, print, zoom, and **`⤢` Expand / `⤡` Back to Split View**:

- **True Full-Width Takeover (`⤢` / `⤡` / `Esc`)** — Clicking **`Expand`** expands the Document Preview Pane to take over **100% of the message reading workspace** while keeping the top header bar and thread list visible (automatically rescaling PDF.js fit-width canvases). Clicking **`Back to Split View`** or pressing **`Esc`** once snaps cleanly back to normal side-by-side split width; pressing **`Esc`** again closes the preview pane.
- **Images (incl. SVG)** — Rendered strictly via safe `<img>` data URLs (never inline SVG DOM injection).
- **PDF & Office-to-PDF Conversion** — Verified `%PDF-` bytes render through a HiDPI PDF.js canvas viewer (with page navigation, zoom controls, and fit-width scaling) plus an unsandboxed `blob:` iframe fallback and 1-click download. Shared OneDrive/SharePoint `.docx`/`.pptx` files leverage Graph `/shares/u!{encoded}/driveItem/content?format=pdf` when `Files.Read.All` is granted, surfacing a clear fallback notice and direct external link when permission is absent.
- **Spreadsheets (`.xlsx`, `.xls`, `.csv`, `.tsv`)** — Parsed safely into a bounded multi-sheet tabular grid with sticky column headers.
- **Text / JSON / Markdown / Code** — Decoded via `TextDecoder` into `<pre><code>.textContent` (zero `innerHTML`).
- **DOCX** — Zero-dependency bounded ZIP XML text preview with clean download fallback for binary Office archives.

### Outlook Attachment Reliability, Reactions, Linger-to-Read & Sync Lookback Governance

- **Microsoft Graph OData v4 Subtype `$select` & Auto-Backfill** — `FetchOutlookAttachmentMetadataForMessage` requests `?$select=id,name,contentType,size,isInline,microsoft.graph.fileAttachment/contentId` (falling back to base `$select` on HTTP 400 and never omitting `$select`), uses `Prefer: IdType="ImmutableId"` consistently, supports `#microsoft.graph.referenceAttachment`, and automatically backfills `AttachmentsJSON` on previously synced Outlook messages where `AttachmentsJSON IS NULL`.
- **Fail-Closed Outlook Email Reactions** — `OutlookGraphInboxProvider` and `SharedMailboxInboxProvider` report `{ Supported: false }` for email reactions (since Microsoft Graph v1.0/beta expose no public Mail `/setReaction` API), while **Teams**, **Slack**, and **MJ Collaboration** reactions remain fully active.
- **Outlook-Style Linger Before Marking Read (`AutoMarkReadDelaySeconds`)** — Configurable in Settings (`Instant`, `1s`, `2s`, `3s`, `5s`, `10s`; default `2s`) when `AutoMarkReadMode === 'on-open'` and persisted in `InboxUserSettings` via `UserInfoEngine`. Switching away before the timer expires (or clicking `Mark Unread`) cancels the timer so the thread remains unread.
- **Per-Account Sync Lookback Window + Org Governance Cap** — Accounts select their sync history window (`7d`, `30d`, `90d`, `1 year`; default `30d`) in `SyncPolicyJSON.syncLookbackDays` and can trigger on-demand **"Load older history"** backfills. Every sync and policy update is strictly clamped server-side by the admin-configurable `MJ: Application Settings` key **`Inbox.MaxSyncLookbackDays`** (seeded default `365`) across Outlook, Shared Mailbox, Teams, and Gmail.

---

## 9. Generic Meeting Invite Scheduling Cards & RSVP (Zero New DB Tables)

Unified Inbox renders an Outlook-caliber **Meeting Invite Scheduling Card** generically across every email and calendar provider (Microsoft 365 Outlook, Shared Mailboxes, Gmail, Google Calendar, Zoom, Webex, and external `.ics` invites) using a single normalized DTO (`InboxMeetingInviteModel`) stored inside `MJ: Inbox Messages.MetadataJSON.meetingInvite` — requiring **zero new database tables or schema migrations**.

### Two Generic Server Parsers → One Normalized DTO

- **Microsoft Graph `eventMessage` Parser (`outlook-meeting-parser.ts`)** — Detects Outlook event messages (`@odata.type` `#microsoft.graph.eventMessageRequest` / `eventMessageResponse` / `eventMessage` or `meetingMessageType`) without polluting base `/messages` `$select` queries. Fetches scheduling fields safely via the OData v4 subtype cast (`/microsoft.graph.eventMessageRequest` when available to capture `meetingRequestType`, falling back cleanly on 400/404 to `/microsoft.graph.eventMessage` with `$expand=event($select=id,iCalUId,isCancelled,...)`, simple `eventMessage` fields, or attached `.ics` files).
- **Linear RFC 5545 `.ics` / `text/calendar` Parser (`ics-parser.ts`)** — Zero-backtracking linear `O(n)` parser extracting `VEVENT` (`UID`, `SUMMARY`, `DTSTART`/`DTEND`/`DURATION`, `TZID` with CLDR Windows-to-IANA mapping and `VTIMEZONE` `TZOFFSETTO` fallback, `LOCATION`, `ORGANIZER`, `ATTENDEE;ROLE;PARTSTAT`, `RRULE`, `METHOD`, and conferencing links from `X-MICROSOFT-SKYPETEAMSMEETINGURL`, `X-GOOGLE-CONFERENCE`, `CONFERENCE`, `LOCATION`, and `DESCRIPTION`) from inline `text/calendar` MIME parts (Gmail) and `.ics` attachments across providers.
- **Strict Join URL Safety** — Every conferencing `JoinUrl` is strictly validated as `https:` with hostname-based provider detection (`Teams`, `Zoom`, `GoogleMeet`, `Webex`, `Other`); `javascript:`, `data:`, `http:`, and credential-bearing URLs are rejected both at parse time and at render time.

### L1 Scheduling Card & Interactive RSVP (`Inbox.RespondToMeetingInvite`)

- **Above-Body Scheduling Card (`BuildMeetingInviteCard`)** — Displays a semantic status pill (`Meeting Invite`, `Updated Invite`, `Cancelled`, `Accepted`, `Tentative`, `Declined`), local timezone schedule with duration and recurrence badge, location & organizer line, 1-click **`Join Teams Meeting` / `Join Zoom` / `Join Google Meet`** CTA, **`Accept` | `Tentative` | `Decline`** segmented RSVP controls (when `CanRespond` is true on calendar-backed providers, with immediate optimistic updates, server round-trip, and rollback alert on error), and a collapsible `<details>` attendee RSVP summary list.
- **Compact Thread-List Preview** — Displays a single-line calendar badge (`Tue, Dec 29 · 2:00 PM` + status pill) directly in the middle thread list.
- **Provider Write-Back** — `Inbox.RespondToMeetingInvite` enforces principal thread/account ownership (rejecting visibility-only shared non-owners on personal mailboxes while allowing authorized Org Shared mailbox operators), delegates to `BaseInboxChannelProvider.RespondToCalendarEvent` (supported on Outlook Graph, Shared Mailboxes via `POST /me/events/{eventId}/accept|tentativelyAccept|decline` with `sendResponse: true`, and `LocalJsonMultiSource`; Gmail/external `.ics` invites render read-only with full details and 1-click Join links), and atomically updates `MetadataJSON.meetingInvite` under a per-message lock.

---

## 10. Scheduled Background Sync Architecture

Unified Inbox includes a first-class scheduled background sync pipeline so messages across every active inbound-capable connected channel (**Outlook, Shared Mailboxes, Microsoft Teams, Gmail, MJ Collaboration, and Agent Inboxes**; inbound Slack polling is not yet implemented and remains excluded) arrive, link, and triage even when no browser is open — keeping overnight messages ready for the Morning Chief of Staff briefing (`Get Inbox Briefing Summary` / `Assemble My Briefing`).

### Single Sync Path & Strict Principal Isolation

- **Scheduled Job Type & Driver:** `InboxBackgroundSyncScheduledJobDriver` (`packages/Scheduling/engine/src/drivers/InboxBackgroundSyncScheduledJobDriver.ts`) paired with the `Unified Inbox Background Sync` job (`metadata/scheduled-jobs/.inbox-background-sync-job.json`).
- **Active by Default (Single Org-Wide Switch):** Ships `Status = 'Active'` on a 1-minute sweep cron (`0 * * * * *`, `ConcurrencyMode = 'Skip'`), enabling organization-wide background sync out of the box across all active inbound-capable accounts on active channel types. Administrators can flip `Status` to `Disabled` as the single org-wide switch to pause background sync. Job configuration uses a strict property allowlist (`BatchSize`, `MaxConcurrency`, `LeaseDurationSeconds`, `JitterMaxPercent`, `BaseBackoffSeconds`, `MaxBackoffMinutes`, `MaxStaggerMs`, `ChannelDriverClasses`, `AccountIDs`) so misspelled restriction keys fail validation rather than widening scope.
- **Reuses `InboxService.SyncAccount` Directly:** The driver invokes `InboxServiceBackgroundSyncExecutor` (`@memberjunction/inbox-server`), which delegates directly to `InboxService.SyncAccount` — reusing the exact same provider cursors, deterministic rules, T0/semantic entity linking, triage workflows, and snooze wakeups with zero duplicated sync logic.
- **Owner-Isolated Execution:** The system user is used **strictly** to discover overdue accounts. Each account's `InboxService.SyncAccount` executes strictly under that account's verified active owner or scoped background execution principal `UserInfo` (`ContextUser`) on an independently allocated and validated provider instance so User A's sync can never access or expose data to User B. Configuring `SyncPolicyJSON.BackgroundSyncPrincipalUserID` on an Org Shared account grants scoped background sync/ingestion eligibility only — never interactive read, compose, send, or policy-management authority. Inactive users, inactive accounts (`IsActive = 0`), and disabled channel types are skipped before applying `BatchSize`.

### Atomic Database Account Lease & Transactional Write Fencing

- **Shared by Background & Foreground Paths (10 Guarded Stored Procedures + DB Operational Guard Trigger):** Both scheduled background sync and foreground `Inbox.SyncAccount` coordinate strictly through ten guarded static stored procedures (static T-SQL with `SET LOCK_TIMEOUT 5000` & `UPDLOCK, ROWLOCK` on SQL Server; PL/pgSQL with `SET LOCAL lock_timeout = '5s'` & `FOR UPDATE` on PostgreSQL; `cdp_UI` `EXECUTE` only). All 17 server-owned operational columns are `AllowUpdateAPI = 0` and excluded from generated CRUD/GraphQL inputs, while database trigger `TR_InboxAccount_GuardOperationalUpdate` atomically preserves live `HealthStatus` and increments `SyncConfigRevision` whenever a generic update writes outside the guarded procedures (`mj_inbox_op_write <> 1`):
  - `spInboxAcquireAccountSyncLease` — atomically claims `SyncLeaseOwner` and `SyncLeaseExpiresAt` (default TTL 420s / 7m, evaluated after acquiring the row lock) only when unlocked or expired (and due / non-reauth in background mode).
  - `spInboxRenewAccountSyncLease` — extends `SyncLeaseExpiresAt` only while `SyncLeaseOwner` matches and the lease has not expired (heartbeat while long syncs run; aborting provider & ingestion loops via `AbortSignal` on loss).
  - `spInboxReleaseAccountSyncLease` — clears the lease only when `SyncLeaseOwner` matches.
  - `spInboxAssertAccountSyncLeaseHeld` — executes inside the caller's active `RunInEntityTransaction` across new-message creation, existing-message/thread/read-state/attachment updates, and ingestion metadata commits to verify unexpired lease ownership under row lock, preventing stale workers from committing writes after lease takeover.
  - `spInboxCommitAccountSyncBookkeeping` — locks `InboxAccount` then `UserConnectedAccount` in strict lock order, verifies active lease ownership, `UserConnectedAccountID` binding (`BINDING_CHANGED`), and monotonic `ConnectedAt` generation across all outcomes, and atomically commits cursor/health/cooldown/reauth-episode state (returning `ReauthEpisodeID` and `ClaimExpiresAt` on episode entry).
  - `spInboxClaimReauthNotificationDelivery` — atomically claims an exclusive expiring delivery TTL (`ReauthNotificationClaimExpiresAt`) conditioned on optional `ExpectedEpisodeID` while verifying no reconnect has occurred, returning authoritative post-claim recipient and account attributes.
  - `spInboxAssertReauthClaimHeld` — verifies inside `RunInEntityTransaction` that this worker's exact `(AccountID, ReauthEpisodeID, ClaimExpiresAt)` claim is still live, unnotified, and not superseded by reconnect before committing the durable in-app notification row and delivery acknowledgement atomically.
  - `spInboxMarkReauthNotificationDelivered` — atomically stamps `ReauthNotifiedAt` and clears `ReauthNotificationPending` ONLY when the account is still in `Reauth Required` and `ReauthEpisodeID` matches the delivered episode.
  - `spInboxResetAccountAfterReconnect` — atomically resets reauth state on reconnect under row locks (`InboxAccount` then `UserConnectedAccount`) only when binding, optional expected `ReauthEpisodeID`, and strictly newer `ConnectedAt` generation match, while preserving active `ProviderRetryAfterUntil` cooldowns.
  - `spInboxUpdateAccountSyncConfig` — atomically persists explicitly modified policy/interval/activation/cursor-reset fields with `ExpectedConfigRevision` checks, recalculates `NextBackgroundSyncAt` from the live locked `LastSyncedAt`, increments `SyncConfigRevision` (and `CursorResetRevision` solely on explicit cursor reset), and preserves active cooldowns.
- **Zero Double-Sync & Explicit Stage-Tracked Ingestion Crash Recovery:** Two racing worker replicas or a worker + open browser tab never sync the same account concurrently (the second caller receives `AlreadyInProgress: true` and refreshes cleanly). If a worker crashes mid-sync after creating inbound messages, the lease expires at `SyncLeaseExpiresAt`, stale writes and bookkeeping are fenced out by `spInboxAssertAccountSyncLeaseHeld` and `spInboxCommitAccountSyncBookkeeping`, and the next sweep drains incomplete messages via monotonic `ID ASC` keyset pagination with explicit durable stage markers (`triageCompletedAt`, `entityResolversPending`, `semanticResolutionPending`/`semanticResolutionCompletedAt`, `postTriageExtensionsPending`, independent per-event `messageArrivedExtensionsDispatchedAt` and `externalAudienceExtensionsDispatchedAt`, and bounded 3-attempt `correlationWritebackPending` with partitioned recovery discovery). Failed or throwing workflows transition to bounded retries (`CORE_SAVE_FAILED`) without setting `triageCompletedAt`, preventing premature extension dispatch or backlog starvation.

### Batching, Jitter, Pagination, Rate Limits, Backoff & Durable Reauth Lifecycle

- **Supported Inbound Drivers & Ownerless Account Principals:** Background sync processes active inbound-capable accounts (**Outlook Graph, Shared Mailboxes, Microsoft Teams, Gmail, MJ Collaboration, and Agent Inboxes**) and re-validates inbound capability inside the lease. Slack (`SlackInboxProvider`) is excluded from scheduled polling and browser auto-poll until inbound Slack polling is implemented. Personal accounts run strictly under `OwnerUserID`; ownerless `Org Shared` / Agent Inbox accounts require an explicit active execution principal (`SyncPolicyJSON.BackgroundSyncPrincipalUserID`, Agent `OwnerUserID`, `AuthorizedUserIDs`, or paginated `AuthorizedRoleIDs` member) with scoped background sync/ingestion authorization and never fall back to the `System` user.
- **Resumable Provider Pagination (Gmail & Teams):** Gmail incremental `history.list` sync persists `pendingStartHistoryId` and `pendingHistoryPageToken` across bounded page sweeps, never advances `historyId` from `messages.get` detail reads or past failed read-state persistence, and captures `users.getProfile().historyId` before page 1 of a full-list sync (`pendingFullListLabelIndex`, `pendingFullListPageToken`, `pendingFullListAnchorHistoryId`) so draining multi-sweep full-list continuations commits the exact pre-traversal anchor. Teams follows host-validated `@odata.nextLink` continuations for both `/me/chats` (`pendingNextChatsUrl`) and `/me/chats/{id}/messages` (`pendingChatMessageLinks`), treats invalid or cyclic links as incomplete retrieval, holds the global `syncedAt` watermark anchored until all continuations drain, and clamps the committed watermark to `pendingTraversalStartedAt` minus a 60-second safety overlap so messages arriving mid-traversal are always discovered on the next sweep.
- **Most-Overdue-First Paged Discovery & Provider Isolation:** Sweeps select active accounts ordered by `NextBackgroundSyncAt ASC NULLS FIRST, ID ASC` with inline principal filtering and in-process continuation cursors scoped by provider identity, schedule ID, and configuration fingerprint across sweeps (with non-progress detection for sub-millisecond timestamp boundaries). Concurrent workers (`MaxConcurrency`, default `5`, with per-account `±15%` stagger/jitter) pre-allocate and verify distinct provider instances before parallel execution, falling back to sequential execution if provider independence cannot be established.
- **RFC 9110 `Retry-After`, Cooldown Persistence & Exponential Backoff:** Transient errors increment `ConsecutiveSyncErrors` and apply bounded exponential backoff (`BaseBackoffSeconds` = `60s` up to `MaxBackoffMinutes` = `60m`), preserving HTTP `429` and `503` `Retry-After` delays (delta-seconds or HTTP-date, capped at 24 hours) across Microsoft Graph (including optional Outlook read-state delta/batch and attachment backfill passes, halting further optional calls on throttle), Teams (including `/me` profile lookups), Gmail, and structured reauth outcomes, and persisting `ProviderRetryAfterUntil` across policy/interval changes and reconnects.
- **Strict Failure Isolation:** Every account runs inside an isolated try/catch boundary; one failing account never blocks other accounts in the batch, and prerequisite recovery, retry-discovery, resolver, or extension catalog lookup failures prevent falsely advancing healthy sync bookkeeping.
- **ACID Claim-Fenced Once-Only Reauth Notifications & Self-Healing Reconnects:** On verified HTTP `401`/expired/revoked-token errors (never bare 401 text or unrecognized 403s/5xx), `spInboxCommitAccountSyncBookkeeping` atomically transitions the account to `HealthStatus = 'Reauth Required'`, pauses automatic retries (`NextBackgroundSyncAt = NULL`), records `LastReauthEpisodeConnectedAt` and an immutable `ReauthEpisodeID`, sets `ReauthNotificationPending = 1`, and returns an expiring delivery claim (`ClaimExpiresAt`). Durable in-app notification creation and `spInboxMarkReauthNotificationDelivered` commit together inside one `RunInEntityTransaction` guarded by `spInboxAssertReauthClaimHeld` and fail-closed episode deduplication (with optional non-in-app `NotificationEngine` channel fan-out strictly post-commit via `allowedDeliveryChannels: { inApp: false }`). Reconnect saves on `MJ: User Connected Accounts` serialize `ConnectedAt` advancement under a DB row lock (`UPDLOCK, ROWLOCK` / `FOR UPDATE`), and `InboxService.ReconcileReauthAccounts` reconciles missed reconnect resets and expired delivery claims across in-process scoped Pass A/B continuations across sweeps past 5,000 rows (`Truncated: true` when bounded).

### Org Interval Governance, UI Observability & Open-Browser Coexistence

- **Org Governance Settings (`MJ: Application Settings`):**
  - `Inbox.BackgroundSyncDefaultIntervalMinutes` (default `5`)
  - `Inbox.BackgroundSyncMinIntervalMinutes` (default `1`)
  - `Inbox.BackgroundSyncAllowUserOverride` (default `true`; governs per-account `BackgroundSyncIntervalMinutes` overrides clamped server-side to `>= MinIntervalMinutes`)
- **Per-Account Observability:** Connected Accounts UI displays `LastSyncedAt` / `LastBackgroundSyncAt`, `NextBackgroundSyncAt` (or neutral `"No scheduled sync for this account"` when excluded/uncovered/disabled, or paused reauth state), and sanitized `LastSyncError` per account alongside the optional interval selector.
- **Zero-Flash Open-Browser Coexistence:** When an account is covered by an active `Unified Inbox Background Sync` job, open Inbox tabs listen to `BaseEntity` `remote-invalidate` events on `MJ: Inbox Accounts` and `MJ: Inbox Threads` and run coordinated quiet version-check refreshes (`ListChannels` + in-place `ListThreads`, draining pending updates after splitter drags and retrying failed forced reloads with bounded backoff) rather than triggering duplicate foreground `Inbox.SyncAccount` calls. Uncovered inbound-capable accounts use server-enforced `Mode: 'auto_foreground'` polling, which honors inbound capability, reauth pause, and cooldowns and automatically resumes `Throttled` or `Disconnected` accounts once `NextBackgroundSyncAt` arrives.
- **`MJ_SERVER_ROLE` Enforcement:** Only worker-capable replicas (`MJ_SERVER_ROLE=all` or `worker`) run `ScheduledJobsService` and execute `Unified Inbox Background Sync`; `MJ_SERVER_ROLE=api` replicas never poll in the background.

### Architectural Decision: Coexistence with `Work Surface Poll`

The existing `Work Surface Poll` scheduled job (`ScheduledJobWorkSurfacePoll`, ships `Disabled`, every 15m) polls Mail (`MicrosoftMail`, `Gmail`), Calendar (`MicrosoftCalendar`, `GoogleCalendar`), and Chat (`Slack`, `TeamsChat`, `GoogleChat`) work surfaces for Chief of Staff attention passes. Enabling both jobs naively would poll the same Mail and Teams accounts twice.

**Decision — Single Authoritative Poller per Covered Surface (Fail-Closed Deduplication):**
1. **`Unified Inbox Background Sync`** is the single authoritative background poller for covered inbound-capable Unified Inbox messaging accounts (**Outlook, Shared Mailboxes, Microsoft Teams, Gmail, MJ Collaboration, and Agent Inboxes**). Slack remains excluded until inbound Slack sync is implemented.
2. **`Work Surface Poll`** remains dedicated to **Calendar meeting-prep (`MicrosoftCalendar`, `GoogleCalendar`)**, **`Slack`**, non-Inbox surfaces (**`GoogleChat`**), and any user connected accounts not affirmatively proven to be covered by `Unified Inbox Background Sync`. With `SkipInboxCoveredSurfaces: true` (default in `.work-surface-poll-job.json`), whenever `Unified Inbox Background Sync` is `Active`, `Work Surface Poll` evaluates per-job driver and `AccountIDs` predicates in bounded chunks against each user's complete recognized `MJ: User Connected Accounts` inventory and skips `MicrosoftMail`, `Gmail`, or `TeamsChat` ONLY when every active connection for that provider family is affirmatively proven covered (preserving fallback polling whenever coverage lookup fails, a provider family is unrecognized, or any active connection is unbound/unmapped). Candidate users are ranked by their oldest eligible *uncovered* surface `LastSyncedAt` before applying `MaxUsersPerRun`, preventing mixed-coverage users with stale covered mail preferences from starving other users.

---

## 11. Key Remotable Operations Reference

| Operation Key | Purpose |
|---|---|
| `Inbox.ListChannels` | Lists channel types, connected Inbox accounts (enriched with org `MaxSyncLookbackDays`), and onboarding status. |
| `Inbox.SyncAccount` | Triggers incremental or lookback-bounded full backfill sync (`ForceFullSync`) via the account's `BaseInboxChannelProvider`. |
| `Inbox.UpdateAccountSyncPolicy` | Persists per-account folder allowlist, source tag/correlation flags, clamped `SyncLookbackDays`, and optional `BackgroundSyncIntervalMinutes` override. |
| `Inbox.ListThreads` / `Inbox.GetThread` | Principal-scoped thread listing (via `MJ: User Views`) and hydrated thread detail with Front Door context. |
| `Inbox.Search` | Pre-filtered, zero-prose semantic + keyword search across authorized accounts. |
| `Inbox.SendMessage` / `Inbox.ReplyToThread` / `Inbox.CancelUndoOutbox` | Channel-native rich HTML/text send with outbound backtick normalization and undoable outbox window. |
| `Inbox.GetAttachmentContent` | Principal-scoped binary attachment fetch (`Variant: 'full'`) or per-user cached raster thumbnail (`Variant: 'thumbnail'`). |
| `Inbox.RespondToMeetingInvite` | Principal-scoped meeting invite RSVP (`Accept`, `TentativelyAccept`, `Decline`) with provider calendar write-back and atomic `MetadataJSON.meetingInvite` update. |
| `Inbox.ResolveEntityHovercard` / `Inbox.AttachToRecord` / `Inbox.SubmitLinkFeedback` | Live RLS/FLS hovercard resolution, manual record linking, and sender disambiguation confirmation. |
| `Inbox.ListMessageActions` / `Inbox.ExecuteMessageAction` | Generic Remotable Operation pair powering all `BaseInboxMessageAction` downstream plugins. |
| `Inbox.NotifySpaceGrantRevoked` | Immediate vector deletion, Personal Context Graph edge retraction, and extension notification on revocation. |
