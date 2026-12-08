/**
 * @fileoverview Strongly-typed contracts for the Canon Gold-Set Extraction Scorer (MJ 6997 / Slice 0.5).
 *
 * Defines gold-set corpus fixtures, candidate extraction outputs, synonym and transitive `Same As`
 * equivalence resolution structures, per-document and corpus-level precision/recall/F1 metrics,
 * diagnostic diffs, and Wave 0 baseline snapshot / comparison types.
 *
 * @module @memberjunction/content-pipeline
 */

import type { MJGraphConceptEntity, MJGraphEdgeEntity } from '@memberjunction/core-entities';
import type {
    GraphAuthorityTier,
    GraphConceptType,
    SchemaGroundingTarget,
    StageOutcomeStatus,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    ExistingGraphConceptSeed,
} from '@memberjunction/content-pipeline-base';

/** Supported business domains represented in the multi-domain gold-set corpus. */
export type GoldSetDomain =
    | 'Governance & Policy'
    | 'Finance & Metrics'
    | 'People & Roles'
    | 'Products & Architecture'
    | 'Cross-Domain Operations';

/** Hand-labeled gold concept expected to be extracted from a document. */
export interface GoldConcept {
    readonly CanonicalName: string;
    readonly ConceptType: GraphConceptType;
    readonly Synonyms: readonly string[];
    readonly Description?: string;
    readonly AuthorityTier?: GraphAuthorityTier;
}

/** Hand-labeled directed or semantic edge expected to be extracted for a document. */
export interface GoldEdge {
    readonly SourceName: string;
    readonly EdgeTypeName: SynthesizedGraphEdge['EdgeTypeName'];
    readonly TargetName: string;
    readonly SourceEntityName?: string;
    readonly TargetEntityName?: string;
}

/** Explicit `Same As` equivalence link between two surface labels or concept names. */
export interface GoldSameAsLink {
    readonly LeftName: string;
    readonly RightName: string;
    readonly Reason?: string;
}

/** Single segmented chunk within a hand-labeled gold-set document fixture. */
export interface GoldDocumentChunk {
    readonly ChunkID: string;
    readonly HeadingPath: string | null;
    readonly Text: string;
    readonly Tags: readonly string[];
    readonly AuthorityTier: GraphAuthorityTier;
    readonly Sequence: number;
}

/** Complete hand-labeled gold-set document with source chunks and expected concepts/edges. */
export interface GoldDocumentFixture {
    readonly DocumentID: string;
    readonly Title: string;
    readonly Domain: GoldSetDomain;
    readonly ContentSourceID: string;
    readonly ContentSourceName: string;
    readonly AuthorityTier: GraphAuthorityTier;
    readonly Chunks: readonly GoldDocumentChunk[];
    readonly GroundingTargets?: readonly SchemaGroundingTarget[];
    readonly ExistingConcepts?: readonly ExistingGraphConceptSeed[];
    readonly Concepts: readonly GoldConcept[];
    readonly Edges: readonly GoldEdge[];
    readonly SameAsLinks?: readonly GoldSameAsLink[];
    readonly Notes?: string;
}

/** Provenance metadata recording how gold-set labels were produced and whether the sponsor has spot-checked them. */
export interface GoldSetProvenance {
    /** Model or human labeler that drafted the gold labels (must be distinct from the extractor under test per Precondition 5). */
    readonly DraftedByModel: string;
    /** Sponsor spot-check sign-off status per Precondition 5. */
    readonly SponsorSpotCheckStatus: 'Pending' | 'Completed';
    /** Whether this corpus tests real repository/demo documents through the real pipeline or synthetic unit fixtures. */
    readonly CorpusKind: 'real-pipeline-corpus' | 'synthetic-fixture-unit-test';
    /** Optional provenance notes (e.g., source document paths or spot-check sample IDs). */
    readonly Notes?: string;
}

/** Multi-domain gold-set corpus. */
export interface GoldSetCorpus {
    readonly CorpusName: string;
    readonly Version: string;
    readonly Provenance?: GoldSetProvenance;
    readonly Documents: readonly GoldDocumentFixture[];
    readonly GlobalSameAsLinks?: readonly GoldSameAsLink[];
}

/** Candidate concept emitted by an extractor under evaluation. */
export interface ExtractedConcept {
    readonly Name: string;
    readonly ConceptType: GraphConceptType;
    readonly Synonyms?: readonly string[];
    readonly Status?: MJGraphConceptEntity['Status'];
    readonly Origin?: MJGraphEdgeEntity['Origin'];
}

/** Candidate edge emitted by an extractor under evaluation. */
export interface ExtractedEdge {
    readonly SourceName: string;
    readonly EdgeTypeName: SynthesizedGraphEdge['EdgeTypeName'];
    readonly TargetName: string;
    readonly Status?: MJGraphEdgeEntity['Status'];
    readonly Origin?: MJGraphEdgeEntity['Origin'];
}

/** Candidate extraction output for a single document. */
export interface CandidateDocumentExtraction {
    readonly DocumentID: string;
    readonly Concepts: readonly ExtractedConcept[];
    readonly Edges: readonly ExtractedEdge[];
    readonly SameAsLinks?: readonly GoldSameAsLink[];
    /** Outcome status reported by GraphStage during real-pipeline extraction (e.g. `'Complete'` or `'Skipped'`). */
    readonly GraphStageStatus?: StageOutcomeStatus;
    /** GraphStage's outcome message, e.g. why it skipped (finding 95: checks assert the reason, not just the status). */
    readonly GraphStageMessage?: string | null;
    /** Total model calls executed by GraphStage for this document (non-zero when live/replay model extraction ran). */
    readonly ModelCallCount?: number;
    /** Accumulated USD spend reported by prompt runs for this document. */
    readonly AccumulatedCostUSD?: number;
    /** True when at least one model call did not record finite USD cost. */
    readonly CostUnknown?: boolean;
    /** Distinct `MJ: AI Prompt Runs` record IDs generated for this document. */
    readonly PromptRunIDs?: readonly string[];
}

/** Raw model output captured for one section before ID-to-name conversion (Finding 129). */
export interface RawSectionExtractionOutput {
    readonly SectionID: string;
    readonly PromptRunID: string | null;
    readonly CostUSD: number | null;
    readonly ModelResolved: boolean;
    readonly Concepts: readonly SynthesizedGraphConcept[];
    readonly Edges: readonly SynthesizedGraphEdge[];
    readonly RejectedEntryCount?: number;
    readonly RejectionReasons?: readonly string[];
    readonly ExtractionFailed?: boolean;
}

/** Per-document raw model section outputs stored separately from converted {@link CandidateDocumentExtraction}. */
export interface RawDocumentExtractionOutput {
    readonly DocumentID: string;
    readonly Sections: readonly RawSectionExtractionOutput[];
}

/** Summary of a persisted `MJ: Graph Extraction Evaluation Runs` record created by {@link RunRealPipelineExtraction}. */
export interface PersistedExtractionEvaluationSummary {
    readonly EvaluationRunID: string;
    readonly ItemCount: number;
    readonly Tier: 'Strong' | 'Draft' | 'Replay';
    readonly PromptID: string | null;
    readonly AIConfigurationID: string | null;
    readonly EffortLevel: number | null;
    readonly PromptHash: string;
    readonly ModelCallCount: number;
    readonly TotalCostUSD: number | null;
    readonly CostUnknown: boolean;
    readonly PromptRunIDs: readonly string[];
}

/** Candidate extraction run over a full corpus. */
export interface CandidateExtractionSet {
    readonly ExtractorName: string;
    readonly Documents: readonly CandidateDocumentExtraction[];
    readonly GlobalSameAsLinks?: readonly GoldSameAsLink[];
    /** Raw section-level model outputs kept strictly separate from converted `Documents` (Finding 129). */
    readonly RawModelOutputs?: readonly RawDocumentExtractionOutput[];
    /** Present when the extraction runner persisted this run to `MJ: Graph Extraction Evaluation Runs` (A68). */
    readonly PersistedEvaluation?: PersistedExtractionEvaluationSummary;
}

/** Connected component of equivalent labels resolved via synonyms and transitive `Same As` links. */
export interface EquivalenceClass {
    readonly CanonicalKey: string;
    readonly CanonicalLabel: string;
    readonly Members: readonly string[];
    readonly GoldCanonicalKeys: readonly string[];
}

/** Diagnostic warning raised when transitive `Same As` or synonym links merge distinct gold concepts. */
export interface EquivalenceCollision {
    readonly DocumentID: string | null;
    readonly ComponentCanonicalKey: string;
    readonly CollidingGoldConcepts: readonly string[];
    readonly MemberLabels: readonly string[];
    readonly Message: string;
}

/** Resolved concept identity returned by {@link EquivalenceResolver.Resolve}. */
export interface ResolvedConceptIdentity {
    readonly RawLabel: string;
    readonly NormalizedLabel: string;
    readonly CanonicalKey: string;
    readonly CanonicalLabel: string;
    readonly IsGoldKnown: boolean;
}

/** Confusion-matrix counts and precision/recall/F1 metrics for a set comparison. */
export interface PrecisionRecallF1 {
    readonly TruePositives: number;
    readonly FalsePositives: number;
    readonly FalseNegatives: number;
    readonly GoldCount: number;
    readonly PredictedCount: number;
    readonly Precision: number;
    readonly Recall: number;
    readonly F1: number;
}

/** Macro-averaged precision/recall/F1 across documents. */
export interface MacroPrecisionRecallF1 {
    readonly DocumentCount: number;
    readonly Precision: number;
    readonly Recall: number;
    readonly F1: number;
}

/** Diagnostic record when a predicted concept matches a gold canonical identity with a different type. */
export interface ConceptTypeMismatch {
    readonly CanonicalKey: string;
    readonly GoldConceptType: GraphConceptType;
    readonly PredictedConceptType: GraphConceptType;
    readonly PredictedRawName: string;
}

/**
 * Corpus-level entry for a predicted concept whose normalized name matched an unmatched gold concept
 * while its `ConceptType` differed (D73, non-gating).
 */
export interface NameMatchedTypeDiffersItem extends ConceptTypeMismatch {
    readonly DocumentID: string;
    readonly GoldCanonicalName: string;
}

/**
 * Non-gating second figure reported beside strict concept metrics in every {@link GoldSetScoreReport} (D73):
 * concepts whose normalized name matched a gold concept while their `ConceptType` differed.
 * Never counts toward strict recall/precision/F1 and gates nothing.
 */
export interface NameMatchedTypeDiffersReport {
    /** Number of distinct unmatched gold concepts whose name matched a predicted concept with a differing type. */
    readonly Count: number;
    /** Full per-document list of name-matched / type-differing concepts. */
    readonly Items: readonly NameMatchedTypeDiffersItem[];
}

/** Detailed per-document error-analysis diff produced by the gold-set scorer. */
export interface DocumentDiagnosticDiff {
    readonly MatchedConceptKeys: readonly string[];
    readonly UnmatchedPredictedConcepts: readonly ExtractedConcept[];
    readonly MissedGoldConcepts: readonly GoldConcept[];
    readonly ConceptTypeMismatches: readonly ConceptTypeMismatch[];
    readonly MatchedEdgeKeys: readonly string[];
    readonly UnmatchedPredictedEdges: readonly ExtractedEdge[];
    readonly MissedGoldEdges: readonly GoldEdge[];
    readonly CollapsedSelfLoopEdges: readonly ExtractedEdge[];
    readonly EquivalenceCollisions: readonly EquivalenceCollision[];
}

/** Scorer result for a single document. */
export interface DocumentScoreReport {
    readonly DocumentID: string;
    readonly Title: string;
    readonly Domain: GoldSetDomain;
    readonly ConceptMetrics: PrecisionRecallF1;
    readonly EdgeMetrics: PrecisionRecallF1;
    readonly PredictedConcepts: readonly ExtractedConcept[];
    readonly PredictedEdges: readonly ExtractedEdge[];
    readonly EquivalenceClasses: readonly EquivalenceClass[];
    readonly Diagnostics: DocumentDiagnosticDiff;
}

/** Aggregate score breakdown for a single domain. */
export interface DomainScoreSummary {
    readonly Domain: GoldSetDomain;
    readonly DocumentCount: number;
    readonly MicroConceptMetrics: PrecisionRecallF1;
    readonly MicroEdgeMetrics: PrecisionRecallF1;
}

/** Configuration options controlling gold-set scoring behavior. */
export interface GoldSetScorerOptions {
    /** When true (default), concept matching requires both canonical identity and ConceptType to match. */
    readonly MatchTypeOnConcepts?: boolean;
    /** When false (default), edges whose endpoints collapse to the same canonical concept are filtered unless in gold. */
    readonly IncludeSelfLoopsAfterCollapse?: boolean;
    /** When true (default), directed edges compare `(source, edgeType, target)` in exact direction order. */
    readonly RequireExactEdgeDirection?: boolean;
    /** When true (default), `Same As` edges are consumed for equivalence resolution and excluded from scored edges. */
    readonly ExcludeSameAsFromScoredEdges?: boolean;
    /** Optional list of provenance edge types (e.g. `SourcedFrom`, `Mentions`) excluded from semantic edge scoring. */
    readonly ExcludeProvenanceEdgeTypes?: readonly string[];
    /**
     * Pins surface normalization strictly to a recorded scorer version (`'1.3.0'`, `'1.4.0'`, or `'1.4.1'`) for
     * deterministic replay of archived snapshots without drifting when future scorer versions ship (Findings 211 & 216).
     */
    readonly PinnedScorerVersion?: '1.3.0' | '1.4.0' | '1.4.1';
    /** @deprecated Alias for `PinnedScorerVersion: '1.3.0'`. */
    readonly LegacyScorerVersion?: '1.3.0';
}

/** Fully resolved scorer configuration with defaults applied. */
export interface ResolvedGoldSetScorerOptions {
    readonly MatchTypeOnConcepts: boolean;
    readonly IncludeSelfLoopsAfterCollapse: boolean;
    readonly RequireExactEdgeDirection: boolean;
    readonly ExcludeSameAsFromScoredEdges: boolean;
    readonly ExcludeProvenanceEdgeTypes: readonly string[];
}

/** Full corpus-level report emitted by {@link ScoreGoldSetExtraction}. */
export interface GoldSetScoreReport {
    readonly ScorerVersion: string;
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly Provenance?: GoldSetProvenance;
    readonly ExtractorName: string;
    readonly DocumentCount: number;
    readonly Options: ResolvedGoldSetScorerOptions;
    readonly MicroConceptMetrics: PrecisionRecallF1;
    readonly MacroConceptMetrics: MacroPrecisionRecallF1;
    readonly MicroEdgeMetrics: PrecisionRecallF1;
    readonly MacroEdgeMetrics: MacroPrecisionRecallF1;
    /**
     * Non-gating second figure reported beside strict concept metrics (D73): concepts whose name
     * matched a gold concept and whose `ConceptType` differed, with the full list.
     */
    readonly NameMatchedTypeDiffers: NameMatchedTypeDiffersReport;
    readonly DomainBreakdown: readonly DomainScoreSummary[];
    readonly PerDocument: readonly DocumentScoreReport[];
    readonly EquivalenceCollisions: readonly EquivalenceCollision[];
}

/** Per-document summary stored in the machine-readable Wave 0 baseline JSON snapshot. */
export interface BaselineDocumentSummary {
    readonly DocumentID: string;
    readonly Domain: GoldSetDomain;
    readonly ConceptMetrics: PrecisionRecallF1;
    readonly EdgeMetrics: PrecisionRecallF1;
    readonly CollisionCount: number;
    readonly EquivalenceCollisions: readonly EquivalenceCollision[];
    readonly PredictedConcepts: readonly ExtractedConcept[];
    readonly PredictedEdges: readonly ExtractedEdge[];
}

/** Machine-readable Wave 0 baseline snapshot persisted under `evaluation/gold-set/wave0-baseline.json`. */
export interface Wave0BaselineSnapshot {
    readonly SchemaVersion: 'canon-gold-set-baseline/v1';
    readonly ScorerVersion: string;
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly Provenance?: GoldSetProvenance;
    readonly ExtractorName: string;
    readonly DocumentCount: number;
    readonly CollisionCount: number;
    readonly Options: ResolvedGoldSetScorerOptions;
    readonly MicroConceptMetrics: PrecisionRecallF1;
    readonly MacroConceptMetrics: MacroPrecisionRecallF1;
    readonly MicroEdgeMetrics: PrecisionRecallF1;
    readonly MacroEdgeMetrics: MacroPrecisionRecallF1;
    readonly NameMatchedTypeDiffers?: NameMatchedTypeDiffersReport;
    readonly DomainBreakdown: readonly DomainScoreSummary[];
    readonly EquivalenceCollisions: readonly EquivalenceCollision[];
    readonly PerDocumentSummary: readonly BaselineDocumentSummary[];
}

/** Precision, recall, and F1 deltas between a candidate run and a saved baseline. */
export interface MetricDelta {
    readonly PrecisionDelta: number;
    readonly RecallDelta: number;
    readonly F1Delta: number;
}

/** Programmatic comparison report between a candidate {@link GoldSetScoreReport} and a {@link Wave0BaselineSnapshot}. */
export interface BaselineComparisonReport {
    readonly BaselineExtractorName: string;
    readonly CandidateExtractorName: string;
    readonly MicroConceptDelta: MetricDelta;
    readonly MacroConceptDelta: MetricDelta;
    readonly MicroEdgeDelta: MetricDelta;
    readonly MacroEdgeDelta: MetricDelta;
    readonly ImprovedDocuments: readonly string[];
    readonly RegressedDocuments: readonly string[];
    readonly UnchangedDocuments: readonly string[];
}
