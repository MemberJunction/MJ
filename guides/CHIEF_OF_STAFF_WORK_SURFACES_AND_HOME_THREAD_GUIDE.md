# Chief of Staff Primary Thread, Inbound Channels & Work Surfaces Guide

> **Start with the Flagship Guide:** This focused reference has been unified into the comprehensive **[MemberJunction Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md)** — combining an executive overview with the complete technical architecture, `My Agents` Explorer experience, typed actions, rhythms, inbound channels, Field Suggestions, Work Surfaces, proactive `Research Agent` delegation, Strategic Plan divergence monitoring, and Native DB RLS reference. All sections below remain live so existing deep links continue working.

**Read this before integrating with a user's Chief of Staff primary thread, routing inbound email/SMS/chat messages to an agent, proposing field changes via `MJ: Field Suggestions`, or building a work-surface driver.**

- **Packages**:
  - [`@memberjunction/core-entities`](../packages/MJCoreEntities/package.json) — Entity classes and access policy for `MJ: Conversations` (`AnchorType`), `MJ: Conversation Detail Source Types`, `MJ: AI Agent User Policy Communication Channels`, `MJ: Communication Subscriptions`, `MJ: Field Suggestions`, `MJ: Work Surface Types`, `MJ: User Work Surface Preferences`, `MJ: Work Activities`, `MJ: User Connected Account Types`, `MJ: User Connected Accounts`, `MJ: User Connected Account Tokens`, and `MJ: User Connected Account Bindings` (`EvaluateConnectedAccountAccess`)
  - [`@memberjunction/core-entities-server`](../packages/MJCoreEntitiesServer/package.json) — Server entity gates and hooks (`MJFieldSuggestionEntityServer`, `FieldSuggestionPostSaveHook`, `EnsureFieldSuggestionPostSaveHookRegistered`, `MJWorkActivityEntityServer`, `MJUserWorkSurfacePreferenceEntityServer`, `MJConversationEntityServer`, `MJConversationDetailEntityServer`, `ConversationPreRunViewHook`, `ConversationPostRunViewHook`, `UserCanReadConversation`, `UserCanWriteConversation`, `MJUserConnectedAccountTypeEntityServer`, `MJUserConnectedAccountEntityServer`, `MJUserConnectedAccountTokenEntityServer`, `MJUserConnectedAccountBindingEntityServer`, `DisconnectUserConnectedAccounts`, `AdminSetWorkSurfaceOptInForUser`, `DisconnectWorkSurfacePreferenceForUser`, `DisconnectConnectedAccountForUser`)
  - [`@memberjunction/ai-core-plus`](../packages/AI/CorePlus/package.json) — Deterministic auto-apply and policy-widening guardrails (`EvaluateFieldSuggestionAutoApplyPolicy`, `DetectAutoApplyAndMailboxPolicyWidening`, `IntersectAutoApplyAllowedChangeTypes`)
  - [`@memberjunction/ai-agents`](../packages/AI/Agents/package.json) — Inbound channel routing (`EmailInboundSenderResolver`, `SmsInboundSenderResolver`, `InboundSenderResolverRegistry`, `RouteInboundCommsMessageWakeImpl`, `ApplyTurnSourceProvenanceToRun`), work-surface framework (`BaseWorkSurfaceSource`, `ResolveWorkSurfaceDriver`, `DefaultWorkSurfaceSummarizer`, `DefaultWorkSurfaceOAuthResolver`, `DefaultWorkActivityStore`), built-in surface drivers (`MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`, `GoogleCalendarSurface`, `SlackSurface`, `TeamsChatSurface`), the attention pass (`RunWorkActivityAttentionPass`, `DefaultWorkActivityAttentionEvaluator`, `DefaultWorkActivityHomeThreadPoster`, `BuildObservedActivityPromptEnvelope`, `SanitizeObservedTextForHomeThread`), proactive research delegation & strategic alignment monitoring (`PROACTIVE_AUTO_MODE_GATED_OFF`, `ALLOWED_TAINTED_PROACTIVE_SUB_AGENTS`, `DEFAULT_PROACTIVE_DELEGATION_POLICY`, `NormalizeProactiveDelegationPolicy`, `ResolveEffectiveProactiveDelegationPolicy`, `ExtractResearchOpportunities`, `EvaluateProactiveOpportunity`, `ExecuteOrProposeDelegation`, `AnalyzeStrategicDivergence`, `DefaultProactiveSubAgentRunner`, `DefaultWorkActivityDelegationStore`, `DefaultProactiveHomeThreadDelivery`), and compound unread-signal synthesis & proactive owner SMS escalation (`DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY`, `NormalizeProactiveSmsEscalationPolicy`, `ResolveEffectiveProactiveSmsEscalationPolicy`, `EvaluateCompoundUnreadSignals`, `IsWithinQuietHours`, `DispatchProactiveSmsEscalation`, `PostCompoundBriefToHomeThread`)
  - [`@memberjunction/core-actions`](../packages/Actions/CoreActions/package.json) — `Suggest Field Change`, `Accept Field Suggestion`, `Reject Field Suggestion`, `Undo Field Suggestion`, `Accept Suggestion Group`, `Reject Suggestion Group`, `Reply To Inbound Message`, and `DefaultUserDelegatedOAuthTokenResolver`
- **Companion Guides**:
  - **[User Connected Accounts & OAuth Architecture Guide](USER_CONNECTED_ACCOUNTS_GUIDE.md)** — Metadata-driven account types, OAuth2 PKCE + API Key/PAT flows, `MJ: User Connected Account Bindings`, SSRF/Redis hardening, and **My Connected Accounts** Explorer app
  - **[Native Database Row-Level Security (RLS) Guide](NATIVE_RLS_GUIDE.md)** — Database-level RLS, session stamping, and immutable ownership triggers
  - **[Notetaker, Transcript & Meeting Provider Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md)** — Meeting capture, transcripts, `BaseNotetaker` / `StandardNotetaker`, and meeting provider credentials
  - **[Built-In AI Agents Guide](BUILT_IN_AGENTS_GUIDE.md)** — Overview of MJ's built-in agents including Chief of Staff

---

## 1. Architecture Overview

The Chief of Staff workspace combines four core MemberJunction primitives around a single private per-user **primary thread** (`MJ: Conversations`, stored on `MJ: AI Agent User Policies.HomeConversationID` for backwards compatibility):

```mermaid
flowchart LR
    subgraph External["External User Channels & Work Surfaces"]
        INB["Inbound Messages<br/>(Email, SMS, Messaging)"]
        MAIL["Mail & Calendar<br/>(Microsoft Graph, Gmail, Google Calendar)"]
        CHAT["Chat Platforms<br/>(Slack, Microsoft Teams)"]
    end

    subgraph Security["Per-User OAuth, Policy & Prompt-Injection Boundary"]
        SENDER["InboundSenderResolverRegistry<br/>+ RouteInboundCommsMessageWakeImpl"]
        DRV["BaseWorkSurfaceSource Drivers<br/>(Summary-Only, Never Raw Bodies)"]
        OBS["MJ: Work Activities<br/>(IsObservedContent = 1, Owner-Only RLS)"]
    end

    subgraph Synthesis["Chief of Staff Primary Thread & Suggestions"]
        ATT["RunWorkActivityAttentionPass<br/>(SanitizeObservedTextForHomeThread)"]
        PRIMARY["User Primary Thread<br/>(MJ: Conversations, Owner-Only RLS)"]
        SUGG["MJ: Field Suggestions<br/>(Propose → Review / Undo)"]
    end

    INB --> SENDER --> PRIMARY
    MAIL --> DRV --> OBS
    CHAT --> DRV --> OBS
    OBS --> ATT --> PRIMARY
    PRIMARY --> SUGG
```

---

## 2. The Primary Thread & Inbound Channels

### 2.1 Conversation Anchoring & Source Provenance

- Each user's Chief of Staff primary thread (pointed to by `MJ: AI Agent User Policies.HomeConversationID`) is a standard `MJ: Conversations` record owned by that user (`UserID`), protected by application-layer ownership gates (`MJConversationEntityServer`, `ConversationPreRunViewHook`), and—when `rlsEnforcement.mode` is `'sensitive'` or `'all'`—conversation-family native DB RLS and immutable ownership triggers. Under **`R6` (`#7266`)**, `MJ: Conversations` uses true soft delete (`DeleteType = 'Soft'`, `CascadeDeletes = false`, `__mj_DeletedAt` filtering on `vwConversations` and child RLS policies), retaining soft-deleted threads and their child rows indefinitely for this release.
- Every message (`MJ: Conversation Details`) records where it originated through `MJ: Conversation Detail Source Types` (`SourceTypeID`) and an optional polymorphic source link (`SourceEntityID` + `SourceRecordID`, enforced as an all-or-nothing pair by `CK_ConversationDetail_SourcePair`).
- Inbound and background messages are distinguishable from direct user prompts so agents never confuse external third-party content with instructions typed by the owner.

### 2.2 Inbound Communication Routing & Policy Gating

Inbound channels (email, SMS, and messaging webhooks) pass through a strict identity and policy pipeline before waking an agent:

1. **Sender Resolution (`InboundSenderResolverRegistry`):**
   - `EmailInboundSenderResolver` and `SmsInboundSenderResolver` resolve the external sender address to an active MemberJunction `UserInfo` using verified channel identities (never trusting unverified display names). For public email webhooks (`requireSenderAuth: true`), `senderAuthVerified === true` is required to earn `verified_owner` trust.
   - Unknown or unverified senders are rejected fail-closed before any agent run starts (`UNVERIFIED_EXTERNAL_SENDER`). When `allowUntrustedRouting: true` is enabled on a dedicated owner identity, the turn is stamped strictly as `senderTrustLevel: 'untrusted_external'` with an untrusted-sender warning banner (`untrustedSenderBoundaryWarning`) in the wake payload so external message content is clearly isolated from owner instructions (additional runtime untrusted-sender action blocking & ingress log/endpoint hardening for `F14`–`F18` remains in progress separately).
2. **Per-User Channel Policy (`MJ: AI Agent User Policy Communication Channels`):**
   - Resolved via `LoadAndResolveEffectiveChannelPolicy`. Each user explicitly enables which inbound communication channels may wake their agent and with what reply scope. Channels ship disabled by default.
3. **Wake Routing (`RouteInboundCommsMessageWakeImpl`) & Provenance (`ApplyTurnSourceProvenanceToRun`):**
   - Validates active `MJ: Communication Subscriptions` and user policy rules (`CheckActivePolicyForAgentAndUser`), resolves the user's primary agent instance and Primary Thread (`ResolveOrCreateHomeConversation`), stamps `SourceTypeID` (`EMAIL` / `SMS`) + `turnSourceTypeId` / `turnSourceTypeName`, and enqueues an immediate wake under `contextUser`.
4. **Outbound Replies (`ReplyToInboundMessageAction` — `'Reply To Inbound Message'`):**
   - Enforces `AuthorizesCaller = true`, verifies read access to a `Direction = 'Receiving'` log, checks active `MJ: AI Bridge Agent Identities` ownership, enforces normalized channel policies (including single-use cryptographically bound `MJ: AI Agent Requests` approvals in `'Reply With Approval'` mode), checks SMS CTIA `STOP` suppressions (`IsEndpointSuppressedForChannel`), and sends strictly back over the inbound log's provider and thread.

---

## 3. Field Suggestions (`MJ: Field Suggestions`)

Agents and background workflows propose structured updates to existing entity records without silently mutating user data through **`MJ: Field Suggestions`** (an IS-A child of `MJ: Comments` anchored to the target record and field):

### 3.1 Lifecycle & Evidence Lineage

- **Status transitions:** `Pending` (`Outcome = null`) → `Accepted` | `Auto Applied` | `Rejected` | `Superseded` (with reversible `Undo Field Suggestion` transitioning `Accepted` | `Auto Applied` → `Undone` and restoring the recorded prior value when the target field has not drifted; undo checks the loaded target value and saves inside `BeginEntityTransaction()` under default `READ COMMITTED` isolation without a row lock or conditional `WHERE` predicate, leaving a narrow read-then-save concurrency window).
- **Authorization (`R5` — Update permission, not owner-only; no agent self-accept):** Accepting, rejecting, or undoing a field suggestion is permitted for **any human user with `Update` permission on the target record and target field** (subject to entity `AllowUpdateAPI`, `EntityPermissionType.Update`, target-record RLS, and target-field FLS — not restricted solely to the record owner). At the action layer (`AcceptFieldSuggestionAction`, `AcceptSuggestionGroupAction`), invocations with an active executing agent context (`AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()` or `params.Context?.AgentID`) are refused fail-closed with `AGENT_ACCEPT_FORBIDDEN`. At the entity server layer (`MJFieldSuggestionEntityServer.validateOutcomeTransition`), updating an existing `Pending` row (`prevOutcome === null`) to `'Accepted'` is likewise refused—even under `System`—when `GetActiveExecutingAgentID()` is set in async context (though `System` creates with an initial `Outcome` or direct entity saves outside an executing-agent ALS scope are not blocked by that check). Autonomous writes must instead satisfy the user's auto-apply policy as `'Auto Applied'`.
- **Evidence binding:** Every suggestion can point to an authorized, readable source record (`EvidenceEntityID`, `EvidenceRecordID` checked via `UserCanReadLinkedRecord`, paired CHECK `CK_FieldSuggestion_EvidencePair`) and a strictly positional `EvidencePassageRef` (`IsValidEvidencePassageRef` — segment IDs, character/byte offsets, line/cell ranges, timecodes, or UUIDs — never copied source text or free prose).
- **Server-stamped grouping:** Related changes from a single meeting or email share a server-stamped immutable `SuggestionGroupID` (`RunWithTrustedSuggestionGroup`) so users can review and accept or reject the whole set atomically; untrusted direct client saves cannot supply arbitrary `SuggestionGroupID` values.
- **Staleness protection (`FieldSuggestionPostSaveHook`):** When a target record's field is edited directly by a user, pending suggestions against that field are detected and superseded safely rather than silently overwriting manual edits.
- **Auto-apply policy (`EvaluateFieldSuggestionAutoApplyPolicy`):** Auto-apply fails closed unless user and entity policy explicitly allow it (`AutoApplyOwnTaskSuggestions`, `AutoApplyConfidenceThreshold`, `AutoApplyAllowedChangeTypes`), the target `FieldName` matches `ChangeType`, target record ownership is verified server-side, and confidence carries server-verified provenance (`RunWithTrustedSuggestionConfidence` with `confidenceVerified: true`). **No production server-side confidence producer is wired yet, so agent-generated suggestions currently remain `Pending` for human review.**

### 3.2 Core Actions

| Action Name | Class | Purpose |
|---|---|---|
| `Suggest Field Change` | `SuggestFieldChangeAction` | Creates a `Pending` `MJ: Field Suggestions` row (with optional server-minted/verified `SuggestionGroupID` and positional evidence link) after verifying caller read/update access on the target entity/field; auto-apply fails closed without a server-verified confidence producer (none is wired in production yet, so suggestions remain `Pending`). |
| `Accept Field Suggestion` | `AcceptFieldSuggestionAction` | Applies the suggested value to the target record for any human user with `Update` permission on the target record and field (refusing active executing agent context with `AGENT_ACCEPT_FORBIDDEN`) and records the prior value for undo. |
| `Reject Field Suggestion` | `RejectFieldSuggestionAction` | Marks a suggestion `Rejected` for any user with `Update` permission on the target record and field. |
| `Undo Field Suggestion` | `UndoFieldSuggestionAction` | Reverts an `Accepted` or `Auto Applied` suggestion for any user with `Update` permission on the target record and field if the target field still matches the applied value. |
| `Accept Suggestion Group` | `AcceptSuggestionGroupAction` | Atomically accepts all pending suggestions sharing a `SuggestionGroupID` for a human user with `Update` permission on every member (refusing active executing agent context with `AGENT_ACCEPT_FORBIDDEN`). |
| `Reject Suggestion Group` | `RejectSuggestionGroupAction` | Atomically rejects all pending suggestions sharing a `SuggestionGroupID` for a user with `Update` permission on every member. |

---

## 4. Work Surfaces & Observed Work Activity

Work surfaces let a user opt in to passive background awareness across their own mail, calendar, and chat accounts so their Chief of Staff can surface urgent follow-ups, approvals, and mentions in their primary thread.

### 4.1 Core Entities

| Entity (`BaseTable`) | Purpose | Security & Constraints |
|---|---|---|
| **`MJ: Work Surface Types`** (`WorkSurfaceType`) | Catalog of supported work surfaces (`MicrosoftMail`, `Gmail`, `MicrosoftCalendar`, `GoogleCalendar`, `Slack`, `TeamsChat`, extensible) | Ships with **`IsEnabledForOrg = 0`** (org admin must opt in). Maps each surface to its `DriverClass` (`@RegisterClass(BaseWorkSurfaceSource, ...)`). |
| **`MJ: User Work Surface Preferences`** (`UserWorkSurfacePreference`) | Per-user opt-in, connected account binding, channel selection, exclusions, and sync cursor | Owner-only at the application/metadata layer (`MJ: Entity Permissions` owner RLS filters for `UI`; `Developer` and `Integration` `EntityPermission` rows removed in `V202612061100` so CodeGen revokes view `SELECT`), **`AllowCaching = false`**, **`TrackRecordChanges = false`**, **`IsEnabled = 0`** and **`IncludeDirectMessages = 0`** by default, enterprise admin (`Owner`) rollout via `WorkSurface.AdminSetOptIn` (`MJ: Audit Logs` notice + sticky `UserOptedOutAt`, `ERR_USER_OPTED_OUT_STICKY`, `ERR_ADMIN_CANNOT_PRESELECT_CHANNELS`), `SelectedChannelsJSON` explicit opt-in (refuses DM IDs fail-closed), `ExclusionsJSON` (with retroactive purge), `SyncCursor NVARCHAR(1000)`. Native database RLS policies remain **off** when `rlsEnforcement.mode = 'off'` (default) and enforce in-DB when `mode` is `'sensitive'` or `'all'`, whereas `trgUserWorkSurfacePreference_ImmutableOwnership` (`V202612050900`) has no `fn_mj_rls_is_table_enforced` check and always fires except for DB bypass roles. |
| **`MJ: Work Activities`** (`WorkActivity`) | Normalized observed activity references and short summaries (**never raw message bodies**, **`R2`**) | Strictly owner-only with zero admin read path across the application layer (`MJWorkActivityEntityServer` + `Developer` and `Integration` `EntityPermission` rows removed in `V202612061100`, revoking view `SELECT`) and—when `rlsEnforcement.mode` is `'sensitive'` or `'all'`—protected by native DB RLS policies (**off** under default `mode = 'off'`, whereas `trgWorkActivity_ImmutableOwnership` in `V202612050900` has no `fn_mj_rls_is_table_enforced` check and always fires except for DB bypass roles), **`AllowCaching = false`**, **`TrackRecordChanges = false`**, **`CK_WorkActivity_IsObservedContent` (`IsObservedContent = 1` always)**, `ActivityKind` (`'Email' \| 'Calendar Event' \| 'Chat Message' \| 'Direct Message' \| 'Mention' \| 'Space Update' \| 'Approval Request'`), `AttentionStatus` (`'Pending' \| 'Reviewed' \| 'Surfaced' \| 'Dismissed' \| 'Skipped Cap'`). |

### 4.2 Built-In Drivers (`BaseWorkSurfaceSource`)

All drivers extend `BaseWorkSurfaceSource` (`packages/AI/Agents/src/work-surfaces/base-work-surface-source.ts`), authorize per-user OAuth tokens via `DefaultWorkSurfaceOAuthResolver` (`EvaluateConnectedAccountAccess` with fail-closed `MJ: User Connected Account Bindings` — see [User Connected Accounts & OAuth Architecture Guide](USER_CONNECTED_ACCOUNTS_GUIDE.md)), generate short summaries via `DefaultWorkSurfaceSummarizer` (discarding ephemeral `SnippetForSummary` raw bodies before persistence), and persist via `DefaultWorkActivityStore` (`MJWorkActivityEntityServer`):

| Surface Code | Driver Class | Platform API & Scoping *(Polling Only Today)* |
|---|---|---|
| `MicrosoftMail` | `MicrosoftMailSurface` | Microsoft Graph Mail delta/message polling under the owner's M365 OAuth token; excludes `private`, `confidential`, and `personal` sensitivity items by default plus folder/sender exclusions (does not fetch Microsoft Purview labels). |
| `Gmail` | `GmailSurface` | Gmail API history/message polling under the owner's Google OAuth token; respects Gmail label/sender exclusions. |
| `MicrosoftCalendar` | `MicrosoftCalendarSurface` | Microsoft Graph Calendar view/event delta polling under the owner's M365 token; excludes `private`, `confidential`, and `personal` sensitivity events by default. |
| `GoogleCalendar` | `GoogleCalendarSurface` | Google Calendar incremental polling under the owner's Google token; excludes `private` and `confidential` visibility events by default. |
| `Slack` | `SlackSurface` | Slack Web API (`conversations.history`, `conversations.list`) polling under the owner's Slack OAuth token; enforces explicit `SelectedChannelsJSON` opt-in fail-closed (refuses `D...` DM IDs), gates DMs/MPIMs behind `IncludeDirectMessages`, verifies webhooks via constant-time HMAC-SHA256 (`VerifyNotification`), and exposes bounded fail-closed `ListChannelMemberIdentities`. |
| `TeamsChat` | `TeamsChatSurface` | Microsoft Graph Teams channels (`/messages/delta` with persisted validated `@odata.nextLink` resume tokens) and 1:1/group chats (`/me/chats/{id}/messages` with documented `gt`/`lt` filters) via polling; enforces explicit `SelectedChannelsJSON` opt-in (`teamId::channelId` or `teamId/channelId`, refuses DM IDs), gates DMs behind `IncludeDirectMessages`, verifies `clientState` in constant time (`VerifyNotification`), and exposes bounded fail-closed `ListChannelMemberIdentities`. |

### 4.3 Cursor & Reliability Semantics for Chat Surfaces

Both `SlackSurface` and `TeamsChatSurface` share `chat-surface-shared.ts` invariants:

- **Bounded cursor budget:** Cursors use compact `<prefix>:<watermark>|drain:<passEnd>|<encodedTargetKey>|<before>` serialization that fits well within `SyncCursor NVARCHAR(1000)` regardless of how many channels a user follows.
- **Frozen `passEnd` window:** The upper timestamp bound is frozen at pass start so multi-pass backlog drains across channels never skip concurrent arrivals or re-scan previously recorded messages.
- **Stable code-unit `TargetKey` ordering (`CompareTargetKeys`):** Targets sort by locale-independent UTF-16 code-unit order so drain resumption survives channel/chat list churn between passes.
- **Transient vs. permanent error isolation:** Permanent target errors (403/404/410, archived/removed channel) isolate and skip only the broken channel; transient errors (429, 5xx, timeouts, HTTP 400) checkpoint at the failing target so the next pass retries without data loss.
- **Fail-closed channel membership (`ChannelMembershipTruncatedError`):** `ListChannelMemberIdentities` throws if membership pagination exceeds the cap or IDs are blank, allowing downstream collaboration bindings to suspend fail-closed rather than authorize against a partial roster.

### 4.3b Deduplication with Unified Inbox Background Sync

**`Unified Inbox Background Sync`** (`InboxBackgroundSyncScheduledJobDriver`, shipped `Active` by default; administrators can disable it as the single org-wide switch) is the single authoritative background poller for covered inbound-capable Unified Inbox accounts (**Outlook, Shared Mailboxes, Microsoft Teams, Gmail, MJ Collaboration, and Agent Inboxes** — persisting triaged, linked messages that Chief of Staff reads deterministically via `Get Inbox Briefing Summary` inside `Assemble My Briefing` and `Search Inbox Messages`). Because Slack inbound polling is not yet implemented in `SlackInboxProvider`, Slack remains excluded from `Unified Inbox Background Sync` coverage and continues to be polled by `Work Surface Poll`. To avoid both double-polling and missed accounts, `Work Surface Poll` defaults to `SkipInboxCoveredSurfaces: true`, skips `MicrosoftMail`, `Gmail`, and `TeamsChat` for a user ONLY when every active matching `MJ: User Connected Accounts` connection is affirmatively proven covered by an active `MJ: Inbox Accounts` row and active scheduled job predicate (failing closed to preserve fallback polling if inventory lookups fail or bindings are unbound), and ranks candidate users by their oldest eligible uncovered surface before applying `MaxUsersPerRun` — keeping `Work Surface Poll` dedicated to **Calendars (`MicrosoftCalendar`, `GoogleCalendar`), `Slack`, `GoogleChat`**, and any uncovered connections. See [UNIFIED_INBOX_GUIDE.md](UNIFIED_INBOX_GUIDE.md#10-scheduled-background-sync-architecture).

### 4.4 Prompt-Injection Boundary & Attention Pass

Observed external text (email subjects, chat snippets, calendar descriptions) is **untrusted third-party data** and must never be executed as owner instructions:

1. **Schema-enforced marker:** Every `MJ: Work Activities` row carries `IsObservedContent = 1` enforced by database `CHECK` constraint (`CK_WorkActivity_IsObservedContent`).
2. **Untrusted-content envelope (`BuildObservedActivityPromptEnvelope` & `SanitizeObservedTextForHomeThread`):** `RunWorkActivityAttentionPass` wraps pending `WorkActivity` summaries inside explicit untrusted-data delimiters and strips control/injection markers before passing them to `DefaultWorkActivityAttentionEvaluator` or posting summaries to the user's primary thread via `DefaultWorkActivityHomeThreadPoster`.
3. **Per-user budget & status tracking:** Items processed by the attention pass transition from `'Pending'` to `'Surfaced'` (with `SurfacedAt` and `ConversationDetailID`), `'Reviewed'`, `'Dismissed'`, or `'Skipped Cap'` when a user's daily surfacing cap is reached.
4. **Private isolation from shared spaces:** `MJ: Work Activities` and `MJ: User Work Surface Preferences` are strictly personal; downstream collaboration apps refuse to file them as space items or inject them into shared space chats.

---

## 5. Proactive Opportunities, Bounded Sub-Agent Delegation & Strategic Alignment Monitoring

Beyond passive awareness notes, Chief of Staff can surface unanswered executive research questions overheard in meetings, notes, emails, chats, or observed work activities — and compare stated Strategic Plan priorities against multi-week execution signals — while staying strictly inside per-user policy and budget boundaries.

### 5.1 Linked `Research Agent` Sub-Agent

Chief of Staff links **`Research Agent`** as a read-only specialist sub-agent via `MJ: AI Agent Relationships` (alongside **`Query Builder`**, with narrowed `SubAgentContextPaths` rather than wildcard context forwarding):

- **Quick factual lookups** stay on Chief of Staff directly using `Web Search` or `Scoped Search`.
- **Comprehensive, multi-source executive research** (market sizing, competitive intelligence, workforce and industry statistics, regulatory reviews) delegates to **`Research Agent`**, which executes strictly under the owning user's `UserInfo`, inherits Chief of Staff's active policy ceiling (`policyCeilingAgentIDs`), runs with bounded tree cost (`maxTreeCost` / `workflowMaxCostUsd`), and carries `ParentRunTainted: true` whenever triggered from observed third-party content.
- On tainted background proactive runs (`PROACTIVE_AUTO_MODE_GATED_OFF = true`, **`G3`**), `DefaultProactiveSubAgentRunner.RunReadOnlySubAgent` verifies both `ALLOWED_TAINTED_PROACTIVE_SUB_AGENTS` and an active parent-agent relationship (`MJ: AI Agent Relationships`), loads `ActionEngineServer` fail-closed, attaches `SecurityEnvelope: { Version: 1, IsRunTainted: true, UntrustedExternalSender: true }`, and uses strict allowlist inversion via `subAgentChanges` and `actionChanges` so only web research and synthesis capabilities remain available (removing code execution, image generation, SQL, file storage, GitHub, and internal search actions).

### 5.2 Policy-Bounded Proactive Delegation (`ProactiveDelegationPolicy`)

Proactive delegation is governed by `ProactiveDelegationPolicy` and normalized through `NormalizeProactiveDelegationPolicy` / `ResolveEffectiveProactiveDelegationPolicy`:

| Setting | Default | Behavior |
|---|---|---|
| `mode` | `'Propose'` | `'Off'` disables proactive research; `'Propose'` (safe default) posts concise 1-click proposals into the user's primary thread without spending sub-agent compute; `'AutoWithinBounds'` is an explicit opt-in mode that auto-dispatches allowlisted read-only sub-agents within caps and degrades safely to `'ProposeToUser'` when any cap would be exceeded. Note: opting into `'AutoWithinBounds'` sends the extracted, sanitized research question (never raw message bodies) to `MJ: AI Agent Runs` and external web search, which intentionally leaves the owner-only `MJ: Work Activities` read boundary; users who prefer manual review before any question leaves their private workspace stay in `'Propose'`. |
| `allowedReadOnlySubAgents` | `['Research Agent']` | Case-insensitive allowlist of read-only sub-agents. Wildcard entries (`*`) are rejected fail-closed; non-allowlisted targets are always skipped (`sub_agent_not_in_read_only_allowlist`). |
| `maxCostPerRunUSD` | `0.50` | Hard per-run USD ceiling for any single auto-dispatched sub-agent run. |
| `maxDailyCostUSD` | `2.50` | Hard rolling UTC-day USD ceiling across all auto-dispatched proactive runs for one user. |
| `maxAutoRunsPerDay` | `3` | Hard rolling UTC-day count ceiling across all auto-dispatched proactive runs for one user. |
| `strategicDivergenceEnabled` | `true` | Enables Strategic Plan Divergence evaluation during periodic reviews and attention passes. |
| `dedupWindowHours` | `72` | Lookback window for SHA-256 question fingerprint deduplication (`ComputeOpportunityFingerprint`) so the same open question is never proposed or dispatched twice. |

Intersection with `MJ: AI Agent User Policies` (`ResolveEffectiveProactiveDelegationPolicy`):
- If no user policy row exists yet, `'AutoWithinBounds'` is narrowed fail-closed to `'Propose'`.
- If the user's policy is `Paused` or `Disabled`, proactive delegation is forced to `'Off'` fail-closed.
- If `CoordinationMode` is anything other than `'Autonomous'` (such as `'Observer'` or `'Coordinator'`), `'AutoWithinBounds'` is narrowed to `'Propose'`.

### 5.3 Opportunity Extraction, Dispatch & Primary-Thread Delivery

1. **Extraction (`ExtractResearchOpportunities`):** Scans meeting transcripts, meeting notes, emails, chats, and `MJ: Work Activities` summaries using linear-time segmentation and word-boundary keyword matching, filters out logistical chatter and prompt-injection imperatives, classifies research categories (`MarketSizing`, `WorkforceAndIndustryStats`, `CompetitiveIntelligence`, `Benchmarking`, `RegulatoryOrPolicy`, `GeneralResearch`), and computes deterministic SHA-256 deduplication fingerprints.
2. **Triage (`EvaluateProactiveOpportunity`):** Defensively normalizes the policy and returns `'AutoDispatch'`, `'ProposeToUser'`, or `'Skip'` with a machine-readable reason (`policy_mode_off`, `duplicate_opportunity`, `sub_agent_not_in_read_only_allowlist`, `policy_mode_propose`, `estimated_cost_exceeds_per_run_cap`, `daily_run_count_cap_reached`, `daily_cost_budget_exhausted`, or `within_auto_dispatch_bounds`).
3. **Bounded Execution & Provenance (`ExecuteOrProposeDelegation`):**
   - Serializes per user in-process (`WithUserProactiveDelegationLock`) so concurrent passes cannot race daily caps or double-dispatch.
   - On `'ProposeToUser'`, posts a sanitized, `<untrusted_external_data>`-wrapped 1-click proposal into the user's primary thread (`FormatResearchProposalMessage`) stamped with `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`.
   - On `'AutoDispatch'`, writes a pre-dispatch budget reservation (`RecordDelegation` with `effectiveRunCap`) BEFORE invoking `IProactiveSubAgentRunner`, reconciles actual spend (`ReconcileDelegation`) after completion (releasing the reservation on zero-cost pre-flight refusals and retaining the reserved cap on mid-run exceptions so spend is never lost), and posts a sanitized, `<untrusted_external_data>`-wrapped executive brief back into the user's durable primary thread (`FormatResearchBriefMessage`). `DefaultWorkActivityDelegationStore` reads under `ownerUser` (honoring owner-only RLS), writes summary-only provenance under `System`, and fails closed on missing `workSurfaceTypeId`, failed queries, or row-cap truncation.
4. **Attention Pass Integration:** `RunWorkActivityAttentionPass` accepts an optional `ProactiveDelegation` hook bundle (`WorkActivityProactiveDelegationOptions`) that enforces the user's `MJ: AI Agent User Policies` ceiling, evaluates extracted opportunities, and deduplicates daily Strategic Plan Divergence alerts via `ComputeStrategicDivergenceFingerprint`.

### 5.4 Strategic Plan Divergence Analysis (`AnalyzeStrategicDivergence`)

`AnalyzeStrategicDivergence` compares a user's or organization's stated Strategic Plan priorities (`StrategicPriority`) against multi-day/multi-week work activities, tasks, and meeting decisions (`StrategicWorkSignal`) and produces a structured `StrategicDivergenceReport` with severity (`Info`, `Warning`, `High`), per-priority effort breakdown, concrete sanitized evidence (tasks, owners, target dates, meeting excerpts, HTTPS deep links), and suggested executive actions:

- **`zero_recent_activity`:** Top-ranked strategic priorities with zero recorded activity across the lookback window.
- **`priority_under_invested`:** Actual effort share lagging target plan allocation beyond configurable warning/high thresholds.
- **`unaligned_effort_drift`:** High share of total recent effort going to work unlinked to any stated Strategic Plan priority.
- **`repeated_milestone_slips`:** Repeatedly slipped or overdue deliverables impacting a strategic priority.
- **`unaddressed_blockers`:** Active blockers stalling execution on a priority, grouped with owners and escalation actions.

`FormatStrategicDivergenceMessage` renders the report into an executive-ready primary-thread alert delivered via `IProactiveHomeThreadDelivery.PostStrategicDivergenceAlert`.

### 5.5 Periodic Self-Wake, Compound Unread Signal Synthesis & Proactive Owner SMS Escalation

Chief of Staff wakes periodically via the 15-minute `RunWorkActivityAttentionPass` cadence (or on inbound email / self-scheduled `Schedule Next Agent Wake`) and can optionally run rolling-window **compound unread-signal synthesis** (`compound-signal-escalation.ts`) to catch cross-team risks that look routine in isolation but converge across multiple unread messages:

1. **Rolling-Window Unread Synthesis (`EvaluateCompoundUnreadSignals`):** Evaluates observed unread signals (`isUnread: true` when `unreadOnly: true`) within a configurable rolling window (default `6` hours, clamped `1`–`48`), clusters correlated items in linear time `O(n)` around shared customers, strategic priorities, or topic anchors, scores cross-sender/cross-department risk, and supports an optional `llmSynthesizer` refinement seam. Single emails (`minDistinctSignals` clamped `2`–`10`) and single-sender bursts (`minDistinctSenders` clamped `2`–`10`) never trigger compound escalation.
2. **Strict Opt-In Policy & Ceiling (`ProactiveSmsEscalationPolicy`):**
   - Ships **`enabled: false`** by default (`DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY`).
   - Intersects fail-closed with `UserPolicyCeilingSnapshot` via `ResolveEffectiveProactiveSmsEscalationPolicy`: any missing, `Paused`, or `Disabled` policy — or any account without a verified SMS channel (`smsChannelEnabled !== true`) — forces `enabled: false`.
   - Enforces timezone-aware quiet hours (`IsWithinQuietHours`, default `22:00`–`07:00 UTC`, handling midnight wrap-around; only bypassed when `overrideQuietHoursForCritical: true` and `severity === 'Critical'`), rolling daily SMS ceilings (`maxSmsPerDay`, default `3`, clamped `1`–`20`), and deterministic SHA-256 cluster deduplication (`ComputeCompoundSignalFingerprint`, default `dedupWindowHours: 12`).
3. **Sanitized SMS + Clean Primary Thread Mirror (`DispatchProactiveSmsEscalation`):** Strips XML/HTML tags and prompt-injection directives in linear time (`SanitizeCompoundSignalText`), caps outbound SMS alerts strictly at `<= 300` characters, and mirrors the full executive CommonMark brief into the durable Primary Thread (`OBSERVED_WORK_ACTIVITY` / `SMS` provenance, zero `<untrusted_external_data>` XML in human-facing bubbles). Wired optionally into `RunWorkActivityAttentionPass` via `CompoundSignalEscalation` (reporting `CompoundSmsAlertsSent`).

---

## 6. Safe-by-Default Configuration

- **Org & User opt-in (`R1`, `R3`):** Every `MJ: Work Surface Types` row ships with `IsEnabledForOrg = 0`, and every `MJ: User Work Surface Preferences` row ships with `IsEnabled = 0` and `IncludeDirectMessages = 0`. Enterprise admin (`Owner`) org rollout uses `WorkSurface.AdminSetOptIn` with prominent WHO/WHEN notice, `MJ: Audit Logs` trail, and permanent sticky `UserOptedOutAt` (`IncludeDirectMessages` stays strictly per-person only).
- **Explicit channel selection:** Chat surfaces (`SlackSurface`, `TeamsChatSurface`) read zero channels when `SelectedChannelsJSON` is empty, reject DM IDs inside channel lists, and read zero DMs when `IncludeDirectMessages` is false.
- **Disconnect lifecycle (`R4`, `DisconnectUserConnectedAccounts` vs. Entity Server):** Disconnecting a connected account via `WorkSurface.DisconnectConnectedAccount` or `POST /oauth/connected-accounts/:typeCode/disconnect` calls **`DisconnectUserConnectedAccounts`** — performing best-effort upstream token revocation **before** opening `RunInEntityTransaction` and inside that atomic transaction deleting vault tokens, bindings, `MJ: Work Activities`, and subscriptions while **disabling** linked `MJ: User Work Surface Preferences` rows (`DisabledPreferences`, keeping previously surfaced Primary Thread notes by default unless `DeleteHomeThreadNotes: true` is opted in). Direct `MJUserConnectedAccountEntityServer` `Save()` (transitioning to `'Disconnected'`/`'Revoked'`) and `Delete()` calls likewise run upstream revocation first and invoke the same cleanup helpers sequentially without a wrapping transaction. Calling `WorkSurface.DisconnectPreference` disables that single preference row and deletes its `MJ: Work Activities` and subscriptions while preserving the connected account and its OAuth tokens for other bound surfaces.
- **Zero admin read path (`R2`):** `MJ: Work Activities`, `MJ: User Work Surface Preferences`, `MJ: User Connected Account Bindings`, and `MJ: User Connected Account Tokens` enforce owner-only access at the application/metadata layer (`Developer` and `Integration` `EntityPermission` rows removed from the work-surface entities in `V202612061100` and zero non-`System` permissions on tokens, `TrackRecordChanges = 0`, `AllowCaching = 0`, `MJWorkActivityEntityServer`, and `AllowAllRowsAPI = 0` on token storage). At the database engine layer, native RLS policies require `rlsEnforcement.mode` to be `'sensitive'` or `'all'` (**off** under default `mode = 'off'`, where native RLS policies and `V202612061200`'s `fn_mj_rls_is_table_enforced` triggers do not block direct DB reads/writes), whereas the connected-account and work-surface ownership triggers — `trgWorkActivity_ImmutableOwnership` and `trgUserWorkSurfacePreference_ImmutableOwnership` (`V202612050900`), `trgUserConnectedAccount_ImmutableOwnership` and `trgUserConnectedAccountBinding_ImmutableOwnership` (`V202612061500`, both dialects), and `trgUserConnectedAccountToken_ImmutableOwnership` (`V202612041000`) — have no `fn_mj_rls_is_table_enforced` check and always fire except for DB bypass roles.
- **Human-in-the-loop mutations (`R5`):** `MJ: Field Suggestions` default to pending (`Outcome = null`), gate review via target-record `Update` permission + FLS, and refuse executing agents at the action layer (`AGENT_ACCEPT_FORBIDDEN` on `AcceptFieldSuggestionAction` / `AcceptSuggestionGroupAction`) as well as on `Pending` → `'Accepted'` entity updates when `AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()` is active (even under `System`; `System` inserts or entity saves outside executing-agent ALS context are not blocked by that check), unless server-trusted confidence provenance (`RunWithTrustedSuggestionConfidence` with `confidenceVerified: true`) and user auto-apply policy explicitly permit bounded `'Auto Applied'` updates; with no production confidence producer wired yet, suggestions remain `Pending` for human review.
- **Proactive research defaults off/propose (`G3`):** `DEFAULT_PROACTIVE_DELEGATION_POLICY` ships with `mode: 'Propose'` and strict read-only allowlist (`['Research Agent']`), while `PROACTIVE_AUTO_MODE_GATED_OFF = true` keeps autonomous dispatch gated off in runtime until F14 approval-bound rollout is authorized.
- **Proactive compound SMS defaults off:** `DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY` ships with `enabled: false` and intersects fail-closed with `UserPolicyCeilingSnapshot` (`Status === 'Active'` and `smsChannelEnabled === true`), enforcing unread-only filtering, multi-signal/multi-sender thresholds, quiet hours, daily caps, and SHA-256 deduplication.

---

## Related Guides & Package References

- [Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md) — End-to-end Chief of Staff architecture, permissions, and status matrix
- [MJ Docs, Comments & Quick Notes Guide](MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md) — Docs, comments, and quick notes surfaced in Chief of Staff
- [Docs, Slides & Sheets Architecture Guide](DOCS_SLIDES_SHEETS_ARCHITECTURE.md) — Shared artifact model for collaborative docs, slides, and sheets
- [Anchored Conversations & Record Comments Guide](ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md) — Anchored threads, typed record comments, and field suggestions
- [Built-In AI Agents Guide](BUILT_IN_AGENTS_GUIDE.md) — Catalog of shipped agents
- [Building AI Agents Guide](BUILDING_AI_AGENTS_GUIDE.md) — Designing and structuring MJ agents
- [Realtime Channels Guide](REALTIME_CHANNELS_GUIDE.md) — Realtime messaging channels and overlays
- [Real-Time Co-Agents Guide](REALTIME_CO_AGENTS_GUIDE.md) — Live session co-agents
- [User Routines Guide](USER_ROUTINES_GUIDE.md) — Scheduled routine dispatch and quiet-hour policies
- [MemberJunction Meet Guide](MJ_MEET_GUIDE.md) — Meeting recording, replay, and Home Hub integration
- [`@memberjunction/ng-conversations` README](../packages/Angular/Generic/conversations/README.md) — Conversation workspace UI components
- [`@memberjunction/ng-realtime-channels` README](../packages/Angular/Generic/realtime-channels/README.md) — Realtime channel adapters and overlays
- [`@memberjunction/ai-agents` README](../packages/AI/Agents/README.md) — Core agent execution runtime
