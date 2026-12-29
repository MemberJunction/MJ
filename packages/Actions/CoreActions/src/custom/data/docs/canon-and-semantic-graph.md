# Canon & Semantic Graph Actions

> [Core Actions Root](../../../../README.md) / [Data](../README.md) / **Canon & Semantic Graph**

Provides governed semantic-graph context retrieval, weighted pathfinding, document outline and section reading, automated domain/retrospective proposals, AI proposal review, metric trigger evaluation, taxonomy import/export, and continuous Canon health & dreaming cycles.

---

## 1. Graph Scoping Rules (`graph-action-params.ts`)

`Get Graph Context`, `Find Graph Path`, and `Get Entity Details` thread `GraphName` (single graph) and/or `GraphNames` (array, JSON array string, or comma-separated list) cleanly into `CanonGraphEngine`:

- **No preferred default graph (D52):** When both `GraphName` and `GraphNames` are omitted, `CanonGraphEngine.Instance.ResolveReadableActiveGraphs()` resolves the scope to every active Canon graph the calling `ContextUser` is permitted to read. Responses never name graphs the caller did not name.
- **Fail-closed on invalid explicit graphs:** Any unknown, inactive, or explicitly blank graph name fails closed with `GRAPH_NOT_FOUND` (or returns an empty `Canon` section in `Get Entity Details`).
- **Zero cross-graph bleed:** When multiple active graphs are queried in `Get Graph Context`, each matched concept seed expands strictly inside its own owning graph (`GraphID` -> `Graph.Name`) before merging subgraphs.
- **Ambiguity disambiguation:** `AMBIGUOUS_CONCEPT` / `AMBIGUOUS_ENDPOINT` responses list each candidate's `RecordID`, `GraphName`, `GraphID`, and `Status` so callers can re-invoke unambiguously.

---

## 2. Gap Alerts (`Get Graph Context`)

When `Get Graph Context` resolves to `NO_MATCH` or `AMBIGUOUS_CONCEPT`, it records a fault-isolated `MJ: Audit Logs` entry (using seeded audit log types `Graph Context No Match` / `Graph Context Ambiguous Concept`) so knowledge stewards can monitor unanswered or ambiguous business questions via `RunView`:
- `EntityID` / `RecordID` -> queried `MJ: Graphs` record (`graph.ID`)
- `UserID` -> calling `ContextUser.ID` (persisted via `UserCache.Instance.GetSystemUser()` so non-admin callers never hit audit write denials)
- `Details` JSON -> `{ graphName, question, resolution, candidates, userId }`
- Emits nothing on `SUCCESS`, and logs warnings without failing the action if audit persistence errors.

---

## 3. Canon Governance, Learning & Operations Actions

| Action Name | Source File | Supporting Service | Key Result Codes / Notes |
|---|---|---|---|
| `Propose Canon Domains` | `propose-canon-domains.action.ts` | Community detection | Returns `Proposals`, `ConceptsCreated`, `EdgesCreated`, `ConceptProposalIDs`, `EdgeProposalIDs`; `DryRun` defaults to `true` |
| `Propose Canon Retrospectives` | `propose-canon-retrospectives.action.ts` | Canon Engine | `GRAPH_NOT_FOUND`, `MISSING_GRAPH_NAME`, `MISSING_CONTEXT` |
| `Review Canon Proposals` | `review-canon-proposals.action.ts` | Independent `'Canon Proposal Reviewer'` config | Reviews open `Awaiting Approval` proposals without self-review bias |
| `Evaluate Canon Metric Triggers` | `evaluate-canon-metric-triggers.action.ts` | `canon-metric-trigger.service.ts` | Evaluates metric thresholds and executes bound actions (`ACTION_NOT_FOUND`, `ACTION_INACTIVE`, `ACTION_EXECUTION_ERROR`) |
| `Run Canon Dreaming Cycle` | `run-canon-dreaming-cycle.action.ts` | Canon dreaming pipeline | Smart ON with `$0` guards, `ACCESS_DENIED`, `DISABLED`, `SKIPPED`, `INVALID_CONFIGURATION`, `CANCELLED`, `UNKNOWN_COST_STOP`, and allowlisted `LogValue: false` `ResultJSON` |
| `Run Agent Learning Cycle` | `agent-learning-cycle-workflow.actions.ts` | `DefaultCanonLearningCycleWorkflowRunner` | Resolves `AgentLearning.CycleWorkflow` (Flow type enforced) and orchestrates Steps 0–5 |
| `Agent Learning: Sync Agent Memory` | `agent-learning-sync-memory.action.ts` | `MemoryManagerAgent` | Step 0: Owner/System-User idempotent sync with single-flight coalescing, bounded in-flight wait, and cooldown |
| `Agent Learning: Run Dreaming Stage` | `agent-learning-cycle-workflow.actions.ts` | `CanonDreamingCycleService` | Step 1: fair least-recently-dreamed discovery, content-fingerprint `$0` guard, shared USD budget cap, D33 separation |
| `Agent Learning: Verify and Review Proposals` | `agent-learning-cycle-workflow.actions.ts` | `RunCanonProposalReviewBatch` / `RunCanonProposalReplayVerification` | Step 2: Canon-graph-scoped AI review, atomic pre-reset replay validation, D34 replay, governed auto-promotion |
| `Agent Learning: Process Provisional Expiry` | `agent-learning-cycle-workflow.actions.ts` | `RunCanonProposalReviewBatch` (expiry-only) | Step 3: deterministic `$0` D28 expired Provisional ratification sweep |
| `Agent Learning: Finalize Learning Cycle` | `agent-learning-cycle-workflow.actions.ts` | `CanonLearningCycleWorkflowScopeFrame` | Step 4: privacy-safe aggregation (`LogValue: false` on `CycleSummary`) and steward trigger routing |
| `Agent Learning: Notify Steward Queue` | `agent-learning-cycle-workflow.actions.ts` | Extensible priority-2 hook | Step 5: conditional non-fatal steward alert hook (`Notified: false` default telemetry; output sanitized) |
| `Run Canon Harness Refiner` | `run-canon-harness-refiner.action.ts` | Canon harness refiner | Same config/cost safety guardrails (`DISABLED`, `UNKNOWN_COST_STOP`) |
| `Run Canon Scorecard` | `run-canon-scorecard.action.ts` | `canon-scorecard.service.ts`, `canon-scorecard.sources.ts`, `canon-scorecard.types.ts` | Computes multi-source Canon health and coverage scores |
| `Run Canon Workflow Health` | `run-canon-workflow-health.action.ts` | `canon-workflow-health.service.ts` | Computes workflow health diagnostics for a Canon graph |
| `Import Canon Taxonomy` | `import-canon-taxonomy.action.ts` | Canon import pipeline | Enforces payload size (`PAYLOAD_TOO_LARGE`) and format validation (`UNSUPPORTED_FORMAT`) |
| `Export Canon Bundle` | `export-canon-bundle.action.ts` | Canon export pipeline | Exports portable bundle (`EXPORT_FAILED` on error) |

---

## 4. Document Outline Actions (`document-outline.action.ts`)

Two actions let an agent find and read the part of a long document (a `MJ: Content Items` record) that
answers a question, instead of searching passages blind. Both read as the calling `ContextUser`, so a
caller sees only the documents and chunks they can read. Both use the outline functions in
`@memberjunction/content-pipeline-base` (`LoadDocumentOutline`, `ReadDocumentSection`). They are granted
to the Research Agent, Database Research Agent and File Research Agent.

### `Get Document Outline` (`GetDocumentOutlineAction`)

| Param | Direction | Notes |
|---|---|---|
| `ContentItemID` | Input, required | The document |
| `IncludePreviews` | Input | First words of each section's text. Default `true` |
| `MaxSections` | Input | 1 to 1000, default 200 |
| `Outline` | Output | Sections in reading order: `Number`, `SectionID`, `Title`, `HeadingPath`, `Depth`, `ParentNumber`, `StartPage`, `EndPage`, `Summary`, `Preview`, `ChunkCount` |
| `DocumentName`, `SectionCount`, `PageCount`, `HasHeadings`, `Truncated` | Output | `SectionCount` counts every section, even past `MaxSections`. `PageCount` is null when the document has no pages. `HasHeadings` false means one untitled section: read by page range |

`Summary` is filled once the Section Summary pipeline stage has run for the document's source. The result
message is the outline as indented text.

### `Read Document Section` (`ReadDocumentSectionAction`)

| Param | Direction | Notes |
|---|---|---|
| `ContentItemID` | Input, required | The document |
| `Section` | Input | A section's `Number` or `SectionID` from the outline. Give this or a page range |
| `StartPage`, `EndPage` | Input | A page range; `EndPage` defaults to `StartPage` |
| `IncludeSubsections` | Input | Default `true` |
| `MaxCharacters` | Input | 1 to 50000, default 8000 |
| `ContinueAfterChunkID` | Both | Input: resume after this chunk. Output: where the next call resumes when `Truncated` |
| `Text` | Output | Chunks in reading order, joined by blank lines |
| `SectionNumber`, `SectionTitle`, `HeadingPath` | Output | When reading by section |
| `FirstPage`, `LastPage` | Output | Pages the returned text is on; null when the document has no pages |
| `Chunks` | Output | `ChunkID`, `PageNumber`, `Title` of each chunk returned, for citations |
| `Truncated` | Output | True when the text stopped at `MaxCharacters` and there is more |

A long section comes back in parts: call again with the returned `ContinueAfterChunkID` until `Truncated`
is false.

### Result codes

| Code | Success | Actions | Meaning |
|---|---|---|---|
| `SUCCESS` | Yes | Both | Outline or text returned |
| `NO_TEXT` | Yes | Read | The section or range has no text, or a previous call already read to its end |
| `SECTION_NOT_FOUND` | No | Read | No section has that number or ID |
| `NO_PAGES` | No | Read | A page range was asked for, but the document has no page numbers |
| `MISSING_PARAMETER` | No | Both | `ContentItemID` missing, or neither `Section` nor a page range given |
| `INVALID_PARAMETER` | No | Both | `ContentItemID` is not a valid ID, or `EndPage` is before `StartPage` |
| `ITEM_NOT_FOUND` | No | Both | The item does not exist, is deleted, or the caller cannot read it (reported the same way on purpose) |
| `NO_CHUNKS` | No | Both | The item is not segmented yet, or the caller cannot read its chunks |
| `READ_FAILED` | No | Both | A database read failed |
| `UNEXPECTED_ERROR` | No | Both | Anything else |

### Per-content-source Document Structure graphs

Document Structure graphs are provisioned per Content Source (or per organization over a set of sources) via `EnsureContentSourceDocumentStructureGraph` (`@memberjunction/content-pipeline`) as `Knowledge` graphs (`LoadMode: 'OnDemand'`), so `MJ: Graph Permissions` follow source ownership instead of sharing one global graph. Each exposes its scoped Content Items' outlines as `Contains` edges derived on read from `MJ: Content Item Chunks`, as the caller:

| Provider | Foreign key | `ExtraFilter` | `ScopeFilter` |
|---|---|---|---|
| `Document Sections` | `ContentItemID` → `MJ: Content Items` | `[ParentChunkID] IS NULL AND [DeleteStatus] IS NULL` | `ContentItemID` → `MJ: Content Items.ContentSourceID` |
| `Subsections` | `ParentChunkID` → `MJ: Content Item Chunks` | `[DeleteStatus] IS NULL` | `ContentItemID` → `MJ: Content Items.ContentSourceID` |

Both set `Reverse: true` (the edge runs from the parent to the chunk) and `MaxRowsPerStep: 1000`.
`ExtraFilter` narrows source rows; `ScopeFilter` enforces cross-dialect parent-entity scoping via a batched caller-scoped `RunView` on `MJ: Content Items`. The `Contains` edge type (inverse `Contained In`) cannot be stored. Name the source's graph in `Get Graph Context` to walk it; it is not a Canon graph, so it is never in the default scope.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const ctx = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Get Graph Context',
    Params: [
        { Name: 'Question', Value: 'How is Net Revenue Retention defined and measured?' },
        { Name: 'GraphName', Value: 'Finance Canon' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Data Branch README](../README.md)
- [Querying & Data Transforms Guide](./querying-and-transforms.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
