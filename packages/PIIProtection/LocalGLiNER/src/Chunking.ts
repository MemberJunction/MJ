import type { PIISpan } from '@memberjunction/pii-protection';

// A roughly 300-word English window leaves room in GLiNER's context for labels.
export const DEFAULT_GLINER_CHUNK_CHARS = 1_500;
// Repeat enough prose that a multi-word entity crossing a seam can be seen intact.
export const DEFAULT_GLINER_OVERLAP_CHARS = 200;

/** A slice of the exact document with its original UTF-16 start offset. */
export interface GLiNERChunk {
    Start: number;
    Text: string;
}

function splitsPair(text: string, index: number): boolean {
    return /[\uD800-\uDBFF]/.test(text.charAt(index - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(index));
}

/**
 * Scan forward once. Prefer whitespace at both edges, falling back to a hard split
 * for unbroken input. A surrogate pair stays intact even when the stride is one.
 */
export function ChunkGLiNERText(
    text: string,
    chunkChars = DEFAULT_GLINER_CHUNK_CHARS,
    overlapChars = DEFAULT_GLINER_OVERLAP_CHARS
): GLiNERChunk[] {
    if (!Number.isSafeInteger(chunkChars) || chunkChars < 2 ||
        !Number.isSafeInteger(overlapChars) || overlapChars < 0 || overlapChars >= chunkChars) {
        throw new RangeError('GLiNER requires ChunkChars >= 2 and 0 <= OverlapChars < ChunkChars');
    }
    const chunks: GLiNERChunk[] = [];
    let start = 0;
    let scan = 0;
    let boundary = 0;
    let lastBoundary = 0;
    let previousEnd = 0;
    while (start < text.length) {
        let end = Math.min(text.length, start + chunkChars);
        if (splitsPair(text, end)) end--;
        while (scan < end) {
            if (/\s/u.test(text[scan])) lastBoundary = scan + 1;
            scan++;
        }
        if (end < text.length && lastBoundary > Math.max(previousEnd, start + overlapChars)) end = lastBoundary;
        chunks.push({ Start: start, Text: text.slice(start, end) });
        if (end === text.length) break;
        previousEnd = end;
        let next = Math.max(start + 1, end - overlapChars);
        if (splitsPair(text, next)) next++;
        // Moving forward to a word boundary only shortens overlap. Never skip unseen content.
        boundary = Math.max(boundary, next);
        while (boundary < end && !/\s/u.test(text[boundary - 1])) boundary++;
        start = boundary < end ? boundary : next;
    }
    return chunks;
}

/** Keep the best score for each exact (type, start, end) match across overlapping windows. */
export function MergeGLiNERSpans(chunks: readonly GLiNERChunk[], spans: readonly PIISpan[][]): PIISpan[] {
    const best = new Map<string, PIISpan>();
    if (chunks.length !== spans.length) throw new Error('Missing GLiNER chunk results');
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        for (const span of spans[i]) {
            if (!Number.isSafeInteger(span.Start) || !Number.isSafeInteger(span.End) ||
                span.Start < 0 || span.End > chunk.Text.length || span.Start >= span.End ||
                splitsPair(chunk.Text, span.Start) || splitsPair(chunk.Text, span.End) || !Number.isFinite(span.Score)) {
                throw new Error('Invalid GLiNER span');
            }
            const start = span.Start + chunk.Start;
            const end = span.End + chunk.Start;
            const key = `${start}:${end}:${span.EntityType}`;
            if ((best.get(key)?.Score ?? -Infinity) < span.Score) {
                best.set(key, { ...span, Start: start, End: end });
            }
        }
    }
    return [...best.values()].sort((a, b) => a.Start - b.Start || b.End - a.End);
}
