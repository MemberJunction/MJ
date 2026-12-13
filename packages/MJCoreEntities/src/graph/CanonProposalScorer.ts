/**
 * @fileoverview Deterministic Impact & Confidence Scorer for `MJ: AI Agent Learning Cycle Proposals`
 * (Slice 5.1 / D29).
 *
 * Computes:
 * - `ImpactLevel` (`'Low' | 'Medium' | 'High' | 'Critical'`) + canonical `ImpactInputs` JSON
 * - `ConfidenceScore` (clamped `[0, 1]`, 4-decimal precision) + canonical `ConfidenceInputs` JSON
 *
 * Strictly pure and deterministic: calling {@link ComputeProposalImpactAndConfidence} or
 * {@link StampProposalImpactAndConfidence} twice with equivalent inputs produces byte-identical
 * JSON strings and scores.
 *
 * @module @memberjunction/core-entities
 */

import { LogError } from '@memberjunction/core';
import type { MJAIAgentLearningCycleProposalEntity } from '../generated/entity_subclasses';

/**
 * Server-only operation key authorizing writing D29 scoring columns (`ImpactLevel`, `ImpactInputs`,
 * `ConfidenceScore`, `ConfidenceInputs`) and initial ledger metadata (`ProposingModelID`,
 * `SourceTrustCeiling`, `DistinctUserCount`, `PromotionRoute`) on `MJ: AI Agent Learning Cycle Proposals`
 * (Slice 5.1 / Finding 589).
 */
export const GRAPH_PROPOSAL_SCORE_STAMP_OPERATION = 'Canon.LearningCycleProposal.StampScore';

/**
 * Server-only operation key authorizing writing AI Reviewer columns (`AIReviewerDecision`,
 * `AIReviewerModelID`, `AIReviewerRationale`, `AIReviewerConfidence`, `AIReviewedAt`, `ReviewBrief`)
 * on `MJ: AI Agent Learning Cycle Proposals` (Slice 5.2 / Finding 589).
 */
export const GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION = 'Canon.LearningCycleProposal.StampAIReview';

/**
 * Server-only operation key authorizing stamping `HumanOverruleReason` on
 * `MJ: AI Agent Learning Cycle Proposals` during human settlement / overrule capture (Finding 589).
 */
export const GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION = 'Canon.LearningCycleProposal.StampOverrule';

/**
 * Server-only operation key authorizing writing verification & counterfactual replay columns
 * (`VerificationMethod`, `ReplayTrialsCount`, `ReplayWinsCount`, `ReplayLossesCount`, `ReplayWinDelta`,
 * `QueryCheckPassed`, `VerificationEvidence`, `CrossModelAgreementCount`, `IsSingleModelOutlier`,
 * `GateProbability`, `FalsifierVerdict`, `FalsifierCritique`) on `MJ: AI Agent Learning Cycle Proposals`
 * (Slice 5.5 / Finding 638).
 */
export const GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION = 'Canon.LearningCycleProposal.StampVerification';

/** Entity-derived proposal impact level union (`'Low' | 'Medium' | 'High' | 'Critical'`). */
export type CanonProposalImpactLevel = NonNullable<MJAIAgentLearningCycleProposalEntity['ImpactLevel']>;

/** Entity-derived proposal type union. */
export type CanonScorerProposalType = MJAIAgentLearningCycleProposalEntity['ProposalType'];

/** Entity-derived source trust ceiling union. */
export type CanonScorerSourceTrustCeiling = MJAIAgentLearningCycleProposalEntity['SourceTrustCeiling'];

/** Minimal writable projection accepted by {@link StampProposalImpactAndConfidence}. */
export type ProposalScoringTarget = Pick<
    MJAIAgentLearningCycleProposalEntity,
    'ImpactLevel' | 'ImpactInputs' | 'ConfidenceScore' | 'ConfidenceInputs'
>;

/** Pure inputs to {@link ComputeProposalImpactAndConfidence}. */
export interface ProposalScoringInput {
    readonly ProposalType: CanonScorerProposalType;
    /** Concept type name (e.g., `'Policy'`, `'Process'`, `'Entity'`); `'Policy'`/`'Process'` are weighted high. */
    readonly ConceptTypeName?: string | null;
    /** Number of downstream dependent concepts, edges, rules, or skills affected by this proposal. */
    readonly DependentCount?: number | null;
    /** True when this proposal contradicts an already-`Approved` concept or edge. */
    readonly ContradictsApproved?: boolean | null;
    /** True when this proposal supersedes an already-`Approved` concept or note. */
    readonly SupersedesApproved?: boolean | null;
    /** True when the target graph serves an external audience. */
    readonly ExternalAudienceGraph?: boolean | null;
    /** Monotonic minimum trust ceiling across attached sources. */
    readonly SourceTrustCeiling?: CanonScorerSourceTrustCeiling | null;
    /** Highest resolved `MJ: Graph Authority Tiers.Rank` (`0` = unranked, higher = stronger authority). */
    readonly SourceAuthorityTierRank?: number | null;
    /** Number of distinct users represented in the supporting evidence. */
    readonly DistinctUserCount?: number | null;
    /** Number of independent proposer models agreeing on this claim. */
    readonly CrossModelAgreementCount?: number | null;
    /** True when surfaced by a single high-temperature outlier generator rather than consensus. */
    readonly IsSingleModelOutlier?: boolean | null;
    /** Model/pipeline extraction confidence in `[0, 1]`. */
    readonly ExtractionConfidence?: number | null;
    /** Count of supporting evidence sources attached to the proposal. */
    readonly EvidenceSourceCount?: number | null;
    /** Net paired counterfactual replay win-rate delta in `[-1, 1]`. */
    readonly ReplayWinDelta?: number | null;
    /** Optional historical human-AI agreement rate in `[0, 1]` for this decision class. */
    readonly ClassHistoricalAgreementRate?: number | null;
    /**
     * Explicit per-field origin overrides provided by the server resolver (Finding 638).
     * Any omitted field defaults to `'Asserted'` so caller-supplied hints are never mislabelled as `'Read'`.
     */
    readonly SignalProvenance?: Partial<ProposalConfidenceSignalProvenanceMap> | null;
}

/** Normalized impact inputs captured into `ImpactInputs` JSON. */
export interface NormalizedProposalImpactInputs {
    readonly ConceptTypeName: string | null;
    readonly ContradictsApproved: boolean;
    readonly DependentCount: number;
    readonly ExternalAudienceGraph: boolean;
    readonly ImpactScore: number;
    readonly ProposalType: CanonScorerProposalType;
    readonly SourceTrustCeiling: CanonScorerSourceTrustCeiling;
    readonly SupersedesApproved: boolean;
}

/**
 * Provenance classification for each confidence signal persisted in `ConfidenceInputs` (Findings 625, 638 & 671):
 * - `'Read'`: authoritatively read from stored database rows / locked server columns.
 * - `'Asserted'`: caller/model-supplied hint or default persisted for transparency (never trusted for D32/D61).
 * - `'Absent'`: optional read-only signal had no persisted value (`null`) at scoring time.
 */
export type ProposalConfidenceSignalOrigin = 'Read' | 'Asserted' | 'Absent';

/** Per-field provenance map persisted inside `ConfidenceInputs.SignalProvenance` (Finding 638). */
export interface ProposalConfidenceSignalProvenanceMap {
    readonly ClassHistoricalAgreementRate: ProposalConfidenceSignalOrigin;
    readonly CrossModelAgreementCount: ProposalConfidenceSignalOrigin;
    readonly DistinctUserCount: ProposalConfidenceSignalOrigin;
    readonly EvidenceSourceCount: ProposalConfidenceSignalOrigin;
    readonly ExtractionConfidence: ProposalConfidenceSignalOrigin;
    readonly IsSingleModelOutlier: ProposalConfidenceSignalOrigin;
    readonly ReplayWinDelta: ProposalConfidenceSignalOrigin;
    readonly SourceAuthorityTierRank: ProposalConfidenceSignalOrigin;
    readonly SourceTrustCeiling: ProposalConfidenceSignalOrigin;
}

/** Preserved asserted confidence signals extracted from stored `ConfidenceInputs` JSON (Finding 639). */
export interface PreservedAssertedScoringSignals {
    readonly ExtractionConfidence?: number | null;
    readonly CrossModelAgreementCount?: number | null;
    readonly IsSingleModelOutlier?: boolean | null;
    readonly ClassHistoricalAgreementRate?: number | null;
}

/** Normalized confidence inputs captured into `ConfidenceInputs` JSON. */
export interface NormalizedProposalConfidenceInputs {
    readonly ClassHistoricalAgreementRate: number | null;
    readonly CrossModelAgreementCount: number;
    readonly DistinctUserCount: number;
    readonly EvidenceSourceCount: number;
    readonly ExtractionConfidence: number;
    readonly IsSingleModelOutlier: boolean;
    readonly ReplayWinDelta: number | null;
    readonly SignalProvenance: ProposalConfidenceSignalProvenanceMap;
    readonly SourceAuthorityTierRank: number | null;
    readonly SourceTrustCeiling: CanonScorerSourceTrustCeiling;
}

/** Deterministic output of {@link ComputeProposalImpactAndConfidence}. */
export interface ProposalImpactAndConfidenceResult {
    readonly ImpactLevel: CanonProposalImpactLevel;
    readonly ImpactScore: number;
    readonly ImpactInputs: NormalizedProposalImpactInputs;
    readonly ConfidenceScore: number;
    readonly ConfidenceInputs: NormalizedProposalConfidenceInputs;
}

/** Minimum confidence score clamp (0.0000). */
const MIN_CONFIDENCE_SCORE = 0; // Matches decimal(5,4) lower bound on AIAgentLearningCycleProposal.ConfidenceScore
/** Maximum confidence score clamp (1.0000). */
const MAX_CONFIDENCE_SCORE = 1; // Matches decimal(5,4) upper bound on AIAgentLearningCycleProposal.ConfidenceScore
/** Default neutral extraction confidence when no extractor score was supplied. */
const DEFAULT_EXTRACTION_CONFIDENCE = 0.5; // Neutral midpoint when extractor omits explicit confidence
/** Default neutral authority tier signal when source authority rank is absent or unranked (0). */
const DEFAULT_UNRANKED_AUTHORITY_SIGNAL = 0.5; // Neutral midpoint so unranked sources are neither rewarded nor penalized
/** Reference authority tier rank that saturates the authority signal to 1.0 (matches 0..100 tier rank scale). */
const MAX_AUTHORITY_TIER_RANK_REFERENCE = 100; // Matches standard 1..100 GraphAuthorityTier.Rank scale
/** Distinct user count that saturates the cross-user corroboration signal to 1.0. */
const MAX_DISTINCT_USER_CORROBORATION_COUNT = 3; // 3+ distinct corroborating users achieves full cross-user signal
/** Cross-model agreement count that saturates model consensus to 1.0. */
const MAX_CROSS_MODEL_AGREEMENT_COUNT = 3; // 3+ agreeing independent proposer models achieves full consensus signal
/** Evidence source count that saturates multi-source corroboration to 1.0. */
const MAX_EVIDENCE_SOURCE_COUNT = 4; // 4+ distinct supporting sources achieves full evidence-volume signal
/** Maximum absolute confidence adjustment contributed by counterfactual replay win delta. */
const MAX_REPLAY_WIN_DELTA_ADJUSTMENT = 0.15; // Bounds replay delta boost/penalty to +/-0.15 before [0,1] clamp
/** Confidence penalty subtracted when proposal comes from a single high-temperature outlier model. */
const SINGLE_MODEL_OUTLIER_PENALTY = 0.2; // Penalizes non-consensus outlier proposals in D29 confidence scoring
/** Blend weight assigned to optional class historical human-AI agreement rate when present. */
const CLASS_HISTORICAL_AGREEMENT_WEIGHT = 0.15; // Modulates base evidence confidence by 15% when class history exists
/** Decimal precision multiplier matching SQL `DECIMAL(5,4)` (4 fractional digits). */
const SCORE_PRECISION_FACTOR = 10000; // Ensures exact 4-decimal determinism across JS runtimes and SQL DECIMAL(5,4)
/** Impact score threshold for Critical classification. */
const MIN_CRITICAL_IMPACT_SCORE = 75; // Combined high-severity factors (>=75/100) classify as Critical
/** Impact score threshold for High classification. */
const MIN_HIGH_IMPACT_SCORE = 50; // Policy/Process or major contradiction/external risk (>=50/100) classifies as High
/** Impact score threshold for Medium classification. */
const MIN_MEDIUM_IMPACT_SCORE = 25; // Moderate blast radius or revision (>=25/100) classifies as Medium
/** High-risk dependent count tier threshold. */
const HIGH_DEPENDENT_COUNT_THRESHOLD = 10; // >=10 downstream dependents adds full blast-radius weight
/** Medium-risk dependent count tier threshold. */
const MEDIUM_DEPENDENT_COUNT_THRESHOLD = 3; // >=3 downstream dependents adds medium blast-radius weight
/** Low-risk dependent count tier threshold. */
const LOW_DEPENDENT_COUNT_THRESHOLD = 1; // >=1 downstream dependent adds baseline blast-radius weight

const HIGH_IMPACT_CONCEPT_TYPES_LOWER: ReadonlySet<string> = new Set(['policy', 'process']);
const ELEVATED_IMPACT_CONCEPT_TYPES_LOWER: ReadonlySet<string> = new Set([
    'constraint',
    'governance',
    'rule',
    'standard',
]);

function roundToFourDecimals(value: number): number {
    return Math.round(value * SCORE_PRECISION_FACTOR) / SCORE_PRECISION_FACTOR;
}

function clampUnit(value: number): number {
    if (!Number.isFinite(value)) {
        return MIN_CONFIDENCE_SCORE;
    }
    if (value < MIN_CONFIDENCE_SCORE) {
        return MIN_CONFIDENCE_SCORE;
    }
    if (value > MAX_CONFIDENCE_SCORE) {
        return MAX_CONFIDENCE_SCORE;
    }
    return value;
}

function normalizeNonNegativeInt(value: number | null | undefined, fallback: number): number {
    if (value == null || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.max(0, Math.floor(value));
}

function normalizeOptionalUnit(value: number | null | undefined): number | null {
    if (value == null || !Number.isFinite(value)) {
        return null;
    }
    return roundToFourDecimals(clampUnit(value));
}

function normalizeOptionalSignedUnit(value: number | null | undefined): number | null {
    if (value == null || !Number.isFinite(value)) {
        return null;
    }
    const clamped = Math.max(-1, Math.min(1, value));
    return roundToFourDecimals(clamped);
}

function normalizeConceptTypeName(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function baseImpactWeightForProposalType(proposalType: CanonScorerProposalType): number {
    switch (proposalType) {
        case 'Resolve Graph Contradiction':
            return 35;
        case 'Deprecate Concept':
        case 'Prompt Revision':
        case 'Promote Workflow':
        case 'Evolve Workflow':
            return 30;
        case 'Promote To Canon':
        case 'Supersede Notes':
        case 'Revise Concept':
        case 'Update Concept Profile':
        case 'Ratify Provisional Item':
            return 22;
        case 'Create Canon Concept':
        case 'Draft Skill':
            return 18;
        case 'Create Graph Edge':
        case 'Create Note':
            return 12;
        case 'Add Synonym':
            return 8;
        default:
            return 18;
    }
}

function trustCeilingConfidenceBase(ceiling: CanonScorerSourceTrustCeiling): number {
    switch (ceiling) {
        case 'Approved Canon':
            return 0.95;
        case 'Verified Active':
            return 0.78;
        case 'Provisional User':
            return 0.55;
        case 'Untrusted External':
            return 0.25;
        default:
            return 0.25;
    }
}

function classifyImpactScore(score: number): CanonProposalImpactLevel {
    if (score >= MIN_CRITICAL_IMPACT_SCORE) {
        return 'Critical';
    }
    if (score >= MIN_HIGH_IMPACT_SCORE) {
        return 'High';
    }
    if (score >= MIN_MEDIUM_IMPACT_SCORE) {
        return 'Medium';
    }
    return 'Low';
}

/**
 * Deterministically serializes an object with lexicographically sorted keys at every nesting level
 * so identical inputs always yield byte-identical JSON strings.
 */
export function SerializeDeterministicProposalJson(value: unknown): string {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => SerializeDeterministicProposalJson(item)).join(',')}]`;
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (const key of keys) {
        const entryValue = record[key];
        if (entryValue !== undefined) {
            entries.push(`${JSON.stringify(key)}:${SerializeDeterministicProposalJson(entryValue)}`);
        }
    }
    return `{${entries.join(',')}}`;
}

/**
 * Pure deterministic D29 Impact & Confidence scorer for `MJ: AI Agent Learning Cycle Proposals`.
 *
 * Computes:
 * - `ImpactLevel`: `'Low' | 'Medium' | 'High' | 'Critical'` weighted by `ProposalType`,
 *   `ConceptTypeName` (`Policy`/`Process` weighted high), `DependentCount`,
 *   `ContradictsApproved`, `SupersedesApproved`, `ExternalAudienceGraph`, and `SourceTrustCeiling`.
 * - `ConfidenceScore`: clamped `[0, 1]` weighted by `SourceTrustCeiling`,
 *   `SourceAuthorityTierRank`, `DistinctUserCount`, `CrossModelAgreementCount`,
 *   `IsSingleModelOutlier`, `ExtractionConfidence`, `EvidenceSourceCount`, `ReplayWinDelta`,
 *   and optional `ClassHistoricalAgreementRate`.
 */
export function ComputeProposalImpactAndConfidence(
    input: ProposalScoringInput,
): ProposalImpactAndConfidenceResult {
    const conceptTypeName = normalizeConceptTypeName(input.ConceptTypeName);
    const conceptTypeLower = conceptTypeName?.toLowerCase() ?? '';
    const dependentCount = normalizeNonNegativeInt(input.DependentCount, 0);
    const contradictsApproved = input.ContradictsApproved === true;
    const supersedesApproved = input.SupersedesApproved === true;
    const externalAudienceGraph = input.ExternalAudienceGraph === true;
    const trustCeiling: CanonScorerSourceTrustCeiling = input.SourceTrustCeiling ?? 'Untrusted External';

    let impactScore = baseImpactWeightForProposalType(input.ProposalType);
    if (HIGH_IMPACT_CONCEPT_TYPES_LOWER.has(conceptTypeLower)) {
        impactScore += 35;
    } else if (ELEVATED_IMPACT_CONCEPT_TYPES_LOWER.has(conceptTypeLower)) {
        impactScore += 20;
    }
    if (dependentCount >= HIGH_DEPENDENT_COUNT_THRESHOLD) {
        impactScore += 25;
    } else if (dependentCount >= MEDIUM_DEPENDENT_COUNT_THRESHOLD) {
        impactScore += 15;
    } else if (dependentCount >= LOW_DEPENDENT_COUNT_THRESHOLD) {
        impactScore += 8;
    }
    if (contradictsApproved) {
        impactScore += 30;
    }
    if (supersedesApproved) {
        impactScore += 25;
    }
    if (externalAudienceGraph) {
        impactScore += 20;
    }
    if (trustCeiling === 'Untrusted External') {
        impactScore += 15;
    }
    impactScore = Math.min(100, Math.max(0, impactScore));
    const impactLevel = classifyImpactScore(impactScore);

    const normalizedAuthorityRank =
        input.SourceAuthorityTierRank != null && Number.isFinite(input.SourceAuthorityTierRank)
            ? Math.max(0, roundToFourDecimals(input.SourceAuthorityTierRank))
            : null;
    const authoritySignal =
        normalizedAuthorityRank != null && normalizedAuthorityRank > 0
            ? clampUnit(normalizedAuthorityRank / MAX_AUTHORITY_TIER_RANK_REFERENCE)
            : DEFAULT_UNRANKED_AUTHORITY_SIGNAL;
    const distinctUserCount = normalizeNonNegativeInt(input.DistinctUserCount, 0);
    const distinctUserSignal = clampUnit(distinctUserCount / MAX_DISTINCT_USER_CORROBORATION_COUNT);
    const crossModelAgreementCount = normalizeNonNegativeInt(input.CrossModelAgreementCount, 1);
    const crossModelSignal = clampUnit(crossModelAgreementCount / MAX_CROSS_MODEL_AGREEMENT_COUNT);
    const isSingleModelOutlier = input.IsSingleModelOutlier === true;
    const extractionConfidence =
        normalizeOptionalUnit(input.ExtractionConfidence) ?? DEFAULT_EXTRACTION_CONFIDENCE;
    const evidenceSourceCount = normalizeNonNegativeInt(input.EvidenceSourceCount, 0);
    const evidenceSourceSignal = clampUnit(evidenceSourceCount / MAX_EVIDENCE_SOURCE_COUNT);
    const replayWinDelta = normalizeOptionalSignedUnit(input.ReplayWinDelta);
    const classHistoricalAgreementRate = normalizeOptionalUnit(input.ClassHistoricalAgreementRate);

    const trustSignal = trustCeilingConfidenceBase(trustCeiling);
    let rawConfidence =
        trustSignal * 0.28 +
        authoritySignal * 0.14 +
        extractionConfidence * 0.2 +
        crossModelSignal * 0.14 +
        distinctUserSignal * 0.12 +
        evidenceSourceSignal * 0.12;

    if (replayWinDelta !== null) {
        rawConfidence += replayWinDelta * MAX_REPLAY_WIN_DELTA_ADJUSTMENT;
    }
    if (isSingleModelOutlier) {
        rawConfidence -= SINGLE_MODEL_OUTLIER_PENALTY;
    }
    if (classHistoricalAgreementRate !== null) {
        rawConfidence =
            rawConfidence * (1 - CLASS_HISTORICAL_AGREEMENT_WEIGHT) +
            classHistoricalAgreementRate * CLASS_HISTORICAL_AGREEMENT_WEIGHT;
    }
    const confidenceScore = roundToFourDecimals(clampUnit(rawConfidence));

    const impactInputs: NormalizedProposalImpactInputs = {
        ConceptTypeName: conceptTypeName,
        ContradictsApproved: contradictsApproved,
        DependentCount: dependentCount,
        ExternalAudienceGraph: externalAudienceGraph,
        ImpactScore: impactScore,
        ProposalType: input.ProposalType,
        SourceTrustCeiling: trustCeiling,
        SupersedesApproved: supersedesApproved,
    };

    const provenanceOverride = input.SignalProvenance ?? null;
    const confidenceInputs: NormalizedProposalConfidenceInputs = {
        ClassHistoricalAgreementRate: classHistoricalAgreementRate,
        CrossModelAgreementCount: crossModelAgreementCount,
        DistinctUserCount: distinctUserCount,
        EvidenceSourceCount: evidenceSourceCount,
        ExtractionConfidence: extractionConfidence,
        IsSingleModelOutlier: isSingleModelOutlier,
        ReplayWinDelta: replayWinDelta,
        SignalProvenance: {
            ClassHistoricalAgreementRate: provenanceOverride?.ClassHistoricalAgreementRate ?? 'Asserted',
            CrossModelAgreementCount: provenanceOverride?.CrossModelAgreementCount ?? 'Asserted',
            DistinctUserCount: provenanceOverride?.DistinctUserCount ?? 'Asserted',
            EvidenceSourceCount: provenanceOverride?.EvidenceSourceCount ?? 'Asserted',
            ExtractionConfidence: provenanceOverride?.ExtractionConfidence ?? 'Asserted',
            IsSingleModelOutlier: provenanceOverride?.IsSingleModelOutlier ?? 'Asserted',
            ReplayWinDelta: provenanceOverride?.ReplayWinDelta ?? 'Asserted',
            SourceAuthorityTierRank: provenanceOverride?.SourceAuthorityTierRank ?? 'Asserted',
            SourceTrustCeiling: provenanceOverride?.SourceTrustCeiling ?? 'Asserted',
        },
        SourceAuthorityTierRank: normalizedAuthorityRank,
        SourceTrustCeiling: trustCeiling,
    };

    return {
        ImpactLevel: impactLevel,
        ImpactScore: impactScore,
        ImpactInputs: impactInputs,
        ConfidenceScore: confidenceScore,
        ConfidenceInputs: confidenceInputs,
    };
}

/**
 * Computes D29 impact and confidence and stamps `ImpactLevel`, deterministic JSON `ImpactInputs`,
 * `ConfidenceScore`, and deterministic JSON `ConfidenceInputs` directly onto `proposal`.
 */
export function StampProposalImpactAndConfidence(
    proposal: ProposalScoringTarget,
    input: ProposalScoringInput,
): ProposalImpactAndConfidenceResult {
    const scored = ComputeProposalImpactAndConfidence(input);
    proposal.ImpactLevel = scored.ImpactLevel;
    proposal.ImpactInputs = SerializeDeterministicProposalJson(scored.ImpactInputs);
    proposal.ConfidenceScore = scored.ConfidenceScore;
    proposal.ConfidenceInputs = SerializeDeterministicProposalJson(scored.ConfidenceInputs);
    return scored;
}

/** Result of verifying D29 determinism from a proposal's persisted `ImpactInputs` and `ConfidenceInputs` (Finding 626). */
export interface StoredProposalScoreVerification {
    readonly Matches: boolean;
    readonly Recomputed: ProposalImpactAndConfidenceResult | null;
    readonly Reason: string | null;
}

/**
 * Pure D29 determinism verifier (Finding 626): parses `proposal.ImpactInputs` and
 * `proposal.ConfidenceInputs`, feeds the stored inputs back into {@link ComputeProposalImpactAndConfidence},
 * and checks that `ImpactLevel`, canonical `ImpactInputs`, `ConfidenceScore`, and canonical
 * `ConfidenceInputs` match the stored values identically.
 */
export function VerifyStoredProposalScoreDeterminism(
    proposal: Pick<
        MJAIAgentLearningCycleProposalEntity,
        'ProposalType' | 'ImpactLevel' | 'ImpactInputs' | 'ConfidenceScore' | 'ConfidenceInputs'
    >,
): StoredProposalScoreVerification {
    if (!proposal.ImpactLevel || proposal.ConfidenceScore == null || !proposal.ImpactInputs || !proposal.ConfidenceInputs) {
        return { Matches: false, Recomputed: null, Reason: 'Proposal is missing one or more persisted scoring columns.' };
    }
    let parsedImpact: NormalizedProposalImpactInputs;
    let parsedConfidence: NormalizedProposalConfidenceInputs;
    try {
        parsedImpact = JSON.parse(proposal.ImpactInputs) as NormalizedProposalImpactInputs;
        parsedConfidence = JSON.parse(proposal.ConfidenceInputs) as NormalizedProposalConfidenceInputs;
    } catch (err: unknown) {
        return {
            Matches: false,
            Recomputed: null,
            Reason: `Failed parsing persisted scoring inputs JSON: ${err instanceof Error ? err.message : String(err)}`,
        };
    }
    const recomputed = ComputeProposalImpactAndConfidence({
        ProposalType: parsedImpact.ProposalType ?? proposal.ProposalType,
        ConceptTypeName: parsedImpact.ConceptTypeName,
        DependentCount: parsedImpact.DependentCount,
        ContradictsApproved: parsedImpact.ContradictsApproved,
        SupersedesApproved: parsedImpact.SupersedesApproved,
        ExternalAudienceGraph: parsedImpact.ExternalAudienceGraph,
        SourceTrustCeiling: parsedImpact.SourceTrustCeiling,
        SourceAuthorityTierRank: parsedConfidence.SourceAuthorityTierRank,
        DistinctUserCount: parsedConfidence.DistinctUserCount,
        CrossModelAgreementCount: parsedConfidence.CrossModelAgreementCount,
        IsSingleModelOutlier: parsedConfidence.IsSingleModelOutlier,
        ExtractionConfidence: parsedConfidence.ExtractionConfidence,
        EvidenceSourceCount: parsedConfidence.EvidenceSourceCount,
        ReplayWinDelta: parsedConfidence.ReplayWinDelta,
        ClassHistoricalAgreementRate: parsedConfidence.ClassHistoricalAgreementRate,
        SignalProvenance: parsedConfidence.SignalProvenance,
    });
    const recomputedImpactJson = SerializeDeterministicProposalJson(recomputed.ImpactInputs);
    const recomputedConfidenceJson = SerializeDeterministicProposalJson(recomputed.ConfidenceInputs);
    const matches =
        recomputed.ImpactLevel === proposal.ImpactLevel &&
        Number(recomputed.ConfidenceScore) === Number(proposal.ConfidenceScore) &&
        recomputedImpactJson === proposal.ImpactInputs &&
        recomputedConfidenceJson === proposal.ConfidenceInputs;
    return {
        Matches: matches,
        Recomputed: recomputed,
        Reason: matches ? null : 'Recomputed D29 score or canonical inputs JSON did not match stored proposal values.',
    };
}

/**
 * Extracts previously persisted asserted confidence signals (`ExtractionConfidence`,
 * `CrossModelAgreementCount`, `IsSingleModelOutlier`, `ClassHistoricalAgreementRate`) from
 * `proposal.ConfidenceInputs` JSON so Draft edits/submissions preserve them on server rescore
 * rather than resetting them to defaults (Finding 639).
 */
export function ExtractPreservedAssertedScoringSignals(
    confidenceInputsJson: string | null | undefined,
): PreservedAssertedScoringSignals | null {
    if (!confidenceInputsJson || confidenceInputsJson.trim().length === 0) {
        return null;
    }
    let parsed: Partial<NormalizedProposalConfidenceInputs>;
    try {
        parsed = JSON.parse(confidenceInputsJson) as Partial<NormalizedProposalConfidenceInputs>;
    } catch (err: unknown) {
        const msg = `ExtractPreservedAssertedScoringSignals: stored ConfidenceInputs JSON is corrupt and cannot be parsed for Draft rescore: ${err instanceof Error ? err.message : String(err)}`;
        LogError(msg);
        throw new Error(msg);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        const msg = 'ExtractPreservedAssertedScoringSignals: stored ConfidenceInputs JSON must be an object.';
        LogError(msg);
        throw new Error(msg);
    }
    const extractionConfidence =
        typeof parsed.ExtractionConfidence === 'number' && Number.isFinite(parsed.ExtractionConfidence)
            ? parsed.ExtractionConfidence
            : null;
    const crossModelAgreementCount =
        typeof parsed.CrossModelAgreementCount === 'number' && Number.isFinite(parsed.CrossModelAgreementCount)
            ? parsed.CrossModelAgreementCount
            : null;
    const isSingleModelOutlier =
        typeof parsed.IsSingleModelOutlier === 'boolean' ? parsed.IsSingleModelOutlier : null;
    const classHistoricalAgreementRate =
        typeof parsed.ClassHistoricalAgreementRate === 'number' && Number.isFinite(parsed.ClassHistoricalAgreementRate)
            ? parsed.ClassHistoricalAgreementRate
            : null;
    if (
        extractionConfidence === null &&
        crossModelAgreementCount === null &&
        isSingleModelOutlier === null &&
        classHistoricalAgreementRate === null
    ) {
        return null;
    }
    return {
        ExtractionConfidence: extractionConfidence,
        CrossModelAgreementCount: crossModelAgreementCount,
        IsSingleModelOutlier: isSingleModelOutlier,
        ClassHistoricalAgreementRate: classHistoricalAgreementRate,
    };
}
