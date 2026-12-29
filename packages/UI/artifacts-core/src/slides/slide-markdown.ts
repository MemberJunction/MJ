import type { SlideRegionSpec } from './slide-deck-engine.js';
import { EscapeHtml, MarkdownEngine } from '@memberjunction/markdown-core';
import { ParseDocumentBlocks, type DocumentBlockSpec } from '../docs/document-blocks.js';

export interface SlideMarkdownRun {
    Text: string;
    Bold?: boolean;
    Italic?: boolean;
    Code?: boolean;
    Href?: string;
    Strike?: boolean;
}

export type SlideMarkdownNode =
    | { Type: 'paragraph' | 'code'; Runs: SlideMarkdownRun[] }
    | { Type: 'heading'; Depth: number; Runs: SlideMarkdownRun[] }
    | { Type: 'list'; Ordered: boolean; Start: number; Items: SlideMarkdownNode[][] }
    | { Type: 'blockquote'; Children: SlideMarkdownNode[] }
    | { Type: 'table'; Header: SlideMarkdownRun[][]; Rows: SlideMarkdownRun[][][] }
    | { Type: 'mj-block'; BlockSpec?: DocumentBlockSpec }
    | { Type: 'rule' };

export interface SlideMarkdownOptions {
    StrictOffline?: boolean;
    NumericColumns?: readonly string[];
    /** Give contenteditable cells stable source coordinates without embedding raw Markdown. */
    TrackTableCells?: boolean;
    /** Only a trusted viewer-projection adapter may provide markup for governed blocks. */
    RenderBlock?: (block: DocumentBlockSpec) => string;
}

export interface SlideMarkdownParagraph {
    Runs: SlideMarkdownRun[];
    Level: number;
    Bullet?: 'ordered' | 'unordered';
    Ordinal?: number;
    Heading?: number;
    Quote?: boolean;
    Attribution?: boolean;
    TableRow?: string[];
    Header?: boolean;
}

// Configure the parser once. Never invoke the HTML or extension rendering pipeline.
const parser = new MarkdownEngine();
parser.ConfigureMarked({
    enableHtml: false, enableJavaScript: false, enableSvgRenderer: false,
    enableMermaid: false, enableMath: false, enableHighlight: false,
    enableCodeCopy: false, enableHeadingIds: false, enableCollapsibleHeadings: false,
    enableSmartypants: false, enableAlerts: false
});

type Token = ReturnType<MarkdownEngine['ParseToTokens']>[number];
// Exclude the parser's open-ended extension payloads. Unsupported tokens are dropped.
const tokenKinds = [
    'text', 'escape', 'codespan', 'br', 'strong', 'em', 'link', 'del',
    'image', 'paragraph', 'code', 'heading', 'list', 'blockquote', 'table', 'hr'
] as const;
type PresentationToken = Extract<Token, { type: typeof tokenKinds[number] }>;
const supported: ReadonlySet<string> = new Set(tokenKinds);

function isPresentationToken(item: Token): item is PresentationToken {
    return supported.has(item.type);
}

function safeHref(href?: string): string | undefined {
    if (!href || /[\s\u0000-\u001f\u007f]/u.test(href)) return;
    return /^(?:https?:\/\/[^/]|mailto:|tel:)/i.test(href) ? href : undefined;
}

function inlineRuns(tokens: readonly Token[], style: Omit<SlideMarkdownRun, 'Text'> = {}): SlideMarkdownRun[] {
    return tokens.flatMap((item): SlideMarkdownRun[] => {
        if (!isPresentationToken(item)) return [];
        switch (item.type) {
            case 'strong': return inlineRuns(item.tokens, { ...style, Bold: true });
            case 'em': return inlineRuns(item.tokens, { ...style, Italic: true });
            case 'del': return inlineRuns(item.tokens, { ...style, Strike: true });
            case 'link': return inlineRuns(item.tokens, { ...style, Href: safeHref(item.href) });
            case 'codespan': return [{ ...style, Text: item.text, Code: true }];
            case 'br': return [{ ...style, Text: '\n' }];
            case 'image': // Images must pass through the separate, governed image-region path.
            case 'text':
            case 'escape': return [{ ...style, Text: item.text }];
            default: return [];
        }
    });
}

function blockNodes(tokens: readonly Token[]): SlideMarkdownNode[] {
    return tokens.flatMap((item): SlideMarkdownNode[] => {
        if (!isPresentationToken(item)) return [];
        switch (item.type) {
            case 'heading': return [{ Type: 'heading', Depth: item.depth, Runs: inlineRuns(item.tokens) }];
            case 'text':
            case 'paragraph': return [{ Type: 'paragraph', Runs: inlineRuns(item.tokens ?? [item]) }];
            case 'blockquote': return [{ Type: 'blockquote', Children: blockNodes(item.tokens) }];
            case 'code': return [{ Type: 'code', Runs: [{ Text: item.text, Code: true }] }];
            case 'hr': return [{ Type: 'rule' }];
            case 'list': return [{
                Type: 'list', Ordered: item.ordered, Start: item.start === '' ? 1 : item.start,
                Items: item.items.map(child => blockNodes(child.tokens))
            }];
            case 'table': return [{
                Type: 'table', Header: item.header.map(cell => inlineRuns(cell.tokens)),
                Rows: item.rows.map(row => row.map(cell => inlineRuns(cell.tokens)))
            }];
            default: return [];
        }
    });
}

/** Separate governed directives before lexing prose, never exposing raw directive JSON as text. */
export function ParseSlideMarkdown(markdown: string): SlideMarkdownNode[] {
    return ParseDocumentBlocks(String(markdown ?? '')).flatMap((segment): SlideMarkdownNode[] => {
        if (segment.Type === 'mj-block') return [{ Type: 'mj-block', BlockSpec: segment.BlockSpec }];
        // ParseDocumentBlocks reports malformed or unclosed directives as prose. Fail closed,
        // retaining any preceding prose as well as literal fenced examples.
        const tokens = parser.ParseToTokens(segment.RawText);
        const invalid = tokens.findIndex(token => token.type !== 'code' && /^[ \t]*:::mj-block(?:\s|$)/m.test(token.raw));
        if (invalid < 0) return blockNodes(tokens);
        const text = tokens[invalid].raw.split(/^[ \t]*:::mj-block(?:\s|$)/m, 1)[0];
        return [...blockNodes(tokens.slice(0, invalid)), ...blockNodes(parser.ParseToTokens(text)), { Type: 'mj-block' }];
    });
}

/** The structured block takes precedence over its serialized copy, without losing adjacent prose. */
export function ParseSlideRegionMarkdown(region: SlideRegionSpec): SlideMarkdownNode[] {
    const nodes = ParseSlideMarkdown(region.MarkdownContent ?? '');
    if (!region.BlockSpec) return nodes;
    const index = nodes.findIndex(node => node.Type === 'mj-block' && node.BlockSpec?.BlockID === region.BlockSpec?.BlockID);
    const authoritative: SlideMarkdownNode = { Type: 'mj-block', BlockSpec: region.BlockSpec };
    if (index < 0) return [authoritative, ...nodes];
    nodes[index] = authoritative;
    return nodes;
}

function renderRuns(runs: SlideMarkdownRun[], options: SlideMarkdownOptions): string {
    return runs.map(run => {
        let html = EscapeHtml(run.Text).replace(/\n/g, '<br>');
        if (run.Bold) html = `<strong>${html}</strong>`;
        if (run.Italic) html = `<em>${html}</em>`;
        if (run.Strike) html = `<del>${html}</del>`;
        if (run.Code) html = `<code>${html}</code>`;
        const href = options.StrictOffline ? undefined : safeHref(run.Href);
        return href ? `<a href="${EscapeHtml(href)}" rel="noopener noreferrer" target="_blank">${html}</a>` : html;
    }).join('');
}

function plainText(runs: SlideMarkdownRun[]): string {
    return runs.map(run => run.Text).join('');
}

function numericColumn(rows: SlideMarkdownRun[][][], index: number): boolean {
    const values = rows.map(row => plainText(row[index] ?? []).trim()).filter(v => v && !/^(?:[-–—]|n\/a)$/i.test(v));
    // Accept signed values, accounting negatives, currency codes/symbols, compact units and percentages.
    return values.length > 0 && values.every(v =>
        /^\(?[+−-]?(?:\p{Sc}|[A-Z]{3})?[+−-]?(?:\d[\d,.]*|\.\d+)(?:%|[kKmMbBtT]|[A-Z]{3}|\p{Sc})?\)?$/u.test(v.replace(/\s/g, ''))
    );
}

function renderTable(node: Extract<SlideMarkdownNode, { Type: 'table' }>, options: SlideMarkdownOptions): string {
    const numeric = node.Header.map((cell, index) =>
        options.NumericColumns?.includes(plainText(cell).trim()) || numericColumn(node.Rows, index));
    const cells = (row: SlideMarkdownRun[][], tag: 'th' | 'td', rowIndex: number) => row.map((cell, index) => {
        const coordinates = options.TrackTableCells ? ` data-md-row="${rowIndex}" data-md-col="${index}"` : '';
        return `<${tag}${coordinates}${numeric[index] ? ' data-numeric="true"' : ''}>${renderRuns(cell, options)}</${tag}>`;
    }).join('');
    const rows = node.Rows.map((row, index) => {
        const total = /\b(?:sub[ -]?)?totals?\b/i.test(plainText(row[0] ?? []));
        return `<tr${total ? ' data-total="true"' : ''}>${cells(row, 'td', index + 1)}</tr>`;
    });
    return `<table class="mj-financial-table"><thead><tr>${cells(node.Header, 'th', 0)}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function renderNode(node: SlideMarkdownNode, options: SlideMarkdownOptions): string {
    switch (node.Type) {
        case 'heading': {
            const depth = Math.min(6, Math.max(1, Math.floor(node.Depth)));
            return `<h${depth}>${renderRuns(node.Runs, options)}</h${depth}>`;
        }
        case 'code': return `<pre>${renderRuns(node.Runs, options)}</pre>`;
        case 'paragraph': return `<p>${renderRuns(node.Runs, options)}</p>`;
        case 'rule': return '<hr>';
        case 'table': return renderTable(node, options);
        case 'blockquote': return `<blockquote>${RenderSlideMarkdownHtml(node.Children, options)}</blockquote>`;
        case 'mj-block': return node.BlockSpec && options.RenderBlock
            ? options.RenderBlock(node.BlockSpec) : '<span class="mj-block-placeholder">Data unavailable</span>';
        case 'list': {
            const tag = node.Ordered ? 'ol' : 'ul';
            const start = node.Ordered && node.Start !== 1 ? ` start="${Number(node.Start)}"` : '';
            const children = node.Items.map(item => `<li>${RenderSlideMarkdownHtml(item, options)}</li>`).join('');
            return `<${tag}${start}>${children}</${tag}>`;
        }
    }
}

/** Render only presentation-safe nodes. No automatic network fetches or raw HTML passthrough. */
export function RenderSlideMarkdownHtml(
    markdown: string | readonly SlideMarkdownNode[], options: SlideMarkdownOptions = {}
): string {
    const nodes = typeof markdown === 'string' ? ParseSlideMarkdown(markdown) : markdown;
    return nodes.map(node => renderNode(node, options)).join('');
}

function paragraphs(nodes: readonly SlideMarkdownNode[], level: number): SlideMarkdownParagraph[] {
    return nodes.flatMap((node): SlideMarkdownParagraph[] => {
        switch (node.Type) {
            case 'mj-block':
            case 'rule': return [];
            case 'blockquote': return paragraphs(node.Children, level).map(p => ({ ...p, Quote: true }));
            case 'table': return [node.Header, ...node.Rows].map((row, index) => ({
                Runs: row.flat(), TableRow: row.map(plainText), Level: level, Header: index === 0
            }));
            case 'list': return node.Items.flatMap((item, index) => {
                const lines = item.flatMap(child => paragraphs([child], child.Type === 'list' ? level + 1 : level));
                const first = lines[0];
                if (first && first.Level === level) {
                    first.Bullet = node.Ordered ? 'ordered' : 'unordered';
                    if (node.Ordered) first.Ordinal = node.Start + index;
                }
                return lines;
            });
            default: return [{ Runs: node.Runs, Level: level, Heading: node.Type === 'heading' ? node.Depth : undefined }];
        }
    });
}

/** Preserve native bullets, nested indentation, inline formatting and table rows for DrawingML. */
export function ExtractSlideMarkdownParagraphsForPptx(markdown: string | readonly SlideMarkdownNode[]): SlideMarkdownParagraph[] {
    return paragraphs(typeof markdown === 'string' ? ParseSlideMarkdown(markdown) : markdown, 0);
}

type PaginationBlock =
    | Extract<SlideMarkdownNode, { Type: 'table' }>
    | { Type: 'code'; Text: string; Language: string }
    | { Type: 'text'; Source: string; Visible?: string };

/** Serialize a safe run to standalone inline Markdown, with no dependency on reference definitions. */
export function SerializeSlideMarkdownRun(run: SlideMarkdownRun): string {
    let source = run.Text.replace(/([\\`*_~<>[\]])/g, '\\$1');
    if (run.Code) {
        const fence = '`'.repeat(1 + Math.max(0, ...Array.from(run.Text.matchAll(/`+/g), m => m[0].length)));
        source = fence + ' ' + run.Text + ' ' + fence;
    }
    if (run.Bold) source = '**' + source + '**';
    if (run.Italic) source = '*' + source + '*';
    if (run.Strike) source = '~~' + source + '~~';
    if (run.Href) source = '[' + source + '](<' + run.Href.replace(/([\\<>])/g, '\\$1') + '>)';
    return source;
}

/** Keep the parsed rows self-contained so a continuation can be rendered independently. */
export function SerializeSlideTableRow(row: SlideMarkdownRun[][]): string {
    return '| ' + row.map(cell => cell.map(SerializeSlideMarkdownRun).join('').replace(/\|/g, '\\|')).join(' | ') + ' |';
}

// Replace links in their actual token positions only. Code samples, escaped brackets,
// list markers and hierarchy stay literal when a definition falls on a different page.
function resolvePaginationLinks(raw: string, tokens: readonly Token[]): string {
    let source = '';
    let cursor = 0;
    for (const token of tokens) {
        if (!isPresentationToken(token)) continue;
        const start = raw.indexOf(token.raw, cursor);
        if (start < 0) continue;
        source += raw.slice(cursor, start);
        if (token.type === 'link') source += inlineRuns([token]).map(SerializeSlideMarkdownRun).join('');
        else if (token.type === 'list') {
            source += token.items.map(item => resolvePaginationLinks(item.raw, item.tokens)).join('');
        } else if ('tokens' in token && token.tokens) source += resolvePaginationLinks(token.raw, token.tokens);
        else source += token.raw;
        cursor = start + token.raw.length;
    }
    return source + raw.slice(cursor);
}

/** Lex the whole segment once so references resolve before any pagination boundaries are chosen. */
export function ParseSlidePaginationBlocks(source: string): PaginationBlock[] {
    const tokens = parser.ParseToTokens(source);
    const hasReferences = Object.keys(tokens.links).length > 0;
    const blocks: PaginationBlock[] = [];
    for (const token of tokens) {
        if (!isPresentationToken(token)) continue;
        if (token.type === 'code') {
            blocks.push({ Type: 'code', Text: token.text, Language: token.lang ?? '' });
        } else if (/^[ \t]*:::mj-block(?:\s|$)/m.test(token.raw)) {
            // A malformed directive must not become prose when fragments are re-parsed.
            blocks.push({ Type: 'text', Source: 'Data unavailable' });
            break;
        } else if (token.type === 'table') {
            const [node] = blockNodes([token]);
            if (node?.Type === 'table') blocks.push(node);
        } else if (token.type === 'list') {
            for (const item of token.items) {
                const content = paragraphs(blockNodes(item.tokens), 0).map(p => plainText(p.Runs));
                const itemSource = hasReferences ? resolvePaginationLinks(item.raw, item.tokens) : item.raw;
                blocks.push({ Type: 'text', Source: itemSource, Visible: content.join('\n') });
            }
        } else if (hasReferences && 'tokens' in token && token.tokens) {
            blocks.push({ Type: 'text', Source: resolvePaginationLinks(token.raw, token.tokens) });
        } else {
            blocks.push({ Type: 'text', Source: token.raw });
        }
    }
    return blocks;
}

function collectDefinitions(tokens: readonly Token[], missing: Set<string>, definitions: string[]): void {
    for (const token of tokens) {
        if (token.type === 'def' && typeof token.tag === 'string' && missing.delete(token.tag)) {
            definitions.push(token.raw.trimEnd());
        } else if (isPresentationToken(token)) {
            if (token.type === 'blockquote') collectDefinitions(token.tokens, missing, definitions);
            if (token.type === 'list') {
                for (const item of token.items) collectDefinitions(item.tokens, missing, definitions);
            }
        }
    }
}

/**
 * Link definitions have no DOM node. Restore their original spelling after mixed edits,
 * using lexer tokens so a definition inside a code sample never becomes an active link.
 */
export function RestoreSlideMarkdownDefinitions(original: string, edited: string): string {
    if (!edited) return edited;
    const tokens = parser.ParseToTokens(original);
    const missing = new Set(Object.keys(tokens.links));
    if (!missing.size) return edited;
    for (const tag of Object.keys(parser.ParseToTokens(edited).links)) missing.delete(tag);
    const definitions: string[] = [];
    if (missing.size) collectDefinitions(tokens, missing, definitions);
    return [edited, ...definitions].join('\n\n');
}

/** Return original-source offsets at complete blocks or top-level list items. */
export function GetSlideMarkdownBreaks(markdown: string): number[] {
    const normalized = markdown.replace(/\r\n?/g, '\n');
    const tokens = parser.ParseToTokens(normalized);
    // Link definitions cannot be detached from their references.
    if (Object.keys(tokens.links).length || tokens.map(item => item.raw).join('') !== normalized) return [];
    const offsets: number[] = [];
    let position = 0;
    for (const token of tokens) {
        if (position && token.type !== 'space') offsets.push(position);
        if (isPresentationToken(token) && token.type === 'list') {
            let start = position;
            for (const item of token.items) {
                if (!normalized.startsWith(item.raw, start)) break;
                if (start > position) offsets.push(start);
                start += item.raw.length;
            }
        }
        position += token.raw.length;
    }
    return originalLineOffsets(markdown, offsets);
}

function originalLineOffsets(markdown: string, offsets: number[]): number[] {
    if (!markdown.includes('\r\n')) return offsets;
    let delta = 0;
    let cursor = 0;
    return offsets.map(offset => {
        while (cursor < offset + delta) {
            if (markdown[cursor] === '\r' && markdown[cursor + 1] === '\n') delta++;
            cursor++;
        }
        return offset + delta;
    });
}

/** The parsed cell text loses original escapes. Recover source only inside recognized table tokens. */
function tableSourceRow(line: string): string[] {
    const cells: string[] = [];
    let start = 0;
    let escaped = false;
    for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (char === '|' && !escaped) {
            const cell = line.slice(start, index).trim();
            if (cell || start) cells.push(cell);
            start = index + 1;
        }
        escaped = char === '\\' && !escaped;
    }
    const last = line.slice(start).trim();
    if (last) cells.push(last);
    return cells;
}

/** Ordered original Markdown and cell spellings for editing rendered GFM tables. */
export function GetSlideMarkdownTableSources(markdown: string) {
    const normalized = markdown.replace(/\r\n?/g, '\n');
    let cursor = 0;
    const boundaries: number[] = [];
    for (const token of parser.ParseToTokens(normalized)) {
        // Consume every token, including fences, so an identical literal example cannot be edited by accident.
        const start = normalized.indexOf(token.raw, cursor);
        if (start < 0) break;
        cursor = start + token.raw.length;
        if (token.type === 'table') boundaries.push(start, start + token.raw.trimEnd().length);
    }
    const offsets = originalLineOffsets(markdown, boundaries);
    return offsets.flatMap((Start, index) => {
        if (index % 2) return [];
        const Source = markdown.slice(Start, offsets[index + 1]);
        const [header, Separator, ...rows] = Source.split(/\r\n?|\n/);
        return [{ Start, Source, Separator, Cells: [header, ...rows].map(tableSourceRow) }];
    });
}
