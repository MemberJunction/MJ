/**
 * @fileoverview Chooses which existing graph concepts may go into one section's extraction prompt.
 *
 * Two rules decide it:
 *   - **Relevance (finding 83).** Only concepts whose name or a synonym appears in the section
 *     (its text or heading path) are candidates, ranked and capped. The prompt never carries the
 *     whole graph, so its size does not grow with the graph.
 *   - **Readability (finding 82).** The prompt for a section holds only what every reader of that
 *     section's source may already read, names and synonyms included. A concept passes when
 *     {@link IsConceptReadableByEveryItemReader} says so; anything that cannot be decided is left out.
 *
 * The rules are pure functions here; the store supplies the facts (provenance rows, graph grants).
 *
 * @module @memberjunction/content-pipeline
 */

import type { MJGraphConceptEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { ExistingGraphConceptSeed, SchemaGroundingTarget, StageContext } from '@memberjunction/content-pipeline-base';

/** Default most existing concepts offered to the model for one section. */
export const DEFAULT_MAX_PROMPT_CONCEPT_CANDIDATES = 40; // Keeps the prompt bounded on a graph of any size

/** `StageContext.Configuration` key that overrides {@link DEFAULT_MAX_PROMPT_CONCEPT_CANDIDATES}. */
export const PROMPT_CONCEPT_CANDIDATE_CAP_KEY = 'MaxPromptConceptCandidates';

/** Longest name/synonym, in words, matched through the n-gram index; longer phrases use a substring scan. */
const MAX_INDEXED_PHRASE_WORDS = 8; // Concept names are short; 8 words covers nearly all of them

/** Shortest normalized phrase that may count as a match (single letters would match everything). */
const MIN_MATCH_PHRASE_LENGTH = 2; // Keeps two-letter acronyms such as "AI" while dropping single letters

/** Lowercases and reduces text to single-spaced letter/digit words for phrase matching. */
export function NormalizeForLexicalMatch(text: string): string {
    return text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

/** Every 1..{@link MAX_INDEXED_PHRASE_WORDS}-word phrase of the normalized text. */
function buildPhraseIndex(normalizedText: string): Set<string> {
    const words = normalizedText.length > 0 ? normalizedText.split(' ') : [];
    const phrases = new Set<string>();
    for (let start = 0; start < words.length; start++) {
        let phrase = '';
        for (let len = 1; len <= MAX_INDEXED_PHRASE_WORDS && start + len <= words.length; len++) {
            phrase = len === 1 ? words[start] : `${phrase} ${words[start + len - 1]}`;
            phrases.add(phrase);
        }
    }
    return phrases;
}

function phraseOccurs(phrase: string, index: ReadonlySet<string>, paddedText: string): boolean {
    if (phrase.length < MIN_MATCH_PHRASE_LENGTH) {
        return false;
    }
    if (phrase.split(' ').length <= MAX_INDEXED_PHRASE_WORDS) {
        return index.has(phrase);
    }
    return paddedText.includes(` ${phrase} `);
}

/** Tests whole-phrase occurrence of a name in one section's text; built once per section. */
export type PhraseMatcher = (name: string) => boolean;

/** A {@link PhraseMatcher} over `sectionText` (normalized with {@link NormalizeForLexicalMatch}). */
export function CreatePhraseMatcher(sectionText: string): PhraseMatcher {
    const normalizedText = NormalizeForLexicalMatch(sectionText);
    const index = buildPhraseIndex(normalizedText);
    const paddedText = ` ${normalizedText} `;
    return (name: string): boolean => phraseOccurs(NormalizeForLexicalMatch(name), index, paddedText);
}

/**
 * Every existing concept relevant to a section: those whose name or a synonym occurs as a whole phrase
 * in `sectionText`, ranked by a name match (2) plus each matching synonym (1), then by name. Runs in time
 * linear in the section length plus the number of names, so it works on a graph with many thousands of
 * concepts.
 */
export function RankRelevantConcepts(sectionText: string, concepts: readonly ExistingGraphConceptSeed[]): ExistingGraphConceptSeed[] {
    if (concepts.length === 0) {
        return [];
    }
    const matches = CreatePhraseMatcher(sectionText);
    const scored: Array<{ Concept: ExistingGraphConceptSeed; Score: number }> = [];
    for (const concept of concepts) {
        let score = matches(concept.Name) ? 2 : 0;
        for (const synonym of concept.Synonyms ?? []) {
            if (matches(synonym)) {
                score++;
            }
        }
        if (score > 0) {
            scored.push({ Concept: concept, Score: score });
        }
    }
    scored.sort((a, b) => b.Score - a.Score || a.Concept.Name.localeCompare(b.Concept.Name));
    return scored.map((s) => s.Concept);
}

/** {@link RankRelevantConcepts}, cut to `limit`. */
export function SelectRelevantConcepts(
    sectionText: string,
    concepts: readonly ExistingGraphConceptSeed[],
    limit: number,
): ExistingGraphConceptSeed[] {
    return limit <= 0 ? [] : RankRelevantConcepts(sectionText, concepts).slice(0, limit);
}

/** Default most grounding targets offered to the model for one section (finding 105). */
export const DEFAULT_MAX_PROMPT_GROUNDING_TARGETS = 25; // Bounds the prompt however large the catalog grows

/** `StageContext.Configuration` key that overrides {@link DEFAULT_MAX_PROMPT_GROUNDING_TARGETS}. */
export const PROMPT_GROUNDING_TARGET_CAP_KEY = 'MaxPromptGroundingTargets';

/** Names a grounding target may be mentioned by: its name, the name without an `MJ: ` prefix, its keywords. */
function groundingTargetNames(target: SchemaGroundingTarget): string[] {
    const names = [target.Name, ...(target.SynonymsOrKeywords ?? [])];
    if (target.Name.startsWith('MJ: ')) {
        names.push(target.Name.slice('MJ: '.length));
    }
    return names;
}

/**
 * The grounding targets relevant to one section (finding 105): those whose name, unprefixed name or a
 * keyword occurs as a whole phrase in `sectionText`, ranked by a name match (2) plus each other match (1),
 * then by name, and cut to `limit`. `DroppedCount` is how many relevant targets the cut left out.
 */
export function SelectRelevantGroundingTargets(
    sectionText: string,
    targets: readonly SchemaGroundingTarget[],
    limit: number,
): { Selected: SchemaGroundingTarget[]; DroppedCount: number } {
    if (targets.length === 0) {
        return { Selected: [], DroppedCount: 0 };
    }
    const matches = CreatePhraseMatcher(sectionText);
    const scored: Array<{ Target: SchemaGroundingTarget; Score: number }> = [];
    for (const target of targets) {
        const [name, ...others] = groundingTargetNames(target);
        const score = (matches(name) ? 2 : 0) + others.filter((n) => matches(n)).length;
        if (score > 0) {
            scored.push({ Target: target, Score: score });
        }
    }
    scored.sort((a, b) => b.Score - a.Score || a.Target.Name.localeCompare(b.Target.Name));
    const kept = Math.max(0, limit);
    return { Selected: scored.slice(0, kept).map((s) => s.Target), DroppedCount: Math.max(0, scored.length - kept) };
}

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
