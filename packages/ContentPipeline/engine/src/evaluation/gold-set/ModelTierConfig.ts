/**
 * @fileoverview Metadata-driven AI Configuration & Prompt-Model Tier Resolution for Canon Extraction (D57 / D49).
 *
 * Resolves `STRONG` and `DRAFT` extraction tiers and the cross-vendor D49 `Canon Extraction Judge`
 * configuration strictly from MemberJunction's `MJ: AI Configurations`, `MJ: AI Prompts`, and
 * `MJ: AI Prompt Models` metadata via `AIEngine`. Contains zero hard-coded model names, vendor names,
 * API keys, or numeric effort levels so swapping a tier's model or effort is purely a metadata edit.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { IndexByUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { GOLD_SET_SCORER_VERSION, ScoreGoldSetExtraction } from './GoldSetScorer.js';
import type {
    CandidateDocumentExtraction,
    CandidateExtractionSet,
    GoldSetCorpus,
    GoldSetScoreReport,
    GoldSetScorerOptions,
} from './GoldSetTypes.js';

/** Canon extraction model tier identifier (D57). */
export type ExtractionModelTier = 'STRONG' | 'DRAFT';

/** Well-known AI Configuration names seeded in `metadata/ai-configurations/.ai-configurations.json`. */
export const CANON_STRONG_AI_CONFIGURATION_NAME = 'Canon Extraction Strong';
export const CANON_DRAFT_AI_CONFIGURATION_NAME = 'Canon Extraction Draft';
export const CANON_JUDGE_AI_CONFIGURATION_NAME = 'Canon Extraction Judge';

/** Managed prompt names used by extraction and D49 judged precision evaluation. */
export const GRAPH_EXTRACTION_PROMPT_NAME = 'Graph Concept Extraction';
export const GRAPH_EXTRACTION_JUDGE_PROMPT_NAME = 'Graph Extraction Judge';

/** Maps each extraction tier identifier to its canonical AI Configuration name. */
export const CANON_TIER_CONFIGURATION_NAMES: Readonly<Record<ExtractionModelTier, string>> = {
    STRONG: CANON_STRONG_AI_CONFIGURATION_NAME,
    DRAFT: CANON_DRAFT_AI_CONFIGURATION_NAME,
};

/** Resolved prompt-model row bound to an AI Configuration or universal fallback. */
export interface ResolvedPromptModelBinding {
    readonly PromptModelID: string;
    readonly ModelID: string;
    readonly ModelName: string;
    readonly APIName: string;
    readonly VendorID: string;
    readonly VendorName: string;
    readonly ConfigurationID: string | null;
    readonly Priority: number;
    readonly EffortLevel: number | null;
    readonly ModelIsActive: boolean;
}

/** Resolved metadata for one extraction tier (`STRONG` or `DRAFT`). */
export interface ResolvedExtractionTierConfig {
    readonly Tier: ExtractionModelTier;
    readonly ConfigurationID: string;
    readonly ConfigurationName: string;
    readonly PromptID: string;
    readonly PromptName: string;
    readonly PrimaryBinding: ResolvedPromptModelBinding;
    readonly AllBindings: readonly ResolvedPromptModelBinding[];
}

/** Resolved metadata for the cross-vendor D49 extraction judge. */
export interface ResolvedExtractionJudgeConfig {
    readonly ConfigurationID: string;
    readonly ConfigurationName: string;
    readonly PromptID: string;
    readonly PromptName: string;
    readonly PrimaryBinding: ResolvedPromptModelBinding;
    readonly AllBindings: readonly ResolvedPromptModelBinding[];
}

/** Aggregated telemetry for a full corpus extraction run. */
export interface CorpusRunSpendTelemetry {
    readonly ModelCallCount: number;
    readonly TotalCostUSD: number;
    readonly CostUnknown: boolean;
    readonly PromptRunIDs: readonly string[];
}

/** Persisted model-path baseline snapshot (Wave 1b.2) holding both metrics and every raw prediction for exact replay. */
export interface ModelTierBaselineSnapshot {
    readonly SchemaVersion: 'canon-wave1b-model-baseline/v1';
    readonly RecordedAtIso: string;
    readonly Tier: ExtractionModelTier;
    readonly ExecutionMode: 'live-model';
    readonly ConfigurationName: string;
    readonly ConfigurationID: string;
    readonly PrimaryModelName: string;
    readonly PrimaryModelAPIName: string;
    readonly PrimaryVendorName: string;
    readonly EffortLevel: number | null;
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly ExtractorName: string;
    readonly ScorerVersion: string;
    readonly ScorerOptions: GoldSetScorerOptions;
    readonly SpendTelemetry: CorpusRunSpendTelemetry;
    readonly ScoreReport: GoldSetScoreReport;
    readonly PredictedDocuments: readonly CandidateDocumentExtraction[];
}

/** Summary entry for one individual DRAFT-tier run inside the multi-run variance artifact. */
export interface DraftTierRunEntry {
    readonly RunIndex: number;
    readonly RecordedAtIso: string;
    readonly ConceptPrecision: number;
    readonly ConceptRecall: number;
    readonly ConceptF1: number;
    readonly EdgePrecision: number;
    readonly EdgeRecall: number;
    readonly EdgeF1: number;
    readonly PredictedConceptCount: number;
    readonly PredictedEdgeCount: number;
    readonly SpendTelemetry: CorpusRunSpendTelemetry;
}

/** Summary distribution across numeric metric values (`min`, `max`, `mean`, `stddev`). */
export interface MetricDistributionStats {
    readonly Min: number;
    readonly Max: number;
    readonly Mean: number;
    readonly StdDev: number;
}

/** Aggregate variance report committed in `wave1b-draft-tier-variance.json` (>= 5 runs). */
export interface DraftTierVarianceReport {
    readonly SchemaVersion: 'canon-wave1b-draft-variance/v1';
    readonly GeneratedAtIso: string;
    readonly Tier: 'DRAFT';
    readonly ConfigurationName: string;
    readonly ConfigurationID: string;
    readonly PrimaryModelName: string;
    readonly PrimaryVendorName: string;
    readonly EffortLevel: number | null;
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly RunCount: number;
    readonly TotalSpendUSD: number;
    readonly AnyCostUnknown: boolean;
    readonly ConceptF1Stats: MetricDistributionStats;
    readonly ConceptPrecisionStats: MetricDistributionStats;
    readonly ConceptRecallStats: MetricDistributionStats;
    readonly EdgeF1Stats: MetricDistributionStats;
    readonly Runs: readonly DraftTierRunEntry[];
}

/** Single item verdict emitted by the D49 cross-vendor judge. */
export interface JudgedItemVerdict {
    readonly DocumentID: string;
    readonly ItemKind: 'concept' | 'edge';
    readonly Label: string;
    readonly DetailsSummary: string;
    readonly Supported: boolean;
    readonly Confidence: number;
    readonly Rationale: string;
    readonly EvidenceQuote: string | null;
    readonly PromptRunID: string | null;
    readonly CostUSD: number | null;
}

/** Persisted D49 cross-vendor judged precision artifact (`wave1b-judged-precision.json`). */
export interface JudgedPrecisionSnapshot {
    readonly SchemaVersion: 'canon-wave1b-judged-precision/v1';
    readonly EvaluatedAtIso: string;
    readonly JudgeConfigurationName: string;
    readonly JudgeConfigurationID: string;
    readonly JudgePromptName: string;
    readonly JudgeModelName: string;
    readonly JudgeVendorName: string;
    readonly ExtractorTier: ExtractionModelTier;
    readonly ExtractorModelName: string;
    readonly ExtractorVendorName: string;
    readonly TotalEvaluatedCount: number;
    readonly SupportedCount: number;
    readonly UnsupportedCount: number;
    readonly JudgedPrecision: number;
    readonly ConceptEvaluatedCount: number;
    readonly ConceptSupportedCount: number;
    readonly EdgeEvaluatedCount: number;
    readonly EdgeSupportedCount: number;
    readonly TotalJudgeCostUSD: number;
    readonly JudgeCostUnknown: boolean;
    readonly PromptRunIDs: readonly string[];
    readonly Verdicts: readonly JudgedItemVerdict[];
}

const METRIC_ROUNDING_SCALE = 10_000; // 4 decimal places for reproducible JSON precision comparisons
const COST_ROUNDING_SCALE = 1_000_000; // 6 decimal places for sub-cent LLM spend accounting
const MIN_DRAFT_VARIANCE_RUNS = 5; // D59 mandates at least five draft-tier runs to measure variance and spread

/** Rounds numeric evaluation metrics deterministically to 4 decimal places. */
export function RoundEvaluationMetric(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return Math.round(value * METRIC_ROUNDING_SCALE) / METRIC_ROUNDING_SCALE;
}

/** Computes min, max, arithmetic mean, and population standard deviation for a non-empty metric series. */
export function ComputeMetricDistribution(values: readonly number[]): MetricDistributionStats {
    if (values.length === 0) {
        throw new Error('ComputeMetricDistribution requires at least one numeric sample');
    }
    let min = values[0];
    let max = values[0];
    let sum = 0;
    for (const v of values) {
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
    }
    const mean = sum / values.length;
    let sqDiffSum = 0;
    for (const v of values) {
        const diff = v - mean;
        sqDiffSum += diff * diff;
    }
    const stdDev = Math.sqrt(sqDiffSum / values.length);
    return {
        Min: RoundEvaluationMetric(min),
        Max: RoundEvaluationMetric(max),
        Mean: RoundEvaluationMetric(mean),
        StdDev: RoundEvaluationMetric(stdDev),
    };
}

/** Aggregates call count, USD spend, and unique prompt run IDs across document extractions. */
export function AggregateCorpusSpendTelemetry(documents: readonly CandidateDocumentExtraction[]): CorpusRunSpendTelemetry {
    let modelCallCount = 0;
    let totalCostUSD = 0;
    let costUnknown = false;
    const seenPromptRunIDs = new Set<string>();

    for (const doc of documents) {
        modelCallCount += doc.ModelCallCount ?? 0;
        if (doc.CostUnknown) {
            costUnknown = true;
        }
        if (typeof doc.AccumulatedCostUSD === 'number' && Number.isFinite(doc.AccumulatedCostUSD)) {
            totalCostUSD += doc.AccumulatedCostUSD;
        }
        for (const id of doc.PromptRunIDs ?? []) {
            if (id && !seenPromptRunIDs.has(id)) {
                seenPromptRunIDs.add(id);
            }
        }
    }

    return {
        ModelCallCount: modelCallCount,
        TotalCostUSD: Math.round(totalCostUSD * COST_ROUNDING_SCALE) / COST_ROUNDING_SCALE,
        CostUnknown: costUnknown,
        PromptRunIDs: [...seenPromptRunIDs],
    };
}

/** Builds a persisted {@link ModelTierBaselineSnapshot} from a completed live extraction run. */
export function BuildModelTierBaselineSnapshot(
    tierConfig: ResolvedExtractionTierConfig,
    corpus: GoldSetCorpus,
    candidate: CandidateExtractionSet,
    scorerOptions: GoldSetScorerOptions = { ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'] },
    recordedAtIso: string = new Date().toISOString(),
): ModelTierBaselineSnapshot {
    const scoreReport = ScoreGoldSetExtraction(corpus, candidate, scorerOptions);
    const spendTelemetry = AggregateCorpusSpendTelemetry(candidate.Documents);
    return {
        SchemaVersion: 'canon-wave1b-model-baseline/v1',
        RecordedAtIso: recordedAtIso,
        Tier: tierConfig.Tier,
        ExecutionMode: 'live-model',
        ConfigurationName: tierConfig.ConfigurationName,
        ConfigurationID: tierConfig.ConfigurationID,
        PrimaryModelName: tierConfig.PrimaryBinding.ModelName,
        PrimaryModelAPIName: tierConfig.PrimaryBinding.APIName,
        PrimaryVendorName: tierConfig.PrimaryBinding.VendorName,
        EffortLevel: tierConfig.PrimaryBinding.EffortLevel,
        CorpusName: corpus.CorpusName,
        CorpusVersion: corpus.Version,
        ExtractorName: candidate.ExtractorName,
        ScorerVersion: GOLD_SET_SCORER_VERSION,
        ScorerOptions: scorerOptions,
        SpendTelemetry: spendTelemetry,
        ScoreReport: scoreReport,
        PredictedDocuments: candidate.Documents,
    };
}

/**
 * Deterministic replay verifier (Reviewer Finding 20 carry-over): re-scores the persisted predictions
 * in a {@link ModelTierBaselineSnapshot} against `corpus` with `ScoreGoldSetExtraction` and throws if
 * any recorded metric or spend call count drifts. Requires no model call.
 */
export function VerifyModelTierBaselineSnapshot(
    baseline: ModelTierBaselineSnapshot,
    corpus: GoldSetCorpus,
    expectedTier?: ExtractionModelTier,
): GoldSetScoreReport {
    if (baseline.SchemaVersion !== 'canon-wave1b-model-baseline/v1') {
        throw new Error(`Unsupported baseline SchemaVersion '${String(baseline.SchemaVersion)}'`);
    }
    if (expectedTier && baseline.Tier !== expectedTier) {
        throw new Error(`Expected baseline tier '${expectedTier}', got '${baseline.Tier}'`);
    }
    if (baseline.ExecutionMode !== 'live-model') {
        throw new Error(`Baseline ExecutionMode must be 'live-model', got '${String(baseline.ExecutionMode)}'`);
    }
    if (baseline.CorpusVersion !== corpus.Version) {
        throw new Error(
            `Baseline CorpusVersion '${baseline.CorpusVersion}' does not match corpus version '${corpus.Version}'`,
        );
    }
    if (baseline.PredictedDocuments.length !== corpus.Documents.length) {
        throw new Error(
            `Baseline has ${baseline.PredictedDocuments.length} documents; corpus has ${corpus.Documents.length}`,
        );
    }
    if (baseline.SpendTelemetry.ModelCallCount <= 0) {
        throw new Error(`Baseline '${baseline.Tier}' must record > 0 model calls`);
    }

    const candidate: CandidateExtractionSet = {
        ExtractorName: baseline.ExtractorName,
        Documents: baseline.PredictedDocuments,
    };
    const rescored = ScoreGoldSetExtraction(corpus, candidate, baseline.ScorerOptions);

    const comparisons: ReadonlyArray<readonly [string, object, object]> = [
        ['MicroConceptMetrics', rescored.MicroConceptMetrics, baseline.ScoreReport.MicroConceptMetrics],
        ['MacroConceptMetrics', rescored.MacroConceptMetrics, baseline.ScoreReport.MacroConceptMetrics],
        ['MicroEdgeMetrics', rescored.MicroEdgeMetrics, baseline.ScoreReport.MicroEdgeMetrics],
        ['MacroEdgeMetrics', rescored.MacroEdgeMetrics, baseline.ScoreReport.MacroEdgeMetrics],
    ];
    for (const [label, actual, recorded] of comparisons) {
        const actualJson = JSON.stringify(actual);
        const recordedJson = JSON.stringify(recorded);
        if (actualJson !== recordedJson) {
            throw new Error(
                `${baseline.Tier} baseline replay ${label} drifted from committed snapshot: expected ${recordedJson}, got ${actualJson}`,
            );
        }
    }

    const recomputedSpend = AggregateCorpusSpendTelemetry(baseline.PredictedDocuments);
    if (recomputedSpend.ModelCallCount !== baseline.SpendTelemetry.ModelCallCount) {
        throw new Error(
            `${baseline.Tier} baseline ModelCallCount drifted: recorded ${baseline.SpendTelemetry.ModelCallCount}, recomputed ${recomputedSpend.ModelCallCount}`,
        );
    }
    if (Math.abs(recomputedSpend.TotalCostUSD - baseline.SpendTelemetry.TotalCostUSD) > 1e-5) {
        throw new Error(
            `${baseline.Tier} baseline TotalCostUSD drifted: recorded ${baseline.SpendTelemetry.TotalCostUSD}, recomputed ${recomputedSpend.TotalCostUSD}`,
        );
    }

    return rescored;
}

/** Builds a persisted {@link DraftTierVarianceReport} from `>= 5` DRAFT-tier baseline snapshots. */
export function BuildDraftTierVarianceReport(
    draftSnapshots: readonly ModelTierBaselineSnapshot[],
    generatedAtIso: string = new Date().toISOString(),
): DraftTierVarianceReport {
    if (draftSnapshots.length < MIN_DRAFT_VARIANCE_RUNS) {
        throw new Error(
            `BuildDraftTierVarianceReport requires at least ${MIN_DRAFT_VARIANCE_RUNS} DRAFT snapshots (got ${draftSnapshots.length})`,
        );
    }
    const first = draftSnapshots[0];
    const runs: DraftTierRunEntry[] = draftSnapshots.map((snap, index) => ({
        RunIndex: index + 1,
        RecordedAtIso: snap.RecordedAtIso,
        ConceptPrecision: snap.ScoreReport.MicroConceptMetrics.Precision,
        ConceptRecall: snap.ScoreReport.MicroConceptMetrics.Recall,
        ConceptF1: snap.ScoreReport.MicroConceptMetrics.F1,
        EdgePrecision: snap.ScoreReport.MicroEdgeMetrics.Precision,
        EdgeRecall: snap.ScoreReport.MicroEdgeMetrics.Recall,
        EdgeF1: snap.ScoreReport.MicroEdgeMetrics.F1,
        PredictedConceptCount: snap.ScoreReport.MicroConceptMetrics.PredictedCount,
        PredictedEdgeCount: snap.ScoreReport.MicroEdgeMetrics.PredictedCount,
        SpendTelemetry: snap.SpendTelemetry,
    }));
    const rawTotalSpend = runs.reduce((acc, r) => acc + r.SpendTelemetry.TotalCostUSD, 0);
    return {
        SchemaVersion: 'canon-wave1b-draft-variance/v1',
        GeneratedAtIso: generatedAtIso,
        Tier: 'DRAFT',
        ConfigurationName: first.ConfigurationName,
        ConfigurationID: first.ConfigurationID,
        PrimaryModelName: first.PrimaryModelName,
        PrimaryVendorName: first.PrimaryVendorName,
        EffortLevel: first.EffortLevel,
        CorpusName: first.CorpusName,
        CorpusVersion: first.CorpusVersion,
        RunCount: runs.length,
        TotalSpendUSD: Math.round(rawTotalSpend * COST_ROUNDING_SCALE) / COST_ROUNDING_SCALE,
        AnyCostUnknown: runs.some((r) => r.SpendTelemetry.CostUnknown),
        ConceptF1Stats: ComputeMetricDistribution(runs.map((r) => r.ConceptF1)),
        ConceptPrecisionStats: ComputeMetricDistribution(runs.map((r) => r.ConceptPrecision)),
        ConceptRecallStats: ComputeMetricDistribution(runs.map((r) => r.ConceptRecall)),
        EdgeF1Stats: ComputeMetricDistribution(runs.map((r) => r.EdgeF1)),
        Runs: runs,
    };
}

/** Verifies a committed {@link DraftTierVarianceReport} has >= 5 runs, exact distribution stats, and consistent spend. */
export function VerifyDraftTierVarianceReport(
    variance: DraftTierVarianceReport,
    expectedCorpusVersion?: string,
): void {
    if (variance.SchemaVersion !== 'canon-wave1b-draft-variance/v1') {
        throw new Error(`Unsupported variance SchemaVersion '${String(variance.SchemaVersion)}'`);
    }
    if (variance.Tier !== 'DRAFT') {
        throw new Error(`Variance report Tier must be 'DRAFT', got '${String(variance.Tier)}'`);
    }
    if (expectedCorpusVersion && variance.CorpusVersion !== expectedCorpusVersion) {
        throw new Error(
            `Variance CorpusVersion '${variance.CorpusVersion}' does not match expected '${expectedCorpusVersion}'`,
        );
    }
    if (variance.Runs.length < MIN_DRAFT_VARIANCE_RUNS) {
        throw new Error(
            `DRAFT variance artifact must contain >= ${MIN_DRAFT_VARIANCE_RUNS} runs (got ${variance.Runs.length})`,
        );
    }
    if (variance.RunCount !== variance.Runs.length) {
        throw new Error(`Variance RunCount (${variance.RunCount}) does not match Runs.length (${variance.Runs.length})`);
    }
    if (!variance.AnyCostUnknown && variance.TotalSpendUSD <= 0) {
        throw new Error(`DRAFT variance TotalSpendUSD must be positive when costs are known (got ${variance.TotalSpendUSD})`);
    }

    const statChecks: ReadonlyArray<readonly [string, MetricDistributionStats, MetricDistributionStats]> = [
        ['ConceptF1Stats', variance.ConceptF1Stats, ComputeMetricDistribution(variance.Runs.map((r) => r.ConceptF1))],
        ['ConceptPrecisionStats', variance.ConceptPrecisionStats, ComputeMetricDistribution(variance.Runs.map((r) => r.ConceptPrecision))],
        ['ConceptRecallStats', variance.ConceptRecallStats, ComputeMetricDistribution(variance.Runs.map((r) => r.ConceptRecall))],
        ['EdgeF1Stats', variance.EdgeF1Stats, ComputeMetricDistribution(variance.Runs.map((r) => r.EdgeF1))],
    ];
    for (const [label, recorded, recomputed] of statChecks) {
        if (JSON.stringify(recorded) !== JSON.stringify(recomputed)) {
            throw new Error(
                `DRAFT variance ${label} drifted: recorded ${JSON.stringify(recorded)}, recomputed ${JSON.stringify(recomputed)}`,
            );
        }
    }

    const sumSpend = variance.Runs.reduce((acc, r) => acc + r.SpendTelemetry.TotalCostUSD, 0);
    if (Math.abs(variance.TotalSpendUSD - sumSpend) > 1e-5) {
        throw new Error(`DRAFT variance TotalSpendUSD (${variance.TotalSpendUSD}) does not match sum of runs (${sumSpend})`);
    }
}

/** Minimal structural subset of `AIEngine` needed to resolve tiers without database/entity casts in tests. */
export interface ExtractionMetadataSource {
    Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void>;
    readonly Configurations: ReadonlyArray<{ readonly ID: string; readonly Name: string; readonly Status: string | null }>;
    readonly Prompts: ReadonlyArray<{ readonly ID: string; readonly Name: string; readonly Status: string | null }>;
    readonly Models: ReadonlyArray<{ readonly ID: string; readonly Name: string; readonly APIName: string | null; readonly IsActive: boolean }>;
    readonly Vendors: ReadonlyArray<{ readonly ID: string; readonly Name: string }>;
    readonly PromptModelsByPromptID: ReadonlyMap<
        string,
        ReadonlyArray<{
            readonly ID: string;
            readonly ModelID: string;
            readonly VendorID: string | null;
            readonly Vendor: string | null;
            readonly ConfigurationID: string | null;
            readonly Priority: number;
            readonly EffortLevel: number | null;
            readonly Status: string;
        }>
    >;
}

/**
 * Resolves either `STRONG` or `DRAFT` extraction tier metadata strictly from `AIEngine.Instance`.
 * Fails fast with an actionable error if the configuration, prompt, or active model binding is missing.
 */
export async function ResolveExtractionTierConfig(
    tier: ExtractionModelTier,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    metadataSource: ExtractionMetadataSource = AIEngine.Instance,
): Promise<ResolvedExtractionTierConfig> {
    const configurationName = CANON_TIER_CONFIGURATION_NAMES[tier];
    const resolved = await resolveConfigAndPromptBindings(
        configurationName,
        GRAPH_EXTRACTION_PROMPT_NAME,
        contextUser,
        provider,
        metadataSource,
    );
    return {
        Tier: tier,
        ConfigurationID: resolved.ConfigurationID,
        ConfigurationName: resolved.ConfigurationName,
        PromptID: resolved.PromptID,
        PromptName: resolved.PromptName,
        PrimaryBinding: resolved.PrimaryBinding,
        AllBindings: resolved.AllBindings,
    };
}

/**
 * Resolves the D49 cross-vendor judge AI Configuration and managed prompt bindings from `AIEngine.Instance`.
 */
export async function ResolveExtractionJudgeConfig(
    configurationName: string = CANON_JUDGE_AI_CONFIGURATION_NAME,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    metadataSource: ExtractionMetadataSource = AIEngine.Instance,
): Promise<ResolvedExtractionJudgeConfig> {
    return resolveConfigAndPromptBindings(
        configurationName,
        GRAPH_EXTRACTION_JUDGE_PROMPT_NAME,
        contextUser,
        provider,
        metadataSource,
    );
}

async function resolveConfigAndPromptBindings(
    configurationName: string,
    promptName: string,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | undefined,
    engine: ExtractionMetadataSource,
): Promise<ResolvedExtractionJudgeConfig> {
    await engine.Config(false, contextUser, provider);

    const normalizedConfigName = configurationName.trim().toLowerCase();
    const config = engine.Configurations.find(
        (c) => c.Name.trim().toLowerCase() === normalizedConfigName && c.Status === 'Active',
    );
    if (!config) {
        throw new Error(
            `Active AI Configuration '${configurationName}' was not found in AIEngine metadata. Run 'mj sync push' before executing model-tier extraction.`,
        );
    }

    const normalizedPromptName = promptName.trim().toLowerCase();
    const prompt = engine.Prompts.find(
        (p) => p.Name.trim().toLowerCase() === normalizedPromptName && p.Status === 'Active',
    );
    if (!prompt) {
        throw new Error(`Active AI Prompt '${promptName}' was not found in AIEngine metadata.`);
    }

    const rawPromptModels =
        engine.PromptModelsByPromptID.get(NormalizeUUID(prompt.ID)) ??
        engine.PromptModelsByPromptID.get(prompt.ID) ??
        [];
    const matchingBindings: ResolvedPromptModelBinding[] = [];

    const modelsByID = IndexByUUID(engine.Models);
    const vendorsByID = IndexByUUID(engine.Vendors);

    for (const pm of rawPromptModels) {
        if (pm.Status !== 'Active' || !pm.ConfigurationID || !UUIDsEqual(pm.ConfigurationID, config.ID)) {
            continue;
        }
        const model = modelsByID.Get(pm.ModelID);
        if (!model || !model.IsActive) {
            throw new Error(
                `AI Prompt Model '${pm.ID}' under configuration '${configurationName}' references missing or inactive AI Model '${pm.ModelID}'. Deprecated split-effort inactive models are forbidden (D57).`,
            );
        }
        const vendor = pm.VendorID ? vendorsByID.Get(pm.VendorID) : undefined;
        matchingBindings.push({
            PromptModelID: pm.ID,
            ModelID: model.ID,
            ModelName: model.Name,
            APIName: model.APIName ?? model.Name,
            VendorID: pm.VendorID ?? '',
            VendorName: vendor?.Name ?? pm.Vendor ?? 'Unknown',
            ConfigurationID: pm.ConfigurationID ?? null,
            Priority: pm.Priority ?? 0,
            EffortLevel: pm.EffortLevel ?? null,
            ModelIsActive: model.IsActive,
        });
    }

    matchingBindings.sort((a, b) => b.Priority - a.Priority);
    if (matchingBindings.length === 0) {
        throw new Error(
            `AI Prompt '${promptName}' has zero active AI Prompt Model bindings linked to AI Configuration '${configurationName}' (${config.ID}).`,
        );
    }

    return {
        ConfigurationID: config.ID,
        ConfigurationName: config.Name,
        PromptID: prompt.ID,
        PromptName: prompt.Name,
        PrimaryBinding: matchingBindings[0],
        AllBindings: matchingBindings,
    };
}
