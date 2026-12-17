import { EditingHost } from '../keyboard/host';
import { AfterNativeDelete } from '../keyboard/delete-common';
import { GetHTML } from '../html';
import { CreateElement, IsTextNode, OwnerDocumentOf } from '../node/utils';
import { GetEndBlockOfRange, GetStartBlockOfRange } from '../range/block-range';
import { DeleteContentsOfRange } from '../range/contents';
import { FragmentToPlainText } from './plain-text';

/**
 * Cut, copy, paste, drop.
 *
 * Copy and cut write **both** `text/html` and `text/plain`, and the HTML carries the inline
 * and block context around the selection (the `<b>` a selected word sat in, the
 * `<blockquote>` a selected paragraph sat in), so pasting elsewhere reproduces what the user
 * saw rather than bare text. Paste reads HTML when present and plain text otherwise, and
 * hands images to the host — the engine never decides what an image becomes.
 *
 * Everything pasted goes through the host's `InsertHTML`/`InsertPlainText`, which run the
 * clean pipeline. Native paste is never allowed to write into the document.
 */

/** What the clipboard handlers need beyond ordinary editing. */
export interface ClipboardHost extends EditingHost {
    /** Optional rewrite of the HTML about to be placed on the clipboard. */
    readonly WillCutCopy: ((html: string) => string) | null;
    InsertHTML(html: string, isPaste: boolean, range?: Range): void;
    InsertPlainText(text: string, isPaste: boolean, range?: Range): void;
    NotifyPasteImage(file: File): void;
}

/**
 * The slice of `DataTransfer` the handlers use. Typed separately so tests can supply a
 * fake in environments (jsdom) that do not implement `DataTransfer`.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ClipboardDataLike {
    readonly types: readonly string[];
    readonly files?: ArrayLike<File>;
    getData(format: string): string;
    setData(format: string, data: string): void;
}

/** A clipboard or drag event, as the handlers see it. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ClipboardEventLike extends Event {
    readonly clipboardData?: ClipboardDataLike | null;
    readonly dataTransfer?: ClipboardDataLike | null;
}

/** Copy: write the selection with context. Consumes the event when it wrote something. */
export function HandleCopy(host: ClipboardHost, event: ClipboardEventLike): boolean {
    const data = event.clipboardData;
    const range = host.GetSelection();
    if (!data || range.collapsed) {
        return false;
    }
    const contents = wrapWithContext(range.cloneContents(), range.commonAncestorContainer, copyRootFor(range, host.Root));
    writeClipboard(data, contents, host);
    event.preventDefault();
    return true;
}

/**
 * Cut: write the selection with context, then delete it through the engine so the
 * document keeps its invariants. A collapsed selection cuts nothing and is consumed.
 */
export function HandleCut(host: ClipboardHost, event: ClipboardEventLike): boolean {
    const data = event.clipboardData;
    const range = host.GetSelection();
    if (range.collapsed) {
        event.preventDefault();
        return true;
    }
    if (!data) {
        // Nothing to write to; the browser cuts natively and the repair pass tidies after it.
        host.SaveUndoState(range);
        host.ScheduleAfterNativeDelete();
        return false;
    }
    host.RemoveZeroWidthSpaces();
    host.SaveUndoState(range);

    // The ancestors are captured before deletion: extraction splits them, and the clones
    // taken afterwards would describe the post-cut tree.
    const copyRoot = copyRootFor(range, host.Root);
    const context = ancestorsBetween(range.commonAncestorContainer, copyRoot);
    const removed = DeleteContentsOfRange(range, host.Root, host.BlockSpec);
    writeClipboard(data, wrapWithClones(removed, context), host);

    AfterNativeDelete(host, range);
    host.DocumentChanged();
    event.preventDefault();
    return true;
}

/**
 * Paste. HTML wins over plain text unless `asPlainText` is set; an image with no HTML beside
 * it goes to the host. Always consumed when clipboard data is readable.
 */
export function HandlePaste(host: ClipboardHost, event: ClipboardEventLike, asPlainText: boolean): boolean {
    const data = event.clipboardData;
    if (!data) {
        return false;
    }
    event.preventDefault();

    const html = safeGetData(data, 'text/html');
    const text = safeGetData(data, 'text/plain');
    const image = firstImageFile(data);

    if (image && (!html || (!asPlainText && isLocalImageOnlyHtml(html, text)))) {
        host.NotifyPasteImage(image);
        return true;
    }
    if (html && !asPlainText) {
        host.InsertHTML(html, true);
    } else if (text) {
        host.InsertPlainText(text, true);
    } else if (image) {
        host.NotifyPasteImage(image);
    }
    return true;
}

const SKIPPED_HTML_BLOCKS: ReadonlySet<string> = new Set([
    'head',
    'style',
    'script',
    'title',
    'xml',
    'noscript',
]);

/**
 * Office apps (Word, Excel, PowerPoint, Preview) copy images with both a binary `File` and an
 * HTML wrapper pointing at a local `file:///` or `webkit-fake-url:` path. Sanitizing that HTML
 * strips the local `src` and drops the image bytes entirely; detect that shape so the host's
 * image pipeline receives the file instead.
 *
 * Uses a single-pass linear scanner (no DOM parsing of untrusted HTML and no regex stripping) so
 * realistic Word payloads (`<head>`, `<style>`, conditional comments, VML, `<o:p>`) are handled
 * safely and deterministically.
 */
function isLocalImageOnlyHtml(html: string, plainText: string): boolean {
    if (plainText.trim() !== '') {
        return false;
    }
    const lower = html.toLowerCase();
    let hasLocalImg = false;
    let i = 0;

    while (i < html.length) {
        if (html.charCodeAt(i) === 60) { // '<'
            const step = scanHtmlTagOrBlock(html, lower, i);
            if (step.Abort) {
                return false;
            }
            if (step.FoundLocalImg) {
                hasLocalImg = true;
            }
            i = step.NextIndex;
            continue;
        }
        const textStep = skipIgnorableTextAt(html, lower, i);
        if (textStep < 0) {
            return false;
        }
        i = textStep;
    }
    return hasLocalImg;
}

interface TagScanStep {
    NextIndex: number;
    FoundLocalImg: boolean;
    Abort: boolean;
}

/** Advance past one comment, `<img ...>`, skipped metadata block, or generic tag; abort on unterminated tags. */
function scanHtmlTagOrBlock(html: string, lower: string, start: number): TagScanStep {
    if (lower.startsWith('<!--', start)) {
        const endComment = lower.indexOf('-->', start + 4);
        return { NextIndex: endComment >= 0 ? endComment + 3 : html.length, FoundLocalImg: false, Abort: false };
    }
    const tagEnd = findHtmlTagEnd(html, start + 1);
    if (tagEnd < 0) {
        // Unterminated tag or stray quote: fail safe toward the HTML sanitization path.
        return { NextIndex: html.length, FoundLocalImg: false, Abort: true };
    }
    const rawTag = html.slice(start + 1, tagEnd);
    const tagName = readHtmlTagName(rawTag);
    if (tagName === 'img') {
        const kind = classifyImgTagSrc(rawTag);
        return { NextIndex: tagEnd + 1, FoundLocalImg: kind === 'local', Abort: kind === 'other' };
    }
    if (SKIPPED_HTML_BLOCKS.has(tagName) && !rawTag.trimEnd().endsWith('/')) {
        return { NextIndex: skipRawHtmlBlock(html, lower, tagName, tagEnd + 1), FoundLocalImg: false, Abort: false };
    }
    return { NextIndex: tagEnd + 1, FoundLocalImg: false, Abort: false };
}

/** Classify an `<img>` tag's `src` attribute as local (`file:`/`webkit-fake-url:`), non-local, or absent. */
function classifyImgTagSrc(rawTag: string): 'local' | 'other' | 'none' {
    const src = readHtmlAttribute(rawTag, 'src');
    if (src === null) {
        return 'none';
    }
    const normalized = src.trim().toLowerCase();
    return normalized.startsWith('file:') || normalized.startsWith('webkit-fake-url:') ? 'local' : 'other';
}

/** Advance past a skipped block element (`<head>`, `<style>`, `<script>`, `<title>`, `<xml>`, `<noscript>`). */
function skipRawHtmlBlock(html: string, lower: string, tagName: string, afterOpenEnd: number): number {
    const closeToken = `</${tagName}`;
    const closeStart = lower.indexOf(closeToken, afterOpenEnd);
    if (closeStart < 0) {
        return html.length;
    }
    const closeEnd = html.indexOf('>', closeStart + closeToken.length);
    return closeEnd >= 0 ? closeEnd + 1 : html.length;
}

/** Advance past whitespace or `&nbsp;`/`&#160;`/`&#xa0;`; return `-1` if real visible text starts at `index`. */
function skipIgnorableTextAt(html: string, lower: string, index: number): number {
    const ch = html.charCodeAt(index);
    if (ch === 38) { // '&'
        if (lower.startsWith('&nbsp;', index) || lower.startsWith('&#160;', index) || lower.startsWith('&#xa0;', index)) {
            return index + 6;
        }
    }
    if (ch > 32 && ch !== 160 && ch !== 0xfeff && ch !== 0x200b) {
        return -1;
    }
    return index + 1;
}

/** Find the closing `>` of a tag starting at `start`, ignoring `>` inside quoted attribute values. */
function findHtmlTagEnd(html: string, start: number): number {
    let quote = 0;
    for (let i = start; i < html.length; i += 1) {
        const ch = html.charCodeAt(i);
        if (quote !== 0) {
            if (ch === quote) {
                quote = 0;
            }
        } else if (ch === 34 || ch === 39) { // '"' or "'"
            quote = ch;
        } else if (ch === 62) { // '>'
            return i;
        }
    }
    return -1;
}

/** Extract the lowercase tag name from the interior of `<...>` (empty string for closing/special tags). */
function readHtmlTagName(rawTag: string): string {
    let i = skipAsciiWhitespace(rawTag, 0);
    const start = i;
    while (i < rawTag.length && isTagNameChar(rawTag.charCodeAt(i))) {
        i += 1;
    }
    return rawTag.slice(start, i).toLowerCase();
}

function isTagNameChar(ch: number): boolean {
    return (
        (ch >= 65 && ch <= 90) ||
        (ch >= 97 && ch <= 122) ||
        (ch >= 48 && ch <= 57) ||
        ch === 58 || // ':'
        ch === 45 // '-'
    );
}

function skipAsciiWhitespace(text: string, index: number): number {
    let i = index;
    while (i < text.length && text.charCodeAt(i) <= 32) {
        i += 1;
    }
    return i;
}

/** Read a single attribute value from the interior of an HTML start tag without regexes. */
function readHtmlAttribute(rawTag: string, targetName: string): string | null {
    let i = skipAsciiWhitespace(rawTag, 0);
    while (i < rawTag.length && rawTag.charCodeAt(i) > 32 && rawTag.charCodeAt(i) !== 47) {
        i += 1;
    }
    while (i < rawTag.length) {
        while (i < rawTag.length && (rawTag.charCodeAt(i) <= 32 || rawTag.charCodeAt(i) === 47)) {
            i += 1;
        }
        const nameEnd = scanAttrNameEnd(rawTag, i);
        const attrName = rawTag.slice(i, nameEnd).toLowerCase();
        i = skipAsciiWhitespace(rawTag, nameEnd);
        const parsed = parseAttrValue(rawTag, i);
        i = parsed.NextIndex;
        if (attrName === targetName) {
            return parsed.Value;
        }
    }
    return null;
}

function scanAttrNameEnd(rawTag: string, start: number): number {
    let i = start;
    while (i < rawTag.length) {
        const ch = rawTag.charCodeAt(i);
        if (ch <= 32 || ch === 61 || ch === 47) { // whitespace, '=', '/'
            break;
        }
        i += 1;
    }
    return i;
}

function parseAttrValue(rawTag: string, start: number): { Value: string; NextIndex: number } {
    if (start >= rawTag.length || rawTag.charCodeAt(start) !== 61) { // '='
        return { Value: '', NextIndex: start };
    }
    let i = skipAsciiWhitespace(rawTag, start + 1);
    if (i < rawTag.length && (rawTag.charCodeAt(i) === 34 || rawTag.charCodeAt(i) === 39)) {
        const quote = rawTag.charCodeAt(i);
        i += 1;
        const valStart = i;
        while (i < rawTag.length && rawTag.charCodeAt(i) !== quote) {
            i += 1;
        }
        return { Value: rawTag.slice(valStart, i), NextIndex: i < rawTag.length ? i + 1 : i };
    }
    const valStart = i;
    while (i < rawTag.length && rawTag.charCodeAt(i) > 32) {
        i += 1;
    }
    return { Value: rawTag.slice(valStart, i), NextIndex: i };
}

/**
 * Drop of external text or HTML, inserted at the drop point when the browser can tell us
 * where that is, else at the selection. Drags that started inside the editor are left to
 * the browser — it moves the content itself, and intercepting would duplicate it.
 */
export function HandleDrop(host: ClipboardHost, event: ClipboardEventLike & { clientX?: number; clientY?: number }, isInternal: boolean): boolean {
    const data = event.dataTransfer;
    if (!data || isInternal) {
        return false;
    }
    const html = safeGetData(data, 'text/html');
    const text = safeGetData(data, 'text/plain');
    const image = firstImageFile(data);
    if (!html && !text && !image) {
        return false;
    }
    event.preventDefault();
    if (image && !html && !text) {
        host.NotifyPasteImage(image);
        return true;
    }
    const range = caretRangeAt(host, event.clientX, event.clientY) ?? host.GetSelection();
    if (html) {
        host.InsertHTML(html, true, range);
    } else {
        host.InsertPlainText(text, true, range);
    }
    return true;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * How far up to reproduce context: within one block, the block itself; across blocks, the
 * root — so a selection spanning two quoted paragraphs copies as a quote of two paragraphs.
 */
function copyRootFor(range: Range, root: Node): Node {
    const start = GetStartBlockOfRange(range, root);
    const end = GetEndBlockOfRange(range, root);
    return start && start === end ? start : root;
}

/** Elements strictly above `node` up to (excluding) `stop`, innermost first. */
function ancestorsBetween(node: Node, stop: Node): Element[] {
    const ancestors: Element[] = [];
    let current: Node | null = IsTextNode(node) ? node.parentNode : node;
    while (current && current !== stop && current.nodeType === Node.ELEMENT_NODE) {
        ancestors.push(current as Element);
        current = current.parentNode;
    }
    return ancestors;
}

function wrapWithContext(contents: DocumentFragment, from: Node, stop: Node): Node {
    return wrapWithClones(contents, ancestorsBetween(from, stop));
}

/** Nest `contents` inside shallow clones of `ancestors` (innermost first). */
function wrapWithClones(contents: Node, ancestors: readonly Element[]): Node {
    let wrapped: Node = contents;
    for (const ancestor of ancestors) {
        const clone = ancestor.cloneNode(false) as Element;
        clone.appendChild(wrapped);
        wrapped = clone;
    }
    return wrapped;
}

/** Place HTML and plain text on the clipboard. */
function writeClipboard(data: ClipboardDataLike, contents: Node, host: ClipboardHost): void {
    const holder = CreateElement(OwnerDocumentOf(host.Root), 'DIV', null, [contents]);
    let html = GetHTML(holder);
    if (host.WillCutCopy) {
        html = host.WillCutCopy(html);
    }
    data.setData('text/html', html);
    data.setData('text/plain', FragmentToPlainText(holder));
}

function safeGetData(data: ClipboardDataLike, format: string): string {
    try {
        return data.getData(format) ?? '';
    } catch {
        return '';
    }
}

function firstImageFile(data: ClipboardDataLike): File | null {
    const files = data.files;
    if (!files) {
        return null;
    }
    for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        if (file && /^image\//.test(file.type)) {
            return file;
        }
    }
    return null;
}

/** The caret position under a point, where the browser exposes one. */
function caretRangeAt(host: ClipboardHost, x: number | undefined, y: number | undefined): Range | null {
    if (x === undefined || y === undefined) {
        return null;
    }
    const doc = OwnerDocumentOf(host.Root) as Document & {
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    let range: Range | null = null;
    if (typeof doc.caretPositionFromPoint === 'function') {
        const position = doc.caretPositionFromPoint(x, y);
        if (position) {
            range = doc.createRange();
            range.setStart(position.offsetNode, position.offset);
            range.collapse(true);
        }
    } else if (typeof doc.caretRangeFromPoint === 'function') {
        range = doc.caretRangeFromPoint(x, y);
    }
    if (range && (range.startContainer === host.Root || host.Root.contains(range.startContainer))) {
        return range;
    }
    return null;
}
