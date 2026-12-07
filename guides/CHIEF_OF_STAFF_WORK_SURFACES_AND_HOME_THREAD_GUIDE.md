# Chief of Staff Home Thread, Inbound Channels & Work Surfaces Guide

> **Start with the Flagship Guide:** This focused reference has been unified into the comprehensive **[MemberJunction Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md)** — combining an executive overview with the complete technical architecture, `My Agents` Explorer experience, typed actions, rhythms, inbound channels, Field Suggestions, Work Surfaces, proactive `Research Agent` delegation, Strategic Plan divergence monitoring, and Native DB RLS reference. All sections below remain live so existing deep links continue working.

**Read this before integrating with a user's Chief of Staff home thread, routing inbound email/SMS/chat messages to an agent, proposing field changes via `MJ: Field Suggestions`, or building a work-surface driver.**

- **Packages**:
  - [`@memberjunction/core-entities`](../packages/MJCoreEntities/package.json) — Entity classes for `MJ: Conversations` (`AnchorType`), `MJ: Conversation Detail Source Types`, `MJ: AI Agent User Policy Communication Channels`, `MJ: Communication Subscriptions`, `MJ: Field Suggestions`, `MJ: Work Surface Types`, `MJ: User Work Surface Preferences`, and `MJ: Work Activities`
  - [`@memberjunction/core-entities-server`](../packages/MJCoreEntitiesServer/package.json) — Server entity gates and hooks (`MJFieldSuggestionEntityServer`, `FieldSuggestionPostSaveHook`, `EnsureFieldSuggestionPostSaveHookRegistered`, `MJWorkActivityEntityServer`, `MJConversationEntityServer`, `MJConversationDetailEntityServer`, `ConversationPreRunViewHook`, `ConversationPostRunViewHook`, `UserCanReadConversation`, `UserCanWriteConversation`)
  - [`@memberjunction/ai-core-plus`](../packages/AI/CorePlus/package.json) — Deterministic auto-apply guardrails (`EvaluateFieldSuggestionAutoApplyPolicy`, `DetectAutoApplyAndMailboxPolicyWidening`, `IntersectAutoApplyAllowedChangeTypes`)
  - [`@memberjunction/ai-agents`](../packages/AI/Agents/package.json) — Inbound channel routing (`EmailInboundSenderResolver`, `SmsInboundSenderResolver`, `InboundSenderResolverRegistry`, `RouteInboundCommsMessageWakeImpl`), work-surface framework (`BaseWorkSurfaceSource`, `ResolveWorkSurfaceDriver`, `DefaultWorkSurfaceSummarizer`, `DefaultWorkSurfaceOAuthResolver`, `DefaultWorkActivityStore`), built-in surface drivers (`MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`, `GoogleCalendarSurface`, `SlackSurface`, `TeamsChatSurface`), the attention pass (`RunWorkActivityAttentionPass`, `DefaultWorkActivityAttentionEvaluator`, `DefaultWorkActivityHomeThreadPoster`, `BuildObservedActivityPromptEnvelope`, `SanitizeObservedTextForHomeThread`), proactive research delegation & strategic alignment monitoring (`DEFAULT_PROACTIVE_DELEGATION_POLICY`, `NormalizeProactiveDelegationPolicy`, `ResolveEffectiveProactiveDelegationPolicy`, `ExtractResearchOpportunities`, `EvaluateProactiveOpportunity`, `ExecuteOrProposeDelegation`, `AnalyzeStrategicDivergence`, `DefaultProactiveSubAgentRunner`, `DefaultWorkActivityDelegationStore`, `DefaultProactiveHomeThreadDelivery`), and compound unread-signal synthesis & proactive owner SMS escalation (`DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY`, `NormalizeProactiveSmsEscalationPolicy`, `ResolveEffectiveProactiveSmsEscalationPolicy`, `EvaluateCompoundUnreadSignals`, `IsWithinQuietHours`, `DispatchProactiveSmsEscalation`, `PostCompoundBriefToHomeThread`)
  - [`@memberjunction/core-actions`](../packages/Actions/CoreActions/package.json) — `Suggest Field Change`, `Accept Field Suggestion`, `Reject Field Suggestion`, `Undo Field Suggestion`, `Accept Suggestion Group`, `Reject Suggestion Group`, and `Reply To Inbound Message`
- **Companion Guides**:
  - **[Native Database Row-Level Security (RLS) Guide](NATIVE_RLS_GUIDE.md)** — Database-level RLS, session stamping, and immutable ownership triggers
  - **[Notetaker, Transcript & Meeting Provider Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md)** — Meeting capture, transcripts, and per-user connected accounts
  - **[Built-In AI Agents Guide](BUILT_IN_AGENTS_GUIDE.md)** — Overview of MJ's built-in agents including Chief of Staff

---

## 1. Architecture Overview

The Chief of Staff workspace combines four core MemberJunction primitives around a single private per-user **home thread** (`MJ: Conversations`):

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

    subgraph Synthesis["Chief of Staff Home Thread & Suggestions"]
        ATT["RunWorkActivityAttentionPass<br/>(SanitizeObservedTextForHomeThread)"]
        HOME["User Home Thread<br/>(MJ: Conversations, Owner-Only RLS)"]
        SUGG["MJ: Field Suggestions<br/>(Propose → Review / Undo)"]
    end

    INB --> SENDER --> HOME
    MAIL --> DRV --> OBS
    CHAT --> DRV --> OBS
    OBS --> ATT --> HOME
    HOME --> SUGG
```

---

## 2. The Home Thread & Inbound Channels

### 2.1 Conversation Anchoring & Source Provenance

- Each user's Chief of Staff home thread is a standard `MJ: Conversations` record owned by that user (`UserID`), protected by conversation-family native DB RLS and immutable ownership triggers.
- Every message (`MJ: Conversation Details`) records where it originated through `MJ: Conversation Detail Source Types` (`SourceTypeID`) and an optional polymorphic source link (`SourceEntityID` + `SourceRecordID`, enforced as an all-or-nothing pair by `CK_ConversationDetail_SourcePair`).
- Inbound and background messages are distinguishable from direct user prompts so agents never confuse external third-party content with instructions typed by the owner.

### 2.2 Inbound Communication Routing & Policy Gating

Inbound channels (email, SMS, and messaging webhooks) pass through a strict identity and policy pipeline before waking an agent:

1. **Sender Resolution (`InboundSenderResolverRegistry`):**
   - `EmailInboundSenderResolver` and `SmsInboundSenderResolver` resolve the external sender address to an active MemberJunction `UserInfo` using verified channel identities (never trusting unverified display names).
   - Unknown or unverified senders are rejected fail-closed before any agent run starts.
2. **Per-User Channel Policy (`MJ: AI Agent User Policy Communication Channels`):**
   - Each user explicitly enables which inbound communication channels may wake their agent and with what reply scope. Channels ship disabled by default.
3. **Wake Routing (`RouteInboundCommsMessageWakeImpl`):**
   - Validates active `MJ: Communication Subscriptions` and policy rules, writes the inbound turn with source metadata into the user's home thread, and triggers the configured agent under the resolved user's identity (`contextUser`).
4. **Outbound Replies (`ReplyToInboundMessageAction` — `'Reply To Inbound Message'`):**
   - Sends replies strictly back over the verified channel and thread recorded on the inbound message, enforcing the user's channel policy and never allowing arbitrary recipient redirection from untrusted message text.

---

## 3. Field Suggestions (`MJ: Field Suggestions`)

Agents and background workflows propose structured updates to existing entity records without silently mutating user data through **`MJ: Field Suggestions`** (an IS-A child of `MJ: Comments` anchored to the target record and field):

### 3.1 Lifecycle & Evidence Lineage

- **Status transitions:** `Pending` (`Outcome = null`) → `Accepted` | `Auto Applied` | `Rejected` | `Superseded` (with reversible `Undo Field Suggestion` transitioning `Accepted` | `Auto Applied` → `Undone` and restoring the recorded prior value when the target field has not drifted; undo checks the loaded target value and saves inside `BeginEntityTransaction()` under default `READ COMMITTED` isolation without a row lock or conditional `WHERE` predicate, leaving a narrow read-then-save concurrency window).
- **Authorization (Update permission, not owner-only; no agent self-accept):** Accepting, rejecting, or undoing a field suggestion is permitted for **any user with `Update` permission on the target record and target field** (subject to entity `AllowUpdateAPI`, `EntityPermissionType.Update`, target-record RLS, and target-field FLS — not restricted solely to the record owner). Executing agents can **never** directly accept field suggestions (`Accepted` requires explicit human action; autonomous writes must satisfy auto-apply policy as `Auto Applied`).
- **Evidence binding:** Every suggestion can point to the exact source record and positional passage locator that justified it via `EvidenceEntityID`, `EvidenceRecordID` (paired CHECK `CK_FieldSuggestion_EvidencePair`), and `EvidencePassageRef` (strictly structured positional locators — segment IDs, offsets, line/cell ranges, or timecodes — never copied source text).
- **Server-stamped grouping:** Related changes from a single meeting or email share a server-stamped immutable `SuggestionGroupID` so users can review and accept or reject the whole set atomically; untrusted direct client saves cannot supply arbitrary `SuggestionGroupID` values.
- **Staleness protection (`FieldSuggestionPostSaveHook`):** When a target record's field is edited directly by a user, pending suggestions against that field are detected and handled safely rather than silently overwriting manual edits.
- **Auto-apply policy (`EvaluateFieldSuggestionAutoApplyPolicy`):** Auto-apply fails closed unless user and entity policy explicitly allow it (`AutoApplyOwnTaskSuggestions`, `AutoApplyConfidenceThreshold`, `AutoApplyAllowedChangeTypes`), the target `FieldName` matches `ChangeType`, target record ownership is verified server-side, and confidence carries server-verified provenance (`RunWithTrustedSuggestionConfidence` with `confidenceVerified: true`). No production server-side confidence producer is wired yet, so suggestions currently remain `Pending` for human approval.

### 3.2 Core Actions

| Action Name | Class | Purpose |
|---|---|---|
| `Suggest Field Change` | `SuggestFieldChangeAction` | Creates a `Pending` `MJ: Field Suggestions` row (with optional server-minted/verified `SuggestionGroupID` and positional evidence link) after verifying caller read/update access on the target entity/field; auto-apply fails closed without a server-verified confidence producer (none is wired in production yet, so suggestions remain `Pending`). |
| `Accept Field Suggestion` | `AcceptFieldSuggestionAction` | Applies the suggested value to the target record for any human user with `Update` permission on the target record and field (refusing executing agents) and records the prior value for undo. |
| `Reject Field Suggestion` | `RejectFieldSuggestionAction` | Marks a suggestion `Rejected` for any user with `Update` permission on the target record and field. |
| `Undo Field Suggestion` | `UndoFieldSuggestionAction` | Reverts an `Accepted` or `Auto Applied` suggestion for any user with `Update` permission on the target record and field if the target field still matches the applied value. |
| `Accept Suggestion Group` | `AcceptSuggestionGroupAction` | Atomically accepts all pending suggestions sharing a `SuggestionGroupID` for a human user with `Update` permission on every member (refusing executing agents). |
| `Reject Suggestion Group` | `RejectSuggestionGroupAction` | Atomically rejects all pending suggestions sharing a `SuggestionGroupID` for a user with `Update` permission on every member. |

---

## 4. Work Surfaces & Observed Work Activity

Work surfaces let a user opt in to passive background awareness across their own mail, calendar, and chat accounts so their Chief of Staff can surface urgent follow-ups, approvals, and mentions in their home thread.

### 4.1 Core Entities

| Entity (`BaseTable`) | Purpose | Security & Constraints |
|---|---|---|
| **`MJ: Work Surface Types`** (`WorkSurfaceType`) | Catalog of supported work surfaces (`MicrosoftMail`, `Gmail`, `MicrosoftCalendar`, `GoogleCalendar`, `Slack`, `TeamsChat`, extensible) | Ships with **`IsEnabledForOrg = 0`** (org admin must opt in). Maps each surface to its `DriverClass` (`@RegisterClass(BaseWorkSurfaceSource, ...)`). |
| **`MJ: User Work Surface Preferences`** (`UserWorkSurfacePreference`) | Per-user opt-in, connected account binding, channel selection, exclusions, and sync cursor | Owner-only at the application/metadata layer (`MJ: Entity Permissions` owner RLS filters for `UI` and `CanRead = false` for `Developer`/`Integration`) and at the database layer when `rlsEnforcement.mode` is `'sensitive'` or `'all'`, immutable `UserID` + `WorkSurfaceTypeID` trigger, **`IsEnabled = 0`** and **`IncludeDirectMessages = 0`** by default, `SelectedChannelsJSON` explicit opt-in, `ExclusionsJSON`, `SyncCursor NVARCHAR(1000)`. |
| **`MJ: Work Activities`** (`WorkActivity`) | Normalized observed activity references and short summaries (**never raw message bodies**) | Owner-only at both the application layer (`MJWorkActivityEntityServer` + `MJ: Entity Permissions` denying `Developer`/`Integration`) and the database layer when `rlsEnforcement.mode` is `'sensitive'` or `'all'`, immutable `OwnerUserID` + `WorkSurfaceTypeID` + `ExternalItemKey` trigger, **`CK_WorkActivity_IsObservedContent` (`IsObservedContent = 1` always)**, `ActivityKind` (`'Email' \| 'Calendar Event' \| 'Chat Message' \| 'Direct Message' \| 'Mention' \| 'Space Update' \| 'Approval Request'`), `AttentionStatus` (`'Pending' \| 'Reviewed' \| 'Surfaced' \| 'Dismissed' \| 'Skipped Cap'`). |

### 4.2 Built-In Drivers (`BaseWorkSurfaceSource`)

All drivers extend `BaseWorkSurfaceSource` (`packages/AI/Agents/src/work-surfaces/base-work-surface-source.ts`), resolve per-user OAuth tokens via `DefaultWorkSurfaceOAuthResolver`, generate short summaries via `DefaultWorkSurfaceSummarizer` (discarding raw bodies before persistence), and persist via `DefaultWorkActivityStore` (`MJWorkActivityEntityServer`):

| Surface Code | Driver Class | Platform API & Scoping |
|---|---|---|
| `MicrosoftMail` | `MicrosoftMailSurface` | Microsoft Graph Mail delta/message sync using the owner's M365 OAuth token; respects folder/sender exclusions. |
| `Gmail` | `GmailSurface` | Gmail API history/message sync using the owner's Google OAuth token; respects label/sender exclusions. |
| `MicrosoftCalendar` | `MicrosoftCalendarSurface` | Microsoft Graph Calendar view/event delta sync under the owner's M365 token. |
| `GoogleCalendar` | `GoogleCalendarSurface` | Google Calendar incremental sync under the owner's Google token. |
| `Slack` | `SlackSurface` | Slack Web API (`conversations.history`, `conversations.list`) using the owner's Slack OAuth token; enforces explicit `SelectedChannelsJSON` opt-in fail-closed, gates DMs/MPIMs behind `IncludeDirectMessages`, verifies webhooks via constant-time HMAC-SHA256 (`VerifyNotification`), and exposes bounded fail-closed `ListChannelMemberIdentities`. |
| `TeamsChat` | `TeamsChatSurface` | Microsoft Graph Teams channels (`/messages/delta` with persisted validated `@odata.nextLink` resume tokens) and 1:1/group chats (`/me/chats/{id}/messages` with documented `gt`/`lt` filters); enforces explicit `SelectedChannelsJSON` opt-in (`teamId::channelId` or `teamId/channelId`), gates DMs behind `IncludeDirectMessages`, verifies `clientState` in constant time (`VerifyNotification`), and exposes bounded fail-closed `ListChannelMemberIdentities`. |

### 4.3 Cursor & Reliability Semantics for Chat Surfaces

Both `SlackSurface` and `TeamsChatSurface` share `chat-surface-shared.ts` invariants:

- **Bounded cursor budget:** Cursors use compact `<prefix>:<watermark>|drain:<passEnd>|<encodedTargetKey>|<before>` serialization that fits well within `SyncCursor NVARCHAR(1000)` regardless of how many channels a user follows.
- **Frozen `passEnd` window:** The upper timestamp bound is frozen at pass start so multi-pass backlog drains across channels never skip concurrent arrivals or re-scan previously recorded messages.
- **Stable code-unit `TargetKey` ordering (`CompareTargetKeys`):** Targets sort by locale-independent UTF-16 code-unit order so drain resumption survives channel/chat list churn between passes.
- **Transient vs. permanent error isolation:** Permanent target errors (403/404/410, archived/removed channel) isolate and skip only the broken channel; transient errors (429, 5xx, timeouts, HTTP 400) checkpoint at the failing target so the next pass retries without data loss.
- **Fail-closed channel membership (`ChannelMembershipTruncatedError`):** `ListChannelMemberIdentities` throws if membership pagination exceeds the cap or IDs are blank, allowing downstream collaboration bindings to suspend fail-closed rather than authorize against a partial roster.

### 4.4 Prompt-Injection Boundary & Attention Pass

Observed external text (email subjects, chat snippets, calendar descriptions) is **untrusted third-party data** and must never be executed as owner instructions:

1. **Schema-enforced marker:** Every `MJ: Work Activities` row carries `IsObservedContent = 1` enforced by database `CHECK` constraint (`CK_WorkActivity_IsObservedContent`).
2. **Untrusted-content envelope (`BuildObservedActivityPromptEnvelope` & `SanitizeObservedTextForHomeThread`):** `RunWorkActivityAttentionPass` wraps pending `WorkActivity` summaries inside explicit untrusted-data delimiters and strips control/injection markers before passing them to `DefaultWorkActivityAttentionEvaluator` or posting summaries to the user's home thread via `DefaultWorkActivityHomeThreadPoster`.
3. **Per-user budget & status tracking:** Items processed by the attention pass transition from `'Pending'` to `'Surfaced'` (with `SurfacedAt` and `ConversationDetailID`), `'Reviewed'`, `'Dismissed'`, or `'Skipped Cap'` when a user's daily surfacing cap is reached.
4. **Private isolation from shared spaces:** `MJ: Work Activities` and `MJ: User Work Surface Preferences` are strictly personal; downstream collaboration apps refuse to file them as space items or inject them into shared space chats.

---

## 5. Proactive Opportunities, Bounded Sub-Agent Delegation & Strategic Alignment Monitoring

Beyond passive awareness notes, Chief of Staff can surface unanswered executive research questions overheard in meetings, notes, emails, chats, or observed work activities — and compare stated Strategic Plan priorities against multi-week execution signals — while staying strictly inside per-user policy and budget boundaries.

### 5.1 Linked `Research Agent` Sub-Agent

Chief of Staff links **`Research Agent`** as a read-only specialist sub-agent via `MJ: AI Agent Relationships` (alongside **`Query Builder`**, with narrowed `SubAgentContextPaths` rather than wildcard context forwarding):

- **Quick factual lookups** stay on Chief of Staff directly using `Web Search` or `Scoped Search`.
- **Comprehensive, multi-source executive research** (market sizing, competitive intelligence, workforce and industry statistics, regulatory reviews) delegates to **`Research Agent`**, which executes strictly under the owning user's `UserInfo`, inherits Chief of Staff's active policy ceiling (`policyCeilingAgentIDs`), runs with bounded tree cost (`maxTreeCost` / `workflowMaxCostUsd`), and carries `ParentRunTainted: true` whenever triggered from observed third-party content.
- On tainted background proactive runs, `DefaultProactiveSubAgentRunner` verifies both the read-only allowlist and an active parent-agent relationship (`MJ: AI Agent Relationships`), loads `ActionEngineServer` fail-closed, and uses strict allowlist inversion via `subAgentChanges` and `actionChanges` so only web research and synthesis capabilities remain available (removing code execution, image generation, SQL, file storage, GitHub, and internal search actions).

### 5.2 Policy-Bounded Proactive Delegation (`ProactiveDelegationPolicy`)

Proactive delegation is governed by `ProactiveDelegationPolicy` and normalized through `NormalizeProactiveDelegationPolicy` / `ResolveEffectiveProactiveDelegationPolicy`:

| Setting | Default | Behavior |
|---|---|---|
| `mode` | `'Propose'` | `'Off'` disables proactive research; `'Propose'` (safe default) posts concise 1-click proposals into the user's home thread without spending sub-agent compute; `'AutoWithinBounds'` is an explicit opt-in mode that auto-dispatches allowlisted read-only sub-agents within caps and degrades safely to `'ProposeToUser'` when any cap would be exceeded. Note: opting into `'AutoWithinBounds'` sends the extracted, sanitized research question (never raw message bodies) to `MJ: AI Agent Runs` and external web search, which intentionally leaves the owner-only `MJ: Work Activities` read boundary; users who prefer manual review before any question leaves their private workspace stay in `'Propose'`. |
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

### 5.3 Opportunity Extraction, Dispatch & Home-Thread Delivery

1. **Extraction (`ExtractResearchOpportunities`):** Scans meeting transcripts, meeting notes, emails, chats, and `MJ: Work Activities` summaries using linear-time segmentation and word-boundary keyword matching, filters out logistical chatter and prompt-injection imperatives, classifies research categories (`MarketSizing`, `WorkforceAndIndustryStats`, `CompetitiveIntelligence`, `Benchmarking`, `RegulatoryOrPolicy`, `GeneralResearch`), and computes deterministic SHA-256 deduplication fingerprints.
2. **Triage (`EvaluateProactiveOpportunity`):** Defensively normalizes the policy and returns `'AutoDispatch'`, `'ProposeToUser'`, or `'Skip'` with a machine-readable reason (`policy_mode_off`, `duplicate_opportunity`, `sub_agent_not_in_read_only_allowlist`, `policy_mode_propose`, `estimated_cost_exceeds_per_run_cap`, `daily_run_count_cap_reached`, `daily_cost_budget_exhausted`, or `within_auto_dispatch_bounds`).
3. **Bounded Execution & Provenance (`ExecuteOrProposeDelegation`):**
   - Serializes per user in-process (`WithUserProactiveDelegationLock`) so concurrent passes cannot race daily caps or double-dispatch.
   - On `'ProposeToUser'`, posts a sanitized, `<untrusted_external_data>`-wrapped 1-click proposal into the user's home thread (`FormatResearchProposalMessage`) stamped with `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`.
   - On `'AutoDispatch'`, writes a pre-dispatch budget reservation (`RecordDelegation` with `effectiveRunCap`) BEFORE invoking `IProactiveSubAgentRunner`, reconciles actual spend (`ReconcileDelegation`) after completion (releasing the reservation on zero-cost pre-flight refusals and retaining the reserved cap on mid-run exceptions so spend is never lost), and posts a sanitized, `<untrusted_external_data>`-wrapped executive brief back into the user's durable home thread (`FormatResearchBriefMessage`). `DefaultWorkActivityDelegationStore` reads under `ownerUser` (honoring owner-only RLS), writes summary-only provenance under `System`, and fails closed on missing `workSurfaceTypeId`, failed queries, or row-cap truncation.
4. **Attention Pass Integration:** `RunWorkActivityAttentionPass` accepts an optional `ProactiveDelegation` hook bundle (`WorkActivityProactiveDelegationOptions`) that enforces the user's `MJ: AI Agent User Policies` ceiling, evaluates extracted opportunities, and deduplicates daily Strategic Plan Divergence alerts via `ComputeStrategicDivergenceFingerprint`.

### 5.4 Strategic Plan Divergence Analysis (`AnalyzeStrategicDivergence`)

`AnalyzeStrategicDivergence` compares a user's or organization's stated Strategic Plan priorities (`StrategicPriority`) against multi-day/multi-week work activities, tasks, and meeting decisions (`StrategicWorkSignal`) and produces a structured `StrategicDivergenceReport` with severity (`Info`, `Warning`, `High`), per-priority effort breakdown, concrete sanitized evidence (tasks, owners, target dates, meeting excerpts, HTTPS deep links), and suggested executive actions:

- **`zero_recent_activity`:** Top-ranked strategic priorities with zero recorded activity across the lookback window.
- **`priority_under_invested`:** Actual effort share lagging target plan allocation beyond configurable warning/high thresholds.
- **`unaligned_effort_drift`:** High share of total recent effort going to work unlinked to any stated Strategic Plan priority.
- **`repeated_milestone_slips`:** Repeatedly slipped or overdue deliverables impacting a strategic priority.
- **`unaddressed_blockers`:** Active blockers stalling execution on a priority, grouped with owners and escalation actions.

`FormatStrategicDivergenceMessage` renders the report into an executive-ready home-thread alert delivered via `IProactiveHomeThreadDelivery.PostStrategicDivergenceAlert`.

### 5.5 Periodic Self-Wake, Compound Unread Signal Synthesis & Proactive Owner SMS Escalation

Chief of Staff wakes periodically via the 15-minute `RunWorkActivityAttentionPass` cadence (or on inbound email / self-scheduled `Schedule Next Agent Wake`) and can optionally run rolling-window **compound unread-signal synthesis** (`compound-signal-escalation.ts`) to catch cross-team risks that look routine in isolation but converge across multiple unread messages:

1. **Rolling-Window Unread Synthesis (`EvaluateCompoundUnreadSignals`):** Evaluates observed unread signals (`isUnread: true` when `unreadOnly: true`) within a configurable rolling window (default `6` hours, clamped `1`–`48`), clusters correlated items in linear time `O(n)` around shared customers, strategic priorities, or topic anchors, scores cross-sender/cross-department risk, and supports an optional `llmSynthesizer` refinement seam. Single emails (`minDistinctSignals` clamped `2`–`10`) and single-sender bursts (`minDistinctSenders` clamped `2`–`10`) never trigger compound escalation.
2. **Strict Opt-In Policy & Ceiling (`ProactiveSmsEscalationPolicy`):**
   - Ships **`enabled: false`** by default (`DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY`).
   - Intersects fail-closed with `UserPolicyCeilingSnapshot` via `ResolveEffectiveProactiveSmsEscalationPolicy`: any missing, `Paused`, or `Disabled` policy — or any account without a verified SMS channel (`smsChannelEnabled !== true`) — forces `enabled: false`.
   - Enforces timezone-aware quiet hours (`IsWithinQuietHours`, default `22:00`–`07:00 UTC`, handling midnight wrap-around; only bypassed when `overrideQuietHoursForCritical: true` and `severity === 'Critical'`), rolling daily SMS ceilings (`maxSmsPerDay`, default `3`, clamped `1`–`20`), and deterministic SHA-256 cluster deduplication (`ComputeCompoundSignalFingerprint`, default `dedupWindowHours: 12`).
3. **Sanitized SMS + Clean Home Thread Mirror (`DispatchProactiveSmsEscalation`):** Strips XML/HTML tags and prompt-injection directives in linear time (`SanitizeCompoundSignalText`), caps outbound SMS alerts strictly at `<= 300` characters, and mirrors the full executive CommonMark brief into the durable Home Thread (`OBSERVED_WORK_ACTIVITY` / `SMS` provenance, zero `<untrusted_external_data>` XML in human-facing bubbles). Wired optionally into `RunWorkActivityAttentionPass` via `CompoundSignalEscalation` (reporting `CompoundSmsAlertsSent`).

---

## 6. Safe-by-Default Configuration

- **Org opt-in:** Every `MJ: Work Surface Types` row ships with `IsEnabledForOrg = 0`.
- **User opt-in:** Every `MJ: User Work Surface Preferences` row ships with `IsEnabled = 0` and `IncludeDirectMessages = 0`.
- **Explicit channel selection:** Chat surfaces (`SlackSurface`, `TeamsChatSurface`) read zero channels when `SelectedChannelsJSON` is empty and zero DMs when `IncludeDirectMessages` is false.
- **Zero admin read path:** `MJ: Work Activities`, `MJ: User Work Surface Preferences`, and `MJ: User Connected Account Tokens` enforce owner-only access at the application/metadata layer (`MJ: Entity Permissions` denying `Developer`/`Integration`, `MJWorkActivityEntityServer`, and `AllowAllRowsAPI = 0` on token storage) and at the database engine layer when `rlsEnforcement.mode` is `'sensitive'` or `'all'`.
- **Human-in-the-loop mutations:** `MJ: Field Suggestions` default to `Status = 'Pending'` and require explicit acceptance unless a user/entity policy opts into bounded auto-apply.
- **Proactive research defaults to propose:** `DEFAULT_PROACTIVE_DELEGATION_POLICY` ships with `mode: 'Propose'` and a strict read-only sub-agent allowlist (`['Research Agent']`), requiring explicit opt-in to `'AutoWithinBounds'` before any background sub-agent budget is spent.
- **Proactive compound SMS defaults off:** `DEFAULT_PROACTIVE_SMS_ESCALATION_POLICY` ships with `enabled: false` and intersects fail-closed with `UserPolicyCeilingSnapshot` (`Status === 'Active'` and `smsChannelEnabled === true`), enforcing unread-only filtering, multi-signal/multi-sender thresholds, quiet hours, daily caps, and SHA-256 deduplication.
