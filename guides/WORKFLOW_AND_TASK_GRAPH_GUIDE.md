# Workflows and Task Graphs

**Read this before building anything that runs more than one step.** It covers what a workflow *is*
in MemberJunction, when to reach for one instead of an agent or a Record Process, how a workflow
becomes running work, and every rule that decides what happens next — conditions, branches, loops,
payload, failure, cost.

---

## Three words, and how they relate

Almost every misunderstanding in this area comes from using one word for three things.

| Term | What it is | Where it lives |
|---|---|---|
| **Workflow** | A definition of steps and paths. | Studio saves drafts as versioned **Workflow artifacts**. The published definition is a **Flow agent** with `AIAgentStep` and `AIAgentStepPath` rows. |
| **Task graph** | A *contract*. The executable form of a graph: nodes, typed configuration, dependency edges. | `TaskGraphSpec`, in memory. **Nothing persists it.** |
| **Run** | What actually happened. | `Task` + `TaskDependency` rows — **always**, for every producer |

For live execution the published workflow compiles into a task graph. Submitting the graph creates
a durable run. Studio can also interpret a draft in memory without submitting it.

```mermaid
graph LR
    A["<b>Workflow</b><br/>Flow agent<br/><i>AIAgentStep + Paths</i>"] -->|compile| B["<b>Task graph</b><br/>TaskGraphSpec<br/><i>in memory only</i>"]
    C["Loop agent<br/><i>LLM emits a graph</i>"] --> B
    D["Entity action"] --> B
    E["TaskGraph.Submit<br/><i>remote operation</i>"] --> B
    B -->|submit| F["<b>Run</b><br/>Task + TaskDependency<br/><i>durable</i>"]
    F --> G["Dispatcher<br/><i>claims and executes</i>"]

    style A fill:#2d6a9f,stroke:#1a4971,color:#fff
    style B fill:#7c5295,stroke:#563a6b,color:#fff
    style F fill:#2d8659,stroke:#1a5c3a,color:#fff
    style G fill:#b8762f,stroke:#8a5722,color:#fff
```

- **A graph can be built in memory by any producer.** A Loop agent, an entity action or a caller of
  `TaskGraph.Submit` can submit a graph without first publishing a workflow.
- **A run can exist without an agent run.** Report on durable workflow execution from `Task` rows.
  The Studio preview trace belongs to the test session and stays out of those totals.

## Workflow Artifact Studio architecture

Workflows and the Workflow artifact panel in Chat share the same editor. **Basic Mode** (Simple)
and **Pro Mode** edit one document. See the [illustrated walkthrough](WORKFLOWS_FOR_BUSINESS_USERS.md)
for the user-facing controls.

**Draft and collaboration.** [`@memberjunction/workflow-studio-core`](../packages/UI/workflow-studio-core/src/types.ts)
defines `WorkflowDraftDocument` v1 (`SchemaVersion: 1`, `Kind: 'Flow'`), immutable edits, structural
validation, diff and merge. Stable keys in `StepsByID`, `PathsByID` and `TriggersByID` preserve
identity when authors reorder steps. The [collaboration adapter](../packages/AI/CorePlus/src/workflow-draft/workflow-collaboration.ts)
maps the document to the Yjs `workflowDraft` root `Y.Map`. Each step and path has its own nested
map so concurrent edits to different fields can merge. The artifact version stores a JSON snapshot.

**Draft and published identity.** The `Workflow` artifact type stores revisions in
`MJ: Artifact Versions`. A protected `MJ: Record Artifacts` row with `Role = 'Workflow Draft'`
links the artifact to the Flow agent. Filtered unique indexes on `(EntityID, RecordID)` and
`ArtifactID` enforce one draft per linked workflow and one live target per draft.
`PinnedArtifactVersionID` identifies the authoritative snapshot of the live baseline. Later draft
saves leave this pin alone. A new, unpublished workflow has no live link yet.

| [Server operation](../packages/TaskGraph/src/operations/WorkflowDraftOperations.ts) | What the server does |
|---|---|
| `Workflow.OpenDraft` | Reopens the shared draft for an editable Flow agent or imports and pins its live definition. For a new workflow, it creates a disabled draft. Non-admin authors need permission to instantiate a base agent. By default `BaseAgentID` points to **Flow Workflow Base Template**. |
| [`Workflow.Preview`](../packages/TaskGraph/src/preview/WorkflowPreviewServerOperation.ts) | Reads the authorized draft version and runs the [`WorkflowPreviewInterpreter`](../packages/TaskGraph/src/preview/WorkflowPreviewInterpreter.ts) in memory. Fixtures take precedence. Actions and external dispatch are simulated, waits use virtual time and human steps use simulated answers. Unpinned AI steps require upfront consent and a budget. No graph is submitted. |
| `Workflow.PreparePublish` | Compares the latest draft, pinned baseline and live definition. Returns the version ID, content hash, live fingerprint, diff, drift, diagnostics and `CanPublish`. Checks include artifact and agent permissions, bindings and `CheckActionRunAuthorization` as the caller, including loop bodies. |
| `Workflow.Publish` | Repeats review under a transaction lock. A stale approval, disallowed binding or event trigger blocks publication. Successful publication persists the Flow agent, reconciles its triggers and pins the new snapshot atomically. |
| `Workflow.RebaseDraft` | Previews a three-way merge of the baseline, draft and current live definition. On confirmation, resolves conflicts with `keep-draft` or `take-live`, pins a fresh live baseline and saves the merged draft for another review. |

The pinned Agent Manager uses [`WorkflowToolLibrary`](../packages/AI/Agents/src/artifact-tools/WorkflowToolLibrary.ts)
to create or open a draft, apply edits such as `add_step`, `connect_steps` and `set_trigger` at
`ExpectedRevision`, then validate, compare or preview. The library grants no AI spending authority,
publication or live execution. **Run live** targets the published Flow agent.

---

## Which tool for which job

```mermaid
graph TD
    Q1{"Is the sequence of steps<br/>known before you run?"}
    Q1 -->|No — the model decides| LOOP["<b>Loop agent</b><br/>prompt → decide → act → repeat"]
    Q1 -->|Yes| Q2{"Same operation over<br/>many records?"}
    Q2 -->|Yes| RSP["<b>Record Process</b><br/>batching, resume, rate limits"]
    Q2 -->|No — distinct steps| Q3{"Does it need to outlive<br/>the request that started it?"}
    Q3 -->|Yes, or it has HITL,<br/>or it takes minutes| FLOW["<b>Flow agent</b><br/>compiles to a task graph"]
    Q3 -->|No — a few fast calls| ACT["<b>One Action</b><br/>or a sub-agent call"]

    style LOOP fill:#2d6a9f,stroke:#1a4971,color:#fff
    style RSP fill:#7c5295,stroke:#563a6b,color:#fff
    style FLOW fill:#2d8659,stroke:#1a5c3a,color:#fff
    style ACT fill:#b8762f,stroke:#8a5722,color:#fff
```

- **Loop agent** — the path is discovered, not designed. See
  [`packages/AI/Agents/README.md`](../packages/AI/Agents/README.md).
- **Record Process** — "do X to a set of records" is a *different* problem with its own hardened
  substrate (batching, resume, circuit breakers, audit). Do not rebuild it as a workflow. See the
  [Record Set Processing Guide](RECORD_SET_PROCESSING_GUIDE.md).
- **Flow agent** — you can draw the steps, and the work deserves to be durable.
- **A single Action** — if it is one call, it is one call. See
  [`packages/Actions/CLAUDE.md`](../packages/Actions/CLAUDE.md).

### Durable work beyond graphs: pick the substrate before writing one

The tree above chooses between workflows and their neighbours. Apps reach one step further, and
rebuild durable-execution plumbing they already have: status columns, attempt counts,
next-attempt times, leases, stale-`Running` thresholds and dead-letter states. Before adding any of
those, choose the substrate that already owns them:

| The work | Use | Not |
|---|---|---|
| Several distinct steps, a branch, a person in the loop, a wait for time or an outside event, minutes to weeks | **Task graph** — a Flow agent with triggers, or a graph submitted from code | A status column advanced by cron sweeps; cron jobs offset by fifteen minutes to imply an order |
| One step delivered durably: at-least-once, retries with backoff, leases, dead-letter, partitions | **WorkQueue** (`@memberjunction/work-queue-*`) | A hand-rolled outbox table with its own lease arithmetic |
| One operation over a set of records, on demand, on a schedule or on change | **Record Process** | A scheduled job that pages through rows itself |
| Which state moves are *allowed* | **The entity subclass** (`Validate` / `ValidateAsync`) | The workflow — it decides *when* a move happens, never *whether* it is legal |
| One call | **An Action** (at a boundary) or a direct method call | Any of the above |

The last two rows matter as much as the first three. A workflow drives sequencing, waiting and
retries; an entity's transition table stays in the entity, and the status column becomes a
projection of where the workflow is. Writing the workflow so it is the only thing allowed to change
the status gives you both.

**When the engine cannot express what you need, fix the engine.** A missing node kind, a missing
trigger, a limit that does not fit: raise it in core (MJ `next`) and build on the fix. A local
workaround — a fake Human step completed from code, a `LIKE` over `Task.Configuration`, a sweep that
exists only because an event hook is missing — is invisible to the next team and becomes the thing
that has to be unwound later.

**A Loop agent can also emit a task graph** when it decides work should be parallel and durable —
the two are not mutually exclusive. What makes a Flow agent different is that its graph is *drawn*
rather than *inferred*, so it is reviewable, diffable and rerunnable.

When a Loop agent needs another agent's help, pick the mechanism that matches who owns the rest of the turn:

| Mechanism | When to use it | What happens to the caller's run |
|---|---|---|
| **Sub-Agent** (`nextStep.type = "Sub-Agent"`) | You need a child or related sub-agent to compute a result and hand it back inside your run. | Stays alive; the sub-agent's output merges into your payload/messages and your loop continues. |
| **Consult** (`ChatHandlingOption = "Consult"` on a Sub-Agent) | A sub-agent pauses mid-run to ask a clarifying question and you want the parent agent to answer (or escalate) without losing the sub-agent's run. See [Sub-Agent `ChatHandlingOption` Resolution & Values](../packages/AI/Agents/docs/sub-agents-guide.md#sub-agent-chathandlingoption-resolution--values). | Both runs stay coordinated; the parent answers via `resumeRunId` up to `MaxSubAgentConsultRounds`. |
| **Tasks** (`nextStep.type = "Tasks"`) | The work is a multi-step or long-running DAG that should outlive the request and execute durably on the task-graph dispatcher. | Submission ends the current run immediately; the dispatcher claims and runs the `Task` rows asynchronously. |
| **Handoff** (`nextStep.type = "Handoff"`) | Another top-level peer agent should take over the conversation and speak directly to the user as itself (and stay sticky for follow-up turns). | The source agent's run completes cleanly (`FinalStep = "Success"`), and the host starts a fresh top-level run of the target agent on the same conversation. |

---

## What happens when a workflow runs

The single most important property: **submission and execution are separate.** An agent run that
submits a graph *ends immediately*. The graph outlives it.

```mermaid
sequenceDiagram
    participant U as User / trigger
    participant A as Flow agent run
    participant S as TaskGraphService
    participant DB as Task rows
    participant D as Dispatcher

    U->>A: run the workflow
    A->>A: compile steps + paths → TaskGraphSpec
    A->>S: Submit(spec)
    S->>S: validate · resolve names · check runnable kinds
    S->>DB: write parent + children + edges
    S-->>A: ParentTaskID
    A-->>U: "Started — 4 steps running"
    Note over A: the agent run ENDS here

    loop every poll
        D->>DB: claim an eligible task
        D->>D: run it (action / agent / loop / person)
        D->>DB: record status + output payload
        D->>DB: evaluate edges → release or skip dependents
    end
    D->>DB: parent rolls up · graph settles
    D->>A: credit cost back · deliver continuation
```

This is why a page reload, a server restart, or the submitting run ending no longer lose the work —
and it is also why **cost cannot be totalled during the run** (see [Cost and
tokens](#cost-and-tokens-the-seam)).

### When a Flow agent runs in-process instead

Dispatch is the default for a **top-level** Flow agent run. It is wrong for a caller that needs
the workflow's result as part of its own work, because a dispatched run returns before any step has
run. Those runs walk the flow in-process and return the final payload, as Flow agents did in 5.x:

| The run | Where it executes | Why |
|---|---|---|
| Top-level, no option set | Dispatcher | Survives reloads and restarts; nobody is waiting on the payload |
| Has a `parentRun` (a sub-agent step, including a Sub-Agent task inside a dispatched graph) | In-process | The calling run consumes the result |
| `agentTypeParams.executionMode: 'inRun'` | In-process | The caller, such as an API handler, must answer with the payload |
| Has a `parentRun` **and** `executionMode: 'dispatch'` | Refused | The parent would continue before any work had happened |

```typescript
const params: ExecuteAgentParams<MyContext, MyPayload, FlowAgentExecuteParams> = {
    agent: flowAgent,
    conversationMessages,
    contextUser,
    agentTypeParams: { executionMode: 'inRun' },
};
const result = await new AgentRunner().RunAgent(params);   // result.payload is the flow's final payload
```

The choice is recorded on the run as a completed `Decision` step named **"Workflow runs in this
run"** or **"Workflow runs on the task-graph dispatcher"**, with the reason in its output data.

What in-process execution gives up is exactly what dispatch adds: the steps live only as long as
the run, they appear as ordinary `AIAgentRunStep` rows rather than `Task` rows, and a `Human` step
is not supported. `startAtStep` works in-process and is refused under dispatch.

Both modes choose outgoing paths with the same function (`SelectOutgoingEdges`), so a flow takes the
same branches either way. Workflows with multiple `StartingStep: true` entry points compile all
active starting steps as parallel wave-1 root tasks (`dependsOn: []`) on the dispatcher, while the
in-process walker executes all starting branches sequentially before entering any downstream join
step. One consequence differs from 5.x in both modes: a path whose destination
step is not `Active` is not followed, so a flow whose only satisfied path leads to a disabled step
now finishes with **Success** where 5.x reported *"No active steps found"*.

---

## The node kinds

A node carries a `kind` and a typed `configuration` bag for that kind. The kind is the discriminator
everything routes on.

| Kind | What runs it | Where its target lives | Runnable today |
|---|---|---|---|
| `Agent` | `TaskAgentRunner` → a **new** `AIAgentRun` | `Task.AgentID` | ✅ |
| `Action` | `TaskActionRunner` → `ActionExecutionLog` | `Task.ActionID` | ✅ |
| `Human` | nobody — waits for a person | `Task.UserID` | ✅ |
| `Prompt` | `TaskPromptRunner` → `AIPromptRun` | `Task.PromptID` | ✅ |
| `ForEach` | `TaskLoopExecutor`, single body or multi-step `steps[]` per iteration | `Task.ActionID` / `AgentID` / `PromptID` (`Configuration.stepActionIds` for `steps[]`) | ✅ |
| `While` | `TaskLoopExecutor`, single body or multi-step `steps[]` per iteration | same | ✅ |
| `Decision` | `AIDecisionTaskRunner` → typed answers under `decisions.<step>.<question>` | `Task.PromptID` (optional; defaults to `Default Decision`) | ✅ |
| `External` | waits for a signal — `TaskGraph.CompleteWaitingStep`, by task ID or correlation key | — (`Task.CorrelationKey`) | ✅ |
| `Wait` | waits for a moment in time — `until` or `durationSeconds` | — (`Task.DueAt`) | ✅ |

`External`, `Wait`, and a `Human` step handed to a plugged-in provider are **waiting steps**: nothing
claims them, and they finish when something outside the runner says so. They have their own section,
[Waiting steps](#waiting-steps-external-wait-and-human-providers).

Unrunnable kinds are **refused at submission by name**, not persisted. A task nobody can run would
sit in `Pending` forever and read as a workflow politely in progress — the worst available failure.

> **A loop's key points at what it repeats, not at the loop.** A `ForEach` row carries the
> `ActionID` of its body. That is why execution routes on `StepType` and not on "which key is set" —
> the older test would have run a loop exactly once.

---

## Edges: how the next step is chosen

An edge is a **prerequisite** (`dependsOn`), optionally carrying a condition. A flow's paths point
forward (`Origin → Destination`); a graph's edges point backward ("I wait for X"). Same edge,
opposite authoring convention.

### Exclusive groups — the rule that makes a flow a flow

A flow's default traversal is an **exclusive choice**, not a chain: the walker takes the
highest-priority *satisfied* path and discards the rest. Compiling a fan-out as plain parallel edges
would run branches the author's flow has never executed.

So sibling edges leaving one origin share an `ExclusiveGroup`, and exactly one wins.

```mermaid
stateDiagram-v2
    [*] --> Step1
    Step1 --> Evaluate: completes, writes payload
    state Evaluate <<choice>>
    Evaluate --> Branch2a: stockPrice > 500 · <b>true</b>
    Evaluate --> Branch2b: stockPrice ≤ 500 · <b>true</b>
    Branch2a --> Step3: winner runs
    Branch2b --> Step3
    note right of Evaluate
        Highest Priority wins.
        Ties break on ascending Sequence.
        Losers become Skipped.
        Any UNEVALUABLE condition holds
        the WHOLE group.
    end note
```

Three rules, each earned:

1. **Highest `Priority` wins; ties break on ascending `Sequence`.** Compiled edges get fresh UUIDs
   and `Priority` defaults to `0`, so ties are the common case. Without a stored ordinal the same
   workflow could take a different branch on a different machine.
2. **Losers become `Skipped`, never `Blocked`.** A branch not taken is a normal outcome.
3. **One unevaluable condition holds the entire group.** A typo stalls the workflow *visibly* rather
   than firing every branch of a fork.

### Statuses

| Status | Meaning | Terminal? | Satisfies dependents? |
|---|---|---|---|
| `Pending` | waiting on prerequisites | no | no |
| `In Progress` | claimed and running | no | no |
| `Complete` | succeeded | yes | yes |
| `Failed` | ran and did not work | yes | only under `failureSemantics: 'edges'` |
| `Skipped` | **branch not taken** — a normal outcome | yes | **yes** |
| `Blocked` | can never run; a prerequisite is unsatisfiable | yes | no |
| `Cancelled` | stopped deliberately | yes | no |

`Skipped` satisfies dependents on purpose: a join downstream of a fork must still run once the fork
resolves. It is also invisible to failure precedence when the parent rolls up.

> **In any UI: `Skipped` is grey, never red.** Skipped means the workflow chose another route;
> Blocked means something broke. Rendering them alike sends people hunting for bugs that do not
> exist.

---

## Payload: how data moves between steps

**This is where most real workflow bugs live**, because the failure is silent: an undefined value is
*falsy*, not erroneous, so a workflow that lost its data still completes and reports success — it
just takes the wrong branch.

Every step can declare two mappings:

- **`inputMapping`** — builds the step's parameters. A string is a **literal** unless it carries a
  recognized prefix.
- **`outputMapping`** — writes the step's results back into the payload. This is what makes a branch
  condition possible at all.

```mermaid
graph LR
    P0["payload<br/>{ }"] --> S1
    S1["<b>Step 1</b><br/>Get Stock Price<br/>in: {ticker: NVDA}<br/>out: {CurrentPrice → stockPrice}"] --> P1
    P1["payload<br/>{ stockPrice: 223.96 }"] --> C{"edge condition<br/>payload.stockPrice ≤ 500"}
    C -->|true| S2["<b>Step 2b</b><br/>Web Search"]
    C -->|false| S2a["Step 2a — Skipped"]
    S2 --> P2["payload<br/>{ stockPrice, webSearchResults }"]

    style S1 fill:#2d6a9f,stroke:#1a4971,color:#fff
    style S2 fill:#2d8659,stroke:#1a5c3a,color:#fff
    style S2a fill:#6b7785,stroke:#4a535d,color:#fff
    style C fill:#b8762f,stroke:#8a5722,color:#fff
```

### The mapping dialect

The dispatcher and BaseAgent's loop helpers call **one shared implementation**
(`@memberjunction/ai-core-plus` → `payload-mapping.ts`). Two implementations would diverge exactly
where the compile is supposed to be lossless.

The in-run walker's Action step mappings are still the 5.x code in `FlowAgentType`
(`PreProcessActionStep`, `applyActionOutputMapping`). They accept the same forms below, but they are
a separate implementation, so a mapping bug fixed in one is not automatically fixed in the other.

**Input values** — a literal unless prefixed (prefix matching is case-insensitive):

| Form | Resolves to |
|---|---|
| `"NVDA"` | the literal string |
| `"payload.stockPrice"` | a value from the payload |
| `"static:[1,2,3]"` | the literal after the prefix |
| `"data.region"` | template data |
| `"context.apiKey"` | runtime context |
| `conversation[0].content` | a conversation message (where a conversation exists) |

**Output keys** — read from the step's result:

| Form | Meaning |
|---|---|
| `"CurrentPrice"` | one field, matched **case-insensitively** |
| `"Nested.Inner"` | dotted path, case-insensitive at each level |
| `"*"` | the whole result |

**Output targets** — where it lands in the payload:

| Form | Meaning |
|---|---|
| `"stockPrice"` | assign |
| `"a.b.c"` | nested assign |
| `"results[]"` | **append**, auto-creating the list |
| `"$message"` / `"$reasoning"` / `"$confidence"` | routed away from the payload to the run's own fields |

### What the payload starts as

A flow starts with the payload its run was given: `RunAgent`'s `payload`, the starting payload in the
Workflows page's Run dialog, a scheduled job's `StartingPayload`, `mj ai agents run --payload`, or what
a parent agent maps in. A dispatched run
hands it to the starting steps as their input (`SeedStartingSteps`), and an in-run one carries it, so
`payload.customer` reads the same either way. It must be an object of named values; a dispatched run
refuses an array or a bare value rather than run without it.

The run's `data` is separate. A record trigger's mapped fields arrive there: a mapping or a condition
reads them as `data.<field>`, and a prompt template by name, as `{{ field }}`.

A prompt template reads the payload as `{{ payload.customer }}`, or as `{{ payload | safe }}` for the
whole of it as JSON. `_CURRENT_PAYLOAD` is the older name for the same value.

### Payload accumulates

Each step hands on `{...everything it received, ...its own updates}`. A condition three steps
downstream can still read a value written at the start. Handing each task only its immediate
predecessor's output would silently narrow that — and the workflow would quietly take a different
route than the flow it was compiled from.

---

## Loops

A loop is the one step whose size is unknowable until the steps before it have run — so it stays
**one Task row** and iterates inside its own execution. Expanding it into N rows at submission would
mean guessing N, and guessing wrong in the direction that silently drops work.

```json
{
  "type": "ForEach",
  "collectionPath": "static:[1,2,3,4,5]",
  "itemVariable": "number",
  "indexVariable": "i",
  "maxIterations": 5,
  "continueOnError": true,
  "executionMode": "sequential"
}
```

| Setting | Behaviour |
|---|---|
| `collectionPath` | resolved through the same mapping dialect — `payload.x`, `static:[…]`, a literal |
| `maxIterations` | **`0` means unlimited**; omitted takes the default (1000 ForEach / 100 While) |
| `continueOnError` | the loop succeeds despite failed iterations — counts still ride in the output |
| `executionMode` | `sequential` (default) or `parallel` with `maxConcurrency` |
| `delayBetweenIterationsMs` | for rate-limited work |

The per-iteration bindings are merged **into the payload**, so a body mapping reaches the current
item the same way it reaches anything else: `payload.number`.

> **Parallel loops keep results in *iteration* order**, not completion order — an output mapping
> writing `results[index]` and a downstream step reading it both assume position means iteration
> number.

A `While` loop is always sequential and always bounded; an **unevaluable condition fails the loop**
rather than ending it quietly, because "the condition broke" and "the loop finished" must not look
alike.

### Multi-step action loop bodies (`steps[]`)

Both `ForEach` and `While` accept an ordered `steps?: LoopBodyActionStep[]` sequence instead of a
single `action` / `subAgent` / `prompt` body when each iteration needs to chain multiple Actions in
memory without expanding into N graph nodes or paying per-item LLM turns:

```json
{
  "collectionPath": "payload.items",
  "itemVariable": "item",
  "indexVariable": "idx",
  "executionMode": "sequential",
  "steps": [
    {
      "id": "fetch",
      "name": "Get Stock Price",
      "params": { "ticker": "{{item.symbol}}" }
    },
    {
      "id": "enrich",
      "name": "Calculate Expression",
      "condition": "steps.fetch.CurrentPrice > 100",
      "params": { "Expression": "{{steps.fetch.CurrentPrice}} * {{item.shares}}" },
      "outputMapping": "{\"details.result\": \"positions[]\"}"
    }
  ]
}
```

- **In-memory step output chaining (`steps.<id>.*`)**: Every completed step stores its structured
  output under `steps[step.id ?? "step_" + stepIndex]`. Later steps in the same iteration can read
  earlier outputs in both `params` (`{{steps.fetch.CurrentPrice}}` or `"steps.fetch.CurrentPrice"`)
  and `condition` (`steps.fetch.CurrentPrice > 100`).
- **Per-step `condition` and `outputMapping`**: A step whose `condition` evaluates to `false` is
  skipped cleanly for that iteration. Each executed step's `outputMapping` folds into the loop's
  running payload (`positions[]` appends safely even under `executionMode: "parallel"`).
- **Pre-resolved `ActionID`s & sanitized tool names**: `TaskGraphService.Submit` resolves every
  distinct step's `ActionID` into `Task.Configuration.stepActionIds` (setting `Task.ActionID` to
  `steps[0]`'s action for FK/UI compatibility) and accepts both canonical MJ Action names
  (`"Calculate Expression"`) and sanitized native tool names (`"calculate_expression"`).
- **Lossless Flow graduation**: `ConvertTaskGraphToAgentSpec` and `CompileFlowToTaskGraph` preserve
  `steps[]` across runtime-to-Flow graduation and compilation.

---

## Failure

Two levels, and they answer different questions.

**Per-node `onError` policy** — `fail` (default), `continue`, or `retry` with `retryCount`.
`continue` is what lets a workflow draw a recovery path instead of stopping dead.

### Retries are durable

A step with `policy.retryCount` that fails is **not** retried inside the run that failed. It goes
back to `Pending` with the attempt counted (`Task.AttemptCount`), the error kept, and the earliest
moment it may run again (`Task.NextAttemptAt`, on the database clock). Claiming waits for that
moment, so the retry survives a restart or a deploy and runs on whichever instance is free. Nothing
downstream reacts to a failure that is still going to be retried; viewers get a `ClaimChanged` frame
with `ClaimEvent: 'retry-scheduled'`. Backoff doubles from `RetryBackoffBaseMs` (default 1s), capped
at 30×. When the retries are spent, the failure is final.

Which steps may be retried — the step's policy asks, **and** running it again is safe:

| Step | Retried? | Why |
|---|---|---|
| Action | only when the action's `IsIdempotent` is true | a payment that failed after charging must not charge again; a node may switch retries off (`compensation.isIdempotent: false`) but never on |
| Prompt, Decision | yes | a model call changes nothing it would repeat |
| Agent (and a loop over an agent) | **never** | the agent may have called actions that must not run twice, and an agent has no idempotency flag to say otherwise — model its retry as an explicit failure path |

A person retrying a step (`TaskGraph.RetryTask`) resets its attempt count.

This is what makes an app-side outbox — status, attempt count, next-attempt time, lease,
dead-letter — unnecessary for multi-step work: put the steps in the graph and give them a policy.

**Per-graph `failureSemantics`:**

| Value | Meaning | Used by |
|---|---|---|
| `'block'` | a failed node is terminal for its dependents | agent-emitted graphs |
| `'edges'` | dependents are released along their edges, so a failure path can be *drawn* | **compiled flows** |

---

## Waiting steps: External, Wait, and Human providers

Three step kinds finish without a runner. When the dispatcher **reaches** one (its prerequisites are
satisfied) it marks the step waiting — once, across instances — and records three things on the
row: its deadline (`Task.DueAt`), its correlation key (`Task.CorrelationKey`, External only) and the
payload it was reached with (`Configuration.runtime.payloadAtStart`). Something else then completes
it:

| Step | Completed by | Fails when |
|---|---|---|
| `Wait` | the dispatcher, once `DueAt` has passed (judged on the **database** clock) | its `until` cannot be resolved |
| `External` | `TaskGraph.CompleteWaitingStep` — by task ID, or by correlation key | `expiresInHours` passes with no signal |
| `Human` with `provider` | the provider, calling `TaskGraphWaitingSteps.CompleteWaitingStep` in process — never the remote operation, which refuses these steps | `expiresInHours` passes; the provider is not registered; the provider refuses to raise it |

### What a waiting step hands on

The payload it was reached with, with the signal's payload (or a Wait's `waitedUntil`) merged over
it. A runner's output already carries everything it received; a waiting step has no runner, so the
dispatcher does the accumulating. Emitting only the signal's payload would drop everything upstream
from every step after it — and a condition reading `payload.customer` three steps later would quietly
read `undefined`.

### Wait

```json
{ "kind": "Wait", "configuration": { "durationSeconds": 86400 } }
{ "kind": "Wait", "configuration": { "until": "payload.renewal.chargeOn" } }
```

Exactly one of the two. `until` is an ISO-8601 timestamp or a `payload.<path>` holding a timestamp,
a `Date` or epoch milliseconds; a moment already past continues at once. A path that holds nothing
**fails** the step rather than continuing now — "charge immediately because the date was missing" is
the silent wrong turn a workflow cannot recover from.

This is what replaces cron chains (`spawn at 03:00, charge at 03:15, suspend at 03:30`) and sweeps
that check whether a cooling-off period has passed.

### External, and signalling

```json
{ "kind": "External", "configuration": { "domain": "stripe", "correlationKey": "payload.invoiceID", "expiresInHours": 72 } }
```

Complete it from a browser, MCP client or Action with the remote operation:

```typescript
await new TaskGraphCompleteWaitingStepOperation().Execute(
    { correlationKey: invoiceID, payload: { paid: true, amount } },
    { provider: this.ProviderToUse, user: this.CurrentUser },
);
```

…or from server code (a webhook handler, another app's save hook) directly:

```typescript
import { TaskGraphWaitingSteps } from '@memberjunction/task-graph';

const result = await TaskGraphWaitingSteps.CompleteWaitingStep(
    { CorrelationKey: invoiceID, Payload: { paid: true, amount } },
    provider, contextUser,
);
// result.Completed / result.Buffered / result.Refused — each with the task IDs, and Refused with reasons
```

- **A key is not unique.** One signal completes every reached External step waiting on it, so a
  single event — a sprint closing — releases every workflow waiting on it.
- **Early signals are held, not lost.** A signal for a step not reached yet is stored on the step and
  applied the moment it is reached. A *literal* key is stamped at submit so this works by key too; a
  `payload.<path>` key is only known once the step is reached, so an early signal for one must name
  the task ID.
- **`Status: 'Failed'`** completes the step as failed, so a failure edge (`failureSemantics: 'edges'`)
  can route around it.
- **Who may signal.** The remote operation requires the workflow run's owner or an Owner-type user,
  per matched step; steps the caller may not complete are reported in `refused`, never skipped
  silently. In-process callers are trusted code and pass no authorizer.
- A `Wait` step and an inbox-`Human` step are refused: each already has one way to finish.

### Human-step providers

A Human step uses MJ's built-in inbox (an `MJ: AI Agent Requests` row) unless a provider takes it.
Any package can supply one (an approval system, a ticketing integration) without core knowing it
exists. The contract lives in `@memberjunction/ai-core-plus`, so agents can use the same providers
(see [The install's default provider](#the-installs-default-provider)):

```typescript
import { RegisterClassEx } from '@memberjunction/global';
import {
    BaseHumanTaskProvider, HUMAN_TASK_PROVIDER_CAN_BE_DEFAULT,
    type HumanTaskRaiseContext, type HumanTaskRaiseResult,
} from '@memberjunction/ai-core-plus';

@RegisterClassEx(BaseHumanTaskProvider, {
    key: 'BizAppsTasks',
    metadata: { [HUMAN_TASK_PROVIDER_CAN_BE_DEFAULT]: true },   // optional: may be the install's default
})
export class BizAppsTasksHumanTaskProvider extends BaseHumanTaskProvider {
    public async RaiseTask(ctx: HumanTaskRaiseContext): Promise<HumanTaskRaiseResult> {
        // Create the app's own task and remember ctx.Subject. When the task is decided:
        //  - Subject.Kind 'WorkflowStep': TaskGraphWaitingSteps.CompleteWaitingStep({ TaskID: ctx.Subject.TaskID, ... })
        //  - Subject.Kind 'AgentRequest': AnswerAgentRequestFromProvider({ AgentRequestID: ctx.Subject.AgentRequestID, ... })
        return { Outcome: 'raised', ExternalReference: appTask.ID };
    }
}
```

```json
{ "kind": "Human", "configuration": { "instructions": "Approve the refund", "provider": "BizAppsTasks",
  "providerConfiguration": { "taskTypeCode": "REFUND_APPROVAL", "assigneeRole": "Finance" }, "expiresInHours": 48 } }
```

- `RaiseTask` is called **exactly once** per reached step. A `transient-failure` is retried a few
  times inline; after that, or on `permanent-failure`, the step fails with the provider's message and
  `TaskGraph.RetryTask` raises it again.
- The provider receives the step's instructions, its `providerConfiguration` untouched, the assigned
  and owning users, the deadline, and the payload the step was reached with.
- `WithdrawTask` is called when the step expires (reason `'expired'`). The default does nothing.
- Only the provider completes the step, by calling `TaskGraphWaitingSteps.CompleteWaitingStep` in
  process when the person decides. The `TaskGraph.CompleteWaitingStep` remote operation refuses
  provider-raised Human steps: through it the run's owner, often the person asking for the approval,
  could approve their own request.
- An unregistered provider is **refused at submit**, by name; the dispatcher re-checks when it
  reaches the step, so a host that differs fails the step with the name rather than waiting forever.
- `'AgentRequest'` is the built-in inbox, always. Omitted means the install's default provider, which
  is the inbox unless the install chose one.

#### The install's default provider

Installing a provider never reroutes anyone's approvals. A provider takes asks that do not name it
only when **both** of these hold:

1. **The provider declares it can.** Its registration carries `CanBeDefault: true` (the
   `HUMAN_TASK_PROVIDER_CAN_BE_DEFAULT` metadata key above). The app that writes the provider knows
   whether it can take any ask, not only the ones built for it.
2. **The install chooses it.** `humanTasks.defaultProvider` in `mj.config.cjs` (env
   `MJ_HUMAN_TASKS_DEFAULT_PROVIDER`), applied at MJAPI startup through
   `HumanTaskProviderDefaults.Instance.Configure()`.

A configured provider that is not registered, or does not declare `CanBeDefault`, is ignored with an
error at startup, and asks stay in the inbox. It is checked each time it is read, so a provider whose
package loads later takes effect then.

With a default in effect:

- **Workflow Human steps that name no provider** go to it. The choice is made at submit and written
  into the step's configuration, so the step records where it went and changing the setting later
  does not reroute running workflows. A step naming `'AgentRequest'` stays in the inbox.
- **Agents' questions (Chat steps)** are raised through it as well as kept in the inbox. The
  `MJ: AI Agent Requests` row stays the source of truth, because answering it is what resumes the
  agent. The row records the provider and its reference (`HumanTaskProvider`,
  `HumanTaskExternalReference`). The provider answers with `AnswerAgentRequestFromProvider`
  (`@memberjunction/ai-agents`): only the provider the request was raised through, only while it is
  open, saved as the request's owner so the resumed run has that user's permissions. An answer given
  in the inbox or the conversation instead calls `WithdrawTask` with `'completed-elsewhere'`. If
  raising fails, the provider is cleared from the row and the inbox alone holds the request.
- **Plan approvals** (an agent's Plan step) stay in the inbox: the reviewer edits the plan, and that
  reply has no place in the provider contract yet.

Drawn workflows (`AIAgentStep`) accept `External` and `Wait` step types, and a Human step's
`provider` / `providerConfiguration` ride in its `Configuration`, exactly as they do on a graph node.

---

## Configuring a workflow, end to end

The shipped **Demo Flow Agent** is the reference. Four steps: fetch a price, branch on it, then loop.

**1. Create the agent** as a Flow type, then add steps. Each step is an `AIAgentStep`:

| Field | Step 1 |
|---|---|
| `Name` | `Step 1: Get NVIDIA Stock Price` |
| `StepType` | `Action` |
| `StartingStep` | `1` |
| `ActionID` | → `Get Stock Price` |
| `ActionInputMapping` | `{"ticker": "NVDA"}` |
| `ActionOutputMapping` | `{"CurrentPrice": "stockPrice"}` |
| `TimeoutSeconds` | `600` |
| `OnErrorBehavior` | `fail` |

**2. Draw the paths.** Each `AIAgentStepPath` carries `OriginStepID`, `DestinationStepID`, an
optional `Condition`, and a `Priority`:

| Origin | Destination | Condition | Priority |
|---|---|---|---|
| Step 1 | Step 2(a) Get Weather | `payload.stockPrice > 500` | 0 |
| Step 1 | Step 2(b) Web Search | `payload.stockPrice <= 500` | 0 |
| Step 2(a) | Step 3 | *(none)* | 100 |
| Step 2(b) | Step 3 | *(none)* | 100 |

Because both paths leave Step 1, the compiler puts them in one exclusive group — exactly one runs.

**3. A loop step** sets `StepType = ForEach`, `LoopBodyType = Action`, its `ActionID` to the body,
and its loop settings in `Configuration` (the JSON above).

**4. Run it.** The compile is automatic — `DetermineInitialStep` compiles and submits, and the run
returns a handle immediately.

### Prefer metadata over hand-editing

Author workflows as declarative metadata under `metadata/` and push with `mj sync push`, so they are
reviewable and travel between environments. See [`metadata/CLAUDE.md`](../metadata/CLAUDE.md).

---

## Triggers: when a workflow runs

Everything above defines *what* a workflow does. *When* it runs is declared beside it, in a
`WorkflowSpec` (`packages/AI/CorePlus/src/task-graph/workflow-spec.ts`):

| Field | Meaning |
|---|---|
| `name`, `description` | The workflow as people see it |
| `status` | `Draft` (the default), `Active` or `Paused` |
| `graph` | A `TaskGraphSpec`, verbatim: the same shape the canvas, a Loop agent and a past run produce |
| `triggers` | When it runs. Empty means on demand |
| `notifications` | Who hears about a run: `Always`, `OnFailure` or `OnChange`, to a list of user IDs |

**There is no `Workflow` table.** Saving a spec *reconciles* rows that already exist: the Flow agent
behind the graph, a Scheduled Job for a schedule, an Entity Action binding for a record change. Each
owned row is matched by a marker in its own configuration, so ownership survives a rename, and
re-saving updates rows in place rather than deleting and recreating them, so a live trigger is never
detached for a moment.

### The three trigger kinds

> **Workflow Studio publishes Schedule and On-Demand triggers only.** Record-change
> (`EntityEvent`) triggers remain **preview-only** pending owner-scoped event dispatch.
> Events cannot yet run as the workflow owner. Even a valid event filter produces
> `EntityEventPreviewOnly` and `CanPublish: false` during review, and `Workflow.Publish`
> rechecks the restriction. Remove the event for on-demand use or replace it with a schedule.

The following table describes the lower-level `WorkflowSpec` contract and reconciliation.

| `type` | Fires | What saving creates or updates |
|---|---|---|
| `OnDemand` | When someone invokes the active, published workflow, for example with **Run live** | No automatic trigger rows |
| `Schedule` | On `cron`, in `timezone` (an IANA zone; absent means the job's own default) | One `MJ: Scheduled Jobs` row of the existing `Agent` job type, pointing at the workflow's agent |
| `EntityEvent` | After a record of `entityName` is created, updated or deleted, when `filter` allows | An `MJ: Entity Actions` binding on that entity dispatching to the existing `Execute Agent` action: an `MJ: Entity Action Invocations` row for the event, `MJ: Entity Action Params` carrying the agent and the changed record, and, when `filter` is set, an `MJ: Action Filters` row bound through `MJ: Entity Action Filters` |

### Record-change (`EntityEvent`) triggers

```jsonc
"triggers": [{
  "type": "EntityEvent",
  "entityName": "ICF Grant Proposals",
  "invocationType": "Update",
  "filter": "DidFieldChangeToValue('Status', 'Approved')"
}]
```

- **`invocationType`** is `AfterCreate`, `AfterUpdate` or `AfterDelete`, or the shorthand `Create`,
  `Update`, `Delete`, which resolves to the *After* form. `Validate` and the `Before*` types are
  refused: they run inside the save, holding its transaction open with the power to abort it, and a
  workflow bound there would put an agent run in the middle of a user's save.
- **`scopeEntityName` / `scopeRecordID`** narrow the trigger to a single record. Supply them together.
- **`filter`** is optional. Omitted or blank means no predicate. Every nonblank filter must parse
  in full under the [restricted trigger grammar](../packages/AI/CorePlus/src/task-graph/workflow-trigger-filter.ts).

```text
expression  = predicate (("&&" | "||") predicate)*
predicate   = "!" predicate | "(" expression ")" | "true" | "false"
            | DidFieldChange("Field") | DidFieldChangeToValue("Field", literal)
            | operand comparison operand
operand     = OldValues.<Field> | NewValues.<Field> | literal
comparison  = == | === | != | !== | < | <= | > | >=
literal     = quoted string | finite number | true | false | null
```

A field reference has exactly one level. Change helpers take a quoted field name. Strings accept
single or double quotes and escapes for quotes and backslashes. Use parentheses to group mixed
conditions. For example, `DidFieldChange('Score') && OldValues.Score < 80 && NewValues.Score >= 80`
detects a proposal crossing the threshold. `DidFieldChangeToValue('Status', 'Approved')` matches
the approval transition once. `NewValues.Status === 'Approved'` also matches subsequent edits.
A create reports no changed fields, so test `NewValues` on creation.

**Validation fails closed.** `Workflow.Save` and `WorkflowSpecSync` enforce `ValidateSafeTriggerFilter`
through `ValidateWorkflowSpec`. The reconciler checks the exact filter again before writing.
It regenerates `ActionFilter.Code` from the parsed syntax tree (AST) via
`BuildChangeFilterCode(filter.Expression)` and keeps the original text in `UserDescription`.
Arbitrary JavaScript, `ActionFilterContext`, globals, other calls, nested or computed property
access, reserved fields such as `constructor` and unparsed suffixes are rejected. A legacy
predicate outside this grammar fails safely on re-save. Rewrite or remove it before saving.
A runtime filter error also prevents dispatch.

### Saving: `Workflow.Draft`, `Workflow.Validate`, `Workflow.Save`

These operations accept or produce specifications. Studio uses the separate
[artifact lifecycle](#workflow-artifact-studio-architecture) for collaborative editing and publication.

| Operation | Purpose |
|---|---|
| `Workflow.Draft` | Turns a plain-English description into a `TaskGraphSpec` constrained to existing agents. It persists nothing. |
| `Workflow.Validate` | Runs exactly the validation `Workflow.Save` runs and returns every problem, each with a code, so an agent can iterate before committing |
| `Workflow.Save` | Validates, persists the Flow agent, then reconciles the triggers (`packages/TaskGraph/src/WorkflowSpecSync.ts`). Returns the `agentID`, the Scheduled Jobs it touched, and `unreconciled`: any trigger it could not wire is reported, never silently dropped |

`Workflow.Save` needs the agent-authoring package loaded on the host; without it the save is refused
with that reason rather than half-persisting a workflow.

Removing a trigger **disables** what it owned rather than deleting it: a Scheduled Job keeps its
counts and run history, and a removed filter's row keeps the expression someone wrote.

### Status

A trigger follows the workflow's status. A schedule's job, and a record-change trigger's
`MJ: Entity Actions` binding, are `Active` only while the spec is `Active`; a `Draft` or `Paused`
workflow keeps them, `Disabled`, without running on them.

The workflow's Flow agent follows the status too: a `Draft` or `Paused` spec is saved as an
`MJ: AI Agents` row with `Status = 'Disabled'`
(`packages/AI/AgentManager/core/src/workflow-agent-writer.ts`), and the agent form's **Run** button is
disabled unless the agent is `Active`. A draft cannot be run on demand until it is saved `Active`.

Removing a trigger from the spec **disables** what it owned: the Scheduled Job, or the binding.
Re-adding it reactivates the same row, with its history.

Record-change triggers on one entity and scope share one binding, and a filter belongs to the
binding. Two such triggers with **different** filters cannot both be honoured, so the second is
reported in `unreconciled` rather than silently overwriting the first. Give them identical filters,
or split them into two workflows.

### Where people work with triggers

| Surface | What it does with triggers |
|---|---|
| **Workflows** → **Studio** → **Triggers** | Add or remove a schedule, leave the workflow on demand, and choose whether to activate it on publication. Event triggers can be drafted and previewed only. |
| **Chat** → **Workflow artifact** | Edits the same draft. The same trigger restrictions and publication review apply. |
| **Workflows** catalog | Shows trigger information for published definitions when available. Open Studio to inspect pending edits. |
| **Scheduling** app | Shows the job a `Schedule` trigger owns and its runs. |
| `Workflow.Save` | Reconciles a `WorkflowSpec` directly, including supported record-change predicates, subject to caller permissions. |

### Which record-change mechanism to use

Choose by the work that needs to run. Each mechanism has its own validation rules.

| You need | Use |
|---|---|
| One action when a record changes | A plain [Entity Action](../packages/Actions/Engine/README.md) with an Action Filter |
| One operation over a set of records, on demand, on a schedule or on change | A [Record Process](RECORD_SET_PROCESSING_GUIDE.md) |
| Several steps, branching, waits or human review | A workflow. Studio supports scheduled and on-demand publication. The underlying `EntityEvent` reconciliation described above applies to programmatic specs. |

**Durability.** A record-change dispatch is an `After*` entity action, which runs fire-and-forget in
the saving process unless its binding's `RunMode` is `Durable`. For a workflow that matters less
than it sounds: `Execute Agent` submits the workflow as a durable task graph, so only the hand-off
runs in that process. For a plain Entity Action whose work has an outside effect (an email, a call to
another system), set `RunMode = 'Durable'`. The work then survives a restart and is tied to the
transaction that caused it, so a save that rolled back never fires it. See "Durable dispatch" in
[`packages/Actions/Engine/README.md`](../packages/Actions/Engine/README.md).

For people who configure workflows rather than write code, the companion
[Workflows for Business Users](WORKFLOWS_FOR_BUSINESS_USERS.md) guide explains the same ideas without
the internals.

---

## Graph size

A graph a **model** authored — a Loop agent's `nextStep.tasks`, a `Workflow.Draft` — is capped at
`MAX_TASKS_PER_AGENT_GRAPH` (50), matching what a model can hold in its scratchpad. Graphs a person
drew or code built are bounded only by `MAX_TASKS_PER_GRAPH` (10,000), a blast-radius ceiling for
the `TaskGraph.Submit` remote operation. Work that fans out wider is one step repeated over a
collection: a `ForEach`, or a Record Process.

## Submitting a graph from code

Everything goes through one seam, so a graph cannot be validated differently depending on who
produced it:

```typescript
import { GetTaskGraphSubmitter, TaskNode, type TaskGraphSpec } from '@memberjunction/ai-core-plus';

const spec: TaskGraphSpec = {
    workflowName: 'Enrich and notify',
    reasoning: 'Requested by the nightly job',
    failureSemantics: 'edges',
    tasks: [
        TaskNode.Action(
            { tempId: 'fetch', name: 'Fetch accounts', description: '', dependsOn: [] },
            { actionName: 'Run View', outputMapping: '{"Results":"accounts"}' },
        ),
        TaskNode.Agent(
            { tempId: 'summarize', name: 'Summarize', description: '', dependsOn: ['fetch'] },
            { agentName: 'Account Summarizer' },
        ),
    ],
};

const submitter = GetTaskGraphSubmitter();
if (!submitter) {
    // A host with no dispatcher is a legitimate configuration — a CLI, a test, a browser bundle.
    // Report it; never let the graph vanish quietly.
    throw new Error('No dispatcher on this host, so the workflow cannot be made durable.');
}

const outcome = await submitter.Submit({
    Spec: spec,
    EnvironmentID: environmentID,
    ContextUser: contextUser,
    Provider: provider,
});
```

`Submit` returns as soon as the graph is **durable**, not when it has run. `ParentTaskID` is the
handle for status, cancel and retry.

---

## Observability: where everything is recorded

A dispatched workflow does not write one run step per workflow step. The detail moved, and gained
things a run step never had.

```mermaid
graph TD
    AR["<b>AIAgentRun</b><br/>Validation + TaskGraph steps<br/>own cost + rollup"]
    AR -->|"TaskGraph step<br/>carries the spec"| PT["<b>Task</b> (parent)<br/>status · percent · continuation"]
    PT --> T1["<b>Task</b> — Action<br/>status · timings · output payload<br/>ClaimedBy"]
    PT --> T2["<b>Task</b> — Agent<br/>+ AgentRunID"]
    PT --> T3["<b>Task</b> — ForEach<br/>iterations · succeeded · failed"]
    T1 --> AEL["ActionExecutionLog<br/><i>one row per invocation</i>"]
    T3 --> AEL
    T2 --> AR2["<b>AIAgentRun</b><br/><i>a full nested run</i>"]

    style AR fill:#2d6a9f,stroke:#1a4971,color:#fff
    style PT fill:#7c5295,stroke:#563a6b,color:#fff
    style AR2 fill:#2d6a9f,stroke:#1a4971,color:#fff
    style AEL fill:#2d8659,stroke:#1a5c3a,color:#fff
```

| Question | Where to look |
|---|---|
| What did the workflow do? | `Task` rows — `StepType`, `Status`, `StartedAt`, `OutputPayload`, `ErrorMessage` |
| What did an action do? | `ActionExecutionLog` — **including one row per loop iteration** |
| What did a sub-agent do? | `Task.AgentRunID` → a full `AIAgentRun` with its own steps |
| Which instance ran it? | `Task.ClaimedBy` |
| What did the whole thing cost? | the submitting run's `TotalCostRollup` |

> A five-iteration loop over a web-search action produces **five** `ActionExecutionLog` rows, plus one
> for any non-loop use. That is the cheapest available proof that a loop actually iterated.

### Cost and tokens: the seam

`BaseAgent` totals a run by walking its steps in memory **at finalization** — but a submitting run
*ends at submission*. At the moment it computes its totals, the graph has not spent anything yet.
That is a **lifetime** problem, not a data-location one.

So a graph credits itself back when it settles, into columns that already existed for exactly this
distinction:

| Column | Meaning |
|---|---|
| `TotalCost`, `TotalTokensUsed`, … | what **this run itself** spent. Final at finalization; never rewritten. |
| `TotalCostRollup`, `TotalTokensUsedRollup`, … | this run **plus everything it caused**. Provisional until the graph settles. |

A Flow agent's own cost is genuinely near zero — it compiled a graph and handed it off. **Show the
rollup wherever one number is shown.** A nested run's own rollup is preferred over its `TotalCost`,
so an agent that dispatched a graph of its own does not lose a subtree.

> **Known gap:** `MaxCostPerRun` cannot police a dispatched graph, because the ceiling is checked
> during a run that ends before the spending starts. Budget enforcement belongs on the graph.

---

## Layout

A `TaskGraphSpec` has no geometry field and a `Task` row has **no position columns**. Anything
rendering a graph that was not drawn by hand has nothing to position with.

The rule:

- **Authored geometry persists** — a flow step's `PositionX/Y/Width/Height` rides in
  `Task.Configuration.layout`, so a hand-arranged workflow runs and appears in history in the shape
  its author drew.
- **Everything else is computed** — `LayoutTaskGraph` / `LayoutGraphNodes` in
  `@memberjunction/ai-core-plus`. A derived layout is *never* stored: it would freeze one rendering
  of a graph that can still change.

```typescript
import { LayoutGraphNodes, GraphLayoutBounds } from '@memberjunction/ai-core-plus';

// The run-view form: bare ids and edges, because a running graph is Task rows with no spec anywhere.
const positions = LayoutGraphNodes(
    tasks.map((t) => t.ID),
    dependencies.map((d) => ({ From: d.DependsOnTaskID, To: d.TaskID })),
    { Direction: 'LR', NodeWidth: 200, LayerGap: 90 },
);
const box = GraphLayoutBounds(positions); // for fit-to-view
```

Layered by **longest** path (so a dependent always clears every prerequisite), barycenter-ordered to
keep edges short, and deterministic — a run view re-projects on every status change, and a layout
that shifted each poll would be unusable.

---

## Debugging a run

Use **Preview / Test Run** to check a draft in memory. **Step through / Live Trace** on a published
run controls real work. The draft toolbar’s **Step through** advances the preview only.

**Agent form → Run → Debug** starts the graph paused (`$.debug.paused` on the parent row at Submit) so the first step cannot be claimed before you arrive. **Workflows → Runs** is the same chrome on a graph that is already going or already finished — you cannot re-run a Flow agent from there.

Both surfaces embed `<mj-task-graph-debugger>` (a drop-in in `@memberjunction/ng-task-graph-editor`). The wrap owns frames and every `TaskGraph.*` Remote Operation; hosts pass a parent task id.

Continue from a breakpoint stamps `skipBreakpointTaskID` so the stopped step is claimed instead of immediately re-hitting the same Pending breakpoint. `ForEach` is one task row — one Continue runs the whole loop. Submit kicks every running dispatcher so the first claim is immediate, not one poll interval later.

See the **[Workflow Debugger Guide](WORKFLOW_DEBUGGER_GUIDE.md)** for the walkthrough, the visual vocabulary (queued / running / waiting-on-you; a forced path must never look like a real verdict; conditionals stay dashed until the dest actually starts), and the verb gates.

---

## Troubleshooting

### The workflow never fires on its trigger

| Check | Why |
|---|---|
| Does the workflow have a trigger at all? | Check **Triggers** on the published definition. A draft schedule has no effect until publication. Studio blocks event triggers. |
| Was `unreconciled` empty when it was saved? | A trigger that could not be wired is reported there, not dropped |
| Is a schedule's workflow `Active`? | A `Draft` or `Paused` workflow's Scheduled Job is `Disabled` |
| Is the filter about a change? | `DidFieldChange` is false on every field of a create; a `Create` trigger must test `NewValues` |
| Is there an `ActionExecutionLog` row whose message says a filter prevented it? | The filter ran and said no, or threw: filters fail closed |
| Did the change go through `BaseEntity.Save()`? | Direct SQL fires no entity action |

### The workflow fires too often

`NewValues.Status === 'Approved'` stays true on later edits. To run once when the record becomes
approved, use `DidFieldChangeToValue('Status', 'Approved')`.

### The workflow finished but did nothing

Look for **every branch `Skipped`**. That means no condition at a fork evaluated true — and the
usual cause is that an upstream `outputMapping` wrote nothing, so the condition read `undefined`,
which is falsy rather than erroneous.

```sql
SELECT Name, StepType, Status, OutputPayload
FROM __mj.Task WHERE ParentID = '<parent>' ORDER BY __mj_CreatedAt;
```

An `OutputPayload` of `{}` on the step *before* the fork is the tell.

### The workflow is stuck

| Symptom | Cause | Fix |
|---|---|---|
| A `Human` task `Pending` | waiting on a person | it is working as drawn |
| Tasks neither running nor skipped | **held** — a condition in an exclusive group could not be evaluated | fix the expression |
| `Blocked` dependents | an upstream step failed under `failureSemantics: 'block'` | fix the step, or draw a recovery path with `onError: continue` |
| Everything `Pending`, nothing claimed | no dispatcher on any host, claims expired, or the worker is only waiting on its poll timer | check that MJAPI started `TaskGraphDispatcher`. Submit calls `KickTaskGraphDispatchers()` so the first pass is immediate; a multi-second sit on "Next — waiting for the engine" after Debug usually means no dispatcher registered a kick |

### The workflow refused to start

Read the message — it names the step. Common cases: a loop with nothing to repeat, a step referencing
an agent or action that no longer exists, a cycle, a Human step naming a provider no package on the
server registers, or a step kind this server is too old to know.

### A waiting step never finishes

| Symptom | Cause | Fix |
|---|---|---|
| An External step `Pending` with `ClaimedBy = '__waiting__'` | it is reached and waiting for its signal | signal it: `CompleteWaitingStep` by task ID, or by the `CorrelationKey` on the row |
| A signal returned `buffered` and nothing happened | the step has not been reached yet — an upstream step is still running or failed | the signal is held; it applies when the step is reached |
| A signal by key matched nothing | the key is a `payload.<path>` and the step is not reached yet, so `CorrelationKey` is still empty | signal by task ID, or use a literal key |
| A Wait step is still `Pending` past its time | the graph is not being polled (no dispatcher), or `DueAt` was resolved later than expected | check the dispatcher is running; read `DueAt` on the row |
| A provider-Human step failed at once | the provider is not registered on the dispatching server, or refused to raise | the step's `ErrorMessage` names which; fix and `TaskGraph.RetryTask` |
| A Human step failed: "The request for a person to complete this step could not be created" | its `MJ: AI Agent Requests` row could not be saved. A failed save is tried again with a growing delay, up to `limits.resourceGuards.maxHumanRequestRaiseAttempts` (default 10, about twelve minutes); a database security policy or a broken reference fails the step at once. So does a save whose new row cannot be read back, because the request may be stored and another attempt would ask the person twice | the step's `ErrorMessage` has the reason; fix it and `TaskGraph.RetryTask`, which uses a stored request if there is one. The workflow's own row can still say `Failed` after the retry, while the step waits for its person |
| The log says a Human step "is waiting for a person, but this server sees no request for it" | a security policy hides the request from the dispatcher's login, the request was deleted, or the workflow has no agent to ask on behalf of. The step is left waiting and nobody is asked twice | give the login access to the rows again; if there is no request, complete the step or cancel the workflow |
| The log says `OrphanedInProgressReported` | the step is `In Progress` but no dispatcher holds a claim on it, for example because its `Status` was written directly. It is reported once per server process and never changed automatically | `TaskGraph.ForceCompleteTask` with its output, or `TaskGraph.Cancel` the workflow |

### Nothing is ever claimed — every task sits Pending

The dispatcher is running, the graph is `Pending`, and the log says nothing interesting. Look for
`[TaskGraphDispatcher] Cannot claim tasks` or `[TaskGraph] guarded write … FAILED`.

The claim protocol runs through `spTaskGraph*` stored procedures, which are granted to
`cdp_Developer` and `cdp_Integration`. A database principal in neither role cannot execute any of
them, so no task is ever claimed. Grant one of those roles to the principal the server connects as
and restart; the dispatcher also checks this at startup and names the missing grant.

Before #4575 these were raw statements against the `Task` table, which no runtime role may write —
so on a least-privilege install nothing was ever claimed, and the refusal was reported as though
another instance had won the race.

### A submission reported no dispatcher

`GetTaskGraphSubmitter()` returns `null` on a host with no durable-execution package loaded. That is
a legitimate configuration; the honest response is to report it, never to swallow it.

---

## Extending: adding a node kind

The type system makes most of this a compile error rather than a runtime surprise. In order:

1. **`TaskGraphNodeKind` + `TaskGraphNodeConfigMap`** — add the kind and its typed configuration
   (`packages/AI/CorePlus/src/task-graph/task-graph-spec.ts`). Add a `TaskNode.<Kind>` constructor.
2. **Validator** — declare its required configuration fields.
3. **Compiler** — map the design-time `StepType` onto it, if it is authorable in a flow.
4. **Persistence** — extend the `switch` in `persistTasks`, and carry its settings in
   `BuildStepConfiguration`.
5. **`DISPATCHABLE_KINDS`** — add it **only once a runner exists**. Until then it is refused by name,
   which is the correct behaviour.
6. **Runner** — execute it in `TaskGraphDispatcher.runTaskBody`.
7. **D17 converter** — `stepShapeFor`, so a runtime graph can still be saved as a workflow.

> Steps 4 and 5 are the ones that bite. A kind added to the spec but not to the persistence switch
> throws loudly (by design); a kind added to `DISPATCHABLE_KINDS` without a runner produces a task
> that waits forever.

---

## Execution Isolation Levels & Fault Boundaries

Workflows (`AIAgent.Isolation`) and submitted graphs (`TaskGraphSpec.isolation`) support four progressive isolation modes controlled per workflow/graph and configured by `LimitsConfigResolver` (`Limits.Isolation`):

| Mode | Substrate | Default Scope | Fault-Boundary Guarantee & Limitations |
|---|---|---|---|
| `'InProcess'` | Host Node.js event loop (`InProcessIsolationRunner`) | Upgraded pre-isolation Flow agents (`AIAgent.Isolation = 'InProcess'`) & explicit opt-in (`isolation: 'InProcess'` / `Limits.Isolation.DefaultIsolation`) | Zero IPC serialization overhead; shares V8 heap, native memory, and crash domain with host MJAPI. |
| `'Worker'` | Node `worker_threads.Worker` (`WorkerIsolationRunner`) | Default for submitted / model-written task graphs (`Limits.Isolation.DefaultIsolation`) & newly drafted workflows (`Workflow.Draft` → `DraftDefaultIsolation`) | Bounded by V8 `resourceLimits` (`WorkerMaxOldGenerationSizeMb`, `WorkerMaxYoungGenerationSizeMb`). Guarantees clean worker termination (`ERR_WORKER_OUT_OF_MEMORY`) without crashing host MJAPI for unbounded V8 JavaScript heap allocations (objects, arrays, strings, closures), plus wall-clock `WorkerTimeoutMs` termination and post-completion worker teardown. **Important limitation**: V8 heap `resourceLimits` do NOT constrain native C++ addon allocations or off-heap `Buffer` / `ArrayBuffer` / `SharedArrayBuffer` / WASM linear memory — workloads that allocate untrusted or unbounded native/`Buffer` memory MUST use `'Process'` or `'Container'` isolation for OS-level containment. |
| `'Process'` | Isolated OS `child_process` (`ProcessIsolationRunner`) | Explicit workflow/graph override | Separate OS process crash domain with `--max-old-space-size`, active RSS monitoring (`ProcessMaxMemoryMb`), hard `SIGTERM`→`SIGKILL` timeout (`ProcessTimeoutMs`), and exit-code / signal propagation across both V8 heap and native/`Buffer` allocations. |
| `'Container'` | Hardened OCI container (`ContainerIsolationRunner`) | Explicit workflow/graph override | Full kernel namespace (PID/mount/network/IPC) and cgroup v2 containment (`--rm`, `--network=none`, `--read-only`, `--security-opt=no-new-privileges`, `--memory`, `--memory-swap`, `--cpus`). Detects cgroup OOM kills (`exit 137`), timeouts, startup errors, and non-zero exits cleanly. |

### Precedence (`ResolveTaskGraphIsolation`)

Effective isolation resolves in order:
1. Explicit submit/runtime override (`TaskGraphSubmitContext.Isolation`) — also enforced monotonically when a submitting agent itself runs under a stricter `AIAgent.Isolation` (e.g., `'Process'` or `'Container'`)
2. Graph / workflow spec setting (`TaskGraphSpec.isolation` / `WorkflowSpec.isolation`)
3. Owning Flow agent entity property (`MJAIAgentEntity.Isolation`)
4. `LimitsConfigResolver` fallback (`Limits.Isolation.DefaultIsolation`, default `'Worker'`; `Workflow.Draft` uses `Limits.Isolation.DraftDefaultIsolation`, default `'Worker'`; hosts can still opt back into `'InProcess'` via `mj.config.cjs` `limits.isolation.defaultIsolation = 'InProcess'` or per-graph `isolation: 'InProcess'`)

### Container Runtime Prerequisites

Enabling `'Container'` mode in production hosts requires:
1. Docker Engine >= 20.10 or Podman >= 4.0 CLI binary installed on `PATH` (configured via `Limits.Isolation.ContainerRuntime`, default `'docker'`).
2. Container daemon/socket accessible by the MJAPI host service user without interactive `sudo`.
3. Configured OCI runtime image (default `'node:20-alpine'`, configured via `Limits.Isolation.ContainerImage`) pre-pulled locally or reachable in the host registry.
4. Linux cgroup v2 memory/CPU accounting enabled (or Docker Desktop VM memory limits on macOS/Windows) for hard cgroup OOM containment.

---

## Queued Graph Dispatch (`Dispatch: 'Queue'`) & `Enqueue` Steps

### 1. Submitting Graphs onto WorkQueue (`Dispatch: 'Queue'`)

`TaskGraph.Submit` (`TaskGraphService.Submit`) accepts `Dispatch?: 'Inline' | 'Queue'` (default `'Inline'`).
When `Dispatch === 'Queue'`:
- The parent `MJ: Tasks` row persists immediately in `'Pending'` with `dispatchMode: 'Queue'`, serialized `queuedSubmission` snapshot, workflow `Isolation`, and a durable `'Pending'` caller notification record.
- Child tasks are **not** materialized at submit time, preventing inline dispatchers from claiming work prematurely.
- `TaskGraphRunWorkHandler` (`@RegisterClass(BaseWorkHandler, 'TaskGraph.RunGraph')`) idempotently materializes child tasks/dependencies via `TaskGraphService.MaterializeQueuedGraph`, executes the graph honoring its resolved `Isolation`, records terminal state (`Succeeded` / `Failed` / `Cancelled`), and writes a `'Ready'` terminal notification (`TaskGraphCallerNotificationService`).
- Caller hosts recover unacknowledged `'Ready'` notifications cleanly across process restarts via `TaskGraphCallerNotificationService.Instance.RecoverPendingNotifications(...)` / `WaitForNotification(...)`.

### 2. `Enqueue` Steps & Bounded 10,000-Item `ForEach` + `Enqueue` Fan-Out

- **Single `Enqueue` steps** (`TaskNode.Enqueue`) durably register waiting state (`StepType = 'External'`, deterministic `BuildEnqueueCorrelationKey(graphRunId, stepInvocationId, correlationKey)`) **before** publishing onto the WorkQueue topic, reconcile early completions without stranding, and deduplicate repeated `CompleteWaitingStep` calls.
- **`ForEach` + `Enqueue` fan-out** (`ForEachOperation.enqueue`) uses `ForEachEnqueueCoordinator` with bounded concurrent publish batches (`Limits.TaskGraphQueue.MaxEnqueuePublishConcurrency`, `EnqueuePublishBatchSize`), a compact hex completion bitmap (`~2.5 KB` per 10,000 items), host-wide active isolated runner bounding (`Limits.TaskGraphQueue.MaxConcurrentIsolatedRunners` via `BoundedRunnerSemaphore`), idempotent per-item completion deduplication (completions that arrive together are stored in one locked write), and terminal failure propagation after retry exhaustion (`Limits.TaskGraphQueue.MaxEnqueueRedeliveryAttempts`).

---

## Audience Enrollment, List Deltas, Goal Exits & Flow Editor Domain Presets

A **workflow enrollment** puts one subject record — a contact, member or account — through one Flow agent as
exactly one durable root graph. It is how a Flow agent becomes a journey: enroll an audience, watch each person
move from step to step, stop early when they reach the goal, and count how many sit on each step. Everything
here is exported from `@memberjunction/task-graph` (`packages/TaskGraph/`) unless noted; MJAPI wiring lives in
`@memberjunction/server`, and the palette presets in `@memberjunction/ng-flow-editor`.

> [!NOTE]
> Live visitor telemetry (`MJ: Visitors` and `MJ: Engagement Events`) is surfaced in MJ Explorer's **Web Studio → Visitors** tab ([Visitors and Engagement Events Guide](VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md)); enrollment funnels, step counts (`GetStepFunnelCounts`), and list-delta watchers (`ListDeltaEnrollmentWatcher`) belong to the dedicated **Workflows** application and `@memberjunction/task-graph` APIs below.

```mermaid
flowchart TD
    A["EnrollAudience(request)"] --> B["Chunk subjects by count and payload bytes"]
    L["ListDeltaEnrollmentWatcher.RunOnce"] --> A
    B --> Q[("WorkQueue topic workflow.enroll")]
    Q --> H["WorkflowEnrollmentWorkHandler"]
    H --> P["ProcessEnrollmentChunk: per-subject lock and re-enrollment policy"]
    P --> R["Insert MJ: Workflow Enrollments row"]
    R --> S["FlowAgentEnrollmentGraphStarter: compile and submit root graph"]
    S --> K["Link RootTaskID"]
    K --> D["TaskGraphDispatcher runs the graph"]
    D --> O["WorkflowEnrollmentTaskGraphObserver: frames to Status and CurrentStep"]
    O --> F["GetStepFunnelCounts"]
    E["New MJ: Engagement Events row"] --> G["WorkflowEnrollmentGoalExitListener"]
    G --> X["HandleEngagementEvent: Exited Goal and cancel graph"]
    X --> D
    T["WorkflowEnrollmentReconciler every 5 minutes"] --> O
```

### The `MJ: Workflow Enrollments` entity

| Field | Meaning |
|---|---|
| `AgentID` | The Flow agent the subject runs through |
| `SubjectEntityID`, `SubjectRecordID` | The enrolled record |
| `EnrollmentSource` | `Manual` (the column and form default), `API`, `List`, `View` or `Event`. `EnrollAudience` stamps `API` when the request names no source. |
| `SourceListID` | The `MJ: Lists` row, for `List` enrollments |
| `Status` | `Active`, `Waiting`, `Completed`, `Failed`, `Cancelled`, `Exited Goal`, `Exited Suppressed` |
| `RootTaskID` | The root `Task` of the enrollment's graph, once linked |
| `CurrentTaskID`, `CurrentStepID`, `CurrentStepName` | Where the subject is now (`CurrentStepID` is an `MJ: AI Agent Steps` ID) |
| `ReenrollmentKey` | The stored de-duplication key (unique per agent and subject) |
| `Configuration` | `ContextInputs`, `ReenrollmentPolicy` (`Once`, `Cooldown`, `Multiple`), `CooldownHours`, `GoalExitRules[]` (`EventType`, `SourceEntityID`, `SourceRecordID`, `ExitReason`), `CorrelationData`, `Custom` |
| `EnrolledAt`, `CompletedAt`, `ExitReason` | Timing and why it ended |

`WorkflowEnrollmentService.Instance` owns every write to these rows. `Active` and `Waiting` are the live
statuses (`LIVE_ENROLLMENT_STATUSES`). `Exited Suppressed` is counted by the funnel but no built-in path sets
it; a host that removes subjects for suppression reasons sets it itself.

```mermaid
stateDiagram-v2
    [*] --> Active: graph started and linked
    Active --> Waiting: TaskWaiting or TaskAwaitingHuman
    Waiting --> Active: TaskStarted or GraphResumed
    Active --> Completed: GraphSettled
    Waiting --> Completed: GraphSettled
    Active --> Failed: GraphSettled with failure
    Active --> Cancelled: GraphSettled cancelled
    Active --> ExitedGoal: goal-exit rule matched
    Waiting --> ExitedGoal: goal-exit rule matched
    Completed --> [*]
    Failed --> [*]
    Cancelled --> [*]
    ExitedGoal --> [*]
```

### Enrolling an audience: chunked `workflow.enroll` dispatch

`EnrollAudience(request)` never creates rows itself. It validates the request, collapses duplicate subjects,
splits them into chunks bounded by **count** (`ChunkSize`, default `DEFAULT_ENROLLMENT_CHUNK_SIZE` = 500) and by
**serialized size** (`MaxChunkPayloadBytes`, default `DEFAULT_ENROLLMENT_MAX_PAYLOAD_BYTES` 262,144 minus
`ENROLLMENT_ENVELOPE_RESERVE_BYTES` 8,192), and publishes one message per chunk on the `workflow.enroll` topic
(`WORKFLOW_ENROLL_TOPIC`) through `TaskGraphQueueRegistry`, with a real queue `DeduplicationKey` so a re-publish
of the same chunk inside the topic's TTL is reported as `Duplicate`, not enqueued twice.

| `EnrollAudienceResult` field | Meaning |
|---|---|
| `Success` | `true` only when every chunk was `Accepted` (or `Duplicate`) |
| `BatchID` | Correlates every chunk and the worker logs. A caller-supplied `BatchID` is used only when it is a valid UUID; anything else is silently replaced by a new random UUID, which forfeits idempotent re-publish |
| `QueuedCount` | Distinct subjects in chunks the queue `Accepted` **or** answered `Duplicate` (an identical chunk already queued). It counts subjects handed to the queue, not enrollments created — re-enrollment de-duplication happens later, in the worker |
| `ChunkCount` | Every chunk the request was split into, **including** rejected ones |
| `WorkItemIDs` | Queue item IDs of the accepted and duplicate chunks only |
| `DuplicateInRequestCount` | Subjects repeated inside the request |
| `RejectedCount` | **Subjects** in chunks the queue still refused after retryable rejections were re-published |
| `RejectedChunks` | One entry per refused **chunk**: `ChunkIndex`, `SubjectCount`, `ErrorCode`, `ErrorMessage`, `Retryable` |

The queue de-duplicates a chunk by `workflow.enroll:<BatchID>:<ChunkIndex>`, so a retry is idempotent only when
it re-sends the **same** valid-UUID `BatchID` with the same subjects in the same order and the same `ChunkSize`
and `MaxChunkPayloadBytes` — identical chunk boundaries. Generate the `BatchID` once, persist it with the job
that owns the send, and reuse it on every retry; never let a retry mint a fresh one.

Two identities take part, and each does a specific job:

| Identity | What runs under it |
|---|---|
| **Requester** — `RequestedByUserID`, re-stamped in the worker with the request's API-key restrictions (`RequesterScope`) | The `CanCreate` permission check on `MJ: Workflow Enrollments`, and the graph start: the Flow agent is read, compiled and submitted as the requester, so the journey runs with the requester's permissions |
| **Service user** — resolved by the worker from its own context user | Enrollment persistence: loading prior rows, the per-subject lock, inserting or resuming the row, linking `RootTaskID`, and compensation or cancellation when a start or link fails |

Requests carrying magic-link, support, impersonation, widget-guest or tenant scopes that cannot be
reproduced are refused up front. A host where no task-graph dispatcher can run (the dispatcher supports SQL
Server only) or where graph submission is suppressed calls `SetEnrollmentUnavailable(reason)` (read back through
`EnrollmentUnavailableReason`), and `EnrollAudience` returns `Success: false` there instead of queuing journeys
that would never advance.

### The worker: `WorkflowEnrollmentWorkHandler`

MJServer registers `@RegisterClass(BaseWorkHandler, WORKFLOW_ENROLL_TOPIC)`. Each delivery is validated strictly
(`ParseWorkflowEnrollChunkPayload`: `BatchID`, `AgentID`, `SubjectEntityID` and `RequestedByUserID` are UUIDs, as
is `SourceListID` when present; `PublishedAt` is a timestamp; `Subjects` is a non-empty array) and handed to
`ProcessEnrollmentChunk(payload, provider, user)`, which is idempotent under redelivery. Subject record IDs are
**not** required to be UUIDs — any non-empty record key up to 450 characters is accepted (UUID-shaped keys are
lower-cased, other keys only trimmed); only a subject's optional `EnrollmentEventID` and `DeliveryID` must be
UUIDs.

1. Resolve the requester and check it may create enrollments. A failed lookup is retryable; "not found",
   "inactive" or "denied" is permanent.
2. Per subject, take a per-subject lock (`sp_getapplock` on SQL Server, `pg_advisory_xact_lock` on PostgreSQL,
   an in-process mutex elsewhere) and re-evaluate the re-enrollment policy against existing rows.
3. Insert the row, start the graph and link `RootTaskID`. On a SQL provider these commit or roll back together.
   A row an earlier delivery inserted but never linked is **resumed** (`RecoveredIDs`), not duplicated.

`EnrollmentChunkOutcome` turns the per-subject result into a queue outcome: no failures → `Complete`; transient
failures with attempts left → `Retry` (already-enrolled subjects are skipped on redelivery); only permanent
failures, or attempts exhausted → `DeadLetter`. A chunk with failures is never acknowledged as complete.

### Re-enrollment de-duplication

`Configuration.ReenrollmentPolicy` decides what happens when a subject already has rows for the same agent and
campaign key (`ReenrollmentKey`, default `'default'`):

| Policy | Stored key | Blocks |
|---|---|---|
| `Once` (default) | `<key>` | Any earlier **started** run of the same key (`DuplicateKey`) |
| `Cooldown` | `<key>:cd:<window>` | An identical stored key on a started row (`DuplicateKey`), the same delivery on a started row (`DuplicateDelivery`), a live run (`AlreadyActive`), or a run that completed or enrolled inside `CooldownHours` (`CooldownActive`) |
| `Multiple` | `<key>:run:<EnrollmentEventID or BatchID>` | An identical stored key on a started row — the same event or batch replayed (`DuplicateKey`) — the same delivery on a started row (`DuplicateDelivery`), or a live run (`AlreadyActive`) |

"Started" excludes a **never-started** row: one with no `RootTaskID` whose `Status` is `Active` (the worker died
between insert and link) or `Failed` (the graph start failed). An identical key or delivery that matches such a
row does **not** report `DuplicateKey` or `DuplicateDelivery`; the row is resumed instead (see the order below),
so one transient start failure never consumes the key. A graph that ran and failed always has a `RootTaskID`, so
it still blocks as a duplicate.

Two different clocks are involved under `Cooldown`. The **key window** (`<window>`) is always computed from the
chunk's `PublishedAt`, which `EnrollAudience` stamps once per request, so a late redelivery of the same chunk
derives the same key. The **cooldown eligibility** check uses the subject's `EventAt` when supplied (a list
watcher passes the membership's `__mj_UpdatedAt`), else the same `PublishedAt`.

The checks run in a fixed order, and the first match wins: an identical stored key on a started row →
`DuplicateKey`; then the same delivery identity on a started row → `DuplicateDelivery`; then a never-started row
matching the key or the delivery is resumed — unless another started run is live (`AlreadyActive`) or, under
`Cooldown`, inside the window (`CooldownActive`); then, for `Once`, the subject is enrolled; otherwise a live run →
`AlreadyActive`, and under `Cooldown` a run inside the window → `CooldownActive`. So an identical key on a
started row reports `DuplicateKey` before any delivery, liveness or cooldown matching is considered, while an
identical key on a never-started `Active` or `Failed` row is resumed rather than skipped.

A unique constraint backs identical keys and the subject lock enforces the cross-key rules. Each row records its
delivery identity in `Configuration.Custom.WorkflowEnrollmentDeliveryID` (the subject's `DeliveryID`, else the
chunk's `BatchID`), so the same delivery replayed after the queue's de-duplication ledger expired is skipped as
`DuplicateDelivery`. Only the exact suffix shapes above relate a stored key to its base, so a campaign key that
itself contains a colon (`spring:vip`) is a separate campaign from `spring`. `ConcurrentInsert` reports a
subject another delivery enrolled at the same moment.

### Starting the graph

The default `FlowAgentEnrollmentGraphStarter` reads the agent as the requester, requires an `Active` agent of
type `Flow` (`ENROLLMENT_AGENT_TYPE`) that the requester may run, compiles it with `CompileFlowToTaskGraph`, and
submits a durable graph owned by the requester. Root nodes receive the context inputs (the subject's own
`ContextInputs` overlaid on `Configuration.ContextInputs`) plus `WorkflowEnrollment` (`EnrollmentID`, `AgentID`,
`SubjectEntityID`, `SubjectRecordID`, `EnrollmentSource`, `SourceListID`) in their input payload. A failed agent read aborts the
start rather than compiling a truncated flow. Replace it with `RegisterGraphStarter(starter)` when a host needs a
different graph source.

### Live step synchronization

The dispatcher's frames drive enrollment status. MJServer always attaches a `WorkflowEnrollmentTaskGraphObserver`
(combined with the PubSub broadcaster through `CombineTaskGraphObservers`); it serializes frames per graph and
calls `ApplyGraphFrame`.

| Frame | Enrollment change |
|---|---|
| `TaskStarted` | `Active`, current step = that task |
| `TaskWaiting` (a `Wait`, `External`, `Enqueue` or provider-owned `Human` step parked) | `Waiting` |
| `TaskAwaitingHuman` | `Waiting` |
| `GraphResumed` | Re-derived from the graph's task rows |
| `GraphSettled` | `Completed`, `Failed` or `Cancelled`; final step from the last active task |

Every write re-reads the enrollment under its lock and only changes a live row. A step frame is applied only
while its task is still the graph's current work; an out-of-order frame re-derives from the rows instead.
Parallel parked branches resolve through `SelectCurrentTask` (latest `StartedAt`, then task ID), so the reported
step never depends on frame arrival or row order. `ReconcileLiveEnrollments` is the durable backstop for dropped
frames and failed saves, and also retries outstanding goal-exit cancellations; `WorkflowEnrollmentReconciler`
runs it every `WORKFLOW_ENROLLMENT_RECONCILE_INTERVAL_MS` (5 minutes) on background-worker nodes.

### List deltas: `ListDeltaEnrollmentWatcher`

`new ListDeltaEnrollmentWatcher().RunOnce(request)` enrolls the members of an `MJ: Lists` list that changed since
the last pass. The caller owns scheduling and persists the returned `Watermark`; nothing in the framework runs
the watcher on a timer.

| `ListDeltaWatchRequest` | Default | Meaning |
|---|---|---|
| `ListID`, `AgentID` | - | The list and the Flow agent |
| `Watermark` | `null` | Where the previous pass stopped; `null` scans from the beginning |
| `Configuration`, `ReenrollmentKey` | - | Copied onto each enrollment; the key is the campaign |
| `PageSize` | `DEFAULT_LIST_DELTA_PAGE_SIZE` = 500 | Keyset page size (a positive integer) |
| `SettleLagMs` | `DEFAULT_LIST_DELTA_SETTLE_LAG_MS` = 5,000 | Never read rows newer than now minus this |
| `LateCommitLookbackMs` | `DEFAULT_LIST_DELTA_LATE_COMMIT_LOOKBACK_MS` = 60,000 | Re-sweep window below the cursor for late commits (`0` disables) |
| `Provider`, `ContextUser` | - | Required |

How it avoids duplicates, and how far its late-commit guarantee reaches:

- It follows `MJ: List Details.__mj_UpdatedAt`, so a `Pending → Active` approval is a fresh delta. Only `Active`
  members are enqueued.
- The watermark is a bounded keyset: `Phase: 'Forward'` reads `__mj_UpdatedAt >= SliceEnd`; after a full page,
  `Phase: 'Slice'` drains the ±1 ms slice around the newest row by `ID > AfterID`, so any number of rows sharing a
  timestamp enroll exactly once.
- Each member carries its `MJ: List Details` ID as `EnrollmentEventID` and a per-membership-version `DeliveryID`
  (campaign + row ID + `__mj_UpdatedAt`). A replayed page, the late-commit sweep or a full rescan from
  `Watermark: null` is absorbed as duplicates under every policy; a re-updated membership is a new delivery.
- Each page's `BatchID` is derived from list, agent, campaign key and page content, and the watermark never
  advances past a page that was not fully enqueued (`Success: false`).
- **Late commits are covered only within a bound.** A row's `__mj_UpdatedAt` is stamped when its statement runs
  but becomes visible only when its transaction commits. Every read stops at `now − SettleLagMs`, and every pass
  that resumes from a watermark first re-sweeps `[cursor − LateCommitLookbackMs, cursor)`. With passes every
  `I` ms, a membership whose transaction commits no later than `SettleLagMs + LateCommitLookbackMs − I` after its
  row was stamped is always enrolled. Size `LateCommitLookbackMs` above your longest membership-write
  transaction plus the pass interval and clock skew.
- **A commit later than that bound is missed by the delta passes.** Schedule a periodic full rescan — a pass
  with `Watermark: null`, for example nightly — as the backstop. It is idempotent: every member it re-reads is
  absorbed as `DuplicateKey` or `DuplicateDelivery`, except a member whose earlier enrollment never started
  (no `RootTaskID`, `Status` `Active` or `Failed`), which is resumed rather than skipped.

`ListDeltaWatchResult` reports `DeltaCount`, `QueuedCount`, `LateCommitRescanCount`, `LateCommitQueuedCount`,
`Batches` and the `Watermark` to persist.

### Goal exits

A goal-exit rule ends a journey early when the subject does the thing the journey was for — registering for
Summit 2027, for example. `HandleEngagementEvent(event, provider, user)` evaluates a new `MJ: Engagement Events`
row against the live enrollments of the event's principal (`PrincipalEntityID` / `PrincipalRecordID` must
equal the enrollment's subject):

- A rule matches when every field it sets matches: `EventType` exactly, `SourceEntityID` with `UUIDsEqual`,
  `SourceRecordID` by key. A rule with none of the three set never matches.
- The enrollment becomes `Exited Goal` with `ExitReason` (the rule's, or `Goal reached: <EventType> ...`) and
  its graph's pending and waiting tasks are cancelled. The cancellation intent is written with the exit
  (`GOAL_EXIT_CANCEL_PENDING_MARKER` on `ExitReason`) and retried on the next event for the subject, on link, on
  progress and by the reconcile sweep until confirmed.
- Consent fails closed. Events with no principal (`NoPrincipal`), machine events (`MachineEvent`), erased or
  denied visitors, `Sec-GPC`, `analytics: false` (`TrackingDenied`), and visitors whose consent cannot be
  verified (`ConsentUnverified`) never trigger an exit. Only `Granted` or `Unknown` visitors, or events with no
  visitor at all, pass.

MJServer's `WorkflowEnrollmentGoalExitListener` runs on every node and evaluates each `MJ: Engagement Events`
row created through `BaseEntity.Save()` in that process, off the save's critical path. Events persisted without
a `Save()` — for example by the engagement ingest worker's direct parameterized insert, used when the entity's
`AllowCreateAPI` is off — raise no save event; code that writes events that way and needs goal exits calls
`WorkflowEnrollmentService.Instance.HandleEngagementEvent` itself. Anonymous visitor events carry no principal
until the visitor is identified; see the
[Visitors and Engagement Events Guide](./VISITORS_AND_ENGAGEMENT_EVENTS_GUIDE.md).

### Funnel counts in one aggregate

`GetStepFunnelCounts(agentID, provider, user)` answers "how many subjects are on each step, in each status"
with a single `GROUP BY` over the enrollment base view on SQL providers (`Strategy: 'GroupBy'`) — one
round trip whatever the enrollment count, with no stored counters to drift. It is governed like a `RunView`:
entity read permission, the effective row filter (role RLS plus API-key filters) and field-level read
permission apply. `AgentID` and `Status` must be readable or the call throws.

`Strategy: 'ViewFallback'` means the counts were grouped in memory from a narrow `RunView` projection instead.
That happens on providers that cannot run SQL, **and** on a SQL provider whose `GROUP BY` statement fails — the
failure is logged and the fallback answers with the same result shape, so check `Strategy` when you need to
know which path ran.

When the caller cannot read `CurrentStepID`, it is not grouped on: every bucket's `CurrentStepID` is `null` and
buckets are keyed by `CurrentStepName` instead (with the name hidden too, only `Status` is grouped). A lookup by
step ID then finds nothing even when subjects are on that step, so distinguish "the step ID is not available to
this user" from a real zero — `ResolveFunnelFieldAccess(entity, user).StepID` tells you which applies.

Each `WorkflowStepFunnelBucket` has `CurrentStepID`, `CurrentStepName`, `ActiveCount`, `WaitingCount`,
`CompletedCount`, `ExitedGoalCount`, `ExitedSuppressedCount`, `FailedCount`, `CancelledCount` and `TotalCount`;
`Totals` sums them.

### Flow editor domain presets (`FlowStepDomainPreset`)

`@memberjunction/ng-flow-editor` lets any package add ready-made steps to the Flow agent editor's palette without
the editor knowing that package exists. A preset is a named, pre-configured instance of an existing runtime step
type, so the compiler and dispatcher can always run it.

| `FlowStepDomainPreset` field | Meaning |
|---|---|
| `Key` | Unique key; palette node type is `preset:<Key>` (`FLOW_STEP_PRESET_TYPE_PREFIX`) |
| `Domain` | Palette group |
| `Label`, `Description`, `Icon`, `Color` | Display; use a semantic token such as `var(--mj-brand-primary)` for `Color` |
| `BaseStepType` | One of `FLOW_STEP_PRESET_BASE_TYPES`: `Action`, `Sub-Agent`, `Prompt`, `Human`, `External`, `Wait`, `ForEach`, `While` (never `Decision` or `Custom`) |
| `DefaultStepName` | Step name; defaults to `Label` |
| `DefaultConfiguration` | Overlaid on the base type's defaults; the step also records `domainPreset: <Key>` |
| `Sequence` | Order within the domain |

A `Wait` preset sets exactly one of `durationSeconds` (a finite number greater than zero) or `until` (a real
ISO-8601 moment or `'payload.<path>'`); `duration` is refused because the compiler ignores it.
`ValidateFlowStepDomainPreset` enforces this. `FlowStepDomainPresetRegistry.Instance` merges ClassFactory
providers (`@RegisterClass(FlowStepDomainPresetProvider, '<key>')`) with imperative `Register(preset)` calls —
an imperative registration overrides a provider preset with the same key — and re-validates on every read.
A step whose preset is later unregistered renders as its base type and keeps working.
`FlowAgentEditorComponent.ApplyDomainPreset(step, preset)` is a protected hook for host-specific wiring.

### Code examples

Enroll subjects into the `Northstar Onboarding` Flow agent. The caller generates `batchID` once (for example
with `randomUUID()`), stores it with the job that owns this send, and passes the **same** value — with the same
`contactIDs` in the same order — on every retry, so a re-published chunk is answered `Duplicate` instead of
being queued twice. The result is returned rather than thrown, so the batch identity is never lost after a
partial publication:

```typescript
import { type IMetadataProvider, RunView, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentEntity } from '@memberjunction/core-entities';
import { IsValidUUID } from '@memberjunction/global';
import { WorkflowEnrollmentService, type EnrollAudienceResult } from '@memberjunction/task-graph';

/** Keep the chunking stable across retries so every chunk keeps its de-duplication key. */
const SUMMIT_ENROLL_CHUNK_SIZE = 500;

export async function EnrollSummitAttendees(
  batchID: string,
  contactEntityID: string,
  contactIDs: readonly string[],
  registrationEntityID: string,
  provider: IMetadataProvider,
  contextUser: UserInfo,
): Promise<EnrollAudienceResult> {
  if (!IsValidUUID(batchID)) {
    throw new Error(`batchID '${batchID}' must be a UUID; a non-UUID BatchID is replaced and loses idempotency`);
  }
  const agents = await RunView.FromMetadataProvider(provider).RunView<MJAIAgentEntity>(
    { EntityName: 'MJ: AI Agents', ExtraFilter: `Name='Northstar Onboarding'`, ResultType: 'entity_object' },
    contextUser,
  );
  if (!agents.Success || agents.Results.length === 0) {
    throw new Error(agents.ErrorMessage ?? 'Flow agent "Northstar Onboarding" not found');
  }

  // On Success: false, persist result.BatchID (equal to batchID) and call again later with identical inputs.
  // RejectedCount counts subjects; RejectedChunks lists the refused chunks.
  return WorkflowEnrollmentService.Instance.EnrollAudience({
    BatchID: batchID,
    AgentID: agents.Results[0].ID,
    SubjectEntityID: contactEntityID,
    Subjects: contactIDs.map((id) => ({ RecordID: id })),
    EnrollmentSource: 'API',
    ReenrollmentKey: 'summit-2027',
    ChunkSize: SUMMIT_ENROLL_CHUNK_SIZE,
    Configuration: {
      ReenrollmentPolicy: 'Cooldown',
      CooldownHours: 24 * 30,
      ContextInputs: { Event: 'Summit 2027' },
      GoalExitRules: [
        { EventType: 'Form Submit', SourceEntityID: registrationEntityID, ExitReason: 'Registered for Summit 2027' },
      ],
    },
    Provider: provider,
    ContextUser: contextUser,
  });
}
```

Run one list-delta pass and return the watermark to persist:

```typescript
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { ListDeltaEnrollmentWatcher, type ListDeltaWatermark } from '@memberjunction/task-graph';

export async function RunOnboardingListPass(
  listID: string,
  agentID: string,
  previous: ListDeltaWatermark | null,
  provider: IMetadataProvider,
  contextUser: UserInfo,
): Promise<ListDeltaWatermark | null> {
  const result = await new ListDeltaEnrollmentWatcher().RunOnce({
    ListID: listID,
    AgentID: agentID,
    Watermark: previous,
    ReenrollmentKey: 'northstar-onboarding',
    Configuration: { ReenrollmentPolicy: 'Once' },
    Provider: provider,
    ContextUser: contextUser,
  });
  if (!result.Success) {
    // The watermark stops before the failed page, so persisting it and retrying later loses nothing.
    console.warn(`List delta pass incomplete: ${result.ErrorMessage ?? 'unknown error'}`);
  }
  return result.Watermark;
}
```

Read the funnel for one step. `null` means the caller cannot read `CurrentStepID`, so buckets are keyed by step
name and a count by step ID cannot be given — it is not the same answer as `0`:

```typescript
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
  ResolveFunnelFieldAccess,
  WorkflowEnrollmentService,
  type WorkflowStepFunnelBucket,
} from '@memberjunction/task-graph';

export async function WaitingOnStep(
  agentID: string,
  stepID: string,
  provider: IMetadataProvider,
  contextUser: UserInfo,
): Promise<number | null> {
  const entity = provider.EntityByName('MJ: Workflow Enrollments');
  if (!entity) {
    throw new Error("Entity 'MJ: Workflow Enrollments' is not in metadata");
  }
  if (!ResolveFunnelFieldAccess(entity, contextUser).StepID) {
    return null; // CurrentStepID is hidden from this user; buckets are keyed by step name instead
  }
  const funnel = await WorkflowEnrollmentService.Instance.GetStepFunnelCounts(agentID, provider, contextUser);
  const bucket: WorkflowStepFunnelBucket | undefined = funnel.Steps.find(
    (s) => s.CurrentStepID !== null && UUIDsEqual(s.CurrentStepID, stepID),
  );
  return bucket?.WaitingCount ?? 0; // no bucket: nobody is on that step
}
```

Contribute marketing presets to the Flow editor palette:

```typescript
import { RegisterClass } from '@memberjunction/global';
import { FlowStepDomainPresetProvider, type FlowStepDomainPreset } from '@memberjunction/ng-flow-editor';

@RegisterClass(FlowStepDomainPresetProvider, 'Northstar Marketing')
export class NorthstarMarketingPresets extends FlowStepDomainPresetProvider {
  public GetPresets(): FlowStepDomainPreset[] {
    return [
      {
        Key: 'northstar.wait-three-days',
        Domain: 'Marketing',
        Label: 'Wait 3 Days',
        Icon: 'fa-hourglass-half',
        Color: 'var(--mj-brand-primary)',
        BaseStepType: 'Wait',
        DefaultConfiguration: { durationSeconds: 3 * 24 * 60 * 60 },
        Sequence: 10,
      },
      {
        Key: 'northstar.wait-for-reply',
        Domain: 'Marketing',
        Label: 'Wait for Reply',
        Icon: 'fa-reply',
        Color: 'var(--mj-brand-primary)',
        BaseStepType: 'External',
        DefaultConfiguration: { domain: 'email-reply' },
        Sequence: 20,
      },
    ];
  }
}
```

### Host wiring

MJAPI calls `StartWorkflowEnrollmentLifecycle(providerFactory, user, { RunReconciler, DispatcherSupported })` on
**every** node, including API-only replicas and PostgreSQL hosts: it registers the WorkQueue publisher bridge (so
`EnrollAudience` can publish), the `workflow.enroll` handler and the goal-exit listener; background-worker nodes
also run the reconciler. Everything registers with `ShutdownRegistry`. `StopWorkflowEnrollmentLifecycle()` stops
and drains it. The `workflow.enroll` topic and its `workflow.enroll-worker` subscription ship as WorkQueue
metadata; the WorkQueue must be enabled on nodes that process enrollments.

---

## Related Guides & Package References

- [Workflows for Business Users](WORKFLOWS_FOR_BUSINESS_USERS.md) — the same concepts for people who
  configure workflows rather than write code
- [Building AI Agents Guide](BUILDING_AI_AGENTS_GUIDE.md) — choosing between Flow agents, Loop agents, and AI Skills
- [Agent Administrator Guide](AGENT_ADMINISTRATOR_GUIDE.md) — governance, timeouts, and Flow/Custom step observability
- [User Routines Guide](USER_ROUTINES_GUIDE.md) — scheduled and event-driven recurring agent runs
- [`packages/AI/Agents/README.md`](../packages/AI/Agents/README.md) — the agent framework, agent
  types, and where `FlowAgentType` fits
- [`packages/TaskGraph/README.md`](../packages/TaskGraph/README.md) — the durable execution package:
  dispatcher, claim protocol, kick, runners
- [Workflow Debugger Guide](WORKFLOW_DEBUGGER_GUIDE.md) — step a live graph; drop-in wrap
- [`@memberjunction/ng-task-graph-editor`](../packages/Angular/Generic/task-graph-editor/README.md) —
  canvas, run view, `<mj-task-graph-debugger>`
- [`@memberjunction/ng-flow-editor`](../packages/Angular/Generic/flow-editor/README.md) — visual flow editor component
- [`@memberjunction/scheduling-engine`](../packages/Scheduling/engine/README.md) — scheduling engine for deferred and recurring execution
- [Record Set Processing Guide](RECORD_SET_PROCESSING_GUIDE.md) — for "do X to many records", which
  is a different problem
- [`packages/Actions/CLAUDE.md`](../packages/Actions/CLAUDE.md) — Actions are boundaries; when to
  create one
- [Transport Layer Architecture Guide](TRANSPORT_LAYER_ARCHITECTURE_GUIDE.md) — where a
  workflow-invoking capability belongs in the stack
- [UI Layering Guide](UI_LAYERING_GUIDE.md) — before building any workflow UI
- [`metadata/CLAUDE.md`](../metadata/CLAUDE.md) — authoring workflows as declarative metadata
- [Agent Memory Guide](AGENT_MEMORY_GUIDE.md) · [Agent Skills & Plan Mode
  Guide](AGENT_SKILLS_AND_PLAN_MODE_GUIDE.md) — adjacent agent capabilities
