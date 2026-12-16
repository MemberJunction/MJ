/**
 * @fileoverview Turns the grounding evidence locator recorded on a Canon graph edge into a highlighted
 * passage of the cited chunk, for review briefs.
 *
 * `GraphStage` stores each extraction's grounding locator on the edge's `Attributes` as
 * `{ "Evidence": { Status, StartOffset, EndOffset, Coverage } }` (with offsets into the cited chunk's
 * `Text`, never duplicating verbatim source text onto the edge row so source text inherits the exact
 * read permissions of `MJ: Content Item Chunks`). Legacy edges carrying `SourceText` are also
 * handled safely: every highlight is sliced strictly out of `chunkText` already loaded as the viewer.
 *
 * @module @memberjunction/ai-agents
 */

import { SafeJSONParse } from '@memberjunction/global';
import type { CanonReviewBriefEvidenceHighlight } from './CanonReviewBriefBuilder';

/** Characters of chunk text shown on each side of the highlighted passage. */
export const EVIDENCE_HIGHLIGHT_CONTEXT_CHARS = 160; // About two lines of context either side in the review panel

/** Longest highlighted passage kept; a longer one is cut with an ellipsis so one quote cannot flood a brief. */
const MAX_EVIDENCE_HIGHLIGHT_MATCH_CHARS = 600; // Matches the extractor's quote ceiling in practice (~100 words)

/** Statuses for which the extractor located the quote in the chunk text. */
const GROUNDED_STATUSES = new Set(['Exact', 'Normalized', 'Fuzzy']);

/** The evidence locator fields this module reads from an edge's `Attributes.Evidence`. */
export interface StoredEdgeEvidence {
    readonly Status: string;
    readonly Quote: string | null;
    /** Optional legacy verbatim passage (omitted on new edges so source text stays permission-bound to the chunk). */
    readonly SourceText: string | null;
    readonly StartOffset: number | null;
    readonly EndOffset: number | null;
}

/**
 * Reads located evidence from a graph edge's `Attributes` JSON. Returns `null` when there is none, when the quote
 * was not located at extraction time, or when neither valid offsets nor a legacy `SourceText` are present.
 */
export function ParseStoredEdgeEvidence(attributesJson: string | null | undefined): StoredEdgeEvidence | null {
    if (!attributesJson) {
        return null;
    }
    const parsed = SafeJSONParse<Record<string, object | string | number | boolean | null>>(attributesJson);
    const evidence = parsed && typeof parsed === 'object' ? parsed['Evidence'] : null;
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
        return null;
    }
    const record = evidence as Record<string, string | number | null | undefined>;
    if (typeof record.Status !== 'string' || !GROUNDED_STATUSES.has(record.Status)) {
        return null;
    }
    const startOffset = typeof record.StartOffset === 'number' && Number.isInteger(record.StartOffset) && record.StartOffset >= 0
        ? record.StartOffset
        : null;
    const endOffset = typeof record.EndOffset === 'number' && Number.isInteger(record.EndOffset) && record.EndOffset > 0
        ? record.EndOffset
        : null;
    const hasValidOffsets = startOffset !== null && endOffset !== null && endOffset > startOffset;
    const sourceText = typeof record.SourceText === 'string' && record.SourceText.length > 0 ? record.SourceText : null;
    if (!hasValidOffsets && !sourceText) {
        return null;
    }
    return {
        Status: record.Status,
        Quote: typeof record.Quote === 'string' ? record.Quote : null,
        SourceText: sourceText,
        StartOffset: startOffset,
        EndOffset: endOffset,
    };
}

/**
 * Cuts the evidence passage out of `chunkText` with surrounding context. Always reads exclusively from
 * `chunkText` (loaded under the viewer's own chunk read permissions); returns `null` when `chunkText`
 * is missing or the located span is out of bounds.
 */
export function BuildEvidenceHighlight(
    chunkText: string | null | undefined,
    evidence: StoredEdgeEvidence,
): CanonReviewBriefEvidenceHighlight | null {
    if (!chunkText) {
        return null;
    }
    const range = locatePassage(chunkText, evidence);
    if (!range) {
        return null;
    }
    const matchEnd = Math.min(range.End, range.Start + MAX_EVIDENCE_HIGHLIGHT_MATCH_CHARS);
    const matchText = chunkText.slice(range.Start, matchEnd);
    if (matchText.trim().length === 0) {
        return null;
    }
    const beforeStart = Math.max(0, range.Start - EVIDENCE_HIGHLIGHT_CONTEXT_CHARS);
    const afterEnd = Math.min(chunkText.length, range.End + EVIDENCE_HIGHLIGHT_CONTEXT_CHARS);
    return {
        Status: evidence.Status,
        Quote: evidence.Quote,
        Before: `${beforeStart > 0 ? '…' : ''}${chunkText.slice(beforeStart, range.Start)}`,
        Match: `${matchText}${matchEnd < range.End ? '…' : ''}`,
        After: `${chunkText.slice(range.End, afterEnd)}${afterEnd < chunkText.length ? '…' : ''}`,
    };
}

function locatePassage(chunkText: string, evidence: StoredEdgeEvidence): { Start: number; End: number } | null {
    const { StartOffset: start, EndOffset: end, SourceText: passage } = evidence;
    const offsetsInBounds = start !== null && end !== null && start >= 0 && end > start && end <= chunkText.length;
    if (passage) {
        if (offsetsInBounds && chunkText.slice(start, end) === passage) {
            return { Start: start, End: end };
        }
        const found = chunkText.indexOf(passage);
        return found >= 0 ? { Start: found, End: found + passage.length } : null;
    }
    if (offsetsInBounds) {
        return { Start: start, End: end };
    }
    return null;
}
