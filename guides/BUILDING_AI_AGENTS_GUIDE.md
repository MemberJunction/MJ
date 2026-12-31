# Building AI Agents on MemberJunction

A practical guide to designing, flowcharting, structuring, and shipping custom AI agents in MemberJunction (MJ)—before you reach for custom `BaseAgent` subclasses or low-level runtime extensions.

> **Canonical Agent Documentation Suite**
> - **Designing & Authoring Agents:** [Building AI Agents Guide](BUILDING_AI_AGENTS_GUIDE.md) *(this guide)*
> - **Extending `BaseAgent` & Runtime Seams:** [Agent Builder & Extension Guide](AGENT_BUILDER_EXTENSION_GUIDE.md)
> - **Administrators & Operators:** [Agent Administrator Guide](AGENT_ADMINISTRATOR_GUIDE.md)
> - **Everyday Users & Personal Instances:** [Agent End-User Guide](AGENT_END_USER_GUIDE.md)
> - **Shipped Agent Catalog:** [Built-In AI Agents Guide](BUILT_IN_AGENTS_GUIDE.md)
> - **Subclass & PR Rebase Reference:** [BaseAgent Rebase Map](BASE_AGENT_REBASE_MAP.md)

---

## 1. Before You Build: Do You Actually Need a New Agent?

One of the fastest ways to overcomplicate an MJ application is spinning up a new top-level agent for every feature. Start with the narrowest MJ primitive that solves the problem:

| Goal | Use This | Why |
|---|---|---|
| Change tone, formatting, citations, or rules on every turn | **Prompt / Scoped Prompt Part** (`MJ: AI Prompts`, `MJ: Scoped Prompt Parts`) | No new orchestration or code; overrides resolve by scope without redeploying. |
| Add a repeatable tool call, external API call, or business operation | **Action** (`BaseAction` + `MJ: Actions`) | Thin boundary around a TypeScript service class; reusable by any agent, Flow, or API caller. |
| Add an on-demand workflow, slash command (`/skill`), extra tools, or multi-turn mode to an existing assistant | **AI Skill** (`MJ: AI Skills`) | Keeps one cohesive assistant instead of forcing users to switch between many single-purpose agents. |
| Isolate a focused LLM step with its own prompt, model tier, or scoped overrides | **Sub-Agent** (`InvocationMode: "Sub-Agent"`) | Keeps the parent's context window clean and lets you pair a fast model for triage/review with a stronger model for writing. |
| Expose a dedicated assistant with its own identity, permissions, and toolset | **Top-Level Agent** (`InvocationMode: "Top-Level"`) | Best for embedded UI helpers, domain assistants, or background batch orchestrators. |
| Run the same steps every time, on data, with no conversation | **Flow Agent** (`InvocationMode: "Sub-Agent"`) | A graph of steps started from the Workflows page, a schedule, a record trigger, a parent agent, or `mj ai agents run --payload`. It cannot ask a question or explain a result, so it stays out of the chat picker. When people should start it from chat, put a Loop agent in front of it as its parent. |

---

## 2. The Process (Step by Step)

### Step 1 — Flowchart the problem before touching JSON or code

Sketch the agent end-to-end before creating metadata or TypeScript. A quick flowchart separates four concerns up front:

1. **Judgment calls** (what to look up, when enough evidence exists, how to synthesize) → **LLM / `Loop` Agent**
2. **Deterministic steps** (fetching records, hydrating text, running math/code, enforcing caps, persisting rows) → **TypeScript services & Actions**
3. **On-demand specialist workflows** (analyzing a CSV, running a structured intake, drafting a specific artifact) → **AI Skills**
4. **Hard invariants** (iteration/cost caps, mandatory response composition, tenant/role boundaries) → **Permissions, run limits, `PayloadSelfWritePaths`, or code gates**

*(See [Section 3](#3-flowcharting-an-agent-before-building) for real flowchart examples and a copyable starter template.)*

### Step 2 — Pick the right MJ Agent Type

MJ ships four built-in `MJ: AI Agent Types` ([`metadata/agent-types/.agent-types.json`](../metadata/agent-types/.agent-types.json)). You almost never need to create a custom agent type:

- **`Loop` (`LoopAgentType`) — the default for most agents:** Iterative plan → call Action / Sub-Agent → observe → repeat cycle.
  - **Start with `DriverClass: null`** (the stock Loop runner).
  - Only reach for a custom `BaseAgent` subclass (`DriverClass`)—or one of MJ's narrower extension points (`BaseAgent<Seam>Helper` seams or `BaseAgentStepHandler`, see [Agent Builder & Extension Guide](AGENT_BUILDER_EXTENSION_GUIDE.md))—when you need hard code gates the model must not bypass.
- **`Flow` (`FlowAgentType`) — deterministic step graphs:** Predefined nodes (Actions, Prompts, Sub-Agents, Decisions, Waiting steps) connected by explicit paths. Best for auditable, event-driven, or long-running workflows (see [Workflows and Task Graphs Guide](WORKFLOW_AND_TASK_GRAPH_GUIDE.md)).
  - *Rule of thumb:* If a multi-step sequence is purely internal synchronous TypeScript logic with no human step, wait step, or visual graph requirement, a typed service function wrapped by **one composite Action** is often simpler, type-safe end-to-end, and directly reusable from REST/GraphQL endpoints.
- **`Realtime` (`RealtimeAgentType`) — low-latency streaming audio/voice:** Full-duplex sessions (such as a voice co-agent) that handle live conversation and client tools, delegating heavy server work to a `Loop` agent only when needed (see [Real-Time Co-Agents Guide](REALTIME_CO_AGENTS_GUIDE.md)).
- **`Harness` (`HarnessAgentType`) — external CLI coding harnesses:** Runs external agent harnesses (e.g., Claude Code, Codex CLI, Gemini CLI) inside a sandboxed workspace while MJ keeps identity, permissions, payload contracts, HITL, cost control, and audit (see [External Agent Harness Guide](AGENT_HARNESS_GUIDE.md)).

### Step 3 — Build the pieces in order

1. **Service + Action (`BaseAction`)**
   - Put business logic in a plain TypeScript service class so server code can call it directly and unit-test it without MJ plumbing (see [`packages/Actions/CLAUDE.md`](../packages/Actions/CLAUDE.md)).
   - Wrap it in a thin `BaseAction` subclass decorated with `@RegisterClass(BaseAction, "My - Action Name")` implementing `protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple>`.
   - Ensure the class is reachable from startup / regenerated class-registration manifests (`mj codegen manifest`) so bundlers do not tree-shake it.
   - Author the Action and its `MJ: Action Params` metadata under `metadata/actions/`.
2. **Prompt (`metadata/prompts/`)**
   - Store prompt templates in `.template.md` files referenced with `"TemplateText": "@file:templates/My Prompt.template.md"`.
   - Configure primary and fallback models via `MJ: AI Prompt Models` (`Priority: 1`, `Priority: 2`).
   - Use `ResponseFormat: "JSON"` for `Loop` orchestrators and structured sub-agents.
3. **Skills (`metadata/ai-skills/`) — optional**
   - Put skill instructions in `@file:templates/<slug>.skill.md`.
   - Attach only the extra Actions (`MJ: AI Skill Actions`) or Search Scopes (`MJ: AI Skill Search Scopes`) that the skill unlocks (see [Agent Skills & Plan Mode Guide](AGENT_SKILLS_AND_PLAN_MODE_GUIDE.md)).
4. **Agent (`metadata/agents/`)**
   - Wire `MJ: AI Agent Prompts`, `MJ: AI Agent Actions`, `MJ: AI Agent Skills`, `MJ: AI Agent Search Scopes`, and `MJ: AI Agent Permissions`.
   - Set hard guardrails: `PayloadSelfWritePaths`, `MaxIterationsPerRun` (and optionally `MaxCostPerRun`, `MaxTokensPerRun`, `MaxTimePerRun` — also configurable through the 3-table `IAgentConfiguration` cascade documented in [Agent Administrator Guide](AGENT_ADMINISTRATOR_GUIDE.md)).
   - Trim unused Loop prompt sections via `AgentTypePromptParams` to keep input tokens lean.

*(You can also prototype iteratively against a dev instance via MJ's MCP agent-management tools and then promote the resulting spec into `metadata/` for Git review — see [Agent Authoring via MCP Guide](AGENT_AUTHORING_VIA_MCP_GUIDE.md).)*

### Step 4 — Validate, sync, and inspect real runs

```bash
# 1. Build packages so @RegisterClass actions/drivers and manifests are current
pnpm run build

# 2. Validate metadata references (@lookup, @file, schema)
pnpm mj sync validate --dir=metadata

# 3. Push metadata to your local dev database
pnpm mj sync push --dir=metadata
```

Test against realistic inputs—happy path, empty results, malformed input, and multi-turn follow-ups—and inspect the execution tree (`MJ: AI Agent Runs` → `MJ: AI Agent Run Steps` → `MJ: AI Prompt Runs` → `MJ: Action Execution Logs`). Measure latency, token cost, and grounding before shipping.

---

## 3. Flowcharting an Agent Before Building

A pre-build flowchart answers three questions at a glance:
- Which steps are **LLM calls** vs. **deterministic code**?
- Which tools are always on (**Agent Actions**) vs. loaded only when needed (**AI Skills**)?
- Where do **hard guardrails** (round caps, permissions, approval cards, mandatory handoffs) live?

### Example A — Investigation vs. Composition Split (`Koala` Pattern)

For a grounded knowledge assistant (such as the `Koala` architecture pattern), splitting **investigation** from **final composition** keeps the tool loop fast and prevents the model from answering out of general knowledge:

```mermaid
flowchart TD
    User["User Message (Chat / Widget / API)"] --> Loop

    subgraph Orch["Top-Level Loop Agent (Custom Driver: Koala Pattern)"]
        Loop["LLM Orchestrator<br/>Decides: Greeting, Retrieve, Skill Tool, or Done<br/>(PayloadSelfWritePaths: Request, Plan, ModeStep)"]
        Gate{"Code Gate<br/>Max 3 retrieval rounds<br/>1 retrieval per step"}
    end

    Loop -->|"Needs grounded content"| Gate
    Gate --> Retrieve

    subgraph Round["Composite Action: Retrieve Content (Typed Service Function)"]
        Retrieve["Query Rewrite + Keyword Extraction<br/>(Parallel fast-model prompts)"] --> Search["Scoped Hybrid Search<br/>(Vector + Keyword, Tenant/Role RLS)"]
        Search --> Hydrate["Hydrate Full Text / Table Schema<br/>(Single pass)"]
        Hydrate --> Review["Relevance Review Sub-Agent<br/>(Filters hits against question)"]
        Review --> Sink["Server-Side Per-Turn Sink<br/>(Written in code, never by LLM)"]
    end

    Sink -->|"Compact summary back to loop"| Loop

    subgraph Skills["On-Demand AI Skills (Activated via /skill or Auto)"]
        SkillData["Capability Skill: Data Analysis<br/>Sandboxed code execution + chart generation"]
        SkillMode["Mode Skill: Guided Workflow<br/>Interactive responseForm +<br/>Generate -> Review -> Revise Action"]
    end

    Loop -.->|"Tabular / chart request"| SkillData
    Loop -.->|"Multi-turn workflow"| SkillMode
    SkillData --> Loop
    SkillMode --> Loop

    Loop -->|"Done or Round Cap Hit"| ComposeGate["Code Gate<br/>Always hands off to composer"]
    ComposeGate --> RespAgent["Sub-Agent: Response Composer<br/>(terminateAfter: true)"]
    RespAgent --> Output["Final Grounded Reply + Citations"]
```

**What drawing this first clarifies:**
- **Why retrieval is one composite Action, not 5 Loop turns:** Running Query Rewrite → Search → Hydrate → Relevance Review → Accumulate in TypeScript guarantees deterministic order, eliminates 4 extra orchestrator LLM turns, and still logs each inner action step to `MJ: Action Execution Logs`.
- **Why final writing is a separate Sub-Agent:** Investigation needs a fast, terse tool-calling model; final writing needs full grounded passages and a strong writer prompt without tool-calling noise.
- **Why specialist workflows are Skills, not new Top-Level Agents:** Data analysis and guided multi-turn modes still reuse the same retrieval pipeline, citations, and access controls—they just attach extra instructions and tools when active.

### Example B — Multi-Agent Batch Processing (Fan-Out → Persist → Consolidate)

When an agent processes dozens of records at once, stuffing them into one prompt overflows context and degrades quality. A flowchart makes the **fan-out + persist + consolidate** pattern obvious:

```mermaid
flowchart TD
    Trigger["Input: RecordIDs[]"] --> Load["Step 1 (Action)<br/>Load Batch<br/>(Server derives tenant & records)"]
    Load --> FanOut["Step 2 (Bounded Parallel Fan-Out)<br/>e.g. 4-wide, continueOnError: true"]

    FanOut --> Worker1["Sub-Agent: Per-Item Analyst<br/>(Read-only lookup Actions)<br/>Persists item result to DB"]
    FanOut --> Worker2["Sub-Agent: Specialist Analyst<br/>(Domain-specific lookup Actions)<br/>Persists item result to DB"]

    Worker1 --> ReRead["Step 3 (Action)<br/>Load Compact Batch Summary<br/>(Re-reads persisted rows from DB)"]
    Worker2 --> ReRead

    ReRead --> Reviewer["Step 4 (Sub-Agent)<br/>Batch Reviewer<br/>(Deduplicates & consolidates)"]
    Reviewer --> Finalize["Step 5 (Action)<br/>Finalize Batch<br/>(Accounts for every input item)"]
```

### Example C — Realtime Voice/Text Co-Agent + Loop Brain

When building a live voice + chat experience, keep low-latency conversation and UI reads on the `Realtime` co-agent, and delegate to a `Loop` brain agent only for server writes or multi-step reasoning:

```mermaid
flowchart TD
    Typed["Typed Message"] --> Host["MJ Realtime Session Host"]
    Spoken["Spoken Audio (Mic)"] --> Host
    Host --> CoAgent["Realtime Co-Agent<br/>(Fast voice/text persona)"]
    CoAgent -->|"Already in session"| Ctx["Pushed Session Context<br/>(User identity, current screen)"]
    CoAgent -->|"Live in-browser reads"| ClientTools["Client Tools<br/>(Navigation, UI state, lookups)"]
    CoAgent -->|"Audited writes & deep reasoning"| Brain["Loop Brain Agent<br/>(Server Actions + Memory Writes)"]
    Brain --> Actions["Server Actions"]
```

### Starter Flowchart Template (Copy for Your Next Agent)

Fill this out before creating any metadata or code:

```mermaid
flowchart TD
    In["Trigger & Inputs<br/>(Chat / UI Button / Record Event / Schedule)"] --> Scope["Auth & Scope Check<br/>(Who is calling? What tenant/role?)"]
    Scope --> Decide{"Needs LLM<br/>reasoning?"}

    Decide -->|"No (deterministic)"| Det["Flow Agent or<br/>Single Typed Service + Action"]
    Decide -->|"Yes"| Agent["Loop Agent<br/>Prompt: Your Prompt Name<br/>Model: Primary / Fallback"]

    Agent -->|"Needs data / side effect"| Act1["Action 1: Read or Compute"]
    Agent -->|"Optional specialist flow"| Skill1["Skill: Specialist Mode<br/>Extra Actions: Optional Tools"]
    Agent -->|"Isolated heavy step"| Sub1["Sub-Agent: Writer or Reviewer"]

    Act1 --> Agent
    Skill1 --> Agent
    Sub1 --> Agent

    Agent --> Guard{"Hard Guardrail?<br/>(Max turns / Approval /<br/>Read-only draft?)"}
    Guard --> Out["Output<br/>(Chat reply / Payload draft /<br/>Artifact / DB write via Action)"]
```

---

## 4. Real-World Patterns (From Simplest to Most Advanced)

### Pattern 1 — Embedded Read-Only UI Helper (Start Here)

**MJ Type:** Stock `Loop` (`DriverClass: null`, **zero custom agent code**)  
**Use case:** An assistant inside an admin or settings screen (e.g., inspecting a website to draft branding settings, compiling an analytics report, or diagnosing a past agent run).

- **How it works:** Give the agent 1–3 strictly read-only Actions. The agent writes a structured proposal into `payload.draft` (`PayloadSelfWritePaths: ["draft.*"]`). The UI displays a review card, and the human decides whether to apply and save—the agent never mutates production records directly.
- **Why start here:** Minimal moving parts, safe by default, capped via `MaxIterationsPerRun`, and restricted to specific roles via `MJ: AI Agent Permissions`.

**Representative Agent JSON (`metadata/agents/.branding-assistant.json`):**
```json
[
  {
    "primaryKey": {
      "ID": "<uppercase-uuidgen>"
    },
    "fields": {
      "Name": "Website Branding Assistant",
      "CategoryID": "@lookup:MJ: AI Agent Categories.Name=Assistant",
      "Description": "Read-only Loop agent that inspects a public website and writes a proposed branding draft into payload.draft for administrator review.",
      "TypeID": "@lookup:MJ: AI Agent Types.Name=Loop",
      "Status": "Active",
      "InvocationMode": "Top-Level",
      "ModelSelectionMode": "Agent",
      "ArtifactCreationMode": "Never",
      "ExposeAsAction": false,
      "EnableContextCompression": false,
      "InjectNotes": false,
      "InjectExamples": false,
      "PayloadSelfWritePaths": ["draft.*"],
      "MaxIterationsPerRun": 6
    },
    "relatedEntities": {
      "MJ: AI Agent Prompts": [
        {
          "primaryKey": {
            "ID": "<uppercase-uuidgen>"
          },
          "fields": {
            "AgentID": "@parent:ID",
            "PromptID": "@lookup:MJ: AI Prompts.Name=Website Branding Assistant - System Prompt",
            "Purpose": "Inspect website branding signals and draft settings",
            "ExecutionOrder": 1,
            "Status": "Active"
          }
        }
      ],
      "MJ: AI Agent Actions": [
        {
          "primaryKey": {
            "ID": "<uppercase-uuidgen>"
          },
          "fields": {
            "AgentID": "@parent:ID",
            "ActionID": "@lookup:MJ: Actions.Name=Inspect Website Branding",
            "Status": "Active"
          }
        }
      ],
      "MJ: AI Agent Permissions": [
        {
          "primaryKey": {
            "ID": "<uppercase-uuidgen>"
          },
          "fields": {
            "AgentID": "@parent:ID",
            "RoleID": "@lookup:MJ: Roles.Name=Administrator",
            "CanView": true,
            "CanRun": true,
            "CanEdit": false,
            "CanDelete": false
          }
        }
      ]
    }
  }
]
```

**Companion Prompt JSON (`metadata/prompts/.branding-assistant-prompt.json`):**
```json
[
  {
    "primaryKey": {
      "ID": "<uppercase-uuidgen>"
    },
    "fields": {
      "Name": "Website Branding Assistant - System Prompt",
      "TypeID": "@lookup:MJ: AI Prompt Types.Name=Chat",
      "TemplateText": "@file:templates/Website Branding Assistant - System Prompt.template.md",
      "ResponseFormat": "JSON",
      "CategoryID": "@lookup:MJ: AI Prompt Categories.Name=MJ: System",
      "Status": "Active",
      "PromptRole": "System",
      "PromptPosition": "First"
    },
    "relatedEntities": {
      "MJ: AI Prompt Models": [
        {
          "primaryKey": {
            "ID": "<uppercase-uuidgen>"
          },
          "fields": {
            "PromptID": "@parent:ID",
            "ModelID": "@lookup:MJ: AI Models.Name=Gemini 3.1 Pro",
            "VendorID": "@lookup:MJ: AI Vendors.Name=Google",
            "Priority": 1
          }
        },
        {
          "primaryKey": {
            "ID": "<uppercase-uuidgen>"
          },
          "fields": {
            "PromptID": "@parent:ID",
            "ModelID": "@lookup:MJ: AI Models.Name=Gemini 3.5 Flash",
            "VendorID": "@lookup:MJ: AI Vendors.Name=Google",
            "Priority": 2
          }
        }
      ]
    }
  }
]
```
*(Generate each `ID` with `uuidgen | tr a-z A-Z` and omit `sync` blocks in MJ core and Open Apps; see [`metadata/CLAUDE.md`](../metadata/CLAUDE.md). Downstream apps configured for push write-back follow their own repo convention.)*

---

### Pattern 2 — Scoped Domain Agent Powered by AI Skills

**MJ Type:** Stock `Loop` (`DriverClass: null`) + `MJ: AI Agent Search Scopes` + `MJ: AI Agent Skills`  
**Use case:** A workspace or collaboration-space assistant that answers questions, summarizes activity, and runs domain actions without turning into one giant prompt.

- **Key MJ settings:**
  - `IsRestricted: true` + `MJ: AI Agent Permissions` so only authorized roles can invoke it.
  - `SearchScopeAccess: "Assigned"` + an `MJ: AI Agent Search Scopes` link with `Phase: "PreExecution"` (auto-grounds before the loop runs), `"AgentInvoked"` (searches on demand), or `"Both"`.
  - `AcceptsSkills: "Limited"` + `SkillActivationMode: "Auto"` wired to focused skills (`MJ: AI Agent Skills`) so specialized instructions and tools load only when relevant.

---

### Pattern 3 — Custom-Driver Production Assistant (`Koala` Pattern)

**MJ Type:** `Loop` with custom `DriverClass` (`BaseAgent` subclass) + Sub-Agent + Skills  
**Use case:** High-stakes RAG / knowledge assistant where grounding, citation accuracy, and latency matter more than free-form autonomy.

- **What the custom driver enforces:**
  - **Round cap & single-action gating:** Limits retrieval calls per step and caps total retrieval rounds per turn in code.
  - **Protected corpus:** Retrieved content stays in a server-side per-turn sink and is written onto the payload by server code—never round-tripped through the LLM's own payload mutations. `PayloadSelfWritePaths` allows only small control fields (`Request`, `Plan`, `ModeStep`).
  - **Mandatory composition:** Every terminal step routes to a dedicated Response Sub-Agent (`terminateAfter: true`), so the loop can never bypass grounding or formatting rules.
  - **Modular Skills:** Capabilities (such as sandboxed tabular analysis via `@memberjunction/code-execution`) and multi-turn conversation modes (`ActivationScope: "Conversation"`) attach as Skills instead of separate agents.

---

### Pattern 4 — Hybrid Code-Orchestrated Loop + Grounding Sub-Agent

**MJ Type:** `Loop` (with a Skill) → 1 Composite Action → Typed Code Loop calling Reusable Actions & Sub-Agents  
**Use case:** Generating structured deliverables (such as exam questions, compliance checklists, or reports) that must be strictly grounded in source material.

- **Division of labor:**
  - The top-level **Loop** handles the judgment call: collecting requirements (via `responseForm`) and choosing *which* sub-topics to cover.
  - One **Action** calls a typed TypeScript function that executes a deterministic **Retrieve → Build → Review → Revise** cycle:
    - The Review Sub-Agent returns per-item pass/fail verdicts plus concrete fixes.
    - The Revise step repairs only failed items and drops anything that remains ungrounded.
  - Because the Review step runs through a lightweight Sub-Agent rather than a raw `AIPromptRunner` call, it automatically picks up `MJ: Scoped Prompt Parts` so different tenants or channels can tighten review criteria in metadata without a code deploy.

---

### Pattern 5 — Multi-Agent Batch Orchestrator (Scale Beyond One Context Window)

**MJ Type:** Root orchestrator + bounded parallel fan-out to per-item `Loop` Sub-Agents + Batch Reviewer Sub-Agent  
**Use case:** Analyzing 20–100+ items (e.g., feedback triage, document audits, record enrichment).

- **Why it works:**
  - The caller passes only record IDs; the server derives tenant scope and item details in Step 1.
  - Step 2 fans out with bounded concurrency (e.g., 4-wide) and `continueOnError: true`, so one bad item never fails the whole batch.
  - Each per-item Sub-Agent investigates only its single item and **persists its result to the DB**.
  - Step 3 re-reads compact summaries from the DB, Step 4 runs a single Batch Reviewer Sub-Agent to deduplicate/consolidate, and Step 5 finalizes and accounts for every input item.

---

### Pattern 6 — Shipped Examples to Study in This Repo

Every built-in agent in [`metadata/agents/`](../metadata/agents/) is a live reference you can inspect directly (see [Built-In AI Agents Guide](BUILT_IN_AGENTS_GUIDE.md) for the full catalog):

| Built-In MJ Agent | Metadata File | Type | What to Study It For |
|---|---|---|---|
| **Sage** | [`.sage-agent.json`](../metadata/agents/.sage-agent.json) | `Loop` | Lightweight ambient concierge that triages chat and delegates work to specialist agents or `TaskGraph` plans (`nextStep.type = 'Tasks'`). |
| **Research Agent** | [`.research-agent.json`](../metadata/agents/.research-agent.json) | `Loop` + Sub-Agents | Multi-source specialist hierarchy (`Database`, `Web`, `File`, `KB` researchers + `Research Report Writer`) with `PayloadSelfWritePaths` and `AgentTypePromptParams`. |
| **Query Builder** | [`.query-builder-agent.json`](../metadata/agents/.query-builder-agent.json) | `Loop` | Structured payload contract (`PayloadSelfWritePaths`), schema-exploration Actions for validated parameterized SQL queries, and typed `MJ: User Views` Actions (`Create User View`, `Update User View`, `List User Views`) with FLS/RLS enforcement and dry-run `RunView` validation. |
| **User Onboarding Flow Agent** | [`.user-onboarding-agent.json`](../metadata/agents/.user-onboarding-agent.json) | `Flow` | Deterministic step-by-step `Flow` agent for multi-step admin provisioning. |
| **Voice Co-Agent** | [`.voice-co-agent.json`](../metadata/agents/.voice-co-agent.json) | `Realtime` | Low-latency voice sidecar delegating heavier actions to a target agent. |
| **Minimal Prompt Demo** | [`.agents.json`](../metadata/agents/.agents.json) | `Loop` | Shows `AgentTypePromptParams` trimming optional Loop prompt docs to cut token overhead. |

---

## 5. Practical Tips & Hard-Won Gotchas

### Architecture & Extension Points
1. **Start with stock `Loop` (`DriverClass: null`).** MJ's built-in Loop runner already handles tool calling, sub-agents, skills, payload tracking, and retries. Before subclassing `BaseAgent`, check MJ's narrower extension points in [Agent Builder & Extension Guide](AGENT_BUILDER_EXTENSION_GUIDE.md): pluggable `BaseAgent<Seam>Helper` seams (13 helpers such as `prompt`, `payload`, `skills`, `compaction`) and custom `BaseAgentStepHandler` steps.
2. **Don't force pure code pipelines into a `Flow` sub-agent.** If a multi-step sequence is deterministic internal code with no human step, wait step, or visual graph requirement, write a typed TypeScript function and expose it through one Action. You keep compile-time types, share the exact logic with REST/GraphQL callers, and still get per-step `MJ: Action Execution Logs` for inner actions.
3. **Split investigation from composition on knowledge/RAG agents.** Letting one prompt both hunt through noisy search chunks and write polished prose degrades both jobs. Gather evidence in the Loop, then hand off to a dedicated Response Sub-Agent.
4. **Watch payload handling in parallel `ForEach` loops.** In `AgentIterationHelper`, every parallel iteration starts from the same `initialPayload` snapshot. When `ApplyForEachResultsSequentially` replays them, iterations merge incrementally **only** if you define explicit array-fold output mappings (e.g., `{"itemResult": "items[]"}`); otherwise, later iterations overwrite earlier payloads. For large multi-item batches, persist each item's result to the DB inside the sub-agent and re-read in the next step.
5. **Scoped prompt parts inject automatically through `BaseAgent`, not bare `AIPromptRunner`.** MJ invokes `InjectScopedPromptParts` inside `BaseAgent`'s setup helper (`AgentRunSetupHelper`). A bare `AIPromptRunner.ExecutePrompt()` call does not inject `MJ: Scoped Prompt Parts` automatically (you would have to assemble them manually with `PromptComponentResolver.AssembleMessages`). Wrapping a prompt in a thin Sub-Agent gives you scoped overrides automatically.

### Actions & Registration
6. **Keep Actions thin; don't call Action-from-Action in normal server code.** Put reusable logic in a TypeScript service class. The Action only reads params (match trimmed, case-insensitive names), calls the service, and returns `{ Success: false, ResultCode, Message }` instead of throwing uncaught errors.
7. **Prevent `@RegisterClass` tree-shaking.** Bundlers drop unreferenced `@RegisterClass(BaseAction, ...)` and `@RegisterClass(BaseAgent, ...)` classes unless they are imported or captured in regenerated class-registration manifests (`mj codegen manifest`).
8. **Action parameter names are unique per Action.** `ActionParam` enforces `UNIQUE ([Name], [ActionID])`. If a parameter is both read as input and written as output, define **one** row with `"Type": "Both"` (`Input` | `Output` | `Both`)—never two rows with the same name.
9. **Keep `context` serializable.** Loop and sub-agent runs serialize step `InputData`. If middleware or a resolver attaches a non-serializable object (like a database connection pool) onto `context`, strip it before passing context into sub-agents to avoid circular JSON errors.

### Security & Guardrails
10. **Lock down `PayloadSelfWritePaths` and run limits.** Explicitly allow-list only the payload keys the model should edit (e.g., `["draft.*"]`), and set `MaxIterationsPerRun` (plus `MaxCostPerRun`, `MaxTokensPerRun`, `MaxTimePerRun` where appropriate — or configure them through `IAgentConfiguration`). Write server-owned data and retrieved corpuses in code.
11. **Always pass `contextUser` and enforce access server-side.** Never let the LLM or client supply a tenant/org ID to widen scope. If `contextUser` is unknown on the server, fail closed.
12. **Know the GraphQL `RunAction` gate.** Agents and skills invoke the action engine directly, while non-Owner GraphQL `RunAction` callers require an `MJ: Action Authorizations` row for one of their roles—or `static override readonly AuthorizesCaller = true` on the concrete `BaseAction` subclass (not inherited; only set it when the action checks caller authorization itself before any read or write).
13. **Prompts never replace permissions.** Use prompts to *prefer* a source or guide tone; use `MJ: Entity Permissions`, RLS/FLS, Search Scopes, and `MJ: AI Agent Permissions` to restrict data or tools.

### Prompts, Token Hygiene & Interactive Forms
14. **Trim unused Loop prompt sections with `AgentTypePromptParams`.** Turning off unused flags—such as `includeForEachDocs`, `includeWhileDocs`, `includeResponseFormDocs`, `includeCommandDocs`, `includePipelineDocs`, `includeScratchpadDocs`, `includeMessageExpansionDocs`, `includeConversationToolsDocs`, `includeMemoryWritesDocs`—cuts input tokens and stops the model from trying features your agent doesn't use.
15. **Match model tier to the step, and always configure a fallback.** Use fast models for routing, keyword extraction, and classification; save larger models for complex synthesis or drafting. Always set a `Priority: 2` fallback model in `MJ: AI Prompt Models`.
16. **Know `mj-dynamic-form` (`responseForm`) quirks before designing interactive menus:**
    - Put choice `options` **inside** the `type` object (`"type": { "type": "buttongroup", "options": [...] }`), not at the question root.
    - In multi-question forms, `DynamicFormComponent` (`FooterChoiceQuestion`) moves the **last** `buttongroup` or `radio` question into the footer to replace the Submit button—use `dropdown` for earlier choice questions if you don't want them promoted to the footer.
    - Always provide a `"placeholder"` string on `text`/`email`/`textarea` questions so the rendered input doesn't bind an undefined placeholder.

### Metadata Sync & Testing
17. **Validate metadata before pushing and match your repo's UUID rule.** Always run `mj sync validate --dir=metadata` before `mj sync push`. Use native JSON arrays/objects in metadata files (not escaped JSON strings), and follow [`metadata/CLAUDE.md`](../metadata/CLAUDE.md) for UUIDs and `sync` blocks.
18. **Measure on real runs before calling it done.** Test happy paths, empty search results, error paths, and multi-turn follow-ups. Inspect `MJ: AI Agent Run Steps`, `MJ: AI Prompt Runs`, and `MJ: Action Execution Logs` to verify actual latency, cost, and grounding rather than judging from prompt prose alone.

---

## 6. Related Guides & Package References

- [Built-In AI Agents Guide](BUILT_IN_AGENTS_GUIDE.md) — Catalog and architecture of MJ's shipped agents
- [Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md) — Personal assistant architecture, work surfaces, and governance
- [MJ Docs, Comments & Quick Notes Guide](MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md) — Agents collaborating on documents, comments, and quick notes
- [Docs, Slides & Sheets Architecture Guide](DOCS_SLIDES_SHEETS_ARCHITECTURE.md) — Shared artifact architecture for agent-editable docs, decks, and sheets
- [Anchored Conversations & Record Comments Guide](ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md) — Anchored threads, typed record comments, and field suggestions
- [Agent Builder & Extension Guide](AGENT_BUILDER_EXTENSION_GUIDE.md) — `BaseAgent` helper seams, step handlers, and extension recipes
- [Agent Administrator Guide](AGENT_ADMINISTRATOR_GUIDE.md) — Configuration cascade, security seams, watchdog, and operational troubleshooting
- [Agent Skills & Plan Mode Guide](AGENT_SKILLS_AND_PLAN_MODE_GUIDE.md) — AI Skills, activation scopes, and Plan Mode
- [Agent Permissions & Inheritance Guide](AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md) — Role permissions, prototype inheritance, and user policies
- [Agent Prompt Caching Guide](AGENT_PROMPT_CACHING_GUIDE.md) — Prefix caching and latency/cost optimization for Loop agents
- [AI Usage and Cost Analytics Guide](AI_USAGE_AND_COST_ANALYTICS_GUIDE.md) — Monitoring token spend, run costs, and per-agent usage metrics
- [User Routines Guide](USER_ROUTINES_GUIDE.md) — Scheduled and event-driven recurring agent runs
- [Always-On Agent Harness & Core Primitives Plan](ALWAYS_ON_AGENT_HARNESS_AND_CORE_PRIMITIVES_PLAN.md) — Long-running harness primitives and safety architecture
- [Workflows and Task Graphs Guide](WORKFLOW_AND_TASK_GRAPH_GUIDE.md) — Flow agents and durable Task Graphs
- [Agent Authoring via MCP Guide](AGENT_AUTHORING_VIA_MCP_GUIDE.md) — Authoring and testing agents from external MCP clients
- [Agent Memory Guide](AGENT_MEMORY_GUIDE.md) — Agent notes, examples, and Memory Manager
- [Real-Time Co-Agents Guide](REALTIME_CO_AGENTS_GUIDE.md) & [External Agent Harness Guide](AGENT_HARNESS_GUIDE.md) — Voice co-agents and CLI harness agents
- [`@memberjunction/ai-agents` README](../packages/AI/Agents/README.md) — Core package architecture and runtime reference
- [`@memberjunction/ai-mcp-server` README](../packages/AI/MCPServer/README.md) — Exposing agents and actions over MCP
- [`@memberjunction/ai-a2a-server` README](../packages/AI/A2AServer/README.md) — Agent-to-Agent (A2A) server integration
