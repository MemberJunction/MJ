/**
 * @fileoverview Turns simple HTML — the kind a document converter emits — into structured text:
 * paragraphs separated by blank lines, list items as `- ` lines, and headings as Markdown heading
 * lines (`#` per level), so a structure-aware segmenter can split it by section.
 *
 * Deliberately small: it handles the tags mammoth produces for Word documents (headings, paragraphs,
 * lists, tables, line breaks, inline formatting), not arbitrary web pages.
 *
 * @module @memberjunction/document-parsing
 */

import mammoth from 'mammoth';
import { IsOle2Document, ParseLegacyDocBytes } from './officeLegacy.js';

/** Marks a heading while tags are being stripped; the NUL bytes cannot occur in converter HTML. */
const HEADING_MARKER = '\u0000H';

/** Named entities a document converter emits. */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
};

/** A Word document as structured text. */
export interface StructuredWordText {
    /** The text, with headings as Markdown lines. */
    Text: string;
    /** How many headings the document had. */
    HeadingCount: number;
    /** Warnings the converter raised — an unsupported style, a dropped element. */
    Messages: readonly unknown[];
}

/**
 * Read a Word document as structured text. For `.docx`, Word's "Heading 1" to "Heading 6" styles
 * become Markdown headings and everything else becomes plain paragraphs and `- ` list items.
 * Legacy binary `.doc` files fall back to the OLE2 piece-table extractor (`HeadingCount: 0`).
 */
export async function ParseWordToStructuredText(bytes: Uint8Array | Buffer): Promise<StructuredWordText> {
    const buf = ownedBuffer(bytes);
    if (IsOle2Document(buf)) {
        return { Text: ParseLegacyDocBytes(buf), HeadingCount: 0, Messages: [] };
    }
    const result = await mammoth.convertToHtml({ buffer: buf });
    const structured = HtmlToStructuredText(result.value ?? '');
    return { Text: structured.Text, HeadingCount: structured.HeadingCount, Messages: result.messages ?? [] };
}

/** Block elements whose closing tag terminates a paragraph/block boundary. */
const BLOCK_CLOSE_TAGS = new Set(['p', 'div', 'tr', 'table', 'ul', 'ol', 'blockquote']);

/** Elements whose inner content is discarded completely rather than emitted as text. */
const SKIP_CONTENT_TAGS = new Set(['script', 'style']);

/**
 * Convert simple HTML to structured text. Text that already begins with `#` is escaped (`\#`) so
 * only real headings read as headings.
 *
 * Uses a single-pass linear scanner rather than nested tag regexes so malformed or adversarial
 * HTML cannot trigger catastrophic backtracking or incomplete tag stripping.
 */
export function HtmlToStructuredText(html: string): { Text: string; HeadingCount: number } {
    const { RawText, HeadingCount } = tokenizeHtmlLinear(html);
    const decoded = decodeEntities(RawText);
    const lines = decoded.split('\n').map((line) => {
        const trimmed = trimHorizontalWhitespace(line);
        if (trimmed.startsWith(HEADING_MARKER)) {
            const level = Number(trimmed.charAt(HEADING_MARKER.length));
            const title = trimmed.slice(HEADING_MARKER.length + 1).replace(/\s+/g, ' ').trim();
            return title ? `${'#'.repeat(level)} ${title}` : '';
        }
        return trimmed.startsWith('#') ? `\\${trimmed}` : trimmed;
    });
    return { Text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), HeadingCount };
}

/**
 * Single-pass O(n) HTML tokenizer that drops `<script>`/`<style>` blocks and markup tags while
 * preserving headings, list items, breaks, table cells, and block boundaries.
 */
function tokenizeHtmlLinear(html: string): { RawText: string; HeadingCount: number } {
    const out: string[] = [];
    let headingCount = 0;
    let activeSkipTag: string | null = null;
    let activeHeadingLevel: number | null = null;
    let cursor = 0;

    while (cursor < html.length) {
        const lt = html.indexOf('<', cursor);
        if (lt === -1) {
            if (activeSkipTag === null) {
                out.push(html.slice(cursor));
            }
            break;
        }
        if (lt > cursor && activeSkipTag === null) {
            out.push(html.slice(cursor, lt));
        }

        const gt = html.indexOf('>', lt + 1);
        if (gt === -1) {
            // Unclosed `<` at end of input — discard the trailing tag fragment.
            break;
        }

        const parsed = parseTagHeader(html.slice(lt + 1, gt));
        cursor = gt + 1;
        if (!parsed) {
            continue;
        }

        if (activeSkipTag !== null) {
            if (parsed.IsClose && parsed.Name === activeSkipTag) {
                activeSkipTag = null;
            }
            continue;
        }

        if (!parsed.IsClose && !parsed.IsSelfClosing && SKIP_CONTENT_TAGS.has(parsed.Name)) {
            activeSkipTag = parsed.Name;
            continue;
        }

        const headingLevel = parseHeadingLevel(parsed.Name);
        if (headingLevel !== null) {
            if (!parsed.IsClose && activeHeadingLevel === null) {
                headingCount++;
                activeHeadingLevel = headingLevel;
                out.push(`\n\n${HEADING_MARKER}${headingLevel}`);
            } else if (parsed.IsClose && activeHeadingLevel === headingLevel) {
                activeHeadingLevel = null;
                out.push('\n\n');
            }
            continue;
        }

        // Inside a heading, ignore structural break/block tags so heading text stays on one line.
        if (activeHeadingLevel !== null) {
            continue;
        }

        if (!parsed.IsClose && parsed.Name === 'br') {
            out.push('\n');
        } else if (!parsed.IsClose && parsed.Name === 'li') {
            out.push('\n- ');
        } else if (parsed.IsClose && (parsed.Name === 'td' || parsed.Name === 'th')) {
            out.push('\t');
        } else if (parsed.IsClose && BLOCK_CLOSE_TAGS.has(parsed.Name)) {
            out.push('\n\n');
        }
    }

    return { RawText: out.join(''), HeadingCount: headingCount };
}

/** Extract the normalized tag name and open/close flags from the raw slice inside `<...>`. */
function parseTagHeader(rawInner: string): { Name: string; IsClose: boolean; IsSelfClosing: boolean } | null {
    const trimmed = rawInner.trim();
    if (trimmed.length === 0) {
        return null;
    }
    const isClose = trimmed.startsWith('/');
    const isSelfClosing = !isClose && trimmed.endsWith('/');
    let start = isClose ? 1 : 0;
    while (start < trimmed.length && (trimmed[start] === ' ' || trimmed[start] === '\t')) {
        start++;
    }
    let end = start;
    while (end < trimmed.length) {
        const ch = trimmed[end];
        const isAsciiLetter = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z');
        const isDigit = ch >= '0' && ch <= '9';
        if (!isAsciiLetter && !isDigit) {
            break;
        }
        end++;
    }
    if (end === start) {
        return null;
    }
    return {
        Name: trimmed.slice(start, end).toLowerCase(),
        IsClose: isClose,
        IsSelfClosing: isSelfClosing,
    };
}

/** Return 1..6 when `tagName` is `h1`..`h6`, otherwise null. */
function parseHeadingLevel(tagName: string): number | null {
    if (tagName.length === 2 && tagName[0] === 'h' && tagName[1] >= '1' && tagName[1] <= '6') {
        return Number(tagName[1]);
    }
    return null;
}

/** Trim leading and trailing spaces and tabs in O(n) without regex backtracking. */
function trimHorizontalWhitespace(line: string): string {
    let start = 0;
    let end = line.length;
    while (start < end && (line[start] === ' ' || line[start] === '\t')) {
        start++;
    }
    while (end > start && (line[end - 1] === ' ' || line[end - 1] === '\t')) {
        end--;
    }
    return line.slice(start, end);
}

/** Decode the named and numeric character references a converter emits. */
function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, ref: string) => {
        if (ref.startsWith('#x') || ref.startsWith('#X')) {
            return String.fromCodePoint(parseInt(ref.slice(2), 16));
        }
        if (ref.startsWith('#')) {
            return String.fromCodePoint(parseInt(ref.slice(1), 10));
        }
        return NAMED_ENTITIES[ref.toLowerCase()] ?? match;
    });
}

/** The bytes as a Buffer that owns its memory (mammoth reads the whole underlying buffer). */
function ownedBuffer(bytes: Uint8Array | Buffer): Buffer {
    const owned = new Uint8Array(bytes.byteLength);
    owned.set(bytes);
    return Buffer.from(owned.buffer);
}
