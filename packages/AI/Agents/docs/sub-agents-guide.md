# Sub-Agents Guide

Comprehensive guide to sub-agent orchestration in the MemberJunction agent framework, covering both child agents and related agents.

**Canonical Guides:** [Agent Builder & Extension Guide](../../../../guides/AGENT_BUILDER_EXTENSION_GUIDE.md) (`BaseAgentSubAgentHelper` seam) · [Agent Administrator Guide](../../../../guides/AGENT_ADMINISTRATOR_GUIDE.md) (`IAgentConfiguration.payload` & `subAgentExecution`) · [Agent End-User Guide](../../../../guides/AGENT_END_USER_GUIDE.md) · [BaseAgent Rebase Map](../../../../guides/BASE_AGENT_REBASE_MAP.md).

## Overview

Sub-agents allow a parent agent to delegate work to specialized agents. The MemberJunction framework supports two distinct sub-agent relationship types, each with different coupling characteristics:

| Aspect | Child Agents | Related Agents |
|---|---|---|
| **Relationship** | Exclusive (1:N via `ParentID`) | Reusable (M:N via `AIAgentRelationship`) |
| **Data coupling** | Tight — shared payload paths | Loose — structural mapping |
| **Message handling** | The sub-agent's own `MessageMode` (default: fresh start) | The relationship row's `MessageMode` |
| **Primary use case** | Tightly coupled sub-tasks | Reusable, composable services |

```mermaid
graph TD
    subgraph "Child Agents (ParentID)"
        P1["Parent Agent"] --> C1["Child Agent A"]
        P1 --> C2["Child Agent B"]
        P1 --> C3["Child Agent C"]
    end

    subgraph "Related Agents (Relationship)"
        P2["Agent X"] -.-> R1["Shared Agent"]
        P3["Agent Y"] -.-> R1
        P2 -.-> R2["Another Shared Agent"]
    end

    style P1 fill:#2d6a9f,stroke:#1a4971,color:#fff
    style C1 fill:#2d8659,stroke:#1a5c3a,color:#fff
    style C2 fill:#2d8659,stroke:#1a5c3a,color:#fff
    style C3 fill:#2d8659,stroke:#1a5c3a,color:#fff
    style P2 fill:#2d6a9f,stroke:#1a4971,color:#fff
    style P3 fill:#2d6a9f,stroke:#1a4971,color:#fff
    style R1 fill:#7c5295,stroke:#563a6b,color:#fff
    style R2 fill:#7c5295,stroke:#563a6b,color:#fff
```

## Child Agents

### What Are Child Agents?

Child agents are agents whose `ParentID` field on the `AIAgent` entity points to a parent agent. This creates an exclusive ownership relationship — a child agent belongs to exactly one parent.

### Configuration

Child agents are configured entirely on the `AIAgent` entity:

| Field | Purpose |
|---|---|
| `ParentID` | Points to the parent agent (FK to `AIAgent.ID`) |
| `Configuration.payload.downstreamPaths` *(legacy: `PayloadDownstreamPaths`)* | Array of payload paths the child receives from the parent (bidirectionally synced during `v6.x`) |
| `Configuration.payload.upstreamPaths` *(legacy: `PayloadUpstreamPaths`)* | Array of payload paths the child can write back to the parent (bidirectionally synced during `v6.x`) |
| `Configuration.payload.scope` *(legacy: `PayloadScope`)* | Optional nested path that wraps the child's view of the payload |
| `Configuration.attachments.messageMode` *(legacy: `MessageMode`)* | Controls conversation history passing (default: `None`) |

All of these are read from the **sub-agent's own record**, not the parent's: `downstreamPaths` is what this agent receives when it runs as a child, and `upstreamPaths` is what it may write back. They apply to every sub-agent dispatched child-style (children, Flow-step agents, runtime grants), and not to one reached through an `AIAgentRelationship` row, which uses the row's mappings instead.

### Payload Flow

```mermaid
sequenceDiagram
    participant Parent as Parent Agent
    participant Down as Downstream Filter
    participant Child as Child Agent
    participant Up as Upstream Merge

    Parent->>Down: Full parent payload
    Down->>Child: Filtered payload (PayloadDownstreamPaths)
    Note over Child: Executes with scoped payload
    Child->>Up: Child's result payload
    Up->>Parent: Merged via PayloadUpstreamPaths
```

#### Downstream (Parent → Child)

The parent's payload is filtered using `PayloadDownstreamPaths`:

- **Wildcard `*`** (default): The entire parent payload is passed through
- **Specific paths**: Only named paths are extracted. Example: `["customerData", "settings.emailConfig"]`

If a `PayloadScope` is defined, the filtered payload is wrapped in a nested structure. For example, with `PayloadScope = "data.items"`, the child receives `{ data: { items: { ...filteredPayload } } }`.

#### Upstream (Child → Parent)

When the child completes, its result payload is merged back using `PayloadUpstreamPaths`:

- **Wildcard `*`**: The entire child payload merges back
- **Specific paths**: Only named paths are merged. Example: `["results", "metadata.summary"]`

If `PayloadScope` was used, the reverse transformation unwraps the child's payload before merging.

Unauthorized modifications (paths not in `PayloadUpstreamPaths`) are blocked and tracked as violations.

### Example: Child Agent Setup

```
Parent Agent: "Sales Report Generator"
  ├── Child Agent: "Data Collector"
  │   PayloadDownstreamPaths: ["queryConfig", "dateRange"]
  │   PayloadUpstreamPaths: ["rawData", "dataMetrics"]
  │
  ├── Child Agent: "Chart Builder"
  │   PayloadDownstreamPaths: ["rawData", "chartConfig"]
  │   PayloadUpstreamPaths: ["charts"]
  │
  └── Child Agent: "Report Formatter"
      PayloadDownstreamPaths: ["rawData", "charts", "reportTemplate"]
      PayloadUpstreamPaths: ["finalReport"]
```

## Related Agents

### What Are Related Agents?

Related agents are linked through `AIAgentRelationship` records, creating a many-to-many relationship. A related agent can serve multiple parent agents, making it ideal for reusable, service-like agents.

### Configuration

Related agents are configured through the `AIAgentRelationship` entity:

| Field | Type | Purpose |
|---|---|---|
| `AgentID` | FK | The parent agent |
| `SubAgentID` | FK | The sub-agent |
| `Status` | enum | `Active`, `Pending`, or `Revoked`. Only `Active` rows are used anywhere. |
| `SubAgentInputMapping` | JSON | Maps parent payload paths → sub-agent payload paths |
| `SubAgentOutputMapping` | JSON | Maps sub-agent result paths → parent payload paths, merged or replaced |
| `SubAgentContextPaths` | JSON array | Paths to extract from parent as LLM context |
| `MessageMode` | enum | `None`, `All`, `Latest`, or `Bookend` |
| `MaxMessages` | int | Max messages for `Latest`/`Bookend` modes |
| `ChatHandlingOption` | enum | What the parent does when this sub-agent returns `Chat` (see [below](#sub-agent-chathandlingoption-resolution--values)) |
| `ConfigurationPresetID` | FK | A configuration preset of the sub-agent to run it with |

When the parent has no active row of its own for a sub-agent, the active rows of the agents it inherits from (`BaseAgentID`) are used, nearest first.

### Data Mapping

Related agents use structural mapping instead of direct payload sharing:

#### Input Mapping (Parent → Sub-Agent)

`SubAgentInputMapping` transforms parent payload paths into the sub-agent's expected structure:

```json
{
    "searchQuery": "query",
    "maxResults": "limit",
    "filters.dateRange": "dateFilter"
}
```

This creates a new sub-agent payload:
```json
// Parent payload: { searchQuery: "revenue > 1M", maxResults: 50, filters: { dateRange: "Q3" } }
// Sub-agent receives: { query: "revenue > 1M", limit: 50, dateFilter: "Q3" }
```

`*` as the parent path means the whole parent payload:

| Mapping | Sub-agent starts with |
|---|---|
| `{"*": "*"}` | Every top-level key of the parent payload |
| `{"*": "context"}` | `{ context: <whole parent payload> }` |
| `{"*": "*", "spec.title": "title"}` | The parent payload plus `title`; later entries add or overwrite keys |

A row with **no** input mapping (`null`), or one that maps nothing, starts the sub-agent without a payload. Its `StartingPayloadValidation` is then not run, because there is no payload to validate.

#### Output Mapping (Sub-Agent → Parent)

`SubAgentOutputMapping` maps sub-agent results back to the parent's payload:

```json
{
    "results": "search.findings",
    "metadata": "search.meta"
}
```

This merges back:
```json
// Sub-agent result: { results: [...], metadata: { count: 50 } }
// Parent payload updated: { search: { findings: [...], meta: { count: 50 } } }
```

The mapping is applied only when the sub-agent succeeds.

##### Merge or replace

Each value is a parent path string, or an object that also names how the value is merged:

```json
{
    "dependencies": { "to": "dependencies", "merge": "replace" },
    "technicalDesign": "technicalDesign"
}
```

- **`update`** (a plain string, or `"merge": "update"`) merges into what the parent already holds: objects key by key, arrays **position by position**. Nothing the parent holds is ever removed. Parent `{ "dependencies": ["a", "b", "c"] }` merged with a result of `["a", "c"]` becomes `["a", "c", "c"]`, and an object key the sub-agent dropped is still there.
- **`replace`** overwrites the value at the target path. The same merge gives `["a", "c"]`. Use it when the sub-agent edits a list or object and may remove from it. A nested target such as `"spec.dependencies"` replaces only that path; `spec`'s other keys stay.

Several parents can share a sub-agent this way, each choosing per entry whether its result merges or replaces. The same rules apply when the sub-agent runs in a parallel fan-out; each sibling's mapping is applied in turn, in request order.

##### The whole result: `*`

| Mapping | Parent payload afterwards |
|---|---|
| `{"*": "research"}` | The whole result under `research` |
| `{"*": "*"}` | The result's top-level keys merged in at the root (`update`) |
| `{"*": {"to": "*", "merge": "replace"}}` | Exactly the result; parent keys the result doesn't have are removed |
| `{"draft": {"to": "*", "merge": "replace"}}` | Exactly the result's `draft` object |

A `*` target needs an object value; anything else is skipped and logged.

##### Appending: `[]`

A target ending in `[]`, such as `"codeAnalysis[]"`, appends to that list. It can't be combined with `replace`, which would contradict it.

An entry that can't be read (a `merge` other than `update`/`replace`, a missing `to`, `replace` with `[]`) is skipped with a logged error; the other entries still apply.

#### Context Paths

`SubAgentContextPaths` extracts information from the parent to pass as conversational context (not payload) to the sub-agent's LLM:

```json
["userPreferences", "priorFindings.summary"]
```

These paths are extracted from the parent payload, formatted as a user message, and prepended to the sub-agent's conversation. This gives the sub-agent's LLM awareness of parent context without coupling the payloads.

### Message Modes

The `MessageMode` field controls how much of the parent's conversation history the sub-agent receives.

While a row is `Active`, its `MessageMode` and `MaxMessages` apply to **every** dispatch of that parent and sub-agent, including one that runs the sub-agent child-style, and they override the sub-agent's own values. Without an active row (a row that is `Pending` or `Revoked` doesn't count), the sub-agent's own `MessageMode`/`MaxMessages` apply, and the default is `None`.

| Mode | Behavior | Use Case |
|---|---|---|
| `None` | Fresh start — only context paths and task message | Isolated, stateless sub-agents |
| `All` | Complete parent conversation history | Full context awareness needed |
| `Latest` | Last N messages (configured via `MaxMessages`) | Recent context only |
| `Bookend` | First 2 messages + indicator + last (N-2) messages | Long conversations where beginning and end matter |

For `Bookend` mode, the conversation is structured as:
```
[Original system context]
[First user message]
[... N messages omitted ...]
[Last few messages for recent context]
[Sub-agent task message]
```

### Example: Related Agent Setup

```
Agent "Customer Support Bot"
  ├── Related: "Knowledge Base Search" (reusable)
  │   InputMapping: { "question": "query", "category": "filter" }
  │   OutputMapping: { "articles": "searchResults" }
  │   MessageMode: None
  │
  └── Related: "Sentiment Analyzer" (reusable)
      InputMapping: { "conversationHistory": "text" }
      OutputMapping: { "sentiment": "analysis.sentiment", "confidence": "analysis.confidence" }
      ContextPaths: ["customerProfile"]
      MessageMode: Latest, MaxMessages: 5

Agent "Sales Assistant"
  └── Related: "Knowledge Base Search" (same agent, reused)
      InputMapping: { "productQuestion": "query" }
      OutputMapping: { "articles": "productInfo" }
      MessageMode: None
```

## Sub-Agent Invocation

### How the LLM Requests a Sub-Agent

When the LLM determines it needs to delegate work, it returns a `Sub-Agent` step with the sub-agent name and an optional message/payload:

```json
{
    "nextStep": {
        "type": "SubAgent",
        "subAgent": {
            "name": "Knowledge Base Search",
            "message": "Find articles about return policies for electronics"
        }
    }
}
```

### Resolution Order

`BaseAgent.resolveSubAgentByName` resolves the requested sub-agent name across five sources, in order. The first source with a match wins:

1. **Child agents**: active agents whose `ParentID` is the current agent or an agent it inherits from (`BaseAgentID`)
2. **Related agents**: active `AIAgentRelationship` rows of the current agent (then of the agents it inherits from, nearest first) whose sub-agent is active. This is the only source that returns the row, so it is the only one that runs related-style.
3. **Flow-step agents**: agents named by the current agent's active Sub-Agent flow steps, including loop bodies
4. **Runtime-granted sub-agents**: active agents granted for the current run via skill activation (`AISkillSubAgent`) or caller `subAgentChanges`
5. **Any active agent**, only for a one-node task graph the model folded into a `Sub-Agent` step

Within each source, a name is matched first exactly (trimmed, case-insensitive), then by its sanitized tool name (the form used in native `delegate_to_*` tools, so `delegate_to_Knowledge_Base_Search` finds `Knowledge Base Search`). There is no substring matching. Unrelated top-level peer agents are never resolved by `Sub-Agent` outside a folded task graph: to transfer a conversation to another top-level agent so it speaks to the user as itself, use `nextStep.type = "Handoff"`; to dispatch durable multi-step work across peer agents, use `nextStep.type = "Tasks"`.

Because related agents (source 2) are checked before Flow-step agents and runtime grants, a sub-agent with an active row is always run related-style, unless an agent driver overrides `resolveSubAgentByName` and drops the row.

### Dispatch

Once resolved, the framework dispatches to the appropriate handler:

- **Everything resolved without a row** (children, Flow-step agents, runtime grants, folded task graphs) → `executeChildSubAgentStep()`: computes the payload from the sub-agent's downstream paths, applies scope wrapping, executes, then merges back through its upstream paths
- **Related agents** → `executeRelatedSubAgentStep()`: applies the row's input mapping, prepares context paths, executes, then applies the row's output mapping

On both paths the message mode comes from the active row for the pair when there is one (see [Message Modes](#message-modes)), and a `Chat` result is handled with the active row's `ChatHandlingOption` when there is one (see [below](#sub-agent-chathandlingoption-resolution--values)).

### Execution Flow

```mermaid
sequenceDiagram
    participant Parent as Parent Agent (LLM)
    participant PSS as processSubAgentStep
    participant Sub as Sub-Agent Execution
    participant Result as Result Handling

    Parent->>PSS: Sub-Agent step
    PSS->>PSS: Resolve sub-agent (child or related)
    PSS->>PSS: Compute payload (paths/mapping)
    PSS->>PSS: Prepare messages (MessageMode)
    PSS->>Sub: ExecuteSubAgent()

    Note over Sub: Sub-agent runs its own<br/>complete execution loop

    Sub-->>PSS: ExecuteAgentResult
    PSS->>Result: Apply output mapping/upstream merge
    Result->>Result: Inject result message into parent conversation
    Result->>Result: Collect media outputs
    Result-->>Parent: Retry step (parent continues)
```

## Concurrent Sub-Agent Execution

Loop agents can invoke multiple sub-agents concurrently (e.g., executing multiple child or related agents at the same time to resolve a task) by returning a list of `subAgents` in the `nextStep` response.

### Execution Flow
1. **Deterministic pre-flight**: The framework synchronously resolves each requested sub-agent's entity, pushes its delegation message into the conversation, and emits a progress event — all in the source order of the `subAgents` array. This means the transcript order is stable even when sub-agents complete out of order.
2. **Bounded Parallel Dispatch**: Sub-agents are then dispatched with a concurrency cap (default 5 in-flight at once). A misbehaving model that returns 50 sub-agents won't spawn 50 simultaneous model API runs.
3. **Payload Isolation**: Each child sub-agent receives a deep-cloned copy of its computed input payload. In-flight mutations by one sibling are therefore invisible to the others.
4. **Deterministic Payload Merging**: Once all parallel sub-agents complete execution, their respective output payloads are sequentially merged back into the parent payload using the `PayloadManager` (applying child upstream paths or related output mappings) to guarantee no state-corruption race conditions occur.
5. **Media & File Aggregation**: Any file/media attachments generated by the parallel sub-agents are collected and aggregated into the parent agent's media array.
6. **Per-Sibling Step Audit**: Each parallel sub-agent records *its own* result as the step's `PayloadAtEnd` (not the cumulative merged state) so audit logs distinguish each sibling's contribution.
7. **Unified Conversation Logging**: The parent conversation receives a single aggregated markdown log showing the delegation and results of all sub-agents that ran in parallel.

### Termination Semantics
Matches the single sub-agent path — if any dispatched child requested `terminateAfter: true`, the parent terminates regardless of whether that child succeeded. The parent's step is reported as `Failed` when any child failed, `Success` when terminating cleanly, and `Retry` otherwise.

### Response JSON Structure
```json
{
  "nextStep": {
    "type": "Sub-Agent",
    "subAgents": [
      {
        "name": "Database Researcher",
        "message": "Find marketing campaigns from last quarter",
        "terminateAfter": false
      },
      {
        "name": "Web Scraping Agent",
        "message": "Look up competitor pricing trends online",
        "terminateAfter": false
      }
    ]
  }
}
```

## Context Propagation

### What Propagates to Sub-Agents

| Data | Source | Mechanism |
|---|---|---|
| **Payload** | `params.payload` | Downstream paths (child) or input mapping (related) |
| **Messages** | `params.conversationMessages` | Filtered by `MessageMode` |
| **Context** | `params.context` | Direct pass or override from sub-agent request |
| **Data/Templates** | `params.data` | Merged with sub-agent's template parameters |
| **Effort level** | `params.effortLevel` | Direct propagation |
| **API keys** | `params.apiKeys` | Direct propagation |
| **User scopes** | Primary + Secondary scopes | Direct propagation (multi-tenant isolation) |
| **Action changes** | `params.actionChanges` | Filtered by scope (see below) |
| **Context user** | `params.contextUser` | Direct propagation |

### Action Change Propagation

Runtime action changes are filtered before reaching sub-agents:

| Scope | Root Agent | Sub-Agents |
|---|---|---|
| `root` | Applied | **Not propagated** |
| `global` | Applied | Propagated as-is |
| `all-subagents` | Applied | Propagated as `global` |
| `specific` | Applied if named | Propagated as-is (each agent checks) |

### Multi-Tenant Scope Propagation

User scopes (primary entity/record and secondary scopes) are propagated unchanged to all sub-agents. This ensures tenant isolation is maintained throughout the entire agent hierarchy.

## Result Handling

### Child Agent Results

1. **Payload merge**: Result payload merged via `PayloadUpstreamPaths`
2. **Step tracking**: Step entity linked to child's `AIAgentRun` via `TargetLogID`
3. **Media outputs**: Collected and merged into parent's media accumulator
4. **Conversation**: Result formatted as markdown and injected as user message
5. **Chat handling**: If the child sub-agent returns a `Chat` step, the effective `ChatHandlingOption` (see below) determines whether the Chat is answered by the parent (`Consult`), remapped (`Success`, `Failed`, `Retry`), or propagated to the caller (`NULL`).

Result message format:
```markdown
## Sub-agent: Data Collector ✓
**Status:** Completed
[Payload summary if available]
```

### Related Agent Results

1. **Output mapping**: Result mapped via `SubAgentOutputMapping` back to parent payload
2. **Result injection**: Markdown summary pushed to parent conversation with expiration metadata:
   ```markdown
   ## Sub-agent: Knowledge Base Search ✓
   **Status:** Completed
   **Payload:**
   { "articles": [...] }
   ```
   The message carries `messageType: 'sub-agent-result'` metadata with standard expiration/compaction fields. By default, sub-agent results persist for 3 turns then are removed. The `messageExpirationOverride` on `ExecuteAgentParams` can override this.
3. **Media outputs**: Collected and merged into parent's media accumulator
4. **Chat handling**: If the sub-agent returns a `Chat` step, the effective `ChatHandlingOption` determines behavior (see below)

### Sub-Agent `ChatHandlingOption` Resolution & Values

When a sub-agent returns a `Chat` step, the parent resolves `ChatHandlingOption` in this order:

1. `AIAgentRelationship.ChatHandlingOption` of the active row for the pair, when non-null. This applies however the sub-agent was dispatched, related-style or child-style (for example by a driver that drops the row), so it always matches what the parent's prompt and `delegate_to_*` tool advertise. A child of the parent, or of an agent it inherits from, is always dispatched as a child, so no row applies to it.
2. `AIAgent.ChatHandlingOption` on the parent agent (when non-null)
3. `NULL` — propagate the `Chat` step to the parent's caller (`shouldTerminate: true`)

| Value | Behavior when a sub-agent returns `Chat` |
|---|---|
| `NULL` (default) | Propagates the `Chat` step and any `responseForm` to the parent's caller, terminating the parent run (`AwaitingFeedback` at root). |
| `Consult` | On Loop-like parents (`InjectLoopResultsAsMessage !== false`), keeps the parent loop running (`shouldTerminate: false`), records an open consult for that sub-agent, and injects a `"Sub-agent <Name> is asking you"` message into the parent conversation so the parent can answer via `resumeRunId`, escalate via its own `Chat` step, or instruct the sub-agent to proceed without the answer. Bounded per sub-agent by `AIAgent.MaxSubAgentConsultRounds` (`> 0`; `NULL` uses the framework default `3`). On Flow parents, downgrades to `NULL` (propagate). |
| `Retry` | Remaps the sub-agent's `Chat` step to a `Retry` step (`terminate: false`), merges any output payload, and injects the sub-agent's result message so the parent loop continues on the next turn. |
| `Success` | Remaps the sub-agent's `Chat` step to `Success` and terminates the parent step accordingly. |
| `Failed` | Remaps the sub-agent's `Chat` step to `Failed` and marks the parent step failed. |

### Sub-Agent Configuration Presets

A sub-agent can define named configuration presets in `MJ: AI Agent Configurations` (`Status = 'Active'`). When a parent invokes a sub-agent, the sub-agent's `configurationParams` are resolved in this precedence order:

1. **Per-call `presetName`**: If the parent specifies `presetName` on `subAgent` or `subAgents[i]` (available when at least one active preset exists on an effective sub-agent), the runtime matches an `Active` `AIAgentConfiguration` owned by that sub-agent by `Name` first, then `DisplayName` (trimmed, case-insensitive), passes its `AIConfigurationID`, and records the preset's own `Name`.
2. **Relationship `ConfigurationPresetID`**: For related sub-agents, if `AIAgentRelationship.ConfigurationPresetID` matches an `Active` `AIAgentConfiguration.ID` (the FK target) owned by that sub-agent, the runtime passes its `AIConfigurationID` and records the preset's own `Name`.
3. **Inherit parent**: Otherwise, the sub-agent inherits `params.configurationParams` from the parent run.

### Parent Continuation

After a sub-agent completes, the parent receives a `Retry` step, causing it to re-enter its prompt loop. The parent's LLM sees:
- The sub-agent result message in the conversation (persists for multiple turns via expiration metadata)
- The updated payload (merged via upstream paths or output mapping)
- Any media outputs collected from the sub-agent

## Depth Tracking and Recursion

### Hierarchical Depth

Each agent tracks its depth in the hierarchy:

- **Root agent**: `depth = 0`
- **First-level sub-agent**: `depth = 1`
- **Second-level sub-agent**: `depth = 2`
- And so on...

Depth is set at initialization: `this._depth = params.parentDepth + 1`

### Step Number Hierarchy

Step numbers are tracked hierarchically across the agent tree. A `_parentStepCounts` array maintains the step count at each depth level, enabling paths like `1.3.2` (root step 1, sub-agent step 3, sub-sub-agent step 2).

### Depth Limits

There is no explicit hard depth limit. Recursion is naturally bounded by:
- **Context window size**: Deeper nesting consumes more tokens
- **Cascading payload restrictions**: Downstream paths narrow the data at each level
- **Execution timeouts**: Overall run time limits
- **LLM judgment**: The LLM decides when to delegate vs. handle directly

## Sub-Agents in Loops

### ForEach Loops

Sub-agents can be invoked as the body of a ForEach loop. Each iteration:

1. Receives the current loop item as a payload override
2. Executes the full sub-agent lifecycle
3. Returns its updated payload (accumulated across iterations in `sequential` mode; in `parallel` mode, see [Payload Accumulation](#payload-accumulation) below)

```json
{
    "nextStep": {
        "type": "ForEach",
        "forEach": {
            "collectionPath": "data.customers",
            "itemVariable": "customer",
            "subAgent": {
                "name": "Customer Analyzer",
                "message": "Analyze this customer's purchase history"
            }
        }
    }
}
```

### While Loops

Sub-agents can also be the body of a While loop. Each iteration receives an `attemptContext` with the iteration count and current data, allowing the sub-agent to evaluate the termination condition.

### Payload Accumulation

Behavior differs between sequential and parallel loop execution:

- **Sequential `ForEach` (default) and `While` loops:** Payload changes from each sub-agent iteration persist and are passed as the input payload to the next iteration (`AgentIterationHelper.executeForEachIterationsSequential` / `ExecuteWhileIterations`). This enables patterns like progressive data collection where each iteration builds on the previous results.
- **Parallel `ForEach` (`executionMode: 'parallel'`):** Every iteration receives the same starting `initialPayload` snapshot (`AgentIterationHelper.executeForEachIterationsParallel`). After batches complete, results are sorted by index and replayed by `AgentStepDispatcher.ApplyForEachResultsSequentially` (via `FoldForEachResultsSequentially`):
  - **With `outputMapping` folds** (`action` or `steps[]` loop bodies with a non-empty `outputMapping`): each fold replays sequentially onto the running payload. Targets ending in `[]` (such as `"items[]"`) append across iterations instead of overwriting, and `scratchpad.*` entries fold atomically per iteration.
  - **Without output folds** (including all `subAgent` loop bodies, because `ForEachOperation.subAgent` has no `outputMapping` field): each iteration that returns a changed payload (`payload !== undefined && payload !== initialPayload`) **replaces** the running payload. Earlier iterations' payload changes are overwritten, so **only the last changed iteration's payload survives** in `finalPayload`. (Multi-step `steps[]` bodies with no `outputMapping` emit an empty `appliedFolds` array and leave the running payload unchanged at `initialPayload`.)

To preserve every iteration's result:

- **For `subAgent` loop bodies:** use `executionMode: 'sequential'` if each iteration must accumulate into the payload. When running with `executionMode: 'parallel'`, have each sub-agent save its per-item result (for example, to the database) and read the saved results back in a subsequent step — or use concurrent `subAgents[]` fan-out for a fixed set of sub-agents with upstream paths or relationship output mappings. (When `InjectLoopResultsAsMessage` is enabled, each iteration's markdown summary is still included in the aggregated loop result message.)
- **For `action` or `steps[]` loop bodies:** define an `outputMapping` with an array-append target ending in `[]` (for example, `{"itemResult": "items[]"}`) so every iteration's output folds into the payload or `scratchpad.*`.

## Flow Agent Sub-Agents

Flow agents handle sub-agents within deterministic workflows. Key differences from loop agents:

1. **Step-based invocation**: Sub-agents are defined as explicit flow steps with unique IDs
2. **Conditional paths**: The flow evaluates conditions on the sub-agent result to determine the next step
3. **Same resolution**: A Sub-Agent step names its agent, and the name is resolved like any other request (see [Resolution Order](#resolution-order)). A sub-agent with an active relationship row runs related-style, with the row's mappings; otherwise it runs child-style. A step's `ActionOutputMapping` applies to action steps only.
4. **No LLM decision**: The flow graph determines when sub-agents run, not the LLM

```mermaid
graph LR
    S1["Collect Data"] -->|"Success"| S2["Analyze"]
    S1 -->|"Failure"| S3["Retry Collection"]
    S2 --> S4["Generate Report"]
    S3 --> S1

    style S1 fill:#2d6a9f,stroke:#1a4971,color:#fff
    style S2 fill:#7c5295,stroke:#563a6b,color:#fff
    style S3 fill:#b8762f,stroke:#8a5722,color:#fff
    style S4 fill:#2d8659,stroke:#1a5c3a,color:#fff
```

## Choosing Between Child and Related Agents

### Use Child Agents When:

- The sub-agent is **purpose-built** for this parent and won't be reused
- You need **tight payload coupling** with direct path-based sharing
- The sub-agent should **inherit the parent's payload structure**
- You want **simple configuration** without mapping definitions
- The relationship is **hierarchical** (parent owns the child's lifecycle)

### Use Related Agents When:

- The sub-agent is a **reusable service** used by multiple parents
- Parents have **different payload structures** that need mapping
- You need **conversation history** passed to the sub-agent
- You want **loose coupling** between parent and sub-agent
- The sub-agent operates **independently** with its own payload schema
- You need **context path injection** for LLM awareness without payload coupling

### Decision Matrix

| Question | Child Agent | Related Agent |
|---|---|---|
| Will multiple parents use this sub-agent? | No | Yes |
| Does it need parent's conversation history? | Rarely | Configurable |
| Do parent and sub-agent share payload structure? | Yes | No (mapped) |
| Is the relationship permanent and exclusive? | Yes | No |
| Does it need context path injection? | No | Yes |

## Observability

### Step Entity Tracking

Every sub-agent invocation creates an `AIAgentRunStep` record on the parent agent's run:

- **Step type**: `Sub-Agent`
- **Step name**: Sub-agent name
- **Input data**: Parameters passed to the sub-agent
- **Payload snapshots**: Before and after execution
- **Target log ID**: Links to the sub-agent's own `AIAgentRun` record
- **Parent step ID**: For hierarchical tracking in loops

The sub-agent creates its own `AIAgentRun` record with `ParentRunID` linking back to the parent, enabling complete execution tree reconstruction.

### Monitoring Sub-Agent Execution

Use the `onProgress` callback to track execution across the agent hierarchy:

```typescript
const result = await runner.ExecuteAgent({
    agentId: 'orchestrator-id',
    conversationMessages: messages,
    contextUser: currentUser,
    onProgress: (step) => {
        // step includes agentName, depth, step number
        const indent = '  '.repeat(step.depth || 0);
        console.log(`${indent}[${step.agentName}] ${step.message}`);
    }
});
```

Output:
```
[Sales Report Generator] Executing step 1
[Sales Report Generator] Delegating to "Data Collector"
  [Data Collector] Executing step 1
  [Data Collector] Executing action "RunQuery"
  [Data Collector] Completed successfully
[Sales Report Generator] Delegating to "Chart Builder"
  [Chart Builder] Executing step 1
  [Chart Builder] Completed successfully
[Sales Report Generator] Completed after 5 steps
```
