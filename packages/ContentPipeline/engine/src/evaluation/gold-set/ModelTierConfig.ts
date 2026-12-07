/**
 * @fileoverview Metadata-driven AI Configuration, Prompt-Model Tier Resolution & Evaluation Targets
 * for Canon Extraction (D57 / D49 / D50 / D59).
 *
 * Resolves `STRONG` and `DRAFT` extraction tiers, the cross-vendor D49 `Canon Extraction Judge`
 * configuration, and D50/D59/D49 numeric evaluation targets strictly from MemberJunction metadata
 * (`MJ: AI Configurations`, `MJ: AI Prompts`, `MJ: AI Prompt Models`, and `MJ: Application Settings`)
 * via `AIEngine` and `ApplicationSettingEngine`. Contains zero hard-coded model names, vendor names,
 * API keys, or numeric effort levels so swapping a tier's model, effort, or target floor is purely
 * a metadata edit.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ApplicationSettingEngine } from '@memberjunction/core-entities';
import { IndexByUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { CANON_KNOWLEDGE_HUB_APP_NAME } from '../../graph/CanonEmbeddingConfig.js';
import { GOLD_SET_SCORER_VERSION, ScoreGoldSetExtraction } from './GoldSetScorer.js';
import type {
    CandidateDocumentExtraction,
    CandidateExtractionSet,
    GoldSetCorpus,
    GoldSetScoreReport,
    GoldSetScorerOptions,
    RawDocumentExtractionOutput,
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

/** Prefix of internal ephemeral concept IDs that must NEVER appear in converted evaluation outputs (Finding 129). */
export const EPHEMERAL_CONCEPT_ID_PREFIX = 'ephemeral-concept:';

/** Exact `MJ: Application Settings` keys governing D50/D59/D49 Canon evaluation target floors (Finding 128). */
export const CANON_EVAL_TARGET_SETTING_KEYS = {
    TargetConceptRecall: 'canon.eval.targetConceptRecall',
    TargetEdgeRecall: 'canon.eval.targetEdgeRecall',
    TargetJudgedPrecision: 'canon.eval.targetJudgedPrecision',
    DraftTargetConceptRecall: 'canon.eval.draftTargetConceptRecall',
    DraftTargetEdgeRecall: 'canon.eval.draftTargetEdgeRecall',
} as const;

/** Resolved D50/D59/D49 evaluation target floors read from `MJ: Application Settings`. */
export interface CanonEvalTargets {
    readonly TargetConceptRecall: number;
    readonly TargetEdgeRecall: number;
    readonly TargetJudgedPrecision: number;
    readonly DraftTargetConceptRecall: number;
    readonly DraftTargetEdgeRecall: number;
}

const DEFAULT_TARGET_CONCEPT_RECALL = 0.70; // D50/D59 strong-tier gold-set concept recall floor if setting not yet synced
const DEFAULT_TARGET_EDGE_RECALL = 0.50; // D50/D59 strong-tier gold-set semantic edge recall floor if setting not yet synced
const DEFAULT_TARGET_JUDGED_PRECISION = 0.80; // D49 cross-vendor judged precision floor if setting not yet synced
const DEFAULT_DRAFT_TARGET_CONCEPT_RECALL = 0.40; // D59 / 7 Dec ruling draft-tier gold-set concept recall floor if setting not yet synced
const DEFAULT_DRAFT_TARGET_EDGE_RECALL = 0.28; // D59 / 7 Dec ruling draft-tier gold-set semantic edge recall floor (< 0.2917 variance min) if setting not yet synced

/** Fallback D50/D59/D49 target floors used only when `MJ: Application Settings` has not been synced yet. */
export const DEFAULT_CANON_EVAL_TARGETS: CanonEvalTargets = {
    TargetConceptRecall: DEFAULT_TARGET_CONCEPT_RECALL,
    TargetEdgeRecall: DEFAULT_TARGET_EDGE_RECALL,
    TargetJudgedPrecision: DEFAULT_TARGET_JUDGED_PRECISION,
    DraftTargetConceptRecall: DEFAULT_DRAFT_TARGET_CONCEPT_RECALL,
    DraftTargetEdgeRecall: DEFAULT_DRAFT_TARGET_EDGE_RECALL,
};

/** Minimal structural subset of `ApplicationSettingEngine` for deterministic unit testing of target resolution. */
export interface CanonEvalSettingSource {
    Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void>;
    GetSetting(settingName: string, applicationId?: string): string | undefined;
}

/** Maps each extraction tier identifier to its canonical AI Configuration name. */
export const CANON_TIER_CONFIGURATION_NAMES: Readonly<Record<ExtractionModelTier, string>> = {
    STRONG: CANON_STRONG_AI_CONFIGURATION_NAME,
    DRAFT: CANON_DRAFT_AI_CONFIGURATION_NAME,
};

/** Error raised when any judge prompt binding shares a vendor family with any extraction vendor (D49). */
export class DistinctJudgeVendorError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'DistinctJudgeVendorError';
    }
}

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
    /** Cumulative USD spend across all extraction attempts including failed/retried attempts (Finding 221). */
    readonly TotalAttemptSpendUSD?: number;
    /** True when any failed/retried attempt had unknown cost (e.g., threw mid-call; Finding 221). */
    readonly AttemptCostUnknown?: boolean;
}

/** Optional attempt-level spend totals captured by the baseline runner across retries (Finding 221). */
export interface CorpusAttemptSpendSummary {
    readonly TotalAttemptSpendUSD: number;
    readonly AttemptCostUnknown: boolean;
}

/** Persisted model-path baseline snapshot (Wave 1b.2) holding converted predictions and separate raw model outputs. */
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
    /** Active DB `MJ: Template Contents` SHA-256 of the extraction prompt used for this run (Finding 218). */
    readonly PromptTemplateSha256?: string;
    /** Per-document cost cap (USD) passed to the evaluation rig for this run (Finding 218 / 7307204197). */
    readonly MaxCostPerDocUSD?: number;
    readonly SpendTelemetry: CorpusRunSpendTelemetry;
    readonly ScoreReport: GoldSetScoreReport;
    readonly PredictedDocuments: readonly CandidateDocumentExtraction[];
    /** Raw section-level model outputs preserved separately from converted `PredictedDocuments` (Finding 129). */
    readonly RawModelOutputs?: readonly RawDocumentExtractionOutput[];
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
    /** Full converted predictions for this DRAFT run for exact replayability (Finding 132). */
    readonly PredictedDocuments?: readonly CandidateDocumentExtraction[];
    /** Raw section-level model outputs for this DRAFT run stored separately from `PredictedDocuments`. */
    readonly RawModelOutputs?: readonly RawDocumentExtractionOutput[];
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
    /** Active DB `MJ: Template Contents` SHA-256 of the extraction prompt shared across all DRAFT runs (Finding 218). */
    readonly PromptTemplateSha256?: string;
    /** Per-document cost cap (USD) passed to the evaluation rig across all DRAFT runs (Finding 218 / 7307204197). */
    readonly MaxCostPerDocUSD?: number;
    readonly RunCount: number;
    readonly TotalSpendUSD: number;
    readonly AnyCostUnknown: boolean;
    readonly ConceptF1Stats: MetricDistributionStats;
    readonly ConceptPrecisionStats: MetricDistributionStats;
    readonly ConceptRecallStats: MetricDistributionStats;
    readonly EdgeF1Stats: MetricDistributionStats;
    readonly Runs: readonly DraftTierRunEntry[];
}

/** Schema version for D49 cross-vendor judged precision snapshots (`wave1b-judged-precision.json`; Finding 177). */
export const JUDGED_PRECISION_SCHEMA_VERSION = '2.0.0' as const;

/** How {@link JudgedItemVerdict.SourcePassage} was matched against the source document (Finding 173). */
export type SourcePassageMatchMethod = 'exact' | 'entity-name' | 'synonym' | 'extracted-section' | 'not-found';

/** Structured match provenance for one endpoint of an edge verdict (Finding 196). */
export interface SourcePassageEndpointMatch {
    readonly MatchMethod: Exclude<SourcePassageMatchMethod, 'not-found'>;
    readonly MatchedTerm: string;
}

/** Single item verdict emitted by the D49 cross-vendor judge. */
export interface JudgedItemVerdict {
    readonly DocumentID: string;
    readonly ItemKind: 'concept' | 'edge';
    readonly Label: string;
    /** Structured concept name for concept verdicts (Finding 169: avoids parsing `Label`). */
    readonly ConceptName?: string;
    /** Structured edge source name for edge verdicts (Finding 169: avoids parsing `Label`). */
    readonly EdgeSourceName?: string;
    /** Structured edge type name for edge verdicts (Finding 169: avoids parsing `Label`). */
    readonly EdgeTypeName?: string;
    /** Structured edge target name for edge verdicts (Finding 169: avoids parsing `Label`). */
    readonly EdgeTargetName?: string;
    /**
     * Bounded source passage extracted for D69 blind human spot-audit covering all required item parts
     * (`Name`/entity-name/synonyms/extracted-section for concepts; BOTH `EdgeSourceName` and
     * `EdgeTargetName` sections for edges). Empty string `''` strictly when `SourcePassageFound === false`.
     */
    readonly SourcePassage: string;
    /** True iff every required part of this item was located in the source document (Finding 177). */
    readonly SourcePassageFound: boolean;
    /** How `SourcePassage` was matched in the source document so human auditors see what matched (Finding 173). */
    readonly SourcePassageMatchMethod?: SourcePassageMatchMethod;
    /** Exact concept name, unprefixed/CamelCase entity token, synonym, or extracted heading/section ID that matched. */
    readonly SourcePassageMatchedTerm?: string;
    /** Structured match provenance for an edge's source endpoint (Finding 196; avoids string parsing `SourcePassageMatchedTerm`). */
    readonly SourceEndpointMatch?: SourcePassageEndpointMatch;
    /** Structured match provenance for an edge's target endpoint (Finding 196; avoids string parsing `SourcePassageMatchedTerm`). */
    readonly TargetEndpointMatch?: SourcePassageEndpointMatch;
    /** Required concept name or edge endpoint(s) missing from the source document when `SourcePassageFound === false`. */
    readonly SourcePassageMissingParts?: readonly string[];
    readonly DetailsSummary: string;
    readonly Supported: boolean;
    readonly Confidence: number;
    readonly Rationale: string;
    readonly EvidenceQuote: string | null;
    readonly PromptRunID: string | null;
    readonly CostUSD: number | null;
    /** Concrete judge model that produced this verdict (Finding 132). */
    readonly JudgeModelName: string;
    /** Concrete judge vendor that produced this verdict (Finding 132). */
    readonly JudgeVendorName: string;
}

/** Aggregated counts and precision metrics for a D49 cross-vendor judged precision run (Finding 177). */
export interface JudgedPrecisionSummary {
    readonly TotalEvaluatedCount: number;
    readonly SupportedCount: number;
    readonly UnsupportedCount: number;
    readonly JudgedPrecision: number;
    readonly ConceptEvaluatedCount: number;
    readonly ConceptJudgedCount?: number;
    readonly ConceptSupportedCount: number;
    readonly ConceptJudgedPrecision?: number | null;
    readonly EdgeEvaluatedCount: number;
    readonly EdgeJudgedCount?: number;
    readonly EdgeSupportedCount: number;
    readonly EdgeJudgedPrecision?: number | null;
    /** Number of verdicts where one or more required parts could not be located (`SourcePassageFound === false`). */
    readonly MissingPassageCount: number;
}

/** Persisted D49 cross-vendor judged precision artifact (`wave1b-judged-precision.json`). */
export interface JudgedPrecisionSnapshot extends JudgedPrecisionSummary {
    readonly SchemaVersion: typeof JUDGED_PRECISION_SCHEMA_VERSION;
    readonly EvaluatedAtIso: string;
    readonly JudgeConfigurationName: string;
    readonly JudgeConfigurationID: string;
    readonly JudgePromptName: string;
    readonly JudgeModelName: string;
    readonly JudgeVendorName: string;
    readonly ExtractorTier: ExtractionModelTier;
    readonly ExtractorModelName: string;
    readonly ExtractorVendorName: string;
    /** Active DB `MJ: Template Contents` SHA-256 of the D49 judge prompt used for this run (Finding 218). */
    readonly JudgePromptTemplateSha256?: string;
    /** Active DB `MJ: Template Contents` SHA-256 of the extraction prompt that produced the judged predictions (Finding 218). */
    readonly ExtractionPromptTemplateSha256?: string;
    /** Deterministic PRNG seed used to select the judged sample without positional bias (Finding 132). */
    readonly SampleSeed: string;
    /** D49 human spot-audit status (`'pending'` until human audit verdicts are recorded; Finding 145). */
    readonly HumanAuditStatus?: 'pending' | 'completed';
    /** Required share of judge verdicts slated for D49 human spot-audit (e.g. 0.2 = 20%). */
    readonly HumanAuditRequiredShare: number;
    /** Deterministic 0-based indices into `Verdicts` selected for D49 human audit. */
    readonly HumanAuditSampleIndices: readonly number[];
    /** Human-readable D49 audit guidance recorded alongside the indices. */
    readonly HumanAuditNote: string;
    readonly TotalJudgeCostUSD: number;
    readonly JudgeCostUnknown: boolean;
    readonly PromptRunIDs: readonly string[];
    readonly Verdicts: readonly JudgedItemVerdict[];
}

const METRIC_ROUNDING_SCALE = 10_000; // 4 decimal places for reproducible JSON precision comparisons
const COST_ROUNDING_SCALE = 1_000_000; // 6 decimal places for sub-cent LLM spend accounting
const MIN_DRAFT_VARIANCE_RUNS = 5; // D59 mandates at least five draft-tier runs to measure variance and spread
const SPEND_DRIFT_TOLERANCE_USD = 1e-5; // Sub-hundredth-cent float tolerance when summing per-doc USD costs
const GOOGLE_VENDOR_ALIASES = new Set(['google', 'vertex ai', 'vertexai', 'gemini']);

/** Canonicalizes vendor aliases into a single vendor family identifier for D49 cross-vendor checks. */
export function CanonicalizeExtractionVendorFamily(vendorName: string): string {
    const normalized = vendorName.trim().toLowerCase();
    if (GOOGLE_VENDOR_ALIASES.has(normalized)) {
        return 'google-gemini';
    }
    return normalized;
}

/**
 * Enforces D49 cross-vendor judging: every declared extractor vendor family must differ strictly from
 * the judge vendor family (so e.g. Vertex AI / Google Gemini models cannot judge Gemini extraction).
 */
export function AssertDistinctExtractionJudgeVendor(
    extractorVendorNames: readonly string[],
    judgeVendorName: string,
): void {
    const trimmedJudge = judgeVendorName.trim();
    if (!trimmedJudge) {
        throw new DistinctJudgeVendorError('Judge vendor name must be non-empty for D49 evaluation.');
    }
    if (extractorVendorNames.length === 0) {
        throw new DistinctJudgeVendorError(
            'At least one extractor vendor name is required for D49 vendor separation verification.',
        );
    }
    const judgeFamily = CanonicalizeExtractionVendorFamily(trimmedJudge);
    for (const vendor of extractorVendorNames) {
        const trimmedExtractor = vendor.trim();
        if (!trimmedExtractor) {
            throw new DistinctJudgeVendorError('Extractor vendor names must be non-empty for D49 evaluation.');
        }
        if (CanonicalizeExtractionVendorFamily(trimmedExtractor) === judgeFamily) {
            throw new DistinctJudgeVendorError(
                `D49 violation: judge vendor '${trimmedJudge}' shares vendor family '${judgeFamily}' with extractor vendor '${trimmedExtractor}'.`,
            );
        }
    }
}

/**
 * Verifies EVERY judge prompt-model binding (primary and all fallback bindings) against every
 * extractor vendor family so no fallback judge binding can silently fall back onto the extractor's
 * own vendor family (Finding 132).
 */
export function AssertAllJudgeBindingsDistinctFromExtractor(
    extractorVendorNames: readonly string[],
    judgeBindings: readonly Pick<ResolvedPromptModelBinding, 'ModelName' | 'VendorName'>[],
): void {
    if (judgeBindings.length === 0) {
        throw new DistinctJudgeVendorError('At least one judge prompt-model binding is required for D49 evaluation.');
    }
    for (const binding of judgeBindings) {
        try {
            AssertDistinctExtractionJudgeVendor(extractorVendorNames, binding.VendorName);
        } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            throw new DistinctJudgeVendorError(
                `Judge binding '${binding.ModelName}' (${binding.VendorName}) failed D49 check: ${detail}`,
            );
        }
    }
}

/**
 * Guards against internal `ephemeral-concept:` IDs leaking into converted extraction concepts or edges
 * (Finding 129). Throws with the exact offending DocumentID and value.
 */
export function AssertNoEphemeralConceptIDsInDocuments(
    documents: readonly CandidateDocumentExtraction[],
    contextLabel: string,
): void {
    for (const doc of documents) {
        for (const concept of doc.Concepts) {
            if (concept.Name.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
                throw new Error(
                    `${contextLabel}: unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' concept Name '${concept.Name}' in document '${doc.DocumentID}'.`,
                );
            }
        }
        for (const edge of doc.Edges) {
            if (edge.SourceName.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
                throw new Error(
                    `${contextLabel}: unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' edge SourceName '${edge.SourceName}' on '${edge.EdgeTypeName}' in document '${doc.DocumentID}'.`,
                );
            }
            if (edge.TargetName.startsWith(EPHEMERAL_CONCEPT_ID_PREFIX)) {
                throw new Error(
                    `${contextLabel}: unresolved '${EPHEMERAL_CONCEPT_ID_PREFIX}' edge TargetName '${edge.TargetName}' on '${edge.EdgeTypeName}' in document '${doc.DocumentID}'.`,
                );
            }
        }
    }
}

/**
 * Resolves D50/D59/D49 Canon evaluation target floors from `MJ: Application Settings` (`Knowledge Hub`),
 * overlaying any explicit `configOverrides` and falling back to documented defaults ONLY when a setting
 * row genuinely does not exist. Provider / database errors from `settingSource.Config(...)` or
 * `GetSetting(...)` always propagate and are never swallowed (Finding 128).
 */
export async function ResolveCanonEvalTargets(
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    configOverrides?: Readonly<Record<string, string | number | undefined>>,
    settingSource: CanonEvalSettingSource = ApplicationSettingEngine.Instance,
): Promise<CanonEvalTargets> {
    const khAppID = resolveKnowledgeHubApplicationID(provider);
    await settingSource.Config(false, contextUser, provider);

    const readRateTarget = (key: string, fallback: number): number => {
        const overrideVal = parseUnitIntervalNumber(configOverrides?.[key]);
        if (overrideVal !== null) {
            return overrideVal;
        }
        const stored = settingSource.GetSetting(key, khAppID) ?? settingSource.GetSetting(key);
        const storedVal = parseUnitIntervalNumber(stored);
        if (storedVal !== null) {
            return storedVal;
        }
        return fallback;
    };

    return {
        TargetConceptRecall: readRateTarget(
            CANON_EVAL_TARGET_SETTING_KEYS.TargetConceptRecall,
            DEFAULT_CANON_EVAL_TARGETS.TargetConceptRecall,
        ),
        TargetEdgeRecall: readRateTarget(
            CANON_EVAL_TARGET_SETTING_KEYS.TargetEdgeRecall,
            DEFAULT_CANON_EVAL_TARGETS.TargetEdgeRecall,
        ),
        TargetJudgedPrecision: readRateTarget(
            CANON_EVAL_TARGET_SETTING_KEYS.TargetJudgedPrecision,
            DEFAULT_CANON_EVAL_TARGETS.TargetJudgedPrecision,
        ),
        DraftTargetConceptRecall: readRateTarget(
            CANON_EVAL_TARGET_SETTING_KEYS.DraftTargetConceptRecall,
            DEFAULT_CANON_EVAL_TARGETS.DraftTargetConceptRecall,
        ),
        DraftTargetEdgeRecall: readRateTarget(
            CANON_EVAL_TARGET_SETTING_KEYS.DraftTargetEdgeRecall,
            DEFAULT_CANON_EVAL_TARGETS.DraftTargetEdgeRecall,
        ),
    };
}

function resolveKnowledgeHubApplicationID(provider: IMetadataProvider | undefined): string | undefined {
    const apps = provider?.Applications ?? [];
    const target = CANON_KNOWLEDGE_HUB_APP_NAME.toLowerCase();
    return apps.find((a) => a.Name?.trim().toLowerCase() === target)?.ID;
}

function parseUnitIntervalNumber(value: string | number | undefined): number | null {
    let parsed: number;
    if (typeof value === 'number') {
        parsed = value;
    } else if (typeof value === 'string' && value.trim().length > 0) {
        parsed = Number(value.trim());
    } else {
        return null;
    }
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        return null;
    }
    return parsed;
}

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
    promptTemplateSha256?: string,
    maxCostPerDocUSD?: number,
    attemptSpend?: CorpusAttemptSpendSummary,
): ModelTierBaselineSnapshot {
    AssertNoEphemeralConceptIDsInDocuments(candidate.Documents, `BuildModelTierBaselineSnapshot(${tierConfig.Tier})`);
    const scoreReport = ScoreGoldSetExtraction(corpus, candidate, scorerOptions);
    const baseSpend = AggregateCorpusSpendTelemetry(candidate.Documents);
    const spendTelemetry: CorpusRunSpendTelemetry = attemptSpend
        ? {
              ...baseSpend,
              TotalAttemptSpendUSD: Math.round(attemptSpend.TotalAttemptSpendUSD * COST_ROUNDING_SCALE) / COST_ROUNDING_SCALE,
              AttemptCostUnknown: attemptSpend.AttemptCostUnknown,
          }
        : baseSpend;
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
        ...(promptTemplateSha256 ? { PromptTemplateSha256: promptTemplateSha256 } : {}),
        ...(typeof maxCostPerDocUSD === 'number' ? { MaxCostPerDocUSD: maxCostPerDocUSD } : {}),
        SpendTelemetry: spendTelemetry,
        ScoreReport: scoreReport,
        PredictedDocuments: candidate.Documents,
        ...(candidate.RawModelOutputs ? { RawModelOutputs: candidate.RawModelOutputs } : {}),
    };
}

/**
 * Deterministic replay verifier (Reviewer Finding 20 carry-over & Finding 129 guard): re-scores the
 * persisted converted predictions in a {@link ModelTierBaselineSnapshot} against `corpus` with
 * `ScoreGoldSetExtraction` and throws if any recorded metric, spend call count, or concept ID
 * conversion drifts. Requires no model call.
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
    AssertNoEphemeralConceptIDsInDocuments(baseline.PredictedDocuments, `VerifyModelTierBaselineSnapshot(${baseline.Tier})`);

    const candidate: CandidateExtractionSet = {
        ExtractorName: baseline.ExtractorName,
        Documents: baseline.PredictedDocuments,
    };
    const replayOptions: GoldSetScorerOptions =
        baseline.ScorerVersion === '1.3.0' || baseline.ScorerVersion === '1.4.0' || baseline.ScorerVersion === '1.4.1'
            ? { ...baseline.ScorerOptions, PinnedScorerVersion: baseline.ScorerVersion }
            : baseline.ScorerOptions;
    const rescored = ScoreGoldSetExtraction(corpus, candidate, replayOptions);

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
    if (Math.abs(recomputedSpend.TotalCostUSD - baseline.SpendTelemetry.TotalCostUSD) > SPEND_DRIFT_TOLERANCE_USD) {
        throw new Error(
            `${baseline.Tier} baseline TotalCostUSD drifted: recorded ${baseline.SpendTelemetry.TotalCostUSD}, recomputed ${recomputedSpend.TotalCostUSD}`,
        );
    }
    if (baseline.SpendTelemetry.TotalAttemptSpendUSD !== undefined) {
        if (
            !Number.isFinite(baseline.SpendTelemetry.TotalAttemptSpendUSD) ||
            baseline.SpendTelemetry.TotalAttemptSpendUSD + SPEND_DRIFT_TOLERANCE_USD < baseline.SpendTelemetry.TotalCostUSD
        ) {
            throw new Error(
                `${baseline.Tier} baseline TotalAttemptSpendUSD (${baseline.SpendTelemetry.TotalAttemptSpendUSD}) must be finite and >= TotalCostUSD (${baseline.SpendTelemetry.TotalCostUSD})`,
            );
        }
    }

    return rescored;
}

/** Builds a persisted {@link DraftTierVarianceReport} from `>= 5` DRAFT-tier baseline snapshots (storing all runs' predictions). */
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
    const runs: DraftTierRunEntry[] = draftSnapshots.map((snap, index) => {
        AssertNoEphemeralConceptIDsInDocuments(snap.PredictedDocuments, `BuildDraftTierVarianceReport(run #${index + 1})`);
        return {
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
            PredictedDocuments: snap.PredictedDocuments,
            ...(snap.RawModelOutputs ? { RawModelOutputs: snap.RawModelOutputs } : {}),
        };
    });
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
        ...(first.PromptTemplateSha256 ? { PromptTemplateSha256: first.PromptTemplateSha256 } : {}),
        ...(typeof first.MaxCostPerDocUSD === 'number' ? { MaxCostPerDocUSD: first.MaxCostPerDocUSD } : {}),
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
    for (const run of variance.Runs) {
        if (run.PredictedDocuments) {
            AssertNoEphemeralConceptIDsInDocuments(run.PredictedDocuments, `VerifyDraftTierVarianceReport(run #${run.RunIndex})`);
        }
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
    if (Math.abs(variance.TotalSpendUSD - sumSpend) > SPEND_DRIFT_TOLERANCE_USD) {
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
 * Resolves the D49 cross-vendor judge AI Configuration and ALL managed prompt bindings from `AIEngine.Instance`.
 * When `extractorVendorNames` is supplied, verifies EVERY binding in `AllBindings` (primary and fallbacks)
 * against `extractorVendorNames` via {@link AssertAllJudgeBindingsDistinctFromExtractor} (Finding 132).
 */
export async function ResolveExtractionJudgeConfig(
    configurationName: string = CANON_JUDGE_AI_CONFIGURATION_NAME,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
    metadataSource: ExtractionMetadataSource = AIEngine.Instance,
    extractorVendorNames?: readonly string[],
): Promise<ResolvedExtractionJudgeConfig> {
    const resolved = await resolveConfigAndPromptBindings(
        configurationName,
        GRAPH_EXTRACTION_JUDGE_PROMPT_NAME,
        contextUser,
        provider,
        metadataSource,
    );
    if (extractorVendorNames && extractorVendorNames.length > 0) {
        AssertAllJudgeBindingsDistinctFromExtractor(extractorVendorNames, resolved.AllBindings);
    }
    return resolved;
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
