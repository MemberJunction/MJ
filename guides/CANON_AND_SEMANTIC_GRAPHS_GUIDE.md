# Canon & Semantic Graphs Guide

> **Turn scattered policies, KPI definitions, and institutional know-how into one governed source of truth that both people and AI agents can trust.**
>
> *New to Canon and Semantic Graphs? Start with the plain-English overview below. Building, integrating, or administering MemberJunction? Jump straight to [Start Here — Navigate This Guide by Role](#start-here--navigate-this-guide-by-role) or the [Technical Reference](#technical-reference-packages--companion-guides).*

---

## Executive & Business Analyst Overview

### Why This Exists: The Organizational Knowledge Problem

Every growing organization runs on shared agreements:

- *What exactly qualifies someone as an "Active Member"?*
- *Which formula do we report for "Net Retention" at the board meeting?*
- *What approval threshold applies to vendor contracts over \$50,000?*
- *Which operational procedure governs a refund exception — and which committee owns updates to it?*

In most companies, the answers live everywhere and nowhere at once: buried across wikis, slide decks, spreadsheets, PDF handbooks, email threads, long-tenured employees' heads, and one-off AI prompts. When someone asks a question — or asks an AI assistant to draft a report or take action — traditional keyword search and standard AI document retrieval can only find *similar-sounding paragraphs*.

Finding similar text is not the same as knowing organizational truth. Standard document search cannot reliably tell:

- **What is official** versus a brainstorming memo, rough draft, or local team workaround.
- **What is current** versus a policy that was quietly replaced six months ago.
- **What takes precedence** when an informal department manual conflicts with board-approved bylaws.
- **Who approved it** and which real-world data, query, or source document backs it up.
- **Who is allowed to see it** when sensitive HR, legal, financial, or board materials sit alongside everyday reference guides.

When that context is missing, teams report conflicting KPIs in the same meeting, new hires follow outdated procedures, and AI assistants sound polished while citing superseded rules or guessing at business definitions.

---

### Semantic Graphs in Plain English

A **Semantic Graph** is a living map of how your business actually works — not just a folder of files, and not just rows in a database.

On this map, the landmarks are the core concepts your teams talk about every day:

- **Policies** — governing rules, bylaws, compliance mandates, approval thresholds, and eligibility criteria.
- **Metrics** — official KPIs, financial calculations, retention formulas, and operational benchmarks.
- **Processes** — repeatable operating procedures and multi-step business workflows.
- **Roles** — committees, stewards, owners, and decision-making authorities.
- **Domains** — functional umbrellas (such as Finance, Membership, or Operations) that organize related concepts.
- **Terms** — shared vocabulary and canonical customer, member, or account definitions.

The paths connecting those landmarks are **meaningful relationships** that explain how your business fits together: a policy *governs* an action, an approved query *measures* a metric, a cohort view *defines* a term, a newer rule *supersedes* an older one, one process *depends on* another, a concept is *sourced from* an official manual, or two statements are flagged because one *contradicts* the other.

What makes a MemberJunction Semantic Graph especially practical is that it is **anchored directly to your live system** — your real entities, governed views, approved queries, automated actions, AI skills, and workflows — and supports **effective dates** (*effective from* and *effective to*), so everyone knows what applied last quarter versus what governs today.

---

### Canon in Plain English: Your Governed Source of Truth

While a Semantic Graph gives you a connected map of concepts (useful on its own for organizing documents, team notes, or entity networks), **Canon** adds the discipline required for institutional trust: **governance, authority, and accountability**.

Canon separates durable, organization-wide truth from everyday tactical notes and unverified AI guesses. Every piece of canonical knowledge moves through a clear, auditable lifecycle:

1. **Capture & Propose (Draft / Proposed):** Candidate knowledge enters Canon from policy manuals and SOPs ingested through the Content Pipeline (MemberJunction's document ingestion engine), imported industry taxonomies, or patterns surfaced by AI agents. (By contrast, team documents in MJ Docs — MemberJunction's built-in markdown documents — feed a separate non-Canon knowledge graph by default and only enter Canon when a source is explicitly configured to propose into a Canon graph.) Inside Canon, nothing silently overwrites official truth; new discoveries arrive as **Draft** or **Proposed** candidates linked directly to their source documents.
2. **Gather Real Evidence:** Candidates accumulate verifiable backing before anyone ratifies them: clickable citations to source excerpts, explicit **authority tiers** (so *Bylaws* and *Board Policy* outrank *Executive SOP*, *Department Practice*, *Reference*, and *Inferred* notes), real-world usage signals, and optional before-and-after answer tests that check whether a proposed definition measurably improves answers.
3. **Independent Review & Human Stewardship:**
   - **Safe-by-default guardrails:** Aside from the smart-ON **Agent Learning: Canon Cycle Workflow** (`canon.learning.dreamingEnabled = true`, which ships with `$0` no-op guards when no D61-eligible new/changed samples or fewer than 2 distinct credentialed models exist and a shared `$1.00` pre-call cost ceiling), autonomous Canon capabilities — including D46 pre-action governing policies, Harness Refiner, usage retrospectives, and automatic AI context injection — ship turned off until an administrator intentionally enables them. High-stakes changes — **Policies**, **Processes**, anything that **contradicts or supersedes** approved knowledge, and anything derived from **untrusted external sources** — always require human approval.
   - **Independent AI triage with blind-sample auditing:** When enabled, an independent AI reviewer (designed to use a different model from the one that proposed the change whenever both models are recorded) helps triage routine items. To measure how closely AI and human judgment align without anchoring reviewers, a blind sample of proposals (10% by default) keeps the AI's recommendation hidden until the human steward makes a decision.
   - **Time-boxed Provisional adoption:** When an organization needs to use an emerging definition right away, stewards can mark it **Provisional** (explicitly labeled as unratified) with a review deadline; once the scheduled expiry check is enabled, overdue items return to the review queue to approve, extend, or retire.
4. **Graduate to Official Canon (Approved):** Once ratified, a concept becomes **Approved Canon** — trusted, citable, ranked by authority, and ready for employees and AI alike. Unanswered or ambiguous questions immediately log gap alerts for stewards, and once scheduled governance checks are enabled, Canon regularly checks for contradictions, staleness, and metric threshold breaches. When rules evolve later, older definitions are cleanly **Deprecated** rather than deleted, preserving institutional memory.

---

### How It Works Together in MemberJunction

```mermaid
flowchart LR
    subgraph S1["Step 1: Knowledge & Signals"]
        direction TB
        K1["Policies, Bylaws & SOPs"]
        K2["Imported Taxonomies & Manuals"]
        K3["AI Observations & Usage"]
    end

    subgraph S2["Step 2: Evidence & Stewardship"]
        direction TB
        E1["Draft & Proposed Queue"]
        E2["Source Citations & Answer Tests"]
        E3["Independent AI Triage + Human Approval"]
        E1 --> E2 --> E3
    end

    subgraph S3["Step 3: Governed Canon & Graphs"]
        direction TB
        C1["Approved Concepts & Relationships"]
        C2["Authority Tiers & Effective Dates"]
        C3["Live Links to Data, Queries & Workflows"]
    end

    subgraph S4["Step 4: Trusted Outcomes"]
        direction TB
        O1["Grounded AI Agents & Skip Analytics"]
        O2["Consistent KPIs & Analytics"]
        O3["Proactive Alerts for Stewards"]
    end

    S1 --> S2 --> S3 --> S4

    GUARD["Protected End-to-End: Role-Based Graph Access, Source-Based Access Control & Safe-by-Default Guardrails"]
    S2 -.-> GUARD
    S3 -.-> GUARD
    S4 -.-> GUARD
```

#### Real-World Business Scenarios

- **Consistent KPIs Across Teams and AI:** Finance, Marketing, and Operations no longer debate what counts as an "Active Member" or "Net Retention." The canonical concept is defined once and linked directly to the governed cohort view and approved query that compute it. Analysts running governed reports, Skip (MemberJunction's AI analytics assistant), and AI agents (once Canon context routing is enabled) all draw from the same definition — and when a question matches two similarly named concepts, Canon asks for clarification instead of guessing.
- **Catching Policy Contradictions Before They Spread:** When leadership updates a refund policy in a new executive manual while an older handbook still quotes the previous refund window, Canon's authority tiers establish clear precedence. Once the scheduled contradiction sweep is enabled (or run on demand), Canon scans related approved concepts and flags conflicting statements for a human steward to resolve before employees or agents act on stale guidance.
- **Time-Traveling Policy Answers with Effective Dates:** An auditor asking *"Which contract approval threshold applied on November 15 of last year?"* and a manager asking *"What threshold applies today?"* both get accurate, defensible answers — because concepts carry effective-date windows evaluated against the requested date.
- **Keeping Sensitive Board, HR, and Financial Knowledge Scoped:** Executive committees, Legal, and HR teams place confidential policies in their own restricted Canon graph — every new graph is locked down by default until access is explicitly granted. When a human steward approves a policy in that restricted graph, it becomes visible only to authorized readers of that graph. For unapproved drafts or automated discoveries, Canon also checks who can read the underlying source documents across both the person asking and every participant in a shared conversation, automatically hiding or redacting details whenever anyone in the room lacks access.

---

## Start Here — Navigate This Guide by Role

Use this map to jump directly to the technical sections most relevant to your role:

| Your Role | Recommended Sections |
|---|---|
| **Business Analysts & Knowledge Stewards** | [Core Canon Substrate & Agent Notes Comparison](#1-overview-canon--the-semantic-graph-substrate) · [Concept & Edge Approval Gates](#4-concept--edge-approval-gate) · [Proposal Governance & Promotion Pipeline](#7-proposal-governance--promotion-pipeline) · [Provisional Status & Expiry Ratification](#provisional-status--expiry-ratification) · [Concept Profiles & Usage Retrospectives](#8-concept-profiles-learning-cycles-policy-hooks--usage-grounding) · [Health Scorecards & Workflow Health](#per-graph-health-scorecards--workflow-health) · [Taxonomy Import & Bundle Export](#taxonomy--semantic-model-importers) · [Optional Demonstration Dataset](#optional-demonstration-dataset) |
| **AI & Agent Builders** | [Content Ingestion & MJ Docs Indexing](#5-content-ingestion-graphstage--mj-docs-indexing) · [Context Resolution, Ambiguity & Markdown Rendering](#6-graph-resolution-path-finding-search--markdown-rendering) · [Independent AI Reviewer & Blind Holdout](#independent-ai-reviewer--server-only-blind-holdout-store) · [Counterfactual Replay Verification](#counterfactual-replay-verification) · [Post-Approval Contradiction Sweep](#post-approval-contradiction-sweep) · [Offline Learning Cycles & Governing Policy Hooks](#8-concept-profiles-learning-cycles-policy-hooks--usage-grounding) · [Executable Canon: Workflow Promotion & Drift](#9-evaluation-health-scorecards--executable-canon-telemetry) · [Skip Context Bridge](#skip-client--skip-brain-context-bridge) |
| **Application Developers & Architects** | [Packages & Companion Guides](#technical-reference-packages--companion-guides) · [Schema, Entities, Edge Contracts & Graph Links](#2-schema-entities--edge-contracts) · [Content Pipeline & MJ Docs Indexing](#5-content-ingestion-graphstage--mj-docs-indexing) · [Path Finding & Search Scope Lanes](#6-graph-resolution-path-finding-search--markdown-rendering) · [Lazy Per-Graph Loading & Scale](#lazy-per-graph-loading--scale-architecture) · [Metric Threshold Triggers & Importers](#10-taxonomy-importers-metric-threshold-triggers--skip-context-bridge) · [Automated Test Coverage](#12-automated-test-coverage) |
| **Security & Database Administrators** | [Access Control, Visibility & Provenance Redaction](#3-access-control-visibility--redaction) · [Concept & Edge Approval Gates](#4-concept--edge-approval-gate) · [Proposal Ledger & Server-Only Field Guards](#proposal-ledger--server-only-field-guards) · [Dual-Database Parity (SQL Server & PostgreSQL 16+)](#dual-database-parity-sql-server--postgresql-16) · [Safe-by-Default Configuration Reference](#safe-by-default-configuration-reference) · [Recommended Host Rollout Sequence](#recommended-host-rollout-sequence) |

---

## Technical Reference: Packages & Companion Guides

**Read this before modeling Semantic Graphs (`MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edges`), configuring Content Pipeline Graph Overlays (`GraphStage`), operating Canon promotion and governance workflows, or working with Executable Canon workflow intelligence.**

- **Packages**:
  - [`@memberjunction/core-entities`](../packages/MJCoreEntities/package.json) — Generated entity classes for the Semantic Graph substrate and Canon governance, proposal ledger, evaluation, scorecard, and metric-trigger tables, plus `GraphEngine` (including lazy per-graph concept loading via `GraphEngine.EnsureGraphConceptsLoaded`), `CanonGraphEngine`, `RenderCanonDocumentMarkdown`, `GraphAccessPolicyRegistry`, `ContentItemProvenancePolicy`, `ContentChunkProvenancePolicy`, `GraphConceptProvenancePolicy`, `LoadProvenanceAccessPolicies`, `GraphFindPathOperation`, `GraphAcknowledgeMetricTriggerEventOperation`, the Canon Proposal Ledger (`RecordCanonProposal`, `ApplyAutomaticProposalPromotion`, `ProcessExpiredProvisionalProposals`), and taxonomy importers (`ICanonTaxonomyImporter`, `RunCanonTaxonomyImport`, `SkosCanonImporter`, `ExportCanonGraphBundle`, `CanonBundleImporter`, `ApacheOssieCanonImporter`)
  - [`@memberjunction/core-entities-server`](../packages/MJCoreEntitiesServer/package.json) — Server entity governance gates (`MJGraphConceptEntityServer`, `MJGraphEdgeEntityServer`, `MJGraphEntityServer`, `MJGraphLinkEntityServer`, `MJAIAgentLearningCycleProposalEntityServer`, `MJGraphScorecardRunEntityServer`, `MJGraphMetricTriggerEntityServer`, `MJGraphMetricTriggerEventEntityServer`), blind-review holdout isolation ([`CanonProposalBlindSampleRedactor.ts`](../packages/MJCoreEntitiesServer/src/custom/CanonProposalBlindSampleRedactor.ts)), evidence and trigger read-security hooks, `GraphFindPathServerOperation`, and `GraphAcknowledgeMetricTriggerEventServerOperation`
  - [`@memberjunction/core-actions`](../packages/Actions/CoreActions/package.json) — `GetGraphContextAction` (`Get Graph Context`), `FindGraphPathAction` (`Find Graph Path`), `ProposeCanonDomainsAction` (`Propose Canon Domains`), `ReviewCanonProposalsAction` (`Review Canon Proposals`), `RunCanonDreamingCycleAction` (`Run Canon Dreaming Cycle`), `RunCanonHarnessRefinerAction` (`Run Canon Harness Refiner`), `RunCanonScorecardAction` (`Run Canon Scorecard`), `RunCanonWorkflowHealthAction` (`Run Canon Workflow Health`), `ProposeCanonRetrospectivesAction` (`Propose Canon Retrospectives`), `ImportCanonTaxonomyAction` (`Import Canon Taxonomy`), `ExportCanonBundleAction` (`Export Canon Bundle`), `EvaluateCanonMetricTriggersAction` (`Evaluate Canon Metric Triggers`), `RunRecordProcessAction` (`Run Record Process`), plus the 7 Agent Learning Canon Cycle Workflow actions (`RunAgentLearningCycleAction` / `Run Agent Learning Cycle`, `AgentLearningSyncMemoryAction` / `Agent Learning: Sync Agent Memory`, `AgentLearningRunDreamingStageAction` / `Agent Learning: Run Dreaming Stage`, `AgentLearningVerifyAndReviewProposalsAction` / `Agent Learning: Verify and Review Proposals`, `AgentLearningProcessProvisionalExpiryAction` / `Agent Learning: Process Provisional Expiry`, `AgentLearningFinalizeCycleAction` / `Agent Learning: Finalize Learning Cycle`, `AgentLearningNotifyStewardQueueAction` / `Agent Learning: Notify Steward Queue`)
  - [`@memberjunction/content-pipeline-base`](../packages/ContentPipeline/base/README.md) — `ContentSourceGraphOverlayConfig`, `ResolveGraphOverlayConfig`, `GraphTypeDescriptor`, `GraphConceptTypeDescriptor`, `GraphAuthorityTierDescriptor`, `BaseConceptSynthesizer`, `IGraphModelExtractor`, `GetAuthorityTierRank`, `DEFAULT_GRAPH_OVERLAY_MAX_COST_USD`
  - [`@memberjunction/content-pipeline`](../packages/ContentPipeline/engine/README.md) — `GraphStage` (`@RegisterClass(BasePipelineStage, 'Graph')`), `EntityGraphOverlayStore`, `GraphEvidenceRetractor`, `ArtifactGraphIndexer`, `ManagedPromptConceptSynthesizer`, `ValidateModelExtractionOutput`, `CanonConceptProfileBuilder`, `CanonUsageMeasuresProposer`, post-approval contradiction sweep ([`CanonContradictionSweep.ts`](../packages/ContentPipeline/engine/src/graph/CanonContradictionSweep.ts)), and extraction evaluation persistence (`ComputeExtractionEvalTotalsFromPromptRuns`)
  - [`@memberjunction/ai-agents`](../packages/AI/Agents/package.json) — Unified context resolver ([context resolver](../packages/AI/Agents/src/canon/CanonContextResolver.ts), [context configuration](../packages/AI/Agents/src/canon/CanonContextConfig.ts)), independent AI proposal reviewer ([proposal AI reviewer](../packages/AI/Agents/src/canon/CanonProposalAIReviewer.ts)), counterfactual replay verifier ([replay verifier](../packages/AI/Agents/src/canon/CanonReplayVerifier.ts)), offline learning services ([dreaming cycle service](../packages/AI/Agents/src/learning/CanonDreamingCycleService.ts), [harness refiner service](../packages/AI/Agents/src/learning/CanonHarnessRefinerService.ts), [verification router](../packages/AI/Agents/src/learning/CanonVerificationRouter.ts)), pre-action governing policy hook ([governing policy hook](../packages/AI/Agents/src/hooks/CanonD46GoverningPolicyHook.ts)), usage retrospective proposer ([retrospective proposer](../packages/AI/Agents/src/canon/CanonRetrospectiveProposer.ts)), and the Skip context bridge ([Skip bridge](../packages/AI/Agents/src/canon/CanonSkipBridge.ts))
  - [`@memberjunction/clustering-engine`](../packages/AI/Clustering/package.json) — Steward review-request grouping ([review-request clusterer](../packages/AI/Clustering/src/canon/CanonReviewRequestClusterer.ts)) and read-only near-duplicate concept clustering ([near-duplicate concept finder](../packages/AI/Clustering/src/canon/CanonNearDuplicateConceptFinder.ts))
  - [`@memberjunction/content-autotagging`](../packages/Actions/ContentAutotag/package.json) — `Sweep Canon Contradictions` action ([contradiction sweep action](../packages/Actions/ContentAutotag/src/generic/sweep-canon-contradictions.action.ts))
  - [`@memberjunction/ai-core-plus`](../packages/AI/CorePlus/README.md) — Deterministic `TaskGraph` DAG fingerprinting, Weisfeiler-Lehman similarity, clustering, promotion discovery ([`dag-similarity.ts`](../packages/AI/CorePlus/src/task-graph/dag-similarity.ts)), and saved-workflow health telemetry ([`workflow-telemetry.ts`](../packages/AI/CorePlus/src/task-graph/workflow-telemetry.ts))
- **Companion Guides**:
  - **[Alternate Base Views Guide](ALTERNATE_BASE_VIEWS_GUIDE.md)** — Governed SQL cohort views (`MJ: Entity Alternate Base Views`) that define canonical entity slices (e.g., *Active Subscribers*)
  - **[Content Pipeline, Training, and Retrieval Guide](CONTENT_PIPELINE_GUIDE.md)** — How documents in `MJ: Content Sources` flow through `Discover` → `Extract` → `Tag` → `Segment` → `Embed` → `Graph`
  - **[Workflows and Task Graphs Guide](WORKFLOW_AND_TASK_GRAPH_GUIDE.md)** — How ad-hoc Loop `TaskGraphSpec` runs graduate into durable, deterministic Flow Agents
  - **[Field-Level Security Guide](FIELD_LEVEL_SECURITY_GUIDE.md)** — Role-based per-field Read/Update/Create enforcement across SQL Server and PostgreSQL
  - **[Optional Demonstration Metadata](../metadata-optional/canon-eval-demo/README.md)** — Opt-in `CWRS Wildlife Rescue Canon` demonstration graph, content sources, and answer-evaluation corpus

---

## 1. Overview: Canon & the Semantic Graph Substrate

In MemberJunction, **Canon** is the governed, machine-readable representation of how an organization defines its concepts, computes its metrics, enforces its policies, and executes its recurring processes.

Rather than maintaining a siloed schema solely for Canon, MemberJunction provides a **general-purpose Semantic Graph substrate** (`MJ: Graph Types`, `MJ: Graphs`, `MJ: Graph Concept Types`, `MJ: Graph Concepts`, and `MJ: Graph Edges`). Any graph type with `IsCanon = 1` on `MJ: Graph Types` feeds organizational Canon, and `GraphStage` reads that flag and the type's default columns to decide how concepts from a content source are governed.

### Seeded `MJ: Graph Types` ([`metadata/graph-types/.graph-types.json`](../metadata/graph-types/.graph-types.json))

Organizations can add custom graph types via metadata or UI and set `IsCanon = 1` on any graph type that should contribute to organizational Canon:

| `GraphType.Name` | `IsCanon` | `Rank` | Primary Purpose | `DefaultConceptTaxonomyMode` | `DefaultGroundingMode` | Default `AuthorityTier` |
|---|---|---|---|---|---|---|
| `'Canon'` | `true` | `10` | Governed organizational definitions, bylaws, policies, metrics, and processes anchored to live MJ schema, queries, actions, and workflows | `'Propose Only'` (creates `Status = 'Proposed'` for steward approval) | `'Full Canon'` (grounds concepts to `Entities`, `Alternate Base Views`, `Queries`, `Actions`, and `AI Skills`) | `'Executive SOP'` |
| `'Knowledge'` | `false` | `20` | Document / RAG topic and concept overlay across one or more `MJ: Content Sources` (GraphRAG) | `'Auto Grow'` (creates `Status = 'Approved'` automatically) | `'None'` (or `'Schema and Queries'` when opted in) | `'Reference'` |
| `'Network'` | `false` | `30` | Entity-to-entity relationship networks (e.g., people, organizations, chapters, committees) | `'Constrained'` | `'None'` | `'Reference'` |
| `'Custom'` | `false` | `100` | Application-specific semantic graphs (or custom canonical graphs when `IsCanon = true`) | `'Auto Grow'` unless overridden per source | `'None'` unless overridden | `'Reference'` unless overridden |

> [!NOTE]
> `GraphStage` reads the target graph's `MJ: Graph Types` row through `GraphTypeID`. The type's `IsCanon` determines whether the graph is Canon, and its `DefaultConceptTaxonomyMode` (`'Auto Grow' | 'Constrained' | 'Propose Only'`), `DefaultGroundingMode` (`'Full Canon' | 'None' | 'Schema and Queries'`), and `DefaultAuthorityTierID` columns supply the defaults above (resolved into kebab-case `GraphOverlay` modes `'auto-grow' | 'constrained' | 'propose-only'` and `'full-canon' | 'none' | 'schema-and-queries'`). A source's `GraphOverlay` (in the Content Source `Configuration`, optionally overridden per run) can still override `ConceptTaxonomyMode`, `GroundingMode`, and `AuthorityTier` / `AuthorityTierID`. `GraphOverlay.IsCanon` and `TargetGraphType` apply only when the target graph has no type row, in which case `IsCanon` defaults to `false` and is never inferred from a type name.

### Seeded `MJ: Graph Concept Types` ([`metadata/graph-concept-types/.graph-concept-types.json`](../metadata/graph-concept-types/.graph-concept-types.json))

Concept classifications are configurable and priority-ranked via `MJ: Graph Concept Types` (`Rank` controls UI sorting and tie-breaking during `GraphStage` synthesis, with lower numbers taking higher priority):

| `GraphConceptType.Name` | `Rank` | `IconClass` | Purpose |
|---|---|---|---|
| `'Policy'` | `10` | `fa-solid fa-gavel` | Governing rule, bylaw provision, compliance mandate, threshold, or eligibility requirement |
| `'Metric'` | `20` | `fa-solid fa-chart-line` | Quantifiable KPI, financial calculation, retention formula, or operational benchmark |
| `'Process'` | `30` | `fa-solid fa-gears` | Repeatable business procedure, multi-step operational SOP, or lifecycle workflow |
| `'Role'` | `40` | `fa-solid fa-user-shield` | Organizational role, committee, steward, or decision-making authority |
| `'Domain'` | `50` | `fa-solid fa-layer-group` | High-level functional area or subject-matter umbrella that groups child concepts |
| `'Term'` | `60` | `fa-solid fa-book-bookmark` | Canonical glossary term, entity cohort definition, or domain vocabulary item |
| `'Custom'` | `100` | `fa-solid fa-circle-dot` | Organization-defined custom concept classification |

```mermaid
flowchart TB
    subgraph "1. Content Sources & Ingestion (ContentPipeline)"
        CS1["Content Source A<br/>(Association Bylaws PDF)"]
        CS2["Content Source B<br/>(Finance SOPs)"]
        CS3["Content Source C<br/>(Staff Desk Manual)"]
        PIPE["Discover → Extract → Tag → Segment → Embed"]
        GSTG["GraphStage<br/>(ManagedPromptConceptSynthesizer + ValidateModelExtractionOutput)"]
        CS1 & CS2 & CS3 --> PIPE --> GSTG
    end

    subgraph "2. Semantic Graph Substrate (__mj.Graph*)"
        GT["MJ: Graph Types<br/>(Canon [IsCanon=1], Knowledge, Network, Custom)"]
        GCT["MJ: Graph Concept Types<br/>(Policy [10], Metric [20], Process [30],<br/>Role [40], Domain [50], Term [60], Custom [100])"]
        G["MJ: Graphs<br/>(GraphTypeID → MJ: Graph Types)"]
        GC["MJ: Graph Concepts<br/>(ConceptTypeID → MJ: Graph Concept Types)<br/>+ Specification & AuthorityTier"]
        GE["MJ: Graph Edges<br/>(SourcedFrom, Mentions, BroaderThan,<br/>Describes, Defines, Measures, Implements, Contradicts)"]
        GT --> G
        G --> GC
        GCT --> GC
        G --> GE
    end

    subgraph "3. Grounded MJ Primitives & Executable Canon"
        ABV["MJ: Entity Alternate Base Views<br/>& MJ: Entities (Defines / Describes)"]
        QRY["MJ: Queries<br/>(Measures)"]
        ACT["MJ: Actions & AI Skills<br/>(Implements)"]
        WF["Flow Workflows & TaskGraphs<br/>(DAG Similarity & Health Telemetry)"]
    end

    GSTG --> GC
    GSTG --> GE
    GE --> ABV
    GE --> QRY
    GE --> ACT
    GE --> WF
```

### `MJ: Graph Concepts` vs. `MJ: AI Agent Notes`

A foundational rule of the Canon-First methodology is using **`MJ: Graph Concepts` for durable domain knowledge** and reserving **`MJ: AI Agent Notes` for tactical memory**:

| Dimension | `MJ: Graph Concepts` | `MJ: AI Agent Notes` |
|---|---|---|
| **Scope & Lifespan** | Durable domain definitions, policies, business rules, metrics, and multi-step procedures owned by a `Graph` | Tactical user/company preferences, episodic takeaways, or single-agent reminders |
| **Structure** | Typed (`Domain`, `Term`, `Policy`, `Metric`, `Process`, `Role`), hierarchical (`ParentID`), authority-ranked (`AuthorityTier`), with a structured `Specification` and explicit `GraphEdge` links | Short unstructured text note scoped to an agent, user, or company |
| **Provenance & Conflict Resolution** | Linked to source document chunks via `SourcedFrom` edges; `Contradicts` edges (saved as `Proposed`) mark conflicting statements, and concepts are ranked by `AuthorityTier` (`Bylaws` > `Board Policy` > `Executive SOP` > `Department Practice` > `Reference` > `Inferred`) | Consolidated periodically by `MemoryManagerAgent` with provenance DAG links in `MJ: AI Agent Note Sources` |
| **Grounding** | Explicitly linked via `GraphEdge`s to `MJ: Entities` (`Describes`), `Alternate Base Views` (`Defines`), `MJ: Queries` (`Measures`), and `Actions`/`Skills` (`Implements`) | Unlinked prose |

> [!IMPORTANT]
> When onboarding a large policy manual, operations handbook, or bylaws corpus, **never dump thousands of extracted rules into `MJ: AI Agent Notes`**. Route the corpus through `MJ: Content Sources` with `GraphOverlay` enabled so sections are extracted and synthesized into governed `MJ: Graph Concepts` and `MJ: Graph Edges`.

---

## 2. Schema, Entities & Edge Contracts

All Semantic Graph and Canon governance tables live in the core `__mj` schema with full SQL Server and PostgreSQL 16+ parity.

### Core Semantic Graph Entities

| Entity Name | Table / Base View | Role |
|---|---|---|
| `MJ: Graph Types` | `GraphType` / `vwGraphTypes` | Configurable lookup table of semantic graph types (`Name`, `Description`, `IsCanon`, `Rank`, `IconClass`, `Status`, plus default `ConceptTaxonomyMode`, `GroundingMode`, and `AuthorityTierID`). Seeded via [`metadata/graph-types/.graph-types.json`](../metadata/graph-types/.graph-types.json). |
| `MJ: Graph Concept Types` | `GraphConceptType` / `vwGraphConceptTypes` | Configurable lookup table of concept classifications (`Name`, `Description`, `Rank`, `IconClass`, `Status`). Seeded via [`metadata/graph-concept-types/.graph-concept-types.json`](../metadata/graph-concept-types/.graph-concept-types.json). |
| `MJ: Graph Authority Tiers` | `GraphAuthorityTier` / `vwGraphAuthorityTiers` | Configurable lookup table of authority tiers (`Name`, `Description`, `Rank` precedence order, `Status`). Seeded via [`metadata/graph-authority-tiers/.graph-authority-tiers.json`](../metadata/graph-authority-tiers/.graph-authority-tiers.json). |
| `MJ: Graphs` | `Graph` / `vwGraphs` | Named graph partition (`Name`, `Description`, `GraphTypeID`, `LoadMode` = `'Preload' \| 'OnDemand'`, `Status` = `'Active' \| 'Disabled'`, `StaleMemberPolicy` = `'Hide' \| 'Show With Warning'` defaulting to `'Hide'`, and `PublishNonHumanApprovals` defaulting to `false`). |
| `MJ: Graph Concepts` | `GraphConcept` / `vwGraphConcepts` | Concept node scoped to a `GraphID`, with self-referencing `ParentID` hierarchy, `ConceptTypeID`, `AuthorityTierID`, short `Description`, structured Markdown `Specification`, JSON `Synonyms`, `AuthorityTier` (`string \| null`; seeded tier names are `'Bylaws'`, `'Board Policy'`, `'Executive SOP'`, `'Department Practice'`, `'Reference'`, `'Inferred'`, matched ignoring case and whitespace), nullable `EffectiveFrom` / `EffectiveTo` instants, server-owned `ApprovalMode` / `ApprovedByUserID` / `ApprovedAt` stamps, and `Status` (`'Draft' \| 'Proposed' \| 'Provisional' \| 'Approved' \| 'Deprecated' \| 'Rejected'`). |
| `MJ: Graph Edge Types` | `GraphEdgeType` / `vwGraphEdgeTypes` | Global (`GraphID IS NULL`) or graph-scoped relationship definitions (`Name`, `InverseName`, `IsDirected`, `DefaultWeight`, `AllowStored`). Standard edge types include `BroaderThan`, `SourcedFrom`, `Mentions`, `Describes`, `Defines`, `Measures`, `Implements`, `Governs`, `DependsOn`, `Contradicts`, `AuthoritativeFor`, and `RelatedTo`. Edge type names are matched ignoring case and whitespace (`Related To` and `RelatedTo` name the same type). |
| `MJ: Graph Edge Type Endpoints` | `GraphEdgeTypeEndpoint` / `vwGraphEdgeTypeEndpoints` | Schema constraints restricting which `MJ: Entities` may appear on the `Source` or `Target` side of an edge type. |
| `MJ: Graph Edge Providers` | `GraphEdgeProvider` / `vwGraphEdgeProviders` | Pluggable derived-edge providers (`DriverClass`, `Configuration`, `Sequence`, `IsActive`) that project edges from existing relational FKs (`QueryEntity`, `EntityRelationship`, `TaggedItem`, `MJ: Entity Actions`, `MJ: AI Skill Actions`, `MJ: AI Agent Steps`) at read time without duplicating rows. |
| `MJ: Graph Edges` | `GraphEdge` / `vwGraphEdges` | Polymorphic stored edges connecting `(SourceEntityID, SourceRecordID)` to `(TargetEntityID, TargetRecordID)` with `Weight` (`0..1`), `Confidence` (`0..1`), `Origin` (`'Declared' \| 'Inferred'`), `Status` (`'Proposed' \| 'Provisional' \| 'Approved' \| 'Rejected'`), nullable `AuthorityTierID`, server-owned `ApprovalMode` / `ApprovedByUserID` / `ApprovedAt` stamps, JSON `Attributes`, and composite lookup indexes `IX_GraphEdge_Graph_Status_Source` / `IX_GraphEdge_Graph_Status_Target`. Both `SourceRecordID` and `TargetRecordID` are decorated with `EntityField.EntityIDFieldName` in [`metadata/entities/.polymorphic-fk-entity-fields.json`](../metadata/entities/.polymorphic-fk-entity-fields.json) so Explorer renders clickable polymorphic record links. |

### Governance, Ledger, Evaluation, Scorecard & Trigger Entities

| Entity Name | Table | Role |
|---|---|---|
| `MJ: Graph Permissions` | `__mj.GraphPermission` | Per-graph `None` / `Read` / `Use` / `Approve` grants with exclusive-arc `UserID` / `RoleID` enforcement and unique user/role indexes. |
| `MJ: Search Scope Graphs` | `__mj.SearchScopeGraph` | Governed `SearchScope` → `Graph` bindings (`Priority`, optional `MaxResults`) consumed by `GraphSearchProvider`. |
| `MJ: Graph Decision Classes` | `__mj.GraphDecisionClass` | Per-graph autonomy settings (`Review`, `Auto With Audit`, `Auto`) per decision class; unconfigured pairs default to `Review`. |
| `MJ: Graph Links` | `__mj.GraphLink` | Polymorphic record-to-graph context pointers (`Owns`, `Scope`, `References`, `Source`, `Other`) with `EntityField.EntityIDFieldName = 'EntityID'`. |
| `MJ: Entity Indices` / `MJ: Entity Index Fields` | `__mj.EntityIndex` / `__mj.EntityIndexField` | Database index metadata used for weighted graph path ranking and query-grounding inspection. |
| `MJ: AI Agent Note Sources` | `__mj.AIAgentNoteSource` | Normalized note provenance DAG (`Consolidated From`, `Supersedes`, `Disambiguated From`, `Dream Synthesized From`, `Other`). |
| `MJ: AI Agent Learning Cycle Proposals` / `Sources` | `__mj.AIAgentLearningCycleProposal` / `__mj.AIAgentLearningCycleProposalSource` | Quarantine and verification ledger with Self-Improvement Memory (`ProblemKey`, `Rationale`, `PredictedEffect`, `ObservedEffect`, `EvaluationContext`, `SupersedesProposalID`), scoring/routing/AI-reviewer state, and exclusive-arc provenance rows. |
| `MJ: AI Agent Proposal Blind Reviews` | `__mj.AIAgentProposalBlindReview` | Server-only blind-holdout store isolating AI reviewer recommendations from human reviewers until settlement. |
| `MJ: AI Agent Context Items` | `__mj.AIAgentContextItem` | Per-run and per-realtime-session exposure, holdout, and citation telemetry. |
| `MJ: Graph Extraction Evaluation Runs` / `Items` | `__mj.GraphExtractionEvaluationRun` / `__mj.GraphExtractionEvaluationItem` | Prompt-run-attributed extraction evaluation runs, per-item gold recall outcomes, and human-verified judged precision. |
| `MJ: Graph Scorecard Runs` / `Measures` | `__mj.GraphScorecardRun` / `__mj.GraphScorecardMeasure` | Per-graph operational health scorecards and typed target/measure rows. |
| `MJ: Graph Metric Triggers` / `Events` | `__mj.GraphMetricTrigger` / `__mj.GraphMetricTriggerEvent` | Threshold-breach configurations bound to `Metric` concepts and their system-written transition log (`Breached`, `Recovered`, `Error`). |

### Artifact → Concept Edge Direction Contract

All schema, content-authority, and operational grounding edge types follow one canonical direction — **`Artifact → Concept`** (`Source` = artifact, `Target` = `MJ: Graph Concepts`):

| Edge Type | Permitted `Source` Entities (Artifact) | Permitted `Target` Entity | Inverse Label |
|---|---|---|---|
| `Defines` | `MJ: Entity Alternate Base Views`, `MJ: Queries` | `MJ: Graph Concepts` | `DefinedBy` |
| `Describes` | `MJ: Entities`, `MJ: Entity Fields` | `MJ: Graph Concepts` | `DescribedBy` |
| `Measures` | `MJ: Queries`, `MJ: Entity Alternate Base Views` | `MJ: Graph Concepts` | `MeasuredBy` |
| `Implements` | `MJ: Actions`, `MJ: AI Skills`, `MJ: AI Agents` | `MJ: Graph Concepts` | `ImplementedBy` |
| `AuthoritativeFor` | `MJ: Content Sources`, `MJ: Content Items` | `MJ: Graph Concepts` | `HasAuthoritativeSource` |

- **Metadata Contract**: Enforced by [`metadata/graph-edge-type-endpoints/.graph-edge-type-endpoints.json`](../metadata/graph-edge-type-endpoints/.graph-edge-type-endpoints.json) and verified by [`GraphEdgeTypeRegistry.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/GraphEdgeTypeRegistry.test.ts).
- **Runtime Enforcement**: `GraphEdgeEndpointAllows`, `GraphEngine.ValidateEdgeEndpoint`, `CanonGraphEngine.ValidateEdgeEndpoint`, and `MJGraphEdgeEntityServer` reject any stored edge whose `SourceEntityID` or `TargetEntityID` violates those endpoint rows (including reversed `Concept → Artifact` edges).
- **Inverse-Only `NarrowerThan`**: In [`metadata/graph-edge-types/.graph-edge-types.json`](../metadata/graph-edge-types/.graph-edge-types.json), `NarrowerThan` is marked `AllowStored = false` and exists solely as the `InverseName` of `BroaderThan` (`broader → narrower`).

### Derived Artifact-to-Artifact `DependsOn` Edges

Beyond concept-to-concept dependencies, derived edge providers project `DependsOn` (inverse `RequiredBy`) between executable Canon artifacts so impact analysis and grounding traverse the execution chain without duplicating rows:

- **Action → Entity (`ActionMetadataEdgeProvider`)**: Active `MJ: Entity Actions` rows connect an approved `MJ: Actions` record to the `MJ: Entities` target it operates on.
- **Action → Parent / Compensation Action (`ActionMetadataEdgeProvider`)**: `ParentID` connects a child action to its parent action, and `CompensationActionID` connects an action to its rollback/compensation action. A **compensation action is modeled as a `DependsOn` dependency** because transactional failure recovery depends on the compensation action remaining active, approved, and compatible.
- **AI Skill → Action & AI Skill → Sub-Agent (`AISkillMetadataEdgeProvider`)**: `MJ: AI Skill Actions` connects an active `MJ: AI Skills` record to each approved `MJ: Actions` tool it invokes, and `MJ: AI Skill Sub Agents` connects a skill to each active `MJ: AI Agents` sub-agent it delegates to.
- **AI Agent → AI Skill (`AISkillMetadataEdgeProvider`)**: Active `MJ: AI Agent Skills` grants connect an active `MJ: AI Agents` record to each active `MJ: AI Skills` capability it relies on.

### Foreign-Key Edges and `ExtraFilter`

`ForeignKeyEdgeProvider` ([`ForeignKeyEdgeProvider.ts`](../packages/MJCoreEntities/src/graph/providers/ForeignKeyEdgeProvider.ts)) derives edges from a foreign-key column: one row of `SourceEntity` whose `ForeignKeyField` points at a `TargetEntity` record is one edge. Its `Configuration` names `SourceEntity`, `ForeignKeyField`, `TargetEntity`, `EdgeType`, `Weight`, `MaxRowsPerStep` and `Reverse` (`true` points the edge from the referenced record to the row that references it, so a parent `Contains` its child).

- **`ExtraFilter`** (optional) narrows which rows become edges, for example to leave out soft-deleted rows. It is ANDed onto every read the provider makes.
- It is written by an administrator in the provider's metadata, never taken from a request.
- The provider still reads as the calling user, one `RunView` per expansion step, so entity permissions and row-level security apply on top of it.

### Per-Content-Source Document Structure Graphs

Document Structure graphs are provisioned **per Content Source** (or per tenant/organization over a list of Content Sources) via `EnsureContentSourceDocumentStructureGraph` (`@memberjunction/content-pipeline`) rather than as one shared global graph, so `MJ: Graph Permissions` follow Content Source ownership. Each graph shows its scoped Content Items' outlines as a tree: a document `Contains` its top-level sections, and each section `Contains` its subsections. Nodes are `MJ: Content Items` and `MJ: Content Item Chunks`; nothing is stored, and every edge is derived on read from the chunk columns the Segment stage writes.

| Setting | Value |
|---|---|
| Graph type | `Knowledge` (not Canon) |
| `LoadMode` | `OnDemand` |
| Scope & Link | `ScopeEntityID` / `ScopeRecordID` (defaults to `MJ: Content Sources` + `ContentSourceID`, overridable for multi-source org graphs) and `MJ: Graph Links` (`LinkType = 'Source'`) |
| Edge provider "Document Sections" | `ForeignKeyEdgeProvider`: `MJ: Content Item Chunks.ContentItemID` → `MJ: Content Items`, `Reverse: true`, `EdgeType: Contains`, `ExtraFilter: [ParentChunkID] IS NULL AND [DeleteStatus] IS NULL`, `ScopeFilter: { ForeignKeyField: "ContentItemID", Field: "ContentSourceID", Value: "<contentSourceID>" }` |
| Edge provider "Subsections" | `ForeignKeyEdgeProvider`: `MJ: Content Item Chunks.ParentChunkID` → `MJ: Content Item Chunks`, `Reverse: true`, `EdgeType: Contains`, `ExtraFilter: [DeleteStatus] IS NULL`, `ScopeFilter: { ForeignKeyField: "ContentItemID", Field: "ContentSourceID", Value: "<contentSourceID>" }` |
| Permissions | No global grants — caller-supplied per source/tenant ownership |

- **New edge type `Contains`** (inverse `Contained In`): global, directed, `DefaultWeight` 1, `AllowStored = false`. It is derived only, so like other derived types it has no endpoint rows.
- **Cross-dialect `ScopeFilter`**: `ForeignKeyEdgeProvider` evaluates `ScopeFilter` via a batched caller-scoped `RunView` on the parent entity (`MJ: Content Items`), enforcing isolation identically on SQL Server and PostgreSQL without raw subqueries.
- **Read as the caller**: a reader sees only the documents and sections they can read, chunks from other sources are excluded, and a chunk marked for deletion drops out of the tree at once.
- **Agents**: `Get Graph Context` searches only Canon graphs when no graph is named, so name the source's Document Structure graph explicitly. For reading a document, `Search` and `Scoped Search` automatically attach optional advisory `DocumentOutline` hints on long-document hits, and the `Get Document Outline` / `Read Document Section` actions let agents inspect and read sections on demand; see [Document outlines and section reading](CONTENT_PIPELINE_GUIDE.md#document-outlines-and-section-reading).
- **Tested by** `IT240` (`document-structure`, check `DS4`): the edge count matches the chunks, chunks from another content source are excluded, and a chunk marked for deletion leaves the tree.

### Graph Links (`MJ: Graph Links`)

`MJ: Graph Links` (`MJGraphLinkEntity`) attaches any MJ record to a graph via a polymorphic `(EntityID, RecordID)` pair decorated with `EntityField.EntityIDFieldName = 'EntityID'`. Graph links are pure organizational and context pointers (`Owns`, `Scope`, `References`, `Source`, `Other`) and have zero side effects on subgraph traversal, concept resolution, authority ranking, or `GraphStage` extraction.

- **Write Gate & Target Validation (`MJGraphLinkEntityServer`)**: Implemented in [`MJGraphLinkEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJGraphLinkEntityServer.server.ts). Creating, updating (checking both old and new `GraphID` on reparent), or deleting a link requires Owner/Admin or `Use` / `Approve` (`'Execute'`) on the target graph via `GraphPermissionProvider` (`EvaluateGraphLinkWriteAccess`). Creating a link or changing `EntityID` / `RecordID` verifies in a single caller-scoped read (`VerifyGraphLinkTargetReadable`) that the linked record exists and is readable by the caller (enforcing entity Read permissions, Read RLS filters, and PostRunView ACL hooks). Unauthorized graphs and missing/unreadable targets fail closed with the identical neutral message (`GRAPH_LINK_ACCESS_DENIED_MESSAGE`).
- **Read Isolation**: Ordinary `UI` users are scoped by the `UI: Accessible Graph Links` RLS filter bound to `ReadRLSFilterID`, `UpdateRLSFilterID`, and `DeleteRLSFilterID` on `MJ: Graph Links`.

### Edge Maintenance Record Processes

Two active, on-demand `FieldRules` Record Processes in [`metadata/record-processes/.graph-edge-maintenance.json`](../metadata/record-processes/.graph-edge-maintenance.json) repair non-conforming stored edges whose endpoints are reversed (`Concept → Artifact`) or whose type is inverse-only `NarrowerThan`:

1. **`Graph Edges: Flip Concept Edges to Artifact → Concept`** (`ID: 09318058-DFC8-4459-9A4F-B1B699870F56`):
   - **Scope Filter**: `EdgeType IN ('Defines', 'Describes', 'Measures', 'Implements') AND SourceEntity = 'MJ: Graph Concepts' AND TargetEntity <> 'MJ: Graph Concepts'`
   - **Field Rules**: Swaps `SourceEntityID` ↔ `TargetEntityID` and `SourceRecordID` ↔ `TargetRecordID` on every matching edge.
2. **`Graph Edges: Retype NarrowerThan as BroaderThan`** (`ID: 7C4D65BD-1FEB-47ED-9CF7-B75D72F28A0B`):
   - **Scope Filter**: `EdgeTypeID = '2AC4EAD6-1FF7-44FB-9C6C-BE13451FE40D'` (`NarrowerThan`)
   - **Field Rules**: Swaps `SourceEntityID` ↔ `TargetEntityID` and `SourceRecordID` ↔ `TargetRecordID`, and sets `EdgeTypeID` to `'12797109-63C1-4581-BDB4-F1816020ACBF'` (`BroaderThan`).

#### Running Edge Maintenance Safely

1. Run each process with **`DryRun = true`** (via `RunRecordProcessAction` / `Run Record Process` or the Record Process Runner UI) to inspect the per-edge diff without writing.
2. Re-run with **`DryRun = false`** as a user holding the **`Graph: Approve Edges`** (`GRAPH_APPROVE_EDGES_AUTHORIZATION`) authorization, because re-pointing an `Approved` edge is a governed review decision enforced by `MJGraphEdgeEntityServer`.
3. Both scope filters target only non-conforming rows, so subsequent runs are idempotent and match zero edges.

---

## 3. Access Control, Visibility & Redaction

### Graph Permission Domain (`GraphPermissionProvider`)

Per-graph access is governed through the unified `PermissionEngine` under the **`Graph Permissions`** permission domain ([`metadata/permission-domains/.permission-domains.json`](../metadata/permission-domains/.permission-domains.json)) and implemented by [`GraphPermissionProvider`](../packages/MJCoreEntities/src/custom/PermissionProviders/GraphPermissionProvider.ts):

- **Permission Levels**: Evaluates `MJ: Graph Permissions` grants over `UserID` and `RoleID`, mapping `None` → `[]`, `Read` → `['Read']`, `Use` → `['Read', 'Execute']`, and `Approve` → `['Read', 'Execute', 'Admin']`.
- **Default Grants & Fail-Closed Graphs**: [`metadata/graph-permissions/.graph-permissions.json`](../metadata/graph-permissions/.graph-permissions.json) grants `UI` `Read` plus `Developer` and `Integration` `Use` on the three seeded graphs (`MJ Canon`, `Library Knowledge`, and `MJ Schema`). All newly created graphs fail closed for non-Owner users until explicit `MJ: Graph Permissions` grants exist.
- **Row-Level Security & Reference Tables**: [`metadata/row-level-security-filters/.graph-rls-filters.json`](../metadata/row-level-security-filters/.graph-rls-filters.json) defines five per-graph RLS filters (`UI: Accessible Graphs`, `UI: Accessible Graph Links`, `Graph: Accessible Concepts`, `Graph: Accessible Edges`, and `Graph: Accessible Permissions`), while [`metadata/entity-permissions/.canon-graph-permissions.json`](../metadata/entity-permissions/.canon-graph-permissions.json) grants `UI` Read on all five graph reference type tables (`MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`).
- **RLS Cache Invalidation**: Mutations to `MJ: Graph Permissions` ([`MJGraphPermissionEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJGraphPermissionEntityServer.server.ts)) and role membership changes on `MJ: User Roles` ([`MJUserRoleEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJUserRoleEntityServer.server.ts)) invalidate `LocalCacheManager` RunView slots for `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edges`, and `MJ: Graph Links` (propagating across API replicas when backed by Redis pub/sub). Note that this server hook does not cover direct `MJ: Users` (`Type`) or `MJ: Roles` (`Name`) edits, out-of-band SQL/CLI sync writes made outside the API process without Redis, or multi-node deployments without Redis.

### Graph Write, Delete & Publication Governance (`MJGraphEntityServer`)

- Every update or delete of an existing `MJ: Graphs` row requires `Owner` or per-graph `Approve` permission across all save and delete paths (`Save`, `Delete`, `TransactionGroup`, `ReplayOnly`, and `SkipAsyncValidation`). Creating a graph automatically grants `Approve` to its creator inside the same transaction (logging a warning when skipped on `TransactionGroup`, `ReplayOnly`, or non-transactional providers).
- Changing `PublishNonHumanApprovals` additionally requires a direct person request (`ServerOperationScopeManager.IsInDirectClientCrud()`). Agent runs (`RunAsServerWork`) and transaction-variable bindings on `Name`, `GraphTypeID`, `Status`, or `PublishNonHumanApprovals` are refused. External API-key callers arriving through client CRUD count as direct person requests, and `ReplayOnly` saves enforce the same write and `PublishNonHumanApprovals` guards.
- A per-provider transaction lock in `MJGraphEntityServer` serializes graph create and delete transactions on a shared provider instance so concurrent graph mutations never interleave transactions without locking unrelated entity writes.

### Unified Visibility (`ResolveVisibility`) & Read Security

- **`ResolveVisibility`** in `@memberjunction/core` evaluates base entity Read + RLS, Field-Level Security, per-record permission rules (`ArtifactVisibilityRule`, `GraphConceptVisibilityRule`, `AIAgentVisibilityRule`, `AISkillVisibilityRule`, `QueryVisibilityRule`), derived-content provenance chains, and shared-room audience intersection across `SearchEngine`, `GraphEngine`, and `GraphConceptPostRunViewHook`.
- **Approval Publication Semantics**: An `Approved` concept in an active Canon graph whose `ApprovalMode` is `'Person'` or `NULL` is published to any principal with `Read` on the graph. Concepts approved automatically (`ApprovalMode = 'Policy'` or `'AI Reviewer'`) remain bound to their `SourcedFrom` documents' permissions unless the graph's `PublishNonHumanApprovals` flag is explicitly enabled.
- **Plain Reads & Record Changes**: Plain `RunView` and direct `Load` reads on `MJ: Graph Concepts` (`GraphConceptPostRunViewHook`) enforce `ResolveVisibility`, allow-list redaction, default-refuse probe filtering, and parent-column scrubbing (`Parent` blanked for Redacted parents; both `Parent` and `ParentID` blanked for Hidden parents). `MJ: Record Changes` (`GraphRecordChangesPostRunViewHook` and `GRAPH_SCOPED_RECORD_CHANGE_ENTITIES`) enforces per-graph `Read`, concept provenance visibility, parent-name payload scrubbing, concept-endpoint visibility on `MJ: Graph Edges` change rows, and both live-state and historical-snapshot visibility/A69 allow-list redaction across `MJ: AI Agent Learning Cycle Proposals` and `MJ: AI Agent Learning Cycle Proposal Sources` (`MJ: Graph Contradiction Sweep Verdicts` sets `TrackRecordChanges = false` and enforces read security directly via `ContradictionSweepVerdictPostRunViewHook`).
- **Saved Queries over PostRunView-Protected Entities**: `GenericDatabaseProvider` refuses `RunQuery` execution (with a neutral unavailable-query message) for any non-Owner, non-system caller whenever a saved query's declared entities or rendered SQL reference an entity registered via `RegisterPostRunViewProtectedEntity` (including `MJ: Graph Concepts`, `MJ: Record Changes`, and `MJ: Search Scope Graphs`). Draft queries are additionally screened by `ClientClauseScreen.AssertStatementReadsUnscopedEntityViews`. Callers should read these entities through `RunView` or `CanonGraphEngine` so provenance visibility and redaction apply.

### Redaction & Provenance Access Policies

Entity permissions and row-level security on `MJ: Graph Concepts` or `MJ: Content Item Chunks` alone cannot evaluate who is allowed to read the underlying source records from which a node was derived. Code-registered access policies close that gap:

- **Policy Framework ([`GraphAccessPolicy.ts`](../packages/MJCoreEntities/src/graph/GraphAccessPolicy.ts))**:
  - Node policies extend `BaseGraphNodeAccessPolicy` (`Mode`: `'Extend' | 'Replace'`, `FilterNodes(nodes, ctx)`, `ReadNodes(nodes, ctx)`), returning a `GraphNodeAccessDecision` (`'Visible' | 'Redacted' | 'Hidden'`) per node key.
  - Edge policies extend `BaseGraphEdgeAccessPolicy` (`FilterEdges(edges, ctx)`), returning the set of edge IDs visible to `ctx.Principal`.
  - `GraphAccessPolicyRegistry` (`GetNodePolicy`, `GetEdgePolicy`) resolves `@RegisterClass` policies by entity name or normalized edge type name (`NormalizeGraphEdgeTypeName`). Any policy that fails instantiation or throws during evaluation **fails closed** (`FailClosedNodePolicy` / `FailClosedEdgePolicy`), hiding every affected node or edge.
- **Redaction Semantics (`GraphEngine.FilterNodesForUser`)**:
  - `'Hidden'` (or an absent decision) removes the node and prevents traversal across it.
  - `'Redacted'` preserves the node in graph topology so paths and shared structure remain intact, replaces `Label` with `NeutralGraphNodeLabel(entityName, recordId)` (`"<EntityName> <RecordID>"`), and clears `Description` (and `RenderCanonDocument` additionally clears `Specification`, `Synonyms`, and `AuthorityTier`).
- **Built-In Provenance & Record-Level Policies ([`ProvenanceAccessPolicies.ts`](../packages/MJCoreEntities/src/graph/policies/ProvenanceAccessPolicies.ts), registered via `LoadProvenanceAccessPolicies` / `LoadGraphEdgeProviders`)**:
  - Six thin `BaseGraphNodeAccessPolicy` wrappers delegate directly to unified `ResolveVisibility` (`CoreVisibilityRules.ts`) so `GraphEngine`, `SearchEngine`, and callers invoking `GraphAccessPolicyRegistry.GetNodePolicy` share one security implementation without duplicated logic: `ContentItemProvenancePolicy` (`'MJ: Content Items'`), `ContentChunkProvenancePolicy` (`'MJ: Content Item Chunks'`), `GraphConceptProvenancePolicy` (`'MJ: Graph Concepts'`), `ArtifactAccessPolicy` (`'MJ: Artifacts'`), `AIAgentAccessPolicy` (`'MJ: AI Agents'`), and `AISkillAccessPolicy` (`'MJ: AI Skills'`).
  - Provenance rules evaluate `MJ: Content Items` (`EntityRecordDocumentID` → `MJ: Entity Record Documents` → source record), `MJ: Content Item Chunks` (`ContentItemID` → `'MJ: Content Items'`), and `MJ: Graph Concepts` (`SourcedFrom` edges to source chunks):
    - Person-approved `Status === 'Approved'` in an active Canon graph → `'Visible'` (approval in Canon is publication).
    - `0` recorded sources: `'Visible'` when `Origin === 'Declared'`, `'Hidden'` when `Origin === 'Inferred'` (orphaned derived concept).
    - All sources visible → `'Visible'`; some visible → `'Redacted'`; none visible → `'Hidden'`.
    - Fails closed if a provenance query fails or exceeds `MAX_VISIBILITY_PROVENANCE_ROWS` (`100,000` rows, paged in `5,000`-row chunks), and nested provenance resolution is bounded so cyclic references fail closed.

---

## 4. Concept & Edge Approval Gate

Graph governance enforces one fail-closed approval boundary across both concepts and edges using the **`Graph: Approve Edges`** authorization (`GRAPH_APPROVE_EDGES_AUTHORIZATION`), evaluated via `ApproveEdgesDenialReason` and `EvaluateAuthorizationChecks`.

### Concept Governance (`MJGraphConceptEntityServer`)

Implemented in [`MJGraphConceptEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJGraphConceptEntityServer.server.ts):

- **Inverted Field Governance**: Only `Status` (`CONCEPT_UNGOVERNED_EXCLUSIONS = ['Status']`) and `__mj*` system audit columns are exempt (`IsGovernedConceptFieldName`). Every other business column — including future schema additions — is automatically governed (`HasGovernedConceptFieldChanges`).
- **When `Graph: Approve Edges` Is Required (`GraphConceptSaveNeedsApproval` / `EvaluateGraphConceptApproval`)**:
  - Creating a concept with `Status` other than `'Draft'` or `'Proposed'` (i.e., `'Approved'`, `'Deprecated'`, or `'Provisional'`).
  - Transitioning `Status` into or out of `'Approved'`, `'Deprecated'`, or `'Provisional'` (only `'Draft' <-> 'Proposed'` stays ungated).
  - Modifying any governed field on an existing `'Approved'`, `'Deprecated'`, or `'Provisional'` concept.
  - **Transaction Variables (`IsSetByTransactionVariable`, `EnforceSyncValidateOnTransactionVariable`, `GetNonSystemUseTransactionVariables`)**: Unconditionally refuses `'Use'` transaction variables on `'GraphID'`, `'Status'`, `'ID'`, and server approval stamps (`ApprovalMode`, `ApprovedByUserID`, `ApprovedAt`), and refuses every non-`__mj*` `'Use'` variable on any saved (`IsSaved`) or non-unapproved (`Status` other than `'Draft'` or `'Proposed'`) concept; brand-new `'Draft'` or `'Proposed'` concepts may still bind payload/link fields outside that banned set (such as `ParentID`).
  - Deleting a governed concept (`GraphConceptDeleteRefusal` / `CheckDeleteRefusal`).
- **Server-Owned Approval Stamps**: `MJGraphConceptEntityServer` stamps `ApprovalMode`, `ApprovedByUserID`, and `ApprovedAt` strictly on the server (`'Person'` + caller user ID + timestamp on human approval/provisional save; `'Policy'` + `null` + timestamp on pipeline policy create; cleared to `null` when leaving `'Approved'`/`'Provisional'`) and rejects client-supplied or transaction-bound mutations to those columns.

### Edge Governance (`MJGraphEdgeEntityServer`)

Implemented in [`MJGraphEdgeEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJGraphEdgeEntityServer.server.ts):

- **Write-Time Invariants (`ValidateGraphEdgeInvariants`)**: Rejects self-loops, record IDs exceeding `MAX_GRAPH_EDGE_RECORD_ID_LENGTH` (`400`), provider-only edge types (`AllowStored = false`), cross-graph edge type mismatches, and disallowed endpoints (`GraphEngine.ValidateEdgeEndpoint`). Undirected edges are normalized via `CanonicalizeUndirectedEdgeEndpoints`, and endpoint existence is verified as the caller via `CheckGraphEdgeEndpointsExist`.
- **Approval Gate (`GraphEdgeSaveNeedsApproval` / `EvaluateGraphEdgeApproval`)**: Requires `Graph: Approve Edges` when creating an edge that is not `'Proposed'` or `'Rejected'`, transitioning to/from `'Approved'` or `'Rejected'`, editing identity or content columns on an `'Approved'` edge, or deleting an `'Approved'` edge (`GraphEdgeDeleteRefusal`). Stamps `GRAPH_EDGE_REVIEW_ATTRIBUTE_KEYS` (`['ReviewedByUserID', 'ReviewedAt']`) alongside the server-owned `ApprovalMode`, `ApprovedByUserID`, and `ApprovedAt` columns on approval (clearing all three to `null` when leaving `'Approved'`/`'Provisional'`), and rejects forged stamp edits via `FindReviewStampChange`.
- **`TransactionGroup` / `TransactionVariable` Contract (`IsSetByTransactionVariable`, `EnforceSyncValidateOnTransactionVariable`, `GetNonSystemUseTransactionVariables`)**: Shares the saved-row and always-banned rules with concepts (`'Status'`, `'ID'`, `'GraphID'`, and server approval stamps `ApprovalMode`, `ApprovedByUserID`, `ApprovedAt` may never be bound, and saved (`IsSaved`) or non-unapproved edges refuse every non-`__mj*` `'Use'` variable), while enforcing stricter create-time constraints because edges have no `'Draft'` status and carry polymorphic entity/record endpoints: creates allow `'Use'` variables **only** when `Status === 'Proposed'`, additionally forbid `'EdgeTypeID'`, `'SourceEntityID'`, `'TargetEntityID'`, and `'Attributes'`, restrict bindings to the explicit payload/endpoint allowlist (`SourceRecordID`, `TargetRecordID`, `Weight`, `Confidence`, `Description`, `Origin`, `AuthorityTierID`), require a matching single-column primary-key `'Define'` variable matching the edge's endpoint entity for `SourceRecordID`/`TargetRecordID` (`FindDefineTransactionVariable`), continue running `CheckGraphEdgeEndpointsExist` on any literal sibling endpoint while skipping existence checks on unresolved variable-bound endpoints, and enforce full `ValidateGraphEdgeInvariants` and `CanonicalizeUndirectedEdgeEndpoints` synchronously after variable substitution (`HasResolvedUseTransactionVariable`).

### Content Pipeline Server Operation Scopes

Because `GraphStage` and `GraphEvidenceRetractor` execute under the pipeline caller's identity rather than an interactive steward, two `ServerOperationScopeManager` scopes (masked at client CRUD boundaries) authorize narrow automated writes:

- **`GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION`** (`'ContentPipeline.GraphStage.ApproveInferredEdges'`): Checked via `IsInGraphConceptPipelineApprovalScope` / `IsInGraphPipelineApprovalScope` and `IsPipelinePolicyApprovedConceptCreate` / `IsPipelinePolicyApprovedCreate`. Allows `EntityGraphOverlayStore` to create **brand-new** policy-approved `Approved` concepts and `Inferred` + `Approved` edges; never permits editing, transitioning, or deprecating existing governed rows.
- **`GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION`** (`'ContentPipeline.Delete.RetractInferredEdges'`): Checked via `IsInGraphConceptPipelineRetractionScope` / `IsInGraphPipelineRetractionScope`. Allows `GraphEvidenceRetractor` to delete `Inferred` edges and orphaned `Inferred` (non-`Deprecated`) concepts when source chunks are removed. Curated (`Origin = 'Declared'`) and `'Deprecated'` tombstone rows remain protected and require `Graph: Approve Edges`.

---

## 5. Content Ingestion (`GraphStage`) & MJ Docs Indexing

### Onboarding Manuals & Corpora via Content Pipeline `GraphStage`

`GraphStage` (`@RegisterClass(BasePipelineStage, 'Graph')` in `@memberjunction/content-pipeline`) runs on `MJ: Content Items` after `Extract`, `Tag`, `Segment`, and `Embed`:

1. **Standard RAG First**: `ExtractStage`, `TagStage`, `SegmentStage`, and `EmbedStage` parse the document, classify governed tags (`MJ: Content Item Tags`), split chunks (`MJ: Content Item Chunks`), and embed vectors into the vector index. These stages complete cleanly even if `GraphStage` skips when no AI configuration or model resolves.
2. **Model-Backed Section Extraction (`ManagedPromptConceptSynthesizer` / `IGraphModelExtractor`)**:
   - Concept and edge extraction is strictly model-backed; document tags never populate any concept's `Synonyms`.
   - Each document section (`MJ: Content Item Chunks`) is wrapped in untrusted-content delimiters (`<<<BEGIN_UNTRUSTED_DOCUMENT_SECTION>>> ... <<<END_UNTRUSTED_DOCUMENT_SECTION>>>`) with weak metadata hints (`Title`, `HeadingPath`, `Tags`, `URL`, `FileType`, `AuthorityTier`), then extracted via the managed `Graph Concept Extraction` prompt (`AIPromptRunner` + `AIConfigurationID`). When no AI configuration or model resolves, `GraphStage` returns `StageOutcome` `Status = 'Skipped'` with zero writes.
   - SHA-256 content hashes stored per `(ContentItemID, GraphID)` in `MJ: Content Item Attributes` skip redundant model calls on unchanged sections, while `MaxCostPerRunUSD` (default `$5.00` via `DEFAULT_GRAPH_OVERLAY_MAX_COST_USD`) stops further model calls at the per-source spend ceiling.
   - Optional per-item bounded section concurrency (`GraphMaxSectionConcurrency` in stage configuration, default `1`, max `MAX_GRAPH_SECTION_CONCURRENCY = 16`) validates supplied values strictly as integers in `[1, 16]` and **throws an explicit error** on invalid, non-finite, or out-of-range values rather than silently falling back to `1`.
3. **Strict Validation & Proposed Governance (`ValidateModelExtractionOutput`)**:
   - Strips any prompt-injected status or approval overrides and enforces `Status = 'Proposed'` on every newly extracted concept and edge pending steward review (leaving existing `Approved`/`Deprecated` concepts untouched).
   - Rejects malformed JSON entries, self-loops, unknown edge types, and edges violating `MJ: Graph Edge Type Endpoints` rules before writing.
4. **Evidence Grounding (`AlignEvidenceQuote`)**: the prompt asks for a verbatim `evidenceQuote` on every concept and edge, and the validator locates each quote in the section text without an LLM. This is the approach of Google's LangExtract resolver.
   - **How a quote is located**, in three tiers:
     - `Exact` — found character for character.
     - `Normalized` — found after case, whitespace, curly quotes, dashes and markdown emphasis are normalized.
     - `Fuzzy` — at least 75% of the quote's words are found, in order, inside a span where at least a third of the words match.
     - A quote that cannot be located is `NotFound`. One the model left out is `NotProvided`. A media section with no text is `NotApplicable`.
   - **Where the result is stored**: on the `SourcedFrom` edge's `Attributes`, as `{ "Evidence": { Status, Quote, SourceText, StartOffset, EndOffset, Coverage } }`. An edge that carries its own quote stores its own evidence the same way.
     - The offsets point into the cited chunk's `Text`. They are left `null` for a combined timed-media transcript.
     - The citation excerpt, and so the `SourcedFrom` edge `Description`, is now the located source passage. It is no longer the start of the model's own description.
   - **Effect on confidence**:
     - A quote that is not found caps the item's confidence at `0.5`.
     - When the model gives no confidence, the default follows the evidence: `0.85` verbatim, `0.7` fuzzy, `0.4` not found.
     - To reject ungrounded items instead, set `GraphRejectUngroundedEvidence: true` on the Content Source (`Configuration` or `Configuration.GraphOverlay`) or in the stage configuration (default `false`, because rejection lowers recall).
   - **Where reviewers see it**: the Steward Review Queue shows the supporting passage with the quote highlighted, and the graph explorer shows it for each `SourcedFrom` chunk.
   - **Tested by** the `AlignEvidenceQuote` unit tests (`graph/EvidenceAligner.test.ts`) and integration check `W1B_24` in `IT201` (`canon-wave1b-extraction`): a real quote is stored with offsets that slice the chunk back to the passage; a made-up quote is stored as `NotFound` with confidence at most `0.5`.
5. **Multi-Pass Extraction (`MultiPassGraphExtractor`)**: set `GraphExtractionPasses` (integer `1`–`3`, default `1`) on the Content Source (`Configuration` or `Configuration.GraphOverlay`) or in the stage configuration to read each text section more than once. This is LangExtract's `extraction_passes`, extended so that each later pass is shown what earlier passes found and asked only for what they missed.
   - Passes are merged with earlier items winning. Passes stop as soon as one adds nothing new.
   - A failed later pass keeps what the earlier passes found.
   - Media sections are extracted once.
   - Every pass is a full model call, so spend rises with the count. `MaxCostPerRunUSD` is checked before each section, not between its passes.
   - The pass count is part of the section hash, so changing it re-extracts the affected sections.
6. **Worked Examples**: the extraction prompt carries two few-shot examples from a fictional cheese-making domain: one section with a policy, term, process and metric, and one with nothing to extract.
   - `GraphConceptExtractionPromptExamples.test.ts` lints them against the production validator: verbatim quotes, order of appearance, nothing rejected, and no overlap with the gold set.

#### Single-Source vs. Multi-Source Shared Graphs

`MJ: Content Sources` provides a nullable `GraphID` foreign key alongside `Configuration.GraphOverlay`:
- **Dedicated Graph per Content Source**: Point a single `ContentSource.GraphID` to its own `MJ: Graphs` row (e.g., an isolated benchmark corpus).
- **Shared Graph across Multiple Content Sources**: Point multiple `ContentSource` rows (e.g., *Association Bylaws*, *Board Policy Manual*, *Finance SOPs*, and *Member Services Handbook*) to the **same** `GraphID`, assigning each source its own `AuthorityTier` in `Configuration.GraphOverlay`.

```json
{
  "GraphOverlay": {
    "Enabled": true,
    "GraphID": "8D42F6A0-0E3D-4693-AF69-22B681F0E67A",
    "TargetGraphType": "Canon",
    "ConceptTaxonomyMode": "propose-only",
    "AuthorityTier": "Bylaws",
    "GroundingMode": "full-canon",
    "MaxNewConceptsPerRun": 50,
    "MaxCostPerRunUSD": 5.0,
    "AIConfigurationID": null,
    "SynthesizerKey": "ManagedPrompt"
  }
}
```

### MJ Docs in the Graph

MJ Docs (`Markdown Document` artifacts) join a semantic graph automatically as they are saved, driven purely by metadata:

1. **Indexing**: `ArtifactGraphIndexer` (`@memberjunction/content-pipeline`, started by `ContentPipelineStartup`) listens to artifact and artifact-version saves and deletes. For every push-only Content Source whose `Configuration.Artifacts.ArtifactTypes` includes the artifact's type, it pushes the latest version's text with `ContentUploadIngestor.IngestText`: one Content Item per artifact at `record://MJ: Artifacts/<id>`, debounced per artifact (`DebounceMs`). Unchanged text is a no-op; changed text replaces the item; a deleted or emptied artifact is removed.
2. **Pipeline**: The item runs Segment, Tag, Embed, and Graph like any other content item, writing `Origin = 'Inferred'` concepts and `SourcedFrom` / `Mentions` edges.
3. **Links**: Durable record-mention tokens (`@{"_mode":"mention","type":"record","entityName":"...","name":"...","ID":"..."}`, inserted via `[[` autocomplete in the MJ Docs editor using `ConversationUtility.CreateRecordLink`) reconcile on save into `LinksTo` rows in `MJ: Record Links` (`TargetEntityID` from metadata, `TargetRecordID` from `CompositeKey.ToCompactURLSegment()`). Name-to-ID resolution occurs only interactively in the editor; plain `[[Name]]` text remains plain text. `RecordLinkEdgeProvider` (`LinkTypes: ["LinksTo"]`) projects links while hiding unreadable endpoints.
4. **Relatedness**: `SharedConceptEdgeProvider` derives `SharesConceptWith` edges on read between records sharing a concept without storing rows (`Attributes.SharedConceptIDs` explains each edge).
5. **Retraction**: Deleting an item or chunk retracts its `Inferred` edges inside `GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION`. An orphaned synthesized concept is deleted unless it is `Approved` in a Canon graph, has children, or carries a `Declared` edge.

#### Seeded MJ Docs Metadata

| Record | Name |
|---|---|
| Content Source | `"MJ Docs"` (Upload, MD, `MJ: Artifacts`, `Artifacts.ArtifactTypes: ["Markdown Document"]`, `DetectContradictions: false`) |
| Content Type | `"MJ Docs"` |
| Entity Document | `"Artifacts Content"` (`templates/mj-artifacts-content.njk`) |
| Graph | `"Library Knowledge"` (`Knowledge`, `OnDemand`), providers `"Document Links"` and `"Shared Concepts"` |
| Edge Types | `LinksTo` (`AllowStored = true`, projected from `MJ: Record Links`), `SharesConceptWith` (derived only, `AllowStored = false`) |

To index another artifact type, add it to `ArtifactTypes` or configure a second push-only source; to pause indexing without deleting the source, set `Artifacts.Enabled: false`.

#### Reading Relations

`LoadRecordRelations(engine, record, user, options)` in `@memberjunction/core-entities` returns `{ Links, Backlinks, Related }` for one record as one viewer across every active graph with a Record Link or Shared Concept provider (`RelationGraphNames`). Every node and edge passes per-viewer provenance and ACL checks (visible when the viewer can read all sources, redacted when only some, hidden when none; `Approved` concepts in Canon graphs are published to readers).

---

## 6. Graph Resolution, Path Finding, Search & Markdown Rendering

### Concept Ambiguity Resolution & Gap Alerts (`AMBIGUOUS_CONCEPT`, `NO_MATCH`)

When resolving natural-language questions or concept seeds, Canon distinguishes a clean match from an ambiguous tie or empty result so agents clarify instead of guessing:

- **Scoring & Classification (`CanonGraphEngine.ResolveConcepts` & `ClassifyConceptMatches`)**:
  - `CanonGraphEngine.ResolveConcepts` scores visible `Name` and `Synonyms` (applying `IsFieldReadableByAll` and `GraphEngine.FilterNodesForUser` first so hidden concepts never leak or create false ties) and passes results to `ClassifyConceptMatches`.
  - Match kinds (`ConceptMatchKind`): `'Exact'`, `'Mention'`, `'Partial'`, and `'Token'`, returning `ConceptResolution` (`Status`: `'Matched' | 'Ambiguous' | 'NoMatch'`, `Matches`, `Candidates`).
  - `ClassifyConceptMatches` returns `'Ambiguous'` when two or more `'Exact'` matches tie, or when the top match is `'Partial'` or `'Token'` and another concept scores within `CONCEPT_AMBIGUITY_MARGIN` (`0.05`). `'Mention'` matches are never marked ambiguous so multi-concept questions expand every named concept.
- **`Get Graph Context` Result Codes ([`GetGraphContextAction`](../packages/Actions/CoreActions/src/custom/data/get-graph-context.action.ts))**:
  - Accepts `Question` and/or `Seeds`, optional `GraphName` / `GraphNames` (defaulting to all active Canon graphs visible to the caller), `Depth` (`2`), `MaxNodes` (`50`), `EdgeTypes`, `MinWeight`, `IncludeProposed` (`false`), and optional `AsOfDate` (effective-date evaluation against `EffectiveFrom`/`EffectiveTo`, defaulting to now).
  - `SUCCESS` (`Success: true`, `Resolution: 'Matched'`): unambiguous concept match and subgraph returned.
  - `AMBIGUOUS_CONCEPT` (`Success: true`, `Resolution: 'Ambiguous'`): multiple concepts tied; `Candidates` lists `{ Name, RecordID, Description, Score }` and the subgraph includes all tied candidates for user disambiguation.
  - `NO_MATCH` (`Success: true`, `Resolution: 'NoMatch'`): no visible concept matched (a clean answer, not an error).
  - `ACCESS_DENIED` (`Success: true`, `Resolution: 'NoAccess'`): caller lacks `Use` access on the requested graph(s).
  - `GRAPH_NOT_FOUND` / `MISSING_PARAMETER` / `INVALID_PARAMETER` (`Success: false`): unknown/inactive graph, invalid `AsOfDate`, or missing inputs.
- **Steward Gap Alerts**: Whenever `Get Graph Context` resolves to `NO_MATCH` or `AMBIGUOUS_CONCEPT`, it writes a fault-isolated `MJ: Audit Logs` entry under `GRAPH_CONTEXT_NO_MATCH_AUDIT_TYPE` (`'Graph Context No Match'`) or `GRAPH_CONTEXT_AMBIGUOUS_AUDIT_TYPE` (`'Graph Context Ambiguous Concept'`) seeded in [`metadata/audit-log-types/.canon-gap-alert-audit-types.json`](../metadata/audit-log-types/.canon-gap-alert-audit-types.json), giving knowledge stewards an auditable queue of unanswered questions and overlapping synonyms.

### Path Finding (`Find Graph Path`, `Graph.FindPath`, `FindPathBetween`)

To answer *"how are these two concepts or records connected?"* without loading an entire graph, Canon exposes one permission-checked shortest-path engine across TypeScript, agent actions, and client remote operations:

1. **Engine Core (`GraphEngine.FindPath` & `CanonGraphEngine.FindPathBetween`)**:
   - [`GraphEngine.FindPath`](../packages/MJCoreEntities/src/graph/GraphEngine.ts) runs hop-by-hop best-first expansion matching `GraphEngine.Subgraph`, stopping as soon as the target node is admitted (`Depth` clamped to `GRAPH_MAX_DEPTH` = `4`; `MaxNodes` clamped to `GRAPH_MAX_NODES` = `200`). Every candidate node is checked for `user` and all `AudienceReaders` before crossing it, so a path never leaks through an unauthorized intermediate node. An unauthorized or nonexistent endpoint returns `{ Found: false }` with the same `Message` shape as an unconnected node.
   - [`CanonGraphEngine.FindPathBetween`](../packages/MJCoreEntities/src/engines/CanonGraphEngine.ts) resolves both endpoints (`GraphEndpointInput`: `{ EntityName, RecordID }` or `{ Concept }` name/synonym/ID) via `CanonGraphEngine.ResolveGraphEndpoint` before calling `GraphEngine.FindPath`, returning `GraphPathRequestResult` (`Status`: `'Found' | 'NoPath' | 'AmbiguousEndpoint' | 'EndpointNotFound' | 'GraphNotFound'`, optional `Endpoint?: 'From' | 'To'`, and `Candidates: ConceptMatch[]`).
   - `GraphEngine.DescribePathForPrompt` formats the resulting `GraphPath` into Markdown hops (`-->`, `<--`, `<-->` with edge type and weight) for LLM prompt injection.
2. **Agent Action (`Find Graph Path` / `FindGraphPathAction`)**:
   - Registered as `@RegisterClass(BaseAction, 'Find Graph Path')` in [`find-graph-path.action.ts`](../packages/Actions/CoreActions/src/custom/data/find-graph-path.action.ts) and seeded in [`metadata/actions/.find-graph-path.json`](../metadata/actions/.find-graph-path.json).
   - Accepts `From`, `To`, optional `GraphName` or `GraphNames` (defaulting to all active Canon graphs visible to the caller), `Depth` (`4`), `MaxNodes` (`200`), `EdgeTypes`, `MinWeight`, `IncludeProposed` (`false`), `Strategy` (`'HopFirst'` default or `'Weighted'`), and `MaxPaths` (`1` default, clamped to `1..5` for `'Weighted'` and reported in `MaxPathsUsed`), returning `FindGraphPathActionResult` (`Path`, `Paths`, `PromptText`, `HopCount`, `Candidates`) with result codes `SUCCESS`, `NO_PATH` (`Success: true`), `NODE_LIMIT_REACHED` (`Success: true`), `AMBIGUOUS_ENDPOINT`, `ENDPOINT_NOT_FOUND`, `ENDPOINT_UNAVAILABLE`, `MISSING_PARAMETER`, `INVALID_PARAMETER`, `GRAPH_NOT_FOUND`, and `UNEXPECTED_ERROR`.
3. **Remote Operation (`Graph.FindPath` / `GraphFindPathServerOperation`)**:
   - Declared in [`metadata/remote-operations/.remote-operations.json`](../metadata/remote-operations/.remote-operations.json) with generated client proxy `GraphFindPathOperation` (`GraphFindPathInput` → `GraphFindPathOutput`) and server implementation [`GraphFindPathServerOperation`](../packages/MJCoreEntitiesServer/src/custom/graph/GraphFindPathServerOperation.ts) (`HasEndpoint`, `TraversalOptionsOf`, `FindPathOutputOf`, `LoadGraphFindPathServerOperation`).

### Collapsing Canon to Markdown (`CanonGraphEngine.RenderCanonDocument`)

When agents, QueryGen, Skip-Brain, or DBAutoDoc need a compact, deterministic Markdown summary of governed Canon rather than raw graph JSON, call [`CanonGraphEngine.RenderCanonDocument`](../packages/MJCoreEntities/src/engines/CanonGraphEngine.ts) (implemented by [`RenderCanonDocumentMarkdown`](../packages/MJCoreEntities/src/graph/CanonDocumentRenderer.ts)):

```typescript
const markdown = await CanonGraphEngine.Instance.RenderCanonDocument(contextUser, {
    GraphName: 'MJ Canon',
    Question: 'open receivables',
    ConceptTypes: ['Metric', 'Policy'],
    IncludeSpecifications: true,
    IncludeProposed: false,
    AudienceReaders: sharedRoomUsers,
    MaxChars: 12000,
});
```

- **Options (`CanonDocumentOptions`)**: `GraphName` (defaults to `ResolvePrimaryCanonGraphName()`), `Question` (slices to a bounded neighborhood around matched concepts), `Subgraph` (pre-expanded `GraphSubgraph`), `ConceptTypes`, `EntityNames`, `IncludeSpecifications` (default `true`), `IncludeProposed` (default `false`), `AudienceReaders`, `MaxChars`, and `Provider`.
- **Deterministic 4-Section Output**:
  1. `## 1. Precedence & Deprecation Rules` — renders `Preferred Over`, `Supersedes`, `Contradicts`, and `Same As` edges.
  2. `## 2. Domain Concepts & Definitions` — renders visible concepts with `Synonyms`, `Description`, `Specification`, **Grounded By** (following the `Artifact → Concept` direction for `Defines`, `Measures`, `Describes`, `Implements`), and **Related Concepts** (`BroaderThan`, `Governs`, `DependsOn`, `RelatedTo`, `Same As`, `Supersedes`, `Preferred Over`).
  3. `## 3. Canonical Alternate Base Views` — active `MJ: Entity Alternate Base Views` annotated with `Defines` / `Measures` Canon roles.
  4. `## 4. Governed Ground-Truth Queries` — `Approved` `MJ: Queries` that every principal in `[user, ...AudienceReaders]` satisfies `UserCanRun` on, annotated with `Measures` / `Defines` Canon roles, `Reads`, and `Composes`.
- **Security Enforcement**: Every read runs across `user` and all `AudienceReaders`, checks field-level readability via `IsFieldReadableByAll`, and applies `GraphEngine.FilterNodesForUser` and `GraphEngine.FilterEdgesForUser`. Concepts marked `'Redacted'` render with `NeutralGraphNodeLabel` and strip `Description`, `Specification`, `Synonyms`, and `AuthorityTier`.

### Search Scope Graph Lane (`MJ: Search Scope Graphs`)

- `GraphSearchProvider` declares `ConsumesLaneKinds = ['Graph']` and searches graphs bound via `MJ: Search Scope Graphs` (`GraphID`, ordered by `Priority`, honoring per-graph `MaxResults` and surfacing cap notices on `SearchResult.Notices`). A non-global search scope with no `MJ: Search Scope Graphs` rows and no opt-in dynamic graph scoping keys searches no graphs (`Graphs = []`) until explicit bindings are added; creating the first governed row automatically clears any `graphNames` fallback entry from `ScopeConfig` inside the same transaction (`MJSearchScopeGraphEntityServer`).
- **Opt-in multi-tenant `ScopeConfig` keys (non-global scopes only; scopes with `IsGlobal = true` run unconstrained and ignore these keys)**:
  - `graphIdDimension` (`string`): reads validated UUID(s) from `SearchContext.SecondaryScopes[graphIdDimension]`. `SearchEngine` enforces that the named dimension is declared with `trust: 'ServerDerived'` (or `restricts: true`, non-advisory) in `MJSearchScopeEntity.SearchContextConfig` and fails closed (`[]`) otherwise so callers cannot spoof graph IDs.
  - `tenantScopedGraphs` (`boolean`) and `includeGlobalGraphs` (`boolean`, default `false`): resolves active graphs from `GraphEngine.Instance.Graphs` matching `SearchContext.PrimaryScopeRecordID` (and `PrimaryScopeEntityID` when supplied), optionally including truly global graphs (`ScopeRecordID` and `ScopeEntityID` both empty). Because `PrimaryScopeRecordID` / `PrimaryScopeEntityID` come from `SearchContext` (caller-supplied unless bound server-side), `tenantScopedGraphs` is a scoping filter bounded by per-graph `Read` permissions — tenant isolation still relies on per-graph `Read` enforcement and/or tenant-scoped `MJ: Search Scope Permissions`.
  - When `MJ: Search Scope Graphs` rows are present, these keys strictly **intersect** with (never widen past) the governed rows; missing/malformed dimensions, an unloaded `GraphEngine`, or an empty intersection fail closed to `[]`.
  - `graphEntityNames` (`string[]`): optional entity allow-list for the Graph lane that overrides `MJ: Search Scope Entities` (still intersected with caller `SearchFilters.EntityNames`) so hybrid Entity/Vector + Graph scopes do not filter out `MJ: Graph Concepts` or linked nodes; an explicit empty array fails closed.
- `MJSearchScopeGraphEntityServer` restricts reads of `MJ: Search Scope Graphs` to callers holding `Read` on the bound graph or `Manage` on the scope. `SearchEngine.ExplainScope` and `ScopeDecisionJSON` omit unreadable bound graphs completely (marking readable inactive/deleted graphs as `Skipped` with a neutral reason) while filtering advisory `IndexBackedGraphs` across the caller and any `AudienceReaders`.

### Lazy Per-Graph Loading & Scale Architecture

- **Metadata-Only Engine Bootstrap**: `GraphEngine.Config()` loads small graph metadata tables only (`MJ: Graphs`, `MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`, `MJ: Graph Edge Providers`) without eagerly loading concepts from every graph into memory.
- **On-Demand Concept Caching**: Per-graph concepts load lazily via `GraphEngine.EnsureGraphConceptsLoaded` and `GraphEngine.EnsureGraphsConceptsLoaded`, with cache inspection and eviction helpers `GraphEngine.IsGraphLoaded`, `GraphEngine.LoadedGraphIDs`, `GraphEngine.ConceptsForGraph`, and `GraphEngine.UnloadGraph`.
- **Indexed Keyset Edge Traversal**: Stored edge lookups use keyset pagination backed by composite indexes `IX_GraphEdge_Graph_Status_Source` on `(GraphID, Status, SourceEntityID, SourceRecordID)` and `IX_GraphEdge_Graph_Status_Target` on `(GraphID, Status, TargetEntityID, TargetRecordID)` (kept lean without wide payload include columns).
- **Scale Target**: Verified at 250,000 concepts and 2,000,000 edges (a benchmark target, not a hardcoded ceiling) with sub-second p95 context resolution and under-30s cold per-graph load.

---

## 7. Proposal Governance & Promotion Pipeline

### Proposal Ledger & Server-Only Field Guards

- Every automated or human proposer writes candidate Canon mutations through `RecordCanonProposal` ([`CanonProposalLedger.ts`](../packages/MJCoreEntities/src/graph/CanonProposalLedger.ts)) into `MJ: AI Agent Learning Cycle Proposals` (`MJAIAgentLearningCycleProposalEntity`), attaching exclusive-arc provenance rows in `MJ: AI Agent Learning Cycle Proposal Sources` (`MJAIAgentLearningCycleProposalSourceEntity`) and creating a non-waking review request in `MJ: AI Agent Requests` owned by the disabled `Canon Reviewer` agent (`CANON_REVIEWER_AGENT_NAME`).
- `MJAIAgentLearningCycleProposalEntityServer` ([`canonProposalServerGuards.ts`](../packages/MJCoreEntitiesServer/src/custom/canonProposalServerGuards.ts)) protects `ALL_PROPOSAL_SERVER_ONLY_FIELDS` — impact and confidence scoring (`ImpactLevel`, `ImpactInputs`, `ConfidenceScore`, `ConfidenceInputs`), source-derived metadata (`ProposingModelID`, `SourceTrustCeiling`, `DistinctUserCount`), verification metrics, AI reviewer columns, and settlement columns (`ReviewByDate`, `PromotionRoute`, `HumanOverruleReason`) — against direct client writes.
- No proposer may target a `Deprecated` or `Rejected` concept, and no proposer may write an `Approved` or `Applied` proposal directly through the ledger.

### Per-Graph Autonomy, Hard Human-Review Floors & Automatic Promotion

- Per-graph autonomy lives on `MJ: Graph Decision Classes` (`MJGraphDecisionClassEntity`) with modes `'Review'`, `'Auto With Audit'`, and `'Auto'`. Any `(GraphID, DecisionClass)` pair without a row defaults strictly to `'Review'`.
- Four hard-floor auto-approval blocks in [`CanonPromotionRouter.ts`](../packages/MJCoreEntities/src/graph/CanonPromotionRouter.ts) guarantee that high-risk changes always require human review (three unconditional, one blocked by default unless opted in):
  1. **`'PolicyOrProcessConceptType'`**: `Policy` and `Process` concepts (unconditional).
  2. **`'ContradictsOrSupersedesApproved'`**: Any proposal contradicting or superseding an `Approved` concept (unconditional).
  3. **`'UntrustedExternalSource'`**: Any proposal whose monotonic `SourceTrustCeiling` traces to `'Untrusted External'` (unconditional).
  4. **`'ExternalAudienceGraph'`**: Any graph exposed to external readers, blocked unless a steward explicitly enables the `'Graph:ExternalAudience'` row in `MJ: Graph Decision Classes` (`AllowAutoApprovalForExternalAudience`).
- Authorized automatic promotion runs exclusively inside `ApplyAutomaticProposalPromotion` under `GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION` or `GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION`, verified against locked database rows at the entity-server write boundary ([`canonAutoPromotionServerGuard.ts`](../packages/MJCoreEntitiesServer/src/custom/canonAutoPromotionServerGuard.ts)). Non-human approvals stamp `ApprovalMode = 'Policy'` or `'AI Reviewer'` (`ApprovedByUserID = null`) and remain bound to source-document permissions unless `PublishNonHumanApprovals` is explicitly enabled on the graph.

### Independent AI Reviewer & Server-Only Blind Holdout Store

- Implemented in [the AI Proposal Reviewer](../packages/AI/Agents/src/canon/CanonProposalAIReviewer.ts) using managed prompt `'Canon Proposal AI Review'` under the cross-vendor configuration `'Canon Proposal Reviewer'`, calibrated per graph with counts-only cross-graph Bayesian shrinkage and per-graph overrule few-shot examples (`canon.aiReview.maxOverruleFewShotExamples = 8`, `canon.aiReview.maxCalibrationHistoryRows = 250`).
- **Distinct Reviewer Model Constraint**: `CK_AIAgentProposal_DistinctReviewerModel` on `__mj.AIAgentLearningCycleProposal` enforces `ProposingModelID <> AIReviewerModelID` whenever both are recorded (either column may be `NULL`), ensuring a proposing model never reviews its own proposal.
- **Retry & Failure Handling**: `AIReviewAttemptCount` (default `0`), `AIReviewState` (`'Pending' | 'Retrying' | 'Completed' | 'Failed'`), and `AIReviewLastError` bound retries via `canon.aiReview.maxReviewAttempts` (default `3`) so permanent failures stop blocking the queue and can be reset by an `Approve` steward through `ReviewCanonProposalsAction` (`ResetProposalID`).
- **Server-Only Blind Holdout Store (`MJ: AI Agent Proposal Blind Reviews`, `MJAIAgentProposalBlindReviewEntity`)**:
  - Sampled at `canon.aiReview.blindSampleRate` (default `0.10`). For blind-sampled proposals, `AIReviewerDecision`, `AIReviewerRationale`, `AIReviewerConfidence`, and the serialized recommendation (`RecommendationJSON`) are stored strictly in `__mj.AIAgentProposalBlindReview` and revealed onto the proposal ledger row (stamping `RevealedAt`) **only inside the human settlement transaction**.
  - Configured with `AllowCreateAPI = false`, `AllowUpdateAPI = false`, `AllowDeleteAPI = false`, zero role grants, no caching or record-change tracking, and unconditional code-level refusals across `PreRunView`, `PostRunView`, single-record reads, `MJAIAgentProposalBlindReviewEntityServer`, and `MJ: Record Changes` filtering ([`CanonProposalBlindSampleRedactor.ts`](../packages/MJCoreEntitiesServer/src/custom/CanonProposalBlindSampleRedactor.ts)). Even `Owner` stewards cannot read blind recommendations before settling the proposal.
  - Blind-sampled proposals always route to a human reviewer (never auto-promoted) and feed the read-only autonomy upgrade advisor (`canon.autonomySuggestion.minDecisionCount = 50`, `canon.autonomySuggestion.minAgreementRate = 0.95`) and Steward Review Queue batching ([review-request clusterer](../packages/AI/Clustering/src/canon/CanonReviewRequestClusterer.ts)).

### Provisional Status & Expiry Ratification

- `Provisional` concepts and edges are usable below `Approved`, explicitly labeled as unratified, and carry a `ReviewByDate` window governed by Knowledge Hub settings `canon.provisional.reviewWindowDays` (default `30`) up to `canon.provisional.maxReviewWindowDays` (default `365`).
- `ProcessExpiredProvisionalProposals` ([`CanonProvisionalExpiry.ts`](../packages/MJCoreEntities/src/graph/CanonProvisionalExpiry.ts)) scans expired `Provisional` targets in starvation-proof pages (`canon.provisional.maxExpiredScanRows = 100`, `canon.provisional.maxExpiryPagesPerGraph = 100`) and raises proposals with `ProposalType = 'Ratify Provisional Item'` and `SamplerStrategy = 'Provisional Expiry'` (note: when an **unbacked** `Taxonomy Import` `Provisional` item expires with 0 copied sources, `SamplerStrategy = 'Provisional Expiry'` causes `RecordCanonProposal` to place the expiry proposal in `'Draft'` rather than offering a steward review request — known D28 follow-up gap):
  - **Approve** → ratifies the concept or edge to `'Approved'`.
  - **Extend Provisional** → sets a new future `ReviewByDate`, capped per item by `canon.provisional.maxExtensions` (default `2`, [`CanonProvisionalExtensions.ts`](../packages/MJCoreEntities/src/graph/CanonProvisionalExtensions.ts)).
  - **Reject** → retires the expired item (`'Deprecated'` for concepts, `'Rejected'` for edges).

### Counterfactual Replay Verification

- Implemented in [the Counterfactual Replay Verifier](../packages/AI/Agents/src/canon/CanonReplayVerifier.ts) and [Replay Trial Loader](../packages/AI/Agents/src/canon/CanonReplayTrialLoader.ts) with managed prompts `'Canon Replay Responder'` and `'Canon Replay Pairwise Judge'` (invocable on demand via `ReviewCanonProposalsAction` with `RunCounterfactualReplay = true`).
- Replays historical trials with and without the candidate concept using a pinned responder model, then judges each trial twice (`AB` and `BA` presentation orders) with a **cross-vendor** judge (`JudgeVendor !== ResponderVendor` and `!== ProposingModelVendor`). Only order-consistent victories (`AB='A' && BA='B'`) count as wins; position flips count as ties.
- Persists `VerificationMethod = 'Counterfactual Replay'`, `ReplayTrialsCount`, `ReplayWinsCount`, `ReplayLossesCount`, `ReplayWinDelta`, and run-ID-only `VerificationEvidence` JSON (never storing private conversation text or raw judge rationales), bounded by `canon.replay.defaultTrials` (`10`), `canon.replay.maxTrials` (`50`), `canon.replay.scanFactor` (`10`), and `canon.replay.maxTurnsPerConversation` (`20`).

### Post-Approval Contradiction Sweep

- Implemented in [`CanonContradictionSweep.ts`](../packages/ContentPipeline/engine/src/graph/CanonContradictionSweep.ts) and exposed via the `Sweep Canon Contradictions` action ([contradiction sweep action](../packages/Actions/ContentAutotag/src/generic/sweep-canon-contradictions.action.ts)) using managed prompt `'Graph Contradiction Detection'` (default AI configuration `'Canon Extraction Strong'`).
- Queries top-K vector neighbors per `Approved` concept in Canon's embedding space (avoiding O(N²) all-pairs; settings `canon.contradictionSweep.topK = 8`, `minSimilarity = 0.40`, `overfetchFactor = 2`), skips non-overlapping `EffectiveFrom`/`EffectiveTo` windows, and checks hard USD spend ceilings before dispatching each judge call (`canon.contradictionSweep.maxCostUSD = 2.00` per graph, `canon.contradictionSweep.maxTotalCostUSD = 10.00` per run), reporting coverage metrics (`CoveredNeighborPairsCount`, `TotalOverlappingNeighborPairs`, `NeighborPairCoverageRatio`).
- Persists pair verdicts in `MJ: Graph Contradiction Sweep Verdicts` (`MJGraphContradictionSweepVerdictEntityServer`, system-written under `GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION`) keyed by graph, canonical concept pair (`ConceptAID < ConceptBID`), judge-visible SHA-256 fingerprints (`ComputeContradictionConceptFingerprint`), and `AIConfigurationID`. Subsequent sweeps skip unchanged non-contradiction pairs (`SkippedUnchangedVerdictPairs`) evaluated under the same `AIConfigurationID`, making zero judge calls on an unchanged repeat sweep once the graph is fully covered while re-evaluating pairs whose concept fingerprints or AI configuration changed.
- Confirmed contradictions create a `Proposed` `Contradicts` edge, a human-reviewed `'Resolve Graph Contradiction'` ledger proposal, and a `'Graph Contradiction Sweep'` `MJ: Audit Logs` summary. `Rejected` `Contradicts` edges remain as tombstones and re-open to `Proposed` in place only when judge-visible fields of either concept change; contradiction text (`HumanOverruleReason`, `AIReviewerRationale`, `ReviewBrief`, `Title`, `Claim`, `Rationale`) is redacted for callers who cannot read both endpoints, including across settlement and `MJ: Record Changes`.
- Captures pair-level `CanonContradictionStoppingDiagnostic` (`StoppingDiagnostic` with `ConceptAID`, `ConceptBID`, stage, `PromptRunID`, and `Error`) on every non-`'Completed'` exit and enforces `FAILOVER_UNKEYED_VENDOR_COST_POLICY` via `ResolveJudgeRunCostUSD`: only pure pre-call missing-credential skips with zero tokens count as `$0`, whereas any failover after a remote candidate executes returns unknown cost (`null`) and fails closed.

---

## 8. Concept Profiles, Learning Cycles, Policy Hooks & Usage Grounding

### Evidence-Backed Concept Profiles (`CanonConceptProfileBuilder`)

- Implemented in [`CanonConceptProfileBuilder.ts`](../packages/ContentPipeline/engine/src/graph/CanonConceptProfileBuilder.ts) (`@memberjunction/content-pipeline`) and exposed via **`Build Canon Concept Profiles`** (`BuildCanonConceptProfilesAction`) plus the disabled **`Canon Concept Profile Builder`** scheduled job.
- Selects the most-connected `Approved` concepts in a Canon graph using keyset-paged reads (`MaxConcepts` default `10`, `MaxFactsPerConcept` default `12`), gathers their visible `SourcedFrom` `MJ: Content Item Chunks` under per-graph `Use` (on writes; `Read` on `DryRun`) + `ResolveVisibility` (including optional `AudienceReaders`), synthesizes candidate facts through the managed `'Canon Concept Profile Synthesis'` prompt (`AIPromptRunner`), and validates every fact fail-closed via `ValidateGroundedProfileFacts` so any ungrounded or hidden-chunk fact is dropped.
- Computes spend and model attribution from the executed `MJ: AI Prompt Runs` in `ComputeConceptProfilePromptRunSummary`, formats clickable chunk citations via `FormatChunkCitationToken` (`[[MJ: Content Item Chunks|<ID>|<Name> #<Sequence>]]`), and writes deduplicated `'Update Concept Profile'` proposals through `RecordCanonProposal` with their `PromptRunIDs` and `ProposingModelID` (never mutating `MJ: Graph Concepts` `Specification` directly).

### Offline Learning Cycles, Harness Refiner & Verification Router

- **Unified Agent Learning Cycle Flow Workflow & Memory Manager Coordination (`'AgentLearning.CycleWorkflow'` → `'Agent Learning: Canon Cycle Workflow'`)**:
  - Orchestrates the end-to-end learning lifecycle as a first-class 6-step MJ Flow workflow ([`.agent-learning-canon-cycle-workflow.json`](../metadata/agents/.agent-learning-canon-cycle-workflow.json), resolved via `ResolveConfiguredWorkflow` / `ResolveAgentLearningCycleWorkflow` in [`CanonLearningCycleWorkflowRunner.ts`](../packages/AI/Agents/src/learning/CanonLearningCycleWorkflowRunner.ts), enforcing `Type = 'Flow'` and a deterministic `$0` convergence judge so idle Flows never call `AgentDecisionService.Ask()`):
    1. **Step 0 (`Sync and Consolidate Memory` → `Agent Learning: Sync Agent Memory`)**: Runs org-wide `MemoryManagerAgent` coordination exclusively for Owner/Administrator callers (under the System User via `WellKnownUserSource`, cleanly skipping at `$0` for non-Owner/non-Admin callers so Developer/Integration RLS never blinds run detection). Uses a process-local single-flight coalescing registry, separate `'Running'` (ignoring stale >60-minute rows, with bounded wait `MemorySyncWaitMaxMs` default `30000` ms) and `'Completed'` cooldown queries (`MemorySyncCooldownMinutes` default `10` min), shared `IsAgentMemoryEligible` inheritance resolution, `DryRun` write suppression, `$0` no-op when no memory-enabled agents exist, and full preservation of `MemoryManagerAgent`'s canonical-note protection invariants (`IsCanonicalApprovedNote`, `ExcludeCanonicalApprovedNotes`, `Provisional`/`Pending` routing, `RetireAgentNoteAsync`). The daily scheduled job fires at **`04:07` UTC** (`0 7 4 * * *`, `MaxRuntimeMinutes: 60`), staggered 7 minutes after the `04:00` Memory Manager tick and 8 minutes before `04:15`.
    2. **Step 1 (`Run Dreaming Stage` → `Agent Learning: Run Dreaming Stage`)**: Enforces `CanCreate` on `MJ: AI Agent Learning Cycles` / `MJ: AI Agent Learning Cycle Proposals`, cross-user privilege checks, strict numeric parameter validation, smart-ON `canon.learning.dreamingEnabled = true`, D33 proposer/falsifier separation (`CanonGovernanceError('MODEL_SEPARATION_VIOLATION')`), and `canon.learning.maxDreamCycleCostUSD` (`$1.00`, pre-call checked; at most one already-started call may overshoot — when both Step 1 and Step 2 are active, Step 1 receives a soft pre-call target of 75% via `DREAMING_SHARED_BUDGET_SHARE = 0.75`, though an in-flight Dreaming call may consume the remaining reserve and leave `$0` for Step 2, which then flags `'AIReviewBacklog'`). On `'Scheduled'` or untargeted `RunDreaming = true` runs, automatically discovers active org-shared memory-enabled agents via `IsAgentMemoryEligible` (excluding personal derived instances), rotates them **least-recently-dreamed first** (including `'Failed'` cycles so repeatedly failing agents never starve healthy siblings), isolates non-governance per-agent/per-sample errors into `PARTIAL_FAILURE` recovery (quarantining repeatedly failing pairs after 3 attempts so one broken note never starves healthy siblings), advances across all eligible notes via V4 durable watermark + active-window checkpoints (`FormatDreamingCheckpointTag` / `HashDreamingSampleSignature`) with full-precision sub-millisecond `SameMsIDs` keyset watermarks, an independent durable `__mj_UpdatedAt` mutation cursor (`mwm`/`mc`, capturing post-creation note edits even across completed history), and cross-page overlap anchors so singleton tail pages pair without unbounded repeats, screens D61 note-source eligibility in chunked batched queries (50 IDs per chunk, eliminating per-pair N+1 queries) at `$0` **before** calling the synthesizer or falsifier models (advancing cleanly past ineligible pages rather than stalling), filters metadata-only note saves (such as Memory Manager `ImportanceScore` decay) via a 2,000-entry LRU per-note semantic content-hash cache (`nh:`, committed only once a window finishes) backed by `MJ: Record Changes` field-diff inspection for evicted hashes (conservatively re-evaluating only if both the hash cache and Record Changes are unavailable), and skips cleanly at `$0` when there are zero eligible agents, zero D61-eligible uncovered samples (`NO_NEW_ACTIVITY` / `NO_ELIGIBLE_SAMPLES`), missing proposal-ledger metadata, `MaxCostUSD === 0`, or fewer than 2 distinct credentialed LLM models.
    3. **Step 2 (`Verify and Review Proposals` → `Agent Learning: Verify and Review Proposals`)**: Filters auto-discovered graphs strictly to active **Canon** graphs (`IsCanonGraph` with provider-backed `MJ: Graph Types` verification, excluding `Library Knowledge` / `MJ Schema`), enforces per-graph `Use`, locks and revalidates both reset and replay targets in deterministic UUID order BEFORE committing `ResetProposalID`, enforces the host USD ceiling (`canon.learning.maxDreamCycleCostUSD`, clamped by any tighter caller `MaxCostUSD` minus cumulative spend) across BOTH optional D34 counterfactual replay verification and independent `'Canon Proposal Reviewer'` AI review with governed auto-promotion (never forwarding caller-supplied `ReviewerModelID`, using `(__mj_CreatedAt, ID)` keyset pagination, picking the first credentialed independent reviewer model and skipping at `$0` without consuming retry attempts if none has credentials), separates `PendingHumanReviewCount` from `AIReviewBacklogCount`, `$0` no-ops on 0-Canon-graph installs, and enforces immutable caller `DryRun` / Decision A64 scope bounds even inside custom Flows.
    4. **Step 3 (`Process Provisional Expiry` → `Agent Learning: Process Provisional Expiry`)**: Deterministic `$0` sweep scanning expired D28 Provisional concepts and edges into ratification proposals across authorized Canon graphs (`$0` no-op on `DryRun`, Decision A64 replay-only runs, or 0-Canon-graph installs).
    5. **Step 4 (`Finalize Learning Cycle` → `Agent Learning: Finalize Learning Cycle`)**: Deterministic `$0` aggregation computing privacy-safe counts (`LearningCycleIDs`, `ProposalsGenerated`, `PendingHumanReviewCount`, `AIReviewBacklogCount`, `NonGraphScopeCount`, `AutoPromotionErrorCount`, `AttemptCapBacklogCount`, `ExpiredProvisionalRaisedCount`, stage errors) from server-only async-local `CanonLearningCycleWorkflowScopeFrame` state without leaking blind-sample verdicts or proposal claims into `MJ: AI Agent Runs` or `MJ: Action Execution Logs` (`LogValue: false` on object outputs). Triggers `NeedsStewardReview = true` for `'NewProposalsGenerated'`, `'PendingHumanReview'`, `'AIReviewBacklog'`, `'NonGraphPendingReview'`, `'ExpiredProvisional'`, `'AutoPromotionErrors'`, `'AttemptCapBacklog'`, or `'StageErrors'`.
    6. **Step 5 (`Notify Steward Queue` → `Agent Learning: Notify Steward Queue`)**: Conditional non-fatal hook invoked when `CycleFinalized && NeedsStewardReview && !DryRun && NotifyStewards !== false`. Ships as telemetry-only (`Notified: false`); sanitizes subclass-returned channels and messages (stripping URLs/credentials) before persisting outputs. Deployments customize a single stage via `@RegisterClass(BaseAction, 'Agent Learning: ...', 2)` or visually swap steps in Workflow Studio.
  - **Org-Pluggable Resolution & Security Boundaries**: Point global or app-scoped `MJ: Application Settings` (`'AgentLearning.CycleWorkflow'`) to any custom Active `Flow` UUID/Name, set `'disabled'`/`'none'`/`'off'` to opt out cleanly, or leave blank to resolve `'Agent Learning: Canon Cycle Workflow'`. Misconfigured settings (missing, inactive, non-Flow agent type, or settings-read error) fail loudly. Compiled invariants — typed `CanonGovernanceError` auth/D33/D34 guards, immutable `DryRun` & A64 caller scope bounds, prior-stage hard-block enforcement, correlation-ID error sanitization, cooperative `AbortSignal` propagation (including `cancellationToken` into managed prompts and pre-save checks), and `MJ: AI Agent Runs` `Status = 'Failed'` reconciliation — hold even in custom Flows.
- **Offline Dreaming Cycles ([dreaming cycle service](../packages/AI/Agents/src/learning/CanonDreamingCycleService.ts))**: Exposed via **`Run Canon Dreaming Cycle`** (`RunCanonDreamingCycleAction`, with allowlisted `LogValue: false` `ResultJSON` and correlation-ID error sanitization), the active **`Agent Learning: Canon Cycle Workflow`** (`Run Agent Learning Cycle`), and the legacy disabled **`Canon Dreaming Cycle`** scheduled job. The built-in database sampler constructs `'Distant Note Pair'` samples (on both org-shared `UserID IS NULL` cycles and user-scoped cycles; note that under D61, `'Create Note'` / `'Supersede Notes'` proposals require 2 distinct human authors across `MJ: AI Agent Notes` sources, so the built-in DB sampler queries failed runs strictly for pagination/fingerprint telemetry and leaves `failedClusters` empty rather than incurring model spend on run-only clusters, whereas custom callers may supply corroborated `'Graph Bridge Walk'`, `'Failed Run Cluster'`, or hybrid `DreamingSamplePair` items via `Samples`). It screens D61 note-source eligibility in chunked batched queries (50 IDs per chunk) at `$0` **before** invoking the synthesizer or falsifier models (advancing past ineligible pages so System-authored notes incur `$0` and never starve subsequent pages), filters metadata-only note saves via a 2,000-entry LRU semantic content-hash cache (`nh:`, committed on full window completion) plus `MJ: Record Changes` field-diff inspection for evicted hashes (conservatively re-evaluating only when both are unavailable), caps failing pairs at 3 attempts (`fa:`), synthesizes strictly settleable proposal types (`'Create Note'`, `'Supersede Notes'`) through managed prompts (`'Canon Dreaming Synthesizer'` and independent D33 `'Canon Dreaming Cold Falsifier'` via `AIPromptRunner`, `MinGateProbability = 0.6`), deduplicates against both open and previously rejected target-scope `ClaimHash` keys (`BuildCanonProposalClaimHashScope` over `TargetAgentID`, `CompanyID`, `PrimaryScopeEntityID`, `PrimaryScopeRecordID`, serialized transactionally per claim hash with hash-suffixed `CanonicalizeCanonProposalProblemKey`), persists `Pending` `MJ: AI Agent Notes` rows (with `OriginProposalID` ownership tracking, exempt from Memory Manager's 7-day stale-Pending expiry sweep) atomically inside the ledger transaction for `'Awaiting Approval'` `'Create Note'` AND `'Supersede Notes'` proposals so human settlement (`SettleCanonProposal`) activates the new/replacement note on Approve or archives it on Reject (and `WithdrawCanonProposal` archives the proposal's own Pending note cleanly), stamps `InitialFalsifierVerification` inside the same ledger transaction under record-specific verification authority, computes cost and model attribution in `ComputeDreamingPromptRunMetrics`, and enforces D33 model separation (`AssertDistinctLearningJudgeModel`) and `canon.learning.maxDreamCycleCostUSD` (default `$1.00`, checked before each call so an already-started call may overshoot by at most one call; `0` or malformed values fail safe to `$0`) with fail-closed termination on unknown model cost. Ships **smart ON** (`canon.learning.dreamingEnabled = true`; malformed values, missing settings metadata, or settings-load failures fail safe to `false` / `$0`) with stage-level `$0` no-op guards when zero D61-eligible uncovered samples remain under V4 durable creation + independent `__mj_UpdatedAt` mutation watermarks (`FormatDreamingCheckpointTag`) or fewer than 2 distinct credentialed LLM models are available (verifying the primary proposer has a distinct credentialed falsifier); set `'false'` to opt out completely.
- **Harness Refiner ([harness refiner service](../packages/AI/Agents/src/learning/CanonHarnessRefinerService.ts))**: Exposed via **`Run Canon Harness Refiner`** (`RunCanonHarnessRefinerAction`) and the disabled **`Canon Harness Refiner`** scheduled job. Executes the 4-stage `Propose → Probe → Compose → Reflect` loop via managed prompts (`'Canon Harness Refiner Proposer'` and independent D33 `'Canon Harness Refiner Blind Judge'` via `AIPromptRunner`), computing cost and model attribution in `ComputeHarnessRefinerPromptRunMetrics`, enforcing D33 model separation (`AssertDistinctLearningJudgeModel`) and `canon.learning.maxHarnessRefinerCostUSD` (default `$1.00`, checked before each call) with fail-closed termination on unknown cost, using `(TargetAgentID, ProblemKey)` self-improvement memory, position-debiased blind A/B + B/A probes (`MinObservedEffect = 0.1`), model-fingerprint re-verification (`SupersedesProposalID`), and ledger write-back (`ObservedEffect`, `EffectMetric`, `EvaluationContext`, `GeneratorMetadata` with `PromptRunIDs`; `'Awaiting Approval'`, or `'Draft'` when required source backing is missing — never auto-applied). Ships switched **OFF** (`canon.learning.harnessRefinerEnabled = false`).
- **Verification Router & Monotonic Trust Ceiling ([verification router](../packages/AI/Agents/src/learning/CanonVerificationRouter.ts))**:
  - Computes the monotonic minimum `SourceTrustCeiling` across all backing sources (`'Untrusted External'` < `'Provisional User'` < `'Verified Active'` < `'Approved Canon'`). Anything whose effective ceiling is `'Untrusted External'` is blocked from automatic approval and capped strictly at `'Provisional'` on initial settlement; later promotion from `'Provisional'` to `'Approved'`/`'Active'` requires explicit human steward ratification via `'Ratify Provisional Item'` by an independent steward distinct from both the original proposer and the initial provisional approver.
  - Routes proposals to `'Counterfactual Replay'`, read-only `'Query Check'`, `'Hybrid'`, or `'Manual Only'`, and drafts `Pending` (`IsCanonical = false`) `MJ: AI Skills` records via `'Draft Skill'` ledger proposals without auto-activating them.
  - In-flight agent memory search (`MJ: AI Agents` `AllowInFlightMemorySearch`) ships `false` by default.

### Pre-Action Governing Policy Hook

- Implemented in [the Pre-Action Governing Policy Hook](../packages/AI/Agents/src/hooks/CanonD46GoverningPolicyHook.ts) as a `'BeforeAction'` agent middleware hook.
- **Ships switched OFF**: Requires `canon.action.governingPoliciesEnabled = true` in Knowledge Hub `MJ: Application Settings`.
- When enabled, resolves effective `Approved` `Policy` concepts linked by an `Approved` `Governs` edge (`MJ: Graph Concepts` → `MJ: Actions`) to the action about to execute, enforces per-graph `Use` and `ResolveVisibility` across caller and `AudienceReaders` (omitting both `Hidden` and `Redacted` policies completely), and injects an advisory context block with clickable citations (`[[MJ: Graph Concepts|ID|Name]]`) under action context key `governingPolicies`.
- Strictly **advisory (shown, never enforced)**: The hook never blocks action execution or routes an action for approval (`Blocked: false`).

### Usage-Driven `Measures` Edge Proposals (`CanonUsageMeasuresProposer`)

- Implemented in [`CanonUsageMeasuresProposer.ts`](../packages/ContentPipeline/engine/src/graph/CanonUsageMeasuresProposer.ts) (`@memberjunction/content-pipeline`) and exposed via **`Propose Canon Usage Measures`** (`ProposeCanonUsageMeasuresAction`) plus the disabled **`Canon Usage Measures Proposer`** scheduled job.
- Enforces per-graph **`Use`** permission on writes (matching `MJGraphEdgeEntityServer` and `RecordCanonProposal`; `Read` suffices on `DryRun`).
- Reads audited query executions from `MJ: Audit Logs` (`AuditLogType = 'Run Query'`, `Status = 'Success'`) using keyset-paged reads alongside `Approved` `MJ: Queries` linked to entities via `MJ: Query Entities` (`MinRunCount` default `3`, `LookbackDays` default `30`), matches those entities to visible `Approved` concepts in the target Canon graph, and proposes `Measures` edges in canonical **`MJ: Queries` → `MJ: Graph Concepts`** direction through `RecordCanonProposal`. `MJ: Query Execution Logs` does not exist in MJ's schema, so operators enable `AuditQueryRuns = true` on queries they want tracked for `Measures` proposals.
- Deduplicates by run-count-independent `(GraphID, QueryID, ConceptID, 'Measures')` identity via `BuildUsageMeasuresProblemKey` and `ComputeCanonProposalClaimHash` (checking existing `Measures` edges, open ledger proposals, and rejected claim hashes) so running a query repeatedly produces at most one proposal.

### Usage-Driven Retrospectives (`ProposeCanonRetrospectivesAction`)

- Implemented in [the Usage Retrospective Proposer](../packages/AI/Agents/src/canon/CanonRetrospectiveProposer.ts) and exposed via **`Propose Canon Retrospectives`** (`ProposeCanonRetrospectivesAction`).
- **Ships switched OFF**: Gated by `canon.retrospective.enabled = false` (writes zero rows when disabled).
- Raises ledger proposals through `RecordCanonProposal` (held as `'Draft'` when qualifying backing sources are absent; never `'Approved'` or `'Applied'`) for three empirical signals:
  1. **Retrieved but never cited** (`MinRetrievedWithoutCitation = 3` default) → `'Revise Concept'` rewrite proposal.
  2. **Cited and then corrected** → `'Revise Concept'` revision proposal citing run/context IDs only (never raw conversation text).
  3. **Repeated unanswered gap-alert clusters** (`MinGapClusterSize = 2` default) → `'Create Canon Concept'` proposal linking gap-alert audit log IDs.

---

## 9. Evaluation, Health Scorecards & Executable Canon Telemetry

### Extraction Evaluation Persistence

- **Tables**:
  - `MJ: Graph Extraction Evaluation Runs` (`MJGraphExtractionEvaluationRunEntity`, index `IX_GraphExtEvalRun_Corpus_Tier_StartedAt`) records requested configuration (`AIConfigurationID`, `PromptID`, `PromptHash`, `EffortLevel`), `Tier` (`'Strong' | 'Draft' | 'Replay'` with `CK_GraphExtEvalRun_ReplayNoQuality` forcing `CountsTowardQuality = 0` for `'Replay'`), strict concept/edge precision/recall/F1, `NameMatchedTypeDiffersCount`, and judged precision + human audit columns (`AuditRequestID`, `JudgedSampleSize`, `JudgedPrecision`, `HumanJudgedPrecision`, `HumanJudgeAgreement`, `JudgedHumanVerified`).
  - `MJ: Graph Extraction Evaluation Items` (`MJGraphExtractionEvaluationItemEntity`, indexes `IX_GraphExtEvalItem_Run_Kind_Outcome` and `IX_GraphExtEvalItem_Run_Doc`) stores per-item gold recall and judged-sample outcomes (`Found`, `Missed`, `Name Matched Type Differs`, `Judged Supported`, `Judged Unsupported`) plus optional `HumanVerdict` (`Supported`, `Unsupported`, `Uncertain`) and `PromptRunID` (`ON DELETE SET NULL`).
- **Prompt-Run Attribution**: `__mj.GraphExtractionEvaluationRun` intentionally omits a single `AIModelID` column because multi-call runs may span multiple models. Per-call executed model, vendor, token, cost, and timing facts live on `MJ: AI Prompt Runs`, every prompt run ID is recorded in run `Details`, and `ComputeExtractionEvalTotalsFromPromptRuns` ([`ExtractionEvaluationPersistence.ts`](../packages/ContentPipeline/engine/src/evaluation/gold-set/ExtractionEvaluationPersistence.ts)) computes `ModelCallCount`, `TotalCostUSD`, and `CostUnknown` strictly from those prompt runs (setting `CostUnknown = true` and `TotalCostUSD = null`, never `$0`, when any call's cost is unknown).

### Per-Graph Health Scorecards & Workflow Health

- **Tables**:
  - `MJ: Graph Scorecard Runs` (`MJGraphScorecardRunEntity`, `GraphID NOT NULL`, index `IX_GraphScorecardRun_Graph_StartedAt`) captures per-graph operational counts (`StaleApprovalCount`, `UnusedMemberCount`, `RejectedProposalCount`, `OpenContradictionCount`, `GapAlertCount`, `NearDuplicateGroupCount`, `PolicyReversalCount`), `OverallHealth` (`'Green' | 'Yellow' | 'Red'`), `WindowDays`, `ReportJSON`, and `SummaryMarkdown`.
  - `MJ: Graph Scorecard Measures` (`MJGraphScorecardMeasureEntity`, `UQ_GraphScorecardMeasure_Run_Name_Group`) stores typed target/measure rows (`MeasureName`, `MeasureGroup`, `Unit`, `MeasuredValue`, `TargetValue`, `TargetOperator`, `TargetMet`, `HoldsMerge`, `SampleSize`, `Details`).
- **Services & Actions**:
  - `RunCanonScorecardForGraph` ([`canon-scorecard.service.ts`](../packages/Actions/CoreActions/src/custom/data/canon-scorecard.service.ts)) and **`Run Canon Scorecard`** (`RunCanonScorecardAction`) persist per-graph scorecards, compare latest vs. prior extraction evaluation runs, surface read-only near-duplicate concept candidate groups via [the near-duplicate concept finder](../packages/AI/Clustering/src/canon/CanonNearDuplicateConceptFinder.ts) (`MergedCount === 0`), evaluate prompt-synonym retrieval comparisons (`canon.contextResolver.includeSynonymsInPrompt`, default `true`; [synonym comparison helper](../packages/AI/Agents/src/canon/CanonSynonymsComparison.ts)), and compute read-time fleet summaries strictly across caller-readable graphs.
  - **`Run Canon Workflow Health`** (`RunCanonWorkflowHealthAction`, [`canon-workflow-health.service.ts`](../packages/Actions/CoreActions/src/custom/data/canon-workflow-health.service.ts)) inspects embedding configuration, scheduled job status, open contradictions, stuck proposals, expired provisional items, and gap alert volume.
- **System-Written Evidence Guards**: [Server evidence write guards](../packages/MJCoreEntitiesServer/src/custom/GraphWave7EvidenceGuards.server.ts) and [evidence read-security hooks](../packages/MJCoreEntitiesServer/src/custom/GraphWave7EvidenceReadSecurityHooks.ts) block direct client CRUD on all four evaluation and scorecard tables (permitting server writes only under `GRAPH_SCORECARD_WRITE_OPERATION` / `GRAPH_EXTRACTION_EVAL_WRITE_OPERATION`), enforce per-graph `Read` across reads and `MJ: Record Changes`, and validate on `MJGraphScorecardRunEntityServer` that `ExtractionEvaluationRunID` points to a run whose `GraphID` is `null` or matches the scorecard's `GraphID`.

### Executable Canon: Deterministic `TaskGraph` DAG Similarity & Promotion Discovery

In MemberJunction, an ad-hoc multi-step plan executed by a Loop Agent is a `TaskGraphSpec` (`MJ: Tasks` + `MJ: Task Dependencies`), and a canonized, deterministic workflow is a **Flow Agent** (`MJ: AI Agents` where `Type = 'Flow'`). `@memberjunction/ai-core-plus` provides two pure, deterministic engines to graduate recurring ad-hoc work into Canon and detect workflow drift:

| Export (`dag-similarity.ts`) | Purpose |
|---|---|
| `CanonicalizeNodeSignature(node, options)` | Strips run-specific noise (`tempId`, `assignToUserID`, layout coordinates, literal values) into a canonical operator token (`Action:send_invoice_reminder`, `Agent:member_concierge:fast_triage`, `Decision:credit_risk_evaluator[requires_approval:Likelihood]`, `ForEach:Action:send_invoice_email`, `While:Agent:erp_sync_poller`). |
| `NormalizeEdgeConditionShape(dep)` | Normalizes edge conditions into structural shape tokens (`unconditional`, `xor:cond(decisions)`, `cond(stepResult+payload)`) so equivalent branching logic matches across runs. |
| `ComputeDAGFingerprint(spec, options)` | Computes a `DAGFingerprint` containing an **isomorphism-invariant 64-bit hex `ExactStructureHash`**, operator multiset, directed edge bigrams, **2-hop transitive reachability pairs** (`opA ~> opB`, preserving alignment when an intermediate step is inserted), and **2-iteration Weisfeiler-Lehman (WL) bidirectional subtree features**. |
| `CompareDAGFingerprints(a, b, weights)` / `ComputeDAGSimilarity(specA, specB)` | Combines `OperatorJaccard` (`0.30`), `EdgeBigramJaccard` (`0.25`), `TransitivePairJaccard` (`0.20`), and `WLSubtreeCosine` (`0.25`) into a deterministic score in `[0, 1]`. |
| `DiffDAGFingerprints(baseline, candidate)` | Returns exact `SharedOperators`, `AddedOperators`, `RemovedOperators`, `AddedEdges`, and `RemovedEdges`. |
| `DiscoverWorkflowPromotionCandidates(executedGraphs, savedWorkflows, options)` | Clusters executed runtime task graphs using **complete-linkage agglomerative clustering** (guaranteeing every pair in a cluster meets the similarity threshold), selects the cleanest medoid, and classifies each cluster against saved Flow workflows. |

```typescript
import { DiscoverWorkflowPromotionCandidates } from '@memberjunction/ai-core-plus';

const analysis = DiscoverWorkflowPromotionCandidates(executedTaskGraphs, savedFlowWorkflows, {
    clusterSimilarityThreshold: 0.75,
    minClusterSize: 3,
    minSuccessRate: 0.80,
});
```

#### The Three Promotion Discovery Dispositions

1. **`PromoteToWorkflow` (`analysis.PromotionCandidates`)**: A recurring cluster of successful ad-hoc task graphs ($\ge 3$ runs, $\ge 80\%$ success) with no matching saved Flow workflow — ready to promote into a canonized Flow Agent.
2. **`EvolveExistingWorkflow` (`analysis.EvolutionCandidates`)**: A recurring successful ad-hoc cluster overlapping an existing saved Flow workflow (`0.40 <= similarity < 0.85`), with `ClosestSavedWorkflow.Diff` pinpointing the exact added or removed steps.
3. **`ExistingWorkflowDiscoveryGap` (`analysis.DiscoveryGaps`)**: Agents are dynamically reconstructing a `TaskGraph` that already exists as a saved Flow workflow (`similarity >= 0.85`), indicating that agent routing or skill descriptions should point to the existing workflow.

### Saved Workflow Canon Health & Drift Telemetry

`EvaluateWorkflowCanonHealth` ([`workflow-telemetry.ts`](../packages/AI/CorePlus/src/task-graph/workflow-telemetry.ts)) evaluates saved Flow workflows over a trailing window (`recentWindowDays`, default 30) against a prior baseline window (`baselineWindowDays`, default 60) and correlates them with discovered ad-hoc `TaskGraph` clusters:

| Health Signal | Detection Rule | Recommended Triage Action | Risk Level |
|---|---|---|---|
| `'Dormant'` | Zero runs in the recent window and `DaysSinceLastRun >= dormantDaysThreshold` (default 60 days; brand-new workflows within the grace period are exempt) | `'PruneOrDeprecate'` | `'Low'` (`'Medium'` if `HasActiveSchedule: true`) |
| `'UsageDecay'` | `UsageVelocityRatio <= 0.35` (>65% drop in daily invocation rate) **and** `DomainAdjustedVelocityRatio` confirms the drop is specific to this workflow rather than a seasonal slowdown across the domain | `'HumanReview'` | `'Medium'` |
| `'ExceptionSpike'` | Recent failure or Loop-recovery escalation rate $\ge 25\%$ (or $+15\%$ delta over baseline); pinpoints the exact failing steps in `HotspotNodes` | `'AdjustOrReExtract'` | `'High'` |
| `'OutcomeDrift'` | Downstream human approval / clean completion rate dropped by $\ge 15\%$ relative to baseline | `'HumanReview'` | `'High'` |
| `'ShadowBypassed'` | A decaying, dormant, or exception-spiking saved workflow correlates (`0.40 <= similarity < 0.85`) with an active cluster of recent ad-hoc Loop `TaskGraph` runs — showing agents or users bypassed the saved workflow | `'SupersedeWithShadowCluster'` | `'High'` |

```typescript
import { EvaluateWorkflowCanonHealth } from '@memberjunction/ai-core-plus';

const healthReports = EvaluateWorkflowCanonHealth(workflowTelemetryInputs, discoveredAdHocClusters, {
    recentWindowDays: 30,
    baselineWindowDays: 60,
});

for (const report of healthReports) {
    if (!report.Signals.includes('Healthy')) {
        console.log(report.Summary);
    }
}
```

---

## 10. Taxonomy Importers, Metric Threshold Triggers & Skip Context Bridge

### Taxonomy & Semantic-Model Importers

- **Shared Contract & Ledger Runner ([`CanonTaxonomyImporter.ts`](../packages/MJCoreEntities/src/graph/importers/CanonTaxonomyImporter.ts))**:
  - Every importer implements `ICanonTaxonomyImporter` (`ParseAndValidate`) and runs through `RunCanonTaxonomyImport`.
  - Enforces `MAX_CANON_IMPORT_PAYLOAD_BYTES` (5 MiB), **dry run by default** (`DryRun = true`, requiring graph `Read`, whereas writing proposals with `DryRun = false` requires graph `Use`), `MJ: Graph Edge Type Endpoints` validation, format- and batch-independent `ClaimHash` duplicate-open (`HasOpenProposalWithClaimHash`, `LookupLedgerClaimHashStates`) and D68 rejection (`HasRejectedProposalWithClaimHash`) suppression, system-user existence checks (`ResolveSystemReadUserOrThrow`) reporting `"exists, not visible to you"` without leaking hidden/redacted concept names, and server-scoped `'Awaiting Approval'` ledger entries proposing `Proposed` concepts and edges (`GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION`, `SamplerStrategy = 'Taxonomy Import'`). *Known gap*: `persistProposalAndSourcesInTx` re-checks `HasOpenProposalWithClaimHash` under `READ COMMITTED` without row locks or a filtered unique index, so two simultaneous concurrent first-time imports of an identical file can still race and both insert.
  - **D61 Authority Tier, Backing & Ratification Exception**: Import files cannot set concept authority tiers (`AuthorityTierName` in a bundle is ignored with a warning; tiers come only from verified Content Sources with an enabled `GraphOverlay` targeting that graph or the human approver via `ProposalSettlementResponseData`). Under the recorded D61 exception (`IsUnbackedTaxonomyImport` in `EvaluateD61ProposalPolicy`), unbacked taxonomy imports remain eligible for human offering rather than stalling in `Draft`, require a person to approve (`EvaluatePromotionRoute` refuses automatic promotion), and settle capped at `'Provisional'`. Lifting an unbacked `'Provisional'` taxonomy import concept or edge to `'Approved'` (across direct saves or follow-up proposals regardless of `SamplerStrategy`, and across intermediate status changes such as `Provisional -> Proposed -> Approved` tracked via an uncapped oldest-first index-friendly `MJ: Record Changes` keyset scan) without strict D61 taxonomy backing (an enabled graph-matching Content Source document readable by the ratifier on verified proposal sources, a non-human pipeline/AI-reviewer `Inferred` `SourcedFrom` edge on the same graph with `ApprovedByUserID` null and verified `MJ: Record Changes` and ledger provenance, or a pre-import independent `Person` `SourcedFrom` edge on the same graph whose creation, edits, and `ApprovedAt` all precede the import — never `Proposed`/`Draft` edges, cross-graph edges, disabled/cross-graph Content Sources, human `SourcedFrom` edges created, edited, or approved after import or by a prior/acting approver, or any `SourcedFrom` edge whose linked ledger proposal was authored by a prior/acting approver or ratifier) requires a **second independent person** distinct from the initial `'Provisional'` approver (`EvaluateUnbackedTaxonomyImportRatificationRefusal` in [`CanonTaxonomyRatificationGuard.ts`](../packages/MJCoreEntities/src/graph/CanonTaxonomyRatificationGuard.ts) and the concept/edge entity servers, failing closed if proposal ledger metadata is missing and batching edge provenance checks via `FindAppliedTaxonomyImportProposalEdgeIDs`); self-ratification by the same person is refused. In [`CoreVisibilityRules.ts`](../packages/MJCoreEntities/src/graph/policies/CoreVisibilityRules.ts), zero-source `Person`-approved `Inferred` `'Provisional'` concepts are visible (`'Allowed'`) only when their `'Applied'` ledger row is an unbacked `'Taxonomy Import'` (`0` extra queries on normal `Approved`/`Declared`/backed concepts; `+2` batched system-user ledger/source queries per 500 matching candidate concepts, plus the graph Canon-flag read when not already needed by `Approved` concepts). No importer ever writes an `Approved` concept or edge directly, and provider-only `AllowStored = false` edge types are skipped.
- **Built-In Importers**:
  1. **W3C SKOS (`SkosCanonImporter`, [`SkosCanonImporter.ts`](../packages/MJCoreEntities/src/graph/importers/SkosCanonImporter.ts))**: Format `'SKOS'`, spec `'W3C-SKOS-2009'`. Parses SKOS JSON-LD and RDF/XML; maps `skos:broader` / `skos:narrower` to stored `BroaderThan` and `skos:related` to `RelatedTo`.
  2. **Portable Canon Bundles (`ExportCanonGraphBundle` & `CanonBundleImporter`, [`CanonPortableBundle.ts`](../packages/MJCoreEntities/src/graph/importers/CanonPortableBundle.ts))**: Format `'MJ-Canon-Bundle'`, schema `'1.0.0'`. Export enforces graph `Read` and caller visibility (`GraphEngine.FilterNodesForUser`), omitting hidden concepts/edges and exporting provenance pointers only (never raw source document text). Import writes `'Awaiting Approval'` ledger proposals only.
  3. **Apache Ossie `0.1.1` (`ApacheOssieCanonImporter`, [`ApacheOssieCanonImporter.ts`](../packages/MJCoreEntities/src/graph/importers/ApacheOssieCanonImporter.ts))**: Format `'Apache-Ossie'`, pinned strictly to spec version `'0.1.1'`. Import-only; validates with strict Zod schemas and maps datasets, fields, relationships, and metrics into proposed Canon concepts and edges.
- **Actions**: **`Import Canon Taxonomy`** (`ImportCanonTaxonomyAction`, `DryRun = true` default) and **`Export Canon Bundle`** (`ExportCanonBundleAction`, `IncludeProvisional = false` default).

### Metric Threshold Triggers

- **Entities & Integrity Constraints**:
  - `MJ: Graph Metric Triggers` (`MJGraphMetricTriggerEntity`, `UQ_GraphMetricTrigger_Concept_Name`, `IX_GraphMetricTrigger_Graph_Active`) defines `GraphConceptID`, optional `QueryID`, required `RunAsUserID`, `ValueFieldName`, `ComparisonOperator` (`Greater Than`, `Greater Than Or Equal`, `Less Than`, `Less Than Or Equal`, `Equal`, `Not Equal`, `Outside Range`, `Inside Range`), `ThresholdValue`, optional `UpperThresholdValue`, `Severity` (`Info`, `Warning`, `Critical`), `CooldownMinutes` (default `60`), `IsActive`, and optional `ActionID` / `NotifyUserID` / `NotifyRoleID` / `QueryParameters`.
  - `MJ: Graph Metric Trigger Events` (`MJGraphMetricTriggerEventEntity`, `IX_GraphMetricTrigEvt_Trigger_Time`, `IX_GraphMetricTrigEvt_Graph_Status`) stores the transition log (`EventType`: `'Breached' | 'Recovered' | 'Error'`; `Status`: `'Open' | 'Acknowledged' | 'Resolved'`). `CK_GraphMetricTrigEvt_EventStatus` enforces that `Recovered` and `Error` events always have `Status = 'Resolved'`, and filtered unique index `UX_GraphMetricTrigEvt_OpenBreach` guarantees at most one unresolved breach per trigger.
- **Server Guards & Remote Operation ([`GraphMetricTriggerGuards.server.ts`](../packages/MJCoreEntitiesServer/src/custom/GraphMetricTriggerGuards.server.ts), [`GraphMetricTriggerOperations.ts`](../packages/MJCoreEntities/src/graph/GraphMetricTriggerOperations.ts))**:
  - `MJGraphMetricTriggerEntityServer` derives `GraphID` server-side from `GraphConceptID`, forbids moving `GraphID` or `GraphConceptID` after creation (`GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR`), requires graph `Approve` (or Owner), enforces case-insensitive `(GraphConceptID, LOWER(Name))` uniqueness on PostgreSQL, and prevents non-Owner `RunAsUserID` privilege escalation.
  - `MJGraphMetricTriggerEventEntityServer` is system-written only (`AllowCreateAPI = false`, `AllowUpdateAPI = false`, `AllowDeleteAPI = false`, `GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION`).
  - Human acknowledgement and resolution go exclusively through Remote Operation **`Graph.AcknowledgeMetricTriggerEvent`** (`GraphAcknowledgeMetricTriggerEventOperation` / `GraphAcknowledgeMetricTriggerEventServerOperation`), verifying graph `Approve` (or Owner) and stamping `AcknowledgedByUserID` and `AcknowledgedAt` server-side.
- **Sweep Service & Action**: [`canon-metric-trigger.service.ts`](../packages/Actions/CoreActions/src/custom/data/canon-metric-trigger.service.ts) resolves explicit `QueryID` or the concept's approved `Measures` query, executes the query strictly as `RunAsUserID` (never escalating to system user), enforces `CooldownMinutes`, resolves open breaches on `Recovered`, and isolates per-graph and per-trigger failures. Exposed via **`Evaluate Canon Metric Triggers`** (`EvaluateCanonMetricTriggersAction`).

### Skip Client & Skip-Brain Context Bridge

- Implemented in [the Skip Context Bridge](../packages/AI/Agents/src/canon/CanonSkipBridge.ts) (`@memberjunction/ai-agents`), routing Skip strictly through [the Unified Context Resolver](../packages/AI/Agents/src/canon/CanonContextResolver.ts) so Skip inherits per-graph `Use` enforcement, visibility and shared-room audience filtering, run-level budget caps, and `MJ: AI Agent Context Items` telemetry.
- Returns explicit resolution status values (`Matched`, `NO_MATCH`, `AMBIGUOUS_CONCEPT` with disambiguation candidates, and `ACCESS_DENIED` when the caller lacks `Use` on the requested graph).
- Labels every returned concept explicitly with its canonical status tag — `[Approved Canon]`, `[Provisional Canon — Unratified]`, or `[Proposed — Not Canon]` — so Skip-Brain never presents an unapproved concept as Approved Canon.

---

## 11. Dual-Database Parity, Optional Demo Dataset & Safe-by-Default Configuration

### Dual-Database Parity (SQL Server & PostgreSQL 16+)

All Semantic Graph and Canon tables, views, stored procedures, indexes, constraints, and Field-Level Security metadata (`vwEntities` `EnableFieldLevelSecurity` and `vwEntityFields` `RelatedEntityFilter` / `RelatedEntityOrderBy`) maintain full behavioral parity across SQL Server and PostgreSQL 16+. Canon requires PostgreSQL 16 or later (for native `pg_input_is_valid`); older PostgreSQL versions fail explicitly rather than silently falling back.

### Optional Demonstration Dataset

An opt-in demonstration dataset lives outside core `metadata/` under [`metadata-optional/canon-eval-demo/`](../metadata-optional/canon-eval-demo/README.md) so standard installs and release migrations ship clean:

- Push command: `mj sync push --dir metadata-optional/canon-eval-demo`
- Seeds the `CWRS Wildlife Rescue Canon` graph, four `MJ: Content Sources` covering all four source kinds (`'OrganizingPolicy'`, `'ProcessDocumentation'`, `'EmployeeStatement'`, `'ReferenceDocumentation'`), sample documents, and a 60-question answer-evaluation corpus (`documents/drafted-questions-v1.json`: 30 questions for `MJ Canon` and 30 for `CWRS Wildlife Rescue Canon`), with CC BY-SA 4.0 provenance verified by [`canon-demo-provenance.validator.ts`](../packages/TestingFramework/integration-test-suite/src/checks/canon-demo-provenance.validator.ts).

### Safe-by-Default Configuration Reference

Except for the smart-ON unified **Agent Learning Cycle Workflow** (`Agent Learning: Canon Cycle Workflow` scheduled job at `04:07` UTC with `MaxRuntimeMinutes: 60` + `canon.learning.dreamingEnabled = true`, where each paid stage carries its own `$0` no-op guards and shares the pre-call `$1.00` host USD cap across Dreaming, Counterfactual Replay, and AI Proposal Review with a 75%/25% soft pre-call target — an already-started Dreaming call may consume the remaining reserve, while Step 0 Memory Manager uses its own batch/cooldown limits and Steps 3–5 + Flow routing are `$0` deterministic), every autonomous, background, or prompt-modifying Canon capability ships **switched OFF** so administrators enable each feature intentionally. Knowledge Hub `MJ: Application Settings` rows apply host-wide (no per-user override exists); create, update, and delete on `canon.*`, `agentlearning.*`, and `inbox.*` rows are restricted to Administrators at the application layer (`User.Type = 'Owner'` or an Administrator/`System` role) via MJ Row-Level Security (`databaseProviderBase.ts`) on the `Developer` and `Integration` entity permissions (including any Integration API key), while `Developer`, `Integration`, and `UI` roles retain read access (`Developer` may still create and update unrelated settings with baseline `CanDelete = false` preserved; `Integration` may still create, update, and delete unrelated settings). Two boundaries sit outside this application-layer RLS slice: (1) preventing `Developer`/`Integration` from altering `MJ: Row Level Security Filters` or `MJ: Entity Permissions` rows themselves depends on Owner-only write gating of permission-defining metadata (tracked separately in `#7331`), and (2) `MJ: Application Settings` is not yet in `SENSITIVE_RLS_ENTITY_NAMES`, so direct `cdp_Developer`/`cdp_Integration` database calls to `spCreateApplicationSetting`/`spUpdateApplicationSetting`/`spDeleteApplicationSetting` bypass application-layer RLS:

| Capability | Setting / Column / Job | Shipped Default | How to Enable Safely |
|---|---|---|---|
| **Per-Graph Decision Class Autonomy** | `MJ: Graph Decision Classes` (`Mode`) | Absent → `'Review'` (human required) | After reviewing blind-sample human-AI agreement (`> 95%` over `>= 50` decisions), a person with graph `Approve` (or Owner) updates a non-hard-floored class to `'Auto With Audit'` or `'Auto'`. |
| **Publish Non-Human Approvals** | `MJ: Graphs` (`PublishNonHumanApprovals`) | `false` | Direct human CRUD only (`Approve` or Owner) on graphs where policy/AI approvals should publish beyond source-document ACLs. |
| **Stale Approved Members** | `MJ: Graphs` (`StaleMemberPolicy`) | `'Hide'` | Optionally set `'Show With Warning'` per graph as a ceiling (callers may only be stricter). |
| **Unified Context Resolver Routing** | Knowledge Hub `canon.contextResolver.enabled` (env `process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED`) | `false` | Set `true` after configuring Canon embeddings and tuning prompt budgets (`canon.contextResolver.maxDepth`, `canon.contextResolver.maxNodes`, `canon.contextResolver.maxNotes`, `canon.contextResolver.maxExamples`, `canon.contextResolver.maxConversationMessages`, `canon.contextResolver.maxTerms`, `canon.contextResolver.pipelineDefaultMaxNodes`, `canon.contextResolver.maxTotalItems`, `canon.contextResolver.maxTotalChars`, `canon.contextResolver.maxEntityMatchQuestionLength`, `canon.contextResolver.includeSynonymsInPrompt`). |
| **Random Context Holdout** | Knowledge Hub `canon.randomHoldout.enabled` / `canon.randomHoldout.rate` | `false` / `0.0` | Set `enabled = true` and a fractional rate in `(0, 1)` to measure class-level lift (human-approved `Policy` concepts are never withheld). |
| **Pre-Action Governing Policies** | Knowledge Hub `canon.action.governingPoliciesEnabled` | `false` | Set `true` to inject visible approved `Policy` concepts linked by approved `Governs` edges before action execution (advisory only, never blocks). |
| **Offline Dreaming Cycles** | Knowledge Hub `canon.learning.dreamingEnabled` / `canon.learning.maxDreamCycleCostUSD` / `canon.learning.maxDreamSampleScanRows` | `true` / `1.0` / `40` | Smart ON by default with stage-level `$0` no-op guards (pre-synthesis `$0` D61 note-source screening, V4 watermark + active-window coverage with cross-page overlap anchors, `maxDreamCycleCostUSD = 0`, or fewer than 2 distinct credentialed models) and a pre-call `$1.00` USD budget cap (at most 1 already-started call may cross the remaining budget); malformed values (including malformed cost strings), missing settings metadata, or settings load failures fail safe to `false` / `$0`; set `canon.learning.dreamingEnabled = false` to disable. |
| **Harness Refiner Loop** | Knowledge Hub `canon.learning.harnessRefinerEnabled` / `canon.learning.maxHarnessRefinerCostUSD` | `false` / `1.0` | Set `canon.learning.harnessRefinerEnabled = true` with an explicit USD ceiling (`canon.learning.maxHarnessRefinerCostUSD`, checked before each call) to enable offline `Propose → Probe → Compose → Reflect` proposals (`'Awaiting Approval'`, or `'Draft'` when backing sources are missing — never auto-applied). |
| **In-Flight Agent Memory Search** | `MJ: AI Agents` (`AllowInFlightMemorySearch`) / Knowledge Hub `canon.memoryTools.maxCallsPerTurn` | `false` / `4` | Enable selectively per agent record; `canon.memoryTools.maxCallsPerTurn` caps tool calls executed per turn (code overrides may tighten but never raise it) and reports when stopped at the limit. |
| **Usage Retrospective Proposals** | Knowledge Hub `canon.retrospective.enabled` | `false` | Set `true` before running `Propose Canon Retrospectives`. |
| **Steward Review Queue & Near-Duplicate Clustering** | Knowledge Hub `canon.reviewQueue.clusterEpsilon` / `canon.reviewQueue.clusterMinPoints` / `canon.reviewQueue.maxBatchSettleSize` / `canon.nearDuplicate.maxDirectDbscanConcepts` / `canon.nearDuplicate.maxSharedTokenFrequencyRatio` | `0.16` / `2` / `50` / `1000` / `0.05` | Controls review-queue batching and scorecard near-duplicate pre-blocking ([`CanonNearDuplicateConceptFinder.ts`](../packages/AI/Clustering/src/canon/CanonNearDuplicateConceptFinder.ts) keeps a fixed `50`-concept minimum bucket floor `max(minPoints, 50, floor(concepts * ratio))`, clamps code overrides downward only, and reports cap hits when pre-blocking or ubiquitous-token skipping fires). |
| **Unified Agent Learning Cycle Workflow (1 active job)** | Global `'AgentLearning.CycleWorkflow'` setting / `Agent Learning: Canon Cycle Workflow` scheduled job (`Run Agent Learning Cycle`, `0 7 4 * * *` UTC, `MaxRuntimeMinutes = 60`) | `Status = 'Active'` (Smart ON) | Ships `Active` with deterministic `$0` Flow routing and stage-level `$0` no-op guards (0 eligible org-shared memory-enabled agents, 0 D61-eligible uncovered samples under V4 watermark/window checkpoints, `< 2` distinct credentialed LLM models, 0 active Canon graphs, or 0 credentialed independent reviewer models). Paid Canon stages (Dreaming, Counterfactual Replay, and AI Proposal Review) share the host `canon.learning.maxDreamCycleCostUSD` (`$1.00`) ceiling on every invocation (with a 75%/25% soft pre-call target between Dreaming and AI Review; an already-started Dreaming call may consume the remaining reserve), Step 0 Memory Manager uses its own batch/cooldown bounds (skipped when within 10-min cooldown of the `04:00` Memory Manager tick), and Steps 3–5 are `$0` deterministic. Set `AgentLearning.CycleWorkflow = 'disabled'` or pause the job to opt out of the entire workflow (or set `canon.learning.dreamingEnabled = 'false'` to disable Dreaming only). Do not enable the legacy individual `Canon Dreaming Cycle`, `Canon Proposal AI Review`, or `Canon Provisional Expiry Ratification` jobs concurrently unless partitioned by distinct `AgentName`/`GraphName`. |
| **Individual / Specialized Scheduled Jobs (10 jobs)** | `Canon Proposal AI Review`, `Canon Provisional Expiry Ratification`, `Canon Contradiction Sweep`, `Canon Scorecard`, `Canon Workflow Health`, `Canon Metric Triggers`, `Canon Concept Profile Builder`, `Canon Usage Measures Proposer`, `Canon Dreaming Cycle`, `Canon Harness Refiner` | All `Status = 'Disabled'` | Verify cost caps (`canon.contradictionSweep.maxCostUSD`, `canon.contradictionSweep.maxTotalCostUSD`, `canon.learning.maxDreamCycleCostUSD`, `canon.learning.maxHarnessRefinerCostUSD`), embedding config, and `RunAsUserID` triggers, then set `Status = 'Active'` per job. |
| **Taxonomy Importers & Domain Proposer** | `Import Canon Taxonomy` (`DryRun`), `Propose Canon Domains` (`DryRun`) | `DryRun = true` | Inspect dry-run report first, then run with `DryRun = false` to write `'Awaiting Approval'` ledger entries proposing `Proposed` concepts/edges. |
| **Content Pipeline Graph Overlay** | `MJ: Content Sources` (`Configuration.GraphOverlay.Enabled`) | `false` (off) | Configure `canon.embedding.vectorIndexId` and an extraction `AIConfigurationID`, then enable per source (`"Enabled": true`) with `ConceptTaxonomyMode = 'propose-only'` and a `MaxCostPerRunUSD` ceiling. |

### Retired `canon.autonomy.*` Key Migration

The seven unused `canon.autonomy.*` keys in [`metadata/application-settings/.canon-autonomy-settings.json`](../metadata/application-settings/.canon-autonomy-settings.json) are marked with `deleteRecord` tombstones. Any administrator migrating overrides from those keys should move them to the live runtime successor below:

- `canon.autonomy.policyApprovalEnabled` → configure per-graph `MJ: Graph Decision Classes` (`Mode`, subject to D32 hard floors; there is no host-wide auto-approval setting).
- `canon.autonomy.aiReviewerApprovalEnabled` → configure per-graph `MJ: Graph Decision Classes` (`Mode`) with AI reviewer calibration (`canon.autonomySuggestion.minDecisionCount`, `canon.autonomySuggestion.minAgreementRate`).
- `canon.autonomy.randomHoldoutEnabled` → `canon.randomHoldout.enabled` (with `canon.randomHoldout.rate`).
- `canon.autonomy.dreamingEnabled` → `canon.learning.dreamingEnabled` (with `canon.learning.maxDreamCycleCostUSD`, `canon.learning.maxDreamSampleScanRows`).
- `canon.autonomy.harnessRefinerEnabled` → `canon.learning.harnessRefinerEnabled`.
- `canon.autonomy.contextResolverEnabled` → `canon.contextResolver.enabled` (overridden only by `process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED`).
- `canon.autonomy.retrospectiveProposalsEnabled` → `canon.retrospective.enabled`.

### Recommended Host Rollout Sequence

1. **Configure Canon's embedding space**: Point Knowledge Hub `canon.embedding.vectorIndexId` to a writable `MJ: Vector Indexes` row backed by `canon.embedding.promptName` (`'Canon Embedding'`).
2. **Start with one source in `propose-only` mode**: Enable `GraphOverlay` on one `MJ: Content Sources` row targeting a Canon graph with a conservative `MaxCostPerRunUSD`, and settle resulting proposals in the Steward Review Queue.
3. **Run manual verification before scheduling**: Execute `Run Canon Scorecard`, `Run Canon Workflow Health`, `Review Canon Proposals`, and `Evaluate Canon Metric Triggers` on demand to confirm permissions, cost telemetry, and visibility boundaries.
4. **Enable specialized scheduled jobs and autonomy incrementally**: The unified `Agent Learning: Canon Cycle Workflow` job ships `Active` with `$0` no-op guards (handling Memory Manager sync, Dreaming, AI Review, and Provisional Expiry cleanly once agents and graphs are configured); activate specialized jobs (`Canon Contradiction Sweep`, `Canon Scorecard`, `Canon Workflow Health`, `Canon Metric Triggers`, `Canon Concept Profile Builder`, `Canon Usage Measures Proposer`, `Canon Harness Refiner`) one by one, and only graduate low-impact, non-hard-floored decision classes from `'Review'` to `'Auto With Audit'` after reviewing blind-sample agreement metrics.

### Known Limits As Shipped

Read these before turning anything on. Each is recorded as an open item in the Canon punch list.

- **Contradiction sweep.** `MJ: Graph Contradiction Sweep Verdicts` now stores pair verdicts keyed by graph, pair, both concepts' judge-visible fingerprints, and `AIConfigurationID` so a repeat sweep over an unchanged graph makes zero judge calls once the graph is fully covered. The default strong-tier spend ceiling remains `$2.00` (`canon.contradictionSweep.maxCostUSD`, checked before each judge call), so large graphs advance monotonically in partial-coverage passes until an operator chooses to raise the ceiling and activates the `Canon Contradiction Sweep` job (still shipped `Status = 'Disabled'`).
- **Usage-driven `Measures` proposals** count a query run only when that run was audited in `MJ: Audit Logs` (`AuditLogType = 'Run Query'`), which happens only for queries with `AuditQueryRuns` set (or run with `ForceAuditLog = true`); `MJ: Query Execution Logs` does not exist in MJ's schema.
- **Scorecards.** Answer accuracy, win and loss rate, visibility leaks and the load-time measures are filled only from measurements passed in by the caller. A scheduled or on-demand run supplies none, reports those measures as not measured, and is never Green while a merge-holding measure is unmeasured.
- **Extraction evaluation runs** are saved only by the integration suite today. No production path writes one.
- **Evidence grounding, extra passes and prompt examples are not yet measured on the gold set.** Before turning on `GraphExtractionPasses` or `GraphRejectUngroundedEvidence` for a source, re-run the Wave 1b strong-tier baseline and record the effect on concept and edge recall and on judged precision.
  - The evidence grounding (including the Review Queue highlight) applies only to concepts and edges extracted after this change. Existing edges carry no `Evidence` attribute until their sections are re-extracted.
  - Changing the prompt template changes the prompt fingerprint, so the next run re-extracts every section.
- **Metric triggers.** A breach writes an event row and nothing else. `NotifyUserID`, `NotifyRoleID` and `ActionID` on a trigger are stored and not yet acted on. A trigger is not yet required to sit on a `Metric` concept.
- **Skip.** The core side of the Skip context bridge is in place. Nothing calls it until the Skip client and Skip-Brain changes merge.
- **Scale.** Measured against live databases at 250,000 concepts and 2,000,000 edges (Slice 7, `canon-punch-list.md` B11; reproducible benchmark in `plans/complete/canon/benchmarks/d38-real-db-scale-benchmark.mjs` & `d38-real-db-scale-results.json`, re-measured at `a3c5d511bf`) using `AfterKey` keyset paging, joinless preload edge reads, ranked hop-visibility batching, and live per-provider human-approved Canon visibility resolution: PostgreSQL 16 first load `18.98 s` (`102.65 ms` 2-hop expand p95, `52.33 ms` path p95); SQL Server 2022 first load `16.09 s` (`118.74 ms` 2-hop expand p95, `123.86 ms` path p95), with unrequested graphs remaining unloaded (`false`). Hosts preloading a 2M-edge graph should budget ~2–5 GB of Node.js heap for the process holding that graph. Note that `FindPath` adaptive hop-visibility batching stops resolving trailing candidate batches once `StopAtKey` is admitted, emitting fewer visibility-audit decisions than resolving every unreachable candidate in that hop.
- **`canon.*` Application Settings write boundary.** Slice 10 enforces `canon.*` write restrictions at the application layer (`databaseProviderBase.ts` RLS) on `MJ: Application Settings` and strips wire `ReplayOnly` in `DeleteOptionsInput.SanitizeFromWire`; closing `Developer`/`Integration` writes to `MJ: Row Level Security Filters` and `MJ: Entity Permissions` depends on `#7331`, and direct database calls to `spCreate/spUpdate/spDeleteApplicationSetting` remain outside application-layer RLS until `MJ: Application Settings` joins `SENSITIVE_RLS_ENTITY_NAMES`.

---

## 12. Automated Test Coverage

- **Guide Drift & Symbol Guard**:
  - [`packages/MJCoreEntities/src/__tests__/graph/canon-guide-symbols.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/canon-guide-symbols.test.ts) — Verifies that every class, method, operation, constant, ambiguity code, Record Process, and relative link referenced in this guide exists in the shipped codebase.
- **Unit Test Suites**:
  - **Core Entities (`packages/MJCoreEntities/src/__tests__/`)**: [`CanonGraphEngine.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/CanonGraphEngine.test.ts), [`CanonDocumentRenderer.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/CanonDocumentRenderer.test.ts), [`GraphAccessPolicy.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/GraphAccessPolicy.test.ts), [`GraphEdgeTypeRegistry.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/GraphEdgeTypeRegistry.test.ts), [`SharedConceptEdgeProvider.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/providers/SharedConceptEdgeProvider.test.ts), [`RecordRelations.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/RecordRelations.test.ts), [`GraphPermissionProvider.test.ts`](../packages/MJCoreEntities/src/__tests__/PermissionProviders/GraphPermissionProvider.test.ts), [lazy per-graph loading tests](../packages/MJCoreEntities/src/__tests__/graph/GraphEngine.d38-load.test.ts), and [taxonomy importer tests](../packages/MJCoreEntities/src/__tests__/graph/CanonWave8Importers.test.ts).
  - **Server Governance (`packages/MJCoreEntitiesServer/src/__tests__/`)**: [evidence guard tests](../packages/MJCoreEntitiesServer/src/__tests__/GraphWave7EvidenceGuards.test.ts) and [metric trigger guard tests](../packages/MJCoreEntitiesServer/src/__tests__/GraphWave8MetricTriggerGuards.test.ts).
  - **Content Pipeline (`packages/ContentPipeline/`)**: [`GraphOverlay.types.test.ts`](../packages/ContentPipeline/base/src/__tests__/graph/GraphOverlay.types.test.ts), [`GraphStage.test.ts`](../packages/ContentPipeline/engine/src/__tests__/GraphStage.test.ts), [`ExtractionEvaluationPersistence.test.ts`](../packages/ContentPipeline/engine/src/__tests__/ExtractionEvaluationPersistence.test.ts), [`ArtifactGraphIndexer.test.ts`](../packages/ContentPipeline/engine/src/__tests__/ArtifactGraphIndexer.test.ts), [`GraphEvidenceRetractor.test.ts`](../packages/ContentPipeline/engine/src/__tests__/GraphEvidenceRetractor.test.ts), and [`ContentUploadIngestor.test.ts`](../packages/ContentPipeline/engine/src/__tests__/ContentUploadIngestor.test.ts).
  - **AI Agents, Clustering & Actions**: [`CanonProposalAIReviewer.test.ts`](../packages/AI/Agents/src/__tests__/CanonProposalAIReviewer.test.ts), [`CanonReplayVerifier.test.ts`](../packages/AI/Agents/src/__tests__/CanonReplayVerifier.test.ts), [synonym and retrospective tests](../packages/AI/Agents/src/__tests__/CanonWave7SynonymsAndRetrospective.test.ts), [Skip bridge tests](../packages/AI/Agents/src/__tests__/CanonWave8SkipBridge.test.ts), [`CanonReviewRequestClusterer.test.ts`](../packages/AI/Clustering/src/__tests__/CanonReviewRequestClusterer.test.ts), [`CanonNearDuplicateConceptFinder.test.ts`](../packages/AI/Clustering/src/__tests__/CanonNearDuplicateConceptFinder.test.ts), [`canon-scorecard.service.test.ts`](../packages/Actions/CoreActions/src/__tests__/canon-scorecard.service.test.ts), and [`evaluate-canon-metric-triggers.action.test.ts`](../packages/Actions/CoreActions/src/__tests__/evaluate-canon-metric-triggers.action.test.ts).
  - **Executable Canon (`packages/AI/CorePlus/src/__tests__/`)**: [`dag-similarity.test.ts`](../packages/AI/CorePlus/src/__tests__/dag-similarity.test.ts) and [`workflow-telemetry.test.ts`](../packages/AI/CorePlus/src/__tests__/workflow-telemetry.test.ts).
- **Dual-Database Integration Suites (`@memberjunction/integration-test-suite`)**:
  - Deterministic integration checks run against both SQL Server and PostgreSQL 16+ covering Semantic Graph metadata, constraints, and `GraphStage` execution ([`semantic-graph.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/semantic-graph.checks.ts)), MJ Docs indexing and ACL parity ([`docs-semantic-graph.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/docs-semantic-graph.checks.ts)), cross-database Field-Level Security enforcement ([`fls-cross-db-enforcement.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/fls-cross-db-enforcement.checks.ts)), scorecards, retrospectives, lazy per-graph loading, and demo provenance ([health and scale checks](../packages/TestingFramework/integration-test-suite/src/checks/canon-wave7-health-and-scale.checks.ts)), and taxonomy importers, metric triggers, and the Skip bridge ([importers, triggers, and Skip checks](../packages/TestingFramework/integration-test-suite/src/checks/canon-wave8-importers-triggers-skip.checks.ts)), plus live-model evaluation suites for answer quality, extraction, and replay verification.

---

## Related Guides & Package References

- [Search Scopes & RAG+ Guide](SEARCH_SCOPES_AND_RAG_GUIDE.md) — How semantic graphs feed RAG+ retrieval
- [Duplicate Management Guide](DUPLICATE_MANAGEMENT_GUIDE.md) — Resolving duplicates into canonical records
- [Taxonomy & Tagging Guide](TAXONOMY_TAGGING_GUIDE.md) — Structured taxonomies alongside semantic graphs
- [`packages/RecordGraph/README.md`](../packages/RecordGraph/README.md) — Record graph traversal and representation
- [`packages/AI/Vectors/Core/README.md`](../packages/AI/Vectors/Core/README.md) — Embedding foundations for semantic links
