/**
 * @fileoverview Strict, typed parser and validator for untrusted model JSON output emitted during
 * `GraphStage` extraction. Enforces prompt-injection resistance (`status='Proposed'` invariant),
 * filters document tags from `Synonyms` (D56), and rejects edges violating `MJ: Graph Edge Type Endpoints`.
 *
 * @module @memberjunction/content-pipeline
 */

import { SafeJSONParse } from '@memberjunction/global';
import {
    GraphConceptTypeDescriptor,
    GraphExtractionEdgeTypeRule,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';

/** Entity name constant for Graph Concepts endpoints. */
export const GRAPH_CONCEPTS_ENTITY_NAME = 'MJ: Graph Concepts';

/** Opaque stable alias representing the active section chunk inside model extraction prompts. */
export const EXTRACTION_SECTION_ALIAS = 'section:current';

/** Opaque stable alias representing the owning content item inside model extraction prompts. */
export const EXTRACTION_CONTENT_ITEM_ALIAS = 'item:current';

/** Maximum characters accepted for an extracted concept name to bound prompt-injected payloads. */
const MAX_CONCEPT_NAME_LENGTH = 250; // Bounded to match GraphConcept.Name column width and reject text dumps

/** Maximum characters accepted for a description or specification string. */
const MAX_CONCEPT_TEXT_LENGTH = 8000; // Bounds pathological LLM outputs without truncating multi-rule specs

/** Default confidence assigned when the model omits a valid [0, 1] confidence score. */
const DEFAULT_EXTRACTION_CONFIDENCE = 0.7; // Neutral moderate confidence for unranked model outputs

/** Default edge weight assigned when the model omits a valid [0, 1] weight. */
const DEFAULT_EXTRACTION_EDGE_WEIGHT = 0.75; // Default directional strength below human-declared 1.0

/** Maximum synonym count retained per concept to avoid synonym list flooding. */
const MAX_SYNONYMS_PER_CONCEPT = 25; // Caps redundant aliases per concept row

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
    readonly HeadingPath: string | null;
    readonly AuthorityTier: SynthesizedGraphConcept['AuthorityTier'];
    readonly AuthorityTierID: string | null;
    /** Document tags treated strictly as weak hints — never permitted inside any concept's `Synonyms`. */
    readonly DocumentTags: readonly string[];
    readonly ExistingConcepts: readonly ExistingConceptValidationRef[];
    readonly ConceptTypes: readonly Pick<GraphConceptTypeDescriptor, 'ID' | 'Name' | 'Rank'>[];
    readonly GroundingTargets: readonly GroundingTargetValidationRef[];
    readonly EdgeTypeRules: readonly GraphExtractionEdgeTypeRule[];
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
        return {
            Concepts: [],
            Edges: [],
            Rejected: rawOutput == null ? [] : [{ Kind: 'concept', Summary: 'payload', Reason: 'Malformed JSON payload' }],
        };
    }

    const rejected: RejectedExtractionEntry[] = [];
    const forbiddenTagSet = new Set(context.DocumentTags.map((t) => normalizeLabel(t)).filter((t) => t.length > 0));
    const existingByNormalizedName = buildExistingLookup(context.ExistingConcepts);
    const conceptTypeLookup = new Map(context.ConceptTypes.map((ct) => [normalizeLabel(ct.Name), ct]));
    const groundingByEntityAndID = buildGroundingLookup(context.GroundingTargets);
    const edgeRuleLookup = new Map(context.EdgeTypeRules.map((rule) => [normalizeEdgeType(rule.EdgeTypeName), rule]));

    const rawConcepts = pickArray(parsed.concepts, parsed.Concepts);
    const validatedConcepts: SynthesizedGraphConcept[] = [];
    const acceptedConceptNames = new Set<string>();

    for (const entry of rawConcepts) {
        const result = validateSingleConcept(entry, context, forbiddenTagSet, existingByNormalizedName, conceptTypeLookup);
        if (typeof result === 'string') {
            rejected.push({ Kind: 'concept', Summary: summarizeRaw(entry), Reason: result });
            continue;
        }
        const key = normalizeLabel(result.Name);
        if (!acceptedConceptNames.has(key)) {
            acceptedConceptNames.add(key);
            validatedConcepts.push(result);
        }
    }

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
        );
        if (typeof result === 'string') {
            rejected.push({ Kind: 'edge', Summary: summarizeRaw(entry), Reason: result });
            continue;
        }
        validatedEdges.push(result);
    }

    return {
        Concepts: validatedConcepts,
        Edges: validatedEdges,
        Rejected: rejected,
    };
}

function parsePayload(rawOutput: ExtractionRawValue): RawModelPayload | null {
    if (typeof rawOutput === 'string') {
        const unwrapped = stripCodeFence(rawOutput.trim());
        if (unwrapped.length === 0) {
            return null;
        }
        const parsed = SafeJSONParse<ExtractionRawValue>(unwrapped);
        return isPlainObject(parsed) ? (parsed as RawModelPayload) : null;
    }
    return isPlainObject(rawOutput) ? (rawOutput as RawModelPayload) : null;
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
): SynthesizedGraphConcept | string {
    if (!isPlainObject(raw)) {
        return 'Concept entry is not an object';
    }
    const item = raw as RawConceptCandidate;
    const rawName = readBoundedString(item.name ?? item.Name, MAX_CONCEPT_NAME_LENGTH);
    if (!rawName) {
        return 'Concept entry is missing a non-empty name';
    }

    const existing = existingLookup.get(normalizeLabel(rawName));
    const requestedType = readBoundedString(item.conceptType ?? item.ConceptType, MAX_CONCEPT_NAME_LENGTH) ?? 'Term';
    const matchedType = conceptTypeLookup.get(normalizeLabel(requestedType));
    const fallbackTermType = conceptTypeLookup.get('term');
    if (conceptTypeLookup.size > 0 && !matchedType && !fallbackTermType) {
        return `Unknown concept type '${requestedType}'`;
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

    const description =
        readBoundedString(item.description ?? item.Description, MAX_CONCEPT_TEXT_LENGTH) ?? rawName;
    const specification =
        readBoundedString(item.specification ?? item.Specification, MAX_CONCEPT_TEXT_LENGTH) ?? description;
    const synonyms = sanitizeSynonyms(
        item.synonyms ?? item.Synonyms,
        existing?.Synonyms ?? [],
        rawName,
        forbiddenTagSet,
    );
    const rawParentName = readBoundedString(
        item.parentConceptName ?? item.ParentConceptName,
        MAX_CONCEPT_NAME_LENGTH,
    );
    const canonicalName = existing ? existing.Name : rawName;
    const parentConceptName =
        rawParentName && normalizeLabel(rawParentName) !== normalizeLabel(canonicalName)
            ? rawParentName
            : null;
    const confidence = clampUnitInterval(item.confidence ?? item.Confidence, DEFAULT_EXTRACTION_CONFIDENCE);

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
                Excerpt: description.slice(0, MAX_CONCEPT_NAME_LENGTH),
            },
        ],
    };
}

function validateSingleEdge(
    raw: ExtractionRawValue,
    context: ModelExtractionValidationContext,
    enforceEdgeRules: boolean,
    edgeRuleLookup: ReadonlyMap<string, GraphExtractionEdgeTypeRule>,
    acceptedConceptNames: ReadonlySet<string>,
    existingLookup: ReadonlyMap<string, ExistingConceptValidationRef>,
    groundingLookup: ReturnType<typeof buildGroundingLookup>,
): SynthesizedGraphEdge | string {
    if (!isPlainObject(raw)) {
        return 'Edge entry is not an object';
    }
    const item = raw as RawEdgeCandidate;
    const edgeTypeName = readBoundedString(item.edgeTypeName ?? item.EdgeTypeName, MAX_CONCEPT_NAME_LENGTH);
    if (!edgeTypeName) {
        return 'Edge entry is missing edgeTypeName';
    }

    const rule = edgeRuleLookup.get(normalizeEdgeType(edgeTypeName));
    if (enforceEdgeRules && !rule) {
        return `Edge type '${edgeTypeName}' does not exist in graph edge catalog`;
    }

    const sourceEndpoint = resolveEdgeEndpoint(
        item.sourceEntityName ?? item.SourceEntityName,
        item.sourceName ?? item.SourceName,
        item.sourceRecordId ?? item.SourceRecordID,
        context,
        acceptedConceptNames,
        existingLookup,
        groundingLookup,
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

    return {
        EdgeTypeName: rule ? rule.EdgeTypeName : edgeTypeName,
        SourceEntityName: sourceEndpoint.EntityName,
        SourceRecordID: sourceEndpoint.RecordID,
        TargetEntityName: targetEndpoint.EntityName,
        TargetRecordID: targetEndpoint.RecordID,
        Weight: clampUnitInterval(item.weight ?? item.Weight, DEFAULT_EXTRACTION_EDGE_WEIGHT),
        Confidence: clampUnitInterval(item.confidence ?? item.Confidence, DEFAULT_EXTRACTION_CONFIDENCE),
        Origin: 'Inferred',
        Description:
            readBoundedString(item.description ?? item.Description, MAX_CONCEPT_TEXT_LENGTH) ??
            `${sourceEndpoint.DisplayName} ${edgeTypeName} ${targetEndpoint.DisplayName}`,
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
): ResolvedEndpoint | string {
    const entityName = readBoundedString(rawEntityName, MAX_CONCEPT_NAME_LENGTH) ?? GRAPH_CONCEPTS_ENTITY_NAME;
    const displayName = readBoundedString(rawName, MAX_CONCEPT_NAME_LENGTH);
    const recordID = readBoundedString(rawRecordID, MAX_CONCEPT_NAME_LENGTH);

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

    // Provenance endpoints matching the active section chunk or owning content item (either raw ID or opaque prompt alias)
    const sectionAlias = normalizeLabel(context.SectionAlias ?? EXTRACTION_SECTION_ALIAS);
    if (
        normalizeLabel(entityName) === 'mj: content item chunks' &&
        ((recordID &&
            (normalizeLabel(recordID) === normalizeLabel(context.SectionID) ||
                normalizeLabel(recordID) === sectionAlias)) ||
            (!recordID && displayName && normalizeLabel(displayName) === sectionAlias))
    ) {
        return {
            EntityName: 'MJ: Content Item Chunks',
            RecordID: context.SectionID,
            DisplayName: displayName ?? context.SectionID,
        };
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

function entityAllowedInEndpointList(allowed: readonly string[], entityName: string): boolean {
    if (allowed.length === 0) {
        return false;
    }
    const target = normalizeLabel(entityName);
    return allowed.some((candidate) => normalizeLabel(candidate) === target);
}

function sanitizeSynonyms(
    rawSynonyms: ExtractionRawValue,
    existingSynonyms: readonly string[],
    conceptName: string,
    forbiddenTagSet: ReadonlySet<string>,
): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const canonicalKey = normalizeLabel(conceptName);

    const pushIfAllowed = (candidate: string): void => {
        const trimmed = candidate.trim();
        const key = normalizeLabel(trimmed);
        if (
            trimmed.length === 0 ||
            trimmed.length > MAX_CONCEPT_NAME_LENGTH ||
            key === canonicalKey ||
            forbiddenTagSet.has(key) ||
            seen.has(key) ||
            out.length >= MAX_SYNONYMS_PER_CONCEPT
        ) {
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

function pickArray(primary: ExtractionRawValue, secondary: ExtractionRawValue): ExtractionRawValue[] {
    if (Array.isArray(primary)) {
        return primary as ExtractionRawValue[];
    }
    if (Array.isArray(secondary)) {
        return secondary as ExtractionRawValue[];
    }
    return [];
}

function readBoundedString(val: ExtractionRawValue, maxLen: number): string | null {
    if (typeof val !== 'string') {
        return null;
    }
    const trimmed = val.trim();
    if (trimmed.length === 0) {
        return null;
    }
    return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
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
