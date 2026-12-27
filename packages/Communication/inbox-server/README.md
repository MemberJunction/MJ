# `@memberjunction/inbox-server`

Core server engine for MemberJunction's **Unified Inbox v3** primitive — zero agent coupling, zero schema migrations required for extensible triage & compiled workflows.

> See the complete architectural & operator guide in [`guides/INBOX_EXTENSIBLE_TRIAGE_GUIDE.md`](../../../guides/INBOX_EXTENSIBLE_TRIAGE_GUIDE.md).

## Core Capabilities

- **4 ClassFactory Plugin Registries:** Channel Providers (`BaseInboxChannelProvider`), Entity Link Resolvers, Promotion Sinks, and Agent Extensions.
- **Declarative Provider Actions:** Providers publish strongly typed `ProviderActionDescriptor` capabilities with portable `SemanticAlias` values (`MoveBucket`, `FlagForFollowUp`, `SyncCategory`, `React`, etc.), risk levels (`ReadOnly`, `LocalMutation`, `ExternalBroadcast`), and `UndoToken` receipts.
  - `OutlookGraphInboxProvider` & `SharedMailboxInboxProvider`: `outlook.moveToFolder`, `outlook.setFlag`, `outlook.setCategories`, plus bidirectional `ApplyAction` (`MarkRead`/`MarkUnread`/`Star`/`Unstar`/`Archive`/`Reopen`).
  - `GmailOAuthInboxProvider` (`GmailOAuth`): `gmail.applyLabels` (`SyncCategory`), `gmail.archive` (`MoveBucket`), `gmail.star` (`FlagForFollowUp`), incremental `historyId` sync (strictly `INBOX`-only by default), RFC 2822 MIME send with `X-MJ-Thread-ID`/`X-MJ-Message-ID` correlation headers, on-demand attachment download, user-label auto-creation preserving system labels, and bidirectional `ApplyAction` (`MarkRead`/`MarkUnread`/`Star`/`Unstar`/`Archive`/`Reopen`).
  - `TeamsDelegatedChatInboxProvider`: `teams.addReaction`.
  - `LocalJsonMultiSourceInboxProvider`: `local.moveToFolder`, `local.setFlag`, `local.setCategories`, `local.addReaction` with deterministic `UndoToken` state.
- **Monotonic Hard Org Safety Ceilings:** `Organization → Department → Role → User` intersection for `AllowAutoDisposition`, `AllowAutoWorkflows`, `AllowSmartModelOverride`, `AllowProviderWriteback`, `AllowedProviderActionKeys`, and `AllowedWorkflowAgentIDs`. `ExternalBroadcast` actions always require explicit human confirmation.
- **Rich Decision Envelope & Smart-Model Final Override:** Single fast triage pass with `<untrusted_message>` fencing and safe T0 entity display names, optional second-pass `RunSmartOverride`, server-side `SanitizeRecommendedActions`, and compact `MetadataJSON.triageProvenance` persistence.
- **Compiled Workflows (`MJ: Inbox Rules`):** Extended conditions (`RecipientAddressContains`, `HasAttachments`, `AccountID`, `TargetRoleNames`) and actions (`SkipAITriage`, `Collapse`, `ProviderActions`, `TriggerActionID`, `TriggerAgentID`, `SmartOverridePromptID`/`SmartOverrideInstructions`) with strict `Agent Auto Send` loop prevention and `MetadataJSON.executedAutomationKeys` idempotency.
- **Unified `InboxUserSettings` (`Inbox/UserSettings`):** Single typed JSON settings contract persisted in `MJ: User Settings` with transparent migration from legacy `Inbox/LayoutState` and `Inbox/TriageSteering`.
- **Server Undo Outbox & Approval Dispatcher (`InboxOutboxDispatcher`):** Keyed HMAC-SHA-256 `TextQuoteAnchor` / `AudienceHash` and click-to-redact `Shared Snapshot` promotion.

## Coach & Provider Action API Surface

| Remote Operation (`BaseRemotableOperation`) | `MJ: Action` (`BaseAction`) | Behavior |
|---|---|---|
| `Inbox.SimulateTriagePlan` | `Simulate Inbox Triage Plan` | 100% read-only dry-run replay over caller's last `1..50` threads (`0` DB writes, `0` provider calls). |
| `Inbox.ApplyTriagePlan` | `Apply Inbox Triage Plan` | Persists rollback snapshot (`Inbox/TriagePlanSnapshots`, max 10) and applies proposed user rules + steering. |
| `Inbox.RollbackTriagePlan` | `Rollback Inbox Triage Plan` | 1-click restores prior rules + steering and deactivates newly created rules for a revision. |
| `Inbox.ExplainThreadTriage` | `Explain Inbox Thread Triage` | `$0` instant provenance, governance lock, and available provider action lookup for a thread. |
| `Inbox.ExecuteProviderAction` | `Execute Inbox Provider Action` | Principal-scoped execution of declared provider actions enforcing monotonic safety ceilings. |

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
