/**
 * @fileoverview Minimal, safe Markdown → HTML conversion for `rich-text` blocks authored in
 * Markdown (headings, paragraphs, bold/italic, inline code, fenced code, links, lists, quotes).
 * All text is escaped first and the result is passed through {@link SanitizeRichTextHtml}, so no
 * raw Markdown syntax (`**`, `##`, fences) ever reaches visible text and no markup can be injected.
 * @module @memberjunction/public-pages-core
 */
import { EscapeHtml, SanitizeUrl } from './escape.js';
import { SanitizeRichTextHtml } from './html-sanitizer.js';

/** Escapes HTML but keeps backticks literal so inline-code spans can still be recognized (backticks are inert in element content). */
function escapeMarkdownText(value: string): string {
    return EscapeHtml(value).replace(/&#96;/g, '`');
}

/** Converts inline Markdown on an already-escaped line. */
function renderInline(escaped: string): string {
    return escaped
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/__([^_]+)__/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
        .replace(/(^|[^_\w])_([^_\s][^_]*)_/g, '$1<em>$2</em>')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_whole, label: string, href: string) => {
            const safe = SanitizeUrl(href.replace(/&amp;/g, '&'));
            return safe ? `<a href="${EscapeHtml(safe)}">${label}</a>` : label;
        });
}

interface MarkdownState {
    Html: string[];
    Paragraph: string[];
    ListType: 'ul' | 'ol' | null;
    InCode: boolean;
    Code: string[];
}

function flushParagraph(state: MarkdownState): void {
    if (state.Paragraph.length > 0) {
        state.Html.push(`<p>${renderInline(state.Paragraph.join(' '))}</p>`);
        state.Paragraph = [];
    }
}

function closeList(state: MarkdownState): void {
    if (state.ListType) {
        state.Html.push(`</${state.ListType}>`);
        state.ListType = null;
    }
}

function handleListItem(state: MarkdownState, type: 'ul' | 'ol', text: string): void {
    flushParagraph(state);
    if (state.ListType !== type) {
        closeList(state);
        state.Html.push(`<${type}>`);
        state.ListType = type;
    }
    state.Html.push(`<li>${renderInline(text)}</li>`);
}

function handleLine(state: MarkdownState, rawLine: string): void {
    const line = escapeMarkdownText(rawLine);
    const heading = /^(#{1,6})\s+(.*)$/.exec(rawLine.trim());
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(rawLine);
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(rawLine);
    if (heading) {
        flushParagraph(state);
        closeList(state);
        const level = Math.max(heading[1].length, 2); // h1 is reserved for the page title
        state.Html.push(`<h${level}>${renderInline(escapeMarkdownText(heading[2].replace(/\s+#+\s*$/, '')))}</h${level}>`);
    } else if (bullet) {
        handleListItem(state, 'ul', escapeMarkdownText(bullet[1]));
    } else if (ordered) {
        handleListItem(state, 'ol', escapeMarkdownText(ordered[1]));
    } else if (/^\s*>\s?/.test(rawLine)) {
        flushParagraph(state);
        closeList(state);
        state.Html.push(`<blockquote><p>${renderInline(escapeMarkdownText(rawLine.replace(/^\s*>\s?/, '')))}</p></blockquote>`);
    } else if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(rawLine)) {
        flushParagraph(state);
        closeList(state);
        state.Html.push('<hr>');
    } else if (rawLine.trim() === '') {
        flushParagraph(state);
        closeList(state);
    } else {
        closeList(state);
        state.Paragraph.push(line.trim());
    }
}

/** Converts Markdown to sanitized HTML. */
export function RenderMarkdownToHtml(markdown: string | null | undefined): string {
    if (typeof markdown !== 'string' || markdown.trim().length === 0) {
        return '';
    }
    const state: MarkdownState = { Html: [], Paragraph: [], ListType: null, InCode: false, Code: [] };
    for (const rawLine of markdown.replace(/\r\n?/g, '\n').split('\n')) {
        if (/^\s*```/.test(rawLine)) {
            if (state.InCode) {
                state.Html.push(`<pre><code>${state.Code.map((l) => EscapeHtml(l)).join('\n')}</code></pre>`);
                state.Code = [];
                state.InCode = false;
            } else {
                flushParagraph(state);
                closeList(state);
                state.InCode = true;
            }
            continue;
        }
        if (state.InCode) {
            state.Code.push(rawLine);
            continue;
        }
        handleLine(state, rawLine);
    }
    if (state.InCode) {
        state.Html.push(`<pre><code>${state.Code.map((l) => EscapeHtml(l)).join('\n')}</code></pre>`);
    }
    flushParagraph(state);
    closeList(state);
    return SanitizeRichTextHtml(state.Html.join(''));
}
