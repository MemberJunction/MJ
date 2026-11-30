/**
 * @fileoverview Pluggable Concept & Graph Edge Synthesizer contract (`BaseConceptSynthesizer`).
 *
 * Follows the exact `BaseContentClassifier` pattern: pipeline stages and corpus-level onboarding
 * services resolve a registered synthesizer via `BaseConceptSynthesizer.Resolve(key)` rather than
 * hardcoding prompt or LLM logic inside the stage.
 *
 * @module @memberjunction/content-pipeline-base
 */

import { MJGlobal } from '@memberjunction/global';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { ConceptSeedCluster } from './ConceptSeedClustering.js';
import type {
    GraphAuthorityTier,
    GraphAuthorityTierDescriptor,
    GraphConceptStatus,
    GraphConceptType,
    ResolvedGraphOverlayConfig,
} from './GraphOverlay.types.js';

/** Citation linking a synthesized concept or specification rule back to a `Content Item Chunk`. */
export interface ConceptChunkCitation {
    readonly ChunkID: string;
    readonly ContentItemID: string;
    readonly HeadingPath?: string | null;
    /** Tier name of the cited chunk, or `null` when unranked. */
    readonly AuthorityTier: GraphAuthorityTier | null;
    readonly Excerpt?: string | null;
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
}

/** Request passed to `BaseConceptSynthesizer.SynthesizeCluster`. */
export interface SynthesizeConceptRequest {
    readonly GraphID: string;
    readonly OverlayConfig: ResolvedGraphOverlayConfig;
    readonly SeedCluster: ConceptSeedCluster;
    /** Active `MJ: Graph Authority Tiers` rows, for ranking chunks. Empty means every chunk ranks equally. */
    readonly AuthorityTiers?: readonly GraphAuthorityTierDescriptor[];
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Signal: AbortSignal;
    readonly ReportProgress: (message: string) => void;
}

/** Result returned by `BaseConceptSynthesizer.SynthesizeCluster`. */
export interface SynthesizeConceptResult {
    readonly Concept: SynthesizedGraphConcept | null;
    readonly Edges: readonly SynthesizedGraphEdge[];
    readonly PromptRunID?: string | null;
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
}

/** Result returned by {@link IGraphModelExtractor.ExtractSection}. */
export interface ExtractSectionConceptsResult {
    readonly Concepts: readonly SynthesizedGraphConcept[];
    readonly Edges: readonly SynthesizedGraphEdge[];
    readonly PromptRunID?: string | null;
    /** Recorded spend in USD for this section's prompt call, when known. */
    readonly CostUSD?: number;
    /** False when no runnable model / AI configuration resolved (GraphStage skips cleanly). */
    readonly ModelResolved: boolean;
    readonly UnavailableReason?: string;
    readonly RejectedEntryCount?: number;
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
 * Abstract base class for registered Concept Synthesizers (`@RegisterClass(BaseConceptSynthesizer, key)`).
 */
export abstract class BaseConceptSynthesizer {
    /** Registration key matching `@RegisterClass(BaseConceptSynthesizer, Key)`. */
    public abstract readonly Key: string;

    /** Synthesizes or updates a `GraphConcept` and its `GraphEdge`s from a grouped `ConceptSeedCluster`. */
    public abstract SynthesizeCluster(request: SynthesizeConceptRequest): Promise<SynthesizeConceptResult>;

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
