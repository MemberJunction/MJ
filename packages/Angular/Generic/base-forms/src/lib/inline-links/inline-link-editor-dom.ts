import {
    ParseInAppLinkTokens,
    SplitInAppLinkSegments,
    type InAppLinkToken,
} from '@memberjunction/global';
import type { InAppLinkChipView } from './inline-link-model';

/**
 * Pure DOM helpers for `<mj-inline-link-editor>`: hydrate stored text into a contenteditable
 * surface (text nodes + atomic chip spans), serialize it back byte-for-byte, and map DOM caret
 * points ⇄ source offsets. Chips carry their exact raw token in {@link CHIP_TOKEN_ATTR}, so a
 * load → edit-elsewhere → save cycle never rewrites a token. No `innerHTML` anywhere.
 */

/** Attribute holding a chip's exact raw source token. */
export const CHIP_TOKEN_ATTR = 'data-ilink-token';

/** Marks the `×` remove button inside an editor chip. */
export const CHIP_REMOVE_ATTR = 'data-ilink-remove';

/** Returns true when `node` is an editor chip element. */
export function IsEditorChip(node: Node | null | undefined): node is HTMLElement {
    return Boolean(node && node.nodeType === 1 && (node as HTMLElement).hasAttribute(CHIP_TOKEN_ATTR));
}

/** Nearest editor chip containing `node` (inclusive), bounded by `root`. */
export function ClosestEditorChip(node: Node | null, root: Node): HTMLElement | null {
    let cur: Node | null = node;
    while (cur && cur !== root) {
        if (IsEditorChip(cur)) {
            return cur;
        }
        cur = cur.parentNode;
    }
    return null;
}

/** Builds one atomic, non-editable chip element (text-bound label, optional remove button). */
export function BuildEditorChipElement(doc: Document, token: InAppLinkToken, view: InAppLinkChipView, removable: boolean): HTMLElement {
    const chip = doc.createElement('span');
    chip.className = `mj-ilink-chip ${view.KindClass}${view.Navigable ? ' mj-ilink-chip--navigable' : ''}`;
    chip.setAttribute('contenteditable', 'false');
    chip.setAttribute(CHIP_TOKEN_ATTR, token.RawToken);
    chip.setAttribute('data-ilink-kind', token.Kind);
    chip.setAttribute('title', view.Navigable ? `${view.Title} — Ctrl/⌘+click to open` : view.Title);
    chip.setAttribute('aria-label', view.Title);

    const icon = doc.createElement('i');
    icon.className = `mj-ilink-chip__icon ${view.IconClass}`;
    icon.setAttribute('aria-hidden', 'true');
    const label = doc.createElement('span');
    label.className = 'mj-ilink-chip__label';
    label.textContent = view.Label;
    chip.append(icon, label);

    if (removable) {
        const remove = doc.createElement('button');
        remove.type = 'button';
        remove.className = 'mj-ilink-chip__remove';
        remove.setAttribute(CHIP_REMOVE_ATTR, '');
        remove.setAttribute('tabindex', '-1');
        remove.setAttribute('aria-label', `Remove ${view.Label}`);
        remove.textContent = '×';
        chip.append(remove);
    }
    return chip;
}

/**
 * Replaces `root`'s children with `value` rendered as text nodes + chips. Returns a map from chip
 * element to its parsed token (for activation / preview).
 */
export function RenderEditorContent(
    root: HTMLElement,
    value: string,
    resolveView: (token: InAppLinkToken) => InAppLinkChipView,
    removable: boolean
): WeakMap<HTMLElement, InAppLinkToken> {
    const doc = root.ownerDocument;
    const tokens = new WeakMap<HTMLElement, InAppLinkToken>();
    const frag = doc.createDocumentFragment();
    for (const seg of SplitInAppLinkSegments(ParseInAppLinkTokens(value))) {
        if (seg.Kind === 'text') {
            frag.append(doc.createTextNode(seg.Text));
        } else {
            const chip = BuildEditorChipElement(doc, seg.Token, resolveView(seg.Token), removable);
            tokens.set(chip, seg.Token);
            frag.append(chip);
        }
    }
    if (value.endsWith('\n')) {
        frag.append(doc.createElement('br')); // placeholder so the caret can sit on the empty last line
    }
    root.replaceChildren(frag);
    return tokens;
}

const BLOCK_TAGS: ReadonlySet<string> = new Set(['DIV', 'P', 'LI']);

/**
 * A trailing `<br>` directly under the editor root is the browser's placeholder that keeps an
 * empty (or empty last) line visible — it carries no content of its own.
 */
function isPlaceholderBreak(index: number, count: number, parent: Node, before: string): boolean {
    return index === count - 1 && parent.nodeType === 1 && (before === '' || before.endsWith('\n'));
}

/** Serializes a node's children back to source text (chips → raw tokens, `<br>`/blocks → `\n`). */
export function SerializeEditorNodes(parent: Node): string {
    let out = '';
    const children = Array.from(parent.childNodes);
    children.forEach((node, index) => {
        if (node.nodeType === 3) {
            out += node.nodeValue ?? '';
            return;
        }
        if (node.nodeType !== 1 && node.nodeType !== 11) {
            return;
        }
        if (IsEditorChip(node)) {
            out += node.getAttribute(CHIP_TOKEN_ATTR) ?? '';
            return;
        }
        const el = node as HTMLElement;
        if (el.tagName === 'BR') {
            out += isPlaceholderBreak(index, children.length, parent, out) ? '' : '\n';
        } else {
            const inner = SerializeEditorNodes(el);
            out += BLOCK_TAGS.has(el.tagName) && out.length > 0 && !out.endsWith('\n') ? `\n${inner}` : inner;
        }
    });
    return out;
}

/**
 * Source offset of a DOM point (`container`, `offset`) inside `root`. A point inside an atomic
 * chip snaps to the chip's start (`before`) or end (`after`).
 */
export function SourceOffsetOfPoint(root: HTMLElement, container: Node, offset: number, affinity: 'before' | 'after' = 'after'): number {
    if (!root.contains(container)) {
        return SerializeEditorNodes(root).length;
    }
    const chip = ClosestEditorChip(container, root);
    const range = root.ownerDocument.createRange();
    range.setStart(root, 0);
    if (chip && affinity === 'before') {
        range.setEndBefore(chip);
    } else if (chip) {
        range.setEndAfter(chip);
    } else {
        range.setEnd(container, offset);
    }
    return SerializeEditorNodes(range.cloneContents()).length;
}

/** Places a collapsed caret at `sourceOffset` (snapping to chip boundaries) and returns the range. */
export function PlaceCaretAtSourceOffset(root: HTMLElement, sourceOffset: number): Range {
    const doc = root.ownerDocument;
    const range = doc.createRange();
    let pos = 0;
    let placed = false;
    const nodes = Array.from(root.childNodes);
    for (const [index, node] of nodes.entries()) {
        const isTrailingBreak = index === nodes.length - 1 && node.nodeName === 'BR';
        const len = node.nodeType === 3
            ? (node.nodeValue ?? '').length
            : isTrailingBreak ? 0 : SerializeEditorNodes(wrapForSerialize(doc, node)).length;
        if (node.nodeType === 3 && sourceOffset <= pos + len) {
            range.setStart(node, Math.max(0, sourceOffset - pos));
            placed = true;
            break;
        }
        if (node.nodeType !== 3 && sourceOffset <= pos) {
            range.setStartBefore(node);
            placed = true;
            break;
        }
        pos += len;
    }
    if (!placed) {
        range.selectNodeContents(root);
        range.collapse(false);
    }
    range.collapse(true);
    const sel = doc.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    return range;
}

function wrapForSerialize(doc: Document, node: Node): DocumentFragment {
    const frag = doc.createDocumentFragment();
    frag.append(node.cloneNode(true));
    return frag;
}

/** Current selection inside `root` as source offsets, or `null` when the selection is elsewhere. */
export function GetSourceSelection(root: HTMLElement): { Start: number; End: number } | null {
    const sel = root.ownerDocument.getSelection();
    if (!sel || sel.rangeCount === 0) {
        return null;
    }
    const range = sel.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
        return null;
    }
    const start = SourceOffsetOfPoint(root, range.startContainer, range.startOffset, range.collapsed ? 'after' : 'before');
    const end = range.collapsed ? start : SourceOffsetOfPoint(root, range.endContainer, range.endOffset, 'after');
    return { Start: Math.min(start, end), End: Math.max(start, end) };
}
