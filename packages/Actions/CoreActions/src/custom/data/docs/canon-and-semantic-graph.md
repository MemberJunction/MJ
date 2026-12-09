# Canon & Semantic Graph Actions

> [Core Actions Root](../../../../README.md) / [Data](../README.md) / **Canon & Semantic Graph**

Provides governed semantic-graph context retrieval, weighted pathfinding, automated domain/retrospective proposals, AI proposal review, metric trigger evaluation, taxonomy import/export, and continuous Canon health & dreaming cycles.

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
| `Run Canon Dreaming Cycle` | `run-canon-dreaming-cycle.action.ts` | Canon dreaming pipeline | Enforces `ACCESS_DENIED`, `DISABLED`, `INVALID_CONFIGURATION`, and `UNKNOWN_COST_STOP` budget guardrails |
| `Run Canon Harness Refiner` | `run-canon-harness-refiner.action.ts` | Canon harness refiner | Same config/cost safety guardrails (`DISABLED`, `UNKNOWN_COST_STOP`) |
| `Run Canon Scorecard` | `run-canon-scorecard.action.ts` | `canon-scorecard.service.ts`, `canon-scorecard.sources.ts`, `canon-scorecard.types.ts` | Computes multi-source Canon health and coverage scores |
| `Run Canon Workflow Health` | `run-canon-workflow-health.action.ts` | `canon-workflow-health.service.ts` | Computes workflow health diagnostics for a Canon graph |
| `Import Canon Taxonomy` | `import-canon-taxonomy.action.ts` | Canon import pipeline | Enforces payload size (`PAYLOAD_TOO_LARGE`) and format validation (`UNSUPPORTED_FORMAT`) |
| `Export Canon Bundle` | `export-canon-bundle.action.ts` | Canon export pipeline | Exports portable bundle (`EXPORT_FAILED` on error) |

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
