/**
 * @fileoverview Deterministic D73 scorer re-score helper & verifier for comparing `1.3.0` vs `1.4.0`
 * on unchanged stored STRONG, DRAFT, and 5-run DRAFT predictions before any D72 prompt run.
 *
 * @module @memberjunction/content-pipeline
 */

import { GOLD_SET_SCORER_VERSION, ScoreGoldSetExtraction } from './GoldSetScorer.js';
import type {
    CandidateExtractionSet,
    GoldSetCorpus,
    GoldSetScoreReport,
    GoldSetScorerOptions,
    MacroPrecisionRecallF1,
    NameMatchedTypeDiffersReport,
    PrecisionRecallF1,
} from './GoldSetTypes.js';
import {
    ComputeMetricDistribution,
    type DraftTierVarianceReport,
    type MetricDistributionStats,
    type ModelTierBaselineSnapshot,
} from './ModelTierConfig.js';

/** Strict metrics plus non-gating `NameMatchedTypeDiffers` under a single scorer version. */
export interface ScorerVersionResultSummary {
    readonly ScorerVersion: string;
    readonly MicroConceptMetrics: PrecisionRecallF1;
    readonly MacroConceptMetrics: MacroPrecisionRecallF1;
    readonly MicroEdgeMetrics: PrecisionRecallF1;
    readonly MacroEdgeMetrics: MacroPrecisionRecallF1;
    readonly NameMatchedTypeDiffers: NameMatchedTypeDiffersReport;
}

/** Side-by-side comparison of one unchanged baseline snapshot scored under `1.3.0` and `1.4.0`. */
export interface TierScorerComparisonEntry {
    readonly Tier: 'STRONG' | 'DRAFT';
    readonly SourceArtifact: string;
    readonly RecordedAtIso: string;
    readonly PrimaryModelName: string;
    readonly EffortLevel: number | null;
    readonly V1_3_0: ScorerVersionResultSummary;
    readonly V1_4_0: ScorerVersionResultSummary;
}

/** Side-by-side `1.3.0` vs `1.4.0` scores for one run inside the 5-run DRAFT variance artifact. */
export interface DraftVarianceRunScorerComparison {
    readonly RunIndex: number;
    readonly RecordedAtIso: string;
    readonly V1_3_0: {
        readonly ConceptPrecision: number;
        readonly ConceptRecall: number;
        readonly ConceptF1: number;
        readonly EdgePrecision: number;
        readonly EdgeRecall: number;
        readonly EdgeF1: number;
        readonly NameMatchedTypeDiffersCount: number;
    };
    readonly V1_4_0: {
        readonly ConceptPrecision: number;
        readonly ConceptRecall: number;
        readonly ConceptF1: number;
        readonly EdgePrecision: number;
        readonly EdgeRecall: number;
        readonly EdgeF1: number;
        readonly NameMatchedTypeDiffersCount: number;
        readonly NameMatchedTypeDiffers: NameMatchedTypeDiffersReport;
    };
}

/** Committed artifact comparing `1.3.0` vs `1.4.0` on unchanged pre-D72 stored predictions (D73). */
export interface D73ScorerRescoreArtifact {
    readonly SchemaVersion: 'canon-wave1b-d73-scorer-rescore/v1';
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly BaselineScorerVersion: '1.3.0';
    readonly RescoredScorerVersion: string;
    readonly Strong: TierScorerComparisonEntry;
    readonly Draft: TierScorerComparisonEntry;
    readonly DraftVariance: {
        readonly SourceArtifact: string;
        readonly RunCount: number;
        readonly V1_3_0: {
            readonly ConceptRecallStats: MetricDistributionStats;
            readonly ConceptF1Stats: MetricDistributionStats;
            readonly EdgeRecallStats: MetricDistributionStats;
            readonly EdgeF1Stats: MetricDistributionStats;
        };
        readonly V1_4_0: {
            readonly ConceptRecallStats: MetricDistributionStats;
            readonly ConceptF1Stats: MetricDistributionStats;
            readonly EdgeRecallStats: MetricDistributionStats;
            readonly EdgeF1Stats: MetricDistributionStats;
        };
        readonly Runs: readonly DraftVarianceRunScorerComparison[];
    };
}

function summarizeReport(report: GoldSetScoreReport): ScorerVersionResultSummary {
    return {
        ScorerVersion: report.ScorerVersion,
        MicroConceptMetrics: report.MicroConceptMetrics,
        MacroConceptMetrics: report.MacroConceptMetrics,
        MicroEdgeMetrics: report.MicroEdgeMetrics,
        MacroEdgeMetrics: report.MacroEdgeMetrics,
        NameMatchedTypeDiffers: report.NameMatchedTypeDiffers,
    };
}

function scoreUnchangedBaseline(
    corpus: GoldSetCorpus,
    baseline: ModelTierBaselineSnapshot,
    sourceArtifact: string,
): TierScorerComparisonEntry {
    const candidate: CandidateExtractionSet = {
        ExtractorName: baseline.ExtractorName,
        Documents: baseline.PredictedDocuments,
    };
    const baseOptions: GoldSetScorerOptions = {
        ExcludeProvenanceEdgeTypes: baseline.ScorerOptions.ExcludeProvenanceEdgeTypes ?? ['SourcedFrom', 'Mentions'],
        MatchTypeOnConcepts: baseline.ScorerOptions.MatchTypeOnConcepts,
        IncludeSelfLoopsAfterCollapse: baseline.ScorerOptions.IncludeSelfLoopsAfterCollapse,
        RequireExactEdgeDirection: baseline.ScorerOptions.RequireExactEdgeDirection,
        ExcludeSameAsFromScoredEdges: baseline.ScorerOptions.ExcludeSameAsFromScoredEdges,
    };
    const r13 = ScoreGoldSetExtraction(corpus, candidate, { ...baseOptions, PinnedScorerVersion: '1.3.0' });
    const r14 = ScoreGoldSetExtraction(corpus, candidate, { ...baseOptions, PinnedScorerVersion: '1.4.0' });
    return {
        Tier: baseline.Tier,
        SourceArtifact: sourceArtifact,
        RecordedAtIso: baseline.RecordedAtIso,
        PrimaryModelName: baseline.PrimaryModelName,
        EffortLevel: baseline.EffortLevel,
        V1_3_0: summarizeReport(r13),
        V1_4_0: summarizeReport(r14),
    };
}

/**
 * Re-scores unchanged stored STRONG, DRAFT, and 5-run DRAFT predictions side by side under
 * scorer `1.3.0` and `1.4.0` (D73) without mutating any stored predictions.
 */
export function BuildD73ScorerRescoreArtifact(
    corpus: GoldSetCorpus,
    strongBaseline: ModelTierBaselineSnapshot,
    draftBaseline: ModelTierBaselineSnapshot,
    draftVariance: DraftTierVarianceReport,
): D73ScorerRescoreArtifact {
    const strong = scoreUnchangedBaseline(corpus, strongBaseline, 'wave1b-model-baseline-strong.json');
    const draft = scoreUnchangedBaseline(corpus, draftBaseline, 'wave1b-model-baseline-draft.json');
    const baseOptions: GoldSetScorerOptions = { ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'] };

    const varianceRuns: DraftVarianceRunScorerComparison[] = draftVariance.Runs.map((run) => {
        if (!run.PredictedDocuments) {
            throw new Error(`DRAFT variance run #${run.RunIndex} is missing PredictedDocuments`);
        }
        const candidate: CandidateExtractionSet = {
            ExtractorName: `${draftBaseline.ExtractorName}#run-${run.RunIndex}`,
            Documents: run.PredictedDocuments,
        };
        const r13 = ScoreGoldSetExtraction(corpus, candidate, { ...baseOptions, PinnedScorerVersion: '1.3.0' });
        const r14 = ScoreGoldSetExtraction(corpus, candidate, { ...baseOptions, PinnedScorerVersion: '1.4.0' });
        return {
            RunIndex: run.RunIndex,
            RecordedAtIso: run.RecordedAtIso,
            V1_3_0: {
                ConceptPrecision: r13.MicroConceptMetrics.Precision,
                ConceptRecall: r13.MicroConceptMetrics.Recall,
                ConceptF1: r13.MicroConceptMetrics.F1,
                EdgePrecision: r13.MicroEdgeMetrics.Precision,
                EdgeRecall: r13.MicroEdgeMetrics.Recall,
                EdgeF1: r13.MicroEdgeMetrics.F1,
                NameMatchedTypeDiffersCount: r13.NameMatchedTypeDiffers.Count,
            },
            V1_4_0: {
                ConceptPrecision: r14.MicroConceptMetrics.Precision,
                ConceptRecall: r14.MicroConceptMetrics.Recall,
                ConceptF1: r14.MicroConceptMetrics.F1,
                EdgePrecision: r14.MicroEdgeMetrics.Precision,
                EdgeRecall: r14.MicroEdgeMetrics.Recall,
                EdgeF1: r14.MicroEdgeMetrics.F1,
                NameMatchedTypeDiffersCount: r14.NameMatchedTypeDiffers.Count,
                NameMatchedTypeDiffers: r14.NameMatchedTypeDiffers,
            },
        };
    });

    return {
        SchemaVersion: 'canon-wave1b-d73-scorer-rescore/v1',
        CorpusName: corpus.CorpusName,
        CorpusVersion: corpus.Version,
        BaselineScorerVersion: '1.3.0',
        RescoredScorerVersion: GOLD_SET_SCORER_VERSION,
        Strong: strong,
        Draft: draft,
        DraftVariance: {
            SourceArtifact: 'wave1b-draft-tier-variance.json',
            RunCount: varianceRuns.length,
            V1_3_0: {
                ConceptRecallStats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_3_0.ConceptRecall)),
                ConceptF1Stats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_3_0.ConceptF1)),
                EdgeRecallStats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_3_0.EdgeRecall)),
                EdgeF1Stats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_3_0.EdgeF1)),
            },
            V1_4_0: {
                ConceptRecallStats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_4_0.ConceptRecall)),
                ConceptF1Stats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_4_0.ConceptF1)),
                EdgeRecallStats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_4_0.EdgeRecall)),
                EdgeF1Stats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_4_0.EdgeF1)),
            },
            Runs: varianceRuns,
        },
    };
}

/** Deterministically verifies a committed {@link D73ScorerRescoreArtifact} against the stored baselines. */
export function VerifyD73ScorerRescoreArtifact(
    artifact: D73ScorerRescoreArtifact,
    corpus: GoldSetCorpus,
    strongBaseline: ModelTierBaselineSnapshot,
    draftBaseline: ModelTierBaselineSnapshot,
    draftVariance: DraftTierVarianceReport,
): void {
    const recomputed = BuildD73ScorerRescoreArtifact(corpus, strongBaseline, draftBaseline, draftVariance);
    if (JSON.stringify(artifact) !== JSON.stringify(recomputed)) {
        throw new Error('D73 scorer rescore artifact drifted from deterministic recomputation over stored baselines');
    }
}
