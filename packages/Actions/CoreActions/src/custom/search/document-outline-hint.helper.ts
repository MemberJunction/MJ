/**
 * @fileoverview Advisory document-outline navigation hints for search hits that land in long or
 * multi-section documents.
 *
 * When `Search` or `Scoped Search` returns hits belonging to `MJ: Content Items`,
 * `MJ: Content Item Chunks`, or any IS-A subtype of either (for example, an app's custom
 * `Content Items` subtype extending `MJ: Content Items`), this helper checks the documents'
 * chunk structure via {@link BuildDocumentOutline} and attaches an optional {@link DocumentOutlineHint}
 * to results from navigable long documents.
 *
 * Design guarantees:
 * - Zero database queries when results contain no content-item or chunk hits.
 * - At most one batched `RunView` on `MJ: Content Item Chunks` for chunk→item resolution when
 *   chunk hits omit `RawMetadata.ContentItemID` (e.g. explicit vector metadata strategies), and
 *   zero calls for that step when `ContentItemID` is already present.
 * - One batched `RunViews` (`ResultType: 'count_only'` + `Aggregates`) on `MJ: Content Item Chunks`
 *   fetching only scalar counts (`COUNT(*)`, `COUNT(DISTINCT SegmentTitle)`, `MAX(PageNumber)`) —
 *   zero chunk rows transferred over the wire, executed as `ContextUser` so RLS, FLS, and tenant
 *   middleware apply automatically.
 * - Strictly advisory: never auto-fetches full outlines or section text; the calling agent
 *   decides whether to invoke `Get Document Outline` / `Read Document Section`.
 * - Fail-soft: any lookup error logs a warning and returns an empty map so search is never broken.
 */

import { EntityInfo, IMetadataProvider, LogWarning, Metadata, RunView, UserInfo } from '@memberjunction/core';
import {
    EscapeSQLString,
    IsPlainObject,
    IsValidUUID,
    UUIDMap,
    UUIDSet,
} from '@memberjunction/global';
import type { SearchResultItem } from '@memberjunction/search-engine';

/** Minimum titled sections required to offer outline navigation on a headed document. */
export const MIN_HEADED_OUTLINE_SECTIONS = 2; // A single-heading document does not benefit from table-of-contents navigation
/** Minimum page count required to offer outline or page-range navigation even without headings. */
export const MIN_OUTLINE_PAGE_COUNT = 3; // Multi-page documents (3+ pages) warrant page-range navigation via Read Document Section
/** Minimum chunk count required to offer outline navigation for unheaded, unpaginated long documents. */
export const MIN_OUTLINE_CHUNK_COUNT = 4; // Four or more chunks indicate a multi-part document beyond a single search snippet

const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_ITEM_ID_METADATA_KEYS: readonly string[] = ['ContentItemID', 'contentItemId', 'content_item_id'];

type ContentFamilyLevel = 'item' | 'chunk';

interface ChunkParentRow {
    ID: string;
    ContentItemID: string | null;
}

interface ChunkOutlineAggregateSummary {
    ContentItemID: string;
    ChunkCount: number;
    SectionCount: number;
    PageCount: number | null;
    HasHeadings: boolean;
}

interface CollectedCandidates {
    itemIDByIndex: Map<number, string>;
    unresolvedChunkByIndex: Map<number, string>;
    uniqueItemIDs: UUIDSet;
    uniqueChunkIDs: UUIDSet;
}

/**
 * Advisory outline-navigation metadata attached to a formatted search result when it lands
 * inside a long or multi-section document.
 */
export interface DocumentOutlineHint {
    /** The `MJ: Content Items.ID` to pass to `Get Document Outline` or `Read Document Section`. */
    ContentItemID: string;
    /** Number of outline sections computed by {@link BuildDocumentOutline}. */
    SectionCount: number;
    /** Highest page number across the document's chunks, or `null` when unpaginated. */
    PageCount: number | null;
    /** `true` when at least one section carries a heading title. */
    HasHeadings: boolean;
    /** Concise advisory hint telling the agent it may optionally inspect the outline or read sections. */
    Hint: string;
}

/**
 * Inspect search results for hits landing in long or multi-section content documents and
 * return a map from result index to {@link DocumentOutlineHint}.
 *
 * Returns an empty map with zero database queries when no hits belong to the content family
 * (`MJ: Content Items`, `MJ: Content Item Chunks`, or any IS-A subtype of either), or when
 * `contextUser` is missing. Fails soft on any database error.
 */
export async function ResolveDocumentOutlineHints(
    items: readonly SearchResultItem[],
    contextUser: UserInfo | undefined,
    provider?: IMetadataProvider,
): Promise<Map<number, DocumentOutlineHint>> {
    if (!contextUser || items.length === 0) {
        return new Map();
    }

    const candidates = collectContentCandidates(items, provider);
    if (candidates.uniqueItemIDs.Size === 0 && candidates.uniqueChunkIDs.Size === 0) {
        return new Map();
    }

    try {
        const rv = createRunView(provider);
        await resolveMissingChunkParents(rv, candidates, contextUser);
        if (candidates.uniqueItemIDs.Size === 0) {
            return new Map();
        }
        const summaries = await loadChunkOutlineSummaries(rv, candidates.uniqueItemIDs, contextUser);
        if (summaries.Size === 0) {
            return new Map();
        }
        return mapHintsToResultIndices(candidates.itemIDByIndex, buildHintsFromSummaries(summaries));
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        LogWarning(`DocumentOutlineHint: Failed to resolve outline hints (continuing without hints): ${message}`);
        return new Map();
    }
}

/**
 * Build a concise advisory sentence to append to a search action's `Message` when one or more
 * hits belong to long or multi-section documents. Returns `""` when no hints are present.
 */
export function FormatOutlineAdvisoryMessage(hintsByIndex: ReadonlyMap<number, DocumentOutlineHint>): string {
    if (hintsByIndex.size === 0) {
        return '';
    }
    const uniqueDocs = new UUIDSet();
    for (const hint of hintsByIndex.values()) {
        uniqueDocs.Add(hint.ContentItemID);
    }
    const hitLabel = hintsByIndex.size === 1 ? '1 hit is' : `${hintsByIndex.size} hits are`;
    const docLabel = uniqueDocs.Size === 1 ? '1 long document' : `${uniqueDocs.Size} long documents`;
    return `. Tip: ${hitLabel} from ${docLabel} (see DocumentOutline on those results); you may optionally call 'Get Document Outline' or 'Read Document Section' if deeper context is needed.`;
}

// ─── Candidate extraction & IS-A resolution ──────────────────────────

function collectContentCandidates(items: readonly SearchResultItem[], provider?: IMetadataProvider): CollectedCandidates {
    const itemIDByIndex = new Map<number, string>();
    const unresolvedChunkByIndex = new Map<number, string>();
    const uniqueItemIDs = new UUIDSet();
    const uniqueChunkIDs = new UUIDSet();

    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const family = resolveContentFamily(item.EntityName, provider);
        if (family === 'item') {
            const id = validUUID(item.RecordID);
            if (id) {
                itemIDByIndex.set(i, id);
                uniqueItemIDs.Add(id);
            }
        } else if (family === 'chunk') {
            const metaItemID = extractContentItemIDFromMetadata(item.RawMetadata);
            if (metaItemID) {
                itemIDByIndex.set(i, metaItemID);
                uniqueItemIDs.Add(metaItemID);
            } else {
                const chunkID = validUUID(item.RecordID);
                if (chunkID) {
                    unresolvedChunkByIndex.set(i, chunkID);
                    uniqueChunkIDs.Add(chunkID);
                }
            }
        }
    }

    return { itemIDByIndex, unresolvedChunkByIndex, uniqueItemIDs, uniqueChunkIDs };
}

/**
 * Classify `entityName` within the content family (`'item'` for `MJ: Content Items` or any IS-A
 * subtype, `'chunk'` for `MJ: Content Item Chunks` or any IS-A subtype, or `null` otherwise).
 */
function resolveContentFamily(entityName: string | undefined, provider?: IMetadataProvider): ContentFamilyLevel | null {
    const trimmed = entityName?.trim();
    if (!trimmed) return null;
    const direct = matchContentFamilyName(trimmed);
    if (direct) return direct;

    const md = provider ?? Metadata.Provider;
    const entity = md?.EntityByName?.(trimmed);
    if (!entity) return null;

    const visited = new UUIDSet();
    let current: EntityInfo | undefined = entity;
    while (current && !visited.Has(current.ID)) {
        const matched = matchContentFamilyName(current.Name);
        if (matched) return matched;
        visited.Add(current.ID);
        current = parentEntityOf(current, md);
    }
    return null;
}

function matchContentFamilyName(name: string | undefined): ContentFamilyLevel | null {
    const lower = name?.trim().toLowerCase();
    if (lower === CONTENT_ITEM_CHUNKS_ENTITY.toLowerCase()) return 'chunk';
    if (lower === CONTENT_ITEMS_ENTITY.toLowerCase()) return 'item';
    return null;
}

function parentEntityOf(entity: EntityInfo, provider?: IMetadataProvider): EntityInfo | undefined {
    if (entity.ParentEntityInfo) return entity.ParentEntityInfo;
    if (entity.ParentID && provider?.EntityByID) {
        return provider.EntityByID(entity.ParentID);
    }
    return undefined;
}

function extractContentItemIDFromMetadata(rawMetadata: string | undefined): string | null {
    if (typeof rawMetadata !== 'string' || rawMetadata.trim().length === 0) {
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawMetadata);
    } catch {
        return null;
    }
    if (!IsPlainObject(parsed)) {
        return null;
    }
    for (const key of CONTENT_ITEM_ID_METADATA_KEYS) {
        const candidate = parsed[key];
        if (typeof candidate === 'string') {
            const id = validUUID(candidate);
            if (id) return id;
        }
    }
    return null;
}

function validUUID(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return IsValidUUID(trimmed) ? trimmed : null;
}

// ─── Batched RunView reads ───────────────────────────────────────────

function createRunView(provider?: IMetadataProvider): RunView {
    const md = provider ?? Metadata.Provider;
    return md ? RunView.FromMetadataProvider(md) : new RunView();
}

function formatUUIDInList(ids: UUIDSet): string {
    const quoted: string[] = [];
    for (const id of ids) {
        quoted.push(`'${EscapeSQLString(id)}'`);
    }
    return quoted.join(',');
}

/**
 * Resolve `ChunkID -> ContentItemID` in one batched `RunView` for chunk hits whose `RawMetadata`
 * did not include `ContentItemID` (e.g. vector sources configured with an explicit metadata field list).
 */
async function resolveMissingChunkParents(
    rv: RunView,
    candidates: CollectedCandidates,
    contextUser: UserInfo,
): Promise<void> {
    if (candidates.uniqueChunkIDs.Size === 0) {
        return;
    }
    const result = await rv.RunView<ChunkParentRow>(
        {
            EntityName: CONTENT_ITEM_CHUNKS_ENTITY,
            ExtraFilter: `[ID] IN (${formatUUIDInList(candidates.uniqueChunkIDs)}) AND [DeleteStatus] IS NULL`,
            Fields: ['ID', 'ContentItemID'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        },
        contextUser,
    );
    if (!result.Success) {
        LogWarning(`DocumentOutlineHint: Chunk parent lookup failed: ${result.ErrorMessage ?? 'unknown error'}`);
        return;
    }
    const itemByChunk = new UUIDMap<string>();
    for (const row of result.Results) {
        const parentID = validUUID(row.ContentItemID);
        if (parentID) {
            itemByChunk.Set(row.ID, parentID);
        }
    }
    for (const [index, chunkID] of candidates.unresolvedChunkByIndex.entries()) {
        const parentID = itemByChunk.Get(chunkID);
        if (parentID) {
            candidates.itemIDByIndex.set(index, parentID);
            candidates.uniqueItemIDs.Add(parentID);
        }
    }
}

/**
 * Aggregates used to approximate outline richness without transferring any chunk rows.
 * Note: `COUNT(DISTINCT SegmentTitle)` collapses repeated heading titles (e.g. an "Overview"
 * subsection in multiple chapters) into one distinct title; this is an intentional low-cost
 * approximation for advisory hints, while `ChunkCount` and `MaxPage` still trigger hints on
 * long multi-page / multi-chunk documents.
 */
const OUTLINE_HINT_AGGREGATES = [
    { expression: 'COUNT(*)', alias: 'ChunkCount' },
    { expression: 'COUNT(SegmentTitle)', alias: 'TitledChunkCount' },
    { expression: 'COUNT(DISTINCT SegmentTitle)', alias: 'TitledSectionCount' },
    { expression: 'MAX(PageNumber)', alias: 'MaxPage' },
] as const;

/**
 * Load per-document outline counts (`ChunkCount`, `TitledChunkCount`, `TitledSectionCount`, `MaxPage`)
 * in a single batched `RunViews` (`ResultType: 'count_only'` + `Aggregates`), transferring zero chunk
 * rows even for multi-thousand-chunk manuals. Executed strictly as `contextUser` so RLS & FLS apply.
 */
async function loadChunkOutlineSummaries(
    rv: RunView,
    itemIDs: UUIDSet,
    contextUser: UserInfo,
): Promise<UUIDMap<ChunkOutlineAggregateSummary>> {
    const orderedItemIDs = Array.from(itemIDs);
    const requests = orderedItemIDs.map((itemID) => ({
        EntityName: CONTENT_ITEM_CHUNKS_ENTITY,
        ExtraFilter: `[ContentItemID] = '${EscapeSQLString(itemID)}' AND [DeleteStatus] IS NULL`,
        ResultType: 'count_only' as const,
        Aggregates: [...OUTLINE_HINT_AGGREGATES],
    }));

    const results = await rv.RunViews(requests, contextUser);
    const summaries = new UUIDMap<ChunkOutlineAggregateSummary>();
    for (let i = 0; i < orderedItemIDs.length; i++) {
        const itemID = orderedItemIDs[i];
        const res = results[i];
        if (!res?.Success) {
            LogWarning(`DocumentOutlineHint: Outline count lookup failed for '${itemID}': ${res?.ErrorMessage ?? 'unknown error'}`);
            continue;
        }
        const aggMap = new Map<string, number>();
        for (const agg of res.AggregateResults ?? []) {
            if (!agg.error && agg.value !== null && agg.value !== undefined) {
                const n = Number(agg.value);
                if (Number.isFinite(n)) {
                    aggMap.set(agg.alias, n);
                }
            }
        }
        const chunkCount = aggMap.get('ChunkCount') ?? res.TotalRowCount ?? 0;
        if (chunkCount <= 0) {
            continue;
        }
        const titledChunkCount = aggMap.get('TitledChunkCount') ?? chunkCount;
        const titledSectionCount = aggMap.get('TitledSectionCount') ?? 0;
        const maxPage = aggMap.get('MaxPage');
        const hasHeadings = titledSectionCount > 0;
        const hasUntitledPreamble = hasHeadings && chunkCount > titledChunkCount;
        summaries.Set(itemID, {
            ContentItemID: itemID,
            ChunkCount: chunkCount,
            SectionCount: hasHeadings ? titledSectionCount + (hasUntitledPreamble ? 1 : 0) : 1,
            PageCount: maxPage != null && maxPage > 0 ? maxPage : null,
            HasHeadings: hasHeadings,
        });
    }
    return summaries;
}

// ─── Outline threshold evaluation & formatting ───────────────────────

function buildHintsFromSummaries(summaries: UUIDMap<ChunkOutlineAggregateSummary>): UUIDMap<DocumentOutlineHint> {
    const hints = new UUIDMap<DocumentOutlineHint>();
    for (const [itemID, summary] of summaries) {
        if (isNavigableDocument(summary)) {
            hints.Set(itemID, createOutlineHint(summary));
        }
    }
    return hints;
}

function isNavigableDocument(summary: ChunkOutlineAggregateSummary): boolean {
    if (summary.HasHeadings && summary.SectionCount >= MIN_HEADED_OUTLINE_SECTIONS) {
        return true;
    }
    if (summary.PageCount !== null && summary.PageCount >= MIN_OUTLINE_PAGE_COUNT) {
        return true;
    }
    return summary.ChunkCount >= MIN_OUTLINE_CHUNK_COUNT;
}

function createOutlineHint(summary: ChunkOutlineAggregateSummary): DocumentOutlineHint {
    const { ContentItemID: contentItemID, SectionCount: sectionCount, PageCount: pageCount, HasHeadings: hasHeadings, ChunkCount: chunkCount } = summary;
    const summaryParts: string[] = [
        hasHeadings
            ? `${sectionCount} ${sectionCount === 1 ? 'section' : 'sections'}`
            : `${chunkCount} ${chunkCount === 1 ? 'chunk' : 'chunks'}`,
    ];
    if (pageCount !== null) {
        summaryParts.push(`${pageCount} ${pageCount === 1 ? 'page' : 'pages'}`);
    }
    const descriptor = summaryParts.join(', ');
    const actionSuggestion = hasHeadings
        ? pageCount !== null
            ? `Optionally call 'Get Document Outline' with ContentItemID '${contentItemID}' to inspect its table of contents, or 'Read Document Section' to read a specific section or page range.`
            : `Optionally call 'Get Document Outline' with ContentItemID '${contentItemID}' to inspect its table of contents, or 'Read Document Section' to read a specific section.`
        : pageCount !== null
            ? `Optionally call 'Read Document Section' with ContentItemID '${contentItemID}' and StartPage/EndPage to read a page range, or 'Get Document Outline' to inspect its structure.`
            : `Optionally call 'Get Document Outline' with ContentItemID '${contentItemID}' to inspect its structure, or 'Read Document Section' to read more of the document.`;

    return {
        ContentItemID: contentItemID,
        SectionCount: sectionCount,
        PageCount: pageCount,
        HasHeadings: hasHeadings,
        Hint: `Long document (${descriptor}). ${actionSuggestion}`,
    };
}

function mapHintsToResultIndices(
    itemIDByIndex: ReadonlyMap<number, string>,
    hintsByItemID: UUIDMap<DocumentOutlineHint>,
): Map<number, DocumentOutlineHint> {
    const hintsByIndex = new Map<number, DocumentOutlineHint>();
    for (const [index, itemID] of itemIDByIndex.entries()) {
        const hint = hintsByItemID.Get(itemID);
        if (hint) {
            hintsByIndex.set(index, hint);
        }
    }
    return hintsByIndex;
}
