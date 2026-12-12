/**
 * @fileoverview A document's outline, built from its Content Item Chunks: sections with titles, nesting,
 * page ranges and summaries, in reading order.
 *
 * Segmentation records structure on every chunk: `SegmentTitle` (the heading it sits under),
 * `ParentChunkID` (the first chunk of the enclosing section), `PageNumber`, and `Sequence`. A section is a
 * run of consecutive chunks: when a section is longer than the token ceiling, or crosses a page, the
 * segmenter splits it into several chunks that share its title and its parent. This module turns that
 * back into sections, so an agent can read a document's table of contents and pick the part to read.
 *
 * Pure: no database access. {@link LoadDocumentOutline} reads the chunks and calls {@link BuildDocumentOutline}.
 *
 * @module @memberjunction/content-pipeline-base
 */

import { IndexByUUID, NormalizeUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';

/** The chunk fields the outline is built from. Matches `MJ: Content Item Chunks` columns. */
export interface OutlineChunkRow {
    /** The chunk's ID. */
    ID: string;
    /** Reading order within the item, from 0. */
    Sequence: number;
    /** The heading the chunk sits under, or null for text before the first heading (or unstructured text). */
    SegmentTitle: string | null;
    /** The first chunk of the enclosing section, or null at the top level. */
    ParentChunkID: string | null;
    /** The page the chunk is on, for paginated sources. */
    PageNumber: number | null;
    /** A summary of the section, on the section's first chunk, when one has been written. */
    Description: string | null;
    /** The chunk's text, when loaded. Used for previews and character counts. */
    Text?: string | null;
}

/** One section of a document. */
export interface DocumentOutlineSection {
    /** The section's ID: the ID of its first chunk. Pass it to Read Document Section. */
    SectionID: string;
    /** 1-based position in reading order, as a short handle ("section 7"). */
    Number: number;
    /** The heading, or null for untitled text (before the first heading, or a document with no headings). */
    Title: string | null;
    /** Headings from the top of the document down to this one, joined by " > ". Null when untitled. */
    HeadingPath: string | null;
    /** Nesting depth: 0 for a top-level section. */
    Depth: number;
    /** The enclosing section's ID, or null at the top level. */
    ParentSectionID: string | null;
    /** This section's own chunks, in order (not its subsections'). */
    ChunkIDs: string[];
    /** First page of this section or any subsection, for paginated sources. */
    StartPage: number | null;
    /** Last page of this section or any subsection. A section shares a page with its neighbour when both are on it. */
    EndPage: number | null;
    /** The section's summary, when one has been written (on its first chunk's `Description`). */
    Summary: string | null;
    /** The first words of the section's own text, when chunk text was loaded. */
    Preview: string | null;
    /** Characters of the section's own text (not its subsections'), when every chunk's text was loaded; null otherwise. */
    CharacterCount: number | null;
    /** Subsections, in order. */
    Children: DocumentOutlineSection[];
}

/** A document's outline. */
export interface DocumentOutline {
    /** Every section in reading order (depth-first), each also reachable from its parent's `Children`. */
    Sections: DocumentOutlineSection[];
    /** The top-level sections. */
    Roots: DocumentOutlineSection[];
    /** Chunks the outline covers. */
    ChunkCount: number;
    /** Highest page number seen, for paginated sources; null otherwise. */
    PageCount: number | null;
    /** True when at least one section has a title (the document has headings). */
    HasHeadings: boolean;
}

/** Options for {@link BuildDocumentOutline}. */
export interface BuildDocumentOutlineOptions {
    /** Characters of each section's text to keep as its preview. Default {@link DEFAULT_OUTLINE_PREVIEW_CHARS}. */
    PreviewChars?: number;
}

/** Default preview length. */
export const DEFAULT_OUTLINE_PREVIEW_CHARS = 240; // About two sentences: enough to recognise a section, small enough for a 100-section outline

/** What joins the headings of a heading path. */
export const HEADING_PATH_SEPARATOR = ' > ';

/**
 * Build a document's outline from its chunks. Rows may arrive in any order; they are sorted by `Sequence`.
 *
 * A chunk continues the section before it when it has the same title and the same parent; anything else
 * starts a new section. Untitled consecutive chunks under the same parent form one untitled section, so a
 * document with no headings is one section spanning its pages.
 */
export function BuildDocumentOutline(rows: readonly OutlineChunkRow[], options: BuildDocumentOutlineOptions = {}): DocumentOutline {
    const ordered = [...rows].sort((a, b) => a.Sequence - b.Sequence);
    const previewChars = options.PreviewChars ?? DEFAULT_OUTLINE_PREVIEW_CHARS;
    const sectionOfChunk = new UUIDMap<DocumentOutlineSection>();
    const textsBySection = new Map<DocumentOutlineSection, string[]>();
    const sections: DocumentOutlineSection[] = [];
    let current: DocumentOutlineSection | null = null;
    let currentParentChunk: string | null = null;

    for (const row of ordered) {
        const title = cleanTitle(row.SegmentTitle);
        const parentChunk = row.ParentChunkID ? NormalizeUUID(row.ParentChunkID) : null;
        if (!current || current.Title !== title || !sameParent(currentParentChunk, parentChunk)) {
            current = newSection(row, title, sections.length + 1, parentChunk ? sectionOfChunk.Get(parentChunk) ?? null : null);
            currentParentChunk = parentChunk;
            sections.push(current);
            textsBySection.set(current, []);
        }
        current.ChunkIDs.push(row.ID);
        widenPages(current, row.PageNumber);
        if (row.Text !== undefined) {
            textsBySection.get(current)?.push(row.Text ?? '');
        }
        sectionOfChunk.Set(row.ID, current);
    }

    for (const section of sections) {
        fillText(section, textsBySection.get(section) ?? [], previewChars);
    }
    const roots = sections.filter((s) => s.ParentSectionID === null);
    roots.forEach((root) => propagatePages(root));
    const pageCount = ordered.reduce<number | null>((max, r) => (r.PageNumber != null && (max === null || r.PageNumber > max) ? r.PageNumber : max), null);
    return {
        Sections: depthFirst(roots),
        Roots: roots,
        ChunkCount: ordered.length,
        PageCount: pageCount,
        HasHeadings: sections.some((s) => s.Title !== null),
    };
}

/** True when two (normalized) parent chunk IDs name the same chunk, or both are absent. */
function sameParent(a: string | null, b: string | null): boolean {
    return a === null || b === null ? a === b : UUIDsEqual(a, b);
}

/** A new section starting at `row`, attached to its parent when the parent is known. */
function newSection(row: OutlineChunkRow, title: string | null, number: number, parent: DocumentOutlineSection | null): DocumentOutlineSection {
    const headingPath = title === null ? null : parent?.HeadingPath ? `${parent.HeadingPath}${HEADING_PATH_SEPARATOR}${title}` : title;
    const section: DocumentOutlineSection = {
        SectionID: row.ID,
        Number: number,
        Title: title,
        HeadingPath: headingPath,
        Depth: parent ? parent.Depth + 1 : 0,
        ParentSectionID: parent?.SectionID ?? null,
        ChunkIDs: [],
        StartPage: null,
        EndPage: null,
        Summary: row.Description && row.Description.trim().length > 0 ? row.Description.trim() : null,
        Preview: null,
        CharacterCount: null,
        Children: [],
    };
    parent?.Children.push(section);
    return section;
}

/** Trimmed title, or null for a missing or blank one. */
function cleanTitle(title: string | null): string | null {
    const trimmed = title?.trim();
    return trimmed ? trimmed : null;
}

/** Widen a section's own page range to include `page`. */
function widenPages(section: DocumentOutlineSection, page: number | null): void {
    if (page == null) {
        return;
    }
    section.StartPage = section.StartPage === null ? page : Math.min(section.StartPage, page);
    section.EndPage = section.EndPage === null ? page : Math.max(section.EndPage, page);
}

/** Widen every section's page range to cover its subsections. Returns the section for chaining. */
function propagatePages(section: DocumentOutlineSection): DocumentOutlineSection {
    for (const child of section.Children) {
        propagatePages(child);
        widenPages(section, child.StartPage);
        widenPages(section, child.EndPage);
    }
    return section;
}

/** Set the preview and character count from the section's own chunk texts. */
function fillText(section: DocumentOutlineSection, texts: readonly string[], previewChars: number): void {
    if (texts.length === 0) {
        return;
    }
    const body = stripLeadingHeading(texts.join('\n'), section.Title).replace(/\s+/g, ' ').trim();
    section.CharacterCount = texts.reduce((n, t) => n + t.length, 0);
    section.Preview = body.length <= previewChars ? body : `${body.slice(0, previewChars).replace(/\s+\S*$/, '')}…`;
}

/** Remove the heading line a structure-aware segmenter prepends to a section's text. */
function stripLeadingHeading(text: string, title: string | null): string {
    if (!title) {
        return text;
    }
    const firstLine = text.split('\n', 1)[0].replace(/^#{1,6}\s+/, '').trim();
    return firstLine === title ? text.slice(text.indexOf('\n') + 1 || text.length) : text;
}

/** Sections in depth-first reading order. */
function depthFirst(roots: readonly DocumentOutlineSection[]): DocumentOutlineSection[] {
    const out: DocumentOutlineSection[] = [];
    const visit = (section: DocumentOutlineSection): void => {
        out.push(section);
        section.Children.forEach(visit);
    };
    roots.forEach(visit);
    return out;
}

/**
 * Heading path for every chunk ID ("Safety > Bite Response"), from the chunks' titles and parent links.
 * Chunks with no title map to their enclosing section's path, or are absent when there is none.
 */
export function BuildHeadingPaths(rows: readonly OutlineChunkRow[]): UUIDMap<string> {
    const outline = BuildDocumentOutline(rows.map((r) => ({ ...r, Text: undefined })));
    const paths = new UUIDMap<string>();
    const byID = IndexByUUID(outline.Sections, (s) => s.SectionID);
    for (const section of outline.Sections) {
        const path = section.HeadingPath ?? enclosingPath(section, byID);
        if (path) {
            section.ChunkIDs.forEach((id) => paths.Set(id, path));
        }
    }
    return paths;
}

/** The nearest titled ancestor's heading path. */
function enclosingPath(section: DocumentOutlineSection, byID: UUIDMap<DocumentOutlineSection>): string | null {
    let parentID = section.ParentSectionID;
    while (parentID) {
        const parent = byID.Get(parentID);
        if (!parent) {
            return null;
        }
        if (parent.HeadingPath) {
            return parent.HeadingPath;
        }
        parentID = parent.ParentSectionID;
    }
    return null;
}

/**
 * Find a section by its ID, by any of its chunk IDs, or by its 1-based number. Returns null when nothing
 * matches.
 */
export function FindOutlineSection(outline: DocumentOutline, idOrNumber: string | number): DocumentOutlineSection | null {
    if (typeof idOrNumber === 'number') {
        return outline.Sections.find((s) => s.Number === idOrNumber) ?? null;
    }
    const byChunk = new UUIDMap<DocumentOutlineSection>();
    for (const section of outline.Sections) {
        section.ChunkIDs.forEach((id) => byChunk.Set(id, section));
    }
    return byChunk.Get(idOrNumber) ?? null;
}

/**
 * Every chunk ID of a section and, when `includeSubsections`, of its subsections, in reading order.
 */
export function SectionChunkIDs(section: DocumentOutlineSection, includeSubsections: boolean): string[] {
    if (!includeSubsections) {
        return [...section.ChunkIDs];
    }
    return [...section.ChunkIDs, ...section.Children.flatMap((child) => SectionChunkIDs(child, true))];
}
