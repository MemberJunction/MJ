# Canon-First Methodology & Semantic Graphs Guide

**Read this before building or customizing Semantic Graphs (`MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edges`), configuring Content Pipeline Graph Overlays (`GraphStage`), operating Canon Promotion & Governance (Waves 0–8), or working with Executable Canon workflow promotion and health telemetry.**

- **Packages**:
  - [`@memberjunction/core-entities`](../packages/MJCoreEntities/package.json) — Generated entity classes for the 9 base Semantic Graph tables and the 17 Wave 0–8 Canon governance, ledger, evaluation, scorecard, and metric-trigger tables (including `MJ: Graph Permissions`, `MJ: Search Scope Graphs`, `MJ: AI Agent Note Sources`, `MJ: Graph Decision Classes`, `MJ: Entity Indices`, `MJ: Entity Index Fields`, `MJ: Graph Links`, `MJ: AI Agent Learning Cycle Proposals` / `Sources`, `MJ: AI Agent Proposal Blind Reviews`, `MJ: AI Agent Context Items`, `MJ: Graph Extraction Evaluation Runs` / `Items`, `MJ: Graph Scorecard Runs` / `Measures`, and `MJ: Graph Metric Triggers` / `Events`, alongside `MJ: Content Sources` `GraphID` / `Configuration.GraphOverlay`), plus `GraphEngine` (including D38 lazy per-graph loading via `GraphEngine.EnsureGraphConceptsLoaded`), `CanonGraphEngine`, `RenderCanonDocumentMarkdown`, `GraphAccessPolicyRegistry`, `ContentItemProvenancePolicy`, `ContentChunkProvenancePolicy`, `GraphConceptProvenancePolicy`, `LoadProvenanceAccessPolicies`, `GraphFindPathOperation`, `GraphAcknowledgeMetricTriggerEventOperation`, the Canon Proposal Ledger (`RecordCanonProposal`, `ApplyAutomaticProposalPromotion`, `ProcessExpiredProvisionalProposals`), and the Wave 8 taxonomy importers (`ICanonTaxonomyImporter`, `RunCanonTaxonomyImport`, `SkosCanonImporter`, `ExportCanonGraphBundle`, `CanonBundleImporter`, `ApacheOssieCanonImporter`)
  - [`@memberjunction/core-entities-server`](../packages/MJCoreEntitiesServer/package.json) — Server entity gates (`MJGraphConceptEntityServer`, `MJGraphEdgeEntityServer`, `MJGraphEntityServer`, `MJGraphLinkEntityServer`, `MJAIAgentLearningCycleProposalEntityServer`, `MJGraphScorecardRunEntityServer`, `MJGraphMetricTriggerEntityServer`, `MJGraphMetricTriggerEventEntityServer`), A50 blind-review store isolation ([`CanonProposalBlindSampleRedactor.ts`](../packages/MJCoreEntitiesServer/src/custom/CanonProposalBlindSampleRedactor.ts)), Wave 7/8 evidence read-security hooks, `GraphFindPathServerOperation`, and `GraphAcknowledgeMetricTriggerEventServerOperation`
  - [`@memberjunction/core-actions`](../packages/Actions/CoreActions/package.json) — `GetGraphContextAction` (`Get Graph Context`), `FindGraphPathAction` (`Find Graph Path`), `ProposeCanonDomainsAction` (`Propose Canon Domains`), `ReviewCanonProposalsAction` (`Review Canon Proposals`), `RunCanonScorecardAction` (`Run Canon Scorecard`), `RunCanonWorkflowHealthAction` (`Run Canon Workflow Health`), `ProposeCanonRetrospectivesAction` (`Propose Canon Retrospectives`), `ImportCanonTaxonomyAction` (`Import Canon Taxonomy`), `ExportCanonBundleAction` (`Export Canon Bundle`), `EvaluateCanonMetricTriggersAction` (`Evaluate Canon Metric Triggers`), and `RunRecordProcessAction` (`Run Record Process`)
  - [`@memberjunction/content-pipeline-base`](../packages/ContentPipeline/base/README.md) — `ContentSourceGraphOverlayConfig`, `ResolveGraphOverlayConfig`, `GraphTypeDescriptor`, `GraphConceptTypeDescriptor`, `GraphAuthorityTierDescriptor`, `BaseConceptSynthesizer`, `IGraphModelExtractor`, `GetAuthorityTierRank`, `DEFAULT_GRAPH_OVERLAY_MAX_COST_USD`
  - [`@memberjunction/content-pipeline`](../packages/ContentPipeline/engine/README.md) — `GraphStage` (`@RegisterClass(BasePipelineStage, 'Graph')`), `EntityGraphOverlayStore`, `GraphEvidenceRetractor`, `ArtifactGraphIndexer`, `ManagedPromptConceptSynthesizer`, `ValidateModelExtractionOutput`, `CanonConceptProfileBuilder`, `CanonUsageMeasuresProposer`, post-approval contradiction sweep ([`CanonContradictionSweep.ts`](../packages/ContentPipeline/engine/src/graph/CanonContradictionSweep.ts)), and extraction evaluation persistence (`ComputeExtractionEvalTotalsFromPromptRuns`)
  - [`@memberjunction/ai-agents`](../packages/AI/Agents/package.json) — Unified context resolver ([`CanonContextResolver.ts`](../packages/AI/Agents/src/canon/CanonContextResolver.ts), [`CanonContextConfig.ts`](../packages/AI/Agents/src/canon/CanonContextConfig.ts)), independent AI proposal reviewer ([`CanonProposalAIReviewer.ts`](../packages/AI/Agents/src/canon/CanonProposalAIReviewer.ts)), counterfactual replay verifier ([`CanonReplayVerifier.ts`](../packages/AI/Agents/src/canon/CanonReplayVerifier.ts)), offline learning services ([`CanonDreamingCycleService.ts`](../packages/AI/Agents/src/learning/CanonDreamingCycleService.ts), [`CanonHarnessRefinerService.ts`](../packages/AI/Agents/src/learning/CanonHarnessRefinerService.ts), [`CanonVerificationRouter.ts`](../packages/AI/Agents/src/learning/CanonVerificationRouter.ts)), D46 pre-action governing policy hook ([`CanonD46GoverningPolicyHook.ts`](../packages/AI/Agents/src/hooks/CanonD46GoverningPolicyHook.ts)), D36 retrospective proposer ([`CanonRetrospectiveProposer.ts`](../packages/AI/Agents/src/canon/CanonRetrospectiveProposer.ts)), and the D40 Skip bridge ([`CanonSkipBridge.ts`](../packages/AI/Agents/src/canon/CanonSkipBridge.ts))
  - [`@memberjunction/clustering-engine`](../packages/AI/Clustering/package.json) — Steward review-request grouping ([`CanonReviewRequestClusterer.ts`](../packages/AI/Clustering/src/canon/CanonReviewRequestClusterer.ts)) and read-only D67 near-duplicate concept clustering ([`CanonNearDuplicateConceptFinder.ts`](../packages/AI/Clustering/src/canon/CanonNearDuplicateConceptFinder.ts))
  - [`@memberjunction/content-autotagging`](../packages/Actions/ContentAutotag/package.json) — `Sweep Canon Contradictions` action ([`sweep-canon-contradictions.action.ts`](../packages/Actions/ContentAutotag/src/generic/sweep-canon-contradictions.action.ts))
  - [`@memberjunction/ai-core-plus`](../packages/AI/CorePlus/README.md) — Deterministic `TaskGraph` DAG fingerprinting, Weisfeiler-Lehman similarity, clustering, promotion discovery (`dag-similarity.ts`), and saved-workflow health telemetry (`workflow-telemetry.ts`)
- **Companion Guides & Architecture Records**:
  - **[Canon Factory Run Schema Summary Report (Waves 0–8)](../plans/canon-schema-summary-report.md)** — Complete ledger of all 5 dual-DB migrations, 1 PG FLS companion migration, 17 new tables, 7 additively altered tables, 16 indexes, and D50 gate status
  - **[Canon Factory Run Decision Sheet (D1–D75)](../plans/canon-factory-run.md)** — Design rulings and Waves 0–8 closeout record
  - **[Alternate Base Views Guide](ALTERNATE_BASE_VIEWS_GUIDE.md)** — **Canon Layer 1**: Governed SQL cohort views (`MJ: Entity Alternate Base Views`) that define canonical entity slices (e.g., *Active Subscribers*)
  - **[Content Pipeline, Training, and Retrieval Guide](CONTENT_PIPELINE_GUIDE.md)** — How documents in `MJ: Content Sources` flow through `Discover` → `Extract` → `Tag` → `Segment` → `Embed` → `Graph`
  - **[Workflows and Task Graphs Guide](WORKFLOW_AND_TASK_GRAPH_GUIDE.md)** — How one-off Loop `TaskGraphSpec` runs graduate into durable, deterministic Flow Agents
  - **[Optional D75 Golden Demonstration Metadata](../metadata-optional/canon-eval-demo/README.md)** — Opt-in `CWRS Wildlife Rescue Canon` demo graph, content sources, and D51 60-question answer-evaluation corpus

---

## 1. What Is MJ Canon (and How Does It Generalize to Semantic Graphs)?

In MemberJunction, **Canon** is the governed, machine-readable representation of how an organization defines its concepts, computes its metrics, enforces its policies, and executes its recurring processes.

Rather than building a separate, siloed schema just for Canon, MemberJunction provides a **general-purpose Semantic Graph substrate** (`MJ:Graph Types` + `MJ: Graphs` + `MJ: Graph Concept Types` + `MJ: Graph Concepts` + `MJ: Graph Edges`) where **Canon graph types are marked by `MJ: Graph Types` (`IsCanon = 1`)**. `GraphStage` reads the target graph's type, so that flag and the type's default columns decide how a source's concepts are treated (see the note below the table):

### Seeded `MJ: Graph Types` (`/metadata/graph-types/.graph-types.json`)

Organizations can add custom graph types via metadata or UI and toggle `IsCanon = 1` on any graph type that should feed organizational Canon:

| `GraphType.Name` | `IsCanon` | `Rank` | Primary Purpose | Default `ConceptTaxonomyMode` | Default `GroundingMode` | Default `AuthorityTier` |
|---|---|---|---|---|---|---|
| `'Canon'` | `true` | `10` | Governed organizational definitions, bylaws, policies, metrics, and processes anchored to live MJ schema, queries, actions, and workflows | `'propose-only'` (creates `Status = 'Proposed'` for human/steward approval) | `'full-canon'` (grounds concepts to `Entities`, `Alternate Base Views`, `Queries`, `Actions`, and `AI Skills`) | `'ExecutiveSOP'` |
| `'Knowledge'` | `false` | `20` | Document / RAG topic & concept overlay across one or more `MJ: Content Sources` (GraphRAG) | `'auto-grow'` (creates `Status = 'Approved'` automatically) | `'none'` (or `'schema-and-queries'` when opted in) | `'Reference'` |
| `'Network'` | `false` | `30` | Entity-to-entity relationship networks (e.g., people, organizations, chapters, committees) | `'constrained'` | `'none'` | `'Reference'` |
| `'Custom'` | `false` | `100` | Application-specific semantic graphs (or custom canonical graphs when `IsCanon = true`) | `'auto-grow'` unless overridden per source | `'none'` unless overridden | `'Reference'` unless overridden |

> [!NOTE]
> `GraphStage` reads the target graph's `MJ: Graph Types` row through the graph's `GraphTypeID`. The type's `IsCanon` decides whether the graph is Canon, and its `DefaultConceptTaxonomyMode`, `DefaultGroundingMode` and `DefaultAuthorityTierID` columns supply the defaults in the table. A source's `GraphOverlay` (the Content Source's `Configuration`, overridden by the run's) can still set `ConceptTaxonomyMode`, `GroundingMode` and `AuthorityTier` / `AuthorityTierID`. Its `IsCanon` and `TargetGraphType` are used only when the graph has no type row, and then `IsCanon` defaults to `false`; it is never inferred from a type name.

### Seeded `MJ: Graph Concept Types` (`/metadata/graph-concept-types/.graph-concept-types.json`)

Concept types are also configurable and ranked via `MJ: Graph Concept Types` (`Rank` controls UI sorting and tie-breaking during `GraphStage` synthesis, with lower numbers taking higher priority):

| `GraphConceptType.Name` | `Rank` | `IconClass` | Purpose |
|---|---|---|---|
| `'Policy'` | `10` | `fa-solid fa-gavel` | Governing rule, bylaw provision, compliance mandate, threshold, or eligibility requirement |
| `'Metric'` | `20` | `fa-solid fa-chart-line` | Quantifiable KPI, financial calculation, retention formula, or operational benchmark |
| `'Process'` | `30` | `fa-solid fa-diagram-project` | Repeatable business procedure, multi-step operational SOP, or lifecycle workflow |
| `'Role'` | `40` | `fa-solid fa-user-shield` | Organizational role, committee, steward, or decision-making authority |
| `'Domain'` | `50` | `fa-solid fa-layer-group` | High-level functional area or subject-matter umbrella that groups child concepts |
| `'Term'` | `60` | `fa-solid fa-book-bookmark` | Canonical glossary term, entity cohort definition, or domain vocabulary item |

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
        GCT["MJ: Graph Concept Types<br/>(Policy [10], Metric [20], Process [30],<br/>Role [40], Domain [50], Term [60])"]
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

---

## 2. The Semantic Graph Schema (`__mj.Graph*`)

All nine base Semantic Graph tables live in `__mj` and are created in [`V202611022300__v6.2.x__Semantic_Graph_And_Graph_Concepts.sql`](../migrations/v6/V202611022300__v6.2.x__Semantic_Graph_And_Graph_Concepts.sql). Waves 0–8 extend these tables additively and add 17 companion Canon governance, ledger, evaluation, scorecard, and metric-trigger tables across 5 dual-database migrations (SQL Server + PostgreSQL 16+); see [`plans/canon-schema-summary-report.md`](../plans/canon-schema-summary-report.md) and Sections 16–22 for the complete Waves 0–8 schema.

| Entity Name | Table / Base View | Role |
|---|---|---|
| `MJ: Graph Types` | `GraphType` / `vwGraphTypes` | Configurable lookup table of semantic graph types (`Name`, `Description`, `IsCanon` bit flag indicating whether graphs of this type contribute to organizational Canon, `Rank` sort order, `IconClass`, `Status` = `'Active' \| 'Inactive'`). Seeded via [`metadata/graph-types/.graph-types.json`](../metadata/graph-types/.graph-types.json). |
| `MJ: Graph Concept Types` | `GraphConceptType` / `vwGraphConceptTypes` | Configurable lookup table of concept classifications (`Name`, `Description`, `Rank` priority order, `IconClass`, `Status` = `'Active' \| 'Inactive'`). Seeded via [`metadata/graph-concept-types/.graph-concept-types.json`](../metadata/graph-concept-types/.graph-concept-types.json). |
| `MJ: Graph Authority Tiers` | `GraphAuthorityTier` / `vwGraphAuthorityTiers` | Configurable lookup table of authority tiers (`Name`, `Description`, `Rank` precedence order, `Status` = `'Active' \| 'Inactive'`). Seeded via [`metadata/graph-authority-tiers/.graph-authority-tiers.json`](../metadata/graph-authority-tiers/.graph-authority-tiers.json). |
| `MJ: Graphs` | `Graph` / `vwGraphs` | Named graph partition (`Name`, `Description`, `GraphTypeID` FK to `MJ: Graph Types`, `LoadMode` = `'Preload' \| 'OnDemand'`, `Status` = `'Active' \| 'Disabled'`, `StaleMemberPolicy` = `'Hide' \| 'Show With Warning'` defaulting to `'Hide'`, and `PublishNonHumanApprovals` defaulting to `false`). |
| `MJ: Graph Concepts` | `GraphConcept` / `vwGraphConcepts` | Higher-level concept node scoped to a `GraphID`, with self-referencing `ParentID` hierarchy, `ConceptTypeID` FK to `MJ: Graph Concept Types`, `AuthorityTierID` FK to `MJ: Graph Authority Tiers`, short `Description`, structured Markdown `Specification`, JSON `Synonyms`, `AuthorityTier` (`'Bylaws' \| 'BoardPolicy' \| 'ExecutiveSOP' \| 'DepartmentPractice' \| 'Reference' \| 'Inferred'`), nullable `EffectiveFrom` / `EffectiveTo` instants (D16), server-owned `ApprovalMode` / `ApprovedByUserID` / `ApprovedAt` stamps (D42), and `Status` (`'Draft' \| 'Proposed' \| 'Provisional' \| 'Approved' \| 'Deprecated' \| 'Rejected'`). |
| `MJ: Graph Edge Types` | `GraphEdgeType` / `vwGraphEdgeTypes` | Global (`GraphID IS NULL`) or graph-scoped relationship definitions (`Name`, `InverseName`, `IsDirected`, `DefaultWeight`, `AllowStored`). Standard edge types include `BroaderThan`, `SourcedFrom`, `Mentions`, `Describes`, `Defines`, `Measures`, `Implements`, `Governs`, `DependsOn`, `Contradicts`, `AuthoritativeFor`, and `RelatedTo`. Edge type names are compared ignoring case and whitespace, so `Related To` and `RelatedTo` name the same type. |
| `MJ: Graph Edge Type Endpoints` | `GraphEdgeTypeEndpoint` / `vwGraphEdgeTypeEndpoints` | Optional schema constraints restricting which `MJ: Entities` may appear on the `Source` or `Target` side of an edge type. |
| `MJ: Graph Edge Providers` | `GraphEdgeProvider` / `vwGraphEdgeProviders` | Pluggable derived-edge providers (`DriverClass`, `Configuration`, `Sequence`, `IsActive`) that project edges from existing relational FKs (`QueryEntity`, `EntityRelationship`, `TaggedItem`, `MJ: Entity Actions`, `MJ: AI Skill Actions`, `MJ: AI Agent Steps`) at read time without duplicating rows. |
| `MJ: Graph Edges` | `GraphEdge` / `vwGraphEdges` | Polymorphic stored edges connecting `(SourceEntityID, SourceRecordID)` to `(TargetEntityID, TargetRecordID)` with `Weight` (`0..1`), `Confidence` (`0..1`), `Origin` (`'Declared' \| 'Inferred'`), `Status` (`'Proposed' \| 'Provisional' \| 'Approved' \| 'Rejected'`), nullable `AuthorityTierID` (D17), server-owned `ApprovalMode` / `ApprovedByUserID` / `ApprovedAt` stamps (D42), JSON `Attributes`, and composite lookup indexes `IX_GraphEdge_Graph_Status_Source` / `IX_GraphEdge_Graph_Status_Target` (Wave 7 / D38). Both `SourceRecordID` and `TargetRecordID` are decorated with `EntityField.EntityIDFieldName` in [`metadata/entities/.polymorphic-fk-entity-fields.json`](../metadata/entities/.polymorphic-fk-entity-fields.json) so Explorer forms and grids render clickable polymorphic record links. |

#### Artifact-to-Artifact `DependsOn` Edges (Wave 2 / U2)

Beyond concept-to-concept dependencies, `MJ Canon`'s derived providers also project `DependsOn` (inverse `RequiredBy`) between executable Canon artifacts so impact analysis and operational grounding traverse the full execution chain without storing duplicate rows:

- **Action → Entity (`ActionMetadataEdgeProvider`)**: active `MJ: Entity Actions` rows connect an approved `MJ: Actions` record to the `MJ: Entities` target it operates on.
- **Action → Parent / Compensation Action (`ActionMetadataEdgeProvider`)**: `ParentID` connects a child action to its parent action, and `CompensationActionID` connects an action to its rollback/compensation action. A **compensation action is modeled as a `DependsOn` dependency** because safe transactional execution of the primary action depends on the compensation action remaining active, approved (D53), and compatible — modifying, disabling, or deprecating the compensation action breaks the primary action's failure-recovery guarantee just as breaking a forward dependency would.
- **AI Skill → Action & AI Skill → Sub-Agent (`AISkillMetadataEdgeProvider`)**: `MJ: AI Skill Actions` connects an active `MJ: AI Skills` record to each approved `MJ: Actions` tool it invokes, and `MJ: AI Skill Sub Agents` connects a skill to the active `MJ: AI Agents` sub-agent it delegates to.
- **AI Agent → AI Skill (`AISkillMetadataEdgeProvider`)**: active `MJ: AI Agent Skills` grants connect an active `MJ: AI Agents` record to each active `MJ: AI Skills` capability it relies on.

---

## 3. `MJ: Graph Concepts` vs. `MJ: AI Agent Notes`

A cornerstone of the Canon-First methodology is **using `GraphConcept`s for durable domain knowledge and reserving `MJ: AI Agent Notes` for tactical memory**:

| Dimension | `MJ: Graph Concepts` | `MJ: AI Agent Notes` |
|---|---|---|
| **Scope & Lifespan** | Durable domain definitions, policies, business rules, metrics, and multi-step procedures owned by a `Graph` | Tactical user/company preferences, episodic takeaways, or single-agent reminders |
| **Structure** | Typed (`Domain`, `Term`, `Policy`, `Metric`, `Process`), hierarchical (`ParentID`), authority-ranked (`AuthorityTier`), with a structured `Specification` and explicit `GraphEdge` links | Short unstructured text note scoped to an agent, user, or company |
| **Provenance & Conflict Resolution** | Linked to source document chunks via `SourcedFrom` edges; `Contradicts` edges (saved as `Proposed`) mark conflicting statements, and concepts are ranked by `AuthorityTier` (`Bylaws` > `BoardPolicy` > `ExecutiveSOP` > `DepartmentPractice`) | Consolidated periodically by `MemoryManagerAgent` |
| **Grounding** | Explicitly linked via `GraphEdge`s to `MJ: Entities` (`Describes`), `Alternate Base Views` (`Defines`), `MJ: Queries` (`Measures`), and `Actions`/`Skills` (`Implements`) | Unlinked prose |

> [!IMPORTANT]
> When onboarding a 400- or 4,000-page policy manual, operations handbook, or bylaws corpus, **never dump thousands of extracted rules into `MJ: AI Agent Notes`**. Route the corpus through `MJ: Content Sources` with `GraphOverlay` enabled so chunks are deterministically clustered and synthesized into structured `MJ: Graph Concepts` and `MJ: Graph Edges`.

---

## 4. Onboarding Manuals & Corpora via Content Pipeline `GraphStage`

### How `GraphStage` Layers onto the Content Pipeline

`GraphStage` (`@RegisterClass(BasePipelineStage, 'Graph')` in `@memberjunction/content-pipeline`) runs on `MJ: Content Items` after `Extract`, `Tag`, `Segment`, and `Embed`:

1. **Standard RAG First**: `ExtractStage`, `TagStage`, `SegmentStage`, and `EmbedStage` parse the document, classify governed tags (`MJ: Content Item Tags`), split chunks (`MJ: Content Item Chunks`), and embed vectors into the vector index. These stages continue to complete cleanly even if `GraphStage` skips because no AI configuration or model is set.
2. **Model-Backed Section Extraction (`ManagedPromptConceptSynthesizer` / `IGraphModelExtractor`)**:
   - `GraphStage` does not run deterministic heading/tag clustering to mint concepts, and document tags never populate any concept's `Synonyms`.
   - Instead, each document section (`MJ: Content Item Chunks`) is wrapped with strict untrusted-content delimiters (`<<<BEGIN_UNTRUSTED_DOCUMENT_SECTION>>> ... <<<END_UNTRUSTED_DOCUMENT_SECTION>>>`) and weak metadata hints (`Title`, `HeadingPath`, `Tags`, `URL`, `FileType`, `AuthorityTier`), then extracted via the managed `Graph Concept Extraction` prompt (`AIPromptRunner` + `AIConfigurationID`), or skipped (`StageOutcome` `Status = 'Skipped'`) with zero writes when no model/AI configuration resolves (including legacy `'Deterministic'`/`'ManagedPrompt'` configs).
   - SHA-256 content hashes stored per `(ContentItemID, GraphID)` in `MJ: Content Item Attributes` prevent repeat model calls over unchanged sections, while `MaxCostPerRunUSD` (default `$5.00` via `DEFAULT_GRAPH_OVERLAY_MAX_COST_USD`) stops further model calls at the per-source spend ceiling.
3. **Strict Validation & Proposed Governance (`ValidateModelExtractionOutput`)**:
   - Strips any prompt-injected status/approval overrides and enforces `Status = 'Proposed'` on every newly extracted concept and edge pending human/steward review (existing `Approved`/`Deprecated` concepts remain preserved in place).
   - Rejects malformed JSON entries, self-loops, unknown edge types, and edges violating `MJ: Graph Edge Type Endpoints` rules before writing.

### Single-Source vs. Multi-Source Shared Graphs

`MJ: Content Sources` includes a nullable `GraphID` foreign key (`FK_ContentSource_Graph`) alongside `Configuration.GraphOverlay`:
- **Dedicated Graph per Content Source**: Point a single `ContentSource.GraphID` to its own `MJ: Graphs` row (e.g., an isolated industry benchmark report).
- **Shared Graph across Multiple Content Sources**: Point multiple `ContentSource` rows (e.g., *Association Bylaws*, *Board Policy Manual*, *Finance SOPs*, and *Member Services Handbook*) to the **same** `GraphID`, while assigning each source its own `AuthorityTier` in `Configuration.GraphOverlay`.

### Configuring `GraphOverlay` on `MJ: Content Sources`

```json
{
  "GraphOverlay": {
    "EnableGraphOverlay": true,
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

---

## 5. Executable Canon: Deterministic DAG Similarity, Promotion Discovery, & Workflow Telemetry

In MemberJunction, an ad-hoc multi-step plan executed by a Loop Agent is a `TaskGraphSpec` (`MJ: Tasks` + `MJ: Task Dependencies`), and a canonized, deterministic workflow is a **Flow Agent** (`MJ: AI Agents` where `Type = 'Flow'`).

To close the loop between ad-hoc agent work and canonized workflows without relying on expensive or non-deterministic LLM comparisons alone, `@memberjunction/ai-core-plus` provides two pure, deterministic engines.

### 1. Deterministic `TaskGraph` Fingerprinting & Promotion Discovery (`dag-similarity.ts`)

| Export | Purpose |
|---|---|
| `CanonicalizeNodeSignature(node, options)` | Strips run-specific noise (`tempId`, `assignToUserID`, layout coordinates, literal values) and produces a canonical operator token (`Action:send_invoice_reminder`, `Agent:member_concierge:fast_triage`, `Decision:credit_risk_evaluator[requires_approval:Likelihood]`, `ForEach:Action:send_invoice_email`, `While:Agent:erp_sync_poller`). |
| `NormalizeEdgeConditionShape(dep)` | Normalizes edge conditions into structural shape tokens (`unconditional`, `xor:cond(decisions)`, `cond(stepResult+payload)`) so equivalent branching logic matches even when tempIds differ. |
| `ComputeDAGFingerprint(spec, options)` | Computes a `DAGFingerprint` containing an **isomorphism-invariant 64-bit hex `ExactStructureHash`**, operator multiset, directed edge bigrams, **2-hop transitive reachability pairs** (`opA ~> opB`, preserving alignment when an intermediate step is inserted), and **2-iteration Weisfeiler-Lehman (WL) bidirectional subtree features**. |
| `CompareDAGFingerprints(a, b, weights)` / `ComputeDAGSimilarity(specA, specB)` | Combines `OperatorJaccard` (`0.30`), `EdgeBigramJaccard` (`0.25`), `TransitivePairJaccard` (`0.20`), and `WLSubtreeCosine` (`0.25`) into a deterministic score in `[0, 1]`. |
| `DiffDAGFingerprints(baseline, candidate)` | Returns exact `SharedOperators`, `AddedOperators`, `RemovedOperators`, `AddedEdges`, and `RemovedEdges`. |
| `DiscoverWorkflowPromotionCandidates(executedGraphs, savedWorkflows, options)` | Clusters executed runtime task graphs using **complete-linkage agglomerative clustering** (guaranteeing every pair in a cluster has similarity $\ge$ threshold), picks the cleanest medoid, and classifies each cluster against existing saved Flow workflows. |

#### The Three Promotion Discovery Dispositions

```typescript
import { DiscoverWorkflowPromotionCandidates } from '@memberjunction/ai-core-plus';

const analysis = DiscoverWorkflowPromotionCandidates(executedTaskGraphs, savedFlowWorkflows, {
    clusterSimilarityThreshold: 0.75,
    minClusterSize: 3,
    minSuccessRate: 0.80,
});
```

1. **`PromoteToWorkflow` (`analysis.PromotionCandidates`)**: A recurring cluster of successful ad-hoc task graphs ($\ge 3$ runs, $\ge 80\%$ success) that has no matching saved Flow workflow. Ready to promote into a canonized Flow Agent.
2. **`EvolveExistingWorkflow` (`analysis.EvolutionCandidates`)**: A recurring successful ad-hoc cluster that overlaps an existing saved Flow workflow (`0.40 <= similarity < 0.85`), with `ClosestSavedWorkflow.Diff` pinpointing the exact added or removed steps (e.g., `+Action:fetch_d&b_credit_score`).
3. **`ExistingWorkflowDiscoveryGap` (`analysis.DiscoveryGaps`)**: Agents are dynamically reconstructing a `TaskGraph` that already exists as a saved Flow workflow (`similarity >= 0.85`), signaling that agent routing or skill descriptions need to point to the existing workflow.

---

### 2. Saved Workflow Canon Health & Drift Telemetry (`workflow-telemetry.ts`)

Over time, canonized workflows can decay as business rules change or users bypass them. `EvaluateWorkflowCanonHealth` evaluates saved Flow workflows over a trailing window (`recentWindowDays`, default 30) against a prior baseline window (`baselineWindowDays`, default 60) and correlates them with discovered ad-hoc `TaskGraph` clusters:

| Health Signal | Detection Rule | Recommended Triage Action | Risk Level |
|---|---|---|---|
| `'Dormant'` | Zero runs in the recent window and `DaysSinceLastRun >= dormantDaysThreshold` (default 60 days; brand-new workflows within the grace period are exempt) | `'PruneOrDeprecate'` | `'Low'` (`'Medium'` if `HasActiveSchedule: true`) |
| `'UsageDecay'` | `UsageVelocityRatio <= 0.35` (>65% drop in daily invocation rate) **and** `DomainAdjustedVelocityRatio` confirms the drop is specific to this workflow rather than a seasonal slowdown across the domain | `'HumanReview'` | `'Medium'` |
| `'ExceptionSpike'` | Recent failure or Loop-recovery escalation rate $\ge 25\%$ (or $+15\%$ delta over baseline); pinpoints the exact failing steps in `HotspotNodes` | `'AdjustOrReExtract'` | `'High'` |
| `'OutcomeDrift'` | Downstream human approval / clean completion rate dropped by $\ge 15\%$ relative to baseline | `'HumanReview'` | `'High'` |
| `'ShadowBypassed'` | A decaying, dormant, or exception-spiking saved Workflow correlates (`0.40 <= similarity < 0.85`) with an active cluster of recent ad-hoc Loop `TaskGraph` runs — proving agents/users bypassed the rigid v1 workflow in favor of an evolved ad-hoc DAG | `'SupersedeWithShadowCluster'` | `'High'` |

```typescript
import { EvaluateWorkflowCanonHealth } from '@memberjunction/ai-core-plus';

const healthReports = EvaluateWorkflowCanonHealth(workflowTelemetryInputs, discoveredAdHocClusters, {
    recentWindowDays: 30,
    baselineWindowDays: 60,
});

for (const report of healthReports) {
    if (!report.Signals.includes('Healthy')) {
        console.log(report.Summary);
        // e.g. Workflow "Standard Member Renewal" flagged for UsageDecay, ShadowBypassed:
        // usage dropped 80% vs. baseline; shadow-bypassed by a recurring ad-hoc DAG cluster (4 recent runs, 74% overlap, +2/-0 steps).
    }
}
```

---

## 6. Automated Test Coverage

- **Unit Tests**:
  - [`packages/MJCoreEntities/src/__tests__/graph/canon-guide-symbols.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/canon-guide-symbols.test.ts) — Verifies that every method, class, operation, and ambiguity code named in this guide exists in the shipped TypeScript codebase and that all required feature sections are present.
  - [`packages/MJCoreEntities/src/__tests__/graph/CanonGraphEngine.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/CanonGraphEngine.test.ts), [`CanonDocumentRenderer.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/CanonDocumentRenderer.test.ts), [`GraphAccessPolicy.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/GraphAccessPolicy.test.ts), [`GraphEdgeTypeRegistry.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/GraphEdgeTypeRegistry.test.ts), [`GraphEngine.d38-load.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/GraphEngine.d38-load.test.ts), and [`CanonWave8Importers.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/CanonWave8Importers.test.ts) — Unit coverage for `FindPathBetween`, `ClassifyConceptMatches`, `RenderCanonDocument`, provenance/node/edge access policies, the edge-type endpoint contract, D38 lazy per-graph loading (250K concepts / 2M edges), and Wave 8 SKOS / Bundle / Apache Ossie `0.1.1` importers.
  - [`packages/MJCoreEntitiesServer/src/__tests__/GraphWave7EvidenceGuards.test.ts`](../packages/MJCoreEntitiesServer/src/__tests__/GraphWave7EvidenceGuards.test.ts) and [`GraphWave8MetricTriggerGuards.test.ts`](../packages/MJCoreEntitiesServer/src/__tests__/GraphWave8MetricTriggerGuards.test.ts) — Server-side A55/A60/A61/A62/S10/S13/S19 write guards and read-security hooks for Wave 7 evidence tables and Wave 8 metric triggers.
  - [`packages/ContentPipeline/base/src/__tests__/graph/GraphOverlay.types.test.ts`](../packages/ContentPipeline/base/src/__tests__/graph/GraphOverlay.types.test.ts) — `ResolveGraphOverlayConfig` and authority-tier resolution. (The rule-based clustering helpers and their tests were removed in wave 1b: extraction is done by a model, D56.)
  - [`packages/ContentPipeline/engine/src/__tests__/GraphStage.test.ts`](../packages/ContentPipeline/engine/src/__tests__/GraphStage.test.ts) and [`ExtractionEvaluationPersistence.test.ts`](../packages/ContentPipeline/engine/src/__tests__/ExtractionEvaluationPersistence.test.ts) — `GraphStage` registration, `Canon` vs. `Knowledge` mode execution, `ManagedPromptConceptSynthesizer`, `BroaderThan` hierarchy edges, `Contradicts` edges, `constrained` mode, dry-run (`IsTest: true`), `AbortSignal` handling, and A68 extraction evaluation persistence.
  - [`packages/AI/Agents/src/__tests__/CanonProposalAIReviewer.test.ts`](../packages/AI/Agents/src/__tests__/CanonProposalAIReviewer.test.ts), [`CanonReplayVerifier.test.ts`](../packages/AI/Agents/src/__tests__/CanonReplayVerifier.test.ts), [`CanonWave7SynonymsAndRetrospective.test.ts`](../packages/AI/Agents/src/__tests__/CanonWave7SynonymsAndRetrospective.test.ts), and [`CanonWave8SkipBridge.test.ts`](../packages/AI/Agents/src/__tests__/CanonWave8SkipBridge.test.ts) — Wave 5 AI reviewer, blind sampling & replay verification, Wave 7 D47 synonyms & D36 retrospectives, and Wave 8 Skip bridge.
  - [`packages/AI/Clustering/src/__tests__/CanonReviewRequestClusterer.test.ts`](../packages/AI/Clustering/src/__tests__/CanonReviewRequestClusterer.test.ts) and [`CanonNearDuplicateConceptFinder.test.ts`](../packages/AI/Clustering/src/__tests__/CanonNearDuplicateConceptFinder.test.ts) — Steward review queue batching and read-only D67 near-duplicate concept clustering.
  - [`packages/Actions/CoreActions/src/__tests__/canon-scorecard.service.test.ts`](../packages/Actions/CoreActions/src/__tests__/canon-scorecard.service.test.ts) and [`evaluate-canon-metric-triggers.action.test.ts`](../packages/Actions/CoreActions/src/__tests__/evaluate-canon-metric-triggers.action.test.ts) — Per-graph scorecards, D50 measures, and metric threshold trigger sweeps.
  - [`packages/AI/CorePlus/src/__tests__/dag-similarity.test.ts`](../packages/AI/CorePlus/src/__tests__/dag-similarity.test.ts) — Node signature canonicalization across all 8 `TaskGraphNodeKind` variants, WL isomorphism invariance, diamond/fan-out/fan-in topologies, 2-hop transitive reachability, complete-linkage clustering, and `DiscoverWorkflowPromotionCandidates`.
  - [`packages/AI/CorePlus/src/__tests__/workflow-telemetry.test.ts`](../packages/AI/CorePlus/src/__tests__/workflow-telemetry.test.ts) — `Dormant`, `UsageDecay` vs. seasonal domain slowdown (`DomainAdjustedVelocityRatio`), `ExceptionSpike` + `HotspotNodes`, `OutcomeDrift`, and `ShadowBypassed` correlation.
- **Integration Tests (`@memberjunction/integration-test-suite`)**:
  - [`packages/TestingFramework/integration-test-suite/src/checks/semantic-graph.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/semantic-graph.checks.ts) (`IT162`, checks `SG1`–`SG7`) — Verifies live metadata coherence, polymorphic `EntityIDFieldName` links, physical SQL catalog constraints, `RunView` execution across base Semantic Graph views, live DB CRUD + CHECK constraint rejection (`RequiresMutation: true`), end-to-end `GraphStage` execution with live `Provider.Entities`, and deterministic DAG similarity & workflow health telemetry.
  - **Canon Waves 1–8 Dual-DB Integration Suite (IT198–IT215, IT221–IT228)**: Deterministic bundles run on both SQL Server and PostgreSQL 16+ (while **IT202**, **IT222**, and **IT223** are live-model evaluation bundles), covering Wave 1/1b Canon members, memory, extraction, and per-source/multimodal graphs (**IT198**–**IT205**), Wave 2 reach/authority/effective dates/weighted path search/graph links (**IT206**–**IT210**), Wave 3 access control (**IT211**), Wave 4 scope graphs/proposal ledger/context resolver/D62 instance precedence (**IT212**–**IT215**), Wave 5 promotion/blind reviews/provisional expiry/replay/contradictions (**IT221**–**IT224**), Wave 6 profiles/learning/D46/usage `Measures` (**IT225**), cross-DB FLS view parity (**IT226** [`fls-cross-db-enforcement.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/fls-cross-db-enforcement.checks.ts)), Wave 7 scorecards/retrospectives/D38 lazy per-graph loading/D75 demo provenance (**IT227** [`canon-wave7-health-and-scale.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/canon-wave7-health-and-scale.checks.ts)), and Wave 8 SKOS/Bundle/Ossie importers, metric triggers, and Skip bridge (**IT228** [`canon-wave8-importers-triggers-skip.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/canon-wave8-importers-triggers-skip.checks.ts)).

---

## 7. MJ Docs in the Graph

MJ Docs (`Markdown Document` artifacts) join a graph as they are saved. Nothing in code names the
artifact type or the graph; both come from metadata, and the plan with its design record is
[`plans/docs-semantic-graph.md`](../plans/docs-semantic-graph.md).

### The path

1. **Indexing.** `ArtifactGraphIndexer` (`@memberjunction/content-pipeline`, started by
   `ContentPipelineStartup`) listens to artifact and artifact-version saves and deletes. For every
   push-only Content Source whose `Configuration.Artifacts.ArtifactTypes` names the artifact's type, it
   pushes the latest version's text with `ContentUploadIngestor.IngestText`: one Content Item per
   artifact at `record://MJ: Artifacts/<id>`, debounced per artifact (`DebounceMs`). Unchanged text is a
   no-op; changed text replaces the item; a deleted or emptied artifact is removed.
2. **Pipeline.** The item runs Segment, Tag, Embed and Graph like any other item. The Graph stage
   writes concepts with `Origin = 'Inferred'` and `SourcedFrom` / `Mentions` edges.
3. **Links.** Durable record-mention tokens (`@{"_mode":"mention","type":"record","entityName":"...","name":"...","ID":"..."}`,
   inserted via `[[` autocomplete in the MJ Docs editor using `ConversationUtility.CreateRecordLink`)
   become `LinksTo` rows in `MJ: Record Links` targeting any entity (`TargetEntityID` from metadata,
   `TargetRecordID` from `CompositeKey.ToCompactURLSegment()`), reconciled on every save. Name-to-ID
   resolution happens only in the editor as the author picks a readable target; the server never
   resolves names, and plain `[[Name]]` text stays plain text. A graph's `RecordLinkEdgeProvider`
   with `LinkTypes: ["LinksTo"]` projects the links and hides endpoints a viewer cannot read.
   In the viewer, tokens render as chips with their stored label—clickable when the viewer can open
   the target, greyed with a "You don't have access" tooltip otherwise, and emitted as plain labels
   on Markdown/PDF/DOCX export (Source mode shows raw tokens).
4. **Relatedness.** `SharedConceptEdgeProvider` relates two records that were sources of the same
   concept (`SharesConceptWith`). It is derived on read as the viewer and stores nothing; the edge's
   `Attributes.SharedConceptIDs` explain it.
5. **Retraction.** Deleting an item or chunk deletes the `Inferred` edges the Graph stage wrote for it,
   inside the pipeline retraction scope that `MJGraphEdgeEntityServer` accepts for `Inferred` edges
   only. A synthesized concept left with no source is deleted unless it is `Approved` in a Canon graph,
   has children, or carries a `Declared` edge.

### Seeded

| Record | Name |
|---|---|
| Content Source | "MJ Docs" (Upload, MD, `MJ: Artifacts`, `Artifacts.ArtifactTypes: ["Markdown Document"]`, deterministic synthesizer, `DetectContradictions: false`) |
| Content Type | "MJ Docs" |
| Entity Document | "Artifacts Content" (`templates/mj-artifacts-content.njk`) |
| Graph | "Library Knowledge" (Knowledge, OnDemand), providers "Document Links" and "Shared Concepts" |
| Edge Types | `LinksTo`, `SharesConceptWith` (not stored) |

To index another artifact type, add it to `ArtifactTypes`, or seed a second push-only source with its
own graph. To turn indexing off without deleting the source, set `Artifacts.Enabled: false`.

### Who sees what

Every node and edge goes through the graph's per-viewer checks. The provenance policy covers the
derived nodes: a content item or chunk is visible exactly when the viewer can read the artifact behind
it (the artifact read hooks decide, so there is no second copy of the sharing rules). A synthesized
concept is visible when the viewer can read all of its sources, redacted when only some, hidden when
none or when every source was retracted. An `Approved` concept in a Canon graph is visible to anyone who
can read the concept: approval is publication.

### Reading relations

`LoadRecordRelations(engine, record, user, options)` in `@memberjunction/core-entities` returns
`{ Links, Backlinks, Related }` for one record as one viewer, from every active graph with a Record Link
or Shared Concept provider (`RelationGraphNames`). The artifact viewer's Related tab renders it; any
other surface or agent tool can call it the same way.

### Tests

- IT185 `docs-semantic-graph` (DSG1–DSG6): indexing, links, artifact-ACL agreement, retraction and
  clean teardown against a live database.
- Unit: `ArtifactGraphIndexer.test.ts`, `GraphEvidenceRetractor.test.ts`, `ContentUploadIngestor.test.ts`
  (content-pipeline engine), `SharedConceptEdgeProvider.test.ts`, `RecordRelations.test.ts`,
  `GraphAccessPolicy.test.ts` (core-entities), `artifact-related-panel.test.ts`,
  `doc-record-link.util.test.ts`, `artifact-link-trigger.provider.test.ts` (ng-artifacts).

---

## 8. Wave 0.2 Canon Metadata (`AuthoritativeFor`, Graph Permissions, D4, D30)

Wave 0.2 seeds the governance, access-control, and autonomy baseline metadata required by the Canon Unified Plan ([`plans/canon-factory-run.md`](../plans/canon-factory-run.md)):

- **`AuthoritativeFor` Edge Type (D17)**:
  - Seeded in [`metadata/graph-edge-types/.graph-edge-types.json`](../metadata/graph-edge-types/.graph-edge-types.json) (`IsDirected: true`, `AllowStored: true`, `GraphID: null`, inverse `HasAuthoritativeSource`).
  - Endpoints in [`metadata/graph-edge-type-endpoints/.graph-edge-type-endpoints.json`](../metadata/graph-edge-type-endpoints/.graph-edge-type-endpoints.json) allow `MJ: Content Sources` and `MJ: Content Items` on `Source` targeting `MJ: Graph Concepts` on `Target`.
- **Graph Permission Domain (D3)**:
  - Registered in [`metadata/permission-domains/.permission-domains.json`](../metadata/permission-domains/.permission-domains.json) (`Name: "Graph Permissions"`, `ProviderClassName: "MJGraphPermissionProvider"`, `SupportedGranteeTypes: "User,Role"`, `SupportedActions: "Read,Execute,Admin"`).
  - Implemented by [`GraphPermissionProvider`](../packages/MJCoreEntities/src/custom/PermissionProviders/GraphPermissionProvider.ts), which evaluates `MJ: Graph Permissions` grants (`None` → `[]`, `Read` → `['Read']`, `Use` → `['Read','Execute']`, `Approve` → `['Read','Execute','Admin']`) over `UserID` and `RoleID`.
- **D4 Default Grants & Fail-Closed New Graphs**:
  - [`metadata/graph-permissions/.graph-permissions.json`](../metadata/graph-permissions/.graph-permissions.json) grants the `UI` role `Read` on `MJ Canon`.
  - [`metadata/row-level-security-filters/.graph-rls-filters.json`](../metadata/row-level-security-filters/.graph-rls-filters.json) defines `UI: Accessible Graphs` (bound together with concept and edge read rules in Wave 3; see Section 17), while [`metadata/entity-permissions/.canon-graph-permissions.json`](../metadata/entity-permissions/.canon-graph-permissions.json) ensures `UI` Read on all 5 graph reference type tables (`MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`).
- **D30 / D41 Autonomy Defaults (`Knowledge Hub` & `MJ: Graph Decision Classes`)**:
  - Per-graph autonomy decision modes (`Review`, `Auto With Audit`, `Auto`) live on the `MJ: Graph Decision Classes` table (`MJGraphDecisionClassEntity`), defaulting to `Review` when no row is configured for a `(GraphID, DecisionClass)` pair.
  - [`metadata/application-settings/.canon-autonomy-settings.json`](../metadata/application-settings/.canon-autonomy-settings.json) seeds the 7 baseline `canon.autonomy.*` off-switches (`policyApprovalEnabled`, `aiReviewerApprovalEnabled`, `randomHoldoutEnabled`, `dreamingEnabled`, `harnessRefinerEnabled`, `contextResolverEnabled`, `retrospectiveProposalsEnabled`) to `false` (these 7 baseline `canon.autonomy.*` rows remain **seeded, not yet read** directly at runtime; live enforcement across Waves 4–8 reads `MJ: Graph Decision Classes` and the runtime Knowledge Hub settings documented in Section 23).
- **Verification**:
  - Unit: [`GraphEdgeTypeRegistry.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/GraphEdgeTypeRegistry.test.ts), [`GraphPermissionProvider.test.ts`](../packages/MJCoreEntities/src/__tests__/PermissionProviders/GraphPermissionProvider.test.ts), and [`canonWave02Metadata.test.ts`](../packages/MJCoreEntities/src/__tests__/canonWave02Metadata.test.ts).
  - Integration: deterministic checks in [`packages/TestingFramework/integration-test-suite`](../packages/TestingFramework/integration-test-suite) against both SQL Server and PostgreSQL.

---

## 9. Path Finding (`Find Graph Path`, `Graph.FindPath`, `FindPathBetween`)

To answer *"how are these two concepts or records connected?"* without loading an entire graph, Canon exposes one permission-checked shortest-path implementation across the engine, agent actions, and client remote operations:

1. **Engine Core (`GraphEngine.FindPath` & `CanonGraphEngine.FindPathBetween`)**:
   - [`GraphEngine.FindPath`](../packages/MJCoreEntities/src/graph/GraphEngine.ts) runs the same hop-by-hop best-first expansion as `GraphEngine.Subgraph`, stopping as soon as the target node is admitted (`Depth` clamped to `GRAPH_MAX_DEPTH` = `4`; `MaxNodes` clamped to `GRAPH_MAX_NODES` = `200`). Every candidate node is checked for `user` and all `AudienceReaders` before traversal crosses it, so a path never leaks through an unauthorized intermediate node. An unauthorized or nonexistent endpoint returns `{ Found: false }` with the same `Message` shape as an unconnected node.
   - [`CanonGraphEngine.FindPathBetween`](../packages/MJCoreEntities/src/engines/CanonGraphEngine.ts) resolves both endpoints (`GraphEndpointInput`: `{ EntityName, RecordID }` or `{ Concept }` name/synonym/ID) via `CanonGraphEngine.ResolveGraphEndpoint` before calling `GraphEngine.FindPath`. It returns `GraphPathRequestResult` (`Status`: `'Found' | 'NoPath' | 'AmbiguousEndpoint' | 'EndpointNotFound' | 'GraphNotFound'`, plus `Endpoint?: 'From' | 'To'` and `Candidates: ConceptMatch[]`).
   - `GraphEngine.DescribePathForPrompt` formats the resulting `GraphPath` into Markdown hops (`-->`, `<--`, `<-->` with edge type and weight) for LLM prompt injection.
2. **Agent Action (`Find Graph Path` / `FindGraphPathAction`)**:
   - Registered as `@RegisterClass(BaseAction, 'Find Graph Path')` in [`find-graph-path.action.ts`](../packages/Actions/CoreActions/src/custom/data/find-graph-path.action.ts) and seeded in [`metadata/actions/.find-graph-path.json`](../metadata/actions/.find-graph-path.json).
   - Accepts `From`, `To`, optional `GraphName` or `GraphNames` (when both are omitted, searches all active Canon graphs visible to the caller), `Depth` (default `4`), `MaxNodes` (default `200`), `EdgeTypes`, `MinWeight`, `IncludeProposed` (default `false`), `Strategy` (`'HopFirst'` default or `'Weighted'`), and `MaxPaths` (`1` default, clamped to `1..5` for `'Weighted'` and reported in `MaxPathsUsed`), returning `FindGraphPathActionResult` (`Path`, `Paths`, `PromptText`, `HopCount`, `Candidates`) with result codes `SUCCESS`, `NO_PATH` (`Success: true`), `NODE_LIMIT_REACHED` (`Success: true`), `AMBIGUOUS_ENDPOINT`, `ENDPOINT_NOT_FOUND`, `ENDPOINT_UNAVAILABLE`, `INVALID_PARAMETER`, and `GRAPH_NOT_FOUND`.
3. **Remote Operation (`Graph.FindPath` / `GraphFindPathServerOperation`)**:
   - Declared in [`metadata/remote-operations/.remote-operations.json`](../metadata/remote-operations/.remote-operations.json) with generated client proxy `GraphFindPathOperation` (`GraphFindPathInput` → `GraphFindPathOutput`) and implemented on the server by [`GraphFindPathServerOperation`](../packages/MJCoreEntitiesServer/src/custom/graph/GraphFindPathServerOperation.ts) (`HasEndpoint`, `TraversalOptionsOf`, `FindPathOutputOf`, `LoadGraphFindPathServerOperation`).

---

## 10. Collapsing Canon to Markdown (`CanonGraphEngine.RenderCanonDocument`)

When agents, QueryGen, Skip Brain, or DBAutoDoc need a compact, deterministic summary of governed Canon rather than raw graph JSON, call [`CanonGraphEngine.RenderCanonDocument`](../packages/MJCoreEntities/src/engines/CanonGraphEngine.ts) (implemented by [`RenderCanonDocumentMarkdown`](../packages/MJCoreEntities/src/graph/CanonDocumentRenderer.ts)):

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
  2. `## 2. Domain Concepts & Definitions` — renders visible concepts with `Synonyms`, `Description`, `Specification`, **Grounded By** (following the artifact → concept edge direction contract for `Defines`, `Measures`, `Describes`, `Implements`), and **Related Concepts** (`BroaderThan`, `Governs`, `DependsOn`, `RelatedTo`, `Same As`, `Supersedes`, `Preferred Over`).
  3. `## 3. Canonical Alternate Base Views` — active `MJ: Entity Alternate Base Views` annotated with `Defines` / `Measures` Canon roles.
  4. `## 4. Governed Ground-Truth Queries` — `Approved` `MJ: Queries` that every principal in `[user, ...AudienceReaders]` satisfies `UserCanRun` on, annotated with `Measures` / `Defines` Canon roles, `Reads`, and `Composes`.
- **Security Enforcement**: Every read runs as `user` and every principal in `AudienceReaders`, checks field-level readability via `IsFieldReadableByAll`, and applies `GraphEngine.FilterNodesForUser` and `GraphEngine.FilterEdgesForUser`. Concepts marked `'Redacted'` by a policy are rendered with `NeutralGraphNodeLabel` and have `Description`, `Specification`, `Synonyms`, and `AuthorityTier` stripped.

---

## 11. Concept & Edge Approval Gate (Workstream 5a & D18/D19)

Graph governance enforces the same fail-closed approval boundary on both concepts and edges using the **`Graph: Approve Edges`** authorization (`GRAPH_APPROVE_EDGES_AUTHORIZATION`), evaluated via `ApproveEdgesDenialReason` and `EvaluateAuthorizationChecks`:

### Concept Governance (`MJGraphConceptEntityServer`)

Implemented in [`MJGraphConceptEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJGraphConceptEntityServer.server.ts):

- **Inverted Field Governance (D18 / MJ #6837)**: Only `Status` (`CONCEPT_UNGOVERNED_EXCLUSIONS = ['Status']`) and `__mj*` system audit columns are exempt (`IsGovernedConceptFieldName`). Every other business column — including newly added schema columns — is governed (`HasGovernedConceptFieldChanges`).
- **When `Graph: Approve Edges` Is Required (`GraphConceptSaveNeedsApproval` / `EvaluateGraphConceptApproval`)**:
  - Creating a concept with `Status` other than `'Draft'` or `'Proposed'` (i.e. `'Approved'`, `'Deprecated'`, or `'Provisional'`).
  - Transitioning `Status` into or out of `'Approved'`, `'Deprecated'`, or `'Provisional'` (only `'Draft' <-> 'Proposed'` stays ungated).
  - Modifying any governed field on an existing `'Approved'`, `'Deprecated'`, or `'Provisional'` concept.
  - Binding `'Status'` or `'ID'` via a `'Use'` transaction variable.
  - Deleting a governed concept (`GraphConceptDeleteRefusal` / `CheckDeleteRefusal`).

- **Server-Owned Approval Stamps (D42)**: `MJGraphConceptEntityServer` stamps `ApprovalMode`, `ApprovedByUserID`, and `ApprovedAt` on the server (`'Person'` + caller user ID + timestamp on human approval/provisional save; `'Policy'` + `null` + timestamp on pipeline policy create; cleared to `null` when leaving `'Approved'`/`'Provisional'`) and rejects client-supplied or transaction-bound mutations to those columns.

### Edge Governance (`MJGraphEdgeEntityServer`)

Implemented in [`MJGraphEdgeEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJGraphEdgeEntityServer.server.ts):

- **Write-Time Invariants (`ValidateGraphEdgeInvariants`)**: Rejects self-loops, record IDs exceeding `MAX_GRAPH_EDGE_RECORD_ID_LENGTH` (`400`), provider-only edge types (`AllowStored = false`), cross-graph edge type mismatches, and disallowed endpoints (`GraphEngine.ValidateEdgeEndpoint`). Undirected edges are normalized via `CanonicalizeUndirectedEdgeEndpoints`, and endpoint existence is verified as the caller via `CheckGraphEdgeEndpointsExist`.
- **Approval Gate (`GraphEdgeSaveNeedsApproval` / `EvaluateGraphEdgeApproval`)**: Requires `Graph: Approve Edges` when creating an edge that is not `'Proposed'` or `'Rejected'`, transitioning to/from `'Approved'` or `'Rejected'`, editing identity or content columns on an `'Approved'` edge, or deleting an `'Approved'` edge (`GraphEdgeDeleteRefusal`). Stamps `GRAPH_EDGE_REVIEW_ATTRIBUTE_KEYS` (`['ReviewedByUserID', 'ReviewedAt']`) alongside the D42 server-owned `ApprovalMode`, `ApprovedByUserID`, and `ApprovedAt` columns on approval (clearing all three to `null` when leaving `'Approved'`/`'Provisional'`), and rejects forged stamp changes via `FindReviewStampChange`.

### Content Pipeline Server Operation Scopes

Because `GraphStage` and `GraphEvidenceRetractor` run under the pipeline caller's identity rather than an interactive steward, two `ServerOperationScopeManager` scopes (which client CRUD boundaries always mask) permit narrow automated operations:

- **`GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION`** (`'ContentPipeline.GraphStage.ApproveInferredEdges'`): Checked via `IsInGraphConceptPipelineApprovalScope` / `IsInGraphPipelineApprovalScope` and `IsPipelinePolicyApprovedConceptCreate` / `IsPipelinePolicyApprovedCreate`. Allows `EntityGraphOverlayStore` to create **brand-new** policy-approved `Approved` concepts and `Inferred` + `Approved` edges; never permits editing, transitioning, or deprecating existing governed rows.
- **`GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION`** (`'ContentPipeline.Delete.RetractInferredEdges'`): Checked via `IsInGraphConceptPipelineRetractionScope` / `IsInGraphPipelineRetractionScope`. Allows `GraphEvidenceRetractor` to delete `Inferred` edges and orphaned `Inferred` (non-`Deprecated`) concepts when source chunks are removed. Curated (`Origin = 'Declared'`) and `'Deprecated'` tombstone rows remain protected and require `Graph: Approve Edges`.

---

## 12. Concept Ambiguity Resolution & Gap Alerts (`AMBIGUOUS_CONCEPT`, `NO_MATCH`)

When resolving natural-language questions or concept seeds, Canon distinguishes a clean match from an ambiguous tie or an empty result so agents ask clarifying questions instead of guessing:

- **Scoring & Classification (`CanonGraphEngine.ResolveConcepts` & `ClassifyConceptMatches`)**:
  - `CanonGraphEngine.ResolveConcepts` scores visible `Name` and `Synonyms` (filtering by `IsFieldReadableByAll` and `GraphEngine.FilterNodesForUser` first so a hidden concept never leaks or creates false ambiguity) and passes matches to `ClassifyConceptMatches`.
  - Match kinds (`ConceptMatchKind`): `'Exact'`, `'Mention'`, `'Partial'`, and `'Token'`, producing `ConceptResolution` (`Status`: `'Matched' | 'Ambiguous' | 'NoMatch'`, `Matches`, `Candidates`).
  - `ClassifyConceptMatches` returns `'Ambiguous'` when two or more `'Exact'` matches tie, or when the top match is `'Partial'` or `'Token'` and at least one other concept scores within `CONCEPT_AMBIGUITY_MARGIN` (`0.05`). `'Mention'` matches are never classified as ambiguous so multi-concept questions expand all named concepts.
- **`Get Graph Context` Result Codes ([`GetGraphContextAction`](../packages/Actions/CoreActions/src/custom/data/get-graph-context.action.ts))**:
  - Accepts `Question` and/or `Seeds`, optional `GraphName` / `GraphNames` (defaults to all active Canon graphs visible to the caller), `Depth` (`2`), `MaxNodes` (`50`), `EdgeTypes`, `MinWeight`, `IncludeProposed` (`false`), and optional `AsOfDate` (D16 effective-date evaluation, defaulting to now).
  - `SUCCESS` (`Success: true`, `Resolution: 'Matched'`): concepts matched unambiguously and the subgraph is returned.
  - `AMBIGUOUS_CONCEPT` (`Success: true`, `Resolution: 'Ambiguous'`): the query or seed fits multiple concepts equally well; `Candidates` lists `{ Name, RecordID, Description, Score }` and the subgraph includes all tied candidates so the agent can ask the user which concept is meant.
  - `NO_MATCH` (`Success: true`, `Resolution: 'NoMatch'`): no concept visible to the caller matched (an answer, not an error).
  - `ACCESS_DENIED` (`Success: true`, `Resolution: 'NoAccess'`): caller lacks `Use` access to the requested graph(s).
  - `GRAPH_NOT_FOUND` / `MISSING_PARAMETER` / `INVALID_PARAMETER` (`Success: false`): unknown/inactive graph, invalid `AsOfDate`, or missing inputs.
- **Steward Gap Alerts**: Whenever `Get Graph Context` resolves to `NO_MATCH` or `AMBIGUOUS_CONCEPT`, it records a fault-isolated `MJ: Audit Logs` entry under `GRAPH_CONTEXT_NO_MATCH_AUDIT_TYPE` (`'Graph Context No Match'`) or `GRAPH_CONTEXT_AMBIGUOUS_AUDIT_TYPE` (`'Graph Context Ambiguous Concept'`) seeded in [`metadata/audit-log-types/.canon-gap-alert-audit-types.json`](../metadata/audit-log-types/.canon-gap-alert-audit-types.json), enabling knowledge stewards to audit unanswered questions and disambiguate overlapping synonyms.

---

## 13. Redaction & Provenance Access Policies

Entity permissions and row-level security on `MJ: Graph Concepts` or `MJ: Content Item Chunks` alone do not know who may read the underlying source record a node was derived from. Canon closes that gap with code-registered access policies:

- **Policy Framework ([`GraphAccessPolicy.ts`](../packages/MJCoreEntities/src/graph/GraphAccessPolicy.ts))**:
  - Node policies extend `BaseGraphNodeAccessPolicy` (`Mode`: `'Extend' | 'Replace'`, `FilterNodes(nodes, ctx)`, `ReadNodes(nodes, ctx)`), returning a `GraphNodeAccessDecision` (`'Visible' | 'Redacted' | 'Hidden'`) per node key.
  - Edge policies extend `BaseGraphEdgeAccessPolicy` (`FilterEdges(edges, ctx)`), returning the set of edge IDs visible to `ctx.Principal`.
  - `GraphAccessPolicyRegistry` (`GetNodePolicy`, `GetEdgePolicy`) resolves `@RegisterClass` policies by entity name or normalized edge type name (`NormalizeGraphEdgeTypeName`). Any policy that fails instantiation or throws during evaluation **fails closed** (`FailClosedNodePolicy` / `FailClosedEdgePolicy`), hiding every affected node or edge.
- **Redaction Semantics (`GraphEngine.FilterNodesForUser`)**:
  - `'Hidden'` (or a missing decision) removes the node and prevents traversal across it.
  - `'Redacted'` preserves the node in the graph topology so paths and shared structure do not break, but replaces `Label` with `NeutralGraphNodeLabel(entityName, recordId)` (`"<EntityName> <RecordID>"`) and clears `Description` (and `RenderCanonDocument` additionally clears `Specification`, `Synonyms`, and `AuthorityTier`).
- **Built-In Provenance Policies ([`ProvenanceAccessPolicies.ts`](../packages/MJCoreEntities/src/graph/policies/ProvenanceAccessPolicies.ts), anchored via `LoadProvenanceAccessPolicies` / `LoadGraphEdgeProviders`)**:
  - `ContentItemProvenancePolicy` (`'MJ: Content Items'`): follows `EntityRecordDocumentID` → `MJ: Entity Record Documents` → source record via `ctx.ResolveVisibleKeys`; items without an `EntityRecordDocumentID` keep the default check (`'Visible'`).
  - `ContentChunkProvenancePolicy` (`'MJ: Content Item Chunks'`): follows `ContentItemID` → `'MJ: Content Items'` via `ctx.ResolveVisibleKeys`.
  - `GraphConceptProvenancePolicy` (`'MJ: Graph Concepts'`): checks `SourcedFrom` edges from the concept to its source chunks:
    - `Status === 'Approved'` in an active Canon graph (`ctx.IsCanonGraph(concept.GraphID)`) → `'Visible'` (approval in Canon is publication).
    - `0` recorded sources: `'Visible'` when `Origin === 'Declared'`, `'Hidden'` when `Origin === 'Inferred'` (retracted/orphaned derived concept).
    - All sources visible → `'Visible'`; some visible → `'Redacted'`; none visible → `'Hidden'`.
    - Fails closed if a provenance query fails or exceeds `5,000` rows, and nested `ResolveVisibleKeys` resolution is bounded so cyclic references fail closed.

---

## 14. Artifact → Concept Edge Direction Contract

Per [MJ #6842](https://github.com/MemberJunction/MJ/pull/6842) and [Canon Decision D2](../plans/canon-factory-run.md#decision-sheet), all four schema/operational grounding edge types follow one canonical direction: **`Artifact → Concept`** (`Source` = artifact, `Target` = `MJ: Graph Concepts`):

| Edge Type | Permitted `Source` Entities (Artifact) | Permitted `Target` Entity | Inverse Label |
|---|---|---|---|
| `Defines` | `MJ: Entity Alternate Base Views`, `MJ: Queries` | `MJ: Graph Concepts` | `DefinedBy` |
| `Describes` | `MJ: Entities`, `MJ: Entity Fields` | `MJ: Graph Concepts` | `DescribedBy` |
| `Measures` | `MJ: Queries`, `MJ: Entity Alternate Base Views` | `MJ: Graph Concepts` | `MeasuredBy` |
| `Implements` | `MJ: Actions`, `MJ: AI Skills`, `MJ: AI Agents` | `MJ: Graph Concepts` | `ImplementedBy` |
| `AuthoritativeFor` | `MJ: Content Sources`, `MJ: Content Items` | `MJ: Graph Concepts` | `HasAuthoritativeSource` |

- **Metadata Contract**: Enforced by [`metadata/graph-edge-type-endpoints/.graph-edge-type-endpoints.json`](../metadata/graph-edge-type-endpoints/.graph-edge-type-endpoints.json) and verified at test time by [`GraphEdgeTypeRegistry.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/GraphEdgeTypeRegistry.test.ts).
- **Runtime Enforcement**: `GraphEdgeEndpointAllows`, `GraphEngine.ValidateEdgeEndpoint`, `CanonGraphEngine.ValidateEdgeEndpoint`, and `MJGraphEdgeEntityServer` reject any stored edge whose `SourceEntityID` or `TargetEntityID` violates those endpoint rows (including legacy reversed `Concept → Artifact` edges).
- **Retired Inverse Type (`NarrowerThan`)**: In [`metadata/graph-edge-types/.graph-edge-types.json`](../metadata/graph-edge-types/.graph-edge-types.json), `NarrowerThan` is marked `AllowStored = false` and remains solely as the `InverseName` of `BroaderThan` (`broader → narrower`).

---

## 15. Post-Upgrade Edge-Flip & Retype Record Processes

Hosts upgrading from pre-MJ #6842 data ship two active, on-demand `FieldRules` Record Processes in [`metadata/record-processes/.graph-edge-maintenance.json`](../metadata/record-processes/.graph-edge-maintenance.json) to repair legacy stored edges:

1. **`Graph Edges: Flip Concept Edges to Artifact → Concept`** (`ID: 09318058-DFC8-4459-9A4F-B1B699870F56`):
   - **Scope Filter**: `EdgeType IN ('Defines', 'Describes', 'Measures', 'Implements') AND SourceEntity = 'MJ: Graph Concepts' AND TargetEntity <> 'MJ: Graph Concepts'`
   - **Field Rules**: Swaps `SourceEntityID` ↔ `TargetEntityID` and `SourceRecordID` ↔ `TargetRecordID` on every matching edge.
2. **`Graph Edges: Retype NarrowerThan as BroaderThan`** (`ID: 7C4D65BD-1FEB-47ED-9CF7-B75D72F28A0B`):
   - **Scope Filter**: `EdgeTypeID = '2AC4EAD6-1FF7-44FB-9C6C-BE13451FE40D'` (retired `NarrowerThan` type)
   - **Field Rules**: Swaps `SourceEntityID` ↔ `TargetEntityID` and `SourceRecordID` ↔ `TargetRecordID`, and sets `EdgeTypeID` to `'12797109-63C1-4581-BDB4-F1816020ACBF'` (`BroaderThan`).

### Host Upgrade Procedure

1. Run each process first with **`DryRun = true`** (via `RunRecordProcessAction` / `Run Record Process` or the Record Process Runner UX) to inspect the per-edge diff without writing.
2. Re-run with **`DryRun = false`** as a user holding the **`Graph: Approve Edges`** (`GRAPH_APPROVE_EDGES_AUTHORIZATION`) authorization, since re-pointing an `Approved` edge is a governed review decision enforced by `MJGraphEdgeEntityServer`.
3. Both scope filters select only unmigrated rows, so a second run is idempotent and matches zero edges.

---

## 16. Graph Links & Permission Boundaries (Slice 2.5 / D70)

`MJ: Graph Links` (`MJGraphLinkEntity`) attaches any MJ record to a graph via a polymorphic `(EntityID, RecordID)` pair decorated with `EntityField.EntityIDFieldName = 'EntityID'` in [`metadata/entities/.polymorphic-fk-entity-fields.json`](../metadata/entities/.polymorphic-fk-entity-fields.json). Graph links are pure organizational/context pointers (`Owns`, `Scope`, `References`, `Source`, `Other`) and have zero side effects on subgraph traversal, concept resolution, authority ranking, or `GraphStage` extraction.

- **Write Gate & Target-Record Validation (`MJGraphLinkEntityServer`)**:
  - Implemented in [`MJGraphLinkEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJGraphLinkEntityServer.server.ts).
  - Creating, updating (checking both previous and new `GraphID` on reparent), or deleting a link requires Owner/Admin or `Use` / `Approve` (`'Execute'`) on the target graph via `GraphPermissionProvider` (`EvaluateGraphLinkWriteAccess`).
  - Creating a link or modifying `EntityID` / `RecordID` verifies in a single caller-scoped read (`VerifyGraphLinkTargetReadable`) that the linked record exists and is readable by the caller (enforcing entity Read permissions, Read RLS filters, and PostRunView ACL hooks). Unauthorized graphs and missing/unreadable records fail closed with the identical neutral message (`GRAPH_LINK_ACCESS_DENIED_MESSAGE`).
  - Matching per-graph write and read permission checks across graphs, concepts, and edges shipped in Wave 3 (Section 17).
- **Read Isolation & Role Scope**:
  - Ordinary `UI` users are filtered by the `UI: Accessible Graph Links` RLS filter bound to `ReadRLSFilterID`, `UpdateRLSFilterID`, and `DeleteRLSFilterID` on `MJ: Graph Links` ([`metadata/row-level-security-filters/.graph-rls-filters.json`](../metadata/row-level-security-filters/.graph-rls-filters.json), [`metadata/entity-permissions/.canon-graph-permissions.json`](../metadata/entity-permissions/.canon-graph-permissions.json)), and Wave 3 enforces per-graph read isolation and unified `ResolveVisibility` across graphs, concepts, edges, and links (Section 17).
- **RLS Cache Invalidation (`MJGraphPermissionEntityServer` & `MJUserRoleEntityServer`)**:
  - Mutations to `MJ: Graph Permissions` ([`MJGraphPermissionEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJGraphPermissionEntityServer.server.ts)) and role membership changes on `MJ: User Roles` ([`MJUserRoleEntityServer.server.ts`](../packages/MJCoreEntitiesServer/src/custom/MJUserRoleEntityServer.server.ts)) invalidate `LocalCacheManager` RunView slots for `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edges`, and `MJ: Graph Links` (propagating across API replicas when backed by Redis pub/sub).
  - **Known invalidation boundaries**: this server hook does not cover direct `MJ: Users` (`Type`) or `MJ: Roles` (`Name`) edits (both consulted by the Owner/Admin RLS branch), out-of-band role/permission edits made outside the API process (such as `mj sync push` or direct SQL without Redis), or multi-node hosts deployed without Redis (single-node in-memory deployments clear local cache synchronously and have no peer nodes).

---

## 17. Unified Visibility, Concept Read Security & Search Scope Graph Lane (Wave 3 & Slice 4.1)

- **Unified Visibility (`ResolveVisibility` / D6 / U3)**:
  - `ResolveVisibility` in `@memberjunction/core` evaluates base entity read + RLS, field-level security, per-record permission rules (`ArtifactVisibilityRule`, `GraphConceptVisibilityRule`, `AIAgentVisibilityRule`, `AISkillVisibilityRule`, `QueryVisibilityRule`), derived-content provenance chains, and audience intersection across `SearchEngine`, `GraphEngine`, and `GraphConceptPostRunViewHook`.
  - **Legacy Approved Concepts with Null `ApprovalMode` (Finding 387)**: An `Approved` concept in an active Canon graph whose `ApprovalMode` is `NULL` (including concepts approved before D42 shipped) is treated as person-approved and published to readers with `Read` on the graph. Concepts stamped `ApprovalMode = 'Policy'` or `'AI Reviewer'` remain bound to their `SourcedFrom` documents' permissions unless the graph's `PublishNonHumanApprovals` flag is enabled (D31).
- **Graph Write, Delete & `PublishNonHumanApprovals` Governance (`MJGraphEntityServer`, A29 / A31 / D31)**:
  - Every update or delete of an existing `MJ: Graphs` row requires `Owner` or per-graph `Approve` permission on that graph across all save/delete paths (`Save`, `Delete`, `TransactionGroup`, `ReplayOnly`, and `SkipAsyncValidation`). A newly created graph grants `Approve` to its creator in the same transaction (and logs a warning when skipped on `TransactionGroup`, `ReplayOnly`, or non-transactional providers).
  - Changing `PublishNonHumanApprovals` additionally requires a direct person request (`ServerOperationScopeManager.IsInDirectClientCrud()`); agent runs (`RunAsServerWork`) and transaction-variable bindings on `Name`, `GraphTypeID`, `Status`, or `PublishNonHumanApprovals` are refused. External API-key callers running through client CRUD count as direct person requests (A29), and `ReplayOnly` saves enforce the same write and `PublishNonHumanApprovals` guards.
  - The per-provider transaction lock in `MJGraphEntityServer` serializes graph create and delete transactions on a shared provider instance so concurrent graph creates/deletes never interleave transactions; it does not lock unrelated entity writes.
- **Plain Reads, Record Changes & Saved Queries (`GraphConceptPostRunViewHook`, `GraphRecordChangesPostRunViewHook`, Finding 388)**:
  - Plain `RunView` and direct `Load` reads on `MJ: Graph Concepts` enforce `ResolveVisibility`, allow-list redaction, default-refuse probe filtering (A32), and parent-column scrubbing (`Parent` blanked for Redacted parents; both `Parent` and `ParentID` blanked for Hidden parents).
  - `MJ: Record Changes` enforces per-graph `Read`, concept provenance visibility, parent-name payload scrubbing, and concept-endpoint visibility on `MJ: Graph Edges` change rows (Finding 397).
  - **Saved Queries (`MJ: Queries`) over PostRunView-Protected Entities (Finding 401)**: `GenericDatabaseProvider` refuses `RunQuery` execution (with the neutral unavailable-query message) for any non-Owner, non-system caller whenever a saved query's declared entities or rendered SQL reference an entity registered via `RegisterPostRunViewProtectedEntity` (including `MJ: Graph Concepts`, `MJ: Record Changes`, and `MJ: Search Scope Graphs`). Draft queries are additionally screened by `ClientClauseScreen.AssertStatementReadsUnscopedEntityViews`. Callers should read those entities through `RunView` or `CanonGraphEngine` so provenance visibility and redaction apply.
- **Search Scope `Graph` Lane (`MJ: Search Scope Graphs`, Slice 4.1 / U4 / D8 / F10)**:
  - `GraphSearchProvider` declares `ConsumesLaneKinds = ['Graph']` and reads governed `MJ: Search Scope Graphs` rows by `GraphID` (ordered by `Priority`, honoring per-graph `MaxResults` and returning cap notes on `SearchResult.Notices`).
  - **Behavior change & host migration (Finding 410)**: Previously, `GraphSearchProvider` consumed `Entity` and external-index lanes and fell back to its configured `defaultGraphNames`. An existing non-global search scope that listed `GraphSearchProvider` with default graph names now reaches **no graph** (`Graphs = []`) until `MJ: Search Scope Graphs` rows are added. To migrate an existing scope, add one `MJ: Search Scope Graphs` row per graph it should search (with `Priority` and optional `MaxResults`); creating the first governed row automatically clears any legacy `graphNames` entry from `ScopeConfig` in the same transaction (`MJSearchScopeGraphEntityServer`) so deleting the last governed row later never resurrects legacy names.
  - `MJSearchScopeGraphEntityServer` restricts reads of `MJ: Search Scope Graphs` to callers who hold `Read` on the bound graph or `Manage` on the scope, and `SearchEngine.ExplainScope` / `ScopeDecisionJSON` omit unreadable bound graphs completely (marking readable inactive/deleted graphs as `Skipped` with a neutral reason) while filtering advisory `IndexBackedGraphs` across the caller and any `AudienceReaders`.

---

## 18. Wave 5: Promotion, Blind Reviews, Provisional Expiry, Replay & Contradiction Sweep

Wave 5 ([MJ #7167](https://github.com/MemberJunction/MJ/pull/7167), migration [`V202612040915__v6.3.x__Canon_Wave5_BlindSample_And_ProvisionalExpiry.sql`](../migrations/v6/V202612040915__v6.3.x__Canon_Wave5_BlindSample_And_ProvisionalExpiry.sql) + PostgreSQL twin) completes Rule 6 promotion governance, independent AI review with blind holdout sampling, Provisional expiry ratification, counterfactual replay verification, and post-approval contradiction sweeps.

### Proposal Ledger & Server-Only Field Guards

- Every proposer writes candidate changes through `RecordCanonProposal` ([`CanonProposalLedger.ts`](../packages/MJCoreEntities/src/graph/CanonProposalLedger.ts)) into `MJ: AI Agent Learning Cycle Proposals` (`MJAIAgentLearningCycleProposalEntity`) with exclusive-arc provenance rows in `MJ: AI Agent Learning Cycle Proposal Sources` (`MJAIAgentLearningCycleProposalSourceEntity`) and a non-waking review request in `MJ: AI Agent Requests` owned by the disabled `Canon Reviewer` agent (`CANON_REVIEWER_AGENT_NAME`).
- `MJAIAgentLearningCycleProposalEntityServer` ([`canonProposalServerGuards.ts`](../packages/MJCoreEntitiesServer/src/custom/canonProposalServerGuards.ts)) guards `ALL_PROPOSAL_SERVER_ONLY_FIELDS` — D29 scoring (`ImpactLevel`, `ImpactInputs`, `ConfidenceScore`, `ConfidenceInputs`), source-derived metadata (`ProposingModelID`, `SourceTrustCeiling`, `DistinctUserCount`), verification metrics, AI reviewer columns, and settlement columns (`ReviewByDate`, `PromotionRoute`, `HumanOverruleReason`) — against direct client writes.
- No proposer may target a `Deprecated` or `Rejected` concept (A43), and no proposer may write an `Approved` or `Applied` proposal directly through the ledger.

### Per-Graph Autonomy, D32 Hard Floors & Non-Human Promotion

- Per-graph autonomy lives in `MJ: Graph Decision Classes` (`MJGraphDecisionClassEntity`) with modes `'Review'`, `'Auto With Audit'`, and `'Auto'`. Any `(GraphID, DecisionClass)` without a row defaults to `'Review'`.
- **`EvaluateD32AutoApprovalBlock`** ([`CanonPromotionRouter.ts`](../packages/MJCoreEntities/src/graph/CanonPromotionRouter.ts)) enforces four D32 hard-floor auto-approval blocks — three unconditional regardless of decision-class settings, and a fourth blocked by default unless explicitly opted in:
  1. `'PolicyOrProcessConceptType'` — `Policy` and `Process` concepts (unconditional).
  2. `'ContradictsOrSupersedesApproved'` — anything contradicting or superseding an `Approved` concept (unconditional).
  3. `'UntrustedExternalSource'` — anything whose monotonic `SourceTrustCeiling` traces to `'Untrusted External'` (unconditional).
  4. `'ExternalAudienceGraph'` — any graph exposed to external readers, blocked unless a steward explicitly enables the `'Graph:ExternalAudience'` row in `MJ: Graph Decision Classes` (`AllowAutoApprovalForExternalAudience`).
- Authorized automatic promotion runs exclusively inside `ApplyAutomaticProposalPromotion` under `GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION` or `GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION`, verified from locked DB rows at the entity-server write boundary ([`canonAutoPromotionServerGuard.ts`](../packages/MJCoreEntitiesServer/src/custom/canonAutoPromotionServerGuard.ts)). Non-human approvals stamp `ApprovalMode = 'Policy'` or `'AI Reviewer'` (`ApprovedByUserID = null`) and remain bound to source-document permissions unless `PublishNonHumanApprovals` is explicitly enabled on the graph (D31).

### Independent AI Reviewer & Server-Only Blind Review Store (A50 / A52 / D33 / D41)

- Implemented in [`CanonProposalAIReviewer.ts`](../packages/AI/Agents/src/canon/CanonProposalAIReviewer.ts) using managed prompt `'Canon Proposal AI Review'` under dedicated cross-vendor configuration `'Canon Proposal Reviewer'`, calibrated per graph with counts-only cross-graph Bayesian shrinkage and per-graph overrule few-shot examples (`canon.aiReview.maxOverruleFewShotExamples = 8`, `canon.aiReview.maxCalibrationHistoryRows = 250`).
- **Distinct Reviewer Model Constraint**: `CK_AIAgentProposal_DistinctReviewerModel` on `__mj.AIAgentLearningCycleProposal` enforces `ProposingModelID <> AIReviewerModelID` whenever both are recorded (either column may be `NULL`), preventing a proposing model from reviewing its own proposal.
- **Retry & Failure State**: Migration V202612040915 adds `AIReviewAttemptCount` (default `0`), `AIReviewState` (`'Pending' | 'Retrying' | 'Completed' | 'Failed'`), and `AIReviewLastError` on `__mj.AIAgentLearningCycleProposal`, bounded by `canon.aiReview.maxReviewAttempts` (default `3`) so permanent failures stop blocking the queue and can be reset by an `Approve` steward via `ReviewCanonProposalsAction` (`ResetProposalID`).
- **Server-Only Blind Holdout Store (`MJ: AI Agent Proposal Blind Reviews`, `__mj.AIAgentProposalBlindReview`, `MJAIAgentProposalBlindReviewEntity`)**:
  - Sampled at `canon.aiReview.blindSampleRate` (default `0.10`). For blind-sampled proposals, `AIReviewerDecision`, `AIReviewerRationale`, `AIReviewerConfidence`, and the serialized brief recommendation (`RecommendationJSON`) are stored strictly in `__mj.AIAgentProposalBlindReview` and revealed onto the proposal ledger row (stamping `RevealedAt`) **only inside the human settlement transaction**.
  - Configured with `AllowCreateAPI = false`, `AllowUpdateAPI = false`, `AllowDeleteAPI = false`, zero role grants, no caching/tracking, and unconditional code-level refusals across `PreRunView`, `PostRunView`, single-record read checker, `MJAIAgentProposalBlindReviewEntityServer`, and `MJ: Record Changes` filtering ([`CanonProposalBlindSampleRedactor.ts`](../packages/MJCoreEntitiesServer/src/custom/CanonProposalBlindSampleRedactor.ts)). Even `Owner` stewards cannot read blind recommendations before settlement.
  - Blind-sampled proposals always route to a human reviewer (never auto-promoted, A51) and feed the D41 read-only autonomy upgrade advisor (`canon.autonomySuggestion.minDecisionCount = 50`, `canon.autonomySuggestion.minAgreementRate = 0.95`) and Steward Review Queue clustering ([`CanonReviewRequestClusterer.ts`](../packages/AI/Clustering/src/canon/CanonReviewRequestClusterer.ts), A53/A54).

### Provisional Status & Expiry Ratification (D28 / D61)

- `Provisional` concepts and edges are usable below `Approved`, explicitly labelled as unratified, and carry a `ReviewByDate` window controlled by Knowledge Hub settings `canon.provisional.reviewWindowDays` (default `30`) up to `canon.provisional.maxReviewWindowDays` (default `365`).
- `ProcessExpiredProvisionalProposals` ([`CanonProvisionalExpiry.ts`](../packages/MJCoreEntities/src/graph/CanonProvisionalExpiry.ts)) scans expired `Provisional` targets in starvation-proof pages (`canon.provisional.maxExpiredScanRows = 100`, `canon.provisional.maxExpiryPagesPerGraph = 100`) and raises proposals with `ProposalType = 'Ratify Provisional Item'` and `SamplerStrategy = 'Provisional Expiry'` (added to the ledger CHECK constraints in migration V202612040915):
  - **Approve** → ratifies the concept or edge to `'Approved'`.
  - **Extend Provisional** → sets a new future `ReviewByDate`, capped per item by `canon.provisional.maxExtensions` (default `2`, [`CanonProvisionalExtensions.ts`](../packages/MJCoreEntities/src/graph/CanonProvisionalExtensions.ts)).
  - **Reject** → retires the expired item (`'Deprecated'` for concepts, `'Rejected'` for edges).

### Counterfactual Replay Verification (D34)

- Implemented in [`CanonReplayVerifier.ts`](../packages/AI/Agents/src/canon/CanonReplayVerifier.ts) and [`CanonReplayTrialLoader.ts`](../packages/AI/Agents/src/canon/CanonReplayTrialLoader.ts) with managed prompts `'Canon Replay Responder'` and `'Canon Replay Pairwise Judge'` (invocable on demand via `ReviewCanonProposalsAction` with `RunCounterfactualReplay = true`).
- Replays historical trials WITH and WITHOUT the candidate concept using a pinned responder model, then judges every trial twice (`AB` and `BA` presentation orders) with a **cross-vendor** judge (`JudgeVendor !== ResponderVendor` and `!== ProposingModelVendor`). Only order-consistent victories (`AB='A' && BA='B'`) count as wins; position flips count as ties.
- Persists `VerificationMethod = 'Counterfactual Replay'`, `ReplayTrialsCount`, `ReplayWinsCount`, `ReplayLossesCount`, `ReplayWinDelta`, and run-ID-only `VerificationEvidence` JSON (no private chat text or raw judge rationales, A65/A66), bounded by `canon.replay.defaultTrials` (`10`), `canon.replay.maxTrials` (`50`), `canon.replay.scanFactor` (`10`), and `canon.replay.maxTurnsPerConversation` (`20`).

### Post-Approval Contradiction Sweep (D37 / D63 / A67 / A69)

- Implemented in [`CanonContradictionSweep.ts`](../packages/ContentPipeline/engine/src/graph/CanonContradictionSweep.ts) and exposed through the `Sweep Canon Contradictions` action ([`sweep-canon-contradictions.action.ts`](../packages/Actions/ContentAutotag/src/generic/sweep-canon-contradictions.action.ts)) using managed prompt `'Graph Contradiction Detection'` (default AI configuration `'Canon Extraction Strong'`).
- Searches top-K vector neighbors per `Approved` concept in Canon's D64 embedding space (avoiding O(N²) all-pairs; settings `canon.contradictionSweep.topK = 8`, `minSimilarity = 0.40`, `overfetchFactor = 2`), skips non-overlapping `EffectiveFrom`/`EffectiveTo` ranges, and enforces hard USD spend ceilings (`canon.contradictionSweep.maxCostUSD = 2.00` per graph, `canon.contradictionSweep.maxTotalCostUSD = 10.00` per run, fail-closed on unknown cost per A2).
- Confirmed contradictions create a `Proposed` `Contradicts` edge, a `'Resolve Graph Contradiction'` ledger proposal (always human-reviewed under D32), and a `'Graph Contradiction Sweep'` `MJ: Audit Logs` summary. Previously `Rejected` `Contradicts` edges are never deleted — they re-open to `Proposed` in place only when judge-visible fields of either concept change (A67), and contradiction proposal/edge text is redacted for callers who cannot read both endpoints (A69).
- Wave 5 ships actions **`Review Canon Proposals`** (`ReviewCanonProposalsAction`) and **`Sweep Canon Contradictions`**, plus three scheduled jobs — `Canon Proposal AI Review`, `Canon Provisional Expiry Ratification`, and `Canon Contradiction Sweep` — all **`Disabled`** by default.

---

## 19. Wave 6: Concept Profiles, Learning Cycles, D46 Governing Policy Hook & Usage `Measures`

Wave 6 ([MJ #7223](https://github.com/MemberJunction/MJ/pull/7223)) adds evidence-backed concept profile drafting, offline learning & verification workflows, pre-action advisory policy context (D46), and usage-driven `Measures` edge proposals.

### Concept Profiles (`CanonConceptProfileBuilder`, Slice 6.2 / D23)

- Implemented in [`CanonConceptProfileBuilder.ts`](../packages/ContentPipeline/engine/src/graph/CanonConceptProfileBuilder.ts) (`@memberjunction/content-pipeline`).
- Selects the most-connected `Approved` concepts in a Canon graph (`MaxConcepts` default `10`, `MaxFactsPerConcept` default `12`), gathers their visible `SourcedFrom` `MJ: Content Item Chunks` under per-graph `Read` + `ResolveVisibility` (including optional `AudienceReaders`), and validates every synthesized fact fail-closed via `ValidateGroundedProfileFacts` so any ungrounded or hidden-chunk fact is dropped.
- Every surviving fact carries a clickable deep-link citation token formatted by `FormatChunkCitationToken`: `[[MJ: Content Item Chunks|<ID>|<Name> #<Sequence>]]`.
- Writes deduplicated `'Update Concept Profile'` proposals through `RecordCanonProposal` and **never** mutates `MJ: Graph Concepts` `Specification` directly.

### Learning Cycles, Dreaming, Harness Refiner & Verification Router (Slice 6.3 / D27)

- **Offline Dreaming Cycles ([`CanonDreamingCycleService.ts`](../packages/AI/Agents/src/learning/CanonDreamingCycleService.ts))**: Recombines `'Distant Note Pair'`, `'Graph Bridge Walk'`, and `'Failed Run Cluster'` samples through a synthesizer and cold falsifier (`MinGateProbability = 0.6`), enforcing `canon.learning.maxDreamCycleCostUSD` (default `$1.00`) with A2 unknown-cost fail-closed termination. Ships **OFF** (`canon.learning.dreamingEnabled = false`).
- **Harness Refiner ([`CanonHarnessRefinerService.ts`](../packages/AI/Agents/src/learning/CanonHarnessRefinerService.ts))**: Executes the 4-stage `Propose → Probe → Compose → Reflect` loop using `(TargetAgentID, ProblemKey)` self-improvement memory, position-debiased blind A/B + B/A probes (`MinObservedEffect = 0.1`), model-fingerprint re-verification (`SupersedesProposalID`), and ledger write-back (`ObservedEffect`, `EffectMetric`, `EvaluationContext`; `'Awaiting Approval'`, or `'Draft'` when D61 source backing is missing — never auto-applied). Ships **OFF** (`canon.learning.harnessRefinerEnabled = false`).
- **Verification Router & Monotonic Trust Ceiling ([`CanonVerificationRouter.ts`](../packages/AI/Agents/src/learning/CanonVerificationRouter.ts))**:
  - Computes the monotonic minimum `SourceTrustCeiling` across all backing sources (`'Untrusted External'` < `'Provisional User'` < `'Verified Active'` < `'Approved Canon'`). Anything whose effective ceiling is `'Untrusted External'` is capped strictly at `'Provisional'` and can never rise to `'Approved'`.
  - Routes proposals to `'Counterfactual Replay'`, read-only `'Query Check'`, `'Hybrid'`, or `'Manual Only'`, and drafts `Pending` (`IsCanonical = false`) `MJ: AI Skills` records via `'Draft Skill'` ledger proposals without auto-activating them.
  - In-flight agent memory search (`MJ: AI Agents` `AllowInFlightMemorySearch`) ships `false` by default (D27).

### D46 Pre-Action Governing Policy Hook (Slice 6.3 / D46)

- Implemented in [`CanonD46GoverningPolicyHook.ts`](../packages/AI/Agents/src/hooks/CanonD46GoverningPolicyHook.ts) as a `'BeforeAction'` agent middleware hook.
- **Ships switched OFF**: requires `canon.action.governingPoliciesEnabled = true` in Knowledge Hub `MJ: Application Settings`.
- When enabled, resolves effective `Approved` `Policy` concepts linked by an `Approved` `Governs` edge (`MJ: Graph Concepts` → `MJ: Actions`) to the action about to run, enforces per-graph `Use` and `ResolveVisibility` across caller and `AudienceReaders` (omitting both `Hidden` and `Redacted` policies completely), and injects an advisory context block with D11 citations (`[[MJ: Graph Concepts|ID|Name]]`) under action context key `governingPolicies`.
- Strictly **shown, never enforced**: the hook never blocks action execution or routes an action for approval (`Blocked: false`).

### Usage-Driven `Measures` Edge Proposals (`CanonUsageMeasuresProposer`, Slice 6.4 / D2)

- Implemented in [`CanonUsageMeasuresProposer.ts`](../packages/ContentPipeline/engine/src/graph/CanonUsageMeasuresProposer.ts) (`@memberjunction/content-pipeline`).
- Combines frequent query execution telemetry (`MJ: Audit Logs` and caller observations; `MinRunCount` default `3`, `LookbackDays` default `30`) and `Approved` `MJ: Queries` linked to entities via `MJ: Query Entities`, matches those entities to visible `Approved` concepts in the target Canon graph, and proposes `Measures` edges in canonical D2 **`MJ: Queries` → `MJ: Graph Concepts`** direction through `RecordCanonProposal`.
- Deduplicates strictly by run-count-independent `(GraphID, QueryID, ConceptID, 'Measures')` identity via `BuildUsageMeasuresProblemKey` and `ComputeCanonProposalClaimHash` (checking existing `Measures` edges, open ledger proposals, and rejected claim hashes) so running a query N times produces at most one proposal.

---

## 20. Wave 7: Scorecards, Extraction Evals, Retrospectives, D38 Lazy Load & D75 Demo Metadata

Wave 7 ([MJ #7191](https://github.com/MemberJunction/MJ/pull/7191) unified Waves 6–8 schema [`V202612041015__v6.3.x__Canon_Waves6_to_8_Schema.sql`](../migrations/v6/V202612041015__v6.3.x__Canon_Waves6_to_8_Schema.sql) + PG twin; [MJ #7231](https://github.com/MemberJunction/MJ/pull/7231) implementation) ships persisted extraction evaluations, per-graph Canon health scorecards, D36 usage retrospectives, D38 lazy per-graph loading at 250K/2M scale, and optional D75 demonstration metadata.

### Extraction Evaluation Persistence (Slice 7.1 / A55 / A59 / A63 / A68 / D49 / D59 / D69 / D73)

- **Tables**:
  - `MJ: Graph Extraction Evaluation Runs` (`__mj.GraphExtractionEvaluationRun`, `MJGraphExtractionEvaluationRunEntity`, index `IX_GraphExtEvalRun_Corpus_Tier_StartedAt`) — records requested config (`AIConfigurationID`, `PromptID`, `PromptHash`, `EffortLevel`), `Tier` (`'Strong' | 'Draft' | 'Replay'` with `CK_GraphExtEvalRun_ReplayNoQuality` forcing `CountsTowardQuality = 0` for `'Replay'`), strict concept/edge precision/recall/F1, D73 `NameMatchedTypeDiffersCount`, and D49/D69 judged precision + human audit columns (`AuditRequestID`, `JudgedSampleSize`, `JudgedPrecision`, `HumanJudgedPrecision`, `HumanJudgeAgreement`, `JudgedHumanVerified`).
  - `MJ: Graph Extraction Evaluation Items` (`__mj.GraphExtractionEvaluationItem`, `MJGraphExtractionEvaluationItemEntity`, indexes `IX_GraphExtEvalItem_Run_Kind_Outcome` and `IX_GraphExtEvalItem_Run_Doc`) — per-item gold recall and D49 judged-sample outcomes (`Found`, `Missed`, `Name Matched Type Differs`, `Judged Supported`, `Judged Unsupported`) plus optional `HumanVerdict` (`Supported`, `Unsupported`, `Uncertain`) and `PromptRunID` (`ON DELETE SET NULL`).
- **A68 Prompt-Run Attribution (No `AIModelID` Column)**: Per sponsor directive A68, `__mj.GraphExtractionEvaluationRun` intentionally omits `AIModelID`. Per-call executed model, vendor, token, cost, and timing facts live on `MJ: AI Prompt Runs`, every prompt run ID is recorded in run `Details`, and `ComputeExtractionEvalTotalsFromPromptRuns` ([`ExtractionEvaluationPersistence.ts`](../packages/ContentPipeline/engine/src/evaluation/gold-set/ExtractionEvaluationPersistence.ts)) computes `ModelCallCount`, `TotalCostUSD`, and `CostUnknown` strictly from those prompt runs (A2: unknown cost sets `CostUnknown = true` and `TotalCostUSD = null`, never `$0`).

### Per-Graph Health Scorecards & D50 Measures (Slice 7.1 / U6 / A55–A57 / A62 / D50 / D67)

- **Tables**:
  - `MJ: Graph Scorecard Runs` (`__mj.GraphScorecardRun`, `MJGraphScorecardRunEntity`, `GraphID NOT NULL`, index `IX_GraphScorecardRun_Graph_StartedAt`) — captures per-graph operational counts (`StaleApprovalCount`, `UnusedMemberCount`, `RejectedProposalCount`, `OpenContradictionCount`, `GapAlertCount`, `NearDuplicateGroupCount`, `PolicyReversalCount`), `OverallHealth` (`'Green' | 'Yellow' | 'Red'`), `WindowDays`, `ReportJSON`, and `SummaryMarkdown`.
  - `MJ: Graph Scorecard Measures` (`__mj.GraphScorecardMeasure`, `MJGraphScorecardMeasureEntity`, `UQ_GraphScorecardMeasure_Run_Name_Group`) — typed child rows for D50, D51, and D47 measures (`MeasureName`, `MeasureGroup`, `Unit`, `MeasuredValue`, `TargetValue`, `TargetOperator`, `TargetMet`, `HoldsMerge`, `SampleSize`, `Details`).
- **Services, Actions & Jobs**:
  - `RunCanonScorecardForGraph` ([`canon-scorecard.service.ts`](../packages/Actions/CoreActions/src/custom/data/canon-scorecard.service.ts)) and **`Run Canon Scorecard`** (`RunCanonScorecardAction`) persist per-graph scorecards, compare latest vs. prior extraction evaluation runs, surface read-only D67 near-duplicate concept candidate groups via [`CanonNearDuplicateConceptFinder.ts`](../packages/AI/Clustering/src/canon/CanonNearDuplicateConceptFinder.ts) (`MergedCount === 0`), evaluate D47 prompt-synonym comparisons (`canon.contextResolver.includeSynonymsInPrompt`, default `true`; [`CanonSynonymsComparison.ts`](../packages/AI/Agents/src/canon/CanonSynonymsComparison.ts)), and compute read-time fleet summaries strictly across caller-readable graphs (A56).
  - **`Run Canon Workflow Health`** (`RunCanonWorkflowHealthAction`, [`canon-workflow-health.service.ts`](../packages/Actions/CoreActions/src/custom/data/canon-workflow-health.service.ts)) inspects embedding configuration, scheduled job status, open contradictions, stuck proposals, expired provisional items, and gap alert volume.
  - Scheduled jobs `Canon Scorecard` and `Canon Workflow Health` both ship **`Disabled`**.
- **System-Written Evidence Guards (A55 / A62)**: [`GraphWave7EvidenceGuards.server.ts`](../packages/MJCoreEntitiesServer/src/custom/GraphWave7EvidenceGuards.server.ts) and [`GraphWave7EvidenceReadSecurityHooks.ts`](../packages/MJCoreEntitiesServer/src/custom/GraphWave7EvidenceReadSecurityHooks.ts) block all direct client CRUD on all four Wave 7 evidence tables (permitting server writes only under `GRAPH_SCORECARD_WRITE_OPERATION` / `GRAPH_EXTRACTION_EVAL_WRITE_OPERATION`), enforce per-graph `Read` across reads and `MJ: Record Changes`, and enforce A62 on `MJGraphScorecardRunEntityServer` (`ExtractionEvaluationRunID` must point to a run whose `GraphID` is `null` or equals the scorecard's `GraphID`).

### D36 Usage-Driven Retrospectives (Slice 7.2 / D36)

- Implemented in [`CanonRetrospectiveProposer.ts`](../packages/AI/Agents/src/canon/CanonRetrospectiveProposer.ts) and exposed via **`Propose Canon Retrospectives`** (`ProposeCanonRetrospectivesAction`).
- **Ships switched OFF**: gated by `canon.retrospective.enabled = false` (writes zero rows when disabled).
- Covers all three D36 cases through `RecordCanonProposal` (ledger rows only — held as `'Draft'` by D61 when no qualifying sources are attached; never `'Approved'` or `'Applied'`):
  1. **Retrieved but never cited** (`MinRetrievedWithoutCitation = 3` default) → `'Revise Concept'` rewrite proposal.
  2. **Cited and then corrected** → `'Revise Concept'` revision proposal citing run/context IDs only (never raw conversation text, A65).
  3. **Repeated unanswered gap-alert clusters** (`MinGapClusterSize = 2` default) → `'Create Canon Concept'` proposal linking gap-alert audit log IDs.

### D38 Lazy Per-Graph Loading & Scale Indexes (Slice 7.3 / D38 / A74)

- **`GraphEngine.Config()` Loads Metadata Only (A74)**: `GraphEngine` no longer eagerly loads every concept of every graph into memory at startup. Per-graph concepts load on demand via `GraphEngine.EnsureGraphConceptsLoaded` and `GraphEngine.EnsureGraphsConceptsLoaded` (with `GraphEngine.IsGraphLoaded`, `GraphEngine.LoadedGraphIDs`, `GraphEngine.ConceptsForGraph`, and `GraphEngine.UnloadGraph` for cache inspection/eviction, plus keyset-paged stored edge queries).
- **Composite Lookup Indexes (V202612041015)**: Adds `IX_GraphEdge_Graph_Status_Source` on `(GraphID, Status, SourceEntityID, SourceRecordID)` and `IX_GraphEdge_Graph_Status_Target` on `(GraphID, Status, TargetEntityID, TargetRecordID)` (intentionally omitting wide SQL INCLUDE payload columns per S5/S18).
- **D38 Scale & Lazy-Load Proof**: Verified at 250,000 concepts and 2,000,000 edges (a benchmark target, not a hardcoded maximum; `< 1s` p95 context, `< 30s` first load) in [`GraphEngine.d38-load.test.ts`](../packages/MJCoreEntities/src/__tests__/graph/GraphEngine.d38-load.test.ts), while integration test **IT227** verifies lazy per-graph loading semantics against a live database.

### D75 Optional Golden Demonstration Metadata (Slice 7.4 / D51 / D75)

- Maintained strictly outside core `metadata/` under [`metadata-optional/canon-eval-demo/`](../metadata-optional/canon-eval-demo/README.md) so no default install or release migration ships demonstration data.
- Opt-in push command: `mj sync push --dir metadata-optional/canon-eval-demo`. This pushes the `CWRS Wildlife Rescue Canon` graph and four `MJ: Content Sources` covering all four D61 source kinds (`'OrganizingPolicy'`, `'ProcessDocumentation'`, `'EmployeeStatement'`, `'ReferenceDocumentation'`). The directory also ships the demonstration documents and the 60-question D51 answer-evaluation file (`documents/drafted-questions-v1.json`, 30 questions for `MJ Canon` + 30 for `CWRS Wildlife Rescue Canon`), with CC BY-SA 4.0 provenance enforced by **ValidateDemoDocumentProvenance** in [`canon-demo-provenance.validator.ts`](../packages/TestingFramework/integration-test-suite/src/checks/canon-demo-provenance.validator.ts).

---

## 21. Wave 8: Taxonomy/Bundle/Ossie Importers, Metric Triggers & Skip Bridge

Wave 8 ([MJ #7234](https://github.com/MemberJunction/MJ/pull/7234)) delivers standardized external taxonomy & semantic-model ingestion, automated Canon metric threshold triggers, and the unified Skip Client / Skip-Brain Canon Context Resolver bridge.

### General Importer Interface: SKOS, Portable Bundles & Apache Ossie `0.1.1` (Slices 8.1 & 8.4 / D48 / A72 / MJ #6811)

- **Shared Contract & Ledger Runner ([`CanonTaxonomyImporter.ts`](../packages/MJCoreEntities/src/graph/importers/CanonTaxonomyImporter.ts))**:
  - Every importer implements `ICanonTaxonomyImporter` (`ParseAndValidate`) and runs through `RunCanonTaxonomyImport`.
  - Enforces `MAX_CANON_IMPORT_PAYLOAD_BYTES` (5 MiB), **dry run by default** (`DryRun = true`), caller `Use` permission on the target graph (A36), `MJ: Graph Edge Type Endpoints` validation, format- and batch-independent `ClaimHash` D68 rejection suppression, and server-scoped `'Awaiting Approval'` ledger entries proposing `Proposed` concepts/edges (`GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION`, `SamplerStrategy = 'Taxonomy Import'`). No importer ever writes an `Approved` concept or edge directly, and provider-only `AllowStored = false` edge types are skipped (A72).
- **Three Built-In Importers**:
  1. **W3C SKOS (`SkosCanonImporter`, [`SkosCanonImporter.ts`](../packages/MJCoreEntities/src/graph/importers/SkosCanonImporter.ts))**: Format `'SKOS'`, spec `'W3C-SKOS-2009'`. Parses SKOS JSON-LD and RDF/XML; maps `skos:broader`/`skos:narrower` to stored `BroaderThan` and `skos:related` to `RelatedTo`.
  2. **Portable Canon Bundles (`ExportCanonGraphBundle` & `CanonBundleImporter`, [`CanonPortableBundle.ts`](../packages/MJCoreEntities/src/graph/importers/CanonPortableBundle.ts))**: Format `'MJ-Canon-Bundle'`, schema `'1.0.0'`. Export enforces graph `Read` + caller visibility (`GraphEngine.FilterNodesForUser`), omitting hidden concepts/edges and exporting provenance pointers only (never raw source document text). Import writes `'Awaiting Approval'` ledger entries (proposing `Proposed` concepts/edges) only.
  3. **Apache Ossie `0.1.1` (`ApacheOssieCanonImporter`, [`ApacheOssieCanonImporter.ts`](../packages/MJCoreEntities/src/graph/importers/ApacheOssieCanonImporter.ts))**: Format `'Apache-Ossie'`, pinned strictly to spec version `'0.1.1'`. Import-only (export deferred to MJ #7034 per D48); validates with strict Zod schemas and maps datasets, fields, relationships, and metrics into proposed Canon concepts and edges.
- **Actions**: **`Import Canon Taxonomy`** (`ImportCanonTaxonomyAction`, `DryRun = true` default) and **`Export Canon Bundle`** (`ExportCanonBundleAction`, `IncludeProvisional = false` default).

### Canon Metric Threshold Triggers (Slice 8.2 / A55 / A56 / A60 / A61 / A73 / S10 / S13 / S19)

- **Tables (V202612041015)**:
  - `MJ: Graph Metric Triggers` (`__mj.GraphMetricTrigger`, `MJGraphMetricTriggerEntity`, `UQ_GraphMetricTrigger_Concept_Name`, `IX_GraphMetricTrigger_Graph_Active`) — pure configuration table defining `GraphConceptID`, optional `QueryID`, required `RunAsUserID`, `ValueFieldName`, `ComparisonOperator` (`Greater Than`, `Greater Than Or Equal`, `Less Than`, `Less Than Or Equal`, `Equal`, `Not Equal`, `Outside Range`, `Inside Range`), `ThresholdValue`, optional `UpperThresholdValue`, `Severity` (`Info`, `Warning`, `Critical`), `CooldownMinutes` (default `60`), `IsActive`, and optional `ActionID` / `NotifyUserID` / `NotifyRoleID` / `QueryParameters`.
  - `MJ: Graph Metric Trigger Events` (`__mj.GraphMetricTriggerEvent`, `MJGraphMetricTriggerEventEntity`, `IX_GraphMetricTrigEvt_Trigger_Time`, `IX_GraphMetricTrigEvt_Graph_Status`) — transition log (`EventType`: `'Breached' | 'Recovered' | 'Error'`; `Status`: `'Open' | 'Acknowledged' | 'Resolved'`). `CK_GraphMetricTrigEvt_EventStatus` guarantees that `Recovered` and `Error` events **always** have `Status = 'Resolved'`, and filtered unique index `UX_GraphMetricTrigEvt_OpenBreach` (`ON GraphMetricTriggerEvent (MetricTriggerID) WHERE EventType = 'Breached' AND Status IN ('Open', 'Acknowledged')`) guarantees at most one unresolved breach per trigger.
- **Server Guards & A60 Remote Operation ([`GraphMetricTriggerGuards.server.ts`](../packages/MJCoreEntitiesServer/src/custom/GraphMetricTriggerGuards.server.ts), [`GraphMetricTriggerOperations.ts`](../packages/MJCoreEntities/src/graph/GraphMetricTriggerOperations.ts))**:
  - `MJGraphMetricTriggerEntityServer` always derives `GraphID` server-side from `GraphConceptID` (A61), refuses moving `GraphID` or `GraphConceptID` after creation (`GRAPH_TRIGGER_IMMUTABLE_SCOPE_ERROR`, A73), enforces graph `Approve` (or Owner), enforces PostgreSQL case-insensitive `(GraphConceptID, LOWER(Name))` uniqueness, and prevents non-Owner `RunAsUserID` privilege escalation (S10).
  - `MJGraphMetricTriggerEventEntityServer` is system-written only (`AllowCreateAPI = false`, `AllowUpdateAPI = false`, `AllowDeleteAPI = false`, `GRAPH_METRIC_TRIGGER_WRITE_EVENT_OPERATION`, A55).
  - Human acknowledgement and resolution go exclusively through Remote Operation **`Graph.AcknowledgeMetricTriggerEvent`** (`GraphAcknowledgeMetricTriggerEventOperation` / `GraphAcknowledgeMetricTriggerEventServerOperation`, A60), verifying graph `Approve` (or Owner) and stamping `AcknowledgedByUserID` and `AcknowledgedAt` server-side.
- **Sweep Service, Action & Job**: [`canon-metric-trigger.service.ts`](../packages/Actions/CoreActions/src/custom/data/canon-metric-trigger.service.ts) resolves explicit `QueryID` or the concept's approved `Measures` edge query, runs the query strictly as `RunAsUserID` (never escalating to system user), respects `CooldownMinutes`, resolves open breaches on `Recovered`, and isolates per-graph/per-trigger failures. Exposed via **`Evaluate Canon Metric Triggers`** (`EvaluateCanonMetricTriggersAction`) and scheduled job `Canon Metric Triggers` (**`Disabled`** by default).

### Skip Client & Skip-Brain Context Resolver Bridge (Slice 8.3 / D40 / D50)

- Implemented in [`CanonSkipBridge.ts`](../packages/AI/Agents/src/canon/CanonSkipBridge.ts) (`@memberjunction/ai-agents`), routing Skip strictly through the unified context resolver ([`CanonContextResolver.ts`](../packages/AI/Agents/src/canon/CanonContextResolver.ts)) so Skip inherits per-graph `Use` enforcement (A36), visibility & shared-room audience filtering, run-level budget caps, and `MJ: AI Agent Context Items` telemetry.
- Returns explicit resolution status values (`Matched`, `NO_MATCH`, `AMBIGUOUS_CONCEPT` with structured disambiguation candidates, and `ACCESS_DENIED` when the caller lacks `Use` on the requested graph).
- Labels every returned concept explicitly with its canonical status tag — `[Approved Canon]`, `[Provisional Canon — Unratified]`, or `[Proposed — Not Canon]` — so Skip-Brain never cites an unapproved concept as Approved Canon (D50 Measure 3).

---

## 22. Dual-Database Parity & PostgreSQL FLS View Fix

- **SQL Server ↔ PostgreSQL 16+ Parity (D25 / D26 / D71)**: Every Canon T-SQL migration in `migrations/v6/` (V202611301600, V202612011300, V202612020415, V202612040915, V202612041015) ships with a verified PostgreSQL 16+ twin in `migrations-pg/v6/*.pg.sql`, proven on clean fresh builds with zero CodeGen drift. Canon requires PostgreSQL 16 or later (for native `pg_input_is_valid`); on older PostgreSQL servers, graph building refuses clearly rather than silently falling back.
- **PostgreSQL Field-Level Security View Parity Fix ([MJ #7228](https://github.com/MemberJunction/MJ/pull/7228))**:
  - Companion migration [`V202612041030__v6.3.x__PG_Recreate_vwEntities_And_vwEntityFields_FLS.pg-only.sql`](../migrations-pg/v6/V202612041030__v6.3.x__PG_Recreate_vwEntities_And_vwEntityFields_FLS.pg-only.sql) recreated `__mj."vwEntities"` and `__mj."vwEntityFields"` in place (appending columns at the end via `CREATE OR REPLACE VIEW`) to restore `EnableFieldLevelSecurity` on `vwEntities` plus `RelatedEntityFilter` and `RelatedEntityOrderBy` on `vwEntityFields`, re-seeded the 5 missing `EntityField` metadata rows (those three plus `ExternalDataSourceID` and `ExternalObjectName`, which were already on `vwEntities`), and updated PostgreSQL `spCreateEntity` / `spUpdateEntity` so Field-Level Security behaves identically on PostgreSQL and SQL Server.
  - Verified on both databases by cross-DB integration test **IT226** (`fls-cross-db-enforcement`, checks **FLSX1**–**FLSX3** in [`fls-cross-db-enforcement.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/fls-cross-db-enforcement.checks.ts)) alongside Canon suites **IT198**–**IT215** and **IT221**–**IT228**.

---

## 23. Safe-by-Default Configuration & Enablement Playbook

Every autonomous, background, or prompt-replacing Canon capability across Waves 0–8 ships **switched OFF** so no autonomous, background, or prompt-changing behavior activates on upgrade until an administrator explicitly enables each capability (see Section 17 Finding 410 for the one search-scope `MJ: Search Scope Graphs` migration note and Section 20 for D38 lazy concept loading):

| Capability | Setting / Column / Job | Shipped Default | How to Enable Safely |
|---|---|---|---|
| **Per-Graph Decision Class Autonomy** (D30/D41) | `MJ: Graph Decision Classes` (`Mode`) | Absent → `'Review'` (human required) | After reviewing blind-sample human-AI agreement (`> 95%` over `>= 50` decisions), a person with graph `Approve` (or Owner) updates a non-D32 class to `'Auto With Audit'` or `'Auto'`. |
| **Publish Non-Human Approvals** (D31) | `MJ: Graphs` (`PublishNonHumanApprovals`) | `false` | Direct human CRUD only (`Approve` or Owner) on graphs where policy/AI approvals should publish beyond source-document ACLs. |
| **Stale Approved Members** (D20) | `MJ: Graphs` (`StaleMemberPolicy`) | `'Hide'` | Optionally set `'Show With Warning'` per graph as a ceiling (callers may only be stricter). |
| **Unified Context Resolver Routing** (U5) | Knowledge Hub `canon.contextResolver.enabled` (env `process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED`) | `false` | Set `true` after configuring D64 embeddings and comparing prompt budgets (`MaxTotalItems = 25`, `MaxTotalChars = 24000`, `canon.contextResolver.includeSynonymsInPrompt = true`). |
| **D34 Random Holdout** | Knowledge Hub `canon.randomHoldout.enabled` / `canon.randomHoldout.rate` | `false` / `0.0` | Set `enabled = true` and a fractional rate in `(0, 1)` to measure class-level lift (human-approved `Policy` concepts are never withheld). |
| **D46 Pre-Action Governing Policies** | Knowledge Hub `canon.action.governingPoliciesEnabled` | `false` | Set `true` to inject visible approved `Policy` concepts linked by approved `Governs` edges before action execution (advisory only, never blocks). |
| **Offline Dreaming Cycles** (D27) | Knowledge Hub `canon.learning.dreamingEnabled` / `canon.learning.maxDreamCycleCostUSD` | `false` / `1.0` | Set `enabled = true` with an explicit USD ceiling (`maxDreamCycleCostUSD`). |
| **Harness Refiner Loop** (D27) | Knowledge Hub `canon.learning.harnessRefinerEnabled` | `false` | Set `true` to enable offline `Propose → Probe → Compose → Reflect` proposals (`'Awaiting Approval'`, or `'Draft'` when D61 backing is missing — never auto-applied). |
| **In-Flight Agent Memory Search** (D27) | `MJ: AI Agents` (`AllowInFlightMemorySearch`) | `false` | Enable selectively per agent record. |
| **D36 Usage Retrospective Proposals** | Knowledge Hub `canon.retrospective.enabled` | `false` | Set `true` before running `Propose Canon Retrospectives`. |
| **Wave 0.2 Baseline Off-Switch Catalog** | [`metadata/application-settings/.canon-autonomy-settings.json`](../metadata/application-settings/.canon-autonomy-settings.json) (`canon.autonomy.*`) | All 7 `'false'` | Seeded baseline off-switches retained for host auditability alongside the live runtime keys above. |
| **Scheduled Background Jobs (6 jobs)** | `Canon Proposal AI Review`, `Canon Provisional Expiry Ratification`, `Canon Contradiction Sweep`, `Canon Scorecard`, `Canon Workflow Health`, `Canon Metric Triggers` | All `Status = 'Disabled'` | Verify cost caps (`canon.contradictionSweep.maxCostUSD`, `maxTotalCostUSD`), D64 embedding config, and `RunAsUserID` triggers, then set `Status = 'Active'` per job. |
| **Taxonomy / Bundle / Ossie Importers & Domain Proposer** | `Import Canon Taxonomy` (`DryRun`), `Propose Canon Domains` (`DryRun`) | `DryRun = true` | Inspect dry-run report first, then run with `DryRun = false` to write `'Awaiting Approval'` ledger entries (proposing `Proposed` concepts/edges) for steward review. |
| **Content Pipeline Graph Overlay** | `MJ: Content Sources` (`Configuration.GraphOverlay.EnableGraphOverlay`) | `false` (off) | Configure D64 `canon.embedding.vectorIndexId` and an extraction `AIConfigurationID`, then enable per source with `ConceptTaxonomyMode = 'propose-only'` and a `MaxCostPerRunUSD` ceiling. |

### Recommended Host Rollout Sequence

1. **Configure Canon's single D64 embedding space**: Point Knowledge Hub `canon.embedding.vectorIndexId` to a writable `MJ: Vector Indexes` row backed by `canon.embedding.promptName` (`'Canon Embedding'`).
2. **Start with one source in `propose-only` mode**: Enable `GraphOverlay` on one `MJ: Content Sources` row targeting a Canon graph with a conservative `MaxCostPerRunUSD`, and settle resulting proposals in the Steward Review Queue.
3. **Run manual verification before scheduling**: Execute `Run Canon Scorecard`, `Run Canon Workflow Health`, `Review Canon Proposals`, and `Evaluate Canon Metric Triggers` on demand to confirm permissions, cost telemetry, and visibility boundaries.
4. **Enable scheduled jobs and autonomy incrementally**: Activate the 6 Canon scheduled jobs one by one; only graduate low-impact, non-D32 decision classes from `'Review'` to `'Auto With Audit'` after reviewing blind-sample agreement metrics in the Fleet View.



