/**
 * @fileoverview Inputs `GraphStage` gathers before model-backed extraction: segmented chunks with
 * their parent item's weak hints, the target graph's existing concepts, and live MemberJunction
 * grounding targets. None of these create a concept on their own (D56); they are context for the
 * model and for validating what it returns.
 *
 * @module @memberjunction/content-pipeline-base
 */

import type { GraphAuthorityTier, GraphConceptStatus, GraphConceptType } from './GraphOverlay.types.js';

/** Typed non-text content block kind carried into multimodal concept extraction and embedding. */
export type GraphExtractionMediaBlockType = 'image_url' | 'audio_url' | 'video_url' | 'file_url';

/** Content modality of a document item or section (`MJ: Content Item Chunks.Modality`). */
export type GraphExtractionModality = 'text' | 'image' | 'audio' | 'video' | 'multimodal';

/** Describes one timed chunk range collapsed into a single shared-media extraction section (Finding 138). */
export interface MediaChunkRange {
    readonly ChunkID: string;
    readonly Sequence: number;
    readonly StartMs: number | null;
    readonly EndMs: number | null;
    readonly HeadingPath?: string | null;
    readonly Text?: string;
}

/** Resolved non-text media payload attached to a section for multimodal model extraction and content hashing. */
export interface GraphExtractionMediaBlock {
    readonly Type: GraphExtractionMediaBlockType;
    readonly MimeType: string;
    /** Inline `data:<mime>;base64,<b64>` URI or remote `https://` URI. */
    readonly Content: string;
    /** Lowercase hex SHA-256 digest of the loaded raw media bytes (or storage ETag/ContentHash) for skip-unchanged caching. */
    readonly ContentSHA256: string;
    readonly FileName?: string;
    readonly ByteLength?: number;
    readonly StartMs?: number | null;
    readonly EndMs?: number | null;
    readonly PageNumber?: number | null;
    /** Optional storage provider ETag or upstream content hash when loaded from storage or remote URL. */
    readonly ETag?: string | null;
    /** Optional stable source media identity (`file:<fileID>` or `url:<url>`) used to collapse timed chunks referencing the same media file. */
    readonly SourceMediaKey?: string | null;
}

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
    /** Modality of the chunk (`'text'`, `'image'`, `'audio'`, `'video'`, `'multimodal'`). */
    readonly Modality?: GraphExtractionModality | null;
    /** Optional start timestamp in milliseconds for timed audio/video chunks. */
    readonly StartMs?: number | null;
    /** Optional end timestamp in milliseconds for timed audio/video chunks. */
    readonly EndMs?: number | null;
    /** Optional 1-based page number for paged document/PDF chunks. */
    readonly PageNumber?: number | null;
    /** Resolved non-text media payloads attached to this chunk (images, audio, video, PDF). */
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
