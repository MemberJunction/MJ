/**
 * @fileoverview Page-aware text: the form-feed convention, structure detection, and the split that
 * keeps every segment on one page.
 *
 * Extractors that know where pages end (the PDF extractor in `@memberjunction/content-pipeline`,
 * via `@memberjunction/document-parsing`) write a form feed (`\f`) between pages. That one character
 * survives storage, cleaning and segmentation, so page numbers need no side channel: any segmenter's
 * output can be split at the breaks and numbered by counting them.
 *
 * @module @memberjunction/ai-segmentation
 */

import type { ContentPage, RawSegment } from './Segmentation.types';

/** The character that separates pages in page-aware text. */
export const PAGE_BREAK_CHAR = '\f';

/** What structure a piece of text carries, as far as segmenter choice is concerned. */
export interface TextStructure {
    /** At least one ATX Markdown heading line (`#` to `######` followed by a space). */
    HasMarkdownHeadings: boolean;
    /** At least one HTML `<h1>`-`<h6>` element. */
    HasHtmlHeadings: boolean;
    /** At least one page break ({@link PAGE_BREAK_CHAR}). */
    HasPageBreaks: boolean;
}

/** Detect the structure markers a segmenter could use. Cheap: three regex tests. */
export function DetectTextStructure(text: string): TextStructure {
    return {
        HasMarkdownHeadings: /^#{1,6}[ \t]+\S/m.test(text),
        HasHtmlHeadings: /<h[1-6][\s>]/i.test(text),
        HasPageBreaks: text.includes(PAGE_BREAK_CHAR),
    };
}

/**
 * How many page breaks sit in the text's leading whitespace. Cleaning trims text, so a document whose
 * first pages are blank loses those breaks; add this count to the first page number before cleaning
 * so page numbers still match the source.
 */
export function CountLeadingPageBreaks(text: string): number {
    let count = 0;
    for (const ch of text) {
        if (ch === PAGE_BREAK_CHAR) {
            count++;
        } else if (!/\s/.test(ch)) {
            break;
        }
    }
    return count;
}

/** Split page-aware text into pages. Blank pages are dropped; the others keep their true number. */
export function SplitTextIntoPages(text: string, firstPageNumber = 1): ContentPage[] {
    return text
        .split(PAGE_BREAK_CHAR)
        .map((pageText, index) => ({ PageNumber: firstPageNumber + index, Text: pageText.trim() }))
        .filter((page) => page.Text.length > 0);
}

/** Count of page breaks in `text` before `end`. */
function breaksBefore(text: string, end: number): number {
    let count = 0;
    for (let i = text.indexOf(PAGE_BREAK_CHAR); i >= 0 && i < end; i = text.indexOf(PAGE_BREAK_CHAR, i + 1)) {
        count++;
    }
    return count;
}

/** Positions of the page breaks in `text` within `[from, to)`. */
function breakPositions(text: string, from: number, to: number): number[] {
    const positions: number[] = [];
    for (let i = text.indexOf(PAGE_BREAK_CHAR, from); i >= 0 && i < to; i = text.indexOf(PAGE_BREAK_CHAR, i + 1)) {
        positions.push(i);
    }
    return positions;
}

/**
 * Split one raw segment at the page breaks inside it, so no piece crosses a page, and give each piece
 * its page number.
 *
 * `sourceText` is the text the segmenter read (its offsets index into it); `firstPageNumber` is the
 * page that text starts on. The segment's own text may differ from the source slice — a heading
 * prefix, trimmed ends — so pieces are taken from the segment's text, split at its page breaks, and
 * numbered from the page where the segment's first non-blank character sits. Blank pieces (blank
 * pages) are dropped but still advance the page number.
 *
 * A segment without a `StartOffset` cannot be placed: it keeps its text with the breaks turned into
 * newlines, and no page number. A segment that already has a `PageNumber` is left as it is.
 */
export function SplitSegmentAtPageBreaks(segment: RawSegment, sourceText: string, firstPageNumber = 1): RawSegment[] {
    if (segment.PageNumber !== undefined || !segment.Text) {
        return [segment];
    }
    if (segment.StartOffset === undefined) {
        return [{ ...segment, Text: segment.Text.split(PAGE_BREAK_CHAR).join('\n') }];
    }
    const start = segment.StartOffset;
    const end = Math.min(segment.EndOffset ?? sourceText.length, sourceText.length);
    let firstContent = start;
    while (firstContent < end && /\s/.test(sourceText[firstContent])) {
        firstContent++;
    }
    const startPage = firstPageNumber + breaksBefore(sourceText, firstContent);
    const body = segment.Text.trimStart();
    const parts = body.split(PAGE_BREAK_CHAR);
    if (parts.length === 1) {
        return [{ ...segment, PageNumber: startPage }];
    }
    const breaks = breakPositions(sourceText, firstContent, end);
    const offsetsAgree = breaks.length >= parts.length - 1;
    const pieces: RawSegment[] = [];
    parts.forEach((part, index) => {
        const text = part.trim();
        if (text.length === 0) {
            return;
        }
        pieces.push({
            ...segment,
            Text: text,
            StartOffset: offsetsAgree && index > 0 ? breaks[index - 1] + 1 : start,
            EndOffset: offsetsAgree && index < parts.length - 1 ? breaks[index] : segment.EndOffset,
            PageNumber: startPage + index,
        });
    });
    return pieces;
}

/**
 * Split every raw segment at page breaks (see {@link SplitSegmentAtPageBreaks}), keeping the
 * parent links valid: a `ParentIndex` that pointed at segment *n* points at the first piece of *n*.
 * Continuation pieces of one section become siblings with the same title, exactly as pieces split
 * for the token ceiling do.
 */
export function SplitSegmentsAtPageBreaks(segments: readonly RawSegment[], sourceText: string, firstPageNumber = 1): RawSegment[] {
    const firstPieceIndex: number[] = [];
    const pieceCount: number[] = [];
    const expanded: { Piece: RawSegment; OriginalParent: number | undefined }[] = [];
    segments.forEach((segment) => {
        firstPieceIndex.push(expanded.length);
        const pieces = SplitSegmentAtPageBreaks(segment, sourceText, firstPageNumber);
        pieceCount.push(pieces.length);
        for (const piece of pieces) {
            expanded.push({ Piece: piece, OriginalParent: segment.ParentIndex });
        }
    });
    return expanded.map(({ Piece, OriginalParent }) => {
        if (OriginalParent === undefined) {
            return Piece;
        }
        // A parent that produced no pieces (it was all blank pages) leaves its children without a parent.
        return { ...Piece, ParentIndex: (pieceCount[OriginalParent] ?? 0) > 0 ? firstPieceIndex[OriginalParent] : undefined };
    });
}
