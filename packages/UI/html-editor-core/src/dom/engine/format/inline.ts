import { SHOW_ELEMENT_OR_TEXT, ZERO_WIDTH_SPACE, ZERO_WIDTH_SPACE_PATTERN } from '../constants.js';
import { GetClosestBlock, FixCursor } from '../node/block.js';
import { IsInline, IsLeaf, IsOpaqueOrNonTextElement, ResetNodeCategoryCache } from '../node/category.js';
import { MergeInlines, Split } from '../node/merge-split.js';
import { TreeIterator } from '../node/tree-iterator.js';
import { CreateElement, Detach, IndexOfNode, IsElement, IsTextNode, OwnerDocumentOf, Unwrap } from '../node/utils.js';
import { GetBlocksInRange } from '../range/block-range.js';
import { MoveRangeBoundariesDownTree, MoveRangeBoundariesUpTree } from '../range/boundaries.js';
import { ClampRangeToNode, IsNodeContainedInRange } from '../range/containment.js';
import { InsertNodeInRange } from '../range/contents.js';
import { RemoveZeroWidthSpaces } from '../zws.js';

/**
 * The inline format engine: bold, italic, underline, strikethrough, inline code, links.
 *
 * An inline format is a tag plus, optionally, attributes that must match (`A` with a given
 * `href`). Applying one wraps each text node in the selection; removing one splits the
 * document open at the selection edges and unwraps whatever falls inside. The document is
 * touched only at the selection and its immediate seams — never re-canonicalized.
 *
 * ## Aliases
 *
 * The clean pipeline rewrites `STRONG`→`B` and `EM`→`I` on **paste only**; on load, tags are
 * preserved exactly. This engine therefore has to recognise both spellings of every format
 * it manages, or the Bold button would read as off over a loaded `<strong>`. The alias table
 * is the entire cost of that fidelity decision.
 */

/** A format the engine can query, apply, or remove. */
export interface InlineFormat {
    /** Uppercase tag name — the canonical spelling the engine *creates*. */
    Tag: string;
    /** Attributes that must be present with these exact values to count as a match. */
    Attributes?: Readonly<Record<string, string>> | null;
}

/** Tags that mean the same thing, keyed by the canonical tag the engine creates. */
export const INLINE_FORMAT_ALIASES: Readonly<Record<string, ReadonlySet<string>>> = {
    B: new Set(['B', 'STRONG']),
    I: new Set(['I', 'EM']),
    S: new Set(['S', 'STRIKE', 'DEL']),
    U: new Set(['U']),
    CODE: new Set(['CODE', 'TT', 'KBD', 'SAMP']),
    A: new Set(['A']),
};

/** Every tag name that counts as `format.Tag`. */
export function TagsMatching(format: InlineFormat): ReadonlySet<string> {
    return INLINE_FORMAT_ALIASES[format.Tag] ?? new Set([format.Tag]);
}

/** True when the element is `format.Tag` (or an alias) and carries the required attributes. */
export function ElementMatchesFormat(element: Element, format: InlineFormat): boolean {
    if (!TagsMatching(format).has(element.nodeName)) {
        return false;
    }
    const attributes = format.Attributes;
    if (!attributes) {
        return true;
    }
    for (const [name, value] of Object.entries(attributes)) {
        if (element.getAttribute(name) !== value) {
            return false;
        }
    }
    return true;
}

/** Nearest ancestor-or-self matching the format, bounded by `root`. */
export function GetNearestFormat(node: Node | null, root: Node, format: InlineFormat): Element | null {
    let current: Node | null = node;
    while (current && current !== root) {
        if (IsElement(current) && ElementMatchesFormat(current, format)) {
            return current;
        }
        current = current.parentNode;
    }
    return null;
}

/**
 * Does the whole selection carry the format?
 *
 * A collapsed selection has the format if the caret is inside a matching element. A
 * non-collapsed one has it only if every text node it touches does — partial coverage reads
 * as "off", which is what makes toggling on a mixed selection apply rather than remove.
 */
export function HasFormat(root: Node, range: Range, format: InlineFormat): boolean {
    const probe = range.cloneRange();
    tightenRangeEdges(probe);

    const common = probe.commonAncestorContainer;
    if (GetNearestFormat(common, root, format)) {
        return true;
    }
    if (IsTextNode(common)) {
        return false;
    }

    const walker = new TreeIterator<Text>(common, SHOW_ELEMENT_OR_TEXT, (node) =>
        IsTextNode(node) && IsNodeContainedInRange(probe, node, true),
    );
    let sawText = false;
    for (;;) {
        const text = walker.NextNode();
        if (!text) {
            break;
        }
        if (!GetNearestFormat(text, root, format)) {
            return false;
        }
        sawText = true;
    }
    return sawText;
}

/**
 * Pull the edges of a non-collapsed range in off adjacent text nodes it does not actually
 * cover: a start at the very end of one text node means "the next node", and an end at the
 * very start of one means "the previous node". Without this, `<b>a</b>|bc` with the caret
 * dragged from just after `a` would report bold because the start boundary technically sits
 * inside the `<b>`'s text.
 */
function tightenRangeEdges(range: Range): void {
    if (range.collapsed) {
        return;
    }
    const start = range.startContainer;
    if (IsTextNode(start) && range.startOffset === start.length && start.nextSibling) {
        range.setStartBefore(start.nextSibling);
    }
    const end = range.endContainer;
    if (IsTextNode(end) && range.endOffset === 0 && end.previousSibling) {
        range.setEndAfter(end.previousSibling);
    }
}

// ---------------------------------------------------------------------------
// addFormat
// ---------------------------------------------------------------------------

/**
 * Apply a format across the range, mutating `range` to cover the result.
 *
 * Collapsed: a **pending format**. An empty wrapper holding a zero-width space is inserted
 * and the caret placed after the space, so the next typed character lands inside the wrapper
 * — how "press Bold, then type" works in every editor. If nothing is typed the wrapper is
 * swept away the next time the engine clears zero-width spaces.
 *
 * Non-collapsed: each text node (and `<br>`/`<img>` leaf) the range touches is wrapped
 * unless it already sits inside a matching element. Text nodes are split at the range edges
 * first so only the selected characters are wrapped.
 */
export function AddFormat(root: Node, range: Range, format: InlineFormat): void {
    if (range.collapsed) {
        addPendingFormat(root, range, format);
        return;
    }

    const doc = OwnerDocumentOf(root);
    const walker = new TreeIterator(range.commonAncestorContainer, SHOW_ELEMENT_OR_TEXT, (node) =>
        (IsTextNode(node) || node.nodeName === 'BR' || node.nodeName === 'IMG') &&
        IsNodeContainedInRange(range, node, true),
    );
    const bounds = positionWalkerAtStart(walker, range);
    if (!bounds) {
        return;
    }
    // Snapshot target nodes before mutating the DOM: `replaceChild` updates the live `range`
    // endpoints, which would otherwise shrink `range` mid-walk and drop trailing nodes.
    const targets: Node[] = [];
    for (let current: Node | null = walker.CurrentNode; current; current = walker.NextNode()) {
        targets.push(current);
    }
    for (const current of targets) {
        if (!GetNearestFormat(current, root, format)) {
            const node = trimToSelection(current, bounds);
            const wrapper = CreateElement(doc, format.Tag, format.Attributes ?? null);
            node.parentNode?.replaceChild(wrapper, node);
            wrapper.appendChild(node);
        }
    }

    ResetNodeCategoryCache();
    range.setStart(bounds.StartContainer, bounds.StartOffset);
    range.setEnd(bounds.EndContainer, bounds.EndOffset);
    MergeInlines(range.commonAncestorContainer, range);
    MoveRangeBoundariesDownTree(range);
}

/** The range's boundaries as plain values, kept current while text nodes are split. */
interface RangeBounds {
    StartContainer: Node;
    StartOffset: number;
    EndContainer: Node;
    EndOffset: number;
}

/**
 * Put the walker on the first node it accepts within the range and return the bounds to
 * track, or null when the range holds nothing to format.
 */
function positionWalkerAtStart(walker: TreeIterator, range: Range): RangeBounds | null {
    const bounds: RangeBounds = {
        StartContainer: range.startContainer,
        StartOffset: range.startOffset,
        EndContainer: range.endContainer,
        EndOffset: range.endOffset,
    };
    walker.CurrentNode = bounds.StartContainer;
    if (!walker.IsAcceptableNode(bounds.StartContainer)) {
        const first = walker.NextNode();
        if (!first) {
            return null;
        }
        bounds.StartContainer = first;
        bounds.StartOffset = 0;
    }
    return bounds;
}

/**
 * Split a boundary text node so only its selected characters get wrapped, updating the
 * recorded bounds to follow the split. Returns the node that should be wrapped.
 */
function trimToSelection(node: Node, bounds: RangeBounds): Node {
    if (!IsTextNode(node)) {
        return node;
    }
    if (node === bounds.EndContainer && node.length > bounds.EndOffset) {
        node.splitText(bounds.EndOffset);
    }
    if (node !== bounds.StartContainer || bounds.StartOffset === 0) {
        return node;
    }
    const tail = node.splitText(bounds.StartOffset);
    if (bounds.EndContainer === node) {
        bounds.EndContainer = tail;
        bounds.EndOffset -= bounds.StartOffset;
    } else if (bounds.EndContainer === node.parentNode) {
        bounds.EndOffset += 1;
    }
    bounds.StartContainer = tail;
    bounds.StartOffset = 0;
    return tail;
}

/** The collapsed-selection branch of {@link AddFormat}. */
function addPendingFormat(root: Node, range: Range, format: InlineFormat): void {
    const doc = OwnerDocumentOf(root);
    const wrapper = CreateElement(doc, format.Tag, format.Attributes ?? null);
    ResetNodeCategoryCache();
    FixCursor(wrapper);
    InsertNodeInRange(range, wrapper);

    const ballast = wrapper.firstChild;
    const focusNode: Node = ballast ?? wrapper;
    range.setStart(focusNode, IsTextNode(focusNode) ? focusNode.length : 0);
    range.collapse(true);

    // Any *other* pending-format ballast in this block is now stale.
    const block = GetClosestBlock(wrapper, root);
    if (block) {
        RemoveZeroWidthSpaces(block, ballast);
    }
}

// ---------------------------------------------------------------------------
// removeFormat
// ---------------------------------------------------------------------------

/**
 * Remove a format across the range, mutating `range` to cover the result.
 *
 * Collapsed: the caret "escapes" the format. The enclosing element is split at the caret
 * and a zero-width-space text node placed between the halves, so subsequent typing is
 * unformatted. Other formats the caret was inside are re-wrapped around the escape point —
 * turning italic off while in bold-italic leaves you in bold.
 *
 * Non-collapsed: handled block by block. Within each block, the slice of the selection is
 * split open up to the block, every matching element in the resulting sibling run is
 * unwrapped, and alike inline neighbours are merged back together.
 */
export function RemoveFormat(root: Node, range: Range, format: InlineFormat): void {
    if (range.collapsed) {
        escapeFormatAtCaret(root, range, format);
        return;
    }
    unwrapInRange(root, range, (element) => ElementMatchesFormat(element, format));
}

/**
 * Strip every inline element from the range, leaving plain text (and `<br>`s) inside the
 * existing blocks. Links go too — "remove formatting" is expected to produce clean text.
 */
export function RemoveAllFormatting(root: Node, range: Range): void {
    if (range.collapsed) {
        return;
    }
    unwrapInRange(root, range, (element) => IsInline(element) && !IsOpaqueOrNonTextElement(element));
}

/** The collapsed-selection branch of {@link RemoveFormat}. */
function escapeFormatAtCaret(root: Node, range: Range, format: InlineFormat): void {
    const formatElement = GetNearestFormat(range.startContainer, root, format);
    const parent = formatElement?.parentNode;
    if (!formatElement || !parent) {
        return;
    }

    // Formats between the caret and the one being removed survive the escape.
    const preserved = inlineAncestorsBetween(range.startContainer, formatElement);

    const rightHalf = Split(range.startContainer, range.startOffset, parent, root);
    const doc = OwnerDocumentOf(root);
    const escape = doc.createTextNode(ZERO_WIDTH_SPACE);
    let insertion: Node = escape;
    for (const ancestor of preserved) {
        const clone = ancestor.cloneNode(false) as Element;
        clone.appendChild(insertion);
        insertion = clone;
    }
    parent.insertBefore(insertion, rightHalf);

    ResetNodeCategoryCache();
    range.setStart(escape, 1);
    range.collapse(true);

    discardIfHollow(insertion.previousSibling);
    discardIfHollow(insertion.nextSibling);
    ResetNodeCategoryCache();
}

/** Inline elements strictly between `node` and `stop`, innermost first. */
function inlineAncestorsBetween(node: Node, stop: Node): Element[] {
    const ancestors: Element[] = [];
    let current: Node | null = IsTextNode(node) ? node.parentNode : node;
    while (current && current !== stop) {
        if (IsElement(current) && IsInline(current)) {
            ancestors.push(current);
        }
        current = current.parentNode;
    }
    return ancestors;
}

/**
 * Shared machinery for {@link RemoveFormat} and {@link RemoveAllFormatting}: per block,
 * split the selection open and unwrap what `shouldUnwrap` selects among the run.
 */
function unwrapInRange(root: Node, range: Range, shouldUnwrap: (element: Element) => boolean): void {
    const blocks = GetBlocksInRange(range, root);
    if (blocks.length === 0) {
        return;
    }

    let newStart: { Container: Node; Offset: number } | null = null;
    let newEnd: { Container: Node; Offset: number } | null = null;

    for (const block of blocks) {
        const slice = ClampRangeToNode(range, block);
        MoveRangeBoundariesUpTree(slice, block, block, root);

        const runEnd = Split(slice.endContainer, slice.endOffset, block, root);
        const runStart = Split(slice.startContainer, slice.startOffset, block, root);
        const startIndex = runStart ? IndexOfNode(runStart) : block.childNodes.length;

        unwrapRun(runStart, runEnd, shouldUnwrap);

        const endIndex = runEnd ? IndexOfNode(runEnd) : block.childNodes.length;
        if (!newStart) {
            newStart = { Container: block, Offset: startIndex };
        }
        newEnd = { Container: block, Offset: endIndex };
    }

    ResetNodeCategoryCache();
    if (newStart && newEnd) {
        range.setStart(newStart.Container, newStart.Offset);
        range.setEnd(newEnd.Container, newEnd.Offset);
    }
    for (const block of blocks) {
        MergeInlines(block, range);
    }
    MoveRangeBoundariesDownTree(range);
}

/** Unwrap matching elements among the siblings `[start, end)` and their descendants. */
function unwrapRun(start: Node | null, end: Node | null, shouldUnwrap: (element: Element) => boolean): void {
    let current: Node | null = start;
    while (current && current !== end) {
        const next: Node | null = current.nextSibling;
        unwrapMatching(current, shouldUnwrap);
        current = next;
    }
    ResetNodeCategoryCache();
}

/** Depth-first: unwrap matching descendants, then the node itself if it matches. */
function unwrapMatching(node: Node, shouldUnwrap: (element: Element) => boolean): void {
    if (!IsElement(node) || IsOpaqueOrNonTextElement(node)) {
        return;
    }
    for (const child of Array.from(node.childNodes)) {
        unwrapMatching(child, shouldUnwrap);
    }
    if (shouldUnwrap(node)) {
        Unwrap(node);
    }
}

/**
 * Drop a non-leaf inline sibling that holds nothing renderable — the empty half a split
 * leaves behind when the caret sat at the very edge of a formatted run.
 */
function discardIfHollow(node: Node | null): void {
    if (!node || !IsElement(node) || IsLeaf(node) || !IsInline(node)) {
        return;
    }
    const text = (node.textContent ?? '').replace(ZERO_WIDTH_SPACE_PATTERN, '');
    if (text === '' && !node.querySelector('BR,IMG,HR')) {
        Detach(node);
    }
}

// ---------------------------------------------------------------------------
// changeFormat
// ---------------------------------------------------------------------------

/**
 * Remove one format and/or add another in a single operation. Either may be null.
 * The removal runs first so a re-application (a link with a new `href`) lands cleanly.
 */
export function ChangeFormat(
    root: Node,
    range: Range,
    add: InlineFormat | null,
    remove: InlineFormat | null,
): void {
    if (remove) {
        RemoveFormat(root, range, remove);
    }
    if (add) {
        AddFormat(root, range, add);
    }
}

/** Toggle: remove when the whole selection has the format, otherwise apply it. */
export function ToggleFormat(root: Node, range: Range, format: InlineFormat): void {
    if (HasFormat(root, range, format)) {
        RemoveFormat(root, range, format);
    } else {
        AddFormat(root, range, format);
    }
}
