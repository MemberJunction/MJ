# Extensible Inbox Triage, Declarative Provider Actions & Compiled Workflow Engine

> **Companion guides:** See the **[Unified Inbox Guide](UNIFIED_INBOX_GUIDE.md)** for core workspace architecture, Front Door context, `MJ: User Views`, `BaseInboxMessageAction`, Personal Context Graph, and semantic search; see the **[User Connected Accounts Guide](USER_CONNECTED_ACCOUNTS_GUIDE.md)** for OAuth PKCE custody and agent bindings.

> **Zero database migrations.** Every capability in this architecture layers cleanly onto existing Unified Inbox v3 tables and JSON columns (`InboxGovernancePolicy.ConfigJSON`, `InboxRule.ConditionsJSON`/`ActionsJSON`, `InboxMessage.MetadataJSON`, `InboxChannelType.CapabilitiesJSON`, `MJ: User Settings`, `MJ: Actions`, `MJ: AI Prompts`).

---

## 1. The Streamlined 3-Part Model

MemberJunction's Inbox triage and workflow architecture separates **non-negotiable organizational safety**, **fast default classification**, and **user-tuned compiled automation**:

1. **Part 1 — Hard Org Safety Ceilings (`InboxGovernancePolicyEngine`):** Monotonic `Organization → Department → Role → User` ceilings stored in `MJ: Inbox Governance Policies.ConfigJSON`. Lower tiers can only tighten (never loosen) capabilities, allowlists, or confirmation gates.
2. **Part 2 — Declarative Provider-Specific Action Plugins (`BaseInboxChannelProvider`):** Channel drivers declare strongly typed capabilities (`ProviderActionDescriptor`) with cross-provider semantic aliases (`MoveBucket`, `FlagForFollowUp`, `SyncCategory`, `React`, etc.), risk classifications (`ReadOnly`, `LocalMutation`, `ExternalBroadcast`), and optional `UndoToken` receipts.
3. **Part 3 — Smart 3-Tier Intelligence Stack, Compiled Workflows & Conversational Coach:**
   - **Tier 1 — Explicit Hard User/Org Policies (`MJ: Inbox Rules`):** Runs first for explicit deterministic user/org policies (such as auto-archiving `noreply@` receipts, applying Org Locks, invoking declarative `ProviderActions`, or triggering `MJ: Actions` / Flow Agents). An explicit `SkipAITriage: true` policy rule (or disabled ingestion governance `EnableAITriage: false`) always short-circuits both AI tiers on ingestion, taking precedence over any smart override settings.
   - **Tier 2 — Fast Smart Decision Model (`Inbox: Fast Decision Triage` via `AIDecisionRunner`):** Calls MJ's native Decision Engine (`'Default Decision'` prompt: Gemini Decision 2 → Jev → LLM Decision) with sanitized, opaque-ID (`cat_0`, `cat_1`, ...) live `MJ: Inbox Categories` (`Choice` options) alongside `priority`, `needsReply`, `disposition` (`Keep` / `Archive` / `Snooze`), and `isComplexOrAmbiguous` in milliseconds (bounded by a 20-second timeout covering the Decision call and its failover chain) — resolving high-confidence routine threads cleanly without invoking a heavier general LLM. Controlled monotonically via `EffectivePolicy.FastDecisionMode` (`'Active'` default | `'Shadow'` observe-only telemetry | `'Off'` direct to Tier 3) or priority-2 subclass override `GetFastDecisionMode()`. Note: threads settled directly by Tier 2 persist category, priority, `NeedsReply`, and confident executable disposition without generating a prose `TriageSummary`, suggested tags, follow-up, or draft proposal; threads with an existing `TriageSummary` or a custom org `DefaultTriagePromptID` automatically escalate to Tier 3 so summaries stay fresh and custom prompts are never bypassed.
   - **Tier 3 — Smart General LLM Escalation (`Inbox: AI Classify Thread` + `RunSmartOverride`):** Automatically escalates from Tier 2 to the smart general LLM (`AIPromptRunner` with `<untrusted_message>` single-pass linear `<`/`>` escaping, safe T0 resolved entity display names `EntityName: DisplayName`, and optional rich Decision Envelope / Smart-Model Final Override) whenever unrounded Decision confidence across `priority`, `category`, or `disposition` is below threshold (`< 0.75`), effective priority (including deterministic rule priority) is `Urgent`/`High`, the thread or rule outcome is `VIP`, `isComplexOrAmbiguous >= 0.5`, `disposition === 'Snooze'` (requires `SnoozeUntilIso`), personal user steering or rule/user smart overrides apply, a custom `DefaultTriagePromptID` is configured, an existing thread `TriageSummary` needs refresh, `ManualReTriage` is requested (bypassing Tier 2 directly), the category catalog exceeds 20 options (`TooManyCategories`), `FastDecisionMode` is `'Shadow'`/`'Off'`, or the Decision model times out/is unavailable (graceful fail-over — never silently dropping intelligence!). If Tier 3 subsequently fails or its prompt is unavailable during ingestion, Step 5 preserves Tier 2's category/priority/`NeedsReply` with `Disposition` stripped so failed-escalation fallbacks never auto-archive.
   - **Conversational Coach Lifecycle (`SimulateTriagePlan` → `ApplyTriagePlan` → `RollbackTriagePlan` → `ExplainThreadTriage`):** Lets users and AI agents preview plan changes read-only against real threads, apply them atomically with rollback snapshots, and explain any thread's classification instantaneously.

### End-to-End Ingestion & Triage Pipeline (First-Class 6-Step MJ Flow Workflow)

`InboxService` (`runIngestionPipeline`, `TriageThread`, and `ReTriageThread`) executes triage through the org-pluggable 6-step MJ Flow workflow **`Inbox: Message Triage Workflow`** (`metadata/agents/.inbox-message-triage-workflow.json`), resolved via `ResolveConfiguredWorkflow` (`MJ: Application Settings` key `Inbox.TriageWorkflow` — supporting UUID or Name overrides, app-scoped overrides, explicit `'disabled'` opt-out, and fail-closed misconfiguration reporting). Every stage is an overrideable `@RegisterClass(BaseAction, ..., 2)` subclass (`InboxLoadTriageContextAction`, `InboxEvaluateDeterministicRulesAction`, `InboxFastDecisionTriageAction`, `InboxAIClassifyThreadAction`, `InboxApplyTriageOutcomesAction`, `InboxHandleUrgentEscalationAction`) with `LogValue: false` redaction on object parameters and full enforcement of the `#8324` Entity-Layer Agent Inbox Binding Guard so unbound chat agents cannot read or mutate user mailboxes.

> **Why Tier 2 uses an `@RegisterClass(BaseAction)` step calling `AIDecisionRunner` instead of a raw `StepType: 'Decision'` Flow node:**
> 1. **Zero-Content Workflow Execution Logs (`#8324` / H1):** Raw `StepType: 'Decision'` steps read `state` from the Flow's persisted `payload` (`MJ: AI Agent Runs.FinalPayload` / `MJ: AI Agent Run Steps`). `InboxFastDecisionTriageAction` reads email subject/sender/body strictly from in-memory server-only `AsyncLocalStorage` `ScopeState`, keeping raw message text completely out of `MJ: AI Agent Runs`, `MJ: AI Agent Run Steps`, and `MJ: Action Execution Logs` (likewise, `DefaultInboxWorkflowExecutor` forwards ONLY opaque record IDs — `ThreadID`, `MessageID`, `AccountID` — to rule-triggered `MJ: Actions` and `Execute Agent`, never raw `Subject` or `SenderAddress`). *(Note: both Tier 2 `AIDecisionRunner` and Tier 3 `AIPromptRunner` still write their sanitized prompt/decision messages to `MJ: AI Prompt Runs.Messages` under standard MJ prompt audit retention — configure prompt-run retention/access separately if your compliance policy restricts `MJ: AI Prompt Runs`.)*
> 2. **Live Dynamic Sanitized Categories:** Org/user `MJ: Inbox Categories` are dynamic DB rows sorted deterministically (Personal over Organization), sanitized, and injected at runtime via `BuildInboxDecisionQuestions(categories)` using opaque option IDs (`cat_0`, `cat_1`, ...) mapped back server-side rather than static JSON baked into `AIAgentStep.Configuration`.
> 3. **Graceful Escalation & Overridability:** Rather than failing a Flow run when confidence falls below `minConfidence` or when a Decision vendor is unconfigured, `InboxFastDecisionTriageAction` emits privacy-safe `NeedsDeepLLM` + allowlisted `EscalationReasons` so the Flow escalates cleanly to Tier 3 (`AI Classify and Triage`), and exposes overridable `EvaluateDecision`, `EvaluateEscalation`, `GetFastDecisionMode`, and `GetDecisionConfidenceThreshold` hooks for priority-2 subclass customization.

```mermaid
flowchart TD
    A["Inbound Message Synced / ManualReTriage"] --> B{"AuthoredBy == 'Agent Auto Send'?"}
    B -- "Yes (Loop Guard)" --> C["Persist Only (Skip Workflows)"]
    B -- "No" --> D["Step 1: Load Context (Org Ceilings, UserSettings, Categories, T0 Entity Links)"]
    D --> E["Step 2 (Tier 1): Evaluate Hard User/Org Policies (MJ: Inbox Rules)"]
    E --> G{"Explicit SkipAITriage Policy or Ingestion AI Disabled?"}
    G -- "Yes (Hard Policy Bypass)" --> J["Step 5: Apply Outcomes, Provenance & Compiled Workflows"]
    G -- "No" --> F["Step 3 (Tier 2): Fast Smart Decision Model (AIDecisionRunner / Default Decision)"]
    F --> H{"NeedsDeepLLM? (LowConf / Urgent-High / VIP / Complex / Steering / Manual / Unavailable)"}
    H -- "No (Confident Routine Thread)" --> J
    H -- "Yes (Auto-Escalate)" --> I["Step 4 (Tier 3): Smart General LLM Triage (+ Optional Smart Override)"]
    I --> J
    J --> K{"Priority == Urgent or IsVIP?"}
    K -- "Yes" --> L["Step 6: Conditional Urgent / VIP Hook (Extensible Priority-2 Action)"]
    K -- "No" --> M["Done (triageProvenance + Source Sync)"]
    L --> M
```

### Conversational Coach Lifecycle

```mermaid
sequenceDiagram
    participant U as User / Coach Agent
    participant OP as Inbox Remote Op / MJ Action
    participant SVC as InboxService
    participant DB as MJ Database (Principal RLS)

    U->>OP: Inbox.SimulateTriagePlan (ProposedRules, Steering, SampleSize=20)
    OP->>SVC: SimulateTriagePlan (100% READ-ONLY)
    SVC->>DB: Read caller's last N threads (0 writes, 0 provider calls)
    SVC-->>U: Before -> After diff table + Warnings + WouldSkipAI counts

    U->>OP: Inbox.ApplyTriagePlan (ProposedRules, Steering, Summary)
    OP->>SVC: ApplyTriagePlan
    SVC->>DB: Save Rollback Snapshot (Inbox/TriagePlanSnapshots, max 10)
    SVC->>DB: Save User Rules & Inbox/UserSettings (Triage.SteeringInstructions)
    SVC-->>U: PlanRevisionID + CreatedRuleIDs + UpdatedRuleIDs

    U->>OP: Inbox.ExplainThreadTriage (ThreadID)
    OP->>SVC: ExplainThreadTriage ($0 instant lookup)
    SVC-->>U: triageProvenance + LockedByTier + AvailableProviderActions

    U->>OP: Inbox.RollbackTriagePlan (RevisionID)
    OP->>SVC: RollbackTriagePlan
    SVC->>DB: Deactivate newly created rules & restore exact prior rules + steering
    SVC-->>U: RolledBackRevisionID + RestoredRuleIDs + DeactivatedRuleIDs
```

---

## 2. Decision Envelope & Prompt-Injection Defense Model

The Tier 3 smart general LLM triage prompt (`Inbox: Categorize & Prioritize Message`, `metadata/prompts/templates/inbox/inbox-categorize-prioritize.template.md`) emits a 100% backward-compatible JSON Decision Envelope payload:

```json
{
  "categoryName": "Executive",
  "priority": "High",
  "summary": "Board member requested Q2 renewal deck by Friday.",
  "needsReply": true,
  "tags": ["Renewals", "Board"],
  "disposition": "Keep",
  "snoozeUntilIso": null,
  "followUp": {
    "dueAtIso": "2026-03-20T17:00:00.000Z",
    "owner": "Me",
    "commitmentText": "Send Q2 renewal deck"
  },
  "draftProposal": {
    "shouldPropose": true,
    "intentSummary": "Confirm Friday delivery of the Q2 renewal deck",
    "tone": "concise",
    "replyKind": "Reply"
  },
  "recommendedActions": [
    {
      "kind": "ProviderAction",
      "key": "outlook.setFlag",
      "label": "Flag for Follow-Up",
      "params": { "flagStatus": "flagged" },
      "requiresConfirmation": false
    }
  ],
  "reasoning": "Sender matched People: Henri Dubois and referenced Order Headers: R-904.",
  "confidence": 0.94
}
```

### Compact Provenance Persistence (`MetadataJSON.triageProvenance`)

After triage completes, `InboxService` writes a compact `InboxTriageProvenance` object onto the thread's latest message `MetadataJSON.triageProvenance`:

| Field | Type | Description |
|---|---|---|
| `MatchedRuleIDs` / `MatchedRuleNames` | `string[]` | Deterministic rules that matched this message. |
| `Reasoning` | `string \| null` | Sanitized rationale (capped at 240 characters). |
| `Confidence` | `number \| null` | Clamped to `[0, 1]`. |
| `Disposition` | `'Keep' \| 'Archive' \| 'Snooze' \| 'Collapse' \| 'BundleDigest' \| null` | Applied only when `EffectivePolicy.AllowAutoDisposition === true`. |
| `FollowUp` | `InboxTriageFollowUp \| null` | Extracted due date, owner (`Me` / `Them` / `Team`), and commitment text. |
| `DraftProposal` | `InboxTriageDraftProposal \| null` | Advisory reply draft intent/tone/kind (never auto-sends). |
| `RecommendedActions` | `InboxRecommendedAction[]` | Server-sanitized action chips surfaced in the Provenance Popover. |
| `TriageTier` | `'HardPolicy' \| 'FastDecision' \| 'GeneralLLM'` | Which tier of the 3-Tier Intelligence Stack produced the final triage classification (Smart-Model Final Override sets `SmartOverrideApplied: true` on `GeneralLLM`). |
| `DecisionPromptRunID` | `string \| null` | Audit link to the Tier 2 Decision Engine `MJ: AI Prompt Runs` record (when Tier 2 ran). |
| `DecisionModelName` | `string \| null` | Executed Tier 2 Decision model name (e.g. `'Gemini Decision 2'`, `'Jev'`). |
| `EscalationReasons` | `InboxDecisionEscalationReason[]` | Allowlisted reasons that triggered escalation from Tier 2 to Tier 3 (`DecisionModelUnavailable`, `FastDecisionDisabled`, `ShadowMode`, `LowConfidence`, `HighOrUrgentPriority`, `VIPThread`, `ComplexOrAmbiguous`, `DispositionRequiresDetails`, `UserSteeringConfigured`, `RuleSmartOverride`, `UserSmartOverride`, `CustomPromptConfigured`, `ExistingSummaryRefresh`, `ManualReTriage`, `TooManyCategories`). |
| `SmartOverrideApplied` | `boolean` | `true` when the second-pass Smart-Model Override refined the result. |
| `PromptRunID` | `string \| null` | Audit link to `MJ: AI Prompt Runs`. |
| `ExecutedActions` | `InboxExecutedAutomationSummary[]` | Audit trail of compiled workflow steps executed on this message. |

### Prompt-Injection Defenses (Defense-in-Depth)

1. **Tag Fencing (Prompt-Only Linear Escaping):** All untrusted sender, subject, body, baseline override snapshot, and category display fields undergo bounded single-pass O(n) linear escaping (`<` → `&lt;`, `>` → `&gt;`, stripping ASCII control chars) in `SanitizeUntrustedMessageField` and `SanitizeUserTriageSteering` strictly when constructing LLM prompt blocks (with sender addresses formatted in parentheses `Name (address)` so no raw `<...>` delimiters wrap untrusted fields). Stored and outgoing fields (user steering at rest, triage reasoning, follow-ups, draft proposals, and recommended action labels/params such as `Clients > Acme`) use `NormalizePlainTextField` so legitimate `<`/`>` characters are never HTML-entity-corrupted at rest or on mail providers. Tier 2 category choices additionally use opaque option IDs (`cat_0`, `cat_1`, ...) mapped back server-side.
2. **Safe T0 Entity Context:** Only `EntityName: DisplayName` strings from non-dismissed, principal-readable `MJ: Inbox Entity Links` are passed — never raw sensitive entity field values.
3. **Server-Side Action Sanitization (`SanitizeRecommendedActions`):**
   - Drops any action key matching destructive or outbound-send patterns (`send`, `reply`, `forward`, `broadcast`, `delete`, `purge`, `erase`).
   - Drops any `ProviderAction` key that is not declared by the thread's channel driver, not in `AllowedProviderActionKeys`, or classified as `ExternalBroadcast`.
   - Always forces `RequiresConfirmation: true` on LLM-recommended `MJAction` and `FlowAgent` items.
4. **Org Shared Isolation:** Personal `SteeringInstructions` and user-level Smart Overrides are strictly disabled on `Org Shared` mailboxes.

---

## 3. Declarative Provider-Specific Action Plugins

Channel drivers extending `BaseInboxChannelProvider` expose native actions via three virtual methods:

- `GetDeclaredActions(): ReadonlyArray<ProviderActionDescriptor>`
- `ResolveActionKeyBySemanticAlias(alias: ProviderActionSemanticAlias): ProviderActionDescriptor | null`
- `ExecuteProviderAction(ctx, input): Promise<InboxExecuteProviderActionResult>`

### Built-In Provider Action Catalog

| Driver | `ActionKey` | `SemanticAlias` | `RiskLevel` | Graph / Runtime Behavior |
|---|---|---|---|---|
| `OutlookGraph` & `SharedMailbox` | `outlook.moveToFolder` | `MoveBucket` | `LocalMutation` | Resolves folder by ID or display name via `ListAccountFolders` → `POST .../messages/{id}/move` |
| `OutlookGraph` & `SharedMailbox` | `outlook.setFlag` | `FlagForFollowUp` | `LocalMutation` | `PATCH .../messages/{id}` with `{ flag: { flagStatus, dueDateTime? } }` |
| `OutlookGraph` & `SharedMailbox` | `outlook.setCategories` | `SyncCategory` | `LocalMutation` | Delegates to `SetSourceTags` (preserving existing user categories) |
| `GmailOAuth` | `gmail.applyLabels` | `SyncCategory` | `LocalMutation` | Delegates to `SetSourceTags` (auto-creates missing user labels via `POST /labels`, preserves system labels `INBOX`/`UNREAD`) |
| `GmailOAuth` | `gmail.archive` | `MoveBucket` | `LocalMutation` | Removes `INBOX` (or moves to a target label while removing `INBOX`) via `POST /messages/{id}/modify` |
| `GmailOAuth` | `gmail.star` | `FlagForFollowUp` | `LocalMutation` | Adds or removes `STARRED` via `POST /messages/{id}/modify` |
| `TeamsDelegatedChat` | `teams.addReaction` | `React` | `LocalMutation` | Delegates to `ToggleReaction` (`setReaction` / `unsetReaction`) |
| `LocalJsonMultiSource` | `local.moveToFolder`, `local.setFlag`, `local.setCategories`, `local.addReaction` | `MoveBucket`, `FlagForFollowUp`, `SyncCategory`, `React` | `LocalMutation` | Deterministic in-memory overlays with `UndoToken` for testing & demo |

> `OutlookGraphInboxProvider` and `SharedMailboxInboxProvider` also implement bidirectional `ApplyAction` (`MarkRead`/`MarkUnread` via `PATCH { isRead }`, `Star`/`Unstar` via `PATCH { flag }`, `Archive`/`Reopen` via `POST /move` to `archive`/`inbox`).

### Authoring a Custom Provider Action Plugin

```typescript
import { RegisterClass } from '@memberjunction/global';
import {
  BaseInboxChannelProvider,
  type InboxChannelProviderContext,
  type InboxExecuteProviderActionInput,
  type InboxExecuteProviderActionResult,
  type ProviderActionDescriptor,
} from '@memberjunction/inbox-server';

const ZENDESK_ACTIONS: ReadonlyArray<ProviderActionDescriptor> = [
  {
    ActionKey: 'zendesk.transitionStatus',
    DisplayName: 'Transition Ticket Status',
    Description: 'Move a Zendesk ticket to open, pending, or solved.',
    SemanticAlias: 'TransitionStatus',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      {
        Name: 'status',
        Label: 'Ticket Status',
        Type: 'enum',
        Required: true,
        Options: [
          { Value: 'open', Label: 'Open' },
          { Value: 'pending', Label: 'Pending' },
          { Value: 'solved', Label: 'Solved' },
        ],
      },
    ],
  },
];

@RegisterClass(BaseInboxChannelProvider, 'ZendeskTickets')
export class ZendeskTicketsInboxProvider extends BaseInboxChannelProvider {
  public readonly DriverClass = 'ZendeskTickets';
  // ... Capabilities, SyncAccount, DispatchMessage ...

  public override GetDeclaredActions(): ReadonlyArray<ProviderActionDescriptor> {
    return ZENDESK_ACTIONS;
  }

  public override async ExecuteProviderAction(
    ctx: InboxChannelProviderContext,
    input: InboxExecuteProviderActionInput,
  ): Promise<InboxExecuteProviderActionResult> {
    if (input.ActionKey === 'zendesk.transitionStatus') {
      const nextStatus = String(input.Params?.['status'] ?? 'pending');
      // Call Zendesk API using ctx.Principal / delegated credential...
      return {
        Success: true,
        PropagatedToSource: true,
        UndoToken: { previousStatus: 'open', status: nextStatus },
      };
    }
    return super.ExecuteProviderAction(ctx, input);
  }
}
```

---

## 4. Compiled Workflows, Loop Prevention & Idempotency

`MJ: Inbox Rules` supports extended JSON conditions and actions without any schema changes:

### Extended `ConditionsJSON`

- `RecipientAddressContains?: string` — matches any To/CC/BCC recipient address (case-insensitive substring).
- `HasAttachments?: boolean` — matches whether the message has non-empty attachments.
- `AccountID?: string` — scopes a rule to a single connected `MJ: Inbox Accounts` ID (`UUIDsEqual`).
- `TargetRoleNames?: string[]` — matches when the caller holds any listed role in `user.UserRoles`.

### Extended `ActionsJSON`

- `SkipAITriage?: boolean` — explicit hard-policy bypass skipping Tier 2 Fast Decision and Tier 3 General LLM when this deterministic policy rule matches (e.g., auto-archiving `noreply@` system receipts).
- `Collapse?: boolean` — collapses noisy threads by incrementing `CollapsedCount`.
- `ProviderActions?: Array<{ ActionKey?: string; SemanticAlias?: ProviderActionSemanticAlias; Params?: Record<string, string | number | boolean> }>` — executes declarative provider actions (resolved portably by `SemanticAlias` or explicitly by `ActionKey`).
- `TriggerActionID?: string` — invokes an `MJ: Actions` record via `ActionEngineServer` under `principal.ContextUser`.
- `TriggerAgentID?: string` — invokes an `MJ: AI Agents` Flow Agent via core `'Execute Agent'` under `principal.ContextUser` (gated by `AllowedWorkflowAgentIDs`).
- `SmartOverrideInstructions?: string` / `SmartOverridePromptID?: string` — forces a Smart-Model Final Override pass on matched threads.

### Loop Prevention & Idempotency Guarantees

1. **Agent Auto-Send Loop Guard:** Messages with `AuthoredBy === 'Agent Auto Send'` NEVER trigger compiled workflow actions (`ProviderActions`, `TriggerActionID`, `TriggerAgentID`).
2. **Per-Message Fenced Idempotency Key:** Every executed workflow step atomically reserves `${accountId}:${messageId}:${ruleId}:${actionKey}` in `InboxMessage.MetadataJSON.executedAutomationKeys` alongside a unique per-reservation fencing token in `executedAutomationTokens` BEFORE external dispatch. Confirmed pre-effect failures release only the matching token (or enqueue `pendingReleaseAutomationKeys`/`pendingReleaseAutomationTokens`), so re-syncing, concurrent retries, or delayed retry markers NEVER duplicate an automation or erase a newer worker's successful reservation.

---

## 5. Unified `InboxUserSettings` (`MJ: User Settings`)

Personal Inbox preferences live in a single strongly typed JSON document stored in `MJ: User Settings` under key **`Inbox/UserSettings`** (`INBOX_USER_SETTINGS_KEY`):

```typescript
export interface InboxUserSettings {
  Version: 1;
  Layout: {
    RailMode: 'full' | 'slim' | 'hidden';
    RailWidthPx: number;
    ListWidthPx: number;
    InspectorOpen: boolean;
    InspectorWidthPx: number;
    ThreadViewStyle: 'classic' | 'timeline';
    Density: 'comfortable' | 'compact';
    EmailBackground: 'theme' | 'light';
  };
  Sending: {
    ConfirmExternalSend: boolean;        // default: false
    UndoSendDelaySeconds: number;        // default: 0 (Immediate)
  };
  Sync: {
    AutoSyncIntervalSeconds: number;     // default: 90 (0 = off)
    SyncTagsToSource: boolean;           // default: true
    WriteCorrelationIdToSource: boolean; // default: true
  };
  Triage: {
    SteeringInstructions: string;        // personal plain-English triage instructions (max 1500 chars)
    EnableSmartModelOverride: boolean;   // default: false
    SmartOverrideInstructions?: string;  // optional final-layer override instructions
    PreferredSmartPromptID?: string;     // optional smarter MJ: AI Prompt ID
  };
}
```

### Transparent Backward-Compatible Migration

Both `MJInboxConnectedWorkspaceComponent` (via `UserInfoEngine`) and `InboxService.LoadUserInboxSettings(...)` read `Inbox/UserSettings` first. When absent, `ParseInboxUserSettings(raw, legacyLayoutRaw, legacySteeringRaw)` transparently migrates existing `Inbox/LayoutState` and `Inbox/TriageSteering` rows, and writes the consolidated `Inbox/UserSettings` payload on the next save. Global `Sync.SyncTagsToSource` and `Sync.WriteCorrelationIdToSource` apply across all active supported providers (and newly connected accounts automatically inherit them) unless overridden on an individual account's `SyncPolicyJSON`.

---

## 6. Conversational Coach API (TypeScript & GraphQL)

All 5 Coach & Provider Action primitives are exposed identically as **RO-3 Remote Operations** (`BaseRemotableOperation`) and first-class **`MJ: Actions`** (`BaseAction`):

| Remote Operation Key | `MJ: Action` Name | Purpose |
|---|---|---|
| `Inbox.SimulateTriagePlan` | `Simulate Inbox Triage Plan` | Read-only dry-run replay over the caller's last `1..50` threads (`0` domain DB writes, `0` channel-provider calls; deterministic rules only by default, or optional Tier 2/3 AI preview when `IncludeAITriage: true` and effective account policy allows `EnableAITriage`, which records standard `MJ: AI Prompt Runs` audit entries). |
| `Inbox.ApplyTriagePlan` | `Apply Inbox Triage Plan` | Saves a rollback snapshot (`Inbox/TriagePlanSnapshots`, max 10) and applies proposed user rules + steering. |
| `Inbox.RollbackTriagePlan` | `Rollback Inbox Triage Plan` | 1-click restores exact prior rules + steering and deactivates rules created by that revision. |
| `Inbox.ExplainThreadTriage` | `Explain Inbox Thread Triage` | `$0` instant lookup returning `InboxTriageProvenance`, `LockedByTier`, and governance-filtered `AvailableProviderActions`. |
| `Inbox.ExecuteProviderAction` | `Execute Inbox Provider Action` | Principal-scoped execution of any declared provider action (by `ActionKey` or `SemanticAlias`) with ceiling enforcement. |

### TypeScript Example (Client Adapter / L3 Workspace)

```typescript
import { InboxRemoteDataAdapter } from '@memberjunction/ng-inbox-workspace';

const adapter = new InboxRemoteDataAdapter(provider);

// 1. Read-only dry-run over the user's last 20 threads
const preview = await adapter.SimulateTriagePlan({
  SampleSize: 20,
  ProposedSteeringText: 'Flag board members and enterprise renewals as High priority.',
  ProposedRules: [
    {
      Name: 'Auto-Archive Vendor Digests',
      ConditionsJSON: JSON.stringify({ SenderDomain: 'digest.vendor.io' }),
      ActionsJSON: JSON.stringify({ Archive: true, AddTags: ['Digest'], SkipAITriage: true }),
    },
  ],
});

// 2. Apply with automatic rollback snapshot
if (preview.Success && preview.ChangedThreadCount > 0) {
  const applied = await adapter.ApplyTriagePlan({
    Summary: 'Archive vendor digests and prioritize board emails',
    ProposedSteeringText: 'Flag board members and enterprise renewals as High priority.',
    ProposedRules: [
      {
        Name: 'Auto-Archive Vendor Digests',
        ConditionsJSON: JSON.stringify({ SenderDomain: 'digest.vendor.io' }),
        ActionsJSON: JSON.stringify({ Archive: true, AddTags: ['Digest'], SkipAITriage: true }),
      },
    ],
  });

  // 3. 1-click rollback if needed
  // await adapter.RollbackTriagePlan(applied.PlanRevisionID);
}

// 4. $0 instant provenance lookup + provider action execution
const explanation = await adapter.ExplainThreadTriage(threadId);
const flagResult = await adapter.ExecuteProviderAction({
  ThreadID: threadId,
  SemanticAlias: 'FlagForFollowUp',
  Params: { flagStatus: 'flagged' },
});
```

### GraphQL Example (`ExecuteRemoteOperation`)

```graphql
mutation SimulateInboxPlan($input: String!) {
  ExecuteRemoteOperation(
    operationKey: "Inbox.SimulateTriagePlan"
    inputJSON: $input
  ) {
    Success
    OutputJSON
    ErrorMessage
  }
}
```

With variables:

```json
{
  "input": "{\"SampleSize\":20,\"IncludeAITriage\":false,\"ProposedSteeringText\":\"Treat board emails as High priority.\"}"
}
```

---

## 7. Governance Ceilings & Security Posture

| Policy Field (`ConfigJSON`) | Default (Org Ceiling) | Monotonic Merge Rule | Security Invariant |
|---|---|---|---|
| `AllowAutoDisposition` | `false` | Logical `AND` | Gates AI-initiated `Archive` / `Snooze` / `Collapse` dispositions; user tier can never opt in if Org locks `false`. |
| `AllowAutoWorkflows` | `true` | Logical `AND` | Disabling at Org/Dept/Role halts autonomous `ProviderActions`, `TriggerActionID`, and `TriggerAgentID` during ingestion. |
| `AllowSmartModelOverride` | `true` | Logical `AND` | Disabling prevents any second-pass smart-model escalation regardless of rules or `InboxUserSettings`. |
| `AllowProviderWriteback` | `true` | Logical `AND` | Disabling blocks all `LocalMutation` and `ExternalBroadcast` provider write-back calls. |
| `AllowedProviderActionKeys` | `null` (all non-broadcast) | Case-insensitive set intersection | Non-null allowlist restricts provider actions strictly to intersection; malformed values fail closed to `[]`. |
| `AllowedWorkflowAgentIDs` | `null` (any permitted agent) | UUID set intersection | Restricts `TriggerAgentID` strictly to intersection; malformed values fail closed to `[]`. |
| `ExternalBroadcast` actions | Always `RequiresConfirmation: true` | Immutable fail-closed | Can **never** execute autonomously in ingestion and **never** bypass `EvaluateSendGovernance` or human confirmation. |

---

## 8. Gmail OAuth Channel Setup & Capabilities (`GmailOAuth`)

`GmailOAuthInboxProvider` (`@RegisterClass(BaseInboxChannelProvider, 'GmailOAuth')`) provides a first-class, live Gmail channel driver backed by the Gmail REST API v1 (`https://gmail.googleapis.com/gmail/v1/users/me`) with zero database migrations.

### OAuth Setup & Scopes

1. Configure your organization's Google OAuth credential (`OAuth:google` / `OAuth - Google`) for the `google` Connected Account Type (`MJ: User Connected Account Types.Code = 'google'`).
2. Users connect their personal Google account through **Connected Accounts** with delegated Gmail scopes:
   - `https://www.googleapis.com/auth/gmail.readonly` (read/sync messages, labels, attachments)
   - `https://www.googleapis.com/auth/gmail.modify` (bidirectional `MarkRead`/`MarkUnread`, `Archive`/`Reopen`, `Star`/`Unstar`, and user label sync)
   - `https://www.googleapis.com/auth/gmail.send` or `https://www.googleapis.com/auth/gmail.compose` (outbound RFC 2822 MIME dispatch)
3. `GmailOAuthInboxProvider` resolves tokens strictly per-caller through `DefaultUserDelegatedOAuthTokenResolver` (`'Gmail'`), binding sends and direction detection to the verified `token.ExternalEmail` identity with zero hardcoded credentials.

### Sync, Tagging & Outbound Behavior

| Capability | Behavior |
|---|---|
| **Folder Allowlist** | Reads `SyncPolicyJSON.includedFolders`, defaulting strictly to `["INBOX"]` so Archive/All Mail is never ingested unless opted in. Always excludes `DRAFT`, `TRASH`, and `SPAM`. |
| **Incremental Sync** | Persists Gmail's `historyId` in `SyncCursorJSON` and queries `GET /history?startHistoryId=...&historyTypes=messageAdded`. Automatically falls back to full `messages.list` if Gmail returns HTTP `404` for an expired `historyId`. |
| **MIME & Attachments** | Recursively decodes base64url `text/plain` and `text/html` parts (plus RFC 2047 headers), stores non-inline attachment metadata in `AttachmentsJSON`, and downloads bytes on demand via `GetAttachmentContent` (base64url → standard base64). |
| **Source Tags (Gmail Labels)** | Imports Gmail user labels (`type === 'user'`) into `SourceTags`. `SetSourceTags` (`add`/`remove`/`replace`) auto-creates missing user labels via `POST /labels` while strictly preserving all system labels (`INBOX`, `UNREAD`, `STARRED`, `SENT`, etc.). |
| **Outbound Correlation** | `SupportsSourceCorrelationMetadata` is `false` (Gmail messages are immutable post-delivery), while outbound `DispatchMessage` composes standards-compliant RFC 2822 MIME including `In-Reply-To`, `References`, `threadId`, attachments, and `X-MJ-Thread-ID` / `X-MJ-Message-ID` headers (respecting `SyncPolicyJSON.writeCorrelationIdToSource`). |
| **Bidirectional Actions** | `ApplyAction` supports `MarkRead`, `MarkUnread`, `Archive`, `Reopen`, `Star`, and `Unstar`; `GetDeclaredActions` exposes `gmail.applyLabels`, `gmail.archive`, and `gmail.star`. |

---

## 9. Agent Inbox Binding Gate (Action Layer + Unbypassable Entity Layer)

Unified Inbox enforces a strict **multi-layer Agent Binding Gate** so AI agents can **never** silently read, search, draft, triage, or act on a user's connected Outlook, Teams, Gmail, or Slack accounts without explicit per-user consent — neither through Inbox actions nor through generic `Scoped Search`, `Get Record`, `Get Records`, saved `User Views`, `MJ: Record Changes`, or direct `RunView` / `BaseEntity.Load` calls.

### Layer 1 — Skill & Action Assignment (`metadata/`)

- **Dedicated Personal Executive Agents (`Chief of Staff` / derived personal instances such as `Pepper`):** `Chief of Staff` (`AcceptsSkills: "Limited"`, `SkillActivationMode: "Auto"`) holds an explicit `MJ: AI Agent Skills` grant to the `Inbox Management` skill (`metadata/ai-agent-skills/.chief-of-staff-inbox-management.json`), which bundles `Search Inbox Messages`, `Get Inbox Thread`, `Draft Inbox Reply`, `Send Inbox Message`, `Categorize & Tag Inbox Thread`, `Attach Inbox Message to Record`, and `Snooze or Archive Inbox Thread`. Derived personal agents inherit the skill via `BaseAgentID`, while still requiring their **own** per-agent connected-account binding at Layer 2 & Layer 3.
- **General Ambient Agents (`Sage`):** `Sage` holds zero direct `MJ: AI Agent Actions` rows for Inbox. Because `Sage` uses `AcceptsSkills: "All"` and `SkillActivationMode: "Auto"`, it can discover `Inbox Management` on demand when a user explicitly asks about email/chat — **and Layer 2 & Layer 3 immediately enforce per-user `MJ: User Connected Account Bindings` consent fail-closed**, surfacing a 1-click inline **Binding Request Card** in Chat rather than leaking any message content.

### Layer 2 — Per-User Connected Account Binding Gate (`InboxService` + `inbox-actions.ts`)

Every Inbox action extracts the server-stamped `TrustedAgentID` from `params.Context` (never from LLM-supplied arguments) and passes it through `InboxService` (`ListThreads`, `Search`, `GetThread`, `DraftReply`, `SendOrReply`, `SendDraft`, `TriageThread`, `SimulateTriagePlan`, `ExplainThreadTriage`, `ExecuteProviderAction`, `UpdateAccessibleThread`, `AttachToRecord`, and `SetThreadTags`):

1. **Human UI Callers (`TrustedAgentID == null`):** `ResolveAgentAccessibleInboxAccounts(provider, user, null)` returns all active user-accessible `MJ: Inbox Accounts` unchanged with zero binding lookups (zero regression for Explorer, Mobile, and Browser Extension users).
2. **AI Agent Callers (`TrustedAgentID != null`):**
   - Queries `MJ: User Connected Account Bindings` for `UserID = user.ID`, matching polymorphic `(TargetEntityID / TargetEntity = 'MJ: AI Agents', TargetRecordID = agentId)` with `IsEnabled === true` and valid `AllowedScopesJSON` (`ParseBindingAllowedScopesStrict`, rejecting disabled rows, non-agent targets, malformed JSON, wildcards, and explicit empty `[]` allowlists).
   - Connected Inbox accounts (`UserConnectedAccountID != null`) are **strictly filtered** to the agent's active bound set (and narrowed channel-driver scope allowlist when `AllowedScopesJSON` is non-null).
   - Native virtual accounts without `UserConnectedAccountID` (such as `MJCollaboration`) remain accessible unless restricted by governance.
   - **Fail-Closed `AGENT_NOT_BOUND`:**
     - When `Search`, `ListThreads`, or `SimulateTriagePlan` runs without an explicit `AccountID` and the user has `>= 1` active connected Inbox account while the agent has `0` bound connected accounts, the call fails closed with `ErrorCode: 'AGENT_NOT_BOUND'` and zero threads/snippets.
     - When a partially bound agent (bound to Account A, not Account B) runs `Search` or `SimulateTriagePlan`, queries are constrained strictly to Account A + native accounts; targeting Account B's `AccountID` or any Account B `ThreadID` (`GetThread`, `DraftReply`, `SendOrReply`, `TriageThread`, `ExplainThreadTriage`, `ExecuteProviderAction`, `UpdateAccessibleThread`, `AttachToRecord`, `SetThreadTags`) fails closed with `ErrorCode: 'AGENT_NOT_BOUND'`.
     - Cross-user foreign `ThreadID`s still fail first in `LoadAccessibleThread` with plain `NOT_FOUND`, never leaking the existence of another user's connected accounts.
3. **Inline Binding Request Card Wire Contract (`#8302` / `#8305`):**
   - On `AGENT_NOT_BOUND`, Inbox actions return `ResultCode: 'AGENT_NOT_BOUND'` with **zero** message/thread output parameters and emit:
     - `BindingRequestJSON`: `{ ErrorCode: 'AGENT_NOT_BOUND', AgentID, Message, AccountTypeCode, ConnectedAccountID, RequiredScopes, UnboundAccounts: [{ AccountID, ConnectedAccountID, ProviderName, AccountTypeCode, DisplayLabel, DriverClass }] }`
     - `StructuredErrorJSON`: `#8305` `ParsedStructuredErrorShape` (`Code: 'AGENT_NOT_BOUND'`, `PolicyField: 'ConnectedAccountBinding'`, `AccountTypeCode`, `ProviderSlug`, `ConnectedAccountID`, `RequiredScopes`) so `RecordDeterministicBindingRequestFromAction` automatically renders a 1-click inline `request:binding` card in Chat.
     - `ActionableCommandJSON`: `#8302` `open:resource` fallback CTA navigating directly to `My Agents -> Agents` (`tab: 'connected-accounts'`).

### Layer 3 — Unbypassable Entity & `RunView` Guard (`AgentExecutionContext` + `MJInbox*EntityServer`)

- **Ambient `AgentExecutionContext` (`@memberjunction/core` + `NodeAsyncAgentExecutionContextTracker` in `@memberjunction/generic-database-provider`):** `BaseAgent.Execute`, `ExecuteSingleAction`, `StartBridgeRealtimeSession`, and `AgentPreExecutionRAG.Execute` run inside an `AsyncLocalStorage`-isolated agent frame (nested sub-agents bind their own `AgentID` and restore the parent frame on exit). `ProviderBase.ComputeRunViewDedupContextScope` partitions dedup/linger slots by `AgentID` so human results never replay to an unbound agent.
- **Entity & `RunView` Interception (`@memberjunction/inbox-server`):** Guards all 5 personal Inbox entities (`MJ: Inbox Threads`, `MJ: Inbox Messages`, `MJ: Inbox Entity Links`, `MJ: Inbox Accounts`, `MJ: Inbox Rules`) across `BaseEntity.Load`/`InnerLoad`/`Save`/`Delete`, `PreRunView`/`PostRunView`, `RegisterEntitySingleRecordReadChecker`, and `RegisterPostRunViewProtectedEntity`. Unbound agents throw `AgentInboxBindingError` (`AGENT_NOT_BOUND`) with zero rows leaked; partially bound agents receive unforgeable server security predicates restricting rows strictly to their bound accounts; human UI callers and System background sync pass with zero overhead.

```mermaid
flowchart TD
    A["Any Inbox Read/Write\n(Inbox Action, Scoped Search, Get Record, RunView, BaseEntity.Load)"] --> B{"Active AgentExecutionContext?"}
    B -- "No (Human UI / Background Sync)" --> D["Allow all user-accessible Inbox records (RLS/FLS)"]
    B -- "Yes (AI Agent)" --> E["Evaluate Active AgentID against MJ: User Connected Account Bindings\n(UserID, TargetEntity='MJ: AI Agents', TargetRecordID=agentId, IsEnabled=1)"]
    E --> F{"Connected Account Bound & Scope-Valid?"}
    F -- "Yes (all bound)" --> H["Allow read/write"]
    F -- "Partial (bound to subset)" --> P["Restrict via AttachServerSecurityPredicate + PostRunView + InnerLoad account check"]
    F -- "No (0 bound connected accounts or target account unbound)" --> I["FAIL CLOSED: throw AgentInboxBindingError (AGENT_NOT_BOUND)\nInbox Actions catch & emit #8305 Binding Request Card\nZERO thread/message content returned"]
```
