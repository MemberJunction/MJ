import { ZERO_WIDTH_SPACE_PATTERN } from '../constants.js';
import { RemoveEmptyInlines } from '../clean/clean-tree.js';
import { DecreaseQuoteLevel } from '../format/block.js';
import { FixCursor } from '../node/block.js';
import { ResetNodeCategoryCache } from '../node/category.js';
import { CreateElement, Detach, GetNearest, IsElement, IsTextNode, OwnerDocumentOf, ReplaceWith } from '../node/utils.js';
import { GetStartBlockOfRange, RangeDoesEndAtBlockBoundary } from '../range/block-range.js';
import { MoveRangeBoundariesDownTree } from '../range/boundaries.js';
import { DeleteContentsOfRange, InsertNodeInRange } from '../range/contents.js';
import { CreateRange } from '../selection.js';
import { SplitBlock } from '../split-block.js';
import { RemoveZeroWidthSpaces } from '../zws.js';
import { EditingHost } from './host.js';

/**
 * Enter and Shift+Enter.
 *
 * Plain Enter splits the block — except in an *empty* list item or quoted block, where it
 * escapes one level instead, matching the muscle memory every mail composer has trained.
 * Inside `<pre>` it inserts a literal newline. Shift+Enter inserts a `<br>` within the
 * current block.
 */

/** Handle Enter. Always consumes the event. */
export function HandleEnter(host: EditingHost, range: Range, shift: boolean): void {
    const root = host.Root;
    host.RemoveZeroWidthSpaces();
    host.SaveUndoState(range);

    let completed = false;
    try {
        if (!range.collapsed) {
            DeleteContentsOfRange(range, root, host.BlockSpec);
        }
        MoveRangeBoundariesDownTree(range);

        if (shift) {
            InsertLineBreak(host, range);
            completed = true;
            return;
        }

        const block = GetStartBlockOfRange(range, root);
        if (!block) {
            InsertLineBreak(host, range);
            completed = true;
            return;
        }

        if (GetNearest(block, root, 'PRE')) {
            insertNewlineCharacter(host, range);
            completed = true;
            return;
        }

        // Splitting a `<td>`/`<th>`/`<caption>` would either create an extra cell or inject an
        // invalid `<div>` inside `<tr>`/`<table>`. Insert a line break within the element instead.
        if (block.nodeName === 'TD' || block.nodeName === 'TH' || block.nodeName === 'CAPTION') {
            InsertLineBreak(host, range);
            completed = true;
            return;
        }

        if (isBlankLine(block) && escapeEmptyLine(host, range, block)) {
            completed = true;
            return;
        }

        const after = SplitBlock(root, block, range.startContainer, range.startOffset, host.BlockSpec, host.TagAttributes);

        // The seam on the left: ballast and hollow wrappers the split left at the block's end.
        RemoveZeroWidthSpaces(block);
        pruneEmptyTextNodes(block);
        RemoveEmptyInlines(block);
        ResetNodeCategoryCache();
        FixCursor(block);

        const focus = descendToCaretPosition(after);
        host.SetSelection(CreateRange(focus, 0));
        host.DocumentChanged();
        completed = true;
    } finally {
        if (!completed) {
            ResetNodeCategoryCache();
            host.MarkUndoDirty?.();
        }
    }
}

/**
 * Enter on an empty list item or quoted line lifts it out one level instead of adding another
 * empty line. Returns false when the line is not inside a list or quote.
 */
function escapeEmptyLine(host: EditingHost, range: Range, block: Element): boolean {
    if (host.ChangeListLevel(range, -1)) {
        host.SetSelection(range);
        host.DocumentChanged();
        return true;
    }
    if (GetNearest(block, host.Root, 'BLOCKQUOTE')) {
        host.ModifyBlocks(DecreaseQuoteLevel(), range);
        host.SetSelection(range);
        host.DocumentChanged();
        return true;
    }
    return false;
}

/**
 * Insert `<br>` at the caret. A break at the very end of a block needs a second one behind
 * it, or the browser has no line to draw the caret on — exactly what Chrome's own
 * `insertLineBreak` does.
 */
export function InsertLineBreak(host: EditingHost, range: Range): void {
    const root = host.Root;
    const doc = OwnerDocumentOf(root);
    const br = CreateElement(doc, 'BR');
    InsertNodeInRange(range, br);
    range.setStartAfter(br);
    range.collapse(true);
    MoveRangeBoundariesDownTree(range);
    if (RangeDoesEndAtBlockBoundary(range, root)) {
        const trailing = CreateElement(doc, 'BR');
        InsertNodeInRange(range, trailing);
        range.setStartBefore(trailing);
        range.collapse(true);
    }
    host.SetSelection(range);
    host.DocumentChanged();
}

/** Enter inside `<pre>`: a newline character, not a new block. */
function insertNewlineCharacter(host: EditingHost, range: Range): void {
    const newline = OwnerDocumentOf(host.Root).createTextNode('\n');
    InsertNodeInRange(range, newline);
    range.setStart(newline, 1);
    range.collapse(true);
    host.SetSelection(range);
    host.DocumentChanged();
}

/** Drop zero-length text nodes, which `splitText` at an edge leaves behind. */
function pruneEmptyTextNodes(node: Node): void {
    for (const child of Array.from(node.childNodes)) {
        if (IsTextNode(child) && child.data === '') {
            Detach(child);
        } else if (IsElement(child)) {
            pruneEmptyTextNodes(child);
        }
    }
}

/** A block with nothing the user typed in it — filler `<br>` and ballast do not count. */
function isBlankLine(block: Element): boolean {
    if (block.querySelector('IMG,HR,INPUT,IFRAME')) {
        return false;
    }
    return (block.textContent ?? '').replace(ZERO_WIDTH_SPACE_PATTERN, '') === '';
}

/**
 * Walk down the new block to where the caret should land, tidying as it goes: empty text
 * nodes are dropped, and a cloned link with no text is discarded so typing on the new line
 * does not silently extend the link above it.
 */
function descendToCaretPosition(block: Element): Node {
    let focus: Node = block;
    while (IsElement(focus)) {
        if (focus.nodeName === 'A' && isHollowText(focus.textContent)) {
            const text = OwnerDocumentOf(focus).createTextNode('');
            ReplaceWith(focus, text);
            focus = text;
            break;
        }
        let child: Node | null = focus.firstChild;
        while (child && IsTextNode(child) && child.data === '') {
            const next: Node | null = child.nextSibling;
            if (!next || next.nodeName === 'BR') {
                break;
            }
            Detach(child);
            child = next;
        }
        if (!child || child.nodeName === 'BR' || IsTextNode(child)) {
            break;
        }
        focus = child;
    }
    ResetNodeCategoryCache();
    return focus;
}

function isHollowText(text: string | null): boolean {
    return (text ?? '').replace(ZERO_WIDTH_SPACE_PATTERN, '') === '';
}
