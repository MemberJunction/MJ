import {
    ParseInAppLinkTokens,
    SplitInAppLinkSegments,
    type InAppLinkToken,
} from '@memberjunction/global';

/**
 * Presentation an editor chip needs (structurally identical to the L2
 * `InAppLinkChipView` in `@memberjunction/entity-forms-core`, declared here so this L1 DOM
 * controller stays free of MJ core dependencies).
 */
export interface EditorChipView {
    /** BEM modifier for the token kind, e.g. `mj-ilink-chip--record`. */
    KindClass: string;
    /** Font Awesome icon classes. */
    IconClass: string;
    /** Visible chip text. */
    Label: string;
    /** Tooltip / accessible description. */
    Title: string;
    /** Whether activating the chip navigates somewhere. */
    Navigable: boolean;
}

/**
 * True when a keydown types a character rather than a shortcut. Windows AltGr layouts (DE/FR/ES/IT…)
 * type `@` with Ctrl+Alt, so Ctrl only counts as a shortcut modifier without Alt; Cmd always does.
 */
export function IsPlainCharKey(event: KeyboardEvent): boolean {
    return !event.metaKey && !(event.ctrlKey && !event.altKey);
}

/** True when the pointer/keyboard event asks for a new tab (Ctrl/Cmd/Shift-click or middle click). */
export function IsOpenInNewTabGesture(event: MouseEvent | KeyboardEvent | null | undefined): boolean {
    if (!event) {
        return false;
    }
    const middle = 'button' in event && event.button === 1;
    return Boolean(event.ctrlKey || event.metaKey || event.shiftKey || middle);
}

/**
 * L1 framework-agnostic DOM controller helpers for inline-link chip editors (the Angular
 * `<mj-inline-link-editor>` mounts these; React / Svelte hosts can too): hydrate stored text into a contenteditable
 * surface (text nodes + atomic chip spans), serialize it back byte-for-byte, and map DOM caret
 * points ⇄ source offsets. Chips carry their exact raw token in {@link CHIP_TOKEN_ATTR}, so a
 * load → edit-elsewhere → save cycle never rewrites a token. No `innerHTML` anywhere.
 */

/** Attribute holding a chip's exact raw source token. */
export const CHIP_TOKEN_ATTR = 'data-ilink-token';

/** Marks the editor's own trailing placeholder `<br>` (keeps an empty last line caret-able; serializes to nothing). */
export const PLACEHOLDER_BREAK_ATTR = 'data-ilink-placeholder';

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

/**
 * Builds one atomic, non-editable chip element (text-bound label, optional remove button).
 * `linksEnabled = false` renders it inert-looking (no navigable affordance or open hint).
 */
export function BuildEditorChipElement(doc: Document, token: InAppLinkToken, view: EditorChipView, removable: boolean, linksEnabled = true): HTMLElement {
    const chip = doc.createElement('span');
    const navigable = linksEnabled && view.Navigable;
    chip.className = `mj-ilink-chip ${view.KindClass}${navigable ? ' mj-ilink-chip--navigable' : ''}`;
    chip.setAttribute('contenteditable', 'false');
    chip.setAttribute(CHIP_TOKEN_ATTR, token.RawToken);
    chip.setAttribute('data-ilink-kind', token.Kind);
    chip.setAttribute('title', navigable ? `${view.Title} — Ctrl/⌘+click to open` : view.Title);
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
    resolveView: (token: InAppLinkToken) => EditorChipView,
    removable: boolean,
    isLinkEnabled: (token: InAppLinkToken) => boolean = () => true
): WeakMap<HTMLElement, InAppLinkToken> {
    const doc = root.ownerDocument;
    const tokens = new WeakMap<HTMLElement, InAppLinkToken>();
    const frag = doc.createDocumentFragment();
    for (const seg of SplitInAppLinkSegments(ParseInAppLinkTokens(value))) {
        if (seg.Kind === 'text') {
            frag.append(doc.createTextNode(seg.Text));
        } else {
            const chip = BuildEditorChipElement(doc, seg.Token, resolveView(seg.Token), removable, isLinkEnabled(seg.Token));
            tokens.set(chip, seg.Token);
            frag.append(chip);
        }
    }
    if (value.endsWith('\n')) {
        const placeholder = doc.createElement('br'); // so the caret can sit on the empty last line
        placeholder.setAttribute(PLACEHOLDER_BREAK_ATTR, '');
        frag.append(placeholder);
    }
    root.replaceChildren(frag);
    return tokens;
}

const BLOCK_TAGS: ReadonlySet<string> = new Set(['DIV', 'P', 'LI']);

/** Private-use sentinel marking a DOM point inside a cloned editor tree (never valid source text). */
const POINT_SENTINEL = '\uE000\uE001\uE000';

function isPointSentinel(node: Node | undefined): boolean {
    return node?.nodeType === 3 && node.nodeValue === POINT_SENTINEL;
}

/** True for the editor's own tagged placeholder `<br>` — never content, wherever it ends up. */
function isTaggedPlaceholder(el: Element): boolean {
    return el.hasAttribute(PLACEHOLDER_BREAK_ATTR);
}

/**
 * An untagged `<br>` that is the last child of an element carries no content of its own:
 * - inside a browser-inserted block (`<div>hello<br></div>`, `<div><br></div>`) it is that line's
 *   own terminator / placeholder — the block boundary already supplies the line break;
 * - directly under the editor root it is the browser's placeholder for an empty (last) line when
 *   it follows nothing / a line break.
 * Fragments (cloned ranges) never qualify: their last `<br>` is cut mid-document and is real.
 */
function isPlaceholderBreak(index: number, count: number, parent: Node, before: string, isRoot: boolean): boolean {
    if (index !== count - 1 || parent.nodeType !== 1) {
        return false;
    }
    // The editor root is itself a <div>: only *nested* blocks get the line-terminator rule, and
    // only the root gets the empty-last-line rule (a `<br>` ending an inline wrapper is real).
    return (!isRoot && BLOCK_TAGS.has((parent as Element).tagName)) || (isRoot && (before === '' || before.endsWith('\n')));
}

/**
 * Serializes a node's children back to source text (chips → raw tokens, `<br>` → `\n`). Browser
 * block elements (`<div>`, `<p>`, `<li>`) are lines: a block starts on a new line, and whatever
 * follows a block starts on the next one — so `hi<div><br></div><div>bye</div>` is `hi\n\nbye`.
 */
export function SerializeEditorNodes(parent: Node, isRoot = true): string {
    let out = '';
    let afterBlock = false;
    const breakAfterBlock = (): void => {
        if (afterBlock) {
            out += '\n';
            afterBlock = false;
        }
    };
    const children = Array.from(parent.childNodes);
    // A point sentinel (SourceOffsetOfPoint) carries no structure: it must not stop a trailing
    // `<br>` from being recognized as the last child.
    let lastIndex = children.length;
    while (lastIndex > 0 && isPointSentinel(children[lastIndex - 1])) {
        lastIndex--;
    }
    children.forEach((node, index) => {
        if (node.nodeType === 3) {
            const text = node.nodeValue ?? '';
            if (text.length > 0) {
                breakAfterBlock();
                out += text;
            }
            return;
        }
        if (node.nodeType !== 1 && node.nodeType !== 11) {
            return;
        }
        if (IsEditorChip(node)) {
            breakAfterBlock();
            out += node.getAttribute(CHIP_TOKEN_ATTR) ?? '';
            return;
        }
        const el = node as HTMLElement;
        if (el.tagName === 'BR') {
            if (isTaggedPlaceholder(el)) {
                return;
            }
            breakAfterBlock();
            out += isPlaceholderBreak(index, lastIndex, parent, out, isRoot) ? '' : '\n';
        } else if (BLOCK_TAGS.has(el.tagName)) {
            if (afterBlock) {
                breakAfterBlock();
            } else if (out.length > 0 && !out.endsWith('\n')) {
                out += '\n';
            }
            out += SerializeEditorNodes(el, false);
            afterBlock = true;
        } else {
            const inner = SerializeEditorNodes(el, false);
            if (inner.length > 0) {
                breakAfterBlock();
                out += inner;
            }
        }
    });
    return out;
}

/**
 * True when `root` holds exactly the structure {@link RenderEditorContent} produces: text nodes,
 * chips the editor rendered itself (`isKnownChip`), and — if and only if the text ends with `\n` —
 * one tagged placeholder `<br>` as the last child. Anything else (browser blocks / `<br>`s / inline
 * wrappers, a dragged chip clone, a stale placeholder after typing on or deleting the last line)
 * means the editor must re-render to stay byte-faithful.
 */
export function IsCanonicalEditorContent(root: HTMLElement, isKnownChip: (el: HTMLElement) => boolean = () => true): boolean {
    const nodes = Array.from(root.childNodes);
    const serialized = SerializeEditorNodes(root);
    // Chips must be exactly the tokens the text parses to: a token typed / pasted as text, or a
    // chip whose token stopped parsing (e.g. wrapped in backticks), means the DOM and the atomic
    // edit model disagree — re-render.
    // …and each chip must sit exactly at its parsed token's source offset.
    const parsed = ParseInAppLinkTokens(serialized).Tokens;
    let offset = 0;
    let chipIndex = 0;
    for (const n of nodes) {
        if (n.nodeType === 3) {
            offset += (n.nodeValue ?? '').length;
        } else if (IsEditorChip(n)) {
            const raw = n.getAttribute(CHIP_TOKEN_ATTR) ?? '';
            const token = parsed[chipIndex++];
            if (!token || token.RawToken !== raw || token.SourceStart !== offset) {
                return false;
            }
            offset += raw.length;
        }
    }
    if (chipIndex !== parsed.length) {
        return false;
    }
    const last = nodes[nodes.length - 1];
    if (serialized.endsWith('\n') && !(last && last.nodeType === 1 && isTaggedPlaceholder(last as Element))) {
        return false; // the empty last line needs its placeholder or it collapses (caret jumps up)
    }
    return nodes.every((n, index) => {
        if (n.nodeType === 3) {
            return true;
        }
        if (IsEditorChip(n)) {
            return isKnownChip(n);
        }
        if (n.nodeType === 1 && isTaggedPlaceholder(n as Element)) {
            return index === nodes.length - 1 && serialized.endsWith('\n');
        }
        return false;
    });
}

/** Child-index path from `root` down to `node` (`root.contains(node)` must hold). */
function childIndexPath(root: Node, node: Node): number[] {
    const path: number[] = [];
    for (let n: Node = node; n !== root && n.parentNode; n = n.parentNode) {
        path.unshift(Array.from(n.parentNode.childNodes).indexOf(n as ChildNode));
    }
    return path;
}

/**
 * Source offset of a DOM point (`container`, `offset`) inside `root`. A point inside an atomic
 * chip snaps to the chip's start (`before`) or end (`after`).
 *
 * The point is marked with a sentinel in a deep clone and the WHOLE clone is serialized, so the
 * serializer's look-ahead decisions (the line break deferred after a block, placeholder `<br>`s)
 * are made exactly as for the live content — serializing only a truncated prefix loses the
 * deferred break when the point sits at the start of the line after a block.
 */
export function SourceOffsetOfPoint(root: HTMLElement, container: Node, offset: number, affinity: 'before' | 'after' = 'after'): number {
    const fullLength = SerializeEditorNodes(root).length;
    if (!root.contains(container)) {
        return fullLength;
    }
    const chip = ClosestEditorChip(container, root);
    const clone = root.cloneNode(true) as HTMLElement;
    const resolve = (live: Node): Node => {
        let n: Node = clone;
        for (const i of childIndexPath(root, live)) {
            n = n.childNodes[i] ?? n;
        }
        return n;
    };
    const sentinel = root.ownerDocument.createTextNode(POINT_SENTINEL);
    if (chip) {
        const target = resolve(chip);
        if (affinity === 'before') {
            target.parentNode?.insertBefore(sentinel, target);
        } else {
            target.parentNode?.insertBefore(sentinel, target.nextSibling);
        }
    } else if (container.nodeType === 3) {
        const target = resolve(container) as Text;
        const at = Math.max(0, Math.min(offset, target.length));
        target.parentNode?.insertBefore(sentinel, at < target.length ? target.splitText(at) : target.nextSibling);
    } else {
        const target = resolve(container);
        target.insertBefore(sentinel, target.childNodes[offset] ?? null);
    }
    const index = SerializeEditorNodes(clone).indexOf(POINT_SENTINEL);
    // Clamp: a point past the trailing content (e.g. after the placeholder `<br>`, or after a final
    // block with nothing following it) carries no source text of its own.
    return index < 0 ? fullLength : Math.min(index, fullLength);
}

/**
 * Places a collapsed caret at `sourceOffset` (snapping to chip boundaries) and returns the range.
 * Expects canonical content (see {@link IsCanonicalEditorContent}) — the editor re-renders first.
 */
export function PlaceCaretAtSourceOffset(root: HTMLElement, sourceOffset: number): Range {
    const doc = root.ownerDocument;
    const range = doc.createRange();
    let pos = 0;
    let placed = false;
    const nodes = Array.from(root.childNodes);
    for (const node of nodes) {
        const isPlaceholder = node.nodeType === 1 && isTaggedPlaceholder(node as Element);
        const len = node.nodeType === 3
            ? (node.nodeValue ?? '').length
            : isPlaceholder ? 0 : SerializeEditorNodes(wrapForSerialize(doc, node)).length;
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
        // Past the end: sit at the end of the content, never after the trailing placeholder <br>.
        const last = root.lastChild;
        if (last && last.nodeType === 1 && isTaggedPlaceholder(last as Element)) {
            range.setStartBefore(last);
        } else {
            range.selectNodeContents(root);
            range.collapse(false);
        }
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
