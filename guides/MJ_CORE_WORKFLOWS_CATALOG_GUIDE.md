# MJ Core Workflows Catalog Guide (`C1`–`C8`)

> **Audience:** Platform developers, solution architects, and administrators customizing or extending MemberJunction Core's eight first-class shipped **MJ Flow Workflows** (`Type = 'Flow'`).
>
> **Companion guides:** [Workflow & Task Graph Guide](WORKFLOW_AND_TASK_GRAPH_GUIDE.md), [Extensible Inbox Triage Guide](INBOX_EXTENSIBLE_TRIAGE_GUIDE.md), [Canon & Semantic Graphs Guide](CANON_AND_SEMANTIC_GRAPHS_GUIDE.md), [Duplicate Management Guide](DUPLICATE_MANAGEMENT_GUIDE.md), [Rubrics Guide](RUBRICS_GUIDE.md), [User Connected Accounts Guide](USER_CONNECTED_ACCOUNTS_GUIDE.md).

---

## 1. Architectural Pattern: Compiled Invariants + Inspectable MJ Flows

Every workflow in the MJ Core catalog follows one consistent architecture:

1. **Compiled TypeScript owns hard invariants:** authentication, authorization, RLS/FLS, OAuth PKCE & token encryption, transactional record merging (`MergeRecords`), anti-self-approval state machines, blind-sample redaction, counterfactual replay verification, and USD cost ceilings stay strictly compiled.
2. **MJ Flow Workflows own orchestration & policy:** step sequencing, conditional branching, AI classification/triage, human review handoffs, notifications, and cross-app routing are expressed as first-class `MJ: AI Agents` (`Type = 'Flow'`) graphs visible and customizable in **Workflow Artifact Studio**.
3. **Zero sensitive content in Flow payloads or action logs:** Flow payloads carry strictly IDs, thresholds, counts, risk scalars, and status booleans. Message bodies, SQL text, action code, user emails, and OAuth tokens are reloaded in memory under `ContextUser` or held in server-only `AsyncLocalStorage` scopes.
4. **Org-pluggable workflow resolution (`ResolveConfiguredWorkflow` & `ExecuteConfiguredFlowWorkflow`):** Every orchestration resolves its target workflow through one shared helper in `@memberjunction/ai-agents`:
   - Reads the workflow's `MJ: Application Settings` key (app-scoped row → global row → canonical default Flow name).
   - Accepts either an `MJ: AI Agents.ID` UUID or case-insensitive Agent Name.
   - Enforces `Type = 'Flow'` and `Status = 'Active'`, failing loudly (`IsMisconfigured = true`) if an administrator points the setting at a missing, inactive, or non-Flow agent — **never** silently masking misconfiguration.
   - Supports explicit opt-out via `'disabled'`, `'none'`, or `'off'`.
   - Uses a deterministic `$0` convergence judge (`fastConvergenceJudgeEvaluator`) and `executionMode: 'inRun'`.
5. **Single-step customization without replacing the whole workflow:** Every code step is implemented as a `@RegisterClass(BaseAction, '<Action Name>', 1)` subclass exposing `protected` PascalCase hooks. Downstream apps or hosts can override a single step at priority `2` (`@RegisterClass(BaseAction, '...', 2)`) — or swap the step visually in Workflow Studio for a `Human`, `Prompt`, `Decision`, or `Wait` step.
6. **Fail-closed entrypoint enforcement:** Every workflow entrypoint fails closed with `WORKFLOW_BLOCKED` if any stage emits `*Blocked = true`, and with `WORKFLOW_INCOMPLETE` if the canonical shipped Flow terminates before reaching its `*Finalized = true` step. Two-way Flow parameters (`Type: 'Both'`) upgrade incoming `Input` parameters cleanly so updated counters propagate back to `FlowAgentType` output mapping.

```mermaid
flowchart LR
    Trigger["Trigger (Ingestion, Post-Commit, Cron, Action)"] --> Resolve["ResolveConfiguredWorkflow (App Setting -> Global -> Canonical Name)"]
    Resolve --> Flow["Active MJ Flow Workflow (Inspectable in Studio)"]
    Flow --> Step["Overrideable BaseAction Step (Priority 1 / Subclass Priority 2)"]
    Step --> Compiled["Compiled Invariants (RLS/FLS, MergeRecords, OAuth, Anti-Self-Approval, Replay)"]
```

---

## 2. Complete MJ Core Workflows Catalog (`C1`–`C8`)

| ID | Workflow Name | Application Setting Key | Default Schedule / Trigger | Package & Entrypoint | Compiled Invariants Kept |
|---|---|---|---|---|---|
| **C1** | `Inbox: Message Triage Workflow` | `Inbox.TriageWorkflow` | Ingestion & `ReTriageThread` (`Active`) | `@memberjunction/inbox-server` (`InboxTriageWorkflowRunner`, `InboxService`) | Provider sync, OAuth/crypto, `#8324` Entity-Layer Agent Inbox Binding Guard, monotonic Org Safety Ceilings, `AsyncLocalStorage` zero-content scope |
| **C2** | `Agent Learning: Canon Cycle Workflow` | `AgentLearning.CycleWorkflow` | Daily `0 7 4 * * *` UTC (**`Active`**, Smart-ON with `$0` no-op guards) | `@memberjunction/core-actions` (`Run Agent Learning Cycle`, `DefaultCanonLearningCycleWorkflowRunner`) | D33 proposer ≠ falsifier separation, D34/D41/A50 blind-sample redaction, replay verifier, V4 durable watermarks, `$1.00` USD pre-call cap (`canon.learning.maxDreamCycleCostUSD`), canonical note protection |
| **C3** | `Knowledge Hub: Ingestion and Canon Promotion Workflow` | `KnowledgeHub.IngestionWorkflow` | Nightly `0 0 3 * * *` UTC (`Disabled` by default) | `@memberjunction/actions-content-autotag` (`Knowledge Hub: Run Ingestion and Canon Workflow`) | Crawler fetchers, chunking/embedding math, vector DB sync, Canon contradiction verdict freshness guards, per-graph `Use` permissions |
| **C4** | `Users: Post-Creation Onboarding Workflow` | `Users.OnboardingWorkflow` | Async post-commit hook in `NewUserBase.createNewUser` (`Active`) | `@memberjunction/core-actions` + `@memberjunction/server` (`Users: Run Post-Creation Onboarding Workflow`) | AuthN token checks, invite-only domain gates (`inviteOnlyPolicy`), atomic `MJ: Users` / `MJ: User Roles` / `MJ: User Applications` creation |
| **C5** | `Data Governance: Duplicate Review and Governed Merge Workflow` | `DataGovernance.DuplicateReviewWorkflow` | On-demand / post-duplicate-run (`Active`) | `@memberjunction/core-actions` (`Data Governance: Run Duplicate Review Workflow`) | `DuplicateRecordDetector` scoring, `MJ: Entity Documents` `AutomationLevel` (`ReviewAll`/`LLMGated`/`AutoMergeAboveAbsolute`) + threshold floor, live survivor/loser verification, `LLMProposedFieldMap` preservation, transactional FK-rewiring `DatabaseProviderBase.MergeRecords` |
| **C6** | `Governance: Query and Action Code Approval Workflow` | `Governance.ArtifactApprovalWorkflow` | On-demand / pending artifact trigger (`Active`) | `@memberjunction/core-actions` (`Governance: Run Artifact Approval Workflow`) | `MJQueryEntityServer` (`Queries: Approve` authorization + definition fingerprinting), `MJActionEntityServer` (code approval state machine + `MJ: Record Changes` anti-self-approval guard) |
| **C7** | `Testing: Sampled Agent Eval and Regression Triage Workflow` | `Testing.SampledEvalTriageWorkflow` | Daily `0 0 2 * * *` UTC via `EvaluateSampledAgentRunsDriver` (`Disabled`, `MaxRuntimeMinutes: 60`) | `@memberjunction/scheduling-engine` (`Testing: Run Sampled Eval Triage Workflow`, `EvaluateSampledAgentRunsDriver`) | `ProductionSamplingJob`, `ProviderRubricEngine`, `DriftSeries` / `PeriodMeans` / `DriftDeltas` keyed by stable `CriterionKey` (`EvaluatorType <> 'Self'`, `IsComputed` excluded from drift while preserving group gate failures), periodic lease heartbeat |
| **C8** | `Auth: Connected Account Expiry and Remediation Workflow` | `Auth.ConnectedAccountHealthWorkflow` | Daily `0 30 6 * * *` UTC (`Disabled`, `MaxRuntimeMinutes: 30`) | `@memberjunction/core-actions` (`Auth: Run Connected Account Health Workflow`) | OAuth PKCE & AES-256-GCM token encryption, `DefaultUserDelegatedOAuthTokenResolver` single-flight/distributed-lease SSRF-guarded refresh (token discarded immediately), `RedactOAuthSecrets`, `MJUserConnectedAccountEntityServer` ownership rules |

---

## 3. Highlights & Upgrade Notes

### C1 — Smart 3-Tier Inbox Triage Stack
- **Tier 1 (Explicit Hard Policies):** `MJ: Inbox Rules` handles explicit org/user policies (`SkipAITriage: true` short-circuits immediately).
- **Tier 2 (Fast Smart Decision Model):** `Inbox: Fast Decision Triage` runs MJ's native `AIDecisionRunner` (`Default Decision` prompt) over opaque-ID categories, priority, `needsReply`, disposition, and complexity in milliseconds (governed monotonically by `EffectivePolicy.FastDecisionMode: 'Active' | 'Shadow' | 'Off'`).
- **Tier 3 (Frontier General LLM Escalation):** Automatically escalates to `Inbox: AI Classify Thread` on low confidence (`< 0.75`), `Urgent`/`High`/VIP priority, ambiguity, `Snooze`, user steering, custom prompt overrides, `ManualReTriage`, or Decision failover.

### C2 — Smart-ON Agent Learning & Coordinated Memory Manager ↔ Canon Cycle
- `canon.learning.dreamingEnabled` defaults to `"true"` and the unified `Agent Learning: Canon Cycle Workflow` scheduled job ships **`Active`**.
- **Zero-spend `$0` no-op guards** prevent fresh, dev, or CI installs from burning LLM tokens or raising errors when there are zero eligible memory-enabled agents, zero new/changed runs or notes since the V4 durable creation/mutation watermarks, fewer than 2 distinct credentialed LLM models (D33), or zero active Canon graphs.
- Step 0 (`Sync Agent Memory`) coordinates Memory Manager extraction/consolidation ahead of Dreaming under durable cross-worker SQL locking while preserving all canonical-note protection invariants (`Pending` proposals exempt from stale-Pending sweeps).
- Set `canon.learning.dreamingEnabled = 'false'` to disable Dreaming only, or set `AgentLearning.CycleWorkflow = 'disabled'` to opt out of the entire unified cycle.

### C5–C8 — Governance, Data Quality, Eval Drift & OAuth Hygiene
- **C5** requires `AllowAutoMerge = true` explicitly (default `false`), enforces the run's `MJ: Entity Documents` `AutomationLevel` & threshold floor, routes all qualifying pairs (including `0.99` matches when `AllowAutoMerge = false` and any deferred transitive overlaps) to `Route Steward Duplicate Review`, verifies both survivor and loser records exist right before calling `MergeRecords`, resolves bare vs prefixed `ID|<guid>` survivor references, and preserves `LLMProposedFieldMap` choices.
- **C6** determines authoritative `AuthorUserID` from definition/code-relevant `MJ: Record Changes` entries (skipping metadata-only `Description` edits), fails closed when authorship cannot be proved, blocks self-approval routing (`ApproverUserID === AuthorUserID`), and never leaks SQL or action code into Flow payloads or logs.
- **C7** wires `EvaluateSampledAgentRunsDriver` through `RunSampledAgentEvalTriageWorkflow` (with `OnUnseededFallback` preserving backward compatibility before metadata sync), maintains a 2-minute scheduler lease heartbeat alongside `MaxRuntimeMinutes: 60`, and tracks cross-version rubric drift via stable `CriterionKey`.
- **C8** delegates silent refresh to `DefaultUserDelegatedOAuthTokenResolver` (or a custom `RegisterConnectedAccountSilentRefresher` callback), never queries `MJ: User Connected Account Tokens` directly from workflow actions, and nudges only owners of genuinely `Error`, `Revoked`, or `Expired` accounts (never healthy `Connected` accounts whose short-lived access token happens to expire within 72 hours).

---

## 4. Customizing a Core Workflow

### Option A — Swap the Entire Workflow via `MJ: Application Settings`
1. Clone the shipped Flow agent in **Workflow Artifact Studio** (e.g., clone `Users: Post-Creation Onboarding Workflow` into `ICF: Member Onboarding Workflow`).
2. Add or swap steps visually (e.g., insert a `Human` approval task, a branded Email step, or a `Wait 72h` follow-up) and set `Status = 'Active'`.
3. Update the corresponding `MJ: Application Settings` row (either globally with `ApplicationID = NULL` or scoped to a specific `ApplicationID`) to your custom workflow's UUID or Name.

### Option B — Override a Single Step in TypeScript (`@RegisterClass` Priority 2)
```ts
import { RegisterClass } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import {
  DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES,
  DataGovernanceRouteStewardReviewAction,
  type DuplicateStewardReviewOutcome,
} from '@memberjunction/core-actions';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

@RegisterClass(BaseAction, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.RouteStewardReview, 2)
export class CustomStewardReviewRouter extends DataGovernanceRouteStewardReviewAction {
  protected override async RouteStewardReview(
    duplicateRunId: string,
    stewardReviewCount: number,
    dryRun: boolean,
    user: UserInfo,
    provider: IMetadataProvider,
  ): Promise<DuplicateStewardReviewOutcome> {
    // Dispatch a domain-specific task or notification while reusing all other C5 steps intact.
    return super.RouteStewardReview(duplicateRunId, stewardReviewCount, dryRun, user, provider);
  }
}
```
