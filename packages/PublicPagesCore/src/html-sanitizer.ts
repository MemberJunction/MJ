/**
 * @fileoverview Allowlist rich-text HTML sanitizer for the `rich-text` block (and any block prop
 * declared as `html`). A small single-pass tokenizer keeps only allowlisted tags and attributes,
 * validates every URL attribute through {@link SanitizeUrl} after entity decoding, drops the full
 * content of executable/embedding containers, and always emits balanced markup.
 * @module @memberjunction/public-pages-core
 */
import { EscapeAttribute, SanitizeUrl } from './escape.js';

/** Tags kept (with their allowlisted attributes). Everything else is unwrapped to its text. */
const ALLOWED_TAG_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
    p: [], br: [], hr: [], strong: [], b: [], em: [], i: [], u: [], s: [], small: [], mark: [],
    sup: [], sub: [], span: [], code: [], pre: [], blockquote: ['cite'],
    h2: [], h3: [], h4: [], h5: [], h6: [],
    ul: [], ol: ['start'], li: [],
    a: ['href', 'title', 'target'],
    img: ['src', 'alt', 'width', 'height', 'title'],
    table: [], thead: [], tbody: [], tfoot: [], tr: [], th: ['colspan', 'rowspan', 'scope'], td: ['colspan', 'rowspan'],
    figure: [], figcaption: [],
};

/** Elements that never have a closing tag. */
const VOID_TAGS = new Set<string>(['br', 'hr', 'img']);

/** Containers whose entire content is dropped (executable, embedding, or parser-confusing). */
const DROP_CONTENT_TAGS = new Set<string>([
    'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'template', 'noscript',
    'noembed', 'noframes', 'textarea', 'title', 'xmp', 'plaintext', 'svg', 'math', 'select', 'option',
    'form', 'button', 'input', 'link', 'meta', 'base', 'head', 'portal',
]);

/** Attributes whose values are URLs and must pass {@link SanitizeUrl}. */
const URL_ATTRIBUTES = new Set<string>(['href', 'src', 'cite']);

/** Attributes that must be small positive integers. */
const INTEGER_ATTRIBUTES = new Set<string>(['width', 'height', 'colspan', 'rowspan', 'start']);

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n', nbsp: ' ' };

interface ParsedTag {
    Name: string;
    IsClosing: boolean;
    SelfClosing: boolean;
    Attributes: Array<{ Name: string; Value: string }>;
    End: number;
}

/**
 * Sanitizes untrusted rich-text HTML. Output contains only allowlisted tags/attributes, no
 * comments, no event handlers, no `style`, no executable URLs, and is always tag-balanced.
 */
export function SanitizeRichTextHtml(input: string | null | undefined): string {
    if (typeof input !== 'string' || input.length === 0) {
        return '';
    }
    const out: string[] = [];
    const openStack: string[] = [];
    let i = 0;
    while (i < input.length) {
        const lt = input.indexOf('<', i);
        if (lt < 0) {
            out.push(escapeTextSegment(input.slice(i)));
            break;
        }
        out.push(escapeTextSegment(input.slice(i, lt)));
        i = processMarkup(input, lt, out, openStack);
    }
    while (openStack.length > 0) {
        out.push(`</${openStack.pop()}>`);
    }
    return out.join('');
}

/** Handles one `<...` construct starting at `lt` and returns the index to resume scanning from. */
function processMarkup(input: string, lt: number, out: string[], openStack: string[]): number {
    if (input.startsWith('<!--', lt)) {
        const end = input.indexOf('-->', lt + 4);
        return end < 0 ? input.length : end + 3;
    }
    if (input[lt + 1] === '!' || input[lt + 1] === '?') {
        const end = input.indexOf('>', lt);
        return end < 0 ? input.length : end + 1;
    }
    const tag = parseTag(input, lt);
    if (!tag) {
        out.push('&lt;');
        return lt + 1;
    }
    if (DROP_CONTENT_TAGS.has(tag.Name)) {
        return tag.IsClosing || tag.SelfClosing ? tag.End : skipDroppedContent(input, tag);
    }
    emitTag(tag, out, openStack);
    return tag.End;
}

function emitTag(tag: ParsedTag, out: string[], openStack: string[]): void {
    const allowedAttributes = ALLOWED_TAG_ATTRIBUTES[tag.Name];
    if (!allowedAttributes) {
        return; // Unknown tag: unwrap (its text content is still emitted, escaped).
    }
    if (tag.IsClosing) {
        closeTag(tag.Name, out, openStack);
        return;
    }
    out.push(`<${tag.Name}${buildAttributes(tag, allowedAttributes)}>`);
    if (!VOID_TAGS.has(tag.Name)) {
        openStack.push(tag.Name);
    }
}

function closeTag(name: string, out: string[], openStack: string[]): void {
    const index = openStack.lastIndexOf(name);
    if (index < 0) {
        return; // Stray closing tag: dropped.
    }
    while (openStack.length > index) {
        out.push(`</${openStack.pop()}>`);
    }
}

function skipDroppedContent(input: string, tag: ParsedTag): number {
    const lower = input.toLowerCase();
    let searchFrom = tag.End;
    while (searchFrom < input.length) {
        const close = lower.indexOf(`</${tag.Name}`, searchFrom);
        if (close < 0) {
            return input.length;
        }
        const after = lower[close + tag.Name.length + 2];
        if (after === undefined || after === '>' || /[\s/]/.test(after)) {
            const end = input.indexOf('>', close);
            return end < 0 ? input.length : end + 1;
        }
        searchFrom = close + 1;
    }
    return input.length;
}

function buildAttributes(tag: ParsedTag, allowed: readonly string[]): string {
    const parts: string[] = [];
    let hasBlankTarget = false;
    for (const attr of tag.Attributes) {
        if (!allowed.includes(attr.Name)) {
            continue;
        }
        const value = sanitizeAttributeValue(attr.Name, attr.Value);
        if (value === null) {
            continue;
        }
        if (attr.Name === 'target') {
            hasBlankTarget = true;
        }
        parts.push(` ${attr.Name}="${EscapeAttribute(value)}"`);
    }
    if (hasBlankTarget) {
        parts.push(' rel="noopener noreferrer"');
    }
    return parts.join('');
}

function sanitizeAttributeValue(name: string, rawValue: string): string | null {
    const decoded = DecodeHtmlEntities(rawValue).trim();
    if (URL_ATTRIBUTES.has(name)) {
        return SanitizeUrl(decoded, { AllowDataImages: name === 'src' });
    }
    if (INTEGER_ATTRIBUTES.has(name)) {
        return /^\d{1,4}$/.test(decoded) ? decoded : null;
    }
    if (name === 'target') {
        return decoded === '_blank' ? '_blank' : null;
    }
    if (name === 'scope') {
        return ['row', 'col', 'rowgroup', 'colgroup'].includes(decoded) ? decoded : null;
    }
    return decoded;
}

/** Parses a start or end tag at `lt`. Returns null when the `<` does not begin a tag. */
function parseTag(input: string, lt: number): ParsedTag | null {
    const match = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/.exec(input.slice(lt, lt + 64));
    if (!match) {
        return null;
    }
    const tag: ParsedTag = { Name: match[2].toLowerCase(), IsClosing: match[1] === '/', SelfClosing: false, Attributes: [], End: input.length };
    let i = lt + match[0].length;
    while (i < input.length) {
        const ch = input[i];
        if (ch === '>') {
            tag.End = i + 1;
            return tag;
        }
        if (ch === '/' && input[i + 1] === '>') {
            tag.SelfClosing = true;
            tag.End = i + 2;
            return tag;
        }
        if (/[\s/]/.test(ch)) {
            i++;
            continue;
        }
        i = parseAttribute(input, i, tag);
    }
    return tag;
}

function parseAttribute(input: string, start: number, tag: ParsedTag): number {
    const nameMatch = /^[^\s/>=]+/.exec(input.slice(start, start + 256));
    if (!nameMatch) {
        return start + 1;
    }
    const name = nameMatch[0].toLowerCase();
    let i = start + nameMatch[0].length;
    while (i < input.length && /\s/.test(input[i])) i++;
    if (input[i] !== '=') {
        tag.Attributes.push({ Name: name, Value: '' });
        return i;
    }
    i++;
    while (i < input.length && /\s/.test(input[i])) i++;
    const quote = input[i];
    if (quote === '"' || quote === "'") {
        const end = input.indexOf(quote, i + 1);
        const stop = end < 0 ? input.length : end;
        tag.Attributes.push({ Name: name, Value: input.slice(i + 1, stop) });
        return end < 0 ? input.length : end + 1;
    }
    const unquoted = /^[^\s>]*/.exec(input.slice(i))?.[0] ?? '';
    tag.Attributes.push({ Name: name, Value: unquoted });
    return i + unquoted.length;
}

/** Escapes a text run: keeps well-formed entities, escapes stray `&`, `<`, `>`. */
function escapeTextSegment(text: string): string {
    return text
        .replace(/&(?!(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});)/gi, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/** Decodes numeric and common named HTML entities (used before URL validation). */
export function DecodeHtmlEntities(value: string): string {
    return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (whole, body: string) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        }
        return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
    });
}
