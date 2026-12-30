# Data, Querying, Transformation & Canon Semantic Graph Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/data/`)

A major branch split into two domains:
1. **Canon & Semantic Graph** — Governed knowledge-graph context expansion, pathfinding, document outlines and section reading, taxonomy import/export, metric triggers, AI proposal review, dreaming/refiner cycles, scorecards, and workflow health.
2. **Database Querying, Entity Inspection & Data Transformation** — Schema discovery, semantic entity/query-catalog search, stored queries, safety-gated ad-hoc SQL, bulk record processes, and CSV/XML/JSON/aggregation/template transformations.

---

## Sub-Area Deep-Dives

| Area | Documentation | Scope |
|---|---|---|
| **Canon & Semantic Graph** | [Canon & Semantic Graph Guide](./docs/canon-and-semantic-graph.md) | All 19 Canon, graph & Agent Learning Cycle Workflow actions, the 2 document outline actions and the `Document Structure` graph, graph scoping rules (D52), gap alerts, dreaming/refiner/scorecard/trigger services |
| **Querying & Data Transforms** | [Querying & Data Transforms Guide](./docs/querying-and-transforms.md) | Schema exploration, `Run Stored Query`, `Run Ad-hoc Query` (`adhoc-sql-gate`), `Search Entity`, `Run Record Process`, CSV/XML/JSON/Aggregate/DataMapper (`mapping-template-guard`) |

---

## Action Catalog

### Canon & Semantic Graph (19 actions)

| Action Name | Class Name | Purpose |
|---|---|---|
| `Get Graph Context` | `GetGraphContextAction` | Resolve concepts from `Question` or `Seeds` across readable Canon graphs; emits fault-isolated gap alerts on `NO_MATCH` / `AMBIGUOUS_CONCEPT` |
| `Find Graph Path` | `FindGraphPathAction` | Bounded weighted pathfinding between concepts or entity records within scoped Canon graphs |
| `Propose Canon Domains` | `ProposeCanonDomainsAction` | Group entities into candidate business domains via community detection (`DryRun` by default) |
| `Propose Canon Retrospectives` | `ProposeCanonRetrospectivesAction` | Propose Canon knowledge updates from retrospective analysis |
| `Review Canon Proposals` | `ReviewCanonProposalsAction` | Run independent Canon Proposal AI Reviewer over open `Awaiting Approval` proposals |
| `Evaluate Canon Metric Triggers` | `EvaluateCanonMetricTriggersAction` | Evaluate metric threshold triggers and dispatch configured actions (`canon-metric-trigger.service.ts`) |
| `Run Canon Dreaming Cycle` | `RunCanonDreamingCycleAction` | Execute autonomous Canon dreaming cycle with smart-ON `$0` guards, cost/config safety checks, and allowlisted `LogValue: false` `ResultJSON` |
| `Run Canon Harness Refiner` | `RunCanonHarnessRefinerAction` | Run Canon harness refinement pass with cost/config guards |
| `Run Canon Scorecard` | `RunCanonScorecardAction` | Compute Canon coverage & quality scorecard (`canon-scorecard.service.ts`) |
| `Run Canon Workflow Health` | `RunCanonWorkflowHealthAction` | Assess Canon workflow health metrics (`canon-workflow-health.service.ts`) |
| `Import Canon Taxonomy` | `ImportCanonTaxonomyAction` | Import taxonomy definitions into a Canon graph with format & payload-size validation |
| `Export Canon Bundle` | `ExportCanonBundleAction` | Export a governed Canon graph bundle |
| `Run Agent Learning Cycle` | `RunAgentLearningCycleAction` | Top-level orchestrator resolving `AgentLearning.CycleWorkflow` (default `'Agent Learning: Canon Cycle Workflow'`) and executing the 6-step Flow via `DefaultCanonLearningCycleWorkflowRunner` |
| `Agent Learning: Sync Agent Memory` | `AgentLearningSyncMemoryAction` | Step 0 of the learning workflow: Owner/System-User idempotent `MemoryManagerAgent` sync with in-process coalescing, bounded in-flight wait, and cooldown |
| `Agent Learning: Run Dreaming Stage` | `AgentLearningRunDreamingStageAction` | Step 1 of the learning workflow: fair least-recently-dreamed agent discovery, smart-ON `$0` guards, shared USD budget cap, and D33 separation |
| `Agent Learning: Verify and Review Proposals` | `AgentLearningVerifyAndReviewProposalsAction` | Step 2 of the learning workflow: Canon-graph-scoped AI review, atomic pre-reset replay validation, D34 replay, and governed auto-promotion |
| `Agent Learning: Process Provisional Expiry` | `AgentLearningProcessProvisionalExpiryAction` | Step 3 of the learning workflow: deterministic `$0` D28 expired Provisional ratification sweep |
| `Agent Learning: Finalize Learning Cycle` | `AgentLearningFinalizeCycleAction` | Step 4 of the learning workflow: privacy-safe stage aggregation (`LogValue: false` on `CycleSummary`) and steward review routing |
| `Agent Learning: Notify Steward Queue` | `AgentLearningNotifyStewardQueueAction` | Step 5 of the learning workflow: conditional non-fatal extensible steward notification hook with output sanitization |

### Document Outlines (2 actions)

| Action Name | Class Name | Purpose |
|---|---|---|
| `Get Document Outline` | `GetDocumentOutlineAction` | A Content Item's sections in reading order, with heading paths, page ranges, summaries and previews |
| `Read Document Section` | `ReadDocumentSectionAction` | The text of one section (by number or ID) or a page range, in parts when long, with chunk IDs and pages for citations |

### Database Querying & Entity Inspection (8 actions)

| Action Name | Class Name | Key Parameters | Notes |
|---|---|---|---|
| `Get Entity List` | `GetEntityListAction` | `SchemaFilter`, `ScopeFilter`, `IncludeVirtualEntities` | Lightweight entity catalog discovery |
| `Explore Database Schema` | `ExploreDatabaseSchemaAction` | `EntityPattern`, `SchemaFilter`, `IncludeFields`, `IncludeRelationships`, `IncludePermissions`, `MaxEntities` | Metadata-driven schema exploration (no raw `INFORMATION_SCHEMA`) |
| `Get Entity Details` | `GetEntityDetailsAction` | `EntityName`, `SampleRowCount`, `IncludeRelatedEntityInfo`, `UseSemanticSearch`, `AlternateBaseView`, `GraphName`/`GraphNames` | Field metadata, sample rows, and graph-scoped `Canon` context |
| `Search Entity` | `SearchEntityAction` | `EntityName`, `SearchText`, `Mode`, `TopK`, `MinScore`, `RRFK`, `LexicalWeight`, `SemanticWeight`, `EntityDocumentID` | Unified hybrid/semantic/lexical entity search via `Provider.SearchEntity` |
| `Search Query Catalog` | `SearchQueryCatalogAction` | `SearchText`, `TopK`, `MinSimilarity`, `ReusableOnly`, `ApprovedOnly`, `IncludeSQL` | Semantic search over saved `MJ: Queries` |
| `Run Stored Query` | `RunStoredQueryAction` | `QueryID` or `QueryName`, `Parameters`, `MaxRows`, `DataFormat`, `ColumnMaxLength` | **Preferred over ad-hoc SQL** — runs full composition (`{{query:"..."}}`), Nunjucks templating, caching, and audit logging |
| `Run Ad-hoc Query` | `RunAdhocQueryAction` | `Query`, `MaxRows`, `DataFormat`, `OutputFormat`, `AnalysisRequest`, `ReturnType`, `ColumnMaxLength`, `Timeout` | Safety-gated read-only SQL via `adhoc-sql-gate.ts` |
| `Run Record Process` | `RunRecordProcessAction` | `RecordProcessID`, `Scope`, `DryRun`, `OverwriteHumanValues` | Delegates to `RecordProcessExecutor` for governed bulk record processing |

### Data Transformation (5 actions)

| Action Name | Class Name | Key Parameters | Notes |
|---|---|---|---|
| `CSV Parser` | `CSVParserAction` | `CSVData` / file source, `HasHeaders`, `Delimiter`, `QuoteChar`, `EscapeChar`, `SkipEmptyRows`, `TrimValues`, `DynamicTyping`, `MaxRows` | Extends `BaseFileHandlerAction`; powered by PapaParse |
| `XML Parser` | `XMLParserAction` | XML data / file source, `XPathExpression`, `NamespaceMap`, `ReturnType`, `PreserveAttributes`, `ExplicitArray`, `IgnoreAttributes` | Extends `BaseFileHandlerAction`; supports XPath & namespaces |
| `JSON Transform` | `JSONTransformAction` | Input JSON, `Expression`, `TransformType` (`jsonpath`/`jmespath`), `Multiple`, `Flatten`, `WrapScalar` | Powered by `jsonpath-plus` and `jmespath` |
| `Aggregate Data` | `AggregateDataAction` | Input data, `GroupBy`, `Aggregations`, `IncludeEmptyGroups`, `SortBy`, `SortOrder` | Group-by sum/avg/count/min/max & statistical aggregations |
| `Data Mapper` | `DataMapperAction` | Input data, template, `TemplateType`, `IterateArrays`, `CustomFilters`, `StrictVariables` | Guarded template mapping (`mapping-template-guard.ts`) |

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [Canon & Semantic Graph Guide](./docs/canon-and-semantic-graph.md)
- [Querying & Data Transforms Guide](./docs/querying-and-transforms.md)
