/**
 * @fileoverview Pure L0 helpers for human-readable artifact card previews, copy/share text
 * extraction, and consistent type-to-icon/badge visual mapping across Library, Collections,
 * Chat artifact cards, and the Mobile Artifact Viewer.
 *
 * Guarantees that raw JSON strings (`{"type":"doc",...}`, `{"WorkbookID":...}`, etc.)
 * NEVER leak into Library card subtitles, dock previews, or copied/shared plain text.
 */

import { ParseChartSpec } from '@/components/charts/chart-spec';
import { ParseDiagramArtifact, ParseMermaidText } from './diagram-parser';
import { ParseMarkdownDocumentContent, ParseRichDocumentArtifact } from './rich-document-parser';
import { ParseSlideDeckArtifact } from './slide-deck-parser';
import { FormatWorksheetAsTsv, ParseWorkbookArtifact } from './spreadsheet-parser';

/** Icon key subset drawn from `@/components/Icon` (`Icons`). */
export type ArtifactIconKey =
    | 'BookOpen'
    | 'Database'
    | 'FileText'
    | 'Grid'
    | 'Image'
    | 'Layers'
    | 'Monitor'
    | 'Sliders'
    | 'Sparkle'
    | 'Video';

/** Semantic accent token key drawn from `MobileColorPalette`. */
export type ArtifactTintKey =
    | 'brand'
    | 'agentResearch'
    | 'agentAnalyst'
    | 'agentForecaster'
    | 'agentEmailDrafter'
    | 'positive';

/** Consistent visual metadata for an artifact type across Library & Chat surfaces. */
export interface ArtifactVisualMeta {
    readonly Icon: ArtifactIconKey;
    readonly TintKey: ArtifactTintKey;
    readonly ShortLabel: string;
}

const MAX_PREVIEW_LENGTH = 136; // Clean two-line mobile card subtitle ceiling

function truncate(text: string, maxLen: number = MAX_PREVIEW_LENGTH): string {
    const collapsed = text.replace(/\s+/g, ' ').trim();
    if (collapsed.length <= maxLen) return collapsed;
    return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function stripMarkdownFormatting(raw: string): string {
    const parsedDoc = ParseMarkdownDocumentContent(raw);
    const expanded = parsedDoc.Segments.map((seg) =>
        seg.Kind === 'markdown' ? seg.Content : seg.Title || seg.BlockType,
    ).join(' · ');
    return expanded
        .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
        .replace(/:::mj-block[\s\S]*?:::/g, ' ')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^>\s?/gm, '')
        .replace(/^[-*+]\s+/gm, '')
        .replace(/[*_~`]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function stripHtmlTags(raw: string): string {
    return raw
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<\/(?:h[1-6]|p|div|li|tr|blockquote|section|article|header)>|<br\s*\/?>/gi, ' · ')
        .replace(/<\/?[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/\s*·\s*(?:·\s*)+/g, ' · ')
        .replace(/^\s*·\s*|\s*·\s*$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/** True when a string looks like serialized JSON (including pretty-printed or truncated JSON) rather than prose. */
export function LooksLikeRawJsonText(raw: string | null | undefined): boolean {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            return typeof parsed === 'object' && parsed !== null;
        } catch {
            // Catch truncated AND pretty-printed raw JSON fragments so they never leak into subtitles/previews.
            return (
                /^\{\s*"[^"\r\n]+"\s*:/.test(trimmed) ||
                /^\[\s*\{\s*"[^"\r\n]+"\s*:/.test(trimmed) ||
                /^\[\s*(?:"[^"\r\n]*"|\d|true|false|null|\{|\[)\s*(?:,|$)/m.test(trimmed)
            );
        }
    }
    return false;
}

function summarizeParsedJson(parsed: unknown, typeName: string): string {
    const workbook = ParseWorkbookArtifact(parsed);
    if (workbook) {
        const first = workbook.Sheets[workbook.ActiveSheetIndex] ?? workbook.Sheets[0];
        const sheetPart = `${workbook.Sheets.length} sheet${workbook.Sheets.length === 1 ? '' : 's'}`;
        if (first && first.PopulatedCellCount > 0) {
            return `${sheetPart} · ${first.Name} (${first.PopulatedCellCount} cells)`;
        }
        return `${sheetPart} · ${workbook.Title}`;
    }

    const deck = ParseSlideDeckArtifact(parsed);
    if (deck) {
        return `${deck.Slides.length} slide${deck.Slides.length === 1 ? '' : 's'} · ${deck.Title}`;
    }

    const diagram = ParseDiagramArtifact(parsed, typeName);
    if (diagram) {
        const pagePart = diagram.Pages.length > 1 ? ` · ${diagram.Pages.length} pages` : '';
        return `${diagram.Nodes.length} element${diagram.Nodes.length === 1 ? '' : 's'} · ${diagram.Edges.length} connection${diagram.Edges.length === 1 ? '' : 's'}${pagePart}`;
    }

    const richDoc = ParseRichDocumentArtifact(parsed, typeName);
    if (richDoc) {
        const firstBodyParagraph = richDoc.Blocks?.find((b) => b.Kind === 'paragraph');
        const bodyText =
            firstBodyParagraph && firstBodyParagraph.Kind === 'paragraph'
                ? firstBodyParagraph.Spans.map((s) => s.Text).join('').trim()
                : '';
        const candidate =
            richDoc.Summary ||
            bodyText ||
            richDoc.PlainText.replace(/\n+/g, ' · ') ||
            richDoc.Title ||
            '';
        if (candidate) return truncate(stripMarkdownFormatting(candidate));
    }

    const chart = ParseChartSpec(parsed);
    if (chart) {
        const label = chart.Kind.charAt(0).toUpperCase() + chart.Kind.slice(1);
        return chart.title
            ? `${label} chart · ${chart.title}`
            : `${label} chart · ${chart.Data.length} data point${chart.Data.length === 1 ? '' : 's'}`;
    }

    if (Array.isArray(parsed)) {
        return `${parsed.length} item${parsed.length === 1 ? '' : 's'}`;
    }

    if (typeof parsed === 'object' && parsed !== null) {
        const obj = parsed as Record<string, unknown>;
        if (typeof obj.interpretation === 'string' && obj.interpretation.trim()) {
            return truncate(obj.interpretation);
        }
        const entityName =
            typeof obj.userViewEntityName === 'string'
                ? obj.userViewEntityName
                : typeof obj.entityName === 'string'
                  ? obj.entityName
                  : null;
        if (obj.userViewId || obj.viewId || obj.ViewID || obj.UserViewID) {
            return entityName ? `Live view · ${entityName}` : 'Interactive saved view';
        }
        if (Array.isArray(obj.Results)) {
            const q = typeof obj.Query === 'string' && obj.Query.trim() ? ` · "${obj.Query.trim()}"` : '';
            return `${obj.Results.length} search result${obj.Results.length === 1 ? '' : 's'}${q}`;
        }
        if (Array.isArray(obj.rows)) {
            return `${obj.rows.length} row${obj.rows.length === 1 ? '' : 's'} of structured data`;
        }
        if (Array.isArray(obj.tables)) {
            return `${obj.tables.length} data table${obj.tables.length === 1 ? '' : 's'}`;
        }
        const keys = Object.keys(obj).slice(0, 4);
        if (keys.length === 0) return 'Empty structured object';
        return `Structured data · ${Object.keys(obj).length} field${Object.keys(obj).length === 1 ? '' : 's'} (${keys.join(', ')})`;
    }

    return '';
}

/**
 * Extracts a clean, human-readable 1-line preview for Library cards, Collection cards,
 * conversation dock rows, and viewer descriptions. NEVER returns raw JSON blobs or
 * raw HTML/YAML frontmatter noise.
 */
export function ExtractHumanReadablePreview(
    description: string | null | undefined,
    content?: string | null,
    typeName: string = '',
): string {
    const desc = (description ?? '').trim();
    if (desc.length > 0) {
        if (LooksLikeRawJsonText(desc)) {
            try {
                const parsed: unknown = JSON.parse(desc);
                const summary = summarizeParsedJson(parsed, typeName);
                if (summary) return truncate(summary);
            } catch {
                // Truncated JSON inside description: fall through to content or type fallback
            }
        } else if (/^<[a-z!]/i.test(desc)) {
            const plain = stripHtmlTags(desc);
            if (plain) return truncate(plain);
        } else {
            const clean = stripMarkdownFormatting(desc);
            if (clean) return truncate(clean);
        }
    }

    const raw = (content ?? '').trim();
    if (!raw) {
        if (desc && LooksLikeRawJsonText(desc)) {
            return typeName ? `${typeName} artifact` : '';
        }
        return '';
    }

    if (LooksLikeRawJsonText(raw)) {
        try {
            const parsed: unknown = JSON.parse(raw);
            return truncate(summarizeParsedJson(parsed, typeName));
        } catch {
            return typeName ? `${typeName} artifact` : 'Structured artifact';
        }
    }

    const mermaid = ParseMermaidText(raw);
    if (mermaid) {
        return `${mermaid.Nodes.length} nodes · ${mermaid.Edges.length} connections`;
    }

    if (/^<(?:!doctype|html|svg|div|table|section|article|h[1-6]|p)\b/i.test(raw)) {
        const plain = stripHtmlTags(raw);
        return plain ? truncate(plain) : typeName ? `${typeName} document` : 'HTML document';
    }

    const cleanMd = stripMarkdownFormatting(raw);
    return cleanMd ? truncate(cleanMd) : '';
}

function formatReadableNestedValue(value: unknown, depth: number = 0): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        return String(value);
    }
    if (depth > 2) return '…';
    if (Array.isArray(value)) {
        const items = value
            .map((v) => formatReadableNestedValue(v, depth + 1))
            .filter((s) => s.length > 0);
        return items.join(', ');
    }
    if (typeof value === 'object') {
        const entries = Object.entries(value as Record<string, unknown>)
            .map(([k, v]) => {
                const formatted = formatReadableNestedValue(v, depth + 1);
                return formatted ? `${k}: ${formatted}` : '';
            })
            .filter((s) => s.length > 0);
        return entries.join(', ');
    }
    return '';
}

function formatMarkdownCopyText(raw: string): string {
    const parsed = ParseMarkdownDocumentContent(raw);
    return parsed.Segments.map((s) =>
        s.Kind === 'markdown' ? s.Content : `[${s.BlockType}: ${s.Title}]`,
    )
        .filter((part) => part.trim().length > 0)
        .join('\n\n')
        .trim();
}

function isPlainObj(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractExplicitColumnNames(rawCols: unknown): string[] | undefined {
    if (!Array.isArray(rawCols)) return undefined;
    const out: string[] = [];
    for (const c of rawCols) {
        const candidate = typeof c === 'string' ? c : isPlainObj(c) ? (c.name ?? c.field) : undefined;
        const raw =
            typeof candidate === 'string'
                ? candidate
                : typeof candidate === 'number' && Number.isFinite(candidate)
                  ? String(candidate)
                  : '';
        if (raw.trim().length > 0) {
            out.push(raw);
        }
    }
    return out.length > 0 ? out : undefined;
}

function findFirstPlainObject(rows: readonly unknown[]): Record<string, unknown> | undefined {
    for (let i = 0; i < rows.length; i++) {
        const item = rows[i];
        if (isPlainObj(item)) return item;
    }
    return undefined;
}

function hasCopyableRows(rows: readonly unknown[], explicitColumns?: readonly string[]): boolean {
    const firstObj = findFirstPlainObject(rows);
    if (!firstObj) return false;
    if (explicitColumns && explicitColumns.some((c) => c.trim().length > 0)) {
        return true;
    }
    let whitespaceKeys: string[] | null = null;
    for (const k in firstObj) {
        if (!Object.prototype.hasOwnProperty.call(firstObj, k)) continue;
        if (k.trim().length > 0) return true;
        if (!whitespaceKeys) whitespaceKeys = [];
        whitespaceKeys.push(k);
    }
    if (!whitespaceKeys) return false;
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!isPlainObj(row)) continue;
        for (const k of whitespaceKeys) {
            if (formatReadableNestedValue(row[k]).trim().length > 0) return true;
        }
    }
    return false;
}

function formatRowsAsTsv(rows: readonly unknown[], explicitColumns?: readonly string[]): string {
    const objects = rows.filter(isPlainObj);
    if (objects.length === 0) return '';
    const keys =
        explicitColumns && explicitColumns.length > 0
            ? [...explicitColumns]
            : Object.keys(objects[0]);
    if (keys.length === 0) return '';
    const header = keys.join('\t');
    const body = objects.map((row) =>
        keys
            .map((k) => formatReadableNestedValue(row[k]))
            .join('\t'),
    );
    return [header, ...body].join('\n');
}

const SEARCH_RESULT_TSV_COLUMNS: readonly string[] = ['Title', 'EntityName', 'Score', 'Snippet'];

/**
 * Fast render-time Copy/Share eligibility predicate for already-parsed structured Data JSON.
 * Shares exact precedence, explicit-column handling, and first-row inference with
 * `formatStructuredDataCopyText` without constructing TSV strings or allocating `Object.keys`.
 */
export function HasCopyableStructuredData(parsed: unknown): boolean {
    if (!isPlainObj(parsed)) return false;
    if (typeof parsed.interpretation === 'string' && parsed.interpretation.trim().length > 0) {
        return true;
    }
    if (typeof parsed.Query === 'string' && parsed.Query.trim().length > 0) {
        return true;
    }

    if (Array.isArray(parsed.Results)) {
        return hasCopyableRows(parsed.Results, SEARCH_RESULT_TSV_COLUMNS);
    }
    if (Array.isArray(parsed.tables)) {
        for (let i = 0; i < parsed.tables.length; i++) {
            const rawTable = parsed.tables[i];
            if (!isPlainObj(rawTable) || !Array.isArray(rawTable.rows)) continue;
            const cols = extractExplicitColumnNames(rawTable.columns);
            if (hasCopyableRows(rawTable.rows, cols)) return true;
        }
        return false;
    }
    if (Array.isArray(parsed.rows)) {
        const cols = extractExplicitColumnNames(parsed.columns);
        return hasCopyableRows(parsed.rows, cols);
    }
    return false;
}

function formatStructuredDataCopyText(parsed: unknown): string {
    if (!isPlainObj(parsed)) return '';
    const obj = parsed;
    const parts: string[] = [];

    if (typeof obj.interpretation === 'string' && obj.interpretation.trim()) {
        parts.push(obj.interpretation.trim());
    }
    if (typeof obj.Query === 'string' && obj.Query.trim()) {
        parts.push(`Search: ${obj.Query.trim()}`);
    }

    if (Array.isArray(obj.Results)) {
        const tsv = formatRowsAsTsv(obj.Results, SEARCH_RESULT_TSV_COLUMNS);
        if (tsv.trim()) parts.push(tsv);
    } else if (Array.isArray(obj.tables)) {
        for (const rawTable of obj.tables) {
            if (!isPlainObj(rawTable)) continue;
            const cols = extractExplicitColumnNames(rawTable.columns);
            const tsv = Array.isArray(rawTable.rows) ? formatRowsAsTsv(rawTable.rows, cols) : '';
            if (tsv.trim()) {
                const name = typeof rawTable.name === 'string' && rawTable.name.trim() ? `${rawTable.name.trim()}\n` : '';
                parts.push(`${name}${tsv}`);
            }
        }
    } else if (Array.isArray(obj.rows)) {
        const cols = extractExplicitColumnNames(obj.columns);
        const tsv = formatRowsAsTsv(obj.rows, cols);
        if (tsv.trim()) parts.push(tsv);
    }

    return parts.join('\n\n').trim();
}

/**
 * Produces clean human-readable text suitable for Copy / Share actions in the Artifact Viewer,
 * avoiding raw JSON dumps for Docs, Slides, Sheets, Data, and Diagrams while keeping exact source
 * for Code, SQL, HTML, and genuine JSON artifacts.
 */
export function ExtractCopyableArtifactText(params: {
    readonly Name: string;
    readonly TypeName: string;
    readonly Kind: string;
    readonly Content: string;
    /** Currently active worksheet index when copying a spreadsheet artifact. */
    readonly ActiveSheetIndex?: number;
}): string {
    const trimmed = (params.Content ?? '').trim();
    if (!trimmed) return '';

    if (params.Kind === 'code' || params.Kind === 'html' || params.Kind === 'svg' || params.Kind === 'text') {
        return trimmed;
    }

    if (params.Kind === 'markdown') {
        return formatMarkdownCopyText(trimmed);
    }

    // Plain CSV spreadsheets and raw Mermaid diagrams are already clean human-readable text.
    if ((params.Kind === 'spreadsheet' || params.Kind === 'diagram') && !LooksLikeRawJsonText(trimmed)) {
        return trimmed;
    }

    if (LooksLikeRawJsonText(trimmed)) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            const richDoc = ParseRichDocumentArtifact(parsed, params.TypeName);
            if (richDoc) {
                const text = richDoc.PlainText.trim();
                return text.includes(':::mj-block') ? formatMarkdownCopyText(text) : text;
            }

            const deck = ParseSlideDeckArtifact(parsed);
            if (deck) {
                return deck.Slides.map((s) => {
                    const body = s.Regions.map((r) => {
                        if (r.Kind === 'big-number') {
                            return `${r.BigNumberLabel ?? r.Label}: ${r.BigNumberValue ?? ''}`;
                        }
                        if (r.Kind === 'mj-block') {
                            return `[${r.BlockType ?? 'MJ Block'}: ${r.BlockTitle ?? r.Label}]`;
                        }
                        if (r.Kind === 'image') {
                            return r.ImageAlt ? `[Image: ${r.ImageAlt}]` : '';
                        }
                        return r.MarkdownContent.includes(':::mj-block')
                            ? formatMarkdownCopyText(r.MarkdownContent)
                            : r.MarkdownContent;
                    })
                        .filter(Boolean)
                        .join('\n');
                    return `Slide ${s.SlideNumber}: ${s.Title}${s.Subtitle ? ` — ${s.Subtitle}` : ''}${body ? `\n${body}` : ''}`;
                }).join('\n\n');
            }

            const wb = ParseWorkbookArtifact(parsed);
            if (wb) {
                const idx = params.ActiveSheetIndex ?? wb.ActiveSheetIndex;
                const sheet = wb.Sheets[idx] ?? wb.Sheets[wb.ActiveSheetIndex] ?? wb.Sheets[0];
                return sheet ? FormatWorksheetAsTsv(sheet) : '';
            }

            const diagram = ParseDiagramArtifact(parsed, params.TypeName);
            if (diagram) {
                if (diagram.MermaidSource) return diagram.MermaidSource;
                const nodeLines = diagram.Nodes.map((n) => `- ${n.Label}${n.Subtitle ? ` (${n.Subtitle})` : ''}`);
                return nodeLines.length > 0 ? `${diagram.Title}\n${nodeLines.join('\n')}` : diagram.Title;
            }

            if (params.Kind === 'data') {
                return formatStructuredDataCopyText(parsed);
            }

            const chart = ParseChartSpec(parsed);
            if (chart) {
                const titleLine = chart.title ? `${chart.title}\n` : '';
                if (chart.MultiSeries) {
                    const header = ['Category', ...chart.MultiSeries.Series.map((s) => s.Name)].join('\t');
                    const lines = chart.MultiSeries.Categories.map((cat, idx) =>
                        [cat, ...chart.MultiSeries!.Series.map((s) => (s.Data[idx] ?? ''))].join('\t'),
                    );
                    return `${titleLine}${[header, ...lines].join('\n')}`;
                }
                return `${titleLine}${chart.Data.map((d) => `${d.label}\t${d.value}`).join('\n')}`;
            }

            if (params.Kind === 'json-table' && Array.isArray(parsed)) {
                return formatRowsAsTsv(parsed);
            }
        } catch {
            if (
                params.Kind === 'rich-doc' ||
                params.Kind === 'spreadsheet' ||
                params.Kind === 'slide-deck' ||
                params.Kind === 'diagram' ||
                params.Kind === 'data'
            ) {
                return '';
            }
        }
    }

    if (
        params.Kind === 'rich-doc' ||
        params.Kind === 'spreadsheet' ||
        params.Kind === 'slide-deck' ||
        params.Kind === 'diagram' ||
        params.Kind === 'data'
    ) {
        return '';
    }

    return trimmed;
}

/**
 * Resolves a recognizable icon, semantic accent tint, and short badge label for an
 * artifact type name / MIME content type across Library cards and Chat cards.
 */
export function ResolveArtifactVisualMeta(
    typeName: string | null | undefined,
    contentType?: string | null,
): ArtifactVisualMeta {
    const t = (typeName ?? '').trim().toLowerCase();
    const c = (contentType ?? '').trim().toLowerCase();

    if (t.includes('user view') || t === 'view') {
        return { Icon: 'Grid', TintKey: 'brand', ShortLabel: 'View' };
    }
    if (t.includes('spreadsheet') || t.includes('excel') || t.includes('sheet') || t === 'csv' || c.includes('spreadsheet') || c === 'text/csv') {
        return { Icon: 'Grid', TintKey: 'positive', ShortLabel: 'Sheet' };
    }
    if (t.includes('presentation') || t.includes('slide') || c.includes('presentation')) {
        return { Icon: 'Monitor', TintKey: 'agentAnalyst', ShortLabel: 'Slides' };
    }
    if (t.includes('diagram') || t.includes('workflow') || t.includes('whiteboard') || t.includes('mermaid') || c.includes('diagram')) {
        return { Icon: 'Layers', TintKey: 'agentResearch', ShortLabel: t.includes('workflow') ? 'Workflow' : t.includes('whiteboard') ? 'Board' : 'Diagram' };
    }
    if (t.includes('chart') || t.includes('graph') || c.includes('echarts')) {
        return { Icon: 'Sparkle', TintKey: 'agentResearch', ShortLabel: 'Chart' };
    }
    if (t.includes('data') || t.includes('search result') || t.includes('query') || c.includes('vnd.mj.data')) {
        return { Icon: 'Database', TintKey: 'agentForecaster', ShortLabel: 'Data' };
    }
    if (t.includes('video') || t.includes('audio') || t.includes('media')) {
        return { Icon: 'Video', TintKey: 'agentResearch', ShortLabel: 'Media' };
    }
    if (t.includes('image') || t.includes('svg') || c.startsWith('image/')) {
        return { Icon: 'Image', TintKey: 'agentResearch', ShortLabel: 'Image' };
    }
    if (t.includes('html') || t.includes('component') || c === 'text/html') {
        return { Icon: 'Monitor', TintKey: 'agentEmailDrafter', ShortLabel: t.includes('component') ? 'Interactive' : 'HTML' };
    }
    if (t.includes('markdown') || t.includes('doc') || t.includes('report') || t.includes('research') || t.includes('marketing')) {
        return { Icon: 'BookOpen', TintKey: 'brand', ShortLabel: 'Doc' };
    }
    if (t.includes('sql') || t.includes('json') || t.includes('xml') || t.includes('code') || t.includes('python') || t.includes('typescript') || t.includes('javascript') || t.includes('css')) {
        return { Icon: 'Sliders', TintKey: 'agentAnalyst', ShortLabel: typeName?.trim() || 'Code' };
    }
    return { Icon: 'FileText', TintKey: 'brand', ShortLabel: typeName?.trim() || 'Artifact' };
}
