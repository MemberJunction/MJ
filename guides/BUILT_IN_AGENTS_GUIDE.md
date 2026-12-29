# MemberJunction Built-In AI Agents Guide

MemberJunction ships with a rich catalog of built-in AI agents spanning conversational orchestration, autonomous personal coordination, deep research, query and form authoring, agent/skill engineering, and system operations.

**Canonical Guides:** [Building AI Agents Guide](BUILDING_AI_AGENTS_GUIDE.md) · [Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md) · [Agent End-User Guide](AGENT_END_USER_GUIDE.md) · [Agent Administrator Guide](AGENT_ADMINISTRATOR_GUIDE.md) · [Agent Builder & Extension Guide](AGENT_BUILDER_EXTENSION_GUIDE.md) · [BaseAgent Rebase Map](BASE_AGENT_REBASE_MAP.md).

---

## 1. Architectural Overview & Agent Taxonomy

All built-in MemberJunction agents run on the unified `@memberjunction/ai-agents` runtime (`BaseAgent`), inheriting:
- **User Identity Ceiling (`contextUser`)**: Every agent execution—whether interactive, scheduled (`UserRoutineDispatcherDriver` / `AgentScheduledJobDriver`), durable task graph (`TaskGraphOrchestrator`), or sub-agent delegation—executes under the originating user's security principal (`MJ: Users`), enforcing Entity Permissions, Row-Level Security (RLS), Field-Level Security (FLS), and scoped knowledge retrieval.
- **Per-User Policy Narrowing (`MJ: AI Agent User Policies`)**: Users can further narrow any agent's permissions below their own ceiling via `AgentUserPolicyEngine`, including custom RLS filters, FLS hidden/read-only field masks, action approval gates, and time-of-day / day-of-week execution windows.
- **3-Tier Wake Gate (`MJ: User Routines`)**: Self-scheduling agents register `RoutineType = 'AgentWake'` routines evaluated by `WakeGateEvaluator` (Tier 0 durable watermarks & unchanged-hash skip, Tier 1 `SafeExpressionEvaluator`, Tier 2 `AIDecisionRunner`, Tier 3 `AIPromptRunner`).

```mermaid
flowchart TB
    subgraph UserFacing["User-Facing Orchestrators"]
        Sage["Sage<br/>(Ambient Workspace Concierge)"]
        CoS["Chief of Staff<br/>(Personal Always-On Coordinator)"]
        VoiceCo["Voice Co-Agent<br/>(Realtime Voice Sidecar)"]
    end

    subgraph DomainSpecialists["Research & Analytics Specialists"]
        Research["Research Agent<br/>(DB + Web + Files + KB + Report Writer)"]
        QueryBuilder["Query Builder<br/>(Strategist + SQL Author)"]
        Knowledge["Knowledge Agent<br/>(Scoped Enterprise Search)"]
        Infographic["Infographic Agent<br/>(SVG & Visual Briefs)"]
    end

    subgraph BuilderAgents["Application & Platform Builders"]
        FormBuilder["Form Builder<br/>(Designer + Deterministic Builder)"]
        DBDesigner["Database Designer<br/>(Schema & Migration Architect)"]
        AgentMgr["Agent Manager<br/>(Planning + Architect + Builder)"]
        Codesmith["Codesmith / ActionSmith / SkillSmith"]
    end

    subgraph SystemOps["Governance, Memory & Lifecycle"]
        WorkflowPlanner["Workflow Planner<br/>(Multi-Agent Task Graph Planner)"]
        MemoryMgr["Memory Manager<br/>(Notes & Examples Extraction)"]
        RubricEval["Rubric Architect & Evaluator"]
        Onboarding["User Onboarding Flow Agent"]
    end

    Sage -->|"Single-Task or Multi-Agent Graph"| WorkflowPlanner
    Sage -->|"Delegates Ad-Hoc Requests"| Research
    Sage -->|"Delegates Ad-Hoc Requests"| QueryBuilder
    Sage -->|"Delegates Form Requests"| FormBuilder
    CoS -->|"Delegates Deep Analysis"| Research
    CoS -->|"Delegates SQL/KPI Queries"| QueryBuilder
    CoS -->|"Coordinates Peer CoS"| CoS
```

---

## 2. Catalog of Built-In Agents in MJ Core

| Agent Name | Type | Category | Primary Role & Capabilities |
| :--- | :--- | :--- | :--- |
| **Sage** | Loop | Assistant | Ambient concierge present in every MJ conversation. Answers quick questions, navigates the UI, and delegates specialized work via `nextStep.type = 'Tasks'`. |
| **Chief of Staff** | Loop | Assistant | Personal, self-scheduling agent (`One CoS per user`) that keeps the user's priorities, runs their approvals and wake schedule, writes executive briefings, manages approvals, and coordinates across chat, email, and voice/telephony. |
| **Workflow Planner** | Loop (Sub-Agent of Sage) | Assistant | Designs multi-agent dependency DAGs (`TaskGraph`) using `Find Candidate Agents` and confirms execution plans with the user. |
| **Form Builder** | Loop (`FormBuilderAgent`) | Assistant | Two-stage deterministic orchestrator (`Form Builder - Designer` + `Form Builder - Builder`) that designs, lints, and persists interactive entity forms. |
| **Research Agent** | Loop | Research | Multi-source research orchestrator coordinating `Database Research Agent`, `Web Research Agent`, `File Research Agent`, `KB Research Agent`, and `Research Report Writer`. |
| **Query Builder** | Loop | Data & Analytics | Translates natural-language questions into either validated, parameterized MJ Stored Queries (`MJ: Queries`) or typed interactive Data Explorer views (`MJ: User Views` via `Create User View`, `Update User View`, `List User Views`) using `Query Strategist` and schema exploration tools. |
| **Database Designer** | Loop | Engineering | Assists administrators and developers in designing normalized tables, foreign keys, views, and MemberJunction migrations. |
| **Agent Manager** | Loop | Agent Management | Meta-agent system (`Planning Designer`, `Agent Architect`, `Builder`) for creating and refining MJ AI Agents, Prompts, and Actions. |
| **Codesmith / ActionSmith / SkillSmith** | Loop | Engineering | Specialized builder agents for authoring TypeScript code artifacts, custom MJ Actions, and reusable Agent Skills. |
| **Memory Manager** | Loop / System | Memory | Background service agent that extracts durable `MJ: AI Agent Notes` and `MJ: AI Agent Examples` from completed conversations while preserving Canon-approved notes. Coordinates directly with Step 0 of `Agent Learning: Canon Cycle Workflow`. |
| **Inbox: Message Triage Workflow** | Flow (`Sub-Agent`) | Communication | Org-pluggable 6-step MJ Flow workflow (resolved via `Inbox.TriageWorkflow` setting) showcasing MJ's Smart 3-Tier Intelligence Stack: Load Context → Tier 1 Hard Policies (`MJ: Inbox Rules`) → Tier 2 Fast Smart Decision Model (`AIDecisionRunner` / `Default Decision`) → Tier 3 Automatic General LLM Escalation → Apply Outcomes → Conditional Urgent/VIP Escalation hook. |
| **Agent Learning: Canon Cycle Workflow** | Flow (`Sub-Agent`) | System | Org-pluggable 6-step MJ Flow workflow (resolved via `AgentLearning.CycleWorkflow` setting; scheduled job shipped `Active` with `$0` no-op guards) coordinating Memory Manager Sync → Smart-ON Dreaming (`$1.00` shared cap) → Verify & AI Review → Provisional Expiry → Finalize → Conditional Steward Queue Notification hook. |
| **User Onboarding Flow Agent** | Flow | Administration | Deterministic Flow agent that guides administrators through provisioning new users, roles, and welcome communications. |
| **Rubric Architect & Evaluator** | Loop | Evaluation | Designs evaluation rubrics and scores agent runs for quality assurance. |
| **Voice Co-Agent** | Loop | Realtime | Low-latency voice companion that narrates tool execution and coordinates realtime audio sessions. |

---

## 3. Sage vs. Chief of Staff: Why Two Distinct Personas?

A core architectural principle in MemberJunction is keeping **Sage** and **Chief of Staff** separate:

```mermaid
flowchart LR
    subgraph SageModel["Sage (Workspace Concierge)"]
        S1["Reactive: Runs only when addressed in chat"]
        S2["Shared Persona: Uniform butler behavior across workspace"]
        S3["Stateless Triage: Fast routing & UI navigation"]
    end

    subgraph CoSModel["Chief of Staff (Personal Coordinator)"]
        C1["Always-On: Self-schedules via MJ: User Routines + 3-Tier Wake Gate"]
        C2["Per-User Identity & Policy: Custom name, narrowed RLS/FLS, approval rules"]
        C3["Stateful Workstreams: Owns briefings, reminders, approvals & peer follow-ups"]
    end
```

1. **Sage is the Reactive Concierge**: Sage is lightweight, fast, and stateless across sessions. When a user asks *"Open the Accounts dashboard"* or *"Run a quick web search on Acme Corp"*, Sage handles or delegates it immediately and steps back.
2. **Chief of Staff is the Proactive Personal Coordinator**: Each user has their own Chief of Staff relationship governed by a dedicated `MJ: AI Agent User Policies` row. The Chief of Staff wakes up autonomously on its own schedule or entity-change watermarks, checks what is waiting on the user (approvals, reminders, and any business data an installed skill provides), drafts briefings, and (when permitted) reaches out to colleagues or their Chief of Staff agents.

---

## 4. Chief of Staff Agent: Core and Extensions

> **Full Flagship Guide:** For the executive overview and complete Chief of Staff technical reference — including the durable Primary Thread, inbound email/SMS routing, governed Field Suggestions, opt-in Work Surfaces, proactive `Research Agent` delegation, Strategic Plan divergence monitoring, and Native DB RLS — see the **[MemberJunction Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md)**.

The **Chief of Staff** works on a plain MJ installation with no Open App. Everything it needs lives in **MJ Core**: the agent metadata (`metadata/agents/.chief-of-staff-agent.json`), the **User Policy Engine** (`@memberjunction/ai-agents` + `@memberjunction/ai-core-plus`), the **Chief of Staff Core Actions** (`@memberjunction/core-actions`), the **Calendar / Free-Busy / Preflight Communication Verbs** (`@memberjunction/communication-types`, `@memberjunction/communication-ms-graph`, `@memberjunction/communication-gmail`), the **3-Tier Wake Gate** (`@memberjunction/scheduling-engine`) and the **Chief of Staff application** with its Overview, Approvals & Wakes and Governance pages (`@memberjunction/ng-dashboards`). Core knows nothing about any Open App's entities. Business data such as priorities, objectives and to-dos arrives through extensions.

```mermaid
flowchart TD
    MJ["MJ Core Chief of Staff<br/>• Users (Security Principal)<br/>• AIAgentUserPolicy (Governance, Priorities in InstructionsOverride)<br/>• UserRoutines + 3-Tier WakeGateEvaluator (Briefings, Reminders)<br/>• AIAgentRequests (Approvals Queue)<br/>• CommunicationProvider + AIBridgeAgentIdentity<br/>• Chief of Staff application (Overview, Approvals & Wakes, Governance nav items)"]
    Ext["Extending Open App (for example BizApps Tasks: priorities, objectives and to-dos)<br/>• MJ: AI Skills row granted to the Chief of Staff<br/>• NavItem.* application settings adding its own pages to the Chief of Staff application"]
    Ext --> MJ
```

### Chief of Staff Built-In Core Actions (`@memberjunction/core-actions`)

| Action Name | Purpose & Security Enforcement |
| :--- | :--- |
| **`Configure Agent User Policy`** | Creates or updates the calling user's `MJ: AI Agent User Policies` record (`CoordinationMode`, `EmailChannelMode`, `CalendarChannelMode`, `PhoneChannelMode`, `MessagingChannelMode`, approval gates, and narrowed `EntityAccessRules` / `ActionPolicyRules`, enforced live across CRUD and query actions via `EvaluateEntityAccess` and `MaskRecordFields`). Defaults to the calling agent (`agentRun.AgentID`) when `AgentID` / `AgentName` are omitted so any always-on agent (Chief of Staff, Software Factory, etc.) configures its own policy cleanly. |
| **`Schedule Next Agent Wake`** | Registers or updates a `RoutineType = 'AgentWake'` row in `MJ: User Routines` with `OneShot`, `Adaptive`, or `Recurring` scheduling and a 3-Tier Wake Gate (`WakeConfigurationJSON`, normalizing legacy field aliases such as `TotalChangedRecords` → `totalChangedCount` and `filter` → `extraFilter`). Defaults to the calling agent (`agentRun.AgentID`) when `AgentID` / `AgentName` are omitted. |
| **`Verify My Communication Capabilities`** | Runs the 4-layer Enterprise Mailbox Security Gate (`EnterpriseScopeMode`, `AllowedEmailDomains`, `MJ: AI Bridge Agent Identities` utility mailbox lookup, and live `VerifyMailboxAccess` preflight) so the agent only offers email/calendar capabilities that the admin's enterprise credential actually permits. |
| **`Get My Calendar Events and Availability`** | Hard-pinned to `contextUser.Email`: reads calendar events, checks free/busy intervals, computes optimal meeting times across attendees (`Microsoft Graph`, `Gmail`), and queries external scheduling links and availability (`HubSpot` Meetings API v3, `Calendly` API v2). |
| **`Manage My Calendar Event`** | Hard-pinned to `contextUser.Email` and governed by `CalendarChannelMode` (`Disabled`, `ReadOnly`, `ProposeWithApproval`, `Autonomous`): creates, updates, responds to (`accept`/`tentative`/`decline`), or cancels calendar events, creating an `MJ: AI Agent Requests` approval when required. |
| **`Manage My Email Inbox and Drafts`** | Hard-pinned to `contextUser.Email` (or the agent's registered Utility Mailbox in `SendAsAgent` mode) and governed by `EmailChannelMode`: lists messages, creates drafts (`DraftOnly`), or sends/replies/forwards emails. |
| **`Send Inter-Agent Request`** | Sends a structured coordination message or creates an approval request between two users' always-on agents (`TargetAgentID` / `TargetAgentName`, defaulting to the recipient's Chief of Staff) without crossing user permission ceilings. |
| **`Prepare Outbound Call Brief`** | Validates `PhoneChannelMode`, builds a mandatory AI disclosure greeting, and structures the call objective, fallback plan, and prohibited commitments before any outbound voice call. |

> **Shared Always-On Agent Layer (MJ 6.3+)**: Both the **Approvals & Wakes** and **Governance** pages in `@memberjunction/ng-dashboards` include an **Agent Picker** when multiple always-on agents (such as **Chief of Staff** and **Software Factory**) have policies, routines, or requests for the current user, allowing one unified governance and approvals console across all always-on agents.

**Where a wake's output lands.** `UserRoutineDispatcherDriver` runs each `AgentWake` routine in a conversation of its own, named after the routine (`Chief of Staff — Wake (<workstreamKey>)`), owned by the routine's user and filed under the **Routines** application so it stays out of the default chat list. The run's reply is written there, and the user gets an in-app notification linking to the routine run. The wake does not post into the conversation the user scheduled it from. Four clicks lead to it: the "Routine completed" notification opens the conversation in the Chat app; the Routines app's run history has a "Conversation" button that does the same; and each routine card on the Chief of Staff app's Overview and Approvals & Wakes pages has "Read Briefing" (a slide-in reader on the page) and "Open in Chat". The chat sidebar itself never lists it. The Chief of Staff prompt tells the user this when it schedules a wake, and it does not create new `Recurring` routines on its own: a `OneShot` check-in ends when it has reported.

**Event-driven wakes alongside the schedule.** The cron/adaptive routines above are not the only way a Chief of Staff wakes. `AgentWakeTriggerService` in `@memberjunction/ai-agents` reacts to specific events by writing a `OneShot` `RoutineType = 'AgentWake'` row to `MJ: User Routines` with `NextRunAt = now`, which the 1-minute `UserRoutineDispatcherDriver` sweep picks up — so an event wake lands within about a minute, not at the next scheduled slot. It is still a routine, not a direct agent call, and an existing routine for the same `workstreamKey` keeps whatever 3-Tier Wake Gate it already has. Today the events are:

- An action-created `MJ: AI Agent Requests` row (`Manage My Calendar Event`, `Manage My Email Inbox and Drafts`, `Prepare Outbound Call Brief` approvals) moving from `Requested` to `Approved` / `Rejected` / `Responded` wakes the request owner's agent with the outcome in `resumeState`.
- A new `InterAgent` request from `Send Inter-Agent Request` wakes the target user's Chief of Staff; its later resolution wakes the sender's. Cross-user routine saves automatically elevate to the scheduler's cached system user (`UserCache.Instance.GetSystemUser()`) after validating caller/policy authorization.
- Messages posted in shared `AGENT_CHANNEL` conversations (`MJ: Agent Channels`) wake peer participants via `TriggerWakeOnAgentChannelMessage`, with persistent loop-guard (`ConsecutiveAgentTurns`) and hourly wake caps (`HourlyWakeCount`) that pause runaway channels to `'Paused For Human'` until a human intervenes.
- An inbound email to an `MJ: AI Bridge Agent Identities` utility mailbox from a verified internal user wakes that user's agent via `InboundUtilityMailboxIngestionService` → `RouteInboundUtilityMailboxWake` (supporting both webhook push and 1-minute poll fallback).

Triggers, user scoping, `resumeState` shapes, result codes and a code sample: [Event-Driven Agent Wakes](../packages/AI/Agents/README.md#event-driven-agent-wakes-agentwaketriggerservice) in the `@memberjunction/ai-agents` README.

### What Core Provides

- **Priorities.** The priorities the user names during onboarding are saved in the policy's `InstructionsOverride` through `Configure Agent User Policy`. Core has no business-task entity: `MJ: Tasks` is the workflow engine and never holds to-dos.
- **Reminders are one-shot wakes.** A personal request ("remind me to call Mom on Wednesday") becomes a `OneShot` `AgentWake` routine at that time whose whole reply is the reminder. It shows on the Approvals & Wakes page.
- **Email approval comes before transport.** `Manage My Email Inbox and Drafts` has a `Send` operation for a new outbound email (plus `Reply`/`Forward`; the older names `SendEmail`/`ReplyToMessage`/`ForwardMessage` are accepted). Under `SendAsAgent`/`SendAsUser` with `RequireApprovalForExternalComms`, a sending operation queues the `MJ: AI Agent Requests` approval **before** any mail provider is consulted and returns `APPROVAL_REQUIRED`, so the card appears in the Chief of Staff app even when no provider can reach the mailbox yet. On the approval-resolution wake the agent calls the action again with `ConfirmedApprovalRequestID`; only then is the provider resolved and the mailbox gate checked, and a failure there (`NO_EMAIL_PROVIDER`, a gate code) is reported to the user as undeliverable. `DraftOnly` never raises an approval: the draft is the user's to send.
- **Wake Now runs out of schedule.** The "Wake Now" button calls the `Run User Routine Now` action, which hands the routine to the dispatcher's manual-run path: no claim, no wake gate, so a one-shot (a reminder) keeps its scheduled time and a recurring routine keeps its cadence. Setting `NextRunAt` to now instead would make the dispatcher claim the routine and spend a one-shot. The caller must own the routine; bookkeeping runs as the scheduler's system user, the target as the owner. A one-shot that has fired shows as **Fired** on the Approvals & Wakes page (the dispatcher disables it, which is "done", not "broken") and sits behind a "Show fired" toggle.
- **Role grants.** A regular user (the `UI` role only) needs Create + Update on `MJ: AI Agent User Policies` and `MJ: AI Agent Requests`, or onboarding cannot save their policy and no approval request can be raised for them. The grants ship as metadata (`metadata/entity-permissions/.chief-of-staff-permissions.json`, pushed with `mj sync push`); server-side entity subclasses keep both rows private to their user (`MJAIAgentUserPolicyEntityServer`, `MJAIAgentRequestEntityServer`): a non-Owner user can only save their own policy and only create or resolve requests that are for them. Cross-user paths such as Send Inter-Agent Request still need an Owner or system context. If the save does fail, the prompt tells the agent to say so and never to claim the preferences were kept in memory.

### Extending the Chief of Staff

An Open App extends the core agent in two places, without core knowing about it:

1. **The agent, through a skill.** The app ships an `MJ: AI Skills` row whose `Instructions` explain its entities (for example People, objectives, assignments and to-dos), plus any actions it needs, and grants it to the Chief of Staff through `MJ: AI Agent Skills`. The Chief of Staff has `AcceptsSkills = 'All'` and `SkillActivationMode = 'Auto'`, so it activates a skill whose `ActivationMode = 'Auto'` when a request needs it. The core prompt tells the agent to use an active skill for business data and to say plainly when none is installed.
2. **The Chief of Staff application, through nav items.** The app's metadata adds `MJ: Application Settings` rows scoped to the Chief of Staff application, each named `NavItem.<unique key>` (for example `NavItem.bizapps-tasks.chief-of-staff`) with one nav item as JSON in `Value`: `Label`, `Icon`, `ResourceType: "Custom"`, the `DriverClass` of a `BaseResourceComponent` its client package registers, and an optional `Sequence` (the core pages are 10, 20 and 30; an item without one goes last). `BaseApplication.GetNavItems()` merges these settings into every application's nav bar, so the mechanism is not specific to the Chief of Staff. Each page is a normal resource component: it loads its own data, publishes its own agent context and reloads itself. The app's teardown deletes its setting rows, which removes the pages. An extension cannot add cards to the core Overview page.

Open Apps extend the Chief of Staff strictly through **typed domain actions** bound to skills (zero raw SQL or generic CRUD, enforced by the `agent-skill-governance` repo standard) and optional `Briefing`-role actions (`AISkillAction.Role = 'Briefing'`, `ExposeToModel = 0`) that `Assemble My Briefing` runs in parallel in a single call. For example:
- **BizApps Tasks** (`bizapps-tasks`) ships `Chief of Staff Tasks & To-dos`, `Work reports`, and `Chief of Staff Meetings & Transcripts`, plus offered rhythm templates (`tasks-daily-triage`, `tasks-weekly-review`, `daily-15five`).
- **BizApps Planning** (`bizapps-planning`) ships `Strategic Plan & OKRs` (bundling `Strategic Planning Coach` as a sub-agent under the Chief of Staff's policy ceiling), `Huddles`, and `Planning Administration`, plus offered planning rhythm templates.

### Personal Agent Instances & Prototype Inheritance

`Chief of Staff` ships with `InstantiationMode = 'Required'` (and `Research Agent` / `Query Builder` ship with `InstantiationMode = 'Optional'`). Instead of sharing one unpersonalized global Chief of Staff row, each user instantiates one or more personal derived instances (`BaseAgentID → Chief of Staff`, e.g., **Pepper** as primary executive partner and **Cato** as a secondary Socratic advisor) via the **My Agents** left rail, the **Personalize** modal, or conversational onboarding (`Manage My Agent Instance`).

Derived instances inherit prompts, actions, sub-agents, Open App skills, and rhythm templates **live** from their `BaseAgentID` ancestor chain while keeping private per-instance memories (`AIAgentNote`), independent `AIAgentUserPolicy` governance (clamped by ancestor ceilings), custom icons/avatars, and unified text + Realtime voice personas (`AIAgentPersona.StyleOverride`).

See the full architecture, 2×2 RBAC matrix, SQL RLS rules, and server guard specification in **[Agent Permissions & Inheritance Guide](./AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md)**.

---

## 5. Query Builder Agent & User View Actions

The **Query Builder** agent ([`.query-builder-agent.json`](../metadata/agents/.query-builder-agent.json)) handles both analytical SQL queries and interactive single-entity Data Explorer views. Its `Query Strategist` sub-agent evaluates each request against the **`MJ: User View` vs. `MJ: Query` decision matrix**:

| Signal | Use **`MJ: User View`** | Use **`MJ: Query`** |
| :--- | :--- | :--- |
| **Entities involved** | Single entity (no multi-table `JOIN`s required) | Two or more entities requiring `JOIN`s or CTEs |
| **Aggregations & analytics** | None — filtered/sorted list, cards, timeline, map, calendar, cluster, or tag cloud | `COUNT`, `SUM`, `AVG`, `MIN`, `MAX`, `GROUP BY`, `HAVING`, window functions, or computed metrics |
| **User workflow** | Saved Data Explorer view to reopen, sort, edit inline, or share | Analytical dataset, chartable summary, or composable query (`{{query:"..."}}`) |

### Typed User View Actions (`@memberjunction/core-actions`)

Rather than granting raw `Create Record` access on `MJ: User Views`, **Query Builder** persists and discovers views exclusively through three registered actions ([`.user-views-actions.json`](../metadata/actions/.user-views-actions.json), exported from [`packages/Actions/CoreActions/src/custom/views/`](../packages/Actions/CoreActions/src/custom/views/README.md)):

| Action Name | Class | Behavior & Security Enforcement |
| :--- | :--- | :--- |
| **`Create User View`** | `CreateUserViewAction` | Validates inputs and FLS/RLS, pins `UserID = ContextUser.ID`, probes compiled filter/sort/base-view SQL with a single-row dry-run `RunView` before `.Save()`, and emits Data Explorer navigation outputs. |
| **`Update User View`** | `UpdateUserViewAction` | Enforces `UI: Own Rows by UserID` ownership (`UUIDsEqual(view.UserID, ContextUser.ID)`), validates updated columns/filters/sort/display state against FLS, probes via dry-run `RunView`, and persists changes. |
| **`List User Views`** | `ListUserViewsAction` | Queries accessible own and shared views (`EntityName`/`EntityID`, `IncludeShared`, `SearchText`, `MaxRows` capped at `500`), enforces `EntityInfo` read access, and scrubs FLS-denied fields from returned `Columns`, `SortState`, and `FilterState` DTOs. |

All three actions declare `AuthorizesCaller = true`, extend `BaseUserViewAction`, and enforce a six-stage server-side validation pipeline:

1. **Caller & Provider Isolation:** Requires an authenticated `params.ContextUser.ID` and threads `params.Provider` (falling back to `Metadata.Provider`) through metadata lookups and `RunView` execution.
2. **Entity & Row-Level Permissions:** Checks `MJ: User Views` `CanCreate`/`CanUpdate`/`CanRead` and target entity `CanRead`, and restricts mutations to rows owned by `ContextUser`.
3. **Owner-Only `CustomWhereClause`:** Permits `CustomWhereClause = true` or raw SQL `WhereClause` predicates only when `ContextUser.Type` is `'Owner'`; all other callers use structured `FilterStateJson` or `SmartFilterPrompt`.
4. **Field-Level Security (`GetDeniedReadFields` & Policy Masks):** Collects role-level denied read fields (`EntityInfo.GetDeniedReadFields(contextUser)`) plus active agent policy `deniedFieldPatterns` (`TypedActionPolicyGuard`), rejects denied fields in `Columns`, `SortBy`, `FilterStateJson`, `DisplayStateJson` (including `DisplayState.alternateBaseView` usability validation), and `WhereClause`, and scrubs denied fields from default column sets and `List User Views` projections.
5. **Read-Only Policy Ceiling:** When `ToolPolicy` is `'read-only'` or `AgentUserPolicyEngine.Instance.IsActiveExecutingAgentReadOnly()` is true, `Create User View` and `Update User View` refuse `.Save()`, return `ResultCode: 'POLICY_DENIED'`, and emit a sanitized `DraftViewSpec` output parameter.
6. **Mandatory Dry-Run `RunView` & Navigation Outputs:** Executes a `MaxRows: 1` dry-run `RunView` against the compiled filter, `OrderBy`, and `AlternateBaseView` before calling `.Save()` (aborting with `ResultCode: 'INVALID_FILTER'` on failure). Successful mutations emit `ViewID`, `ViewName`, `EntityName`, `ViewTypeName`, `SampleTotalRowCount`, `DeepLinkUrl` (`/app/data-explorer?entity=...&viewId=...`), `DirectViewUrl` (`/resource/view/...`), and `OpenResourceCommand`.

See [Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md), [Filter Builder & Evaluation](FILTER_BUILDER_AND_EVALUATION.md), and [Alternate Base Views Guide](ALTERNATE_BASE_VIEWS_GUIDE.md) for the underlying filter compilation, FLS, and base-view contracts.

---

## Related Guides & Package References

- [Building AI Agents Guide](BUILDING_AI_AGENTS_GUIDE.md) — Designing and structuring custom agents
- [Agent Administrator Guide](AGENT_ADMINISTRATOR_GUIDE.md) — Security seams, configuration cascade, and governance
- [Agent Builder & Extension Guide](AGENT_BUILDER_EXTENSION_GUIDE.md) — Extending `BaseAgent` and custom step handlers
- [Agent Permissions & Inheritance Guide](AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md) — Role permissions and prototype inheritance
- [Chief of Staff Guide](CHIEF_OF_STAFF_GUIDE.md) — Full guide to the Chief of Staff agent
- [Chief of Staff Primary Thread & Work Surfaces Guide](CHIEF_OF_STAFF_WORK_SURFACES_AND_HOME_THREAD_GUIDE.md) — Work surfaces, inbound channels, and primary thread architecture
- [User Routines Guide](USER_ROUTINES_GUIDE.md) — Scheduled and recurring agent runs
- [`@memberjunction/ai-agents` README](../packages/AI/Agents/README.md) — Core agent runtime
- [`@memberjunction/ai-agent-manager` README](../packages/AI/AgentManager/README.md) — Agent management and lifecycle services
- [`@memberjunction/ai-agents-client` README](../packages/AI/AgentsClient/README.md) — Client-side agent execution and streaming helpers

