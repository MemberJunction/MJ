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

/**
 * Convert simple HTML to structured text. Text that already begins with `#` is escaped (`\#`) so
 * only real headings read as headings.
 */
export function HtmlToStructuredText(html: string): { Text: string; HeadingCount: number } {
    let headingCount = 0;
    let text = html
        .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
            headingCount++;
            return `\n\n${HEADING_MARKER}${level}${stripTags(inner)}\n\n`;
        })
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<li[^>]*>/gi, '\n- ')
        .replace(/<\/(td|th)>/gi, '\t')
        .replace(/<\/(p|div|tr|table|ul|ol|blockquote)>/gi, '\n\n');
    text = decodeEntities(stripTags(text));
    const lines = text.split('\n').map((line) => {
        const trimmed = line.replace(/[ \t]+$/g, '').replace(/^[ \t]+/, '');
        if (trimmed.startsWith(HEADING_MARKER)) {
            const level = Number(trimmed.charAt(HEADING_MARKER.length));
            const title = trimmed.slice(HEADING_MARKER.length + 1).replace(/\s+/g, ' ').trim();
            return title ? `${'#'.repeat(level)} ${title}` : '';
        }
        return trimmed.startsWith('#') ? `\\${trimmed}` : trimmed;
    });
    return { Text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), HeadingCount: headingCount };
}

/** Remove every tag, keeping the text between them. */
function stripTags(html: string): string {
    return html.replace(/<[^>]*>/g, '');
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
