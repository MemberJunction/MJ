import { DEFAULT_BLOCK_TAG, FIX_CONTAINER_SKIP_TAGS, SHOW_ELEMENT, ZERO_WIDTH_SPACE } from '../constants.js';
import { IsBlock, IsContainer, IsInline, IsLeaf, ResetNodeCategoryCache } from './category.js';
import { TreeIterator } from './tree-iterator.js';
import { CreateElement, IsElement, IsTextNode, OwnerDocumentOf } from './utils.js';

/**
 * The structural invariants, and the block-navigation helpers built on them.
 *
 * ## The rule that governs this file
 *
 * These invariants are maintained **locally, at edit sites — never by a document sweep.**
 * Nothing here is ever run over the whole document "to tidy it up". `fixContainer` fixes
 * only the wrappers it creates; it deliberately leaves existing blocks alone, even empty
 * ones. That is not an oversight — it is the fidelity contract. A load-time sweep that
 * inserted a filler `<br>` into every empty `<td>` of a quoted layout table would rewrite
 * content the user never touched, which is the exact failure mode this editor exists to
 * avoid.
 *
 * The consequence: content loaded with a bare `<div></div>` keeps it, and stays unfocusable
 * until an edit reaches it. That is the intended trade. Blank lines the *editor* produces
 * always get their filler `<br>`, because those go through `fixCursor` at the edit site.
 */

/** How to build the editor's default block. Mirrors the `BlockTag`/`BlockAttributes` config. */
export interface DefaultBlockSpec {
    Tag: string;
    Attributes?: Readonly<Record<string, string>> | null;
}

/** `<div>` with no attributes — Gmail's composer shape, one line-height in every mail client. */
export const DEFAULT_BLOCK_SPEC: DefaultBlockSpec = { Tag: DEFAULT_BLOCK_TAG, Attributes: null };

/** Elements that render on their own and therefore save a block from needing a filler. */
const RENDERED_LEAF_SELECTOR = 'BR,IMG,HR,INPUT,IFRAME';

/** Create the configured default block, optionally adopting `children`. */
export function CreateDefaultBlock(
    doc: Document,
    spec: DefaultBlockSpec = DEFAULT_BLOCK_SPEC,
    children?: readonly Node[] | null,
): HTMLElement {
    return CreateElement(doc, spec.Tag, spec.Attributes ?? null, children);
}

/**
 * Make a node renderable and focusable — **this one function is the blank-line guarantee.**
 *
 * An empty block receives a filler `<br>`; without it the block collapses to zero height
 * and vanishes in every mail client. An empty inline element receives a zero-width space,
 * because WebKit refuses to place a caret inside an empty text node.
 *
 * The ZWS goes in on every engine, not just WebKit. Feature-detecting the quirk would make
 * behavior differ across browsers for no benefit: `GetHTML` strips every ZWS on the way
 * out, so an unnecessary one is invisible, while a missing one is a caret that won't land.
 *
 * Returns the same node, for chaining.
 */
export function FixCursor<T extends Node>(node: T): T {
    if (IsTextNode(node)) {
        return node;
    }
    if (IsInline(node)) {
        fixEmptyInline(node);
    } else if (IsBlock(node)) {
        fixEmptyBlock(node);
    }
    return node;
}

/** Give an empty inline element a zero-width space so the caret can enter it. */
function fixEmptyInline(node: Node): void {
    if (IsLeaf(node) || node.firstChild) {
        return;
    }
    node.appendChild(OwnerDocumentOf(node).createTextNode(ZERO_WIDTH_SPACE));
}

/** Give an empty block a filler `<br>` so it occupies one line. */
function fixEmptyBlock(node: Node): void {
    if (!IsEmptyBlock(node)) {
        return;
    }
    node.appendChild(CreateElement(OwnerDocumentOf(node), 'BR'));
}

/**
 * True when a block has nothing that renders.
 *
 * Whitespace-only content deliberately does NOT count as empty. A block holding a space
 * collapses to zero height just as a truly empty one does, but adding a filler `<br>`
 * beside existing text would change content the user did not touch — and this predicate
 * gates a mutation, so it errs toward leaving things alone.
 */
export function IsEmptyBlock(block: Node): boolean {
    if (IsElement(block) && block.querySelector(RENDERED_LEAF_SELECTOR)) {
        return false;
    }
    return (block.textContent ?? '') === '';
}

/**
 * Enforce "containers hold only blocks": wrap each run of loose inline children in a
 * default block, and recurse into nested containers.
 *
 * Skipped entirely inside table and list plumbing, and inside `<p>`/`<pre>`, where the
 * children are either invalid to wrap or already valid as-is (see `FIX_CONTAINER_SKIP_TAGS`).
 *
 * Only the wrappers this function creates are passed through `fixCursor`. Pre-existing
 * blocks are never touched.
 */
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const ASCII_WHITESPACE_ONLY = /^[ \t\r\n\f]*$/;

export function FixContainer(container: Node, spec: DefaultBlockSpec = DEFAULT_BLOCK_SPEC): Node {
    if (
        IsElement(container) &&
        (FIX_CONTAINER_SKIP_TAGS.has(container.nodeName.toUpperCase()) ||
            container.namespaceURI === SVG_NAMESPACE ||
            container.nodeName.toUpperCase() === 'SVG')
    ) {
        return container;
    }

    const doc = OwnerDocumentOf(container);
    let wrapper: HTMLElement | null = null;

    for (const child of Array.from(container.childNodes)) {
        const isLineBreak = child.nodeName === 'BR';
        if (IsInline(child)) {
            if (isLineBreak) {
                if (wrapper) {
                    // Preserve `<br>` inside an already-open inline run (e.g. `a<br>b` at root).
                    wrapper.appendChild(child);
                    continue;
                }
                // A `<br>` loose among blocks becomes its own blank-line block.
                const blank = CreateDefaultBlock(doc, spec);
                ResetNodeCategoryCache();
                FixCursor(blank);
                container.replaceChild(blank, child);
                continue;
            }
            // Comments, `<style>` metadata blocks, and pure ASCII indentation whitespace join an
            // already-open inline wrapper, but never open a new block on their own — so Outlook
            // conditionals, quoted `<style>` blocks, and pretty-printed HTML indentation survive
            // load untouched without inventing junk `<div>`s.
            if (
                !wrapper &&
                (child.nodeType === Node.COMMENT_NODE ||
                    (IsElement(child) && child.nodeName.toUpperCase() === 'STYLE') ||
                    (IsTextNode(child) && ASCII_WHITESPACE_ONLY.test(child.data)))
            ) {
                continue;
            }
            wrapper = wrapper ?? CreateDefaultBlock(doc, spec);
            wrapper.appendChild(child);
            continue;
        }

        if (wrapper) {
            // End of a run of loose inline children before a block/container.
            ResetNodeCategoryCache();
            FixCursor(wrapper);
            container.insertBefore(wrapper, child);
            wrapper = null;
        }

        if (IsContainer(child)) {
            FixContainer(child, spec);
        }
    }

    if (wrapper) {
        ResetNodeCategoryCache();
        container.appendChild(FixCursor(wrapper));
    }
    return container;
}

// ---------------------------------------------------------------------------
// Block navigation
// ---------------------------------------------------------------------------

/** Nearest ancestor-or-self that is a block, bounded by `root`. */
export function GetClosestBlock(node: Node | null, root: Node): Element | null {
    let current: Node | null = node;
    while (current && current !== root) {
        if (IsElement(current) && IsBlock(current)) {
            return current;
        }
        current = current.parentNode;
    }
    return null;
}

/** A `TreeIterator` positioned at `node`, yielding only blocks within `root`. */
export function GetBlockWalker(node: Node, root: Node): TreeIterator<Element> {
    const walker = new TreeIterator<Element>(root, SHOW_ELEMENT, IsBlock);
    walker.CurrentNode = node;
    return walker;
}

/** The next block after `node` in document order, or null at the end of the document. */
export function GetNextBlock(node: Node, root: Node): Element | null {
    return GetBlockWalker(node, root).NextNode();
}

/** The previous block before `node` in document order, or null at the start. */
export function GetPreviousBlock(node: Node, root: Node): Element | null {
    return GetBlockWalker(node, root).PreviousNode();
}
