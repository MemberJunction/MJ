/**
 * Deterministic `O(k log k)` span conflict resolver backed by balanced AVL disjoint-interval trees.
 *
 * Filters below threshold, sorts by `(Priority DESC, Score DESC, SpanLength DESC, Start ASC)`,
 * preserves the highest-ranking winner on every covered character, retains any uncovered
 * non-overlapped fragments of lower-priority spans so zero covered text is ever exposed,
 * merges adjacent same-type spans, and returns strictly disjoint spans sorted by `Start ASC`.
 */

import type { PIIEntityType, PIISpan } from '../types.js';

/** Options controlling span threshold filtering and conflict resolution. */
export interface SpanConflictResolutionOptions {
    ScoreThreshold: number;
    EntityScoreThresholds?: Readonly<Partial<Record<PIIEntityType, number>>>;
}

interface IntervalBounds {
    Start: number;
    End: number;
}

interface IntervalNode<T extends IntervalBounds> {
    Item: T;
    Left: IntervalNode<T> | null;
    Right: IntervalNode<T> | null;
    Height: number;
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

/** Merges same-type adjacent/overlapping spans while preserving highest score and priority. */
function mergeSameTypeSpans(left: PIISpan, right: PIISpan): PIISpan {
    const keepRightTrace = right.Score > left.Score;
    const merged: PIISpan = {
        Start: Math.min(left.Start, right.Start),
        End: Math.max(left.End, right.End),
        EntityType: left.EntityType,
        Score: Math.max(left.Score, right.Score),
        Priority: Math.max(left.Priority, right.Priority),
    };
    if (left.RawValue !== undefined && right.RawValue !== undefined && left.End === right.Start) {
        merged.RawValue = left.RawValue + right.RawValue;
    }
    const chosenTrace = keepRightTrace ? right.Trace : left.Trace;
    if (chosenTrace !== undefined) {
        merged.Trace = chosenTrace;
    }
    return merged;
}

function nodeHeight<T extends IntervalBounds>(node: IntervalNode<T> | null): number {
    return node ? node.Height : 0;
}

function updateHeight<T extends IntervalBounds>(node: IntervalNode<T>): void {
    node.Height = 1 + Math.max(nodeHeight(node.Left), nodeHeight(node.Right));
}

function rotateRight<T extends IntervalBounds>(y: IntervalNode<T>): IntervalNode<T> {
    const x = y.Left!;
    y.Left = x.Right;
    x.Right = y;
    updateHeight(y);
    updateHeight(x);
    return x;
}

function rotateLeft<T extends IntervalBounds>(x: IntervalNode<T>): IntervalNode<T> {
    const y = x.Right!;
    x.Right = y.Left;
    y.Left = x;
    updateHeight(x);
    updateHeight(y);
    return y;
}

function rebalance<T extends IntervalBounds>(node: IntervalNode<T>): IntervalNode<T> {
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
 * keyed by `Start`. Provides `O(log k + m)` range queries and `O(log k)` insert/delete.
 */
class DisjointIntervalTree<T extends IntervalBounds> {
    private root: IntervalNode<T> | null = null;

    public Insert(item: T): void {
        this.root = this.insertNode(this.root, item);
    }

    public Delete(startKey: number): void {
        this.root = this.deleteNode(this.root, startKey);
    }

    public FindTouchingOrOverlapping(start: number, end: number): T[] {
        const result: T[] = [];
        this.queryTouching(this.root, start, end, result);
        return result;
    }

    public ToSortedArray(): T[] {
        const result: T[] = [];
        this.collectInOrder(this.root, result);
        return result;
    }

    private insertNode(node: IntervalNode<T> | null, item: T): IntervalNode<T> {
        if (!node) {
            return { Item: item, Left: null, Right: null, Height: 1 };
        }
        if (item.Start < node.Item.Start) {
            node.Left = this.insertNode(node.Left, item);
        } else {
            node.Right = this.insertNode(node.Right, item);
        }
        return rebalance(node);
    }

    private deleteNode(node: IntervalNode<T> | null, startKey: number): IntervalNode<T> | null {
        if (!node) {
            return null;
        }
        if (startKey < node.Item.Start) {
            node.Left = this.deleteNode(node.Left, startKey);
        } else if (startKey > node.Item.Start) {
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
            node.Item = successor.Item;
            node.Right = this.deleteNode(node.Right, successor.Item.Start);
        }
        return rebalance(node);
    }

    private queryTouching(node: IntervalNode<T> | null, start: number, end: number, out: T[]): void {
        if (!node) {
            return;
        }
        // Because stored intervals are strictly disjoint, every left-subtree interval has End <= node.Start.
        if (node.Left && node.Item.Start >= start) {
            this.queryTouching(node.Left, start, end, out);
        }
        if (node.Item.Start <= end && node.Item.End >= start) {
            out.push(node.Item);
        }
        // Every right-subtree interval has Start >= node.End.
        if (node.Right && node.Item.End <= end) {
            this.queryTouching(node.Right, start, end, out);
        }
    }

    private collectInOrder(node: IntervalNode<T> | null, out: T[]): void {
        if (!node) {
            return;
        }
        this.collectInOrder(node.Left, out);
        out.push(node.Item);
        this.collectInOrder(node.Right, out);
    }
}

/** Checks in `O(k)` whether `spans` are already sorted by `Start ASC`, strictly disjoint, and need no same-type merge. */
function isSortedDisjoint(spans: readonly PIISpan[]): boolean {
    for (let i = 1; i < spans.length; i++) {
        const prev = spans[i - 1];
        const curr = spans[i];
        if (prev.End > curr.Start) {
            return false;
        }
        if (prev.End === curr.Start && prev.EntityType === curr.EntityType) {
            return false;
        }
    }
    return true;
}

/** Fast linear check for the common match-dense case where eligible spans have zero overlaps/merges. */
function tryFastPathDisjoint(eligible: readonly PIISpan[]): PIISpan[] | null {
    if (isSortedDisjoint(eligible)) {
        return eligible.map((span) => ({ ...span }));
    }
    const byStart = [...eligible].sort((a, b) => (a.Start !== b.Start ? a.Start - b.Start : a.End - b.End));
    if (!isSortedDisjoint(byStart)) {
        return null;
    }
    return byStart.map((span) => ({ ...span }));
}

/** Computes the sorted uncovered sub-intervals of `[start, end)` after subtracting `covered`. */
function computeUncoveredFragments(
    start: number,
    end: number,
    covered: readonly IntervalBounds[]
): IntervalBounds[] {
    const fragments: IntervalBounds[] = [];
    let cursor = start;
    for (const cov of covered) {
        if (cov.Start > cursor) {
            fragments.push({ Start: cursor, End: Math.min(cov.Start, end) });
        }
        if (cov.End > cursor) {
            cursor = cov.End;
        }
    }
    if (cursor < end) {
        fragments.push({ Start: cursor, End: end });
    }
    return fragments;
}

/** Inserts a strictly disjoint fragment into `spanTree`, merging with any touching same-type neighbor. */
function insertDisjointFragment(spanTree: DisjointIntervalTree<PIISpan>, fragment: PIISpan): void {
    const neighbors = spanTree.FindTouchingOrOverlapping(fragment.Start, fragment.End);
    let merged = fragment;
    for (const neighbor of neighbors) {
        if (neighbor.EntityType === merged.EntityType) {
            spanTree.Delete(neighbor.Start);
            merged =
                neighbor.Start < merged.Start
                    ? mergeSameTypeSpans(neighbor, merged)
                    : mergeSameTypeSpans(merged, neighbor);
        }
    }
    spanTree.Insert(merged);
}

/**
 * Inserts only the uncovered fragments of `candidate` into `spanTree` while collapsing
 * merged coverage in `coverageTree` so worst-case complexity stays strictly `O(k log k)`.
 */
function insertCandidateRetainingUncovered(
    coverageTree: DisjointIntervalTree<IntervalBounds>,
    spanTree: DisjointIntervalTree<PIISpan>,
    candidate: PIISpan
): void {
    const covered = coverageTree.FindTouchingOrOverlapping(candidate.Start, candidate.End);
    const fragments = computeUncoveredFragments(candidate.Start, candidate.End, covered);
    if (fragments.length === 0) {
        return;
    }

    const unionStart = covered.length > 0 ? Math.min(candidate.Start, covered[0].Start) : candidate.Start;
    const unionEnd =
        covered.length > 0 ? Math.max(candidate.End, covered[covered.length - 1].End) : candidate.End;
    for (const cov of covered) {
        coverageTree.Delete(cov.Start);
    }
    coverageTree.Insert({ Start: unionStart, End: unionEnd });

    for (const frag of fragments) {
        const fragSpan: PIISpan = {
            ...candidate,
            Start: frag.Start,
            End: frag.End,
        };
        if (candidate.RawValue !== undefined) {
            fragSpan.RawValue = candidate.RawValue.slice(frag.Start - candidate.Start, frag.End - candidate.Start);
        } else {
            delete fragSpan.RawValue;
        }
        insertDisjointFragment(spanTree, fragSpan);
    }
}

/**
 * Filters spans below threshold, resolves overlaps deterministically in `O(k log k)` time
 * (preserving every higher-priority winner while retaining non-overlapped fragments of lower-priority
 * spans so zero covered text is exposed), and returns strictly disjoint spans sorted by `Start ASC`.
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
    const coverageTree = new DisjointIntervalTree<IntervalBounds>();
    const spanTree = new DisjointIntervalTree<PIISpan>();
    for (const candidate of sorted) {
        insertCandidateRetainingUncovered(coverageTree, spanTree, candidate);
    }
    return spanTree.ToSortedArray();
}
