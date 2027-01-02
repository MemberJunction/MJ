# Canon Factory Run — End-of-Project Schema Summary Report (Waves 0–8)

**Date:** 2026-12-05  
**Sponsor:** Alex Morgan (`@mj-maintainer`)  
**Status:** Complete — All Waves (0, 1, 1b, 2, 3, 4, 5, 6, 7, 8) + Standalone PostgreSQL FLS View Fix merged onto `next` with 100% green dual-database CI (`--merge`, zero squash merges).

---

## Executive Summary

| Metric | Total | Notes |
|---|---|---|
| **Dual-DB Canon Migrations** | **5** | Every T-SQL migration (`migrations/v6/`) has a matching PostgreSQL 16+ twin (`migrations-pg/v6/*.pg.sql`). |
| **PG-Only Companion Migration** | **1** | `V202612041030` (`#7228`) restoring FLS columns on PG `vwEntities`/`vwEntityFields` (closes Finding 310 / `#7154`). |
| **New Tables Added** | **17** | All registered as MJ Entities with generated TypeScript classes, Zod schemas, CRUD sprocs, and GraphQL resolvers. |
| **Existing Tables Altered (Additive)** | **7** | `AIAgentLearningCycle`, `AIAgentNote`, `AISkill`, `AIAgent`, `Graph`, `GraphConcept`, `GraphEdge` (plus Wave 5 additive columns & widened CHECKs on `AIAgentLearningCycleProposal`). |
| **Tables Dropped / Columns Dropped / Breaking Renames** | **0 / 0 / 0** | **100% additive** under MJ's Publish-Then-No-Breaking-Changes policy. |
| **New Explicit / Filtered / Unique Indexes** | **16** | Including filtered unique indexes (`UX_GraphPermission_*`, `UX_AIAgentLearningCycleProposal_ApprovalRequestID`, `UX_GraphMetricTrigEvt_OpenBreach`) and D38 scale indexes on `GraphEdge`. |
| **Dual-DB CI Parity Proof** | **100% PASS** | Clean fresh builds from migrations alone on both SQL Server and PostgreSQL 16+, CodeGen drift gate 0 drift, cross-DB FLS `IT226` pass, and Canon integration suites `IT201`–`IT228` passing on both DBs. |

---

## 1. Merged PR & Migration Ledger (Waves 0–8)

| Wave / Scope | PR | Merged | Merge Commit | Migration(s) |
|---|---|---|---|---|
| **Waves 0, 1 & 1b** (Foundation, Membership, Model Extraction, D68) | [#7002](https://github.com/MemberJunction/MJ/pull/7002) | 2026-12-01 | `7a93932bba` | `V202611301600__v6.3.x__Canon_Full_Run_Schema.{sql,pg.sql}` |
| **Wave 2** (Reach, Entity Indexes, Weighted Path Search, `GraphLink`) | [#7106](https://github.com/MemberJunction/MJ/pull/7106) | 2026-12-01 | `2b60ec1f7c` | `V202612011300__v6.3.x__Canon_Wave2_Schema.{sql,pg.sql}` |
| **Wave 3** (Access Control, `ResolveVisibility`, Graph Permissions) | [#7115](https://github.com/MemberJunction/MJ/pull/7115) | 2026-12-01 | `83c8554992` | *(none — schema landed in Wave 0)* |
| **Wave 3 Follow-up** (Unforgeable RunView Security Channel / PG DSLC14) | [#7132](https://github.com/MemberJunction/MJ/pull/7132) | 2026-12-02 | `f1c1334c8e` | *(none)* |
| **Wave 4** (Scope, Ledger, `CanonContextResolver`, Answer Eval, D62) | [#7123](https://github.com/MemberJunction/MJ/pull/7123) | 2026-12-02 | `649f63cba1` | `V202612020415__v6.3.x__Canon_Wave4_Proposal_ApprovalRequest_Unique.{sql,pg.sql}` |
| **Wave 5** (Promotion, Blind Reviews, Provisional Expiry, Replay, Contradictions) | [#7167](https://github.com/MemberJunction/MJ/pull/7167) | 2026-12-04 | `fe9252100b` | `V202612040915__v6.3.x__Canon_Wave5_BlindSample_And_ProvisionalExpiry.{sql,pg.sql}` |
| **Core Companion Fixes & Plans** (`FinalizeRunRecord`, FLS plan, Wave 5 docs) | [#7201](https://github.com/MemberJunction/MJ/pull/7201), [#7154](https://github.com/MemberJunction/MJ/pull/7154), [#7222](https://github.com/MemberJunction/MJ/pull/7222) | 2026-12-04 | `c90a6c89db`, `3edf6bff74`, `cfe934c9ad` | *(none)* |
| **Waves 6–8 Unified Schema + CodeGen** | [#7191](https://github.com/MemberJunction/MJ/pull/7191) | 2026-12-05 | `2a30eaa9b5` | `V202612041015__v6.3.x__Canon_Waves6_to_8_Schema.{sql,pg.sql}` |
| **Wave 6** (Concept Profiles, Learning/Dreaming/Hooks/D46, Usage `Measures`) | [#7223](https://github.com/MemberJunction/MJ/pull/7223) | 2026-12-05 | `f5af1ee5e5` | *(covered by `#7191`)* |
| **PG FLS View Parity Fix** (Finding 310 / `#7154` + `IT226` + `IT201` 600s) | [#7228](https://github.com/MemberJunction/MJ/pull/7228) | 2026-12-05 | `6edd7cb8c3` | `V202612041030__v6.3.x__PG_Recreate_vwEntities_And_vwEntityFields_FLS.pg-only.sql` |
| **Wave 7** (Scorecards, Extraction Evals, Retrospectives, D38 Load, D75 Demo) | [#7231](https://github.com/MemberJunction/MJ/pull/7231) | 2026-12-05 | `53d08d9166` | *(covered by `#7191`)* |
| **Wave 8** (SKOS/Bundle/Ossie `0.1.1` Importers, Metric Triggers, Skip Bridge) | [#7234](https://github.com/MemberJunction/MJ/pull/7234) | 2026-12-05 | `3da83f874e` | *(covered by `#7191`)* |
| **D40 Skip Integration PRs** *(OPEN for `@mj-maintainer` & `@mj-core` review)* | [Skip-Client#50](https://github.com/NorthstarOrg/Sample-Open-App/pull/50), [Skip-Brain#677](https://github.com/NorthstarOrg/Sample-Brain/pull/677) | Open (D40) | `6ba159c`, `09b0530` | *(none)* |

---

## 2. New Tables Added (17 Tables Total)

### 2.1 Wave 0 (`V202611301600__v6.3.x__Canon_Full_Run_Schema.{sql,pg.sql}` — 7 Tables)

1. **`GraphPermission`** (`MJ: Graph Permissions` — 5 columns, D3/D4/A26–A27)
   - Columns: `ID`, `GraphID` (FK `Graph`), `UserID` (nullable FK `User`), `RoleID` (nullable FK `Role`), `PermissionLevel` (`NVARCHAR(20)`, CHECK `None`/`Read`/`Execute`/`Approve`).
   - Constraints & Indexes: `CK_GraphPermission_Principal` (exactly one of `UserID` or `RoleID`), filtered unique indexes `UX_GraphPermission_Graph_User` and `UX_GraphPermission_Graph_Role`.
2. **`SearchScopeGraph`** (`MJ: Search Scope Graphs` — 5 columns, D8/A33)
   - Columns: `ID`, `SearchScopeID` (FK `SearchScope`), `GraphID` (FK `Graph`), `Priority` (`INT`), `MaxResults` (`INT NULL`).
   - Constraints: `UQ_SearchScopeGraph_Scope_Graph`.
3. **`AIAgentNoteSource`** (`MJ: AI Agent Note Sources` — 5 columns, D27 / MJ#6213)
   - Columns: `ID`, `NoteID` (FK `AIAgentNote`), `SourceNoteID` (FK `AIAgentNote`), `RelationshipType` (`NVARCHAR(30)`), `Sequence` (`INT`).
   - Constraints: `UQ_AIAgentNoteSource_Edge`, `CK_AIAgentNoteSource_NoSelfLoop`, `CK_AIAgentNoteSource_RelType`.
4. **`AIAgentLearningCycleProposal`** (`MJ: AI Agent Learning Cycle Proposals` — 61 base cols + 3 Wave 5 cols = **64 columns**, D12/D27–D33/D41/A50)
   - Core identity & scope: `ID`, `LearningCycleID`, `TargetAgentID`, `CompanyID`, `UserID`, `PrimaryScopeEntityID`, `PrimaryScopeRecordID`, `SecondaryScopes`.
   - Proposal & evidence: `ProposalType`, `SamplerStrategy`, `Title`, `Claim`, `TestablePrediction`, `ProposedPayload`, `ClaimHash`, `SourceTrustCeiling`, `DistinctUserCount`, `GeneratorMetadata`, `CrossModelAgreementCount`, `IsSingleModelOutlier`, `GateProbability`, `FalsifierVerdict`, `FalsifierCritique`, `VerificationMethod`, `ReplayTrialsCount`, `ReplayWinsCount`, `ReplayLossesCount`, `ReplayWinDelta`, `QueryCheckPassed`, `VerificationEvidence`, `ProblemKey`, `ProblemSummary`, `Rationale`, `PredictedEffect`, `ObservedEffect`, `EffectMetric`, `EvaluationContext`, `SupersedesProposalID`.
   - Governance, AI review & application: `ImpactLevel`, `ImpactInputs`, `ConfidenceScore`, `ConfidenceInputs`, `PromotionRoute`, `ReviewByDate`, `ReviewBrief`, `ProposingModelID`, `AIReviewerModelID`, `AIReviewerDecision`, `AIReviewerRationale`, `AIReviewerConfidence`, `AIReviewedAt`, `HumanOverruleReason`, `Status`, `ApprovalRequestID`, `AppliedNoteID`, `AppliedSkillID`, `AppliedGraphConceptID`, `AppliedGraphEdgeID`, `AppliedEntityID`, `AppliedRecordID`, `AppliedAt`.
   - Wave 5 additive columns (`V202612040915`): `AIReviewAttemptCount` (`INT NOT NULL DEFAULT 0`), `AIReviewState` (`NVARCHAR(20) NULL`), `AIReviewLastError` (`NVARCHAR(MAX) NULL`).
   - Constraints & Indexes: 15 FKs, 13 CHECKs (including `CK_AIAgentProposal_DistinctReviewerModel` enforcing `ProposingModelID <> AIReviewerModelID`), `IX_AIAgentProposal_TargetAgent_ProblemKey`, `IX_AIAgentProposal_ClaimHash`, plus Wave 4 filtered unique index `UX_AIAgentLearningCycleProposal_ApprovalRequestID`.
5. **`AIAgentLearningCycleProposalSource`** (`MJ: AI Agent Learning Cycle Proposal Sources` — 11 columns, D12/A46)
   - Columns: `ID`, `ProposalID` (FK), `Role`, `TrustTierAtSnapshot`, `SourceNoteID`, `SourceAgentRunID`, `SourceConversationDetailID`, `SourceGraphConceptID`, `SourceGraphEdgeID`, `SourceEntityID`, `SourceRecordID`.
   - Constraints: `CK_ProposalSource_PolymorphicPair`, `CK_ProposalSource_OneTarget`, `CK_ProposalSource_Role`, `CK_ProposalSource_TrustTier`.
6. **`AIAgentContextItem`** (`MJ: AI Agent Context Items` — 18 columns, D13/D34)
   - Columns: `ID`, `AgentRunID`, `AgentRunStepID`, `AgentSessionID`, `ConversationDetailID`, `EventType`, `ItemType`, `AgentNoteID`, `AgentExampleID`, `SkillID`, `GraphConceptID`, `ScopedPromptPartID`, `ItemEntityID`, `ItemRecordID`, `ShortID`, `Rank`, `Similarity`, `Details`.
   - Constraints: `CK_AIAgentContextItem_HasAnchor`, `CK_AIAgentContextItem_StepNeedsRun`, `CK_AIAgentContextItem_TurnNeedsSession`, `CK_AIAgentContextItem_PolymorphicPair`, `CK_AIAgentContextItem_OneTarget`.
7. **`GraphDecisionClass`** (`MJ: Graph Decision Classes` — 6 columns, D30/D41)
   - Columns: `ID`, `GraphID` (FK `Graph`), `DecisionClass` (`NVARCHAR(100)`), `Mode` (`NVARCHAR(30)`, CHECK `Review`/`Auto With Audit`/`Auto`), `LastChangedByUserID`, `LastChangedAt`.
   - Constraints: `UQ_GraphDecisionClass_Graph_Class`.

### 2.2 Wave 2 (`V202612011300__v6.3.x__Canon_Wave2_Schema.{sql,pg.sql}` — 3 Tables)

8. **`EntityIndex`** (`MJ: Entity Indexes` — 13 columns, MJ#6932 / Slice 2.4)
   - Columns: `ID`, `EntityID` (FK `Entity`), `Name`, `IndexType`, `NativeType`, `IsUnique`, `IsPrimaryKey`, `IsClustered`, `FilterDefinition`, `HasExpressions`, `Source`, `Status`, `Description`.
   - Constraints: `UQ_EntityIndex_EntityID_Name`, `CK_EntityIndex_IndexType`, `CK_EntityIndex_Source`, `CK_EntityIndex_Status`.
9. **`EntityIndexField`** (`MJ: Entity Index Fields` — 7 columns, MJ#6932 / Slice 2.4)
   - Columns: `ID`, `EntityIndexID` (FK `EntityIndex`), `EntityFieldID` (nullable FK `EntityField`), `Expression`, `Sequence`, `Role`, `SortDirection`.
   - Constraints: `UQ_EntityIndexField_Index_Sequence`, `CK_EntityIndexField_ColumnOrExpression`, `CK_EntityIndexField_Role`, `CK_EntityIndexField_SortDirection`.
10. **`GraphLink`** (`MJ: Graph Links` — 8 columns, D70 / A17 / A21 / Slice 2.5)
    - Columns: `ID`, `GraphID` (FK `Graph` `ON DELETE CASCADE`), `EntityID` (FK `Entity`), `RecordID` (`NVARCHAR(700)`, polymorphic FK decorated via `EntityField.EntityIDFieldName = 'EntityID'`), `LinkType` (`Owns`/`Scope`/`References`/`Source`/`Other`), `Description`, `Sequence`, `Metadata`.
    - Constraints & Indexes: `UQ_GraphLink_Graph_Entity_Record_Type`, `IX_GraphLink_Entity_Record`.

### 2.3 Wave 5 (`V202612040915__v6.3.x__Canon_Wave5_BlindSample_And_ProvisionalExpiry.{sql,pg.sql}` — 1 Table)

11. **`AIAgentProposalBlindReview`** (`MJ: AI Agent Proposal Blind Reviews` — 7 columns, A50–A52 / D41)
    - Columns: `ID`, `ProposalID` (FK `AIAgentLearningCycleProposal`, `UQ`), `AIReviewerDecision`, `AIReviewerRationale`, `AIReviewerConfidence`, `RecommendationJSON`, `RevealedAt`.
    - Security: Server-only store (`AllowCreateAPI`/`AllowUpdateAPI`/`AllowDeleteAPI` = false, zero role grants, unconditional code-level guards).

### 2.4 Waves 6–8 Unified Schema (`V202612041015__v6.3.x__Canon_Waves6_to_8_Schema.{sql,pg.sql}` — 6 Tables)

12. **`GraphExtractionEvaluationRun`** (`MJ: Graph Extraction Evaluation Runs` — 41 columns, A55/A59/A63/A68 / Slice 7.1)
    - Columns: `ID`, `CorpusName`, `CorpusVersion`, `ScorerVersion`, `ExtractorName`, `Tier`, `CountsTowardQuality`, `GraphID` (`ON DELETE CASCADE`), `AIConfigurationID` (`ON DELETE SET NULL`), `PromptID` (`ON DELETE SET NULL`), `PromptHash`, `EffortLevel`, `ScheduledJobRunID`, `AuditRequestID`, `Status`, `StartedAt`, `CompletedAt`, `DocumentCount`, `ModelCallCount`, `TotalCostUSD`, `CostUnknown`, `GoldConceptCount`, `PredictedConceptCount`, `MatchedConceptCount`, `ConceptPrecision`, `ConceptRecall`, `ConceptF1`, `GoldEdgeCount`, `PredictedEdgeCount`, `MatchedEdgeCount`, `EdgePrecision`, `EdgeRecall`, `EdgeF1`, `NameMatchedTypeDiffersCount`, `JudgedSampleSize`, `JudgedPrecision`, `HumanJudgedPrecision`, `HumanJudgeAgreement`, `JudgedHumanVerified`, `Details`, `ErrorMessage`.
    - Note: `AIModelID` omitted per sponsor directive A68; totals computed from prompt runs.
    - Indexes: `IX_GraphExtEvalRun_Corpus_Tier_StartedAt`.
13. **`GraphExtractionEvaluationItem`** (`MJ: Graph Extraction Evaluation Items` — 14 columns, A55/A63 / Slice 7.1)
    - Columns: `ID`, `EvaluationRunID` (FK `ON DELETE CASCADE`), `DocumentKey`, `Domain`, `ItemKind`, `ItemName`, `ItemType`, `TargetItemName`, `Outcome`, `MatchedName`, `MatchedType`, `HumanVerdict`, `PromptRunID` (`ON DELETE SET NULL`), `Details`.
    - Indexes: `IX_GraphExtEvalItem_Run_Kind_Outcome`, `IX_GraphExtEvalItem_Run_Doc`.
14. **`GraphScorecardRun`** (`MJ: Graph Scorecard Runs` — 19 columns, A55/A56/A59/A62 / Slice 7.1)
    - Columns: `ID`, `GraphID` (`NOT NULL`, FK `ON DELETE CASCADE`), `ScheduledJobRunID`, `ExtractionEvaluationRunID`, `Status`, `OverallHealth`, `WindowDays`, `StartedAt`, `CompletedAt`, `StaleApprovalCount`, `UnusedMemberCount`, `RejectedProposalCount`, `OpenContradictionCount`, `GapAlertCount`, `NearDuplicateGroupCount`, `PolicyReversalCount`, `ReportJSON`, `SummaryMarkdown`, `ErrorMessage`.
    - Indexes: `IX_GraphScorecardRun_Graph_StartedAt`.
15. **`GraphScorecardMeasure`** (`MJ: Graph Scorecard Measures` — 12 columns, A57 / D50 / Slice 7.1)
    - Columns: `ID`, `ScorecardRunID` (FK `ON DELETE CASCADE`), `MeasureName`, `MeasureGroup`, `Unit`, `MeasuredValue`, `TargetValue`, `TargetOperator`, `TargetMet`, `HoldsMerge`, `SampleSize`, `Details`.
    - Constraints: `UQ_GraphScorecardMeasure_Run_Name_Group`.
16. **`GraphMetricTrigger`** (`MJ: Graph Metric Triggers` — 18 columns, A55/A56/A61/A63 / Slice 8.2)
    - Columns: `ID`, `GraphID` (`NOT NULL`), `GraphConceptID` (`NOT NULL`), `QueryID` (`ON DELETE SET NULL`), `RunAsUserID` (`NOT NULL`), `Name`, `Description`, `ValueFieldName`, `ComparisonOperator`, `ThresholdValue`, `UpperThresholdValue`, `Severity`, `CooldownMinutes`, `IsActive`, `ActionID`, `NotifyUserID`, `NotifyRoleID`, `QueryParameters`.
    - Constraints & Indexes: `UQ_GraphMetricTrigger_Concept_Name`, `IX_GraphMetricTrigger_Graph_Active` (+ server-enforced PG case-insensitive uniqueness on `(GraphConceptID, LOWER(Name))` per `#7191 ADV-4`).
17. **`GraphMetricTriggerEvent`** (`MJ: Graph Metric Trigger Events` — 16 columns, A55/A56/A60/S13/S19 / Slice 8.2)
    - Columns: `ID`, `MetricTriggerID`, `GraphID` (`NOT NULL`), `QueryID` (`ON DELETE SET NULL`), `ScheduledJobRunID`, `EventType`, `MeasuredValue`, `ThresholdValue`, `UpperThresholdValue`, `ComparisonOperator`, `Severity`, `Status`, `AcknowledgedByUserID`, `AcknowledgedAt`, `Details`, `TriggeredAt`.
    - Constraints & Indexes: `CK_GraphMetricTrigEvt_EventStatus` (`Recovered`/`Error` require `Status = 'Resolved'`), filtered unique index `UX_GraphMetricTrigEvt_OpenBreach` (at most one active `Breached`/`Open` event per trigger), `IX_GraphMetricTrigEvt_Trigger_Time`, `IX_GraphMetricTrigEvt_Graph_Status`.

---

## 3. Existing Tables Altered Additively (7 Existing Tables + Wave 5 Proposal Widening)

| Table | Migration | Additive Columns Added | Constraint / Index Changes |
|---|---|---|---|
| **`AIAgentLearningCycle`** | `V202611301600` | `CycleType` (`DEFAULT 'Mixed'`), `CompanyID`, `ExecutedByAgentRunID`, `ProposalsGenerated` (`DEFAULT 0`), `ProposalsVerified` (`DEFAULT 0`), `ProposalsApplied` (`DEFAULT 0`), `TotalCostUSD` | `CK_AIAgentLearningCycle_CycleType`, FKs to `Company` & `AIAgentRun` |
| **`AIAgentNote`** | `V202611301600` | `IsCanonical` (`BIT DEFAULT 0`), `CanonApprovedByUserID`, `CanonApprovedAt`, `OriginProposalID` | FKs to `User` & `AIAgentLearningCycleProposal` (D27/D54) |
| **`AISkill`** | `V202611301600` | `IsCanonical` (`BIT DEFAULT 0`), `CanonApprovedByUserID`, `CanonApprovedAt`, `OriginProposalID` | FKs to `User` & `AIAgentLearningCycleProposal` (D27) |
| **`AIAgent`** | `V202611301600` | `AllowInFlightMemorySearch` (`BIT DEFAULT 0`) | Ships `0` (switched off per D27) |
| **`Graph`** | `V202611301600` | `StaleMemberPolicy` (`DEFAULT 'Hide'`), `PublishNonHumanApprovals` (`BIT DEFAULT 0`) | `CK_Graph_StaleMemberPolicy` (`Hide`/`Show With Warning`), ships `PublishNonHumanApprovals = 0` (D20/D31) |
| **`GraphConcept`** | `V202611301600` | `EffectiveFrom`, `EffectiveTo` (D16); `ApprovalMode`, `ApprovedByUserID`, `ApprovedAt` (D42) | `CK_GraphConcept_EffectiveDates`, `CK_GraphConcept_ApprovalMode`, widened `CK_GraphConcept_Status` adding `Provisional` (D28) & `Rejected` (D68) |
| **`GraphEdge`** | `V202611301600` + `V202612041015` | `AuthorityTierID` (D17); `ApprovalMode`, `ApprovedByUserID`, `ApprovedAt` (D42) | Widened `CK_GraphEdge_Status` adding `Provisional` (D28); added D38 covering indexes `IX_GraphEdge_Graph_Status_Source` & `IX_GraphEdge_Graph_Status_Target` (`V202612041015`) |
| **`AIAgentLearningCycleProposal`** | `V202612020415` + `V202612040915` | `AIReviewAttemptCount` (`DEFAULT 0`), `AIReviewState`, `AIReviewLastError` | Filtered unique `UX_AIAgentLearningCycleProposal_ApprovalRequestID`; widened `CK_AIAgentProposal_ProposalType` (+`Ratify Provisional Item`) & `CK_AIAgentProposal_SamplerStrategy` (+`Provisional Expiry`) |

---

## 4. PostgreSQL Parity & Companion View Fix

- **100% SQL Server ↔ PostgreSQL 16+ Parity:** Every single Canon migration (`V202611301600`, `V202612011300`, `V202612020415`, `V202612040915`, `V202612041015`) ships with its proven PostgreSQL twin in `migrations-pg/v6/*.pg.sql` (D25/D26/D71).
- **PostgreSQL FLS View Parity Fix (`V202612041030__v6.3.x__PG_Recreate_vwEntities_And_vwEntityFields_FLS.pg-only.sql`, `#7228`):**
  - Recreated `__mj."vwEntities"` and `__mj."vwEntityFields"` on PostgreSQL to expose `EnableFieldLevelSecurity` and `FieldLevelSecurityEnabled` (which had been omitted since 6.1, Finding 310 / `#7154`).
  - Regenerated PG CRUD sprocs and added cross-DB `IT226` (`fls-cross-db-enforcement`), verified passing on both SQL Server and PostgreSQL.

---

## 5. D50 Final Merge Gate Summary

| D50 Measure | Target | Holds Merge? | Status at Closeout |
|---|---|---|---|
| **Visibility leaks** (Frozen Tests #1–#12) | `0` | Yes | **MET (`0`)** — proven on both SQL Server and PostgreSQL. |
| **Reversals of policy approvals** | `0` | Yes | **MET (`0`)** — all autonomy classes ship in `Review`; D32 hard floors enforced in server code. |
| **Response time at D38 size (250K concepts / 2M edges)** | `< 1s` p95 context & path, `< 30s` first load | Yes | **MET on both real databases (Slice 7, B11; reproducible script [`benchmarks/d38-real-db-scale-benchmark.mjs`](benchmarks/d38-real-db-scale-benchmark.mjs) & [`benchmarks/d38-real-db-scale-results.json`](benchmarks/d38-real-db-scale-results.json), re-measured at `a3c5d511bf`)** — after `AfterKey` keyset paging, joinless edge preload, visibility batching, and live per-provider Canon graph flag resolution (cold first load, `N=20` warm queries): **PostgreSQL 16** `18.98s` first load (down from `35.69s`), `102.65ms` expand p95 (`p50 37.45ms`), `52.33ms` path p95 (`p50 34.57ms`); **SQL Server 2022** `16.09s` first load (down from `66.40s`), `118.74ms` expand p95 (down from `2,064ms`), `123.86ms` path p95 (down from `1,765ms`); unrequested graphs stay unloaded (`false`). |
| **Extraction recall (Strong tier, D57/D72/D73)** | Concepts `>= 0.70`, Edges `>= 0.50` | Yes | **Missed (`0.54` / `0.46` Wave 1b Strong — WAIVED IN WRITING under Q1, 2026-12-06)**; Slice 7 1-run Draft pass (not like-for-like; Strong not re-run; run `1e396ff3-0adf-4878-b772-adfa0c485676`) scored `0.5217` / `0.3750` (`canon-punch-list.md` **B6 / B12 / C18**). |
| **Answer accuracy (D51 full size, 60 Qs / 2 graphs)** | Accuracy `>= 0.85`, Wins `>= 80%`, Losses `<= 10%` | Yes | **Wave 4 60-Q / 2-graph baseline:** `0.7675` acc & `55%` wins missed (**WAIVED IN WRITING under Q1, 2026-12-06**), `1.7%` losses met. **Slice 7 smaller 10-Q / 1-graph `IT197` pass (not like-for-like):** `0.8050` acc, `60%` wins (`6W / 2L / 2T`), **`20%` losses (`2/10`) MISSED vs. `<= 10%`** — requires sponsor waiver/acknowledgment (NOT "losses met"; `canon-punch-list.md` **B7 / B12 / C18**). |
| **Judged precision (D49)** | `>= 0.80` | Reported | `81/100` (`0.81`) — pending human audit response (`C2`). |
| **Canon citation share** | `>= 90%` approved cited; `0%` unapproved cited as Canon | Reported | **Approved share MISSED (`80.0%` per-answer `8/10`; `44.44%` scorecard `Cited/(Injected+Cited)` `8/18` on live `IT197`); unapproved-as-Canon MET (`0.0%`, `0/10`)** — computed programmatically in `packages/MJCoreEntities/src/graph/CanonCitationShare.ts` (`canon-punch-list.md` **B13**; non-merge-holding). |
| **Reviewer minutes/decision & AI–human agreement** | `< 1m` low / `< 5m` high; `> 95%` over `>= 50` for suggestion | Reported | Telemetry & fleet view (`D41`) live; measured over first 30 days post-merge. |

All new autonomous/background behaviours ship **switched off** (`Review` mode, dreaming/harness refiner off, retrospective proposals off, D46 pre-action policy hook off, Ossie/SKOS/Bundle importers dry-run by default, scheduled contradiction sweep and metric-trigger jobs `Disabled`).
