import { IsTextNode } from './node/utils.js';

/**
 * Selection ↔ index-path serialization.
 *
 * The undo stack stores the document as an HTML string, which means every live node
 * reference in a saved selection is meaningless by the time the state is restored. An index
 * path — "child 2 of child 0 of the root, offset 5" — survives the round trip because it
 * addresses the position structurally, and the restored DOM has exactly the same structure
 * the snapshot was taken from.
 *
 * Adjacent text nodes in the live DOM (left by `splitText` or formatting mutations) coalesce
 * into a single text node when `innerHTML` is re-parsed, and empty text nodes disappear. The
 * serializer therefore computes paths and character offsets in that coalesced coordinate space
 * without mutating the live DOM.
 */

/** A selection reduced to two structural addresses. */
export interface SerializedSelection {
    /** Child indices from the root down to the start container. */
    StartPath: readonly number[];
    StartOffset: number;
    /** Child indices from the root down to the end container. */
    EndPath: readonly number[];
    EndOffset: number;
}

/**
 * Serialize a range relative to `root`. Returns null when either end is outside the root,
 * since there is nothing structural to say about it.
 */
export function SerializeSelection(range: Range, root: Node): SerializedSelection | null {
    const start = serializeBoundary(range.startContainer, range.startOffset, root);
    const end = serializeBoundary(range.endContainer, range.endOffset, root);
    if (!start || !end) {
        return null;
    }
    return {
        StartPath: start.Path,
        StartOffset: start.Offset,
        EndPath: end.Path,
        EndOffset: end.Offset,
    };
}

interface SerializedBoundary {
    Path: number[];
    Offset: number;
}

/**
 * Reduce `(container, offset)` to its path and offset in the DOM that `innerHTML` re-parsing
 * will produce (coalescing contiguous non-empty text runs and ignoring empty text nodes).
 */
function serializeBoundary(container: Node, offset: number, root: Node): SerializedBoundary | null {
    if (IsTextNode(container)) {
        const parent = container.parentNode;
        if (!parent) {
            return null;
        }
        const parentPath = pathFromRoot(parent, root);
        if (!parentPath) {
            return null;
        }
        // Sum lengths of contiguous preceding text siblings that HTML parsing will merge into one.
        let mergedOffset = offset;
        let hasNonEmptyInRun = container.length > 0;
        let runStart: Node = container;
        let prev: Node | null = container.previousSibling;
        while (prev && IsTextNode(prev)) {
            mergedOffset += prev.length;
            if (prev.length > 0) {
                hasNonEmptyInRun = true;
            }
            runStart = prev;
            prev = prev.previousSibling;
        }
        if (!hasNonEmptyInRun) {
            let next: Node | null = container.nextSibling;
            while (next && IsTextNode(next)) {
                if (next.length > 0) {
                    hasNonEmptyInRun = true;
                    break;
                }
                next = next.nextSibling;
            }
        }
        const coalescedIndex = coalescedChildIndexBefore(parent, runStart);
        if (!hasNonEmptyInRun) {
            // An isolated empty text node disappears on re-parse; address its slot in `parent`.
            return { Path: parentPath, Offset: coalescedIndex };
        }
        return { Path: [...parentPath, coalescedIndex], Offset: mergedOffset };
    }

    const containerPath = pathFromRoot(container, root);
    if (!containerPath) {
        return null;
    }
    const children = container.childNodes;
    const clamped = Math.max(0, Math.min(offset, children.length));
    // If the child index lands between two adjacent non-empty text nodes, HTML parsing will
    // fuse them; address the exact character offset inside that fused text node.
    const before: Node | null = clamped > 0 ? children[clamped - 1] : null;
    const after: Node | null = clamped < children.length ? children[clamped] : null;
    if (before && after && IsTextNode(before) && IsTextNode(after) && (before.length > 0 || after.length > 0)) {
        return serializeBoundary(before, before.length, root);
    }
    return { Path: containerPath, Offset: coalescedChildCount(container, clamped) };
}

/**
 * Rebuild a range from a serialized selection. Returns null if the structure no longer
 * matches — the caller then falls back to a sensible default rather than throwing.
 */
export function DeserializeSelection(selection: SerializedSelection, root: Node): Range | null {
    const start = nodeAtPath(selection.StartPath, root);
    const end = nodeAtPath(selection.EndPath, root);
    if (!start || !end) {
        return null;
    }
    const startOffset = clampOffset(start, selection.StartOffset);
    const endOffset = clampOffset(end, selection.EndOffset);
    const range = (root.ownerDocument as Document).createRange();
    try {
        range.setStart(start, startOffset);
        range.setEnd(end, endOffset);
    } catch {
        return null;
    }
    return range;
}

/** Child indices from `root` down to `node` in coalesced DOM coordinates, or null if outside `root`. */
function pathFromRoot(node: Node, root: Node): number[] | null {
    const path: number[] = [];
    let current: Node = node;
    while (current !== root) {
        const parent: Node | null = current.parentNode;
        if (!parent) {
            return null;
        }
        const index = coalescedChildIndexBefore(parent, current);
        if (index < 0) {
            return null;
        }
        path.push(index);
        current = parent;
    }
    return path.reverse();
}

/** Index `target` will have in `parent.childNodes` after adjacent text nodes coalesce and empty ones vanish. */
function coalescedChildIndexBefore(parent: Node, target: Node): number {
    let coalesced = 0;
    let inNonEmptyTextRun = false;
    for (let child: Node | null = parent.firstChild; child; child = child.nextSibling) {
        if (child === target) {
            return coalesced;
        }
        if (IsTextNode(child)) {
            if (child.length > 0 && !inNonEmptyTextRun) {
                coalesced += 1;
                inNonEmptyTextRun = true;
            }
        } else {
            coalesced += 1;
            inNonEmptyTextRun = false;
        }
    }
    return -1;
}

/** Number of coalesced children in `parent.childNodes[0..rawCount)`. */
function coalescedChildCount(parent: Node, rawCount: number): number {
    let coalesced = 0;
    let inNonEmptyTextRun = false;
    const children = parent.childNodes;
    for (let i = 0; i < rawCount; i += 1) {
        const child = children[i];
        if (IsTextNode(child)) {
            if (child.length > 0 && !inNonEmptyTextRun) {
                coalesced += 1;
                inNonEmptyTextRun = true;
            }
        } else {
            coalesced += 1;
            inNonEmptyTextRun = false;
        }
    }
    return coalesced;
}

/** Follow an index path from `root`; null if any step is out of range. */
function nodeAtPath(path: readonly number[], root: Node): Node | null {
    let current: Node = root;
    for (const index of path) {
        const child: Node | null = current.childNodes[index] ?? null;
        if (!child) {
            return null;
        }
        current = child;
    }
    return current;
}

/** Keep an offset addressable within its node. */
function clampOffset(node: Node, offset: number): number {
    const length = node.nodeType === Node.TEXT_NODE ? (node as Text).length : node.childNodes.length;
    return Math.max(0, Math.min(offset, length));
}
