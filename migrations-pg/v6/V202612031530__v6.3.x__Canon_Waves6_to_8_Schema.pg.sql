-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612031530__v6.3.x__Canon_Waves6_to_8_Schema.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */
/* Migration: Canon Waves 6–8 Unified Schema */
/* Version:   v6.3.x */
/* Target:    MemberJunction Core (__mj) */
/* Purpose: */
/*   1. Slice 7.1 — Extraction Evaluation Persistence (D49 / D59 / D69 / D73): */
/*      - __mj.GraphExtractionEvaluationRun (per-run model, */
/*        config, prompt hash, DECIMAL(19,8) cost, D59 CountsTowardQuality flag, */
/*        strict concept/edge scores, D73 name-matched/type-differs count, */
/*        D49/D69 judged precision + human judged precision & agreement) */
/*      - __mj.GraphExtractionEvaluationItem (gold-set recall */
/*        items and D49 predicted judged-sample items with D69 HumanVerdict) */
/*   2. Slice 7.1 — Canon Health Scorecard Persistence (U6 / D47 / D50 / D51 / A56 / A57): */
/*      - __mj.GraphScorecardRun (per-graph scorecard runs, */
/*        GraphID NOT NULL, operational health counts, narrative ReportJSON) */
/*      - __mj.GraphScorecardMeasure (typed D50/D51/D47 */
/*        measures per run & group with MeasuredValue, TargetValue, TargetMet, */
/*        and HoldsMerge flag) */
/*   3. Slice 8.2 — Canon Metric Threshold Triggers (A56 / S9 / S10): */
/*      - __mj.GraphMetricTrigger (GraphID NOT NULL, */
/*        RunAsUserID NOT NULL, DECIMAL(28,6) thresholds; pure config table */
/*        with last state read from latest GraphMetricTriggerEvent) */
/*      - __mj.GraphMetricTriggerEvent (GraphID NOT NULL, */
/*        DECIMAL(28,6) values, filtered unique index enforcing at most one */
/*        open breach event per trigger) */
/*   4. Existing-Table Lookup Indexes (S5): */
/*      - Two GraphEdge composite indexes matching active GraphEngine.ts */
/*        source/target lookups. */
/* ============================================================================= */
/* ============================================================================= */
/* 1. GraphExtractionEvaluationRun (Slice 7.1 — Extraction Eval Runs) */
/* ============================================================================= */
CREATE TABLE __mj."GraphExtractionEvaluationRun" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "CorpusName" VARCHAR(255) NOT NULL,
  "CorpusVersion" VARCHAR(50) NOT NULL,
  "ScorerVersion" VARCHAR(50) NOT NULL,
  "ExtractorName" VARCHAR(255) NOT NULL,
  "Tier" VARCHAR(30) NOT NULL DEFAULT (
    'Strong'
  ),
  "CountsTowardQuality" BOOLEAN NOT NULL DEFAULT TRUE,
  "GraphID" UUID NULL,
  "AIModelID" UUID NULL,
  "AIConfigurationID" UUID NULL,
  "PromptID" UUID NULL,
  "PromptHash" VARCHAR(64) NOT NULL,
  "EffortLevel" INT NULL,
  "ScheduledJobRunID" UUID NULL,
  "AuditRequestID" UUID NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Running'
  ),
  "StartedAt" TIMESTAMPTZ NOT NULL DEFAULT (
    NOW()
  ),
  "CompletedAt" TIMESTAMPTZ NULL,
  "DocumentCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "ModelCallCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "TotalCostUSD" DECIMAL(19, 8) NULL,
  "CostUnknown" BOOLEAN NOT NULL DEFAULT FALSE,
  "GoldConceptCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "PredictedConceptCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "MatchedConceptCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "ConceptPrecision" DECIMAL(5, 4) NOT NULL DEFAULT (
    (
      0
    )
  ),
  "ConceptRecall" DECIMAL(5, 4) NOT NULL DEFAULT (
    (
      0
    )
  ),
  "ConceptF1" DECIMAL(5, 4) NOT NULL DEFAULT (
    (
      0
    )
  ),
  "GoldEdgeCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "PredictedEdgeCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "MatchedEdgeCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "EdgePrecision" DECIMAL(5, 4) NOT NULL DEFAULT (
    (
      0
    )
  ),
  "EdgeRecall" DECIMAL(5, 4) NOT NULL DEFAULT (
    (
      0
    )
  ),
  "EdgeF1" DECIMAL(5, 4) NOT NULL DEFAULT (
    (
      0
    )
  ),
  "NameMatchedTypeDiffersCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "JudgedSampleSize" INT NULL,
  "JudgedPrecision" DECIMAL(5, 4) NULL,
  "HumanJudgedPrecision" DECIMAL(5, 4) NULL,
  "HumanJudgeAgreement" DECIMAL(5, 4) NULL,
  "JudgedHumanVerified" BOOLEAN NOT NULL DEFAULT FALSE,
  "Details" TEXT NULL,
  "ErrorMessage" TEXT NULL,
  CONSTRAINT "PK_GraphExtractionEvaluationRun" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_GraphExtEvalRun_Graph" FOREIGN KEY ("GraphID") REFERENCES __mj."Graph" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "FK_GraphExtEvalRun_AIModel" FOREIGN KEY ("AIModelID") REFERENCES __mj."AIModel" (
    "ID"
  ),
  CONSTRAINT "FK_GraphExtEvalRun_AIConfig" FOREIGN KEY ("AIConfigurationID") REFERENCES __mj."AIConfiguration" (
    "ID"
  ) ON DELETE SET NULL,
  CONSTRAINT "FK_GraphExtEvalRun_Prompt" FOREIGN KEY ("PromptID") REFERENCES __mj."AIPrompt" (
    "ID"
  ) ON DELETE SET NULL,
  CONSTRAINT "FK_GraphExtEvalRun_JobRun" FOREIGN KEY ("ScheduledJobRunID") REFERENCES __mj."ScheduledJobRun" (
    "ID"
  ),
  CONSTRAINT "FK_GraphExtEvalRun_AuditReq" FOREIGN KEY ("AuditRequestID") REFERENCES __mj."AIAgentRequest" (
    "ID"
  ),
  CONSTRAINT "CK_GraphExtEvalRun_Tier" CHECK ("Tier" IN ('Strong', 'Draft', 'Replay')),
  CONSTRAINT "CK_GraphExtEvalRun_ReplayNoQuality" CHECK ("Tier" <> 'Replay' OR "CountsTowardQuality" = FALSE),
  CONSTRAINT "CK_GraphExtEvalRun_Status" CHECK ("Status" IN ('Running', 'Completed', 'Failed', 'Cancelled', 'Timeout')),
  CONSTRAINT "CK_GraphExtEvalRun_Cost" CHECK ("TotalCostUSD" IS NULL OR "TotalCostUSD" >= 0),
  CONSTRAINT "CK_GraphExtEvalRun_ConceptMetrics" CHECK ("ConceptPrecision" >= 0
  AND "ConceptPrecision" <= 1
  AND "ConceptRecall" >= 0
  AND "ConceptRecall" <= 1
  AND "ConceptF1" >= 0
  AND "ConceptF1" <= 1),
  CONSTRAINT "CK_GraphExtEvalRun_EdgeMetrics" CHECK ("EdgePrecision" >= 0
  AND "EdgePrecision" <= 1
  AND "EdgeRecall" >= 0
  AND "EdgeRecall" <= 1
  AND "EdgeF1" >= 0
  AND "EdgeF1" <= 1),
  CONSTRAINT "CK_GraphExtEvalRun_JudgedPrec" CHECK ((
    "JudgedPrecision" IS NULL
    OR (
      "JudgedPrecision" >= 0 AND "JudgedPrecision" <= 1
    )
  )
  AND (
    "HumanJudgedPrecision" IS NULL
    OR (
      "HumanJudgedPrecision" >= 0 AND "HumanJudgedPrecision" <= 1
    )
  )
  AND (
    "HumanJudgeAgreement" IS NULL
    OR (
      "HumanJudgeAgreement" >= 0 AND "HumanJudgeAgreement" <= 1
    )
  )),
  CONSTRAINT "CK_GraphExtEvalRun_Counts" CHECK ("DocumentCount" >= 0
  AND "ModelCallCount" >= 0
  AND "GoldConceptCount" >= 0
  AND "PredictedConceptCount" >= 0
  AND "MatchedConceptCount" >= 0
  AND "GoldEdgeCount" >= 0
  AND "PredictedEdgeCount" >= 0
  AND "MatchedEdgeCount" >= 0
  AND "NameMatchedTypeDiffersCount" >= 0
  AND (
    "JudgedSampleSize" IS NULL OR "JudgedSampleSize" >= 0
  ))
);

CREATE INDEX "IX_GraphExtEvalRun_Corpus_Tier_StartedAt" ON __mj."GraphExtractionEvaluationRun"("CorpusName", "Tier", "StartedAt" DESC NULLS LAST);

COMMENT ON TABLE __mj."GraphExtractionEvaluationRun" IS 'Persisted Canon graph extraction evaluation runs (Slice 7.1 / D49 / D59 / D69 / D73): records the model, AI configuration, prompt hash, cost, D59 CountsTowardQuality flag, strict concept/edge recall and precision, D73 name-matched-type-differs count, and D49/D69 judged precision plus human audit metrics.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."ID" IS 'Primary key of the extraction evaluation run.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."CorpusName" IS 'Name of the gold-set evaluation corpus scored in this run.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."CorpusVersion" IS 'Version identifier of the gold-set corpus.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."ScorerVersion" IS 'Version of the gold-set scorer (e.g., 1.4.1 under D73) used to compute these scores.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."ExtractorName" IS 'Identifier of the extractor pipeline or configuration evaluated.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."Tier" IS 'Extraction evaluation tier (D57/D59): Strong, Draft, or Replay.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."CountsTowardQuality" IS 'Whether this run counts toward Canon quality scorecards; always 0 for Replay tier runs (D59).';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."GraphID" IS 'Optional semantic graph targeted by this evaluation run; NULL only for corpus-level runs tied to no graph (restricted to graph administrators under A56). Cascades on graph delete (A59) so graph-scoped runs never turn into corpus runs.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."AIModelID" IS 'Primary AI model executed by the extractor during this run.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."AIConfigurationID" IS 'AI Configuration (strong/draft tier) resolved for this extraction run.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."PromptID" IS 'AI Prompt executed for concept and edge extraction.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."PromptHash" IS 'SHA-256 hex digest of the extraction prompt template text at run time.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."EffortLevel" IS 'Optional model reasoning effort level configured for this run.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."ScheduledJobRunID" IS 'Optional scheduled job run that triggered this evaluation.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."AuditRequestID" IS 'Optional D69 MJ: AI Agent Requests record raised for human verification of the judged precision sample.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."Status" IS 'Execution status of the evaluation run: Running, Completed, Failed, Cancelled, or Timeout.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."StartedAt" IS 'UTC timestamp when the evaluation run started.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."CompletedAt" IS 'UTC timestamp when the evaluation run completed; NULL while running.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."DocumentCount" IS 'Number of corpus documents evaluated.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."ModelCallCount" IS 'Total LLM calls executed across all documents in this run.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."TotalCostUSD" IS 'Total recorded USD spend across extraction calls in this run (DECIMAL(19,8) matching MJ cost precision).';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."CostUnknown" IS 'True when one or more model calls lacked finite USD cost reporting (A2).';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."GoldConceptCount" IS 'Total gold-labeled concepts across the evaluated corpus.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."PredictedConceptCount" IS 'Total concepts predicted by the extractor across the corpus.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."MatchedConceptCount" IS 'Number of gold concepts strictly matched by both canonical name and concept type.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."ConceptPrecision" IS 'Micro-averaged strict concept precision in [0, 1].';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."ConceptRecall" IS 'Micro-averaged strict concept recall in [0, 1] (headline D50 recall metric).';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."ConceptF1" IS 'Micro-averaged strict concept F1 score in [0, 1].';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."GoldEdgeCount" IS 'Total gold-labeled semantic edges across the evaluated corpus.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."PredictedEdgeCount" IS 'Total semantic edges predicted by the extractor across the corpus.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."MatchedEdgeCount" IS 'Number of gold edges strictly matched in source, edge type, and target.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."EdgePrecision" IS 'Micro-averaged strict edge precision in [0, 1].';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."EdgeRecall" IS 'Micro-averaged strict edge recall in [0, 1] (headline D50 edge recall metric).';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."EdgeF1" IS 'Micro-averaged strict edge F1 score in [0, 1].';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."NameMatchedTypeDiffersCount" IS 'Non-gating D73 count of unmatched gold concepts whose normalized name matched a predicted concept with a different ConceptType.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."JudgedSampleSize" IS 'Number of predicted concepts and edges sampled for cross-vendor judged precision (D49).';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."JudgedPrecision" IS 'Cross-vendor LLM judged precision score in [0, 1] computed over the D49 sample.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."HumanJudgedPrecision" IS 'Human-verified judged precision score in [0, 1] computed from D69 reviewer verdicts over the sampled predicted items.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."HumanJudgeAgreement" IS 'Fraction in [0, 1] of sampled predicted items where the human D69 reviewer verdict agreed with the cross-vendor LLM judge.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."JudgedHumanVerified" IS 'True once a human reviewer has answered the D69 audit request for the judged precision sample.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."Details" IS 'Structured JSON details including domain breakdown, macro metrics, scorer options, and run provenance.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."ErrorMessage" IS 'Error diagnostic message if Status is Failed, Cancelled, or Timeout.';

/* ============================================================================= */
/* 2. GraphExtractionEvaluationItem (Slice 7.1 — Gold Recall & D49 Judged Items) */
/* ============================================================================= */
CREATE TABLE __mj."GraphExtractionEvaluationItem" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "EvaluationRunID" UUID NOT NULL,
  "DocumentKey" VARCHAR(200) NOT NULL,
  "Domain" VARCHAR(100) NULL,
  "ItemKind" VARCHAR(30) NOT NULL,
  "ItemName" VARCHAR(500) NOT NULL,
  "ItemType" VARCHAR(100) NOT NULL,
  "TargetItemName" VARCHAR(500) NULL,
  "Outcome" VARCHAR(40) NOT NULL,
  "MatchedName" VARCHAR(500) NULL,
  "MatchedType" VARCHAR(100) NULL,
  "HumanVerdict" VARCHAR(30) NULL,
  "PromptRunID" UUID NULL,
  "Details" TEXT NULL,
  CONSTRAINT "PK_GraphExtractionEvaluationItem" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_GraphExtEvalItem_EvalRun" FOREIGN KEY ("EvaluationRunID") REFERENCES __mj."GraphExtractionEvaluationRun" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "FK_GraphExtEvalItem_PromptRun" FOREIGN KEY ("PromptRunID") REFERENCES __mj."AIPromptRun" (
    "ID"
  ) ON DELETE SET NULL,
  CONSTRAINT "CK_GraphExtEvalItem_ItemKind" CHECK ("ItemKind" IN ('Gold Concept', 'Gold Edge', 'Predicted Concept', 'Predicted Edge')),
  CONSTRAINT "CK_GraphExtEvalItem_Outcome" CHECK ("Outcome" IN (
    'Found',
    'Missed',
    'Name Matched Type Differs',
    'Judged Supported',
    'Judged Unsupported'
  )),
  CONSTRAINT "CK_GraphExtEvalItem_HumanVerdict" CHECK ("HumanVerdict" IS NULL
  OR "HumanVerdict" IN ('Supported', 'Unsupported', 'Uncertain')),
  CONSTRAINT "CK_GraphExtEvalItem_EdgeTarget" CHECK ((
    "ItemKind" IN ('Gold Concept', 'Predicted Concept') AND "TargetItemName" IS NULL
  )
  OR (
    "ItemKind" IN ('Gold Edge', 'Predicted Edge') AND NOT "TargetItemName" IS NULL
  )),
  CONSTRAINT "CK_GraphExtEvalItem_KindOutcome" CHECK ((
    "ItemKind" IN ('Gold Concept', 'Gold Edge')
    AND "Outcome" IN ('Found', 'Missed', 'Name Matched Type Differs')
  )
  OR (
    "ItemKind" IN ('Predicted Concept', 'Predicted Edge')
    AND "Outcome" IN ('Judged Supported', 'Judged Unsupported')
  ))
);

CREATE INDEX "IX_GraphExtEvalItem_Run_Kind_Outcome" ON __mj."GraphExtractionEvaluationItem"("EvaluationRunID", "ItemKind", "Outcome");

CREATE INDEX "IX_GraphExtEvalItem_Run_Doc" ON __mj."GraphExtractionEvaluationItem"("EvaluationRunID", "DocumentKey");

COMMENT ON TABLE __mj."GraphExtractionEvaluationItem" IS 'Per-item outcome rows for a GraphExtractionEvaluationRun (Slice 7.1 / D49 / D69): records both gold-set recall items (Found, Missed, Name Matched Type Differs) and D49 predicted judged-sample items (Judged Supported, Judged Unsupported) with optional D69 human reviewer verdicts.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."ID" IS 'Primary key of the evaluation item outcome row.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."EvaluationRunID" IS 'Parent GraphExtractionEvaluationRun record.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."DocumentKey" IS 'Path or corpus document key identifying the document containing this evaluated item.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."Domain" IS 'Business domain label of the corpus document.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."ItemKind" IS 'Kind of item evaluated: Gold Concept, Gold Edge, Predicted Concept, or Predicted Edge.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."ItemName" IS 'Canonical name of the concept or source endpoint of the edge being evaluated.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."ItemType" IS 'ConceptType name (for Concept items) or EdgeType name (for Edge items).';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."TargetItemName" IS 'Target endpoint canonical name when ItemKind is Gold Edge or Predicted Edge; NULL for Concept items.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."Outcome" IS 'Evaluation outcome: Found, Missed, or Name Matched Type Differs for gold items; Judged Supported or Judged Unsupported for D49 predicted items.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."MatchedName" IS 'Predicted surface name that matched this gold item when Found or Name Matched Type Differs.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."MatchedType" IS 'Predicted concept type or edge type when Found or Name Matched Type Differs.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."HumanVerdict" IS 'Optional D69 human reviewer verdict (Supported, Unsupported, or Uncertain) for sampled predicted items.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."PromptRunID" IS 'Optional link to the MJ: AI Prompt Runs record that extracted this document section.';

COMMENT ON COLUMN __mj."GraphExtractionEvaluationItem"."Details" IS 'Optional JSON diagnostic payload for equivalence resolution, judge rationale, and mismatch details.';

/* ============================================================================= */
/* 3. GraphScorecardRun (Slice 7.1 — Per-Graph Canon Health Scorecard Snapshots) */
/* ============================================================================= */
CREATE TABLE __mj."GraphScorecardRun" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "GraphID" UUID NOT NULL,
  "ScheduledJobRunID" UUID NULL,
  "ExtractionEvaluationRunID" UUID NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Running'
  ),
  "OverallHealth" VARCHAR(20) NULL,
  "WindowDays" INT NOT NULL DEFAULT (
    (
      30
    )
  ),
  "StartedAt" TIMESTAMPTZ NOT NULL DEFAULT (
    NOW()
  ),
  "CompletedAt" TIMESTAMPTZ NULL,
  "StaleApprovalCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "UnusedMemberCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "RejectedProposalCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "OpenContradictionCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "GapAlertCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "NearDuplicateGroupCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "PolicyReversalCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "ReportJSON" TEXT NULL,
  "SummaryMarkdown" TEXT NULL,
  "ErrorMessage" TEXT NULL,
  CONSTRAINT "PK_GraphScorecardRun" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_GraphScorecardRun_Graph" FOREIGN KEY ("GraphID") REFERENCES __mj."Graph" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "FK_GraphScorecardRun_JobRun" FOREIGN KEY ("ScheduledJobRunID") REFERENCES __mj."ScheduledJobRun" (
    "ID"
  ),
  CONSTRAINT "FK_GraphScorecardRun_ExtEvalRun" FOREIGN KEY ("ExtractionEvaluationRunID") REFERENCES __mj."GraphExtractionEvaluationRun" (
    "ID"
  ),
  CONSTRAINT "CK_GraphScorecardRun_Status" CHECK ("Status" IN ('Running', 'Completed', 'Failed', 'Cancelled', 'Timeout')),
  CONSTRAINT "CK_GraphScorecardRun_Health" CHECK ("OverallHealth" IS NULL OR "OverallHealth" IN ('Green', 'Yellow', 'Red')),
  CONSTRAINT "CK_GraphScorecardRun_Counts" CHECK ("WindowDays" >= 1
  AND "StaleApprovalCount" >= 0
  AND "UnusedMemberCount" >= 0
  AND "RejectedProposalCount" >= 0
  AND "OpenContradictionCount" >= 0
  AND "GapAlertCount" >= 0
  AND "NearDuplicateGroupCount" >= 0
  AND "PolicyReversalCount" >= 0)
);

CREATE INDEX "IX_GraphScorecardRun_Graph_StartedAt" ON __mj."GraphScorecardRun"("GraphID", "StartedAt" DESC NULLS LAST);

COMMENT ON TABLE __mj."GraphScorecardRun" IS 'Persisted per-graph Canon Health Scorecard runs (Slice 7.1 / U6 / A56 / A57): captures operational governance counts, triage health, and narrative summaries for a single graph; typed D50/D51/D47 measures live in child GraphScorecardMeasure rows and fleet views aggregate readable graphs at read time.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."ID" IS 'Primary key of the Canon health scorecard run.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."GraphID" IS 'Required target graph evaluated by this scorecard run (A56); deleting the graph cascades its scorecard snapshots.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."ScheduledJobRunID" IS 'Optional scheduled job run that executed this scorecard.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."ExtractionEvaluationRunID" IS 'Latest extraction evaluation run linked into this scorecard report for run-over-run comparison (no-action FK under A59 so Graph deletion keeps a single cascade path).';

COMMENT ON COLUMN __mj."GraphScorecardRun"."Status" IS 'Run lifecycle status: Running, Completed, Failed, Cancelled, or Timeout.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."OverallHealth" IS 'Overall triage verdict for this scorecard: Green, Yellow, or Red.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."WindowDays" IS 'Trailing window in days evaluated for usage, rejections, and gap alerts.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."StartedAt" IS 'UTC timestamp when scorecard generation started.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."CompletedAt" IS 'UTC timestamp when scorecard generation completed.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."StaleApprovalCount" IS 'Count of Canon members whose approval fingerprint is currently Stale.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."UnusedMemberCount" IS 'Count of approved Canon members with zero recorded usage in the trailing window.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."RejectedProposalCount" IS 'Count of proposals rejected for contract or review failure in the trailing window.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."OpenContradictionCount" IS 'Count of open Contradicts edges awaiting human steward resolution.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."GapAlertCount" IS 'Count of NO_MATCH and AMBIGUOUS_CONCEPT gap alerts recorded in the trailing window.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."NearDuplicateGroupCount" IS 'Count of candidate near-duplicate concept clusters surfaced by MJ clustering (D67).';

COMMENT ON COLUMN __mj."GraphScorecardRun"."PolicyReversalCount" IS 'Count of policy-approved proposals later reversed by human review (D50 target: 0).';

COMMENT ON COLUMN __mj."GraphScorecardRun"."ReportJSON" IS 'Narrative JSON findings for the scorecard report (triage notes, near-duplicate cluster details, per-proposer summaries); typed D50/D51/D47 numeric measures are stored in GraphScorecardMeasure.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."SummaryMarkdown" IS 'Human-readable markdown summary of the Canon health scorecard report.';

COMMENT ON COLUMN __mj."GraphScorecardRun"."ErrorMessage" IS 'Error diagnostic message if Status is Failed, Cancelled, or Timeout.';

/* ============================================================================= */
/* 4. GraphScorecardMeasure (Slice 7.1 — Typed D50 / D51 / D47 Scorecard Measures) */
/* ============================================================================= */
CREATE TABLE __mj."GraphScorecardMeasure" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "ScorecardRunID" UUID NOT NULL,
  "MeasureName" VARCHAR(150) NOT NULL,
  "MeasureGroup" VARCHAR(100) NOT NULL DEFAULT (
    'Overall'
  ),
  "Unit" VARCHAR(50) NULL,
  "MeasuredValue" DECIMAL(28, 6) NULL,
  "TargetValue" DECIMAL(28, 6) NULL,
  "TargetOperator" VARCHAR(30) NULL,
  "TargetMet" BOOLEAN NULL,
  "HoldsMerge" BOOLEAN NOT NULL DEFAULT FALSE,
  "SampleSize" INT NULL,
  "Details" TEXT NULL,
  CONSTRAINT "PK_GraphScorecardMeasure" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_GraphScorecardMeasure_Run" FOREIGN KEY ("ScorecardRunID") REFERENCES __mj."GraphScorecardRun" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "UQ_GraphScorecardMeasure_Run_Name_Group" UNIQUE NULLS NOT DISTINCT (
    "ScorecardRunID",
    "MeasureName",
    "MeasureGroup"
  ),
  CONSTRAINT "CK_GraphScorecardMeasure_TargetOp" CHECK ("TargetOperator" IS NULL
  OR "TargetOperator" IN (
    'Greater Than',
    'Greater Than Or Equal',
    'Less Than',
    'Less Than Or Equal',
    'Equal'
  )),
  CONSTRAINT "CK_GraphScorecardMeasure_SampleSize" CHECK ("SampleSize" IS NULL OR "SampleSize" >= 0)
);

COMMENT ON TABLE __mj."GraphScorecardMeasure" IS 'Typed per-measure rows for a GraphScorecardRun (Decision A57 / D47 / D50 / D51): stores every scorecard measure (extraction recall, judged precision, per-group D51 answer accuracy, D47 synonym comparisons, citation share, reviewer minutes by impact, AI-person agreement, visibility leaks, latency) with its target, met status, and merge-hold flag.';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."ID" IS 'Primary key of the scorecard measure row.';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."ScorecardRunID" IS 'Parent GraphScorecardRun record; cascades on run delete.';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."MeasureName" IS 'Canonical name of the D50, D51, or D47 measure recorded in this row.';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."MeasureGroup" IS 'Slice or group label for this measure (for example a D51 question group or impact tier; defaults to Overall).';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."Unit" IS 'Optional display unit for MeasuredValue and TargetValue (for example Ratio, Count, Minutes, Milliseconds, Tokens, or USD).';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."MeasuredValue" IS 'Observed numeric value for this measure; NULL if not measurable on this run.';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."TargetValue" IS 'Optional target threshold value defined for this measure (D50).';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."TargetOperator" IS 'Comparison operator used to evaluate MeasuredValue against TargetValue.';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."TargetMet" IS 'Whether MeasuredValue satisfied TargetValue under TargetOperator; NULL when no target or measurement exists.';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."HoldsMerge" IS 'True when failing this measure blocks the D50 merge gate.';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."SampleSize" IS 'Optional sample count underlying MeasuredValue (for example number of questions or decisions evaluated).';

COMMENT ON COLUMN __mj."GraphScorecardMeasure"."Details" IS 'Optional JSON breakdown or diagnostic notes for this measure.';

/* ============================================================================= */
/* 5. GraphMetricTrigger (Slice 8.2 — Canon Metric Threshold Triggers) */
/* ============================================================================= */
CREATE TABLE __mj."GraphMetricTrigger" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "GraphID" UUID NOT NULL,
  "GraphConceptID" UUID NOT NULL,
  "QueryID" UUID NULL,
  "RunAsUserID" UUID NOT NULL,
  "Name" VARCHAR(255) NOT NULL,
  "Description" TEXT NULL,
  "ValueFieldName" VARCHAR(255) NOT NULL,
  "ComparisonOperator" VARCHAR(30) NOT NULL,
  "ThresholdValue" DECIMAL(28, 6) NOT NULL,
  "UpperThresholdValue" DECIMAL(28, 6) NULL,
  "Severity" VARCHAR(20) NOT NULL DEFAULT (
    'Warning'
  ),
  "CooldownMinutes" INT NOT NULL DEFAULT (
    (
      60
    )
  ),
  "IsActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "ActionID" UUID NULL,
  "NotifyUserID" UUID NULL,
  "NotifyRoleID" UUID NULL,
  "QueryParameters" TEXT NULL,
  CONSTRAINT "PK_GraphMetricTrigger" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_GraphMetricTrigger_Graph" FOREIGN KEY ("GraphID") REFERENCES __mj."Graph" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "FK_GraphMetricTrigger_Concept" FOREIGN KEY ("GraphConceptID") REFERENCES __mj."GraphConcept" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "FK_GraphMetricTrigger_Query" FOREIGN KEY ("QueryID") REFERENCES __mj."Query" (
    "ID"
  ),
  CONSTRAINT "FK_GraphMetricTrigger_RunAsUser" FOREIGN KEY ("RunAsUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_GraphMetricTrigger_Action" FOREIGN KEY ("ActionID") REFERENCES __mj."Action" (
    "ID"
  ),
  CONSTRAINT "FK_GraphMetricTrigger_NotifyUser" FOREIGN KEY ("NotifyUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_GraphMetricTrigger_NotifyRole" FOREIGN KEY ("NotifyRoleID") REFERENCES __mj."Role" (
    "ID"
  ),
  CONSTRAINT "UQ_GraphMetricTrigger_Concept_Name" UNIQUE NULLS NOT DISTINCT (
    "GraphConceptID",
    "Name"
  ),
  CONSTRAINT "CK_GraphMetricTrigger_Operator" CHECK ("ComparisonOperator" IN (
    'Greater Than',
    'Greater Than Or Equal',
    'Less Than',
    'Less Than Or Equal',
    'Equal',
    'Not Equal',
    'Outside Range',
    'Inside Range'
  )),
  CONSTRAINT "CK_GraphMetricTrigger_Severity" CHECK ("Severity" IN ('Info', 'Warning', 'Critical')),
  CONSTRAINT "CK_GraphMetricTrigger_Cooldown" CHECK ("CooldownMinutes" >= 0),
  CONSTRAINT "CK_GraphMetricTrigger_RangeBounds" CHECK ((
    "ComparisonOperator" IN ('Outside Range', 'Inside Range')
    AND NOT "UpperThresholdValue" IS NULL
    AND "UpperThresholdValue" >= "ThresholdValue"
  )
  OR (
    NOT "ComparisonOperator" IN ('Outside Range', 'Inside Range')
    AND "UpperThresholdValue" IS NULL
  ))
);

CREATE INDEX "IX_GraphMetricTrigger_Graph_Active" ON __mj."GraphMetricTrigger"("GraphID", "IsActive");

COMMENT ON TABLE __mj."GraphMetricTrigger" IS 'Threshold trigger definitions attached to Canon Metric concepts (Slice 8.2 / A56 / S10): executes the measuring query under RunAsUserID on a schedule and records transitions in GraphMetricTriggerEvent. Current trigger state is read from the latest GraphMetricTriggerEvent rather than mutated on this config table.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."ID" IS 'Primary key of the metric trigger definition.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."GraphID" IS 'Semantic graph owning this trigger (A56); deleting the graph cascades its triggers. Slice 8.2 ships a server Save guard that derives GraphID from GraphConceptID, never accepts it from the client, and refuses cross-graph concept references (A61).';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."GraphConceptID" IS 'Metric GraphConcept monitored by this trigger; deleting the concept cascades its triggers so evidence retraction never blocks on trigger FKs.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."QueryID" IS 'Optional explicit measuring Query; when NULL (including after a linked Query is deleted), the sweep resolves the concept''s approved Measures edge query (or records an Error event if none exists).';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."RunAsUserID" IS 'Required user whose permissions govern executing the measuring query during scheduled sweeps (S10).';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."Name" IS 'Unique display name of this trigger within the monitored metric concept.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."Description" IS 'Human-readable description of the business condition this trigger watches.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."ValueFieldName" IS 'Name of the numeric result column returned by the measuring query to compare against the threshold.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."ComparisonOperator" IS 'Comparison operator applied between the measured value and threshold bounds.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."ThresholdValue" IS 'Primary (or lower-bound, for range operators) numeric threshold value (DECIMAL(28,6)).';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."UpperThresholdValue" IS 'Upper-bound numeric threshold (DECIMAL(28,6)) required for Outside Range and Inside Range operators; NULL otherwise.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."Severity" IS 'Severity level stamped on raised events: Info, Warning, or Critical.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."CooldownMinutes" IS 'Minimum minutes between consecutive breach events for this trigger (0 disables cooldown throttling).';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."IsActive" IS 'Whether this trigger is evaluated on scheduled sweeps.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."ActionID" IS 'Optional MJ Action invoked when a breach event fires.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."NotifyUserID" IS 'Optional user notified when a breach event fires.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."NotifyRoleID" IS 'Optional role notified when a breach event fires.';

COMMENT ON COLUMN __mj."GraphMetricTrigger"."QueryParameters" IS 'Optional JSON object of named parameters passed to the measuring query.';

/* ============================================================================= */
/* 6. GraphMetricTriggerEvent (Slice 8.2 — Threshold Crossing Event Log) */
/* ============================================================================= */
CREATE TABLE __mj."GraphMetricTriggerEvent" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "MetricTriggerID" UUID NOT NULL,
  "GraphID" UUID NOT NULL,
  "QueryID" UUID NULL,
  "ScheduledJobRunID" UUID NULL,
  "EventType" VARCHAR(20) NOT NULL,
  "MeasuredValue" DECIMAL(28, 6) NULL,
  "ThresholdValue" DECIMAL(28, 6) NOT NULL,
  "UpperThresholdValue" DECIMAL(28, 6) NULL,
  "ComparisonOperator" VARCHAR(30) NOT NULL,
  "Severity" VARCHAR(20) NOT NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Open'
  ),
  "AcknowledgedByUserID" UUID NULL,
  "AcknowledgedAt" TIMESTAMPTZ NULL,
  "Details" TEXT NULL,
  "TriggeredAt" TIMESTAMPTZ NOT NULL DEFAULT (
    NOW()
  ),
  CONSTRAINT "PK_GraphMetricTriggerEvent" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_GraphMetricTrigEvt_Trigger" FOREIGN KEY ("MetricTriggerID") REFERENCES __mj."GraphMetricTrigger" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "FK_GraphMetricTrigEvt_Graph" FOREIGN KEY ("GraphID") REFERENCES __mj."Graph" (
    "ID"
  ),
  CONSTRAINT "FK_GraphMetricTrigEvt_Query" FOREIGN KEY ("QueryID") REFERENCES __mj."Query" (
    "ID"
  ) ON DELETE SET NULL,
  CONSTRAINT "FK_GraphMetricTrigEvt_JobRun" FOREIGN KEY ("ScheduledJobRunID") REFERENCES __mj."ScheduledJobRun" (
    "ID"
  ),
  CONSTRAINT "FK_GraphMetricTrigEvt_AckUser" FOREIGN KEY ("AcknowledgedByUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_GraphMetricTrigEvt_EventType" CHECK ("EventType" IN ('Breached', 'Recovered', 'Error')),
  CONSTRAINT "CK_GraphMetricTrigEvt_Operator" CHECK ("ComparisonOperator" IN (
    'Greater Than',
    'Greater Than Or Equal',
    'Less Than',
    'Less Than Or Equal',
    'Equal',
    'Not Equal',
    'Outside Range',
    'Inside Range'
  )),
  CONSTRAINT "CK_GraphMetricTrigEvt_Severity" CHECK ("Severity" IN ('Info', 'Warning', 'Critical')),
  CONSTRAINT "CK_GraphMetricTrigEvt_Status" CHECK ("Status" IN ('Open', 'Acknowledged', 'Resolved')),
  CONSTRAINT "CK_GraphMetricTrigEvt_EventStatus" CHECK ("EventType" = 'Breached' OR "Status" = 'Resolved')
);

CREATE INDEX "IX_GraphMetricTrigEvt_Trigger_Time" ON __mj."GraphMetricTriggerEvent"("MetricTriggerID", "TriggeredAt" DESC NULLS LAST);

CREATE INDEX "IX_GraphMetricTrigEvt_Graph_Status" ON __mj."GraphMetricTriggerEvent"("GraphID", "Status");

CREATE UNIQUE INDEX "UX_GraphMetricTrigEvt_OpenBreach" ON __mj."GraphMetricTriggerEvent"("MetricTriggerID") NULLS NOT DISTINCT
WHERE
  (
    "EventType" = 'Breached' AND "Status" IN ('Open', 'Acknowledged')
  );

COMMENT ON TABLE __mj."GraphMetricTriggerEvent" IS 'Event log recording when a Canon GraphMetricTrigger crosses its threshold (Breached), returns to normal (Recovered), or encounters an evaluation Error (Slice 8.2 / A56 / S10 / A60), with a filtered unique index enforcing at most one unresolved (Open or Acknowledged) breach per trigger. Events stay closed to API update; acknowledgement transitions Status, AcknowledgedByUserID, and AcknowledgedAt strictly via a Slice 8.2 Remote Operation (A60).';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."ID" IS 'Primary key of the metric trigger event.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."MetricTriggerID" IS 'Parent GraphMetricTrigger definition that raised this event (derives the monitored GraphConceptID); cascades on trigger delete.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."GraphID" IS 'Semantic graph owning this trigger event for graph-scoped visibility filtering (A56). Slice 8.2 ships a server Save guard that derives GraphID from MetricTriggerID and never accepts it from the client (A61).';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."QueryID" IS 'Approved measuring Query executed for this evaluation.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."ScheduledJobRunID" IS 'Optional scheduled job run during which this event was raised.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."EventType" IS 'Kind of trigger transition recorded: Breached, Recovered, or Error.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."MeasuredValue" IS 'Numeric value (DECIMAL(28,6)) returned by the measuring query when this event occurred; NULL on Error.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."ThresholdValue" IS 'Snapshot of the trigger''s primary (or lower) threshold (DECIMAL(28,6)) at event time.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."UpperThresholdValue" IS 'Snapshot of the trigger''s upper threshold (DECIMAL(28,6)) at event time for range operators.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."ComparisonOperator" IS 'Snapshot of the comparison operator evaluated when this event fired.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."Severity" IS 'Severity level of this event: Info, Warning, or Critical.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."Status" IS 'Triage lifecycle status of this event: Open, Acknowledged, or Resolved; non-Breached events (Recovered, Error) must be Resolved (S13).';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."AcknowledgedByUserID" IS 'User who acknowledged or resolved this event.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."AcknowledgedAt" IS 'UTC timestamp when this event was acknowledged.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."Details" IS 'Structured JSON details including query execution metadata, action invocation result, or error message.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."TriggeredAt" IS 'UTC timestamp when the threshold crossing or error event was raised.';

/* ============================================================================= */
/* 7. GraphEdge Source/Target Lookup Indexes Matching Active GraphEngine Readers (S5 / S18) */
/*    Accelerates filtered lookups by (GraphID, Status, Source/Target) in */
/*    GraphEngine.ts without wide INCLUDE payload columns (Slice 7.3 may add */
/*    covered columns back only with a benchmark measurement). */
/* ============================================================================= */
CREATE INDEX "IX_GraphEdge_Graph_Status_Source" ON __mj."GraphEdge"("GraphID", "Status", "SourceEntityID", "SourceRecordID");

CREATE INDEX "IX_GraphEdge_Graph_Status_Target" ON __mj."GraphEdge"("GraphID", "Status", "TargetEntityID", "TargetRecordID");

/* SQL generated to create new entity MJ: Graph Metric Trigger Events */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'cb292a25-675f-41df-83bf-4c1dd6c4a00a',
    'MJ: Graph Metric Trigger Events',
    'Graph Metric Trigger Events',
    'Event log recording when a Canon GraphMetricTrigger crosses its threshold (Breached), returns to normal (Recovered), or encounters an evaluation Error (Slice 8.2 / A56 / S10 / A60), with a filtered unique index enforcing at most one unresolved (Open or Acknowledged) breach per trigger. Events stay closed to API update; acknowledgement transitions Status, AcknowledgedByUserID, and AcknowledgedAt strictly via a Slice 8.2 Remote Operation (A60).',
    NULL,
    'GraphMetricTriggerEvent',
    'vwGraphMetricTriggerEvents',
    '__mj',
    TRUE,
    TRUE,
    TRUE,
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    TRUE,
    TRUE,
    TRUE,
    1000,
    NOW(),
    NOW()
  );

/* SQL generated to add entity MJ: Graph Metric Trigger Events to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    'cb292a25-675f-41df-83bf-4c1dd6c4a00a',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );

/* SQL generated to add new permission for entity MJ: Graph Metric Trigger Events for role UI */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('cb292a25-675f-41df-83bf-4c1dd6c4a00a' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  FALSE,
  FALSE,
  FALSE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('cb292a25-675f-41df-83bf-4c1dd6c4a00a' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Metric Trigger Events for role Developer */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('cb292a25-675f-41df-83bf-4c1dd6c4a00a' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('cb292a25-675f-41df-83bf-4c1dd6c4a00a' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Metric Trigger Events for role Integration */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('cb292a25-675f-41df-83bf-4c1dd6c4a00a' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('cb292a25-675f-41df-83bf-4c1dd6c4a00a' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to create new entity MJ: Graph Extraction Evaluation Runs */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '5f35d66a-90bf-4111-abfe-ba52c4a15b9f',
    'MJ: Graph Extraction Evaluation Runs',
    'Graph Extraction Evaluation Runs',
    'Persisted Canon graph extraction evaluation runs (Slice 7.1 / D49 / D59 / D69 / D73): records the model, AI configuration, prompt hash, cost, D59 CountsTowardQuality flag, strict concept/edge recall and precision, D73 name-matched-type-differs count, and D49/D69 judged precision plus human audit metrics.',
    NULL,
    'GraphExtractionEvaluationRun',
    'vwGraphExtractionEvaluationRuns',
    '__mj',
    TRUE,
    TRUE,
    TRUE,
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    TRUE,
    TRUE,
    TRUE,
    1000,
    NOW(),
    NOW()
  );

/* SQL generated to add entity MJ: Graph Extraction Evaluation Runs to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    '5f35d66a-90bf-4111-abfe-ba52c4a15b9f',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );

/* SQL generated to add new permission for entity MJ: Graph Extraction Evaluation Runs for role UI */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('5f35d66a-90bf-4111-abfe-ba52c4a15b9f' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  FALSE,
  FALSE,
  FALSE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('5f35d66a-90bf-4111-abfe-ba52c4a15b9f' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Extraction Evaluation Runs for role Developer */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('5f35d66a-90bf-4111-abfe-ba52c4a15b9f' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('5f35d66a-90bf-4111-abfe-ba52c4a15b9f' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Extraction Evaluation Runs for role Integration */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('5f35d66a-90bf-4111-abfe-ba52c4a15b9f' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('5f35d66a-90bf-4111-abfe-ba52c4a15b9f' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to create new entity MJ: Graph Extraction Evaluation Items */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'e45840b7-e80c-4b27-a5ee-f577e8eb6c90',
    'MJ: Graph Extraction Evaluation Items',
    'Graph Extraction Evaluation Items',
    'Per-item outcome rows for a GraphExtractionEvaluationRun (Slice 7.1 / D49 / D69): records both gold-set recall items (Found, Missed, Name Matched Type Differs) and D49 predicted judged-sample items (Judged Supported, Judged Unsupported) with optional D69 human reviewer verdicts.',
    NULL,
    'GraphExtractionEvaluationItem',
    'vwGraphExtractionEvaluationItems',
    '__mj',
    TRUE,
    TRUE,
    TRUE,
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    TRUE,
    TRUE,
    TRUE,
    1000,
    NOW(),
    NOW()
  );

/* SQL generated to add entity MJ: Graph Extraction Evaluation Items to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    'e45840b7-e80c-4b27-a5ee-f577e8eb6c90',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );

/* SQL generated to add new permission for entity MJ: Graph Extraction Evaluation Items for role UI */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('e45840b7-e80c-4b27-a5ee-f577e8eb6c90' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  FALSE,
  FALSE,
  FALSE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('e45840b7-e80c-4b27-a5ee-f577e8eb6c90' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Extraction Evaluation Items for role Developer */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('e45840b7-e80c-4b27-a5ee-f577e8eb6c90' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('e45840b7-e80c-4b27-a5ee-f577e8eb6c90' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Extraction Evaluation Items for role Integration */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('e45840b7-e80c-4b27-a5ee-f577e8eb6c90' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('e45840b7-e80c-4b27-a5ee-f577e8eb6c90' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to create new entity MJ: Graph Scorecard Runs */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '3cbfd508-5e5b-41be-8cad-f32e6c8a7757',
    'MJ: Graph Scorecard Runs',
    'Graph Scorecard Runs',
    'Persisted per-graph Canon Health Scorecard runs (Slice 7.1 / U6 / A56 / A57): captures operational governance counts, triage health, and narrative summaries for a single graph; typed D50/D51/D47 measures live in child GraphScorecardMeasure rows and fleet views aggregate readable graphs at read time.',
    NULL,
    'GraphScorecardRun',
    'vwGraphScorecardRuns',
    '__mj',
    TRUE,
    TRUE,
    TRUE,
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    TRUE,
    TRUE,
    TRUE,
    1000,
    NOW(),
    NOW()
  );

/* SQL generated to add entity MJ: Graph Scorecard Runs to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    '3cbfd508-5e5b-41be-8cad-f32e6c8a7757',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );

/* SQL generated to add new permission for entity MJ: Graph Scorecard Runs for role UI */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('3cbfd508-5e5b-41be-8cad-f32e6c8a7757' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  FALSE,
  FALSE,
  FALSE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('3cbfd508-5e5b-41be-8cad-f32e6c8a7757' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Scorecard Runs for role Developer */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('3cbfd508-5e5b-41be-8cad-f32e6c8a7757' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('3cbfd508-5e5b-41be-8cad-f32e6c8a7757' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Scorecard Runs for role Integration */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('3cbfd508-5e5b-41be-8cad-f32e6c8a7757' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('3cbfd508-5e5b-41be-8cad-f32e6c8a7757' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to create new entity MJ: Graph Scorecard Measures */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'b63c33a1-692e-4320-8d0c-8f51ae3cadd0',
    'MJ: Graph Scorecard Measures',
    'Graph Scorecard Measures',
    'Typed per-measure rows for a GraphScorecardRun (Decision A57 / D47 / D50 / D51): stores every scorecard measure (extraction recall, judged precision, per-group D51 answer accuracy, D47 synonym comparisons, citation share, reviewer minutes by impact, AI-person agreement, visibility leaks, latency) with its target, met status, and merge-hold flag.',
    NULL,
    'GraphScorecardMeasure',
    'vwGraphScorecardMeasures',
    '__mj',
    TRUE,
    TRUE,
    TRUE,
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    TRUE,
    TRUE,
    TRUE,
    1000,
    NOW(),
    NOW()
  );

/* SQL generated to add entity MJ: Graph Scorecard Measures to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    'b63c33a1-692e-4320-8d0c-8f51ae3cadd0',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );

/* SQL generated to add new permission for entity MJ: Graph Scorecard Measures for role UI */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('b63c33a1-692e-4320-8d0c-8f51ae3cadd0' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  FALSE,
  FALSE,
  FALSE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('b63c33a1-692e-4320-8d0c-8f51ae3cadd0' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Scorecard Measures for role Developer */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('b63c33a1-692e-4320-8d0c-8f51ae3cadd0' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('b63c33a1-692e-4320-8d0c-8f51ae3cadd0' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Scorecard Measures for role Integration */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('b63c33a1-692e-4320-8d0c-8f51ae3cadd0' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('b63c33a1-692e-4320-8d0c-8f51ae3cadd0' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to create new entity MJ: Graph Metric Triggers */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'fca7911c-8946-4c48-ac2f-326a9337d39b',
    'MJ: Graph Metric Triggers',
    'Graph Metric Triggers',
    'Threshold trigger definitions attached to Canon Metric concepts (Slice 8.2 / A56 / S10): executes the measuring query under RunAsUserID on a schedule and records transitions in GraphMetricTriggerEvent. Current trigger state is read from the latest GraphMetricTriggerEvent rather than mutated on this config table.',
    NULL,
    'GraphMetricTrigger',
    'vwGraphMetricTriggers',
    '__mj',
    TRUE,
    TRUE,
    TRUE,
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    TRUE,
    TRUE,
    TRUE,
    1000,
    NOW(),
    NOW()
  );

/* SQL generated to add entity MJ: Graph Metric Triggers to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    'fca7911c-8946-4c48-ac2f-326a9337d39b',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );

/* SQL generated to add new permission for entity MJ: Graph Metric Triggers for role UI */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('fca7911c-8946-4c48-ac2f-326a9337d39b' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  FALSE,
  FALSE,
  FALSE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('fca7911c-8946-4c48-ac2f-326a9337d39b' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Metric Triggers for role Developer */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('fca7911c-8946-4c48-ac2f-326a9337d39b' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('fca7911c-8946-4c48-ac2f-326a9337d39b' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

/* SQL generated to add new permission for entity MJ: Graph Metric Triggers for role Integration */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('fca7911c-8946-4c48-ac2f-326a9337d39b' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('fca7911c-8946-4c48-ac2f-326a9337d39b' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );

ALTER TABLE __mj."GraphMetricTrigger"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphMetricTrigger */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphMetricTrigger */
UPDATE __mj."GraphMetricTrigger" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphMetricTrigger' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphMetricTrigger" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphMetricTrigger" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphMetricTrigger"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphMetricTrigger */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphMetricTrigger */
UPDATE __mj."GraphMetricTrigger" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphMetricTrigger' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphMetricTrigger" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphMetricTrigger" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphMetricTriggerEvent"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphMetricTriggerEvent */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphMetricTriggerEvent */
UPDATE __mj."GraphMetricTriggerEvent" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphMetricTriggerEvent' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphMetricTriggerEvent" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphMetricTriggerEvent" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphMetricTriggerEvent"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphMetricTriggerEvent */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphMetricTriggerEvent */
UPDATE __mj."GraphMetricTriggerEvent" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphMetricTriggerEvent' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphMetricTriggerEvent" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphMetricTriggerEvent" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphScorecardMeasure"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphScorecardMeasure */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphScorecardMeasure */
UPDATE __mj."GraphScorecardMeasure" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphScorecardMeasure' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphScorecardMeasure" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphScorecardMeasure" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphScorecardMeasure"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphScorecardMeasure */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphScorecardMeasure */
UPDATE __mj."GraphScorecardMeasure" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphScorecardMeasure' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphScorecardMeasure" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphScorecardMeasure" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphExtractionEvaluationRun"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphExtractionEvaluationRun */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphExtractionEvaluationRun */
UPDATE __mj."GraphExtractionEvaluationRun" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphExtractionEvaluationRun' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphExtractionEvaluationRun" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphExtractionEvaluationRun" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphExtractionEvaluationRun"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphExtractionEvaluationRun */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphExtractionEvaluationRun */
UPDATE __mj."GraphExtractionEvaluationRun" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphExtractionEvaluationRun' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphExtractionEvaluationRun" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphExtractionEvaluationRun" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphScorecardRun"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphScorecardRun */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphScorecardRun */
UPDATE __mj."GraphScorecardRun" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphScorecardRun' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphScorecardRun" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphScorecardRun" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphScorecardRun"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphScorecardRun */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphScorecardRun */
UPDATE __mj."GraphScorecardRun" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphScorecardRun' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphScorecardRun" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphScorecardRun" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphExtractionEvaluationItem"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphExtractionEvaluationItem */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.GraphExtractionEvaluationItem */
UPDATE __mj."GraphExtractionEvaluationItem" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphExtractionEvaluationItem' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphExtractionEvaluationItem" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphExtractionEvaluationItem" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."GraphExtractionEvaluationItem"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphExtractionEvaluationItem */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.GraphExtractionEvaluationItem */
UPDATE __mj."GraphExtractionEvaluationItem" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'GraphExtractionEvaluationItem' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."GraphExtractionEvaluationItem" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."GraphExtractionEvaluationItem" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '84ee6da1-d567-41c6-96fc-82a27978484f' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('84ee6da1-d567-41c6-96fc-82a27978484f', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'ID', 'ID', 'Primary key of the metric trigger definition.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '79ddccb8-f788-4982-bd3a-f400cce02c90' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'GraphID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('79ddccb8-f788-4982-bd3a-f400cce02c90', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'GraphID', 'Graph ID', 'Semantic graph owning this trigger (A56); deleting the graph cascades its triggers. Slice 8.2 ships a server Save guard that derives GraphID from GraphConceptID, never accepts it from the client, and refuses cross-graph concept references (A61).', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '1A487757-9198-4346-85CE-8A5374E82FE9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b405b3b7-fb07-4631-a1ca-7ec086598a89' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'GraphConceptID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b405b3b7-fb07-4631-a1ca-7ec086598a89', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'GraphConceptID', 'Graph Concept ID', 'Metric GraphConcept monitored by this trigger; deleting the concept cascades its triggers so evidence retraction never blocks on trigger FKs.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6e5080cb-4546-4258-a3e5-439ad5b8f11b' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'QueryID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6e5080cb-4546-4258-a3e5-439ad5b8f11b', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'QueryID', 'Query ID', 'Optional explicit measuring Query; when NULL (including after a linked Query is deleted), the sweep resolves the concept''s approved Measures edge query (or records an Error event if none exists).', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '1B248F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b8b600f3-c3b6-4be2-b7d3-29ab7ec07f29' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'RunAsUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b8b600f3-c3b6-4be2-b7d3-29ab7ec07f29', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'RunAsUserID', 'Run As User ID', 'Required user whose permissions govern executing the measuring query during scheduled sweeps (S10).', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '945703fa-28b9-4a56-9786-63dddd4f9d3c' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('945703fa-28b9-4a56-9786-63dddd4f9d3c', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'Name', 'Name', 'Unique display name of this trigger within the monitored metric concept.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '76cb06e8-e592-46b6-9802-026a3a7db538' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('76cb06e8-e592-46b6-9802-026a3a7db538', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'Description', 'Description', 'Human-readable description of the business condition this trigger watches.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4fbc80a1-e4ca-4b0b-bf18-20e36c6b9bfb' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'ValueFieldName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4fbc80a1-e4ca-4b0b-bf18-20e36c6b9bfb', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'ValueFieldName', 'Value Field Name', 'Name of the numeric result column returned by the measuring query to compare against the threshold.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0ca5dd59-0797-4725-9ebe-be17d369c394' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'ComparisonOperator')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0ca5dd59-0797-4725-9ebe-be17d369c394', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'ComparisonOperator', 'Comparison Operator', 'Comparison operator applied between the measured value and threshold bounds.', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'afa63210-077a-4086-aafd-1aebbeebc91f' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'ThresholdValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('afa63210-077a-4086-aafd-1aebbeebc91f', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'ThresholdValue', 'Threshold Value', 'Primary (or lower-bound, for range operators) numeric threshold value (DECIMAL(28,6)).', 'decimal', 13, 28, 6, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '49e5e60a-d81f-42db-aa1e-5e9daaf44806' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'UpperThresholdValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('49e5e60a-d81f-42db-aa1e-5e9daaf44806', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'UpperThresholdValue', 'Upper Threshold Value', 'Upper-bound numeric threshold (DECIMAL(28,6)) required for Outside Range and Inside Range operators; NULL otherwise.', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6a228a10-8362-4c01-b09d-fe1f1f56e890' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'Severity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6a228a10-8362-4c01-b09d-fe1f1f56e890', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'Severity', 'Severity', 'Severity level stamped on raised events: Info, Warning, or Critical.', 'nvarchar', 40, 0, 0, FALSE, 'Warning', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5c0e8e38-9a4f-4320-8287-f43d4250528e' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'CooldownMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5c0e8e38-9a4f-4320-8287-f43d4250528e', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'CooldownMinutes', 'Cooldown Minutes', 'Minimum minutes between consecutive breach events for this trigger (0 disables cooldown throttling).', 'int', 4, 10, 0, FALSE, '(60)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e8a546a7-b7cf-4f36-9dde-8e449a58de47' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e8a546a7-b7cf-4f36-9dde-8e449a58de47', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'IsActive', 'Is Active', 'Whether this trigger is evaluated on scheduled sweeps.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '35832220-99f6-4222-a247-e7f1cffc95fb' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'ActionID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('35832220-99f6-4222-a247-e7f1cffc95fb', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'ActionID', 'Action ID', 'Optional MJ Action invoked when a breach event fires.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '38248F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd79e1b18-8ee4-4a98-ac20-c9d9f5e1f7ec' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'NotifyUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d79e1b18-8ee4-4a98-ac20-c9d9f5e1f7ec', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'NotifyUserID', 'Notify User ID', 'Optional user notified when a breach event fires.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4ce84b2d-5da8-406c-b638-483098915acd' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'NotifyRoleID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4ce84b2d-5da8-406c-b638-483098915acd', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'NotifyRoleID', 'Notify Role ID', 'Optional role notified when a breach event fires.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd1c7b079-f985-419b-b732-489a6200e7e0' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'QueryParameters')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d1c7b079-f985-419b-b732-489a6200e7e0', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'QueryParameters', 'Query Parameters', 'Optional JSON object of named parameters passed to the measuring query.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8628b2ee-8273-4eec-a30c-861d437696aa' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8628b2ee-8273-4eec-a30c-861d437696aa', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '66f5e5db-ae76-4360-bdba-96013a6c079e' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('66f5e5db-ae76-4360-bdba-96013a6c079e', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd3b5aa97-9e48-4320-8e30-40c8fdec77ea' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d3b5aa97-9e48-4320-8e30-40c8fdec77ea', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'ID', 'ID', 'Primary key of the metric trigger event.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bfcd7fbb-9a61-4418-a11d-3b6c29a9a782' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'MetricTriggerID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bfcd7fbb-9a61-4418-a11d-3b6c29a9a782', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'MetricTriggerID', 'Metric Trigger ID', 'Parent GraphMetricTrigger definition that raised this event (derives the monitored GraphConceptID); cascades on trigger delete.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '025f1334-17a7-4c43-b4c7-cfc49642b11c' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'GraphID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('025f1334-17a7-4c43-b4c7-cfc49642b11c', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'GraphID', 'Graph ID', 'Semantic graph owning this trigger event for graph-scoped visibility filtering (A56). Slice 8.2 ships a server Save guard that derives GraphID from MetricTriggerID and never accepts it from the client (A61).', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '1A487757-9198-4346-85CE-8A5374E82FE9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cf1a7581-fc8e-46e4-84b4-9498167b4a36' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'QueryID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cf1a7581-fc8e-46e4-84b4-9498167b4a36', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'QueryID', 'Query ID', 'Approved measuring Query executed for this evaluation.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '1B248F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5431734f-7824-4ef0-bdbc-c93c11d0f84e' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5431734f-7824-4ef0-bdbc-c93c11d0f84e', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'ScheduledJobRunID', 'Scheduled Job Run ID', 'Optional scheduled job run during which this event was raised.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '05853432-5E13-4F2A-8618-77857ADF17FA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '496ac0d1-dee0-4504-aa3d-8d9f3f5c22f9' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'EventType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('496ac0d1-dee0-4504-aa3d-8d9f3f5c22f9', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'EventType', 'Event Type', 'Kind of trigger transition recorded: Breached, Recovered, or Error.', 'nvarchar', 40, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '630d5c6a-624e-46cf-b213-61a3f15bf2ce' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'MeasuredValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('630d5c6a-624e-46cf-b213-61a3f15bf2ce', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'MeasuredValue', 'Measured Value', 'Numeric value (DECIMAL(28,6)) returned by the measuring query when this event occurred; NULL on Error.', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '84c8aea0-6061-4a20-93ad-2b99e49532a6' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'ThresholdValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('84c8aea0-6061-4a20-93ad-2b99e49532a6', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'ThresholdValue', 'Threshold Value', 'Snapshot of the trigger''s primary (or lower) threshold (DECIMAL(28,6)) at event time.', 'decimal', 13, 28, 6, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '65063b8d-2d47-4a0a-a2db-224bb3c1909b' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'UpperThresholdValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('65063b8d-2d47-4a0a-a2db-224bb3c1909b', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'UpperThresholdValue', 'Upper Threshold Value', 'Snapshot of the trigger''s upper threshold (DECIMAL(28,6)) at event time for range operators.', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd2222b23-b344-4c44-8b3f-9365db43302d' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'ComparisonOperator')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d2222b23-b344-4c44-8b3f-9365db43302d', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'ComparisonOperator', 'Comparison Operator', 'Snapshot of the comparison operator evaluated when this event fired.', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f7fc138a-05ec-4aa1-885c-135ce706d18d' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'Severity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f7fc138a-05ec-4aa1-885c-135ce706d18d', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'Severity', 'Severity', 'Severity level of this event: Info, Warning, or Critical.', 'nvarchar', 40, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cee09b73-21cf-4aff-9209-85857d741202' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cee09b73-21cf-4aff-9209-85857d741202', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'Status', 'Status', 'Triage lifecycle status of this event: Open, Acknowledged, or Resolved; non-Breached events (Recovered, Error) must be Resolved (S13).', 'nvarchar', 40, 0, 0, FALSE, 'Open', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4d4d9d53-289f-46b7-9678-c092c37ac8c9' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'AcknowledgedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4d4d9d53-289f-46b7-9678-c092c37ac8c9', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'AcknowledgedByUserID', 'Acknowledged By User ID', 'User who acknowledged or resolved this event.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6a631fef-2593-47b9-8ab7-1ffeafb33590' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'AcknowledgedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6a631fef-2593-47b9-8ab7-1ffeafb33590', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'AcknowledgedAt', 'Acknowledged At', 'UTC timestamp when this event was acknowledged.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd33db0db-2910-4eca-8985-3588d1107ab8' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'Details')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d33db0db-2910-4eca-8985-3588d1107ab8', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'Details', 'Details', 'Structured JSON details including query execution metadata, action invocation result, or error message.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9c29c12e-7323-4c26-b431-84dfb9db6f9b' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'TriggeredAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9c29c12e-7323-4c26-b431-84dfb9db6f9b', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'TriggeredAt', 'Triggered At', 'UTC timestamp when the threshold crossing or error event was raised.', 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b1927cbe-f636-41bf-82e2-473184fbf38f' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b1927cbe-f636-41bf-82e2-473184fbf38f', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7bbb5e85-b7e3-4619-9a3d-60461d1e2797' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7bbb5e85-b7e3-4619-9a3d-60461d1e2797', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd31dcb5e-d089-4932-8425-f536e5dc2e01' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d31dcb5e-d089-4932-8425-f536e5dc2e01', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'ID', 'ID', 'Primary key of the scorecard measure row.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '18b5fbc5-94ad-4057-9c07-41c2216f3416' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'ScorecardRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('18b5fbc5-94ad-4057-9c07-41c2216f3416', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'ScorecardRunID', 'Scorecard Run ID', 'Parent GraphScorecardRun record; cascades on run delete.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fc19555d-75be-4981-96d5-0cf6f1a768f6' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'MeasureName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fc19555d-75be-4981-96d5-0cf6f1a768f6', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'MeasureName', 'Measure Name', 'Canonical name of the D50, D51, or D47 measure recorded in this row.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1495f95a-1ef6-451f-9b0f-b65ed78a76f8' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'MeasureGroup')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1495f95a-1ef6-451f-9b0f-b65ed78a76f8', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'MeasureGroup', 'Measure Group', 'Slice or group label for this measure (for example a D51 question group or impact tier; defaults to Overall).', 'nvarchar', 200, 0, 0, FALSE, 'Overall', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f9ca3645-1db9-4d9a-9215-2be82ce8eee9' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'Unit')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f9ca3645-1db9-4d9a-9215-2be82ce8eee9', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'Unit', 'Unit', 'Optional display unit for MeasuredValue and TargetValue (for example Ratio, Count, Minutes, Milliseconds, Tokens, or USD).', 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '93bf6d3e-83af-480a-9aad-5e192df4c320' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'MeasuredValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('93bf6d3e-83af-480a-9aad-5e192df4c320', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'MeasuredValue', 'Measured Value', 'Observed numeric value for this measure; NULL if not measurable on this run.', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '462eac4e-bc87-4e26-951d-e400a9e288ea' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'TargetValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('462eac4e-bc87-4e26-951d-e400a9e288ea', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'TargetValue', 'Target Value', 'Optional target threshold value defined for this measure (D50).', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '97918888-39f4-42b8-a261-a6877da32713' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'TargetOperator')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('97918888-39f4-42b8-a261-a6877da32713', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'TargetOperator', 'Target Operator', 'Comparison operator used to evaluate MeasuredValue against TargetValue.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b75b62c9-6d5c-48e2-856c-5fc9ddf1bfaa' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'TargetMet')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b75b62c9-6d5c-48e2-856c-5fc9ddf1bfaa', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'TargetMet', 'Target Met', 'Whether MeasuredValue satisfied TargetValue under TargetOperator; NULL when no target or measurement exists.', 'bit', 1, 1, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'eae8a509-1605-4305-b04e-a45067a53d0e' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'HoldsMerge')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eae8a509-1605-4305-b04e-a45067a53d0e', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'HoldsMerge', 'Holds Merge', 'True when failing this measure blocks the D50 merge gate.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fdd1a70c-4af2-4e18-b2ab-04b302f51d7a' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'SampleSize')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fdd1a70c-4af2-4e18-b2ab-04b302f51d7a', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'SampleSize', 'Sample Size', 'Optional sample count underlying MeasuredValue (for example number of questions or decisions evaluated).', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '95a9bf8a-6b32-4b9f-9342-313087b422db' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'Details')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('95a9bf8a-6b32-4b9f-9342-313087b422db', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), 'Details', 'Details', 'Optional JSON breakdown or diagnostic notes for this measure.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '31dcfe4f-06b7-4940-bbad-e06286ee2e86' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('31dcfe4f-06b7-4940-bbad-e06286ee2e86', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '20bebfe3-9d97-42a6-bbf4-bf3f51d848cb' OR ("EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('20bebfe3-9d97-42a6-bbf4-bf3f51d848cb', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '432ef13a-ce5b-456b-9ea9-f65878dd9913' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('432ef13a-ce5b-456b-9ea9-f65878dd9913', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ID', 'ID', 'Primary key of the extraction evaluation run.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1b3500ef-4d3b-403b-8db0-952c9e5b9d7e' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'CorpusName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1b3500ef-4d3b-403b-8db0-952c9e5b9d7e', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'CorpusName', 'Corpus Name', 'Name of the gold-set evaluation corpus scored in this run.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '934c9240-ed56-45ab-9106-f67cd4a8f0b6' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'CorpusVersion')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('934c9240-ed56-45ab-9106-f67cd4a8f0b6', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'CorpusVersion', 'Corpus Version', 'Version identifier of the gold-set corpus.', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8fe06984-b875-4a12-aaf2-ea26d479aa38' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ScorerVersion')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8fe06984-b875-4a12-aaf2-ea26d479aa38', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ScorerVersion', 'Scorer Version', 'Version of the gold-set scorer (e.g., 1.4.1 under D73) used to compute these scores.', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a0bc726d-0e20-46b0-aef9-d8b039107c9e' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ExtractorName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a0bc726d-0e20-46b0-aef9-d8b039107c9e', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ExtractorName', 'Extractor Name', 'Identifier of the extractor pipeline or configuration evaluated.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '867f4f4e-8aaf-467e-bb6c-b0ab0b2c8c17' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'Tier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('867f4f4e-8aaf-467e-bb6c-b0ab0b2c8c17', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'Tier', 'Tier', 'Extraction evaluation tier (D57/D59): Strong, Draft, or Replay.', 'nvarchar', 60, 0, 0, FALSE, 'Strong', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bfdc7fbe-5e2a-4964-aacb-daa5ad8371c9' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'CountsTowardQuality')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bfdc7fbe-5e2a-4964-aacb-daa5ad8371c9', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'CountsTowardQuality', 'Counts Toward Quality', 'Whether this run counts toward Canon quality scorecards; always 0 for Replay tier runs (D59).', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6fdf40ec-90b2-4afd-b22a-85d9b8a712ac' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'GraphID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6fdf40ec-90b2-4afd-b22a-85d9b8a712ac', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'GraphID', 'Graph ID', 'Optional semantic graph targeted by this evaluation run; NULL only for corpus-level runs tied to no graph (restricted to graph administrators under A56). Cascades on graph delete (A59) so graph-scoped runs never turn into corpus runs.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '1A487757-9198-4346-85CE-8A5374E82FE9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'aae8eeb2-4968-4a1d-916c-15a3a779955f' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'AIModelID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aae8eeb2-4968-4a1d-916c-15a3a779955f', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'AIModelID', 'AI Model ID', 'Primary AI model executed by the extractor during this run.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'FD238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0fdf25bd-8211-4473-abaa-2fa9d6116fcc' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'AIConfigurationID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0fdf25bd-8211-4473-abaa-2fa9d6116fcc', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'AIConfigurationID', 'AI Configuration ID', 'AI Configuration (strong/draft tier) resolved for this extraction run.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '6AE1BBF0-2085-4D2F-B724-219DC4212026', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bb48af38-e3b6-4e8f-91c5-9c543509eefa' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'PromptID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bb48af38-e3b6-4e8f-91c5-9c543509eefa', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'PromptID', 'Prompt ID', 'AI Prompt executed for concept and edge extraction.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '73AD0238-8B56-EF11-991A-6045BDEBA539', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2a5098ab-8342-426b-9302-8a1b652f2c63' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'PromptHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2a5098ab-8342-426b-9302-8a1b652f2c63', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'PromptHash', 'Prompt Hash', 'SHA-256 hex digest of the extraction prompt template text at run time.', 'nvarchar', 128, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1f06faff-bc11-4cfa-a7a5-c095443cc933' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'EffortLevel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1f06faff-bc11-4cfa-a7a5-c095443cc933', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'EffortLevel', 'Effort Level', 'Optional model reasoning effort level configured for this run.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bcfdf597-5c15-4822-b380-cf4262dbc126' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bcfdf597-5c15-4822-b380-cf4262dbc126', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ScheduledJobRunID', 'Scheduled Job Run ID', 'Optional scheduled job run that triggered this evaluation.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '05853432-5E13-4F2A-8618-77857ADF17FA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '30f03aef-b40f-42df-9283-3116bcf119aa' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'AuditRequestID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('30f03aef-b40f-42df-9283-3116bcf119aa', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'AuditRequestID', 'Audit Request ID', 'Optional D69 MJ: AI Agent Requests record raised for human verification of the judged precision sample.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'F3C49FE2-B5D9-40D4-8562-6596261772A0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '72a56013-b2d7-4424-8d8d-b88af6295a6e' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('72a56013-b2d7-4424-8d8d-b88af6295a6e', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'Status', 'Status', 'Execution status of the evaluation run: Running, Completed, Failed, Cancelled, or Timeout.', 'nvarchar', 40, 0, 0, FALSE, 'Running', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6c685be9-a500-4786-b9b1-e258739c3cd5' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'StartedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6c685be9-a500-4786-b9b1-e258739c3cd5', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'StartedAt', 'Started At', 'UTC timestamp when the evaluation run started.', 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8f8b6861-9874-4116-ab54-86eed14ee03c' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'CompletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8f8b6861-9874-4116-ab54-86eed14ee03c', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'CompletedAt', 'Completed At', 'UTC timestamp when the evaluation run completed; NULL while running.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '923bc5f3-b835-45a5-80bf-8cd0c6075ceb' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'DocumentCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('923bc5f3-b835-45a5-80bf-8cd0c6075ceb', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'DocumentCount', 'Document Count', 'Number of corpus documents evaluated.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6678fb75-f21d-47b1-aa3c-0e4c93525933' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ModelCallCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6678fb75-f21d-47b1-aa3c-0e4c93525933', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ModelCallCount', 'Model Call Count', 'Total LLM calls executed across all documents in this run.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1199830d-463e-4de4-b9e9-60aad991a60a' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'TotalCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1199830d-463e-4de4-b9e9-60aad991a60a', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'TotalCostUSD', 'Total Cost USD', 'Total recorded USD spend across extraction calls in this run (DECIMAL(19,8) matching MJ cost precision).', 'decimal', 9, 19, 8, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '11135912-12e1-4441-b48c-5b7a482e53a6' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'CostUnknown')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('11135912-12e1-4441-b48c-5b7a482e53a6', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'CostUnknown', 'Cost Unknown', 'True when one or more model calls lacked finite USD cost reporting (A2).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '28757501-dcea-4a09-b6fa-43cd9b217ace' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'GoldConceptCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('28757501-dcea-4a09-b6fa-43cd9b217ace', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'GoldConceptCount', 'Gold Concept Count', 'Total gold-labeled concepts across the evaluated corpus.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '16d5c80e-5091-43e1-a618-7db205cedb4b' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'PredictedConceptCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('16d5c80e-5091-43e1-a618-7db205cedb4b', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'PredictedConceptCount', 'Predicted Concept Count', 'Total concepts predicted by the extractor across the corpus.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1b9ec701-c317-4750-885b-aaf906eb51f9' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'MatchedConceptCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1b9ec701-c317-4750-885b-aaf906eb51f9', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'MatchedConceptCount', 'Matched Concept Count', 'Number of gold concepts strictly matched by both canonical name and concept type.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2255d628-b0b5-4fb1-8da4-128521075a6b' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ConceptPrecision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2255d628-b0b5-4fb1-8da4-128521075a6b', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ConceptPrecision', 'Concept Precision', 'Micro-averaged strict concept precision in [0, 1].', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c907bdde-2aa5-4622-a317-b19bc3a79117' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ConceptRecall')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c907bdde-2aa5-4622-a317-b19bc3a79117', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ConceptRecall', 'Concept Recall', 'Micro-averaged strict concept recall in [0, 1] (headline D50 recall metric).', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '022b0426-29bb-47b1-a094-6853ad8fc5c8' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ConceptF1')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('022b0426-29bb-47b1-a094-6853ad8fc5c8', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ConceptF1', 'Concept F1', 'Micro-averaged strict concept F1 score in [0, 1].', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ac7b14c1-290b-460c-96d5-59061dd73982' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'GoldEdgeCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ac7b14c1-290b-460c-96d5-59061dd73982', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'GoldEdgeCount', 'Gold Edge Count', 'Total gold-labeled semantic edges across the evaluated corpus.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd1f27a5b-5be2-4392-ad38-35f8c292bb0e' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'PredictedEdgeCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d1f27a5b-5be2-4392-ad38-35f8c292bb0e', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'PredictedEdgeCount', 'Predicted Edge Count', 'Total semantic edges predicted by the extractor across the corpus.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ecd90c3f-db5b-4059-8444-c3135a2a89cd' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'MatchedEdgeCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ecd90c3f-db5b-4059-8444-c3135a2a89cd', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'MatchedEdgeCount', 'Matched Edge Count', 'Number of gold edges strictly matched in source, edge type, and target.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '358afaa9-2091-4a44-90bc-8d46805ff4b7' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'EdgePrecision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('358afaa9-2091-4a44-90bc-8d46805ff4b7', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'EdgePrecision', 'Edge Precision', 'Micro-averaged strict edge precision in [0, 1].', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2d261cbe-9713-4e43-b90b-e7ef183a9200' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'EdgeRecall')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2d261cbe-9713-4e43-b90b-e7ef183a9200', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'EdgeRecall', 'Edge Recall', 'Micro-averaged strict edge recall in [0, 1] (headline D50 edge recall metric).', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '58a58d17-686e-4870-ac9e-c12262ff8941' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'EdgeF1')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('58a58d17-686e-4870-ac9e-c12262ff8941', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'EdgeF1', 'Edge F1', 'Micro-averaged strict edge F1 score in [0, 1].', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'eca9fb94-0471-421a-a150-09a53a1c2cc6' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'NameMatchedTypeDiffersCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eca9fb94-0471-421a-a150-09a53a1c2cc6', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'NameMatchedTypeDiffersCount', 'Name Matched Type Differs Count', 'Non-gating D73 count of unmatched gold concepts whose normalized name matched a predicted concept with a different ConceptType.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd28be47f-f7bd-41fd-97b9-db1d78e30822' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'JudgedSampleSize')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d28be47f-f7bd-41fd-97b9-db1d78e30822', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'JudgedSampleSize', 'Judged Sample Size', 'Number of predicted concepts and edges sampled for cross-vendor judged precision (D49).', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a6218427-f376-426f-8d71-376240f10fd2' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'JudgedPrecision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a6218427-f376-426f-8d71-376240f10fd2', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'JudgedPrecision', 'Judged Precision', 'Cross-vendor LLM judged precision score in [0, 1] computed over the D49 sample.', 'decimal', 5, 5, 4, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0e3b8f10-a069-44ff-8356-91af4de2843f' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'HumanJudgedPrecision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0e3b8f10-a069-44ff-8356-91af4de2843f', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'HumanJudgedPrecision', 'Human Judged Precision', 'Human-verified judged precision score in [0, 1] computed from D69 reviewer verdicts over the sampled predicted items.', 'decimal', 5, 5, 4, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7d51479c-405c-4158-ad19-83e75d299c33' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'HumanJudgeAgreement')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7d51479c-405c-4158-ad19-83e75d299c33', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'HumanJudgeAgreement', 'Human Judge Agreement', 'Fraction in [0, 1] of sampled predicted items where the human D69 reviewer verdict agreed with the cross-vendor LLM judge.', 'decimal', 5, 5, 4, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a92a2aae-cd38-4f4c-a7b2-9fbf8cc44fba' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'JudgedHumanVerified')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a92a2aae-cd38-4f4c-a7b2-9fbf8cc44fba', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'JudgedHumanVerified', 'Judged Human Verified', 'True once a human reviewer has answered the D69 audit request for the judged precision sample.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e22cce71-b859-4ad2-9522-a3f7ef6c1d5b' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'Details')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e22cce71-b859-4ad2-9522-a3f7ef6c1d5b', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'Details', 'Details', 'Structured JSON details including domain breakdown, macro metrics, scorer options, and run provenance.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b709b9ba-d027-45ef-9eae-4c7a4e0cf8a4' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ErrorMessage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b709b9ba-d027-45ef-9eae-4c7a4e0cf8a4', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ErrorMessage', 'Error Message', 'Error diagnostic message if Status is Failed, Cancelled, or Timeout.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3db7fd2b-5140-4d05-a2ff-2e66840a3aee' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3db7fd2b-5140-4d05-a2ff-2e66840a3aee', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b1301082-759d-4a1f-9b99-a5f961e02fda' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b1301082-759d-4a1f-9b99-a5f961e02fda', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2566afbb-04cb-4900-86b2-af6bf8617c88' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2566afbb-04cb-4900-86b2-af6bf8617c88', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'ID', 'ID', 'Primary key of the Canon health scorecard run.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8240783d-1dda-4544-89d5-65ac18a2684e' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'GraphID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8240783d-1dda-4544-89d5-65ac18a2684e', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'GraphID', 'Graph ID', 'Required target graph evaluated by this scorecard run (A56); deleting the graph cascades its scorecard snapshots.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '1A487757-9198-4346-85CE-8A5374E82FE9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '75e79971-0691-4bc4-a8c5-008c6c741ba8' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('75e79971-0691-4bc4-a8c5-008c6c741ba8', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'ScheduledJobRunID', 'Scheduled Job Run ID', 'Optional scheduled job run that executed this scorecard.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '05853432-5E13-4F2A-8618-77857ADF17FA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '59d937b9-131a-4778-a256-1fefce6db2d9' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'ExtractionEvaluationRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('59d937b9-131a-4778-a256-1fefce6db2d9', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'ExtractionEvaluationRunID', 'Extraction Evaluation Run ID', 'Latest extraction evaluation run linked into this scorecard report for run-over-run comparison (no-action FK under A59 so Graph deletion keeps a single cascade path).', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c372d36b-d99c-43b8-ad38-2a9697df0dcb' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c372d36b-d99c-43b8-ad38-2a9697df0dcb', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'Status', 'Status', 'Run lifecycle status: Running, Completed, Failed, Cancelled, or Timeout.', 'nvarchar', 40, 0, 0, FALSE, 'Running', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '201966e0-512c-4ec3-ae70-7981e66b3c12' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'OverallHealth')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('201966e0-512c-4ec3-ae70-7981e66b3c12', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'OverallHealth', 'Overall Health', 'Overall triage verdict for this scorecard: Green, Yellow, or Red.', 'nvarchar', 40, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ccf429da-e7fd-41f3-828c-ddd167d9c9f2' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'WindowDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ccf429da-e7fd-41f3-828c-ddd167d9c9f2', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'WindowDays', 'Window Days', 'Trailing window in days evaluated for usage, rejections, and gap alerts.', 'int', 4, 10, 0, FALSE, '(30)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5ab86c40-7da2-4f68-bc08-2e887d075fbe' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'StartedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5ab86c40-7da2-4f68-bc08-2e887d075fbe', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'StartedAt', 'Started At', 'UTC timestamp when scorecard generation started.', 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7e3af90e-2bbf-41cc-8533-96fc059269f7' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'CompletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7e3af90e-2bbf-41cc-8533-96fc059269f7', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'CompletedAt', 'Completed At', 'UTC timestamp when scorecard generation completed.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2f9c83e4-8fd5-4c54-b53f-01d6087844c4' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'StaleApprovalCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2f9c83e4-8fd5-4c54-b53f-01d6087844c4', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'StaleApprovalCount', 'Stale Approval Count', 'Count of Canon members whose approval fingerprint is currently Stale.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '825024d0-3f72-49b5-a2a4-e7f94e062c97' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'UnusedMemberCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('825024d0-3f72-49b5-a2a4-e7f94e062c97', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'UnusedMemberCount', 'Unused Member Count', 'Count of approved Canon members with zero recorded usage in the trailing window.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '70187317-6ac5-4019-875a-da7fb639584c' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'RejectedProposalCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('70187317-6ac5-4019-875a-da7fb639584c', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'RejectedProposalCount', 'Rejected Proposal Count', 'Count of proposals rejected for contract or review failure in the trailing window.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ff3bfc8d-5f15-4d73-84b4-9f1c2bc354be' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'OpenContradictionCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ff3bfc8d-5f15-4d73-84b4-9f1c2bc354be', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'OpenContradictionCount', 'Open Contradiction Count', 'Count of open Contradicts edges awaiting human steward resolution.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '82eadbd0-352d-4695-95d4-a671cf158832' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'GapAlertCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('82eadbd0-352d-4695-95d4-a671cf158832', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'GapAlertCount', 'Gap Alert Count', 'Count of NO_MATCH and AMBIGUOUS_CONCEPT gap alerts recorded in the trailing window.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '55c33fde-d917-45a2-b7ce-873630f98f0a' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'NearDuplicateGroupCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('55c33fde-d917-45a2-b7ce-873630f98f0a', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'NearDuplicateGroupCount', 'Near Duplicate Group Count', 'Count of candidate near-duplicate concept clusters surfaced by MJ clustering (D67).', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cbed0248-22b8-4384-87c3-7bb6fae7c7dc' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'PolicyReversalCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cbed0248-22b8-4384-87c3-7bb6fae7c7dc', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'PolicyReversalCount', 'Policy Reversal Count', 'Count of policy-approved proposals later reversed by human review (D50 target: 0).', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fd819802-d6cc-4972-8faa-1f079eeda7f2' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'ReportJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fd819802-d6cc-4972-8faa-1f079eeda7f2', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'ReportJSON', 'Report JSON', 'Narrative JSON findings for the scorecard report (triage notes, near-duplicate cluster details, per-proposer summaries); typed D50/D51/D47 numeric measures are stored in GraphScorecardMeasure.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '10e45bd7-f8b6-4cae-abab-a44bcb4eedb3' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'SummaryMarkdown')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('10e45bd7-f8b6-4cae-abab-a44bcb4eedb3', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'SummaryMarkdown', 'Summary Markdown', 'Human-readable markdown summary of the Canon health scorecard report.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e7fc889b-e3f2-4b2b-9f5c-66f48e2c898b' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'ErrorMessage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e7fc889b-e3f2-4b2b-9f5c-66f48e2c898b', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'ErrorMessage', 'Error Message', 'Error diagnostic message if Status is Failed, Cancelled, or Timeout.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'feabcb47-9744-47b8-89c6-607eac56ebd4' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('feabcb47-9744-47b8-89c6-607eac56ebd4', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '21eb6403-763f-458c-abba-9d658e6365bf' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('21eb6403-763f-458c-abba-9d658e6365bf', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5b800a55-99e2-48dc-b3f0-cdea8347852f' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5b800a55-99e2-48dc-b3f0-cdea8347852f', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'ID', 'ID', 'Primary key of the evaluation item outcome row.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ffcefea7-81cc-48ba-a965-b85bbb2d1ac4' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'EvaluationRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ffcefea7-81cc-48ba-a965-b85bbb2d1ac4', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'EvaluationRunID', 'Evaluation Run ID', 'Parent GraphExtractionEvaluationRun record.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6322243b-1d72-40be-9f7a-37808d39f117' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'DocumentKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6322243b-1d72-40be-9f7a-37808d39f117', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'DocumentKey', 'Document Key', 'Path or corpus document key identifying the document containing this evaluated item.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a069a41b-bd77-4db2-aabf-04fdfb3fac41' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'Domain')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a069a41b-bd77-4db2-aabf-04fdfb3fac41', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'Domain', 'Domain', 'Business domain label of the corpus document.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9dea71ca-6bb1-4a59-867c-54cbe82b9213' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'ItemKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9dea71ca-6bb1-4a59-867c-54cbe82b9213', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'ItemKind', 'Item Kind', 'Kind of item evaluated: Gold Concept, Gold Edge, Predicted Concept, or Predicted Edge.', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd275094d-d82b-414c-9b91-ea9de3fa3505' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'ItemName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d275094d-d82b-414c-9b91-ea9de3fa3505', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'ItemName', 'Item Name', 'Canonical name of the concept or source endpoint of the edge being evaluated.', 'nvarchar', 1000, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b9646209-c9eb-4f3b-b674-c92121d744df' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'ItemType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b9646209-c9eb-4f3b-b674-c92121d744df', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'ItemType', 'Item Type', 'ConceptType name (for Concept items) or EdgeType name (for Edge items).', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5dd993df-38d3-4258-b1ea-298b9f00741d' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'TargetItemName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5dd993df-38d3-4258-b1ea-298b9f00741d', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'TargetItemName', 'Target Item Name', 'Target endpoint canonical name when ItemKind is Gold Edge or Predicted Edge; NULL for Concept items.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9e73c318-1b91-414c-bc87-edfe634a8be3' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'Outcome')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9e73c318-1b91-414c-bc87-edfe634a8be3', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'Outcome', 'Outcome', 'Evaluation outcome: Found, Missed, or Name Matched Type Differs for gold items; Judged Supported or Judged Unsupported for D49 predicted items.', 'nvarchar', 80, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b70c3c85-ebdf-4874-a764-209a49e592af' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'MatchedName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b70c3c85-ebdf-4874-a764-209a49e592af', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'MatchedName', 'Matched Name', 'Predicted surface name that matched this gold item when Found or Name Matched Type Differs.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be924793-2bbf-4950-b5ea-ebc53a189a8f' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'MatchedType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be924793-2bbf-4950-b5ea-ebc53a189a8f', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'MatchedType', 'Matched Type', 'Predicted concept type or edge type when Found or Name Matched Type Differs.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd57e8e59-79c1-42ea-896e-6ab09506aba5' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'HumanVerdict')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d57e8e59-79c1-42ea-896e-6ab09506aba5', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'HumanVerdict', 'Human Verdict', 'Optional D69 human reviewer verdict (Supported, Unsupported, or Uncertain) for sampled predicted items.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '56cee961-57b0-4dd3-a56f-363a43da1717' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'PromptRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('56cee961-57b0-4dd3-a56f-363a43da1717', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'PromptRunID', 'Prompt Run ID', 'Optional link to the MJ: AI Prompt Runs record that extracted this document section.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '7C1C98D0-3978-4CE8-8E3F-C90301E59767', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '93fe2f7c-81b8-47af-932a-1c5d68c5e124' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'Details')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('93fe2f7c-81b8-47af-932a-1c5d68c5e124', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'Details', 'Details', 'Optional JSON diagnostic payload for equivalence resolution, judge rationale, and mismatch details.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8a75f1f7-0668-48d0-9ecb-c6f77c963193' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8a75f1f7-0668-48d0-9ecb-c6f77c963193', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fd10f0ea-eb65-4ed7-bedf-900a27d896a1' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fd10f0ea-eb65-4ed7-bedf-900a27d896a1', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync 8 entity field value row(s) for entity field ID 0CA5DD59-0797-4725-9EBE-BE17D369C394 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '6d6b14a8-5abe-490b-b099-92717164369d',
    '0CA5DD59-0797-4725-9EBE-BE17D369C394',
    1,
    'Equal',
    'Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'd256961a-20ee-48d2-afb1-fb27a0e2ce37',
    '0CA5DD59-0797-4725-9EBE-BE17D369C394',
    2,
    'Greater Than',
    'Greater Than',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '9afb2377-2bd8-4f95-b8bc-56b00450a2d3',
    '0CA5DD59-0797-4725-9EBE-BE17D369C394',
    3,
    'Greater Than Or Equal',
    'Greater Than Or Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '7c514a8e-fc9d-4a1a-9e4f-8a16a6ad34b2',
    '0CA5DD59-0797-4725-9EBE-BE17D369C394',
    4,
    'Inside Range',
    'Inside Range',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '24d3373e-f4ad-4bc8-98ce-cc2c588947e6',
    '0CA5DD59-0797-4725-9EBE-BE17D369C394',
    5,
    'Less Than',
    'Less Than',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '7d365b19-77d6-4eb7-b4bd-4acdba8abd0c',
    '0CA5DD59-0797-4725-9EBE-BE17D369C394',
    6,
    'Less Than Or Equal',
    'Less Than Or Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '77d0a78a-30d1-4ad9-9135-39c33e52f0cf',
    '0CA5DD59-0797-4725-9EBE-BE17D369C394',
    7,
    'Not Equal',
    'Not Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '759c9aeb-288d-4290-97e8-27dbdd948baf',
    '0CA5DD59-0797-4725-9EBE-BE17D369C394',
    8,
    'Outside Range',
    'Outside Range',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 0CA5DD59-0797-4725-9EBE-BE17D369C394 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '0CA5DD59-0797-4725-9EBE-BE17D369C394';

/* SQL text to sync 3 entity field value row(s) for entity field ID 6A228A10-8362-4C01-B09D-FE1F1F56E890 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '0fc5493c-e8b2-491e-b85f-3a268e7c241d',
    '6A228A10-8362-4C01-B09D-FE1F1F56E890',
    1,
    'Critical',
    'Critical',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '4dee46b8-83c4-40f4-8ae4-e2e3ce0c27a4',
    '6A228A10-8362-4C01-B09D-FE1F1F56E890',
    2,
    'Info',
    'Info',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '06ad9dae-d49f-49ae-83b8-74a37f83744b',
    '6A228A10-8362-4C01-B09D-FE1F1F56E890',
    3,
    'Warning',
    'Warning',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 6A228A10-8362-4C01-B09D-FE1F1F56E890 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '6A228A10-8362-4C01-B09D-FE1F1F56E890';

/* SQL text to sync 3 entity field value row(s) for entity field ID 496AC0D1-DEE0-4504-AA3D-8D9F3F5C22F9 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '9a524728-255b-4878-9cff-8130691da9a8',
    '496AC0D1-DEE0-4504-AA3D-8D9F3F5C22F9',
    1,
    'Breached',
    'Breached',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'c78872c1-5a8f-4721-8ed2-8f5cc9e38469',
    '496AC0D1-DEE0-4504-AA3D-8D9F3F5C22F9',
    2,
    'Error',
    'Error',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '2f9b7668-938e-42ed-b7c5-71ea4ca65f4e',
    '496AC0D1-DEE0-4504-AA3D-8D9F3F5C22F9',
    3,
    'Recovered',
    'Recovered',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 496AC0D1-DEE0-4504-AA3D-8D9F3F5C22F9 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '496AC0D1-DEE0-4504-AA3D-8D9F3F5C22F9';

/* SQL text to sync 8 entity field value row(s) for entity field ID D2222B23-B344-4C44-8B3F-9365DB43302D */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'd9e16762-9893-4076-b06f-a380e7d48d0b',
    'D2222B23-B344-4C44-8B3F-9365DB43302D',
    1,
    'Equal',
    'Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '80b5964f-e892-464a-9587-373976e9f1a6',
    'D2222B23-B344-4C44-8B3F-9365DB43302D',
    2,
    'Greater Than',
    'Greater Than',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'ba4ed0c0-2526-43b9-8572-2abc0bc5479b',
    'D2222B23-B344-4C44-8B3F-9365DB43302D',
    3,
    'Greater Than Or Equal',
    'Greater Than Or Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '0f7a7b7f-8788-4855-9381-920e40cfdeac',
    'D2222B23-B344-4C44-8B3F-9365DB43302D',
    4,
    'Inside Range',
    'Inside Range',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '0445c1f3-b63e-4188-971f-b7ca92c5f700',
    'D2222B23-B344-4C44-8B3F-9365DB43302D',
    5,
    'Less Than',
    'Less Than',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'd6ae70fd-7a50-4795-9b84-529e9c858d05',
    'D2222B23-B344-4C44-8B3F-9365DB43302D',
    6,
    'Less Than Or Equal',
    'Less Than Or Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'bf752a72-3cf4-47ff-9e10-c50c044b892f',
    'D2222B23-B344-4C44-8B3F-9365DB43302D',
    7,
    'Not Equal',
    'Not Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'e7b94233-bb6d-430c-b3b5-d63b8c8176a0',
    'D2222B23-B344-4C44-8B3F-9365DB43302D',
    8,
    'Outside Range',
    'Outside Range',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID D2222B23-B344-4C44-8B3F-9365DB43302D */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'D2222B23-B344-4C44-8B3F-9365DB43302D';

/* SQL text to sync 3 entity field value row(s) for entity field ID F7FC138A-05EC-4AA1-885C-135CE706D18D */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '83f49d91-7f24-49bb-ad8a-59acc2b3b97c',
    'F7FC138A-05EC-4AA1-885C-135CE706D18D',
    1,
    'Critical',
    'Critical',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '5c7b2fcf-0145-4ec6-8d21-20dd1de6c870',
    'F7FC138A-05EC-4AA1-885C-135CE706D18D',
    2,
    'Info',
    'Info',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '2e69f9a6-6202-4335-bec6-73da08ef112d',
    'F7FC138A-05EC-4AA1-885C-135CE706D18D',
    3,
    'Warning',
    'Warning',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID F7FC138A-05EC-4AA1-885C-135CE706D18D */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'F7FC138A-05EC-4AA1-885C-135CE706D18D';

/* SQL text to sync 3 entity field value row(s) for entity field ID CEE09B73-21CF-4AFF-9209-85857D741202 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'b5b7dbb2-e6e8-414e-9726-5080c4dda587',
    'CEE09B73-21CF-4AFF-9209-85857D741202',
    1,
    'Acknowledged',
    'Acknowledged',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '15ec6636-a041-425f-8c5e-7b193b647bcf',
    'CEE09B73-21CF-4AFF-9209-85857D741202',
    2,
    'Open',
    'Open',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '427bb174-a168-4873-bc52-ec983a715dea',
    'CEE09B73-21CF-4AFF-9209-85857D741202',
    3,
    'Resolved',
    'Resolved',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID CEE09B73-21CF-4AFF-9209-85857D741202 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'CEE09B73-21CF-4AFF-9209-85857D741202';

/* SQL text to sync 3 entity field value row(s) for entity field ID 867F4F4E-8AAF-467E-BB6C-B0AB0B2C8C17 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '36d3dcb3-9a9e-412d-857c-db082b170600',
    '867F4F4E-8AAF-467E-BB6C-B0AB0B2C8C17',
    1,
    'Draft',
    'Draft',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'df110d3e-58b0-48a1-960e-f2a6575629b2',
    '867F4F4E-8AAF-467E-BB6C-B0AB0B2C8C17',
    2,
    'Replay',
    'Replay',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '2d8cff19-387e-4be7-996a-fec1b57ee2f7',
    '867F4F4E-8AAF-467E-BB6C-B0AB0B2C8C17',
    3,
    'Strong',
    'Strong',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 867F4F4E-8AAF-467E-BB6C-B0AB0B2C8C17 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '867F4F4E-8AAF-467E-BB6C-B0AB0B2C8C17';

/* SQL text to sync 5 entity field value row(s) for entity field ID 72A56013-B2D7-4424-8D8D-B88AF6295A6E */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'b7a6d32b-c5b4-446f-bbf1-6ec8e6da2f55',
    '72A56013-B2D7-4424-8D8D-B88AF6295A6E',
    1,
    'Cancelled',
    'Cancelled',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '95746f22-a6cd-4c53-91d1-6d34bbe8f5dd',
    '72A56013-B2D7-4424-8D8D-B88AF6295A6E',
    2,
    'Completed',
    'Completed',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'ced1cc18-6d2a-49d5-98c5-4764624ece2a',
    '72A56013-B2D7-4424-8D8D-B88AF6295A6E',
    3,
    'Failed',
    'Failed',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '51fe22dc-96e6-4e83-9451-45d9ba8bfcac',
    '72A56013-B2D7-4424-8D8D-B88AF6295A6E',
    4,
    'Running',
    'Running',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '42c8e8ab-c803-4a9d-90be-8378d8783b18',
    '72A56013-B2D7-4424-8D8D-B88AF6295A6E',
    5,
    'Timeout',
    'Timeout',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 72A56013-B2D7-4424-8D8D-B88AF6295A6E */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '72A56013-B2D7-4424-8D8D-B88AF6295A6E';

/* SQL text to sync 4 entity field value row(s) for entity field ID 9DEA71CA-6BB1-4A59-867C-54CBE82B9213 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '30151b7e-759f-4338-bda2-b403a806520d',
    '9DEA71CA-6BB1-4A59-867C-54CBE82B9213',
    1,
    'Gold Concept',
    'Gold Concept',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'd8df1314-c153-4fef-8d8f-016471e1cc22',
    '9DEA71CA-6BB1-4A59-867C-54CBE82B9213',
    2,
    'Gold Edge',
    'Gold Edge',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '2ee0e567-b238-472e-9fa7-c7a2fe4abdfc',
    '9DEA71CA-6BB1-4A59-867C-54CBE82B9213',
    3,
    'Predicted Concept',
    'Predicted Concept',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '9d1620af-ff8d-41cd-ad99-5213b50d56d5',
    '9DEA71CA-6BB1-4A59-867C-54CBE82B9213',
    4,
    'Predicted Edge',
    'Predicted Edge',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 9DEA71CA-6BB1-4A59-867C-54CBE82B9213 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '9DEA71CA-6BB1-4A59-867C-54CBE82B9213';

/* SQL text to sync 5 entity field value row(s) for entity field ID 9E73C318-1B91-414C-BC87-EDFE634A8BE3 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '802145ed-efc0-4f88-af2f-cdcbcb14ba5c',
    '9E73C318-1B91-414C-BC87-EDFE634A8BE3',
    1,
    'Found',
    'Found',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '91a4db92-86f8-42d4-bb81-f930ae04ccad',
    '9E73C318-1B91-414C-BC87-EDFE634A8BE3',
    2,
    'Judged Supported',
    'Judged Supported',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'cc666648-7858-4e9a-a11e-d932a89eaa28',
    '9E73C318-1B91-414C-BC87-EDFE634A8BE3',
    3,
    'Judged Unsupported',
    'Judged Unsupported',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '3a265318-7cf7-481e-8cb6-06387538d44a',
    '9E73C318-1B91-414C-BC87-EDFE634A8BE3',
    4,
    'Missed',
    'Missed',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '8cf35b3f-04d5-4cdd-ba37-ab387ec957fd',
    '9E73C318-1B91-414C-BC87-EDFE634A8BE3',
    5,
    'Name Matched Type Differs',
    'Name Matched Type Differs',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 9E73C318-1B91-414C-BC87-EDFE634A8BE3 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '9E73C318-1B91-414C-BC87-EDFE634A8BE3';

/* SQL text to sync 3 entity field value row(s) for entity field ID D57E8E59-79C1-42EA-896E-6AB09506ABA5 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '8f40e05b-f213-43b0-b169-b782f26d1328',
    'D57E8E59-79C1-42EA-896E-6AB09506ABA5',
    1,
    'Supported',
    'Supported',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '5fc1ca24-04a5-4b76-9433-23fb8e66a545',
    'D57E8E59-79C1-42EA-896E-6AB09506ABA5',
    2,
    'Uncertain',
    'Uncertain',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '8d23e17e-c2a7-4be1-ab56-2cde8f85335d',
    'D57E8E59-79C1-42EA-896E-6AB09506ABA5',
    3,
    'Unsupported',
    'Unsupported',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID D57E8E59-79C1-42EA-896E-6AB09506ABA5 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'D57E8E59-79C1-42EA-896E-6AB09506ABA5';

/* SQL text to sync 5 entity field value row(s) for entity field ID C372D36B-D99C-43B8-AD38-2A9697DF0DCB */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'e5c2ab1c-a64d-4447-92f5-75d52d5eb001',
    'C372D36B-D99C-43B8-AD38-2A9697DF0DCB',
    1,
    'Cancelled',
    'Cancelled',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '6cf8062d-23a7-4f2a-86d9-d8db68c07e18',
    'C372D36B-D99C-43B8-AD38-2A9697DF0DCB',
    2,
    'Completed',
    'Completed',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'fdfe8e48-d963-4e9d-a6d3-93d333346b51',
    'C372D36B-D99C-43B8-AD38-2A9697DF0DCB',
    3,
    'Failed',
    'Failed',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'e6b24c06-6ae2-4f4d-950f-913974e7d26a',
    'C372D36B-D99C-43B8-AD38-2A9697DF0DCB',
    4,
    'Running',
    'Running',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '97fdf51e-0f22-45e3-88fe-aac6595d9489',
    'C372D36B-D99C-43B8-AD38-2A9697DF0DCB',
    5,
    'Timeout',
    'Timeout',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID C372D36B-D99C-43B8-AD38-2A9697DF0DCB */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'C372D36B-D99C-43B8-AD38-2A9697DF0DCB';

/* SQL text to sync 3 entity field value row(s) for entity field ID 201966E0-512C-4EC3-AE70-7981E66B3C12 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '47a2e568-2e8f-4d47-badc-7e8def88a63f',
    '201966E0-512C-4EC3-AE70-7981E66B3C12',
    1,
    'Green',
    'Green',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '69e2b6b0-4c8b-4131-ad9c-7263d4774c02',
    '201966E0-512C-4EC3-AE70-7981E66B3C12',
    2,
    'Red',
    'Red',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '82daf90a-2a2e-4229-a8e8-be0e33b47ddf',
    '201966E0-512C-4EC3-AE70-7981E66B3C12',
    3,
    'Yellow',
    'Yellow',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 201966E0-512C-4EC3-AE70-7981E66B3C12 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '201966E0-512C-4EC3-AE70-7981E66B3C12';

/* SQL text to sync 5 entity field value row(s) for entity field ID 97918888-39F4-42B8-A261-A6877DA32713 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '0e0332e3-9c86-46d4-b16f-b6862a5777c2',
    '97918888-39F4-42B8-A261-A6877DA32713',
    1,
    'Equal',
    'Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '54ad58d9-96ad-43ed-b47a-8094742dfb0d',
    '97918888-39F4-42B8-A261-A6877DA32713',
    2,
    'Greater Than',
    'Greater Than',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '3af3531d-d79d-4a04-99e3-9deebf809347',
    '97918888-39F4-42B8-A261-A6877DA32713',
    3,
    'Greater Than Or Equal',
    'Greater Than Or Equal',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '482cbf77-ab95-45fb-ad74-26e78eeec408',
    '97918888-39F4-42B8-A261-A6877DA32713',
    4,
    'Less Than',
    'Less Than',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'e577be0f-f6ad-4742-96a3-4be30755c97d',
    '97918888-39F4-42B8-A261-A6877DA32713',
    5,
    'Less Than Or Equal',
    'Less Than Or Equal',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 97918888-39F4-42B8-A261-A6877DA32713 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '97918888-39F4-42B8-A261-A6877DA32713';

/* Deterministic search-flag hygiene — clear AllowUserSearchAPI */
UPDATE __mj."Entity" SET "AllowUserSearchAPI" = FALSE
WHERE
  "ID" IN (
    SELECT
      "e"."ID"
    FROM __mj."Entity" AS "e"
    WHERE
      "e"."AllowUserSearchAPI" = TRUE
      AND "e"."AutoUpdateAllowUserSearchAPI" = TRUE
      AND "e"."VirtualEntity" = FALSE
      AND COALESCE("e"."FullTextSearchEnabled", FALSE) = FALSE
      AND NOT "e"."SchemaName" IN ('sys', 'staging')
      AND NOT EXISTS(
        SELECT
          1
        FROM __mj."EntityField" AS "f2"
        WHERE
          "f2"."EntityID" = "e"."ID" AND "f2"."IncludeInUserSearchAPI" = TRUE
      )
  );

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '5064edcc-a00e-431a-9da9-995b0cd47109' OR ("EntityID" = '6AE1BBF0-2085-4D2F-B724-219DC4212026' AND "RelatedEntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "RelatedEntityJoinField" = 'AIConfigurationID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5064edcc-a00e-431a-9da9-995b0cd47109', '6AE1BBF0-2085-4D2F-B724-219DC4212026', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'AIConfigurationID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '9c77b6e1-a2fe-439d-8096-e99bbc14890e' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "RelatedEntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "RelatedEntityJoinField" = 'MetricTriggerID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9c77b6e1-a2fe-439d-8096-e99bbc14890e', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'MetricTriggerID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'd3e5cfa4-1d12-4bde-8bf3-d8896220cd89' OR ("EntityID" = '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D' AND "RelatedEntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "RelatedEntityJoinField" = 'GraphConceptID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d3e5cfa4-1d12-4bde-8bf3-d8896220cd89', '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'GraphConceptID', 'One To Many', TRUE, TRUE, 5, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '96e6ef7e-8569-436f-ac0e-2eb444c06b6b' OR ("EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND "RelatedEntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "RelatedEntityJoinField" = 'PromptID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('96e6ef7e-8569-436f-ac0e-2eb444c06b6b', '73AD0238-8B56-EF11-991A-6045BDEBA539', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'PromptID', 'One To Many', TRUE, TRUE, 26, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'afdb04df-cfa5-4966-b624-6f3ea20dbd42' OR ("EntityID" = 'DA238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "RelatedEntityJoinField" = 'NotifyRoleID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('afdb04df-cfa5-4966-b624-6f3ea20dbd42', 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'NotifyRoleID', 'One To Many', TRUE, TRUE, 21, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '8026595f-1bf8-4560-9c54-02d482e93481' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "RelatedEntityJoinField" = 'RunAsUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8026595f-1bf8-4560-9c54-02d482e93481', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'RunAsUserID', 'One To Many', TRUE, TRUE, 150, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'b90823ef-d79e-4899-a181-5dffb5d86352' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "RelatedEntityJoinField" = 'NotifyUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b90823ef-d79e-4899-a181-5dffb5d86352', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'NotifyUserID', 'One To Many', TRUE, TRUE, 151, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '36ecd988-ddab-4c32-be91-58effae6e769' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "RelatedEntityJoinField" = 'AcknowledgedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('36ecd988-ddab-4c32-be91-58effae6e769', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'AcknowledgedByUserID', 'One To Many', TRUE, TRUE, 152, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'eb454cfc-6324-4bee-af40-d406a374fd70' OR ("EntityID" = 'FD238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "RelatedEntityJoinField" = 'AIModelID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eb454cfc-6324-4bee-af40-d406a374fd70', 'FD238F34-2837-EF11-86D4-6045BDEE16E6', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'AIModelID', 'One To Many', TRUE, TRUE, 34, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'cfa55750-a65e-4681-829e-c560656d9c61' OR ("EntityID" = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "RelatedEntityJoinField" = 'QueryID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cfa55750-a65e-4681-829e-c560656d9c61', '1B248F34-2837-EF11-86D4-6045BDEE16E6', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'QueryID', 'One To Many', TRUE, TRUE, 11, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '87fe48bb-06ad-4a55-a885-dcedef8f9d3a' OR ("EntityID" = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "RelatedEntityJoinField" = 'QueryID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('87fe48bb-06ad-4a55-a885-dcedef8f9d3a', '1B248F34-2837-EF11-86D4-6045BDEE16E6', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'QueryID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ec5ddbb5-f028-411c-87db-d8bd4ea4a73d' OR ("EntityID" = '38248F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "RelatedEntityJoinField" = 'ActionID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ec5ddbb5-f028-411c-87db-d8bd4ea4a73d', '38248F34-2837-EF11-86D4-6045BDEE16E6', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'ActionID', 'One To Many', TRUE, TRUE, 16, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'c4d26644-29d6-4bba-bc96-8b8d82fc49f1' OR ("EntityID" = 'F3C49FE2-B5D9-40D4-8562-6596261772A0' AND "RelatedEntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "RelatedEntityJoinField" = 'AuditRequestID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c4d26644-29d6-4bba-bc96-8b8d82fc49f1', 'F3C49FE2-B5D9-40D4-8562-6596261772A0', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'AuditRequestID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '065c415f-de01-4b13-a366-4030d7eb5798' OR ("EntityID" = '05853432-5E13-4F2A-8618-77857ADF17FA' AND "RelatedEntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "RelatedEntityJoinField" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('065c415f-de01-4b13-a366-4030d7eb5798', '05853432-5E13-4F2A-8618-77857ADF17FA', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'ScheduledJobRunID', 'One To Many', TRUE, TRUE, 6, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '4fa0b1cc-5fdd-4f0a-8d00-00ef8f713dbd' OR ("EntityID" = '05853432-5E13-4F2A-8618-77857ADF17FA' AND "RelatedEntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "RelatedEntityJoinField" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4fa0b1cc-5fdd-4f0a-8d00-00ef8f713dbd', '05853432-5E13-4F2A-8618-77857ADF17FA', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'ScheduledJobRunID', 'One To Many', TRUE, TRUE, 7, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '9852bc34-e49c-44f1-a966-ec32c88b2c3f' OR ("EntityID" = '05853432-5E13-4F2A-8618-77857ADF17FA' AND "RelatedEntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "RelatedEntityJoinField" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9852bc34-e49c-44f1-a966-ec32c88b2c3f', '05853432-5E13-4F2A-8618-77857ADF17FA', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'ScheduledJobRunID', 'One To Many', TRUE, TRUE, 8, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '6cfdd1bc-61dc-4e48-a45b-bea9f2367464' OR ("EntityID" = '1A487757-9198-4346-85CE-8A5374E82FE9' AND "RelatedEntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "RelatedEntityJoinField" = 'GraphID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6cfdd1bc-61dc-4e48-a45b-bea9f2367464', '1A487757-9198-4346-85CE-8A5374E82FE9', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'GraphID', 'One To Many', TRUE, TRUE, 10, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'f5894bdd-9c2e-40b5-8755-778baf57bf6a' OR ("EntityID" = '1A487757-9198-4346-85CE-8A5374E82FE9' AND "RelatedEntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "RelatedEntityJoinField" = 'GraphID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f5894bdd-9c2e-40b5-8755-778baf57bf6a', '1A487757-9198-4346-85CE-8A5374E82FE9', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'GraphID', 'One To Many', TRUE, TRUE, 11, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'cebbb6b6-bf01-4e5c-acd1-2fde390ec59d' OR ("EntityID" = '1A487757-9198-4346-85CE-8A5374E82FE9' AND "RelatedEntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "RelatedEntityJoinField" = 'GraphID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cebbb6b6-bf01-4e5c-acd1-2fde390ec59d', '1A487757-9198-4346-85CE-8A5374E82FE9', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'GraphID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '36ca827c-b5bd-4ea9-8251-69a682663bfc' OR ("EntityID" = '1A487757-9198-4346-85CE-8A5374E82FE9' AND "RelatedEntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "RelatedEntityJoinField" = 'GraphID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('36ca827c-b5bd-4ea9-8251-69a682663bfc', '1A487757-9198-4346-85CE-8A5374E82FE9', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'GraphID', 'One To Many', TRUE, TRUE, 13, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'df61d867-b6cf-422c-b806-51e536f52b64' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "RelatedEntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "RelatedEntityJoinField" = 'ExtractionEvaluationRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('df61d867-b6cf-422c-b806-51e536f52b64', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'ExtractionEvaluationRunID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '22f73814-1440-4256-adbd-59393dc3d09a' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "RelatedEntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "RelatedEntityJoinField" = 'EvaluationRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('22f73814-1440-4256-adbd-59393dc3d09a', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90', 'EvaluationRunID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2530a6e9-304b-403f-be31-19281b670d2d' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "RelatedEntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "RelatedEntityJoinField" = 'PromptRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2530a6e9-304b-403f-be31-19281b670d2d', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90', 'PromptRunID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '1bbf0d52-3261-4d3b-a426-34a0566d59a0' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "RelatedEntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "RelatedEntityJoinField" = 'ScorecardRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1bbf0d52-3261-4d3b-a426-34a0566d59a0', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0', 'ScorecardRunID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

/* Update attributes on "MJ: Conversations" from additionalSchemaInfo */
UPDATE __mj."Entity" SET "__mj_UpdatedAt" = NOW(), "SubtypeSelector" = '{"Path": "TypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "Driver": {"Path": "TypeID.DriverClass", "BaseClass": "ConversationTypeDriver"}}'
WHERE
  "ID" = '13248F34-2837-EF11-86D4-6045BDEE16E6';

/* Update attributes on "MJ: Comments" from additionalSchemaInfo */
UPDATE __mj."Entity" SET "__mj_UpdatedAt" = NOW(), "SubtypeSelector" = '{"Path": "CommentTypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "Driver": {"Path": "CommentTypeID.DriverClass", "BaseClass": "CommentTypeDriver"}, "UIDriver": {"Path": "CommentTypeID.UIDriverClass"}}'
WHERE
  "ID" = 'B46E1990-487D-45D6-B91E-A77D58ED0229';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b6ddf3a1-a788-429b-b64a-f11731b04aae' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'Graph')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b6ddf3a1-a788-429b-b64a-f11731b04aae', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'Graph', 'Graph', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7e43fe61-879b-4b2d-88b3-820aad14e536' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'GraphConcept')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7e43fe61-879b-4b2d-88b3-820aad14e536', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'GraphConcept', 'Graph Concept', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c5ec58f3-2cc0-4df2-b675-896b3db4947e' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'Query')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c5ec58f3-2cc0-4df2-b675-896b3db4947e', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'Query', 'Query', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '800bfa7d-0ac5-4c3d-a711-32b39a3f845c' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'RunAsUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('800bfa7d-0ac5-4c3d-a711-32b39a3f845c', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'RunAsUser', 'Run As User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '14809441-40b7-45d5-8008-bf380d7ee0b3' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'Action')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('14809441-40b7-45d5-8008-bf380d7ee0b3', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'Action', 'Action', NULL, 'nvarchar', 850, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dcd0516e-1622-4f70-b489-feec4d746618' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'NotifyUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dcd0516e-1622-4f70-b489-feec4d746618', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'NotifyUser', 'Notify User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0aa9df68-b7f4-4806-9899-57a4bc5223be' OR ("EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'NotifyRole')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0aa9df68-b7f4-4806-9899-57a4bc5223be', 'FCA7911C-8946-4C48-AC2F-326A9337D39B' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B'), 'NotifyRole', 'Notify Role', NULL, 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f094a6a6-dcfb-4f00-82c1-9810d5d989da' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'MetricTrigger')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f094a6a6-dcfb-4f00-82c1-9810d5d989da', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'MetricTrigger', 'Metric Trigger', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4c41d16f-ec95-40cc-907a-2be29d976336' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'Graph')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4c41d16f-ec95-40cc-907a-2be29d976336', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'Graph', 'Graph', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '77984f11-9657-4888-86c6-614b8e81926e' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'Query')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('77984f11-9657-4888-86c6-614b8e81926e', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'Query', 'Query', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b80787f0-dc11-40b8-878d-102aed18033b' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'ScheduledJobRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b80787f0-dc11-40b8-878d-102aed18033b', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'ScheduledJobRun', 'Scheduled Job Run', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3706a222-15aa-43d1-93f6-c23db09cb5f6' OR ("EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'AcknowledgedByUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3706a222-15aa-43d1-93f6-c23db09cb5f6', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A'), 'AcknowledgedByUser', 'Acknowledged By User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2635244a-4740-4959-af64-5020dbff1136' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'Graph')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2635244a-4740-4959-af64-5020dbff1136', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'Graph', 'Graph', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '87b0b82f-e31c-43ed-baab-564a5b7004da' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'AIModel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('87b0b82f-e31c-43ed-baab-564a5b7004da', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'AIModel', 'AI Model', NULL, 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9ca6c87a-ac05-4879-9cbd-a6277848c0eb' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'AIConfiguration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9ca6c87a-ac05-4879-9cbd-a6277848c0eb', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'AIConfiguration', 'AI Configuration', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '20732da1-3232-4ae7-880e-fb0fed1a0b01' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'Prompt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('20732da1-3232-4ae7-880e-fb0fed1a0b01', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'Prompt', 'Prompt', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '83c08e6f-7f17-43f7-a142-2bfd86ce7b12' OR ("EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ScheduledJobRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('83c08e6f-7f17-43f7-a142-2bfd86ce7b12', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F'), 'ScheduledJobRun', 'Scheduled Job Run', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '94a2a2f3-edb8-4de8-a236-c2382afdc078' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'Graph')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('94a2a2f3-edb8-4de8-a236-c2382afdc078', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'Graph', 'Graph', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5182396b-f445-4192-8235-8f89902591af' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'ScheduledJobRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5182396b-f445-4192-8235-8f89902591af', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'ScheduledJobRun', 'Scheduled Job Run', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7ac4276a-b88b-4285-ae79-c2ff928e0e5c' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'PromptRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7ac4276a-b88b-4285-ae79-c2ff928e0e5c', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'PromptRun', 'Prompt Run', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '0CA5DD59-0797-4725-9EBE-BE17D369C394'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'AFA63210-077A-4086-AAFD-1AEBBEEBC91F'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '6A228A10-8362-4C01-B09D-FE1F1F56E890'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'E8A546A7-B7CF-4F36-9DDE-8E449A58DE47'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "UserSearchPredicateAPI" = 'BeginsWith'
WHERE
  "ID" = '945703FA-28B9-4A56-9786-63DDDD4F9D3C'
  AND "AutoUpdateUserSearchPredicate" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '2566AFBB-04CB-4900-86B2-AF6BF8617C88'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '201966E0-512C-4EC3-AE70-7981E66B3C12'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '5AB86C40-7DA2-4F68-BC08-2E887D075FBE'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '94A2A2F3-EDB8-4DE8-A236-C2382AFDC078'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '496AC0D1-DEE0-4504-AA3D-8D9F3F5C22F9'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'F7FC138A-05EC-4AA1-885C-135CE706D18D'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'CEE09B73-21CF-4AFF-9209-85857D741202'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '9C29C12E-7323-4C26-B431-84DFB9DB6F9B'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'F094A6A6-DCFB-4F00-82C1-9810D5D989DA'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "IsNameField" = TRUE
WHERE
  "ID" = '1B3500EF-4D3B-403B-8DB0-952C9E5B9D7E' AND "AutoUpdateIsNameField" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '867F4F4E-8AAF-467E-BB6C-B0AB0B2C8C17'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '72A56013-B2D7-4424-8D8D-B88AF6295A6E'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '6C685BE9-A500-4786-B9B1-E258739C3CD5'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '022B0426-29BB-47B1-A094-6853AD8FC5C8'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '58A58D17-686E-4870-AC9E-C12262FF8941'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "IsNameField" = TRUE
WHERE
  "ID" = 'FC19555D-75BE-4981-96D5-0CF6F1A768F6' AND "AutoUpdateIsNameField" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '93BF6D3E-83AF-480A-9AAD-5E192DF4C320'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '462EAC4E-BC87-4E26-951D-E400A9E288EA'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'B75B62C9-6D5C-48E2-856C-5FC9DDF1BFAA'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'EAE8A509-1605-4305-B04E-A45067A53D0E'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "IsNameField" = TRUE
WHERE
  "ID" = 'D275094D-D82B-414C-9B91-EA9DE3FA3505' AND "AutoUpdateIsNameField" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'D275094D-D82B-414C-9B91-EA9DE3FA3505'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'B9646209-C9EB-4F3B-B674-C92121D744DF'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '9E73C318-1B91-414C-BC87-EDFE634A8BE3'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set categories for 27 fields */
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '84EE6DA1-D567-41C6-96FC-82A27978484F';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.GraphID */
UPDATE __mj."EntityField" SET "Category" = 'Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph'
WHERE
  "ID" = '79DDCCB8-F788-4982-BD3A-F400CCE02C90';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.GraphConceptID */
UPDATE __mj."EntityField" SET "Category" = 'Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph Concept'
WHERE
  "ID" = 'B405B3B7-FB07-4631-A1CA-7EC086598A89';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.QueryID */
UPDATE __mj."EntityField" SET "Category" = 'Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Query'
WHERE
  "ID" = '6E5080CB-4546-4258-A3E5-439AD5B8F11B';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.RunAsUserID */
UPDATE __mj."EntityField" SET "Category" = 'Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Run As User'
WHERE
  "ID" = 'B8B600F3-C3B6-4BE2-B7D3-29AB7EC07F29';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Name */
UPDATE __mj."EntityField" SET "Category" = 'Trigger Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '945703FA-28B9-4A56-9786-63DDDD4F9D3C';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Description */
UPDATE __mj."EntityField" SET "Category" = 'Trigger Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '76CB06E8-E592-46B6-9802-026A3A7DB538';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.IsActive */
UPDATE __mj."EntityField" SET "Category" = 'Trigger Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'E8A546A7-B7CF-4F36-9DDE-8E449A58DE47';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ValueFieldName */
UPDATE __mj."EntityField" SET "Category" = 'Threshold & Evaluation', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4FBC80A1-E4CA-4B0B-BF18-20E36C6B9BFB';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ComparisonOperator */
UPDATE __mj."EntityField" SET "Category" = 'Threshold & Evaluation', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '0CA5DD59-0797-4725-9EBE-BE17D369C394';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ThresholdValue */
UPDATE __mj."EntityField" SET "Category" = 'Threshold & Evaluation', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'AFA63210-077A-4086-AAFD-1AEBBEEBC91F';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.UpperThresholdValue */
UPDATE __mj."EntityField" SET "Category" = 'Threshold & Evaluation', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '49E5E60A-D81F-42DB-AA1E-5E9DAAF44806';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Severity */
UPDATE __mj."EntityField" SET "Category" = 'Threshold & Evaluation', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '6A228A10-8362-4C01-B09D-FE1F1F56E890';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.CooldownMinutes */
UPDATE __mj."EntityField" SET "Category" = 'Threshold & Evaluation', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '5C0E8E38-9A4F-4320-8287-F43D4250528E';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.QueryParameters */
UPDATE __mj."EntityField" SET "Category" = 'Threshold & Evaluation', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = 'D1C7B079-F985-419B-B732-489A6200E7E0';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ActionID */
UPDATE __mj."EntityField" SET "Category" = 'Actions & Notifications', "GeneratedFormSection" = 'Category', "DisplayName" = 'Action'
WHERE
  "ID" = '35832220-99F6-4222-A247-E7F1CFFC95FB';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.NotifyUserID */
UPDATE __mj."EntityField" SET "Category" = 'Actions & Notifications', "GeneratedFormSection" = 'Category', "DisplayName" = 'Notify User'
WHERE
  "ID" = 'D79E1B18-8EE4-4A98-AC20-C9D9F5E1F7EC';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.NotifyRoleID */
UPDATE __mj."EntityField" SET "Category" = 'Actions & Notifications', "GeneratedFormSection" = 'Category', "DisplayName" = 'Notify Role'
WHERE
  "ID" = '4CE84B2D-5DA8-406C-B638-483098915ACD';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '8628B2EE-8273-4EEC-A30C-861D437696AA';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '66F5E5DB-AE76-4360-BDBA-96013A6C079E';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Graph */
UPDATE __mj."EntityField" SET "Category" = 'Relationships', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B6DDF3A1-A788-429B-B64A-F11731B04AAE';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.GraphConcept */
UPDATE __mj."EntityField" SET "Category" = 'Relationships', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '7E43FE61-879B-4B2D-88B3-820AAD14E536';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Query */
UPDATE __mj."EntityField" SET "Category" = 'Relationships', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'C5EC58F3-2CC0-4DF2-B675-896B3DB4947E';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.RunAsUser */
UPDATE __mj."EntityField" SET "Category" = 'Relationships', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '800BFA7D-0AC5-4C3D-A711-32B39A3F845C';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Action */
UPDATE __mj."EntityField" SET "Category" = 'Actions & Notifications', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '14809441-40B7-45D5-8008-BF380D7EE0B3';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.NotifyUser */
UPDATE __mj."EntityField" SET "Category" = 'Actions & Notifications', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'DCD0516E-1622-4F70-B489-FEEC4D746618';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.NotifyRole */
UPDATE __mj."EntityField" SET "Category" = 'Actions & Notifications', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '0AA9DF68-B7F4-4806-9899-57A4BC5223BE';

/* Set entity icon to fa fa-bell */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-bell', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6cf1a9c8-147c-50b4-b458-c3b204b3b7a0', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'FieldCategoryInfo', '{
  "Actions & Notifications": {
    "description": "Triggered actions and user or role notifications upon threshold breach",
    "icon": "fa fa-bell"
  },
  "Relationships": {
    "description": "Associated graphs, concepts, queries, and user execution contexts",
    "icon": "fa fa-link"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  },
  "Threshold & Evaluation": {
    "description": "Metric values, comparison operators, and threshold configuration rules",
    "icon": "fa fa-tachometer-alt"
  },
  "Trigger Details": {
    "description": "Core identifying information and status of the metric trigger",
    "icon": "fa fa-info-circle"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3cf679d7-0608-56fb-bc9a-b1c19fb57da6', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'FieldCategoryIcons', '{
  "Actions & Notifications": "fa fa-bell",
  "Relationships": "fa fa-link",
  "System Metadata": "fa fa-cog",
  "Threshold & Evaluation": "fa fa-tachometer-alt",
  "Trigger Details": "fa fa-info-circle"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=true for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = TRUE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B';

/* Set categories for 23 fields */
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D3B5AA97-9E48-4320-8E30-40C8FDEC77EA';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.MetricTriggerID */
UPDATE __mj."EntityField" SET "Category" = 'Context and Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Metric Trigger'
WHERE
  "ID" = 'BFCD7FBB-9A61-4418-A11D-3B6C29A9A782';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.GraphID */
UPDATE __mj."EntityField" SET "Category" = 'Context and Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph'
WHERE
  "ID" = '025F1334-17A7-4C43-B4C7-CFC49642B11C';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.QueryID */
UPDATE __mj."EntityField" SET "Category" = 'Context and Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Query'
WHERE
  "ID" = 'CF1A7581-FC8E-46E4-84B4-9498167B4A36';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ScheduledJobRunID */
UPDATE __mj."EntityField" SET "Category" = 'Context and Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run'
WHERE
  "ID" = '5431734F-7824-4EF0-BDBC-C93C11D0F84E';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.EventType */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '496AC0D1-DEE0-4504-AA3D-8D9F3F5C22F9';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.MeasuredValue */
UPDATE __mj."EntityField" SET "Category" = 'Metric and Threshold Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '630D5C6A-624E-46CF-B213-61A3F15BF2CE';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ThresholdValue */
UPDATE __mj."EntityField" SET "Category" = 'Metric and Threshold Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '84C8AEA0-6061-4A20-93AD-2B99E49532A6';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.UpperThresholdValue */
UPDATE __mj."EntityField" SET "Category" = 'Metric and Threshold Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '65063B8D-2D47-4A0A-A2DB-224BB3C1909B';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ComparisonOperator */
UPDATE __mj."EntityField" SET "Category" = 'Metric and Threshold Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D2222B23-B344-4C44-8B3F-9365DB43302D';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Severity */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F7FC138A-05EC-4AA1-885C-135CE706D18D';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Status */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'CEE09B73-21CF-4AFF-9209-85857D741202';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.AcknowledgedByUserID */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4D4D9D53-289F-46B7-9678-C092C37AC8C9';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.AcknowledgedAt */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '6A631FEF-2593-47B9-8AB7-1FFEAFB33590';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Details */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = 'D33DB0DB-2910-4ECA-8985-3588D1107AB8';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.TriggeredAt */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '9C29C12E-7323-4C26-B431-84DFB9DB6F9B';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B1927CBE-F636-41BF-82E2-473184FBF38F';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '7BBB5E85-B7E3-4619-9A3D-60461D1E2797';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.MetricTrigger */
UPDATE __mj."EntityField" SET "Category" = 'Context and Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Metric Trigger Name'
WHERE
  "ID" = 'F094A6A6-DCFB-4F00-82C1-9810D5D989DA';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Graph */
UPDATE __mj."EntityField" SET "Category" = 'Context and Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph Name'
WHERE
  "ID" = '4C41D16F-EC95-40CC-907A-2BE29D976336';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Query */
UPDATE __mj."EntityField" SET "Category" = 'Context and Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Query Name'
WHERE
  "ID" = '77984F11-9657-4888-86C6-614B8E81926E';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ScheduledJobRun */
UPDATE __mj."EntityField" SET "Category" = 'Context and Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run Details'
WHERE
  "ID" = 'B80787F0-DC11-40B8-878D-102AED18033B';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.AcknowledgedByUser */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '3706A222-15AA-43D1-93F6-C23DB09CB5F6';

/* Set entity icon to fa fa-bell */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-bell', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cd0e82d8-5e53-54f1-a1a7-7c302a475b4f', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'FieldCategoryInfo', '{
  "Context and Relationships": {
    "description": "Associated entities and references providing context for the trigger event",
    "icon": "fa fa-link"
  },
  "Event Information": {
    "description": "Core event details including type, severity, status, timestamps, and metadata",
    "icon": "fa fa-info-circle"
  },
  "Metric and Threshold Details": {
    "description": "Values, thresholds, and comparison rules captured at the time of evaluation",
    "icon": "fa fa-chart-line"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d3ec36c7-61f5-5342-a892-3581f1caba76', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'FieldCategoryIcons', '{
  "Context and Relationships": "fa fa-link",
  "Event Information": "fa fa-info-circle",
  "Metric and Threshold Details": "fa fa-chart-line",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A';

/* Set categories for 23 fields */
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2566AFBB-04CB-4900-86B2-AF6BF8617C88';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.GraphID */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph'
WHERE
  "ID" = '8240783D-1DDA-4544-89D5-65AC18A2684E';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ScheduledJobRunID */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run'
WHERE
  "ID" = '75E79971-0691-4BC4-A8C5-008C6C741BA8';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ExtractionEvaluationRunID */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category', "DisplayName" = 'Extraction Evaluation Run'
WHERE
  "ID" = '59D937B9-131A-4778-A256-1FEFCE6DB2D9';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.Status */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'C372D36B-D99C-43B8-AD38-2A9697DF0DCB';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.OverallHealth */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '201966E0-512C-4EC3-AE70-7981E66B3C12';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.WindowDays */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'CCF429DA-E7FD-41F3-828C-DDD167D9C9F2';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.StartedAt */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '5AB86C40-7DA2-4F68-BC08-2E887D075FBE';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.CompletedAt */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '7E3AF90E-2BBF-41CC-8533-96FC059269F7';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.StaleApprovalCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2F9C83E4-8FD5-4C54-B53F-01D6087844C4';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.UnusedMemberCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '825024D0-3F72-49B5-A2A4-E7F94E062C97';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.RejectedProposalCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '70187317-6AC5-4019-875A-DA7FB639584C';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.OpenContradictionCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'FF3BFC8D-5F15-4D73-84B4-9F1C2BC354BE';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.GapAlertCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '82EADBD0-352D-4695-95D4-A671CF158832';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.NearDuplicateGroupCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '55C33FDE-D917-45A2-B7CE-873630F98F0A';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.PolicyReversalCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'CBED0248-22B8-4384-87C3-7BB6FAE7C7DC';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ReportJSON */
UPDATE __mj."EntityField" SET "Category" = 'Reports and Summaries', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = 'FD819802-D6CC-4972-8FAA-1F079EEDA7F2';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.SummaryMarkdown */
UPDATE __mj."EntityField" SET "Category" = 'Reports and Summaries', "GeneratedFormSection" = 'Category', "ExtendedType" = 'Markdown'
WHERE
  "ID" = '10E45BD7-F8B6-4CAE-ABAB-A44BCB4EEDB3';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ErrorMessage */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'E7FC889B-E3F2-4B2B-9F5C-66F48E2C898B';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'FEABCB47-9744-47B8-89C6-607EAC56EBD4';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '21EB6403-763F-458C-ABBA-9D658E6365BF';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.Graph */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph Name'
WHERE
  "ID" = '94A2A2F3-EDB8-4DE8-A236-C2382AFDC078';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ScheduledJobRun */
UPDATE __mj."EntityField" SET "Category" = 'Run Details', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run Name'
WHERE
  "ID" = '5182396B-F445-4192-8235-8F89902591AF';

/* Set entity icon to fa fa-chart-line */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-chart-line', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f1185f0a-30b0-5e44-a043-117d0d72250d', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'FieldCategoryInfo', '{
  "Governance Metrics": {
    "description": "Operational governance counts and triage health metrics",
    "icon": "fa fa-shield-alt"
  },
  "Reports and Summaries": {
    "description": "Narrative JSON findings and markdown summaries of the scorecard",
    "icon": "fa fa-file-alt"
  },
  "Run Details": {
    "description": "Execution status, timeline, and relational links for the scorecard run",
    "icon": "fa fa-tachometer-alt"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e7589d86-2a13-5d8e-922b-96dfaeca76f1', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'FieldCategoryIcons', '{
  "Governance Metrics": "fa fa-shield-alt",
  "Reports and Summaries": "fa fa-file-alt",
  "Run Details": "fa fa-tachometer-alt",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=true for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = TRUE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757';

/* Set categories for 17 fields */
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '5B800A55-99E2-48DC-B3F0-CDEA8347852F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.EvaluationRunID */
UPDATE __mj."EntityField" SET "Category" = 'Context and Traceability', "GeneratedFormSection" = 'Category', "DisplayName" = 'Evaluation Run'
WHERE
  "ID" = 'FFCEFEA7-81CC-48BA-A965-B85BBB2D1AC4';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.DocumentKey */
UPDATE __mj."EntityField" SET "Category" = 'Context and Traceability', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '6322243B-1D72-40BE-9F7A-37808D39F117';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.Domain */
UPDATE __mj."EntityField" SET "Category" = 'Context and Traceability', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A069A41B-BD77-4DB2-AABF-04FDFB3FAC41';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.ItemKind */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Item Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '9DEA71CA-6BB1-4A59-867C-54CBE82B9213';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.ItemName */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Item Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D275094D-D82B-414C-9B91-EA9DE3FA3505';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.ItemType */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Item Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B9646209-C9EB-4F3B-B674-C92121D744DF';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.TargetItemName */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Item Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '5DD993DF-38D3-4258-B1EA-298B9F00741D';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.Outcome */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Outcome and Analysis', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '9E73C318-1B91-414C-BC87-EDFE634A8BE3';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.MatchedName */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Outcome and Analysis', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B70C3C85-EBDF-4874-A764-209A49E592AF';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.MatchedType */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Outcome and Analysis', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BE924793-2BBF-4950-B5EA-EBC53A189A8F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.HumanVerdict */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Outcome and Analysis', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D57E8E59-79C1-42EA-896E-6AB09506ABA5';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.PromptRunID */
UPDATE __mj."EntityField" SET "Category" = 'Context and Traceability', "GeneratedFormSection" = 'Category', "DisplayName" = 'Prompt Run'
WHERE
  "ID" = '56CEE961-57B0-4DD3-A56F-363A43DA1717';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.Details */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Outcome and Analysis', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = '93FE2F7C-81B8-47AF-932A-1C5D68C5E124';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '8A75F1F7-0668-48D0-9ECB-C6F77C963193';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'FD10F0EA-EB65-4ED7-BEDF-900A27D896A1';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.PromptRun */
UPDATE __mj."EntityField" SET "Category" = 'Context and Traceability', "GeneratedFormSection" = 'Category', "DisplayName" = 'Prompt Run Text'
WHERE
  "ID" = '7AC4276A-B88B-4285-AE79-C2FF928E0E5C';

/* Set categories for 14 fields */
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D31DCB5E-D089-4932-8425-F536E5DC2E01';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.ScorecardRunID */
UPDATE __mj."EntityField" SET "Category" = 'Measure Configuration', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scorecard Run'
WHERE
  "ID" = '18B5FBC5-94AD-4057-9C07-41C2216F3416';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.MeasureName */
UPDATE __mj."EntityField" SET "Category" = 'Measure Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'FC19555D-75BE-4981-96D5-0CF6F1A768F6';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.MeasureGroup */
UPDATE __mj."EntityField" SET "Category" = 'Measure Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1495F95A-1EF6-451F-9B0F-B65ED78A76F8';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.Unit */
UPDATE __mj."EntityField" SET "Category" = 'Measure Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F9CA3645-1DB9-4D9A-9215-2BE82CE8EEE9';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.MeasuredValue */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '93BF6D3E-83AF-480A-9AAD-5E192DF4C320';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.TargetValue */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '462EAC4E-BC87-4E26-951D-E400A9E288EA';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.TargetOperator */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '97918888-39F4-42B8-A261-A6877DA32713';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.TargetMet */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B75B62C9-6D5C-48E2-856C-5FC9DDF1BFAA';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.HoldsMerge */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'EAE8A509-1605-4305-B04E-A45067A53D0E';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.SampleSize */
UPDATE __mj."EntityField" SET "Category" = 'Measure Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'FDD1A70C-4AF2-4E18-B2AB-04B302F51D7A';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.Details */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = '95A9BF8A-6B32-4B9F-9342-313087B422DB';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '31DCFE4F-06B7-4940-BBAD-E06286EE2E86';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '20BEBFE3-9D97-42A6-BBF4-BF3F51D848CB';

/* Set entity icon to fa fa-chart-bar */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-chart-bar', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90';

/* Set entity icon to fa fa-chart-line */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-chart-line', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e3d69c84-b8f7-5518-88bd-270242bff8aa', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90', 'FieldCategoryInfo', '{
  "Context and Traceability": {
    "description": "Links to evaluation runs, documents, domains, and prompt executions",
    "icon": "fa fa-link"
  },
  "Evaluation Item Details": {
    "description": "Core specifications of the evaluated graph concept or edge item",
    "icon": "fa fa-tag"
  },
  "Evaluation Outcome and Analysis": {
    "description": "Evaluation match results, human verdicts, and diagnostic details",
    "icon": "fa fa-check-circle"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2e801ad9-386d-58ed-b5cc-725221150aad', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0', 'FieldCategoryInfo', '{
  "Evaluation Results": {
    "description": "Observed values, targets, operators, and evaluation outcomes",
    "icon": "fa fa-tachometer-alt"
  },
  "Measure Configuration": {
    "description": "Definition, grouping, and scope of the scorecard measure",
    "icon": "fa fa-sliders-h"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c6aee8f4-1698-5a10-bbbb-9fe49b5f8404', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90', 'FieldCategoryIcons', '{
  "Context and Traceability": "fa fa-link",
  "Evaluation Item Details": "fa fa-tag",
  "Evaluation Outcome and Analysis": "fa fa-check-circle",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b62b72d5-6539-5caf-b1eb-e369474eaba9', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0', 'FieldCategoryIcons', '{
  "Evaluation Results": "fa fa-tachometer-alt",
  "Measure Configuration": "fa fa-sliders-h",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90';

/* Set DefaultForNewUser=false for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0';

/* Set categories for 49 fields */
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '432EF13A-CE5B-456B-9EA9-F65878DD9913';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CorpusName */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1B3500EF-4D3B-403B-8DB0-952C9E5B9D7E';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CorpusVersion */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '934C9240-ED56-45AB-9106-F67CD4A8F0B6';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ScorerVersion */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '8FE06984-B875-4A12-AAF2-EA26D479AA38';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ExtractorName */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A0BC726D-0E20-46B0-AEF9-D8B039107C9E';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Tier */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '867F4F4E-8AAF-467E-BB6C-B0AB0B2C8C17';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CountsTowardQuality */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BFDC7FBE-5E2A-4964-AACB-DAA5AD8371C9';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.GraphID */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph'
WHERE
  "ID" = '6FDF40EC-90B2-4AFD-B22A-85D9B8A712AC';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AIModelID */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'AI Model'
WHERE
  "ID" = 'AAE8EEB2-4968-4A1D-916C-15A3A779955F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AIConfigurationID */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'AI Configuration'
WHERE
  "ID" = '0FDF25BD-8211-4473-ABAA-2FA9D6116FCC';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.PromptID */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'Prompt'
WHERE
  "ID" = 'BB48AF38-E3B6-4E8F-91C5-9C543509EEFA';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.PromptHash */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2A5098AB-8342-426B-9302-8A1B652F2C63';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.EffortLevel */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1F06FAFF-BC11-4CFA-A7A5-C095443CC933';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ScheduledJobRunID */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run'
WHERE
  "ID" = 'BCFDF597-5C15-4822-B380-CF4262DBC126';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AuditRequestID */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'Audit Request'
WHERE
  "ID" = '30F03AEF-B40F-42DF-9283-3116BCF119AA';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Status */
UPDATE __mj."EntityField" SET "Category" = 'Execution Status and Costs', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '72A56013-B2D7-4424-8D8D-B88AF6295A6E';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.StartedAt */
UPDATE __mj."EntityField" SET "Category" = 'Execution Status and Costs', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '6C685BE9-A500-4786-B9B1-E258739C3CD5';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CompletedAt */
UPDATE __mj."EntityField" SET "Category" = 'Execution Status and Costs', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '8F8B6861-9874-4116-AB54-86EED14EE03C';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.DocumentCount */
UPDATE __mj."EntityField" SET "Category" = 'Execution Status and Costs', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '923BC5F3-B835-45A5-80BF-8CD0C6075CEB';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ModelCallCount */
UPDATE __mj."EntityField" SET "Category" = 'Execution Status and Costs', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '6678FB75-F21D-47B1-AA3C-0E4C93525933';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.TotalCostUSD */
UPDATE __mj."EntityField" SET "Category" = 'Execution Status and Costs', "GeneratedFormSection" = 'Category', "DisplayName" = 'Total Cost (USD)'
WHERE
  "ID" = '1199830D-463E-4DE4-B9E9-60AAD991A60A';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CostUnknown */
UPDATE __mj."EntityField" SET "Category" = 'Execution Status and Costs', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '11135912-12E1-4441-B48C-5B7A482E53A6';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ErrorMessage */
UPDATE __mj."EntityField" SET "Category" = 'Execution Status and Costs', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B709B9BA-D027-45EF-9EAE-4C7A4E0CF8A4';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.GoldConceptCount */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '28757501-DCEA-4A09-B6FA-43CD9B217ACE';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.PredictedConceptCount */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '16D5C80E-5091-43E1-A618-7DB205CEDB4B';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.MatchedConceptCount */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1B9EC701-C317-4750-885B-AAF906EB51F9';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ConceptPrecision */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2255D628-B0B5-4FB1-8DA4-128521075A6B';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ConceptRecall */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'C907BDDE-2AA5-4622-A317-B19BC3A79117';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ConceptF1 */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '022B0426-29BB-47B1-A094-6853AD8FC5C8';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.GoldEdgeCount */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'AC7B14C1-290B-460C-96D5-59061DD73982';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.PredictedEdgeCount */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D1F27A5B-5BE2-4392-AD38-35F8C292BB0E';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.MatchedEdgeCount */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'ECD90C3F-DB5B-4059-8444-C3135A2A89CD';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.EdgePrecision */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '358AFAA9-2091-4A44-90BC-8D46805FF4B7';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.EdgeRecall */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2D261CBE-9713-4E43-B90B-E7EF183A9200';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.EdgeF1 */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '58A58D17-686E-4870-AC9E-C12262FF8941';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.NameMatchedTypeDiffersCount */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'ECA9FB94-0471-421A-A150-09A53A1C2CC6';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.JudgedSampleSize */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D28BE47F-F7BD-41FD-97B9-DB1D78E30822';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.JudgedPrecision */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A6218427-F376-426F-8D71-376240F10FD2';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.HumanJudgedPrecision */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '0E3B8F10-A069-44FF-8356-91AF4DE2843F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.HumanJudgeAgreement */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '7D51479C-405C-4158-AD19-83E75D299C33';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.JudgedHumanVerified */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A92A2AAE-CD38-4F4C-A7B2-9FBF8CC44FBA';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Details */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Metrics', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = 'E22CCE71-B859-4AD2-9522-A3F7EF6C1D5B';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '3DB7FD2B-5140-4D05-A2FF-2E66840A3AEE';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B1301082-759D-4A1F-9B99-A5F961E02FDA';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Graph */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2635244A-4740-4959-AF64-5020DBFF1136';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AIModel */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'AI Model Name'
WHERE
  "ID" = '87B0B82F-E31C-43ED-BAAB-564A5B7004DA';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AIConfiguration */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'AI Configuration Name'
WHERE
  "ID" = '9CA6C87A-AC05-4879-9CBD-A6277848C0EB';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Prompt */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'Prompt Text'
WHERE
  "ID" = '20732DA1-3232-4AE7-880E-FB0FED1A0B01';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ScheduledJobRun */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration and Provenance', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run Name'
WHERE
  "ID" = '83C08E6F-7F17-43F7-A142-2BFD86CE7B12';

/* Set entity icon to fa fa-chart-line */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-chart-line', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fb965b87-bb4d-5304-a811-11323106823f', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'FieldCategoryInfo', '{
  "Evaluation Metrics": {
    "description": "Concept and edge extraction precision, recall, F1, and audit scores",
    "icon": "fa fa-chart-line"
  },
  "Execution Status and Costs": {
    "description": "Run execution status, timestamps, usage counts, and costs",
    "icon": "fa fa-clock"
  },
  "Run Configuration and Provenance": {
    "description": "Model configuration, prompt parameters, and execution provenance",
    "icon": "fa fa-sliders-h"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e54d0d86-3a0b-576c-8e3d-c11a89fad510', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'FieldCategoryIcons', '{
  "Evaluation Metrics": "fa fa-chart-line",
  "Execution Status and Costs": "fa fa-clock",
  "Run Configuration and Provenance": "fa fa-sliders-h"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'ValidateOutcomeForItemKind') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('0272ac87-18d1-4809-a2f9-a29e409e583b', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '(([ItemKind]=N''Gold Edge'' OR [ItemKind]=N''Gold Concept'') AND ([Outcome]=N''Name Matched Type Differs'' OR [Outcome]=N''Missed'' OR [Outcome]=N''Found'') OR ([ItemKind]=N''Predicted Edge'' OR [ItemKind]=N''Predicted Concept'') AND ([Outcome]=N''Judged Unsupported'' OR [Outcome]=N''Judged Supported''))', 'public ValidateOutcomeForItemKind(result: ValidationResult) {
	const goldKinds = ["Gold Edge", "Gold Concept"];
	const goldOutcomes = ["Name Matched Type Differs", "Missed", "Found"];
	const predictedKinds = ["Predicted Edge", "Predicted Concept"];
	const predictedOutcomes = ["Judged Unsupported", "Judged Supported"];

	const isGold = goldKinds.indexOf(this.ItemKind) !== -1;
	const isPredicted = predictedKinds.indexOf(this.ItemKind) !== -1;

	if (isGold) {
		if (goldOutcomes.indexOf(this.Outcome) === -1) {
			result.Errors.push(new ValidationErrorInfo(
				"Outcome",
				"For Gold items, Outcome must be one of: " + goldOutcomes.join(", ") + ".",
				this.Outcome,
				ValidationErrorType.Failure
			));
		}
	} else if (isPredicted) {
		if (predictedOutcomes.indexOf(this.Outcome) === -1) {
			result.Errors.push(new ValidationErrorInfo(
				"Outcome",
				"For Predicted items, Outcome must be one of: " + predictedOutcomes.join(", ") + ".",
				this.Outcome,
				ValidationErrorType.Failure
			));
		}
	} else {
		const allKinds = goldKinds.concat(predictedKinds);
		result.Errors.push(new ValidationErrorInfo(
			"ItemKind",
			"ItemKind must be one of: " + allKinds.join(", ") + ".",
			this.ItemKind,
			ValidationErrorType.Failure
		));
	}
}', 'Gold items (Gold Edge or Gold Concept) must have an outcome of Found, Missed, or Name Matched Type Differs, while Predicted items (Predicted Edge or Predicted Concept) must have an outcome of Judged Supported or Judged Unsupported.', 'ValidateOutcomeForItemKind', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'ValidateTargetItemNameByItemKind') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('4d72c477-88fa-4193-9c5c-0898bbacedd9', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '(([ItemKind]=N''Predicted Concept'' OR [ItemKind]=N''Gold Concept'') AND [TargetItemName] IS NULL OR ([ItemKind]=N''Predicted Edge'' OR [ItemKind]=N''Gold Edge'') AND [TargetItemName] IS NOT NULL)', 'public ValidateTargetItemNameByItemKind(result: ValidationResult) {
	const isConcept = this.ItemKind === ''Predicted Concept'' || this.ItemKind === ''Gold Concept'';
	const isEdge = this.ItemKind === ''Predicted Edge'' || this.ItemKind === ''Gold Edge'';
	if (isConcept && this.TargetItemName != null) {
		result.Errors.push(new ValidationErrorInfo(
			"TargetItemName",
			"Target item name must be empty when item kind is Predicted Concept or Gold Concept.",
			this.TargetItemName,
			ValidationErrorType.Failure
		));
	} else if (isEdge && this.TargetItemName == null) {
		result.Errors.push(new ValidationErrorInfo(
			"TargetItemName",
			"Target item name is required when item kind is Predicted Edge or Gold Edge.",
			this.TargetItemName,
			ValidationErrorType.Failure
		));
	} else if (!isConcept && !isEdge) {
		result.Errors.push(new ValidationErrorInfo(
			"ItemKind",
			"Item kind must be Predicted Concept, Gold Concept, Predicted Edge, or Gold Edge.",
			this.ItemKind,
			ValidationErrorType.Failure
		));
	}
}', 'Concept items (Predicted Concept or Gold Concept) must not have a target item name, while edge items (Predicted Edge or Gold Edge) must have a target item name.', 'ValidateTargetItemNameByItemKind', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '1199830D-463E-4DE4-B9E9-60AAD991A60A') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('34f558b8-3187-4b08-8e6b-facf4914536c', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([TotalCostUSD] IS NULL OR [TotalCostUSD]>=(0))', 'public ValidateTotalCostUSDNonNegative(result: ValidationResult) {
	if (this.TotalCostUSD != null && this.TotalCostUSD < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"TotalCostUSD",
			"Total cost in USD must be zero or greater.",
			this.TotalCostUSD,
			ValidationErrorType.Failure
		));
	}
}', 'Total cost in USD must be zero or greater when provided', 'ValidateTotalCostUSDNonNegative', 'DF238F34-2837-EF11-86D4-6045BDEE16E6', '1199830D-463E-4DE4-B9E9-60AAD991A60A');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ValidateConceptMetricsRange') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('9ccddfd9-8619-44c5-8554-5e8fa6726478', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([ConceptPrecision]>=(0) AND [ConceptPrecision]<=(1) AND [ConceptRecall]>=(0) AND [ConceptRecall]<=(1) AND [ConceptF1]>=(0) AND [ConceptF1]<=(1))', 'public ValidateConceptMetricsRange(result: ValidationResult) {
	if (this.ConceptPrecision < 0 || this.ConceptPrecision > 1) {
		result.Errors.push(new ValidationErrorInfo(
			"ConceptPrecision",
			"Concept precision must be between 0 and 1.",
			this.ConceptPrecision,
			ValidationErrorType.Failure
		));
	}
	if (this.ConceptRecall < 0 || this.ConceptRecall > 1) {
		result.Errors.push(new ValidationErrorInfo(
			"ConceptRecall",
			"Concept recall must be between 0 and 1.",
			this.ConceptRecall,
			ValidationErrorType.Failure
		));
	}
	if (this.ConceptF1 < 0 || this.ConceptF1 > 1) {
		result.Errors.push(new ValidationErrorInfo(
			"ConceptF1",
			"Concept F1 score must be between 0 and 1.",
			this.ConceptF1,
			ValidationErrorType.Failure
		));
	}
}', 'Concept precision, recall, and F1 scores must each be between 0 and 1', 'ValidateConceptMetricsRange', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ValidateCountsNonNegative') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('47f0bda7-d03f-47f7-b6d3-77c80e616c37', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([DocumentCount]>=(0) AND [ModelCallCount]>=(0) AND [GoldConceptCount]>=(0) AND [PredictedConceptCount]>=(0) AND [MatchedConceptCount]>=(0) AND [GoldEdgeCount]>=(0) AND [PredictedEdgeCount]>=(0) AND [MatchedEdgeCount]>=(0) AND [NameMatchedTypeDiffersCount]>=(0) AND ([JudgedSampleSize] IS NULL OR [JudgedSampleSize]>=(0)))', 'public ValidateCountsNonNegative(result: ValidationResult) {
	if (this.DocumentCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"DocumentCount",
			"Document count must be zero or greater.",
			this.DocumentCount,
			ValidationErrorType.Failure
		));
	}
	if (this.ModelCallCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"ModelCallCount",
			"Model call count must be zero or greater.",
			this.ModelCallCount,
			ValidationErrorType.Failure
		));
	}
	if (this.GoldConceptCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"GoldConceptCount",
			"Gold concept count must be zero or greater.",
			this.GoldConceptCount,
			ValidationErrorType.Failure
		));
	}
	if (this.PredictedConceptCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"PredictedConceptCount",
			"Predicted concept count must be zero or greater.",
			this.PredictedConceptCount,
			ValidationErrorType.Failure
		));
	}
	if (this.MatchedConceptCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"MatchedConceptCount",
			"Matched concept count must be zero or greater.",
			this.MatchedConceptCount,
			ValidationErrorType.Failure
		));
	}
	if (this.GoldEdgeCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"GoldEdgeCount",
			"Gold edge count must be zero or greater.",
			this.GoldEdgeCount,
			ValidationErrorType.Failure
		));
	}
	if (this.PredictedEdgeCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"PredictedEdgeCount",
			"Predicted edge count must be zero or greater.",
			this.PredictedEdgeCount,
			ValidationErrorType.Failure
		));
	}
	if (this.MatchedEdgeCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"MatchedEdgeCount",
			"Matched edge count must be zero or greater.",
			this.MatchedEdgeCount,
			ValidationErrorType.Failure
		));
	}
	if (this.NameMatchedTypeDiffersCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"NameMatchedTypeDiffersCount",
			"Name matched type differs count must be zero or greater.",
			this.NameMatchedTypeDiffersCount,
			ValidationErrorType.Failure
		));
	}
	if (this.JudgedSampleSize != null && this.JudgedSampleSize < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"JudgedSampleSize",
			"Judged sample size must be zero or greater.",
			this.JudgedSampleSize,
			ValidationErrorType.Failure
		));
	}
}', 'All count and sample size metrics must be zero or greater to ensure valid evaluation results', 'ValidateCountsNonNegative', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ValidateEdgeMetricsRange') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('4c891715-1580-4623-8919-86ffae6124d1', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([EdgePrecision]>=(0) AND [EdgePrecision]<=(1) AND [EdgeRecall]>=(0) AND [EdgeRecall]<=(1) AND [EdgeF1]>=(0) AND [EdgeF1]<=(1))', 'public ValidateEdgeMetricsRange(result: ValidationResult) {
	if (this.EdgePrecision < 0 || this.EdgePrecision > 1) {
		result.Errors.push(new ValidationErrorInfo(
			"EdgePrecision",
			"Edge precision must be between 0 and 1.",
			this.EdgePrecision,
			ValidationErrorType.Failure
		));
	}
	if (this.EdgeRecall < 0 || this.EdgeRecall > 1) {
		result.Errors.push(new ValidationErrorInfo(
			"EdgeRecall",
			"Edge recall must be between 0 and 1.",
			this.EdgeRecall,
			ValidationErrorType.Failure
		));
	}
	if (this.EdgeF1 < 0 || this.EdgeF1 > 1) {
		result.Errors.push(new ValidationErrorInfo(
			"EdgeF1",
			"Edge F1 score must be between 0 and 1.",
			this.EdgeF1,
			ValidationErrorType.Failure
		));
	}
}', 'Edge precision, edge recall, and edge F1 score must each be between 0 and 1 to ensure valid quality metric values', 'ValidateEdgeMetricsRange', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ValidateJudgedPrecisionMetricsRange') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('1a72011e-4d12-4644-959b-51e712f72fbe', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '(([JudgedPrecision] IS NULL OR [JudgedPrecision]>=(0) AND [JudgedPrecision]<=(1)) AND ([HumanJudgedPrecision] IS NULL OR [HumanJudgedPrecision]>=(0) AND [HumanJudgedPrecision]<=(1)) AND ([HumanJudgeAgreement] IS NULL OR [HumanJudgeAgreement]>=(0) AND [HumanJudgeAgreement]<=(1)))', 'public ValidateJudgedPrecisionMetricsRange(result: ValidationResult) {
	if (this.JudgedPrecision != null && (this.JudgedPrecision < 0 || this.JudgedPrecision > 1)) {
		result.Errors.push(new ValidationErrorInfo(
			"JudgedPrecision",
			"Judged precision must be between 0 and 1.",
			this.JudgedPrecision,
			ValidationErrorType.Failure
		));
	}
	if (this.HumanJudgedPrecision != null && (this.HumanJudgedPrecision < 0 || this.HumanJudgedPrecision > 1)) {
		result.Errors.push(new ValidationErrorInfo(
			"HumanJudgedPrecision",
			"Human-judged precision must be between 0 and 1.",
			this.HumanJudgedPrecision,
			ValidationErrorType.Failure
		));
	}
	if (this.HumanJudgeAgreement != null && (this.HumanJudgeAgreement < 0 || this.HumanJudgeAgreement > 1)) {
		result.Errors.push(new ValidationErrorInfo(
			"HumanJudgeAgreement",
			"Human judge agreement must be between 0 and 1.",
			this.HumanJudgeAgreement,
			ValidationErrorType.Failure
		));
	}
}', 'Judged precision, human-judged precision, and human judge agreement scores, when provided, must each be between 0 and 1 inclusive to represent valid probability or agreement rates', 'ValidateJudgedPrecisionMetricsRange', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND "Name" = 'ValidateReplayTierCountsTowardQuality') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('7d34a596-2132-464b-aea1-03e290a1a102', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([Tier]<>N''Replay'' OR [CountsTowardQuality]=(0))', 'public ValidateReplayTierCountsTowardQuality(result: ValidationResult) {
	if (this.Tier === ''Replay'' && this.CountsTowardQuality) {
		result.Errors.push(new ValidationErrorInfo(
			"CountsTowardQuality",
			"Runs in the Replay tier cannot count toward quality metrics.",
			this.CountsTowardQuality,
			ValidationErrorType.Failure
		));
	}
}', 'Runs in the Replay tier cannot count toward quality metrics', 'ValidateReplayTierCountsTowardQuality', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND "Name" = 'ValidateEventTypeOrStatus') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('e257af08-46bb-4703-9723-a997043bcd25', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([EventType]=N''Breached'' OR [Status]=N''Resolved'')', 'public ValidateEventTypeOrStatus(result: ValidationResult) {
	if (this.EventType !== "Breached" && this.Status !== "Resolved") {
		result.Errors.push(new ValidationErrorInfo(
			"EventType",
			"Event Type must be Breached or Status must be Resolved.",
			this.EventType,
			ValidationErrorType.Failure
		));
	}
}', 'An event must either have an event type of Breached or a status of Resolved.', 'ValidateEventTypeOrStatus', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '5C0E8E38-9A4F-4320-8287-F43D4250528E') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('6e5329c4-9b98-4f07-a36f-84cfc2d24d43', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([CooldownMinutes]>=(0))', 'public ValidateCooldownMinutesNonNegative(result: ValidationResult) {
	if (this.CooldownMinutes < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"CooldownMinutes",
			"Cooldown minutes must be 0 or greater.",
			this.CooldownMinutes,
			ValidationErrorType.Failure
		));
	}
}', 'Cooldown minutes must be 0 or greater to prevent invalid negative cooldown periods.', 'ValidateCooldownMinutesNonNegative', 'DF238F34-2837-EF11-86D4-6045BDEE16E6', '5C0E8E38-9A4F-4320-8287-F43D4250528E');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND "Name" = 'ValidateUpperThresholdValueComparedToComparisonOperator') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('7d71c4e1-cb5b-420f-a026-6b00599ddca3', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '(([ComparisonOperator]=N''Inside Range'' OR [ComparisonOperator]=N''Outside Range'') AND [UpperThresholdValue] IS NOT NULL AND [UpperThresholdValue]>=[ThresholdValue] OR NOT ([ComparisonOperator]=N''Inside Range'' OR [ComparisonOperator]=N''Outside Range'') AND [UpperThresholdValue] IS NULL)', 'public ValidateUpperThresholdValueComparedToComparisonOperator(result: ValidationResult) {
	const isRangeOperator = this.ComparisonOperator === "Inside Range" || this.ComparisonOperator === "Outside Range";
	if (isRangeOperator) {
		if (this.UpperThresholdValue == null) {
			result.Errors.push(new ValidationErrorInfo(
				"UpperThresholdValue",
				"Upper threshold value is required when comparison operator is Inside Range or Outside Range.",
				this.UpperThresholdValue,
				ValidationErrorType.Failure
			));
		} else if (this.UpperThresholdValue < this.ThresholdValue) {
			result.Errors.push(new ValidationErrorInfo(
				"UpperThresholdValue",
				"Upper threshold value must be greater than or equal to the threshold value.",
				this.UpperThresholdValue,
				ValidationErrorType.Failure
			));
		}
	} else {
		if (this.UpperThresholdValue != null) {
			result.Errors.push(new ValidationErrorInfo(
				"UpperThresholdValue",
				"Upper threshold value must be empty unless comparison operator is Inside Range or Outside Range.",
				this.UpperThresholdValue,
				ValidationErrorType.Failure
			));
		}
	}
}', 'When the comparison operator is Inside Range or Outside Range, an upper threshold value is required and must be greater than or equal to the threshold value. For all other comparison operators, the upper threshold value must not be set.', 'ValidateUpperThresholdValueComparedToComparisonOperator', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'FCA7911C-8946-4C48-AC2F-326A9337D39B');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = 'FDD1A70C-4AF2-4E18-B2AB-04B302F51D7A') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('f15a6b92-5122-4b11-88da-3fbb0e804aff', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([SampleSize] IS NULL OR [SampleSize]>=(0))', 'public ValidateSampleSizeNonNegative(result: ValidationResult) {
	if (this.SampleSize != null && this.SampleSize < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"SampleSize",
			"Sample size must be zero or greater.",
			this.SampleSize,
			ValidationErrorType.Failure
		));
	}
}', 'Sample size must be zero or greater when provided', 'ValidateSampleSizeNonNegative', 'DF238F34-2837-EF11-86D4-6045BDEE16E6', 'FDD1A70C-4AF2-4E18-B2AB-04B302F51D7A');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'ValidateWindowDaysAndCountsNonNegative') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('b4d23a4d-cdf5-4102-bc7d-1525a85a9e03', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([WindowDays]>=(1) AND [StaleApprovalCount]>=(0) AND [UnusedMemberCount]>=(0) AND [RejectedProposalCount]>=(0) AND [OpenContradictionCount]>=(0) AND [GapAlertCount]>=(0) AND [NearDuplicateGroupCount]>=(0) AND [PolicyReversalCount]>=(0))', 'public ValidateWindowDaysAndCountsNonNegative(result: ValidationResult) {
	if (this.WindowDays < 1) {
		result.Errors.push(new ValidationErrorInfo(
			"WindowDays",
			"Window days must be at least 1.",
			this.WindowDays,
			ValidationErrorType.Failure
		));
	}
	if (this.StaleApprovalCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"StaleApprovalCount",
			"Stale approval count cannot be negative.",
			this.StaleApprovalCount,
			ValidationErrorType.Failure
		));
	}
	if (this.UnusedMemberCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"UnusedMemberCount",
			"Unused member count cannot be negative.",
			this.UnusedMemberCount,
			ValidationErrorType.Failure
		));
	}
	if (this.RejectedProposalCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"RejectedProposalCount",
			"Rejected proposal count cannot be negative.",
			this.RejectedProposalCount,
			ValidationErrorType.Failure
		));
	}
	if (this.OpenContradictionCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"OpenContradictionCount",
			"Open contradiction count cannot be negative.",
			this.OpenContradictionCount,
			ValidationErrorType.Failure
		));
	}
	if (this.GapAlertCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"GapAlertCount",
			"Gap alert count cannot be negative.",
			this.GapAlertCount,
			ValidationErrorType.Failure
		));
	}
	if (this.NearDuplicateGroupCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"NearDuplicateGroupCount",
			"Near-duplicate group count cannot be negative.",
			this.NearDuplicateGroupCount,
			ValidationErrorType.Failure
		));
	}
	if (this.PolicyReversalCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"PolicyReversalCount",
			"Policy reversal count cannot be negative.",
			this.PolicyReversalCount,
			ValidationErrorType.Failure
		));
	}
}', 'The window duration must be at least 1 day, and all health check counts (stale approvals, unused members, rejected proposals, open contradictions, gap alerts, near-duplicate groups, and policy reversals) must be zero or greater.', 'ValidateWindowDaysAndCountsNonNegative', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757');
  END IF;
END $$;

/* Update attributes on "MJ: Conversations" from additionalSchemaInfo */
UPDATE __mj."Entity" SET "__mj_UpdatedAt" = NOW(), "SubtypeSelector" = '{"Path": "TypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "Driver": {"Path": "TypeID.DriverClass", "BaseClass": "ConversationTypeDriver"}}'
WHERE
  "ID" = '13248F34-2837-EF11-86D4-6045BDEE16E6';

/* Update attributes on "MJ: Comments" from additionalSchemaInfo */
UPDATE __mj."Entity" SET "__mj_UpdatedAt" = NOW(), "SubtypeSelector" = '{"Path": "CommentTypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "Driver": {"Path": "CommentTypeID.DriverClass", "BaseClass": "CommentTypeDriver"}, "UIDriver": {"Path": "CommentTypeID.UIDriverClass"}}'
WHERE
  "ID" = 'B46E1990-487D-45D6-B91E-A77D58ED0229';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6420eda6-b7b7-44f8-a423-99fa38223e18' OR ("EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND "Name" = 'ExtractionEvaluationRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6420eda6-b7b7-44f8-a423-99fa38223e18', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757'), 'ExtractionEvaluationRun', 'Extraction Evaluation Run', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cdfe3d49-b591-484d-8ffd-58680a4fe3c3' OR ("EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND "Name" = 'EvaluationRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cdfe3d49-b591-484d-8ffd-58680a4fe3c3', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90'), 'EvaluationRun', 'Evaluation Run', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Items
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphExtractionEvaluationItem'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EvaluationRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_extraction_evaluation_item_evaluation_ru"
            ON "__mj"."GraphExtractionEvaluationItem" ("EvaluationRunID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphExtractionEvaluationItem'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PromptRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_extraction_evaluation_item_prompt_run_id"
            ON "__mj"."GraphExtractionEvaluationItem" ("PromptRunID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Items
-- Item: vwGraphExtractionEvaluationItems
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Graph Extraction Evaluation Items
-----               SCHEMA:      __mj
-----               BASE TABLE:  GraphExtractionEvaluationItem
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwGraphExtractionEvaluationItems"
AS
SELECT
    g.*,
    MJGraphExtractionEvaluationRun_EvaluationRunID."CorpusName" AS "EvaluationRun",
    MJAIPromptRun_PromptRunID."RunName" AS "PromptRun"
FROM
    "__mj"."GraphExtractionEvaluationItem" AS g
LEFT OUTER JOIN
    "__mj"."GraphExtractionEvaluationRun" AS MJGraphExtractionEvaluationRun_EvaluationRunID
  ON
    "g"."EvaluationRunID" = MJGraphExtractionEvaluationRun_EvaluationRunID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptRun" AS MJAIPromptRun_PromptRunID
  ON
    "g"."PromptRunID" = MJAIPromptRun_PromptRunID."ID"
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwGraphExtractionEvaluationItems'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwGraphExtractionEvaluationItems'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwGraphExtractionEvaluationItems" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwGraphExtractionEvaluationItems" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwGraphExtractionEvaluationItems" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwGraphExtractionEvaluationItems" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Items
-- Item: spCreateGraphExtractionEvaluationItem
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR GraphExtractionEvaluationItem
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateGraphExtractionEvaluationItem'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateGraphExtractionEvaluationItem"(
    p_id UUID DEFAULT NULL,
    p_evaluationrunid UUID DEFAULT NULL,
    p_documentkey varchar(200) DEFAULT NULL,
    p_domain_clear boolean DEFAULT false,
    p_domain varchar(100) DEFAULT NULL,
    p_itemkind varchar(30) DEFAULT NULL,
    p_itemname varchar(500) DEFAULT NULL,
    p_itemtype varchar(100) DEFAULT NULL,
    p_targetitemname_clear boolean DEFAULT false,
    p_targetitemname varchar(500) DEFAULT NULL,
    p_outcome varchar(40) DEFAULT NULL,
    p_matchedname_clear boolean DEFAULT false,
    p_matchedname varchar(500) DEFAULT NULL,
    p_matchedtype_clear boolean DEFAULT false,
    p_matchedtype varchar(100) DEFAULT NULL,
    p_humanverdict_clear boolean DEFAULT false,
    p_humanverdict varchar(30) DEFAULT NULL,
    p_promptrunid_clear boolean DEFAULT false,
    p_promptrunid UUID DEFAULT NULL,
    p_details_clear boolean DEFAULT false,
    p_details TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphExtractionEvaluationItems" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."GraphExtractionEvaluationItem"
        (
            "ID",
            "EvaluationRunID",
                "DocumentKey",
                "Domain",
                "ItemKind",
                "ItemName",
                "ItemType",
                "TargetItemName",
                "Outcome",
                "MatchedName",
                "MatchedType",
                "HumanVerdict",
                "PromptRunID",
                "Details"
        )
    VALUES
        (
            v_new_id,
            p_evaluationrunid,
                p_documentkey,
                CASE WHEN p_domain_clear = true THEN NULL ELSE COALESCE(p_domain, NULL) END,
                p_itemkind,
                p_itemname,
                p_itemtype,
                CASE WHEN p_targetitemname_clear = true THEN NULL ELSE COALESCE(p_targetitemname, NULL) END,
                p_outcome,
                CASE WHEN p_matchedname_clear = true THEN NULL ELSE COALESCE(p_matchedname, NULL) END,
                CASE WHEN p_matchedtype_clear = true THEN NULL ELSE COALESCE(p_matchedtype, NULL) END,
                CASE WHEN p_humanverdict_clear = true THEN NULL ELSE COALESCE(p_humanverdict, NULL) END,
                CASE WHEN p_promptrunid_clear = true THEN NULL ELSE COALESCE(p_promptrunid, NULL) END,
                CASE WHEN p_details_clear = true THEN NULL ELSE COALESCE(p_details, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphExtractionEvaluationItems"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphExtractionEvaluationItem" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphExtractionEvaluationItem" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Items
-- Item: spUpdateGraphExtractionEvaluationItem
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR GraphExtractionEvaluationItem
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateGraphExtractionEvaluationItem'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateGraphExtractionEvaluationItem"(
    p_id UUID,
    p_evaluationrunid UUID DEFAULT NULL,
    p_documentkey varchar(200) DEFAULT NULL,
    p_domain_clear boolean DEFAULT false,
    p_domain varchar(100) DEFAULT NULL,
    p_itemkind varchar(30) DEFAULT NULL,
    p_itemname varchar(500) DEFAULT NULL,
    p_itemtype varchar(100) DEFAULT NULL,
    p_targetitemname_clear boolean DEFAULT false,
    p_targetitemname varchar(500) DEFAULT NULL,
    p_outcome varchar(40) DEFAULT NULL,
    p_matchedname_clear boolean DEFAULT false,
    p_matchedname varchar(500) DEFAULT NULL,
    p_matchedtype_clear boolean DEFAULT false,
    p_matchedtype varchar(100) DEFAULT NULL,
    p_humanverdict_clear boolean DEFAULT false,
    p_humanverdict varchar(30) DEFAULT NULL,
    p_promptrunid_clear boolean DEFAULT false,
    p_promptrunid UUID DEFAULT NULL,
    p_details_clear boolean DEFAULT false,
    p_details TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphExtractionEvaluationItems" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."GraphExtractionEvaluationItem"
    SET
        "EvaluationRunID" = COALESCE(p_evaluationrunid, "EvaluationRunID"),
        "DocumentKey" = COALESCE(p_documentkey, "DocumentKey"),
        "Domain" = CASE WHEN p_domain_clear = true THEN NULL ELSE COALESCE(p_domain, "Domain") END,
        "ItemKind" = COALESCE(p_itemkind, "ItemKind"),
        "ItemName" = COALESCE(p_itemname, "ItemName"),
        "ItemType" = COALESCE(p_itemtype, "ItemType"),
        "TargetItemName" = CASE WHEN p_targetitemname_clear = true THEN NULL ELSE COALESCE(p_targetitemname, "TargetItemName") END,
        "Outcome" = COALESCE(p_outcome, "Outcome"),
        "MatchedName" = CASE WHEN p_matchedname_clear = true THEN NULL ELSE COALESCE(p_matchedname, "MatchedName") END,
        "MatchedType" = CASE WHEN p_matchedtype_clear = true THEN NULL ELSE COALESCE(p_matchedtype, "MatchedType") END,
        "HumanVerdict" = CASE WHEN p_humanverdict_clear = true THEN NULL ELSE COALESCE(p_humanverdict, "HumanVerdict") END,
        "PromptRunID" = CASE WHEN p_promptrunid_clear = true THEN NULL ELSE COALESCE(p_promptrunid, "PromptRunID") END,
        "Details" = CASE WHEN p_details_clear = true THEN NULL ELSE COALESCE(p_details, "Details") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphExtractionEvaluationItems"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphExtractionEvaluationItem" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphExtractionEvaluationItem" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the GraphExtractionEvaluationItem table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_graph_extraction_evaluation_item"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_graph_extraction_evaluation_item" ON "__mj"."GraphExtractionEvaluationItem";

CREATE TRIGGER "trg_update_graph_extraction_evaluation_item"
BEFORE UPDATE ON "__mj"."GraphExtractionEvaluationItem"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_graph_extraction_evaluation_item"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Items
-- Item: spDeleteGraphExtractionEvaluationItem
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR GraphExtractionEvaluationItem
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteGraphExtractionEvaluationItem'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteGraphExtractionEvaluationItem"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."GraphExtractionEvaluationItem"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphExtractionEvaluationItem" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphExtractionEvaluationItem" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Runs
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphExtractionEvaluationRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'GraphID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_extraction_evaluation_run_graph_id"
            ON "__mj"."GraphExtractionEvaluationRun" ("GraphID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphExtractionEvaluationRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AIModelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_extraction_evaluation_run_ai_model_id"
            ON "__mj"."GraphExtractionEvaluationRun" ("AIModelID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphExtractionEvaluationRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AIConfigurationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_extraction_evaluation_run_ai_configurati"
            ON "__mj"."GraphExtractionEvaluationRun" ("AIConfigurationID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphExtractionEvaluationRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_extraction_evaluation_run_prompt_id"
            ON "__mj"."GraphExtractionEvaluationRun" ("PromptID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphExtractionEvaluationRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScheduledJobRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_extraction_evaluation_run_scheduled_job_"
            ON "__mj"."GraphExtractionEvaluationRun" ("ScheduledJobRunID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphExtractionEvaluationRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AuditRequestID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_extraction_evaluation_run_audit_request_"
            ON "__mj"."GraphExtractionEvaluationRun" ("AuditRequestID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Runs
-- Item: vwGraphExtractionEvaluationRuns
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Graph Extraction Evaluation Runs
-----               SCHEMA:      __mj
-----               BASE TABLE:  GraphExtractionEvaluationRun
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwGraphExtractionEvaluationRuns"
AS
SELECT
    g.*,
    MJGraph_GraphID."Name" AS "Graph",
    MJAIModel_AIModelID."Name" AS "AIModel",
    MJAIConfiguration_AIConfigurationID."Name" AS "AIConfiguration",
    MJAIPrompt_PromptID."Name" AS "Prompt",
    MJScheduledJobRun_ScheduledJobRunID."ScheduledJob" AS "ScheduledJobRun"
FROM
    "__mj"."GraphExtractionEvaluationRun" AS g
LEFT OUTER JOIN
    "__mj"."Graph" AS MJGraph_GraphID
  ON
    "g"."GraphID" = MJGraph_GraphID."ID"
LEFT OUTER JOIN
    "__mj"."AIModel" AS MJAIModel_AIModelID
  ON
    "g"."AIModelID" = MJAIModel_AIModelID."ID"
LEFT OUTER JOIN
    "__mj"."AIConfiguration" AS MJAIConfiguration_AIConfigurationID
  ON
    "g"."AIConfigurationID" = MJAIConfiguration_AIConfigurationID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_PromptID
  ON
    "g"."PromptID" = MJAIPrompt_PromptID."ID"
LEFT OUTER JOIN
    "__mj"."vwScheduledJobRuns" AS MJScheduledJobRun_ScheduledJobRunID
  ON
    "g"."ScheduledJobRunID" = MJScheduledJobRun_ScheduledJobRunID."ID"
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwGraphExtractionEvaluationRuns'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwGraphExtractionEvaluationRuns'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwGraphExtractionEvaluationRuns" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwGraphExtractionEvaluationRuns" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwGraphExtractionEvaluationRuns" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwGraphExtractionEvaluationRuns" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Runs
-- Item: spCreateGraphExtractionEvaluationRun
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR GraphExtractionEvaluationRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateGraphExtractionEvaluationRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateGraphExtractionEvaluationRun"(
    p_id UUID DEFAULT NULL,
    p_corpusname varchar(255) DEFAULT NULL,
    p_corpusversion varchar(50) DEFAULT NULL,
    p_scorerversion varchar(50) DEFAULT NULL,
    p_extractorname varchar(255) DEFAULT NULL,
    p_tier varchar(30) DEFAULT NULL,
    p_countstowardquality BOOLEAN DEFAULT NULL,
    p_graphid_clear boolean DEFAULT false,
    p_graphid UUID DEFAULT NULL,
    p_aimodelid_clear boolean DEFAULT false,
    p_aimodelid UUID DEFAULT NULL,
    p_aiconfigurationid_clear boolean DEFAULT false,
    p_aiconfigurationid UUID DEFAULT NULL,
    p_promptid_clear boolean DEFAULT false,
    p_promptid UUID DEFAULT NULL,
    p_prompthash varchar(64) DEFAULT NULL,
    p_effortlevel_clear boolean DEFAULT false,
    p_effortlevel int DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_auditrequestid_clear boolean DEFAULT false,
    p_auditrequestid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL,
    p_documentcount int DEFAULT NULL,
    p_modelcallcount int DEFAULT NULL,
    p_totalcostusd_clear boolean DEFAULT false,
    p_totalcostusd decimal(19, 8) DEFAULT NULL,
    p_costunknown BOOLEAN DEFAULT NULL,
    p_goldconceptcount int DEFAULT NULL,
    p_predictedconceptcount int DEFAULT NULL,
    p_matchedconceptcount int DEFAULT NULL,
    p_conceptprecision decimal(5, 4) DEFAULT NULL,
    p_conceptrecall decimal(5, 4) DEFAULT NULL,
    p_conceptf1 decimal(5, 4) DEFAULT NULL,
    p_goldedgecount int DEFAULT NULL,
    p_predictededgecount int DEFAULT NULL,
    p_matchededgecount int DEFAULT NULL,
    p_edgeprecision decimal(5, 4) DEFAULT NULL,
    p_edgerecall decimal(5, 4) DEFAULT NULL,
    p_edgef1 decimal(5, 4) DEFAULT NULL,
    p_namematchedtypedifferscount int DEFAULT NULL,
    p_judgedsamplesize_clear boolean DEFAULT false,
    p_judgedsamplesize int DEFAULT NULL,
    p_judgedprecision_clear boolean DEFAULT false,
    p_judgedprecision decimal(5, 4) DEFAULT NULL,
    p_humanjudgedprecision_clear boolean DEFAULT false,
    p_humanjudgedprecision decimal(5, 4) DEFAULT NULL,
    p_humanjudgeagreement_clear boolean DEFAULT false,
    p_humanjudgeagreement decimal(5, 4) DEFAULT NULL,
    p_judgedhumanverified BOOLEAN DEFAULT NULL,
    p_details_clear boolean DEFAULT false,
    p_details TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphExtractionEvaluationRuns" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."GraphExtractionEvaluationRun"
        (
            "ID",
            "CorpusName",
                "CorpusVersion",
                "ScorerVersion",
                "ExtractorName",
                "Tier",
                "CountsTowardQuality",
                "GraphID",
                "AIModelID",
                "AIConfigurationID",
                "PromptID",
                "PromptHash",
                "EffortLevel",
                "ScheduledJobRunID",
                "AuditRequestID",
                "Status",
                "StartedAt",
                "CompletedAt",
                "DocumentCount",
                "ModelCallCount",
                "TotalCostUSD",
                "CostUnknown",
                "GoldConceptCount",
                "PredictedConceptCount",
                "MatchedConceptCount",
                "ConceptPrecision",
                "ConceptRecall",
                "ConceptF1",
                "GoldEdgeCount",
                "PredictedEdgeCount",
                "MatchedEdgeCount",
                "EdgePrecision",
                "EdgeRecall",
                "EdgeF1",
                "NameMatchedTypeDiffersCount",
                "JudgedSampleSize",
                "JudgedPrecision",
                "HumanJudgedPrecision",
                "HumanJudgeAgreement",
                "JudgedHumanVerified",
                "Details",
                "ErrorMessage"
        )
    VALUES
        (
            v_new_id,
            p_corpusname,
                p_corpusversion,
                p_scorerversion,
                p_extractorname,
                COALESCE(p_tier, 'Strong'),
                COALESCE(p_countstowardquality, TRUE),
                CASE WHEN p_graphid_clear = true THEN NULL ELSE COALESCE(p_graphid, NULL) END,
                CASE WHEN p_aimodelid_clear = true THEN NULL ELSE COALESCE(p_aimodelid, NULL) END,
                CASE WHEN p_aiconfigurationid_clear = true THEN NULL ELSE COALESCE(p_aiconfigurationid, NULL) END,
                CASE WHEN p_promptid_clear = true THEN NULL ELSE COALESCE(p_promptid, NULL) END,
                p_prompthash,
                CASE WHEN p_effortlevel_clear = true THEN NULL ELSE COALESCE(p_effortlevel, NULL) END,
                CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, NULL) END,
                CASE WHEN p_auditrequestid_clear = true THEN NULL ELSE COALESCE(p_auditrequestid, NULL) END,
                COALESCE(p_status, 'Running'),
                COALESCE(p_startedat, NOW() AT TIME ZONE 'UTC'),
                CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, NULL) END,
                COALESCE(p_documentcount, 0),
                COALESCE(p_modelcallcount, 0),
                CASE WHEN p_totalcostusd_clear = true THEN NULL ELSE COALESCE(p_totalcostusd, NULL) END,
                COALESCE(p_costunknown, FALSE),
                COALESCE(p_goldconceptcount, 0),
                COALESCE(p_predictedconceptcount, 0),
                COALESCE(p_matchedconceptcount, 0),
                COALESCE(p_conceptprecision, 0),
                COALESCE(p_conceptrecall, 0),
                COALESCE(p_conceptf1, 0),
                COALESCE(p_goldedgecount, 0),
                COALESCE(p_predictededgecount, 0),
                COALESCE(p_matchededgecount, 0),
                COALESCE(p_edgeprecision, 0),
                COALESCE(p_edgerecall, 0),
                COALESCE(p_edgef1, 0),
                COALESCE(p_namematchedtypedifferscount, 0),
                CASE WHEN p_judgedsamplesize_clear = true THEN NULL ELSE COALESCE(p_judgedsamplesize, NULL) END,
                CASE WHEN p_judgedprecision_clear = true THEN NULL ELSE COALESCE(p_judgedprecision, NULL) END,
                CASE WHEN p_humanjudgedprecision_clear = true THEN NULL ELSE COALESCE(p_humanjudgedprecision, NULL) END,
                CASE WHEN p_humanjudgeagreement_clear = true THEN NULL ELSE COALESCE(p_humanjudgeagreement, NULL) END,
                COALESCE(p_judgedhumanverified, FALSE),
                CASE WHEN p_details_clear = true THEN NULL ELSE COALESCE(p_details, NULL) END,
                CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphExtractionEvaluationRuns"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphExtractionEvaluationRun" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphExtractionEvaluationRun" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Runs
-- Item: spUpdateGraphExtractionEvaluationRun
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR GraphExtractionEvaluationRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateGraphExtractionEvaluationRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateGraphExtractionEvaluationRun"(
    p_id UUID,
    p_corpusname varchar(255) DEFAULT NULL,
    p_corpusversion varchar(50) DEFAULT NULL,
    p_scorerversion varchar(50) DEFAULT NULL,
    p_extractorname varchar(255) DEFAULT NULL,
    p_tier varchar(30) DEFAULT NULL,
    p_countstowardquality BOOLEAN DEFAULT NULL,
    p_graphid_clear boolean DEFAULT false,
    p_graphid UUID DEFAULT NULL,
    p_aimodelid_clear boolean DEFAULT false,
    p_aimodelid UUID DEFAULT NULL,
    p_aiconfigurationid_clear boolean DEFAULT false,
    p_aiconfigurationid UUID DEFAULT NULL,
    p_promptid_clear boolean DEFAULT false,
    p_promptid UUID DEFAULT NULL,
    p_prompthash varchar(64) DEFAULT NULL,
    p_effortlevel_clear boolean DEFAULT false,
    p_effortlevel int DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_auditrequestid_clear boolean DEFAULT false,
    p_auditrequestid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL,
    p_documentcount int DEFAULT NULL,
    p_modelcallcount int DEFAULT NULL,
    p_totalcostusd_clear boolean DEFAULT false,
    p_totalcostusd decimal(19, 8) DEFAULT NULL,
    p_costunknown BOOLEAN DEFAULT NULL,
    p_goldconceptcount int DEFAULT NULL,
    p_predictedconceptcount int DEFAULT NULL,
    p_matchedconceptcount int DEFAULT NULL,
    p_conceptprecision decimal(5, 4) DEFAULT NULL,
    p_conceptrecall decimal(5, 4) DEFAULT NULL,
    p_conceptf1 decimal(5, 4) DEFAULT NULL,
    p_goldedgecount int DEFAULT NULL,
    p_predictededgecount int DEFAULT NULL,
    p_matchededgecount int DEFAULT NULL,
    p_edgeprecision decimal(5, 4) DEFAULT NULL,
    p_edgerecall decimal(5, 4) DEFAULT NULL,
    p_edgef1 decimal(5, 4) DEFAULT NULL,
    p_namematchedtypedifferscount int DEFAULT NULL,
    p_judgedsamplesize_clear boolean DEFAULT false,
    p_judgedsamplesize int DEFAULT NULL,
    p_judgedprecision_clear boolean DEFAULT false,
    p_judgedprecision decimal(5, 4) DEFAULT NULL,
    p_humanjudgedprecision_clear boolean DEFAULT false,
    p_humanjudgedprecision decimal(5, 4) DEFAULT NULL,
    p_humanjudgeagreement_clear boolean DEFAULT false,
    p_humanjudgeagreement decimal(5, 4) DEFAULT NULL,
    p_judgedhumanverified BOOLEAN DEFAULT NULL,
    p_details_clear boolean DEFAULT false,
    p_details TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphExtractionEvaluationRuns" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."GraphExtractionEvaluationRun"
    SET
        "CorpusName" = COALESCE(p_corpusname, "CorpusName"),
        "CorpusVersion" = COALESCE(p_corpusversion, "CorpusVersion"),
        "ScorerVersion" = COALESCE(p_scorerversion, "ScorerVersion"),
        "ExtractorName" = COALESCE(p_extractorname, "ExtractorName"),
        "Tier" = COALESCE(p_tier, "Tier"),
        "CountsTowardQuality" = COALESCE(p_countstowardquality, "CountsTowardQuality"),
        "GraphID" = CASE WHEN p_graphid_clear = true THEN NULL ELSE COALESCE(p_graphid, "GraphID") END,
        "AIModelID" = CASE WHEN p_aimodelid_clear = true THEN NULL ELSE COALESCE(p_aimodelid, "AIModelID") END,
        "AIConfigurationID" = CASE WHEN p_aiconfigurationid_clear = true THEN NULL ELSE COALESCE(p_aiconfigurationid, "AIConfigurationID") END,
        "PromptID" = CASE WHEN p_promptid_clear = true THEN NULL ELSE COALESCE(p_promptid, "PromptID") END,
        "PromptHash" = COALESCE(p_prompthash, "PromptHash"),
        "EffortLevel" = CASE WHEN p_effortlevel_clear = true THEN NULL ELSE COALESCE(p_effortlevel, "EffortLevel") END,
        "ScheduledJobRunID" = CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, "ScheduledJobRunID") END,
        "AuditRequestID" = CASE WHEN p_auditrequestid_clear = true THEN NULL ELSE COALESCE(p_auditrequestid, "AuditRequestID") END,
        "Status" = COALESCE(p_status, "Status"),
        "StartedAt" = COALESCE(p_startedat, "StartedAt"),
        "CompletedAt" = CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, "CompletedAt") END,
        "DocumentCount" = COALESCE(p_documentcount, "DocumentCount"),
        "ModelCallCount" = COALESCE(p_modelcallcount, "ModelCallCount"),
        "TotalCostUSD" = CASE WHEN p_totalcostusd_clear = true THEN NULL ELSE COALESCE(p_totalcostusd, "TotalCostUSD") END,
        "CostUnknown" = COALESCE(p_costunknown, "CostUnknown"),
        "GoldConceptCount" = COALESCE(p_goldconceptcount, "GoldConceptCount"),
        "PredictedConceptCount" = COALESCE(p_predictedconceptcount, "PredictedConceptCount"),
        "MatchedConceptCount" = COALESCE(p_matchedconceptcount, "MatchedConceptCount"),
        "ConceptPrecision" = COALESCE(p_conceptprecision, "ConceptPrecision"),
        "ConceptRecall" = COALESCE(p_conceptrecall, "ConceptRecall"),
        "ConceptF1" = COALESCE(p_conceptf1, "ConceptF1"),
        "GoldEdgeCount" = COALESCE(p_goldedgecount, "GoldEdgeCount"),
        "PredictedEdgeCount" = COALESCE(p_predictededgecount, "PredictedEdgeCount"),
        "MatchedEdgeCount" = COALESCE(p_matchededgecount, "MatchedEdgeCount"),
        "EdgePrecision" = COALESCE(p_edgeprecision, "EdgePrecision"),
        "EdgeRecall" = COALESCE(p_edgerecall, "EdgeRecall"),
        "EdgeF1" = COALESCE(p_edgef1, "EdgeF1"),
        "NameMatchedTypeDiffersCount" = COALESCE(p_namematchedtypedifferscount, "NameMatchedTypeDiffersCount"),
        "JudgedSampleSize" = CASE WHEN p_judgedsamplesize_clear = true THEN NULL ELSE COALESCE(p_judgedsamplesize, "JudgedSampleSize") END,
        "JudgedPrecision" = CASE WHEN p_judgedprecision_clear = true THEN NULL ELSE COALESCE(p_judgedprecision, "JudgedPrecision") END,
        "HumanJudgedPrecision" = CASE WHEN p_humanjudgedprecision_clear = true THEN NULL ELSE COALESCE(p_humanjudgedprecision, "HumanJudgedPrecision") END,
        "HumanJudgeAgreement" = CASE WHEN p_humanjudgeagreement_clear = true THEN NULL ELSE COALESCE(p_humanjudgeagreement, "HumanJudgeAgreement") END,
        "JudgedHumanVerified" = COALESCE(p_judgedhumanverified, "JudgedHumanVerified"),
        "Details" = CASE WHEN p_details_clear = true THEN NULL ELSE COALESCE(p_details, "Details") END,
        "ErrorMessage" = CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, "ErrorMessage") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphExtractionEvaluationRuns"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphExtractionEvaluationRun" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphExtractionEvaluationRun" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the GraphExtractionEvaluationRun table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_graph_extraction_evaluation_run"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_graph_extraction_evaluation_run" ON "__mj"."GraphExtractionEvaluationRun";

CREATE TRIGGER "trg_update_graph_extraction_evaluation_run"
BEFORE UPDATE ON "__mj"."GraphExtractionEvaluationRun"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_graph_extraction_evaluation_run"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Extraction Evaluation Runs
-- Item: spDeleteGraphExtractionEvaluationRun
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR GraphExtractionEvaluationRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteGraphExtractionEvaluationRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteGraphExtractionEvaluationRun"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."GraphExtractionEvaluationRun"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphExtractionEvaluationRun" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphExtractionEvaluationRun" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Trigger Events
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTriggerEvent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'MetricTriggerID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_event_metric_trigger_id"
            ON "__mj"."GraphMetricTriggerEvent" ("MetricTriggerID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTriggerEvent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'GraphID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_event_graph_id"
            ON "__mj"."GraphMetricTriggerEvent" ("GraphID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTriggerEvent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'QueryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_event_query_id"
            ON "__mj"."GraphMetricTriggerEvent" ("QueryID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTriggerEvent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScheduledJobRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_event_scheduled_job_run_i"
            ON "__mj"."GraphMetricTriggerEvent" ("ScheduledJobRunID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTriggerEvent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AcknowledgedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_event_acknowledged_by_use"
            ON "__mj"."GraphMetricTriggerEvent" ("AcknowledgedByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Trigger Events
-- Item: vwGraphMetricTriggerEvents
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Graph Metric Trigger Events
-----               SCHEMA:      __mj
-----               BASE TABLE:  GraphMetricTriggerEvent
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwGraphMetricTriggerEvents"
AS
SELECT
    g.*,
    MJGraphMetricTrigger_MetricTriggerID."Name" AS "MetricTrigger",
    MJGraph_GraphID."Name" AS "Graph",
    MJQuery_QueryID."Name" AS "Query",
    MJScheduledJobRun_ScheduledJobRunID."ScheduledJob" AS "ScheduledJobRun",
    MJUser_AcknowledgedByUserID."Name" AS "AcknowledgedByUser"
FROM
    "__mj"."GraphMetricTriggerEvent" AS g
LEFT OUTER JOIN
    "__mj"."GraphMetricTrigger" AS MJGraphMetricTrigger_MetricTriggerID
  ON
    "g"."MetricTriggerID" = MJGraphMetricTrigger_MetricTriggerID."ID"
LEFT OUTER JOIN
    "__mj"."Graph" AS MJGraph_GraphID
  ON
    "g"."GraphID" = MJGraph_GraphID."ID"
LEFT OUTER JOIN
    "__mj"."Query" AS MJQuery_QueryID
  ON
    "g"."QueryID" = MJQuery_QueryID."ID"
LEFT OUTER JOIN
    "__mj"."vwScheduledJobRuns" AS MJScheduledJobRun_ScheduledJobRunID
  ON
    "g"."ScheduledJobRunID" = MJScheduledJobRun_ScheduledJobRunID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_AcknowledgedByUserID
  ON
    "g"."AcknowledgedByUserID" = MJUser_AcknowledgedByUserID."ID"
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwGraphMetricTriggerEvents'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwGraphMetricTriggerEvents'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwGraphMetricTriggerEvents" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwGraphMetricTriggerEvents" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwGraphMetricTriggerEvents" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwGraphMetricTriggerEvents" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Trigger Events
-- Item: spCreateGraphMetricTriggerEvent
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR GraphMetricTriggerEvent
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateGraphMetricTriggerEvent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateGraphMetricTriggerEvent"(
    p_id UUID DEFAULT NULL,
    p_metrictriggerid UUID DEFAULT NULL,
    p_graphid UUID DEFAULT NULL,
    p_queryid_clear boolean DEFAULT false,
    p_queryid UUID DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_eventtype varchar(20) DEFAULT NULL,
    p_measuredvalue_clear boolean DEFAULT false,
    p_measuredvalue decimal(28, 6) DEFAULT NULL,
    p_thresholdvalue decimal(28, 6) DEFAULT NULL,
    p_upperthresholdvalue_clear boolean DEFAULT false,
    p_upperthresholdvalue decimal(28, 6) DEFAULT NULL,
    p_comparisonoperator varchar(30) DEFAULT NULL,
    p_severity varchar(20) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_acknowledgedbyuserid_clear boolean DEFAULT false,
    p_acknowledgedbyuserid UUID DEFAULT NULL,
    p_acknowledgedat_clear boolean DEFAULT false,
    p_acknowledgedat TIMESTAMPTZ DEFAULT NULL,
    p_details_clear boolean DEFAULT false,
    p_details TEXT DEFAULT NULL,
    p_triggeredat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphMetricTriggerEvents" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."GraphMetricTriggerEvent"
        (
            "ID",
            "MetricTriggerID",
                "GraphID",
                "QueryID",
                "ScheduledJobRunID",
                "EventType",
                "MeasuredValue",
                "ThresholdValue",
                "UpperThresholdValue",
                "ComparisonOperator",
                "Severity",
                "Status",
                "AcknowledgedByUserID",
                "AcknowledgedAt",
                "Details",
                "TriggeredAt"
        )
    VALUES
        (
            v_new_id,
            p_metrictriggerid,
                p_graphid,
                CASE WHEN p_queryid_clear = true THEN NULL ELSE COALESCE(p_queryid, NULL) END,
                CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, NULL) END,
                p_eventtype,
                CASE WHEN p_measuredvalue_clear = true THEN NULL ELSE COALESCE(p_measuredvalue, NULL) END,
                p_thresholdvalue,
                CASE WHEN p_upperthresholdvalue_clear = true THEN NULL ELSE COALESCE(p_upperthresholdvalue, NULL) END,
                p_comparisonoperator,
                p_severity,
                COALESCE(p_status, 'Open'),
                CASE WHEN p_acknowledgedbyuserid_clear = true THEN NULL ELSE COALESCE(p_acknowledgedbyuserid, NULL) END,
                CASE WHEN p_acknowledgedat_clear = true THEN NULL ELSE COALESCE(p_acknowledgedat, NULL) END,
                CASE WHEN p_details_clear = true THEN NULL ELSE COALESCE(p_details, NULL) END,
                COALESCE(p_triggeredat, NOW() AT TIME ZONE 'UTC')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphMetricTriggerEvents"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphMetricTriggerEvent" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphMetricTriggerEvent" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Trigger Events
-- Item: spUpdateGraphMetricTriggerEvent
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR GraphMetricTriggerEvent
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateGraphMetricTriggerEvent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateGraphMetricTriggerEvent"(
    p_id UUID,
    p_metrictriggerid UUID DEFAULT NULL,
    p_graphid UUID DEFAULT NULL,
    p_queryid_clear boolean DEFAULT false,
    p_queryid UUID DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_eventtype varchar(20) DEFAULT NULL,
    p_measuredvalue_clear boolean DEFAULT false,
    p_measuredvalue decimal(28, 6) DEFAULT NULL,
    p_thresholdvalue decimal(28, 6) DEFAULT NULL,
    p_upperthresholdvalue_clear boolean DEFAULT false,
    p_upperthresholdvalue decimal(28, 6) DEFAULT NULL,
    p_comparisonoperator varchar(30) DEFAULT NULL,
    p_severity varchar(20) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_acknowledgedbyuserid_clear boolean DEFAULT false,
    p_acknowledgedbyuserid UUID DEFAULT NULL,
    p_acknowledgedat_clear boolean DEFAULT false,
    p_acknowledgedat TIMESTAMPTZ DEFAULT NULL,
    p_details_clear boolean DEFAULT false,
    p_details TEXT DEFAULT NULL,
    p_triggeredat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphMetricTriggerEvents" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."GraphMetricTriggerEvent"
    SET
        "MetricTriggerID" = COALESCE(p_metrictriggerid, "MetricTriggerID"),
        "GraphID" = COALESCE(p_graphid, "GraphID"),
        "QueryID" = CASE WHEN p_queryid_clear = true THEN NULL ELSE COALESCE(p_queryid, "QueryID") END,
        "ScheduledJobRunID" = CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, "ScheduledJobRunID") END,
        "EventType" = COALESCE(p_eventtype, "EventType"),
        "MeasuredValue" = CASE WHEN p_measuredvalue_clear = true THEN NULL ELSE COALESCE(p_measuredvalue, "MeasuredValue") END,
        "ThresholdValue" = COALESCE(p_thresholdvalue, "ThresholdValue"),
        "UpperThresholdValue" = CASE WHEN p_upperthresholdvalue_clear = true THEN NULL ELSE COALESCE(p_upperthresholdvalue, "UpperThresholdValue") END,
        "ComparisonOperator" = COALESCE(p_comparisonoperator, "ComparisonOperator"),
        "Severity" = COALESCE(p_severity, "Severity"),
        "Status" = COALESCE(p_status, "Status"),
        "AcknowledgedByUserID" = CASE WHEN p_acknowledgedbyuserid_clear = true THEN NULL ELSE COALESCE(p_acknowledgedbyuserid, "AcknowledgedByUserID") END,
        "AcknowledgedAt" = CASE WHEN p_acknowledgedat_clear = true THEN NULL ELSE COALESCE(p_acknowledgedat, "AcknowledgedAt") END,
        "Details" = CASE WHEN p_details_clear = true THEN NULL ELSE COALESCE(p_details, "Details") END,
        "TriggeredAt" = COALESCE(p_triggeredat, "TriggeredAt"),
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphMetricTriggerEvents"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphMetricTriggerEvent" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphMetricTriggerEvent" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the GraphMetricTriggerEvent table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_graph_metric_trigger_event"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_graph_metric_trigger_event" ON "__mj"."GraphMetricTriggerEvent";

CREATE TRIGGER "trg_update_graph_metric_trigger_event"
BEFORE UPDATE ON "__mj"."GraphMetricTriggerEvent"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_graph_metric_trigger_event"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Trigger Events
-- Item: spDeleteGraphMetricTriggerEvent
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR GraphMetricTriggerEvent
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteGraphMetricTriggerEvent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteGraphMetricTriggerEvent"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."GraphMetricTriggerEvent"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphMetricTriggerEvent" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphMetricTriggerEvent" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Triggers
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTrigger'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'GraphID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_graph_id"
            ON "__mj"."GraphMetricTrigger" ("GraphID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTrigger'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'GraphConceptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_graph_concept_id"
            ON "__mj"."GraphMetricTrigger" ("GraphConceptID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTrigger'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'QueryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_query_id"
            ON "__mj"."GraphMetricTrigger" ("QueryID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTrigger'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RunAsUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_run_as_user_id"
            ON "__mj"."GraphMetricTrigger" ("RunAsUserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTrigger'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ActionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_action_id"
            ON "__mj"."GraphMetricTrigger" ("ActionID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTrigger'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'NotifyUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_notify_user_id"
            ON "__mj"."GraphMetricTrigger" ("NotifyUserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphMetricTrigger'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'NotifyRoleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_metric_trigger_notify_role_id"
            ON "__mj"."GraphMetricTrigger" ("NotifyRoleID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Triggers
-- Item: vwGraphMetricTriggers
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Graph Metric Triggers
-----               SCHEMA:      __mj
-----               BASE TABLE:  GraphMetricTrigger
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwGraphMetricTriggers"
AS
SELECT
    g.*,
    MJGraph_GraphID."Name" AS "Graph",
    MJGraphConcept_GraphConceptID."Name" AS "GraphConcept",
    MJQuery_QueryID."Name" AS "Query",
    MJUser_RunAsUserID."Name" AS "RunAsUser",
    MJAction_ActionID."Name" AS "Action",
    MJUser_NotifyUserID."Name" AS "NotifyUser",
    MJRole_NotifyRoleID."Name" AS "NotifyRole"
FROM
    "__mj"."GraphMetricTrigger" AS g
LEFT OUTER JOIN
    "__mj"."Graph" AS MJGraph_GraphID
  ON
    "g"."GraphID" = MJGraph_GraphID."ID"
LEFT OUTER JOIN
    "__mj"."GraphConcept" AS MJGraphConcept_GraphConceptID
  ON
    "g"."GraphConceptID" = MJGraphConcept_GraphConceptID."ID"
LEFT OUTER JOIN
    "__mj"."Query" AS MJQuery_QueryID
  ON
    "g"."QueryID" = MJQuery_QueryID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_RunAsUserID
  ON
    "g"."RunAsUserID" = MJUser_RunAsUserID."ID"
LEFT OUTER JOIN
    "__mj"."Action" AS MJAction_ActionID
  ON
    "g"."ActionID" = MJAction_ActionID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_NotifyUserID
  ON
    "g"."NotifyUserID" = MJUser_NotifyUserID."ID"
LEFT OUTER JOIN
    "__mj"."Role" AS MJRole_NotifyRoleID
  ON
    "g"."NotifyRoleID" = MJRole_NotifyRoleID."ID"
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwGraphMetricTriggers'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwGraphMetricTriggers'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwGraphMetricTriggers" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwGraphMetricTriggers" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwGraphMetricTriggers" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwGraphMetricTriggers" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Triggers
-- Item: spCreateGraphMetricTrigger
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR GraphMetricTrigger
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateGraphMetricTrigger'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateGraphMetricTrigger"(
    p_id UUID DEFAULT NULL,
    p_graphid UUID DEFAULT NULL,
    p_graphconceptid UUID DEFAULT NULL,
    p_queryid_clear boolean DEFAULT false,
    p_queryid UUID DEFAULT NULL,
    p_runasuserid UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_valuefieldname varchar(255) DEFAULT NULL,
    p_comparisonoperator varchar(30) DEFAULT NULL,
    p_thresholdvalue decimal(28, 6) DEFAULT NULL,
    p_upperthresholdvalue_clear boolean DEFAULT false,
    p_upperthresholdvalue decimal(28, 6) DEFAULT NULL,
    p_severity varchar(20) DEFAULT NULL,
    p_cooldownminutes int DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL,
    p_actionid_clear boolean DEFAULT false,
    p_actionid UUID DEFAULT NULL,
    p_notifyuserid_clear boolean DEFAULT false,
    p_notifyuserid UUID DEFAULT NULL,
    p_notifyroleid_clear boolean DEFAULT false,
    p_notifyroleid UUID DEFAULT NULL,
    p_queryparameters_clear boolean DEFAULT false,
    p_queryparameters TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphMetricTriggers" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."GraphMetricTrigger"
        (
            "ID",
            "GraphID",
                "GraphConceptID",
                "QueryID",
                "RunAsUserID",
                "Name",
                "Description",
                "ValueFieldName",
                "ComparisonOperator",
                "ThresholdValue",
                "UpperThresholdValue",
                "Severity",
                "CooldownMinutes",
                "IsActive",
                "ActionID",
                "NotifyUserID",
                "NotifyRoleID",
                "QueryParameters"
        )
    VALUES
        (
            v_new_id,
            p_graphid,
                p_graphconceptid,
                CASE WHEN p_queryid_clear = true THEN NULL ELSE COALESCE(p_queryid, NULL) END,
                p_runasuserid,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_valuefieldname,
                p_comparisonoperator,
                p_thresholdvalue,
                CASE WHEN p_upperthresholdvalue_clear = true THEN NULL ELSE COALESCE(p_upperthresholdvalue, NULL) END,
                COALESCE(p_severity, 'Warning'),
                COALESCE(p_cooldownminutes, 60),
                COALESCE(p_isactive, TRUE),
                CASE WHEN p_actionid_clear = true THEN NULL ELSE COALESCE(p_actionid, NULL) END,
                CASE WHEN p_notifyuserid_clear = true THEN NULL ELSE COALESCE(p_notifyuserid, NULL) END,
                CASE WHEN p_notifyroleid_clear = true THEN NULL ELSE COALESCE(p_notifyroleid, NULL) END,
                CASE WHEN p_queryparameters_clear = true THEN NULL ELSE COALESCE(p_queryparameters, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphMetricTriggers"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphMetricTrigger" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphMetricTrigger" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Triggers
-- Item: spUpdateGraphMetricTrigger
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR GraphMetricTrigger
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateGraphMetricTrigger'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateGraphMetricTrigger"(
    p_id UUID,
    p_graphid UUID DEFAULT NULL,
    p_graphconceptid UUID DEFAULT NULL,
    p_queryid_clear boolean DEFAULT false,
    p_queryid UUID DEFAULT NULL,
    p_runasuserid UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_valuefieldname varchar(255) DEFAULT NULL,
    p_comparisonoperator varchar(30) DEFAULT NULL,
    p_thresholdvalue decimal(28, 6) DEFAULT NULL,
    p_upperthresholdvalue_clear boolean DEFAULT false,
    p_upperthresholdvalue decimal(28, 6) DEFAULT NULL,
    p_severity varchar(20) DEFAULT NULL,
    p_cooldownminutes int DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL,
    p_actionid_clear boolean DEFAULT false,
    p_actionid UUID DEFAULT NULL,
    p_notifyuserid_clear boolean DEFAULT false,
    p_notifyuserid UUID DEFAULT NULL,
    p_notifyroleid_clear boolean DEFAULT false,
    p_notifyroleid UUID DEFAULT NULL,
    p_queryparameters_clear boolean DEFAULT false,
    p_queryparameters TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphMetricTriggers" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."GraphMetricTrigger"
    SET
        "GraphID" = COALESCE(p_graphid, "GraphID"),
        "GraphConceptID" = COALESCE(p_graphconceptid, "GraphConceptID"),
        "QueryID" = CASE WHEN p_queryid_clear = true THEN NULL ELSE COALESCE(p_queryid, "QueryID") END,
        "RunAsUserID" = COALESCE(p_runasuserid, "RunAsUserID"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "ValueFieldName" = COALESCE(p_valuefieldname, "ValueFieldName"),
        "ComparisonOperator" = COALESCE(p_comparisonoperator, "ComparisonOperator"),
        "ThresholdValue" = COALESCE(p_thresholdvalue, "ThresholdValue"),
        "UpperThresholdValue" = CASE WHEN p_upperthresholdvalue_clear = true THEN NULL ELSE COALESCE(p_upperthresholdvalue, "UpperThresholdValue") END,
        "Severity" = COALESCE(p_severity, "Severity"),
        "CooldownMinutes" = COALESCE(p_cooldownminutes, "CooldownMinutes"),
        "IsActive" = COALESCE(p_isactive, "IsActive"),
        "ActionID" = CASE WHEN p_actionid_clear = true THEN NULL ELSE COALESCE(p_actionid, "ActionID") END,
        "NotifyUserID" = CASE WHEN p_notifyuserid_clear = true THEN NULL ELSE COALESCE(p_notifyuserid, "NotifyUserID") END,
        "NotifyRoleID" = CASE WHEN p_notifyroleid_clear = true THEN NULL ELSE COALESCE(p_notifyroleid, "NotifyRoleID") END,
        "QueryParameters" = CASE WHEN p_queryparameters_clear = true THEN NULL ELSE COALESCE(p_queryparameters, "QueryParameters") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphMetricTriggers"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphMetricTrigger" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphMetricTrigger" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the GraphMetricTrigger table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_graph_metric_trigger"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_graph_metric_trigger" ON "__mj"."GraphMetricTrigger";

CREATE TRIGGER "trg_update_graph_metric_trigger"
BEFORE UPDATE ON "__mj"."GraphMetricTrigger"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_graph_metric_trigger"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Metric Triggers
-- Item: spDeleteGraphMetricTrigger
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR GraphMetricTrigger
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteGraphMetricTrigger'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteGraphMetricTrigger"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."GraphMetricTrigger"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphMetricTrigger" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphMetricTrigger" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Measures
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphScorecardMeasure'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScorecardRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_scorecard_measure_scorecard_run_id"
            ON "__mj"."GraphScorecardMeasure" ("ScorecardRunID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Measures
-- Item: vwGraphScorecardMeasures
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Graph Scorecard Measures
-----               SCHEMA:      __mj
-----               BASE TABLE:  GraphScorecardMeasure
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwGraphScorecardMeasures"
AS
SELECT
    g.*
FROM
    "__mj"."GraphScorecardMeasure" AS g
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwGraphScorecardMeasures'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwGraphScorecardMeasures'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwGraphScorecardMeasures" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwGraphScorecardMeasures" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwGraphScorecardMeasures" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwGraphScorecardMeasures" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Measures
-- Item: spCreateGraphScorecardMeasure
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR GraphScorecardMeasure
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateGraphScorecardMeasure'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateGraphScorecardMeasure"(
    p_id UUID DEFAULT NULL,
    p_scorecardrunid UUID DEFAULT NULL,
    p_measurename varchar(150) DEFAULT NULL,
    p_measuregroup varchar(100) DEFAULT NULL,
    p_unit_clear boolean DEFAULT false,
    p_unit varchar(50) DEFAULT NULL,
    p_measuredvalue_clear boolean DEFAULT false,
    p_measuredvalue decimal(28, 6) DEFAULT NULL,
    p_targetvalue_clear boolean DEFAULT false,
    p_targetvalue decimal(28, 6) DEFAULT NULL,
    p_targetoperator_clear boolean DEFAULT false,
    p_targetoperator varchar(30) DEFAULT NULL,
    p_targetmet_clear boolean DEFAULT false,
    p_targetmet BOOLEAN DEFAULT NULL,
    p_holdsmerge BOOLEAN DEFAULT NULL,
    p_samplesize_clear boolean DEFAULT false,
    p_samplesize int DEFAULT NULL,
    p_details_clear boolean DEFAULT false,
    p_details TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphScorecardMeasures" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."GraphScorecardMeasure"
        (
            "ID",
            "ScorecardRunID",
                "MeasureName",
                "MeasureGroup",
                "Unit",
                "MeasuredValue",
                "TargetValue",
                "TargetOperator",
                "TargetMet",
                "HoldsMerge",
                "SampleSize",
                "Details"
        )
    VALUES
        (
            v_new_id,
            p_scorecardrunid,
                p_measurename,
                COALESCE(p_measuregroup, 'Overall'),
                CASE WHEN p_unit_clear = true THEN NULL ELSE COALESCE(p_unit, NULL) END,
                CASE WHEN p_measuredvalue_clear = true THEN NULL ELSE COALESCE(p_measuredvalue, NULL) END,
                CASE WHEN p_targetvalue_clear = true THEN NULL ELSE COALESCE(p_targetvalue, NULL) END,
                CASE WHEN p_targetoperator_clear = true THEN NULL ELSE COALESCE(p_targetoperator, NULL) END,
                CASE WHEN p_targetmet_clear = true THEN NULL ELSE COALESCE(p_targetmet, NULL) END,
                COALESCE(p_holdsmerge, FALSE),
                CASE WHEN p_samplesize_clear = true THEN NULL ELSE COALESCE(p_samplesize, NULL) END,
                CASE WHEN p_details_clear = true THEN NULL ELSE COALESCE(p_details, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphScorecardMeasures"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphScorecardMeasure" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphScorecardMeasure" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Measures
-- Item: spUpdateGraphScorecardMeasure
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR GraphScorecardMeasure
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateGraphScorecardMeasure'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateGraphScorecardMeasure"(
    p_id UUID,
    p_scorecardrunid UUID DEFAULT NULL,
    p_measurename varchar(150) DEFAULT NULL,
    p_measuregroup varchar(100) DEFAULT NULL,
    p_unit_clear boolean DEFAULT false,
    p_unit varchar(50) DEFAULT NULL,
    p_measuredvalue_clear boolean DEFAULT false,
    p_measuredvalue decimal(28, 6) DEFAULT NULL,
    p_targetvalue_clear boolean DEFAULT false,
    p_targetvalue decimal(28, 6) DEFAULT NULL,
    p_targetoperator_clear boolean DEFAULT false,
    p_targetoperator varchar(30) DEFAULT NULL,
    p_targetmet_clear boolean DEFAULT false,
    p_targetmet BOOLEAN DEFAULT NULL,
    p_holdsmerge BOOLEAN DEFAULT NULL,
    p_samplesize_clear boolean DEFAULT false,
    p_samplesize int DEFAULT NULL,
    p_details_clear boolean DEFAULT false,
    p_details TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphScorecardMeasures" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."GraphScorecardMeasure"
    SET
        "ScorecardRunID" = COALESCE(p_scorecardrunid, "ScorecardRunID"),
        "MeasureName" = COALESCE(p_measurename, "MeasureName"),
        "MeasureGroup" = COALESCE(p_measuregroup, "MeasureGroup"),
        "Unit" = CASE WHEN p_unit_clear = true THEN NULL ELSE COALESCE(p_unit, "Unit") END,
        "MeasuredValue" = CASE WHEN p_measuredvalue_clear = true THEN NULL ELSE COALESCE(p_measuredvalue, "MeasuredValue") END,
        "TargetValue" = CASE WHEN p_targetvalue_clear = true THEN NULL ELSE COALESCE(p_targetvalue, "TargetValue") END,
        "TargetOperator" = CASE WHEN p_targetoperator_clear = true THEN NULL ELSE COALESCE(p_targetoperator, "TargetOperator") END,
        "TargetMet" = CASE WHEN p_targetmet_clear = true THEN NULL ELSE COALESCE(p_targetmet, "TargetMet") END,
        "HoldsMerge" = COALESCE(p_holdsmerge, "HoldsMerge"),
        "SampleSize" = CASE WHEN p_samplesize_clear = true THEN NULL ELSE COALESCE(p_samplesize, "SampleSize") END,
        "Details" = CASE WHEN p_details_clear = true THEN NULL ELSE COALESCE(p_details, "Details") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphScorecardMeasures"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphScorecardMeasure" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphScorecardMeasure" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the GraphScorecardMeasure table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_graph_scorecard_measure"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_graph_scorecard_measure" ON "__mj"."GraphScorecardMeasure";

CREATE TRIGGER "trg_update_graph_scorecard_measure"
BEFORE UPDATE ON "__mj"."GraphScorecardMeasure"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_graph_scorecard_measure"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Measures
-- Item: spDeleteGraphScorecardMeasure
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR GraphScorecardMeasure
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteGraphScorecardMeasure'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteGraphScorecardMeasure"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."GraphScorecardMeasure"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphScorecardMeasure" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphScorecardMeasure" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Runs
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphScorecardRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'GraphID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_scorecard_run_graph_id"
            ON "__mj"."GraphScorecardRun" ("GraphID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphScorecardRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScheduledJobRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_scorecard_run_scheduled_job_run_id"
            ON "__mj"."GraphScorecardRun" ("ScheduledJobRunID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'GraphScorecardRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ExtractionEvaluationRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_graph_scorecard_run_extraction_evaluation_run_"
            ON "__mj"."GraphScorecardRun" ("ExtractionEvaluationRunID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Runs
-- Item: vwGraphScorecardRuns
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Graph Scorecard Runs
-----               SCHEMA:      __mj
-----               BASE TABLE:  GraphScorecardRun
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwGraphScorecardRuns"
AS
SELECT
    g.*,
    MJGraph_GraphID."Name" AS "Graph",
    MJScheduledJobRun_ScheduledJobRunID."ScheduledJob" AS "ScheduledJobRun",
    MJGraphExtractionEvaluationRun_ExtractionEvaluationRunID."CorpusName" AS "ExtractionEvaluationRun"
FROM
    "__mj"."GraphScorecardRun" AS g
LEFT OUTER JOIN
    "__mj"."Graph" AS MJGraph_GraphID
  ON
    "g"."GraphID" = MJGraph_GraphID."ID"
LEFT OUTER JOIN
    "__mj"."vwScheduledJobRuns" AS MJScheduledJobRun_ScheduledJobRunID
  ON
    "g"."ScheduledJobRunID" = MJScheduledJobRun_ScheduledJobRunID."ID"
LEFT OUTER JOIN
    "__mj"."GraphExtractionEvaluationRun" AS MJGraphExtractionEvaluationRun_ExtractionEvaluationRunID
  ON
    "g"."ExtractionEvaluationRunID" = MJGraphExtractionEvaluationRun_ExtractionEvaluationRunID."ID"
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwGraphScorecardRuns'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwGraphScorecardRuns'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwGraphScorecardRuns" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwGraphScorecardRuns" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwGraphScorecardRuns" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwGraphScorecardRuns" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Runs
-- Item: spCreateGraphScorecardRun
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR GraphScorecardRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateGraphScorecardRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateGraphScorecardRun"(
    p_id UUID DEFAULT NULL,
    p_graphid UUID DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_extractionevaluationrunid_clear boolean DEFAULT false,
    p_extractionevaluationrunid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_overallhealth_clear boolean DEFAULT false,
    p_overallhealth varchar(20) DEFAULT NULL,
    p_windowdays int DEFAULT NULL,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL,
    p_staleapprovalcount int DEFAULT NULL,
    p_unusedmembercount int DEFAULT NULL,
    p_rejectedproposalcount int DEFAULT NULL,
    p_opencontradictioncount int DEFAULT NULL,
    p_gapalertcount int DEFAULT NULL,
    p_nearduplicategroupcount int DEFAULT NULL,
    p_policyreversalcount int DEFAULT NULL,
    p_reportjson_clear boolean DEFAULT false,
    p_reportjson TEXT DEFAULT NULL,
    p_summarymarkdown_clear boolean DEFAULT false,
    p_summarymarkdown TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphScorecardRuns" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."GraphScorecardRun"
        (
            "ID",
            "GraphID",
                "ScheduledJobRunID",
                "ExtractionEvaluationRunID",
                "Status",
                "OverallHealth",
                "WindowDays",
                "StartedAt",
                "CompletedAt",
                "StaleApprovalCount",
                "UnusedMemberCount",
                "RejectedProposalCount",
                "OpenContradictionCount",
                "GapAlertCount",
                "NearDuplicateGroupCount",
                "PolicyReversalCount",
                "ReportJSON",
                "SummaryMarkdown",
                "ErrorMessage"
        )
    VALUES
        (
            v_new_id,
            p_graphid,
                CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, NULL) END,
                CASE WHEN p_extractionevaluationrunid_clear = true THEN NULL ELSE COALESCE(p_extractionevaluationrunid, NULL) END,
                COALESCE(p_status, 'Running'),
                CASE WHEN p_overallhealth_clear = true THEN NULL ELSE COALESCE(p_overallhealth, NULL) END,
                COALESCE(p_windowdays, 30),
                COALESCE(p_startedat, NOW() AT TIME ZONE 'UTC'),
                CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, NULL) END,
                COALESCE(p_staleapprovalcount, 0),
                COALESCE(p_unusedmembercount, 0),
                COALESCE(p_rejectedproposalcount, 0),
                COALESCE(p_opencontradictioncount, 0),
                COALESCE(p_gapalertcount, 0),
                COALESCE(p_nearduplicategroupcount, 0),
                COALESCE(p_policyreversalcount, 0),
                CASE WHEN p_reportjson_clear = true THEN NULL ELSE COALESCE(p_reportjson, NULL) END,
                CASE WHEN p_summarymarkdown_clear = true THEN NULL ELSE COALESCE(p_summarymarkdown, NULL) END,
                CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphScorecardRuns"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphScorecardRun" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateGraphScorecardRun" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Runs
-- Item: spUpdateGraphScorecardRun
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR GraphScorecardRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateGraphScorecardRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateGraphScorecardRun"(
    p_id UUID,
    p_graphid UUID DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_extractionevaluationrunid_clear boolean DEFAULT false,
    p_extractionevaluationrunid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_overallhealth_clear boolean DEFAULT false,
    p_overallhealth varchar(20) DEFAULT NULL,
    p_windowdays int DEFAULT NULL,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL,
    p_staleapprovalcount int DEFAULT NULL,
    p_unusedmembercount int DEFAULT NULL,
    p_rejectedproposalcount int DEFAULT NULL,
    p_opencontradictioncount int DEFAULT NULL,
    p_gapalertcount int DEFAULT NULL,
    p_nearduplicategroupcount int DEFAULT NULL,
    p_policyreversalcount int DEFAULT NULL,
    p_reportjson_clear boolean DEFAULT false,
    p_reportjson TEXT DEFAULT NULL,
    p_summarymarkdown_clear boolean DEFAULT false,
    p_summarymarkdown TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwGraphScorecardRuns" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."GraphScorecardRun"
    SET
        "GraphID" = COALESCE(p_graphid, "GraphID"),
        "ScheduledJobRunID" = CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, "ScheduledJobRunID") END,
        "ExtractionEvaluationRunID" = CASE WHEN p_extractionevaluationrunid_clear = true THEN NULL ELSE COALESCE(p_extractionevaluationrunid, "ExtractionEvaluationRunID") END,
        "Status" = COALESCE(p_status, "Status"),
        "OverallHealth" = CASE WHEN p_overallhealth_clear = true THEN NULL ELSE COALESCE(p_overallhealth, "OverallHealth") END,
        "WindowDays" = COALESCE(p_windowdays, "WindowDays"),
        "StartedAt" = COALESCE(p_startedat, "StartedAt"),
        "CompletedAt" = CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, "CompletedAt") END,
        "StaleApprovalCount" = COALESCE(p_staleapprovalcount, "StaleApprovalCount"),
        "UnusedMemberCount" = COALESCE(p_unusedmembercount, "UnusedMemberCount"),
        "RejectedProposalCount" = COALESCE(p_rejectedproposalcount, "RejectedProposalCount"),
        "OpenContradictionCount" = COALESCE(p_opencontradictioncount, "OpenContradictionCount"),
        "GapAlertCount" = COALESCE(p_gapalertcount, "GapAlertCount"),
        "NearDuplicateGroupCount" = COALESCE(p_nearduplicategroupcount, "NearDuplicateGroupCount"),
        "PolicyReversalCount" = COALESCE(p_policyreversalcount, "PolicyReversalCount"),
        "ReportJSON" = CASE WHEN p_reportjson_clear = true THEN NULL ELSE COALESCE(p_reportjson, "ReportJSON") END,
        "SummaryMarkdown" = CASE WHEN p_summarymarkdown_clear = true THEN NULL ELSE COALESCE(p_summarymarkdown, "SummaryMarkdown") END,
        "ErrorMessage" = CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, "ErrorMessage") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwGraphScorecardRuns"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphScorecardRun" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateGraphScorecardRun" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the GraphScorecardRun table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_graph_scorecard_run"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_graph_scorecard_run" ON "__mj"."GraphScorecardRun";

CREATE TRIGGER "trg_update_graph_scorecard_run"
BEFORE UPDATE ON "__mj"."GraphScorecardRun"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_graph_scorecard_run"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Graph Scorecard Runs
-- Item: spDeleteGraphScorecardRun
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR GraphScorecardRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteGraphScorecardRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteGraphScorecardRun"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."GraphScorecardRun"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphScorecardRun" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteGraphScorecardRun" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Actions
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Action'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CategoryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_action_category_id"
            ON "__mj"."Action" ("CategoryID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Action'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CodeApprovedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_action_code_approved_by_user_id"
            ON "__mj"."Action" ("CodeApprovedByUserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Action'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_action_parent_id"
            ON "__mj"."Action" ("ParentID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Action'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultCompactPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_action_default_compact_prompt_id"
            ON "__mj"."Action" ("DefaultCompactPromptID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Action'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CreatedByAgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_action_created_by_agent_id"
            ON "__mj"."Action" ("CreatedByAgentID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Action'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CompensationActionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_action_compensation_action_id"
            ON "__mj"."Action" ("CompensationActionID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Actions
-- Item: fn_action_parent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: Action.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_action_parent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."Action"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."Action" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."Action"
        WHERE "ParentID" = p_record_id
    ) ch
    WHERE
        a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Actions
-- Item: fn_action_parent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: Action.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_action_parent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "ParentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."Action"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."ParentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."Action" c
        INNER JOIN
            cte_descendants p ON c."ParentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."Action" WHERE "ParentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."Action" WHERE "ParentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Actions
-- Item: fn_action_parent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: Action.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_action_parent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."Action"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."Action" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Actions
-- Item: fn_action_parent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: Action.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_action_parent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "ParentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."Action"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."ParentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."Action" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."ParentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "ParentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Actions
-- Item: vwActions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Actions
-----               SCHEMA:      __mj
-----               BASE TABLE:  Action
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwActions"
AS
SELECT
    a.*,
    MJActionCategory_CategoryID."Name" AS "Category",
    MJUser_CodeApprovedByUserID."Name" AS "CodeApprovedByUser",
    MJAction_ParentID."Name" AS "Parent",
    MJAIPrompt_DefaultCompactPromptID."Name" AS "DefaultCompactPrompt",
    MJAIAgent_CreatedByAgentID."Name" AS "CreatedByAgent",
    MJAction_CompensationActionID."Name" AS "CompensationAction",
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount"
FROM
    "__mj"."Action" AS a
LEFT OUTER JOIN
    "__mj"."ActionCategory" AS MJActionCategory_CategoryID
  ON
    "a"."CategoryID" = MJActionCategory_CategoryID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_CodeApprovedByUserID
  ON
    "a"."CodeApprovedByUserID" = MJUser_CodeApprovedByUserID."ID"
LEFT OUTER JOIN
    "__mj"."Action" AS MJAction_ParentID
  ON
    "a"."ParentID" = MJAction_ParentID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_DefaultCompactPromptID
  ON
    "a"."DefaultCompactPromptID" = MJAIPrompt_DefaultCompactPromptID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_CreatedByAgentID
  ON
    "a"."CreatedByAgentID" = MJAIAgent_CreatedByAgentID."ID"
LEFT OUTER JOIN
    "__mj"."Action" AS MJAction_CompensationActionID
  ON
    "a"."CompensationActionID" = MJAction_CompensationActionID."ID"

LEFT JOIN LATERAL "__mj"."fn_action_parent_id_get_hierarchy_meta"(a."ID", a."ParentID") AS hier_ParentID ON true
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwActions'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwActions'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwActions" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwActions" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwActions" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwActions" TO "cdp_Developer";
DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwActionsActive"') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON "__mj"."vwActionsActive" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwActionsActive" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwActionsActive" TO "cdp_Developer";';
  END IF;
END
$if_view_exists$;


DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwActionsActive"') IS NOT NULL THEN
    EXECUTE 'SELECT "__mj"."spRebindLayeredOuterView"(''__mj'', ''vwActionsActive'', ''vwActions'');';
  END IF;
END
$if_view_exists$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Actions
-- Item: spCreateAction
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Action
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAction'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAction"(
    p_id UUID DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_name varchar(425) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL,
    p_userprompt_clear boolean DEFAULT false,
    p_userprompt TEXT DEFAULT NULL,
    p_usercomments_clear boolean DEFAULT false,
    p_usercomments TEXT DEFAULT NULL,
    p_code_clear boolean DEFAULT false,
    p_code TEXT DEFAULT NULL,
    p_codecomments_clear boolean DEFAULT false,
    p_codecomments TEXT DEFAULT NULL,
    p_codeapprovalstatus varchar(20) DEFAULT NULL,
    p_codeapprovalcomments_clear boolean DEFAULT false,
    p_codeapprovalcomments TEXT DEFAULT NULL,
    p_codeapprovedbyuserid_clear boolean DEFAULT false,
    p_codeapprovedbyuserid UUID DEFAULT NULL,
    p_codeapprovedat_clear boolean DEFAULT false,
    p_codeapprovedat TIMESTAMPTZ DEFAULT NULL,
    p_codelocked BOOLEAN DEFAULT NULL,
    p_forcecodegeneration BOOLEAN DEFAULT NULL,
    p_retentionperiod_clear boolean DEFAULT false,
    p_retentionperiod int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_driverclass_clear boolean DEFAULT false,
    p_driverclass varchar(255) DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL,
    p_iconclass_clear boolean DEFAULT false,
    p_iconclass varchar(100) DEFAULT NULL,
    p_defaultcompactpromptid_clear boolean DEFAULT false,
    p_defaultcompactpromptid UUID DEFAULT NULL,
    p_config_clear boolean DEFAULT false,
    p_config TEXT DEFAULT NULL,
    p_runtimeactionconfiguration_clear boolean DEFAULT false,
    p_runtimeactionconfiguration TEXT DEFAULT NULL,
    p_maxexecutiontimems_clear boolean DEFAULT false,
    p_maxexecutiontimems int DEFAULT NULL,
    p_createdbyagentid_clear boolean DEFAULT false,
    p_createdbyagentid UUID DEFAULT NULL,
    p_compensationactionid_clear boolean DEFAULT false,
    p_compensationactionid UUID DEFAULT NULL,
    p_compensationinputmapping_clear boolean DEFAULT false,
    p_compensationinputmapping TEXT DEFAULT NULL,
    p_isidempotent BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwActions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Action"
        (
            "ID",
            "CategoryID",
                "Name",
                "Description",
                "Type",
                "UserPrompt",
                "UserComments",
                "Code",
                "CodeComments",
                "CodeApprovalStatus",
                "CodeApprovalComments",
                "CodeApprovedByUserID",
                "CodeApprovedAt",
                "CodeLocked",
                "ForceCodeGeneration",
                "RetentionPeriod",
                "Status",
                "DriverClass",
                "ParentID",
                "IconClass",
                "DefaultCompactPromptID",
                "Config",
                "RuntimeActionConfiguration",
                "MaxExecutionTimeMS",
                "CreatedByAgentID",
                "CompensationActionID",
                "CompensationInputMapping",
                "IsIdempotent"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, NULL) END,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_type, 'Generated'),
                CASE WHEN p_userprompt_clear = true THEN NULL ELSE COALESCE(p_userprompt, NULL) END,
                CASE WHEN p_usercomments_clear = true THEN NULL ELSE COALESCE(p_usercomments, NULL) END,
                CASE WHEN p_code_clear = true THEN NULL ELSE COALESCE(p_code, NULL) END,
                CASE WHEN p_codecomments_clear = true THEN NULL ELSE COALESCE(p_codecomments, NULL) END,
                COALESCE(p_codeapprovalstatus, 'Pending'),
                CASE WHEN p_codeapprovalcomments_clear = true THEN NULL ELSE COALESCE(p_codeapprovalcomments, NULL) END,
                CASE WHEN p_codeapprovedbyuserid_clear = true THEN NULL ELSE COALESCE(p_codeapprovedbyuserid, NULL) END,
                CASE WHEN p_codeapprovedat_clear = true THEN NULL ELSE COALESCE(p_codeapprovedat, NULL) END,
                COALESCE(p_codelocked, FALSE),
                COALESCE(p_forcecodegeneration, FALSE),
                CASE WHEN p_retentionperiod_clear = true THEN NULL ELSE COALESCE(p_retentionperiod, NULL) END,
                COALESCE(p_status, 'Pending'),
                CASE WHEN p_driverclass_clear = true THEN NULL ELSE COALESCE(p_driverclass, NULL) END,
                CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, NULL) END,
                CASE WHEN p_iconclass_clear = true THEN NULL ELSE COALESCE(p_iconclass, NULL) END,
                CASE WHEN p_defaultcompactpromptid_clear = true THEN NULL ELSE COALESCE(p_defaultcompactpromptid, NULL) END,
                CASE WHEN p_config_clear = true THEN NULL ELSE COALESCE(p_config, NULL) END,
                CASE WHEN p_runtimeactionconfiguration_clear = true THEN NULL ELSE COALESCE(p_runtimeactionconfiguration, NULL) END,
                CASE WHEN p_maxexecutiontimems_clear = true THEN NULL ELSE COALESCE(p_maxexecutiontimems, NULL) END,
                CASE WHEN p_createdbyagentid_clear = true THEN NULL ELSE COALESCE(p_createdbyagentid, NULL) END,
                CASE WHEN p_compensationactionid_clear = true THEN NULL ELSE COALESCE(p_compensationactionid, NULL) END,
                CASE WHEN p_compensationinputmapping_clear = true THEN NULL ELSE COALESCE(p_compensationinputmapping, NULL) END,
                COALESCE(p_isidempotent, FALSE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwActions"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAction" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAction" TO "cdp_Developer";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Actions
-- Item: spUpdateAction
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Action
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAction'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAction"(
    p_id UUID,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_name varchar(425) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL,
    p_userprompt_clear boolean DEFAULT false,
    p_userprompt TEXT DEFAULT NULL,
    p_usercomments_clear boolean DEFAULT false,
    p_usercomments TEXT DEFAULT NULL,
    p_code_clear boolean DEFAULT false,
    p_code TEXT DEFAULT NULL,
    p_codecomments_clear boolean DEFAULT false,
    p_codecomments TEXT DEFAULT NULL,
    p_codeapprovalstatus varchar(20) DEFAULT NULL,
    p_codeapprovalcomments_clear boolean DEFAULT false,
    p_codeapprovalcomments TEXT DEFAULT NULL,
    p_codeapprovedbyuserid_clear boolean DEFAULT false,
    p_codeapprovedbyuserid UUID DEFAULT NULL,
    p_codeapprovedat_clear boolean DEFAULT false,
    p_codeapprovedat TIMESTAMPTZ DEFAULT NULL,
    p_codelocked BOOLEAN DEFAULT NULL,
    p_forcecodegeneration BOOLEAN DEFAULT NULL,
    p_retentionperiod_clear boolean DEFAULT false,
    p_retentionperiod int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_driverclass_clear boolean DEFAULT false,
    p_driverclass varchar(255) DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL,
    p_iconclass_clear boolean DEFAULT false,
    p_iconclass varchar(100) DEFAULT NULL,
    p_defaultcompactpromptid_clear boolean DEFAULT false,
    p_defaultcompactpromptid UUID DEFAULT NULL,
    p_config_clear boolean DEFAULT false,
    p_config TEXT DEFAULT NULL,
    p_runtimeactionconfiguration_clear boolean DEFAULT false,
    p_runtimeactionconfiguration TEXT DEFAULT NULL,
    p_maxexecutiontimems_clear boolean DEFAULT false,
    p_maxexecutiontimems int DEFAULT NULL,
    p_createdbyagentid_clear boolean DEFAULT false,
    p_createdbyagentid UUID DEFAULT NULL,
    p_compensationactionid_clear boolean DEFAULT false,
    p_compensationactionid UUID DEFAULT NULL,
    p_compensationinputmapping_clear boolean DEFAULT false,
    p_compensationinputmapping TEXT DEFAULT NULL,
    p_isidempotent BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwActions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Action"
    SET
        "CategoryID" = CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, "CategoryID") END,
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "Type" = COALESCE(p_type, "Type"),
        "UserPrompt" = CASE WHEN p_userprompt_clear = true THEN NULL ELSE COALESCE(p_userprompt, "UserPrompt") END,
        "UserComments" = CASE WHEN p_usercomments_clear = true THEN NULL ELSE COALESCE(p_usercomments, "UserComments") END,
        "Code" = CASE WHEN p_code_clear = true THEN NULL ELSE COALESCE(p_code, "Code") END,
        "CodeComments" = CASE WHEN p_codecomments_clear = true THEN NULL ELSE COALESCE(p_codecomments, "CodeComments") END,
        "CodeApprovalStatus" = COALESCE(p_codeapprovalstatus, "CodeApprovalStatus"),
        "CodeApprovalComments" = CASE WHEN p_codeapprovalcomments_clear = true THEN NULL ELSE COALESCE(p_codeapprovalcomments, "CodeApprovalComments") END,
        "CodeApprovedByUserID" = CASE WHEN p_codeapprovedbyuserid_clear = true THEN NULL ELSE COALESCE(p_codeapprovedbyuserid, "CodeApprovedByUserID") END,
        "CodeApprovedAt" = CASE WHEN p_codeapprovedat_clear = true THEN NULL ELSE COALESCE(p_codeapprovedat, "CodeApprovedAt") END,
        "CodeLocked" = COALESCE(p_codelocked, "CodeLocked"),
        "ForceCodeGeneration" = COALESCE(p_forcecodegeneration, "ForceCodeGeneration"),
        "RetentionPeriod" = CASE WHEN p_retentionperiod_clear = true THEN NULL ELSE COALESCE(p_retentionperiod, "RetentionPeriod") END,
        "Status" = COALESCE(p_status, "Status"),
        "DriverClass" = CASE WHEN p_driverclass_clear = true THEN NULL ELSE COALESCE(p_driverclass, "DriverClass") END,
        "ParentID" = CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, "ParentID") END,
        "IconClass" = CASE WHEN p_iconclass_clear = true THEN NULL ELSE COALESCE(p_iconclass, "IconClass") END,
        "DefaultCompactPromptID" = CASE WHEN p_defaultcompactpromptid_clear = true THEN NULL ELSE COALESCE(p_defaultcompactpromptid, "DefaultCompactPromptID") END,
        "Config" = CASE WHEN p_config_clear = true THEN NULL ELSE COALESCE(p_config, "Config") END,
        "RuntimeActionConfiguration" = CASE WHEN p_runtimeactionconfiguration_clear = true THEN NULL ELSE COALESCE(p_runtimeactionconfiguration, "RuntimeActionConfiguration") END,
        "MaxExecutionTimeMS" = CASE WHEN p_maxexecutiontimems_clear = true THEN NULL ELSE COALESCE(p_maxexecutiontimems, "MaxExecutionTimeMS") END,
        "CreatedByAgentID" = CASE WHEN p_createdbyagentid_clear = true THEN NULL ELSE COALESCE(p_createdbyagentid, "CreatedByAgentID") END,
        "CompensationActionID" = CASE WHEN p_compensationactionid_clear = true THEN NULL ELSE COALESCE(p_compensationactionid, "CompensationActionID") END,
        "CompensationInputMapping" = CASE WHEN p_compensationinputmapping_clear = true THEN NULL ELSE COALESCE(p_compensationinputmapping, "CompensationInputMapping") END,
        "IsIdempotent" = COALESCE(p_isidempotent, "IsIdempotent"),
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwActions"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAction" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAction" TO "cdp_Developer";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Action table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_action"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_action" ON "__mj"."Action";

CREATE TRIGGER "trg_update_action"
BEFORE UPDATE ON "__mj"."Action"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_action"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Actions
-- Item: spDeleteAction
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Action
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAction'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAction"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Set MJ: AI Agent Actions.ActionID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentAction"
        WHERE "ActionID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentAction"
        SET "ActionID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Steps.ActionID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentStep"
        WHERE "ActionID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentStep"
        SET "ActionID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Skill Actions records via ActionID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AISkillAction"
        WHERE "ActionID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAISkillAction"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Action Authorizations records via ActionID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ActionAuthorization"
        WHERE "ActionID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteActionAuthorization"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Action Contexts records via ActionID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ActionContext"
        WHERE "ActionID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteActionContext"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Action Execution Logs records via ActionID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ActionExecutionLog"
        WHERE "ActionID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteActionExecutionLog"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Action Libraries records via ActionID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ActionLibrary"
        WHERE "ActionID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteActionLibrary"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Action Params records via ActionID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ActionParam"
        WHERE "ActionID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteActionParam"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Action Result Codes records via ActionID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ActionResultCode"
        WHERE "ActionID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteActionResultCode"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Actions records via ParentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Action"
        WHERE "ParentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAction"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Actions.CompensationActionID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Action"
        WHERE "CompensationActionID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Action"
        SET "CompensationActionID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Entity Actions records via ActionID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."EntityAction"
        WHERE "ActionID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteEntityAction"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Graph Metric Triggers.ActionID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."GraphMetricTrigger"
        WHERE "ActionID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."GraphMetricTrigger"
        SET "ActionID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: MCP Server Tools.GeneratedActionID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MCPServerTool"
        WHERE "GeneratedActionID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."MCPServerTool"
        SET "GeneratedActionID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Record Processes.ActionID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RecordProcess"
        WHERE "ActionID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RecordProcess"
        SET "ActionID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Tasks.ActionID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Task"
        WHERE "ActionID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Task"
        SET "ActionID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    DELETE FROM "__mj"."Action"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAction" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAction" TO "cdp_Developer";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Queries
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Query'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CategoryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_query_category_id"
            ON "__mj"."Query" ("CategoryID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Query'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EmbeddingModelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_query_embedding_model_id"
            ON "__mj"."Query" ("EmbeddingModelID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Query'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SQLDialectID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_query_sql_dialect_id"
            ON "__mj"."Query" ("SQLDialectID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Query'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ExternalDataSourceID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_query_external_data_source_id"
            ON "__mj"."Query" ("ExternalDataSourceID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Query'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ApprovedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_query_approved_by_user_id"
            ON "__mj"."Query" ("ApprovedByUserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Query'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_query_owner_user_id"
            ON "__mj"."Query" ("OwnerUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Queries
-- Item: vwQueries
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Queries
-----               SCHEMA:      __mj
-----               BASE TABLE:  Query
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwQueries"
AS
SELECT
    q.*,
    MJQueryCategory_CategoryID."Name" AS "Category",
    MJAIModel_EmbeddingModelID."Name" AS "EmbeddingModel",
    MJSQLDialect_SQLDialectID."Name" AS "SQLDialect",
    MJExternalDataSource_ExternalDataSourceID."Name" AS "ExternalDataSource",
    MJUser_ApprovedByUserID."Name" AS "ApprovedByUser",
    MJUser_OwnerUserID."Name" AS "OwnerUser"
FROM
    "__mj"."Query" AS q
LEFT OUTER JOIN
    "__mj"."QueryCategory" AS MJQueryCategory_CategoryID
  ON
    "q"."CategoryID" = MJQueryCategory_CategoryID."ID"
LEFT OUTER JOIN
    "__mj"."AIModel" AS MJAIModel_EmbeddingModelID
  ON
    "q"."EmbeddingModelID" = MJAIModel_EmbeddingModelID."ID"
LEFT OUTER JOIN
    "__mj"."SQLDialect" AS MJSQLDialect_SQLDialectID
  ON
    "q"."SQLDialectID" = MJSQLDialect_SQLDialectID."ID"
LEFT OUTER JOIN
    "__mj"."ExternalDataSource" AS MJExternalDataSource_ExternalDataSourceID
  ON
    "q"."ExternalDataSourceID" = MJExternalDataSource_ExternalDataSourceID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_ApprovedByUserID
  ON
    "q"."ApprovedByUserID" = MJUser_ApprovedByUserID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "q"."OwnerUserID" = MJUser_OwnerUserID."ID"
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwQueries'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwQueries'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwQueries" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwQueries" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwQueries" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwQueries" TO "cdp_UI";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Queries
-- Item: spCreateQuery
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Query
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateQuery'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateQuery"(
    p_id UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_userquestion_clear boolean DEFAULT false,
    p_userquestion TEXT DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_sql_clear boolean DEFAULT false,
    p_sql TEXT DEFAULT NULL,
    p_technicaldescription_clear boolean DEFAULT false,
    p_technicaldescription TEXT DEFAULT NULL,
    p_originalsql_clear boolean DEFAULT false,
    p_originalsql TEXT DEFAULT NULL,
    p_feedback_clear boolean DEFAULT false,
    p_feedback TEXT DEFAULT NULL,
    p_status varchar(15) DEFAULT NULL,
    p_qualityrank_clear boolean DEFAULT false,
    p_qualityrank int DEFAULT NULL,
    p_executioncostrank_clear boolean DEFAULT false,
    p_executioncostrank int DEFAULT NULL,
    p_usestemplate_clear boolean DEFAULT false,
    p_usestemplate BOOLEAN DEFAULT NULL,
    p_auditqueryruns BOOLEAN DEFAULT NULL,
    p_cacheenabled BOOLEAN DEFAULT NULL,
    p_cachettlminutes_clear boolean DEFAULT false,
    p_cachettlminutes int DEFAULT NULL,
    p_cachemaxsize_clear boolean DEFAULT false,
    p_cachemaxsize int DEFAULT NULL,
    p_embeddingvector_clear boolean DEFAULT false,
    p_embeddingvector TEXT DEFAULT NULL,
    p_embeddingmodelid_clear boolean DEFAULT false,
    p_embeddingmodelid UUID DEFAULT NULL,
    p_cachevalidationsql_clear boolean DEFAULT false,
    p_cachevalidationsql TEXT DEFAULT NULL,
    p_sqldialectid UUID DEFAULT NULL,
    p_reusable BOOLEAN DEFAULT NULL,
    p_externaldatasourceid_clear boolean DEFAULT false,
    p_externaldatasourceid UUID DEFAULT NULL,
    p_ismaterialized BOOLEAN DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_embeddingvectorbinary_clear boolean DEFAULT false,
    p_embeddingvectorbinary BYTEA DEFAULT NULL,
    p_approvalcomments_clear boolean DEFAULT false,
    p_approvalcomments TEXT DEFAULT NULL,
    p_approvedbyuserid_clear boolean DEFAULT false,
    p_approvedbyuserid UUID DEFAULT NULL,
    p_approvedat_clear boolean DEFAULT false,
    p_approvedat TIMESTAMPTZ DEFAULT NULL,
    p_approvedfingerprint_clear boolean DEFAULT false,
    p_approvedfingerprint varchar(100) DEFAULT NULL,
    p_extractedsqlhash_clear boolean DEFAULT false,
    p_extractedsqlhash varchar(64) DEFAULT NULL,
    p_extractionstatus_clear boolean DEFAULT false,
    p_extractionstatus varchar(20) DEFAULT NULL,
    p_extractionmessage_clear boolean DEFAULT false,
    p_extractionmessage TEXT DEFAULT NULL,
    p_definitionfingerprint_clear boolean DEFAULT false,
    p_definitionfingerprint varchar(100) DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwQueries" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Query"
        (
            "ID",
            "Name",
                "CategoryID",
                "UserQuestion",
                "Description",
                "SQL",
                "TechnicalDescription",
                "OriginalSQL",
                "Feedback",
                "Status",
                "QualityRank",
                "ExecutionCostRank",
                "UsesTemplate",
                "AuditQueryRuns",
                "CacheEnabled",
                "CacheTTLMinutes",
                "CacheMaxSize",
                "EmbeddingVector",
                "EmbeddingModelID",
                "CacheValidationSQL",
                "SQLDialectID",
                "Reusable",
                "ExternalDataSourceID",
                "IsMaterialized",
                "Configuration",
                "EmbeddingVectorBinary",
                "ApprovalComments",
                "ApprovedByUserID",
                "ApprovedAt",
                "ApprovedFingerprint",
                "ExtractedSQLHash",
                "ExtractionStatus",
                "ExtractionMessage",
                "DefinitionFingerprint",
                "OwnerUserID"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, NULL) END,
                CASE WHEN p_userquestion_clear = true THEN NULL ELSE COALESCE(p_userquestion, NULL) END,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_sql_clear = true THEN NULL ELSE COALESCE(p_sql, NULL) END,
                CASE WHEN p_technicaldescription_clear = true THEN NULL ELSE COALESCE(p_technicaldescription, NULL) END,
                CASE WHEN p_originalsql_clear = true THEN NULL ELSE COALESCE(p_originalsql, NULL) END,
                CASE WHEN p_feedback_clear = true THEN NULL ELSE COALESCE(p_feedback, NULL) END,
                COALESCE(p_status, 'Pending'),
                CASE WHEN p_qualityrank_clear = true THEN NULL ELSE COALESCE(p_qualityrank, 0) END,
                CASE WHEN p_executioncostrank_clear = true THEN NULL ELSE COALESCE(p_executioncostrank, NULL) END,
                CASE WHEN p_usestemplate_clear = true THEN NULL ELSE COALESCE(p_usestemplate, FALSE) END,
                COALESCE(p_auditqueryruns, FALSE),
                COALESCE(p_cacheenabled, FALSE),
                CASE WHEN p_cachettlminutes_clear = true THEN NULL ELSE COALESCE(p_cachettlminutes, NULL) END,
                CASE WHEN p_cachemaxsize_clear = true THEN NULL ELSE COALESCE(p_cachemaxsize, NULL) END,
                CASE WHEN p_embeddingvector_clear = true THEN NULL ELSE COALESCE(p_embeddingvector, NULL) END,
                CASE WHEN p_embeddingmodelid_clear = true THEN NULL ELSE COALESCE(p_embeddingmodelid, NULL) END,
                CASE WHEN p_cachevalidationsql_clear = true THEN NULL ELSE COALESCE(p_cachevalidationsql, NULL) END,
                CASE WHEN p_sqldialectid = '00000000-0000-0000-0000-000000000000'::UUID THEN '1F203987-A37B-4BC1-85B3-BA50DC33C3E0' ELSE COALESCE(p_sqldialectid, '1F203987-A37B-4BC1-85B3-BA50DC33C3E0') END,
                COALESCE(p_reusable, FALSE),
                CASE WHEN p_externaldatasourceid_clear = true THEN NULL ELSE COALESCE(p_externaldatasourceid, NULL) END,
                COALESCE(p_ismaterialized, FALSE),
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END,
                CASE WHEN p_embeddingvectorbinary_clear = true THEN NULL ELSE COALESCE(p_embeddingvectorbinary, NULL) END,
                CASE WHEN p_approvalcomments_clear = true THEN NULL ELSE COALESCE(p_approvalcomments, NULL) END,
                CASE WHEN p_approvedbyuserid_clear = true THEN NULL ELSE COALESCE(p_approvedbyuserid, NULL) END,
                CASE WHEN p_approvedat_clear = true THEN NULL ELSE COALESCE(p_approvedat, NULL) END,
                CASE WHEN p_approvedfingerprint_clear = true THEN NULL ELSE COALESCE(p_approvedfingerprint, NULL) END,
                CASE WHEN p_extractedsqlhash_clear = true THEN NULL ELSE COALESCE(p_extractedsqlhash, NULL) END,
                CASE WHEN p_extractionstatus_clear = true THEN NULL ELSE COALESCE(p_extractionstatus, NULL) END,
                CASE WHEN p_extractionmessage_clear = true THEN NULL ELSE COALESCE(p_extractionmessage, NULL) END,
                CASE WHEN p_definitionfingerprint_clear = true THEN NULL ELSE COALESCE(p_definitionfingerprint, NULL) END,
                CASE WHEN p_owneruserid = '00000000-0000-0000-0000-000000000000'::UUID THEN 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' ELSE COALESCE(p_owneruserid, 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E') END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwQueries"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateQuery" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateQuery" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateQuery" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Queries
-- Item: spUpdateQuery
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Query
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateQuery'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateQuery"(
    p_id UUID,
    p_name varchar(255) DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_userquestion_clear boolean DEFAULT false,
    p_userquestion TEXT DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_sql_clear boolean DEFAULT false,
    p_sql TEXT DEFAULT NULL,
    p_technicaldescription_clear boolean DEFAULT false,
    p_technicaldescription TEXT DEFAULT NULL,
    p_originalsql_clear boolean DEFAULT false,
    p_originalsql TEXT DEFAULT NULL,
    p_feedback_clear boolean DEFAULT false,
    p_feedback TEXT DEFAULT NULL,
    p_status varchar(15) DEFAULT NULL,
    p_qualityrank_clear boolean DEFAULT false,
    p_qualityrank int DEFAULT NULL,
    p_executioncostrank_clear boolean DEFAULT false,
    p_executioncostrank int DEFAULT NULL,
    p_usestemplate_clear boolean DEFAULT false,
    p_usestemplate BOOLEAN DEFAULT NULL,
    p_auditqueryruns BOOLEAN DEFAULT NULL,
    p_cacheenabled BOOLEAN DEFAULT NULL,
    p_cachettlminutes_clear boolean DEFAULT false,
    p_cachettlminutes int DEFAULT NULL,
    p_cachemaxsize_clear boolean DEFAULT false,
    p_cachemaxsize int DEFAULT NULL,
    p_embeddingvector_clear boolean DEFAULT false,
    p_embeddingvector TEXT DEFAULT NULL,
    p_embeddingmodelid_clear boolean DEFAULT false,
    p_embeddingmodelid UUID DEFAULT NULL,
    p_cachevalidationsql_clear boolean DEFAULT false,
    p_cachevalidationsql TEXT DEFAULT NULL,
    p_sqldialectid UUID DEFAULT NULL,
    p_reusable BOOLEAN DEFAULT NULL,
    p_externaldatasourceid_clear boolean DEFAULT false,
    p_externaldatasourceid UUID DEFAULT NULL,
    p_ismaterialized BOOLEAN DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_embeddingvectorbinary_clear boolean DEFAULT false,
    p_embeddingvectorbinary BYTEA DEFAULT NULL,
    p_approvalcomments_clear boolean DEFAULT false,
    p_approvalcomments TEXT DEFAULT NULL,
    p_approvedbyuserid_clear boolean DEFAULT false,
    p_approvedbyuserid UUID DEFAULT NULL,
    p_approvedat_clear boolean DEFAULT false,
    p_approvedat TIMESTAMPTZ DEFAULT NULL,
    p_approvedfingerprint_clear boolean DEFAULT false,
    p_approvedfingerprint varchar(100) DEFAULT NULL,
    p_extractedsqlhash_clear boolean DEFAULT false,
    p_extractedsqlhash varchar(64) DEFAULT NULL,
    p_extractionstatus_clear boolean DEFAULT false,
    p_extractionstatus varchar(20) DEFAULT NULL,
    p_extractionmessage_clear boolean DEFAULT false,
    p_extractionmessage TEXT DEFAULT NULL,
    p_definitionfingerprint_clear boolean DEFAULT false,
    p_definitionfingerprint varchar(100) DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwQueries" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Query"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "CategoryID" = CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, "CategoryID") END,
        "UserQuestion" = CASE WHEN p_userquestion_clear = true THEN NULL ELSE COALESCE(p_userquestion, "UserQuestion") END,
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "SQL" = CASE WHEN p_sql_clear = true THEN NULL ELSE COALESCE(p_sql, "SQL") END,
        "TechnicalDescription" = CASE WHEN p_technicaldescription_clear = true THEN NULL ELSE COALESCE(p_technicaldescription, "TechnicalDescription") END,
        "OriginalSQL" = CASE WHEN p_originalsql_clear = true THEN NULL ELSE COALESCE(p_originalsql, "OriginalSQL") END,
        "Feedback" = CASE WHEN p_feedback_clear = true THEN NULL ELSE COALESCE(p_feedback, "Feedback") END,
        "Status" = COALESCE(p_status, "Status"),
        "QualityRank" = CASE WHEN p_qualityrank_clear = true THEN NULL ELSE COALESCE(p_qualityrank, "QualityRank") END,
        "ExecutionCostRank" = CASE WHEN p_executioncostrank_clear = true THEN NULL ELSE COALESCE(p_executioncostrank, "ExecutionCostRank") END,
        "UsesTemplate" = CASE WHEN p_usestemplate_clear = true THEN NULL ELSE COALESCE(p_usestemplate, "UsesTemplate") END,
        "AuditQueryRuns" = COALESCE(p_auditqueryruns, "AuditQueryRuns"),
        "CacheEnabled" = COALESCE(p_cacheenabled, "CacheEnabled"),
        "CacheTTLMinutes" = CASE WHEN p_cachettlminutes_clear = true THEN NULL ELSE COALESCE(p_cachettlminutes, "CacheTTLMinutes") END,
        "CacheMaxSize" = CASE WHEN p_cachemaxsize_clear = true THEN NULL ELSE COALESCE(p_cachemaxsize, "CacheMaxSize") END,
        "EmbeddingVector" = CASE WHEN p_embeddingvector_clear = true THEN NULL ELSE COALESCE(p_embeddingvector, "EmbeddingVector") END,
        "EmbeddingModelID" = CASE WHEN p_embeddingmodelid_clear = true THEN NULL ELSE COALESCE(p_embeddingmodelid, "EmbeddingModelID") END,
        "CacheValidationSQL" = CASE WHEN p_cachevalidationsql_clear = true THEN NULL ELSE COALESCE(p_cachevalidationsql, "CacheValidationSQL") END,
        "SQLDialectID" = COALESCE(p_sqldialectid, "SQLDialectID"),
        "Reusable" = COALESCE(p_reusable, "Reusable"),
        "ExternalDataSourceID" = CASE WHEN p_externaldatasourceid_clear = true THEN NULL ELSE COALESCE(p_externaldatasourceid, "ExternalDataSourceID") END,
        "IsMaterialized" = COALESCE(p_ismaterialized, "IsMaterialized"),
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
        "EmbeddingVectorBinary" = CASE WHEN p_embeddingvectorbinary_clear = true THEN NULL ELSE COALESCE(p_embeddingvectorbinary, "EmbeddingVectorBinary") END,
        "ApprovalComments" = CASE WHEN p_approvalcomments_clear = true THEN NULL ELSE COALESCE(p_approvalcomments, "ApprovalComments") END,
        "ApprovedByUserID" = CASE WHEN p_approvedbyuserid_clear = true THEN NULL ELSE COALESCE(p_approvedbyuserid, "ApprovedByUserID") END,
        "ApprovedAt" = CASE WHEN p_approvedat_clear = true THEN NULL ELSE COALESCE(p_approvedat, "ApprovedAt") END,
        "ApprovedFingerprint" = CASE WHEN p_approvedfingerprint_clear = true THEN NULL ELSE COALESCE(p_approvedfingerprint, "ApprovedFingerprint") END,
        "ExtractedSQLHash" = CASE WHEN p_extractedsqlhash_clear = true THEN NULL ELSE COALESCE(p_extractedsqlhash, "ExtractedSQLHash") END,
        "ExtractionStatus" = CASE WHEN p_extractionstatus_clear = true THEN NULL ELSE COALESCE(p_extractionstatus, "ExtractionStatus") END,
        "ExtractionMessage" = CASE WHEN p_extractionmessage_clear = true THEN NULL ELSE COALESCE(p_extractionmessage, "ExtractionMessage") END,
        "DefinitionFingerprint" = CASE WHEN p_definitionfingerprint_clear = true THEN NULL ELSE COALESCE(p_definitionfingerprint, "DefinitionFingerprint") END,
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwQueries"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateQuery" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateQuery" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateQuery" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Query table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_query"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_query" ON "__mj"."Query";

CREATE TRIGGER "trg_update_query"
BEFORE UPDATE ON "__mj"."Query"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_query"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Queries
-- Item: spDeleteQuery
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Query
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteQuery'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteQuery"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Set MJ: Data Context Items.QueryID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."DataContextItem"
        WHERE "QueryID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."DataContextItem"
        SET "QueryID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Graph Metric Trigger Events.QueryID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."GraphMetricTriggerEvent"
        WHERE "QueryID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."GraphMetricTriggerEvent"
        SET "QueryID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Graph Metric Triggers.QueryID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."GraphMetricTrigger"
        WHERE "QueryID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."GraphMetricTrigger"
        SET "QueryID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Lists.SourceQueryID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."List"
        WHERE "SourceQueryID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."List"
        SET "SourceQueryID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Materialized Result Queries records via QueryID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MaterializedResultQuery"
        WHERE "QueryID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteMaterializedResultQuery"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Query Dependencies records via QueryID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."QueryDependency"
        WHERE "QueryID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteQueryDependency"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Query Dependencies records via DependsOnQueryID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."QueryDependency"
        WHERE "DependsOnQueryID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteQueryDependency"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Query Entities records via QueryID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."QueryEntity"
        WHERE "QueryID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteQueryEntity"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Query Fields records via QueryID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."QueryField"
        WHERE "QueryID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteQueryField"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Query Parameters records via QueryID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."QueryParameter"
        WHERE "QueryID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteQueryParameter"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Query Permissions records via QueryID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."QueryPermission"
        WHERE "QueryID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteQueryPermission"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Query SQLs records via QueryID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."QuerySQL"
        WHERE "QueryID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteQuerySQL"(v_rec."ID");
    END LOOP;

    
    DELETE FROM "__mj"."Query"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteQuery" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteQuery" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteQuery" TO "cdp_UI";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_prompt_id"
            ON "__mj"."AIPromptRun" ("PromptID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ModelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_model_id"
            ON "__mj"."AIPromptRun" ("ModelID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'VendorID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_vendor_id"
            ON "__mj"."AIPromptRun" ("VendorID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_agent_id"
            ON "__mj"."AIPromptRun" ("AgentID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ConfigurationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_configuration_id"
            ON "__mj"."AIPromptRun" ("ConfigurationID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_parent_id"
            ON "__mj"."AIPromptRun" ("ParentID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OriginalModelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_original_model_id"
            ON "__mj"."AIPromptRun" ("OriginalModelID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RerunFromPromptRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_rerun_from_prompt_run_id"
            ON "__mj"."AIPromptRun" ("RerunFromPromptRunID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'JudgeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_judge_id"
            ON "__mj"."AIPromptRun" ("JudgeID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ChildPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_child_prompt_id"
            ON "__mj"."AIPromptRun" ("ChildPromptID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TestRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_test_run_id"
            ON "__mj"."AIPromptRun" ("TestRunID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UsageTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_usage_type_id"
            ON "__mj"."AIPromptRun" ("UsageTypeID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_user_id"
            ON "__mj"."AIPromptRun" ("UserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: fn_ai_prompt_run_parent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: AIPromptRun.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_prompt_run_parent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIPromptRun"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIPromptRun" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."AIPromptRun"
        WHERE "ParentID" = p_record_id
    ) ch
    WHERE
        a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: fn_ai_prompt_run_parent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: AIPromptRun.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_prompt_run_parent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "ParentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIPromptRun"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."ParentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIPromptRun" c
        INNER JOIN
            cte_descendants p ON c."ParentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."AIPromptRun" WHERE "ParentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."AIPromptRun" WHERE "ParentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: fn_ai_prompt_run_parent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: AIPromptRun.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_prompt_run_parent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIPromptRun"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIPromptRun" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: fn_ai_prompt_run_parent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: AIPromptRun.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_prompt_run_parent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "ParentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."AIPromptRun"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."ParentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."AIPromptRun" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."ParentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "ParentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: vwAIPromptRuns
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Prompt Runs
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIPromptRun
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIPromptRuns"
AS
SELECT
    a.*,
    MJAIPrompt_PromptID."Name" AS "Prompt",
    MJAIModel_ModelID."Name" AS "Model",
    MJAIVendor_VendorID."Name" AS "Vendor",
    MJAIAgent_AgentID."Name" AS "Agent",
    MJAIConfiguration_ConfigurationID."Name" AS "Configuration",
    MJAIPromptRun_ParentID."RunName" AS "Parent",
    MJAIModel_OriginalModelID."Name" AS "OriginalModel",
    MJAIPromptRun_RerunFromPromptRunID."RunName" AS "RerunFromPromptRun",
    MJAIPrompt_JudgeID."Name" AS "Judge",
    MJAIPrompt_ChildPromptID."Name" AS "ChildPrompt",
    MJTestRun_TestRunID."Test" AS "TestRun",
    MJAIUsageType_UsageTypeID."Name" AS "UsageType",
    MJUser_UserID."Name" AS "User",
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount"
FROM
    "__mj"."AIPromptRun" AS a
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_PromptID
  ON
    "a"."PromptID" = MJAIPrompt_PromptID."ID"
LEFT OUTER JOIN
    "__mj"."AIModel" AS MJAIModel_ModelID
  ON
    "a"."ModelID" = MJAIModel_ModelID."ID"
LEFT OUTER JOIN
    "__mj"."AIVendor" AS MJAIVendor_VendorID
  ON
    "a"."VendorID" = MJAIVendor_VendorID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_AgentID
  ON
    "a"."AgentID" = MJAIAgent_AgentID."ID"
LEFT OUTER JOIN
    "__mj"."AIConfiguration" AS MJAIConfiguration_ConfigurationID
  ON
    "a"."ConfigurationID" = MJAIConfiguration_ConfigurationID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptRun" AS MJAIPromptRun_ParentID
  ON
    "a"."ParentID" = MJAIPromptRun_ParentID."ID"
LEFT OUTER JOIN
    "__mj"."AIModel" AS MJAIModel_OriginalModelID
  ON
    "a"."OriginalModelID" = MJAIModel_OriginalModelID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptRun" AS MJAIPromptRun_RerunFromPromptRunID
  ON
    "a"."RerunFromPromptRunID" = MJAIPromptRun_RerunFromPromptRunID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_JudgeID
  ON
    "a"."JudgeID" = MJAIPrompt_JudgeID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_ChildPromptID
  ON
    "a"."ChildPromptID" = MJAIPrompt_ChildPromptID."ID"
LEFT OUTER JOIN
    "__mj"."vwTestRuns" AS MJTestRun_TestRunID
  ON
    "a"."TestRunID" = MJTestRun_TestRunID."ID"
LEFT OUTER JOIN
    "__mj"."AIUsageType" AS MJAIUsageType_UsageTypeID
  ON
    "a"."UsageTypeID" = MJAIUsageType_UsageTypeID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "a"."UserID" = MJUser_UserID."ID"

LEFT JOIN LATERAL "__mj"."fn_ai_prompt_run_parent_id_get_hierarchy_meta"(a."ID", a."ParentID") AS hier_ParentID ON true
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwAIPromptRuns'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwAIPromptRuns'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwAIPromptRuns" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwAIPromptRuns" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwAIPromptRuns" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwAIPromptRuns" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: spCreateAIPromptRun
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIPromptRun (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIPromptRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIPromptRun"(p_data JSONB)
RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ)
AS $$
#variable_conflict use_column
DECLARE
    v_id UUID;
    v_field_name TEXT;
    v_cast_expr  TEXT;
    v_col_list   TEXT;
    v_val_list   TEXT;
    v_sql        TEXT;
BEGIN
    IF p_data ? 'ID' THEN
        v_id := (p_data->>'ID')::UUID;
    ELSE
        v_id := gen_random_uuid();
    END IF;

    v_col_list := quote_ident('ID');
    v_val_list := quote_literal(v_id) || '::UUID';

    -- Build column / value lists from keys present in p_data. Absent keys are
    -- omitted entirely so the column's DEFAULT applies (matching the typed-arg
    -- sproc's default-substitution semantics).
    FOREACH v_field_name IN ARRAY ARRAY['PromptID', 'ModelID', 'VendorID', 'AgentID', 'ConfigurationID', 'RunAt', 'CompletedAt', 'ExecutionTimeMS', 'Messages', 'Result', 'TokensUsed', 'TokensPrompt', 'TokensCompletion', 'TotalCost', 'Success', 'ErrorMessage', 'ParentID', 'RunType', 'ExecutionOrder', 'Cost', 'CostCurrency', 'TokensUsedRollup', 'TokensPromptRollup', 'TokensCompletionRollup', 'Temperature', 'TopP', 'TopK', 'MinP', 'FrequencyPenalty', 'PresencePenalty', 'Seed', 'StopSequences', 'ResponseFormat', 'LogProbs', 'TopLogProbs', 'DescendantCost', 'ValidationAttemptCount', 'SuccessfulValidationCount', 'FinalValidationPassed', 'ValidationBehavior', 'RetryStrategy', 'MaxRetriesConfigured', 'FinalValidationError', 'ValidationErrorCount', 'CommonValidationError', 'FirstAttemptAt', 'LastAttemptAt', 'TotalRetryDurationMS', 'ValidationAttempts', 'ValidationSummary', 'FailoverAttempts', 'FailoverErrors', 'FailoverDurations', 'OriginalModelID', 'OriginalRequestStartTime', 'TotalFailoverDuration', 'RerunFromPromptRunID', 'ModelSelection', 'Status', 'Cancelled', 'CancellationReason', 'ModelPowerRank', 'SelectionStrategy', 'CacheHit', 'CacheKey', 'JudgeID', 'JudgeScore', 'WasSelectedResult', 'StreamingEnabled', 'FirstTokenTime', 'ErrorDetails', 'ChildPromptID', 'QueueTime', 'PromptTime', 'CompletionTime', 'ModelSpecificResponseDetails', 'EffortLevel', 'RunName', 'Comments', 'TestRunID', 'AssistantPrefill', 'TokensCacheRead', 'TokensCacheWrite', 'TokensCacheReadRollup', 'TokensCacheWriteRollup', 'InputUnitsUsed', 'OutputUnitsUsed', 'UsageTypeID', 'ToolCallingMode', 'UserID']
    LOOP
        IF p_data ? v_field_name THEN
            v_cast_expr := CASE v_field_name
        WHEN 'PromptID' THEN '($1->>''PromptID'')::UUID'
        WHEN 'ModelID' THEN '($1->>''ModelID'')::UUID'
        WHEN 'VendorID' THEN '($1->>''VendorID'')::UUID'
        WHEN 'AgentID' THEN '($1->>''AgentID'')::UUID'
        WHEN 'ConfigurationID' THEN '($1->>''ConfigurationID'')::UUID'
        WHEN 'RunAt' THEN 'COALESCE(($1->>''RunAt'')::TIMESTAMPTZ, NOW())'
        WHEN 'CompletedAt' THEN '($1->>''CompletedAt'')::TIMESTAMPTZ'
        WHEN 'ExecutionTimeMS' THEN '($1->>''ExecutionTimeMS'')::INT'
        WHEN 'Messages' THEN '($1->>''Messages'')'
        WHEN 'Result' THEN '($1->>''Result'')'
        WHEN 'TokensUsed' THEN '($1->>''TokensUsed'')::INT'
        WHEN 'TokensPrompt' THEN '($1->>''TokensPrompt'')::INT'
        WHEN 'TokensCompletion' THEN '($1->>''TokensCompletion'')::INT'
        WHEN 'TotalCost' THEN '($1->>''TotalCost'')::DECIMAL(19, 8)'
        WHEN 'Success' THEN 'COALESCE(($1->>''Success'')::BOOLEAN, FALSE)'
        WHEN 'ErrorMessage' THEN '($1->>''ErrorMessage'')'
        WHEN 'ParentID' THEN '($1->>''ParentID'')::UUID'
        WHEN 'RunType' THEN 'COALESCE(($1->>''RunType''), ''Single'')'
        WHEN 'ExecutionOrder' THEN '($1->>''ExecutionOrder'')::INT'
        WHEN 'Cost' THEN '($1->>''Cost'')::DECIMAL(19, 8)'
        WHEN 'CostCurrency' THEN '($1->>''CostCurrency'')'
        WHEN 'TokensUsedRollup' THEN '($1->>''TokensUsedRollup'')::INT'
        WHEN 'TokensPromptRollup' THEN '($1->>''TokensPromptRollup'')::INT'
        WHEN 'TokensCompletionRollup' THEN '($1->>''TokensCompletionRollup'')::INT'
        WHEN 'Temperature' THEN '($1->>''Temperature'')::DECIMAL(3, 2)'
        WHEN 'TopP' THEN '($1->>''TopP'')::DECIMAL(3, 2)'
        WHEN 'TopK' THEN '($1->>''TopK'')::INT'
        WHEN 'MinP' THEN '($1->>''MinP'')::DECIMAL(3, 2)'
        WHEN 'FrequencyPenalty' THEN '($1->>''FrequencyPenalty'')::DECIMAL(3, 2)'
        WHEN 'PresencePenalty' THEN '($1->>''PresencePenalty'')::DECIMAL(3, 2)'
        WHEN 'Seed' THEN '($1->>''Seed'')::INT'
        WHEN 'StopSequences' THEN '($1->>''StopSequences'')'
        WHEN 'ResponseFormat' THEN '($1->>''ResponseFormat'')'
        WHEN 'LogProbs' THEN '($1->>''LogProbs'')::BOOLEAN'
        WHEN 'TopLogProbs' THEN '($1->>''TopLogProbs'')::INT'
        WHEN 'DescendantCost' THEN '($1->>''DescendantCost'')::DECIMAL(19, 8)'
        WHEN 'ValidationAttemptCount' THEN '($1->>''ValidationAttemptCount'')::INT'
        WHEN 'SuccessfulValidationCount' THEN '($1->>''SuccessfulValidationCount'')::INT'
        WHEN 'FinalValidationPassed' THEN '($1->>''FinalValidationPassed'')::BOOLEAN'
        WHEN 'ValidationBehavior' THEN '($1->>''ValidationBehavior'')'
        WHEN 'RetryStrategy' THEN '($1->>''RetryStrategy'')'
        WHEN 'MaxRetriesConfigured' THEN '($1->>''MaxRetriesConfigured'')::INT'
        WHEN 'FinalValidationError' THEN '($1->>''FinalValidationError'')'
        WHEN 'ValidationErrorCount' THEN '($1->>''ValidationErrorCount'')::INT'
        WHEN 'CommonValidationError' THEN '($1->>''CommonValidationError'')'
        WHEN 'FirstAttemptAt' THEN '($1->>''FirstAttemptAt'')::TIMESTAMPTZ'
        WHEN 'LastAttemptAt' THEN '($1->>''LastAttemptAt'')::TIMESTAMPTZ'
        WHEN 'TotalRetryDurationMS' THEN '($1->>''TotalRetryDurationMS'')::INT'
        WHEN 'ValidationAttempts' THEN '($1->>''ValidationAttempts'')'
        WHEN 'ValidationSummary' THEN '($1->>''ValidationSummary'')'
        WHEN 'FailoverAttempts' THEN '($1->>''FailoverAttempts'')::INT'
        WHEN 'FailoverErrors' THEN '($1->>''FailoverErrors'')'
        WHEN 'FailoverDurations' THEN '($1->>''FailoverDurations'')'
        WHEN 'OriginalModelID' THEN '($1->>''OriginalModelID'')::UUID'
        WHEN 'OriginalRequestStartTime' THEN '($1->>''OriginalRequestStartTime'')::TIMESTAMPTZ'
        WHEN 'TotalFailoverDuration' THEN '($1->>''TotalFailoverDuration'')::INT'
        WHEN 'RerunFromPromptRunID' THEN '($1->>''RerunFromPromptRunID'')::UUID'
        WHEN 'ModelSelection' THEN '($1->>''ModelSelection'')'
        WHEN 'Status' THEN 'COALESCE(($1->>''Status''), ''Pending'')'
        WHEN 'Cancelled' THEN 'COALESCE(($1->>''Cancelled'')::BOOLEAN, FALSE)'
        WHEN 'CancellationReason' THEN '($1->>''CancellationReason'')'
        WHEN 'ModelPowerRank' THEN '($1->>''ModelPowerRank'')::INT'
        WHEN 'SelectionStrategy' THEN '($1->>''SelectionStrategy'')'
        WHEN 'CacheHit' THEN 'COALESCE(($1->>''CacheHit'')::BOOLEAN, FALSE)'
        WHEN 'CacheKey' THEN '($1->>''CacheKey'')'
        WHEN 'JudgeID' THEN '($1->>''JudgeID'')::UUID'
        WHEN 'JudgeScore' THEN '($1->>''JudgeScore'')::FLOAT(53)'
        WHEN 'WasSelectedResult' THEN 'COALESCE(($1->>''WasSelectedResult'')::BOOLEAN, FALSE)'
        WHEN 'StreamingEnabled' THEN 'COALESCE(($1->>''StreamingEnabled'')::BOOLEAN, FALSE)'
        WHEN 'FirstTokenTime' THEN '($1->>''FirstTokenTime'')::INT'
        WHEN 'ErrorDetails' THEN '($1->>''ErrorDetails'')'
        WHEN 'ChildPromptID' THEN '($1->>''ChildPromptID'')::UUID'
        WHEN 'QueueTime' THEN '($1->>''QueueTime'')::INT'
        WHEN 'PromptTime' THEN '($1->>''PromptTime'')::INT'
        WHEN 'CompletionTime' THEN '($1->>''CompletionTime'')::INT'
        WHEN 'ModelSpecificResponseDetails' THEN '($1->>''ModelSpecificResponseDetails'')'
        WHEN 'EffortLevel' THEN '($1->>''EffortLevel'')::INT'
        WHEN 'RunName' THEN '($1->>''RunName'')'
        WHEN 'Comments' THEN '($1->>''Comments'')'
        WHEN 'TestRunID' THEN '($1->>''TestRunID'')::UUID'
        WHEN 'AssistantPrefill' THEN '($1->>''AssistantPrefill'')'
        WHEN 'TokensCacheRead' THEN '($1->>''TokensCacheRead'')::INT'
        WHEN 'TokensCacheWrite' THEN '($1->>''TokensCacheWrite'')::INT'
        WHEN 'TokensCacheReadRollup' THEN '($1->>''TokensCacheReadRollup'')::INT'
        WHEN 'TokensCacheWriteRollup' THEN '($1->>''TokensCacheWriteRollup'')::INT'
        WHEN 'InputUnitsUsed' THEN '($1->>''InputUnitsUsed'')::DECIMAL(19, 8)'
        WHEN 'OutputUnitsUsed' THEN '($1->>''OutputUnitsUsed'')::DECIMAL(19, 8)'
        WHEN 'UsageTypeID' THEN '($1->>''UsageTypeID'')::UUID'
        WHEN 'ToolCallingMode' THEN '($1->>''ToolCallingMode'')'
        WHEN 'UserID' THEN '($1->>''UserID'')::UUID'
            END;
            v_col_list := v_col_list || ', ' || quote_ident(v_field_name);
            v_val_list := v_val_list || ', ' || v_cast_expr;
        END IF;
    END LOOP;

    v_sql := format(
        'INSERT INTO "__mj"."AIPromptRun" (%s) VALUES (%s)',
        v_col_list,
        v_val_list
    );
    -- Pass p_data as a positional parameter so the cast expressions inside
    -- v_val_list (which reference $1) can read the JSONB payload.
    EXECUTE v_sql USING p_data;

    RETURN QUERY
    SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM "__mj"."AIPromptRun"
    WHERE "ID" = v_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPromptRun" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPromptRun" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPromptRun" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: spUpdateAIPromptRun
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIPromptRun (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIPromptRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIPromptRun"(p_data JSONB)
RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ)
AS $$
#variable_conflict use_column
DECLARE
    v_id UUID := (p_data->>'ID')::UUID;
    v_updated_count INTEGER;
BEGIN
    IF p_data IS NULL OR NOT (p_data ? 'ID') THEN
        RAISE EXCEPTION 'spUpdateAIPromptRun: p_data must include "ID"';
    END IF;

    UPDATE "__mj"."AIPromptRun"
    SET
        "PromptID" = CASE WHEN p_data ? 'PromptID' THEN (p_data->>'PromptID')::UUID ELSE "PromptID" END,
        "ModelID" = CASE WHEN p_data ? 'ModelID' THEN (p_data->>'ModelID')::UUID ELSE "ModelID" END,
        "VendorID" = CASE WHEN p_data ? 'VendorID' THEN (p_data->>'VendorID')::UUID ELSE "VendorID" END,
        "AgentID" = CASE WHEN p_data ? 'AgentID' THEN (p_data->>'AgentID')::UUID ELSE "AgentID" END,
        "ConfigurationID" = CASE WHEN p_data ? 'ConfigurationID' THEN (p_data->>'ConfigurationID')::UUID ELSE "ConfigurationID" END,
        "RunAt" = CASE WHEN p_data ? 'RunAt' THEN (p_data->>'RunAt')::TIMESTAMPTZ ELSE "RunAt" END,
        "CompletedAt" = CASE WHEN p_data ? 'CompletedAt' THEN (p_data->>'CompletedAt')::TIMESTAMPTZ ELSE "CompletedAt" END,
        "ExecutionTimeMS" = CASE WHEN p_data ? 'ExecutionTimeMS' THEN (p_data->>'ExecutionTimeMS')::INT ELSE "ExecutionTimeMS" END,
        "Messages" = CASE WHEN p_data ? 'Messages' THEN (p_data->>'Messages') ELSE "Messages" END,
        "Result" = CASE WHEN p_data ? 'Result' THEN (p_data->>'Result') ELSE "Result" END,
        "TokensUsed" = CASE WHEN p_data ? 'TokensUsed' THEN (p_data->>'TokensUsed')::INT ELSE "TokensUsed" END,
        "TokensPrompt" = CASE WHEN p_data ? 'TokensPrompt' THEN (p_data->>'TokensPrompt')::INT ELSE "TokensPrompt" END,
        "TokensCompletion" = CASE WHEN p_data ? 'TokensCompletion' THEN (p_data->>'TokensCompletion')::INT ELSE "TokensCompletion" END,
        "TotalCost" = CASE WHEN p_data ? 'TotalCost' THEN (p_data->>'TotalCost')::DECIMAL(19, 8) ELSE "TotalCost" END,
        "Success" = CASE WHEN p_data ? 'Success' THEN (p_data->>'Success')::BOOLEAN ELSE "Success" END,
        "ErrorMessage" = CASE WHEN p_data ? 'ErrorMessage' THEN (p_data->>'ErrorMessage') ELSE "ErrorMessage" END,
        "ParentID" = CASE WHEN p_data ? 'ParentID' THEN (p_data->>'ParentID')::UUID ELSE "ParentID" END,
        "RunType" = CASE WHEN p_data ? 'RunType' THEN (p_data->>'RunType') ELSE "RunType" END,
        "ExecutionOrder" = CASE WHEN p_data ? 'ExecutionOrder' THEN (p_data->>'ExecutionOrder')::INT ELSE "ExecutionOrder" END,
        "Cost" = CASE WHEN p_data ? 'Cost' THEN (p_data->>'Cost')::DECIMAL(19, 8) ELSE "Cost" END,
        "CostCurrency" = CASE WHEN p_data ? 'CostCurrency' THEN (p_data->>'CostCurrency') ELSE "CostCurrency" END,
        "TokensUsedRollup" = CASE WHEN p_data ? 'TokensUsedRollup' THEN (p_data->>'TokensUsedRollup')::INT ELSE "TokensUsedRollup" END,
        "TokensPromptRollup" = CASE WHEN p_data ? 'TokensPromptRollup' THEN (p_data->>'TokensPromptRollup')::INT ELSE "TokensPromptRollup" END,
        "TokensCompletionRollup" = CASE WHEN p_data ? 'TokensCompletionRollup' THEN (p_data->>'TokensCompletionRollup')::INT ELSE "TokensCompletionRollup" END,
        "Temperature" = CASE WHEN p_data ? 'Temperature' THEN (p_data->>'Temperature')::DECIMAL(3, 2) ELSE "Temperature" END,
        "TopP" = CASE WHEN p_data ? 'TopP' THEN (p_data->>'TopP')::DECIMAL(3, 2) ELSE "TopP" END,
        "TopK" = CASE WHEN p_data ? 'TopK' THEN (p_data->>'TopK')::INT ELSE "TopK" END,
        "MinP" = CASE WHEN p_data ? 'MinP' THEN (p_data->>'MinP')::DECIMAL(3, 2) ELSE "MinP" END,
        "FrequencyPenalty" = CASE WHEN p_data ? 'FrequencyPenalty' THEN (p_data->>'FrequencyPenalty')::DECIMAL(3, 2) ELSE "FrequencyPenalty" END,
        "PresencePenalty" = CASE WHEN p_data ? 'PresencePenalty' THEN (p_data->>'PresencePenalty')::DECIMAL(3, 2) ELSE "PresencePenalty" END,
        "Seed" = CASE WHEN p_data ? 'Seed' THEN (p_data->>'Seed')::INT ELSE "Seed" END,
        "StopSequences" = CASE WHEN p_data ? 'StopSequences' THEN (p_data->>'StopSequences') ELSE "StopSequences" END,
        "ResponseFormat" = CASE WHEN p_data ? 'ResponseFormat' THEN (p_data->>'ResponseFormat') ELSE "ResponseFormat" END,
        "LogProbs" = CASE WHEN p_data ? 'LogProbs' THEN (p_data->>'LogProbs')::BOOLEAN ELSE "LogProbs" END,
        "TopLogProbs" = CASE WHEN p_data ? 'TopLogProbs' THEN (p_data->>'TopLogProbs')::INT ELSE "TopLogProbs" END,
        "DescendantCost" = CASE WHEN p_data ? 'DescendantCost' THEN (p_data->>'DescendantCost')::DECIMAL(19, 8) ELSE "DescendantCost" END,
        "ValidationAttemptCount" = CASE WHEN p_data ? 'ValidationAttemptCount' THEN (p_data->>'ValidationAttemptCount')::INT ELSE "ValidationAttemptCount" END,
        "SuccessfulValidationCount" = CASE WHEN p_data ? 'SuccessfulValidationCount' THEN (p_data->>'SuccessfulValidationCount')::INT ELSE "SuccessfulValidationCount" END,
        "FinalValidationPassed" = CASE WHEN p_data ? 'FinalValidationPassed' THEN (p_data->>'FinalValidationPassed')::BOOLEAN ELSE "FinalValidationPassed" END,
        "ValidationBehavior" = CASE WHEN p_data ? 'ValidationBehavior' THEN (p_data->>'ValidationBehavior') ELSE "ValidationBehavior" END,
        "RetryStrategy" = CASE WHEN p_data ? 'RetryStrategy' THEN (p_data->>'RetryStrategy') ELSE "RetryStrategy" END,
        "MaxRetriesConfigured" = CASE WHEN p_data ? 'MaxRetriesConfigured' THEN (p_data->>'MaxRetriesConfigured')::INT ELSE "MaxRetriesConfigured" END,
        "FinalValidationError" = CASE WHEN p_data ? 'FinalValidationError' THEN (p_data->>'FinalValidationError') ELSE "FinalValidationError" END,
        "ValidationErrorCount" = CASE WHEN p_data ? 'ValidationErrorCount' THEN (p_data->>'ValidationErrorCount')::INT ELSE "ValidationErrorCount" END,
        "CommonValidationError" = CASE WHEN p_data ? 'CommonValidationError' THEN (p_data->>'CommonValidationError') ELSE "CommonValidationError" END,
        "FirstAttemptAt" = CASE WHEN p_data ? 'FirstAttemptAt' THEN (p_data->>'FirstAttemptAt')::TIMESTAMPTZ ELSE "FirstAttemptAt" END,
        "LastAttemptAt" = CASE WHEN p_data ? 'LastAttemptAt' THEN (p_data->>'LastAttemptAt')::TIMESTAMPTZ ELSE "LastAttemptAt" END,
        "TotalRetryDurationMS" = CASE WHEN p_data ? 'TotalRetryDurationMS' THEN (p_data->>'TotalRetryDurationMS')::INT ELSE "TotalRetryDurationMS" END,
        "ValidationAttempts" = CASE WHEN p_data ? 'ValidationAttempts' THEN (p_data->>'ValidationAttempts') ELSE "ValidationAttempts" END,
        "ValidationSummary" = CASE WHEN p_data ? 'ValidationSummary' THEN (p_data->>'ValidationSummary') ELSE "ValidationSummary" END,
        "FailoverAttempts" = CASE WHEN p_data ? 'FailoverAttempts' THEN (p_data->>'FailoverAttempts')::INT ELSE "FailoverAttempts" END,
        "FailoverErrors" = CASE WHEN p_data ? 'FailoverErrors' THEN (p_data->>'FailoverErrors') ELSE "FailoverErrors" END,
        "FailoverDurations" = CASE WHEN p_data ? 'FailoverDurations' THEN (p_data->>'FailoverDurations') ELSE "FailoverDurations" END,
        "OriginalModelID" = CASE WHEN p_data ? 'OriginalModelID' THEN (p_data->>'OriginalModelID')::UUID ELSE "OriginalModelID" END,
        "OriginalRequestStartTime" = CASE WHEN p_data ? 'OriginalRequestStartTime' THEN (p_data->>'OriginalRequestStartTime')::TIMESTAMPTZ ELSE "OriginalRequestStartTime" END,
        "TotalFailoverDuration" = CASE WHEN p_data ? 'TotalFailoverDuration' THEN (p_data->>'TotalFailoverDuration')::INT ELSE "TotalFailoverDuration" END,
        "RerunFromPromptRunID" = CASE WHEN p_data ? 'RerunFromPromptRunID' THEN (p_data->>'RerunFromPromptRunID')::UUID ELSE "RerunFromPromptRunID" END,
        "ModelSelection" = CASE WHEN p_data ? 'ModelSelection' THEN (p_data->>'ModelSelection') ELSE "ModelSelection" END,
        "Status" = CASE WHEN p_data ? 'Status' THEN (p_data->>'Status') ELSE "Status" END,
        "Cancelled" = CASE WHEN p_data ? 'Cancelled' THEN (p_data->>'Cancelled')::BOOLEAN ELSE "Cancelled" END,
        "CancellationReason" = CASE WHEN p_data ? 'CancellationReason' THEN (p_data->>'CancellationReason') ELSE "CancellationReason" END,
        "ModelPowerRank" = CASE WHEN p_data ? 'ModelPowerRank' THEN (p_data->>'ModelPowerRank')::INT ELSE "ModelPowerRank" END,
        "SelectionStrategy" = CASE WHEN p_data ? 'SelectionStrategy' THEN (p_data->>'SelectionStrategy') ELSE "SelectionStrategy" END,
        "CacheHit" = CASE WHEN p_data ? 'CacheHit' THEN (p_data->>'CacheHit')::BOOLEAN ELSE "CacheHit" END,
        "CacheKey" = CASE WHEN p_data ? 'CacheKey' THEN (p_data->>'CacheKey') ELSE "CacheKey" END,
        "JudgeID" = CASE WHEN p_data ? 'JudgeID' THEN (p_data->>'JudgeID')::UUID ELSE "JudgeID" END,
        "JudgeScore" = CASE WHEN p_data ? 'JudgeScore' THEN (p_data->>'JudgeScore')::FLOAT(53) ELSE "JudgeScore" END,
        "WasSelectedResult" = CASE WHEN p_data ? 'WasSelectedResult' THEN (p_data->>'WasSelectedResult')::BOOLEAN ELSE "WasSelectedResult" END,
        "StreamingEnabled" = CASE WHEN p_data ? 'StreamingEnabled' THEN (p_data->>'StreamingEnabled')::BOOLEAN ELSE "StreamingEnabled" END,
        "FirstTokenTime" = CASE WHEN p_data ? 'FirstTokenTime' THEN (p_data->>'FirstTokenTime')::INT ELSE "FirstTokenTime" END,
        "ErrorDetails" = CASE WHEN p_data ? 'ErrorDetails' THEN (p_data->>'ErrorDetails') ELSE "ErrorDetails" END,
        "ChildPromptID" = CASE WHEN p_data ? 'ChildPromptID' THEN (p_data->>'ChildPromptID')::UUID ELSE "ChildPromptID" END,
        "QueueTime" = CASE WHEN p_data ? 'QueueTime' THEN (p_data->>'QueueTime')::INT ELSE "QueueTime" END,
        "PromptTime" = CASE WHEN p_data ? 'PromptTime' THEN (p_data->>'PromptTime')::INT ELSE "PromptTime" END,
        "CompletionTime" = CASE WHEN p_data ? 'CompletionTime' THEN (p_data->>'CompletionTime')::INT ELSE "CompletionTime" END,
        "ModelSpecificResponseDetails" = CASE WHEN p_data ? 'ModelSpecificResponseDetails' THEN (p_data->>'ModelSpecificResponseDetails') ELSE "ModelSpecificResponseDetails" END,
        "EffortLevel" = CASE WHEN p_data ? 'EffortLevel' THEN (p_data->>'EffortLevel')::INT ELSE "EffortLevel" END,
        "RunName" = CASE WHEN p_data ? 'RunName' THEN (p_data->>'RunName') ELSE "RunName" END,
        "Comments" = CASE WHEN p_data ? 'Comments' THEN (p_data->>'Comments') ELSE "Comments" END,
        "TestRunID" = CASE WHEN p_data ? 'TestRunID' THEN (p_data->>'TestRunID')::UUID ELSE "TestRunID" END,
        "AssistantPrefill" = CASE WHEN p_data ? 'AssistantPrefill' THEN (p_data->>'AssistantPrefill') ELSE "AssistantPrefill" END,
        "TokensCacheRead" = CASE WHEN p_data ? 'TokensCacheRead' THEN (p_data->>'TokensCacheRead')::INT ELSE "TokensCacheRead" END,
        "TokensCacheWrite" = CASE WHEN p_data ? 'TokensCacheWrite' THEN (p_data->>'TokensCacheWrite')::INT ELSE "TokensCacheWrite" END,
        "TokensCacheReadRollup" = CASE WHEN p_data ? 'TokensCacheReadRollup' THEN (p_data->>'TokensCacheReadRollup')::INT ELSE "TokensCacheReadRollup" END,
        "TokensCacheWriteRollup" = CASE WHEN p_data ? 'TokensCacheWriteRollup' THEN (p_data->>'TokensCacheWriteRollup')::INT ELSE "TokensCacheWriteRollup" END,
        "InputUnitsUsed" = CASE WHEN p_data ? 'InputUnitsUsed' THEN (p_data->>'InputUnitsUsed')::DECIMAL(19, 8) ELSE "InputUnitsUsed" END,
        "OutputUnitsUsed" = CASE WHEN p_data ? 'OutputUnitsUsed' THEN (p_data->>'OutputUnitsUsed')::DECIMAL(19, 8) ELSE "OutputUnitsUsed" END,
        "UsageTypeID" = CASE WHEN p_data ? 'UsageTypeID' THEN (p_data->>'UsageTypeID')::UUID ELSE "UsageTypeID" END,
        "ToolCallingMode" = CASE WHEN p_data ? 'ToolCallingMode' THEN (p_data->>'ToolCallingMode') ELSE "ToolCallingMode" END,
        "UserID" = CASE WHEN p_data ? 'UserID' THEN (p_data->>'UserID')::UUID ELSE "UserID" END,
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = v_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM "__mj"."AIPromptRun"
    WHERE "ID" = v_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPromptRun" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPromptRun" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPromptRun" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIPromptRun table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_prompt_run"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_prompt_run" ON "__mj"."AIPromptRun";

CREATE TRIGGER "trg_update_ai_prompt_run"
BEFORE UPDATE ON "__mj"."AIPromptRun"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_prompt_run"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: spDeleteAIPromptRun
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIPromptRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIPromptRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIPromptRun"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Delete MJ: AI Prompt Run Medias records via PromptRunID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRunMedia"
        WHERE "PromptRunID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIPromptRunMedia"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.ParentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "ParentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "ParentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.RerunFromPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "RerunFromPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "RerunFromPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Result Cache.PromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIResultCache"
        WHERE "PromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIResultCache"
        SET "PromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Agent Decision Logs.PromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AgentDecisionLog"
        WHERE "PromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AgentDecisionLog"
        SET "PromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Content Item Tags.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ContentItemTag"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."ContentItemTag"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Content Process Run Prompt Runs records via AIPromptRunID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ContentProcessRunPromptRun"
        WHERE "AIPromptRunID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteContentProcessRunPromptRun"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Conversation Compaction Runs records via PromptRunID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ConversationCompactionRun"
        WHERE "PromptRunID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteConversationCompactionRun"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Duplicate Run Detail Matches.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."DuplicateRunDetailMatch"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."DuplicateRunDetailMatch"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Field Suggestions.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."FieldSuggestion"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."FieldSuggestion"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Graph Extraction Evaluation Items.PromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."GraphExtractionEvaluationItem"
        WHERE "PromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."GraphExtractionEvaluationItem"
        SET "PromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Rubric Evaluations.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RubricEvaluation"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RubricEvaluation"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: User Routine Runs.PromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."UserRoutineRun"
        WHERE "PromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."UserRoutineRun"
        SET "PromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    DELETE FROM "__mj"."AIPromptRun"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIPromptRun" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIPromptRun" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultPromptForContextCompressionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_default_prompt_for_context_co"
            ON "__mj"."AIConfiguration" ("DefaultPromptForContextCompressionID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultPromptForContextSummarizationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_default_prompt_for_context_su"
            ON "__mj"."AIConfiguration" ("DefaultPromptForContextSummarizationID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultStorageProviderID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_default_storage_provider_id"
            ON "__mj"."AIConfiguration" ("DefaultStorageProviderID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_parent_id"
            ON "__mj"."AIConfiguration" ("ParentID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: fn_ai_configuration_parent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: AIConfiguration.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_configuration_parent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIConfiguration"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIConfiguration" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."AIConfiguration"
        WHERE "ParentID" = p_record_id
    ) ch
    WHERE
        a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: fn_ai_configuration_parent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: AIConfiguration.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_configuration_parent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "ParentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIConfiguration"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."ParentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIConfiguration" c
        INNER JOIN
            cte_descendants p ON c."ParentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."AIConfiguration" WHERE "ParentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."AIConfiguration" WHERE "ParentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: fn_ai_configuration_parent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: AIConfiguration.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_configuration_parent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIConfiguration"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIConfiguration" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: fn_ai_configuration_parent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: AIConfiguration.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_configuration_parent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "ParentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."AIConfiguration"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."ParentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."AIConfiguration" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."ParentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "ParentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: vwAIConfigurations
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Configurations
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIConfiguration
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIConfigurations"
AS
SELECT
    a.*,
    MJAIPrompt_DefaultPromptForContextCompressionID."Name" AS "DefaultPromptForContextCompression",
    MJAIPrompt_DefaultPromptForContextSummarizationID."Name" AS "DefaultPromptForContextSummarization",
    MJFileStorageProvider_DefaultStorageProviderID."Name" AS "DefaultStorageProvider",
    MJAIConfiguration_ParentID."Name" AS "Parent",
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount"
FROM
    "__mj"."AIConfiguration" AS a
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_DefaultPromptForContextCompressionID
  ON
    "a"."DefaultPromptForContextCompressionID" = MJAIPrompt_DefaultPromptForContextCompressionID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_DefaultPromptForContextSummarizationID
  ON
    "a"."DefaultPromptForContextSummarizationID" = MJAIPrompt_DefaultPromptForContextSummarizationID."ID"
LEFT OUTER JOIN
    "__mj"."FileStorageProvider" AS MJFileStorageProvider_DefaultStorageProviderID
  ON
    "a"."DefaultStorageProviderID" = MJFileStorageProvider_DefaultStorageProviderID."ID"
LEFT OUTER JOIN
    "__mj"."AIConfiguration" AS MJAIConfiguration_ParentID
  ON
    "a"."ParentID" = MJAIConfiguration_ParentID."ID"

LEFT JOIN LATERAL "__mj"."fn_ai_configuration_parent_id_get_hierarchy_meta"(a."ID", a."ParentID") AS hier_ParentID ON true
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwAIConfigurations'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwAIConfigurations'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwAIConfigurations" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwAIConfigurations" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwAIConfigurations" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwAIConfigurations" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: spCreateAIConfiguration
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIConfiguration
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIConfiguration'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIConfiguration"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_isdefault BOOLEAN DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_defaultpromptforcontextcompressionid_clear boolean DEFAULT false,
    p_defaultpromptforcontextcompressionid UUID DEFAULT NULL,
    p_defaultpromptforcontextsummarizationid_clear boolean DEFAULT false,
    p_defaultpromptforcontextsummarizationid UUID DEFAULT NULL,
    p_defaultstorageproviderid_clear boolean DEFAULT false,
    p_defaultstorageproviderid UUID DEFAULT NULL,
    p_defaultstoragerootpath_clear boolean DEFAULT false,
    p_defaultstoragerootpath varchar(500) DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIConfigurations" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIConfiguration"
        (
            "ID",
            "Name",
                "Description",
                "IsDefault",
                "Status",
                "DefaultPromptForContextCompressionID",
                "DefaultPromptForContextSummarizationID",
                "DefaultStorageProviderID",
                "DefaultStorageRootPath",
                "ParentID"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_isdefault, FALSE),
                COALESCE(p_status, 'Active'),
                CASE WHEN p_defaultpromptforcontextcompressionid_clear = true THEN NULL ELSE COALESCE(p_defaultpromptforcontextcompressionid, NULL) END,
                CASE WHEN p_defaultpromptforcontextsummarizationid_clear = true THEN NULL ELSE COALESCE(p_defaultpromptforcontextsummarizationid, NULL) END,
                CASE WHEN p_defaultstorageproviderid_clear = true THEN NULL ELSE COALESCE(p_defaultstorageproviderid, NULL) END,
                CASE WHEN p_defaultstoragerootpath_clear = true THEN NULL ELSE COALESCE(p_defaultstoragerootpath, NULL) END,
                CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIConfigurations"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIConfiguration" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIConfiguration" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: spUpdateAIConfiguration
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIConfiguration
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIConfiguration'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIConfiguration"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_isdefault BOOLEAN DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_defaultpromptforcontextcompressionid_clear boolean DEFAULT false,
    p_defaultpromptforcontextcompressionid UUID DEFAULT NULL,
    p_defaultpromptforcontextsummarizationid_clear boolean DEFAULT false,
    p_defaultpromptforcontextsummarizationid UUID DEFAULT NULL,
    p_defaultstorageproviderid_clear boolean DEFAULT false,
    p_defaultstorageproviderid UUID DEFAULT NULL,
    p_defaultstoragerootpath_clear boolean DEFAULT false,
    p_defaultstoragerootpath varchar(500) DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIConfigurations" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIConfiguration"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "IsDefault" = COALESCE(p_isdefault, "IsDefault"),
        "Status" = COALESCE(p_status, "Status"),
        "DefaultPromptForContextCompressionID" = CASE WHEN p_defaultpromptforcontextcompressionid_clear = true THEN NULL ELSE COALESCE(p_defaultpromptforcontextcompressionid, "DefaultPromptForContextCompressionID") END,
        "DefaultPromptForContextSummarizationID" = CASE WHEN p_defaultpromptforcontextsummarizationid_clear = true THEN NULL ELSE COALESCE(p_defaultpromptforcontextsummarizationid, "DefaultPromptForContextSummarizationID") END,
        "DefaultStorageProviderID" = CASE WHEN p_defaultstorageproviderid_clear = true THEN NULL ELSE COALESCE(p_defaultstorageproviderid, "DefaultStorageProviderID") END,
        "DefaultStorageRootPath" = CASE WHEN p_defaultstoragerootpath_clear = true THEN NULL ELSE COALESCE(p_defaultstoragerootpath, "DefaultStorageRootPath") END,
        "ParentID" = CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, "ParentID") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwAIConfigurations"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIConfiguration" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIConfiguration" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIConfiguration table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_configuration"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_configuration" ON "__mj"."AIConfiguration";

CREATE TRIGGER "trg_update_ai_configuration"
BEFORE UPDATE ON "__mj"."AIConfiguration"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_configuration"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: spDeleteAIConfiguration
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIConfiguration
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIConfiguration'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIConfiguration"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Set MJ: AI Agent Configurations.AIConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentConfiguration"
        WHERE "AIConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentConfiguration"
        SET "AIConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Prompts records via ConfigurationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPrompt"
        WHERE "ConfigurationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPrompt"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Rhythm Templates.DefaultAgentConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRhythmTemplate"
        WHERE "DefaultAgentConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentRhythmTemplate"
        SET "DefaultAgentConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Runs.ConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRun"
        WHERE "ConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentRun"
        SET "ConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Configuration Params records via ConfigurationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIConfigurationParam"
        WHERE "ConfigurationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIConfigurationParam"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Configurations.ParentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIConfiguration"
        WHERE "ParentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIConfiguration"
        SET "ParentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Prompt Models records via ConfigurationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptModel"
        WHERE "ConfigurationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIPromptModel"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.ConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "ConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "ConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Result Cache.ConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIResultCache"
        WHERE "ConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIResultCache"
        SET "ConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Graph Extraction Evaluation Runs.AIConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."GraphExtractionEvaluationRun"
        WHERE "AIConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."GraphExtractionEvaluationRun"
        SET "AIConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Scoped Prompt Configs.ConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ScopedPromptConfig"
        WHERE "ConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."ScopedPromptConfig"
        SET "ConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: User Routines.AgentConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."UserRoutine"
        WHERE "AgentConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."UserRoutine"
        SET "AgentConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    DELETE FROM "__mj"."AIConfiguration"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIConfiguration" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIConfiguration" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TemplateID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_template_id"
            ON "__mj"."AIPrompt" ("TemplateID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CategoryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_category_id"
            ON "__mj"."AIPrompt" ("CategoryID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_type_id"
            ON "__mj"."AIPrompt" ("TypeID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AIModelTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_ai_model_type_id"
            ON "__mj"."AIPrompt" ("AIModelTypeID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ResultSelectorPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_result_selector_prompt_id"
            ON "__mj"."AIPrompt" ("ResultSelectorPromptID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
-- Item: vwAIPrompts
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Prompts
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIPrompt
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIPrompts"
AS
SELECT
    a.*,
    MJTemplate_TemplateID."Name" AS "Template",
    MJAIPromptCategory_CategoryID."Name" AS "Category",
    MJAIPromptType_TypeID."Name" AS "Type",
    MJAIModelType_AIModelTypeID."Name" AS "AIModelType",
    MJAIPrompt_ResultSelectorPromptID."Name" AS "ResultSelectorPrompt"
FROM
    "__mj"."AIPrompt" AS a
LEFT OUTER JOIN
    "__mj"."Template" AS MJTemplate_TemplateID
  ON
    "a"."TemplateID" = MJTemplate_TemplateID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptCategory" AS MJAIPromptCategory_CategoryID
  ON
    "a"."CategoryID" = MJAIPromptCategory_CategoryID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptType" AS MJAIPromptType_TypeID
  ON
    "a"."TypeID" = MJAIPromptType_TypeID."ID"
LEFT OUTER JOIN
    "__mj"."AIModelType" AS MJAIModelType_AIModelTypeID
  ON
    "a"."AIModelTypeID" = MJAIModelType_AIModelTypeID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_ResultSelectorPromptID
  ON
    "a"."ResultSelectorPromptID" = MJAIPrompt_ResultSelectorPromptID."ID"
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwAIPrompts'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwAIPrompts'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwAIPrompts" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwAIPrompts" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwAIPrompts" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwAIPrompts" TO "cdp_Developer";
DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwAIPromptsActive"') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON "__mj"."vwAIPromptsActive" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwAIPromptsActive" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwAIPromptsActive" TO "cdp_Developer";';
  END IF;
END
$if_view_exists$;


DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwAIPromptsActive"') IS NOT NULL THEN
    EXECUTE 'SELECT "__mj"."spRebindLayeredOuterView"(''__mj'', ''vwAIPromptsActive'', ''vwAIPrompts'');';
  END IF;
END
$if_view_exists$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
-- Item: spCreateAIPrompt
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIPrompt
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIPrompt'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIPrompt"(
    p_id UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_templateid UUID DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_status varchar(50) DEFAULT NULL,
    p_responseformat varchar(20) DEFAULT NULL,
    p_modelspecificresponseformat_clear boolean DEFAULT false,
    p_modelspecificresponseformat TEXT DEFAULT NULL,
    p_aimodeltypeid_clear boolean DEFAULT false,
    p_aimodeltypeid UUID DEFAULT NULL,
    p_minpowerrank_clear boolean DEFAULT false,
    p_minpowerrank int DEFAULT NULL,
    p_selectionstrategy varchar(20) DEFAULT NULL,
    p_powerpreference varchar(20) DEFAULT NULL,
    p_parallelizationmode varchar(20) DEFAULT NULL,
    p_parallelcount_clear boolean DEFAULT false,
    p_parallelcount int DEFAULT NULL,
    p_parallelconfigparam_clear boolean DEFAULT false,
    p_parallelconfigparam varchar(100) DEFAULT NULL,
    p_outputtype varchar(50) DEFAULT NULL,
    p_outputexample_clear boolean DEFAULT false,
    p_outputexample TEXT DEFAULT NULL,
    p_validationbehavior varchar(50) DEFAULT NULL,
    p_maxretries int DEFAULT NULL,
    p_retrydelayms int DEFAULT NULL,
    p_retrystrategy varchar(20) DEFAULT NULL,
    p_resultselectorpromptid_clear boolean DEFAULT false,
    p_resultselectorpromptid UUID DEFAULT NULL,
    p_enablecaching BOOLEAN DEFAULT NULL,
    p_cachettlseconds_clear boolean DEFAULT false,
    p_cachettlseconds int DEFAULT NULL,
    p_cachematchtype varchar(20) DEFAULT NULL,
    p_cachesimilaritythreshold_clear boolean DEFAULT false,
    p_cachesimilaritythreshold float(53) DEFAULT NULL,
    p_cachemustmatchmodel BOOLEAN DEFAULT NULL,
    p_cachemustmatchvendor BOOLEAN DEFAULT NULL,
    p_cachemustmatchagent BOOLEAN DEFAULT NULL,
    p_cachemustmatchconfig BOOLEAN DEFAULT NULL,
    p_promptrole varchar(20) DEFAULT NULL,
    p_promptposition varchar(20) DEFAULT NULL,
    p_temperature_clear boolean DEFAULT false,
    p_temperature decimal(3, 2) DEFAULT NULL,
    p_topp_clear boolean DEFAULT false,
    p_topp decimal(3, 2) DEFAULT NULL,
    p_topk_clear boolean DEFAULT false,
    p_topk int DEFAULT NULL,
    p_minp_clear boolean DEFAULT false,
    p_minp decimal(3, 2) DEFAULT NULL,
    p_frequencypenalty_clear boolean DEFAULT false,
    p_frequencypenalty decimal(3, 2) DEFAULT NULL,
    p_presencepenalty_clear boolean DEFAULT false,
    p_presencepenalty decimal(3, 2) DEFAULT NULL,
    p_seed_clear boolean DEFAULT false,
    p_seed int DEFAULT NULL,
    p_stopsequences_clear boolean DEFAULT false,
    p_stopsequences varchar(1000) DEFAULT NULL,
    p_includelogprobs_clear boolean DEFAULT false,
    p_includelogprobs BOOLEAN DEFAULT NULL,
    p_toplogprobs_clear boolean DEFAULT false,
    p_toplogprobs int DEFAULT NULL,
    p_failoverstrategy varchar(50) DEFAULT NULL,
    p_failovermaxattempts_clear boolean DEFAULT false,
    p_failovermaxattempts int DEFAULT NULL,
    p_failoverdelayseconds_clear boolean DEFAULT false,
    p_failoverdelayseconds int DEFAULT NULL,
    p_failovermodelstrategy varchar(50) DEFAULT NULL,
    p_failovererrorscope varchar(50) DEFAULT NULL,
    p_effortlevel_clear boolean DEFAULT false,
    p_effortlevel int DEFAULT NULL,
    p_assistantprefill_clear boolean DEFAULT false,
    p_assistantprefill TEXT DEFAULT NULL,
    p_prefillfallbackmode varchar(20) DEFAULT NULL,
    p_requirespecificmodels BOOLEAN DEFAULT NULL,
    p_promptconfiguration_clear boolean DEFAULT false,
    p_promptconfiguration TEXT DEFAULT NULL,
    p_templatedatacapture_clear boolean DEFAULT false,
    p_templatedatacapture varchar(20) DEFAULT NULL,
    p_timeoutms_clear boolean DEFAULT false,
    p_timeoutms int DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIPrompts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIPrompt"
        (
            "ID",
            "Name",
                "Description",
                "TemplateID",
                "CategoryID",
                "TypeID",
                "Status",
                "ResponseFormat",
                "ModelSpecificResponseFormat",
                "AIModelTypeID",
                "MinPowerRank",
                "SelectionStrategy",
                "PowerPreference",
                "ParallelizationMode",
                "ParallelCount",
                "ParallelConfigParam",
                "OutputType",
                "OutputExample",
                "ValidationBehavior",
                "MaxRetries",
                "RetryDelayMS",
                "RetryStrategy",
                "ResultSelectorPromptID",
                "EnableCaching",
                "CacheTTLSeconds",
                "CacheMatchType",
                "CacheSimilarityThreshold",
                "CacheMustMatchModel",
                "CacheMustMatchVendor",
                "CacheMustMatchAgent",
                "CacheMustMatchConfig",
                "PromptRole",
                "PromptPosition",
                "Temperature",
                "TopP",
                "TopK",
                "MinP",
                "FrequencyPenalty",
                "PresencePenalty",
                "Seed",
                "StopSequences",
                "IncludeLogProbs",
                "TopLogProbs",
                "FailoverStrategy",
                "FailoverMaxAttempts",
                "FailoverDelaySeconds",
                "FailoverModelStrategy",
                "FailoverErrorScope",
                "EffortLevel",
                "AssistantPrefill",
                "PrefillFallbackMode",
                "RequireSpecificModels",
                "PromptConfiguration",
                "TemplateDataCapture",
                "TimeoutMS"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_templateid,
                CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, NULL) END,
                p_typeid,
                p_status,
                COALESCE(p_responseformat, 'Any'),
                CASE WHEN p_modelspecificresponseformat_clear = true THEN NULL ELSE COALESCE(p_modelspecificresponseformat, NULL) END,
                CASE WHEN p_aimodeltypeid_clear = true THEN NULL ELSE COALESCE(p_aimodeltypeid, NULL) END,
                CASE WHEN p_minpowerrank_clear = true THEN NULL ELSE COALESCE(p_minpowerrank, 0) END,
                COALESCE(p_selectionstrategy, 'Default'),
                COALESCE(p_powerpreference, 'Highest'),
                COALESCE(p_parallelizationmode, 'None'),
                CASE WHEN p_parallelcount_clear = true THEN NULL ELSE COALESCE(p_parallelcount, NULL) END,
                CASE WHEN p_parallelconfigparam_clear = true THEN NULL ELSE COALESCE(p_parallelconfigparam, NULL) END,
                COALESCE(p_outputtype, 'string'),
                CASE WHEN p_outputexample_clear = true THEN NULL ELSE COALESCE(p_outputexample, NULL) END,
                COALESCE(p_validationbehavior, 'Warn'),
                COALESCE(p_maxretries, 0),
                COALESCE(p_retrydelayms, 0),
                COALESCE(p_retrystrategy, 'Fixed'),
                CASE WHEN p_resultselectorpromptid_clear = true THEN NULL ELSE COALESCE(p_resultselectorpromptid, NULL) END,
                COALESCE(p_enablecaching, FALSE),
                CASE WHEN p_cachettlseconds_clear = true THEN NULL ELSE COALESCE(p_cachettlseconds, NULL) END,
                COALESCE(p_cachematchtype, 'Exact'),
                CASE WHEN p_cachesimilaritythreshold_clear = true THEN NULL ELSE COALESCE(p_cachesimilaritythreshold, NULL) END,
                COALESCE(p_cachemustmatchmodel, TRUE),
                COALESCE(p_cachemustmatchvendor, TRUE),
                COALESCE(p_cachemustmatchagent, FALSE),
                COALESCE(p_cachemustmatchconfig, FALSE),
                COALESCE(p_promptrole, 'System'),
                COALESCE(p_promptposition, 'First'),
                CASE WHEN p_temperature_clear = true THEN NULL ELSE COALESCE(p_temperature, NULL) END,
                CASE WHEN p_topp_clear = true THEN NULL ELSE COALESCE(p_topp, NULL) END,
                CASE WHEN p_topk_clear = true THEN NULL ELSE COALESCE(p_topk, NULL) END,
                CASE WHEN p_minp_clear = true THEN NULL ELSE COALESCE(p_minp, NULL) END,
                CASE WHEN p_frequencypenalty_clear = true THEN NULL ELSE COALESCE(p_frequencypenalty, NULL) END,
                CASE WHEN p_presencepenalty_clear = true THEN NULL ELSE COALESCE(p_presencepenalty, NULL) END,
                CASE WHEN p_seed_clear = true THEN NULL ELSE COALESCE(p_seed, NULL) END,
                CASE WHEN p_stopsequences_clear = true THEN NULL ELSE COALESCE(p_stopsequences, NULL) END,
                CASE WHEN p_includelogprobs_clear = true THEN NULL ELSE COALESCE(p_includelogprobs, FALSE) END,
                CASE WHEN p_toplogprobs_clear = true THEN NULL ELSE COALESCE(p_toplogprobs, NULL) END,
                COALESCE(p_failoverstrategy, 'SameModelDifferentVendor'),
                CASE WHEN p_failovermaxattempts_clear = true THEN NULL ELSE COALESCE(p_failovermaxattempts, 3) END,
                CASE WHEN p_failoverdelayseconds_clear = true THEN NULL ELSE COALESCE(p_failoverdelayseconds, 5) END,
                COALESCE(p_failovermodelstrategy, 'PreferSameModel'),
                COALESCE(p_failovererrorscope, 'All'),
                CASE WHEN p_effortlevel_clear = true THEN NULL ELSE COALESCE(p_effortlevel, NULL) END,
                CASE WHEN p_assistantprefill_clear = true THEN NULL ELSE COALESCE(p_assistantprefill, NULL) END,
                COALESCE(p_prefillfallbackmode, 'Ignore'),
                COALESCE(p_requirespecificmodels, FALSE),
                CASE WHEN p_promptconfiguration_clear = true THEN NULL ELSE COALESCE(p_promptconfiguration, NULL) END,
                CASE WHEN p_templatedatacapture_clear = true THEN NULL ELSE COALESCE(p_templatedatacapture, NULL) END,
                CASE WHEN p_timeoutms_clear = true THEN NULL ELSE COALESCE(p_timeoutms, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIPrompts"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPrompt" TO "cdp_Developer";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
-- Item: spUpdateAIPrompt
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIPrompt
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIPrompt'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIPrompt"(
    p_id UUID,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_templateid UUID DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_status varchar(50) DEFAULT NULL,
    p_responseformat varchar(20) DEFAULT NULL,
    p_modelspecificresponseformat_clear boolean DEFAULT false,
    p_modelspecificresponseformat TEXT DEFAULT NULL,
    p_aimodeltypeid_clear boolean DEFAULT false,
    p_aimodeltypeid UUID DEFAULT NULL,
    p_minpowerrank_clear boolean DEFAULT false,
    p_minpowerrank int DEFAULT NULL,
    p_selectionstrategy varchar(20) DEFAULT NULL,
    p_powerpreference varchar(20) DEFAULT NULL,
    p_parallelizationmode varchar(20) DEFAULT NULL,
    p_parallelcount_clear boolean DEFAULT false,
    p_parallelcount int DEFAULT NULL,
    p_parallelconfigparam_clear boolean DEFAULT false,
    p_parallelconfigparam varchar(100) DEFAULT NULL,
    p_outputtype varchar(50) DEFAULT NULL,
    p_outputexample_clear boolean DEFAULT false,
    p_outputexample TEXT DEFAULT NULL,
    p_validationbehavior varchar(50) DEFAULT NULL,
    p_maxretries int DEFAULT NULL,
    p_retrydelayms int DEFAULT NULL,
    p_retrystrategy varchar(20) DEFAULT NULL,
    p_resultselectorpromptid_clear boolean DEFAULT false,
    p_resultselectorpromptid UUID DEFAULT NULL,
    p_enablecaching BOOLEAN DEFAULT NULL,
    p_cachettlseconds_clear boolean DEFAULT false,
    p_cachettlseconds int DEFAULT NULL,
    p_cachematchtype varchar(20) DEFAULT NULL,
    p_cachesimilaritythreshold_clear boolean DEFAULT false,
    p_cachesimilaritythreshold float(53) DEFAULT NULL,
    p_cachemustmatchmodel BOOLEAN DEFAULT NULL,
    p_cachemustmatchvendor BOOLEAN DEFAULT NULL,
    p_cachemustmatchagent BOOLEAN DEFAULT NULL,
    p_cachemustmatchconfig BOOLEAN DEFAULT NULL,
    p_promptrole varchar(20) DEFAULT NULL,
    p_promptposition varchar(20) DEFAULT NULL,
    p_temperature_clear boolean DEFAULT false,
    p_temperature decimal(3, 2) DEFAULT NULL,
    p_topp_clear boolean DEFAULT false,
    p_topp decimal(3, 2) DEFAULT NULL,
    p_topk_clear boolean DEFAULT false,
    p_topk int DEFAULT NULL,
    p_minp_clear boolean DEFAULT false,
    p_minp decimal(3, 2) DEFAULT NULL,
    p_frequencypenalty_clear boolean DEFAULT false,
    p_frequencypenalty decimal(3, 2) DEFAULT NULL,
    p_presencepenalty_clear boolean DEFAULT false,
    p_presencepenalty decimal(3, 2) DEFAULT NULL,
    p_seed_clear boolean DEFAULT false,
    p_seed int DEFAULT NULL,
    p_stopsequences_clear boolean DEFAULT false,
    p_stopsequences varchar(1000) DEFAULT NULL,
    p_includelogprobs_clear boolean DEFAULT false,
    p_includelogprobs BOOLEAN DEFAULT NULL,
    p_toplogprobs_clear boolean DEFAULT false,
    p_toplogprobs int DEFAULT NULL,
    p_failoverstrategy varchar(50) DEFAULT NULL,
    p_failovermaxattempts_clear boolean DEFAULT false,
    p_failovermaxattempts int DEFAULT NULL,
    p_failoverdelayseconds_clear boolean DEFAULT false,
    p_failoverdelayseconds int DEFAULT NULL,
    p_failovermodelstrategy varchar(50) DEFAULT NULL,
    p_failovererrorscope varchar(50) DEFAULT NULL,
    p_effortlevel_clear boolean DEFAULT false,
    p_effortlevel int DEFAULT NULL,
    p_assistantprefill_clear boolean DEFAULT false,
    p_assistantprefill TEXT DEFAULT NULL,
    p_prefillfallbackmode varchar(20) DEFAULT NULL,
    p_requirespecificmodels BOOLEAN DEFAULT NULL,
    p_promptconfiguration_clear boolean DEFAULT false,
    p_promptconfiguration TEXT DEFAULT NULL,
    p_templatedatacapture_clear boolean DEFAULT false,
    p_templatedatacapture varchar(20) DEFAULT NULL,
    p_timeoutms_clear boolean DEFAULT false,
    p_timeoutms int DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIPrompts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIPrompt"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "TemplateID" = COALESCE(p_templateid, "TemplateID"),
        "CategoryID" = CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, "CategoryID") END,
        "TypeID" = COALESCE(p_typeid, "TypeID"),
        "Status" = COALESCE(p_status, "Status"),
        "ResponseFormat" = COALESCE(p_responseformat, "ResponseFormat"),
        "ModelSpecificResponseFormat" = CASE WHEN p_modelspecificresponseformat_clear = true THEN NULL ELSE COALESCE(p_modelspecificresponseformat, "ModelSpecificResponseFormat") END,
        "AIModelTypeID" = CASE WHEN p_aimodeltypeid_clear = true THEN NULL ELSE COALESCE(p_aimodeltypeid, "AIModelTypeID") END,
        "MinPowerRank" = CASE WHEN p_minpowerrank_clear = true THEN NULL ELSE COALESCE(p_minpowerrank, "MinPowerRank") END,
        "SelectionStrategy" = COALESCE(p_selectionstrategy, "SelectionStrategy"),
        "PowerPreference" = COALESCE(p_powerpreference, "PowerPreference"),
        "ParallelizationMode" = COALESCE(p_parallelizationmode, "ParallelizationMode"),
        "ParallelCount" = CASE WHEN p_parallelcount_clear = true THEN NULL ELSE COALESCE(p_parallelcount, "ParallelCount") END,
        "ParallelConfigParam" = CASE WHEN p_parallelconfigparam_clear = true THEN NULL ELSE COALESCE(p_parallelconfigparam, "ParallelConfigParam") END,
        "OutputType" = COALESCE(p_outputtype, "OutputType"),
        "OutputExample" = CASE WHEN p_outputexample_clear = true THEN NULL ELSE COALESCE(p_outputexample, "OutputExample") END,
        "ValidationBehavior" = COALESCE(p_validationbehavior, "ValidationBehavior"),
        "MaxRetries" = COALESCE(p_maxretries, "MaxRetries"),
        "RetryDelayMS" = COALESCE(p_retrydelayms, "RetryDelayMS"),
        "RetryStrategy" = COALESCE(p_retrystrategy, "RetryStrategy"),
        "ResultSelectorPromptID" = CASE WHEN p_resultselectorpromptid_clear = true THEN NULL ELSE COALESCE(p_resultselectorpromptid, "ResultSelectorPromptID") END,
        "EnableCaching" = COALESCE(p_enablecaching, "EnableCaching"),
        "CacheTTLSeconds" = CASE WHEN p_cachettlseconds_clear = true THEN NULL ELSE COALESCE(p_cachettlseconds, "CacheTTLSeconds") END,
        "CacheMatchType" = COALESCE(p_cachematchtype, "CacheMatchType"),
        "CacheSimilarityThreshold" = CASE WHEN p_cachesimilaritythreshold_clear = true THEN NULL ELSE COALESCE(p_cachesimilaritythreshold, "CacheSimilarityThreshold") END,
        "CacheMustMatchModel" = COALESCE(p_cachemustmatchmodel, "CacheMustMatchModel"),
        "CacheMustMatchVendor" = COALESCE(p_cachemustmatchvendor, "CacheMustMatchVendor"),
        "CacheMustMatchAgent" = COALESCE(p_cachemustmatchagent, "CacheMustMatchAgent"),
        "CacheMustMatchConfig" = COALESCE(p_cachemustmatchconfig, "CacheMustMatchConfig"),
        "PromptRole" = COALESCE(p_promptrole, "PromptRole"),
        "PromptPosition" = COALESCE(p_promptposition, "PromptPosition"),
        "Temperature" = CASE WHEN p_temperature_clear = true THEN NULL ELSE COALESCE(p_temperature, "Temperature") END,
        "TopP" = CASE WHEN p_topp_clear = true THEN NULL ELSE COALESCE(p_topp, "TopP") END,
        "TopK" = CASE WHEN p_topk_clear = true THEN NULL ELSE COALESCE(p_topk, "TopK") END,
        "MinP" = CASE WHEN p_minp_clear = true THEN NULL ELSE COALESCE(p_minp, "MinP") END,
        "FrequencyPenalty" = CASE WHEN p_frequencypenalty_clear = true THEN NULL ELSE COALESCE(p_frequencypenalty, "FrequencyPenalty") END,
        "PresencePenalty" = CASE WHEN p_presencepenalty_clear = true THEN NULL ELSE COALESCE(p_presencepenalty, "PresencePenalty") END,
        "Seed" = CASE WHEN p_seed_clear = true THEN NULL ELSE COALESCE(p_seed, "Seed") END,
        "StopSequences" = CASE WHEN p_stopsequences_clear = true THEN NULL ELSE COALESCE(p_stopsequences, "StopSequences") END,
        "IncludeLogProbs" = CASE WHEN p_includelogprobs_clear = true THEN NULL ELSE COALESCE(p_includelogprobs, "IncludeLogProbs") END,
        "TopLogProbs" = CASE WHEN p_toplogprobs_clear = true THEN NULL ELSE COALESCE(p_toplogprobs, "TopLogProbs") END,
        "FailoverStrategy" = COALESCE(p_failoverstrategy, "FailoverStrategy"),
        "FailoverMaxAttempts" = CASE WHEN p_failovermaxattempts_clear = true THEN NULL ELSE COALESCE(p_failovermaxattempts, "FailoverMaxAttempts") END,
        "FailoverDelaySeconds" = CASE WHEN p_failoverdelayseconds_clear = true THEN NULL ELSE COALESCE(p_failoverdelayseconds, "FailoverDelaySeconds") END,
        "FailoverModelStrategy" = COALESCE(p_failovermodelstrategy, "FailoverModelStrategy"),
        "FailoverErrorScope" = COALESCE(p_failovererrorscope, "FailoverErrorScope"),
        "EffortLevel" = CASE WHEN p_effortlevel_clear = true THEN NULL ELSE COALESCE(p_effortlevel, "EffortLevel") END,
        "AssistantPrefill" = CASE WHEN p_assistantprefill_clear = true THEN NULL ELSE COALESCE(p_assistantprefill, "AssistantPrefill") END,
        "PrefillFallbackMode" = COALESCE(p_prefillfallbackmode, "PrefillFallbackMode"),
        "RequireSpecificModels" = COALESCE(p_requirespecificmodels, "RequireSpecificModels"),
        "PromptConfiguration" = CASE WHEN p_promptconfiguration_clear = true THEN NULL ELSE COALESCE(p_promptconfiguration, "PromptConfiguration") END,
        "TemplateDataCapture" = CASE WHEN p_templatedatacapture_clear = true THEN NULL ELSE COALESCE(p_templatedatacapture, "TemplateDataCapture") END,
        "TimeoutMS" = CASE WHEN p_timeoutms_clear = true THEN NULL ELSE COALESCE(p_timeoutms, "TimeoutMS") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwAIPrompts"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPrompt" TO "cdp_Developer";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIPrompt table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_prompt"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_prompt" ON "__mj"."AIPrompt";

CREATE TRIGGER "trg_update_ai_prompt"
BEFORE UPDATE ON "__mj"."AIPrompt"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_prompt"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
-- Item: spDeleteAIPrompt
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIPrompt
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIPrompt'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIPrompt"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Set MJ: AI Agent Actions.CompactPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentAction"
        WHERE "CompactPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentAction"
        SET "CompactPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Prompts records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPrompt"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPrompt"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Steps.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentStep"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentStep"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Types.SystemPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentType"
        WHERE "SystemPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentType"
        SET "SystemPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Types.ContextCompressionPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentType"
        WHERE "ContextCompressionPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentType"
        SET "ContextCompressionPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Types.ConversationSummaryPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentType"
        WHERE "ConversationSummaryPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentType"
        SET "ConversationSummaryPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agents.ContextCompressionPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "ContextCompressionPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "ContextCompressionPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agents.ConversationSummaryPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "ConversationSummaryPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "ConversationSummaryPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Configurations.DefaultPromptForContextCompressionID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIConfiguration"
        WHERE "DefaultPromptForContextCompressionID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIConfiguration"
        SET "DefaultPromptForContextCompressionID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Configurations.DefaultPromptForContextSummarizationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIConfiguration"
        WHERE "DefaultPromptForContextSummarizationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIConfiguration"
        SET "DefaultPromptForContextSummarizationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Prompt Models records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptModel"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIPromptModel"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Prompt Runs records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIPromptRun"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.JudgeID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "JudgeID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "JudgeID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.ChildPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "ChildPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "ChildPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Prompts.ResultSelectorPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPrompt"
        WHERE "ResultSelectorPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPrompt"
        SET "ResultSelectorPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Result Cache records via AIPromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIResultCache"
        WHERE "AIPromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIResultCache"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Actions.DefaultCompactPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Action"
        WHERE "DefaultCompactPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Action"
        SET "DefaultCompactPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Entity Documents.ReasoningPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."EntityDocument"
        WHERE "ReasoningPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."EntityDocument"
        SET "ReasoningPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Feature Pipeline Versions.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."FeaturePipelineVersion"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."FeaturePipelineVersion"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Feature Value Caches records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."FeatureValueCache"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteFeatureValueCache"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Feature Values.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."FeatureValue"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."FeatureValue"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Graph Extraction Evaluation Runs.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."GraphExtractionEvaluationRun"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."GraphExtractionEvaluationRun"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Record Processes.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RecordProcess"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RecordProcess"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Scoped Prompt Configs records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ScopedPromptConfig"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteScopedPromptConfig"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Scoped Prompt Parts records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ScopedPromptPart"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteScopedPromptPart"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Tasks.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Task"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Task"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    DELETE FROM "__mj"."AIPrompt"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIPrompt" TO "cdp_Developer";

/* SQL text to sync entity unique keys (4 added, 0 updated, 0 removed) — G3 parity with SQL Server migration */
INSERT INTO __mj."EntityUniqueKey" ("ID", "EntityID", "Name", "FieldNames", "FilterDefinition") SELECT '4b1313f1-df1e-4c05-b3dc-9a26375ebba7', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0', 'UQ_GraphScorecardMeasure_Run_Name_Group', 'ScorecardRunID,MeasureName,MeasureGroup', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityUniqueKey" existing WHERE existing."EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND existing."Name" = 'UQ_GraphScorecardMeasure_Run_Name_Group');
INSERT INTO __mj."EntityUniqueKey" ("ID", "EntityID", "Name", "FieldNames", "FilterDefinition") SELECT '48305bfd-4f22-44e4-9a74-b267448bb43a', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'UX_GraphMetricTrigEvt_OpenBreach', 'MetricTriggerID', '([EventType]=N''Breached'' AND ([Status] IN (N''Open'', N''Acknowledged'')))' WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityUniqueKey" existing WHERE existing."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND existing."Name" = 'UX_GraphMetricTrigEvt_OpenBreach');
INSERT INTO __mj."EntityUniqueKey" ("ID", "EntityID", "Name", "FieldNames", "FilterDefinition") SELECT '257d34a7-eaee-4c5e-9c0e-e7d8a009ba74', 'F967CB64-3229-46C8-93BB-C46296A199EF', 'UX_AIAgentLearningCycleProposal_ApprovalRequestID', 'ApprovalRequestID', '([ApprovalRequestID] IS NOT NULL)' WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityUniqueKey" existing WHERE existing."EntityID" = 'F967CB64-3229-46C8-93BB-C46296A199EF' AND existing."Name" = 'UX_AIAgentLearningCycleProposal_ApprovalRequestID');
INSERT INTO __mj."EntityUniqueKey" ("ID", "EntityID", "Name", "FieldNames", "FilterDefinition") SELECT '72bb48b8-fa1b-4aae-856c-2f9cc92608a7', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'UQ_GraphMetricTrigger_Concept_Name', 'GraphConceptID,Name', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityUniqueKey" existing WHERE existing."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND existing."Name" = 'UQ_GraphMetricTrigger_Concept_Name');

/* SQL text to sync entity indexes (36 added, 0 updated, 0 removed) — G3 parity with SQL Server migration */
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '995517f7-28c5-496b-805f-5f6dfbdc9e2a', '03BDCB52-1A3A-408A-8079-879493A8598A', 'IX_GraphEdge_Graph_Status_Source', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND existing."Name" = 'IX_GraphEdge_Graph_Status_Source');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'e9e76b05-a5e3-4eac-80dd-31dc1916a579', ei."ID", '5BC1F666-BD19-4B25-A790-E4BD6453B4D1', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND ei."Name" = 'IX_GraphEdge_Graph_Status_Source' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '5148ac40-5d7d-41eb-a213-8a6a20fb94a5', ei."ID", '453D84D9-2C94-4CB7-BB03-75F83287D5EF', NULL, 2, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND ei."Name" = 'IX_GraphEdge_Graph_Status_Source' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'd08968ca-3b11-4d3f-9579-a2710b60dda0', ei."ID", '51C1997C-7BB6-4974-9D43-71FA0C6D0061', NULL, 3, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND ei."Name" = 'IX_GraphEdge_Graph_Status_Source' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 3);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'a7bf0adc-9f04-4f04-bbf4-c0c68c1411a1', ei."ID", 'B6AD65D4-2F89-4DCF-A51E-DCC8F279D829', NULL, 4, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND ei."Name" = 'IX_GraphEdge_Graph_Status_Source' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 4);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '2e0d8c06-9684-4ce2-9c5f-ddd944beee27', '03BDCB52-1A3A-408A-8079-879493A8598A', 'IX_GraphEdge_Graph_Status_Target', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND existing."Name" = 'IX_GraphEdge_Graph_Status_Target');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'c208331c-68a1-4a01-a11e-ef5c54e9f0be', ei."ID", '5BC1F666-BD19-4B25-A790-E4BD6453B4D1', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND ei."Name" = 'IX_GraphEdge_Graph_Status_Target' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'ab62423f-0801-4e41-a00e-d537f6ef0327', ei."ID", '453D84D9-2C94-4CB7-BB03-75F83287D5EF', NULL, 2, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND ei."Name" = 'IX_GraphEdge_Graph_Status_Target' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'e26f4ce4-a6d0-4bc7-af91-77d8e93f5f26', ei."ID", 'C70DA047-5A00-4B2E-9C8F-57C09DBCA697', NULL, 3, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND ei."Name" = 'IX_GraphEdge_Graph_Status_Target' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 3);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '19854b08-4ee5-46ab-a6df-0bf9f2d554b7', ei."ID", '8AB5EC93-7DE4-4547-9996-1BAD159B650B', NULL, 4, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '03BDCB52-1A3A-408A-8079-879493A8598A' AND ei."Name" = 'IX_GraphEdge_Graph_Status_Target' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 4);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '40fb95a1-3321-4227-a0c8-872187008321', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'IX_GraphScorecardRun_Graph_StartedAt', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND existing."Name" = 'IX_GraphScorecardRun_Graph_StartedAt');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '8cc6a077-3dd9-4008-b472-5928a9bc8f4c', ei."ID", '8240783D-1DDA-4544-89D5-65AC18A2684E', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND ei."Name" = 'IX_GraphScorecardRun_Graph_StartedAt' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '6fb4affc-4f31-43cb-82ab-e71b5c412e1a', ei."ID", '5AB86C40-7DA2-4F68-BC08-2E887D075FBE', NULL, 2, 'Key', 'DESC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND ei."Name" = 'IX_GraphScorecardRun_Graph_StartedAt' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'c41dc037-21de-4146-85a2-b1575f070d31', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'PK_GraphScorecardRun', 'BTree', 'CLUSTERED', TRUE, TRUE, TRUE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND existing."Name" = 'PK_GraphScorecardRun');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'b14d55e3-de1d-410e-94cf-3644b474fe73', ei."ID", '2566AFBB-04CB-4900-86B2-AF6BF8617C88', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND ei."Name" = 'PK_GraphScorecardRun' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '09ae45f3-5be4-4687-b56a-835d650db695', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'IX_GraphExtEvalRun_Corpus_Tier_StartedAt', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND existing."Name" = 'IX_GraphExtEvalRun_Corpus_Tier_StartedAt');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'db0664ea-62ed-45f3-a303-32bda6e6daca', ei."ID", '1B3500EF-4D3B-403B-8DB0-952C9E5B9D7E', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'IX_GraphExtEvalRun_Corpus_Tier_StartedAt' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '0e6775ab-a6a6-44f5-877a-d4e408575d75', ei."ID", '867F4F4E-8AAF-467E-BB6C-B0AB0B2C8C17', NULL, 2, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'IX_GraphExtEvalRun_Corpus_Tier_StartedAt' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'c1a89e9c-462f-4141-998d-95df8e09f825', ei."ID", '6C685BE9-A500-4786-B9B1-E258739C3CD5', NULL, 3, 'Key', 'DESC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'IX_GraphExtEvalRun_Corpus_Tier_StartedAt' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 3);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '71adca3d-0927-4390-93a2-368dccb158df', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'PK_GraphExtractionEvaluationRun', 'BTree', 'CLUSTERED', TRUE, TRUE, TRUE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND existing."Name" = 'PK_GraphExtractionEvaluationRun');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '3d86f3cc-25fe-4a31-91f8-8eb71240c47c', ei."ID", '432EF13A-CE5B-456B-9EA9-F65878DD9913', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'PK_GraphExtractionEvaluationRun' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '15156ac7-049e-43d9-a680-921bb1333dc3', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0', 'PK_GraphScorecardMeasure', 'BTree', 'CLUSTERED', TRUE, TRUE, TRUE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND existing."Name" = 'PK_GraphScorecardMeasure');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '51d171cf-6717-4bb6-b375-50b430b2d545', ei."ID", 'D31DCB5E-D089-4932-8425-F536E5DC2E01', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND ei."Name" = 'PK_GraphScorecardMeasure' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'add5dd09-c34f-48d6-8e56-91e0ef68be03', 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0', 'UQ_GraphScorecardMeasure_Run_Name_Group', 'BTree', 'NONCLUSTERED', TRUE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND existing."Name" = 'UQ_GraphScorecardMeasure_Run_Name_Group');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'd28bedf8-4c8a-4527-b37f-dcdee58ac520', ei."ID", '18B5FBC5-94AD-4057-9C07-41C2216F3416', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND ei."Name" = 'UQ_GraphScorecardMeasure_Run_Name_Group' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'e1e32288-3d1b-4508-88df-05181fa850d9', ei."ID", 'FC19555D-75BE-4981-96D5-0CF6F1A768F6', NULL, 2, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND ei."Name" = 'UQ_GraphScorecardMeasure_Run_Name_Group' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'd8e529b5-8133-4c28-a140-96b8493979a5', ei."ID", '1495F95A-1EF6-451F-9B0F-B65ED78A76F8', NULL, 3, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'B63C33A1-692E-4320-8D0C-8F51AE3CADD0' AND ei."Name" = 'UQ_GraphScorecardMeasure_Run_Name_Group' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 3);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '171edfcc-58ea-4cd9-bbcb-c4966ba568a4', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'IX_GraphMetricTrigEvt_Graph_Status', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND existing."Name" = 'IX_GraphMetricTrigEvt_Graph_Status');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '66a434ab-1261-4faa-ab2d-f549a335f8a2', ei."ID", '025F1334-17A7-4C43-B4C7-CFC49642B11C', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND ei."Name" = 'IX_GraphMetricTrigEvt_Graph_Status' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'fce32268-a1ee-436e-8c1d-6980d199b213', ei."ID", 'CEE09B73-21CF-4AFF-9209-85857D741202', NULL, 2, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND ei."Name" = 'IX_GraphMetricTrigEvt_Graph_Status' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '0d784a1c-9125-4ae0-a3c7-21861ef941f0', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'IX_GraphMetricTrigEvt_Trigger_Time', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND existing."Name" = 'IX_GraphMetricTrigEvt_Trigger_Time');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'd7f5790b-c7b7-4698-8f67-0938e2d93acc', ei."ID", 'BFCD7FBB-9A61-4418-A11D-3B6C29A9A782', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND ei."Name" = 'IX_GraphMetricTrigEvt_Trigger_Time' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '96a57c5b-4a62-4952-ba20-97b4195f18e5', ei."ID", '9C29C12E-7323-4C26-B431-84DFB9DB6F9B', NULL, 2, 'Key', 'DESC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND ei."Name" = 'IX_GraphMetricTrigEvt_Trigger_Time' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '0892c5d0-4b09-4555-9ca4-6e6af4db8437', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'PK_GraphMetricTriggerEvent', 'BTree', 'CLUSTERED', TRUE, TRUE, TRUE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND existing."Name" = 'PK_GraphMetricTriggerEvent');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '1b5dbac8-ed43-4053-94d6-004d12c8bef8', ei."ID", 'D3B5AA97-9E48-4320-8E30-40C8FDEC77EA', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND ei."Name" = 'PK_GraphMetricTriggerEvent' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'fe7c68de-b69d-445e-9fb0-236424a64d24', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'UX_GraphMetricTrigEvt_OpenBreach', 'BTree', 'NONCLUSTERED', TRUE, FALSE, FALSE, '([EventType]=N''Breached'' AND ([Status] IN (N''Open'', N''Acknowledged'')))', FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND existing."Name" = 'UX_GraphMetricTrigEvt_OpenBreach');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'fa706a79-9153-4e44-9366-0f71d52ba534', ei."ID", 'BFCD7FBB-9A61-4418-A11D-3B6C29A9A782', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND ei."Name" = 'UX_GraphMetricTrigEvt_OpenBreach' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'b4d395a2-c039-4767-9101-9e485021a0d2', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90', 'IX_GraphExtEvalItem_Run_Doc', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND existing."Name" = 'IX_GraphExtEvalItem_Run_Doc');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '342ee064-a411-456d-9636-b27f40431b22', ei."ID", 'FFCEFEA7-81CC-48BA-A965-B85BBB2D1AC4', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND ei."Name" = 'IX_GraphExtEvalItem_Run_Doc' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'c0a6128e-9a6e-4c18-a708-1fb22700d99f', ei."ID", '6322243B-1D72-40BE-9F7A-37808D39F117', NULL, 2, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND ei."Name" = 'IX_GraphExtEvalItem_Run_Doc' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'd6c19cef-55be-4c02-b7d9-5e5005302fd3', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90', 'IX_GraphExtEvalItem_Run_Kind_Outcome', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND existing."Name" = 'IX_GraphExtEvalItem_Run_Kind_Outcome');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '40d6e501-7fe0-49d6-bc6b-0068e9515c56', ei."ID", 'FFCEFEA7-81CC-48BA-A965-B85BBB2D1AC4', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND ei."Name" = 'IX_GraphExtEvalItem_Run_Kind_Outcome' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '9e965e25-4a07-42be-a459-6aec8909ca9f', ei."ID", '9DEA71CA-6BB1-4A59-867C-54CBE82B9213', NULL, 2, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND ei."Name" = 'IX_GraphExtEvalItem_Run_Kind_Outcome' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '60f8b19d-5b28-4e6d-a327-0f94b864b5df', ei."ID", '9E73C318-1B91-414C-BC87-EDFE634A8BE3', NULL, 3, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND ei."Name" = 'IX_GraphExtEvalItem_Run_Kind_Outcome' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 3);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'a8273631-cfd1-4871-90a3-63fbc6eeb6d3', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90', 'PK_GraphExtractionEvaluationItem', 'BTree', 'CLUSTERED', TRUE, TRUE, TRUE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND existing."Name" = 'PK_GraphExtractionEvaluationItem');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'bdf59e97-ed15-47c6-969e-bcbd22e10572', ei."ID", '5B800A55-99E2-48DC-B3F0-CDEA8347852F', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND ei."Name" = 'PK_GraphExtractionEvaluationItem' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '48073b4a-b9cf-47fc-8f61-c3b2c847d7a4', 'F967CB64-3229-46C8-93BB-C46296A199EF', 'UX_AIAgentLearningCycleProposal_ApprovalRequestID', 'BTree', 'NONCLUSTERED', TRUE, FALSE, FALSE, '([ApprovalRequestID] IS NOT NULL)', FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'F967CB64-3229-46C8-93BB-C46296A199EF' AND existing."Name" = 'UX_AIAgentLearningCycleProposal_ApprovalRequestID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '28e3a6f7-497c-4ad0-a93c-7a15bfc20084', ei."ID", '916FDBFC-E213-4AA4-B994-D3F8CB20B32C', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'F967CB64-3229-46C8-93BB-C46296A199EF' AND ei."Name" = 'UX_AIAgentLearningCycleProposal_ApprovalRequestID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '0b231bf5-ec10-4935-aa8c-4ee880caa5bf', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'IX_GraphMetricTrigger_Graph_Active', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND existing."Name" = 'IX_GraphMetricTrigger_Graph_Active');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '9daf778c-399b-4fb9-ab5b-5ba47724d2bc', ei."ID", '79DDCCB8-F788-4982-BD3A-F400CCE02C90', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'IX_GraphMetricTrigger_Graph_Active' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'bac7c93f-0a04-4103-a28b-a7c32d95732a', ei."ID", 'E8A546A7-B7CF-4F36-9DDE-8E449A58DE47', NULL, 2, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'IX_GraphMetricTrigger_Graph_Active' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '0a2e057c-b2b0-436e-a63b-4be354d3c74c', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'PK_GraphMetricTrigger', 'BTree', 'CLUSTERED', TRUE, TRUE, TRUE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND existing."Name" = 'PK_GraphMetricTrigger');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '67f3bd22-f2f8-4c11-9cec-9e8de6ca9a60', ei."ID", '84EE6DA1-D567-41C6-96FC-82A27978484F', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'PK_GraphMetricTrigger' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '3829be8d-f8f4-4fd6-8bb4-e4df532eb3f6', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'UQ_GraphMetricTrigger_Concept_Name', 'BTree', 'NONCLUSTERED', TRUE, FALSE, FALSE, NULL, FALSE, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND existing."Name" = 'UQ_GraphMetricTrigger_Concept_Name');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'aa947a81-74c3-4050-a53d-90efdfaadd7f', ei."ID", 'B405B3B7-FB07-4631-A1CA-7EC086598A89', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'UQ_GraphMetricTrigger_Concept_Name' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '1d0a1723-06b0-43bf-90fd-67840865182a', ei."ID", '945703FA-28B9-4A56-9786-63DDDD4F9D3C', NULL, 2, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'UQ_GraphMetricTrigger_Concept_Name' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 2);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'ea7151d4-f53e-4350-9b87-c8053915a58d', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'IDX_AUTO_MJ_FKEY_GraphScorecardRun_ExtractionEvaluationRunID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphScorecardRun_ExtractionEvaluationRunID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '7c284f7a-a198-49cf-84e0-e15ce3cda658', ei."ID", '59D937B9-131A-4778-A256-1FEFCE6DB2D9', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphScorecardRun_ExtractionEvaluationRunID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'e8f5bcc8-9bdf-47db-8dda-e7eb02226671', '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757', 'IDX_AUTO_MJ_FKEY_GraphScorecardRun_ScheduledJobRunID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphScorecardRun_ScheduledJobRunID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'ffbe137a-45b8-4409-a76e-e134525c28be', ei."ID", '75E79971-0691-4BC4-A8C5-008C6C741BA8', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '3CBFD508-5E5B-41BE-8CAD-F32E6C8A7757' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphScorecardRun_ScheduledJobRunID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'f55fccdd-5c65-4f46-b575-e905dcc3d9fe', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_AIConfigurationID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_AIConfigurationID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '632f92eb-fce2-43c5-88f3-6807b949b8c3', ei."ID", '0FDF25BD-8211-4473-ABAA-2FA9D6116FCC', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_AIConfigurationID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '72760888-6df7-4e57-a24d-22fd5ee29fcc', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_AIModelID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_AIModelID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '592bbe70-7434-4d90-9412-8f53ab86c530', ei."ID", 'AAE8EEB2-4968-4A1D-916C-15A3A779955F', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_AIModelID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'e6759d56-a46b-4e38-8bf8-9e2fba535236', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_AuditRequestID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_AuditRequestID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '6f8d1b00-41c5-4d22-a9f9-08c92631b4c1', ei."ID", '30F03AEF-B40F-42DF-9283-3116BCF119AA', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_AuditRequestID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '5ca7f8ac-746b-479b-85a9-543387cfedec', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_GraphID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_GraphID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '32a83b53-1003-4be3-873a-e1c857334934', ei."ID", '6FDF40EC-90B2-4AFD-B22A-85D9B8A712AC', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_GraphID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'd687725a-d1cf-49b3-aa8c-f1592cc3c37d', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_PromptID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_PromptID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'f96a1c11-cea7-4b2b-a98f-b2c50ba78f6b', ei."ID", 'BB48AF38-E3B6-4E8F-91C5-9C543509EEFA', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_PromptID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '3193c601-5ca9-4d8f-a729-5da95a59a3e8', '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F', 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_ScheduledJobRunID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_ScheduledJobRunID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'fff26c8e-3899-4702-9e34-7136e3765468', ei."ID", 'BCFDF597-5C15-4822-B380-CF4262DBC126', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = '5F35D66A-90BF-4111-ABFE-BA52C4A15B9F' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationRun_ScheduledJobRunID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '35c6aa4a-553b-48b9-b534-29a90ae11eba', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'IDX_AUTO_MJ_FKEY_GraphMetricTriggerEvent_AcknowledgedByUserID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTriggerEvent_AcknowledgedByUserID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'cb0a7d89-11d9-4238-91a1-2a968f5b5902', ei."ID", '4D4D9D53-289F-46B7-9678-C092C37AC8C9', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTriggerEvent_AcknowledgedByUserID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '0c02a9ec-23ef-413c-a678-40c7d20341d5', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'IDX_AUTO_MJ_FKEY_GraphMetricTriggerEvent_QueryID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTriggerEvent_QueryID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '3f3da2a3-5e75-440e-9931-0eded02373f4', ei."ID", 'CF1A7581-FC8E-46E4-84B4-9498167B4A36', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTriggerEvent_QueryID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '85f9b8d7-06eb-421a-81b6-4f913e9a11fa', 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A', 'IDX_AUTO_MJ_FKEY_GraphMetricTriggerEvent_ScheduledJobRunID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTriggerEvent_ScheduledJobRunID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'eef27f32-afae-4e9c-8de1-d496013a4569', ei."ID", '5431734F-7824-4EF0-BDBC-C93C11D0F84E', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'CB292A25-675F-41DF-83BF-4C1DD6C4A00A' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTriggerEvent_ScheduledJobRunID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '5ce63c3b-f31c-4d6c-8b6d-6f1a5ed087da', 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90', 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationItem_PromptRunID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationItem_PromptRunID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '4561c217-964b-44c5-809e-881ecaf47a22', ei."ID", '56CEE961-57B0-4DD3-A56F-363A43DA1717', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'E45840B7-E80C-4B27-A5EE-F577E8EB6C90' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphExtractionEvaluationItem_PromptRunID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'c2764bda-6271-4eeb-8793-498ed05bfa83', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_ActionID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_ActionID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '973098b3-f204-413d-972e-74b54f90630d', ei."ID", '35832220-99F6-4222-A247-E7F1CFFC95FB', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_ActionID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'e7b5b3c7-683a-4cae-9633-45759d53a0c5', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_NotifyRoleID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_NotifyRoleID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '4cc6fd05-08c5-4d0c-b519-7bc4001956a0', ei."ID", '4CE84B2D-5DA8-406C-B638-483098915ACD', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_NotifyRoleID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'b6caaf9d-52d2-4382-9e43-8c8154645a25', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_NotifyUserID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_NotifyUserID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'e62ac22f-6a84-4054-b67c-e0c8e888bbc5', ei."ID", 'D79E1B18-8EE4-4A98-AC20-C9D9F5E1F7EC', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_NotifyUserID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'a76a8ef7-6a79-4f9f-9cfe-eb3210eb6f93', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_QueryID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_QueryID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'b2fcb756-566d-441d-be99-bc867f12b093', ei."ID", '6E5080CB-4546-4258-A3E5-439AD5B8F11B', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_QueryID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
INSERT INTO __mj."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'affd2b77-4d9e-437f-bd6a-2d9c769a0ef4', 'FCA7911C-8946-4C48-AC2F-326A9337D39B', 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_RunAsUserID', 'BTree', 'NONCLUSTERED', FALSE, FALSE, FALSE, NULL, FALSE, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityIndex" existing WHERE existing."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND existing."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_RunAsUserID');
INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'bd1e7682-82ad-4486-9605-b3b712a292d9', ei."ID", 'B8B600F3-C3B6-4BE2-B7D3-29AB7EC07F29', NULL, 1, 'Key', 'ASC' FROM __mj."EntityIndex" ei WHERE ei."EntityID" = 'FCA7911C-8946-4C48-AC2F-326A9337D39B' AND ei."Name" = 'IDX_AUTO_MJ_FKEY_GraphMetricTrigger_RunAsUserID' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);
