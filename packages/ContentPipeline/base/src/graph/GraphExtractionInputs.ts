/**
 * @fileoverview Inputs `GraphStage` gathers before model-backed extraction: segmented chunks with
 * their parent item's weak hints, the target graph's existing concepts, and live MemberJunction
 * grounding targets. None of these create a concept on their own (D56); they are context for the
 * model and for validating what it returns.
 *
 * @module @memberjunction/content-pipeline-base
 */

import type { GraphAuthorityTier, GraphConceptStatus, GraphConceptType } from './GraphOverlay.types.js';

/** Input representation of a segmented `MJ: Content Item Chunk` with its parent item's tags and source metadata. */
export interface ContentChunkSeedInput {
    readonly ChunkID: string;
    readonly ContentItemID: string;
    readonly ContentSourceID: string;
    readonly ContentItemTitle: string | null;
    readonly Text: string;
    /** Structural section/heading breadcrumb written by `SegmentStage` (e.g., `"Bylaws > Article IV > §4.2 Grace Period"`). */
    readonly HeadingPath?: string | null;
    readonly Sequence?: number;
    /** Governed tag names attached to the parent `Content Item` by `TagStage`. Weak hints only — never synonyms. */
    readonly Tags?: readonly string[];
    /** Authority tier configured on the originating `Content Source`. */
    readonly AuthorityTier?: GraphAuthorityTier;
    /** Optional `MJ: Graph Authority Tiers` ID configured on the originating `Content Source`. */
    readonly AuthorityTierID?: string | null;
    /** Optional document effective date for chronological supersession. */
    readonly EffectiveDate?: Date | null;
    /** Vector record ID stored by `EmbedStage` in Canon's shared vector index (`MJ: Content Item Chunks.VectorRecordID`). */
    readonly VectorRecordID?: string | null;
}

/** Existing `MJ: Graph Concepts` row in the target `GraphID`. */
export interface ExistingGraphConceptSeed {
    readonly ConceptID: string;
    readonly Name: string;
    readonly ConceptType: GraphConceptType;
    /** Optional foreign key to `MJ: Graph Concept Types` (`__mj.GraphConceptType.ID`). */
    readonly ConceptTypeID?: string | null;
    readonly Synonyms?: readonly string[];
    readonly Description?: string | null;
    readonly Specification?: string | null;
    readonly AuthorityTier?: GraphAuthorityTier;
    /** Optional foreign key to `MJ: Graph Authority Tiers` (`__mj.GraphAuthorityTier.ID`). */
    readonly AuthorityTierID?: string | null;
    /** Existing governance status (`GraphConceptStatus`). */
    readonly Status?: GraphConceptStatus;
}

/** Lightweight MJ schema/query descriptor used when `GroundingMode !== 'none'`. */
export interface SchemaGroundingTarget {
    readonly EntityName: 'MJ: Entities' | 'MJ: Queries' | 'MJ: Entity Alternate Base Views' | 'MJ: AI Skills' | 'MJ: Actions' | 'MJ: AI Agents';
    readonly RecordID: string;
    readonly Name: string;
    readonly Description?: string | null;
    readonly SynonymsOrKeywords?: readonly string[];
}
