/**
 * @fileoverview Reads a Content Item's chunks, as the calling user, and builds its outline or the text of
 * one section. Shared by the `Get Document Outline` and `Read Document Section` actions and by anything
 * else that needs a document's structure.
 *
 * Every read runs through `RunView` with the caller's user, so entity permissions and row-level security
 * apply: a caller who cannot read an item's chunks gets no outline.
 *
 * @module @memberjunction/content-pipeline-base
 */

import { IMetadataProvider, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
    BuildDocumentOutline,
    BuildDocumentOutlineOptions,
    DocumentOutline,
    DocumentOutlineSection,
    FindOutlineSection,
    OutlineChunkRow,
    SectionChunkIDs,
} from './DocumentOutline.js';

/** The chunk entity. */
const CHUNK_ENTITY = 'MJ: Content Item Chunks';
/** The item entity. */
const ITEM_ENTITY = 'MJ: Content Items';

/** The item fields an outline reports. */
export interface OutlineItemInfo {
    ID: string;
    Name: string | null;
    URL: string | null;
}

/** A document's outline with the item it belongs to. */
export interface LoadedDocumentOutline {
    Item: OutlineItemInfo;
    Outline: DocumentOutline;
}

/** One chunk of a section's text. */
export interface SectionTextChunk {
    ChunkID: string;
    SectionID: string;
    Title: string | null;
    PageNumber: number | null;
    Text: string;
}

/** The text of one section, or of a page range. */
export interface DocumentSectionText {
    Item: OutlineItemInfo;
    /** The section that was read; null when a page range was read instead. */
    Section: DocumentOutlineSection | null;
    /** The chunks, in reading order. */
    Chunks: SectionTextChunk[];
    /** The chunks' text joined by blank lines. */
    Text: string;
    /** True when the text was cut at `MaxCharacters`; read the next part with `StartAfterChunkID`. */
    Truncated: boolean;
    /** When truncated, the last chunk returned, to continue from. */
    LastChunkID: string | null;
}

/** What to read with {@link ReadDocumentSection}. */
export interface ReadDocumentSectionRequest {
    ContentItemID: string;
    /** A section ID, any chunk ID inside the section, or a 1-based section number. */
    Section?: string | number;
    /** A page range instead of a section (inclusive). */
    StartPage?: number;
    EndPage?: number;
    /** Include the section's subsections. Default true. */
    IncludeSubsections?: boolean;
    /** Stop after this many characters. */
    MaxCharacters: number;
    /** Continue after this chunk (from a previous truncated read). */
    StartAfterChunkID?: string;
}

/** Errors a reader reports instead of throwing for content-shaped problems. */
export class DocumentOutlineReadError extends Error {
    public constructor(
        public readonly Code: 'ITEM_NOT_FOUND' | 'NO_CHUNKS' | 'SECTION_NOT_FOUND' | 'NO_PAGES' | 'READ_FAILED',
        message: string,
    ) {
        super(message);
        this.name = 'DocumentOutlineReadError';
    }
}

/** Fields read for the outline (no text: previews come from a second, narrower read). */
const OUTLINE_FIELDS = ['ID', 'Sequence', 'SegmentTitle', 'ParentChunkID', 'PageNumber', 'Description'];

/**
 * Load a Content Item's outline as `user`. Throws {@link DocumentOutlineReadError} when the item is not
 * readable or has no chunks, or a read fails.
 *
 * Two batched reads: the item and its chunks' structure fields in one `RunViews`, then the text of
 * each section's first chunk for previews (skipped when `IncludePreviews` is false).
 */
export async function LoadDocumentOutline(
    provider: IMetadataProvider,
    user: UserInfo,
    contentItemID: string,
    options: BuildDocumentOutlineOptions & { IncludePreviews?: boolean } = {},
): Promise<LoadedDocumentOutline> {
    const { item, rows } = await readItemAndChunks(provider, user, contentItemID, OUTLINE_FIELDS);
    let outline = BuildDocumentOutline(rows, options);
    if (options.IncludePreviews !== false && outline.Sections.length > 0) {
        const texts = await readChunkTexts(provider, user, outline.Sections.map((s) => s.ChunkIDs[0]));
        outline = BuildDocumentOutline(
            rows.map((r) => ({ ...r, Text: texts.Has(r.ID) ? texts.Get(r.ID) ?? null : undefined })),
            options,
        );
        // Only each section's first chunk was read, so a character count would understate long sections.
        outline.Sections.forEach((section) => (section.CharacterCount = null));
    }
    return { Item: item, Outline: outline };
}

/**
 * Read one section's text (or a page range) as `user`, in reading order, up to `MaxCharacters`.
 */
export async function ReadDocumentSection(provider: IMetadataProvider, user: UserInfo, request: ReadDocumentSectionRequest): Promise<DocumentSectionText> {
    const { item, rows } = await readItemAndChunks(provider, user, request.ContentItemID, [...OUTLINE_FIELDS, 'Text']);
    const outline = BuildDocumentOutline(rows, { PreviewChars: 0 });
    const rowByID = new UUIDMap<OutlineChunkRow>();
    rows.forEach((r) => rowByID.Set(r.ID, r));
    const sectionOf = new UUIDMap<DocumentOutlineSection>();
    outline.Sections.forEach((s) => s.ChunkIDs.forEach((id) => sectionOf.Set(id, s)));

    let section: DocumentOutlineSection | null = null;
    let chunkIDs: string[];
    if (request.Section !== undefined && request.Section !== '') {
        section = FindOutlineSection(outline, request.Section);
        if (!section) {
            throw new DocumentOutlineReadError('SECTION_NOT_FOUND', `No section '${request.Section}' in this document. Call Get Document Outline for its sections.`);
        }
        chunkIDs = SectionChunkIDs(section, request.IncludeSubsections !== false);
    } else {
        chunkIDs = chunksOnPages(rows, request.StartPage, request.EndPage);
    }
    return assembleText(item, section, chunkIDs, rowByID, sectionOf, request);
}

/** Chunk IDs on the given pages, in reading order. */
function chunksOnPages(rows: readonly OutlineChunkRow[], startPage?: number, endPage?: number): string[] {
    if (startPage === undefined && endPage === undefined) {
        throw new DocumentOutlineReadError('SECTION_NOT_FOUND', 'Name a section, or a page range with StartPage and EndPage.');
    }
    if (!rows.some((r) => r.PageNumber != null)) {
        throw new DocumentOutlineReadError('NO_PAGES', 'This document has no page numbers. Read it by section instead.');
    }
    const from = startPage ?? 1;
    const to = endPage ?? from;
    return [...rows]
        .sort((a, b) => a.Sequence - b.Sequence)
        .filter((r) => r.PageNumber != null && r.PageNumber >= from && r.PageNumber <= to)
        .map((r) => r.ID);
}

/** Join the chunks' text, stopping at the character budget. */
function assembleText(
    item: OutlineItemInfo,
    section: DocumentOutlineSection | null,
    chunkIDs: readonly string[],
    rowByID: UUIDMap<OutlineChunkRow>,
    sectionOf: UUIDMap<DocumentOutlineSection>,
    request: ReadDocumentSectionRequest,
): DocumentSectionText {
    let ids = [...chunkIDs];
    if (request.StartAfterChunkID) {
        const after = request.StartAfterChunkID;
        const at = ids.findIndex((id) => UUIDsEqual(id, after));
        ids = at >= 0 ? ids.slice(at + 1) : ids;
    }
    const chunks: SectionTextChunk[] = [];
    let used = 0;
    let truncated = false;
    const limit = Math.max(1, request.MaxCharacters);
    for (const id of ids) {
        const row = rowByID.Get(id);
        const text = row?.Text ?? '';
        if (chunks.length === 0 && text.length > limit) {
            // Enforce MaxCharacters even on an oversized first chunk (e.g. an 80k-char transcript)
            // so a single chunk cannot overflow the calling agent's context window.
            const owner = sectionOf.Get(id);
            const clipped = `${text.slice(0, Math.max(1, limit - 1)).trimEnd()}\u2026`;
            chunks.push({
                ChunkID: id,
                SectionID: owner?.SectionID ?? id,
                Title: owner?.Title ?? null,
                PageNumber: row?.PageNumber ?? null,
                Text: clipped,
            });
            truncated = true;
            break;
        }
        if (chunks.length > 0 && used + text.length > limit) {
            truncated = true;
            break;
        }
        const owner = sectionOf.Get(id);
        chunks.push({ ChunkID: id, SectionID: owner?.SectionID ?? id, Title: owner?.Title ?? null, PageNumber: row?.PageNumber ?? null, Text: text });
        used += text.length;
    }
    return {
        Item: item,
        Section: section,
        Chunks: chunks,
        Text: chunks.map((c) => c.Text).join('\n\n'),
        Truncated: truncated,
        LastChunkID: truncated ? chunks[chunks.length - 1]?.ChunkID ?? null : null,
    };
}

/** Read the item and its live chunks in one batch, as `user`. */
async function readItemAndChunks(
    provider: IMetadataProvider,
    user: UserInfo,
    contentItemID: string,
    chunkFields: readonly string[],
): Promise<{ item: OutlineItemInfo; rows: OutlineChunkRow[] }> {
    const id = EscapeSQLString(contentItemID);
    const rv = RunView.FromMetadataProvider(provider);
    const [itemResult, chunkResult] = await rv.RunViews<OutlineItemInfo | OutlineChunkRow>(
        [
            { EntityName: ITEM_ENTITY, ExtraFilter: `[ID] = '${id}' AND [DeleteStatus] IS NULL`, Fields: ['ID', 'Name', 'URL'], ResultType: 'simple', MaxRows: 1 },
            {
                EntityName: CHUNK_ENTITY,
                ExtraFilter: `[ContentItemID] = '${id}' AND [DeleteStatus] IS NULL`,
                Fields: [...chunkFields],
                OrderBy: 'Sequence ASC',
                ResultType: 'simple',
                IgnoreMaxRows: true,
            },
        ],
        user,
    );
    if (!itemResult?.Success || !chunkResult?.Success) {
        throw new DocumentOutlineReadError('READ_FAILED', itemResult?.ErrorMessage || chunkResult?.ErrorMessage || 'Reading the document failed.');
    }
    const item = (itemResult.Results as OutlineItemInfo[])[0];
    if (!item) {
        throw new DocumentOutlineReadError('ITEM_NOT_FOUND', `Content Item '${contentItemID}' was not found or you cannot read it.`);
    }
    const rows = chunkResult.Results as OutlineChunkRow[];
    if (rows.length === 0) {
        throw new DocumentOutlineReadError('NO_CHUNKS', `Content Item '${item.Name ?? contentItemID}' has not been segmented yet, or you cannot read its chunks.`);
    }
    return { item, rows };
}

/** Text of the given chunks, as `user`, keyed by chunk ID. */
async function readChunkTexts(provider: IMetadataProvider, user: UserInfo, chunkIDs: readonly string[]): Promise<UUIDMap<string | null>> {
    const texts = new UUIDMap<string | null>();
    if (chunkIDs.length === 0) {
        return texts;
    }
    const list = chunkIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const result = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; Text: string | null }>(
        { EntityName: CHUNK_ENTITY, ExtraFilter: `[ID] IN (${list})`, Fields: ['ID', 'Text'], ResultType: 'simple', IgnoreMaxRows: true },
        user,
    );
    if (!result.Success) {
        throw new DocumentOutlineReadError('READ_FAILED', result.ErrorMessage || 'Reading section previews failed.');
    }
    result.Results.forEach((r) => texts.Set(r.ID, r.Text));
    return texts;
}
