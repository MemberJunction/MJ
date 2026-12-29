# @memberjunction/task-graph

Durable execution of task graphs: submission, the dispatcher, the claim protocol, and the runners
that turn a node into work.

> **New to workflows?** Start with the [Workflows and Task Graphs
> Guide](../../guides/WORKFLOW_AND_TASK_GRAPH_GUIDE.md), which covers what a workflow is, when to
> use one, and every rule that decides what happens next. To **step a live run**, see the
> [Workflow Debugger Guide](../../guides/WORKFLOW_DEBUGGER_GUIDE.md). This README is the package tour.

### AI spending in workflow previews

A preview needs explicit consent and a positive USD budget before calling a model.
Set `MAX_PREVIEW_AI_BUDGET_USD` in the server environment to choose the maximum
per request. It defaults to $1 across the entire preview, including nested workflows
and loops. Zero disables paid previews. Invalid limits fail closed. API keys need
`workflow:write` on the preview endpoint, and paid previews also require draft edit access.

The estimate uses the selected model and vendor's active realtime token tariff, its
billing unit and its maximum output length. The server counts UTF-8 byte tokens on
the rendered messages, including framing. This conservative bound precedes tokenizer
merges, so it can exceed the provider's billed token count. The prompt runner has
no local vendor tokenizer, and estimating never sends the prompt to the vendor.
When a chat vendor supports output limits but provides no maximum, previews request
at most 2,048 output tokens. Unpriced models require sample fixtures.

The interpreter prices each actual input again before its call. It reduces the output
limit to fit the remaining budget, or stops if the driver needs more than remains.
It disables prompt retries, parallel execution, AI repair and failover. Input-only
decision models need only their input allowance. Multi-call and composite decisions
require fixtures. The next step waits for the run's saved `Cost`. A missing cost stops
execution, even if a rollup shows zero.

### Approved work in progress-aware workflows

For [registered host agents](../AI/Agents/README.md#long-running-work-with-verified-progress), a durable ForEach processes the finite collection. A lower explicit step or policy ceiling rejects the whole operation before dispatch. The concurrency limit still governs simultaneous work.

To bind While to an approved plan, register the same optional third argument to `RegisterObjectiveProgressAgent` in every worker. This callback returns a safe, non-negative count from a verified server step, preserved on resume. Validate the source and mapping when publishing the definition and enforce actual reduction of approved work in the body. Do not use requester input as an approval. The smaller of the verified scope and all explicit ceilings applies. If the condition is still true at the bound, the step fails. Older pinned definitions keep their explicit iteration limits. A missing binding without a finite limit requires republishing. Regular unregistered graphs retain their existing behavior.

---

## What this package is for

A task graph is work that has to **outlive the thing that asked for it**. Before durable execution,
a multi-step agent plan lived inside one agent run: a page reload lost it, a server restart orphaned
it, and no channel other than the one that started it could see it.

This package is the other half of that split. Something else *produces* a graph; this package makes
it durable and runs it.

```mermaid
graph TB
    subgraph Producers["Producers — anyone"]
        P1["Flow agent<br/><i>compiled</i>"]
        P2["Loop agent<br/><i>emitted</i>"]
        P3["Entity action"]
        P4["TaskGraph.Submit<br/><i>remote op</i>"]
    end

    P1 & P2 & P3 & P4 --> SVC["<b>TaskGraphService.Submit</b><br/>validate · resolve · persist"]
    SVC --> ROWS["Task + TaskDependency"]
    ROWS --> DISP["<b>TaskGraphDispatcher</b><br/>poll · claim · execute · settle"]

    DISP --> R1["TaskAgentRunner"]
    DISP --> R2["TaskActionRunner"]
    DISP --> R3["TaskLoopExecutor"]
    DISP --> R4["a person"]

    style SVC fill:#7c5295,stroke:#563a6b,color:#fff
    style ROWS fill:#2d8659,stroke:#1a5c3a,color:#fff
    style DISP fill:#b8762f,stroke:#8a5722,color:#fff
```

**Submission never waits for execution.** `Submit` returns as soon as the graph is durable. That
split is what makes the engine invocation-agnostic: an agent, a scheduled job, a Slack message and a
manual UI all call the same method, and whichever dispatcher instance is running picks the work up.

---

## What it deliberately does not do

**It does not decide graph semantics.** Eligibility, failure propagation, parent rollup, skip
cascade, exclusive-group resolution and stall detection all come from pure, dependency-free
functions in [`@memberjunction/ai-core-plus`](../AI/CorePlus). That is not tidiness — it is what
stops the in-run executor and the durable executor from drifting apart. Neither owns the rules.

**It does not import MJServer.** Provider minting and agent execution arrive as injected seams
(`ProviderFactory`, `TaskAgentRunner`, `TaskActionRunner`), so the dependency runs
MJServer → task-graph and never the reverse. That is also what keeps the dispatcher unit-testable
without standing up the agent framework.

---

## The pieces

| File | Responsibility |
|---|---|
| `TaskGraphService.ts` | Validate a spec, resolve names to IDs in parallel (including sanitized native tool-name fallback and `Configuration.stepActionIds` for multi-step `steps[]` loop bodies), write parent + children + edges concurrently inside a single entity transaction. The only write path. |
| `TaskGraphDispatcher.ts` | Single-pass poll, claim, pre-hydrated execute (including multi-step `ForEach`/`While` `steps[]` chaining via `steps.<id>.*`), evaluate edges, propagate, roll up, settle, credit cost. |
| `TaskClaimStore.ts` | The atomic claim protocol — guarded writes so two instances cannot run the same task. |
| `TaskLoopExecutor.ts` | `ForEach` / `While` semantics: bounds, ordering, concurrency, delay, failure. |
| `DispatcherConditionEvaluator.ts` | Edge conditions, over the superset context both dialects can read. |
| `TaskGraphSubmitterImpl.ts` | Registers the durable submitter under the `ClassFactory` seam. |
| `operations/` | The `TaskGraph.*` remote operations. |
| `debug-state.ts` | Durable `$.debug` bag — pause, breakpoints, step allowance, `skipBreakpointTaskID`, edge overrides. Pure claim-gate. |
| `isolation.ts` | Execution isolation contracts (`InProcess`, `Worker`, `Process`, `Container`), fault-boundary guarantees, `InProcessIsolationRunner`, and `ResolveTaskGraphIsolation` (defaults to `'Worker'` via `LimitsConfigResolver`). |
| `task-graph-kick.ts` | Process-local kick set. `Start()` registers; `Submit` pokes every running dispatcher so the first pass is immediate. |

---

## Claiming: why a task runs exactly once

Multiple dispatcher instances poll the same table. Correctness comes from a **guarded write**, not
from coordination: claiming is an update that only succeeds if the row still looks the way the
claimer expects.

```mermaid
sequenceDiagram
    participant A as Instance A
    participant B as Instance B
    participant DB as Task row

    A->>DB: claim if unclaimed / expired
    B->>DB: claim if unclaimed / expired
    DB-->>A: 1 row updated ✅
    DB-->>B: 0 rows updated ❌
    Note over B: defers — no lock, no retry storm
    loop while running
        A->>DB: heartbeat (extends ClaimExpiresAt)
    end
    A->>DB: complete IF still owned by A
```

If A dies, its claim expires and reconciliation makes the task claimable again. If A finishes but
the row changed underneath it (cancelled, reassigned, reclaimed), the guarded completion refuses and
A defers — overwriting would undo a newer, deliberate decision.

**Every guarded write is a stored procedure** (`spTaskGraph*`, granted to `cdp_Developer` and
`cdp_Integration`), and the store's reads go through the `MJ: Tasks` entity. That is not a style
choice: MJ grants its runtime roles SELECT on views and EXECUTE on procedures and never table-level
DML, so the earlier raw SQL against the `Task` table was refused outright under a least-privilege
login — and, because a refusal returned the same zero rowcount a lost race does, the dispatcher
skipped every task forever without saying so (#4575). Adding a guarded write means adding a
procedure and its GRANT in a migration, not a statement in TypeScript.

### Single-pass polling & zero-reload claimed execution

Each `pollOnce()` pass loads active graph state **once** in `propagateAndRollup` (3 batched discovery queries plus 1 child-tasks query, 1 dependencies query, and 1 parent task load per active graph):

1. **In-memory human-task short-circuit**: Human-step expiry, settlement, and reconciliation sweeps only run when `graph.entityById` actually contains a `Pending` human task, avoiding 3 redundant `RunView` queries per graph when no human tasks are waiting.
2. **In-place status propagation & parent reuse**: Skip and block cascades update `graph.nodes` and `graph.entityById` in memory and reuse `graph.parent` for parent rollup. Surviving non-terminal `GraphState[]` are returned directly to `findClaimableTasks`, eliminating duplicate `findActiveGraphIDs` and `loadGraphState` passes.
3. **Pre-hydrated `ClaimedTaskCandidate`**: `findClaimableTasks` packages each eligible task with its loaded `taskEntity`, `parentTask`, `parentMetadata`, and `dependencyOutputs` (extracted in memory from `graph.rawDependencies` and `graph.entityById`), allowing `executeClaimed` to begin node execution with zero pre-execution database queries.

---

## Runners are seams, not implementations

| Seam | Implemented by | Absent means |
|---|---|---|
| `TaskAgentRunner` | `TaskGraphAgentRunner` (MJServer) | agent nodes cannot run here |
| `TaskActionRunner` | `TaskGraphActionRunner` (MJServer) | action nodes stay `Pending`, **not** Failed |
| `ProviderFactory` | `TaskGraphProviderFactory` (MJServer) | required |
| `TaskContinuationDeliverer` | `TaskGraphContinuationDeliverer` (MJServer) | outcomes are recorded but not announced |
| `TaskGraphObserver` | the frame resolver (MJServer) | nobody is watching; behaviour identical |

**A host with no runner is limited, not broken.** "Nobody here can run this" is not the same as
"this ran and did not work", so those tasks stay visible and claimable by an instance that can.

### Steps no runner executes

`External`, `Wait`, and a `Human` step that names a `provider` are **waiting steps**: the dispatcher
reaches them, marks them waiting (`Task.ClaimedBy = '__waiting__'`, with `DueAt` / `CorrelationKey` /
the payload they were reached with), and something else finishes them.

| | Finished by | API |
|---|---|---|
| `Wait` | the dispatcher, once `DueAt` passes | — |
| `External` | a signal, by task ID or correlation key | `TaskGraphWaitingSteps.CompleteWaitingStep()` in-process; `TaskGraph.CompleteWaitingStep` remote operation |
| `Human` + `provider` | the provider, with the same call | subclass `BaseHumanTaskProvider` (`@memberjunction/ai-core-plus`), `@RegisterClass(BaseHumanTaskProvider, '<key>')`; may be the install default (see the guide) |

A Human step with no provider (or `'AgentRequest'`) keeps the built-in `MJ: AI Agent Requests` inbox.
Full model, examples and troubleshooting: [Workflows and Task Graphs Guide § Waiting steps](../../guides/WORKFLOW_AND_TASK_GRAPH_GUIDE.md#waiting-steps-external-wait-and-human-providers).

> **An Agent node starts a brand-new `AIAgentRun`** — a root run, linked from `Task.AgentRunID`
> rather than nested under the submitting run. The relationship is expressed by the Task row.

---

## Starting a dispatcher

MJAPI does this for you (`StartTaskGraphDispatcher`). For a custom host:

```typescript
import { TaskGraphDispatcher, LoadTaskGraphOperations } from '@memberjunction/task-graph';

LoadTaskGraphOperations();   // registers the remote operations + the durable submitter

const dispatcher = new TaskGraphDispatcher(
    providerFactory,
    agentRunner,
    contextUser,
    { InstanceID: `worker-${process.pid}` },
    continuationDeliverer,   // optional
    observer,                // optional
    actionRunner,            // optional
);
await dispatcher.Start();
```

Without `LoadTaskGraphOperations()` nothing registers the submitter, and
`GetTaskGraphSubmitter()` returns `null` — which callers must report rather than swallow.

`Start()` registers a kick and fires one immediately. Do not wait for the first `setInterval`
tick — that is a 5s dead pause after Debug/Run. Submit cannot import the dispatcher instance
(submit and execute are separate halves), so it calls `KickTaskGraphDispatchers()` instead.

---

## Debugging a live graph

Every control is a **gate on claiming**, never on running. State lives under `$.debug` on the
parent task's `InputPayload`. The debugger UI and the dispatcher never talk directly — they
rendezvous on the row. See [`debug-state.ts`](src/debug-state.ts) and the
[Workflow Debugger Guide](../../guides/WORKFLOW_DEBUGGER_GUIDE.md).

- **Start-paused.** Submit writes `paused: true` before any dispatcher has seen the graph.
- **Breakpoints.** The claim gate treats an armed, eligible task like a hold. Resume from a
  breakpoint stamps `skipBreakpointTaskID` so that one claim is allowed through; without it the
  next poll re-hits the same Pending row. `ForEach` is one task — one Continue runs the loop.
- **Edge overrides.** Authored `'true'` / `'false'` on a `TaskDependency` id, honored by every
  instance, survive a restart.
- **Kick.** After Submit (and on `Start()`), `KickTaskGraphDispatchers()` runs a pass now.

The Angular drop-in is `<mj-task-graph-debugger>` in
[`@memberjunction/ng-task-graph-editor`](../Angular/Generic/task-graph-editor/README.md).

---

## Cost rollup

When a graph settles, the dispatcher credits its spending back to the run that submitted it, writing
the `…Rollup` columns on `AIAgentRun`:

- `TotalCost` — what the submitting run itself spent. **Never rewritten here.**
- `TotalCostRollup` — that run plus everything it caused.

This cannot happen during the run: a submitting run *ends at submission*, so at the moment it
computes its own totals the graph has not spent anything yet. See the guide's [cost
section](../../guides/WORKFLOW_AND_TASK_GRAPH_GUIDE.md#cost-and-tokens-the-seam).

---

## Workflow enrollment (journeys)

A **workflow enrollment** (`MJ: Workflow Enrollments`) is one subject record (a contact, member,
account) running through one Flow AI Agent as exactly one durable root graph.
`WorkflowEnrollmentService` (`src/WorkflowEnrollmentService.ts`) owns the lifecycle:

| Concern | API | Notes |
|---|---|---|
| Enroll an audience | `EnrollAudience(request)` → `{ BatchID, QueuedCount, ChunkCount, RejectedCount, … }` | Splits subjects into chunks bounded by count AND serialized size (`MaxChunkPayloadBytes`) and publishes one `workflow.enroll` message per chunk through `TaskGraphQueueRegistry`, with the queue's real `DeduplicationKey`. Every per-message outcome is inspected: retryable rejections are re-published, and `QueuedCount` counts only accepted (or duplicate) chunks — `Success` is false when any chunk was rejected. |
| Worker | `ProcessEnrollmentChunk(payload, provider, user)` | Resolves the ORIGINATING user (`RequestedByUserID`), re-stamps the request's carried API-key restrictions on a clone of them (`RequesterScope` — see `workflow-enrollment-scope.ts`; `EnrollAudience` refuses requests carrying magic-link / support / impersonation / widget-guest / tenant scopes it cannot reproduce, and a malformed scope fails closed), and checks they may create enrollments. A FAILED user or permission lookup is retryable; only an authoritative "not found / inactive / denied" is permanent. Then per subject re-evaluates the policy under a per-subject lock (`workflow-enrollment-lock.ts`: `sp_getapplock` / `pg_advisory_xact_lock` inside a transaction; an in-process mutex elsewhere). On a SQL provider the insert, graph submission and link commit or roll back together. A row an earlier delivery inserted but never linked is RESUMED. `Failed` entries carry `Retryable`; MJServer's `WorkflowEnrollmentWorkHandler` dead-letters permanent failures and exhausted retries. |
| Re-enrollment | `Configuration.ReenrollmentPolicy` | `Once` (default) stores `<key>`; `Cooldown` stores `<key>:cd:<window>` (window from the chunk's `PublishedAt`, so a late redelivery is a duplicate) and blocks live runs and runs inside `CooldownHours`; `Multiple` stores `<key>:run:<EnrollmentEventID ?? BatchID>` and blocks while a run is live. The unique constraint backs identical keys; the subject lock enforces the cross-key invariants. Only those exact suffix shapes relate a stored key to a base key, so a caller key containing a colon (`spring:vip`) is a separate campaign from `spring`. Each row records its delivery identity (`Configuration.Custom.WorkflowEnrollmentDeliveryID` — the subject's `DeliveryID` when it carries one, else the chunk's `BatchID`), so the same delivery replayed after the queue's de-duplication ledger expired is skipped as `DuplicateDelivery`. Resuming a never-started row is refused while another related run is live (or inside its cooldown), and the resumed row adopts the recovering delivery's configuration, source and list. |
| Graph start | `RegisterGraphStarter(starter)` | Default `FlowAgentEnrollmentGraphStarter` reads the agent as the requester, requires an `Active` agent of type `Flow` the requester may `run`, compiles it with `CompileFlowToTaskGraph`, and submits a durable graph as the requester (a FAILED read aborts — it never compiles a truncated flow). The subject rides on root nodes as `payload.WorkflowEnrollment`. |
| Step sync | `ApplyGraphFrame(frame, …)` / `WorkflowEnrollmentTaskGraphObserver` / `ReconcileLiveEnrollments` | `TaskStarted` → Active, `TaskWaiting` / `TaskAwaitingHuman` → Waiting, `GraphResumed` → re-derived from the graph's rows, `GraphSettled` → Completed / Failed / Cancelled. Every write re-reads the enrollment under its lock and only changes a live row (no cross-host negative cache). A `Step` frame is applied only while its task is still the graph's durable current work (an out-of-order frame for a finished or superseded task re-derives from the rows instead), and settlement takes the final step from the graph's last-active task. Concurrently parked tasks (parallel Wait branches) resolve through one rule shared by frame validation and reconciliation (`SelectCurrentTask`: latest `StartedAt`, then the normalized task ID), so the enrollment's step never depends on frame arrival or database row order. `ReconcileLiveEnrollments` is the durable backstop for dropped frames and failed saves, and also retries every outstanding goal-exit cancellation (`ReconcilePendingGoalCancellations`) without needing a new event or frame (MJServer runs it periodically). |
| List deltas | `ListDeltaEnrollmentWatcher.RunOnce(request)` | Follows `__mj_UpdatedAt` past a caller-persisted watermark (so `Pending → Active` approvals enroll — a re-update at or after its processed millisecond + 1 ms is always a fresh delta). The watermark is a bounded keyset: `Phase: 'Forward'` reads `__mj_UpdatedAt >= SliceEnd`; after a full page, `Phase: 'Slice'` drains the ±1 ms slice around the newest row by `ID > AfterID` (database `ORDER BY ID`), excluding at most one page of already-processed rows (`Boundary`), so any number of equal-timestamp rows enroll exactly once. The original `{ UpdatedAt, Boundary }` shape is still accepted. Never reads rows newer than `now − SettleLagMs`, and every resumed pass first runs a bounded **late-commit sweep** over `[cursor − LateCommitLookbackMs, cursor)` (default one minute, `0` disables), paged by `ID` over that fixed window, re-publishing its Active members — so a membership that committed behind the watermark is still enrolled when its commit lag is within `SettleLagMs + LateCommitLookbackMs − pass interval`. Tags each member with its `MJ: List Details` ID as `EnrollmentEventID` and a per-membership-version `DeliveryID` (campaign + row ID + `__mj_UpdatedAt`), so every re-read — the sweep, a replayed page, a full rescan from `Watermark: null` — is absorbed under every policy (under `Cooldown`, an unchanged member is a `DuplicateDelivery` even after its window expired; a re-updated membership is a new delivery). Derives each page's `BatchID` from the list, agent, re-enrollment key and page content (campaigns never collide at the queue), never advances past a page that was not fully enqueued, and refuses a `PageSize` that is not a positive integer. |
| Goal exits | `HandleEngagementEvent(event, …)` | A new `MJ: Engagement Events` row matching a live enrollment's `GoalExitRules` sets `'Exited Goal'` (with a durable pending-cancel marker) and cancels the graph's pending/waiting tasks; a failed cancel is retried on the next event, on link, on progress, and by the reconcile sweep. `TaskGraphService.Cancel` treats a failed child-task read as a failed cancel, never as "nothing to cancel". Consent fails closed: machine events, erased/denied visitors, GPC, `analytics=false`, unverifiable visitors, and visitor rows whose `TrackingConsentState` / `IsErased` is absent or unrecognized never trigger an exit — only explicit `Granted` or `Unknown` passes. MJServer runs the post-save listener on every node. |
| Funnel | `GetStepFunnelCounts(agentID, …)` | One `GROUP BY` over the base view on SQL providers, governed like a `RunView`: entity read permission, the EFFECTIVE row filter (role RLS + API-key filters), and field-level read permission (with the step ID hidden, buckets are keyed by step name). A `RunView` fallback of identical shape serves non-SQL providers. |

The dispatcher announces a reached waiting step with the `TaskWaiting` frame (distinct from
`TaskAwaitingHuman`). `CombineTaskGraphObservers` lets a host give the dispatcher several observers.

---

## Testing

```bash
cd packages/TaskGraph && pnpm test
```

Unit tests cover the pure pieces — loop semantics (including multi-step `steps[]` loop bodies and
parallel array-append safety), dispatchable kinds, configuration persistence, and parent metadata.
The dispatcher driving **real rows against SQL Server** is covered by `IT74` (core graph dispatch),
`IT147` (deterministic multi-step `ForEach`/`While` `steps[]`, Flow graduation round-trip, and
agent-submitted `Tasks` settlement against `ActionEngineServer`), and `IT148` (live native
tool-calling LLM providers emitting and settling durable task graphs) in
`@memberjunction/integration-test-suite`.

Workflow enrollment is covered by `WorkflowEnrollmentService.test.ts` (chunked dispatch and
re-enrollment policy) and `WorkflowEnrollmentLifecycle.test.ts` (step sync, list deltas, goal exits,
funnel counts), and against SQL Server / PostgreSQL by
`packages/IntegrationTests/checks/workflow-enrollment-slice6.check.mjs`
(`node test-harnesses/integration.mjs --check workflow-enrollment-slice6`).

---

## Related

- [Workflows and Task Graphs Guide](../../guides/WORKFLOW_AND_TASK_GRAPH_GUIDE.md) — start here
- [Workflow Debugger Guide](../../guides/WORKFLOW_DEBUGGER_GUIDE.md) — step a live run
- [`@memberjunction/ng-task-graph-editor`](../Angular/Generic/task-graph-editor/README.md) — canvas and drop-in debugger
- [`@memberjunction/ai-core-plus`](../AI/CorePlus) — the spec, validator, compiler, pure algorithms,
  payload mapping and layout
- [`@memberjunction/ai-agents`](../AI/Agents) — the agent framework and `FlowAgentType`
- [`packages/Actions/CLAUDE.md`](../Actions/CLAUDE.md) — Actions as boundaries

## Related Guides

- [Workflow & Task Graph Guide](../../guides/WORKFLOW_AND_TASK_GRAPH_GUIDE.md)
- [Workflow Debugger Guide](../../guides/WORKFLOW_DEBUGGER_GUIDE.md)
- [Workflows for Business Users](../../guides/WORKFLOWS_FOR_BUSINESS_USERS.md)
