/**
 * @fileoverview Reads a PDF page by page, with its bookmark outline, and renders it as structured
 * text: one form feed (`\f`) between pages and a Markdown heading line for each trusted bookmark.
 *
 * The content pipeline stores that text as the item's text. Segmentation then splits it by heading
 * and never lets a chunk cross a page, so every chunk knows its page and its section.
 *
 * Free of MJ dependencies, like the rest of this package.
 *
 * @module @memberjunction/document-parsing
 */

import pdfParse from 'pdf-parse';
import type { ParsedDocument } from './parse.js';
import { ToPdfParseInput } from './pdf-input.js';

/** The character that separates pages in {@link BuildStructuredPdfText} output. */
export const PAGE_BREAK = '\f';

/**
 * What separates two pages in structured text: the page break on a line of its own, so a heading
 * at the top of a page still starts a line (`^#` must match).
 */
export const PAGE_SEPARATOR = `\n${PAGE_BREAK}\n`;

/** Deepest Markdown heading level; deeper bookmarks are shown at this level. */
const MAX_HEADING_LEVEL = 6; // Markdown defines heading levels 1 through 6 only

/** Fewest bookmarks, with a resolvable page, that can frame a document. */
const MIN_TRUSTED_OUTLINE_ENTRIES = 2; // A single bookmark is usually the document title, not a structure

/** Above this share of placeholder titles ("Page 12"), the outline is ignored. */
const MAX_GENERIC_TITLE_SHARE = 0.5; // Half the entries being page labels means the outline is a page list, not sections

/** Above this share of titles sharing one numbered template, the outline is an enumeration. */
const MAX_TEMPLATE_SHARE = 0.8; // "Slide 1", "Slide 2", … — a per-page list that carries no section structure

/** Fewest entries before the enumeration test applies; two entries can share a template by chance. */
const MIN_ENTRIES_FOR_TEMPLATE_TEST = 3; // Below three entries a shared template is not evidence of an enumeration

/** One bookmark from a PDF's outline. */
export interface PdfOutlineEntry {
    /** The bookmark's title, as stored in the PDF (never passed through text extraction). */
    Title: string;
    /** The one-based page the bookmark points at, or `null` when it could not be resolved. */
    PageNumber: number | null;
    /** Nesting depth, one-based: top-level bookmarks are 1. */
    Depth: number;
}

/** A PDF read page by page. */
export interface ParsedPdf extends ParsedDocument {
    /** Text of each page, in page order. Index 0 is page 1. A page with no text is `''`. */
    PageTexts: string[];
    /** The bookmark outline in document order, flattened with depth. Empty when the PDF has none. */
    Outline: PdfOutlineEntry[];
}

/** Why an outline was or was not used to place headings. */
export type PdfOutlineVerdict = 'Trusted' | 'None' | 'TooFewEntries' | 'GenericTitles' | 'NonMonotonic' | 'Enumeration';

/** The result of judging an outline. */
export interface PdfOutlineAssessment {
    /** The verdict. Only `'Trusted'` outlines are used. */
    Verdict: PdfOutlineVerdict;
    /** The entries that point at a page inside the document, in document order. */
    Entries: PdfOutlineEntry[];
}

/** Structured text built from a parsed PDF. */
export interface StructuredPdfText {
    /** The text: pages separated by {@link PAGE_SEPARATOR}, headings as Markdown lines. */
    Text: string;
    /** How many pages the text covers. */
    PageCount: number;
    /** What was decided about the bookmark outline. */
    OutlineVerdict: PdfOutlineVerdict;
    /** Headings placed from the outline. */
    HeadingCount: number;
    /** Of those, how many replaced a line where the heading was printed (the rest were inserted). */
    HeadingsMatchedInText: number;
}

/** The subset of a pdf.js text item this module reads. */
interface PdfJsTextItem {
    str: string;
    transform: number[];
}

/** The subset of a pdf.js outline node this module reads. */
interface PdfJsOutlineNode {
    title?: string;
    dest?: string | PdfJsExplicitDestination | null;
    items?: PdfJsOutlineNode[];
}

/** An explicit destination: element 0 is a page reference or a zero-based page index. */
type PdfJsExplicitDestination = ReadonlyArray<PdfJsPageReference | number | string | null>;

/** A page reference object, as pdf.js passes it to `getPageIndex`. */
interface PdfJsPageReference {
    num: number;
    gen: number;
}

/** The subset of pdf.js's `PDFDocumentProxy` this module calls. */
interface PdfJsDocument {
    numPages: number;
    getOutline(): Promise<PdfJsOutlineNode[] | null>;
    getDestination(id: string): Promise<PdfJsExplicitDestination | null>;
    getPageIndex(ref: PdfJsPageReference): Promise<number>;
}

/** The subset of pdf.js's `PDFPageProxy` that pdf-parse hands to a page renderer. */
interface PdfJsPage {
    pageIndex: number;
    transport?: { pdfDocument?: PdfJsDocument };
    getTextContent(options: { normalizeWhitespace: boolean; disableCombineTextItems: boolean }): Promise<{ items: PdfJsTextItem[] }>;
}

/**
 * Read a PDF page by page, with its bookmark outline. A scanned PDF returns empty page texts
 * rather than throwing. `Text` matches {@link ParsePdf}'s.
 */
export async function ParsePdfPages(bytes: Uint8Array | Buffer): Promise<ParsedPdf> {
    const pageTexts: string[] = [];
    let outlinePromise: Promise<PdfOutlineEntry[]> | null = null;

    const renderPage = async (page: PdfJsPage): Promise<string> => {
        if (!outlinePromise && page.transport?.pdfDocument) {
            outlinePromise = readPdfOutline(page.transport.pdfDocument);
        }
        const text = await renderPageText(page);
        pageTexts[page.pageIndex] = text;
        if (outlinePromise) {
            // Resolve the outline while the document is still open; pdf-parse destroys it after the last page.
            await outlinePromise;
        }
        return text;
    };

    const parsed = await pdfParse(ToPdfParseInput(bytes), { pagerender: renderPage });
    const outline = outlinePromise ? await outlinePromise : [];
    const pageCount = typeof parsed.numpages === 'number' ? parsed.numpages : pageTexts.length;
    const title = typeof parsed.info?.Title === 'string' ? parsed.info.Title.trim() : '';
    return {
        Text: parsed.text?.trim() ?? '',
        PageTexts: Array.from({ length: pageCount }, (_, i) => pageTexts[i] ?? ''),
        Outline: outline,
        ...(title ? { Title: title } : {}),
        Pages: pageCount,
        ...(parsed.info ? { Info: parsed.info as Record<string, unknown> } : {}),
        ...(typeof parsed.version === 'string' ? { Version: parsed.version } : {}),
    };
}

/** A page's text, laid out the way pdf-parse's own renderer does: a new line whenever the baseline moves. */
async function renderPageText(page: PdfJsPage): Promise<string> {
    const content = await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false });
    let lastY: number | undefined;
    let text = '';
    for (const item of content.items) {
        const y = item.transform[5];
        text += lastY === undefined || lastY === y ? item.str : `\n${item.str}`;
        lastY = y;
    }
    return text;
}

/**
 * Read a document's bookmark outline, flattened in document order, resolving each bookmark to a
 * one-based page. A bookmark whose destination cannot be resolved keeps `PageNumber: null`. Never
 * throws: a broken outline yields what could be read.
 */
async function readPdfOutline(doc: PdfJsDocument): Promise<PdfOutlineEntry[]> {
    let roots: PdfJsOutlineNode[] | null;
    try {
        roots = await doc.getOutline();
    } catch {
        return [];
    }
    const entries: PdfOutlineEntry[] = [];
    const visit = async (nodes: readonly PdfJsOutlineNode[], depth: number): Promise<void> => {
        for (const node of nodes) {
            const title = (node.title ?? '').replace(/\s+/g, ' ').trim();
            entries.push({ Title: title, PageNumber: await resolveDestinationPage(doc, node.dest), Depth: depth });
            if (node.items && node.items.length > 0) {
                await visit(node.items, depth + 1);
            }
        }
    };
    await visit(roots ?? [], 1);
    return entries;
}

/** The one-based page a bookmark destination points at, or `null`. */
async function resolveDestinationPage(doc: PdfJsDocument, dest: PdfJsOutlineNode['dest']): Promise<number | null> {
    try {
        const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
        const target = explicit?.[0];
        if (typeof target === 'number' && Number.isInteger(target)) {
            return target + 1;
        }
        if (target && typeof target === 'object' && 'num' in target) {
            return (await doc.getPageIndex(target)) + 1;
        }
    } catch {
        // An unresolvable destination is reported as no page, not as a failure of the whole outline.
    }
    return null;
}

/**
 * Decide whether an outline can be trusted to frame the document. Rules, from PageIndex's
 * `embedded_toc.py`: enough entries pointing inside the document, pages that never go backwards in
 * document order, real titles rather than page labels, and not an enumeration ("Slide 1", "Slide 2").
 */
export function AssessPdfOutline(outline: readonly PdfOutlineEntry[], pageCount: number): PdfOutlineAssessment {
    if (outline.length === 0) {
        return { Verdict: 'None', Entries: [] };
    }
    const entries = outline.filter((e) => e.PageNumber !== null && e.PageNumber >= 1 && e.PageNumber <= pageCount && e.Title.length > 0);
    if (entries.length < MIN_TRUSTED_OUTLINE_ENTRIES) {
        return { Verdict: 'TooFewEntries', Entries: entries };
    }
    const generic = entries.filter((e) => /^(page|pg\.?|p\.?)\s*\d+$/i.test(e.Title)).length;
    if (generic / entries.length > MAX_GENERIC_TITLE_SHARE) {
        return { Verdict: 'GenericTitles', Entries: entries };
    }
    for (let i = 1; i < entries.length; i++) {
        if ((entries[i].PageNumber ?? 0) < (entries[i - 1].PageNumber ?? 0)) {
            return { Verdict: 'NonMonotonic', Entries: entries };
        }
    }
    if (isEnumeration(entries)) {
        return { Verdict: 'Enumeration', Entries: entries };
    }
    return { Verdict: 'Trusted', Entries: entries };
}

/** True when most titles are one template plus a counter, and the template is not a numbering unit. */
function isEnumeration(entries: readonly PdfOutlineEntry[]): boolean {
    if (entries.length < MIN_ENTRIES_FOR_TEMPLATE_TEST) {
        return false;
    }
    const counts = new Map<string, number>();
    for (const entry of entries) {
        const template = entry.Title.toLowerCase().replace(/[0-9]+/g, '#').replace(/\s+/g, ' ').trim();
        counts.set(template, (counts.get(template) ?? 0) + 1);
    }
    let topTemplate = '';
    let topCount = 0;
    for (const [template, count] of counts) {
        if (count > topCount) {
            topTemplate = template;
            topCount = count;
        }
    }
    if (!topTemplate.includes('#') || topCount / entries.length < MAX_TEMPLATE_SHARE) {
        return false;
    }
    // "Chapter 1", "Part 2" are coarse but real sections, not a per-page list.
    return !/^(chapter|part|section|article|appendix|book|unit|lesson|module|volume)\b/.test(topTemplate);
}

/**
 * Render a parsed PDF as structured text: pages joined by {@link PAGE_SEPARATOR}, and — when the
 * outline is trusted — a Markdown heading (`#` per level) for each bookmark on the page it targets.
 *
 * A bookmark replaces the line where its title is printed when it can be found on that page;
 * otherwise its heading is inserted at the top of the page (after any earlier heading placed there).
 * The bookmark's own title is used either way, because bookmark strings never pass through text
 * extraction and so are immune to its garbling. Lines of page text that already begin with `#` are
 * escaped (`\#`) so they are not mistaken for headings.
 */
export function BuildStructuredPdfText(parsed: Pick<ParsedPdf, 'PageTexts' | 'Outline'>): StructuredPdfText {
    const pageCount = parsed.PageTexts.length;
    if (parsed.PageTexts.every((text) => text.trim().length === 0)) {
        // A scanned PDF with zero extractable page text must stay empty even if it carries bookmarks.
        return { Text: '', PageCount: pageCount, OutlineVerdict: 'None', HeadingCount: 0, HeadingsMatchedInText: 0 };
    }
    const pages = parsed.PageTexts.map((text) => text.split('\n').map(escapeHeadingLookalike));
    const assessment = AssessPdfOutline(parsed.Outline, pageCount);
    let matched = 0;
    let placed = 0;
    if (assessment.Verdict === 'Trusted') {
        const cursors = new Array<number>(pageCount).fill(0);
        for (const entry of assessment.Entries) {
            const pageIndex = (entry.PageNumber ?? 1) - 1;
            const lines = pages[pageIndex];
            const heading = `${'#'.repeat(Math.min(entry.Depth, MAX_HEADING_LEVEL))} ${entry.Title}`;
            const found = findHeadingLine(lines, cursors[pageIndex], entry.Title);
            if (found) {
                if (found.Exact) {
                    lines[found.Index] = heading;
                    cursors[pageIndex] = found.Index + 1;
                } else {
                    // Prefix match on a body line (e.g. bookmark "Volunteer Roles" vs "Volunteer roles vary by site."):
                    // insert the heading above the line rather than overwriting the body text.
                    lines.splice(found.Index, 0, heading);
                    cursors[pageIndex] = found.Index + 2;
                }
                matched++;
            } else {
                lines.splice(cursors[pageIndex], 0, heading);
                cursors[pageIndex] += 1;
            }
            placed++;
        }
    }
    const text = pages.every((lines) => lines.join('').trim().length === 0)
        ? ''
        : pages.map((lines) => lines.join('\n').trim()).join(PAGE_SEPARATOR);
    return { Text: text, PageCount: pageCount, OutlineVerdict: assessment.Verdict, HeadingCount: placed, HeadingsMatchedInText: matched };
}

/** Escape a line that would read as a Markdown heading. */
function escapeHeadingLookalike(line: string): string {
    return /^\s*#/.test(line) ? line.replace(/^(\s*)#/, '$1\\#') : line;
}

interface HeadingLineMatch {
    readonly Index: number;
    readonly Exact: boolean;
}

/**
 * First line at or after `from` that prints the heading, distinguishing exact matches (safe to
 * replace) from word-bounded prefix matches (must insert above to preserve trailing body text).
 */
function findHeadingLine(lines: readonly string[], from: number, title: string): HeadingLineMatch | null {
    const wanted = NormalizeHeadingText(title);
    if (!wanted) {
        return null;
    }
    const prefix = `${wanted} `;
    for (let i = from; i < lines.length; i++) {
        const line = NormalizeHeadingText(lines[i]);
        if (line === wanted) {
            return { Index: i, Exact: true };
        }
        if (line.startsWith(prefix) && line.length - wanted.length <= wanted.length) {
            return { Index: i, Exact: false };
        }
    }
    return null;
}

/**
 * A heading reduced to what two renderings of it share: lowercase, leading section numbering
 * ("2.", "4.1", "IV.") removed, punctuation dropped, whitespace collapsed.
 */
export function NormalizeHeadingText(text: string): string {
    return text
        .toLowerCase()
        .replace(/^\s*(?:\d+(?:\.\d+)*[.)]?|[ivxlcdm]+[.)])\s+/, '')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
