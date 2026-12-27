import { ZERO_WIDTH_SPACE_PATTERN } from '../constants.js';
import { FixCursor, GetPreviousBlock } from '../node/block.js';
import { IsBlock, IsInline, ResetNodeCategoryCache } from '../node/category.js';
import { IndexOfNode, IsTextNode } from '../node/utils.js';
import { GetStartBlockOfRange } from '../range/block-range.js';
import { MoveRangeBoundariesDownTree } from '../range/boundaries.js';
import { EditingHost } from './host.js';

/**
 * Repair after a **native** deletion.
 *
 * Mid-text Backspace and Delete are left to the browser — it handles grapheme clusters,
 * IME state, and surrogate pairs better than any hand-written code would — but the browser
 * does not maintain this engine's invariants. Once it has run, this pass removes the hollow
 * inline wrappers a deletion can leave behind (`<b></b>` after deleting the last bold
 * character), gives an emptied block its filler `<br>`, and puts the caret back on a text
 * position.
 */
export function AfterNativeDelete(host: EditingHost, range: Range = host.GetSelection()): void {
    const root = host.Root;
    let node: Node = range.startContainer;
    if (IsTextNode(node) && node.parentNode) {
        node = node.parentNode;
    }
    let parent: Node = node;
    while (parent !== root && IsInline(parent) && isHollow(parent)) {
        node = parent;
        parent = node.parentNode ?? root;
    }
    if (node !== parent) {
        range.setStart(parent, IndexOfNode(node));
        range.collapse(true);
        parent.removeChild(node);
        ResetNodeCategoryCache();
        if (!IsBlock(parent)) {
            parent = GetPreviousBlock(parent, root) ?? root;
        }
        FixCursor(parent);
        MoveRangeBoundariesDownTree(range);
    }

    // The browser normally leaves a `<br>` in a block it has emptied, but not every engine
    // does, and an unfocusable empty block is the one state the editor must never present.
    const block = GetStartBlockOfRange(range, root);
    if (block) {
        ResetNodeCategoryCache();
        FixCursor(block);
    }
    MoveRangeBoundariesDownTree(range);
    host.SetSelection(range);
}

/** True when an inline element holds nothing but caret ballast. */
function isHollow(node: Node): boolean {
    return (node.textContent ?? '').replace(ZERO_WIDTH_SPACE_PATTERN, '') === '';
}

/**
 * After a block merge, the containers on either side of the seam may now be alike —
 * deleting the only paragraph between two blockquotes should leave one quote, not two.
 * Finds the first ancestor of `block` with a following sibling and returns that sibling.
 */
export function NextSiblingAboveBlock(block: Node, root: Node): Node | null {
    let node: Node | null = block.parentNode;
    while (node && node !== root && !node.nextSibling) {
        node = node.parentNode;
    }
    if (!node || node === root) {
        return null;
    }
    return node.nextSibling;
}
