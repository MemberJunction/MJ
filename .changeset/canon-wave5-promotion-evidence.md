---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/content-pipeline-base": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
"@memberjunction/clustering-engine": minor
"@memberjunction/ng-dashboards": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Canon Wave 5 (Promotion & Evidence — Slices 5.1–5.6, Frozen Tests #9–#12) and Wave 4 carry-over closures:

- **Promotion & Evidence (Slices 5.1–5.6, Frozen Tests #9–#12):** deterministic Impact & Confidence scoring (D29); independent AI Reviewer with strict model separation, structured Review Briefs with D41 blind-recommendation sampling & overrule calibration (D33/D41); promotion routing with `Provisional` status, D32 hard auto-approval floor, D30/D41 human-only `MJ: Graph Decision Classes` governance (`MJGraphDecisionClassEntityServer`), D31/D42 approval stamps, D54 canonical note promotion, D61 source-kind defaults; Stewards' Review Queue with D67 `ClusteringEngine` grouping, D41 counts-only Fleet View & D43 sole-source pre-delete warning in Graph Explorer; D34 counterfactual AB/BA replay verification & random holdout; and D37/D63 vector-neighbour contradiction sweep.
- **Wave 4 carry-over closures & compatibility notes:**
  - `CanonicalizeUndirectedEdgeEndpoints` and `CanonicalGraphEdgeEndpoints` moved from `@memberjunction/core-entities-server` to `@memberjunction/core-entities` (shared by `MJGraphEdgeEntityServer` and `EntityGraphOverlayStore` with no re-exports); hosts importing those symbols from `@memberjunction/core-entities-server` should import them directly from `@memberjunction/core-entities`.
  - Brand-new graph proposals now derive their target graph strictly from the relational `PrimaryScopeEntityID = MJ: Graphs` + `PrimaryScopeRecordID` columns (the `ProposedPayload.graphId` fallback is removed). Legacy proposals recorded before this change with only `ProposedPayload.graphId` and no `MJ: Graphs` scope can no longer be settled or withdrawn by a graph `Approve` holder (no shipped metadata or migration seeds any `AIAgentLearningCycleProposal` rows).
  - `CanonContextResolver.Resolve` now resolves its default provider via `params.Provider ?? GraphEngine.Instance.ProviderToUse`, logs once and fails closed when absent, and records `'entity_match_question_truncated'` in `BudgetStats.CapsHit` when the host-configured `canon.contextResolver.maxEntityMatchQuestionLength` cap (default `2000`) is hit.
  - `SettleProposalFromAgentRequest` now verifies the narrow `GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION` scope and computes the settlement decision strictly from the row-locked stored `MJ: AI Agent Requests` row in the active transaction.
  - Pre-A42 `Canon Judged Precision Audit` requests lacking `serverCreated: true` resolve their creator from `MJ: Record Changes` (`Type = 'Create'`) so original raisers can withdraw them.
  - Documented Owner-only access under A39 in descriptions of `Predictive Studio Schema Fingerprint` and `Server Installed Version History`.
