/**
 * Deterministic `O(k log k)` span conflict resolver backed by a balanced AVL disjoint-interval tree.
 *
 * Filters below threshold, sorts by `(Priority DESC, Score DESC, SpanLength DESC, Start ASC)`,
 * greedily resolves overlaps (merging overlapping/adjacent spans of identical `EntityType` while
 * re-checking the merged extent against all accepted spans so final spans are strictly disjoint
 * without exposing covered text), and returns final spans sorted by `Start ASC`.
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

interface IntervalNode {
    Span: PIISpan;
    Left: IntervalNode | null;
    Right: IntervalNode | null;
    Height: number;
}

function nodeHeight(node: IntervalNode | null): number {
    return node ? node.Height : 0;
}

function updateHeight(node: IntervalNode): void {
    node.Height = 1 + Math.max(nodeHeight(node.Left), nodeHeight(node.Right));
}

function rotateRight(y: IntervalNode): IntervalNode {
    const x = y.Left!;
    y.Left = x.Right;
    x.Right = y;
    updateHeight(y);
    updateHeight(x);
    return x;
}

function rotateLeft(x: IntervalNode): IntervalNode {
    const y = x.Right!;
    x.Right = y.Left;
    y.Left = x;
    updateHeight(x);
    updateHeight(y);
    return y;
}

function rebalance(node: IntervalNode): IntervalNode {
    updateHeight(node);
    const balance = nodeHeight(node.Left) - nodeHeight(node.Right);
    if (balance > 1) {
        if (node.Left && nodeHeight(node.Left.Right) > nodeHeight(node.Left.Left)) {
            node.Left = rotateLeft(node.Left);
        }
        return rotateRight(node);
    }
    if (balance < -1) {
        if (node.Right && nodeHeight(node.Right.Left) > nodeHeight(node.Right.Right)) {
            node.Right = rotateRight(node.Right);
        }
        return rotateLeft(node);
    }
    return node;
}

/**
 * Balanced AVL tree maintaining a set of strictly disjoint intervals (`a.End <= b.Start`)
 * keyed by `Start`. Provides `O(log k + m)` range overlap queries and `O(log k)` insert/delete.
 */
class DisjointIntervalTree {
    private root: IntervalNode | null = null;

    public Insert(span: PIISpan): void {
        this.root = this.insertNode(this.root, span);
    }

    public Delete(startKey: number): void {
        this.root = this.deleteNode(this.root, startKey);
    }

    public FindTouchingOrOverlapping(start: number, end: number): PIISpan[] {
        const result: PIISpan[] = [];
        this.queryTouching(this.root, start, end, result);
        return result;
    }

    public ToSortedArray(): PIISpan[] {
        const result: PIISpan[] = [];
        this.collectInOrder(this.root, result);
        return result;
    }

    private insertNode(node: IntervalNode | null, span: PIISpan): IntervalNode {
        if (!node) {
            return { Span: span, Left: null, Right: null, Height: 1 };
        }
        if (span.Start < node.Span.Start) {
            node.Left = this.insertNode(node.Left, span);
        } else {
            node.Right = this.insertNode(node.Right, span);
        }
        return rebalance(node);
    }

    private deleteNode(node: IntervalNode | null, startKey: number): IntervalNode | null {
        if (!node) {
            return null;
        }
        if (startKey < node.Span.Start) {
            node.Left = this.deleteNode(node.Left, startKey);
        } else if (startKey > node.Span.Start) {
            node.Right = this.deleteNode(node.Right, startKey);
        } else {
            if (!node.Left) {
                return node.Right;
            }
            if (!node.Right) {
                return node.Left;
            }
            let successor = node.Right;
            while (successor.Left) {
                successor = successor.Left;
            }
            node.Span = successor.Span;
            node.Right = this.deleteNode(node.Right, successor.Span.Start);
        }
        return rebalance(node);
    }

    private queryTouching(node: IntervalNode | null, start: number, end: number, out: PIISpan[]): void {
        if (!node) {
            return;
        }
        // Because stored intervals are strictly disjoint, every left-subtree interval has End <= node.Start.
        if (node.Left && node.Span.Start >= start) {
            this.queryTouching(node.Left, start, end, out);
        }
        if (node.Span.Start <= end && node.Span.End >= start) {
            out.push(node.Span);
        }
        // Every right-subtree interval has Start >= node.End.
        if (node.Right && node.Span.End <= end) {
            this.queryTouching(node.Right, start, end, out);
        }
    }

    private collectInOrder(node: IntervalNode | null, out: PIISpan[]): void {
        if (!node) {
            return;
        }
        this.collectInOrder(node.Left, out);
        out.push(node.Span);
        this.collectInOrder(node.Right, out);
    }
}

/** Fast linear check for the common match-dense case where eligible spans have zero overlaps/merges. */
function tryFastPathDisjoint(eligible: readonly PIISpan[]): PIISpan[] | null {
    const byStart = [...eligible].sort((a, b) => (a.Start !== b.Start ? a.Start - b.Start : a.End - b.End));
    for (let i = 1; i < byStart.length; i++) {
        const prev = byStart[i - 1];
        const curr = byStart[i];
        if (prev.End > curr.Start) {
            return null;
        }
        if (prev.End === curr.Start && prev.EntityType === curr.EntityType) {
            return null;
        }
    }
    return byStart.map((span) => ({ ...span }));
}

/**
 * Attempts to insert or merge `candidate` into the strictly disjoint interval tree while
 * re-checking the full merged extent against every conflicting accepted span.
 */
function tryInsertCandidate(tree: DisjointIntervalTree, candidate: PIISpan): void {
    let nearby = tree.FindTouchingOrOverlapping(candidate.Start, candidate.End);
    if (nearby.length === 0) {
        tree.Insert({ ...candidate });
        return;
    }

    let merged: PIISpan = { ...candidate };
    const sameTypeToRemove = new Map<number, PIISpan>();

    // Step 1: Expand to fixed point over all touching/overlapping same-type spans.
    while (true) {
        let expanded = false;
        for (const existing of nearby) {
            if (existing.EntityType === merged.EntityType && !sameTypeToRemove.has(existing.Start)) {
                sameTypeToRemove.set(existing.Start, existing);
                const next = mergeSameTypeSpans(existing, merged);
                if (next.Start < merged.Start || next.End > merged.End) {
                    expanded = true;
                }
                merged = next;
            }
        }
        if (!expanded) {
            break;
        }
        nearby = tree.FindTouchingOrOverlapping(merged.Start, merged.End);
    }

    // Step 2: Re-check the final merged extent against all strictly overlapping different-type spans.
    const diffTypeToRemove: number[] = [];
    for (const existing of nearby) {
        if (sameTypeToRemove.has(existing.Start)) {
            continue;
        }
        if (strictlyOverlaps(existing, merged)) {
            const coversExisting = merged.Start <= existing.Start && merged.End >= existing.End;
            if (coversExisting && compareForArbitration(merged, existing) <= 0) {
                diffTypeToRemove.push(existing.Start);
            } else {
                return;
            }
        }
    }

    for (const startKey of sameTypeToRemove.keys()) {
        tree.Delete(startKey);
    }
    for (const startKey of diffTypeToRemove) {
        tree.Delete(startKey);
    }
    tree.Insert(merged);
}

/**
 * Filters spans below threshold, resolves overlaps deterministically in `O(k log k)` time,
 * and returns strictly disjoint spans sorted by `Start ASC`.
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
    if (eligible.length === 1) {
        return [{ ...eligible[0] }];
    }

    const fastPath = tryFastPathDisjoint(eligible);
    if (fastPath !== null) {
        return fastPath;
    }

    const sorted = [...eligible].sort(compareForArbitration);
    const tree = new DisjointIntervalTree();
    for (const candidate of sorted) {
        tryInsertCandidate(tree, candidate);
    }
    return tree.ToSortedArray();
}
