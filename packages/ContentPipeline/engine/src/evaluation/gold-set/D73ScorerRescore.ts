/**
 * @fileoverview Deterministic D73 scorer re-score helper & verifier for comparing `1.3.0` vs the
 * current D73 scorer (`RescoredScorerVersion`, currently `'1.4.1'`) on unchanged archived pre-D72
 * STRONG, DRAFT, and 5-run DRAFT predictions before any D72 prompt run (Findings 216, 224).
 *
 * @module @memberjunction/content-pipeline
 */

import { GOLD_SET_SCORER_VERSION, ScoreGoldSetExtraction } from './GoldSetScorer.js';
import type { SurfaceNormalizationVersion } from './EquivalenceResolver.js';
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

/** Immutable archive holding pre-D72 stored predictions so D73 scorer re-score verification never skips (Finding 216). */
export interface PreD72PredictionsArchive {
    readonly SchemaVersion: 'canon-wave1b-pre-d72-archive/v1';
    readonly SourceCommit: string;
    readonly Strong: ModelTierBaselineSnapshot;
    readonly Draft: ModelTierBaselineSnapshot;
    readonly DraftVariance: DraftTierVarianceReport;
}

/** Filename of the immutable pre-D72 predictions archive referenced by `wave1b-d73-scorer-rescore.json`. */
export const PRE_D72_ARCHIVE_FILENAME = 'wave1b-pre-d72-predictions-archive.json';

/** Strict metrics plus non-gating `NameMatchedTypeDiffers` under a single scorer version. */
export interface ScorerVersionResultSummary {
    readonly ScorerVersion: string;
    readonly MicroConceptMetrics: PrecisionRecallF1;
    readonly MacroConceptMetrics: MacroPrecisionRecallF1;
    readonly MicroEdgeMetrics: PrecisionRecallF1;
    readonly MacroEdgeMetrics: MacroPrecisionRecallF1;
    readonly NameMatchedTypeDiffers: NameMatchedTypeDiffersReport;
}

/** Side-by-side comparison of one archived pre-D72 baseline snapshot scored under `1.3.0` and `RescoredScorerVersion`. */
export interface TierScorerComparisonEntry {
    readonly Tier: 'STRONG' | 'DRAFT';
    readonly SourceArtifact: string;
    readonly RecordedAtIso: string;
    readonly PrimaryModelName: string;
    readonly EffortLevel: number | null;
    readonly V1_3_0: ScorerVersionResultSummary;
    readonly Rescored: ScorerVersionResultSummary;
}

/** Side-by-side `1.3.0` vs `RescoredScorerVersion` scores for one run inside the 5-run DRAFT variance archive. */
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
    readonly Rescored: {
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

/** Committed artifact comparing `1.3.0` vs `RescoredScorerVersion` on unchanged archived pre-D72 predictions (D73 / Finding 224). */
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
        readonly Rescored: {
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
    rescoredVersion: SurfaceNormalizationVersion,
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
    const rCurrent = ScoreGoldSetExtraction(corpus, candidate, { ...baseOptions, PinnedScorerVersion: rescoredVersion });
    return {
        Tier: baseline.Tier,
        SourceArtifact: sourceArtifact,
        RecordedAtIso: baseline.RecordedAtIso,
        PrimaryModelName: baseline.PrimaryModelName,
        EffortLevel: baseline.EffortLevel,
        V1_3_0: summarizeReport(r13),
        Rescored: summarizeReport(rCurrent),
    };
}

/**
 * Re-scores unchanged stored pre-D72 STRONG, DRAFT, and 5-run DRAFT predictions side by side under
 * scorer `1.3.0` and `rescoredVersion` (default `GOLD_SET_SCORER_VERSION` = `'1.4.1'`) without mutating
 * any stored predictions (D73 / Finding 216).
 */
export function BuildD73ScorerRescoreArtifact(
    corpus: GoldSetCorpus,
    strongBaseline: ModelTierBaselineSnapshot,
    draftBaseline: ModelTierBaselineSnapshot,
    draftVariance: DraftTierVarianceReport,
    sourceArtifact: string = PRE_D72_ARCHIVE_FILENAME,
    rescoredVersion: SurfaceNormalizationVersion = GOLD_SET_SCORER_VERSION as SurfaceNormalizationVersion,
): D73ScorerRescoreArtifact {
    const strong = scoreUnchangedBaseline(corpus, strongBaseline, `${sourceArtifact}#Strong`, rescoredVersion);
    const draft = scoreUnchangedBaseline(corpus, draftBaseline, `${sourceArtifact}#Draft`, rescoredVersion);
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
        const rCurrent = ScoreGoldSetExtraction(corpus, candidate, { ...baseOptions, PinnedScorerVersion: rescoredVersion });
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
            Rescored: {
                ConceptPrecision: rCurrent.MicroConceptMetrics.Precision,
                ConceptRecall: rCurrent.MicroConceptMetrics.Recall,
                ConceptF1: rCurrent.MicroConceptMetrics.F1,
                EdgePrecision: rCurrent.MicroEdgeMetrics.Precision,
                EdgeRecall: rCurrent.MicroEdgeMetrics.Recall,
                EdgeF1: rCurrent.MicroEdgeMetrics.F1,
                NameMatchedTypeDiffersCount: rCurrent.NameMatchedTypeDiffers.Count,
                NameMatchedTypeDiffers: rCurrent.NameMatchedTypeDiffers,
            },
        };
    });

    return {
        SchemaVersion: 'canon-wave1b-d73-scorer-rescore/v1',
        CorpusName: corpus.CorpusName,
        CorpusVersion: corpus.Version,
        BaselineScorerVersion: '1.3.0',
        RescoredScorerVersion: rescoredVersion,
        Strong: strong,
        Draft: draft,
        DraftVariance: {
            SourceArtifact: `${sourceArtifact}#DraftVariance`,
            RunCount: varianceRuns.length,
            V1_3_0: {
                ConceptRecallStats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_3_0.ConceptRecall)),
                ConceptF1Stats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_3_0.ConceptF1)),
                EdgeRecallStats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_3_0.EdgeRecall)),
                EdgeF1Stats: ComputeMetricDistribution(varianceRuns.map((r) => r.V1_3_0.EdgeF1)),
            },
            Rescored: {
                ConceptRecallStats: ComputeMetricDistribution(varianceRuns.map((r) => r.Rescored.ConceptRecall)),
                ConceptF1Stats: ComputeMetricDistribution(varianceRuns.map((r) => r.Rescored.ConceptF1)),
                EdgeRecallStats: ComputeMetricDistribution(varianceRuns.map((r) => r.Rescored.EdgeRecall)),
                EdgeF1Stats: ComputeMetricDistribution(varianceRuns.map((r) => r.Rescored.EdgeF1)),
            },
            Runs: varianceRuns,
        },
    };
}

/** Deterministically verifies a committed {@link D73ScorerRescoreArtifact} against the archived pre-D72 baselines. */
export function VerifyD73ScorerRescoreArtifact(
    artifact: D73ScorerRescoreArtifact,
    corpus: GoldSetCorpus,
    strongBaseline: ModelTierBaselineSnapshot,
    draftBaseline: ModelTierBaselineSnapshot,
    draftVariance: DraftTierVarianceReport,
    sourceArtifact: string = PRE_D72_ARCHIVE_FILENAME,
): void {
    const pinnedRescored = artifact.RescoredScorerVersion;
    if (pinnedRescored !== '1.4.0' && pinnedRescored !== '1.4.1') {
        throw new Error(`Unsupported D73 RescoredScorerVersion '${pinnedRescored}'`);
    }
    const recomputed = BuildD73ScorerRescoreArtifact(
        corpus,
        strongBaseline,
        draftBaseline,
        draftVariance,
        sourceArtifact,
        pinnedRescored,
    );
    if (JSON.stringify(artifact) !== JSON.stringify(recomputed)) {
        throw new Error('D73 scorer rescore artifact drifted from deterministic recomputation over archived pre-D72 baselines');
    }
}
