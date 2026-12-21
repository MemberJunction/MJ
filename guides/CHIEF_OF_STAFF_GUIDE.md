# MemberJunction Chief of Staff Guide

> **Explore the interactive executive showcase:** [docs.memberjunction.org/v6/chief-of-staff](https://docs.memberjunction.org/v6/chief-of-staff/) — a live-screenshot walkthrough following a CEO and their personalized Chief of Staff across Strategic Planning, WBS/Gantt/Kanban execution, multi-email SMS escalation, and strategic drift detection (source: [`docs-site/public/chief-of-staff/`](../docs-site/public/chief-of-staff/)).

**Your personal, always-on executive partner built natively into MemberJunction — combining one continuous relationship across every channel you work in with enterprise-grade privacy, human-in-the-loop governance, and database-enforced security.**

This guide is organized into two seamless halves:

- **[Part I — Executive & Business Overview](#part-i--executive--business-overview)** — Written for executives, team leaders, business analysts, and workspace owners. No technical background required.
- **[Part II — Technical Architecture & Reference](#part-ii--technical-architecture--reference)** — Complete engineering, security, schema, and operations reference verified directly against MemberJunction's core packages and metadata.

---

## Part I — Executive & Business Overview

### 1. Why a Chief of Staff — Beyond Stateless Chat

Most AI assistants behave like a revolving door of temporary contractors. Every time you open a new chat window, you start from scratch: re-explaining your quarterly priorities, pasting notes from yesterday's leadership call, reminding the tool who owns which initiative, and copying outputs back into your real systems by hand.

Executives, operators, and busy team leads do not need another blank text box. They need a **Chief of Staff** — a dedicated personal aide who:

- **Remembers continuity across days, weeks, and quarters** rather than forgetting everything when a browser tab closes.
- **Meets you where you actually work** — in MemberJunction Explorer, over email, by text message (SMS) between flights, or through morning briefings and calendar alerts.
- **Watches the background quietly** across the meetings, emails, calendars, and chat channels you explicitly choose to share, separating true signal from everyday noise.
- **Never acts behind your back** — every autonomous behavior starts turned off or in draft/proposal mode, bounded by your personal rules, your company's permissions, and clear spend caps.

In MemberJunction, **Sage** remains your fast, reactive workspace concierge for quick questions and navigation. **Chief of Staff** is your persistent personal counterpart: one dedicated, personalized agent instance per person (named whatever you prefer — *Pepper*, *Atlas*, *Cato*, *Maya*, or your own choice), operating strictly under your identity and permissions.

---

### 2. What Chief of Staff Does for You

#### One Durable Primary Thread Everywhere

Instead of scattering updates across dozens of disconnected threads, your Chief of Staff maintains **one durable Primary Thread** that holds your ongoing working relationship:

- **Every channel flows into one place:** Ask a question in Explorer before a board meeting, text a quick follow-up from the airport, forward a key email to your agent address, or review a scheduled morning briefing — all of it lands coherently in one private timeline.
- **Clear provenance on every turn:** Every item in your Primary Thread carries a visual source badge (direct chat, scheduled briefing, inbound email, SMS, phone call, observed work activity, or peer-agent coordination), so you always know *where* an update came from and never mistake external chatter for your own instructions.
- **Focused deep dives without clutter:** Optional private side conversations (such as reflective coaching notes or dedicated peer-agent threads) stay neatly organized without drowning out your daily briefing stream.

#### Meetings, Transcripts & Self-Maintaining Tasks

Meetings generate decisions, commitments, and shifting dates — and usually leave someone stuck doing manual CRM and task cleanup afterward. Chief of Staff closes that loop cleanly:

- **Private-by-default capture & note drafting:** Transcripts and drafted meeting notes belong strictly to the session owner and start **Private**. Nothing is shared with teammates, spaces, or administrators unless you explicitly choose to share it.
- **Actionable extraction with evidence:** After a call, Chief of Staff identifies decisions made, follow-up owners, and records that need updating — anchored directly to the exact moment in the transcript that justified each change.
- **Governed Field Suggestions (Review, Auto-Apply, or Undo):** Rather than silently overwriting your tasks or business records, Chief of Staff proposes structured **Field Suggestions** grouped by meeting or email. You can accept or reject an entire group in one click, undo an accepted change if needed, or optionally opt into policy-bounded auto-apply for low-risk updates to your own tasks above a confidence threshold you set.

#### Connected Work Surfaces — Privacy First

With your explicit opt-in (and only after your organization enables the connector), Chief of Staff can maintain passive background awareness across your **Microsoft 365 Mail**, **Gmail**, **Microsoft 365 Calendar**, **Google Calendar**, **Slack**, and **Microsoft Teams**:

- **Safe-by-default opt-in & enterprise rollout controls:** Every work surface starts **off** for the organization (`IsEnabledForOrg = 0`) and **off** for every individual user (`IsEnabled = 0`, `IncludeDirectMessages = 0`). Users connect their own account, pick the exact Slack or Teams channels to follow, toggle direct messages on a completely separate switch (off by default), and exclude sensitive senders, folders, labels, or private items. For enterprise rollouts, workspace administrators (`Owner`) may invoke the **`WorkSurface.AdminSetOptIn`** Remote Operation (acting user resolved strictly from the request's `contextUser`; note that because `Authorize()` checks `User.Type === 'Owner'`, API keys issued to `Owner` accounts can call this operation unless restricted by API key scopes, and its error responses distinguish opted-out vs eligible rows for administrators), which (a) records a visible user-facing notice on "What Is Followed" naming who enabled it and when (`AdminOptedInByUserID`/`AdminOptedInAt`), (b) writes a durable `MJ: Audit Logs` entry (`Work Surface Admin Opt-In`), (c) enforces permanent sticky user opt-out (`UserOptedOutAt` — once a user turns a surface off, the preference row cannot be deleted to clear the marker and admins cannot re-enable it over their choice, returning `ERR_USER_OPTED_OUT_STICKY`; system-initiated disconnects such as expired tokens do not stamp `UserOptedOutAt`), (d) keeps direct messages strictly per-person only and prevents admins from pre-selecting channels on create (`ERR_ADMIN_CANNOT_PRESELECT_CHANNELS`), weakening owner exclusions, or widening existing channel lists, and (e) grants administrators zero direct read access to `MJ: Work Activities` or to another person's `MJ: User Work Surface Preferences` row (exclusion lists and channel selections stay private).
- **References and short summaries only — never raw private bodies:** MemberJunction extracts a brief working summary in memory (verifying injected summarizers do not echo raw body text verbatim) and discards the raw message body before anything is saved. At the application layer, only you can see your own observed work activity — workspace administrators have no application-level view into your private activity log, and database views `vwWorkActivities` and `vwUserWorkSurfacePreferences` revoke `SELECT` from `cdp_Developer`, `cdp_Integration`, and `PUBLIC` (removing `Developer` and `Integration` `EntityPermission` rows so future CodeGen runs preserve the restriction). Because `cdp_UI` retains database view `SELECT` privileges for the application tier, per-user row isolation for `cdp_UI` logins is enforced by the application layer unless native database RLS (`rlsEnforcement.mode = 'sensitive'` or `'all'`) is enabled. Record Changes tracking (`TrackRecordChanges = 0`) is disabled on both `MJ: Work Activities` and `MJ: User Work Surface Preferences` so observed summaries are never copied into shared `MJ: Record Changes`.
- **One-stop account & permission controls:** Manage personal accounts and org connectors in the dedicated **My Connected Accounts** app (where regular users see only their personal **My Accounts** tab with a `+ Connect Account` wizard and `Access & Bindings` drawer, while authorized `Developer`/`Owner` admins see the **Organization Connectors** tab). Also check `ChiefOfStaffFollowedSurfaces` ("What Is Followed") for connected account status, your daily budget cap (bounded by the organization ceiling; note that the default metadata-only summarizer and deterministic attention evaluator report `$0` cost, while LLM-backed summarizers charge against per-surface and per-user daily caps), and your recent observed summaries, with confirmation-gated disconnect controls routed through `WorkSurface.DisconnectPreference` and `WorkSurface.DisconnectConnectedAccount` (`DisconnectUserConnectedAccounts`, which revokes upstream tokens before atomically deleting vault tokens/bindings/activities and disabling bound preferences). Turning off a single surface disables its `MJ: User Work Surface Preferences` row and deletes its `MJ: Work Activities` rows while keeping your connected account's OAuth tokens active for any other surfaces sharing that account; disconnecting a connected account deletes its OAuth tokens, bindings, and `MJ: Work Activities` and disables all preferences bound to it. Previously surfaced Primary Thread notes are kept by default as your history (with an explicit opt-in checkbox/flag `DeleteHomeThreadNotes`, restricted to the owning user or `System`, if you also want those Primary Thread notes removed). Toggling direct messages off, deselecting a channel, or adding an exclusion retroactively purges matching `MJ: Work Activities` rows.

#### Proactive Helpful Delegation

Great human Chiefs of Staff do not just take notes — they notice the unanswered question that came up during a meeting and come back with the numbers before you have to ask twice.

Suppose during a strategy call someone asks: *"How big is the US association market and roughly how many employees work at associations?"*

- **Recognizes genuine research opportunities:** Chief of Staff distinguishes real executive research questions (market sizing, workforce and industry statistics, competitive landscapes, benchmarks, regulatory requirements) from routine meeting logistics.
- **Proposes first by default:** Out of the box, proactive research runs in **Propose** mode — Chief of Staff posts a concise, one-click proposal in your Primary Thread showing the exact question heard, the meeting or thread it came from, and the estimated cost, spending zero dollars until you click approve.
- **Optional bounded auto-research:** If you explicitly opt into **Auto Within Bounds**, Chief of Staff dispatches MemberJunction's read-only **Research Agent** inside strict per-run and daily cost caps (tracking previously investigated questions so the same topic is never researched twice). When the research finishes, a concise, source-cited executive brief — complete with headline numbers, clickable citations, and actual cost — arrives directly in your Primary Thread. If any cap would be exceeded, it degrades safely back to a one-click proposal.

#### Strategic Alignment & Divergence Monitoring

Day-to-day urgency quietly pulls teams away from quarterly strategy. Over multi-day and multi-week windows, Chief of Staff compares your stated **Strategic Plan priorities** against actual execution signals — tasks, meeting decisions, and observed work activity — and surfaces clear, evidence-backed alerts when reality drifts from intent:

- **Neglected top priorities:** Highlights top-ranked strategic goals that have seen zero recorded execution activity.
- **Under-invested priorities:** Flags when actual effort share lags your target plan allocation beyond warning thresholds.
- **Unaligned effort drift:** Calls out when a disproportionate share of recent team effort is going toward work disconnected from any stated priority.
- **Repeated milestone slips & unaddressed blockers:** Surfaces deliverables whose dates keep slipping and active blockers stalling a priority, paired with owners, dates, meeting excerpts, and concrete executive options (rebalance capacity, unblock an owner, cut scope, or formally reprioritize).

#### Personalization, Rhythms & Peer Coordination

- **Make it yours:** During conversational onboarding — or anytime later — you pick your Chief of Staff's name, icon, voice persona, communication style (*Crisp Executive*, *Direct & Witty*, *Warm Coach*, *Socratic Challenger*, or your own), and standing instructions. You can even keep multiple personal instances (for example, *Pepper* as your day-to-day executive operator and *Cato* as a dedicated devil's-advocate strategist).
- **Predictable rhythms on your schedule:** Opt into recurring check-ins — such as a daily calendar conflict check, weekday task triage, weekly OKR pace review, pre-huddle briefs, mid-quarter strategic checkpoints, or a private biweekly career growth review. Chief of Staff never silently enables a recurring rhythm without your confirmation.
- **Peer & sibling coordination:** When your policy allows it, your Chief of Staff can send structured follow-ups to a colleague's Chief of Staff or open a shared, observable **Agent Channel** so multiple agents collaborate transparently in one thread you can watch — or pause and step into — at any time.

#### Governance, Trust & Safe-by-Default Control

Trust is designed into the foundation rather than bolted on afterward:

| Trust Principle | How It Works for You |
|---|---|
| **Your Permissions Are the Ceiling** | Chief of Staff acts strictly as *you*. It can never read a record, open a private meeting note, or view a report that you are not personally authorized to access. |
| **Narrow-Only Personal Controls** | Through **My Agents**, you can further restrict your Chief of Staff below your own permissions — choosing **Observer**, **Coordinator**, or **Autonomous** mode, requiring approval before external emails or calendar edits, and capping daily spend. An agent can never widen its own rules. |
| **Safe by Default Everywhere** | Email defaults to drafts only, calendar edits default to approval required, phone calls start disabled, work surfaces start disabled, field suggestions stay pending for human review, and proactive research defaults to one-click proposals. |
| **External Content Is Never an Order** | Emails, chat messages, and calendar invites from third parties are strictly isolated as untrusted data. An external message can trigger an awareness note in your Primary Thread, never an unauthorized action. |
| **Private-by-Default Data Isolation** | Personal primary threads, transcripts, meeting notes, connected account credentials, and observed work activities are isolated to their owner at the application layer — and can also be enforced directly inside the database when your organization enables Native Row-Level Security. |

---

### 3. How It All Fits Together

```mermaid
flowchart LR
    subgraph Signals["External Signals & Channels"]
        S1["Direct Chat, Email & SMS"]
        S2["Meetings & Transcripts"]
        S3["Mail, Calendar, Slack & Teams (Opt-In)"]
        S4["Strategic Plans & App Skills"]
    end

    subgraph Guard["Per-User Policy & Privacy Boundary"]
        G1["Your Permissions & Personal Rules"]
        G2["Summary-Only Capture & Untrusted-Data Isolation"]
    end

    subgraph CoS["Chief of Staff"]
        C1["Durable Private Primary Thread"]
        C2["Briefings, Rhythms & Calendar Guard"]
        C3["Background Awareness & Strategic Alignment"]
        C4["Proactive Research Triage"]
    end

    subgraph Specialists["Read-Only Specialist Assistants"]
        R1["Research Agent (Web & Multi-Source)"]
        R2["Query Builder (Governed Analytics)"]
    end

    subgraph Outputs["Governed Executive Outputs"]
        O1["Morning Briefings & Research Briefs"]
        O2["Private Meeting Notes & Field Suggestions"]
        O3["Approvals Queue & Divergence Alerts"]
        O4["Peer & Sibling Agent Channels"]
    end

    S1 --> G1
    S2 --> G1
    S3 --> G2
    S4 --> G1
    G1 --> CoS
    G2 --> CoS
    C4 --> R1
    C2 --> R2
    R1 --> C1
    R2 --> C1
    CoS --> Outputs
```

---

### 4. Navigate This Guide & Companion Guides

Jump straight to the section that matches your role:

| Audience | Recommended Sections in This Guide |
|---|---|
| **Executives & Business Analysts** | [Part I — Executive & Business Overview](#part-i--executive--business-overview) · [The My Agents Explorer Experience](#6-the-my-agents-explorer-experience) · [Safe-by-Default Configuration & Rollout Playbook](#14-safe-by-default-configuration--rollout-playbook) |
| **Workspace & Operations Admins** | [The My Agents Explorer Experience](#6-the-my-agents-explorer-experience) · [Offered Rhythms & Scheduled Wakes](#54-offered-rhythms--scheduled-wakes) · [Work Surfaces & Observed Work Activity](#10-work-surfaces--observed-work-activity) · [Safe-by-Default Configuration & Rollout Playbook](#14-safe-by-default-configuration--rollout-playbook) |
| **AI & Agent Engineers** | [Agent Definition, Personal Instances & Extensibility](#5-agent-definition-personal-instances--extensibility) · [Primary Thread & Inbound Communication Channels](#7-primary-thread--inbound-communication-channels) · [Governed Field Suggestions](#8-governed-field-suggestions) · [Proactive Research Delegation & Strategic Alignment Monitoring](#11-proactive-research-delegation--strategic-alignment-monitoring) |
| **Security & Database Architects** | [Security, Privacy & Native Row-Level Security](#12-security-privacy--native-row-level-security) · [Prompt-Injection Boundary & Attention Pass](#104-prompt-injection-boundary--attention-pass) · [Linked Research Agent & Tainted-Run Sandboxing](#111-linked-research-agent--tainted-run-sandboxing) · [Core Schema & Package Reference](#13-core-schema--package-reference) |

#### Companion MemberJunction Guides

- **[User Connected Accounts & OAuth Architecture Guide](USER_CONNECTED_ACCOUNTS_GUIDE.md)** — Flagship reference for metadata-driven `MJ: User Connected Account Types`, OAuth2 PKCE + API Key/PAT flows, encrypted `MJ: User Connected Account Tokens`, fail-closed polymorphic `MJ: User Connected Account Bindings`, `EvaluateConnectedAccountAccess` scope intersection, Redis clustering requirements, delegated provider execution, and the **My Connected Accounts** Explorer app.
- **[Notetaker, Transcript & Meeting Provider Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md)** — How meeting audio capture, transcription, structured meeting notes, conferencing connections, personal account credentials, and automatic audio cleanup work across MemberJunction.
- **[Native Database Row-Level Security (RLS) Guide](NATIVE_RLS_GUIDE.md)** — How MemberJunction enforces per-user privacy and ownership directly inside SQL Server and PostgreSQL databases.
- **[Canon & Semantic Graphs Guide](CANON_AND_SEMANTIC_GRAPHS_GUIDE.md)** — How enterprise knowledge indexing and permission-aware search power fast, grounded answers.
- **[Built-In AI Agents Guide](BUILT_IN_AGENTS_GUIDE.md)** — Overview of all built-in MemberJunction agents, how Sage and Chief of Staff complement one another, and how scheduled or event-driven wakes work.
- **[Agent Instances, Multi-Level Prototype Inheritance & Permissions Guide](AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md)** — How personal and team agent instances inherit capabilities from templates while maintaining private ownership and strict permission ceilings.
- **[Agent Memory Guide](AGENT_MEMORY_GUIDE.md)** — How agents remember durable facts and examples over time while keeping memory clean and properly scoped.
- **[External Agent Harness Guide](AGENT_HARNESS_GUIDE.md)** — How external reasoning engines run safely inside MemberJunction's permissions, approval, and audit boundaries.
- **[Agent End-User Guide](AGENT_END_USER_GUIDE.md)** — Everyday business-user workflows across MemberJunction Explorer chat, My Agents, skills, and approval plans.
- **[Agent Administrator Guide](AGENT_ADMINISTRATOR_GUIDE.md)** — Operational guide for administrators configuring, governing, and monitoring agents across an organization.
- **[Anchored Conversations, Typed Record Comments & Field Suggestions Guide](ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md)** — Deep dive into record-linked discussions, structured record comments, field-level visibility rules, and review drawers.
- **[User Routines Guide](USER_ROUTINES_GUIDE.md)** — How user-owned scheduled routines and monitoring alerts run reliably on a personal schedule.

---

## Part II — Technical Architecture & Reference

**Read this section before customizing Chief of Staff metadata, integrating with a user's primary thread, routing inbound email/SMS/chat messages, proposing `MJ: Field Suggestions`, adding a work-surface driver, or auditing Chief of Staff security boundaries.**

### 5. Agent Definition, Personal Instances & Extensibility

#### 5.1 Core Agent Configuration & Sub-Agents

Chief of Staff is defined in core metadata ([`metadata/agents/.chief-of-staff-agent.json`](../metadata/agents/.chief-of-staff-agent.json)) with its system prompt in [`metadata/prompts/templates/chief-of-staff/chief-of-staff.template.md`](../metadata/prompts/templates/chief-of-staff/chief-of-staff.template.md). It runs natively on plain MJ Core with zero compile-time dependency on any Open App.

| Property | Shipped Value | Architectural Significance |
|---|---|---|
| **Agent Type / Category** | `Loop` / `Assistant` | Runs on `BaseAgent` loop runtime with scratchpad, variable refs, `ForEach`, task graphs, and handoff enabled. |
| **Instantiation Mode** | `Required` | Users instantiate one or more personal derived instances (`BaseAgentID → Chief of Staff`) rather than sharing a single unpersonalized global row. |
| **Skill Gate** | `AcceptsSkills = 'Limited'`, `SkillActivationMode = 'Auto'` | Only explicitly granted core and Open App skills are visible; auto-activatable skills activate on demand. |
| **Core Granted Skills** | `Web Research`, `Data Visualization`, `Document Builder` | Plus the core opt-in `Growth Coach` skill (`RequestedOnly`, writing `Start / Stop / Continue` notes to a private `ParentID` side conversation). |
| **Modalities** | Text, Audio, Image (Input & Output) | Unified across Explorer chat, Realtime voice sessions, and multimodal briefings. |
| **Model Configurations** | `Draft` (`Fast`), `Standard` *(default)*, `High` (`High Power`) | Allows routines and users to match reasoning depth to task complexity. |
| **Client Tools** | `NavigateToApp`, `NavigateToRecord` | Enables deep-link navigation inside MJ Explorer. |
| **Memory & Reranking** | `InjectNotes = true` (max 15, `Relevant`), `InjectExamples = true` (max 5, `Semantic`), `rerank-v5.0-fast` | Keeps long-lived user context crisp without bloating prompt windows. |

##### Linked Specialist Sub-Agents (`MJ: AI Agent Relationships`)

Chief of Staff holds **zero raw SQL or generic database CRUD actions** (`Get Record`, `Create Record`, `Update Record`, `Delete Record`, and `Run Ad-hoc Query` are intentionally excluded). Complex analytics and deep research delegate through `nextStep.type = 'Sub-Agent'` (never `Handoff`), inheriting Chief of Staff's active user policy ceiling (`policyCeilingAgentIDs`):

| Sub-Agent | `SubAgentContextPaths` | When Chief of Staff Delegates |
|---|---|---|
| **`Query Builder`** | `["*"]` | Complex cross-entity analytical or aggregate SQL questions not answered by typed skill actions or `Scoped Search`. Runs read-only under `contextUser` RLS/FLS and active policy ceilings. |
| **`Research Agent`** | `["researchRequest", "researchTopic", "researchContext"]` | Comprehensive, multi-source executive research (market sizing, competitive intelligence, workforce/industry statistics, regulatory reviews). Quick single-fact lookups stay on Chief of Staff via `Web Search` or `Scoped Search`. |

#### 5.2 Personal Derived Instances & Prototype Inheritance

Because `InstantiationMode = 'Required'`, each user creates one or more personal instances derived from `Chief of Staff` via conversational onboarding (`Manage My Agent Instance`), the **My Agents** left rail, or the **Personalize** modal:

- **Live prototype inheritance:** Derived instances inherit prompts, actions, sub-agents, Open App skills, client tools, modalities, and rhythm templates live from their `BaseAgentID` ancestor chain.
- **Per-instance personalization:** Each instance carries its own name (e.g., *Pepper*, *Atlas*, *Friday*, *Maya*, *Cato*), icon, voice persona (`Sage`, `Nova`, `Onyx`, `Coral`, `Verse`, `Alloy`), personality preset (`Direct & Witty`, `Touch Sarcastic & Funny`, `Crisp Executive`, `Warm Coach`, `Socratic Challenger`), stacked `AdditionalInstructions`, and private `MJ: AI Agent Notes`.
- **Audience-Aware Tone Guardrail:** Personal wit, warmth, or informality applies 1:1 with the owner; external emails, calendar invites, and cross-user peer Agent Channels remain professional unless explicitly instructed otherwise.
- **Strictest-wins ceilings:** Derived instances carry their own `MJ: AI Agent User Policies` row clamped by ancestor ceilings. See [Agent Instances, Multi-Level Prototype Inheritance & Permissions Guide](AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md).

#### 5.3 Core Typed Actions & Single-Call Briefings

Chief of Staff ships with **26 active typed actions** in `@memberjunction/core-actions`, organized by capability domain (24 of which are also wired into `TypeConfiguration.realtime.directActions` for low-latency voice execution):

| Domain | Active Core Actions | Key Runtime Guarantees |
|---|---|---|
| **Context & Briefings** | `Get My Agent Context`, `Assemble My Briefing` | `Assemble My Briefing` deterministically fans out in parallel across all `Briefing`-role actions (`AISkillAction.Role IN ('Briefing', 'Both')`) on the user's active permitted skills and merges them with pending approvals, active routines, open/paused Agent Channels, and open suggestions. |
| **Personalization & Governance** | `Manage My Agent Instance`, `Configure Agent User Policy`, `Verify My Communication Capabilities` | `Configure Agent User Policy` enforces narrow-only updates; `Verify My Communication Capabilities` runs the 4-layer Enterprise Mailbox Security Gate (`EnterpriseScopeMode`, `AllowedEmailDomains`, `MJ: AI Bridge Agent Identities`, and live `VerifyMailboxAccess` preflight). |
| **Wakes, Routines & Approvals** | `Schedule Next Agent Wake`, `Cancel Agent Wake`, `List My Agent Routines`, `Get Routine Run Results`, `List My Pending Approvals` | One-shot reminders run as `ScheduleMode = 'OneShot'`. Creating a new `Recurring` routine during an agent run requires a server-verified approved `MJ: AI Agent Requests` record (`ConfirmedApprovalRequestID`). |
| **Offered Rhythms & Suggestions** | `List Available Rhythms`, `Enable Agent Rhythm`, `Manage Agent Suggestions` | `List Available Rhythms` excludes previously declined templates; `Enable Agent Rhythm` requires `ConfirmedApprovalRequestID`; `Manage Agent Suggestions` tracks `RecordOffer` and `Respond` (`Accepted` / `Declined` / `Expired`) so declined suggestions are never re-offered. |
| **Calendar, Email & Telephony** | `Get My Calendar Events and Availability`, `Manage My Calendar Event`, `Manage My Email Inbox and Drafts`, `Prepare Outbound Call Brief` | Calendar and inbox actions are hard-pinned server-side to `contextUser.Email` (or the registered utility mailbox in `SendAsAgent` mode). Outbound email queues `APPROVAL_REQUIRED` before checking providers when approval is required; telephony requires `Prepare Outbound Call Brief` and mandatory AI disclosure. |
| **People & Peer Coordination** | `Find Colleague`, `Send Inter-Agent Request`, `Open Agent Channel`, `Reply In Agent Channel`, `Get Agent Channel` | Supports both cross-user colleague coordination (`TargetUserID` / `TargetUserIDs`, gated by `CoordinationMode`) and same-user sibling agent sparring (`TargetAgentName` / `TargetAgentID`). Agent Channels enforce persistent loop-guards (`ConsecutiveAgentTurns`, `HourlyWakeCount`) and pause to `'Paused For Human'` on runaway exchanges. |
| **Search, Research & Visuals** | `Scoped Search`, `Web Search`, `Find Candidate Agents`, `Create Mermaid Diagram` | Permission-filtered enterprise search, quick web lookups, agent discovery, and visual diagram generation. |

#### 5.4 Offered Rhythms & Scheduled Wakes

Twelve built-in rhythm templates ship in [`metadata/rhythm-templates/.chief-of-staff-rhythm-templates.json`](../metadata/rhythm-templates/.chief-of-staff-rhythm-templates.json) — all strictly opt-in (never auto-enabled silently):

| Workstream Key | Rhythm Name | Default Schedule | Tier |
|---|---|---|---|
| `capability-review` | Monthly Capability & Rhythm Review | `0 9 1 * *` | Standard |
| `calendar-daily-review` | Daily Calendar Guard & Conflict Check | `15 7 * * 1-5` | Fast |
| `calendar-weekly-review` | Weekly Calendar Lookahead & Focus Protection | `0 15 * * 5` | Standard |
| `tasks-daily-triage` | Daily Tasks Triage | `30 7 * * 1-5` | Fast |
| `planning-huddle-prep` | Huddle Prep & Top-of-Mind Brief | `30 8 * * 1-5` | Fast |
| `daily-15five` | Daily 15Five Work Report | `0 17 * * 1-5` | Fast |
| `tasks-weekly-review` | Weekly Tasks Review | `0 15 * * 5` | Standard |
| `planning-weekly-okr-review` | Weekly OKR & Priority Review | `0 8 * * 1` | Standard |
| `planning-period-close` | Period Closeout & Rollover Prep | `0 9 * * 1,4` | Standard |
| `planning-midquarter-checkpoint` | Mid-Quarter Strategic Checkpoint | `0 9 * * 1-5` | High Power |
| `growth-coaching` | Growth Coaching & Career Development Review *(Skill: `Growth Coach`)* | `0 10 1,15 * *` | High Power |
| `project-risk-review` | Project Risk & Delivery Assessment | `0 9 * * 3` | High Power |

**Scheduled vs. Event-Driven Wakes:**
- Scheduled routines run via `UserRoutineDispatcherDriver` using the 3-Tier Wake Gate (`WakeGateEvaluator`) and execute strictly as the owning user (`contextUser`).
- Event-driven wakes (`AgentWakeTriggerService`) enqueue an immediate `OneShot` `AgentWake` row on `MJ: User Routines` when an approval resolves, an `InterAgent` request arrives, a peer posts to an `MJ: Agent Channels` thread, or a verified inbound communication arrives. Multiple concurrent events coalesce into `_wakeContext.resumeState.pendingEvents`.
- Manual **"Wake Now"** runs via `Run User Routine Now` without claiming or spending a one-shot schedule or disrupting a recurring cadence.

#### 5.5 Extending Chief of Staff via Open App Skills

Open Apps extend Chief of Staff cleanly without coupling MJ Core to domain tables:

1. **Typed Domain Skills (`MJ: AI Skills` + `MJ: AI Agent Skills`):** An app publishes domain skills with typed actions (no raw SQL or generic CRUD) and optional `Briefing`-role actions (`AISkillAction.Role = 'Briefing'`, `ExposeToModel = 0`) that `Assemble My Briefing` executes in parallel. For example, Tasks apps contribute task/meeting skills and Planning apps contribute OKR, Huddle, and strategic coaching skills.
2. **Application Nav Items (`MJ: Application Settings`):** Apps register `NavItem.<unique-key>` JSON settings scoped to the `My Agents` application (`metadata/applications/.chief-of-staff-application.json`), merging domain dashboards directly into the Chief of Staff navigation bar via `BaseApplication.GetNavItems()`.

---

### 6. The My Agents Explorer Experience

The **My Agents** application ([`metadata/applications/.chief-of-staff-application.json`](../metadata/applications/.chief-of-staff-application.json), implemented in `packages/Angular/Explorer/dashboards/src/ChiefOfStaff/`) ships with **three default navigation items** (`DefaultNavItems`) and **two additional registered `BaseResourceComponent` views** that hosts or app-level `NavItem.*` settings can expose, complemented by the dedicated **My Connected Accounts** Explorer app (`metadata/applications/.my-connected-accounts-application.json`, `ConnectedAccountsResource` in `packages/Angular/Explorer/dashboards/src/ConnectedAccounts/` — see [User Connected Accounts & OAuth Architecture Guide](USER_CONNECTED_ACCOUNTS_GUIDE.md)):

#### Shipped Default Navigation Pages (`DefaultNavItems`)

| Explorer Nav Item | `DriverClass` (`BaseResourceComponent`) | Capabilities |
|---|---|---|
| **Overview** | `ChiefOfStaffOverview` *(aliases: `ChiefOfStaffDashboard`, `ChiefOfStaffResource`)* | Unified pending approvals, recent wake briefings (with slide-in reader and "Open in Chat"), and active coordination summary across personal and shared agents. |
| **Agents** | `ChiefOfStaffGovernance` | Master-detail console with a searchable left rail partitioned into `My Agents` (owned derived instances) and `Shared` (shared derived + catalog agents). Right pane includes hero quick actions (`Make Default Chat Agent`, `Make Primary`, `Personalize` / `+ Create My Own Instance`) and **5 sub-tabs**: **Approvals & Wakes**, **Persona & Instructions**, **Governance Policy** (`MJ: AI Agent User Policies` editor with ancestor ceiling banner and `InstructionsOverride` size check), **Connected Accounts** (`mj-agent-connected-accounts-panel` for binding personal connected accounts and narrowing `AllowedScopesJSON` per agent), and **Sharing** (`MJ: AI Agent Permissions`). |
| **Agent Channels** | `ChiefOfStaffAgentChannels` | Live observer and intervention console for shared multi-agent coordination threads (`MJ: Agent Channels`), including resuming `'Paused For Human'` channels. |

#### Additional Registered Resource Components (`@memberjunction/ng-dashboards`)

These components are registered with `@RegisterClass(BaseResourceComponent, ...)` in `@memberjunction/ng-dashboards` (not wired into `DefaultNavItems` out of the box) so deployments can embed them directly or add them via `MJ: Application Settings` (`NavItem.*`):

| Component View | `DriverClass` (`BaseResourceComponent`) | Capabilities |
|---|---|---|
| **Approvals & Wakes** | `ChiefOfStaffApprovals` | Standalone approvals queue and routine/wake manager with Agent Picker, Wake Now, and Fired one-shot toggle (the same capabilities are also embedded in the **Agents** workspace's **Approvals & Wakes** sub-tab). |
| **What Is Followed** | `ChiefOfStaffFollowedSurfaces` | Strictly owner-scoped transparency view displaying: (1) `MJ: User Connected Accounts` with one-click Disconnect, (2) `MJ: Work Surface Types` + `MJ: User Work Surface Preferences` opt-in switches, selected channels, DM toggle, exclusions, and daily USD caps, and (3) latest `MJ: Work Activities` summaries with Dismiss and Delete actions. Exposes only read/search/refresh client tools to co-agents so enabling surfaces, disconnecting accounts, or deleting activity stay strictly human-driven. |

---

### 7. Primary Thread & Inbound Communication Channels

```mermaid
flowchart LR
    subgraph External["External User Channels & Work Surfaces"]
        INB["Inbound Messages (Email, SMS, Messaging)"]
        MAIL["Mail & Calendar (Microsoft Graph, Gmail, Google Calendar)"]
        CHAT["Chat Platforms (Slack, Microsoft Teams)"]
    end

    subgraph Security["Per-User OAuth, Policy & Prompt-Injection Boundary"]
        SENDER["InboundSenderResolverRegistry + RouteInboundCommsMessageWakeImpl"]
        DRV["BaseWorkSurfaceSource Drivers (Summary-Only, Never Raw Bodies)"]
        OBS["MJ: Work Activities (IsObservedContent = 1, Owner-Only RLS)"]
    end

    subgraph Synthesis["Chief of Staff Primary Thread & Suggestions"]
        ATT["RunWorkActivityAttentionPass (SanitizeObservedTextForHomeThread)"]
        PRIMARY["User Primary Thread (MJ: Conversations, Owner-Only RLS)"]
        SUGG["MJ: Field Suggestions (Propose -> Review / Undo)"]
    end

    INB --> SENDER --> PRIMARY
    MAIL --> DRV --> OBS
    CHAT --> DRV --> OBS
    OBS --> ATT --> PRIMARY
    PRIMARY --> SUGG
```

#### 7.1 Primary Conversation Lifecycle & Source Provenance

> **Schema & API Compatibility Note:** In the UI, prompts, and documentation, each user's designated per-agent conversation is called the **Primary Conversation** (or **Primary Thread**). To preserve schema and wire backwards compatibility under MJ's Publish-Then-No-Breaking-Changes policy, the underlying database column (`MJ: AI Agent User Policies.HomeConversationID`), GraphQL operations (`GetHomeConversation` / `ResolveOrCreateHomeConversation` / `SetHomeConversation`), Remote Operation option (`DeleteHomeThreadNotes`), and TypeScript helper symbols (`HomeConversationService`, etc.) retain their original identifiers.

- **Canonical pointer (`MJ: AI Agent User Policies.HomeConversationID`):** Each user's primary thread is a standard `MJ: Conversations` record (supporting `AnchorType` for record-anchored discussions where needed) owned by that user (`UserID`) and managed server-side by `HomeConversationService` (`ResolveOrCreateHomeConversation`, `SetHomeConversation`, `GetHomeConversation`, `HomeConversationAccessError` in `packages/AI/Agents/src/HomeConversationService.ts`).
- **Concurrency & ownership guarantees:**
  - Serializes per-process `(user, agent)` primary-thread writes via an in-process lock backed by `GetGlobalObjectStore()`, combined with fresh DB reads and orphan cleanup for multi-instance safety.
  - Non-Owner callers may only read, resolve, or update their own `HomeConversationID`, and any target conversation must belong to `userId` and not be archived.
  - **Fail-closed consent preservation:** Resolving a primary conversation never creates an `Active` / `Autonomous` policy row. When no policy exists yet, `ResolveOrCreateHomeConversation` creates or reuses a `Global` `CHAT` conversation pinned to `agentId` without granting autonomous wakes; explicit `SetHomeConversation` persists the pointer on a non-granting `Status = 'Paused'` / `Observer` / all-channels-`Disabled` row until explicit onboarding/opt-in.
- **Message provenance (`MJ: Conversation Detail Source Types`):** Every `MJ: Conversation Details` turn carries an optional `SourceTypeID` and paired polymorphic source link (`SourceEntityID` + `SourceRecordID`, enforced all-or-nothing by `CK_ConversationDetail_SourcePair`). Built-in source codes (`BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS`) include `ROUTINE`, `WAKE`, `EMAIL`, `SMS`, `PHONE`, `AGENT_CHANNEL`, `INTER_AGENT`, `SLACK`, `TEAMS`, `WHATSAPP`, `WEBHOOK`, `SYSTEM`, and `OBSERVED_WORK_ACTIVITY` — keeping external/background turns cleanly distinguishable from direct user prompts.

#### 7.2 Inbound Communication Routing & Policy Gating

Inbound channels (email, SMS, and messaging webhooks) pass through an identity, sender-verification, and policy pipeline before waking an agent (`packages/AI/Agents/src/InboundCommsSenderResolver.ts`, `InboundCommsWakeRouter.ts`, `turn-source-provenance.ts`):

1. **Sender Resolution (`InboundSenderResolverRegistry`):**
   - `EmailInboundSenderResolver` and `SmsInboundSenderResolver` resolve the external sender address to an active MemberJunction `UserInfo` using verified channel identities (never trusting unverified display names).
   - For public email webhooks (`requireSenderAuth: true`), provider SPF/DKIM/DMARC verification (`senderAuthVerified === true`) is required to earn `verified_owner` trust.
   - Unknown or unverified senders are rejected fail-closed before any agent run starts (`UNVERIFIED_EXTERNAL_SENDER`) unless `allowUntrustedRouting: true` is enabled on a dedicated owner identity — in which case the turn is stamped strictly as `senderTrustLevel: 'untrusted_external'` with an untrusted-sender warning banner (`untrustedSenderBoundaryWarning`) in the wake payload so external message content is clearly separated from owner instructions (additional runtime untrusted-sender action gating and inbound communication log/endpoint entity-server hardening for `F14`–`F18` remains pending follow-up work).
2. **Per-User Channel Policy (`MJ: AI Agent User Policy Communication Channels`):**
   - Resolved via `LoadAndResolveEffectiveChannelPolicy` (`@memberjunction/ai-core-plus`). Each user explicitly enables which inbound channels may wake their agent and with what reply scope. All inbound channels ship disabled by default.
3. **Wake Routing (`RouteInboundCommsMessageWakeImpl`) & Turn Provenance (`ApplyTurnSourceProvenanceToRun`):**
   - Validates active `MJ: Communication Subscriptions` and user policy rules (`CheckActivePolicyForAgentAndUser`), resolves the user's primary personal agent instance and durable Primary Thread (`ResolveOrCreateHomeConversation`), stamps `SourceTypeID` (`EMAIL` / `SMS`) and `turnSourceTypeId` / `turnSourceTypeName`, and enqueues an immediate wake under the resolved owner's identity (`contextUser`).
4. **Outbound Replies (`ReplyToInboundMessageAction` — `'Reply To Inbound Message'`):**
   - Enforces `AuthorizesCaller = true`, verifies caller read access to a `Direction = 'Receiving'` inbound log, checks active `MJ: AI Bridge Agent Identities` ownership, enforces normalized channel policy modes (`Disabled`, `Receive Only`, `Draft Only`, `Reply With Approval` with single-use SHA-256-bound `MJ: AI Agent Requests`, `Reply Autonomous`), checks SMS CTIA `STOP` suppressions (`IsEndpointSuppressedForChannel`), and sends replies strictly back over the inbound log's provider and thread.

---

### 8. Governed Field Suggestions

Agents and background workflows propose structured updates to existing entity records without silently mutating business data through **`MJ: Field Suggestions`** (an IS-A child of `MJ: Comments` anchored to a target entity record and field).

#### 8.1 Lifecycle, Evidence Lineage & Auto-Apply Policy

- **Status transitions:** `Pending` (`Outcome = null`) → `Accepted` | `Auto Applied` | `Rejected` | `Superseded`, with reversible undo (`Accepted` | `Auto Applied` → `Undone`) restoring the recorded prior value when the target field has not drifted since application (note: undo verifies the loaded target field value and saves inside `BeginEntityTransaction()` under default `READ COMMITTED` isolation without a row lock or conditional `WHERE` predicate, leaving a narrow read-then-save concurrency window). Direct client writes to server-managed lifecycle columns and IS-A `TransactionVariable` writes across the `FieldSuggestion -> Comment -> Conversation` chain (`FindTransactionVariableFieldInISAChain`) are rejected fail-closed.
- **Authorization (`R5` — Update permission, not owner-only; no agent self-accept):** Accepting, rejecting, or undoing a field suggestion is permitted for **any human user with `Update` permission on the target record and target field** (subject to entity `AllowUpdateAPI`, `EntityPermissionType.Update`, target-record RLS, and target-field FLS — it is not restricted solely to the record owner). At the action layer (`AcceptFieldSuggestionAction`, `AcceptSuggestionGroupAction`), invocations with an active executing agent context (`AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()` or `params.Context?.AgentID`) are refused fail-closed with `AGENT_ACCEPT_FORBIDDEN`. At the entity server layer (`MJFieldSuggestionEntityServer.validateOutcomeTransition`), updating an existing `Pending` row (`prevOutcome === null`) to `'Accepted'` is likewise refused—even under `System`—when `GetActiveExecutingAgentID()` is set in async context (though `System` creates with an initial `Outcome` or direct entity saves outside an executing-agent ALS scope are not blocked by that check). Autonomous writes must instead satisfy the user's auto-apply policy as `'Auto Applied'`.
- **Evidence binding:** Every suggestion can link directly to an authorized, readable source record (`EvidenceEntityID`, `EvidenceRecordID` checked via `UserCanReadLinkedRecord`, paired `CHECK` constraint `CK_FieldSuggestion_EvidencePair`) and a strictly positional `EvidencePassageRef` (`IsValidEvidencePassageRef` — segment IDs, character/byte offsets, line/cell ranges, timecode ranges, or UUIDs — max `128` chars, `<= 4` segments, never copied source text or free prose).
- **Server-stamped atomic grouping:** Related changes from one meeting or email share a server-stamped immutable `SuggestionGroupID` (`RunWithTrustedSuggestionGroup`, `'new'` group minting, or verified append to an existing open group owned by the caller on the same record) so users can accept or reject the entire batch in one transaction; direct untrusted client saves cannot supply arbitrary `SuggestionGroupID` values.
- **Staleness protection (`FieldSuggestionPostSaveHook` / `EnsureFieldSuggestionPostSaveHookRegistered`):** Registered globally in `@memberjunction/core-entities-server`, detecting direct manual edits to a target field and superseding stale pending suggestions rather than allowing an old suggestion to clobber a human update.
- **Deterministic Auto-Apply Guardrails (`FieldSuggestionAutoApplyPolicy.ts` in `@memberjunction/ai-core-plus`):**
  - `EvaluateFieldSuggestionAutoApplyPolicy` enforces strict fail-closed criteria before any suggestion may auto-apply: `AutoApplyOwnTaskSuggestions === true`, server-verified target record ownership (via assignee precedence `AssignedToUserID`/`AssigneeUserID` over `OwnerUserID`/`UserID`), semantic `changeType` (e.g., `Status`, `DueDate`, `Complete`, `Priority`) matching both an explicit rule in `AutoApplyAllowedChangeTypes` (with optional `entityNames` glob scoping) and the target `FieldName` (`DoesFieldNameMatchAutoApplyChangeType`), and a **server-verified** confidence score (`RunWithTrustedSuggestionConfidence`, setting `confidenceVerified: true`) meeting or exceeding the finite `[0, 1]` effective threshold (`rule.minConfidence` or `AutoApplyConfidenceThreshold`). **Auto-apply fails closed whenever confidence provenance is absent or unverified; no production server-side confidence producer calls `RunWithTrustedSuggestionConfidence` yet, so agent-generated suggestions currently remain `Pending` for human review.**
  - Monetary `AutoApproveAmountThreshold` is **never** consulted or reused for field suggestion auto-apply.
  - **Non-widening guarantee (`DetectAutoApplyAndMailboxPolicyWidening`, `IntersectAutoApplyAllowedChangeTypes`):** An executing agent can **never** self-enable `AutoApplyOwnTaskSuggestions`, lower the effective confidence threshold, add entries to `AutoApplyAllowedChangeTypes`, widen `entityNames`, or self-enable `MonitorOwnMailbox` / `MonitorAgentMailbox`.

#### 8.2 Field Suggestion Core Actions

| Action Name | Class (`@memberjunction/core-actions`) | Purpose |
|---|---|---|
| `Suggest Field Change` | `SuggestFieldChangeAction` | Creates a `Pending` `MJ: Field Suggestions` row (with optional server-minted/verified `SuggestionGroupID` and positional evidence reference) after verifying caller read/update access on the target entity and field; auto-apply fails closed without a server-verified confidence producer (none is wired in production yet, so suggestions remain `Pending`). |
| `Accept Field Suggestion` | `AcceptFieldSuggestionAction` | Applies the suggested value to the target record for any human user with `Update` permission on the target record and field (refusing active executing agent context with `AGENT_ACCEPT_FORBIDDEN`) and records the prior value for undo. |
| `Reject Field Suggestion` | `RejectFieldSuggestionAction` | Marks a suggestion `Rejected` for any user with `Update` permission on the target record and field. |
| `Undo Field Suggestion` | `UndoFieldSuggestionAction` | Reverts an `Accepted` or `Auto Applied` suggestion for any user with `Update` permission on the target record and field if the target field still matches the applied value. |
| `Accept Suggestion Group` | `AcceptSuggestionGroupAction` | Atomically accepts all pending suggestions sharing a `SuggestionGroupID` for a human user with `Update` permission on every member (refusing active executing agent context with `AGENT_ACCEPT_FORBIDDEN` and aborting if any sibling is inaccessible). |
| `Reject Suggestion Group` | `RejectSuggestionGroupAction` | Atomically rejects all pending suggestions sharing a `SuggestionGroupID` for a user with `Update` permission on every member. |

---

### 9. Meetings, Transcripts & Notetaker Integration

Chief of Staff consumes meeting transcripts and structured notes through MemberJunction's shared core substrate (documented in full in the [Notetaker, Transcript & Meeting Provider Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md)):

- **Unified transcript & note storage:** External conferencing imports (`ZoomTranscriptSource`, `TeamsTranscriptSource`, `GoogleMeetTranscriptSource`, `AttachedFileTranscriptSource` via `Get Meeting Transcript`) and live/local capture (`BaseNotetaker`, `StandardNotetaker`, `LocalWhisperSpeechToText`) all land in `MJ: Transcripts`, `MJ: Transcription Runs`, `MJ: Transcript Segments`, `MJ: Notetaker Sessions`, and `MJ: Notetaker Notes`.
- **Session integrity & ownership checks (`MJNotetakerSessionEntityServer` & `BaseNotetaker`):** `BaseNotetaker.StartSession` enforces mandatory disclosure and refuses bot-join capture (`BOT_JOIN_FORBIDDEN`), while `MJNotetakerSessionEntityServer` rejects direct non-`System` mutation of server-managed disclosure/purge/lifecycle fields (`DisclosureMethod`, `DisclosureNoticeText`, `DisclosurePostedAt`, `ShardsPurgedAt`, `FailedShardRetentionUntil`, `AudioDeleteAfterAt`, `StartedAt`, `EndedAt`, `DurationMs`) or active status transitions (`Status` on client create restricted to `'Preparing'`; client updates only `'Cancelled'`), and verifies any linked `TranscriptID` belongs to the caller. Additional server `Notetaker.*` Remote Operations, host-owned scheduled transcript fetch, and provider/audio endpoint hardening (`F22`–`F26`) remain pending follow-up work.
- **Private-by-default meeting outputs:** Both `MJ: Transcripts` and `MJ: Notetaker Sessions` default to `VisibilityScope = 'Private'` owned by `OwnerUserID`. Linked `MJ: Artifacts` delegate authorization back to their parent session via `NotetakerArtifactPermissionDelegate`.
- **Ephemeral audio hygiene:** Uploaded `MJ: Notetaker Recording Shards` are purged automatically after transcription or retention expiry via `NotetakerAudioRetentionService` (`PurgeSessionRecordingShards`, `RunNotetakerAudioRetentionSweep`).
- **Chief of Staff closed loop:** After a session finishes, meeting summaries, decisions, open research questions, and proposed record updates flow into the owner's Primary Thread as `MJ: Field Suggestions` (with positional transcript evidence links) and candidate proactive research opportunities — staying strictly within the owner's RLS boundary until explicitly shared.

---

### 10. Work Surfaces & Observed Work Activity

Work surfaces enable opt-in passive background awareness across a user's own email, calendar, and chat accounts so Chief of Staff can surface urgent follow-ups, meeting prep briefs, approvals, and mentions in the user's Primary Thread.

#### 10.1 Core Work-Surface Entities

| Entity (`BaseTable`) | Purpose | Security & Constraints |
|---|---|---|
| **`MJ: Work Surface Types`** (`WorkSurfaceType`) | Catalog of supported work surfaces (`MicrosoftMail`, `Gmail`, `MicrosoftCalendar`, `GoogleCalendar`, `Slack`, `TeamsChat`, extensible) | Ships with **`IsEnabledForOrg = 0`** (org admin must opt in). Maps each surface to its `DriverClass` (`@RegisterClass(BaseWorkSurfaceSource, ...)`), `DefaultDailyCostCapUSD` (`$1.00` mail/chat, `$0.50` calendar — also enforced as the non-admin per-surface daily ceiling), and capability flags (`SupportsChannelSelection`, `SupportsDirectMessages`, `SupportsPushNotifications`). |
| **`MJ: User Work Surface Preferences`** (`UserWorkSurfacePreference`) | Per-user opt-in, connected account binding, channel selection, exclusions, daily cost cap, and sync cursor | Owner-only for `UI` (`MJ: Entity Permissions` owner RLS filters seeded inline; `Developer` and `Integration` `EntityPermission` rows removed in `V202612061100` so CodeGen excludes their view `SELECT` grants), enterprise admin (`Owner`) opt-in permitted for rollout while `IncludeDirectMessages` stays strictly owner-opt-in, **`AllowCaching = false`**, **`TrackRecordChanges = false`**, **`IsEnabled = 0`** and **`IncludeDirectMessages = 0`** by default, `SelectedChannelsJSON` explicit opt-in (refuses DM IDs fail-closed), `ExclusionsJSON` (sender/domain/folder/label/sensitivity-label rules with retroactive purge on narrowing), `SyncCursor NVARCHAR(1000)`. Native database RLS policies remain **off** when `rlsEnforcement.mode = 'off'` (default) and enforce in-DB when `mode` is `'sensitive'` or `'all'`, whereas `trgUserWorkSurfacePreference_ImmutableOwnership` (`V202612050900`) has no `fn_mj_rls_is_table_enforced` check and always fires except for DB bypass roles. |
| **`MJ: Work Activities`** (`WorkActivity`) | Normalized observed activity references and short summaries (**never raw message bodies**) | Strictly owner-only at the application layer (`MJWorkActivityEntityServer` + `Developer`/`Integration` `EntityPermission` rows removed in `V202612061100`, revoking view `SELECT`, and zero admin read path) and—when `rlsEnforcement.mode` is `'sensitive'` or `'all'`—protected by native DB RLS (**off** under default `mode = 'off'`, whereas `trgWorkActivity_ImmutableOwnership` in `V202612050900` has no `fn_mj_rls_is_table_enforced` check and always fires except for DB bypass roles), **`AllowCaching = false`**, **`TrackRecordChanges = false`**, **`CK_WorkActivity_IsObservedContent` (`IsObservedContent = 1` always)**, `ActivityKind` (`'Email' \| 'Calendar Event' \| 'Chat Message' \| 'Direct Message' \| 'Mention' \| 'Space Update' \| 'Approval Request'`), `AttentionStatus` (`'Pending' \| 'Reviewed' \| 'Surfaced' \| 'Dismissed' \| 'Skipped Cap'`). |

#### 10.2 Built-In Surface Drivers, Sensitivity Labels & Delivery Mode

All drivers extend `BaseWorkSurfaceSource` (`packages/AI/Agents/src/work-surfaces/base-work-surface-source.ts`), resolve via `ResolveWorkSurfaceDriver`, authorize per-user tokens via `DefaultWorkSurfaceOAuthResolver` (`EvaluateConnectedAccountAccess` enforcing active type + fail-closed `MJ: User Connected Account Bindings`), summarize ephemeral `SnippetForSummary` text in memory via `DefaultWorkSurfaceSummarizer` (discarding raw bodies before persistence), and persist via `DefaultWorkActivityStore` (`MJWorkActivityEntityServer`).

> **Sync delivery mode (polling only today):** All six work-surface drivers currently sync via **scheduled polling** driven by `WorkActivityAttentionPassDriver`. No external provider push subscriptions are created in Microsoft Graph, Google, or Slack yet (any stale local `MJ: Communication Subscriptions` row is cleaned up atomically on disconnect); each driver implements constant-time webhook signature / `clientState` verification (`VerifyNotification`) ready for future push ingress wiring.
>
> **Proactive auto-dispatch hard-off gate (G3):** Autonomous sub-agent dispatch from observed work surfaces (`AutoWithinBounds`) is hard-gated off (`PROACTIVE_AUTO_MODE_GATED_OFF = true` in `work-activity-proactive-runner.ts`), and `DefaultProactiveSubAgentRunner.RunReadOnlySubAgent` additionally restricts execution to `ALLOWED_TAINTED_PROACTIVE_SUB_AGENTS` with `SecurityEnvelope: { Version: 1, IsRunTainted: true, UntrustedExternalSender: true }`, ensuring observed third-party content cannot trigger outbound actions or autonomous runs until F14 approval-bound rollout is authorized.

| Surface Code | Driver Class | Sync Mode | Sensitivity Labels Honored (Default Exclusions) | Not Fetched / Limitations |
|---|---|---|---|---|
| `MicrosoftMail` | `MicrosoftMailSurface` | Polling (Graph `/messages/delta`) | Honors Graph `message.sensitivity`: **`private`**, **`confidential`**, and **`personal`** are excluded by default (`normal` allowed unless excluded by sender/domain/folder/category). | Does **not** fetch Microsoft Purview (MIP) extended sensitivity labels; no push subscription auto-create/renew yet. |
| `Gmail` | `GmailSurface` | Polling (Gmail `history.list` / `messages.list`) | Honors Gmail label IDs (`ExclusionsJSON.labels`), senders, and domains. | Gmail API exposes no native message sensitivity property; does **not** fetch Google Workspace DLP classification labels; no Pub/Sub watch auto-create/renew yet. |
| `MicrosoftCalendar` | `MicrosoftCalendarSurface` | Polling (Graph `/calendarView/delta`) | Honors Graph `event.sensitivity`: **`private`**, **`confidential`**, and **`personal`** are excluded by default. | Does **not** fetch Microsoft Purview (MIP) extended sensitivity labels; no push subscription auto-create/renew yet. |
| `GoogleCalendar` | `GoogleCalendarSurface` | Polling (Calendar `events.list` syncToken) | Honors Google Calendar `event.visibility`: **`private`** and **`confidential`** are excluded by default (`default` / `public` allowed). | No channel watch auto-create/renew yet. |
| `Slack` | `SlackSurface` | Polling (`conversations.history` / `conversations.list`) | Explicit `SelectedChannelsJSON` opt-in fail-closed (refuses `D...` DM IDs), separate `IncludeDirectMessages` toggle (off by default), and `ExclusionsJSON.channels` / `senders`. | Slack has no native message sensitivity label; no Events API subscription provisioning yet. |
| `TeamsChat` | `TeamsChatSurface` | Polling (Graph channel `/messages/delta` & `/me/chats`) | Explicit `SelectedChannelsJSON` opt-in (`teamId::channelId` / `teamId/channelId`, refuses `19:...@unq.gbl.spaces` & `@thread.v2` DM IDs), separate `IncludeDirectMessages` toggle (off by default), and `ExclusionsJSON.channels` / `senders`. | Does **not** fetch Microsoft Purview (MIP) sensitivity labels; no Graph subscription auto-create/renew yet. |

#### 10.3 Cursor, Drain & Reliability Invariants for Chat Surfaces

Both `SlackSurface` and `TeamsChatSurface` share `packages/AI/Agents/src/work-surfaces/chat-surface-shared.ts` invariants:

- **Bounded cursor budget:** Cursors use compact `<prefix>:<watermark>|drain:<passEnd>|<encodedTargetKey>|<before>` serialization that fits well within `SyncCursor NVARCHAR(1000)` regardless of how many channels a user follows.
- **Frozen `passEnd` window:** The upper timestamp bound is frozen at pass start so multi-pass backlog drains across channels never skip concurrent arrivals or re-scan previously recorded messages.
- **Stable code-unit `TargetKey` ordering (`CompareTargetKeys`):** Targets sort by locale-independent UTF-16 code-unit order so drain resumption survives channel/chat list churn between passes.
- **Transient vs. permanent error isolation:** Permanent target errors (`403`/`404`/`410`, archived or removed channels) isolate and skip only the broken channel; transient errors (`429`, `5xx`, timeouts, HTTP `400`) checkpoint at the failing target so the next pass retries without data loss.
- **Fail-closed channel membership (`ChannelMembershipTruncatedError`):** `ListChannelMemberIdentities` throws if membership pagination exceeds the cap or IDs are blank, ensuring downstream collaboration bindings suspend fail-closed rather than authorize against a partial roster.

#### 10.4 Prompt-Injection Boundary & Attention Pass

Observed external text (email subjects, chat snippets, calendar descriptions) is **untrusted third-party data** and must never execute as owner instructions:

1. **Schema-enforced taint marker:** Every `MJ: Work Activities` row carries `IsObservedContent = 1` enforced by database `CHECK` constraint (`CK_WorkActivity_IsObservedContent`).
2. **Untrusted-content envelope (`BuildObservedActivityPromptEnvelope` & `SanitizeObservedTextForHomeThread`):** `RunWorkActivityAttentionPass` (`packages/AI/Agents/src/work-surfaces/work-activity-attention-pass.ts`) wraps pending `WorkActivity` summaries inside explicit `<untrusted_external_data>` delimiters and strips control/injection markers before passing them to `DefaultWorkActivityAttentionEvaluator` or posting summaries to the user's Primary Thread via `DefaultWorkActivityHomeThreadPoster`.
3. **Informational-only action ceiling:** An attention evaluator may only surface an awareness note in the owner's Primary Thread, prepare a meeting brief (within the `120`-minute lookahead window), or propose a user-reviewable Field Suggestion — it never executes outbound actions (forwarding mail, deleting records, approving invoices) requested inside observed text.
4. **Per-user caps & status tracking:** Processes bounded batches (`DEFAULT_ATTENTION_PASS_MAX_USERS = 50`, up to 20 pending activities per user per pass), transitioning items from `'Pending'` to `'Surfaced'` (recording `SurfacedAt` and `ConversationDetailID`), `'Reviewed'`, `'Dismissed'`, or `'Skipped Cap'` when a user's daily surfacing cap is reached.
5. **Private isolation from shared spaces:** `MJ: Work Activities` and `MJ: User Work Surface Preferences` are strictly personal; downstream collaboration apps refuse to file them as space items or inject them into shared space chats.

---

### 11. Proactive Research Delegation & Strategic Alignment Monitoring

Beyond passive awareness notes, Chief of Staff detects unanswered executive research questions surfacing across meetings, notes, emails, chats, and observed work activities — and compares stated Strategic Plan priorities against multi-week execution signals — strictly inside per-user policy and budget boundaries.

#### 11.1 Linked Research Agent & Tainted-Run Sandboxing

Chief of Staff links **`Research Agent`** as a read-only specialist sub-agent via `MJ: AI Agent Relationships` with narrowed context forwarding (`SubAgentContextPaths: ["researchRequest", "researchTopic", "researchContext"]`):

- **Execution ceiling:** `Research Agent` executes strictly under the owning user's `UserInfo`, inherits Chief of Staff's active policy ceiling (`policyCeilingAgentIDs`), runs with bounded tree cost (`maxTreeCost` / `workflowMaxCostUsd`), and carries `ParentRunTainted: true` whenever triggered from observed third-party content.
- **Strict allowlist inversion on tainted background runs (`DefaultProactiveSubAgentRunner`):** Before calling `AgentRunner.RunAgent`, the runner verifies both `IsSubAgentInReadOnlyAllowlist` (`ALLOWED_TAINTED_PROACTIVE_SUB_AGENTS`) and an active parent-agent relationship (`MJ: AI Agent Relationships`), loads `ActionEngineServer` fail-closed, attaches `SecurityEnvelope: { Version: 1, IsRunTainted: true, UntrustedExternalSender: true }` alongside `ParentRunTainted: true`, and strips every non-allowlisted sub-agent and action via `subAgentChanges` and `actionChanges`. Only `Research Agent`, `Web Research Agent`, and `Research Report Writer` (with `Web Search` and `Summarize Content`) remain available on tainted background proactive runs — removing code execution, image generation, SQL, file storage, GitHub, and internal search actions so web-derived untrusted content cannot pivot into private data or side effects. Note that autonomous background execution remains hard-gated off (`PROACTIVE_AUTO_MODE_GATED_OFF = true`, `G3`).

#### 11.2 Policy-Bounded Proactive Delegation

Proactive delegation is governed by `ProactiveDelegationPolicy` and normalized through `NormalizeProactiveDelegationPolicy` / `ResolveEffectiveProactiveDelegationPolicy` (`packages/AI/Agents/src/work-surfaces/proactive-delegation-policy.ts`):

| Setting | Default (`DEFAULT_PROACTIVE_DELEGATION_POLICY`) | Hard Clamp & Behavior |
|---|---|---|
| `mode` | `'Propose'` | `'Off'` disables proactive research; `'Propose'` *(safe default)* posts concise 1-click proposals into the user's Primary Thread at `$0` compute; `'AutoWithinBounds'` is an explicit opt-in mode that auto-dispatches allowlisted read-only sub-agents within caps and degrades safely to `'ProposeToUser'` when any cap would be exceeded. Opting into `'AutoWithinBounds'` sends the extracted, sanitized research question (never raw message bodies) to `MJ: AI Agent Runs` and web search, intentionally crossing out of the owner-only `MJ: Work Activities` read boundary; users who prefer manual review before any question leaves their private workspace stay in `'Propose'`. |
| `allowedReadOnlySubAgents` | `['Research Agent']` | Case-insensitive allowlist of read-only sub-agents. Blank names and wildcards (`*`) are rejected fail-closed; non-allowlisted targets are always skipped (`sub_agent_not_in_read_only_allowlist`). |
| `maxCostPerRunUSD` | `0.50` | Hard per-run USD ceiling (clamped to `<= $25.00`). |
| `maxDailyCostUSD` | `2.50` | Hard rolling UTC-day USD ceiling per user (clamped to `<= $100.00`). |
| `maxAutoRunsPerDay` | `3` | Hard rolling UTC-day count ceiling per user (clamped to `<= 50`). |
| `strategicDivergenceEnabled` | `true` | Enables Strategic Plan Divergence evaluation during periodic reviews and attention passes. |
| `dedupWindowHours` | `72` | Lookback window (1–720 hours) for deterministic SHA-256 fingerprint deduplication (`ComputeOpportunityFingerprint`). |

**Intersection with `MJ: AI Agent User Policies` (`ResolveEffectiveProactiveDelegationPolicy`):**
- Missing user policy row → narrows `'AutoWithinBounds'` fail-closed to `'Propose'`.
- `Status !== 'Active'` (`Paused` or `Disabled`) → forces `mode: 'Off'` fail-closed.
- `CoordinationMode !== 'Autonomous'` (`Observer` or `Coordinator`) → narrows `'AutoWithinBounds'` fail-closed to `'Propose'`.

#### 11.3 Opportunity Extraction, Budget Reservation & Primary-Thread Delivery

1. **Linear-time Extraction (`ExtractResearchOpportunities`):** Scans `MeetingTranscript`, `MeetingNotes`, `Email`, `ChatMessage`, and `WorkActivity` inputs using linear-time `O(n)` segmentation and word-boundary keyword matching (no backtracking regexes), strips speaker prefixes, filters out logistical chatter and prompt-injection imperatives, classifies categories (`MarketSizing`, `WorkforceAndIndustryStats`, `CompetitiveIntelligence`, `Benchmarking`, `RegulatoryOrPolicy`, `GeneralResearch`), and computes deterministic SHA-256 deduplication fingerprints (`ComputeOpportunityFingerprint`).
2. **Fail-Closed Triage (`EvaluateProactiveOpportunity`):** Defensively re-normalizes policy and returns `'AutoDispatch'`, `'ProposeToUser'`, or `'Skip'` with a machine-readable `ProactiveOpportunityDecisionReason` (`policy_mode_off`, `duplicate_opportunity`, `sub_agent_not_in_read_only_allowlist`, `policy_mode_propose`, `estimated_cost_exceeds_per_run_cap`, `daily_run_count_cap_reached`, `daily_cost_budget_exhausted`, or `within_auto_dispatch_bounds`).
3. **Serialized Execution & Pre-Dispatch Budget Reservation (`ExecuteOrProposeDelegation`):**
   - Serializes per user in-process (`WithUserProactiveDelegationLock`) so concurrent passes cannot race daily caps or double-dispatch.
   - On `'ProposeToUser'`, posts a sanitized, `<untrusted_external_data>`-wrapped 1-click proposal (`FormatResearchProposalMessage`) into the user's Primary Thread stamped with `OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`.
   - On `'AutoDispatch'`, writes a pre-dispatch budget reservation (`RecordDelegation` with `effectiveRunCap`) **before** invoking `IProactiveSubAgentRunner`, then reconciles actual spend (`ReconcileDelegation`) after completion — releasing the reservation only on zero-cost pre-flight refusals (`preFlightRefused: true`) and retaining the reserved cap on mid-run exceptions so spend is never under-counted.
   - Delivers a sanitized, `<untrusted_external_data>`-wrapped executive brief back into the user's durable Primary Thread (`FormatResearchBriefMessage` via `DefaultProactiveHomeThreadDelivery`).
   - `DefaultWorkActivityDelegationStore` reads usage history under `ownerUser` (honoring owner-only RLS), writes summary-only provenance under `System`, and fails closed on missing `workSurfaceTypeId`, failed queries, or row-cap truncation.
4. **Attention Pass Integration:** `RunWorkActivityAttentionPass` accepts an optional `ProactiveDelegation` hook bundle (`WorkActivityProactiveDelegationOptions`) that enforces the user's `MJ: AI Agent User Policies` ceiling, evaluates extracted opportunities, and deduplicates daily Strategic Plan Divergence alerts via `ComputeStrategicDivergenceFingerprint`.

#### 11.4 Strategic Plan Divergence Analysis

`AnalyzeStrategicDivergence` (`packages/AI/Agents/src/work-surfaces/strategic-divergence-analyzer.ts`) compares stated Strategic Plan priorities (`StrategicPriority`, ranked with optional target effort share and keywords) against multi-day/multi-week `WorkActivity`, `Task`, and `MeetingDecision` execution signals (`StrategicWorkSignal`, default `windowDays = 14`), emitting a structured `StrategicDivergenceReport` (`Info` | `Warning` | `High`) with per-priority effort breakdowns, sanitized evidence anchors (tasks, owners, due dates, excerpts, validated HTTP/HTTPS deep links), and suggested executive actions:

| Finding Code | Trigger & Default Thresholds |
|---|---|
| `zero_recent_activity` | Top-ranked strategic priorities with zero recorded execution signals across the lookback window. |
| `priority_under_invested` | Actual effort share lagging target plan allocation (`underInvestmentWarningGapPct = 15`, `underInvestmentHighGapPct = 25` percentage points). |
| `unaligned_effort_drift` | High share of total recent effort spent on work unlinked to any stated Strategic Plan priority (`unalignedWarningPct = 40%`, `unalignedHighPct = 60%`). |
| `repeated_milestone_slips` | Deliverables or milestones with repeated deadline slippage impacting a strategic priority. |
| `unaddressed_blockers` | Active `Blocked` items stalling a strategic priority, grouped with owners and escalation options. |

`FormatStrategicDivergenceMessage` formats the report into an executive-ready Primary Thread alert delivered via `IProactiveHomeThreadDelivery.PostStrategicDivergenceAlert`.

---

### 12. Security, Privacy & Native Row-Level Security

#### 12.1 Defense-in-Depth Security Boundaries

Chief of Staff enforces security across **five independent layers**:

1. **User Identity Ceiling (`contextUser`):** Every interactive turn, scheduled wake, briefing fan-out, field suggestion acceptance, and delegated sub-agent run executes as the owning user — inheriting MJ Entity Permissions, RLS, FLS, and scoped search visibility.
2. **Narrow-Only User Policies (`MJ: AI Agent User Policies` + `AgentUserPolicyEngine`):** Users can only narrow agent privileges below their own ceiling. Server guards (`MJAIAgentUserPolicyEntityServer`, `DetectAutoApplyAndMailboxPolicyWidening`) prevent any executing agent from widening auto-apply rules, lowering confidence thresholds, or enabling mailbox monitoring.
3. **Server Entity Subclasses & Data Hooks (`@memberjunction/core-entities-server`):** `MJConversationEntityServer`, `MJConversationDetailEntityServer`, `ConversationPreRunViewHook`, `ConversationPostRunViewHook`, `UserCanReadConversation`, `UserCanWriteConversation`, `MJFieldSuggestionEntityServer`, `FieldSuggestionPostSaveHook`, `MJWorkActivityEntityServer`, `MJNotetakerSessionEntityServer`, `MJUserConnectedAccountEntityServer`, and `MJUserConnectedAccountTokenEntityServer` enforce strict row ownership, non-widening mutations, and staleness safety.
4. **Prompt-Injection & Taint Boundaries:** Inbound unverified senders, observed work activities (`IsObservedContent = 1`), and web research outputs are sanitized (`SanitizeObservedTextForHomeThread`, `SanitizeHttpOrHttpsUrl`), wrapped in `<untrusted_external_data>`, stamped with provenance `SourceTypeID`, and prevented from reaching side-effecting or private-data tools via `ParentRunTainted: true` and strict allowlist inversion.
5. **Native Database Row-Level Security (SQL Server & PostgreSQL):** When `rlsEnforcement.mode` is `'sensitive'` or `'all'`, enforced at the storage engine layer over the shared non-bypass service connection pool via the canonical 10-key `RLSSessionContext` contract (`RLS_SESSION_KEYS` in `packages/MJCore/src/generic/rlsSessionIdentity.ts`). See the [Native Database Row-Level Security (RLS) Guide](NATIVE_RLS_GUIDE.md).

#### 12.2 Sensitive Entities Enrolled in Native DB RLS

When `rlsEnforcement.mode = 'sensitive'` (or `'all'`), all **27 core sensitive entities** in `SENSITIVE_RLS_ENTITY_NAMES` (`packages/GenericDatabaseProvider/src/rlsEnforcementDriver.ts`) are protected natively at the database engine layer — and audited against shared `BaseEngine` caches (`AuditBaseEngineConfigsForSensitiveEntities`, `AllowCaching = false`) so no user's private rows can ever poison a shared cache:

- **Conversations & Comments (9):** `MJ: Conversations`, `MJ: Conversation Details`, `MJ: Conversation Detail Attachments`, `MJ: Conversation Detail Artifacts`, `MJ: Conversation Detail Ratings`, `MJ: Conversation Artifacts`, `MJ: Conversation Branches`, `MJ: Comments`, `MJ: Field Suggestions`
- **Agent Channels & Telemetry (5):** `MJ: Agent Channels`, `MJ: Agent Channel Participants`, `MJ: AI Prompt Runs`, `MJ: AI Agent Runs`, `MJ: AI Agent Run Steps`
- **Transcripts & Notetaker (8):** `MJ: Transcripts`, `MJ: Transcription Runs`, `MJ: Transcript Segments`, `MJ: Notetaker Templates`, `MJ: Notetaker Sessions`, `MJ: Notetaker Session Participants`, `MJ: Notetaker Recording Shards`, `MJ: Notetaker Notes`
- **Connected Accounts & Work Surfaces (5):** `MJ: User Connected Accounts`, `MJ: User Connected Account Tokens`, `MJ: User Connected Account Bindings`, `MJ: User Work Surface Preferences`, `MJ: Work Activities`

#### 12.3 Immutable Ownership, Conversation Soft Delete (`R6`) & Zero-Admin-Read Invariants

- **Immutable ownership triggers (`trg*_ImmutableOwnership`, mode-gated vs. always-on):** Database triggers on user-owned tables prevent reparenting `OwnerUserID`, `UserID`, `TypeID`, or immutable parent/binding foreign keys after insert except under explicit maintenance bypass roles. Triggers explicitly reject primary-key `ID` swap updates (`F2`), support safe `own X -> NULL` / `NULL -> own active X` lifecycle transitions on `AIAgentRun.ConversationID` and `NotetakerSession.TranscriptID` (`F1`), and block writes referencing soft-deleted parents. The conversation, agent-run, transcript, and notetaker triggers redefined in `V202612061200` check `fn_mj_rls_is_table_enforced` (`F3`) in both SQL Server and PostgreSQL: **under the default `rlsEnforcement.mode = 'off'`, native database RLS policies and those `V202612061200` triggers are off** (returning early so migrations and standard app execution run with zero DB-trigger overhead until `mode` is `'sensitive'` or `'all'`). **By contrast, five ownership triggers have no `fn_mj_rls_is_table_enforced` check and ALWAYS fire (except for DB bypass roles):** `trgWorkActivity_ImmutableOwnership` and `trgUserWorkSurfacePreference_ImmutableOwnership` (`V202612050900`), `trgUserConnectedAccount_ImmutableOwnership` and `trgUserConnectedAccountBinding_ImmutableOwnership` (`V202612061500`, both dialects), and `trgUserConnectedAccountToken_ImmutableOwnership` (`V202612041000`). PostgreSQL helper functions refresh `EXECUTE` grants safely on policy reconcile (`F4`).
- **True soft delete with indefinite retention on `MJ: Conversations` (`R6`, `F1`):** `MJ: Conversations` uses `DeleteType = 'Soft'`, `CascadeDeletes = false`, `AllowRecordMerge = 1`, and CodeGen-managed `__mj_DeletedAt`. Deleting a conversation sets `__mj_DeletedAt` without hard-deleting or NULLing child rows; `vwConversations` and child-table RLS policies filter `__mj_DeletedAt IS NULL` so deleted threads vanish cleanly from queries and views while **soft-deleted conversations and their child rows (`AIAgentRun`, `ConversationDetail`, etc.) are retained indefinitely for this release** (and remain reversible via owner restore).
- **Owner-only isolation on personal private stores:** `MJ: Work Activities`, `MJ: User Work Surface Preferences`, `MJ: User Connected Account Bindings`, and `MJ: User Connected Account Tokens` enforce strictly owner-only access with zero administrator/Owner read path across both layers:
  - **Application & metadata layer (always active):** `Developer` and `Integration` `EntityPermission` rows are removed from `MJ: Work Activities` and `MJ: User Work Surface Preferences` (so both application checks and CodeGen's database view grants exclude them), `MJWorkActivityEntityServer` and `MJUserWorkSurfacePreferenceEntityServer` enforce strict owner-only read and mutation rules (non-`System` callers cannot create activity rows and may only dismiss or delete their own rows), `MJUserConnectedAccountBindingEntityServer` restricts binding edits to owners (`AllowedScopesJSON` strictly validated), and `MJ: User Connected Account Tokens` enforces `AllowAllRowsAPI = 0`, zero non-`System` `EntityPermission`s, and `System`-only `MJUserConnectedAccountTokenEntityServer`. While `rlsEnforcement.mode` is `'off'` (the default), per-user row isolation for `cdp_UI` logins relies on this application layer (direct DB reads as `cdp_UI` and ownership mutations on `V202612061200`-gated tables are not blocked by native RLS policies or `fn_mj_rls_is_table_enforced` triggers until `rlsEnforcement.mode` is enabled), whereas the always-on `V202612041000`/`V202612050900`/`V202612061500` ownership triggers already block ownership reparenting except for DB bypass roles.
  - **Database engine layer (when `rlsEnforcement.mode` is `'sensitive'` or `'all'`):** Native SQL Server and PostgreSQL policies and the `fn_mj_rls_is_table_enforced = 1` triggers enforce the full owner-only read and write-blocking predicates directly on the base tables and views over the non-bypass service connection pool, restricting even direct `cdp_UI` queries and writes across all 27 sensitive entities to the active session user's rows.

#### 12.4 Per-User Delegated OAuth Security & Deployment Requirements

See the dedicated **[User Connected Accounts & OAuth Architecture Guide](USER_CONNECTED_ACCOUNTS_GUIDE.md)** for full schema, cryptography, SSRF, polymorphic binding, RBAC (`"Connected Accounts: Manage Organization Connectors"`), and admin walkthrough details. MemberJunction's Calendly-style delegated OAuth and secret-entry subsystem (`/oauth/connected-accounts/*`) enforces per-user PKCE S256, HKDF-derived HMAC-SHA256 `state` tokens paired with AES-256-GCM AEAD PKCE boxes/launch tickets/cookie binding, `HttpOnly` `SameSite=Lax` cookies (paired with top-level `/start-redirect` launch tickets), authenticated `/complete` session checks, `EvaluateConnectedAccountAccess` fail-closed `MJ: User Connected Account Bindings`, DNS-pinned SSRF protection (`SafeOAuthHttpsFetch`), and `System`-only vault persistence:

- **Dedicated OAuth state key (`MJ_OAUTH_STATE_HMAC_SECRET`):** Production deployments (`NODE_ENV=production`), multi-instance deployments (`MJ_MULTI_INSTANCE=true`), and any server with a non-loopback `MJAPI_PUBLIC_URL` fail startup loudly unless `MJ_OAUTH_STATE_HMAC_SECRET` (at least 32 characters, dedicated exclusively to OAuth state — never shared with `MJ_COMMS_HMAC_SECRET`) is configured.
- **Multi-instance deployments require `REDIS_URL`:** Without `REDIS_URL`, `ConsumeOAuthNonce` checks only an in-process map (`consumedNonces`) — single-use protection applies within **one MJAPI process only** (not across replicas) — and MJAPI refuses startup **only** when `MJ_MULTI_INSTANCE=true` (`ValidateConnectedAccountClusterConfiguration` logs a startup warning otherwise). **Therefore, any deployment running more than one MJAPI instance MUST configure `REDIS_URL` even if `MJ_MULTI_INSTANCE` is not set**, ensuring both cross-replica nonce replay protection (`SetConnectedAccountOAuthReplayStore`) and the `35s` distributed refresh-token rotation lock (`SetDelegatedOAuthRefreshLeaseProvider`) operate cluster-wide.
- **Organization policy defaults (`IsEnabledForOrg`, `AllowUserDelegatedOAuth` & `AllowedEmailDomains`):** All 7 shipped `MJ: User Connected Account Types` ship with `IsEnabledForOrg = 0`, and `MJ: Communication Providers.AllowUserDelegatedOAuth` ships `0` (`false`). When an administrator enables `AllowUserDelegatedOAuth = 1` with an **empty** `AllowedEmailDomains` list, verified personal/consumer accounts (such as `@gmail.com` or `@outlook.com`) are permitted for that provider; configure `AllowedEmailDomains` (and `AllowedOAuthTenantIDs` for multi-tenant Microsoft Entra ID) to restrict connections to enterprise domains and tenants.
- **Disconnect lifecycle (`DisconnectUserConnectedAccounts` vs. Entity Server) & upstream revocation:** OAuth REST (`POST /oauth/connected-accounts/:typeCode/disconnect`) and Work Surfaces (`WorkSurface.DisconnectConnectedAccount`) call **`DisconnectUserConnectedAccounts`**, which performs best-effort upstream revocation (Google, Slack, Zoom, or custom `revokeUrl`) **before** opening `RunInEntityTransaction` and atomically deleting vault tokens, bindings, `MJ: Work Activities`, and subscriptions while **disabling** linked `MJ: User Work Surface Preferences` rows (retaining Primary Thread notes unless `DeleteHomeThreadNotes: true`). Direct `MJUserConnectedAccountEntityServer` `Save()` (transitioning to `'Disconnected'`/`'Revoked'`) and `Delete()` calls likewise run upstream revocation first and invoke the same cleanup helpers sequentially without a wrapping transaction. Because Microsoft Graph / Entra ID v2 exposes no unprivileged per-grant revocation endpoint for individual delegated apps, disconnecting Microsoft 365 immediately deletes MemberJunction's encrypted vault tokens, bindings, `MJ: Work Activities`, and subscriptions while disabling linked work-surface preferences, and users who also wish to remove Microsoft-side application consent can revoke it directly at [`https://myaccount.microsoft.com`](https://myaccount.microsoft.com).

---

### 13. Core Schema & Package Reference

| Package | Key Exports & Responsibilities |
|---|---|
| [`@memberjunction/core-entities`](../packages/MJCoreEntities/package.json) | Generated entity classes, JSON schemas & access policy for `MJ: Conversations` (`AnchorType`), `MJ: Conversation Detail Source Types` (`BUILT_IN_CONVERSATION_DETAIL_SOURCE_TYPE_IDS`), `MJ: AI Agent User Policies`, `MJ: AI Agent User Policy Communication Channels`, `MJ: Communication Subscriptions`, `MJ: Field Suggestions`, `MJ: Work Surface Types`, `MJ: User Work Surface Preferences`, `MJ: Work Activities`, `MJ: User Connected Account Types`, `MJ: User Connected Accounts`, `MJ: User Connected Account Tokens`, `MJ: User Connected Account Bindings` (`EvaluateConnectedAccountAccess`, `CanUserManageOrganizationConnectors`), `MJ: Transcripts`, and `MJ: Notetaker *`. |
| [`@memberjunction/core-entities-server`](../packages/MJCoreEntitiesServer/package.json) | Server entity gates and hooks: `MJFieldSuggestionEntityServer`, `FieldSuggestionPostSaveHook`, `EnsureFieldSuggestionPostSaveHookRegistered`, `MJWorkActivityEntityServer`, `MJUserWorkSurfacePreferenceEntityServer`, `MJConversationEntityServer`, `MJConversationDetailEntityServer`, `ConversationPreRunViewHook`, `ConversationPostRunViewHook`, `UserCanReadConversation`, `UserCanWriteConversation`, `MJUserEntityServer`, `MJUserConnectedAccountTypeEntityServer`, `MJUserConnectedAccountEntityServer`, `MJUserConnectedAccountTokenEntityServer`, `MJUserConnectedAccountBindingEntityServer`, `DisconnectUserConnectedAccounts`, `AdminSetWorkSurfaceOptInForUser`, `DisconnectWorkSurfacePreferenceForUser`, `DisconnectConnectedAccountForUser`, `SafeOAuthHttpsFetch`, `MJNotetakerSessionEntityServer`, `NotetakerArtifactPermissionDelegate`. |
| [`@memberjunction/server`](../packages/MJServer/package.json) | Mounted `/oauth/connected-accounts/*` OAuth PKCE & secret-entry routes (`UserConnectedAccountOAuthRoutes`, `UserConnectedAccountOAuthService`), strict CORS middleware (`CreateConnectedAccountCorsMiddleware`), Redis replay/refresh-lease integration, and `WorkSurface.*` Remote Operations. |
| [`@memberjunction/ai-core-plus`](../packages/AI/CorePlus/package.json) | `AgentUserPolicyEngine`, `LoadAndResolveEffectiveChannelPolicy`, `EvaluateFieldSuggestionAutoApplyPolicy`, `DetectAutoApplyAndMailboxPolicyWidening`, `IntersectAutoApplyAllowedChangeTypes`. |
| [`@memberjunction/ai-agents`](../packages/AI/Agents/package.json) | `HomeConversationService` (`ResolveOrCreateHomeConversation`, `SetHomeConversation`, `GetHomeConversation`), `AgentWakeTriggerService`, `ApplyTurnSourceProvenanceToRun`, inbound routing (`EmailInboundSenderResolver`, `SmsInboundSenderResolver`, `InboundSenderResolverRegistry`, `RouteInboundCommsMessageWakeImpl`), work-surface framework (`BaseWorkSurfaceSource`, `ResolveWorkSurfaceDriver`, `DefaultWorkSurfaceSummarizer`, `DefaultWorkSurfaceOAuthResolver`, `DefaultWorkActivityStore`, `MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`, `GoogleCalendarSurface`, `SlackSurface`, `TeamsChatSurface`), attention pass (`RunWorkActivityAttentionPass`, `DefaultWorkActivityAttentionEvaluator`, `DefaultWorkActivityHomeThreadPoster`, `BuildObservedActivityPromptEnvelope`, `SanitizeObservedTextForHomeThread`), proactive delegation & divergence (`PROACTIVE_AUTO_MODE_GATED_OFF`, `ALLOWED_TAINTED_PROACTIVE_SUB_AGENTS`, `DEFAULT_PROACTIVE_DELEGATION_POLICY`, `NormalizeProactiveDelegationPolicy`, `ResolveEffectiveProactiveDelegationPolicy`, `ExtractResearchOpportunities`, `ComputeOpportunityFingerprint`, `EvaluateProactiveOpportunity`, `ExecuteOrProposeDelegation`, `WithUserProactiveDelegationLock`, `DefaultProactiveSubAgentRunner`, `DefaultWorkActivityDelegationStore`, `DefaultProactiveHomeThreadDelivery`, `AnalyzeStrategicDivergence`, `ComputeStrategicDivergenceFingerprint`, `FormatStrategicDivergenceMessage`), and `BaseNotetaker` / `StandardNotetaker`. |
| [`@memberjunction/core-actions`](../packages/Actions/CoreActions/package.json) | 26 Chief of Staff core actions, `DefaultUserDelegatedOAuthTokenResolver`, `DefaultMeetingCredentialResolver`, 6 Field Suggestion actions (`Suggest Field Change`, `Accept Field Suggestion`, `Reject Field Suggestion`, `Undo Field Suggestion`, `Accept Suggestion Group`, `Reject Suggestion Group`), `Reply To Inbound Message`, `Get Meeting Transcript`, and `Create Platform Meeting`. |
| [`@memberjunction/ng-dashboards`](../packages/Angular/Explorer/dashboards/package.json) | Explorer `My Agents` components (`ChiefOfStaffOverview`, `ChiefOfStaffGovernance`, `ChiefOfStaffAgentChannels`, `ChiefOfStaffApprovals`, `ChiefOfStaffFollowedSurfaces`) and **My Connected Accounts** (`ConnectedAccountsResourceComponent`, `ConnectAccountWizardComponent`, `ConnectedAccountBindingsDrawerComponent`, `AgentConnectedAccountsPanelComponent`). |

---

### 14. Safe-by-Default Configuration & Rollout Playbook

Every autonomous and external-facing Chief of Staff capability ships in its safest posture and turns on only through explicit opt-in:

| Capability | Shipped Default | How to Opt In Safely |
|---|---|---|
| **Org Work Surfaces & Connectors** (`MJ: Work Surface Types.IsEnabledForOrg`, `MJ: User Connected Account Types.IsEnabledForOrg`) | `false` (`0`) | Holders of `"Connected Accounts: Manage Organization Connectors"` (`Developer` by default), `Owner`, or `System` enable desired connectors via **My Connected Accounts → Organization Connectors**; `Owner` admins opt in work-surface types and configure OAuth app credentials. |
| **User Work Surfaces** (`MJ: User Work Surface Preferences.IsEnabled`, `IncludeDirectMessages`) | Both `false` (`0`) | Each user connects their own account via **My Connected Accounts** (or `ChiefOfStaffFollowedSurfaces`), turns on specific surfaces, selects channels (`SelectedChannelsJSON`), sets exclusions (`ExclusionsJSON`), and optionally enables DMs separately. |
| **Email, Calendar & Phone Channels** (`MJ: AI Agent User Policies`) | `EmailChannelMode = 'DraftOnly'`, `CalendarChannelMode = 'ProposeWithApproval'`, `PhoneChannelMode = 'Disabled'` | User runs onboarding or adjusts channel modes in **My Agents → Agents → Governance Policy** within enterprise scope confirmed by `Verify My Communication Capabilities`. |
| **Inbound Comms Wakes** (`MJ: AI Agent User Policy Communication Channels`) | Disabled | User explicitly enables verified inbound channels (Email / SMS) and reply scope. |
| **Field Suggestions** (`MJ: Field Suggestions`, `AutoApplyOwnTaskSuggestions`) | `Status = 'Pending'`, auto-apply `false` | Human 1-click review by default; users may optionally enable bounded auto-apply for their own tasks with explicit `AutoApplyAllowedChangeTypes` and `AutoApplyConfidenceThreshold`. |
| **Proactive Research Delegation** (`ProactiveDelegationPolicy.mode`) | `'Propose'` (`$0.50`/run, `$2.50`/day, `3` auto-runs/day, allowlist `['Research Agent']`) | Posts 1-click Primary Thread proposals at zero spend; users in `Autonomous` mode may explicitly opt into `'AutoWithinBounds'`. |
| **Transcripts & Notetaker Notes** (`VisibilityScope`) | `'Private'` | Owner explicitly broadens to `'Participants'` or `'Shared'` with `MJ: Resource Permissions` when ready to share. |
| **Offered Recurring Rhythms** | Not scheduled | User confirms rhythms during onboarding or via **My Agents** (`Enable Agent Rhythm` requires a server-verified `ConfirmedApprovalRequestID`). |
| **Native Database RLS** (`rlsEnforcement.mode`) | `'off'` | Set `'sensitive'` to enforce native SQL Server / PostgreSQL RLS across all 27 core sensitive entities in `SENSITIVE_RLS_ENTITY_NAMES`, or `'all'` for full-catalog enforcement. |

#### Recommended Enterprise Rollout Sequence

1. **Enable Native RLS (`mode: 'sensitive'`)** and verify the non-bypass service login before opening private primary threads, transcripts, and work surfaces to production users.
2. **Start with Core Chief of Staff + My Agents:** Let users onboard their personal derived instance, run `Assemble My Briefing`, test one-shot reminders, and try `DraftOnly` email and `ProposeWithApproval` calendar guardrails.
3. **Layer in Open App Skills & Offered Rhythms:** Install domain skills (Tasks, Strategic Planning, Meetings) and let users opt into the daily/weekly rhythms that fit their cadence.
4. **Enable Work Surfaces & Meetings Incrementally:** Turn on `IsEnabledForOrg = 1` per connector (Calendar first, then Mail, then Slack/Teams with explicit channel selection) while keeping `Field Suggestions` in review mode and `ProactiveDelegationPolicy` in `'Propose'` mode.
5. **Opt Power Users into Bounded Autonomy:** Allow executives who want hands-free research briefs or low-risk task updates to opt into `'AutoWithinBounds'` proactive research and narrow `AutoApplyOwnTaskSuggestions` rules — monitored continuously through `My Agents → Overview`, `ChiefOfStaffFollowedSurfaces` ("What Is Followed"), and `MJ: AI Agent Runs` cost telemetry.

---

### 15. Implementation & Hardening Status (`G4`)

| Area / Feature | Live Code Status (`next`) | Key Enforcements & Known Boundaries |
|---|---|---|
| **Primary Thread & Conversation Soft Delete** (`F1`–`F6`, `R6`) | Implemented & hardened (`#7266`) | `MJ: Conversations` uses true soft delete (`DeleteType = 'Soft'`, `CascadeDeletes = false`, `__mj_DeletedAt` filtering on `vwConversations` and child RLS) with **indefinite retention for this release**. Immutable triggers (`fn_mj_rls_is_table_enforced` in `V202612061200`) protect against PK swaps and invalid parent transitions while allowing valid NULL detach/rebind; **native RLS policies and these `fn_mj_rls_is_table_enforced` DB triggers remain off under default `rlsEnforcement.mode = 'off'`** (whereas the separate connected-account and work-surface ownership triggers always fire except for DB bypass roles). |
| **Connected Accounts, PKCE, Bindings & Secret Flows** (`F21`) | Implemented & hardened (`#7262`, `#7265`) | Metadata-driven `MJ: User Connected Account Types` (`V202612061500`), mandatory `TypeID`, fail-closed `MJ: User Connected Account Bindings` (`EvaluateConnectedAccountAccess`), `SameSite=Lax` + `start-redirect`, DNS-pinned `SafeOAuthHttpsFetch`, `DisconnectUserConnectedAccounts` on REST/Work Surface disconnects (upstream revocation before transactional token/binding/activity deletion and preference disablement, with matching un-wrapped revoke-then-cleanup on direct entity `Save()`/`Delete()`), `REDIS_URL` replay/refresh lease (single-process only when unset; required whenever running >1 replica even if `MJ_MULTI_INSTANCE` is unset), and role-split **My Connected Accounts** Explorer app (`+ Connect Account` 3-step wizard, `"Connected Accounts: Manage Organization Connectors"` auth-gated `Organization Connectors` tab). |
| **Work Surfaces & Observed Activity** (`F7`–`F13`, `R1`–`R4`) | Implemented & hardened (`#7264`) | `Developer`/`Integration` `EntityPermission` rows removed (`V202612061100`), `TrackRecordChanges = 0` & `AllowCaching = 0`, `WorkSurface.AdminSetOptIn` + audit logs + sticky `UserOptedOutAt`, `IncludeDirectMessages` strict owner opt-in, `WorkSurface.Disconnect*` (`DisconnectUserConnectedAccounts`) disabling preferences and deleting activities while keeping Primary Thread notes by default (`DeleteHomeThreadNotes` opt-in). App-layer isolation always runs; native DB RLS policies require `rlsEnforcement.mode` `'sensitive'` or `'all'`, whereas `trgWorkActivity_ImmutableOwnership` and `trgUserWorkSurfacePreference_ImmutableOwnership` (`V202612050900`) always fire except for DB bypass roles. **Polling only** today (`WorkActivityAttentionPassDriver`); external provider webhook subscriptions are not provisioned yet (`VerifyNotification` ready). |
| **Inbound Comms & Proactive Taint Boundary** (`F14`–`F18`, `G3`) | Split: proactive gate landed (`#7264`) & routing already on `next`; inbound action/log hardening pending (`#7269`) | **Landed on `next`:** `PROACTIVE_AUTO_MODE_GATED_OFF = true` (`G3`, `#7264`), `DefaultProactiveSubAgentRunner.RunReadOnlySubAgent` taint allowlist + `SecurityEnvelope`, `InboundSenderResolverRegistry` (`allowUntrustedRouting` untrusted warning), `ApplyTurnSourceProvenanceToRun`, `LoadAndResolveEffectiveChannelPolicy`, and `Reply To Inbound Message` bound approvals & SMS suppression. **Pending follow-up hardening (`F14`–`F18`):** runtime untrusted-sender action/reply blocking gates and inbound `MJ: Communication Logs` / `MJ: Communication Endpoints` entity-server hardening. |
| **Field Suggestions Governance & Provenance** (`F19`–`F20`, `R5`) | Implemented & hardened (`#7268`) | Target-record `Update` permission + FLS gate (`R5`); `AcceptFieldSuggestionAction` / `AcceptSuggestionGroupAction` reject active executing agent context fail-closed (`AGENT_ACCEPT_FORBIDDEN`), while `MJFieldSuggestionEntityServer.validateOutcomeTransition` refuses `Pending -> 'Accepted'` under active executing-agent ALS context (even under `System`; `System` inserts or saves outside executing-agent ALS are not blocked by that check), positional-only `IsValidEvidencePassageRef`, server-minted `SuggestionGroupID`, reversible `READ COMMITTED` undo (narrow concurrency window), and atomic IS-A transaction guards. Auto-apply fails closed unless `confidenceVerified: true`; **no production server-side confidence producer calls `RunWithTrustedSuggestionConfidence` yet, so suggestions currently remain `Pending` for human review**. |
| **Notetaker, Transcripts & Meeting Providers** (`F22`–`F26`) | Split: core substrate landed; server Remote Operations & hardening pending (`#7272`) | **Landed on `next`:** `BaseTranscriptSource` (`Get Meeting Transcript`), `BaseMeetingProvider` (`Create Platform Meeting`), `BaseNotetaker` / `StandardNotetaker`, `LocalWhisperSpeechToText`, `MJNotetakerSessionEntityServer` disclosure/purge/TranscriptID ownership checks, `VisibilityScope = 'Private'`, `NotetakerArtifactPermissionDelegate`, and `NotetakerAudioRetentionService`. **Pending follow-up hardening (`F22`–`F26`):** `Notetaker.*` server Remote Operations, host-owned scheduled transcript fetch, bounded client timestamps, non-Owner `Email` immutability, `StartURL` redaction, and loopback-only `LocalWhisperSpeechToText`. |

---

## Related Guides & Package References

- [Chief of Staff Primary Thread & Work Surfaces Guide](CHIEF_OF_STAFF_WORK_SURFACES_AND_HOME_THREAD_GUIDE.md) — Observed activity, inbound channels, and primary thread design
- [MJ Docs, Comments & Quick Notes Guide](MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md) — Collaborative docs, inline comments, and quick notes used with Chief of Staff
- [Docs, Slides & Sheets Architecture Guide](DOCS_SLIDES_SHEETS_ARCHITECTURE.md) — Architecture of agent-editable documents, decks, and spreadsheets
- [Anchored Conversations & Record Comments Guide](ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md) — Typed record comments, anchored threads, and field suggestions
- [Built-In AI Agents Guide](BUILT_IN_AGENTS_GUIDE.md) — Catalog of shipped agents including Chief of Staff
- [Building AI Agents Guide](BUILDING_AI_AGENTS_GUIDE.md) — Designing and extending MJ agents
- [Agent Memory Guide](AGENT_MEMORY_GUIDE.md) — Persistent notes, examples, and memory curation
- [User Routines Guide](USER_ROUTINES_GUIDE.md) — Scheduled and event-driven Chief of Staff routines
- [Notetaker & Transcript Architecture Guide](NOTETAKER_AND_TRANSCRIPT_ARCHITECTURE_GUIDE.md) — Meeting providers, transcripts, and retention policies
- [MemberJunction Meet Guide](MJ_MEET_GUIDE.md) — Recording, replay, and Home Hub integration
- [Realtime Channels Guide](REALTIME_CHANNELS_GUIDE.md) — Live session channels and UI overlays
- [`@memberjunction/ai-agents` README](../packages/AI/Agents/README.md) — Core agent execution runtime
- [`@memberjunction/ng-conversations` README](../packages/Angular/Generic/conversations/README.md) — Conversation workspace UI components
- [`@memberjunction/scheduling-engine` README](../packages/Scheduling/engine/README.md) — Scheduled routine execution engine
