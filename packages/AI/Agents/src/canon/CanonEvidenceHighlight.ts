/**
 * @fileoverview Turns the verbatim evidence recorded on a Canon graph edge into a highlighted passage of the cited
 * chunk, for review briefs.
 *
 * `GraphStage` stores each extraction's located evidence quote on the edge's `Attributes` as
 * `{ "Evidence": { Status, Quote, SourceText, StartOffset, EndOffset } }`, with offsets into the cited chunk's
 * `Text` (`@memberjunction/content-pipeline`, `EvidenceAligner`). This module reads that record and cuts the
 * matching passage, with a little context on each side, out of chunk text the reviewer is already allowed to read.
 * The stored offsets are re-checked against the chunk text before use, because a chunk can be re-segmented after
 * extraction; when they no longer point at the stored passage, the passage is searched for instead, and when it
 * cannot be found no highlight is shown.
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

/** The evidence fields this module needs from an edge's `Attributes.Evidence`. */
export interface StoredEdgeEvidence {
    readonly Status: string;
    readonly Quote: string | null;
    readonly SourceText: string;
    readonly StartOffset: number | null;
    readonly EndOffset: number | null;
}

/**
 * Reads located evidence from a graph edge's `Attributes` JSON. Returns `null` when there is none, when the quote
 * was not located at extraction time, or when the JSON does not have the expected shape.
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
    if (typeof record.SourceText !== 'string' || record.SourceText.length === 0) {
        return null;
    }
    return {
        Status: record.Status,
        Quote: typeof record.Quote === 'string' ? record.Quote : null,
        SourceText: record.SourceText,
        StartOffset: typeof record.StartOffset === 'number' ? record.StartOffset : null,
        EndOffset: typeof record.EndOffset === 'number' ? record.EndOffset : null,
    };
}

/**
 * Cuts the evidence passage out of `chunkText` with surrounding context. Uses the stored offsets when they still
 * point at the stored passage, otherwise searches for it; returns `null` when the passage is not in the text.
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
    const beforeStart = Math.max(0, range.Start - EVIDENCE_HIGHLIGHT_CONTEXT_CHARS);
    const afterEnd = Math.min(chunkText.length, range.End + EVIDENCE_HIGHLIGHT_CONTEXT_CHARS);
    return {
        Status: evidence.Status,
        Quote: evidence.Quote,
        Before: `${beforeStart > 0 ? '…' : ''}${chunkText.slice(beforeStart, range.Start)}`,
        Match: `${chunkText.slice(range.Start, matchEnd)}${matchEnd < range.End ? '…' : ''}`,
        After: `${chunkText.slice(range.End, afterEnd)}${afterEnd < chunkText.length ? '…' : ''}`,
    };
}

function locatePassage(chunkText: string, evidence: StoredEdgeEvidence): { Start: number; End: number } | null {
    const { StartOffset: start, EndOffset: end, SourceText: passage } = evidence;
    if (start !== null && end !== null && start >= 0 && end <= chunkText.length && chunkText.slice(start, end) === passage) {
        return { Start: start, End: end };
    }
    const found = chunkText.indexOf(passage);
    return found >= 0 ? { Start: found, End: found + passage.length } : null;
}
