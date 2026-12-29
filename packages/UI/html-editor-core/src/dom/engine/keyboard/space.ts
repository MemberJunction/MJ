import { ZERO_WIDTH_SPACE } from '../constants.js';
import { GetNearestFormat } from '../format/inline.js';
import { FindTrailingLink } from '../format/links.js';
import { ResetNodeCategoryCache } from '../node/category.js';
import { CreateElement, IsTextNode, OwnerDocumentOf } from '../node/utils.js';
import { MoveRangeBoundariesDownTree } from '../range/boundaries.js';
import { DeleteContentsOfRange } from '../range/contents.js';
import { EditingHost } from './host.js';

/**
 * Space.
 *
 * The space itself is typed natively. This handler does two things around it: it records
 * an undo checkpoint, so Undo steps back a word at a time rather than a paragraph, and —
 * when `AddLinks` is on — it turns a bare URL or email address the user has just finished
 * typing into a link.
 *
 * Never consumes the event.
 */
export function HandleSpace(host: EditingHost, range: Range): boolean {
    host.RemoveZeroWidthSpaces();
    host.SaveUndoState(range);
    if (!range.collapsed) {
        DeleteContentsOfRange(range, host.Root, host.BlockSpec);
        host.SetSelection(range);
        host.DocumentChanged();
    }
    if (host.AddLinks) {
        MoveRangeBoundariesDownTree(range);
        if (LinkifyWordBeforeCaret(host, range)) {
            host.SetSelection(range);
            host.DocumentChanged();
        }
    }
    return false;
}

/**
 * Wrap the word immediately before the caret in `<a>` if it looks like an address.
 * Returns true when a link was made; `range` is left collapsed after the new link.
 */
export function LinkifyWordBeforeCaret(host: EditingHost, range: Range): boolean {
    const root = host.Root;
    const container = range.startContainer;
    if (!IsTextNode(container) || GetNearestFormat(container, root, { Tag: 'A' })) {
        return false;
    }
    const caret = range.startOffset;
    const link = FindTrailingLink(container.data.slice(0, caret));
    if (!link) {
        return false;
    }
    const start = link.Index;
    const end = start + link.Text.length;

    const doc = OwnerDocumentOf(root);
    // Carve the address out of the text node: [before][address][rest of node].
    const remainder = container.splitText(end);
    const address = start > 0 ? container.splitText(start) : container;
    const anchor = CreateElement(doc, 'A', { href: link.Href });
    address.parentNode?.replaceChild(anchor, address);
    anchor.appendChild(address);

    // Caret goes into ballast *after* the link so the space about to be typed — and
    // everything after it — lands outside the anchor.
    const ballast = doc.createTextNode(ZERO_WIDTH_SPACE);
    remainder.parentNode?.insertBefore(ballast, remainder);
    if (remainder.data === '') {
        remainder.parentNode?.removeChild(remainder);
    }
    ResetNodeCategoryCache();
    range.setStart(ballast, 1);
    range.collapse(true);
    return true;
}
