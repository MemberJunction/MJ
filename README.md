<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/hero-b-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/readme/hero-b-light.svg">
    <img alt="MemberJunction — Sovereign AI & Enterprise Data Platform" src="./docs/assets/readme/hero-b-light.svg" width="100%">
  </picture>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-BUSL--1.1_(Free_Internal_%26_Nonprofit_→_MIT)-264FAF?style=flat-square" alt="License: BUSL-1.1 (Free for Internal & Nonprofit Use, Converts to MIT)"></a>
  <a href="https://www.npmjs.com/package/@memberjunction/core"><img src="https://img.shields.io/npm/v/@memberjunction/core?style=flat-square&label=@memberjunction/core&color=059669" alt="npm version"></a>
  <a href="./packages/PostgreSQLDataProvider"><img src="https://img.shields.io/badge/Databases-SQL_Server_%26_PostgreSQL-0284C7?style=flat-square" alt="SQL Server & PostgreSQL"></a>
  <a href="./packages/AI/README.md"><img src="https://img.shields.io/badge/AI_Gateway-34%2B_Providers-6D28D9?style=flat-square" alt="34+ AI Providers"></a>
  <a href="https://github.com/MemberJunction/MJ/stargazers"><img src="https://img.shields.io/github/stars/MemberJunction/MJ?style=flat-square&color=1E293B" alt="GitHub Stars"></a>
  <a href="https://docs.memberjunction.org"><img src="https://img.shields.io/badge/Docs-docs.memberjunction.org-0F766E?style=flat-square" alt="Documentation"></a>
</p>

<p align="center">
  <a href="#see-memberjunction-in-action"><strong>Visual Tour</strong></a> ·
  <a href="#why-not-diy-glue-or-a-saas-black-box">Platform Comparison</a> ·
  <a href="#1-sql-table--4-platform-layers">How It Works</a> ·
  <a href="#interactive-code-walkthrough">Code</a> ·
  <a href="#download--install"><strong>Download &amp; Install</strong></a> ·
  <a href="https://central.memberjunction.com">MJ Central (Managed)</a>
</p>

---

## See MemberJunction in Action

Before reading a single paragraph of architecture, here is what ships **out of the box** when you connect MemberJunction to **SQL Server** or **PostgreSQL** — a full **10-mode Viewing System** and a **governed AI Agent & Evaluation Platform** running directly on your data:

<table>
<tr>
<td width="50%" valign="top">
  <img src="./docs/assets/readme/screen-explorer-kanban.png" alt="MJ Data Explorer — Kanban view over 15,429 Order Headers with live sums and natural-language Just Ask bar" width="100%">
  <br />
  <strong>1. Viewing System: 10 Pluggable Entity View Modes</strong><br />
  <sub>Switch any entity instantly between <strong>Grid, Kanban, Cards, Charts, Pivot, Timeline/Gantt, Calendar, Map, Cluster, and Tag Cloud</strong> — with live column aggregations and natural-language <strong>Just Ask</strong> filtering.</sub>
</td>
<td width="50%" valign="top">
  <img src="./docs/assets/readme/screen-explorer-map.png" alt="MJ Data Explorer — World Map spatial clustering across unified core and Open App entities" width="100%">
  <br />
  <strong>2. Viewing System: Cross-App Data &amp; Geospatial Maps</strong><br />
  <sub>Explore core, synced, and Open App entities side by side with geocoded clustering, choropleths, heatmaps, and row/field security enforced on every query.</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
  <img src="./docs/assets/readme/screen-agent-chat.png" alt="MJ Conversations — Autonomous Research Agent producing an executive brief with exact source lineage" width="100%">
  <br />
  <strong>3. Agent Power: Governed Agents with Source Provenance</strong><br />
  <sub>Autonomous multi-step agents (Loop, Flow, and Realtime Voice) query your entities, invoke permissioned Actions, honor Plan Mode approvals, and link directly to source records.</sub>
</td>
<td width="50%" valign="top">
  <img src="./docs/assets/readme/screen-mj-bench.png" alt="MJ Bench v1.0 — Cross-configuration AI leaderboard and agent target heatmap in Testing Workbench" width="100%">
  <br />
  <strong>4. Agent Power: Benchmark &amp; Evaluate with MJ Bench</strong><br />
  <sub>Built-in multi-oracle Testing Workbench and calibrated Rubrics compare AI models and configurations across intelligence, <code>pass^k</code>, latency, and dollar cost before production rollout.</sub>
</td>
</tr>
</table>

---

## Own Your Data. Govern Your AI. Build Without Lock-In.

Every organization trying to operationalize AI hits the same wall:

- **Your data is fragmented** across CRMs, AMSs, ERPs, LMSs, and cloud warehouses — with no shared metadata, no cross-system relationships, and no consistent permission boundary.
- **SaaS AI tools lock you in** — forcing institutional data into proprietary black boxes, charging per-seat AI markups, and tying you to a single model vendor.
- **DIY engineering takes a year** — wiring an ORM, GraphQL API, SSO, row-level security, field-level permissions, audit trails, vector sync, agent guardrails, evaluation suites, and an admin UI before shipping your first business feature.

**MemberJunction is the sovereign third path:** a source-available, metadata-driven **Enterprise Data & AI-Native Application Platform** that runs on **your own SQL Server or PostgreSQL database** — self-hosted anywhere (cloud, on-prem, air-gapped) or fully managed via **[MJ Central](https://central.memberjunction.com)**.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/sovereign-pipeline-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/readme/sovereign-pipeline-light.svg">
    <img alt="MemberJunction Sovereign AI Architecture: Connect Existing Systems, Govern in Your Database, Ship Sovereign AI & Applications" src="./docs/assets/readme/sovereign-pipeline-light.svg" width="100%">
  </picture>
</p>

---

## Why Not DIY Glue or a SaaS Black Box?

| Capability | DIY Stack *(ORM + Auth + LangGraph + SPA)* | Proprietary SaaS Black Box | **MemberJunction** |
|---|---|---|---|
| **Data Ownership & Residency** | You own it, but build every pipeline | Vendor-owned, API-throttled export | **100% yours** — standard SQL Server or PostgreSQL |
| **Cross-System Unification** | Custom ETL scripts per vendor | Siloed inside one vendor's schema | **Integration Engine + Live External Data Sources + Organic Keys** |
| **Schema → Working App** | Hand-coded models, DTOs, APIs, UI | Low-code ceiling, rigid limits | **Continuous CodeGen** — typed isomorphic ORM, GraphQL/REST, UI |
| **Viewing & Exploration** | Build tables, filters & charts per screen | Fixed vendor list views | **10 pluggable View Modes + Just Ask AI** on every entity automatically |
| **Security & Compliance** | Months of custom RBAC/audit plumbing | Opaque multi-tenant boundaries | **Native DB RLS + Trinary Field-Level Security + Automatic Audit** |
| **AI Model Portability** | Custom wrappers or single-vendor SDK | Locked to vendor's bundled LLM | **34+ cloud & local providers**, DB failover, cost tables in your DB |
| **Agent Governance & Evals** | Build HITL, ACLs, memory & evals yourself | Limited observability & prompt control | **Payload ACLs, Plan Mode HITL, 3-tier Memory, MJ Bench & Rubrics** |
| **Composable Business Apps** | Build CRM/Tasks/Orders from scratch | Expensive add-on modules | **14 Open BizApps** installed with `mj app install` |
| **Deployment Freedom** | Self-host only | Vendor cloud only | **Self-host anywhere, air-gapped, or managed on [MJ Central](https://central.memberjunction.com)** |

> [!TIP]
> Want an honest, dimension-by-dimension engineering comparison (including when *not* to choose MJ)? Read **[MemberJunction vs. Next.js / Supabase / Rails / Django](./guides/FRAMEWORK_COMPARISON.md)** and **[MemberJunction vs. LangGraph / CrewAI / AutoGen](./guides/AGENT_FRAMEWORK_COMPARISON.md)**.

---

## 1 SQL Table → 4 Platform Layers

MemberJunction is **database-first and metadata-driven**. You own every line of SQL DDL (applied atomically via [Skyway](https://github.com/MemberJunction/skyway)). Run `mj codegen`, and one table fans out across four synchronized layers — with **one TypeScript object model shared identically across server, browser, CLI, background jobs, and AI agents**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/readme/four-layers-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/readme/four-layers-light.svg">
    <img alt="1 SQL Table Fans Out Into 4 MemberJunction Layers: Database, Isomorphic ORM & API, AI & Logic, UI & Open Apps" src="./docs/assets/readme/four-layers-light.svg" width="100%">
  </picture>
</p>

### Interactive Code Walkthrough

Click any layer below to inspect copy-paste-verified MemberJunction TypeScript:

<details open>
<summary><strong>Layer 1 · Isomorphic Entity ORM — Write Once, Run on Server &amp; Browser</strong></summary>

```typescript
import { Metadata, RunView } from '@memberjunction/core';
import { OrderEntity } from 'mj_generatedentities';

// Identical code on Node.js (SQL Server / PostgreSQL) and in the Browser (GraphQL)
const md = new Metadata();
const order = await md.GetEntityObject<OrderEntity>('Orders');
await order.Load(orderId);
order.Status = 'Confirmed';

if (!(await order.Save())) {
  console.error(order.LatestResult?.CompleteMessage);
}

// Strongly typed queries with Native RLS, Field-Level Security, and caching built in
const rv = new RunView();
const openOrders = await rv.RunView<OrderEntity>({
  EntityName: 'Orders',
  ExtraFilter: `Status = 'Confirmed' AND TotalAmount > 500`,
  OrderBy: 'OrderDate DESC',
  ResultType: 'entity_object'
});
```

</details>

<details>
<summary><strong>Layer 2 · Provider-Agnostic AI (34+ Providers) — Standalone or Metadata-Driven</strong></summary>

```typescript
// Standalone (@memberjunction/ai) — zero database required; swap providers in 1 import
import { ChatMessageRole } from '@memberjunction/ai';
import { AnthropicLLM } from '@memberjunction/ai-anthropic';

const llm = new AnthropicLLM(process.env.AI_VENDOR_API_KEY__ANTHROPICLLM!);
const reply = await llm.ChatCompletion({
  model: 'claude-sonnet-4-5-20250929',
  messages: [{ role: ChatMessageRole.user, content: 'Draft an executive renewal summary.' }]
});

// MJ-Integrated — DB model pools, instant failover, Nunjucks templates & cost rollups
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIPromptParams } from '@memberjunction/ai-core-plus';

const runner = new AIPromptRunner();
const params = new AIPromptParams();
params.prompt = renewalPrompt;
params.data = { order: order.GetAll() };
const result = await runner.ExecutePrompt(params);
```

</details>

<details>
<summary><strong>Layer 3 · Governed AI Agents — Payload ACLs, Plan Mode &amp; User Security</strong></summary>

```typescript
import { AgentRunner } from '@memberjunction/ai-agents';

// Executes AS currentUser — respects Native DB RLS, Field-Level Security & audit logs
const runner = new AgentRunner();
const run = await runner.ExecuteAgent({
  agentId: 'chief-of-staff-agent-uuid',
  conversationMessages: [
    { role: 'user', content: 'Audit overdue renewals and propose next actions.' }
  ],
  contextUser: currentUser,
  onProgress: (step) => console.log(`[${step.step}] ${step.message}`)
});
```

</details>

<details>
<summary><strong>Layer 4 · Metadata-Driven Actions — One Business Logic Seam for UI, Jobs &amp; Agents</strong></summary>

```typescript
import { RegisterClass } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';

@RegisterClass(BaseAction, 'Approve Purchase Order')
export class ApprovePurchaseOrderAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    // Invocable from Explorer buttons, Cron schedules, TaskGraph DAGs, and AI Agents
    return {
      Success: true,
      ResultCode: 'SUCCESS',
      Message: 'Purchase order approved and ledger entry queued.'
    };
  }
}
```

</details>

<details>
<summary><strong>Layer 5 · Composable Open Apps — Install Complete Verticals &amp; Connectors via CLI</strong></summary>

```bash
# Install an Open App (creates isolated schema, applies Skyway migrations, wires API & UI)
mj app install https://github.com/MemberJunction/bizapps-tasks
mj app install https://github.com/MemberJunction/bizapps-orders

# Install an external system connector on demand
mj app install https://github.com/MemberJunction/Integrations/CRM/HubSpot
```

</details>

---

## Five Enterprise Pillars

### 1. Unify Existing Systems Without Rip-and-Replace
- **Incremental Data Sync** — [`@memberjunction/integration-engine`](./packages/Integration/README.md) syncs records with watermarks, transform pipelines, and conflict resolution using decoupled Open App connectors from [`MemberJunction/Integrations`](https://github.com/MemberJunction/Integrations) (Salesforce, HubSpot, NetForum, Rhythm, MemberSuite, iMIS, QuickBooks, and more).
- **Live External Data Sources (Zero Replication)** — expose **Snowflake, Databricks, MongoDB, Oracle, MySQL, PostgreSQL, and SQL Server** tables as governed read-only MJ Entities and Queries ([guide](./guides/EXTERNAL_DATA_SOURCES_GUIDE.md)).
- **Organic Keys, IS-A Inheritance & Semantic Graphs (Canon)** — link records across disconnected systems by natural business keys (email, domain, tax ID) and build governed knowledge graphs over documents and structured entities ([guide](./guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md)).

### 2. Sovereign, Multi-Model AI & Data Exploration You Control
- **Zero LLM vendor lock-in** — route prompts and agents across **34+ providers** (OpenAI, Anthropic, Google Gemini, Azure, AWS Bedrock, Vertex, Mistral, Groq, xAI, Ollama, LM Studio, llama.cpp, ElevenLabs, HeyGen) with DB-driven failover and relational token/cost tracking stored in **your** database.
- **Agents as governed platform citizens** — defined as versioned metadata (`LoopAgentType`, `FlowAgentType`, `RealtimeAgentType`) running **as the calling user**, inheriting every row-level and field-level security rule automatically.
- **Production guardrails built in** — declarative **Payload ACLs** restrict what sub-agents can see or write; **Plan Mode** pauses for human approval before executing actions; **3-tier Governed Memory** consolidates facts with contradiction sweeps; **MCP & Google A2A** servers expose tools cleanly to external clients.

<table>
<tr>
<td width="50%" valign="top">
  <img src="./docs/assets/readme/screen-agent-governance.png" alt="MJ My Agents — Governance policies, approvals, wake rules, persona, and role-based sharing controls" width="100%">
  <br />
  <strong>Agent Governance Studio</strong><br />
  <sub>Configure approvals, wakes, personas, governance policies, and user/role sharing without a code deploy.</sub>
</td>
<td width="50%" valign="top">
  <img src="./docs/assets/readme/screen-explorer-grid.png" alt="MJ Data Explorer — High-density Grid view over 15,429 records with Just Ask AI, Totals, Rules, and Export" width="100%">
  <br />
  <strong>High-Density Grid &amp; Just Ask AI</strong><br />
  <sub>Instant filtering, live aggregates, conditional rules, Excel/CSV export, and AI-assisted view configuration across any table.</sub>
</td>
</tr>
</table>

### 3. Defense-in-Depth Security & Auditability
- **Native Database Row-Level Security (RLS)** — session identity stamped per request via `SESSION_CONTEXT` (SQL Server) and `FORCE ROW LEVEL SECURITY` (PostgreSQL) ([guide](./guides/NATIVE_RLS_GUIDE.md)).
- **Trinary Field-Level Security (FLS)** — role-based `Allow` / `Deny` / `No Access` enforced across GraphQL, REST, MCP, AI agent contexts, derived vector indexes, and caches — with zero exempt bypasses ([guide](./guides/FIELD_LEVEL_SECURITY_GUIDE.md)).
- **Built-in Compliance Primitives** — automatic **Record Changes** version history on every save/delete, **AES-256-GCM** field encryption, **Unified Permissions**, pluggable SSO (**Auth0, Microsoft Entra/MSAL, Okta, AWS Cognito, Google, WorkOS**), passwordless **Magic Link** portals, and encrypted `.mjdiag` diagnostic bundles.

### 4. One Isomorphic TypeScript Stack — SQL Server & PostgreSQL
- **Database-first, atomic upgrades** — you own every DDL statement; [Skyway](https://github.com/MemberJunction/skyway) applies checksum-verified, single-transaction migrations with full **SQL Server & PostgreSQL** parity.
- **Write business logic once** — `BaseEntity`, `RunView`, `RunQuery`, and `Remote Operations` execute identically on the server (`SQLServerDataProvider` / `PostgreSQLDataProvider`) and browser (`GraphQLDataProvider`), eliminating DTO drift.
- **Frontend freedom (`L0 → L3`)** — ship immediately with **MJ Explorer** (Angular 21 + reusable `L1`/`L2` widget library), build in **React** via `@memberjunction/react-runtime`, or consume the framework-agnostic TS core from Next.js, Vue, or Svelte ([UI Layering Guide](./guides/UI_LAYERING_GUIDE.md)).

### 5. Composable Open Apps & 14 Public BizApps
Stop rebuilding foundational business domains. MemberJunction's **[Open Apps](./packages/OpenApp/README.md)** architecture packages schemas, migrations, server logic, and UI widgets into versioned apps installed with a single command — **14 public BizApps** compose cleanly on one entity graph (`Common`, `Tasks`, `Accounting`, `Orders`, `Sales`, `Contracts`, `Committees`, `Forms`, `Issues`, `Secure Messaging`, `Sonar`, plus `Collaboration`, `Credentialing`, and `Voting`):

<table>
<tr>
<td width="50%" valign="top">
  <img src="./docs/assets/readme/screen-tasks-gantt.png" alt="BizApps Tasks — Hierarchical WBS and critical-path Gantt timeline built on MemberJunction" width="100%">
  <br />
  <strong>BizApps Tasks (Open App)</strong><br />
  <sub>Multi-person tasks, WBS trees, Kanban boards, critical-path Gantt timelines, and AI suggestions — reusable by every other app.</sub>
</td>
<td width="50%" valign="top">
  <img src="./docs/assets/readme/screen-strategic-plan.png" alt="Custom enterprise strategic planning and OKR application built on MemberJunction" width="100%">
  <br />
  <strong>Custom Enterprise Applications</strong><br />
  <sub>Dashboards, OKRs, AI coaching, approvals, and domain workflows — built directly on your unified entities without exporting data elsewhere.</sub>
</td>
</tr>
</table>

<details>
<summary><strong>View the 14-App BizApps Dependency Map (Quote-to-Cash, Governance, Tasks &amp; More)</strong></summary>

```mermaid
flowchart LR
    subgraph L0["Foundation"]
        Common["Common<br/>People · Orgs · Addresses"]
        Sonar["Sonar<br/>Engagement Scoring"]
    end
    subgraph L1["Core Services"]
        Tasks["Tasks<br/>WBS · Kanban · Gantt"]
        Msg["Secure Messaging<br/>Magic-Link Portal"]
        Voting["Voting"]
    end
    subgraph L2["Domain Modules"]
        Acct["Accounting<br/>AR Subledger · JEs"]
        Contracts["Contracts"]
        Committees["Committees"]
        Forms["Forms"]
        Issues["Issues"]
        Collab["Collaboration"]
        Cred["Credentialing"]
    end
    subgraph L3["Revenue Stack"]
        Orders["Orders<br/>Billing · Subscriptions"]
        Sales["Sales<br/>Pipelines · Forecast"]
    end

    Common --> Tasks & Msg & Voting
    Tasks --> Acct & Contracts & Committees & Forms & Issues & Collab & Cred
    Acct --> Orders
    Orders & Contracts --> Sales

    style L0 fill:#2563eb,stroke:#1d4ed8,color:#fff
    style L1 fill:#0284c7,stroke:#0369a1,color:#fff
    style L2 fill:#0f766e,stroke:#115e59,color:#fff
    style L3 fill:#6d28d9,stroke:#5b21b6,color:#fff
```

Explore every app's schema and packages in **[MemberJunction BizApps](./guides/BIZAPPS_GUIDE.md)**.

</details>

---

## Download & Install

<table>
<tr>
<td width="50%" valign="top">

### Track 1: Self-Host in 60 Seconds

The CLI installer provisions your database (SQL Server or PostgreSQL), runs Skyway migrations and CodeGen, writes config, and starts MJAPI + MJExplorer — resuming from checkpoints if interrupted:

```bash
npm install --global @memberjunction/cli

mkdir my-mj && cd my-mj
mj install        # Interactive setup (or --yes for defaults)
mj doctor         # Verify environment health
```

**Develop from monorepo source (Node 22+, pnpm 10.33+):**

```bash
git clone https://github.com/MemberJunction/MJ.git && cd MJ
pnpm install               # Always pnpm from repo root
pnpm run build

pnpm run start:api         # GraphQL / REST / MCP / A2A on :4000
pnpm run start:explorer    # MJ Explorer Angular 21 UI on :4201
```

**Docker:** `docker build -f docker/MJAPI/Dockerfile -t memberjunction/api .`

</td>
<td width="50%" valign="top">

### Track 2: Managed Cloud & Architecture Guides

- **[MJ Central](https://central.memberjunction.com)** — Fully managed MemberJunction hosting: the exact same platform, operated for you (zero feature lock-in; move self-hosted anytime).
- **[Building Applications on MJ](./guides/BUILDING_APPS_ON_MJ.md)** — Complete schema-to-app developer hub.
- **[Field-Level Security](./guides/FIELD_LEVEL_SECURITY_GUIDE.md)** & **[Native RLS](./guides/NATIVE_RLS_GUIDE.md)** — Security & compliance architecture.
- **[MemberJunction BizApps](./guides/BIZAPPS_GUIDE.md)** — Full catalog of 14 composable Open Apps.
- **[Deployment Guide](./DEPLOYMENT.md)** · **[v6.0 Upgrade Guide](./UPGRADE-v6.0.md)** · **[v5.0 Upgrade Guide](./UPGRADE-v5.0.md)**
- **[MemberJunction Certified Program](https://docs.memberjunction.org/mjcertified)** — Partner certification for firms delivering client implementations.

</td>
</tr>
</table>

> [!NOTE]
> **Prerequisites:** Node.js 22+ (24 recommended), pnpm 10.33+, and **SQL Server 2019+ (or Azure SQL)** *or* **PostgreSQL 15+**. A curated Claude Code context pack (`CLAUDE.md` + slash commands + skills) ships with every install; refresh anytime with `mj update:claude`.

---

## Technical Appendix

<details>
<summary><strong>Explore All 34+ Supported AI Providers (LLMs, Cloud, Local, Voice, Video, Rerank &amp; Decision)</strong></summary>

| Category | Providers & Packages |
|---|---|
| **Frontier LLMs** | [OpenAI](./packages/AI/Providers/OpenAI) · [Anthropic](./packages/AI/Providers/Anthropic) · [Google Gemini](./packages/AI/Providers/Gemini) · [Mistral](./packages/AI/Providers/Mistral) · [xAI (Grok)](./packages/AI/Providers/xAI) · [MiniMax](./packages/AI/Providers/MiniMax) · [Zhipu (Z.AI)](./packages/AI/Providers/Zhipu) · [Inception](./packages/AI/Providers/Inception) |
| **Enterprise Clouds** | [Azure AI](./packages/AI/Providers/Azure) · [Amazon Bedrock](./packages/AI/Providers/Bedrock) · [Google Vertex](./packages/AI/Providers/Vertex) · [Cloudflare Workers AI](./packages/AI/Providers/Cloudflare) |
| **High-Speed & Routers** | [Groq](./packages/AI/Providers/Groq) · [Cerebras](./packages/AI/Providers/Cerebras) · [Fireworks](./packages/AI/Providers/Fireworks) · [OpenRouter](./packages/AI/Providers/OpenRouter) · [DeepInfra](./packages/AI/Providers/DeepInfra) · [SiliconFlow](./packages/AI/Providers/SiliconFlow) · [HuggingFace](./packages/AI/Providers/HuggingFace) · [SystemOne](./packages/AI/Providers/SystemOne) |
| **Local / Air-Gapped** | [Ollama](./packages/AI/Providers/Ollama) · [LM Studio](./packages/AI/Providers/LMStudio) · [llama.cpp](./packages/AI/Providers/LlamaCpp) · [Local Embeddings](./packages/AI/Providers/LocalEmbeddings) |
| **Audio, Video, Image & Rerank** | [ElevenLabs](./packages/AI/Providers/ElevenLabs) · [AssemblyAI](./packages/AI/Providers/AssemblyAI) · [Inworld](./packages/AI/Providers/Inworld) · [HeyGen](./packages/AI/Providers/HeyGen) · [Black Forest Labs (FLUX)](./packages/AI/Providers/BlackForestLabs) · [Cohere Rerank](./packages/AI/Providers/Cohere) · [Pinecone Vectors](./packages/AI/Vectors/Providers/Pinecone) |

Browse the full provider capability matrix in [`packages/AI/README.md`](./packages/AI/README.md).

</details>

<details>
<summary><strong>Platform Scale: 380+ Modular TypeScript Packages (370 Published on npm)</strong></summary>

| Subsystem | Packages | Key Capabilities | Entry Point |
|---|---:|---|---|
| **AI, Agents & Knowledge** | 106 | 34+ providers, Loop/Flow/Realtime agents, Prompt Engine, Vector Sync, Content Pipeline, Semantic Graphs, Computer Use, MCP & A2A servers | [`packages/AI`](./packages/AI/README.md) |
| **Angular UI & React** | 109 | MJ Explorer shell, 10-mode Entity Viewer, Dashboards, Forms, Conversations, Flow Editor, Testing Workbench, `L1`/`L2` generics, React Runtime | [`packages/Angular`](./packages/Angular/README.md) |
| **Core, Server & Dual-DB** | ~45 | Isomorphic `@memberjunction/core`, SQL Server & PostgreSQL providers, CodeGen, Skyway migrations, MJServer, API Keys, Encryption, Version History | [`packages/MJCore`](./packages/MJCore/readme.md) |
| **Actions, Workflows & Comms** | 45 | Actions, [TaskGraph](./packages/TaskGraph/README.md), [WorkQueue](./packages/WorkQueue/README.md) (DB/SQS/Service Bus/PubSub), Record Set Processing, Scheduling, Email/SMS, eSignature, Split Tests | [`packages/Actions`](./packages/Actions/README.md) |
| **Integrations, External Data & Open Apps** | 20 | Integration Engine, Live External Data Sources (Snowflake, Databricks, MongoDB, Oracle, MySQL, PG, SQL), Open App Engine | [`packages/Integration`](./packages/Integration/README.md) |
| **Testing, Rubrics & Diagnostics** | 11 | Multi-oracle Testing Framework, MJ Bench, Calibrated Rubrics, encrypted `.mjdiag` Diagnostic Bundles, Standards CLI | [`packages/TestingFramework`](./packages/TestingFramework/README.md) |

Full package directory: [`packages/README.md`](./packages/README.md) · Codebase LOC history: [`stats/README.md`](./stats/README.md).

</details>

<details>
<summary><strong>Companion Projects, Upgrading &amp; Contributing</strong></summary>

- **Also in the MemberJunction org:** [More Cheese](https://github.com/MemberJunction/more-cheese) *(demo association composed from 9 BizApps)* · [Loom](https://github.com/MemberJunction/loom) *(causal data simulation engine)* · [Forge](https://github.com/MemberJunction/Forge) *(AI-native desktop SQL IDE)* · [Skyway](https://github.com/MemberJunction/skyway) *(Flyway-compatible TypeScript migration engine)*
- **Developer Guides & CLI:** [Developer Guides Index](./guides/README.md) · [CLI Reference (32 domains)](./packages/MJCLI/README.md) · [UI Layering Guide](./guides/UI_LAYERING_GUIDE.md)
- **Upgrading:** [v6.0 Upgrade Guide](./UPGRADE-v6.0.md) · [v5.0 Upgrade Guide](./UPGRADE-v5.0.md) · [General Upgrade Procedure](./UPDATES.md)
- **Contributing:** [Contributing Guide](./CONTRIBUTING.md) · [Engineering Standards (`CLAUDE.md`)](./CLAUDE.md) · [Issues](https://github.com/MemberJunction/MJ/issues) · [Discussions](https://github.com/MemberJunction/MJ/discussions)

</details>

---

## License

MemberJunction's entire source code is public on GitHub under the **[Business Source License 1.1](./LICENSE)**:

| Use Case | Terms |
|---|---|
| **Your Own Internal Business Operations** | **Free** — full production use for your organization |
| **Nonprofits (501(c)(3)/(4)/(5)/(6) & Affiliates)** | **Free Forever** — unrestricted production use across your organizational family |
| **Long-Term Open Source Guarantee** | Automatically converts to the **MIT License** 4 years after each version's release *(v5.x and earlier remain ISC)* |
| **Agencies & Consulting Firms Serving Clients** | Requires **[MemberJunction Certified Program](https://docs.memberjunction.org/mjcertified)** authorization |

---

<p align="center">
  <a href="https://docs.memberjunction.org">Documentation</a> ·
  <a href="https://central.memberjunction.com">MJ Central</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a> ·
  <a href="https://github.com/MemberJunction/MJ/discussions">Discussions</a> ·
  <a href="https://github.com/MemberJunction/MJ/issues">Issues</a> ·
  <a href="mailto:support@memberjunction.org">Support</a>
</p>

<p align="center">
  <sub>MemberJunction · Sovereign AI &amp; Enterprise Data Platform · SQL Server &amp; PostgreSQL · TypeScript · Angular 21 &amp; React · BUSL-1.1 → MIT</sub>
</p>
