import { SHOW_ELEMENT_OR_TEXT } from '../constants.js';
import { FixContainer, GetNextBlock } from '../node/block.js';
import { IsLeaf, ResetNodeCategoryCache } from '../node/category.js';
import { MergeContainers, MergeWithBlock } from '../node/merge-split.js';
import { TreeIterator } from '../node/tree-iterator.js';
import { Detach, IsTextNode } from '../node/utils.js';
import { GetStartBlockOfRange, RangeDoesEndAtBlockBoundary } from '../range/block-range.js';
import { MoveRangeBoundariesDownTree } from '../range/boundaries.js';
import { DeleteContentsOfRange } from '../range/contents.js';
import { RemoveWithEmptiedInlineAncestors } from '../zws.js';
import { AfterNativeDelete, NextSiblingAboveBlock } from './delete-common.js';
import { GraphemeLengthAfter } from './grapheme.js';
import { EditingHost } from './host.js';

/**
 * Forward Delete — the mirror of Backspace. At the **end of a block** the next block is
 * merged into this one.
 *
 * Within a block the engine deletes **itself**, unlike Backspace. Native forward-delete is
 * where browsers disagree most: Safari deletes nothing, or the wrong thing, when the caret
 * sits at the end of a text node with an inline element or `<img>` next; Chrome and Safari
 * differ on whether a `<br>` before the caret's line counts. Deleting one grapheme, or one
 * leaf, ourselves is deterministic on every engine and testable without a browser. Only when
 * no target can be found is the event left to the browser.
 *
 * Returns true when the event was consumed.
 */
export function HandleDelete(host: EditingHost, range: Range): boolean {
    const root = host.Root;
    host.RemoveZeroWidthSpaces();
    host.SaveUndoState(range);

    if (!range.collapsed) {
        DeleteContentsOfRange(range, root, host.BlockSpec);
        AfterNativeDelete(host, range);
        host.DocumentChanged();
        return true;
    }

    MoveRangeBoundariesDownTree(range);
    if (!RangeDoesEndAtBlockBoundary(range, root)) {
        if (!deleteForwardWithinBlock(range, root)) {
            host.SetSelection(range);
            host.ScheduleAfterNativeDelete();
            return false;
        }
        AfterNativeDelete(host, range);
        host.DocumentChanged();
        return true;
    }

    const current = GetStartBlockOfRange(range, root);
    if (!current) {
        return true;
    }
    FixContainer(current.parentNode ?? root, host.BlockSpec);

    const next = GetNextBlock(current, root);
    if (!next) {
        // Last block of the document: nothing follows.
        host.SetSelection(range);
        return true;
    }

    if (IsLeaf(next)) {
        // Void block elements like `<hr>` have no children to merge; remove them directly.
        Detach(next);
        ResetNodeCategoryCache();
        host.SetSelection(range);
        host.DocumentChanged();
        return true;
    }

    MergeWithBlock(current, next, range, root);
    const neighbour = NextSiblingAboveBlock(current, root);
    if (neighbour) {
        MergeContainers(neighbour, root, host.BlockSpec);
    }
    host.SetSelection(range);
    host.DocumentChanged();
    return true;
}

/** The first leaf or non-empty text node after `(container, offset)` within `block`. */
function nextDeletableAfter(container: Node, offset: number, block: Element): Node | null {
    const walker = new TreeIterator(block, SHOW_ELEMENT_OR_TEXT, (node) => IsLeaf(node) || (IsTextNode(node) && node.length > 0));
    if (IsTextNode(container)) {
        walker.CurrentNode = container;
        return walker.NextNode();
    }
    const at: Node | null = container.childNodes[offset] ?? null;
    if (!at) {
        return null;
    }
    if (walker.IsAcceptableNode(at)) {
        return at;
    }
    walker.CurrentNode = at;
    return walker.NextNode();
}

/**
 * Delete the grapheme or leaf immediately after the caret, within its block. Returns
 * false when nothing deletable could be identified, leaving the browser to try.
 */
function deleteForwardWithinBlock(range: Range, root: Node): boolean {
    const container = range.startContainer;
    const offset = range.startOffset;

    if (IsTextNode(container) && offset < container.length) {
        container.deleteData(offset, GraphemeLengthAfter(container.data, offset));
        return true;
    }

    const block = GetStartBlockOfRange(range, root);
    if (!block) {
        return false;
    }
    const target = nextDeletableAfter(container, offset, block);
    if (!target) {
        return false;
    }
    if (IsLeaf(target)) {
        Detach(target);
        return true;
    }
    if (IsTextNode(target)) {
        target.deleteData(0, GraphemeLengthAfter(target.data, 0));
        if (target.length === 0) {
            // Nothing left in it: the node goes, and so does any wrapper it alone kept alive.
            RemoveWithEmptiedInlineAncestors(target, root);
        }
        return true;
    }
    return false;
}
