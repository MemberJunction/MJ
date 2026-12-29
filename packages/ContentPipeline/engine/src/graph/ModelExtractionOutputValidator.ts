/**
 * @fileoverview Strict, typed parser and validator for untrusted model JSON output emitted during
 * `GraphStage` extraction. Enforces prompt-injection resistance (`status='Proposed'` invariant),
 * filters document tags from `Synonyms` (D56), and rejects edges violating `MJ: Graph Edge Type Endpoints`.
 *
 * Nothing is truncated silently (finding 96): a name, description or specification over its bound
 * rejects the entry with a reason; a dropped synonym or a defaulted concept type is reported in
 * {@link ValidatedModelExtractionOutput.Notices}.
 *
 * @module @memberjunction/content-pipeline
 */

import { LogStatus } from '@memberjunction/core';
import { SafeJSONParse } from '@memberjunction/global';
import {
    ExtractionEvidence,
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    MediaChunkRange,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import { AlignEvidenceQuote } from './EvidenceAligner.js';

/** Entity name constant for Graph Concepts endpoints. */
export const GRAPH_CONCEPTS_ENTITY_NAME = 'MJ: Graph Concepts';

/** Opaque stable alias representing the active section chunk inside model extraction prompts. */
export const EXTRACTION_SECTION_ALIAS = 'section:current';

/** Opaque stable alias representing the owning content item inside model extraction prompts. */
export const EXTRACTION_CONTENT_ITEM_ALIAS = 'item:current';

/** Prefix for opaque timed chunk aliases (`chunk-0`, `chunk-1`, ...) exposed in extraction prompts (Finding 167). */
export const EXTRACTION_TIMED_CHUNK_ALIAS_PREFIX = 'chunk-';

/** Maximum characters accepted for an extracted concept name; a longer name rejects the entry. */
export const MAX_CONCEPT_NAME_LENGTH = 250; // Matches GraphConcept.Name column width and rejects text dumps

/** Maximum characters accepted for a description or specification; a longer one rejects the entry. */
export const MAX_CONCEPT_TEXT_LENGTH = 8000; // Bounds pathological LLM outputs; a section-level spec is far shorter

/**
 * Characters kept as a citation excerpt: the located evidence passage when the quote was found, otherwise the
 * start of the model's description (which is the model's summary, not source text).
 */
const CITATION_EXCERPT_LENGTH = 250; // Short pointer into the cited chunk; fits the edge Description it is written to

/** Default confidence assigned when the model omits a valid [0, 1] confidence score and no evidence was checked. */
const DEFAULT_EXTRACTION_CONFIDENCE = 0.7; // Neutral moderate confidence for unranked model outputs

/**
 * Default confidence when the model omits one but its evidence quote was checked: a quote found verbatim is
 * stronger support than the neutral default, a quote found only approximately is no better than it, and a quote
 * that was not found at all is weak support.
 */
const DEFAULT_CONFIDENCE_BY_EVIDENCE: Readonly<Record<ExtractionEvidence['Status'], number>> = {
    Exact: 0.85, // Verbatim support in the cited section
    Normalized: 0.85, // Verbatim up to case, whitespace and typography
    Fuzzy: 0.7, // Same as the neutral default: most words found in order, some paraphrase
    NotFound: 0.4, // The claimed support is not in the section
    NotProvided: DEFAULT_EXTRACTION_CONFIDENCE,
    NotApplicable: DEFAULT_EXTRACTION_CONFIDENCE,
};

/** Highest confidence an extraction keeps when its evidence quote was not found, whatever the model claimed. */
export const UNGROUNDED_EVIDENCE_CONFIDENCE_CEILING = 0.5; // Keeps ungrounded items below every grounded default in review ordering

/** Longest evidence quote accepted; a longer one is ignored with a notice (a passage dump is not a quote). */
export const MAX_EVIDENCE_QUOTE_LENGTH = 1000; // Roughly 150-200 words, far more than one supporting sentence

/** Default edge weight assigned when the model omits a valid [0, 1] weight. */
const DEFAULT_EXTRACTION_EDGE_WEIGHT = 0.75; // Default directional strength below human-declared 1.0

/** Maximum synonym count retained per concept to avoid synonym list flooding; extras are dropped and reported. */
export const MAX_SYNONYMS_PER_CONCEPT = 25; // Caps redundant aliases per concept row

/** Reference entry for an existing graph concept passed into validation. */
export interface ExistingConceptValidationRef {
    readonly ConceptID: string;
    readonly Name: string;
    readonly ConceptType: string;
    readonly Status?: SynthesizedGraphConcept['ExistingStatus'];
    readonly Synonyms?: readonly string[];
}

/** Reference entry for a grounding target artifact passed into validation. */
export interface GroundingTargetValidationRef {
    readonly EntityName: string;
    readonly RecordID: string;
    readonly Name: string;
}

/** Context supplied to {@link ValidateModelExtractionOutput}. */
export interface ModelExtractionValidationContext {
    readonly GraphID: string;
    readonly ContentItemID: string;
    readonly ContentSourceID: string;
    readonly SectionID: string;
    /** Opaque alias exposed in the prompt for `SectionID` (defaults to {@link EXTRACTION_SECTION_ALIAS}). */
    readonly SectionAlias?: string;
    /** Opaque alias exposed in the prompt for `ContentItemID` (defaults to {@link EXTRACTION_CONTENT_ITEM_ALIAS}). */
    readonly ContentItemAlias?: string;
    /**
     * Additional valid `MJ: Content Item Chunks` IDs belonging to this section (e.g. from collapsed
     * `MediaChunkRanges` on timed audio/video recordings, Finding 153).
     */
    readonly AllowedChunkIDs?: readonly string[];
    /**
     * Explicit map from opaque prompt chunk aliases (`chunk-0`, `chunk-1`, ...) back to their real
     * `MJ: Content Item Chunks` IDs so raw database UUIDs never leak into prompts (Finding 167).
     */
    readonly ChunkAliasToID?: Readonly<Record<string, string>>;
    /**
     * Optional timed chunk ranges for this section so edges targeting `chunk-N` or `section:current`
     * with an explicit `startMs`/`endMs` range resolve to the matching timed chunk (Findings 153, 167)
     * and evidence quotes can resolve chunk-relative offsets into each timed chunk's `Text`.
     */
    readonly MediaChunkRanges?: readonly Pick<MediaChunkRange, 'ChunkID' | 'StartMs' | 'EndMs' | 'Text'>[];
    readonly HeadingPath: string | null;
    readonly AuthorityTier: SynthesizedGraphConcept['AuthorityTier'];
    readonly AuthorityTierID: string | null;
    /** Document tags treated strictly as weak hints — never permitted inside any concept's `Synonyms`. */
    readonly DocumentTags: readonly string[];
    readonly ExistingConcepts: readonly ExistingConceptValidationRef[];
    readonly ConceptTypes: readonly Pick<GraphConceptTypeDescriptor, 'ID' | 'Name' | 'Rank'>[];
    readonly GroundingTargets: readonly GroundingTargetValidationRef[];
    readonly EdgeTypeRules: readonly GraphExtractionEdgeTypeRule[];
    /**
     * The section text the model read. When supplied, every concept's and edge's `evidenceQuote` is located in it
     * ({@link AlignEvidenceQuote}) and the result is recorded on the citation and edge. When omitted, no evidence
     * is checked and the output is unchanged from earlier versions.
     */
    readonly SectionText?: string | null;
    /**
     * False when {@link SectionText} is not one chunk's stored text (a combined timed-media transcript), so
     * evidence offsets cannot point into a single chunk and are left `null`. Defaults to true.
     */
    readonly SectionTextIsChunkText?: boolean;
    /** When true, a concept or edge whose evidence quote was supplied but not found in the section text is rejected. */
    readonly RejectUngroundedEvidence?: boolean;
    /**
     * Optional per-section cache mapping raw evidence quote text -> aligned {@link ExtractionEvidence}.
     * Avoids recomputing fuzzy LCS alignment when re-validating already-extracted output or rebinding
     * after name-collision lookups against the exact same `SectionText`.
     */
    readonly EvidenceCache?: Map<string, ExtractionEvidence>;
}

/** Record of one rejected candidate item or edge with an explicit validation reason. */
export interface RejectedExtractionEntry {
    readonly Kind: 'concept' | 'edge';
    readonly Summary: string;
    readonly Reason: string;
}

/** Validated model extraction result ready for persistence as `'Proposed'` items. */
export interface ValidatedModelExtractionOutput {
    readonly Concepts: readonly SynthesizedGraphConcept[];
    readonly Edges: readonly SynthesizedGraphEdge[];
    readonly Rejected: readonly RejectedExtractionEntry[];
    /** False when the payload was empty or could not be parsed into a JSON object (finding 85). */
    readonly PayloadParsed: boolean;
    /** Concept + edge entries the payload contained, accepted or not. */
    readonly EntryCount: number;
    /** Non-fatal adjustments made to accepted entries (dropped synonyms, defaulted concept type). */
    readonly Notices: readonly string[];
}

/** Primitive scalar types accepted inside untrusted model extraction payloads. */
export type ExtractionScalar = string | number | boolean | null | undefined;

/** Any untrusted scalar, array, or object value supplied to extraction validation without `any` or `unknown`. */
export type ExtractionRawValue = ExtractionScalar | object;

/** Plain record shape produced when narrowing an untrusted object payload. */
export type ExtractionRawRecord = Record<string, ExtractionScalar | object>;

/** Strict parsed object shape accepted before field-by-field validation. */
interface RawModelPayload {
    concepts?: ExtractionRawValue;
    Concepts?: ExtractionRawValue;
    edges?: ExtractionRawValue;
    Edges?: ExtractionRawValue;
}

interface RawConceptCandidate {
    name?: ExtractionRawValue;
    Name?: ExtractionRawValue;
    conceptType?: ExtractionRawValue;
    ConceptType?: ExtractionRawValue;
    description?: ExtractionRawValue;
    Description?: ExtractionRawValue;
    specification?: ExtractionRawValue;
    Specification?: ExtractionRawValue;
    synonyms?: ExtractionRawValue;
    Synonyms?: ExtractionRawValue;
    parentConceptName?: ExtractionRawValue;
    ParentConceptName?: ExtractionRawValue;
    confidence?: ExtractionRawValue;
    Confidence?: ExtractionRawValue;
    evidenceQuote?: ExtractionRawValue;
    EvidenceQuote?: ExtractionRawValue;
}

interface RawEdgeCandidate {
    sourceName?: ExtractionRawValue;
    SourceName?: ExtractionRawValue;
    sourceEntityName?: ExtractionRawValue;
    SourceEntityName?: ExtractionRawValue;
    sourceRecordId?: ExtractionRawValue;
    SourceRecordID?: ExtractionRawValue;
    edgeTypeName?: ExtractionRawValue;
    EdgeTypeName?: ExtractionRawValue;
    targetName?: ExtractionRawValue;
    TargetName?: ExtractionRawValue;
    targetEntityName?: ExtractionRawValue;
    TargetEntityName?: ExtractionRawValue;
    targetRecordId?: ExtractionRawValue;
    TargetRecordID?: ExtractionRawValue;
    weight?: ExtractionRawValue;
    Weight?: ExtractionRawValue;
    confidence?: ExtractionRawValue;
    Confidence?: ExtractionRawValue;
    description?: ExtractionRawValue;
    Description?: ExtractionRawValue;
    startMs?: ExtractionRawValue;
    StartMs?: ExtractionRawValue;
    endMs?: ExtractionRawValue;
    EndMs?: ExtractionRawValue;
    evidenceQuote?: ExtractionRawValue;
    EvidenceQuote?: ExtractionRawValue;
}

/**
 * Parses and validates raw untrusted model output (JSON string or parsed object).
 * Rejects malformed concepts/edges, strips document tags from `Synonyms`, validates
 * endpoint entity rules against `MJ: Graph Edge Type Endpoints`, and guarantees every
 * returned item will be persisted only as `'Proposed'`.
 */
export function ValidateModelExtractionOutput(
    rawOutput: ExtractionRawValue,
    context: ModelExtractionValidationContext,
): ValidatedModelExtractionOutput {
    const parsed = parsePayload(rawOutput);
    if (!parsed) {
        const empty = rawOutput == null || (typeof rawOutput === 'string' && rawOutput.trim().length === 0);
        return {
            Concepts: [],
            Edges: [],
            Rejected: [{ Kind: 'concept', Summary: 'payload', Reason: empty ? 'Empty model response' : 'Malformed JSON payload' }],
            PayloadParsed: false,
            EntryCount: 0,
            Notices: [],
        };
    }

    const rejected: RejectedExtractionEntry[] = [];
    const notices: string[] = [];
    const forbiddenTagSet = new Set(context.DocumentTags.map((t) => normalizeLabel(t)).filter((t) => t.length > 0));
    const existingByNormalizedName = buildExistingLookup(context.ExistingConcepts);
    const conceptTypeLookup = new Map(context.ConceptTypes.map((ct) => [normalizeLabel(ct.Name), ct]));
    const groundingByEntityAndID = buildGroundingLookup(context.GroundingTargets);
    const edgeRuleLookup = new Map(context.EdgeTypeRules.map((rule) => [normalizeEdgeType(rule.EdgeTypeName), rule]));

    const rawConcepts = pickArray(parsed.concepts, parsed.Concepts);
    const validatedConcepts: SynthesizedGraphConcept[] = [];
    const acceptedConceptNames = new Set<string>();

    for (const entry of rawConcepts) {
        const result = validateSingleConcept(entry, context, forbiddenTagSet, existingByNormalizedName, conceptTypeLookup, notices);
        if (typeof result === 'string') {
            rejected.push({ Kind: 'concept', Summary: summarizeRaw(entry), Reason: result });
            continue;
        }
        const key = normalizeLabel(result.Name);
        if (acceptedConceptNames.has(key)) {
            rejected.push({ Kind: 'concept', Summary: result.Name, Reason: 'Duplicate concept name in one response; the first entry was kept' });
            continue;
        }
        acceptedConceptNames.add(key);
        validatedConcepts.push(result);
    }

    const conceptsWithBoundParents = bindParentNames(validatedConcepts, existingByNormalizedName, acceptedConceptNames, notices);

    const rawEdges = pickArray(parsed.edges, parsed.Edges);
    const validatedEdges: SynthesizedGraphEdge[] = [];

    for (const entry of rawEdges) {
        const result = validateSingleEdge(
            entry,
            context,
            context.EdgeTypeRules.length > 0,
            edgeRuleLookup,
            acceptedConceptNames,
            existingByNormalizedName,
            groundingByEntityAndID,
            notices,
        );
        if (typeof result === 'string') {
            rejected.push({ Kind: 'edge', Summary: summarizeRaw(entry), Reason: result });
            continue;
        }
        validatedEdges.push(result);
    }

    // Finding 153: Align concept citations with any specific timed chunk targeted by its SourcedFrom edge.
    const sourcedChunkByConceptKey = new Map<string, string>();
    for (const edge of validatedEdges) {
        if (
            normalizeEdgeType(edge.EdgeTypeName) === 'sourcedfrom' &&
            normalizeLabel(edge.SourceEntityName) === normalizeLabel(GRAPH_CONCEPTS_ENTITY_NAME) &&
            normalizeLabel(edge.TargetEntityName) === 'mj: content item chunks'
        ) {
            const conceptName = stripConceptPrefix(edge.SourceRecordID);
            if (conceptName) {
                sourcedChunkByConceptKey.set(normalizeLabel(conceptName), edge.TargetRecordID);
            } else {
                sourcedChunkByConceptKey.set(normalizeLabel(edge.SourceRecordID), edge.TargetRecordID);
            }
        }
    }
    const conceptsWithResolvedCitations = conceptsWithBoundParents.map((concept) => {
        if (concept.Citations.length === 0) {
            return concept;
        }
        const targetChunkID =
            sourcedChunkByConceptKey.get(normalizeLabel(concept.Name)) ??
            (concept.ExistingConceptID ? sourcedChunkByConceptKey.get(normalizeLabel(concept.ExistingConceptID)) : undefined) ??
            concept.Citations[0].ChunkID;
        const resolvedEvidence = concept.Citations[0].Evidence
            ? resolveChunkRelativeEvidence(
                  concept.Citations[0].Evidence,
                  'MJ: Content Item Chunks',
                  targetChunkID,
                  context.MediaChunkRanges,
              )
            : undefined;
        if (targetChunkID === concept.Citations[0].ChunkID && resolvedEvidence === concept.Citations[0].Evidence) {
            return concept;
        }
        return {
            ...concept,
            Citations: [
                {
                    ...concept.Citations[0],
                    ChunkID: targetChunkID,
                    ...(resolvedEvidence ? { Evidence: resolvedEvidence } : {}),
                },
                ...concept.Citations.slice(1),
            ],
        };
    });
    const edgesWithEvidence = inheritConceptEvidence(
        validatedEdges,
        conceptsWithResolvedCitations,
        context.MediaChunkRanges,
    );

    return {
        Concepts: conceptsWithResolvedCitations,
        Edges: edgesWithEvidence,
        Rejected: rejected,
        PayloadParsed: true,
        EntryCount: rawConcepts.length + rawEdges.length,
        Notices: notices,
    };
}

/**
 * A `SourcedFrom` edge says "this concept came from this chunk", so the concept's own evidence is the edge's
 * evidence. When the model gave the edge no usable quote of its own, the concept's checked evidence is attached,
 * which is what lets the review queue show the passage a proposed concept rests on.
 */
function inheritConceptEvidence(
    edges: readonly SynthesizedGraphEdge[],
    concepts: readonly SynthesizedGraphConcept[],
    mediaChunkRanges?: readonly Pick<MediaChunkRange, 'ChunkID' | 'StartMs' | 'EndMs' | 'Text'>[],
): SynthesizedGraphEdge[] {
    const evidenceByConcept = new Map<string, ExtractionEvidence>();
    for (const concept of concepts) {
        const evidence = concept.Citations[0]?.Evidence;
        if (evidence) {
            evidenceByConcept.set(normalizeLabel(concept.Name), evidence);
            if (concept.ExistingConceptID) {
                evidenceByConcept.set(normalizeLabel(concept.ExistingConceptID), evidence);
            }
        }
    }
    if (evidenceByConcept.size === 0) {
        return [...edges];
    }
    return edges.map((edge) => {
        if (normalizeEdgeType(edge.EdgeTypeName) !== 'sourcedfrom' || hasOwnQuote(edge)) {
            return edge;
        }
        const conceptName = stripConceptPrefix(edge.SourceRecordID) ?? edge.SourceRecordID;
        const evidence = evidenceByConcept.get(normalizeLabel(conceptName));
        if (!evidence) {
            return edge;
        }
        const resolved = resolveChunkRelativeEvidence(evidence, edge.TargetEntityName, edge.TargetRecordID, mediaChunkRanges);
        return { ...edge, Attributes: EvidenceEdgeAttributes(resolved) };
    });
}

/**
 * When a combined multi-chunk audio/video transcript (`SectionTextIsChunkText: false`) produced
 * null offsets against the combined transcript, re-aligns the quote against the specific target
 * timed chunk's own `Text` (from `MediaChunkRanges`) so timed-media edges still carry permission-safe
 * chunk-relative `[StartOffset, EndOffset)` highlights.
 */
function resolveChunkRelativeEvidence(
    evidence: ExtractionEvidence,
    targetEntityName: string,
    targetRecordID: string | null | undefined,
    mediaChunkRanges?: readonly Pick<MediaChunkRange, 'ChunkID' | 'StartMs' | 'EndMs' | 'Text'>[],
): ExtractionEvidence {
    if (
        (evidence.StartOffset != null && evidence.EndOffset != null) ||
        evidence.Status === 'NotFound' ||
        evidence.Status === 'NotProvided' ||
        !evidence.Quote ||
        !targetRecordID ||
        !mediaChunkRanges ||
        mediaChunkRanges.length === 0 ||
        normalizeLabel(targetEntityName) !== 'mj: content item chunks'
    ) {
        return evidence;
    }
    const targetNorm = normalizeLabel(targetRecordID);
    const range = mediaChunkRanges.find((r) => normalizeLabel(r.ChunkID) === targetNorm && typeof r.Text === 'string' && r.Text.length > 0);
    if (!range?.Text) {
        return evidence;
    }
    const aligned = AlignEvidenceQuote(evidence.Quote, range.Text, true);
    return aligned.StartOffset != null && aligned.EndOffset != null ? aligned : evidence;
}

function hasOwnQuote(edge: SynthesizedGraphEdge): boolean {
    if (typeof edge.EvidenceQuote === 'string' && edge.EvidenceQuote.trim().length > 0) {
        return true;
    }
    const evidence = edge.Attributes?.[EDGE_EVIDENCE_ATTRIBUTE_KEY];
    return IsExtractionEvidence(evidence) && Boolean(evidence.Quote);
}

/**
 * Narrows a value read from an edge's `Attributes` bag to {@link ExtractionEvidence}. The parameter is `unknown`
 * because `SynthesizedGraphEdge.Attributes` is declared `Record<string, unknown>`; this guard is the narrowing.
 */
export function IsExtractionEvidence(value: unknown): value is ExtractionEvidence {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const status: ExtractionRawValue = (value as { Status?: ExtractionRawValue }).Status;
    return typeof status === 'string' && status in DEFAULT_CONFIDENCE_BY_EVIDENCE;
}

/**
 * Finding 104: a parent name from the model may name only an existing concept offered for this section
 * (`ExistingConcepts`, which holds only what every reader of the section may read) or a concept in the
 * same answer. Anything else is dropped with a notice, so a document cannot attach its concept to one
 * its readers cannot see. A parent naming an offered concept is set to that concept's stored name.
 */
function bindParentNames(
    concepts: readonly SynthesizedGraphConcept[],
    existingLookup: ReadonlyMap<string, ExistingConceptValidationRef>,
    answerConceptNames: ReadonlySet<string>,
    notices: string[],
): SynthesizedGraphConcept[] {
    return concepts.map((concept) => {
        if (!concept.ParentConceptName) {
            return concept;
        }
        const key = normalizeLabel(concept.ParentConceptName);
        const offered = existingLookup.get(key);
        if (offered) {
            return normalizeLabel(offered.Name) === normalizeLabel(concept.Name) ? { ...concept, ParentConceptName: null } : { ...concept, ParentConceptName: offered.Name };
        }
        if (answerConceptNames.has(key)) {
            return concept;
        }
        notices.push(`Concept '${concept.Name}': parent '${clip(concept.ParentConceptName)}' is neither an offered concept nor in this answer; no parent recorded`);
        return { ...concept, ParentConceptName: null };
    });
}

/**
 * Extracts a plain JSON object from untrusted model output, unwrapping optional markdown fences
 * and any leading/trailing non-JSON reasoning text (for example thinking-token preambles).
 * Returns `null` when no valid plain JSON object is present.
 */
export function ParseModelJSONObject(rawOutput: ExtractionRawValue): ExtractionRawRecord | null {
    if (rawOutput == null) {
        return null;
    }
    if (typeof rawOutput === 'string') {
        const trimmed = rawOutput.trim();
        if (trimmed.length === 0) {
            return null;
        }
        const unwrapped = stripCodeFence(trimmed);
        const directParsed = unwrapped.length > 0 ? SafeJSONParse<ExtractionRawValue>(unwrapped) : null;
        if (directParsed !== null && directParsed !== undefined) {
            return isPlainObject(directParsed) ? directParsed : null;
        }
        return extractEmbeddedJsonObject(trimmed);
    }
    return isPlainObject(rawOutput) ? (rawOutput as ExtractionRawRecord) : null;
}

function parsePayload(rawOutput: ExtractionRawValue): RawModelPayload | null {
    return ParseModelJSONObject(rawOutput) as RawModelPayload | null;
}

function extractEmbeddedJsonObject(text: string): ExtractionRawRecord | null {
    let cursor = 0;
    while (cursor < text.length) {
        const start = text.indexOf('{', cursor);
        if (start < 0) {
            return null;
        }
        const end = findBalancedJsonObjectEnd(text, start);
        if (end > start) {
            const parsed = SafeJSONParse<ExtractionRawValue>(text.slice(start, end + 1));
            if (isPlainObject(parsed)) {
                return parsed;
            }
        }
        cursor = start + 1;
    }
    return null;
}

function findBalancedJsonObjectEnd(text: string, startIndex: number): number {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startIndex; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
        } else if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }
    return -1;
}

/** Extracts JSON body from an optional markdown fence without ReDoS-prone regexes. */
function stripCodeFence(text: string): string {
    if (!text.startsWith('```')) {
        return text;
    }
    const firstNewline = text.indexOf('\n');
    const lastFence = text.lastIndexOf('```');
    if (firstNewline === -1 || lastFence <= firstNewline) {
        return text;
    }
    return text.slice(firstNewline + 1, lastFence).trim();
}

function validateSingleConcept(
    raw: ExtractionRawValue,
    context: ModelExtractionValidationContext,
    forbiddenTagSet: ReadonlySet<string>,
    existingLookup: ReadonlyMap<string, ExistingConceptValidationRef>,
    conceptTypeLookup: ReadonlyMap<string, Pick<GraphConceptTypeDescriptor, 'ID' | 'Name' | 'Rank'>>,
    notices: string[],
): SynthesizedGraphConcept | string {
    if (!isPlainObject(raw)) {
        return 'Concept entry is not an object';
    }
    const item = raw as RawConceptCandidate;
    const rawName = readString(item.name ?? item.Name);
    if (!rawName) {
        return 'Concept entry is missing a non-empty name';
    }
    if (rawName.length > MAX_CONCEPT_NAME_LENGTH) {
        return `Concept name is ${rawName.length} characters; the limit is ${MAX_CONCEPT_NAME_LENGTH}`;
    }

    const existing = existingLookup.get(normalizeLabel(rawName));
    const requestedType = readString(item.conceptType ?? item.ConceptType) ?? 'Term';
    const matchedType = conceptTypeLookup.get(normalizeLabel(requestedType));
    const fallbackTermType = conceptTypeLookup.get('term');
    if (conceptTypeLookup.size > 0 && !matchedType && !fallbackTermType) {
        return `Unknown concept type '${clip(requestedType)}'`;
    }
    if (!existing && conceptTypeLookup.size > 0 && !matchedType && fallbackTermType) {
        notices.push(`Concept '${rawName}': unknown concept type '${clip(requestedType)}' recorded as '${fallbackTermType.Name}'`);
    }

    const rawDescription = readString(item.description ?? item.Description);
    if (rawDescription && rawDescription.length > MAX_CONCEPT_TEXT_LENGTH) {
        return `Concept description is ${rawDescription.length} characters; the limit is ${MAX_CONCEPT_TEXT_LENGTH}`;
    }
    const rawSpecification = readString(item.specification ?? item.Specification);
    if (rawSpecification && rawSpecification.length > MAX_CONCEPT_TEXT_LENGTH) {
        return `Concept specification is ${rawSpecification.length} characters; the limit is ${MAX_CONCEPT_TEXT_LENGTH}`;
    }
    const rawParentName = readString(item.parentConceptName ?? item.ParentConceptName);
    if (rawParentName && rawParentName.length > MAX_CONCEPT_NAME_LENGTH) {
        return `Parent concept name is ${rawParentName.length} characters; the limit is ${MAX_CONCEPT_NAME_LENGTH}`;
    }

    const resolvedConceptType = existing
        ? existing.ConceptType
        : matchedType
          ? matchedType.Name
          : fallbackTermType
            ? fallbackTermType.Name
            : requestedType;
    const resolvedConceptTypeID =
        (existing ? conceptTypeLookup.get(normalizeLabel(existing.ConceptType))?.ID : undefined) ??
        matchedType?.ID ??
        fallbackTermType?.ID ??
        null;

    const description = rawDescription ?? rawName;
    const specification = rawSpecification ?? description;
    const synonyms = sanitizeSynonyms(
        item.synonyms ?? item.Synonyms,
        existing?.Synonyms ?? [],
        rawName,
        forbiddenTagSet,
        notices,
    );
    const canonicalName = existing ? existing.Name : rawName;
    const parentConceptName =
        rawParentName && normalizeLabel(rawParentName) !== normalizeLabel(canonicalName)
            ? rawParentName
            : null;
    const evidence = checkEvidence(item.evidenceQuote ?? item.EvidenceQuote, context, `Concept '${rawName}'`, notices);
    if (evidence && evidence.Status === 'NotFound' && context.RejectUngroundedEvidence) {
        return ungroundedRejectionReason(evidence);
    }
    const confidence = resolveConfidence(item.confidence ?? item.Confidence, evidence);

    return {
        ...(existing ? { ExistingConceptID: existing.ConceptID, ExistingStatus: existing.Status } : {}),
        Name: existing ? existing.Name : rawName,
        ConceptType: resolvedConceptType,
        ...(resolvedConceptTypeID ? { ConceptTypeID: resolvedConceptTypeID } : {}),
        Description: description,
        Specification: specification,
        Synonyms: synonyms,
        ParentConceptName: parentConceptName,
        AuthorityTier: context.AuthorityTier,
        ...(context.AuthorityTierID ? { AuthorityTierID: context.AuthorityTierID } : {}),
        Confidence: confidence,
        Citations: [
            {
                ChunkID: context.SectionID,
                ContentItemID: context.ContentItemID,
                HeadingPath: context.HeadingPath,
                AuthorityTier: context.AuthorityTier,
                Excerpt: citationExcerpt(evidence, description),
                ...(evidence ? { Evidence: evidence } : {}),
            },
        ],
        ...(evidence?.Quote ? { EvidenceQuote: evidence.Quote } : {}),
    };
}

/**
 * Locates the entry's evidence quote in the section text. Returns `undefined` when the caller supplied no
 * section text (evidence checking is off), so output stays identical to earlier versions for such callers.
 */
function checkEvidence(
    rawQuote: ExtractionRawValue,
    context: ModelExtractionValidationContext,
    label: string,
    notices: string[],
): ExtractionEvidence | undefined {
    if (context.SectionText === undefined) {
        return undefined;
    }
    let quote = readString(rawQuote);
    if (quote && quote.length > MAX_EVIDENCE_QUOTE_LENGTH) {
        notices.push(`${label}: evidence quote is ${quote.length} characters (limit ${MAX_EVIDENCE_QUOTE_LENGTH}); it was ignored`);
        quote = null;
    }
    const cacheKey = quote ?? '';
    const cached = context.EvidenceCache?.get(cacheKey);
    const evidence = cached ?? AlignEvidenceQuote(quote, context.SectionText, context.SectionTextIsChunkText ?? true);
    if (!cached && context.EvidenceCache) {
        context.EvidenceCache.set(cacheKey, evidence);
    }
    if (evidence.Status === 'NotFound') {
        notices.push(`${label}: evidence quote '${clip(evidence.Quote ?? '')}' was not found in the section text`);
    }
    return evidence;
}

/** Rejection reason for an entry whose supplied evidence quote is not in the section text. */
function ungroundedRejectionReason(evidence: ExtractionEvidence): string {
    return `Evidence quote '${clip(evidence.Quote ?? '')}' was not found in the section text`;
}

/**
 * The model's confidence when valid, otherwise a default set by how well its evidence was located; an
 * extraction whose quote was not found never keeps more than {@link UNGROUNDED_EVIDENCE_CONFIDENCE_CEILING}.
 */
function resolveConfidence(rawConfidence: ExtractionRawValue, evidence: ExtractionEvidence | undefined): number {
    const fallback = evidence ? DEFAULT_CONFIDENCE_BY_EVIDENCE[evidence.Status] : DEFAULT_EXTRACTION_CONFIDENCE;
    const confidence = clampUnitInterval(rawConfidence, fallback);
    return evidence?.Status === 'NotFound' ? Math.min(confidence, UNGROUNDED_EVIDENCE_CONFIDENCE_CEILING) : confidence;
}

/**
 * Short description recorded on a `SourcedFrom` edge. Uses the concept's own graph-level
 * description rather than verbatim chunk `SourceText` so source text retains the exact read
 * permissions of `MJ: Content Item Chunks` and never leaks through `MJ: Graph Edges`.
 */
function citationExcerpt(_evidence: ExtractionEvidence | undefined, description: string): string {
    return description.slice(0, CITATION_EXCERPT_LENGTH);
}

function validateSingleEdge(
    raw: ExtractionRawValue,
    context: ModelExtractionValidationContext,
    enforceEdgeRules: boolean,
    edgeRuleLookup: ReadonlyMap<string, GraphExtractionEdgeTypeRule>,
    acceptedConceptNames: ReadonlySet<string>,
    existingLookup: ReadonlyMap<string, ExistingConceptValidationRef>,
    groundingLookup: ReturnType<typeof buildGroundingLookup>,
    notices: string[],
): SynthesizedGraphEdge | string {
    if (!isPlainObject(raw)) {
        return 'Edge entry is not an object';
    }
    const item = raw as RawEdgeCandidate;
    const edgeTypeName = readString(item.edgeTypeName ?? item.EdgeTypeName);
    if (!edgeTypeName) {
        return 'Edge entry is missing edgeTypeName';
    }
    if (edgeTypeName.length > MAX_CONCEPT_NAME_LENGTH) {
        return `Edge type name is ${edgeTypeName.length} characters; the limit is ${MAX_CONCEPT_NAME_LENGTH}`;
    }
    const edgeDescription = readString(item.description ?? item.Description);
    if (edgeDescription && edgeDescription.length > MAX_CONCEPT_TEXT_LENGTH) {
        return `Edge description is ${edgeDescription.length} characters; the limit is ${MAX_CONCEPT_TEXT_LENGTH}`;
    }

    const rule = edgeRuleLookup.get(normalizeEdgeType(edgeTypeName));
    if (enforceEdgeRules && !rule) {
        return `Edge type '${clip(edgeTypeName)}' does not exist in graph edge catalog`;
    }

    const edgeTimeRange = readOptionalTimeRange(item.startMs ?? item.StartMs, item.endMs ?? item.EndMs);
    const sourceEndpoint = resolveEdgeEndpoint(
        item.sourceEntityName ?? item.SourceEntityName,
        item.sourceName ?? item.SourceName,
        item.sourceRecordId ?? item.SourceRecordID,
        context,
        acceptedConceptNames,
        existingLookup,
        groundingLookup,
        edgeTimeRange,
        edgeTypeName,
        notices,
    );
    if (typeof sourceEndpoint === 'string') {
        return `Invalid source endpoint on '${edgeTypeName}': ${sourceEndpoint}`;
    }

    const targetEndpoint = resolveEdgeEndpoint(
        item.targetEntityName ?? item.TargetEntityName,
        item.targetName ?? item.TargetName,
        item.targetRecordId ?? item.TargetRecordID,
        context,
        acceptedConceptNames,
        existingLookup,
        groundingLookup,
        edgeTimeRange,
        edgeTypeName,
        notices,
    );
    if (typeof targetEndpoint === 'string') {
        return `Invalid target endpoint on '${edgeTypeName}': ${targetEndpoint}`;
    }

    if (
        sourceEndpoint.EntityName === targetEndpoint.EntityName &&
        normalizeLabel(sourceEndpoint.RecordID) === normalizeLabel(targetEndpoint.RecordID)
    ) {
        return `Self-loop edge on '${sourceEndpoint.RecordID}' is not permitted`;
    }

    if (rule) {
        if (!entityAllowedInEndpointList(rule.AllowedSources, sourceEndpoint.EntityName)) {
            return `'${sourceEndpoint.EntityName}' is not an allowed Source for '${rule.EdgeTypeName}'`;
        }
        if (!entityAllowedInEndpointList(rule.AllowedTargets, targetEndpoint.EntityName)) {
            return `'${targetEndpoint.EntityName}' is not an allowed Target for '${rule.EdgeTypeName}'`;
        }
    }

    const rawEvidence = checkEvidence(item.evidenceQuote ?? item.EvidenceQuote, context, `Edge '${edgeTypeName}'`, notices);
    if (rawEvidence && rawEvidence.Status === 'NotFound' && context.RejectUngroundedEvidence) {
        return ungroundedRejectionReason(rawEvidence);
    }
    const evidence = rawEvidence
        ? resolveChunkRelativeEvidence(rawEvidence, targetEndpoint.EntityName, targetEndpoint.RecordID, context.MediaChunkRanges)
        : undefined;

    return {
        EdgeTypeName: rule ? rule.EdgeTypeName : edgeTypeName,
        SourceEntityName: sourceEndpoint.EntityName,
        SourceRecordID: sourceEndpoint.RecordID,
        TargetEntityName: targetEndpoint.EntityName,
        TargetRecordID: targetEndpoint.RecordID,
        Weight: clampUnitInterval(item.weight ?? item.Weight, DEFAULT_EXTRACTION_EDGE_WEIGHT),
        Confidence: resolveConfidence(item.confidence ?? item.Confidence, evidence),
        Origin: 'Inferred',
        Description: edgeDescription ?? `${sourceEndpoint.DisplayName} ${edgeTypeName} ${targetEndpoint.DisplayName}`,
        ...(evidence ? { Attributes: EvidenceEdgeAttributes(evidence) } : {}),
        ...(evidence?.Quote ? { EvidenceQuote: evidence.Quote } : {}),
    };
}

/**
 * Permission-safe evidence locator persisted in `MJ: Graph Edges.Attributes.Evidence`.
 * Deliberately omits verbatim `SourceText` and `Quote` so source text retains the exact read
 * permissions of `MJ: Content Item Chunks`: readers resolve the passage by loading the cited
 * chunk under their own permissions and slicing `[StartOffset, EndOffset)`.
 * For combined multi-chunk audio/video transcripts (`SectionTextIsChunkText: false`), chunk-relative
 * offsets are resolved against each target timed chunk's `MediaChunkRanges[].Text` when available;
 * offsets stay `null` only if the quote spans across chunk boundaries or has no per-chunk text.
 */
export interface StoredEdgeEvidenceAttributes {
    readonly Status: ExtractionEvidence['Status'];
    readonly StartOffset: number | null;
    readonly EndOffset: number | null;
    readonly Coverage: number | null;
}

/** Key under which an edge's evidence is stored in `MJ: Graph Edges.Attributes`. */
export const EDGE_EVIDENCE_ATTRIBUTE_KEY = 'Evidence';

/**
 * The `Attributes` object recorded on a graph edge for its checked evidence: `{ "Evidence": { ... } }`.
 * Persists only non-text grounding locators (`Status`, `StartOffset`, `EndOffset`, `Coverage`) —
 * never verbatim `SourceText` or `Quote`.
 */
export function EvidenceEdgeAttributes(evidence: ExtractionEvidence): Record<string, StoredEdgeEvidenceAttributes> {
    return {
        [EDGE_EVIDENCE_ATTRIBUTE_KEY]: {
            Status: evidence.Status,
            StartOffset: evidence.StartOffset,
            EndOffset: evidence.EndOffset,
            Coverage: evidence.Coverage,
        },
    };
}

interface ResolvedEndpoint {
    readonly EntityName: string;
    readonly RecordID: string;
    readonly DisplayName: string;
}

function resolveEdgeEndpoint(
    rawEntityName: ExtractionRawValue,
    rawName: ExtractionRawValue,
    rawRecordID: ExtractionRawValue,
    context: ModelExtractionValidationContext,
    acceptedConceptNames: ReadonlySet<string>,
    existingLookup: ReadonlyMap<string, ExistingConceptValidationRef>,
    groundingLookup: ReturnType<typeof buildGroundingLookup>,
    edgeTimeRange: { StartMs: number | null; EndMs: number | null } | null = null,
    edgeTypeName = 'edge',
    notices: string[] = [],
): ResolvedEndpoint | string {
    const entityName = readString(rawEntityName) ?? GRAPH_CONCEPTS_ENTITY_NAME;
    const displayName = readString(rawName);
    const recordID = readString(rawRecordID);
    for (const [label, value] of [['entity name', entityName], ['name', displayName], ['record ID', recordID]] as const) {
        if (value && value.length > MAX_CONCEPT_NAME_LENGTH) {
            return `Endpoint ${label} is ${value.length} characters; the limit is ${MAX_CONCEPT_NAME_LENGTH}`;
        }
    }

    if (normalizeLabel(entityName) === normalizeLabel(GRAPH_CONCEPTS_ENTITY_NAME)) {
        const candidateName = displayName ?? stripConceptPrefix(recordID);
        if (!candidateName) {
            // Also allow matching by existingConceptID when recordID is directly the ConceptID UUID
            if (recordID) {
                for (const existing of existingLookup.values()) {
                    if (normalizeLabel(existing.ConceptID) === normalizeLabel(recordID)) {
                        return {
                            EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                            RecordID: existing.ConceptID,
                            DisplayName: existing.Name,
                        };
                    }
                }
            }
            return 'Missing concept endpoint name';
        }
        const key = normalizeLabel(candidateName);
        const existing = existingLookup.get(key);
        if (existing) {
            return {
                EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                RecordID: existing.ConceptID,
                DisplayName: existing.Name,
            };
        }
        if (!acceptedConceptNames.has(key)) {
            return `Referenced concept '${candidateName}' was not extracted or found in graph`;
        }
        return {
            EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
            RecordID: `concept:${candidateName}`,
            DisplayName: candidateName,
        };
    }

    // Provenance endpoints matching the active section chunk, any collapsed timed chunk in
    // AllowedChunkIDs/MediaChunkRanges (Finding 153), or the owning content item.
    const sectionAlias = normalizeLabel(context.SectionAlias ?? EXTRACTION_SECTION_ALIAS);
    if (normalizeLabel(entityName) === 'mj: content item chunks') {
        const allowedChunkByNorm = buildAllowedChunkLookup(context);
        const candidateRaw = recordID ?? displayName;
        if (candidateRaw) {
            const stripped = stripChunkPrefix(candidateRaw);
            const matchedAllowed =
                allowedChunkByNorm.get(normalizeLabel(candidateRaw)) ??
                (stripped ? allowedChunkByNorm.get(normalizeLabel(stripped)) : undefined);
            if (matchedAllowed) {
                return {
                    EntityName: 'MJ: Content Item Chunks',
                    RecordID: matchedAllowed,
                    DisplayName: displayName ?? matchedAllowed,
                };
            }
        }
        const sectionPrefixed = `section:${normalizeLabel(context.SectionID)}`;
        const matchesSection =
            (recordID &&
                (normalizeLabel(recordID) === normalizeLabel(context.SectionID) ||
                    normalizeLabel(recordID) === sectionAlias ||
                    normalizeLabel(recordID) === sectionPrefixed)) ||
            (!recordID && displayName && normalizeLabel(displayName) === sectionAlias);
        if (matchesSection) {
            const timedChunkID = resolveChunkIDByTimeRange(context.MediaChunkRanges, edgeTimeRange);
            if (!timedChunkID && context.MediaChunkRanges && context.MediaChunkRanges.length > 1) {
                const lastAlias = `${EXTRACTION_TIMED_CHUNK_ALIAS_PREFIX}${context.MediaChunkRanges.length - 1}`;
                const reason = edgeTimeRange
                    ? `time range [${edgeTimeRange.StartMs ?? '?'}ms-${edgeTimeRange.EndMs ?? '?'}ms] did not match any of ${context.MediaChunkRanges.length} timed chunks`
                    : `omitted chunk alias (${EXTRACTION_TIMED_CHUNK_ALIAS_PREFIX}0..${lastAlias}) and startMs/endMs on a ${context.MediaChunkRanges.length}-chunk recording`;
                const warning = `Edge '${edgeTypeName}': defaulted to first chunk '${context.SectionID}' because target ${reason}`;
                notices.push(warning);
                LogStatus(`[ModelExtractionOutputValidator] ${warning}`);
            }
            const resolvedChunkID = timedChunkID ?? context.SectionID;
            return {
                EntityName: 'MJ: Content Item Chunks',
                RecordID: resolvedChunkID,
                DisplayName: displayName ?? resolvedChunkID,
            };
        }
    }
    const contentItemAlias = normalizeLabel(context.ContentItemAlias ?? EXTRACTION_CONTENT_ITEM_ALIAS);
    if (
        normalizeLabel(entityName) === 'mj: content items' &&
        ((recordID &&
            (normalizeLabel(recordID) === normalizeLabel(context.ContentItemID) ||
                normalizeLabel(recordID) === contentItemAlias)) ||
            (!recordID && displayName && normalizeLabel(displayName) === contentItemAlias))
    ) {
        return {
            EntityName: 'MJ: Content Items',
            RecordID: context.ContentItemID,
            DisplayName: displayName ?? context.ContentItemID,
        };
    }

    // Artifact endpoint (Entity, Query, Action, AI Skill, etc.)
    const byID = recordID ? groundingLookup.ByEntityAndID.get(`${normalizeLabel(entityName)}::${normalizeLabel(recordID)}`) : undefined;
    const byName = displayName ? groundingLookup.ByEntityAndName.get(`${normalizeLabel(entityName)}::${normalizeLabel(displayName)}`) : undefined;
    const target = byID ?? byName;
    if (!target) {
        return `Artifact '${entityName}' ('${recordID ?? displayName ?? 'unknown'}') is not in grounding targets`;
    }
    return {
        EntityName: target.EntityName,
        RecordID: target.RecordID,
        DisplayName: target.Name,
    };
}

/**
 * True when `entityName` may sit at this end of an edge. An empty list means the edge type has no
 * `MJ: Graph Edge Type Endpoints` rows for that side, which leaves it unrestricted, exactly as
 * `GraphEdgeEndpointAllows` (MJCoreEntities `GraphEngine`) and `MJGraphEdgeEntityServer` judge it on save.
 */
function entityAllowedInEndpointList(allowed: readonly string[], entityName: string): boolean {
    if (allowed.length === 0) {
        return true;
    }
    const target = normalizeLabel(entityName);
    return allowed.some((candidate) => normalizeLabel(candidate) === target);
}

function sanitizeSynonyms(
    rawSynonyms: ExtractionRawValue,
    existingSynonyms: readonly string[],
    conceptName: string,
    forbiddenTagSet: ReadonlySet<string>,
    notices: string[],
): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const canonicalKey = normalizeLabel(conceptName);
    let overLength = 0;
    let overCount = 0;

    const pushIfAllowed = (candidate: string): void => {
        const trimmed = candidate.trim();
        const key = normalizeLabel(trimmed);
        if (trimmed.length === 0 || key === canonicalKey || forbiddenTagSet.has(key) || seen.has(key)) {
            return;
        }
        if (trimmed.length > MAX_CONCEPT_NAME_LENGTH) {
            overLength++;
            return;
        }
        if (out.length >= MAX_SYNONYMS_PER_CONCEPT) {
            overCount++;
            return;
        }
        seen.add(key);
        out.push(trimmed);
    };

    for (const existing of existingSynonyms) {
        pushIfAllowed(existing);
    }

    if (Array.isArray(rawSynonyms)) {
        for (const entry of rawSynonyms) {
            if (typeof entry === 'string') {
                pushIfAllowed(entry);
            }
        }
    }

    if (overLength > 0) {
        notices.push(`Concept '${conceptName}': dropped ${overLength} synonym(s) longer than ${MAX_CONCEPT_NAME_LENGTH} characters`);
    }
    if (overCount > 0) {
        notices.push(`Concept '${conceptName}': dropped ${overCount} synonym(s) beyond the limit of ${MAX_SYNONYMS_PER_CONCEPT}`);
    }
    return out;
}

function buildExistingLookup(
    existingConcepts: readonly ExistingConceptValidationRef[],
): Map<string, ExistingConceptValidationRef> {
    const map = new Map<string, ExistingConceptValidationRef>();
    for (const concept of existingConcepts) {
        map.set(normalizeLabel(concept.Name), concept);
        for (const syn of concept.Synonyms ?? []) {
            const key = normalizeLabel(syn);
            if (!map.has(key)) {
                map.set(key, concept);
            }
        }
    }
    return map;
}

function buildGroundingLookup(targets: readonly GroundingTargetValidationRef[]): {
    ByEntityAndID: Map<string, GroundingTargetValidationRef>;
    ByEntityAndName: Map<string, GroundingTargetValidationRef>;
} {
    const byID = new Map<string, GroundingTargetValidationRef>();
    const byName = new Map<string, GroundingTargetValidationRef>();
    for (const t of targets) {
        byID.set(`${normalizeLabel(t.EntityName)}::${normalizeLabel(t.RecordID)}`, t);
        byName.set(`${normalizeLabel(t.EntityName)}::${normalizeLabel(t.Name)}`, t);
    }
    return { ByEntityAndID: byID, ByEntityAndName: byName };
}

function stripConceptPrefix(id: string | null): string | null {
    if (!id) {
        return null;
    }
    if (id.startsWith('concept:')) {
        const sliced = id.slice('concept:'.length).trim();
        return sliced.length > 0 ? sliced : null;
    }
    return null;
}

function stripChunkPrefix(id: string): string | null {
    const lower = id.trim().toLowerCase();
    if (lower.startsWith('chunk:')) {
        const sliced = id.trim().slice('chunk:'.length).trim();
        return sliced.length > 0 ? sliced : null;
    }
    return null;
}

function buildAllowedChunkLookup(context: ModelExtractionValidationContext): Map<string, string> {
    const map = new Map<string, string>();
    if (context.ChunkAliasToID) {
        for (const [alias, id] of Object.entries(context.ChunkAliasToID)) {
            const trimmedAlias = alias.trim();
            const trimmedID = id.trim();
            if (trimmedAlias.length > 0 && trimmedID.length > 0) {
                map.set(normalizeLabel(trimmedAlias), trimmedID);
            }
        }
    }
    for (const id of context.AllowedChunkIDs ?? []) {
        const trimmed = id.trim();
        if (trimmed.length > 0 && !map.has(normalizeLabel(trimmed))) {
            map.set(normalizeLabel(trimmed), trimmed);
        }
    }
    const ranges = context.MediaChunkRanges ?? [];
    for (let idx = 0; idx < ranges.length; idx++) {
        const trimmed = ranges[idx].ChunkID.trim();
        if (trimmed.length === 0) {
            continue;
        }
        const opaqueAlias = `${EXTRACTION_TIMED_CHUNK_ALIAS_PREFIX}${idx}`;
        if (!map.has(opaqueAlias)) {
            map.set(opaqueAlias, trimmed);
        }
        if (!map.has(normalizeLabel(trimmed))) {
            map.set(normalizeLabel(trimmed), trimmed);
        }
    }
    return map;
}

function readOptionalTimeRange(
    rawStart: ExtractionRawValue,
    rawEnd: ExtractionRawValue,
): { StartMs: number | null; EndMs: number | null } | null {
    const startMs = typeof rawStart === 'number' && Number.isFinite(rawStart) ? rawStart : null;
    const endMs = typeof rawEnd === 'number' && Number.isFinite(rawEnd) ? rawEnd : null;
    return startMs !== null || endMs !== null ? { StartMs: startMs, EndMs: endMs } : null;
}

function resolveChunkIDByTimeRange(
    ranges: readonly Pick<MediaChunkRange, 'ChunkID' | 'StartMs' | 'EndMs'>[] | undefined,
    edgeRange: { StartMs: number | null; EndMs: number | null } | null,
): string | null {
    if (!ranges || ranges.length === 0 || !edgeRange) {
        return null;
    }
    const targetMs = edgeRange.StartMs ?? edgeRange.EndMs;
    if (targetMs === null) {
        return null;
    }
    const matched = ranges.find((r) => {
        const start = r.StartMs ?? 0;
        const end = r.EndMs ?? Number.POSITIVE_INFINITY;
        return targetMs >= start && targetMs < end;
    });
    return matched?.ChunkID ?? null;
}

function pickArray(primary: ExtractionRawValue, secondary: ExtractionRawValue): ExtractionRawValue[] {
    if (Array.isArray(primary)) {
        return primary as ExtractionRawValue[];
    }
    if (Array.isArray(secondary)) {
        return secondary as ExtractionRawValue[];
    }
    return [];
}

/** Trimmed string value, or `null` for a non-string or blank value. Never truncates (finding 96). */
function readString(val: ExtractionRawValue): string | null {
    if (typeof val !== 'string') {
        return null;
    }
    const trimmed = val.trim();
    return trimmed.length === 0 ? null : trimmed;
}

/** Shortens untrusted text quoted inside a rejection or notice message so a log line stays readable. */
function clip(text: string): string {
    const LOG_QUOTE_LENGTH = 80; // Enough to identify the value in a log line
    return text.length > LOG_QUOTE_LENGTH ? `${text.slice(0, LOG_QUOTE_LENGTH)}…` : text;
}

function clampUnitInterval(val: ExtractionRawValue, fallback: number): number {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
        return fallback;
    }
    if (val < 0) {
        return 0;
    }
    if (val > 1) {
        return 1;
    }
    return Number(val.toFixed(4));
}

function normalizeLabel(value: string): string {
    return value.trim().toLowerCase();
}

function normalizeEdgeType(value: string): string {
    return value.trim().toLowerCase().replace(/\s+/g, '');
}

function isPlainObject(val: ExtractionRawValue): val is ExtractionRawRecord {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function summarizeRaw(val: ExtractionRawValue): string {
    if (!isPlainObject(val)) {
        return String(val);
    }
    const name = val.name ?? val.Name ?? val.edgeTypeName ?? val.EdgeTypeName;
    return typeof name === 'string' && name.trim().length > 0 ? name.trim() : 'unnamed';
}
