/**
 * @fileoverview Pure readability rule and cap helpers for {@link GraphStage} prompt candidate
 * selection.
 *
 * Lexical word-matching was removed in Slice 6.1 (D64): candidate selection is strictly vector
 * similarity in Canon's shared vector space ({@link QueryConceptCandidatesByVector} and
 * {@link QueryGroundingCandidatesByVector}), followed by the readability filter below (finding 82).
 *
 * @module @memberjunction/content-pipeline
 */

import type { MJGraphConceptEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { StageContext } from '@memberjunction/content-pipeline-base';
import { DEFAULT_CANON_VECTOR_SETTINGS } from '../graph/CanonEmbeddingConfig.js';

/** Default most existing concepts offered to the model for one section. */
export const DEFAULT_MAX_PROMPT_CONCEPT_CANDIDATES = DEFAULT_CANON_VECTOR_SETTINGS.PromptConceptTopK;

/** `StageContext.Configuration` key that overrides {@link DEFAULT_MAX_PROMPT_CONCEPT_CANDIDATES}. */
export const PROMPT_CONCEPT_CANDIDATE_CAP_KEY = 'MaxPromptConceptCandidates';

/** Default most grounding targets offered to the model for one section (finding 105). */
export const DEFAULT_MAX_PROMPT_GROUNDING_TARGETS = DEFAULT_CANON_VECTOR_SETTINGS.PromptGroundingTopK;

/** `StageContext.Configuration` key that overrides {@link DEFAULT_MAX_PROMPT_GROUNDING_TARGETS}. */
export const PROMPT_GROUNDING_TARGET_CAP_KEY = 'MaxPromptGroundingTargets';

/** Reads the configured candidate cap, falling back to {@link DEFAULT_MAX_PROMPT_CONCEPT_CANDIDATES}. */
export function ResolvePromptConceptCandidateCap(configuredValue: StageContext['Configuration'][string]): number {
    return ResolvePromptCap(configuredValue, DEFAULT_MAX_PROMPT_CONCEPT_CANDIDATES);
}

/** A configured non-negative integer cap, else `fallback`. */
export function ResolvePromptCap(configuredValue: StageContext['Configuration'][string], fallback: number): number {
    return typeof configuredValue === 'number' && Number.isInteger(configuredValue) && configuredValue >= 0 ? configuredValue : fallback;
}

/**
 * Who may read a content item, as far as the provenance policies are concerned: the item itself, its
 * content source, and the source record it was built from (`EntityID|RecordID`, lowercased), if any.
 */
export interface ContentItemAudienceRef {
    readonly ItemID: string;
    readonly ContentSourceID: string | null;
    readonly SourceRecordKey: string | null;
}

/** An existing concept's recorded sources, as `GraphConceptProvenancePolicy` reads them. */
export interface ConceptProvenance {
    readonly ConceptID: string;
    readonly Status: MJGraphConceptEntity['Status'];
    readonly Origin: MJGraphConceptEntity['Origin'];
    /** The content item behind each `SourcedFrom` chunk or item target. */
    readonly SourceItems: readonly ContentItemAudienceRef[];
    /** `SourcedFrom` targets that are not a chunk or an item, or whose item could not be read. */
    readonly UnresolvedSourceCount: number;
}

/**
 * True when everyone who can read `sectionItem` can also read `sourceItem`. That holds for the same item, and
 * for another item of the same content source that either has no source record (its readers are the
 * content source's) or was built from the same source record.
 */
function itemReadersCover(sourceItem: ContentItemAudienceRef, sectionItem: ContentItemAudienceRef): boolean {
    if (UUIDsEqual(sourceItem.ItemID, sectionItem.ItemID)) {
        return true;
    }
    if (!sourceItem.ContentSourceID || !sectionItem.ContentSourceID || !UUIDsEqual(sourceItem.ContentSourceID, sectionItem.ContentSourceID)) {
        return false;
    }
    return sourceItem.SourceRecordKey === null || sourceItem.SourceRecordKey === sectionItem.SourceRecordKey;
}

/**
 * The finding-82 rule: may this concept's name, synonyms and text go into the prompt for a section of
 * `sectionItem`? Mirrors `GraphConceptProvenancePolicy`, and is stricter wherever that policy relies on
 * graph access:
 *   - `Approved` in a Canon graph, or authored (`Origin` not `Inferred`) with no recorded sources: only
 *     when `graphReadableByEveryItemReader` (every reader of the item can read the graph);
 *   - `Inferred` with no sources, or with any source that cannot be resolved: never;
 *   - otherwise: only when every source item is readable by everyone who can read `sectionItem`.
 */
export function IsConceptReadableByEveryItemReader(
    provenance: ConceptProvenance,
    sectionItem: ContentItemAudienceRef,
    isCanonGraph: boolean,
    graphReadableByEveryItemReader: boolean,
): boolean {
    if (provenance.Status === 'Approved' && isCanonGraph) {
        return graphReadableByEveryItemReader;
    }
    const total = provenance.SourceItems.length + provenance.UnresolvedSourceCount;
    if (total === 0) {
        return provenance.Origin !== 'Inferred' && graphReadableByEveryItemReader;
    }
    if (provenance.UnresolvedSourceCount > 0) {
        return false;
    }
    return provenance.SourceItems.every((source) => itemReadersCover(source, sectionItem));
}
