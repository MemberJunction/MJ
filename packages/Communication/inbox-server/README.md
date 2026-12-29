# `@memberjunction/inbox-server`

Core server engine for MemberJunction's **Unified Inbox v3** primitive — zero agent coupling, zero schema migrations required for extensible triage & compiled workflows.

> See the complete architectural & operator guide in [`guides/INBOX_EXTENSIBLE_TRIAGE_GUIDE.md`](../../../guides/INBOX_EXTENSIBLE_TRIAGE_GUIDE.md).

## Core Capabilities

- **First-Class 6-Step MJ Flow Workflow (`Inbox.TriageWorkflow` → `'Inbox: Message Triage Workflow'`) — Smart 3-Tier Intelligence Stack**: `InboxService` (`runIngestionPipeline`, `TriageThread`, and `ReTriageThread`) resolves the org-configured Flow workflow via `ResolveConfiguredWorkflow` (app-scoped or global `MJ: Application Settings` key `Inbox.TriageWorkflow` by UUID or Name → canonical fallback `'Inbox: Message Triage Workflow'`, with explicit `'disabled'` opt-out and fail-closed misconfiguration handling; write-protected against `Developer`/`Integration` via `inbox.%` RLS). Orchestrates **Tier 1** explicit hard user/org policies (`MJ: Inbox Rules`, where `SkipAITriage: true` always takes precedence over smart overrides), **Tier 2** fast Smart Decision Model classification (`Inbox: Fast Decision Triage` via MJ's native `AIDecisionRunner` / `'Default Decision'` over sanitized opaque-ID live `MJ: Inbox Categories`, governed monotonically by `EffectivePolicy.FastDecisionMode: 'Active' | 'Shadow' | 'Off'`, reading content strictly from server-only `AsyncLocalStorage` `ScopeState` so zero message text enters `MJ: AI Agent Runs`, `MJ: AI Agent Run Steps`, or `MJ: Action Execution Logs` — while `MJ: AI Prompt Runs.Messages` retains sanitized prompt/decision inputs under standard MJ prompt auditing), and **Tier 3** automatic escalation to the Smart General LLM (`Inbox: AI Classify Thread` on unrounded confidence `< 0.75` across priority/category/disposition, effective `Urgent`/`High` or `VIP` including rule outcomes, complex/ambiguous, `Snooze`, user steering or rule/user smart overrides, custom `DefaultTriagePromptID`, existing thread `TriageSummary` refresh, `ManualReTriage`, `> 20` categories `TooManyCategories`, `Shadow`/`Off` mode, or Decision timeout/failover). Every step (`Inbox: Load Triage Context`, `Inbox: Evaluate Deterministic Triage Rules`, `Inbox: Fast Decision Triage`, `Inbox: AI Classify Thread`, `Inbox: Apply Triage Outcomes`, `Inbox: Handle Urgent Escalation`) is an overrideable `@RegisterClass(BaseAction, ..., 2)` subclass enforcing `LogValue: false` redaction and the `#8324` Entity-Layer Agent Inbox Binding Guard.
- **4 ClassFactory Plugin Registries:** Channel Providers (`BaseInboxChannelProvider`), Entity Link Resolvers, Promotion Sinks, and Agent Extensions.
- **Declarative Provider Actions:** Providers publish strongly typed `ProviderActionDescriptor` capabilities with portable `SemanticAlias` values (`MoveBucket`, `FlagForFollowUp`, `SyncCategory`, `React`, etc.), risk levels (`ReadOnly`, `LocalMutation`, `ExternalBroadcast`), and `UndoToken` receipts.
  - `OutlookGraphInboxProvider` & `SharedMailboxInboxProvider`: `outlook.moveToFolder`, `outlook.setFlag`, `outlook.setCategories`, bidirectional `ApplyAction` (`MarkRead`/`MarkUnread`/`Star`/`Unstar`/`Archive`/`Reopen`), Microsoft Graph OData v4 subtype-cast attachment listing (`microsoft.graph.fileAttachment/contentId` with HTTP 400 base-`$select` fallback + automatic `AttachmentsJSON IS NULL` backfill), `Prefer: IdType="ImmutableId"`, and fail-closed email reactions (`Supported: false`).
  - `GmailOAuthInboxProvider` (`GmailOAuth`): `gmail.applyLabels` (`SyncCategory`), `gmail.archive` (`MoveBucket`), `gmail.star` (`FlagForFollowUp`), incremental `historyId` sync (strictly `INBOX`-only by default) with lookback-clamped initial sync (`q=after:<unix>`), RFC 2822 MIME send with `X-MJ-Thread-ID`/`X-MJ-Message-ID` correlation headers, on-demand attachment download, user-label auto-creation preserving system labels, and bidirectional `ApplyAction` (`MarkRead`/`MarkUnread`/`Star`/`Unstar`/`Archive`/`Reopen`).
  - `TeamsDelegatedChatInboxProvider`: `teams.addReaction`, Microsoft Graph DriveItem page-1 thumbnails (`/shares/{shareId}/driveItem/thumbnails`), and outbound HTML backtick normalization.
  - `LocalJsonMultiSourceInboxProvider`: `local.moveToFolder`, `local.setFlag`, `local.setCategories`, `local.addReaction` with deterministic `UndoToken` state.
- **Per-User Attachment Thumbnail Cache & Sync Lookback Governance:** `InboxAttachmentThumbnailCache` caches bounded safe raster thumbnails (`Variant: 'thumbnail'` on `Inbox.GetAttachmentContent`) strictly keyed via `UserScopedCacheKey`, and `ResolveOrgMaxSyncLookbackDays` clamps per-account `SyncPolicyJSON.syncLookbackDays` against the admin-configurable `MJ: Application Settings` key **`Inbox.MaxSyncLookbackDays`** (default `365`).
- **Monotonic Hard Org Safety Ceilings:** `Organization → Department → Role → User` intersection for `AllowAutoDisposition`, `AllowAutoWorkflows`, `AllowSmartModelOverride`, `AllowProviderWriteback`, `AllowedProviderActionKeys`, and `AllowedWorkflowAgentIDs`. `ExternalBroadcast` actions always require explicit human confirmation.
- **Smart 3-Tier Decision Stack & Rich Decision Envelope:** Tier 2 fast Decision classification (`AIDecisionRunner` / `'Default Decision'`), automatic escalation to Tier 3 general LLM triage (`<untrusted_message>` fencing and safe T0 entity display names) with optional second-pass `RunSmartOverride`, server-side `SanitizeRecommendedActions`, and compact `MetadataJSON.triageProvenance` persistence (`TriageTier`, `DecisionPromptRunID`, `DecisionModelName`, `EscalationReasons`, `PromptRunID`).
- **Compiled Workflows (`MJ: Inbox Rules`):** Extended conditions (`RecipientAddressContains`, `HasAttachments`, `AccountID`, `TargetRoleNames`) and actions (`SkipAITriage`, `Collapse`, `ProviderActions`, `TriggerActionID`, `TriggerAgentID`, `SmartOverridePromptID`/`SmartOverrideInstructions`) with strict `Agent Auto Send` loop prevention and `MetadataJSON.executedAutomationKeys` idempotency.
- **Unified `InboxUserSettings` (`Inbox/UserSettings`):** Single typed JSON settings contract persisted in `MJ: User Settings` with transparent migration from legacy `Inbox/LayoutState` and `Inbox/TriageSteering`.
- **Server Undo Outbox & Approval Dispatcher (`InboxOutboxDispatcher`):** Keyed HMAC-SHA-256 `TextQuoteAnchor` / `AudienceHash` and click-to-redact `Shared Snapshot` promotion.
- **Generic Meeting Invite Parsing & RSVP (`ics-parser.ts`, `outlook-meeting-parser.ts`, `Inbox.RespondToMeetingInvite`):** Normalizes Microsoft Graph `eventMessageRequest`/`eventMessage` invites (via safe OData v4 subtype casts with graceful 400/404 fallback), Gmail `text/calendar` MIME parts, `.ics` attachments (strictly linear `O(n)` RFC 5545 parser with CLDR Windows timezone + `VTIMEZONE` offset fallback), and `LocalJsonMultiSource` calendar events into `MetadataJSON.meetingInvite` (zero new DB tables), with live RSVP write-back on calendar-backed providers (Outlook Graph & Shared Mailboxes via `/events/{eventId}/accept|tentativelyAccept|decline`, plus `LocalJsonMultiSource`).

## Coach & Provider Action API Surface

| Remote Operation (`BaseRemotableOperation`) | `MJ: Action` (`BaseAction`) | Behavior |
|---|---|---|
| `Inbox.SimulateTriagePlan` | `Simulate Inbox Triage Plan` | 100% read-only dry-run replay over caller's last `1..50` threads (`0` DB writes, `0` provider calls). |
| `Inbox.ApplyTriagePlan` | `Apply Inbox Triage Plan` | Persists rollback snapshot (`Inbox/TriagePlanSnapshots`, max 10) and applies proposed user rules + steering. |
| `Inbox.RollbackTriagePlan` | `Rollback Inbox Triage Plan` | 1-click restores prior rules + steering and deactivates newly created rules for a revision. |
| `Inbox.ExplainThreadTriage` | `Explain Inbox Thread Triage` | `$0` instant provenance, governance lock, and available provider action lookup for a thread. |
| `Inbox.ExecuteProviderAction` | `Execute Inbox Provider Action` | Principal-scoped execution of declared provider actions enforcing monotonic safety ceilings. |
| `Inbox.RespondToMeetingInvite` | — | Principal-scoped meeting invite RSVP (`Accept`, `TentativelyAccept`, `Decline`) with provider write-back and atomic `MetadataJSON.meetingInvite` update. |

## Required Configuration

| Environment Variable | Required | Purpose |
|---|---|---|
| `INBOX_HMAC_SECRET` | **Yes** | Secret key used for HMAC-SHA-256 canonical body digests, `TextQuoteAnchor` digests, `AudienceHash` TOCTOU tokens, and opaque key sealing. Fails closed if unset. |
| `MJ_MOCK_COMM_DIR` | Optional | Directory for `LocalJsonMultiSource` fixture mailboxes when not specified in `InboxAccount.SyncPolicyJSON.mockDir`. |

## Quick Usage Example

```typescript
import {
  InboxService,
  InboxOutboxDispatcher,
  LoadInboxServer,
} from '@memberjunction/inbox-server';

LoadInboxServer();

const inbox = new InboxService();

// 100% read-only simulation before applying changes
const preview = await inbox.SimulateTriagePlan(provider, contextUser, {
  SampleSize: 20,
  ProposedSteeringText: 'Flag board members and enterprise renewals as High.',
});

// Start background outbox + approval sweep during server boot
InboxOutboxDispatcher.Instance.Start(provider, discoveryUser, () => new InboxService());
```
