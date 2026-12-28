# MemberJunction Persistent Agent Harness Enhancements — Architecture & Implementation Blueprint

**Status:** Design / implementation plan (pre-build)
**Date:** 2026-12-27
**Scope:** `packages/AI/CorePlus`, `packages/AI/Agents`, `packages/AI/AgentHarness`, `packages/Actions/Base`, `packages/Actions/Engine`, `packages/MJCore`, `packages/MJCoreEntities`, `packages/MJServer`, `packages/Scheduling/engine`, `metadata/entities/JSONType-interfaces`, `metadata/prompts`

> **Purpose:** Code-grounded architectural design translating the highest-leverage distributed-systems invariants from `@LeDonTizi`'s *Persistent Agents* reference architecture into **4 modular, independently shippable MemberJunction enhancements** (verified directly against live `next` source).

---

## Executive Summary & "Pick Your Priorities" Decision Table

MemberJunction already implements much of the persistent-agent substrate (durable `MJ: AI Agent Runs` / `MJ: AI Agent Run Steps` logs, `BaseAgent` loop + guardrails, `ConversationCompactionManager`, `AgentHarness` multi-account failover + Substrate checkpoints, `ActionSideEffectLevel` + `MJActionEntity.IsIdempotent`, `BudgetEnforcementGuard`, and 3-tier `WakeGateEvaluator`).

What remains are **four surgical seams** where probabilistic model prose, fixed windows, or optimistic resume assumptions can silently degrade long-running autonomous and Software Factory (SWF) workloads:

| # | Enhancement | Core Failure Mode Prevented | Primary MJ Files | Schema Migration Needed? | Est. Effort | Recommended Priority |
|---|---|---|---|---|---|---|
| **1** | **Harness-Grounded Subagent `EvidenceManifest`** | Subagent claims *"No issues found"* without actually opening required files/records | [AgentSubAgentExecutionHelper.ts](../packages/AI/Agents/src/helpers/subagents/AgentSubAgentExecutionHelper.ts), [AgentStepDispatcher.ts](../packages/AI/Agents/src/AgentStepDispatcher.ts), [agent-types.ts](../packages/AI/CorePlus/src/agent-types.ts) | **Zero-migration** (optional additive column for SQL analytics) | **2–3 days** | **P0 — Highest ROI for SWF / Review / Research** |
| **2** | **Non-Recursive Decision & Dead-End Ledger** | Multi-hour runs forget *why* approach A failed after 3+ recursive compactions and retry dead ends | [ConversationCompactionManager.ts](../packages/AI/Agents/src/ConversationCompactionManager.ts), [conversations.ts](../packages/MJCoreEntities/src/engines/conversations.ts), [conversation-summary.template.md](../metadata/prompts/templates/system/conversation-summary.template.md) | **Zero-migration** (optional `DecisionLedger` column) | **2–3 days** | **P0 — Essential for multi-hour autonomous runs** |
| **3** | **`AgentHarness` `SESSION_NOT_FOUND` Single-Retry Rebuild + Kafka Cursor** | Concurrent Inbox messages silently dropped by `slice(-1)` on resume; expired vendor sessions crash runs | [HarnessAgentBase.ts](../packages/AI/AgentHarness/src/HarnessAgentBase.ts), [ClaudeCodeCliAdapter.ts](../packages/AI/AgentHarness/src/adapters/ClaudeCodeCliAdapter.ts), [CodexAdapter.ts](../packages/AI/AgentHarness/src/adapters/CodexAdapter.ts) | **Zero-migration** (`AIAgentRun.Data.__harnessSessionCursor`) | **2 days** | **P1 — Fixes real silent message-drop bug today** |
| **4A** | **`Unknown` Timeout State + Idempotency Outbox Key** | Blindly retrying timed-out non-idempotent actions (`IsIdempotent === false`) causes double charges / duplicate sends | [AgentActionExecutionHelper.ts](../packages/AI/Agents/src/helpers/actions/AgentActionExecutionHelper.ts), [AgentActionPolicyHelper.ts](../packages/AI/Agents/src/helpers/actions/AgentActionPolicyHelper.ts), [AgentActionCircuitBreakerHelper.ts](../packages/AI/Agents/src/helpers/actions/AgentActionCircuitBreakerHelper.ts), [ActionEngine.ts](../packages/Actions/Engine/src/generic/ActionEngine.ts) | **Zero-migration** (`MJActionEntity.IsIdempotent` already exists!) | **1.5 days** | **P1 — Prevents duplicate side effects** |
| **4B** | **Sliding 24h Unattended Budget + Atomic Reservation** | 2× spend burst across midnight boundary; concurrent wakes racing past budget limits during correlated outages | [BudgetEnforcementGuard.ts](../packages/AI/Agents/src/BudgetEnforcementGuard.ts), [limitsConfig.ts](../packages/MJCore/src/generic/limitsConfig.ts), [UserRoutineDispatcherDriver.ts](../packages/Scheduling/engine/src/drivers/UserRoutineDispatcherDriver.ts) | **Zero-migration** for single-node/optimistic; **1 additive sproc/table** for strict multi-node DB atomicity | **2 days** (3d w/ DB sproc) | **P1 — Required before scaling unattended wakes** |
| **4C** | **Dead-Man's Switch Ping + Positive-Evidence Absence Monitoring** | Silent scheduler death or silent upstream job failure passes error-only checks undetected | [ScheduledJobEngine.ts](../packages/Scheduling/engine/src/ScheduledJobEngine.ts), [WakeGateEvaluator.ts](../packages/Scheduling/engine/src/WakeGateEvaluator.ts), [config.ts](../packages/MJServer/src/config.ts), [IRoutineWakeConfiguration.ts](../metadata/entities/JSONType-interfaces/IRoutineWakeConfiguration.ts) | **Zero SQL migration** (`mj sync push` + `codegen` for JSONType only) | **1 day** | **P0 Quick Win — Highest reliability per LOC** |

> [!TIP]
> **All 4 enhancements can ship with ZERO database migrations in Phase 1** (using existing `AIAgentRun.Data`, `AIAgentRunStep.OutputData`, `ConversationDetail.SummaryOfEarlierConversation`, `MJActionEntity.IsIdempotent`, and `UserRoutine.WakeConfiguration` JSONType). Additive SQL + PostgreSQL migrations are strictly optional Phase 2 upgrades for indexed BI/dashboard queries or multi-node DB-level budget locks.

---

## System Architecture Overview (How the 4 Enhancements Fit Together)

```mermaid
flowchart TB
    subgraph Scheduler["ScheduledJobEngine + UserRoutineDispatcherDriver"]
        DMS["4C: Dead-Man's Switch Ping<br/>(HTTP POST on healthy tick)"]
        WGE["4C: WakeGateEvaluator<br/>(Positive Evidence: Satisfied / Pending / Failed)"]
        BUD["4B: BudgetEnforcementGuard<br/>(Sliding 24h + Atomic Slot Reservation)"]
    end

    subgraph Runtime["BaseAgent + HarnessAgentBase Execution Loop"]
        CUR["3: Kafka Sequence Cursor (cursor, E]<br/>+ SESSION_NOT_FOUND Single-Retry Rebuild"]
        ACT["4A: AgentActionExecutionHelper<br/>(IdempotencyKey Outbox + Unknown Timeout Lockout)"]
        SUB["1: SubagentEvidenceManifestBuilder<br/>(Deterministic extraction from MJAIAgentRunSteps)"]
    end

    subgraph Memory["ConversationCompactionManager"]
        LED["2: Pre-Compaction Structured Ledger<br/>(Append/Merge Adopted/Rejected/Blocked + Periodic Full Rebuild)"]
    end

    WGE -->|"Transition or Evidence Failed"| BUD
    BUD -->|"Reserved Budget Slot"| Runtime
    CUR -->|"Clean Delta + Rebuilt Session"| ACT
    CUR -->|"Delegate with requiredTargets"| SUB
    SUB -->|"CoverageStatus + Manifest"| LED
    Runtime -->|"Post-turn / Pre-turn Trigger"| LED
    Scheduler -.->|"Every healthy poll tick"| DMS
```

---

## Enhancement 1 — Harness-Grounded Subagent `EvidenceManifest`

> **Invariant:** *"Claims come from the model. Evidence comes from the harness."*

### 1.1 Current State & Gap in MJ

Today in [AgentSubAgentExecutionHelper.ts](../packages/AI/Agents/src/helpers/subagents/AgentSubAgentExecutionHelper.ts#L619-L874):
1. `ExecuteChildSubAgentStep` (and sibling paths in `AgentParallelSubAgentHelper.ts` and `AgentRelatedSubAgentAndTaskGraphHelper.ts`) invoke `ExecuteSubAgent`, which returns `ExecuteAgentResult<SR>` carrying `agentRun: MJAIAgentRunEntityExtended` with its full `agentRun.Steps` array (`MJAIAgentRunStepEntityExtended[]`).
2. At [AgentSubAgentExecutionHelper.ts#L794-L806](../packages/AI/Agents/src/helpers/subagents/AgentSubAgentExecutionHelper.ts#L794-L806), `outputData.subAgentResult` records only `{ success, finalStep, errorMessage, stepCount }`.
3. At [AgentStepDispatcher.ts#L171-L214](../packages/AI/Agents/src/AgentStepDispatcher.ts#L171-L214), `FormatSubAgentResultAsMarkdown` returns only the subagent's prose `Message` and `Payload` to the parent conversation.
4. **The blind spot:** If a Code Review, Research, or SWF Verifier subagent returns `{ taskComplete: true, message: "Audited all 6 files; no regressions found" }` after opening only 2 files (or hitting a permission/query error on 3 of them), the parent orchestrator has **zero harness-level signal** that 4 required targets were never accessed.

### 1.2 Exact TypeScript Contracts

Add to `packages/AI/CorePlus/src/agent-evidence.ts` (exported from `@memberjunction/ai-core-plus`) and reference from [agent-types.ts](../packages/AI/CorePlus/src/agent-types.ts#L491-L521) (`AgentSubAgentRequest`) and [agent-types.ts](../packages/AI/CorePlus/src/agent-types.ts#L1045-L1160) (`ExecuteAgentResult`):

```typescript
/** Classification of an external or workspace resource accessed by a subagent step. */
export type AccessedResourceKind =
    | 'file'
    | 'entity'
    | 'query'
    | 'url'
    | 'action'
    | 'tool'
    | 'artifact'
    | 'subagent';

/** Authoritative coverage verdict computed strictly by the harness — NEVER by the model. */
export type SubagentCoverageStatus = 'Complete' | 'Partial' | 'Unverified';

/**
 * A single target that the parent orchestrator requires the subagent to inspect or verify.
 * Passed via `AgentSubAgentRequest.requiredTargets`.
 */
export interface RequiredTargetSpec {
    /** Resource category expected to be accessed. */
    kind: AccessedResourceKind;
    /**
     * Canonical identifier or matcher:
     * - `file`: repo-relative or absolute path (normalized via posix path resolution)
     * - `entity`: exact MJ entity name (e.g. `"MJ: AI Agent Runs"`)
     * - `query`: query name or ID
     * - `url`: exact URL or origin/prefix
     * - `action` / `tool`: exact action or native tool name
     * - `artifact`: artifact ID or name
     */
    identifier: string;
    /** Optional line range requirement for `file` targets (inclusive, 1-based). */
    lineRange?: { start: number; end: number };
    /** Optional specific record ID when `kind === 'entity'`. */
    recordId?: string;
    /** Matching mode; defaults to `'exact'` (paths normalized; entity names case-insensitive). */
    matchMode?: 'exact' | 'prefix';
    /** Whether a failed/errored access attempt still satisfies coverage (default: `false`). */
    allowErrorOutcome?: boolean;
}

/**
 * Immutable evidence record extracted deterministically from a recorded `MJAIAgentRunStep`.
 */
export interface AccessedResourceRecord {
    kind: AccessedResourceKind;
    /** Canonicalized identifier (posix path, MJ entity name, normalized URL, action name). */
    identifier: string;
    /** Optional operation verb (e.g., `'read'`, `'search'`, `'query'`, `'write'`, `'fetch'`). */
    operation?: string;
    /** Optional line range read/modified for `file` accesses. */
    lineRange?: { start: number; end: number };
    /** Optional record ID or SQL filter digest for `entity` / `query` accesses. */
    recordId?: string;
    filterSummary?: string;
    /** Row count or byte size returned, when observable from step OutputData. */
    resultCount?: number;
    /** True strictly when the underlying step succeeded (`step.Success === true`). */
    succeeded: boolean;
    /** Truncated error message when `succeeded === false`. */
    errorMessage?: string;
    /** Provenance back into MJ's immutable audit tables. */
    stepId: string;
    stepNumber: number;
    stepType: MJAIAgentRunStepEntity['StepType'];
    targetLogId?: string | null;
    /** Present when rolled up from a nested child subagent run. */
    sourceRunId: string;
    sourceAgentName: string;
}

/**
 * Deterministic mismatch between a parent-requested `RequiredTargetSpec` and observed steps.
 */
export interface CoverageGap {
    target: RequiredTargetSpec;
    reason: 'not_accessed' | 'accessed_with_error' | 'partial_line_range' | 'record_not_matched';
    /** Any matching-but-insufficient records observed (e.g., errored attempt or narrower line range). */
    observedRecords: AccessedResourceRecord[];
}

/**
 * Harness-grounded evidence manifest attached to every completed subagent result.
 */
export interface SubagentEvidenceManifest {
    schemaVersion: 1;
    agentRunId: string;
    agentName: string;
    generatedAtIso: string;
    /** Total MJAIAgentRunSteps inspected across this run (including nested subagent runs). */
    inspectedStepCount: number;
    /** Total tool/action/harness access errors observed during execution. */
    toolErrorCount: number;
    /** Deduplicated, canonically ordered list of resources actually touched by recorded steps. */
    accessedResources: AccessedResourceRecord[];
    /** Targets required by the parent caller (empty when caller did not specify `requiredTargets`). */
    requiredTargets: RequiredTargetSpec[];
    /** Unsatisfied required targets. Always empty when `coverageStatus === 'Complete'`. */
    coverageGaps: CoverageGap[];
    /**
     * Deterministic coverage verdict:
     * - `'Complete'`: `requiredTargets.length > 0 && coverageGaps.length === 0`
     * - `'Partial'`: `requiredTargets.length > 0 && coverageGaps.length > 0`
     * - `'Unverified'`: `requiredTargets.length === 0` AND (`accessedResources.length === 0` OR caller supplied no targets to verify against)
     */
    coverageStatus: SubagentCoverageStatus;
    /** Compact human/LLM-readable one-line summary for prompt injection. */
    summaryLine: string;
}
```

Extensions on existing types in [agent-types.ts](../packages/AI/CorePlus/src/agent-types.ts):
- `AgentSubAgentRequest<TContext>` (L491): add `requiredTargets?: RequiredTargetSpec[];`
- `ExecuteAgentResult<P>` (L1045): add `evidenceManifest?: SubagentEvidenceManifest;`

### 1.3 Deterministic Extraction Pipeline (Never Trust Prose)

Create `packages/AI/Agents/src/helpers/subagents/SubagentEvidenceManifestBuilder.ts` (pure, side-effect-free, 100% unit-testable):

```mermaid
flowchart LR
    Steps["subAgentResult.agentRun.Steps<br/>(MJAIAgentRunStepEntityExtended[])"] --> Walk["Recursive Step Walker<br/>(visitedRunIds cycle guard)"]
    Walk --> Actions["StepType === 'Actions'<br/>Parse InputData.actionName & actionParams<br/>+ OutputData.actionResult"]
    Walk --> Tools["StepType === 'Tool'<br/>Parse InputData.toolName & params<br/>+ OutputData.result"]
    Walk --> Nested["StepType === 'Sub-Agent'<br/>Recurse into step.SubAgentRun.Steps<br/>or merge nested evidenceManifest"]
    Walk --> Harness["Harness Step OutputData<br/>(Optional: tool-use-start events<br/>captured in HarnessAgentBase.runTurn)"]
    Actions --> Norm["Canonicalizer<br/>(posix paths, lower-trim entity names,<br/>URL host+path, dedup)"]
    Tools --> Norm
    Nested --> Norm
    Harness --> Norm
    Norm --> Diff["Compare vs requiredTargets[]"]
    Diff --> Stamp["Stamp CoverageStatus:<br/>Complete | Partial | Unverified"]
```

**Deterministic extractor rules per step type:**
1. **`StepType === 'Actions'`** (created at [AgentActionExecutionHelper.ts#L345-L390](../packages/AI/Agents/src/helpers/actions/AgentActionExecutionHelper.ts#L345-L390)):
   - Always emits an `{ kind: 'action', identifier: actionName, succeeded: step.Success, errorMessage: step.ErrorMessage }` record.
   - Applies registered **deterministic parameter extractors** (extensible registry keyed by action name / parameter schema — never regexing model prose):
     - **Entity/View actions** (`Get Entity Record`, `Run View`, `Find Records`, `Update Entity Record`, `Create Entity Record`, `Delete Entity Record`): extract `EntityName` → `kind: 'entity'`, `PrimaryKey`/`ID`/`RecordID` → `recordId`, `ExtraFilter` → `filterSummary`, output row count → `resultCount`.
     - **Query actions** (`Run Stored Query`, `Execute SQL`): extract `QueryID`/`QueryName` → `kind: 'query'`.
     - **File / Workspace / Repo actions** (`Read File`, `Get File Content`, `Search Files`, `Write File`, GitHub file read actions): extract `Path`/`FilePath`/`path` → canonicalized `kind: 'file'`, `StartLine`/`EndLine` → `lineRange`.
     - **Web / HTTP actions** (`Web Fetch`, `Web Search`, `HTTP Request`): extract `URL`/`Url`/`url` → normalized `kind: 'url'`.
     - **Artifact actions** (`Get Artifact`, `Read Artifact`, `Create Artifact`): extract `ArtifactID`/`Name` → `kind: 'artifact'`.
2. **`StepType === 'Tool'`** (agent-local native tools & client tools at [AgentActionExecutionHelper.ts#L698-L734](../packages/AI/Agents/src/helpers/actions/AgentActionExecutionHelper.ts#L698-L734)):
   - Extracts `toolName`, `params`, `step.Success`, and `step.ErrorMessage` through the same canonicalizer (e.g., native artifact tools, conversation history retrieval tools).
3. **`StepType === 'Sub-Agent'`** (nested delegation):
   - Recursively walks `step.SubAgentRun.Steps` (guarded by a `visitedRunIds` set) so a parent delegating to a coordinator subagent that spawns 3 leaf workers gets the **transitive union** of verified evidence!
4. **Harness Agents (`HarnessAgentBase`) bonus hook:**
   - Currently [HarnessAgentBase.ts#L1296-L1317](../packages/AI/AgentHarness/src/HarnessAgentBase.ts#L1296-L1317) already observes `tool-use-start` events (`event.ToolName`, `event.ArgumentsJson`) in `runTurn` (used for tool-loop detection) and discards them. Recording a bounded array of compact `{ toolName, targetPathOrCmd, succeeded }` summaries into `AIAgentRun.Data.__harnessObservedTools` lets `SubagentEvidenceManifestBuilder` ground Claude Code / Codex / Antigravity file reads (`Read`, `Grep`, `Glob`, `Edit`, `Bash`) with the exact same manifest contract!

**Coverage Status Decision Matrix (strictly deterministic):**
- If `requiredTargets.length > 0`:
  - Every target has at least one matching `AccessedResourceRecord` (canonical identifier match, `succeeded === true` unless `allowErrorOutcome === true`, and `lineRange` / `recordId` satisfied if specified) → **`'Complete'`**
  - Otherwise (≥ 1 `CoverageGap`) → **`'Partial'`**
- If `requiredTargets.length === 0`:
  - **`'Unverified'`** (honestly communicates: *"here is the verified list of N accessed resources and E errors, but the caller provided no required target checklist to prove completeness"*).

### 1.4 Wiring & Consumption (SWF / Research / Code Review Agents)

1. **Attach in one shared seam:** In [AgentSubAgentExecutionHelper.ts#L379](../packages/AI/Agents/src/helpers/subagents/AgentSubAgentExecutionHelper.ts#L379) (end of `ExecuteSubAgent`, which serves single child, related, AND parallel fan-out subagents!):
   - Compute `result.evidenceManifest = SubagentEvidenceManifestBuilder.Build(result.agentRun, subAgentRequest.requiredTargets)`.
   - Persist inside `stepEntity.OutputData` (`outputData.subAgentResult.evidenceManifest = subAgentResult.evidenceManifest`) at [AgentSubAgentExecutionHelper.ts#L794-L806](../packages/AI/Agents/src/helpers/subagents/AgentSubAgentExecutionHelper.ts#L794-L806) (and parallel/related equivalents).
2. **Surface to parent LLM:** In [AgentStepDispatcher.ts#L171-L214](../packages/AI/Agents/src/AgentStepDispatcher.ts#L171-L214) (`FormatSubAgentResultAsMarkdown`), append a deterministic section right after `**Status:**` (and before model prose `**Message:**`):
   ```markdown
   **Harness Evidence (Runtime-Verified):** `Partial` — 2/5 required targets covered, 3 gaps, 1 tool error
   - Accessed: `file:packages/AI/Agents/src/BaseAgent.ts` (ok), `file:packages/AI/Agents/src/ConversationCompactionManager.ts` (ok), `action:Run View` (error: timeout)
   - Coverage Gaps (NOT verified by subagent): `file:packages/AI/AgentHarness/src/HarnessAgentBase.ts` (not_accessed), `file:packages/Scheduling/engine/src/WakeGateEvaluator.ts` (not_accessed)
   ```
3. **SWF / Code Review / Research consumption:**
   - **SWF Verifier / Reviewer:** passes `requiredTargets` built directly from `git diff --name-only` (changed files in the PR slice). If `evidenceManifest.coverageStatus !== 'Complete'`, the SWF orchestrator deterministically blocks approval or re-dispatches ONLY `coverageGaps.map(g => g.target)`!
   - **Research Agent:** passes required entities / URLs; even if the researcher summarizes *"no matching records"*, the manifest proves whether the entity query actually ran with 0 rows vs errored out.

### 1.5 Zero-Migration vs Additive-Migration Trade-Off

| Dimension | Option A: Zero-Migration (Recommended Phase 1) | Option B: Additive Column (Optional Phase 2) |
|---|---|---|
| **Storage** | `ExecuteAgentResult.evidenceManifest` (runtime) + `AIAgentRunStep.OutputData` JSON + `AIAgentRun.Data.__evidenceManifest` | New nullable columns `AIAgentRunStep.EvidenceManifest NVARCHAR(MAX)` + `CoverageStatus NVARCHAR(20)` (CHECK `'Complete','Partial','Unverified'`) |
| **Pros** | Ships immediately; zero SQL/PG migration + CodeGen overhead; full fidelity in run-step inspector UI | Direct SQL indexing/filtering (`WHERE CoverageStatus = 'Partial'`) for fleet-wide eval & observability dashboards |
| **Cons** | Reporting queries across runs require JSON extraction from `OutputData` | Requires paired `migrations/vN/` + `migrations-pg/vN/` + `mj codegen` |

---

## Enhancement 2 — Non-Recursive Structured Decision & Dead-End Ledger in `ConversationCompactionManager`

> **Invariant:** *"No reason exists only in text that is about to be compressed."*

### 2.1 Current State & Exact Lines in `ConversationCompactionManager.ts`

Inspecting [ConversationCompactionManager.ts](../packages/AI/Agents/src/ConversationCompactionManager.ts):
- **L271–299 (`compactIfNeededInternal`):** Loads fresh window via `ConversationEngine.LoadWindowRowsFromLatestBoundaryFresh` (L326), splits into `{ priorSummary, rawMessages }` via `splitWindow` (L279, L343–353), picks a boundary index via `chooseBoundary` (L282, L388–444), calls `runSummaryPrompt(input, priorSummary, rawMessages.slice(0, boundary.index))` (L287), and writes `detail.SummaryOfEarlierConversation = summaryText` (L560) plus a `MJ: Conversation Compaction Runs` audit row (L570–583).
- **L447–485 (`runSummaryPrompt`) & [conversation-summary.template.md](../metadata/prompts/templates/system/conversation-summary.template.md#L17):** Explicitly performs **recursive summarization** (`priorSummary + deltaMessages → newSummary`).
- **The failure mode:** Even though `conversation-summary.template.md` asks the model to keep `## Timeline markers`, every compaction pass re-generates the *entire* document through an LLM. Over a 4-hour SWF or research session (5–10 compactions), rejected approaches and *"tried X → observed Y → blocked because Z"* evidence get progressively compressed into vague prose or dropped entirely — causing the agent to **re-attempt failed migrations, broken test flags, or rejected designs hours later**.

### 2.2 Exact TypeScript Contracts

Add to `packages/AI/Agents/src/compaction/CompactionDecisionLedger.ts` (exported from `@memberjunction/ai-agents`):

```typescript
/** Terminal classification of a tried approach or architectural decision. */
export type CompactionDecisionOutcome = 'Adopted' | 'Rejected' | 'Blocked';

/**
 * First-class structured decision / dead-end record extracted strictly from raw messages
 * BEFORE those messages are folded into a narrative summary.
 *
 * Deterministically appended/merged by harness code — NEVER recursively re-summarized by an LLM.
 */
export interface CompactionDecisionEntry {
    /** Stable deterministic ID: `dec_<startSeq>_<endSeq>_<hash8>` for idempotent dedup/superseding. */
    id: string;
    /** What was decided or attempted (concise, concrete — e.g., "Use RunView BypassCache for watermark"). */
    decision: string;
    /** Why this outcome holds (constraint, invariant, user preference, or root cause). */
    reason: string;
    /** Concrete action, command, query, or design variant tried (empty if pure policy decision). */
    tried: string;
    /** Concrete factual observation (exact error code, test output, benchmark, or user correction). */
    observed: string;
    /** Adopted = active choice; Rejected = dead-end DO NOT RETRY; Blocked = awaiting external dependency/approval. */
    outcome: CompactionDecisionOutcome;
    /** Permanent ConversationDetail.Sequence range `[minSeq, maxSeq]` grounding this record. */
    sourceSequenceRange: [number, number];
    /** ISO-8601 timestamp when extracted. */
    recordedAtIso: string;
    /** If a later decision explicitly reversed/superseded this entry, references the newer entry's `id`. */
    supersededById?: string;
}

/**
 * Metadata header persisted alongside the structured ledger inside the compaction summary envelope.
 */
export interface CompactionLedgerState {
    schemaVersion: 1;
    /** Monotonic compaction pass counter since conversation start (tracks rebuild cadence). */
    compactionPassCount: number;
    /** Highest `ConversationDetail.Sequence` covered by the last full-originals narrative rebuild. */
    lastFullRebuildBoundarySeq: number;
    /** Compaction passes elapsed since the last non-recursive rebuild from originals. */
    passesSinceLastRebuild: number;
    /** Active (non-evicted) structured decision and dead-end entries, ordered by sourceSequenceRange[0]. */
    entries: CompactionDecisionEntry[];
    /** Sequence ranges of entries evicted due to ledger token budget (still retrievable via history tools). */
    archivedEntryPointers: Array<{ id: string; outcome: CompactionDecisionOutcome; sourceSequenceRange: [number, number] }>;
}
```

### 2.3 Two-Stage Non-Recursive Compaction Flow

```mermaid
sequenceDiagram
    participant CM as ConversationCompactionManager
    participant DB as ConversationDetails &<br/>CompactionRuns
    participant EXT as Structured Extractor Prompt<br/>(Delta ONLY — JSON output)
    participant MRG as Deterministic Ledger Merger<br/>(Pure TS — Zero LLM rewrite)
    participant SUM as Narrative Summary Prompt<br/>(Gist + Open Items)

    CM->>DB: LoadWindowRowsFromLatestBoundaryFresh()
    CM->>CM: splitWindow() -> parseEnvelope(priorSummary)<br/>yields { priorNarrative, priorLedger }
    CM->>CM: chooseBoundary() -> delta = rawMessages[0..boundaryIndex-1]

    rect rgb(235, 245, 255)
        Note over CM,MRG: Stage 1 — Structured Extraction (Raw Delta ONLY)
        CM->>EXT: Extract CompactionDecisionEntry[] from delta ONLY<br/>(never passes priorLedger to LLM for rewriting!)
        EXT-->>CM: newEntries[] (validated schema + sequence bounds)
        CM->>MRG: MergeDecisionLedger(priorLedger, newEntries, budget)
        MRG-->>CM: mergedLedger (deduped, superseded linked, token-budgeted)
    end

    rect rgb(245, 245, 235)
        Note over CM,SUM: Stage 2 — Narrative Summary (With Periodic Full Rebuild)
        alt passesSinceLastRebuild >= RebuildInterval (default 5)
            CM->>DB: Load original ConversationDetails since lastFullRebuildBoundarySeq<br/>(bounded by CompactionRebuildMaxInputTokens)
            CM->>SUM: Rebuild narrative Gist/Timeline from ORIGINALS + mergedLedger
        else Normal delta pass
            CM->>SUM: Fold priorNarrative + delta (instructed NOT to duplicate ledger)
        end
        SUM-->>CM: narrativeMarkdown
    end

    CM->>CM: RenderCompactionEnvelope(narrativeMarkdown, mergedLedger)
    CM->>DB: persistBoundarySummary(envelope) + persistCompactionAuditRecord()
```

### 2.4 Deterministic Merge, Token Budget, and Periodic Rebuild Rules

1. **Deterministic Ledger Merge (`MergeDecisionLedger`) — Zero Recursive Drift:**
   - **Extraction scope:** The structured extractor prompt (`Conversation Decision Extraction`, seeded in `metadata/prompts/`, returning strict JSON validated by Zod) sees **ONLY `delta`** (the raw messages about to be compacted) plus a compact read-only list of existing active entry IDs + titles (so it may optionally emit `supersedesId` if the user explicitly reversed an earlier choice). It **NEVER** rewrites or re-summarizes prior entries!
   - **Sequence grounding guard:** Every extracted entry's `sourceSequenceRange` is validated to lie within `[deltaFirstSeq, deltaLastSeq]`; entries citing out-of-range sequences are clamped/flagged so the model cannot hallucinate history handles.
   - **Idempotent dedup:** Entries with matching normalized `(decision, outcome, sourceSequenceRange)` deduplicate cleanly if a compaction retries.
   - **Superseding:** When a new entry specifies a valid `supersedesId`, the older entry gets `supersededById = newEntry.id` (preserved as audit pointer, excluded from active prompt budget once space is tight).

2. **Ledger Token Budget Rule (Deterministic Priority Eviction):**
   - Reserve `LEDGER_MAX_TOKENS` = `Math.min(Math.floor(input.Budget.TargetTokens * 0.15), 1200)` (configurable via `Limits.Tuning.CompactionLedgerMaxTokens`, default `1200`), and adjust `SUMMARY_RESERVE_TOKENS` in [ConversationCompactionManager.ts#L127](../packages/AI/Agents/src/ConversationCompactionManager.ts#L127) to account for active ledger tokens (`NARRATIVE_RESERVE_TOKENS + activeLedgerTokens`) so `selectBoundaryIndex` (L417–444) remains mathematically accurate.
   - When active entries exceed `LEDGER_MAX_TOKENS`, evict **deterministically** (never via LLM summarization) in strict reverse-priority order:
     1. First: entries with `supersededById != null` (oldest first)
     2. Second: oldest `Adopted` entries
     3. Last: oldest `Blocked` / `Rejected` dead-end entries (highest retention priority — because forgetting a dead end is the #1 cause of wasted loops!)
   - Every evicted entry leaves a 1-line stub in `archivedEntryPointers` (`{ id, outcome, sourceSequenceRange }`) so the agent can still page the exact original messages back in via conversation history retrieval tools.

3. **Periodic Rebuild-From-Originals Rule (Anti-Compounding Drift):**
   - Track `passesSinceLastRebuild` in `CompactionLedgerState` (cross-checked against `MJ: Conversation Compaction Runs` count for the conversation).
   - Every `CompactionRebuildEveryNPasses` (default `5`, configurable in `Limits.Tuning`), instead of passing `priorNarrative + delta` into the summary prompt, `ConversationCompactionManager` loads the original live `ConversationDetail` rows covering `(lastFullRebuildBoundarySeq, boundarySeq]` via `ConversationEngine.LoadWindowRowsFresh` (already honoring `withholdUntrustedExternalContent: true` at [conversations.ts#L5180](../packages/MJCoreEntities/src/engines/conversations.ts#L5180)) — bounded by `CompactionRebuildMaxInputTokens` (e.g., 60% of the summary model's `MaxInputTokens`, falling back to chunked map-reduce over originals if larger) — and generates a **fresh narrative** directly from source messages.
   - Resets `passesSinceLastRebuild = 0` and advances `lastFullRebuildBoundarySeq = boundaryMessage.metadata.sequence`.

4. **Envelope Serialization (Zero-Migration Wire Format):**
   - Stored cleanly inside `ConversationDetail.SummaryOfEarlierConversation`:
     1. Human & LLM-readable `## Decision & Dead-End Ledger (Verified — Do Not Retry Rejected Approaches)` markdown table/list rendered deterministically from `mergedLedger.entries`.
     2. The narrative sections (`## Gist`, `## Timeline markers`, `## User requests`, `## Open items`).
     3. A machine-parseable trailing block `<!-- MJ_COMPACTION_LEDGER_V1\n{...JSON...}\n-->` stripped before sending to downstream chat models by `ConversationEngine.buildSummaryMessage` (at [conversations.ts#L5827](../packages/MJCoreEntities/src/engines/conversations.ts#L5827)), while preserved intact for `ConversationCompactionManager.splitWindow` (L343) on the next compaction pass!
   - **Backward compatibility:** Existing summaries without `MJ_COMPACTION_LEDGER_V1` parse cleanly as `{ priorNarrative: raw, priorLedger: emptyLedger }` — zero migration or backfill required.
   - **Optional Phase 2 additive migration:** Add `DecisionLedger NVARCHAR(MAX)` on `ConversationDetail` (or `ConversationCompactionRun`) if MJ Explorer wants to render a dedicated Decision Ledger sidebar tab without parsing `SummaryOfEarlierConversation`.

---

## Enhancement 3 — `AgentHarness` `SESSION_NOT_FOUND` Single-Retry Rebuild + Kafka-Style `LastSyncedConversationSequence` Cursor

> **Invariants:**
> 1. *"The cursor advances only to a position that was read before the call."*
> 2. *"Any session can be deleted without loss, because it can be derived again."*

### 3.1 Exact Bugs Found in `HarnessAgentBase.ts` & Adapters Today

Inspecting [HarnessAgentBase.ts](../packages/AI/AgentHarness/src/HarnessAgentBase.ts):

1. **Silent message drop on resumed sessions ([HarnessAgentBase.ts#L2107-L2114](../packages/AI/AgentHarness/src/HarnessAgentBase.ts#L2107-L2114)):**
   ```typescript
   const resumed = isFirstTurn && this.adapter?.DidResumeSession === true;
   const allMessages = promptParams.conversationMessages ?? [];
   const conversation = (resumed ? allMessages.slice(-1) : allMessages) ...
   ```
   - **Bug A (Concurrent / Multi-message drop):** If a user sends 2 follow-up messages while the agent is idle, or a subagent/Inbox event writes `seq 14` and the user writes `seq 15` before the next wake, `allMessages.slice(-1)` sends **only `seq 15`** and **permanently drops `seq 14`** from the vendor session!
   - **Bug B (Multi-turn within one run):** On `turnIndex >= 2`, `isFirstTurn` is `false`, so `resumed` becomes `false` and `buildTurnInput` replays **ALL `allMessages` again** on top of a live `--resume` session!
2. **Optimistic resume without `SESSION_NOT_FOUND` recovery:**
   - [ClaudeCodeCliAdapter.ts#L152-L170](../packages/AI/AgentHarness/src/adapters/ClaudeCodeCliAdapter.ts#L152-L170) sets `this.didResume = true` *before* launching `claude --resume <id>`. If Claude pruned the session (30-day TTL or container/workspace recreation), Claude either returns a `session-error` (*"No conversation found with session ID..."*) OR starts a fresh session with a *different* `session_id` — while `buildTurnInput` only handed it `slice(-1)`!
   - [CodexAdapter.ts#L51-L55](../packages/AI/AgentHarness/src/adapters/CodexAdapter.ts#L51-L55) only passes `--resume` on `!isFirstTurn`, ignoring `config.ResumeSessionId` on turn 1 despite declaring `SessionResume: true`.
   - [HarnessAgentBase.ts#L519-L568](../packages/AI/AgentHarness/src/HarnessAgentBase.ts#L519-L568) currently handles **only** quota errors (`ClassifyHarnessQuotaError` → `tryFailoverToNextAccountSlot`) inside the turn retry loop — there is no `SESSION_NOT_FOUND` classifier or single-retry rebuild path!

### 3.2 Kafka-Style `LastSyncedConversationSequence` Cursor Design

**Persisted cursor state (Zero-Migration via `AIAgentRun.Data`, identical to `SUBSTRATE_CHECKPOINT_RUN_DATA_KEY` at [HarnessAgentBase.ts#L273](../packages/AI/AgentHarness/src/HarnessAgentBase.ts#L273)):**

```typescript
/** Key inside `AIAgentRun.Data` JSON holding the Kafka-style conversation sync cursor. */
export const HARNESS_SESSION_CURSOR_RUN_DATA_KEY = '__harnessSessionCursor';

export interface HarnessSessionCursorState {
    /** Vendor session ID that holds messages up through `LastSyncedConversationSequence`. */
    ExternalSessionID: string;
    /** ConversationID this cursor belongs to (prevents cross-conversation leaks). */
    ConversationID: string;
    /** BranchID if branched; null for trunk (prevents cross-branch cursor aliasing). */
    BranchID: string | null;
    /**
     * Highest `ConversationDetail.Sequence` confirmed delivered to `ExternalSessionID`
     * on a SUCCEEDED vendor turn. Strictly read BEFORE call, committed ONLY AFTER success.
     */
    LastSyncedConversationSequence: number;
    /** ISO-8601 timestamp of last confirmed advance. */
    UpdatedAtIso: string;
}
```

**Exact Cursor Protocol (3 Strict Steps per Turn):**

```mermaid
sequenceDiagram
    participant HAB as HarnessAgentBase
    participant DB as AIAgentRun &<br/>ConversationDetails
    participant ADP as Vendor Adapter<br/>(Claude / Codex / Gemini)

    HAB->>DB: findResumableSession() loads<br/>{ ExternalSessionID, LastSyncedConversationSequence (C) }
    Note over HAB: Step 1 — Pre-Call Snapshot<br/>Scan promptParams.conversationMessages:<br/>E = max(msg.metadata.sequence)
    Note over HAB: Step 2 — Strict Half-Open Slice (C, E]<br/>- If resumed && C != null && E >= C:<br/>  send messages where sequence > C && sequence <= E<br/>  (plus any unsequenced in-turn tool/step messages added after E)<br/>- Else (cold start, branch rewind E < C, or session rebuilt):<br/>  send full assembled window up to E

    HAB->>ADP: runTurn(deltaInput)
    Note over DB: Concurrent Inbox message seq = E+1 arrives mid-turn!<br/>(NOT in snapshot E, so untouched by this turn)

    alt Turn Succeeds AND SessionId matches (or cold start)
        ADP-->>HAB: turn-complete { SessionId, RawText, Usage }
        Note over HAB: Step 3 — Post-Success Commit<br/>Commit cursor = E ONLY now!<br/>Next wake sends (E, E+1] — zero drops!
        HAB->>DB: persistExternalSessionId(SessionId)<br/>+ persistSessionCursor({ ExternalSessionID, LastSyncedConversationSequence: E })
    else SESSION_NOT_FOUND (or silent SessionId swap on resume)
        ADP-->>HAB: session-error / mismatched SessionId
        Note over HAB: Do NOT advance cursor!<br/>Single-Retry Session Rebuild (max 1 retry)
        HAB->>HAB: clearExternalSessionId(), cursor = null
        HAB->>ADP: EndSession() -> StartSession({ ResumeSessionId: undefined })
        HAB->>DB: LoadWindowRowsFromLatestBoundaryFresh() -> AssembleContextWindow()
        HAB->>ADP: Retry ONCE with [Session Rebuilt Continuity Preamble] + full summary & tail up to E
        alt Retry Succeeds
            HAB->>DB: Commit new ExternalSessionID + cursor = E
        else Retry Fails
            HAB-->>HAB: Surface terminal error (NEVER loop!)
        end
    else Any Other Error / Timeout / Stall
        Note over HAB: Do NOT advance cursor!<br/>Next run re-delivers (C, E'] (at-least-once)
    end
```

**Critical Edge Cases Handled:**
1. **Unsequenced intra-run messages:** Within a single `BaseAgent` run, intermediate action/subagent feedback messages pushed to `params.conversationMessages` do not carry a DB `ConversationDetail.Sequence`. Track an in-memory `lastSyncedMessageIndex` alongside the durable `LastSyncedConversationSequence` so turn 2+ within the same live session sends ONLY messages added since the previous turn's pre-call index (eliminating Bug B above!), while cross-run resumes anchor on the durable `LastSyncedConversationSequence`!
2. **Concurrent Inbox / multi-agent messages:** Because `E` is snapshotted *before* `adapter.RunTurn`, any message `E + 1` persisted during the 2-minute harness turn is guaranteed `> E`, so the next wake reads `(E, E + 1]` and delivers it cleanly.
3. **Silent vendor session fork detection:** If `findResumableSession` handed `requestedResumeId` to `ClaudeCodeCliAdapter` (which sets `DidResumeSession = true` optimistically), and the vendor returns `turn.SessionId && turn.SessionId !== requestedResumeId` while we only sent `(C, E]`, the vendor silently dropped the old session! Treat that identically to `SESSION_NOT_FOUND` (if `sessionRebuildAttempts === 0`, rebuild with full context into the new session or fresh session once).
4. **Branch switch / compaction rewind:** If `BranchID !== cursor.BranchID` or `E < cursor.LastSyncedConversationSequence`, invalidate cursor and replay full assembled window.
5. **Account-pool quota failover interaction:** [tryFailoverToNextAccountSlot](../packages/AI/AgentHarness/src/HarnessAgentBase.ts#L833) already calls `this.clearExternalSessionId()` — extend it to also clear the cursor (`cursor = null`), because vendor sessions are account-scoped and the new account slot must receive full continuity context via `BuildCrossAccountContinuityHandoff`.

### 3.3 Deterministic `ClassifyHarnessSessionNotFoundError` per Harness

Create `packages/AI/AgentHarness/src/HarnessSessionErrorClassifier.ts` (mirroring the clean, pure pattern of [HarnessQuotaClassifier.ts](../packages/AI/AgentHarness/src/HarnessQuotaClassifier.ts)):

```typescript
export interface HarnessSessionNotFoundClassification {
    isSessionNotFound: boolean;
    matchedPattern?: string;
    reason: string;
}

export function ClassifyHarnessSessionNotFoundError(
    errorTextOrErr: string | Error | null | undefined,
    driverClass?: string,
    context?: { requestedResumeSessionId?: string; returnedSessionId?: string }
): HarnessSessionNotFoundClassification
```

**Per-harness deterministic pattern matrix:**

| Adapter (`DriverClass`) | Session Resume Flag / API | `isSessionNotFoundError` Patterns (Explicit, Never Matches Generic 500/429/Auth) |
|---|---|---|
| `ClaudeCodeCliAdapter` | `--resume <id>` | `no conversation found with session id`, `session .* not found`, `could not find session`, `cannot resume session`, `invalid session[- ]id` **OR** silent fork (`requestedResumeSessionId` set, `returnedSessionId` differs on turn 1 with `DidResumeSession === true`) |
| `ClaudeCodeCloudAdapter` | Managed session ID API | HTTP `404` / `not_found_error` referencing `session`, `conversation`, or `requestedResumeSessionId` |
| `CodexAdapter` | `codex exec --resume <id>` *(also fix L53 to pass `ResumeSessionId` on turn 1!)* | `session .* not found`, `thread .* not found`, `no such session`, `rollout .* not found`, `failed to load session` |
| `CodexCloudAdapter` | Responses API `previous_response_id` / session ID | `previous_response_id .* not found`, `item_not_found`, `session .* expired`, HTTP `404` referencing response/thread ID |
| `GeminiCliAdapter` / `AntigravityCliAdapter` / `AntigravityCloudAdapter` | `GeminiCliAdapter` has `SessionResume: false` (always full replay); Antigravity uses `--conversation` / interaction ID | `conversation .* not found`, `interaction .* not found`, `session .* not found`, `invalid conversation id` |

**Strict Single-Retry Invariant:**
- Maintain `let sessionRebuildAttempts = 0;` scoped to the `executePrompt` `while (true)` loop at [HarnessAgentBase.ts#L519](../packages/AI/AgentHarness/src/HarnessAgentBase.ts#L519).
- Trigger rebuild **ONLY when**:
  1. `attemptedResumeSessionId != null` (we actually attempted a resume!), AND
  2. `ClassifyHarnessSessionNotFoundError(turn.ErrorMessage, driverClass, ...).isSessionNotFound === true`, AND
  3. `sessionRebuildAttempts < 1` (**strict max 1 retry**), AND
  4. `!turn.TimedOut && !turn.Stalled` (never replay a turn that timed out after possibly executing mutating shell commands!).
- On rebuild:
  1. Increment `sessionRebuildAttempts++`.
  2. Call `this.clearExternalSessionId()` and `this.clearSessionCursor()`.
  3. Restart adapter cleanly (`EndSession()` → `StartSession({ ...this.lastSessionStartBaseConfig, ResumeSessionId: undefined, Environment: this.sessionEnvironment })` — reusing the exact pattern of `restartAdapterForAccountSwitch` at [HarnessAgentBase.ts#L849-L898](../packages/AI/AgentHarness/src/HarnessAgentBase.ts#L849-L898)).
  4. Re-load fresh context via `ConversationEngine.LoadWindowRowsFromLatestBoundaryFresh` + `AssembleContextWindow` (which automatically includes the Enhancement 2 structured Decision & Dead-End Ledger + recent `ConversationDetails` up to `E`!), prepend a concise `[Session Rebuilt — Prior Vendor Session Expired]` preamble (analogous to `BuildCrossAccountContinuityHandoff` at [HarnessAgentBase.ts#L223](../packages/AI/AgentHarness/src/HarnessAgentBase.ts#L223)), and re-enter the loop once.

**Lookup query update in `findResumableSession` ([HarnessAgentBase.ts#L1104-L1127](../packages/AI/AgentHarness/src/HarnessAgentBase.ts#L1104-L1127)):**
- Change `Fields: ['ExternalSessionID']` → `Fields: ['ExternalSessionID', 'Data']` and return `{ sessionId, cursor: ExtractHarnessSessionCursorFromRunData(row.Data) }`. **Zero schema migration required.** (Optional Phase 2 additive column: `AIAgentRun.LastSyncedConversationSequence INT NULL` if you want direct SQL visibility without parsing `Data`.)

---

## Enhancement 4 — Autonomy & Ops Reliability Trio (Quick High-Leverage Wins)

### 4A: `Unknown` Timeout State + Outbox Intent Key for Non-Idempotent Actions

> **Invariant:** *"After a timeout, the state is 'unknown' and not 'failed'. Query the other system, or retry with the same key while that key is still valid."*

#### Current State in MJ (Already 70% Built!)
- `MJActionEntity.IsIdempotent` (`boolean`) **already exists** on `MJ: Actions` ([__mj.ts#L39104](../packages/MJCoreEntities/src/generated/entities/__mj.ts#L39104)).
- `ResolveActionSideEffectLevel` & `IsReadOnlyAction` **already exist** fail-closed in [actionSideEffectLevel.ts#L98-L127](../packages/Actions/Base/src/actionSideEffectLevel.ts#L98-L127).
- `ENGINE_RESULT_CODES.Timeout = 'TIMEOUT'` **already exists** in [ActionEngine.ts#L58-L67](../packages/Actions/Engine/src/generic/ActionEngine.ts#L58-L67) and is returned by `RunActionWithTimeout` ([ActionEngine.ts#L438-L456](../packages/Actions/Engine/src/generic/ActionEngine.ts#L438-L456)).
- **The gap:** When a non-idempotent action (e.g., *Send Email*, *Charge Invoice*, *Create Ticket*, *Merge PR*) times out (`ResultCode === 'TIMEOUT'`) or hits an ambiguous network transport error (`ECONNRESET`, `ETIMEDOUT`, `UND_ERR_HEADERS_TIMEOUT`, HTTP `502/503/504`), [AgentActionExecutionHelper.ts#L477-L541](../packages/AI/Agents/src/helpers/actions/AgentActionExecutionHelper.ts#L477-L541) treats it as an ordinary failure (`Success: false`) and feeds `[WARNING/ACTION_FAILURE]` back to the LLM — which routinely retries the exact call (or slightly tweaks whitespace) and causes **duplicate external effects**.

#### Concrete Design

1. **Outbox Intent Key (`ActionContext.IdempotencyKey`):**
   - In [AgentActionExecutionHelper.ts#L345-L366](../packages/AI/Agents/src/helpers/actions/AgentActionExecutionHelper.ts#L345-L366), BEFORE calling `ExecuteSingleAction`, compute a stable deterministic key bound to the durable step intent:
     ```typescript
     const idempotencyKey = BuildActionIdempotencyKey({
         agentRunId: ctx.AgentRun?.ID ?? 'ephemeral',
         stepId: stepEntity.ID,
         actionId: actionEntity.ID,
         canonicalParamsJson: normalizedParams,
     });
     // Format: "mj:act:<runId8>:<stepId8>:<sha256(actionId|canonicalParams).slice(0,16)>"
     ```
   - Persist `idempotencyKey` inside `stepEntity.InputData` (`{ actionName, actionParams, idempotencyKey, isIdempotent: actionEntity.IsIdempotent }`) **before** dispatching the external call — making `MJ: AI Agent Run Steps` (`Status = 'Running'`) a true durable outbox intent record!
   - Stamp `IdempotencyKey: idempotencyKey` onto `BaseActionContext` in [AgentActionPolicyHelper.ts#L715](../packages/AI/Agents/src/helpers/actions/AgentActionPolicyHelper.ts#L715) (and pass `options.IdempotencyKey` into `ExecuteSingleAction` at L164) so downstream HTTP/Stripe/SaaS actions can forward `Idempotency-Key: params.Context.IdempotencyKey` verbatim.

2. **`OutcomeState: 'Known' | 'Unknown'` Classification & Hard Retry Lockout:**
   - Add optional `OutcomeState?: 'Known' | 'Unknown'` and `IdempotencyKey?: string` to `ActionResult` ([ActionEngine-Base.ts#L170](../packages/Actions/Base/src/ActionEngine-Base.ts#L170)) and `ActionResultSummary` (`packages/AI/Agents/src/helpers/base-agent-types.ts`).
   - Add a pure classifier `IsAmbiguousTransportOrTimeoutFailure(result, error)` checking:
     - `result?.ResultCode === ENGINE_RESULT_CODES.Timeout`
     - OR error message/code matching `ETIMEDOUT`, `ECONNRESET`, `EPIPE`, `UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_BODY_TIMEOUT`, `socket hang up`, HTTP `502`/`503`/`504`.
   - When `IsAmbiguousTransportOrTimeoutFailure(...) === true` **AND** `actionEntity.IsIdempotent === false` **AND** `!IsReadOnlyAction(actionEntity)`:
     1. Stamp `result.OutcomeState = 'Unknown'` (and persist `outcomeState: 'Unknown'` + `idempotencyKey` on `stepEntity.OutputData`).
     2. In [AgentActionCircuitBreakerHelper.ts#L384-L409](../packages/AI/Agents/src/helpers/actions/AgentActionCircuitBreakerHelper.ts#L384-L409) (`RecordDispatchOutcome`), **immediately lock out** `(actionEntity.ID, normalizedParams)` with reason `'outcome-unknown'` so a subsequent identical retry is blocked in code (not just prompt-suggested!).
     3. In `FormatActionFailureDirective` ([AgentActionCircuitBreakerHelper.ts#L343-L382](../packages/AI/Agents/src/helpers/actions/AgentActionCircuitBreakerHelper.ts#L343-L382)), add `case 'outcome-unknown'`:
        > `[CRITICAL/OUTCOME_UNKNOWN_DO_NOT_RETRY] Action '<name>' (IsIdempotent=false, IdempotencyKey=<key>) timed out or lost transport before confirmation. Its external side effect MAY HAVE ALREADY SUCCEEDED. DO NOT blindly retry this action. First call a read-only lookup/reconciliation action to verify whether the effect occurred; if you cannot verify, escalate to the user via Chat with the IdempotencyKey.`
   - **Zero-migration** — uses existing `MJActionEntity.IsIdempotent`, `ActionResult`, and `AIAgentRunStep.InputData/OutputData`.

---

### 4B: Sliding 24h Unattended Budget + Atomic Reservation

> **Invariant:** *"The worst case is bounded by a number that was chosen in advance."*

#### Current State & Two Concrete Gaps in `BudgetEnforcementGuard.ts`
Inspecting [BudgetEnforcementGuard.ts](../packages/AI/Agents/src/BudgetEnforcementGuard.ts):
1. **Midnight double-burst gap:** `PerUserPerDay` uses `ComputeDayBoundaryWindow(nowMs, tz)` ([L185–228](../packages/AI/Agents/src/BudgetEnforcementGuard.ts#L185-L228)), a fixed calendar-day bucket `[00:00, 24:00)`. An unattended routine hitting a failure storm at 23:55 can spend 100% of daily budget, then spend another 100% at 00:05 = **2× budget in 10 minutes**.
2. **Check-then-create race & missing run-count cap:** When [UserRoutineDispatcherDriver.ts#L988-L1013](../packages/Scheduling/engine/src/drivers/UserRoutineDispatcherDriver.ts#L988-L1013) dispatches up to `MaxConcurrentJobs` (default `5`) routines concurrently (or across multiple MJAPI nodes), each routine evaluates budget *before* any LLM spend is recorded. Correlated failures (e.g., one full disk or expired token breaking 10 monitors) can launch 10 unattended runs simultaneously.

#### Concrete Design

1. **Extend `MJLimitsBudgetsConfig` in [limitsConfig.ts#L158-L171](../packages/MJCore/src/generic/limitsConfig.ts#L158-L171):**
   ```typescript
   export interface MJLimitsUnattendedSliding24hBudget extends MJLimitsScopeBudget {
       /** Master switch for sliding 24h unattended caps (default `true` for AgentWake / scheduled runs). */
       Enabled: boolean;
       /** Maximum unattended runs allowed per user in any rolling 24-hour window (`null` = unlimited). */
       MaxRunsPer24h: number | null;
       /** Conservative USD reserved at run-creation time before the first LLM call settles (default `0.25`). */
       DefaultReservationCostUsd: number;
       /** Conservative wall-clock ms reserved at run-creation time (default `60_000`). */
       DefaultReservationWallClockMs: number;
   }
   // Add to MJLimitsBudgetsConfig:
   // UnattendedSliding24h: MJLimitsUnattendedSliding24hBudget;
   ```

2. **Sliding 24h Window Calculation (Reusing Existing Pure Math):**
   - Add `ComputeSliding24hWindow(nowMs: number)` returning `{ WindowStartISO: new Date(nowMs - 86_400_000).toISOString(), WindowEndISO: new Date(nowMs).toISOString() }`.
   - Reuse `BudgetEnforcementGuard`'s existing exact timestamped helpers:
     - `ComputeCostEventsInWindow(events, windowStartMs, nowMs)` ([L269–289](../packages/AI/Agents/src/BudgetEnforcementGuard.ts#L269-L289))
     - `ComputeActiveWallClockOverlapMs(...)` ([L235–264](../packages/AI/Agents/src/BudgetEnforcementGuard.ts#L235-L264))
   - Count unattended runs (`ScheduledJobRunID IS NOT NULL` or `Data LIKE '%"IsUnattended":true%'`) whose `StartedAt >= WindowStartISO` (excluding cancelled-before-start refusals).
   - For any in-flight `Status === 'Running'` run carrying `Data.__budgetReservation`, count `Math.max(actualCostUsd, reservation.ReservedCostUsd)` so concurrent callers immediately see the reserved headroom!

3. **Atomic Reservation Strategy (Phase 1 Zero-Migration vs Phase 2 Strict Multi-Node):**

```mermaid
sequenceDiagram
    participant UR as UserRoutineDispatcherDriver
    participant BG as BudgetEnforcementGuard<br/>(ReserveUnattendedBudgetSlot)
    participant DB as SQL / PG

    UR->>BG: ReserveUnattendedBudgetSlot({ userId, routineId, budgets })
    Note over BG: Acquire per-user serialization lock<br/>(Phase 1: in-process mutex + Redis/PG advisory lock;<br/>Phase 2: DB spReserveUnattendedBudgetSlot txn)
    BG->>DB: Query sliding 24h runs + active reservations
    alt Within MaxRunsPer24h, MaxCostUsd, MaxWallClockMs
        BG->>DB: Atomically INSERT reservation marker<br/>(AgentRun or BudgetReservation row) BEFORE releasing lock
        BG-->>UR: { Reserved: true, ReservationId }
        UR->>UR: Execute Agent/Prompt (reconciles reservation to actual cost on finish)
    else Budget Breached
        BG->>DB: Record durable refusal on MJUserRoutineRun<br/>(Status='Skipped', ErrorMessage='BudgetRefused: UnattendedSliding24h ...')
        BG-->>UR: { Reserved: false, Breach }
        UR->>UR: Skip target execution (0 LLM tokens spent)
    end
```

- **Phase 1 (Zero-Migration):** Per-user async lock in `BudgetEnforcementGuard` + `sp_getapplock` (SQL Server) / `pg_advisory_xact_lock` (PostgreSQL) scoped by `hash(userId)` around the check + `MJ: AI Agent Runs` initial row creation carrying `Data.__budgetReservation = { ReservedCostUsd, ReservedWallClockMs, IsUnattended: true, ReservedAtIso }`. Released/reconciled automatically when the run finishes (`Completed`/`Failed`/`Cancelled`).
- **Phase 2 (Optional Additive Migration):** Dedicated `AIBudgetReservation` table + `spReserveUnattendedBudgetSlot` stored procedure if high-concurrency multi-tenant fleets need sub-millisecond indexed reservations independent of `AIAgentRun` row size.

---

### 4C: External Dead-Man's Switch Ping + Positive-Evidence Absence Monitoring

> **Invariant:** *"Missing evidence after the deadline is a failure. Who watches the watcher?"*

#### Part 1: External Dead-Man's Switch Ping (~15 lines in `ScheduledJobEngine.ts` + `MJServer`)
1. **Config wiring:**
   - In [packages/MJServer/src/config.ts#L249-L276](../packages/MJServer/src/config.ts#L249-L276) (`scheduledJobsSchema`), add:
     ```typescript
     deadManSwitchWebhookUrl: z.string().url().optional(),
     deadManSwitchMinIntervalMs: z.number().min(10_000).optional().default(60_000),
     ```
   - Wire through [ScheduledJobsService.ts#L70-L89](../packages/MJServer/src/services/ScheduledJobsService.ts#L70-L89):
     ```typescript
     this.engine.DeadManSwitchWebhookUrl = this.config.deadManSwitchWebhookUrl ?? null;
     this.engine.DeadManSwitchMinIntervalMs = this.config.deadManSwitchMinIntervalMs;
     ```
2. **Tick ping in [ScheduledJobEngine.ts#L596-L602](../packages/Scheduling/engine/src/ScheduledJobEngine.ts#L596-L602):**
   - Right after `ReconcileJobsIfDue` and `DispatchScheduledJobs` complete cleanly on a poll tick (and before `UpdatePollingInterval()`), call `void this.pingDeadManSwitchIfDue()`:
     ```typescript
     private async pingDeadManSwitchIfDue(nowMs: number = Date.now()): Promise<void> {
         if (!this.DeadManSwitchWebhookUrl) return;
         if (nowMs - this._lastDeadManSwitchPingAt < this.DeadManSwitchMinIntervalMs) return;
         this._lastDeadManSwitchPingAt = nowMs;
         try {
             const res = await fetch(this.DeadManSwitchWebhookUrl, {
                 method: 'POST',
                 headers: { 'Content-Type': 'application/json' },
                 body: JSON.stringify({
                     host: os.hostname(),
                     activeJobs: this.ScheduledJobs.length,
                     inflightJobs: this.inflightJobPromises.size,
                     timestampIso: new Date(nowMs).toISOString(),
                 }),
                 signal: AbortSignal.timeout(5_000),
             });
             if (!res.ok) {
                 LogWarning(`ScheduledJobs dead-man switch ping returned HTTP ${res.status}`);
             }
         } catch (err) {
             LogWarning(`ScheduledJobs dead-man switch ping failed: ${err instanceof Error ? err.message : String(err)}`);
         }
     }
     ```
   - **Key operational detail:** Because `SchedulingEngine` sleeps up to `WorkGateRefreshMs` (default 60m) when no job is due ([ScheduledJobEngine.ts#L112](../packages/Scheduling/engine/src/ScheduledJobEngine.ts#L112)), document that the external monitor's grace period (Healthchecks.io / Cronitor) must exceed `max(routineIndexRefreshMinutes, activePollingInterval)` — OR clamp `MaxPollingIntervalMs` to `deadManSwitchMaxSilenceMs` when `deadManSwitchWebhookUrl` is configured!

#### Part 2: Positive-Evidence Absence Monitoring (`requireEvidenceBy`) in `WakeGateEvaluator.ts`

1. **Extend JSONType in [IRoutineWakeConfiguration.ts](../metadata/entities/JSONType-interfaces/IRoutineWakeConfiguration.ts#L28-L41)** (zero SQL table migration — run `mj sync push` + `mj codegen`):
   ```typescript
   /**
    * Positive-evidence deadline contract: proves an expected artifact/record ARRIVED by a deadline,
    * catching silent upstream failures that error-only checks miss.
    */
   export interface IRoutineExpectedEvidenceRule {
       /** Alias matching an entry in `watchedEntities` (or standalone entityName below). */
       alias?: string;
       entityName: string;
       /** SQL ExtraFilter defining what counts as valid positive evidence (screened via ScreenClientClause!). */
       extraFilter?: string;
       /** Minimum matching records updated within the current evidence window (default `1`). */
       minRecordCount?: number;
       /**
        * Deadline specification:
        * - Daily wall-clock time in routine timezone (e.g. `"06:00"`) OR
        * - Rolling max age in minutes (`maxAgeMinutes: 1440` for a daily export).
        */
       requireEvidenceByTime?: string;
       maxAgeMinutes?: number;
       /** Grace period in minutes past the deadline before transitioning `Pending -> Failed` (default `15`). */
       graceMinutes?: number;
       /**
        * Optional deduplication window key (`'day' | 'window'`); prevents waking an LLM on every tick
        * for the SAME missed deadline once already escalated (stored in `resumeState.__lastFailedEvidenceWindowKey`).
        */
       dedupPerWindow?: boolean;
   }
   // Add optional `expectedEvidence?: IRoutineExpectedEvidenceRule[];` to `IRoutineWakeConfiguration`.
   ```

2. **Deterministic 3-State Evaluator in [WakeGateEvaluator.ts](../packages/Scheduling/engine/src/WakeGateEvaluator.ts#L155-L231):**

```mermaid
stateDiagram-v2
    [*] --> EvaluateEvidence: Tier 0 Sweep (0 LLM tokens)
    EvaluateEvidence --> Satisfied: Positive record exists<br/>(count >= minRecordCount && fresh)
    EvaluateEvidence --> Pending: Missing evidence AND<br/>now < deadline + graceMinutes
    EvaluateEvidence --> Failed: Missing evidence AND<br/>now >= deadline + graceMinutes

    Satisfied --> SkipOrNextTier: Do not alert on absence
    Pending --> SkipWake: Wait cleanly for upstream job
    Failed --> CheckDedup: Compute incident windowKey
    CheckDedup --> SkipAlreadyAlerted: Same windowKey already escalated
    CheckDedup --> ForceWake: First failure in window!<br/>shouldWake=true, decidedByTier='Tier0'<br/>Attach missed-deadline evidence snapshot
```

- Extend `WakeGateEvaluationResult` ([WakeGateEvaluator.ts#L76-L89](../packages/Scheduling/engine/src/WakeGateEvaluator.ts#L76-L89)) with:
  ```typescript
  evidenceStatus?: 'Satisfied' | 'Pending' | 'Failed';
  evidenceResults?: Array<{
      key: string;
      entityName: string;
      state: 'Satisfied' | 'Pending' | 'Failed';
      deadlineIso: string;
      graceDeadlineIso: string;
      observedCount: number;
      newestObservedAtIso: string | null;
      windowKey: string;
  }>;
  ```
- **Security invariant preserved:** Every `expectedEvidence[].extraFilter` MUST pass through the exact same `isWatchedFilterAllowed` (`provider.ScreenClientClause`) gate at [WakeGateEvaluator.ts#L493-L511](../packages/Scheduling/engine/src/WakeGateEvaluator.ts#L493-L511) — never bypassing client clause screening!
- **Interaction with `skipIfUnchanged`:** Evaluates **before** the `skipIfUnchanged` short-circuit at [WakeGateEvaluator.ts#L200](../packages/Scheduling/engine/src/WakeGateEvaluator.ts#L200) — because the entire point of absence-of-evidence monitoring is waking when **zero rows changed** past the deadline!

---

## Cross-Cutting Migration & Testing Summary

### Zero-Migration vs Additive-Migration Rollout Matrix

| Enhancement | Phase 1 (Zero SQL Migration) | Phase 2 (Optional Additive Migration) | Required Unit & Integration Tests |
|---|---|---|---|
| **1. `EvidenceManifest`** | `ExecuteAgentResult.evidenceManifest` + `AIAgentRunStep.OutputData` + `AIAgentRun.Data.__evidenceManifest` | `AIAgentRunStep.EvidenceManifest` + `CoverageStatus` indexed column (MSSQL + PG via `pg-migrate-v2`) | Pure unit tests for canonicalization, nested rollup, error ≠ coverage, partial line ranges; integration test with subagent skipping 1 of 3 required files |
| **2. Decision Ledger** | Structured markdown + `<!-- MJ_COMPACTION_LEDGER_V1 -->` inside `ConversationDetail.SummaryOfEarlierConversation` + new `Conversation Decision Extraction` prompt metadata | `ConversationDetail.DecisionLedger` JSON column | Unit tests in `conversation-compaction-manager.test.ts`: 5-pass compaction retains rejected dead-ends verbatim; token-budget eviction priority; periodic rebuild from originals; IT30 compaction integration bundle |
| **3. Harness Cursor & Rebuild** | `AIAgentRun.Data.__harnessSessionCursor` + `HarnessSessionErrorClassifier.ts` + `CodexAdapter` turn-1 `--resume` fix | `AIAgentRun.LastSyncedConversationSequence INT` | Unit tests in `packages/AI/AgentHarness/src/__tests__/`: concurrent message `E+1` arriving mid-turn; `SESSION_NOT_FOUND` triggers strictly 1 rebuild; 2nd failure terminates without loop; silent session-ID swap detected; quota failover clears cursor |
| **4A. Unknown Timeout** | `ActionContext.IdempotencyKey` + `ActionResult.OutcomeState` + `AgentActionCircuitBreakerHelper` `'outcome-unknown'` lockout | Optional `ActionExecutionLog.IdempotencyKey` + `OutcomeState` columns | Unit tests: `IsIdempotent=false` + `TIMEOUT` → `OutcomeState='Unknown'` + lockout; `IsIdempotent=true` + `TIMEOUT` remains retryable; read-only action unaffected |
| **4B. Sliding 24h Budget** | `MJLimitsBudgetsConfig.UnattendedSliding24h` + advisory lock + `AIAgentRun.Data.__budgetReservation` | `AIBudgetReservation` table + `spReserveUnattendedBudgetSlot` | Unit tests in `budgetExhaustionScopes.test.ts`: 23:55 + 00:05 spend blocked by sliding 24h window; 5 concurrent wakes racing against `MaxRunsPer24h=2` admit strictly 2 and record 3 refusals |
| **4C. Dead-Man & Evidence** | `scheduledJobsSchema` webhook URL + `IRoutineWakeConfiguration.expectedEvidence` (`mj sync push` + `codegen` only) | None needed | Unit tests in `WakeGateEvaluator.test.ts` (Satisfied / Pending / Failed / dedup windowKey / `ScreenClientClause` refusal) + `ScheduledJobsService.test.ts` (throttled ping + non-blocking failure) |

### Recommended Build Order (4 Clean PRs)

1. **PR 1 — Quick Ops & Reliability Foundation (Enhancements 4C + 4A, ~2.5 days):**
   - Immediate production safety wins with tiny blast radius: external dead-man's switch ping, positive-evidence absence detection in `WakeGateEvaluator`, and `Unknown` timeout lockout + `IdempotencyKey` outbox on non-idempotent actions.
2. **PR 2 — `AgentHarness` Cursor & `SESSION_NOT_FOUND` Single-Retry Rebuild (Enhancement 3, ~2 days):**
   - Eliminates the real latent `slice(-1)` concurrent-message drop bug and hardens long-running Claude Code / Codex / Antigravity harness sessions against 30-day session pruning.
3. **PR 3 — Non-Recursive Decision & Dead-End Ledger in `ConversationCompactionManager` (Enhancement 2, ~2–3 days):**
   - Protects multi-hour SWF and autonomous runs from compaction amnesia; directly improves the rebuilt session quality of PR 2!
4. **PR 4 — Harness-Grounded Subagent `EvidenceManifest` + Sliding 24h Unattended Budget (Enhancements 1 + 4B, ~4–5 days):**
   - Grounds SWF / Code Review / Research subagent claims against recorded `MJAIAgentRunSteps` and locks down unattended wake storms before scaling autonomous routines.
