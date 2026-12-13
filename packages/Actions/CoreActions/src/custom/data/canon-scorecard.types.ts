/**
 * @fileoverview Strongly-typed interfaces for the Canon Health Scorecard service
 * (Wave 7 / Decisions D47, D50, D51, D67, A56, A57).
 *
 * @module @memberjunction/core-actions
 */

import type {
    MJGraphScorecardMeasureEntity,
    MJGraphScorecardRunEntity,
} from '@memberjunction/core-entities';
import type { NearDuplicateConceptReport } from '@memberjunction/clustering-engine';
import type { CanonSynonymsComparisonReport } from '@memberjunction/ai-agents';

/** Optional external measurement inputs (answer eval, load test, visibility test) folded into D50 measures. */
export interface ScorecardExternalMeasurements {
    readonly AnswerEval?: {
        readonly QuestionCount: number;
        readonly CanonOnAccuracy: number;
        readonly CanonOffAccuracy: number;
        readonly CanonOnWinRate: number;
        readonly CanonOnLossRate: number;
        readonly GeneralKnowledgeAccuracy?: number | null;
        readonly DocumentOnlyAccuracy?: number | null;
    } | null;
    readonly SynonymsComparison?: CanonSynonymsComparisonReport | null;
    readonly LoadTest?: {
        readonly ConceptCount: number;
        readonly EdgeCount: number;
        readonly FirstLoadMs: number;
        readonly ContextP95Ms: number;
        readonly PathSearchP95Ms?: number | null;
    } | null;
    readonly VisibilityLeakCount?: number | null;
}

/** Input to {@link RunCanonScorecardForGraph}. */
export interface RunCanonScorecardForGraphInput {
    readonly GraphID: string;
    readonly WindowDays?: number;
    readonly ScheduledJobRunID?: string | null;
    readonly ExtractionEvaluationRunID?: string | null;
    readonly ExternalMeasurements?: ScorecardExternalMeasurements;
    readonly PersistRun?: boolean;
}

/** Structured D50 measure row computed for a graph scorecard (A57). */
export interface CanonScorecardMeasureSnapshot {
    readonly MeasureName: string;
    readonly MeasureGroup: string;
    readonly Unit: string | null;
    readonly MeasuredValue: number | null;
    readonly TargetValue: number | null;
    readonly TargetOperator: MJGraphScorecardMeasureEntity['TargetOperator'];
    readonly TargetMet: boolean | null;
    readonly HoldsMerge: boolean;
    readonly SampleSize: number | null;
    readonly Details: Record<string, unknown>;
}

/** Extraction evaluation comparison embedded in the scorecard report. */
export interface ScorecardExtractionComparisonSummary {
    readonly LatestRunID: string | null;
    readonly PriorRunID: string | null;
    readonly Tier: string | null;
    readonly PromptHash: string | null;
    readonly ConceptRecall: number | null;
    readonly EdgeRecall: number | null;
    readonly JudgedPrecision: number | null;
    readonly JudgedHumanVerified: boolean;
    readonly TotalCostUSD: number | null;
    readonly CostUnknown: boolean;
    readonly ConceptRecallDelta: number | null;
    readonly EdgeRecallDelta: number | null;
    readonly PromptHashChanged: boolean;
}

/** Complete per-graph scorecard result returned by {@link RunCanonScorecardForGraph}. */
export interface CanonGraphScorecardResult {
    readonly ScorecardRunID: string | null;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly WindowDays: number;
    readonly OverallHealth: NonNullable<MJGraphScorecardRunEntity['OverallHealth']>;
    readonly ExtractionEvaluationRunID: string | null;
    readonly StaleApprovalCount: number;
    readonly UnusedMemberCount: number;
    readonly RejectedProposalCount: number;
    readonly RejectedByProposer: Readonly<Record<string, number>>;
    readonly OpenContradictionCount: number;
    readonly GapAlertCount: number;
    readonly NearDuplicateGroupCount: number;
    readonly PolicyReversalCount: number;
    readonly NearDuplicateReport: NearDuplicateConceptReport;
    readonly ExtractionComparison: ScorecardExtractionComparisonSummary;
    readonly SynonymsComparison: CanonSynonymsComparisonReport | null;
    readonly Measures: readonly CanonScorecardMeasureSnapshot[];
    readonly SummaryMarkdown: string;
}
