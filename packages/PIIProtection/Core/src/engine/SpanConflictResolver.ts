/**
 * Deterministic span conflict resolver.
 *
 * Filters below threshold, sorts by `(Priority DESC, Score DESC, SpanLength DESC, Start ASC)`,
 * greedily resolves overlaps (merging overlapping/adjacent spans of identical `EntityType`),
 * and returns final spans sorted by `Start ASC`.
 */

import type { PIIEntityType, PIISpan } from '../types.js';

/** Options controlling span threshold filtering and conflict resolution. */
export interface SpanConflictResolutionOptions {
    ScoreThreshold: number;
    EntityScoreThresholds?: Readonly<Partial<Record<PIIEntityType, number>>>;
}

/** Returns the effective acceptance threshold for a given entity type. */
export function GetEffectiveThreshold(
    entityType: PIIEntityType,
    options: SpanConflictResolutionOptions
): number {
    const override = options.EntityScoreThresholds?.[entityType];
    return override !== undefined ? override : options.ScoreThreshold;
}

/** Sorts spans by `(Priority DESC, Score DESC, SpanLength DESC, Start ASC)`. */
function compareForArbitration(a: PIISpan, b: PIISpan): number {
    if (a.Priority !== b.Priority) {
        return b.Priority - a.Priority;
    }
    if (a.Score !== b.Score) {
        return b.Score - a.Score;
    }
    const lenA = a.End - a.Start;
    const lenB = b.End - b.Start;
    if (lenA !== lenB) {
        return lenB - lenA;
    }
    return a.Start - b.Start;
}

/** Returns true when two spans overlap or touch (`a.Start <= b.End && a.End >= b.Start`). */
function overlapsOrAdjacent(a: PIISpan, b: PIISpan): boolean {
    return a.Start <= b.End && a.End >= b.Start;
}

/** Returns true when two spans strictly overlap (`a.Start < b.End && a.End > b.Start`). */
function strictlyOverlaps(a: PIISpan, b: PIISpan): boolean {
    return a.Start < b.End && a.End > b.Start;
}

/** Merges same-type overlapping/adjacent spans while preserving highest score and priority. */
function mergeSameTypeSpans(accepted: PIISpan, incoming: PIISpan): PIISpan {
    const keepIncomingTrace = incoming.Score > accepted.Score;
    return {
        Start: Math.min(accepted.Start, incoming.Start),
        End: Math.max(accepted.End, incoming.End),
        EntityType: accepted.EntityType,
        Score: Math.max(accepted.Score, incoming.Score),
        Priority: Math.max(accepted.Priority, incoming.Priority),
        RawValue: accepted.RawValue,
        Trace: keepIncomingTrace ? incoming.Trace : accepted.Trace,
    };
}

/**
 * Filters spans below threshold, resolves overlaps deterministically, and returns spans sorted by `Start ASC`.
 */
export function ResolveSpanConflicts(
    spans: readonly PIISpan[],
    options: SpanConflictResolutionOptions
): PIISpan[] {
    const eligible = spans.filter(
        (span) => span.End > span.Start && span.Score >= GetEffectiveThreshold(span.EntityType, options)
    );
    if (eligible.length === 0) {
        return [];
    }

    const sorted = [...eligible].sort(compareForArbitration);
    const accepted: PIISpan[] = [];

    for (const candidate of sorted) {
        let merged = false;
        let blocked = false;
        for (let i = 0; i < accepted.length; i++) {
            const existing = accepted[i];
            if (existing.EntityType === candidate.EntityType && overlapsOrAdjacent(existing, candidate)) {
                accepted[i] = mergeSameTypeSpans(existing, candidate);
                merged = true;
                break;
            }
            if (strictlyOverlaps(existing, candidate)) {
                blocked = true;
                break;
            }
        }
        if (!merged && !blocked) {
            accepted.push({ ...candidate });
        }
    }

    // Re-run a quick merge pass in case a bridge span united two previously disjoint same-type spans.
    accepted.sort((a, b) => (a.Start !== b.Start ? a.Start - b.Start : a.End - b.End));
    const finalSpans: PIISpan[] = [accepted[0]];
    for (let i = 1; i < accepted.length; i++) {
        const prev = finalSpans[finalSpans.length - 1];
        const curr = accepted[i];
        if (prev.EntityType === curr.EntityType && overlapsOrAdjacent(prev, curr)) {
            finalSpans[finalSpans.length - 1] = mergeSameTypeSpans(prev, curr);
        } else {
            finalSpans.push(curr);
        }
    }
    return finalSpans;
}
