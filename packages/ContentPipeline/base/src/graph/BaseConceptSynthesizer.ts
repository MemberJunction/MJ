/**
 * @fileoverview Pluggable model-backed concept & graph edge extractor contract (`BaseConceptSynthesizer`
 * + {@link IGraphModelExtractor}).
 *
 * Follows the `BaseContentClassifier` pattern: `GraphStage` resolves a registered extractor via
 * `BaseConceptSynthesizer.Resolve(key)` rather than hardcoding prompt or LLM logic inside the stage.
 * Extraction is done by a model, one document section at a time (D56); there is no rule-based
 * synthesis path, and nothing is created that the model did not return.
 *
 * @module @memberjunction/content-pipeline-base
 */

import { MJGlobal } from '@memberjunction/global';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { TransientStageError } from '../Stage.types.js';
import type {
    GraphExtractionMediaBlock,
    GraphExtractionModality,
    MediaChunkRange,
} from './GraphExtractionInputs.js';
import type {
    GraphAuthorityTier,
    GraphAuthorityTierDescriptor,
    GraphConceptStatus,
    GraphConceptType,
    ResolvedGraphOverlayConfig,
} from './GraphOverlay.types.js';

/**
 * How an extraction's verbatim evidence quote was located in the section text it claims to come from.
 *
 * - `Exact` — the quote occurs character for character in the section text.
 * - `Normalized` — it occurs once case, whitespace, curly quotes, dashes and markdown emphasis are normalized.
 * - `Fuzzy` — at least 75% of its words occur, in order, inside one compact span of the section text.
 * - `NotFound` — the model supplied a quote that could not be located; the extraction is not grounded in the text.
 * - `NotProvided` — the model supplied no usable quote, so nothing could be checked.
 * - `NotApplicable` — the section has no text to check against (a non-text media section).
 */
export type EvidenceGroundingStatus = 'Exact' | 'Normalized' | 'Fuzzy' | 'NotFound' | 'NotProvided' | 'NotApplicable';

/**
 * The result of checking a model's evidence quote against the section text, deterministically and without an
 * LLM. Stored on the `Attributes` of the `SourcedFrom` edge (and of any other edge that carried a quote) as
 * `{ "Evidence": ExtractionEvidence }`, so reviewers and tools can see the exact passage an extraction rests on.
 */
export interface ExtractionEvidence {
    readonly Status: EvidenceGroundingStatus;
    /** The quote as the model returned it, or `null` when none was supplied. */
    readonly Quote: string | null;
    /** The matching passage copied from the section text, or `null` when the quote was not located. */
    readonly SourceText: string | null;
    /**
     * Zero-based, inclusive character offset of {@link SourceText} in the cited chunk's `Text`, or `null` when the
     * quote was not located or the section text is not a single chunk's text (a combined timed-media transcript).
     */
    readonly StartOffset: number | null;
    /** Zero-based, exclusive end offset matching {@link StartOffset}. */
    readonly EndOffset: number | null;
    /** Fraction (0..1) of the quote's words found in the passage; `1` for `Exact`/`Normalized`, `null` when not located. */
    readonly Coverage: number | null;
}

/** Citation linking a synthesized concept or specification rule back to a `Content Item Chunk`. */
export interface ConceptChunkCitation {
    readonly ChunkID: string;
    readonly ContentItemID: string;
    readonly HeadingPath?: string | null;
    /** Tier name of the cited chunk, or `null` when unranked. */
    readonly AuthorityTier: GraphAuthorityTier | null;
    /**
     * Short text shown as the citation. When the extraction's evidence quote was located, this is the matching
     * passage from the section text; otherwise it is the start of the model's own description, not source text.
     */
    readonly Excerpt?: string | null;
    /** Result of checking the extraction's evidence quote against the cited section's text, when checked. */
    readonly Evidence?: ExtractionEvidence | null;
}

/** Synthesized concept output ready to be persisted into `MJ: Graph Concepts`. */
export interface SynthesizedGraphConcept {
    /** Existing `ConceptID` when updating/enriching an existing concept, or `undefined` when creating a new one. */
    readonly ExistingConceptID?: string;
    /** Existing governance status when matched to an existing `GraphConcept` so `GraphStage` never overwrites it. */
    readonly ExistingStatus?: GraphConceptStatus;
    readonly Name: string;
    readonly ConceptType: GraphConceptType;
    /** Optional foreign key to `MJ: Graph Concept Types` (`__mj.GraphConceptType.ID`). */
    readonly ConceptTypeID?: string | null;
    /** Crisp 1–3 sentence summary (~100 tokens) used for fast prompt subgraph descriptions. */
    readonly Description: string;
    /** Full markdown specification (rules, decision tables, thresholds, exceptions, inline citations). */
    readonly Specification: string;
    readonly Synonyms: readonly string[];
    readonly ParentConceptName?: string | null;
    /** Tier name of the concept's highest-authority source, or `null` when unranked. */
    readonly AuthorityTier: GraphAuthorityTier | null;
    /** Optional foreign key to `MJ: Graph Authority Tiers` (`__mj.GraphAuthorityTier.ID`). */
    readonly AuthorityTierID?: string | null;
    readonly Confidence: number;
    readonly Citations: readonly ConceptChunkCitation[];
    /** The short verbatim passage of the section text the model gave as evidence for this concept, if any. */
    readonly EvidenceQuote?: string | null;
    /** Model ID (`MJ: AI Models.ID`) that extracted/proposed this concept, propagated to `ProposingModelID` for D33/A7 model separation (Finding 594). */
    readonly ProposingModelID?: string | null;
}

/**
 * Synthesized edge ready to be persisted into `MJ: Graph Edges`.
 *
 * Direction follows the edge type's `MJ: Graph Edge Type Endpoints` rows. In particular `Describes`,
 * `Defines`, `Measures` and `Implements` run artifact -> concept: the entity, view, query, action or
 * skill is the source and the `MJ: Graph Concepts` record the target. A store validates an edge
 * against those rows before writing it and drops one that breaks them.
 */
export interface SynthesizedGraphEdge {
    readonly EdgeTypeName:
        | 'SourcedFrom'
        | 'Mentions'
        | 'BroaderThan'
        | 'NarrowerThan'
        | 'Describes'
        | 'Defines'
        | 'Measures'
        | 'Implements'
        | 'Governs'
        | 'Contradicts'
        | 'RelatedTo'
        | (string & {});
    readonly SourceEntityName: string;
    /** Record ID (or concept name placeholder when referencing the newly synthesized concept). */
    readonly SourceRecordID: string;
    readonly TargetEntityName: string;
    /** Record ID (or concept name placeholder when referencing the newly synthesized concept). */
    readonly TargetRecordID: string;
    readonly Weight: number;
    readonly Confidence: number;
    /** Provenance origin (`'Inferred'` when synthesized by `GraphStage`, `'Declared'` when explicitly authored). */
    readonly Origin?: 'Declared' | 'Inferred';
    readonly Description: string;
    readonly Attributes?: Record<string, unknown>;
    /** The short verbatim passage of the section text the model gave as evidence for this edge, if any. */
    readonly EvidenceQuote?: string | null;
    /** Content Item ID from which this edge was extracted (attached to its proposal for D61 document provenance; Finding 707). */
    readonly SourceContentItemID?: string | null;
    /**
     * Heuristic Content Item Chunk ID populated by `GraphStageConceptWriter` from an endpoint concept's
     * first citation chunk (or, if none, the section's first media chunk) rather than per-edge extractor
     * attribution. Preferred over `SourceContentItemID` when present for D61 document provenance (Findings 707 & 720).
     */
    readonly SourceChunkID?: string | null;
    /** Model ID (`MJ: AI Models.ID`) that extracted/proposed this edge, propagated to `ProposingModelID` for D33/A7 model separation (Finding 594). */
    readonly ProposingModelID?: string | null;
}

/** Weak contextual hints supplied to the model extractor (never promoted directly into synonyms or concepts). */
export interface GraphExtractionMetadataHints {
    readonly Title: string;
    readonly HeadingPath: string | null;
    readonly Tags: readonly string[];
    readonly URL: string | null;
    readonly FileType: string | null;
    readonly AuthorityTier: GraphAuthorityTier | null;
}

/** Edge-type endpoint contract rule passed to model extraction and output validation. */
export interface GraphExtractionEdgeTypeRule {
    readonly EdgeTypeName: string;
    readonly IsDirected: boolean;
    readonly AllowedSources: readonly string[];
    readonly AllowedTargets: readonly string[];
}

/** Normalized document section passed to model-backed concept/edge extraction. */
export interface GraphExtractionSectionInput {
    readonly SectionID: string;
    readonly ContentItemID: string;
    readonly ContentSourceID: string;
    readonly Text: string;
    readonly Hints: GraphExtractionMetadataHints;
    readonly ContentHash: string;
    readonly Sequence: number;
    /** Vector record ID stored by `EmbedStage` in Canon's shared vector index (`MJ: Content Item Chunks.VectorRecordID`). */
    readonly VectorRecordID?: string | null;
    /** Modality of the section (`'text'`, `'image'`, `'audio'`, `'video'`, `'multimodal'`). */
    readonly Modality?: GraphExtractionModality | null;
    /** Optional start timestamp in milliseconds for timed audio/video sections. */
    readonly StartMs?: number | null;
    /** Optional end timestamp in milliseconds for timed audio/video sections. */
    readonly EndMs?: number | null;
    /** Optional 1-based page number for paged document/PDF sections. */
    readonly PageNumber?: number | null;
    /** Resolved non-text media payloads attached to this section (images, audio, video, PDF). */
    readonly MediaBlocks?: readonly GraphExtractionMediaBlock[];
    /** Timed chunk ranges collapsed into this single media-file section so timed recordings make 1 model call per file (Finding 138). */
    readonly MediaChunkRanges?: readonly MediaChunkRange[];
    /** Explicit media-loading failure so GraphStage fails the section cleanly without caching its hash. */
    readonly MediaLoadError?: string | null;
    /** True when media exceeded configured size/count limits and was skipped prior to downloading bytes (Finding 139). */
    readonly MediaSkippedOverLimit?: boolean;
    /** Human-readable explanation when `MediaSkippedOverLimit` is true. */
    readonly SkipReason?: string | null;
    /** Reported media size in bytes (from storage metadata or inline payload) when `MediaSkippedOverLimit` is true. */
    readonly MediaSizeBytes?: number | null;
    /** Deterministic fingerprint (`FileID + SizeBytes + UpdatedAt/ETag` SHA-256) used to permanently skip unchanged oversized files until modified. */
    readonly MediaContentTag?: string | null;
}

/**
 * What earlier extraction passes over the same section already found, supplied on passes 2 and later when a
 * content source sets `GraphExtractionPasses` above 1. An extractor shows it to the model and asks only for what
 * was missed, which raises recall on long or dense sections.
 */
export interface GraphExtractionPriorPass {
    /** 1-based number of the pass being run (always 2 or more when this is set). */
    readonly PassNumber: number;
    /** Total passes configured for the section. */
    readonly TotalPasses: number;
    /** Concepts already extracted, by name and type. */
    readonly Concepts: readonly { readonly Name: string; readonly ConceptType: string }[];
    /** Edges already extracted, as `source --EdgeType--> target` names. */
    readonly Edges: readonly string[];
}

/** Request payload for {@link IGraphModelExtractor.ExtractSection}. */
export interface ExtractSectionConceptsRequest {
    readonly GraphID: string;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly Section: GraphExtractionSectionInput;
    readonly ExistingConcepts: readonly {
        readonly ConceptID: string;
        readonly Name: string;
        readonly ConceptType: string;
        readonly Status?: GraphConceptStatus;
        readonly Synonyms?: readonly string[];
        readonly AuthorityTier?: GraphAuthorityTier | null;
        readonly Description?: string | null;
        readonly Specification?: string | null;
    }[];
    readonly ConceptTypes: readonly {
        readonly ID: string;
        readonly Name: string;
        readonly Rank: number;
    }[];
    readonly GroundingTargets: readonly {
        readonly EntityName: string;
        readonly RecordID: string;
        readonly Name: string;
        readonly Description?: string | null;
        readonly SynonymsOrKeywords?: readonly string[];
    }[];
    readonly EdgeTypeRules: readonly GraphExtractionEdgeTypeRule[];
    readonly AuthorityTiers?: readonly GraphAuthorityTierDescriptor[];
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal: AbortSignal;
    readonly ReportProgress: (message: string) => void;
    /** Set on passes 2 and later of a multi-pass extraction; absent on the first (or only) pass. */
    readonly PriorPass?: GraphExtractionPriorPass;
}

/** Result returned by {@link IGraphModelExtractor.ExtractSection}. */
export interface ExtractSectionConceptsResult {
    readonly Concepts: readonly SynthesizedGraphConcept[];
    readonly Edges: readonly SynthesizedGraphEdge[];
    readonly PromptRunID?: string | null;
    /** Model ID (`MJ: AI Models.ID`) that executed the extraction call, stamped onto created proposals for D33/A7 model separation (Finding 594). */
    readonly ProposingModelID?: string | null;
    /**
     * Spend in USD for this section's prompt call (finding 86).
     * - a number: the call's recorded cost;
     * - `null`: a model call was made but its cost is unknown, so a cost cap cannot be enforced —
     *   never counted as zero; `GraphStage` stops after this call and says the cap could not be enforced;
     * - omitted: no model call was made.
     */
    readonly CostUSD?: number | null;
    /** False when no runnable model / AI configuration resolved (GraphStage skips cleanly). */
    readonly ModelResolved: boolean;
    readonly UnavailableReason?: string;
    readonly RejectedEntryCount?: number;
    /** Why entries were rejected by output validation, one line per rejection (finding 85: logged, never only counted). */
    readonly RejectionReasons?: readonly string[];
    /**
     * True when the model's payload could not be parsed, or every entry was rejected (finding 85). The
     * section is then NOT recorded as extracted (its content hash is not saved) and the run reports it
     * as incomplete.
     */
    readonly ExtractionFailed?: boolean;
    /**
     * True when the section's media modality/MIME type is permanently unsupported by all configured
     * models (or was stripped with no remaining multimodal failover candidate, Finding 137) so
     * `GraphStage` marks the section/item `Skipped` permanently with {@link SkipReason} instead of
     * retrying on subsequent runs.
     */
    readonly MediaUnsupportedPermanent?: boolean;
    /** Human-readable explanation when {@link MediaUnsupportedPermanent} is true. */
    readonly SkipReason?: string;
}

/** Options for {@link GraphModelExtractionError}. */
export interface GraphModelExtractionErrorOptions {
    /**
     * Spend in USD of the failed call, with the same meaning as {@link ExtractSectionConceptsResult.CostUSD}:
     * a number when recorded, `null` when a call was made but its cost is unknown, omitted when no call was made.
     */
    readonly CostUSD?: number | null;
    /** `MJ: AI Prompt Runs` ID of the failed call, when one was recorded. */
    readonly PromptRunID?: string | null;
}

/**
 * Thrown by an extractor when a model call failed for a reason other than "no model is configured"
 * (e.g. a provider error). It is a failure, never a skip, and it carries the call's spend so the
 * caller can count it before exiting (finding 86).
 */
export class GraphModelExtractionError extends Error {
    public readonly CostUSD: number | null | undefined;
    public readonly PromptRunID: string | null;

    constructor(message: string, options: GraphModelExtractionErrorOptions = {}) {
        super(message);
        this.name = 'GraphModelExtractionError';
        this.CostUSD = options.CostUSD;
        this.PromptRunID = options.PromptRunID ?? null;
    }
}

/**
 * Thrown instead of {@link GraphModelExtractionError} when the model call failed for a reason that may
 * pass on a later attempt: a rate limit, an unavailable or failing provider, a network error or timeout,
 * or a cancellation (finding 111). It is a {@link TransientStageError}, so the pipeline retries the item
 * rather than failing it for good, and it carries the call's spend the same way.
 */
export class TransientGraphModelExtractionError extends TransientStageError {
    public readonly CostUSD: number | null | undefined;
    public readonly PromptRunID: string | null;

    constructor(message: string, options: GraphModelExtractionErrorOptions = {}) {
        super(message);
        this.name = 'TransientGraphModelExtractionError';
        this.CostUSD = options.CostUSD;
        this.PromptRunID = options.PromptRunID ?? null;
    }
}

/** Result of preflighting whether an AI model / AI configuration can be resolved for extraction. */
export interface ModelResolutionCheckResult {
    readonly Resolved: boolean;
    readonly Reason?: string;
}

/** Contract implemented by model-backed concept & edge extractors used by `GraphStage`. */
export interface IGraphModelExtractor {
    CanResolveModel(
        request: Pick<ExtractSectionConceptsRequest, 'OverlayConfig' | 'ContextUser' | 'Provider'>,
    ): Promise<ModelResolutionCheckResult>;
    ExtractSection(request: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult>;
}

/** Type guard identifying a {@link BaseConceptSynthesizer} that supports model-backed section extraction. */
export function IsGraphModelExtractor(candidate: unknown): candidate is IGraphModelExtractor {
    if (typeof candidate !== 'object' || candidate === null) {
        return false;
    }
    const obj = candidate as Partial<IGraphModelExtractor>;
    return typeof obj.CanResolveModel === 'function' && typeof obj.ExtractSection === 'function';
}

/**
 * Abstract base class for registered concept extractors (`@RegisterClass(BaseConceptSynthesizer, key)`).
 * `GraphStage` uses a resolved instance only when it also implements {@link IGraphModelExtractor}.
 */
export abstract class BaseConceptSynthesizer {
    /** Registration key matching `@RegisterClass(BaseConceptSynthesizer, Key)`. */
    public abstract readonly Key: string;

    /** Resolves a registered synthesizer by key, returning `null` if unregistered. */
    public static Resolve(key: string): BaseConceptSynthesizer | null {
        if (!key || key.trim().length === 0) {
            return null;
        }
        const result = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseConceptSynthesizer>(
            BaseConceptSynthesizer,
            key.trim(),
        );
        return result.Resolved ? result.Instance : null;
    }
}
