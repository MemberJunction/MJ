/**
 * Rules the Vectors tab applies when it turns a model suggestion into real metadata.
 *
 * Three separate refusals live here, and they share a theme with `sensitive-fields.ts`: the
 * suggestion comes from a language model and the template stays hand-editable afterwards, so
 * anything that matters has to be a property of the code rather than of the prompt.
 *
 *   1. The Entity Document Type is resolved from the use case the user actually picked,
 *      instead of always writing a duplicate-detection document.
 *   2. The number of interpolated fields is bounded, because an unbounded list is how a
 *      template balloons and how columns nobody chose end up embedded.
 *   3. MemberJunction's own internal entities are not offered as vectorization targets.
 *
 * Kept out of the component so each rule can be tested as a function rather than through a
 * TestBed, matching how `sensitive-fields.ts` is structured.
 */

import { UUIDsEqual } from '@memberjunction/global';
import { TemplatePlaceholderNames } from './sensitive-fields';

// ─── 1. Entity Document Type per use case ────────────────────────────────────

/**
 * The Entity Document Type each use case writes.
 *
 * The dialog offers these use cases, and until now every one of them produced a
 * `Record Duplicate` document — the type name was hardcoded in the save path, so choosing
 * "search" silently discarded the choice and wrote the wrong type. A vector pool is typed:
 * `Provider.SearchEntity` and the Search Entity action read `Search`-typed documents, so a
 * search request stored as `Record Duplicate` is not merely mislabelled, it is not found by
 * the thing that wanted it.
 *
 * The two names here are MJ's own, not invented: both are seeded Entity Document Types, and
 * the Vectorize Entity action's `EntityDocumentType` parameter is documented as defaulting
 * to `Record Duplicate` and accepting `Search`.
 *
 * The dialog's Use Case buttons are exactly this map's keys. There is no `classification`
 * entry: MJ seeds no `Classification` type, so that button failed on every stock install and
 * was removed until the type exists (#5630).
 */
export const ENTITY_DOCUMENT_TYPE_BY_USE_CASE: Readonly<Record<string, string>> = {
    'duplicate detection': 'Record Duplicate',
    'search': 'Search',
};

/**
 * The Entity Document Type name for a use case, or null when the use case is unrecognised.
 *
 * Returns null rather than falling back to a default: a use case this code does not know
 * about must not quietly become a duplicate-detection document.
 */
export function EntityDocumentTypeForUseCase(useCase: string | null | undefined): string | null {
    if (!useCase) {
        return null;
    }
    return ENTITY_DOCUMENT_TYPE_BY_USE_CASE[useCase.trim().toLowerCase()] ?? null;
}

/**
 * The use case the suggestion prompt is given for an existing document of this type, or null
 * when the type has none (e.g. `Context`).
 *
 * The edit panel's "Regenerate template" uses it, so a regenerated template still matches the
 * document's type. It reads the same map as {@link EntityDocumentTypeForUseCase}, so the two
 * directions cannot drift. Callers refuse on null rather than substitute a use case.
 */
export function SuggestionUseCaseForDocumentType(typeName: string | null | undefined): string | null {
    if (!typeName) {
        return null;
    }
    const wanted = typeName.trim().toLowerCase();
    const match = Object.entries(ENTITY_DOCUMENT_TYPE_BY_USE_CASE)
        .find(([, documentType]) => documentType.toLowerCase() === wanted);
    return match ? match[0] : null;
}

// ─── 2. How many fields a template may interpolate ───────────────────────────

/**
 * The most distinct fields one generated template may interpolate.
 *
 * Derived from the suggestion prompt's own contract rather than copied from elsewhere.
 * `metadata/prompts/templates/system/entity-document-suggestion.template.md` requires
 * "**Output must be 1-4 natural language sentences**" and explains at length why a
 * key-value dump embeds badly compared with English prose.
 *
 * So: 4 sentences — the prompt's own ceiling — times 6 interpolations per sentence, past
 * which a sentence stops being the natural English the prompt demands and becomes the dump
 * it explicitly forbids. That gives 24.
 *
 * Cross-check against the prompt's three worked examples, which interpolate 8, 6 and 4
 * distinct placeholders: 24 is three times the richest thing the prompt itself demonstrates,
 * so the cap cannot fire on anything the prompt teaches a model to produce. It fires when a
 * model has ignored the sentence contract and reached for the whole table.
 */
export const MAX_TEMPLATE_FIELDS = 24;

/** Distinct `{{Placeholder}}` field names a template interpolates. */
export function TemplateFieldNames(templateText: string | null | undefined): string[] {
    return [...new Set(TemplatePlaceholderNames(templateText))];
}

function isWordChar(c: string): boolean {
    return /\w/.test(c);
}

function skipWhitespace(text: string, from: number): number {
    let i = from;
    while (i < text.length && /\s/.test(text[i])) {
        i++;
    }
    return i;
}

/**
 * Distinct dotted field paths a template writes as complete `{{ Path }}` placeholders, in order:
 * `{{`, optional whitespace, word characters joined by single dots, optional whitespace, `}}`. This
 * is the edit panel's chip list, so unlike {@link TemplateFieldNames} it skips an unclosed or
 * filtered placeholder. Same result as `/\{\{\s*(\w+(?:\.\w+)*)\s*\}\}/g`, read by index so that
 * a long run of whitespace inside braces costs linear time (CodeQL js/polynomial-redos).
 */
export function SelectedTemplateFieldPaths(templateText: string | null | undefined): string[] {
    if (!templateText) {
        return [];
    }
    const paths = new Set<string>();
    let open = templateText.indexOf('{{');
    while (open !== -1) {
        const pathStart = skipWhitespace(templateText, open + 2);
        let pathEnd = pathStart;
        while (pathEnd < templateText.length && isWordChar(templateText[pathEnd])) {
            pathEnd++;
        }
        while (pathEnd > pathStart && templateText[pathEnd] === '.' && isWordChar(templateText[pathEnd + 1] ?? '')) {
            pathEnd++;
            while (pathEnd < templateText.length && isWordChar(templateText[pathEnd])) {
                pathEnd++;
            }
        }
        const closeAt = skipWhitespace(templateText, pathEnd);
        if (pathEnd > pathStart && templateText.startsWith('}}', closeAt)) {
            paths.add(templateText.slice(pathStart, pathEnd));
            open = templateText.indexOf('{{', closeAt + 2);
        } else {
            open = templateText.indexOf('{{', open + 1);
        }
    }
    return [...paths];
}

/**
 * Truncates a model-supplied field list to the cap.
 *
 * Truncation rather than refusal, because this list is the model's own description of what
 * it selected and is shown as chips — dropping the tail and saying so is more useful than
 * discarding the whole suggestion. The authoritative refusal is on the template, below,
 * since the template is what actually gets embedded.
 */
export function CapSelectedFields(
    fields: ReadonlyArray<string> | null | undefined,
): { fields: string[]; dropped: number } {
    if (!fields || fields.length === 0) {
        return { fields: [], dropped: 0 };
    }
    const unique = [...new Set(fields)];
    if (unique.length <= MAX_TEMPLATE_FIELDS) {
        return { fields: unique, dropped: 0 };
    }
    return {
        fields: unique.slice(0, MAX_TEMPLATE_FIELDS),
        dropped: unique.length - MAX_TEMPLATE_FIELDS,
    };
}

/**
 * The refusal message when a template interpolates more fields than the cap allows, or null
 * when it is within the cap.
 *
 * A template cannot be truncated without mangling its prose, so this one refuses rather than
 * trimming — and the message carries both numbers, because "too many fields" without the
 * count is not actionable. The template is editable in the dialog, so the user can act on it
 * without losing the suggestion.
 */
export function TemplateFieldCapRefusal(templateText: string | null | undefined): string | null {
    const names = TemplateFieldNames(templateText);
    if (names.length <= MAX_TEMPLATE_FIELDS) {
        return null;
    }
    return (
        `This template interpolates ${names.length} fields, and at most ${MAX_TEMPLATE_FIELDS} ` +
        `may be embedded. A template this wide stops reading like the natural language that ` +
        `embeds well, and pulls in columns nobody chose. Remove ` +
        `${names.length - MAX_TEMPLATE_FIELDS} field(s) from the template and save again.`
    );
}

// ─── 3. Which entities may be offered as vectorization targets ───────────────

/**
 * Schemas whose entities are not offered in the picker.
 *
 * Follows the existing frontend precedent — `FRONTEND_BLOCKED_SCHEMAS` in
 * `DatabaseDesigner/services/database-designer.engine.ts` and in
 * `DatabaseDesigner/components/create-wizard/steps/step-relationships.component.ts`, both
 * `new Set(['__mj'])` — rather than inventing a rule.
 */
export const VECTOR_BLOCKED_SCHEMAS: ReadonlySet<string> = new Set(['__mj']);

/**
 * True when an entity may be offered as a vectorization target.
 *
 * The picker previously listed every entity in metadata, so MemberJunction's own ~378
 * internal entities — prompt runs, audit logs, record changes, credentials — were offered
 * alongside the user's business tables, both as noise and as embedding targets.
 *
 * Two rules, and they currently pick out the same set: every `MJ:`-prefixed entity is in the
 * `__mj` schema and vice versa (378 and 378, exactly coextensive, in the 5.46 baseline). The
 * name-prefix rule is therefore defence in depth against an MJ entity registered into some
 * other schema, not extra coverage today. Said plainly so nobody later reads it as load
 * bearing and is surprised.
 *
 * Note MJ does seed two `Search`-typed documents over `__mj` entities (`AI Agents Search`,
 * `AI Prompts Search`), so framework entities are not unvectorizable in principle. Those
 * arrive through metadata sync, which is a different authoring channel with a different
 * audience; this dialog is where a business user configures vectorization of their own data,
 * and burying their tables under the framework's is the defect being fixed.
 */
export function IsVectorizableEntity(
    entity: { Name: string; SchemaName?: string | null },
): boolean {
    if (entity.SchemaName && VECTOR_BLOCKED_SCHEMAS.has(entity.SchemaName)) {
        return false;
    }
    return !entity.Name.startsWith('MJ:');
}

/** Match thresholds an Entity Document stores, as fractions of 1. */
export interface DocumentMatchThresholds {
    Potential: number;
    Absolute: number;
}

/**
 * The thresholds a model suggestion can put on the document it becomes. The suggestion panel
 * shows the model's potential and absolute thresholds, and Save used to drop them, so the
 * document kept the defaults the user never saw. Returns null when the suggestion's values are
 * not usable as stored: each must be a number above 0 and at most 1 (the same fraction-of-1
 * scale the document uses), and potential may not exceed absolute.
 */
export function SuggestedMatchThresholds(
    potential: number | null | undefined,
    absolute: number | null | undefined
): DocumentMatchThresholds | null {
    const usable = (v: number | null | undefined): v is number =>
        typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1;
    if (!usable(potential) || !usable(absolute) || potential > absolute) {
        return null;
    }
    return { Potential: potential, Absolute: absolute };
}

// ─── 4. One active Search document per entity ────────────────────────────────

/** The Entity Document columns {@link FindOtherActiveSearchDocument} reads. */
export interface EntityDocumentSummary {
    ID: string;
    Name: string;
    EntityID: string;
    Status: string;
    /** The Entity Document Type's name (the view's `Type` column); null when the type row is missing. */
    Type: string | null;
    __mj_CreatedAt: Date;
}

/**
 * Another active `Search` document for an entity (oldest first), or null when there is none.
 *
 * Semantic search reads one Search document per entity (`PickPreferredEntityDocument`: prefers
 * a document with a vector index first, then oldest, then lowest ID), so a second active Search
 * document is not searched. Nothing stopped a second one being created, so the save paths warn
 * with this (a warning, not a block: there are migration cases for keeping two for a while).
 *
 * @param documents every Entity Document (e.g. `KnowledgeHubMetadataEngine.Instance.EntityDocuments`)
 * @param entityID the entity the document being saved belongs to
 * @param selfID the document being saved, ignored in the list; null/undefined for a new one
 */
export function FindOtherActiveSearchDocument<T extends EntityDocumentSummary>(
    documents: ReadonlyArray<T>,
    entityID: string,
    selfID: string | null | undefined,
): T | null {
    const others = documents.filter(d =>
        UUIDsEqual(d.EntityID, entityID) &&
        d.Status === 'Active' &&
        d.Type?.trim().toLowerCase() === 'search' &&
        !(selfID && UUIDsEqual(d.ID, selfID)),
    );
    if (others.length === 0) {
        return null;
    }
    return [...others].sort((a, b) => createdTime(a) - createdTime(b))[0];
}

/**
 * The warning shown when a document is saved as an active Search document while another exists.
 * Aligns with `PickPreferredEntityDocument`, which prefers a document with a vector index first,
 * then the oldest active Search document.
 *
 * @param existing the other active Search document ({@link FindOtherActiveSearchDocument})
 * @param selfCreatedAt the saved document's creation time; null/undefined for a new document
 */
export function SecondSearchDocumentWarning(
    existing: Pick<EntityDocumentSummary, 'Name' | '__mj_CreatedAt'>,
    selfCreatedAt: Date | null | undefined,
): string {
    const selfIsOlder = selfCreatedAt != null && createdTime({ __mj_CreatedAt: selfCreatedAt }) < createdTime(existing);
    if (selfIsOlder) {
        return `"${existing.Name}" is also an active Search document for this entity. Search uses only one ` +
            `active Search document per entity (preferring one with a vector index, then the oldest), ` +
            `so it may use this one and stop using "${existing.Name}".`;
    }
    return `"${existing.Name}" is already an active Search document for this entity. Search uses only one ` +
        `active Search document per entity (preferring one with a vector index, then the oldest), ` +
        `so it keeps using "${existing.Name}" when both have a vector index and this document's vectors are not searched.`;
}

function createdTime(d: Pick<EntityDocumentSummary, '__mj_CreatedAt'>): number {
    const t = d.__mj_CreatedAt instanceof Date ? d.__mj_CreatedAt.getTime() : new Date(d.__mj_CreatedAt).getTime();
    return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
}
