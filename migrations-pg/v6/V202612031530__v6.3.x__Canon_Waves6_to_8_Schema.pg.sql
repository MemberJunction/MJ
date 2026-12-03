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
  ) ON DELETE SET NULL,
  CONSTRAINT "FK_GraphExtEvalRun_AIModel" FOREIGN KEY ("AIModelID") REFERENCES __mj."AIModel" (
    "ID"
  ),
  CONSTRAINT "FK_GraphExtEvalRun_AIConfig" FOREIGN KEY ("AIConfigurationID") REFERENCES __mj."AIConfiguration" (
    "ID"
  ),
  CONSTRAINT "FK_GraphExtEvalRun_Prompt" FOREIGN KEY ("PromptID") REFERENCES __mj."AIPrompt" (
    "ID"
  ),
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

COMMENT ON COLUMN __mj."GraphExtractionEvaluationRun"."GraphID" IS 'Optional semantic graph targeted by this evaluation run; NULL only for corpus-level runs tied to no graph (restricted to graph administrators under A56). Set to NULL if the linked graph is deleted.';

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
  ),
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
  ) ON DELETE SET NULL,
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

COMMENT ON COLUMN __mj."GraphScorecardRun"."ExtractionEvaluationRunID" IS 'Latest extraction evaluation run linked into this scorecard report for run-over-run comparison; set to NULL if that run is deleted.';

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

CREATE INDEX "IX_GraphScorecardMeasure_Run_HoldsMerge" ON __mj."GraphScorecardMeasure"("ScorecardRunID", "HoldsMerge", "TargetMet");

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

COMMENT ON COLUMN __mj."GraphMetricTrigger"."GraphID" IS 'Semantic graph owning this trigger (A56); deleting the graph cascades its triggers.';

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
  ),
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
  CONSTRAINT "CK_GraphMetricTrigEvt_Status" CHECK ("Status" IN ('Open', 'Acknowledged', 'Resolved'))
);

CREATE INDEX "IX_GraphMetricTrigEvt_Trigger_Time" ON __mj."GraphMetricTriggerEvent"("MetricTriggerID", "TriggeredAt" DESC NULLS LAST);

CREATE INDEX "IX_GraphMetricTrigEvt_Graph_Status" ON __mj."GraphMetricTriggerEvent"("GraphID", "Status");

CREATE UNIQUE INDEX "UX_GraphMetricTrigEvt_OpenBreach" ON __mj."GraphMetricTriggerEvent"("MetricTriggerID") NULLS NOT DISTINCT
WHERE
  (
    "EventType" = 'Breached' AND "Status" = 'Open'
  );

COMMENT ON TABLE __mj."GraphMetricTriggerEvent" IS 'Event log recording when a Canon GraphMetricTrigger crosses its threshold (Breached), returns to normal (Recovered), or encounters an evaluation Error (Slice 8.2 / A56 / S10), with acknowledgement and resolution tracking and a filtered unique index enforcing at most one open breach per trigger.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."ID" IS 'Primary key of the metric trigger event.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."MetricTriggerID" IS 'Parent GraphMetricTrigger definition that raised this event (derives the monitored GraphConceptID); cascades on trigger delete.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."GraphID" IS 'Semantic graph owning this trigger event for graph-scoped visibility filtering (A56).';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."QueryID" IS 'Approved measuring Query executed for this evaluation.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."ScheduledJobRunID" IS 'Optional scheduled job run during which this event was raised.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."EventType" IS 'Kind of trigger transition recorded: Breached, Recovered, or Error.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."MeasuredValue" IS 'Numeric value (DECIMAL(28,6)) returned by the measuring query when this event occurred; NULL on Error.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."ThresholdValue" IS 'Snapshot of the trigger''s primary (or lower) threshold (DECIMAL(28,6)) at event time.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."UpperThresholdValue" IS 'Snapshot of the trigger''s upper threshold (DECIMAL(28,6)) at event time for range operators.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."ComparisonOperator" IS 'Snapshot of the comparison operator evaluated when this event fired.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."Severity" IS 'Severity level of this event: Info, Warning, or Critical.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."Status" IS 'Triage lifecycle status of this event: Open, Acknowledged, or Resolved.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."AcknowledgedByUserID" IS 'User who acknowledged or resolved this event.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."AcknowledgedAt" IS 'UTC timestamp when this event was acknowledged.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."Details" IS 'Structured JSON details including query execution metadata, action invocation result, or error message.';

COMMENT ON COLUMN __mj."GraphMetricTriggerEvent"."TriggeredAt" IS 'UTC timestamp when the threshold crossing or error event was raised.';

/* ============================================================================= */
/* 7. GraphEdge Source/Target Lookup Indexes Matching Active GraphEngine Readers (S5) */
/*    Accelerates filtered lookups by (GraphID, Status, Source/Target) in */
/*    GraphEngine.ts (lines 2368 and 2412); Description and Attributes remain */
/*    key-lookup columns rather than included payload. */
/* ============================================================================= */
CREATE INDEX "IX_GraphEdge_Graph_Status_Source" ON __mj."GraphEdge"("GraphID", "Status", "SourceEntityID", "SourceRecordID") INCLUDE ("EdgeTypeID", "TargetEntityID", "TargetRecordID", "Weight", "Origin", "Confidence", "AuthorityTierID");

CREATE INDEX "IX_GraphEdge_Graph_Status_Target" ON __mj."GraphEdge"("GraphID", "Status", "TargetEntityID", "TargetRecordID") INCLUDE ("EdgeTypeID", "SourceEntityID", "SourceRecordID", "Weight", "Origin", "Confidence", "AuthorityTierID");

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
    '5291692d-106b-45da-829e-2c844b8c974c',
    'MJ: Graph Metric Trigger Events',
    'Graph Metric Trigger Events',
    'Event log recording when a Canon GraphMetricTrigger crosses its threshold (Breached), returns to normal (Recovered), or encounters an evaluation Error (Slice 8.2 / A56 / S10), with acknowledgement and resolution tracking and a filtered unique index enforcing at most one open breach per trigger.',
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
    '5291692d-106b-45da-829e-2c844b8c974c',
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
  CAST('5291692d-106b-45da-829e-2c844b8c974c' AS UUID),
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
      "EntityID" = CAST('5291692d-106b-45da-829e-2c844b8c974c' AS UUID)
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
  CAST('5291692d-106b-45da-829e-2c844b8c974c' AS UUID),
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
      "EntityID" = CAST('5291692d-106b-45da-829e-2c844b8c974c' AS UUID)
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
  CAST('5291692d-106b-45da-829e-2c844b8c974c' AS UUID),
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
      "EntityID" = CAST('5291692d-106b-45da-829e-2c844b8c974c' AS UUID)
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
    '1cfe3152-0862-4d30-afa8-33239b22af39',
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
    '1cfe3152-0862-4d30-afa8-33239b22af39',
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
  CAST('1cfe3152-0862-4d30-afa8-33239b22af39' AS UUID),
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
      "EntityID" = CAST('1cfe3152-0862-4d30-afa8-33239b22af39' AS UUID)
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
  CAST('1cfe3152-0862-4d30-afa8-33239b22af39' AS UUID),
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
      "EntityID" = CAST('1cfe3152-0862-4d30-afa8-33239b22af39' AS UUID)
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
  CAST('1cfe3152-0862-4d30-afa8-33239b22af39' AS UUID),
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
      "EntityID" = CAST('1cfe3152-0862-4d30-afa8-33239b22af39' AS UUID)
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
    '43250e35-ece6-4858-8d36-df82ae953964',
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
    '43250e35-ece6-4858-8d36-df82ae953964',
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
  CAST('43250e35-ece6-4858-8d36-df82ae953964' AS UUID),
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
      "EntityID" = CAST('43250e35-ece6-4858-8d36-df82ae953964' AS UUID)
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
  CAST('43250e35-ece6-4858-8d36-df82ae953964' AS UUID),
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
      "EntityID" = CAST('43250e35-ece6-4858-8d36-df82ae953964' AS UUID)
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
  CAST('43250e35-ece6-4858-8d36-df82ae953964' AS UUID),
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
      "EntityID" = CAST('43250e35-ece6-4858-8d36-df82ae953964' AS UUID)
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
    '0cb3e057-97d1-41c8-bff8-52605a8fa2cd',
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
    '0cb3e057-97d1-41c8-bff8-52605a8fa2cd',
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
  CAST('0cb3e057-97d1-41c8-bff8-52605a8fa2cd' AS UUID),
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
      "EntityID" = CAST('0cb3e057-97d1-41c8-bff8-52605a8fa2cd' AS UUID)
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
  CAST('0cb3e057-97d1-41c8-bff8-52605a8fa2cd' AS UUID),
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
      "EntityID" = CAST('0cb3e057-97d1-41c8-bff8-52605a8fa2cd' AS UUID)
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
  CAST('0cb3e057-97d1-41c8-bff8-52605a8fa2cd' AS UUID),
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
      "EntityID" = CAST('0cb3e057-97d1-41c8-bff8-52605a8fa2cd' AS UUID)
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
    '959b1a71-0c03-41bc-a145-39bf2947a46f',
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
    '959b1a71-0c03-41bc-a145-39bf2947a46f',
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
  CAST('959b1a71-0c03-41bc-a145-39bf2947a46f' AS UUID),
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
      "EntityID" = CAST('959b1a71-0c03-41bc-a145-39bf2947a46f' AS UUID)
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
  CAST('959b1a71-0c03-41bc-a145-39bf2947a46f' AS UUID),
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
      "EntityID" = CAST('959b1a71-0c03-41bc-a145-39bf2947a46f' AS UUID)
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
  CAST('959b1a71-0c03-41bc-a145-39bf2947a46f' AS UUID),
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
      "EntityID" = CAST('959b1a71-0c03-41bc-a145-39bf2947a46f' AS UUID)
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
    'df5bd994-0306-49a0-8d83-0b4dbc146160',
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
    'df5bd994-0306-49a0-8d83-0b4dbc146160',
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
  CAST('df5bd994-0306-49a0-8d83-0b4dbc146160' AS UUID),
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
      "EntityID" = CAST('df5bd994-0306-49a0-8d83-0b4dbc146160' AS UUID)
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
  CAST('df5bd994-0306-49a0-8d83-0b4dbc146160' AS UUID),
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
      "EntityID" = CAST('df5bd994-0306-49a0-8d83-0b4dbc146160' AS UUID)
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
  CAST('df5bd994-0306-49a0-8d83-0b4dbc146160' AS UUID),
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
      "EntityID" = CAST('df5bd994-0306-49a0-8d83-0b4dbc146160' AS UUID)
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
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4155a71b-adc5-4684-80c2-2245fea4ad27' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4155a71b-adc5-4684-80c2-2245fea4ad27', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'ID', 'ID', 'Primary key of the metric trigger definition.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c4668983-b4fe-4805-8ec5-cb9dc1482cfa' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'GraphID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c4668983-b4fe-4805-8ec5-cb9dc1482cfa', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'GraphID', 'Graph ID', 'Semantic graph owning this trigger (A56); deleting the graph cascades its triggers.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '1A487757-9198-4346-85CE-8A5374E82FE9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '285a5ef7-be4f-4cce-9c2e-88e5546a4cda' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'GraphConceptID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('285a5ef7-be4f-4cce-9c2e-88e5546a4cda', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'GraphConceptID', 'Graph Concept ID', 'Metric GraphConcept monitored by this trigger; deleting the concept cascades its triggers so evidence retraction never blocks on trigger FKs.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '593e7bc3-eac3-492a-84a9-82902c8f8faf' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'QueryID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('593e7bc3-eac3-492a-84a9-82902c8f8faf', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'QueryID', 'Query ID', 'Optional explicit measuring Query; when NULL (including after a linked Query is deleted), the sweep resolves the concept''s approved Measures edge query (or records an Error event if none exists).', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '1B248F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '51ebd7c0-00f1-4c2d-9a92-776d34e458d6' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'RunAsUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('51ebd7c0-00f1-4c2d-9a92-776d34e458d6', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'RunAsUserID', 'Run As User ID', 'Required user whose permissions govern executing the measuring query during scheduled sweeps (S10).', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'eb5c2ef9-15ad-4f8a-b8c4-950c84eb8528' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eb5c2ef9-15ad-4f8a-b8c4-950c84eb8528', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'Name', 'Name', 'Unique display name of this trigger within the monitored metric concept.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3a982bcd-567a-48aa-a5da-5547db052c1a' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3a982bcd-567a-48aa-a5da-5547db052c1a', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'Description', 'Description', 'Human-readable description of the business condition this trigger watches.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '82496af8-90f4-48b4-b8d0-8607a14c598e' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'ValueFieldName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('82496af8-90f4-48b4-b8d0-8607a14c598e', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'ValueFieldName', 'Value Field Name', 'Name of the numeric result column returned by the measuring query to compare against the threshold.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '644d511f-4fc8-4bd9-ac4c-573bed2bfc38' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'ComparisonOperator')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('644d511f-4fc8-4bd9-ac4c-573bed2bfc38', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'ComparisonOperator', 'Comparison Operator', 'Comparison operator applied between the measured value and threshold bounds.', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '643b1776-c715-468c-9eae-dbbcb10ff491' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'ThresholdValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('643b1776-c715-468c-9eae-dbbcb10ff491', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'ThresholdValue', 'Threshold Value', 'Primary (or lower-bound, for range operators) numeric threshold value (DECIMAL(28,6)).', 'decimal', 13, 28, 6, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '87287886-838c-4c97-8933-3439229d336b' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'UpperThresholdValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('87287886-838c-4c97-8933-3439229d336b', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'UpperThresholdValue', 'Upper Threshold Value', 'Upper-bound numeric threshold (DECIMAL(28,6)) required for Outside Range and Inside Range operators; NULL otherwise.', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bd5177b8-8dd6-4a4b-9bfb-754a92b909ac' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'Severity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bd5177b8-8dd6-4a4b-9bfb-754a92b909ac', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'Severity', 'Severity', 'Severity level stamped on raised events: Info, Warning, or Critical.', 'nvarchar', 40, 0, 0, FALSE, 'Warning', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4dc967da-df76-4240-b102-3942ea0771c2' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'CooldownMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4dc967da-df76-4240-b102-3942ea0771c2', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'CooldownMinutes', 'Cooldown Minutes', 'Minimum minutes between consecutive breach events for this trigger (0 disables cooldown throttling).', 'int', 4, 10, 0, FALSE, '(60)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '118aa9c0-08db-46be-bea2-551d93c55ca1' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('118aa9c0-08db-46be-bea2-551d93c55ca1', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'IsActive', 'Is Active', 'Whether this trigger is evaluated on scheduled sweeps.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4b58a8f7-238b-4563-bf55-558500f4d221' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'ActionID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4b58a8f7-238b-4563-bf55-558500f4d221', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'ActionID', 'Action ID', 'Optional MJ Action invoked when a breach event fires.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '38248F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7752dc79-9c09-4c06-bb22-a79d6c394100' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'NotifyUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7752dc79-9c09-4c06-bb22-a79d6c394100', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'NotifyUserID', 'Notify User ID', 'Optional user notified when a breach event fires.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4d100290-1a5d-48eb-8492-7633c5451017' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'NotifyRoleID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4d100290-1a5d-48eb-8492-7633c5451017', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'NotifyRoleID', 'Notify Role ID', 'Optional role notified when a breach event fires.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7b680d8f-5ce9-4bc2-b604-eaa576baf17c' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'QueryParameters')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7b680d8f-5ce9-4bc2-b604-eaa576baf17c', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'QueryParameters', 'Query Parameters', 'Optional JSON object of named parameters passed to the measuring query.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6b313b76-db8f-4710-88ff-660c0da10d9b' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6b313b76-db8f-4710-88ff-660c0da10d9b', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8ec93f37-7331-4ed6-b5da-dade3577109b' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8ec93f37-7331-4ed6-b5da-dade3577109b', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '83e3f9e3-8f90-4688-9aca-f90dc2622646' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('83e3f9e3-8f90-4688-9aca-f90dc2622646', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'ID', 'ID', 'Primary key of the metric trigger event.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8a9649ea-4970-4ffa-89f8-42351e604609' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'MetricTriggerID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8a9649ea-4970-4ffa-89f8-42351e604609', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'MetricTriggerID', 'Metric Trigger ID', 'Parent GraphMetricTrigger definition that raised this event (derives the monitored GraphConceptID); cascades on trigger delete.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b9aefbf8-4646-47e2-88ea-3246afa76909' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'GraphID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b9aefbf8-4646-47e2-88ea-3246afa76909', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'GraphID', 'Graph ID', 'Semantic graph owning this trigger event for graph-scoped visibility filtering (A56).', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '1A487757-9198-4346-85CE-8A5374E82FE9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '30df1b0b-8bb0-42af-8849-58e1affdf968' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'QueryID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('30df1b0b-8bb0-42af-8849-58e1affdf968', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'QueryID', 'Query ID', 'Approved measuring Query executed for this evaluation.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '1B248F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd80b79be-f036-41ff-b197-58a48eca76ad' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d80b79be-f036-41ff-b197-58a48eca76ad', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'ScheduledJobRunID', 'Scheduled Job Run ID', 'Optional scheduled job run during which this event was raised.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '05853432-5E13-4F2A-8618-77857ADF17FA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f03d7df3-b275-41fa-b1ae-0bb4817cfae2' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'EventType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f03d7df3-b275-41fa-b1ae-0bb4817cfae2', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'EventType', 'Event Type', 'Kind of trigger transition recorded: Breached, Recovered, or Error.', 'nvarchar', 40, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9b72662c-9cb3-4bf7-9afe-df0d5a78ed50' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'MeasuredValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9b72662c-9cb3-4bf7-9afe-df0d5a78ed50', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'MeasuredValue', 'Measured Value', 'Numeric value (DECIMAL(28,6)) returned by the measuring query when this event occurred; NULL on Error.', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0011e531-a813-4f84-8362-d504913b8d14' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'ThresholdValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0011e531-a813-4f84-8362-d504913b8d14', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'ThresholdValue', 'Threshold Value', 'Snapshot of the trigger''s primary (or lower) threshold (DECIMAL(28,6)) at event time.', 'decimal', 13, 28, 6, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '75198e9f-9208-49d9-8675-011ca19f7fbe' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'UpperThresholdValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('75198e9f-9208-49d9-8675-011ca19f7fbe', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'UpperThresholdValue', 'Upper Threshold Value', 'Snapshot of the trigger''s upper threshold (DECIMAL(28,6)) at event time for range operators.', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0e408acb-e202-4ba2-8001-073f146d30b9' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'ComparisonOperator')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0e408acb-e202-4ba2-8001-073f146d30b9', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'ComparisonOperator', 'Comparison Operator', 'Snapshot of the comparison operator evaluated when this event fired.', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bc35a8bb-743c-4f68-8dfc-af0d00e9eef3' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'Severity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bc35a8bb-743c-4f68-8dfc-af0d00e9eef3', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'Severity', 'Severity', 'Severity level of this event: Info, Warning, or Critical.', 'nvarchar', 40, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4510511c-b053-45c4-9215-7730e20497ef' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4510511c-b053-45c4-9215-7730e20497ef', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'Status', 'Status', 'Triage lifecycle status of this event: Open, Acknowledged, or Resolved.', 'nvarchar', 40, 0, 0, FALSE, 'Open', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4eea9a4c-8f9a-450f-b7e5-913ee9e48b71' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'AcknowledgedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4eea9a4c-8f9a-450f-b7e5-913ee9e48b71', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'AcknowledgedByUserID', 'Acknowledged By User ID', 'User who acknowledged or resolved this event.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '795a9345-5c60-4478-ae45-3fe6811fa9d7' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'AcknowledgedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('795a9345-5c60-4478-ae45-3fe6811fa9d7', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'AcknowledgedAt', 'Acknowledged At', 'UTC timestamp when this event was acknowledged.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2610969a-6d55-4580-aa3f-0b2f0f6bac97' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'Details')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2610969a-6d55-4580-aa3f-0b2f0f6bac97', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'Details', 'Details', 'Structured JSON details including query execution metadata, action invocation result, or error message.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a9615e2e-9127-4a80-aad9-f58150215bae' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'TriggeredAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a9615e2e-9127-4a80-aad9-f58150215bae', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'TriggeredAt', 'Triggered At', 'UTC timestamp when the threshold crossing or error event was raised.', 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f0770e70-9050-4124-9c7c-97ea7a614486' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f0770e70-9050-4124-9c7c-97ea7a614486', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a413f518-9c30-4212-ab34-c8b015d40dbf' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a413f518-9c30-4212-ab34-c8b015d40dbf', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3c6901eb-7022-43bf-922d-077f05e68160' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3c6901eb-7022-43bf-922d-077f05e68160', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ID', 'ID', 'Primary key of the extraction evaluation run.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'de3603d3-7975-4c56-ba90-7bc86c0e9508' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'CorpusName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('de3603d3-7975-4c56-ba90-7bc86c0e9508', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'CorpusName', 'Corpus Name', 'Name of the gold-set evaluation corpus scored in this run.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '740340fd-357b-48d9-9dac-0304fbc88e8d' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'CorpusVersion')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('740340fd-357b-48d9-9dac-0304fbc88e8d', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'CorpusVersion', 'Corpus Version', 'Version identifier of the gold-set corpus.', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ae966325-1a26-40de-8ac2-0d50a4ff59c0' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ScorerVersion')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ae966325-1a26-40de-8ac2-0d50a4ff59c0', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ScorerVersion', 'Scorer Version', 'Version of the gold-set scorer (e.g., 1.4.1 under D73) used to compute these scores.', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd212e476-df54-43e9-9a44-bdea34aca2e4' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ExtractorName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d212e476-df54-43e9-9a44-bdea34aca2e4', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ExtractorName', 'Extractor Name', 'Identifier of the extractor pipeline or configuration evaluated.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4da3da9a-cab6-4440-8bf0-e82eab3c81c4' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'Tier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4da3da9a-cab6-4440-8bf0-e82eab3c81c4', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'Tier', 'Tier', 'Extraction evaluation tier (D57/D59): Strong, Draft, or Replay.', 'nvarchar', 60, 0, 0, FALSE, 'Strong', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '63b10afb-b862-49f9-9d49-ffe18cfc9ec2' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'CountsTowardQuality')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('63b10afb-b862-49f9-9d49-ffe18cfc9ec2', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'CountsTowardQuality', 'Counts Toward Quality', 'Whether this run counts toward Canon quality scorecards; always 0 for Replay tier runs (D59).', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '71b11d7e-83da-4488-af0e-2d093f918714' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'GraphID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('71b11d7e-83da-4488-af0e-2d093f918714', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'GraphID', 'Graph ID', 'Optional semantic graph targeted by this evaluation run; NULL only for corpus-level runs tied to no graph (restricted to graph administrators under A56). Set to NULL if the linked graph is deleted.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '1A487757-9198-4346-85CE-8A5374E82FE9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '45ed4cc3-8fbc-42f8-9fc5-d22f7d124e84' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'AIModelID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('45ed4cc3-8fbc-42f8-9fc5-d22f7d124e84', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'AIModelID', 'AI Model ID', 'Primary AI model executed by the extractor during this run.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'FD238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9f7b3cd5-9344-408c-a7b8-5be360ed0d83' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'AIConfigurationID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9f7b3cd5-9344-408c-a7b8-5be360ed0d83', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'AIConfigurationID', 'AI Configuration ID', 'AI Configuration (strong/draft tier) resolved for this extraction run.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '6AE1BBF0-2085-4D2F-B724-219DC4212026', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '002cf211-e99f-4d3c-a2bb-fed15875fc6f' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'PromptID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('002cf211-e99f-4d3c-a2bb-fed15875fc6f', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'PromptID', 'Prompt ID', 'AI Prompt executed for concept and edge extraction.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '73AD0238-8B56-EF11-991A-6045BDEBA539', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2b5b65af-ca3f-4234-ab1b-687281ebe764' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'PromptHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2b5b65af-ca3f-4234-ab1b-687281ebe764', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'PromptHash', 'Prompt Hash', 'SHA-256 hex digest of the extraction prompt template text at run time.', 'nvarchar', 128, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '10cdf576-973d-43f5-ad05-deca4f94dbfb' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'EffortLevel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('10cdf576-973d-43f5-ad05-deca4f94dbfb', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'EffortLevel', 'Effort Level', 'Optional model reasoning effort level configured for this run.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '36e1e09a-1c41-4c72-b696-cc3d9b1bbdb8' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('36e1e09a-1c41-4c72-b696-cc3d9b1bbdb8', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ScheduledJobRunID', 'Scheduled Job Run ID', 'Optional scheduled job run that triggered this evaluation.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '05853432-5E13-4F2A-8618-77857ADF17FA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6c55b25f-edd8-4241-8201-1ecee4acf77f' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'AuditRequestID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6c55b25f-edd8-4241-8201-1ecee4acf77f', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'AuditRequestID', 'Audit Request ID', 'Optional D69 MJ: AI Agent Requests record raised for human verification of the judged precision sample.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'F3C49FE2-B5D9-40D4-8562-6596261772A0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4145764c-0762-4d7e-a02e-29add736dd08' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4145764c-0762-4d7e-a02e-29add736dd08', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'Status', 'Status', 'Execution status of the evaluation run: Running, Completed, Failed, Cancelled, or Timeout.', 'nvarchar', 40, 0, 0, FALSE, 'Running', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4d6fb3cb-1758-46b3-b295-9f68905e800b' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'StartedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4d6fb3cb-1758-46b3-b295-9f68905e800b', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'StartedAt', 'Started At', 'UTC timestamp when the evaluation run started.', 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd7fca6db-b211-4db2-a724-aabadc7a7b97' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'CompletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d7fca6db-b211-4db2-a724-aabadc7a7b97', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'CompletedAt', 'Completed At', 'UTC timestamp when the evaluation run completed; NULL while running.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c6abab0e-053e-46af-8faf-7e11e15c5853' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'DocumentCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c6abab0e-053e-46af-8faf-7e11e15c5853', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'DocumentCount', 'Document Count', 'Number of corpus documents evaluated.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0ca9a937-1336-4b1f-9757-8940b7e8f152' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ModelCallCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0ca9a937-1336-4b1f-9757-8940b7e8f152', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ModelCallCount', 'Model Call Count', 'Total LLM calls executed across all documents in this run.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e15b82f0-dab0-4d4a-acdc-1d1a0b7f4850' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'TotalCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e15b82f0-dab0-4d4a-acdc-1d1a0b7f4850', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'TotalCostUSD', 'Total Cost USD', 'Total recorded USD spend across extraction calls in this run (DECIMAL(19,8) matching MJ cost precision).', 'decimal', 9, 19, 8, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '85ca540d-4807-4aa0-b3fb-e08d8c926af3' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'CostUnknown')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('85ca540d-4807-4aa0-b3fb-e08d8c926af3', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'CostUnknown', 'Cost Unknown', 'True when one or more model calls lacked finite USD cost reporting (A2).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '72ebd417-ad43-44d3-a5d5-30673eab28d5' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'GoldConceptCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('72ebd417-ad43-44d3-a5d5-30673eab28d5', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'GoldConceptCount', 'Gold Concept Count', 'Total gold-labeled concepts across the evaluated corpus.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '384cd289-f507-4aae-8550-d01ab2d54a64' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'PredictedConceptCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('384cd289-f507-4aae-8550-d01ab2d54a64', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'PredictedConceptCount', 'Predicted Concept Count', 'Total concepts predicted by the extractor across the corpus.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0ff27dcd-b7ee-412b-a066-79edd6adcb2d' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'MatchedConceptCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0ff27dcd-b7ee-412b-a066-79edd6adcb2d', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'MatchedConceptCount', 'Matched Concept Count', 'Number of gold concepts strictly matched by both canonical name and concept type.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c8d53cca-097e-460f-9fe1-ed88ffedafe6' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ConceptPrecision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c8d53cca-097e-460f-9fe1-ed88ffedafe6', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ConceptPrecision', 'Concept Precision', 'Micro-averaged strict concept precision in [0, 1].', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2c6a9dfb-600d-4f40-b6fb-603549e21062' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ConceptRecall')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2c6a9dfb-600d-4f40-b6fb-603549e21062', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ConceptRecall', 'Concept Recall', 'Micro-averaged strict concept recall in [0, 1] (headline D50 recall metric).', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '240c556a-d7a4-4bba-a9fa-dfeeb62a2323' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ConceptF1')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('240c556a-d7a4-4bba-a9fa-dfeeb62a2323', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ConceptF1', 'Concept F1', 'Micro-averaged strict concept F1 score in [0, 1].', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1272de43-9ee2-4c82-92c3-b0f058fcd995' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'GoldEdgeCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1272de43-9ee2-4c82-92c3-b0f058fcd995', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'GoldEdgeCount', 'Gold Edge Count', 'Total gold-labeled semantic edges across the evaluated corpus.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '451a0b81-6438-425d-96b6-26d192e31cb1' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'PredictedEdgeCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('451a0b81-6438-425d-96b6-26d192e31cb1', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'PredictedEdgeCount', 'Predicted Edge Count', 'Total semantic edges predicted by the extractor across the corpus.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd2e2972a-4cfe-482c-a53a-d0910fc68f96' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'MatchedEdgeCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d2e2972a-4cfe-482c-a53a-d0910fc68f96', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'MatchedEdgeCount', 'Matched Edge Count', 'Number of gold edges strictly matched in source, edge type, and target.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4b0a01a1-802a-412a-afa1-667c811a6eeb' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'EdgePrecision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4b0a01a1-802a-412a-afa1-667c811a6eeb', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'EdgePrecision', 'Edge Precision', 'Micro-averaged strict edge precision in [0, 1].', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e24328e3-165b-490b-803f-a0245eb56e7f' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'EdgeRecall')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e24328e3-165b-490b-803f-a0245eb56e7f', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'EdgeRecall', 'Edge Recall', 'Micro-averaged strict edge recall in [0, 1] (headline D50 edge recall metric).', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '35cecd72-f12c-4995-8686-ff9d7e14a038' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'EdgeF1')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('35cecd72-f12c-4995-8686-ff9d7e14a038', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'EdgeF1', 'Edge F1', 'Micro-averaged strict edge F1 score in [0, 1].', 'decimal', 5, 5, 4, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '237ced6c-7dfd-4e28-a066-1becad5101c1' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'NameMatchedTypeDiffersCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('237ced6c-7dfd-4e28-a066-1becad5101c1', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'NameMatchedTypeDiffersCount', 'Name Matched Type Differs Count', 'Non-gating D73 count of unmatched gold concepts whose normalized name matched a predicted concept with a different ConceptType.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bf8fbce3-a806-43f8-a4fb-27be688cae4f' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'JudgedSampleSize')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bf8fbce3-a806-43f8-a4fb-27be688cae4f', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'JudgedSampleSize', 'Judged Sample Size', 'Number of predicted concepts and edges sampled for cross-vendor judged precision (D49).', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5f588672-52a9-4420-a266-0bb6f4dbf916' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'JudgedPrecision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5f588672-52a9-4420-a266-0bb6f4dbf916', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'JudgedPrecision', 'Judged Precision', 'Cross-vendor LLM judged precision score in [0, 1] computed over the D49 sample.', 'decimal', 5, 5, 4, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '72da5dfd-1f74-426c-925c-8cce8dabd6d0' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'HumanJudgedPrecision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('72da5dfd-1f74-426c-925c-8cce8dabd6d0', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'HumanJudgedPrecision', 'Human Judged Precision', 'Human-verified judged precision score in [0, 1] computed from D69 reviewer verdicts over the sampled predicted items.', 'decimal', 5, 5, 4, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '904736a4-3554-4884-9e67-10c4ad6d542f' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'HumanJudgeAgreement')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('904736a4-3554-4884-9e67-10c4ad6d542f', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'HumanJudgeAgreement', 'Human Judge Agreement', 'Fraction in [0, 1] of sampled predicted items where the human D69 reviewer verdict agreed with the cross-vendor LLM judge.', 'decimal', 5, 5, 4, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'db704d25-3d71-4f2c-ba99-e04a7d8bde49' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'JudgedHumanVerified')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('db704d25-3d71-4f2c-ba99-e04a7d8bde49', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'JudgedHumanVerified', 'Judged Human Verified', 'True once a human reviewer has answered the D69 audit request for the judged precision sample.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '83d2c6c6-c535-4a53-b126-153afdb1f7f9' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'Details')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('83d2c6c6-c535-4a53-b126-153afdb1f7f9', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'Details', 'Details', 'Structured JSON details including domain breakdown, macro metrics, scorer options, and run provenance.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '819575be-ea52-469b-b565-565dc9390e22' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ErrorMessage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('819575be-ea52-469b-b565-565dc9390e22', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ErrorMessage', 'Error Message', 'Error diagnostic message if Status is Failed, Cancelled, or Timeout.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8d275dd1-5d8f-4d70-9849-3cd801bcfa38' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8d275dd1-5d8f-4d70-9849-3cd801bcfa38', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '49365d26-b142-4f84-8e35-b2adfababdb8' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('49365d26-b142-4f84-8e35-b2adfababdb8', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4e1d03ab-a4b8-4901-a5d4-ba016aa1b98f' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4e1d03ab-a4b8-4901-a5d4-ba016aa1b98f', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'ID', 'ID', 'Primary key of the scorecard measure row.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9d5a5123-1369-48d2-8d79-074d9e2bef68' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'ScorecardRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9d5a5123-1369-48d2-8d79-074d9e2bef68', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'ScorecardRunID', 'Scorecard Run ID', 'Parent GraphScorecardRun record; cascades on run delete.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ff7232db-e112-4334-a3ed-d7ca519b4ba8' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'MeasureName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ff7232db-e112-4334-a3ed-d7ca519b4ba8', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'MeasureName', 'Measure Name', 'Canonical name of the D50, D51, or D47 measure recorded in this row.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7759dfbc-cc49-4b19-bd69-b004464a27f3' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'MeasureGroup')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7759dfbc-cc49-4b19-bd69-b004464a27f3', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'MeasureGroup', 'Measure Group', 'Slice or group label for this measure (for example a D51 question group or impact tier; defaults to Overall).', 'nvarchar', 200, 0, 0, FALSE, 'Overall', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '630e6fa2-5172-490e-9a38-3ce319f59906' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'Unit')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('630e6fa2-5172-490e-9a38-3ce319f59906', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'Unit', 'Unit', 'Optional display unit for MeasuredValue and TargetValue (for example Ratio, Count, Minutes, Milliseconds, Tokens, or USD).', 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '00100b2d-8c8c-4d8f-8f27-d37753e30264' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'MeasuredValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('00100b2d-8c8c-4d8f-8f27-d37753e30264', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'MeasuredValue', 'Measured Value', 'Observed numeric value for this measure; NULL if not measurable on this run.', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ea76dc09-ab55-4a1a-af6a-7ba137778a55' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'TargetValue')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ea76dc09-ab55-4a1a-af6a-7ba137778a55', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'TargetValue', 'Target Value', 'Optional target threshold value defined for this measure (D50).', 'decimal', 13, 28, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e35ef9b2-75d6-4108-8499-3da0c1c2769d' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'TargetOperator')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e35ef9b2-75d6-4108-8499-3da0c1c2769d', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'TargetOperator', 'Target Operator', 'Comparison operator used to evaluate MeasuredValue against TargetValue.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b61cff4b-6a13-45e7-bab5-fea67f9fe07b' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'TargetMet')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b61cff4b-6a13-45e7-bab5-fea67f9fe07b', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'TargetMet', 'Target Met', 'Whether MeasuredValue satisfied TargetValue under TargetOperator; NULL when no target or measurement exists.', 'bit', 1, 1, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cbc0ab58-f6da-4aa8-8c1d-54f69f45c7a2' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'HoldsMerge')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cbc0ab58-f6da-4aa8-8c1d-54f69f45c7a2', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'HoldsMerge', 'Holds Merge', 'True when failing this measure blocks the D50 merge gate.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e832d99e-663f-433a-8b6e-3737ee3c7a3c' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'SampleSize')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e832d99e-663f-433a-8b6e-3737ee3c7a3c', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'SampleSize', 'Sample Size', 'Optional sample count underlying MeasuredValue (for example number of questions or decisions evaluated).', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be5e89c4-fb10-4a20-bfc6-d41d39a87842' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'Details')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be5e89c4-fb10-4a20-bfc6-d41d39a87842', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), 'Details', 'Details', 'Optional JSON breakdown or diagnostic notes for this measure.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '608fe32d-310a-4cad-8209-693ed0256daf' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('608fe32d-310a-4cad-8209-693ed0256daf', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '05ad020a-c4d1-447a-b854-89ad78ed9e70' OR ("EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('05ad020a-c4d1-447a-b854-89ad78ed9e70', '959B1A71-0C03-41BC-A145-39BF2947A46F' /* Entity: MJ: Graph Scorecard Measures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '65af9973-2208-43fb-937d-60ad26392e75' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('65af9973-2208-43fb-937d-60ad26392e75', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'ID', 'ID', 'Primary key of the Canon health scorecard run.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '84bfa863-5821-4c8a-aa98-33f71a4c7fff' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'GraphID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('84bfa863-5821-4c8a-aa98-33f71a4c7fff', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'GraphID', 'Graph ID', 'Required target graph evaluated by this scorecard run (A56); deleting the graph cascades its scorecard snapshots.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '1A487757-9198-4346-85CE-8A5374E82FE9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b2ae12e9-0125-40b6-b114-8aa8838b08c1' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b2ae12e9-0125-40b6-b114-8aa8838b08c1', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'ScheduledJobRunID', 'Scheduled Job Run ID', 'Optional scheduled job run that executed this scorecard.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '05853432-5E13-4F2A-8618-77857ADF17FA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '116f9d32-4fc2-4bad-a8d5-a1250ca4b531' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'ExtractionEvaluationRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('116f9d32-4fc2-4bad-a8d5-a1250ca4b531', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'ExtractionEvaluationRunID', 'Extraction Evaluation Run ID', 'Latest extraction evaluation run linked into this scorecard report for run-over-run comparison; set to NULL if that run is deleted.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bc971884-f92f-4c0e-8eed-3e2250eea532' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bc971884-f92f-4c0e-8eed-3e2250eea532', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'Status', 'Status', 'Run lifecycle status: Running, Completed, Failed, Cancelled, or Timeout.', 'nvarchar', 40, 0, 0, FALSE, 'Running', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a24f2783-d3a3-4381-bb3b-80990ef9504c' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'OverallHealth')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a24f2783-d3a3-4381-bb3b-80990ef9504c', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'OverallHealth', 'Overall Health', 'Overall triage verdict for this scorecard: Green, Yellow, or Red.', 'nvarchar', 40, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1bf94031-c6a4-495d-a21c-10b902756870' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'WindowDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1bf94031-c6a4-495d-a21c-10b902756870', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'WindowDays', 'Window Days', 'Trailing window in days evaluated for usage, rejections, and gap alerts.', 'int', 4, 10, 0, FALSE, '(30)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e862ad5f-066b-4df7-8c43-340661134afe' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'StartedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e862ad5f-066b-4df7-8c43-340661134afe', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'StartedAt', 'Started At', 'UTC timestamp when scorecard generation started.', 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a5539280-8f95-4830-8094-a78599345622' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'CompletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a5539280-8f95-4830-8094-a78599345622', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'CompletedAt', 'Completed At', 'UTC timestamp when scorecard generation completed.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a2ffb546-0755-44a4-9ba6-91a0eec27d8b' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'StaleApprovalCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a2ffb546-0755-44a4-9ba6-91a0eec27d8b', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'StaleApprovalCount', 'Stale Approval Count', 'Count of Canon members whose approval fingerprint is currently Stale.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '00a08627-817f-4a65-84a2-749ac5249181' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'UnusedMemberCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('00a08627-817f-4a65-84a2-749ac5249181', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'UnusedMemberCount', 'Unused Member Count', 'Count of approved Canon members with zero recorded usage in the trailing window.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7076030b-9076-4e09-befa-50707a1837c2' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'RejectedProposalCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7076030b-9076-4e09-befa-50707a1837c2', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'RejectedProposalCount', 'Rejected Proposal Count', 'Count of proposals rejected for contract or review failure in the trailing window.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ccad04a1-1d77-4f11-ae2d-1ce514f8ee84' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'OpenContradictionCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ccad04a1-1d77-4f11-ae2d-1ce514f8ee84', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'OpenContradictionCount', 'Open Contradiction Count', 'Count of open Contradicts edges awaiting human steward resolution.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '192f08f7-81c4-45c7-9018-5e26702143e0' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'GapAlertCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('192f08f7-81c4-45c7-9018-5e26702143e0', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'GapAlertCount', 'Gap Alert Count', 'Count of NO_MATCH and AMBIGUOUS_CONCEPT gap alerts recorded in the trailing window.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0120eba2-86a3-4efe-a1cb-07443ef3864d' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'NearDuplicateGroupCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0120eba2-86a3-4efe-a1cb-07443ef3864d', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'NearDuplicateGroupCount', 'Near Duplicate Group Count', 'Count of candidate near-duplicate concept clusters surfaced by MJ clustering (D67).', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9812dc05-ab60-4b8c-8789-522a1b8f9cfb' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'PolicyReversalCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9812dc05-ab60-4b8c-8789-522a1b8f9cfb', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'PolicyReversalCount', 'Policy Reversal Count', 'Count of policy-approved proposals later reversed by human review (D50 target: 0).', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '21609b62-1cf8-4e15-a358-56e83a106a7b' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'ReportJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('21609b62-1cf8-4e15-a358-56e83a106a7b', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'ReportJSON', 'Report JSON', 'Narrative JSON findings for the scorecard report (triage notes, near-duplicate cluster details, per-proposer summaries); typed D50/D51/D47 numeric measures are stored in GraphScorecardMeasure.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9b07b80b-86c0-43d6-b58d-a4feac29b7c0' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'SummaryMarkdown')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9b07b80b-86c0-43d6-b58d-a4feac29b7c0', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'SummaryMarkdown', 'Summary Markdown', 'Human-readable markdown summary of the Canon health scorecard report.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ba3f08ea-2e3c-42a3-8e9e-a71620c5fe33' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'ErrorMessage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ba3f08ea-2e3c-42a3-8e9e-a71620c5fe33', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'ErrorMessage', 'Error Message', 'Error diagnostic message if Status is Failed, Cancelled, or Timeout.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b86ca517-f8d5-40c1-85d3-d895f504a4a9' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b86ca517-f8d5-40c1-85d3-d895f504a4a9', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b7e6a4a5-ae74-4904-9fe2-230ca2d5b702' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b7e6a4a5-ae74-4904-9fe2-230ca2d5b702', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7afc0796-23d9-4381-88ff-f6d02039cb4c' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7afc0796-23d9-4381-88ff-f6d02039cb4c', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'ID', 'ID', 'Primary key of the evaluation item outcome row.', 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'eef916d8-fefa-42a2-91db-2a9338a6fcbd' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'EvaluationRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eef916d8-fefa-42a2-91db-2a9338a6fcbd', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'EvaluationRunID', 'Evaluation Run ID', 'Parent GraphExtractionEvaluationRun record.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4b3e793e-856a-400c-95f3-07542b988bd2' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'DocumentKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4b3e793e-856a-400c-95f3-07542b988bd2', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'DocumentKey', 'Document Key', 'Path or corpus document key identifying the document containing this evaluated item.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ddf0b8b4-40df-45bf-951c-bff8907b57ed' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'Domain')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ddf0b8b4-40df-45bf-951c-bff8907b57ed', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'Domain', 'Domain', 'Business domain label of the corpus document.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '422aaad7-be82-4601-8ef5-4b1cd27fbc01' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'ItemKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('422aaad7-be82-4601-8ef5-4b1cd27fbc01', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'ItemKind', 'Item Kind', 'Kind of item evaluated: Gold Concept, Gold Edge, Predicted Concept, or Predicted Edge.', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '22892f6c-81bf-4549-9fbd-217b6dfd21fb' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'ItemName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('22892f6c-81bf-4549-9fbd-217b6dfd21fb', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'ItemName', 'Item Name', 'Canonical name of the concept or source endpoint of the edge being evaluated.', 'nvarchar', 1000, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'de68d0ea-93f2-4074-9a8b-f5f5722dc35b' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'ItemType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('de68d0ea-93f2-4074-9a8b-f5f5722dc35b', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'ItemType', 'Item Type', 'ConceptType name (for Concept items) or EdgeType name (for Edge items).', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ce6c8cf4-261e-4d7c-8e67-7d682053b2d4' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'TargetItemName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ce6c8cf4-261e-4d7c-8e67-7d682053b2d4', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'TargetItemName', 'Target Item Name', 'Target endpoint canonical name when ItemKind is Gold Edge or Predicted Edge; NULL for Concept items.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '26771b8b-b395-4c45-a0e6-5cc865d20c0e' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'Outcome')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('26771b8b-b395-4c45-a0e6-5cc865d20c0e', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'Outcome', 'Outcome', 'Evaluation outcome: Found, Missed, or Name Matched Type Differs for gold items; Judged Supported or Judged Unsupported for D49 predicted items.', 'nvarchar', 80, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2dfb6dba-6c78-4d36-9e52-cdadae86f841' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'MatchedName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2dfb6dba-6c78-4d36-9e52-cdadae86f841', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'MatchedName', 'Matched Name', 'Predicted surface name that matched this gold item when Found or Name Matched Type Differs.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f72c07e2-29ac-4fda-b719-1c97f89d8f37' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'MatchedType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f72c07e2-29ac-4fda-b719-1c97f89d8f37', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'MatchedType', 'Matched Type', 'Predicted concept type or edge type when Found or Name Matched Type Differs.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8fb1b0f9-47b0-4b84-8249-071541e7f286' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'HumanVerdict')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8fb1b0f9-47b0-4b84-8249-071541e7f286', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'HumanVerdict', 'Human Verdict', 'Optional D69 human reviewer verdict (Supported, Unsupported, or Uncertain) for sampled predicted items.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bfc01798-f0cb-4c1a-9f5a-f91f1a595db9' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'PromptRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bfc01798-f0cb-4c1a-9f5a-f91f1a595db9', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'PromptRunID', 'Prompt Run ID', 'Optional link to the MJ: AI Prompt Runs record that extracted this document section.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '7C1C98D0-3978-4CE8-8E3F-C90301E59767', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '458bcc81-a8d8-4739-86bc-569afeb540b5' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'Details')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('458bcc81-a8d8-4739-86bc-569afeb540b5', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'Details', 'Details', 'Optional JSON diagnostic payload for equivalence resolution, judge rationale, and mismatch details.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f0df2bbe-ece6-41c3-b4ef-ee0491b57b38' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f0df2bbe-ece6-41c3-b4ef-ee0491b57b38', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f42534c9-b0a1-45f8-b021-c29a5a4781d0' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f42534c9-b0a1-45f8-b021-c29a5a4781d0', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync 8 entity field value row(s) for entity field ID 644D511F-4FC8-4BD9-AC4C-573BED2BFC38 */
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
    'f2772fc0-92b3-4c0a-8a6c-65a64f6b7e3f',
    '644D511F-4FC8-4BD9-AC4C-573BED2BFC38',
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
    'c257c7ce-0e41-488a-9be1-8549481bd71d',
    '644D511F-4FC8-4BD9-AC4C-573BED2BFC38',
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
    '4d9c9ae9-4ec9-4d75-9218-aea8a8a1175d',
    '644D511F-4FC8-4BD9-AC4C-573BED2BFC38',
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
    '05247040-a2b9-4b7d-9633-f961a71c3613',
    '644D511F-4FC8-4BD9-AC4C-573BED2BFC38',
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
    '249e06b9-d981-4fe9-a25b-8195646ee4ab',
    '644D511F-4FC8-4BD9-AC4C-573BED2BFC38',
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
    '7ad40eb4-44db-42b1-8c7b-496b49a38e7c',
    '644D511F-4FC8-4BD9-AC4C-573BED2BFC38',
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
    '9c738951-c978-49ef-a0db-56db1f2aaf66',
    '644D511F-4FC8-4BD9-AC4C-573BED2BFC38',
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
    '0a244a30-831e-4a15-8c47-d5ff21d26e43',
    '644D511F-4FC8-4BD9-AC4C-573BED2BFC38',
    8,
    'Outside Range',
    'Outside Range',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 644D511F-4FC8-4BD9-AC4C-573BED2BFC38 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '644D511F-4FC8-4BD9-AC4C-573BED2BFC38';

/* SQL text to sync 3 entity field value row(s) for entity field ID BD5177B8-8DD6-4A4B-9BFB-754A92B909AC */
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
    '731e0408-ae24-4d8c-993e-85ec07aa74e5',
    'BD5177B8-8DD6-4A4B-9BFB-754A92B909AC',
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
    'ae39dd3c-c1f4-42f7-b301-63602e71b152',
    'BD5177B8-8DD6-4A4B-9BFB-754A92B909AC',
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
    '92c608c4-eaa7-42be-9acd-49650cbc0542',
    'BD5177B8-8DD6-4A4B-9BFB-754A92B909AC',
    3,
    'Warning',
    'Warning',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID BD5177B8-8DD6-4A4B-9BFB-754A92B909AC */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'BD5177B8-8DD6-4A4B-9BFB-754A92B909AC';

/* SQL text to sync 3 entity field value row(s) for entity field ID F03D7DF3-B275-41FA-B1AE-0BB4817CFAE2 */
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
    '51a2112e-0506-4889-b346-dc17551be45c',
    'F03D7DF3-B275-41FA-B1AE-0BB4817CFAE2',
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
    'd0312d52-f1d1-4c35-b3f0-fa682e75dc71',
    'F03D7DF3-B275-41FA-B1AE-0BB4817CFAE2',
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
    '70a9edef-f595-4e79-9150-1f11411b60fe',
    'F03D7DF3-B275-41FA-B1AE-0BB4817CFAE2',
    3,
    'Recovered',
    'Recovered',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID F03D7DF3-B275-41FA-B1AE-0BB4817CFAE2 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'F03D7DF3-B275-41FA-B1AE-0BB4817CFAE2';

/* SQL text to sync 8 entity field value row(s) for entity field ID 0E408ACB-E202-4BA2-8001-073F146D30B9 */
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
    'b903d8ec-00ce-4690-99c8-fb49c8f3ac5a',
    '0E408ACB-E202-4BA2-8001-073F146D30B9',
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
    '2d2fde82-116c-457c-865f-4239c5dd7894',
    '0E408ACB-E202-4BA2-8001-073F146D30B9',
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
    'b8ff9088-0622-45d5-bfc5-ead8d6a036c7',
    '0E408ACB-E202-4BA2-8001-073F146D30B9',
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
    'cdf818b9-0ddf-4b5c-927f-268f3c6f6f76',
    '0E408ACB-E202-4BA2-8001-073F146D30B9',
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
    'f3da3432-636f-4266-a158-5b00d72ff902',
    '0E408ACB-E202-4BA2-8001-073F146D30B9',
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
    'db75ad3c-1c14-4b6f-94f1-d36ee98b2b64',
    '0E408ACB-E202-4BA2-8001-073F146D30B9',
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
    '3473d559-2799-48f8-9efc-b26117ee9fbf',
    '0E408ACB-E202-4BA2-8001-073F146D30B9',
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
    '4a4813bf-b148-4399-999c-4d2207cf6b58',
    '0E408ACB-E202-4BA2-8001-073F146D30B9',
    8,
    'Outside Range',
    'Outside Range',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 0E408ACB-E202-4BA2-8001-073F146D30B9 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '0E408ACB-E202-4BA2-8001-073F146D30B9';

/* SQL text to sync 3 entity field value row(s) for entity field ID BC35A8BB-743C-4F68-8DFC-AF0D00E9EEF3 */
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
    '4f748aa5-e1f0-447f-8dbe-09d074174ff9',
    'BC35A8BB-743C-4F68-8DFC-AF0D00E9EEF3',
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
    '94009283-ed23-4ed4-9ffe-015061cca74f',
    'BC35A8BB-743C-4F68-8DFC-AF0D00E9EEF3',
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
    '31639ead-e2aa-41f7-8da7-4bf76ef7be6c',
    'BC35A8BB-743C-4F68-8DFC-AF0D00E9EEF3',
    3,
    'Warning',
    'Warning',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID BC35A8BB-743C-4F68-8DFC-AF0D00E9EEF3 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'BC35A8BB-743C-4F68-8DFC-AF0D00E9EEF3';

/* SQL text to sync 3 entity field value row(s) for entity field ID 4510511C-B053-45C4-9215-7730E20497EF */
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
    'a975d396-97c0-4eea-bbda-22fe8af92992',
    '4510511C-B053-45C4-9215-7730E20497EF',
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
    '6f442031-4dff-4851-b87e-5bb965cb5776',
    '4510511C-B053-45C4-9215-7730E20497EF',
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
    '97347aa1-31e6-403c-8fa3-a40778e1e489',
    '4510511C-B053-45C4-9215-7730E20497EF',
    3,
    'Resolved',
    'Resolved',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 4510511C-B053-45C4-9215-7730E20497EF */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '4510511C-B053-45C4-9215-7730E20497EF';

/* SQL text to sync 3 entity field value row(s) for entity field ID 4DA3DA9A-CAB6-4440-8BF0-E82EAB3C81C4 */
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
    'f9e6f7f7-2ee9-4829-a606-42a5cf424591',
    '4DA3DA9A-CAB6-4440-8BF0-E82EAB3C81C4',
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
    'd154760e-acd5-4862-938c-2ac7ea60d6a6',
    '4DA3DA9A-CAB6-4440-8BF0-E82EAB3C81C4',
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
    '510315cf-5d3b-4347-9ae1-213e5e0016a9',
    '4DA3DA9A-CAB6-4440-8BF0-E82EAB3C81C4',
    3,
    'Strong',
    'Strong',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 4DA3DA9A-CAB6-4440-8BF0-E82EAB3C81C4 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '4DA3DA9A-CAB6-4440-8BF0-E82EAB3C81C4';

/* SQL text to sync 5 entity field value row(s) for entity field ID 4145764C-0762-4D7E-A02E-29ADD736DD08 */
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
    'c7f5a483-3fbb-47e0-b014-aad2f5283c44',
    '4145764C-0762-4D7E-A02E-29ADD736DD08',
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
    'dba53bb9-5c57-4b4a-96b6-fbdfc5821059',
    '4145764C-0762-4D7E-A02E-29ADD736DD08',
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
    'd4f5ea55-6fef-4d9e-b78e-f45ad7fcfbec',
    '4145764C-0762-4D7E-A02E-29ADD736DD08',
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
    '762fe9f5-17e1-46a7-a86b-38d39b994f54',
    '4145764C-0762-4D7E-A02E-29ADD736DD08',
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
    '5a98cac2-2a26-4f7b-b47c-2c9fbc393e42',
    '4145764C-0762-4D7E-A02E-29ADD736DD08',
    5,
    'Timeout',
    'Timeout',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 4145764C-0762-4D7E-A02E-29ADD736DD08 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '4145764C-0762-4D7E-A02E-29ADD736DD08';

/* SQL text to sync 4 entity field value row(s) for entity field ID 422AAAD7-BE82-4601-8EF5-4B1CD27FBC01 */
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
    '4ef3d94d-7b8a-4d2c-ac7a-539b349955bf',
    '422AAAD7-BE82-4601-8EF5-4B1CD27FBC01',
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
    'f1f0db84-1da8-4c70-ba27-6eac610c6fe6',
    '422AAAD7-BE82-4601-8EF5-4B1CD27FBC01',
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
    '25bdf128-190a-4fe8-ad95-6f99676bc546',
    '422AAAD7-BE82-4601-8EF5-4B1CD27FBC01',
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
    'd1edd2c5-081a-421a-90e2-82193d4389be',
    '422AAAD7-BE82-4601-8EF5-4B1CD27FBC01',
    4,
    'Predicted Edge',
    'Predicted Edge',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 422AAAD7-BE82-4601-8EF5-4B1CD27FBC01 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '422AAAD7-BE82-4601-8EF5-4B1CD27FBC01';

/* SQL text to sync 5 entity field value row(s) for entity field ID 26771B8B-B395-4C45-A0E6-5CC865D20C0E */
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
    'f4394fef-5c59-44c8-9390-f33350d5f402',
    '26771B8B-B395-4C45-A0E6-5CC865D20C0E',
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
    '7bbf0980-19c4-46ed-96c8-0a47563eae6c',
    '26771B8B-B395-4C45-A0E6-5CC865D20C0E',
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
    '07253cb8-4181-4745-83d7-4f33d6e532f1',
    '26771B8B-B395-4C45-A0E6-5CC865D20C0E',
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
    '80016a17-529f-42b7-aec0-f2672fb0bb8e',
    '26771B8B-B395-4C45-A0E6-5CC865D20C0E',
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
    '47fcd4ad-c36c-4b52-a15f-6689dd29edcb',
    '26771B8B-B395-4C45-A0E6-5CC865D20C0E',
    5,
    'Name Matched Type Differs',
    'Name Matched Type Differs',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 26771B8B-B395-4C45-A0E6-5CC865D20C0E */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '26771B8B-B395-4C45-A0E6-5CC865D20C0E';

/* SQL text to sync 3 entity field value row(s) for entity field ID 8FB1B0F9-47B0-4B84-8249-071541E7F286 */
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
    'd82e2695-bb21-4d07-b64d-17dd109a84d8',
    '8FB1B0F9-47B0-4B84-8249-071541E7F286',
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
    'cf34e99d-5607-4e95-af07-3ff2d2da7274',
    '8FB1B0F9-47B0-4B84-8249-071541E7F286',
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
    '02385917-a2a7-4bb3-9ced-a314b7059a91',
    '8FB1B0F9-47B0-4B84-8249-071541E7F286',
    3,
    'Unsupported',
    'Unsupported',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID 8FB1B0F9-47B0-4B84-8249-071541E7F286 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '8FB1B0F9-47B0-4B84-8249-071541E7F286';

/* SQL text to sync 5 entity field value row(s) for entity field ID BC971884-F92F-4C0E-8EED-3E2250EEA532 */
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
    '10051b47-b255-4bef-b158-3db2c43a928b',
    'BC971884-F92F-4C0E-8EED-3E2250EEA532',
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
    '77d863f4-077d-4854-a668-90872637b55c',
    'BC971884-F92F-4C0E-8EED-3E2250EEA532',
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
    '92cae2a7-9373-4bfc-aab5-04f2cedf17c0',
    'BC971884-F92F-4C0E-8EED-3E2250EEA532',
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
    'df4d2d51-2656-483e-8c3d-c847cbd4ecea',
    'BC971884-F92F-4C0E-8EED-3E2250EEA532',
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
    'd7eb740d-5bc9-43a6-8324-56b59c57efc3',
    'BC971884-F92F-4C0E-8EED-3E2250EEA532',
    5,
    'Timeout',
    'Timeout',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID BC971884-F92F-4C0E-8EED-3E2250EEA532 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'BC971884-F92F-4C0E-8EED-3E2250EEA532';

/* SQL text to sync 3 entity field value row(s) for entity field ID A24F2783-D3A3-4381-BB3B-80990EF9504C */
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
    '1cca8637-ae98-4ca7-a7a6-e5b55e47020b',
    'A24F2783-D3A3-4381-BB3B-80990EF9504C',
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
    'c6a43432-0b98-4356-9fac-576ad291dade',
    'A24F2783-D3A3-4381-BB3B-80990EF9504C',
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
    'c0726245-81c0-485a-9f1e-0748ea6e59d6',
    'A24F2783-D3A3-4381-BB3B-80990EF9504C',
    3,
    'Yellow',
    'Yellow',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID A24F2783-D3A3-4381-BB3B-80990EF9504C */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'A24F2783-D3A3-4381-BB3B-80990EF9504C';

/* SQL text to sync 5 entity field value row(s) for entity field ID E35EF9B2-75D6-4108-8499-3DA0C1C2769D */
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
    '6aa98c09-16b8-4b40-87e9-205ccde65621',
    'E35EF9B2-75D6-4108-8499-3DA0C1C2769D',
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
    '25db80b0-c589-4056-89f4-f4c31e4432bd',
    'E35EF9B2-75D6-4108-8499-3DA0C1C2769D',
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
    '224c7c06-d7e7-4eda-8879-211507a6c8ac',
    'E35EF9B2-75D6-4108-8499-3DA0C1C2769D',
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
    'fc1d89a1-e689-4c13-b4f6-2817dc531b2d',
    'E35EF9B2-75D6-4108-8499-3DA0C1C2769D',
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
    'af60d296-bc54-4b99-abcd-8536eda68ef4',
    'E35EF9B2-75D6-4108-8499-3DA0C1C2769D',
    5,
    'Less Than Or Equal',
    'Less Than Or Equal',
    'Check',
    NOW(),
    NOW()
  );

/* SQL text to update ValueListType for entity field ID E35EF9B2-75D6-4108-8499-3DA0C1C2769D */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'E35EF9B2-75D6-4108-8499-3DA0C1C2769D';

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
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '8935a93e-62f2-4811-8d75-fcc069d8823b' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "RelatedEntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "RelatedEntityJoinField" = 'MetricTriggerID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8935a93e-62f2-4811-8d75-fcc069d8823b', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', '5291692D-106B-45DA-829E-2C844B8C974C', 'MetricTriggerID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '9cfdd7ef-15a4-4719-94bf-6758c2de0aa9' OR ("EntityID" = '6AE1BBF0-2085-4D2F-B724-219DC4212026' AND "RelatedEntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "RelatedEntityJoinField" = 'AIConfigurationID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9cfdd7ef-15a4-4719-94bf-6758c2de0aa9', '6AE1BBF0-2085-4D2F-B724-219DC4212026', '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'AIConfigurationID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '0bd97cb4-dcaf-464d-9805-1f03dd41842e' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "RelatedEntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "RelatedEntityJoinField" = 'ExtractionEvaluationRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0bd97cb4-dcaf-464d-9805-1f03dd41842e', '1CFE3152-0862-4D30-AFA8-33239B22AF39', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD', 'ExtractionEvaluationRunID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'aa35405b-bcac-4467-924e-b0a6c0ecc5a8' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "RelatedEntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "RelatedEntityJoinField" = 'EvaluationRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aa35405b-bcac-4467-924e-b0a6c0ecc5a8', '1CFE3152-0862-4D30-AFA8-33239B22AF39', '43250E35-ECE6-4858-8D36-DF82AE953964', 'EvaluationRunID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '521a4a25-46b4-412a-baea-357896e1a4a1' OR ("EntityID" = '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D' AND "RelatedEntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "RelatedEntityJoinField" = 'GraphConceptID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('521a4a25-46b4-412a-baea-357896e1a4a1', '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'GraphConceptID', 'One To Many', TRUE, TRUE, 5, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '90e9f54f-99f5-4428-8402-604438b73b51' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "RelatedEntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "RelatedEntityJoinField" = 'ScorecardRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('90e9f54f-99f5-4428-8402-604438b73b51', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD', '959B1A71-0C03-41BC-A145-39BF2947A46F', 'ScorecardRunID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'bc82c203-dc7a-496f-b502-c68012a18c1d' OR ("EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND "RelatedEntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "RelatedEntityJoinField" = 'PromptID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bc82c203-dc7a-496f-b502-c68012a18c1d', '73AD0238-8B56-EF11-991A-6045BDEBA539', '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'PromptID', 'One To Many', TRUE, TRUE, 26, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '78fd855f-1e2f-416e-9c65-427bf0c4b289' OR ("EntityID" = 'DA238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "RelatedEntityJoinField" = 'NotifyRoleID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('78fd855f-1e2f-416e-9c65-427bf0c4b289', 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'NotifyRoleID', 'One To Many', TRUE, TRUE, 21, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'b8ff2553-91c4-48bc-a5c0-935de01e15e7' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "RelatedEntityJoinField" = 'RunAsUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b8ff2553-91c4-48bc-a5c0-935de01e15e7', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'RunAsUserID', 'One To Many', TRUE, TRUE, 150, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '959ac75f-7252-4fc9-a896-c71c16ce41c8' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "RelatedEntityJoinField" = 'NotifyUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('959ac75f-7252-4fc9-a896-c71c16ce41c8', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'NotifyUserID', 'One To Many', TRUE, TRUE, 151, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '8231c473-97fc-49cc-bd55-358342562f87' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "RelatedEntityJoinField" = 'AcknowledgedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8231c473-97fc-49cc-bd55-358342562f87', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '5291692D-106B-45DA-829E-2C844B8C974C', 'AcknowledgedByUserID', 'One To Many', TRUE, TRUE, 152, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '0a361920-ace3-4612-bb95-1d82bac91e7d' OR ("EntityID" = 'FD238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "RelatedEntityJoinField" = 'AIModelID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0a361920-ace3-4612-bb95-1d82bac91e7d', 'FD238F34-2837-EF11-86D4-6045BDEE16E6', '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'AIModelID', 'One To Many', TRUE, TRUE, 34, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '14bf315c-b53f-453e-b90e-b4e7b4b3c4a7' OR ("EntityID" = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "RelatedEntityJoinField" = 'QueryID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('14bf315c-b53f-453e-b90e-b4e7b4b3c4a7', '1B248F34-2837-EF11-86D4-6045BDEE16E6', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'QueryID', 'One To Many', TRUE, TRUE, 11, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'a5631452-98ea-4b23-bd4e-00e0bb1e85cd' OR ("EntityID" = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "RelatedEntityJoinField" = 'QueryID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a5631452-98ea-4b23-bd4e-00e0bb1e85cd', '1B248F34-2837-EF11-86D4-6045BDEE16E6', '5291692D-106B-45DA-829E-2C844B8C974C', 'QueryID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '215dc989-095a-4195-ab02-c753d953da3a' OR ("EntityID" = '38248F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "RelatedEntityJoinField" = 'ActionID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('215dc989-095a-4195-ab02-c753d953da3a', '38248F34-2837-EF11-86D4-6045BDEE16E6', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'ActionID', 'One To Many', TRUE, TRUE, 16, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'f3a2d72f-29a6-4e37-89ca-486b06c0114f' OR ("EntityID" = 'F3C49FE2-B5D9-40D4-8562-6596261772A0' AND "RelatedEntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "RelatedEntityJoinField" = 'AuditRequestID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f3a2d72f-29a6-4e37-89ca-486b06c0114f', 'F3C49FE2-B5D9-40D4-8562-6596261772A0', '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'AuditRequestID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '26a5944e-c813-47f6-8615-b7ff9d971f78' OR ("EntityID" = '05853432-5E13-4F2A-8618-77857ADF17FA' AND "RelatedEntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "RelatedEntityJoinField" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('26a5944e-c813-47f6-8615-b7ff9d971f78', '05853432-5E13-4F2A-8618-77857ADF17FA', '5291692D-106B-45DA-829E-2C844B8C974C', 'ScheduledJobRunID', 'One To Many', TRUE, TRUE, 6, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ceec0d40-106c-4c8f-8491-bb261d0913ea' OR ("EntityID" = '05853432-5E13-4F2A-8618-77857ADF17FA' AND "RelatedEntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "RelatedEntityJoinField" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ceec0d40-106c-4c8f-8491-bb261d0913ea', '05853432-5E13-4F2A-8618-77857ADF17FA', '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'ScheduledJobRunID', 'One To Many', TRUE, TRUE, 7, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ccc64441-3dec-4723-99a9-22500c85f974' OR ("EntityID" = '05853432-5E13-4F2A-8618-77857ADF17FA' AND "RelatedEntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "RelatedEntityJoinField" = 'ScheduledJobRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ccc64441-3dec-4723-99a9-22500c85f974', '05853432-5E13-4F2A-8618-77857ADF17FA', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD', 'ScheduledJobRunID', 'One To Many', TRUE, TRUE, 8, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'e3c825cb-2081-4035-aae7-12586b9fdf4a' OR ("EntityID" = '1A487757-9198-4346-85CE-8A5374E82FE9' AND "RelatedEntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "RelatedEntityJoinField" = 'GraphID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e3c825cb-2081-4035-aae7-12586b9fdf4a', '1A487757-9198-4346-85CE-8A5374E82FE9', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'GraphID', 'One To Many', TRUE, TRUE, 10, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '96815c1b-1540-4df5-8b11-a8833e7da0ae' OR ("EntityID" = '1A487757-9198-4346-85CE-8A5374E82FE9' AND "RelatedEntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "RelatedEntityJoinField" = 'GraphID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('96815c1b-1540-4df5-8b11-a8833e7da0ae', '1A487757-9198-4346-85CE-8A5374E82FE9', '5291692D-106B-45DA-829E-2C844B8C974C', 'GraphID', 'One To Many', TRUE, TRUE, 11, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '0f6c8914-6fd8-4b7d-9f26-30c18fc9b073' OR ("EntityID" = '1A487757-9198-4346-85CE-8A5374E82FE9' AND "RelatedEntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "RelatedEntityJoinField" = 'GraphID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0f6c8914-6fd8-4b7d-9f26-30c18fc9b073', '1A487757-9198-4346-85CE-8A5374E82FE9', '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'GraphID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'cebe1364-5cbd-43cb-bd1a-a2fb7b41760a' OR ("EntityID" = '1A487757-9198-4346-85CE-8A5374E82FE9' AND "RelatedEntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "RelatedEntityJoinField" = 'GraphID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cebe1364-5cbd-43cb-bd1a-a2fb7b41760a', '1A487757-9198-4346-85CE-8A5374E82FE9', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD', 'GraphID', 'One To Many', TRUE, TRUE, 13, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'b0dd91c0-ef08-4fc3-b8b8-96230e2b3d81' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "RelatedEntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "RelatedEntityJoinField" = 'PromptRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b0dd91c0-ef08-4fc3-b8b8-96230e2b3d81', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', '43250E35-ECE6-4858-8D36-DF82AE953964', 'PromptRunID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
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
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9d724c3d-318c-467f-b0b4-06b7667b4c87' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'Graph')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9d724c3d-318c-467f-b0b4-06b7667b4c87', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'Graph', 'Graph', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2c8a559f-e687-461f-a2cf-ee7a3c50b325' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'GraphConcept')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2c8a559f-e687-461f-a2cf-ee7a3c50b325', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'GraphConcept', 'Graph Concept', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '97880cdd-924b-47dc-9a73-8641dfa3f784' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'Query')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('97880cdd-924b-47dc-9a73-8641dfa3f784', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'Query', 'Query', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '76746696-79f5-4f8a-8fb2-b1b9234597eb' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'RunAsUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('76746696-79f5-4f8a-8fb2-b1b9234597eb', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'RunAsUser', 'Run As User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1709c3b3-f7cd-4c64-b6fd-fafff3a9fdc2' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'Action')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1709c3b3-f7cd-4c64-b6fd-fafff3a9fdc2', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'Action', 'Action', NULL, 'nvarchar', 850, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8120c317-6f9f-4e32-8169-09d3ca564456' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'NotifyUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8120c317-6f9f-4e32-8169-09d3ca564456', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'NotifyUser', 'Notify User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3e9b3b75-d993-4d35-95c3-a2a612f6f643' OR ("EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'NotifyRole')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3e9b3b75-d993-4d35-95c3-a2a612f6f643', 'DF5BD994-0306-49A0-8D83-0B4DBC146160' /* Entity: MJ: Graph Metric Triggers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'), 'NotifyRole', 'Notify Role', NULL, 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fa5479ff-4710-46f1-92a3-b47c01c11917' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'MetricTrigger')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fa5479ff-4710-46f1-92a3-b47c01c11917', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'MetricTrigger', 'Metric Trigger', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b48b332b-79a3-4c32-b7ca-1166771d4f28' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'Graph')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b48b332b-79a3-4c32-b7ca-1166771d4f28', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'Graph', 'Graph', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6d6271bf-f65d-45b0-9b40-eb08ad2e66a6' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'Query')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6d6271bf-f65d-45b0-9b40-eb08ad2e66a6', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'Query', 'Query', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b9935394-fd11-493c-b12b-ecd424116d0d' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'ScheduledJobRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b9935394-fd11-493c-b12b-ecd424116d0d', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'ScheduledJobRun', 'Scheduled Job Run', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5da4241a-f108-4829-9d7f-68b36e5a4d2c' OR ("EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'AcknowledgedByUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5da4241a-f108-4829-9d7f-68b36e5a4d2c', '5291692D-106B-45DA-829E-2C844B8C974C' /* Entity: MJ: Graph Metric Trigger Events */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C'), 'AcknowledgedByUser', 'Acknowledged By User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4c278f3e-14b9-49ca-b218-a59b7657d39f' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'Graph')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4c278f3e-14b9-49ca-b218-a59b7657d39f', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'Graph', 'Graph', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4bc065ef-cbd1-41d9-8086-65c2f8a516de' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'AIModel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4bc065ef-cbd1-41d9-8086-65c2f8a516de', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'AIModel', 'AI Model', NULL, 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5b870bf4-674e-4936-8973-87d828b4df67' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'AIConfiguration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5b870bf4-674e-4936-8973-87d828b4df67', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'AIConfiguration', 'AI Configuration', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8a9c83b7-c9cc-4b64-8c49-86e62ccd1ba6' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'Prompt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8a9c83b7-c9cc-4b64-8c49-86e62ccd1ba6', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'Prompt', 'Prompt', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0d25d971-dcb5-478a-bac7-14e1171ec812' OR ("EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ScheduledJobRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0d25d971-dcb5-478a-bac7-14e1171ec812', '1CFE3152-0862-4D30-AFA8-33239B22AF39' /* Entity: MJ: Graph Extraction Evaluation Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39'), 'ScheduledJobRun', 'Scheduled Job Run', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '482f0fdf-063a-4cba-8760-41231cbb6a14' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'Graph')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('482f0fdf-063a-4cba-8760-41231cbb6a14', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'Graph', 'Graph', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '250a400b-6cce-4291-af64-c4eed36fb0bf' OR ("EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'ScheduledJobRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('250a400b-6cce-4291-af64-c4eed36fb0bf', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' /* Entity: MJ: Graph Scorecard Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD'), 'ScheduledJobRun', 'Scheduled Job Run', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '308ceeb6-e508-4d99-b660-bb0a724f2aab' OR ("EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'PromptRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('308ceeb6-e508-4d99-b660-bb0a724f2aab', '43250E35-ECE6-4858-8D36-DF82AE953964' /* Entity: MJ: Graph Extraction Evaluation Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964'), 'PromptRun', 'Prompt Run', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "IsNameField" = TRUE
WHERE
  "ID" = '22892F6C-81BF-4549-9FBD-217B6DFD21FB' AND "AutoUpdateIsNameField" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '22892F6C-81BF-4549-9FBD-217B6DFD21FB'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'DE68D0EA-93F2-4074-9A8B-F5F5722DC35B'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '26771B8B-B395-4C45-A0E6-5CC865D20C0E'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '2DFB6DBA-6C78-4D36-9E52-CDADAE86F841'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '8FB1B0F9-47B0-4B84-8249-071541E7F286'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "IsNameField" = TRUE
WHERE
  "ID" = 'BC971884-F92F-4C0E-8EED-3E2250EEA532' AND "AutoUpdateIsNameField" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'A24F2783-D3A3-4381-BB3B-80990EF9504C'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'E862AD5F-066B-4DF7-8C43-340661134AFE'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'A5539280-8F95-4830-8094-A78599345622'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'A2FFB546-0755-44A4-9BA6-91A0EEC27D8B'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'CCAD04A1-1D77-4F11-AE2D-1CE514F8EE84'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'F03D7DF3-B275-41FA-B1AE-0BB4817CFAE2'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '9B72662C-9CB3-4BF7-9AFE-DF0D5A78ED50'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '0011E531-A813-4F84-8362-D504913B8D14'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'BC35A8BB-743C-4F68-8DFC-AF0D00E9EEF3'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '4510511C-B053-45C4-9215-7730E20497EF'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'A9615E2E-9127-4A80-AAD9-F58150215BAE'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "IsNameField" = TRUE
WHERE
  "ID" = 'D212E476-DF54-43E9-9A44-BDEA34ACA2E4' AND "AutoUpdateIsNameField" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '4DA3DA9A-CAB6-4440-8BF0-E82EAB3C81C4'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '4145764C-0762-4D7E-A02E-29ADD736DD08'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '4D6FB3CB-1758-46B3-B295-9F68905E800B'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'E15B82F0-DAB0-4D4A-ACDC-1D1A0B7F4850'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '2C6A9DFB-600D-4F40-B6FB-603549E21062'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'E24328E3-165B-490B-803F-A0245EB56E7F'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set categories for 17 fields */
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '7AFC0796-23D9-4381-88FF-F6D02039CB4C';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.EvaluationRunID */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Details', "GeneratedFormSection" = 'Category', "DisplayName" = 'Evaluation Run'
WHERE
  "ID" = 'EEF916D8-FEFA-42A2-91DB-2A9338A6FCBD';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.DocumentKey */
UPDATE __mj."EntityField" SET "Category" = 'Document Context', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4B3E793E-856A-400C-95F3-07542B988BD2';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.Domain */
UPDATE __mj."EntityField" SET "Category" = 'Document Context', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'DDF0B8B4-40DF-45BF-951C-BFF8907B57ED';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.ItemKind */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '422AAAD7-BE82-4601-8EF5-4B1CD27FBC01';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.ItemName */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '22892F6C-81BF-4549-9FBD-217B6DFD21FB';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.ItemType */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'DE68D0EA-93F2-4074-9A8B-F5F5722DC35B';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.TargetItemName */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'CE6C8CF4-261E-4D7C-8E67-7D682053B2D4';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.Outcome */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '26771B8B-B395-4C45-A0E6-5CC865D20C0E';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.MatchedName */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2DFB6DBA-6C78-4D36-9E52-CDADAE86F841';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.MatchedType */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F72C07E2-29AC-4FDA-B719-1C97F89D8F37';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.HumanVerdict */
UPDATE __mj."EntityField" SET "Category" = 'Evaluation Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '8FB1B0F9-47B0-4B84-8249-071541E7F286';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.PromptRunID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BFC01798-F0CB-4C1A-9F5A-F91F1A595DB9';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.Details */
UPDATE __mj."EntityField" SET "Category" = 'Diagnostics and Rationale', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = '458BCC81-A8D8-4739-86BC-569AFEB540B5';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F0DF2BBE-ECE6-41C3-B4EF-EE0491B57B38';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F42534C9-B0A1-45F8-B021-C29A5A4781D0';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Items.PromptRun */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '308CEEB6-E508-4D99-B660-BB0A724F2AAB';

/* Set entity icon to fa fa-project-diagram */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-project-diagram', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '43250E35-ECE6-4858-8D36-DF82AE953964';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3b8818f6-eed2-5ac6-a6b9-0de826362ea5', '43250E35-ECE6-4858-8D36-DF82AE953964', 'FieldCategoryInfo', '{
  "Diagnostics and Rationale": {
    "description": "JSON diagnostic payloads, equivalence resolutions, and mismatch details",
    "icon": "fa fa-code"
  },
  "Document Context": {
    "description": "Information identifying the source document and domain context",
    "icon": "fa fa-file-alt"
  },
  "Evaluation Details": {
    "description": "Core attributes defining the evaluated graph extraction item, kind, and names",
    "icon": "fa fa-tasks"
  },
  "Evaluation Results": {
    "description": "Outcomes, matches, and human reviewer verdicts for the evaluation item",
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
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('60a735ee-10ca-5519-971a-4b7dd800bf66', '43250E35-ECE6-4858-8D36-DF82AE953964', 'FieldCategoryIcons', '{
  "Diagnostics and Rationale": "fa fa-code",
  "Document Context": "fa fa-file-alt",
  "Evaluation Details": "fa fa-tasks",
  "Evaluation Results": "fa fa-check-circle",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '43250E35-ECE6-4858-8D36-DF82AE953964';

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "IsNameField" = TRUE
WHERE
  "ID" = 'FF7232DB-E112-4334-A3ED-D7CA519B4BA8' AND "AutoUpdateIsNameField" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '00100B2D-8C8C-4D8F-8F27-D37753E30264'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'EA76DC09-AB55-4A1A-AF6A-7BA137778A55'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'B61CFF4B-6A13-45E7-BAB5-FEA67F9FE07B'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '644D511F-4FC8-4BD9-AC4C-573BED2BFC38'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '643B1776-C715-468C-9EAE-DBBCB10FF491'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'BD5177B8-8DD6-4A4B-9BFB-754A92B909AC'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '118AA9C0-08DB-46BE-BEA2-551D93C55CA1'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '2C8A559F-E687-461F-A2CF-EE7A3C50B325'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."Entity" SET "AllowUserSearchAPI" = FALSE
WHERE
  "ID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160'
  AND "AutoUpdateAllowUserSearchAPI" = TRUE;

/* Set categories for 14 fields */
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4E1D03AB-A4B8-4901-A5D4-BA016AA1B98F';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.ScorecardRunID */
UPDATE __mj."EntityField" SET "Category" = 'Scorecard Context', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scorecard Run'
WHERE
  "ID" = '9D5A5123-1369-48D2-8D79-074D9E2BEF68';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.MeasureName */
UPDATE __mj."EntityField" SET "Category" = 'Measure Definition', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'FF7232DB-E112-4334-A3ED-D7CA519B4BA8';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.MeasureGroup */
UPDATE __mj."EntityField" SET "Category" = 'Measure Definition', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '7759DFBC-CC49-4B19-BD69-B004464A27F3';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.Unit */
UPDATE __mj."EntityField" SET "Category" = 'Measure Definition', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '630E6FA2-5172-490E-9A38-3CE319F59906';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.MeasuredValue */
UPDATE __mj."EntityField" SET "Category" = 'Measurement Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '00100B2D-8C8C-4D8F-8F27-D37753E30264';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.TargetValue */
UPDATE __mj."EntityField" SET "Category" = 'Target Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'EA76DC09-AB55-4A1A-AF6A-7BA137778A55';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.TargetOperator */
UPDATE __mj."EntityField" SET "Category" = 'Target Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'E35EF9B2-75D6-4108-8499-3DA0C1C2769D';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.TargetMet */
UPDATE __mj."EntityField" SET "Category" = 'Measurement Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B61CFF4B-6A13-45E7-BAB5-FEA67F9FE07B';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.HoldsMerge */
UPDATE __mj."EntityField" SET "Category" = 'Measurement Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'CBC0AB58-F6DA-4AA8-8C1D-54F69F45C7A2';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.SampleSize */
UPDATE __mj."EntityField" SET "Category" = 'Measurement Results', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'E832D99E-663F-433A-8B6E-3737EE3C7A3C';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.Details */
UPDATE __mj."EntityField" SET "Category" = 'Measurement Results', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = 'BE5E89C4-FB10-4A20-BFC6-D41D39A87842';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '608FE32D-310A-4CAD-8209-693ED0256DAF';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Measures.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '05AD020A-C4D1-447A-B854-89AD78ED9E70';

/* Set entity icon to fa fa-chart-bar */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-chart-bar', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '959B1A71-0C03-41BC-A145-39BF2947A46F';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('75a92e8b-0323-5c95-9289-f30a6ec67aa2', '959B1A71-0C03-41BC-A145-39BF2947A46F', 'FieldCategoryInfo', '{
  "Measure Definition": {
    "description": "Naming, grouping, and unit definitions for the scorecard measure",
    "icon": "fa fa-tag"
  },
  "Measurement Results": {
    "description": "Observed values, targets met status, sample sizes, and diagnostic details",
    "icon": "fa fa-chart-line"
  },
  "Scorecard Context": {
    "description": "Association to the parent scorecard run",
    "icon": "fa fa-link"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  },
  "Target Configuration": {
    "description": "Target values and evaluation operators",
    "icon": "fa fa-bullseye"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('00801eed-6d65-5b99-a31b-374503ecdb22', '959B1A71-0C03-41BC-A145-39BF2947A46F', 'FieldCategoryIcons', '{
  "Measure Definition": "fa fa-tag",
  "Measurement Results": "fa fa-chart-line",
  "Scorecard Context": "fa fa-link",
  "System Metadata": "fa fa-cog",
  "Target Configuration": "fa fa-bullseye"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=true for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = TRUE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '959B1A71-0C03-41BC-A145-39BF2947A46F';

/* Set categories for 23 fields */
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ID */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '65AF9973-2208-43FB-937D-60AD26392E75';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.GraphID */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph'
WHERE
  "ID" = '84BFA863-5821-4C8A-AA98-33F71A4C7FFF';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ScheduledJobRunID */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run'
WHERE
  "ID" = 'B2AE12E9-0125-40B6-B114-8AA8838B08C1';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ExtractionEvaluationRunID */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category', "DisplayName" = 'Extraction Evaluation Run'
WHERE
  "ID" = '116F9D32-4FC2-4BAD-A8D5-A1250CA4B531';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.Status */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BC971884-F92F-4C0E-8EED-3E2250EEA532';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.OverallHealth */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A24F2783-D3A3-4381-BB3B-80990EF9504C';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.WindowDays */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1BF94031-C6A4-495D-A21C-10B902756870';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.StartedAt */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'E862AD5F-066B-4DF7-8C43-340661134AFE';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.CompletedAt */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A5539280-8F95-4830-8094-A78599345622';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ErrorMessage */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BA3F08EA-2E3C-42A3-8E9E-A71620C5FE33';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.Graph */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph Name'
WHERE
  "ID" = '482F0FDF-063A-4CBA-8760-41231CBB6A14';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ScheduledJobRun */
UPDATE __mj."EntityField" SET "Category" = 'Execution & Status', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run Name'
WHERE
  "ID" = '250A400B-6CCE-4291-AF64-C4EED36FB0BF';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.StaleApprovalCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A2FFB546-0755-44A4-9BA6-91A0EEC27D8B';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.UnusedMemberCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '00A08627-817F-4A65-84A2-749AC5249181';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.RejectedProposalCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '7076030B-9076-4E09-BEFA-50707A1837C2';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.OpenContradictionCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'CCAD04A1-1D77-4F11-AE2D-1CE514F8EE84';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.GapAlertCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '192F08F7-81C4-45C7-9018-5E26702143E0';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.NearDuplicateGroupCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '0120EBA2-86A3-4EFE-A1CB-07443EF3864D';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.PolicyReversalCount */
UPDATE __mj."EntityField" SET "Category" = 'Governance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '9812DC05-AB60-4B8C-8789-522A1B8F9CFB';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.ReportJSON */
UPDATE __mj."EntityField" SET "Category" = 'Narrative Reports', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = '21609B62-1CF8-4E15-A358-56E83A106A7B';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.SummaryMarkdown */
UPDATE __mj."EntityField" SET "Category" = 'Narrative Reports', "GeneratedFormSection" = 'Category', "ExtendedType" = 'Markdown'
WHERE
  "ID" = '9B07B80B-86C0-43D6-B58D-A4FEAC29B7C0';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B86CA517-F8D5-40C1-85D3-D895F504A4A9';
/* UPDATE Entity Field Category Info MJ: Graph Scorecard Runs.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B7E6A4A5-AE74-4904-9FE2-230CA2D5B702';

/* Set entity icon to fa fa-chart-line */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-chart-line', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5c136ea4-2a27-5e31-b7c5-d555d3ad73f6', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD', 'FieldCategoryInfo', '{
  "Execution & Status": {
    "description": "Run execution metadata, timing, lifecycle status, and diagnostics",
    "icon": "fa fa-tasks"
  },
  "Governance Metrics": {
    "description": "Operational governance counts and triage health metrics",
    "icon": "fa fa-chart-bar"
  },
  "Narrative Reports": {
    "description": "JSON findings and human-readable markdown summaries",
    "icon": "fa fa-file-alt"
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
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('26a08db5-a1ea-555e-b57d-f42a478c0d8d', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD', 'FieldCategoryIcons', '{
  "Execution & Status": "fa fa-tasks",
  "Governance Metrics": "fa fa-chart-bar",
  "Narrative Reports": "fa fa-file-alt",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD';

/* Set categories for 23 fields */
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '83E3F9E3-8F90-4688-9ACA-F90DC2622646';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.MetricTriggerID */
UPDATE __mj."EntityField" SET "Category" = 'Relationships and Context', "GeneratedFormSection" = 'Category', "DisplayName" = 'Metric Trigger'
WHERE
  "ID" = '8A9649EA-4970-4FFA-89F8-42351E604609';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.GraphID */
UPDATE __mj."EntityField" SET "Category" = 'Relationships and Context', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph'
WHERE
  "ID" = 'B9AEFBF8-4646-47E2-88EA-3246AFA76909';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.QueryID */
UPDATE __mj."EntityField" SET "Category" = 'Relationships and Context', "GeneratedFormSection" = 'Category', "DisplayName" = 'Query'
WHERE
  "ID" = '30DF1B0B-8BB0-42AF-8849-58E1AFFDF968';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ScheduledJobRunID */
UPDATE __mj."EntityField" SET "Category" = 'Relationships and Context', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run'
WHERE
  "ID" = 'D80B79BE-F036-41FF-B197-58A48ECA76AD';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.EventType */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F03D7DF3-B275-41FA-B1AE-0BB4817CFAE2';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.MeasuredValue */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '9B72662C-9CB3-4BF7-9AFE-DF0D5A78ED50';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ThresholdValue */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '0011E531-A813-4F84-8362-D504913B8D14';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.UpperThresholdValue */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '75198E9F-9208-49D9-8675-011CA19F7FBE';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ComparisonOperator */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '0E408ACB-E202-4BA2-8001-073F146D30B9';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Severity */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BC35A8BB-743C-4F68-8DFC-AF0D00E9EEF3';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Status */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4510511C-B053-45C4-9215-7730E20497EF';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.AcknowledgedByUserID */
UPDATE __mj."EntityField" SET "Category" = 'Acknowledgement and Resolution', "GeneratedFormSection" = 'Category', "DisplayName" = 'Acknowledged By User'
WHERE
  "ID" = '4EEA9A4C-8F9A-450F-B7E5-913EE9E48B71';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.AcknowledgedAt */
UPDATE __mj."EntityField" SET "Category" = 'Acknowledgement and Resolution', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '795A9345-5C60-4478-AE45-3FE6811FA9D7';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Details */
UPDATE __mj."EntityField" SET "Category" = 'Event Information', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = '2610969A-6D55-4580-AA3F-0B2F0F6BAC97';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.TriggeredAt */
UPDATE __mj."EntityField" SET "Category" = 'Acknowledgement and Resolution', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A9615E2E-9127-4A80-AAD9-F58150215BAE';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F0770E70-9050-4124-9C7C-97EA7A614486';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A413F518-9C30-4212-AB34-C8B015D40DBF';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.MetricTrigger */
UPDATE __mj."EntityField" SET "Category" = 'Relationships and Context', "GeneratedFormSection" = 'Category', "DisplayName" = 'Metric Trigger Name'
WHERE
  "ID" = 'FA5479FF-4710-46F1-92A3-B47C01C11917';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Graph */
UPDATE __mj."EntityField" SET "Category" = 'Relationships and Context', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph Name'
WHERE
  "ID" = 'B48B332B-79A3-4C32-B7CA-1166771D4F28';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.Query */
UPDATE __mj."EntityField" SET "Category" = 'Relationships and Context', "GeneratedFormSection" = 'Category', "DisplayName" = 'Query Name'
WHERE
  "ID" = '6D6271BF-F65D-45B0-9B40-EB08AD2E66A6';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.ScheduledJobRun */
UPDATE __mj."EntityField" SET "Category" = 'Relationships and Context', "GeneratedFormSection" = 'Category', "DisplayName" = 'Scheduled Job Run Name'
WHERE
  "ID" = 'B9935394-FD11-493C-B12B-ECD424116D0D';
/* UPDATE Entity Field Category Info MJ: Graph Metric Trigger Events.AcknowledgedByUser */
UPDATE __mj."EntityField" SET "Category" = 'Acknowledgement and Resolution', "GeneratedFormSection" = 'Category', "DisplayName" = 'Acknowledged By User Name'
WHERE
  "ID" = '5DA4241A-F108-4829-9D7F-68B36E5A4D2C';

/* Set entity icon to fa fa-exclamation-triangle */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-exclamation-triangle', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '5291692D-106B-45DA-829E-2C844B8C974C';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7c3e94c1-6b10-59da-8faa-6bb2c40543ad', '5291692D-106B-45DA-829E-2C844B8C974C', 'FieldCategoryInfo', '{
  "Acknowledgement and Resolution": {
    "description": "Lifecycle timestamps and user tracking for acknowledgement and resolution",
    "icon": "fa fa-check-circle"
  },
  "Event Information": {
    "description": "Core metric trigger event data including measured values, thresholds, status, and details",
    "icon": "fa fa-info-circle"
  },
  "Relationships and Context": {
    "description": "Foreign key associations and related context entities for the metric trigger event",
    "icon": "fa fa-link"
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
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1df95b45-810a-5ac2-b743-a251969bcebf', '5291692D-106B-45DA-829E-2C844B8C974C', 'FieldCategoryIcons', '{
  "Acknowledgement and Resolution": "fa fa-check-circle",
  "Event Information": "fa fa-info-circle",
  "Relationships and Context": "fa fa-link",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '5291692D-106B-45DA-829E-2C844B8C974C';

/* Set categories for 49 fields */
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '3C6901EB-7022-43BF-922D-077F05E68160';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CorpusName */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'DE3603D3-7975-4C56-BA90-7BC86C0E9508';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CorpusVersion */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '740340FD-357B-48D9-9DAC-0304FBC88E8D';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ScorerVersion */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'AE966325-1A26-40DE-8AC2-0D50A4FF59C0';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ExtractorName */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D212E476-DF54-43E9-9A44-BDEA34ACA2E4';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Tier */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4DA3DA9A-CAB6-4440-8BF0-E82EAB3C81C4';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CountsTowardQuality */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '63B10AFB-B862-49F9-9D49-FFE18CFC9EC2';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.GraphID */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '71B11D7E-83DA-4488-AF0E-2D093F918714';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AIModelID */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '45ED4CC3-8FBC-42F8-9FC5-D22F7D124E84';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AIConfigurationID */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '9F7B3CD5-9344-408C-A7B8-5BE360ED0D83';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.PromptID */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '002CF211-E99F-4D3C-A2BB-FED15875FC6F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.PromptHash */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2B5B65AF-CA3F-4234-AB1B-687281EBE764';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.EffortLevel */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '10CDF576-973D-43F5-AD05-DECA4F94DBFB';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ScheduledJobRunID */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '36E1E09A-1C41-4C72-B696-CC3D9B1BBDB8';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AuditRequestID */
UPDATE __mj."EntityField" SET "Category" = 'Audit and Verification', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '6C55B25F-EDD8-4241-8201-1ECEE4ACF77F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Status */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4145764C-0762-4D7E-A02E-29ADD736DD08';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.StartedAt */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4D6FB3CB-1758-46B3-B295-9F68905E800B';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CompletedAt */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D7FCA6DB-B211-4DB2-A724-AABADC7A7B97';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.DocumentCount */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'C6ABAB0E-053E-46AF-8FAF-7E11E15C5853';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ModelCallCount */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '0CA9A937-1336-4B1F-9757-8940B7E8F152';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.TotalCostUSD */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category', "DisplayName" = 'Total Cost (USD)'
WHERE
  "ID" = 'E15B82F0-DAB0-4D4A-ACDC-1D1A0B7F4850';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.CostUnknown */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '85CA540D-4807-4AA0-B3FB-E08D8C926AF3';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.GoldConceptCount */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '72EBD417-AD43-44D3-A5D5-30673EAB28D5';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.PredictedConceptCount */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '384CD289-F507-4AAE-8550-D01AB2D54A64';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.MatchedConceptCount */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '0FF27DCD-B7EE-412B-A066-79EDD6ADCB2D';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ConceptPrecision */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'C8D53CCA-097E-460F-9FE1-ED88FFEDAFE6';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ConceptRecall */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2C6A9DFB-600D-4F40-B6FB-603549E21062';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ConceptF1 */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '240C556A-D7A4-4BBA-A9FA-DFEEB62A2323';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.GoldEdgeCount */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1272DE43-9EE2-4C82-92C3-B0F058FCD995';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.PredictedEdgeCount */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '451A0B81-6438-425D-96B6-26D192E31CB1';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.MatchedEdgeCount */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D2E2972A-4CFE-482C-A53A-D0910FC68F96';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.EdgePrecision */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4B0A01A1-802A-412A-AFA1-667C811A6EEB';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.EdgeRecall */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'E24328E3-165B-490B-803F-A0245EB56E7F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.EdgeF1 */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '35CECD72-F12C-4995-8686-FF9D7E14A038';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.NameMatchedTypeDiffersCount */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '237CED6C-7DFD-4E28-A066-1BECAD5101C1';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.JudgedSampleSize */
UPDATE __mj."EntityField" SET "Category" = 'Audit and Verification', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BF8FBCE3-A806-43F8-A4FB-27BE688CAE4F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.JudgedPrecision */
UPDATE __mj."EntityField" SET "Category" = 'Audit and Verification', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '5F588672-52A9-4420-A266-0BB6F4DBF916';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.HumanJudgedPrecision */
UPDATE __mj."EntityField" SET "Category" = 'Audit and Verification', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '72DA5DFD-1F74-426C-925C-8CCE8DABD6D0';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.HumanJudgeAgreement */
UPDATE __mj."EntityField" SET "Category" = 'Audit and Verification', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '904736A4-3554-4884-9E67-10C4AD6D542F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.JudgedHumanVerified */
UPDATE __mj."EntityField" SET "Category" = 'Audit and Verification', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'DB704D25-3D71-4F2C-BA99-E04A7D8BDE49';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Details */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = '83D2C6C6-C535-4A53-B126-153AFDB1F7F9';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ErrorMessage */
UPDATE __mj."EntityField" SET "Category" = 'Extraction and Performance Metrics', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '819575BE-EA52-469B-B565-565DC9390E22';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '8D275DD1-5D8F-4D70-9849-3CD801BCFA38';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '49365D26-B142-4F84-8E35-B2ADFABABDB8';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Graph */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4C278F3E-14B9-49CA-B218-A59B7657D39F';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AIModel */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4BC065EF-CBD1-41D9-8086-65C2F8A516DE';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.AIConfiguration */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '5B870BF4-674E-4936-8973-87D828B4DF67';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.Prompt */
UPDATE __mj."EntityField" SET "Category" = 'AI Configuration and Provenance', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '8A9C83B7-C9CC-4B64-8C49-86E62CCD1BA6';
/* UPDATE Entity Field Category Info MJ: Graph Extraction Evaluation Runs.ScheduledJobRun */
UPDATE __mj."EntityField" SET "Category" = 'Run Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '0D25D971-DCB5-478A-BAC7-14E1171EC812';

/* Set categories for 27 fields */
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4155A71B-ADC5-4684-80C2-2245FEA4AD27';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.GraphID */
UPDATE __mj."EntityField" SET "Category" = 'Graph Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph'
WHERE
  "ID" = 'C4668983-B4FE-4805-8EC5-CB9DC1482CFA';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.GraphConceptID */
UPDATE __mj."EntityField" SET "Category" = 'Graph Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Graph Concept'
WHERE
  "ID" = '285A5EF7-BE4F-4CCE-9C2E-88E5546A4CDA';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.QueryID */
UPDATE __mj."EntityField" SET "Category" = 'Graph Relationships', "GeneratedFormSection" = 'Category', "DisplayName" = 'Query'
WHERE
  "ID" = '593E7BC3-EAC3-492A-84A9-82902C8F8FAF';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.RunAsUserID */
UPDATE __mj."EntityField" SET "Category" = 'Execution and Actions', "GeneratedFormSection" = 'Category', "DisplayName" = 'Run As User'
WHERE
  "ID" = '51EBD7C0-00F1-4C2D-9A92-776D34E458D6';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Name */
UPDATE __mj."EntityField" SET "Category" = 'Trigger Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'EB5C2EF9-15AD-4F8A-B8C4-950C84EB8528';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Description */
UPDATE __mj."EntityField" SET "Category" = 'Trigger Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '3A982BCD-567A-48AA-A5DA-5547DB052C1A';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ValueFieldName */
UPDATE __mj."EntityField" SET "Category" = 'Threshold Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '82496AF8-90F4-48B4-B8D0-8607A14C598E';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ComparisonOperator */
UPDATE __mj."EntityField" SET "Category" = 'Threshold Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '644D511F-4FC8-4BD9-AC4C-573BED2BFC38';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ThresholdValue */
UPDATE __mj."EntityField" SET "Category" = 'Threshold Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '643B1776-C715-468C-9EAE-DBBCB10FF491';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.UpperThresholdValue */
UPDATE __mj."EntityField" SET "Category" = 'Threshold Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '87287886-838C-4C97-8933-3439229D336B';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Severity */
UPDATE __mj."EntityField" SET "Category" = 'Trigger Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BD5177B8-8DD6-4A4B-9BFB-754A92B909AC';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.CooldownMinutes */
UPDATE __mj."EntityField" SET "Category" = 'Trigger Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '4DC967DA-DF76-4240-B102-3942EA0771C2';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.IsActive */
UPDATE __mj."EntityField" SET "Category" = 'Trigger Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '118AA9C0-08DB-46BE-BEA2-551D93C55CA1';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.ActionID */
UPDATE __mj."EntityField" SET "Category" = 'Execution and Actions', "GeneratedFormSection" = 'Category', "DisplayName" = 'Action'
WHERE
  "ID" = '4B58A8F7-238B-4563-BF55-558500F4D221';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.NotifyUserID */
UPDATE __mj."EntityField" SET "Category" = 'Execution and Actions', "GeneratedFormSection" = 'Category', "DisplayName" = 'Notify User'
WHERE
  "ID" = '7752DC79-9C09-4C06-BB22-A79D6C394100';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.NotifyRoleID */
UPDATE __mj."EntityField" SET "Category" = 'Execution and Actions', "GeneratedFormSection" = 'Category', "DisplayName" = 'Notify Role'
WHERE
  "ID" = '4D100290-1A5D-48EB-8492-7633C5451017';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.QueryParameters */
UPDATE __mj."EntityField" SET "Category" = 'Threshold Configuration', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = '7B680D8F-5CE9-4BC2-B604-EAA576BAF17C';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '6B313B76-DB8F-4710-88FF-660C0DA10D9B';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '8EC93F37-7331-4ED6-B5DA-DADE3577109B';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Graph */
UPDATE __mj."EntityField" SET "Category" = 'Graph Relationships', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '9D724C3D-318C-467F-B0B4-06B7667B4C87';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.GraphConcept */
UPDATE __mj."EntityField" SET "Category" = 'Graph Relationships', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2C8A559F-E687-461F-A2CF-EE7A3C50B325';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Query */
UPDATE __mj."EntityField" SET "Category" = 'Graph Relationships', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '97880CDD-924B-47DC-9A73-8641DFA3F784';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.RunAsUser */
UPDATE __mj."EntityField" SET "Category" = 'Execution and Actions', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '76746696-79F5-4F8A-8FB2-B1B9234597EB';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.Action */
UPDATE __mj."EntityField" SET "Category" = 'Execution and Actions', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1709C3B3-F7CD-4C64-B6FD-FAFFF3A9FDC2';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.NotifyUser */
UPDATE __mj."EntityField" SET "Category" = 'Execution and Actions', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '8120C317-6F9F-4E32-8169-09D3CA564456';
/* UPDATE Entity Field Category Info MJ: Graph Metric Triggers.NotifyRole */
UPDATE __mj."EntityField" SET "Category" = 'Execution and Actions', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '3E9B3B75-D993-4D35-95C3-A2A612F6F643';

/* Set entity icon to fa fa-sliders-h */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-sliders-h', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a1fe75b6-3a4d-5b84-b0b9-fa99061e1c25', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'FieldCategoryInfo', '{
  "Execution and Actions": {
    "description": "Execution permissions, notifications, and associated actions",
    "icon": "fa fa-tasks"
  },
  "Graph Relationships": {
    "description": "Links and references to semantic graphs, concepts, and queries",
    "icon": "fa fa-project-diagram"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  },
  "Threshold Configuration": {
    "description": "Measuring query parameters and comparison threshold rules",
    "icon": "fa fa-chart-line"
  },
  "Trigger Details": {
    "description": "Core trigger identification, status, and severity settings",
    "icon": "fa fa-bell"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9e155810-195d-5706-8c9b-2332b00911b6', 'DF5BD994-0306-49A0-8D83-0B4DBC146160', 'FieldCategoryIcons', '{
  "Execution and Actions": "fa fa-tasks",
  "Graph Relationships": "fa fa-project-diagram",
  "System Metadata": "fa fa-cog",
  "Threshold Configuration": "fa fa-chart-line",
  "Trigger Details": "fa fa-bell"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160';

/* Set entity icon to fa fa-chart-line */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-chart-line', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4c01ade4-8386-51d7-b8e8-3d68d70e0f42', '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'FieldCategoryInfo', '{
  "AI Configuration and Provenance": {
    "description": "AI models, prompts, configurations, and target semantic graphs used in the run",
    "icon": "fa fa-brain"
  },
  "Audit and Verification": {
    "description": "Sample sizes, judged precision, and human audit verification metrics",
    "icon": "fa fa-shield-alt"
  },
  "Extraction and Performance Metrics": {
    "description": "Concept/edge counts, precision, recall, F1 scores, costs, and run performance details",
    "icon": "fa fa-chart-line"
  },
  "Run Configuration": {
    "description": "General parameters, corpus details, tier, and execution status of the evaluation run",
    "icon": "fa fa-sliders-h"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e22a138e-3cb6-5207-af77-9c0dc9bf61a8', '1CFE3152-0862-4D30-AFA8-33239B22AF39', 'FieldCategoryIcons', '{
  "AI Configuration and Provenance": "fa fa-brain",
  "Audit and Verification": "fa fa-shield-alt",
  "Extraction and Performance Metrics": "fa fa-chart-line",
  "Run Configuration": "fa fa-sliders-h"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: supporting, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '1CFE3152-0862-4D30-AFA8-33239B22AF39';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'ValidateOutcomeComparedToItemKind') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('4990f0fd-7deb-41e7-935f-e6a854dc8c48', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '(([ItemKind]=N''Gold Edge'' OR [ItemKind]=N''Gold Concept'') AND ([Outcome]=N''Name Matched Type Differs'' OR [Outcome]=N''Missed'' OR [Outcome]=N''Found'') OR ([ItemKind]=N''Predicted Edge'' OR [ItemKind]=N''Predicted Concept'') AND ([Outcome]=N''Judged Unsupported'' OR [Outcome]=N''Judged Supported''))', 'public ValidateOutcomeComparedToItemKind(result: ValidationResult) {
	const goldOutcomes = [''Name Matched Type Differs'', ''Missed'', ''Found''];
	const predictedOutcomes = [''Judged Unsupported'', ''Judged Supported''];

	if (this.ItemKind === ''Gold Edge'' || this.ItemKind === ''Gold Concept'') {
		if (!goldOutcomes.includes(this.Outcome)) {
			result.Errors.push(new ValidationErrorInfo(
				''Outcome'',
				''For Gold Edge or Gold Concept items, Outcome must be one of: '' + goldOutcomes.join('', '') + ''.'',
				this.Outcome,
				ValidationErrorType.Failure
			));
		}
	} else if (this.ItemKind === ''Predicted Edge'' || this.ItemKind === ''Predicted Concept'') {
		if (!predictedOutcomes.includes(this.Outcome)) {
			result.Errors.push(new ValidationErrorInfo(
				''Outcome'',
				''For Predicted Edge or Predicted Concept items, Outcome must be one of: '' + predictedOutcomes.join('', '') + ''.'',
				this.Outcome,
				ValidationErrorType.Failure
			));
		}
	} else {
		result.Errors.push(new ValidationErrorInfo(
			''ItemKind'',
			''ItemKind must be Gold Edge, Gold Concept, Predicted Edge, or Predicted Concept.'',
			this.ItemKind,
			ValidationErrorType.Failure
		));
	}
}', 'Gold items (Gold Edge or Gold Concept) must have an outcome of Found, Missed, or Name Matched Type Differs, while Predicted items (Predicted Edge or Predicted Concept) must have an outcome of Judged Supported or Judged Unsupported.', 'ValidateOutcomeComparedToItemKind', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '43250E35-ECE6-4858-8D36-DF82AE953964');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '43250E35-ECE6-4858-8D36-DF82AE953964' AND "Name" = 'ValidateTargetItemNameByItemKind') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('3b0a41e2-f48d-4133-9813-9cc650ecf5ba', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '(([ItemKind]=N''Predicted Concept'' OR [ItemKind]=N''Gold Concept'') AND [TargetItemName] IS NULL OR ([ItemKind]=N''Predicted Edge'' OR [ItemKind]=N''Gold Edge'') AND [TargetItemName] IS NOT NULL)', 'public ValidateTargetItemNameByItemKind(result: ValidationResult) {
	const isConcept = this.ItemKind === ''Predicted Concept'' || this.ItemKind === ''Gold Concept'';
	const isEdge = this.ItemKind === ''Predicted Edge'' || this.ItemKind === ''Gold Edge'';
	if (isConcept && this.TargetItemName != null) {
		result.Errors.push(new ValidationErrorInfo(
			"TargetItemName",
			"Target item name must be empty for Predicted Concept or Gold Concept items.",
			this.TargetItemName,
			ValidationErrorType.Failure
		));
	} else if (isEdge && this.TargetItemName == null) {
		result.Errors.push(new ValidationErrorInfo(
			"TargetItemName",
			"Target item name is required for Predicted Edge or Gold Edge items.",
			this.TargetItemName,
			ValidationErrorType.Failure
		));
	}
}', 'Concept items (Predicted Concept or Gold Concept) cannot have a target item name, while edge items (Predicted Edge or Gold Edge) must have a target item name specified.', 'ValidateTargetItemNameByItemKind', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '43250E35-ECE6-4858-8D36-DF82AE953964');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = 'E15B82F0-DAB0-4D4A-ACDC-1D1A0B7F4850') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('c4c4f36d-af16-4dc7-9213-dfc7d9067c20', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([TotalCostUSD] IS NULL OR [TotalCostUSD]>=(0))', 'public ValidateTotalCostUSDNonNegative(result: ValidationResult) {
	if (this.TotalCostUSD != null && this.TotalCostUSD < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"TotalCostUSD",
			"Total cost in USD must be zero or greater.",
			this.TotalCostUSD,
			ValidationErrorType.Failure
		));
	}
}', 'Total cost in USD, when provided, must be zero or greater to prevent negative cost values.', 'ValidateTotalCostUSDNonNegative', 'DF238F34-2837-EF11-86D4-6045BDEE16E6', 'E15B82F0-DAB0-4D4A-ACDC-1D1A0B7F4850');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ValidateConceptMetricsRange') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('0f9a9a3a-7969-45cc-80c9-ab87419cfe60', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([ConceptPrecision]>=(0) AND [ConceptPrecision]<=(1) AND [ConceptRecall]>=(0) AND [ConceptRecall]<=(1) AND [ConceptF1]>=(0) AND [ConceptF1]<=(1))', 'public ValidateConceptMetricsRange(result: ValidationResult) {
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
}', 'Concept precision, recall, and F1 score must each be between 0 and 1', 'ValidateConceptMetricsRange', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '1CFE3152-0862-4D30-AFA8-33239B22AF39');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ValidateCountsNonNegative') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('02f1da00-8b6e-480b-9b27-94bf22bb24f4', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([DocumentCount]>=(0) AND [ModelCallCount]>=(0) AND [GoldConceptCount]>=(0) AND [PredictedConceptCount]>=(0) AND [MatchedConceptCount]>=(0) AND [GoldEdgeCount]>=(0) AND [PredictedEdgeCount]>=(0) AND [MatchedEdgeCount]>=(0) AND [NameMatchedTypeDiffersCount]>=(0) AND ([JudgedSampleSize] IS NULL OR [JudgedSampleSize]>=(0)))', 'public ValidateCountsNonNegative(result: ValidationResult) {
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
}', 'All count and sample size metrics must be zero or greater to ensure accurate evaluation reporting', 'ValidateCountsNonNegative', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '1CFE3152-0862-4D30-AFA8-33239B22AF39');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ValidateCountsTowardQualityForReplayTier') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('edee7b11-8b03-4942-a8d1-09006e911278', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([Tier]<>N''Replay'' OR [CountsTowardQuality]=(0))', 'public ValidateCountsTowardQualityForReplayTier(result: ValidationResult) {
	if (this.Tier === "Replay" && this.CountsTowardQuality) {
		result.Errors.push(new ValidationErrorInfo(
			"CountsTowardQuality",
			"Replay tier runs cannot count toward quality.",
			this.CountsTowardQuality,
			ValidationErrorType.Failure
		));
	}
}', 'Replay tier runs cannot count toward quality metrics', 'ValidateCountsTowardQualityForReplayTier', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '1CFE3152-0862-4D30-AFA8-33239B22AF39');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ValidateEdgeMetricsRange') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('fdc69829-7588-491f-9ff4-b5308e1de67a', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([EdgePrecision]>=(0) AND [EdgePrecision]<=(1) AND [EdgeRecall]>=(0) AND [EdgeRecall]<=(1) AND [EdgeF1]>=(0) AND [EdgeF1]<=(1))', 'public ValidateEdgeMetricsRange(result: ValidationResult) {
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
}', 'Edge precision, edge recall, and edge F1 score must each be between 0 and 1 inclusive to ensure valid quality metric values.', 'ValidateEdgeMetricsRange', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '1CFE3152-0862-4D30-AFA8-33239B22AF39');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '1CFE3152-0862-4D30-AFA8-33239B22AF39' AND "Name" = 'ValidateJudgedPrecisionAndAgreementRanges') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('45bddbe7-7a30-4fc9-96a4-7103867d4185', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '(([JudgedPrecision] IS NULL OR [JudgedPrecision]>=(0) AND [JudgedPrecision]<=(1)) AND ([HumanJudgedPrecision] IS NULL OR [HumanJudgedPrecision]>=(0) AND [HumanJudgedPrecision]<=(1)) AND ([HumanJudgeAgreement] IS NULL OR [HumanJudgeAgreement]>=(0) AND [HumanJudgeAgreement]<=(1)))', 'public ValidateJudgedPrecisionAndAgreementRanges(result: ValidationResult) {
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
}', 'Judged precision, human-judged precision, and human judge agreement must each be between 0 and 1 when provided.', 'ValidateJudgedPrecisionAndAgreementRanges', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '1CFE3152-0862-4D30-AFA8-33239B22AF39');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '4DC967DA-DF76-4240-B102-3942EA0771C2') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('822e509b-c38e-4f60-9af9-875e6236582d', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([CooldownMinutes]>=(0))', 'public ValidateCooldownMinutesNonNegative(result: ValidationResult) {
	if (this.CooldownMinutes < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"CooldownMinutes",
			"Cooldown minutes must be 0 or greater.",
			this.CooldownMinutes,
			ValidationErrorType.Failure
		));
	}
}', 'Cooldown minutes must be 0 or greater to prevent negative cooldown periods', 'ValidateCooldownMinutesNonNegative', 'DF238F34-2837-EF11-86D4-6045BDEE16E6', '4DC967DA-DF76-4240-B102-3942EA0771C2');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = 'DF5BD994-0306-49A0-8D83-0B4DBC146160' AND "Name" = 'ValidateUpperThresholdValueByComparisonOperator') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('71cecc68-8c13-4c04-a882-496ea6b82108', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '(([ComparisonOperator]=N''Inside Range'' OR [ComparisonOperator]=N''Outside Range'') AND [UpperThresholdValue] IS NOT NULL AND [UpperThresholdValue]>=[ThresholdValue] OR NOT ([ComparisonOperator]=N''Inside Range'' OR [ComparisonOperator]=N''Outside Range'') AND [UpperThresholdValue] IS NULL)', 'public ValidateUpperThresholdValueByComparisonOperator(result: ValidationResult) {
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
}', 'Upper threshold value is required and must be greater than or equal to the threshold value when the comparison operator is Inside Range or Outside Range, and must be left empty for all other comparison operators', 'ValidateUpperThresholdValueByComparisonOperator', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'DF5BD994-0306-49A0-8D83-0B4DBC146160');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = 'E832D99E-663F-433A-8B6E-3737EE3C7A3C') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('95ad75dd-dd03-436b-a706-68b624e7dc12', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([SampleSize] IS NULL OR [SampleSize]>=(0))', 'public ValidateSampleSizeNonNegative(result: ValidationResult) {
	if (this.SampleSize != null && this.SampleSize < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"SampleSize",
			"Sample size must be zero or a positive number.",
			this.SampleSize,
			ValidationErrorType.Failure
		));
	}
}', 'Sample size, when provided, must be zero or a positive number', 'ValidateSampleSizeNonNegative', 'DF238F34-2837-EF11-86D4-6045BDEE16E6', 'E832D99E-663F-433A-8B6E-3737EE3C7A3C');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD' AND "Name" = 'ValidateWindowDaysAndMetricCounts') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('6e2b30ad-bef8-4c10-ba75-c18cada30d93', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([WindowDays]>=(1) AND [StaleApprovalCount]>=(0) AND [UnusedMemberCount]>=(0) AND [RejectedProposalCount]>=(0) AND [OpenContradictionCount]>=(0) AND [GapAlertCount]>=(0) AND [NearDuplicateGroupCount]>=(0) AND [PolicyReversalCount]>=(0))', 'public ValidateWindowDaysAndMetricCounts(result: ValidationResult) {
	if (this.WindowDays < 1) {
		result.Errors.push(new ValidationErrorInfo(
			"WindowDays",
			"WindowDays must be at least 1.",
			this.WindowDays,
			ValidationErrorType.Failure
		));
	}
	if (this.StaleApprovalCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"StaleApprovalCount",
			"StaleApprovalCount cannot be negative.",
			this.StaleApprovalCount,
			ValidationErrorType.Failure
		));
	}
	if (this.UnusedMemberCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"UnusedMemberCount",
			"UnusedMemberCount cannot be negative.",
			this.UnusedMemberCount,
			ValidationErrorType.Failure
		));
	}
	if (this.RejectedProposalCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"RejectedProposalCount",
			"RejectedProposalCount cannot be negative.",
			this.RejectedProposalCount,
			ValidationErrorType.Failure
		));
	}
	if (this.OpenContradictionCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"OpenContradictionCount",
			"OpenContradictionCount cannot be negative.",
			this.OpenContradictionCount,
			ValidationErrorType.Failure
		));
	}
	if (this.GapAlertCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"GapAlertCount",
			"GapAlertCount cannot be negative.",
			this.GapAlertCount,
			ValidationErrorType.Failure
		));
	}
	if (this.NearDuplicateGroupCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"NearDuplicateGroupCount",
			"NearDuplicateGroupCount cannot be negative.",
			this.NearDuplicateGroupCount,
			ValidationErrorType.Failure
		));
	}
	if (this.PolicyReversalCount < 0) {
		result.Errors.push(new ValidationErrorInfo(
			"PolicyReversalCount",
			"PolicyReversalCount cannot be negative.",
			this.PolicyReversalCount,
			ValidationErrorType.Failure
		));
	}
}', 'The analysis window must be at least 1 day, and all health metric counts (stale approvals, unused members, rejected proposals, open contradictions, gap alerts, near-duplicate groups, and policy reversals) must be zero or greater.', 'ValidateWindowDaysAndMetricCounts', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '0CB3E057-97D1-41C8-BFF8-52605A8FA2CD');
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
    MJGraphExtractionEvaluationRun_EvaluationRunID."ExtractorName" AS "EvaluationRun",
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
    g.*,
    MJGraphScorecardRun_ScorecardRunID."Status" AS "ScorecardRun"
FROM
    "__mj"."GraphScorecardMeasure" AS g
LEFT OUTER JOIN
    "__mj"."GraphScorecardRun" AS MJGraphScorecardRun_ScorecardRunID
  ON
    "g"."ScorecardRunID" = MJGraphScorecardRun_ScorecardRunID."ID"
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
    MJGraphExtractionEvaluationRun_ExtractionEvaluationRunID."ExtractorName" AS "ExtractionEvaluationRun"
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
