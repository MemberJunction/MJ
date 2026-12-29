import { DecreaseQuoteLevel } from '../format/block.js';
import { RemoveFormat } from '../format/inline.js';
import { FixContainer, GetPreviousBlock } from '../node/block.js';
import { IsLeaf, ResetNodeCategoryCache } from '../node/category.js';
import { MergeContainers, MergeWithBlock } from '../node/merge-split.js';
import { Detach, GetNearest, IsTextNode } from '../node/utils.js';
import { GetStartBlockOfRange, RangeDoesStartAtBlockBoundary } from '../range/block-range.js';
import { MoveRangeBoundariesDownTree } from '../range/boundaries.js';
import { DeleteContentsOfRange } from '../range/contents.js';
import { AfterNativeDelete, NextSiblingAboveBlock } from './delete-common.js';
import { EditingHost } from './host.js';

/**
 * Backspace.
 *
 * Three cases. A selection is deleted outright. A caret at the **start of a block** merges
 * that block into the previous one — or, at the very start of the document, lifts it out of
 * its list or quote. A caret anywhere else is left to the browser's native deletion, with a
 * repair pass scheduled behind it.
 *
 * Returns true when the event was consumed and the browser must not act.
 */
export function HandleBackspace(host: EditingHost, range: Range): boolean {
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
    if (!RangeDoesStartAtBlockBoundary(range, root)) {
        if (unlinkOnBackspaceIntoAutolink(host, range)) {
            return true;
        }
        host.SetSelection(range);
        host.ScheduleAfterNativeDelete();
        return false;
    }

    const current = GetStartBlockOfRange(range, root);
    if (!current) {
        return true;
    }
    FixContainer(current.parentNode ?? root, host.BlockSpec);

    const previous = GetPreviousBlock(current, root);
    if (previous) {
        if (IsLeaf(previous)) {
            // Void block elements like `<hr>` cannot accept children — merging `current` into
            // `<hr>` would silently drop the current line on serialization. Remove the `<hr>`
            // and keep the caret at the start of `current`.
            Detach(previous);
            ResetNodeCategoryCache();
            host.SetSelection(range);
            host.DocumentChanged();
        } else {
            mergeIntoPreviousBlock(host, range, previous, current);
        }
    } else {
        escapeAtDocumentStart(host, range, current);
    }
    return true;
}

/** Join the caret's block onto the one before it, then fuse containers the join made adjacent. */
function mergeIntoPreviousBlock(host: EditingHost, range: Range, previous: Element, current: Element): void {
    MergeWithBlock(previous, current, range, host.Root);
    const neighbour = NextSiblingAboveBlock(previous, host.Root);
    if (neighbour) {
        MergeContainers(neighbour, host.Root, host.BlockSpec);
    }
    host.SetSelection(range);
    host.DocumentChanged();
}

/** First block of the document: nothing to merge into, but a list or quote can be escaped. */
function escapeAtDocumentStart(host: EditingHost, range: Range, current: Element): void {
    if (host.ChangeListLevel(range, -1)) {
        host.SetSelection(range);
        host.DocumentChanged();
    } else if (GetNearest(current, host.Root, 'BLOCKQUOTE')) {
        host.ModifyBlocks(DecreaseQuoteLevel(), range);
        host.SetSelection(range);
        host.DocumentChanged();
    } else {
        host.SetSelection(range);
    }
}

/**
 * Backspacing into the end of a link whose text *is* its address — the shape autolinking
 * produces — deletes the character **and removes the link**. Otherwise the user is left
 * with `https://example.co` pointing at `https://example.com`, a link that lies. Safari
 * never does this itself; the other engines are inconsistent; so the engine owns it.
 */
function unlinkOnBackspaceIntoAutolink(host: EditingHost, range: Range): boolean {
    const text = range.startContainer;
    const offset = range.startOffset;
    if (!IsTextNode(text) || offset === 0 || offset !== text.length) {
        return false;
    }
    const link = text.parentNode;
    if (!link || link.nodeName !== 'A') {
        return false;
    }
    const href = (link as Element).getAttribute('href') ?? '';
    if (!isAutolinkText(text.data, href)) {
        return false;
    }
    text.deleteData(offset - 1, 1);
    const linkRange = (host.Root.ownerDocument as Document).createRange();
    linkRange.selectNode(link);
    RemoveFormat(host.Root, linkRange, { Tag: 'A' });
    // `text` may have been merged into a neighbour; the unwrapped range still ends where the
    // address does.
    range.setStart(linkRange.endContainer, linkRange.endOffset);
    range.collapse(true);
    host.SetSelection(range);
    host.DocumentChanged();
    return true;
}

/**
 * True only when the link's visible text is actually the address itself (as autolinking creates),
 * not a manually titled link whose label happens to be a substring of its URL.
 */
function isAutolinkText(label: string, href: string): boolean {
    const normalizedLabel = label.trim().replace(/\/$/, '').toLowerCase();
    const normalizedHref = href.trim().replace(/\/$/, '').toLowerCase();
    if (normalizedLabel === '' || normalizedHref === '') {
        return false;
    }
    return (
        normalizedHref === normalizedLabel ||
        normalizedHref === `http://${normalizedLabel}` ||
        normalizedHref === `https://${normalizedLabel}` ||
        normalizedHref === `mailto:${normalizedLabel}`
    );
}
