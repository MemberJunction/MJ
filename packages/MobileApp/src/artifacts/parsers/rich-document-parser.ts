/**
 * @fileoverview Pure L0 parsers for rich document, narrative report, media production,
 * and MJ Markdown Document (`frontmatter` + `:::mj-block`) artifact payloads.
 *
 * Zero React Native imports so every parser is directly unit-testable in Node and
 * shared between the artifact classifier, preview extractor, and native renderers.
 */

/** Inline text run inside a rich document block (ProseMirror / TipTap / EditorJS). */
export interface RichDocInlineSpan {
    readonly Text: string;
    readonly Bold?: boolean;
    readonly Italic?: boolean;
    readonly Underline?: boolean;
    readonly Strike?: boolean;
    readonly Code?: boolean;
    readonly Href?: string;
}

/** Semantic callout tone supported by MJ Docs & ProseMirror callout blocks. */
export type RichDocCalloutTone = 'note' | 'tip' | 'important' | 'warning' | 'caution';

/** One normalized block node inside a rich text document. */
export type RichDocBlock =
    | { readonly Kind: 'heading'; readonly Level: 1 | 2 | 3 | 4; readonly Spans: readonly RichDocInlineSpan[] }
    | { readonly Kind: 'paragraph'; readonly Spans: readonly RichDocInlineSpan[] }
    | { readonly Kind: 'list'; readonly Ordered: boolean; readonly Items: readonly RichDocListItem[] }
    | { readonly Kind: 'blockquote'; readonly Blocks: readonly RichDocBlock[] }
    | { readonly Kind: 'callout'; readonly Tone: RichDocCalloutTone; readonly Title?: string; readonly Blocks: readonly RichDocBlock[] }
    | { readonly Kind: 'code'; readonly Language?: string; readonly Code: string }
    | { readonly Kind: 'table'; readonly Headers: readonly string[]; readonly Rows: readonly (readonly string[])[] }
    | { readonly Kind: 'divider' }
    | { readonly Kind: 'image'; readonly Alt: string; readonly Url?: string }
    | {
          readonly Kind: 'mj-block';
          readonly BlockType: string;
          readonly Title: string;
          readonly Subtitle?: string;
          readonly ViewID?: string;
          readonly QueryID?: string;
          readonly DashboardID?: string;
          readonly EntityName?: string;
          readonly ExtraFilter?: string;
          readonly OrderBy?: string;
          readonly Parameters?: Record<string, unknown>;
          readonly ArtifactID?: string;
          readonly VersionID?: string;
          readonly PageID?: string;
          readonly SheetID?: string;
      };

/** Single item in a bullet, numbered, or task list. */
export interface RichDocListItem {
    readonly Checked?: boolean;
    readonly Spans: readonly RichDocInlineSpan[];
    readonly Children?: readonly RichDocBlock[];
}

/** Ranked model row for ML Experiment Results artifacts. */
export interface MlLeaderboardEntry {
    readonly Rank: number;
    readonly Label: string;
    readonly MetricName: string;
    readonly Score: string;
    readonly IsWinner?: boolean;
}

/** Feature importance bar for ML Experiment Results artifacts. */
export interface MlFeatureImportanceBar {
    readonly Feature: string;
    readonly Importance: number;
    readonly WidthPercent: number;
}

/** Beat / scene item for Media Production (Video / Audio / Image) artifacts. */
export interface MediaProductionBeat {
    readonly Title: string;
    readonly Summary: string;
    readonly DurationLabel?: string;
    readonly Kind?: string;
}

/** Structured rich-document payload produced by {@link ParseRichDocumentArtifact}. */
export interface ParsedRichDocument {
    readonly SourceKind:
        | 'prosemirror'
        | 'editor-blocks'
        | 'research-report'
        | 'marketing-content'
        | 'ml-experiment'
        | 'media-production'
        | 'wrapped-html'
        | 'wrapped-markdown';
    readonly Title?: string;
    readonly Subtitle?: string;
    readonly Summary?: string;
    readonly Badges?: readonly { readonly Label: string; readonly Value: string }[];
    readonly Blocks?: readonly RichDocBlock[];
    readonly Markdown?: string;
    readonly Html?: string;
    readonly Leaderboard?: readonly MlLeaderboardEntry[];
    readonly FeatureImportance?: readonly MlFeatureImportanceBar[];
    readonly MediaBeats?: readonly MediaProductionBeat[];
    readonly PlainText: string;
}

/** One parsed segment inside a Markdown Document with optional YAML frontmatter and `:::mj-block` directives. */
export type MarkdownDocSegment =
    | { readonly Kind: 'markdown'; readonly Content: string }
    | {
          readonly Kind: 'mj-block';
          readonly BlockType: string;
          readonly Title: string;
          readonly Subtitle?: string;
          readonly ViewID?: string;
          readonly QueryID?: string;
          readonly DashboardID?: string;
          readonly EntityName?: string;
          readonly ExtraFilter?: string;
          readonly OrderBy?: string;
          readonly Parameters?: Record<string, unknown>;
          readonly ArtifactID?: string;
          readonly VersionID?: string;
          readonly PageID?: string;
          readonly SheetID?: string;
      };

/** Parsed MJ Markdown Document separating YAML frontmatter metadata from body segments. */
export interface ParsedMarkdownDocument {
    readonly Metadata: readonly { readonly Key: string; readonly Value: string }[];
    readonly Segments: readonly MarkdownDocSegment[];
}

function isRecord(val: unknown): val is Record<string, unknown> {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function readString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
    for (const k of keys) {
        const v = obj[k];
        if (typeof v === 'string' && v.trim().length > 0) {
            return v.trim();
        }
    }
    return undefined;
}

function clampHeadingLevel(raw: unknown): 1 | 2 | 3 | 4 {
    const n = typeof raw === 'number' ? Math.round(raw) : Number(raw);
    if (n <= 1) return 1;
    if (n === 2) return 2;
    if (n === 3) return 3;
    return 4;
}

function normalizeCalloutTone(raw: unknown): RichDocCalloutTone {
    const lower = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (lower === 'tip' || lower === 'success') return 'tip';
    if (lower === 'important' || lower === 'info') return 'important';
    if (lower === 'warning' || lower === 'warn') return 'warning';
    if (lower === 'caution' || lower === 'danger' || lower === 'error') return 'caution';
    return 'note';
}

function spansToPlainText(spans: readonly RichDocInlineSpan[]): string {
    return spans.map((s) => s.Text).join('').trim();
}

function blocksToPlainText(blocks: readonly RichDocBlock[]): string {
    const lines: string[] = [];
    for (const block of blocks) {
        switch (block.Kind) {
            case 'heading':
            case 'paragraph': {
                const t = spansToPlainText(block.Spans);
                if (t) lines.push(t);
                break;
            }
            case 'list':
                for (const item of block.Items) {
                    const t = spansToPlainText(item.Spans);
                    if (t) lines.push(`• ${t}`);
                }
                break;
            case 'blockquote':
            case 'callout': {
                const inner = blocksToPlainText(block.Blocks);
                if (inner) lines.push(inner);
                break;
            }
            case 'code':
                if (block.Code.trim()) lines.push(block.Code.trim());
                break;
            case 'table':
                if (block.Headers.length > 0) lines.push(block.Headers.join(' | '));
                for (const row of block.Rows.slice(0, 5)) {
                    lines.push(row.join(' | '));
                }
                break;
            case 'mj-block':
                lines.push(block.Title);
                break;
            case 'image':
                if (block.Alt) lines.push(block.Alt);
                break;
            case 'divider':
                break;
        }
    }
    return lines.join('\n').trim();
}

/** Converts a ProseMirror / TipTap node array of inline children into typed spans. */
function parseProseMirrorInline(nodes: unknown): RichDocInlineSpan[] {
    if (!Array.isArray(nodes)) return [];
    const spans: RichDocInlineSpan[] = [];
    for (const raw of nodes) {
        if (!isRecord(raw)) continue;
        const nodeType = typeof raw.type === 'string' ? raw.type : '';
        if (nodeType === 'hardBreak' || nodeType === 'hard_break') {
            spans.push({ Text: '\n' });
            continue;
        }
        if (nodeType === 'mention') {
            const attrs = isRecord(raw.attrs) ? raw.attrs : {};
            const label = readString(attrs, 'label', 'name', 'id') ?? 'mention';
            spans.push({ Text: `@${label}`, Bold: true });
            continue;
        }
        if (nodeType === 'text' && typeof raw.text === 'string') {
            const marks = Array.isArray(raw.marks) ? raw.marks : [];
            let bold = false;
            let italic = false;
            let underline = false;
            let strike = false;
            let code = false;
            let href: string | undefined;
            for (const m of marks) {
                if (!isRecord(m) || typeof m.type !== 'string') continue;
                const mt = m.type.toLowerCase();
                if (mt === 'bold' || mt === 'strong') bold = true;
                else if (mt === 'italic' || mt === 'em') italic = true;
                else if (mt === 'underline') underline = true;
                else if (mt === 'strike' || mt === 'strikethrough' || mt === 'del') strike = true;
                else if (mt === 'code') code = true;
                else if (mt === 'link' && isRecord(m.attrs)) {
                    const rawHref = readString(m.attrs, 'href', 'url');
                    if (rawHref && /^https?:\/\//i.test(rawHref)) href = rawHref;
                }
            }
            spans.push({
                Text: raw.text,
                ...(bold ? { Bold: true } : {}),
                ...(italic ? { Italic: true } : {}),
                ...(underline ? { Underline: true } : {}),
                ...(strike ? { Strike: true } : {}),
                ...(code ? { Code: true } : {}),
                ...(href ? { Href: href } : {}),
            });
            continue;
        }
        if (Array.isArray(raw.content)) {
            spans.push(...parseProseMirrorInline(raw.content));
        }
    }
    return spans;
}

function parseProseMirrorListItems(nodes: unknown, isTaskList: boolean): RichDocListItem[] {
    if (!Array.isArray(nodes)) return [];
    const items: RichDocListItem[] = [];
    for (const raw of nodes) {
        if (!isRecord(raw)) continue;
        const attrs = isRecord(raw.attrs) ? raw.attrs : {};
        const checked = isTaskList ? Boolean(attrs.checked) : undefined;
        const childNodes = Array.isArray(raw.content) ? raw.content : [];
        let firstSpans: RichDocInlineSpan[] = [];
        const nestedBlocks: RichDocBlock[] = [];
        for (const child of childNodes) {
            if (!isRecord(child)) continue;
            if (child.type === 'paragraph' && firstSpans.length === 0) {
                firstSpans = parseProseMirrorInline(child.content);
            } else {
                const parsed = parseProseMirrorBlock(child);
                if (parsed) nestedBlocks.push(parsed);
            }
        }
        if (firstSpans.length === 0 && nestedBlocks.length === 0 && typeof raw.text === 'string') {
            firstSpans = [{ Text: raw.text }];
        }
        items.push({
            ...(checked !== undefined ? { Checked: checked } : {}),
            Spans: firstSpans,
            ...(nestedBlocks.length > 0 ? { Children: nestedBlocks } : {}),
        });
    }
    return items;
}

function parseProseMirrorTable(node: Record<string, unknown>): RichDocBlock | null {
    const rawRows = Array.isArray(node.content) ? node.content : [];
    const headers: string[] = [];
    const rows: string[][] = [];
    for (const rawRow of rawRows) {
        if (!isRecord(rawRow) || !Array.isArray(rawRow.content)) continue;
        const cells: string[] = [];
        let allHeader = rawRow.content.length > 0;
        for (const rawCell of rawRow.content) {
            if (!isRecord(rawCell)) continue;
            const ct = typeof rawCell.type === 'string' ? rawCell.type.toLowerCase() : '';
            if (ct !== 'tableheader' && ct !== 'table_header') allHeader = false;
            const cellBlocks = parseProseMirrorBlocks(rawCell.content);
            cells.push(blocksToPlainText(cellBlocks));
        }
        if (allHeader && headers.length === 0) {
            headers.push(...cells);
        } else {
            rows.push(cells);
        }
    }
    if (headers.length === 0 && rows.length === 0) return null;
    if (headers.length === 0 && rows.length > 0) {
        const first = rows.shift()!;
        headers.push(...first);
    }
    return { Kind: 'table', Headers: headers, Rows: rows };
}

function parseProseMirrorBlock(raw: unknown): RichDocBlock | null {
    if (!isRecord(raw) || typeof raw.type !== 'string') return null;
    const attrs = isRecord(raw.attrs) ? raw.attrs : {};
    const nodeType = raw.type.toLowerCase();

    if (nodeType === 'heading') {
        const spans = parseProseMirrorInline(raw.content);
        if (spans.length === 0) return null;
        return { Kind: 'heading', Level: clampHeadingLevel(attrs.level), Spans: spans };
    }
    if (nodeType === 'paragraph') {
        const spans = parseProseMirrorInline(raw.content);
        if (spans.length === 0) return null;
        return { Kind: 'paragraph', Spans: spans };
    }
    if (nodeType === 'bulletlist' || nodeType === 'bullet_list') {
        const items = parseProseMirrorListItems(raw.content, false);
        return items.length > 0 ? { Kind: 'list', Ordered: false, Items: items } : null;
    }
    if (nodeType === 'orderedlist' || nodeType === 'ordered_list') {
        const items = parseProseMirrorListItems(raw.content, false);
        return items.length > 0 ? { Kind: 'list', Ordered: true, Items: items } : null;
    }
    if (nodeType === 'tasklist' || nodeType === 'task_list') {
        const items = parseProseMirrorListItems(raw.content, true);
        return items.length > 0 ? { Kind: 'list', Ordered: false, Items: items } : null;
    }
    if (nodeType === 'blockquote') {
        const blocks = parseProseMirrorBlocks(raw.content);
        return blocks.length > 0 ? { Kind: 'blockquote', Blocks: blocks } : null;
    }
    if (nodeType === 'callout' || nodeType === 'admonition' || nodeType === 'alert') {
        const blocks = parseProseMirrorBlocks(raw.content);
        const title = readString(attrs, 'title', 'label');
        return { Kind: 'callout', Tone: normalizeCalloutTone(attrs.tone ?? attrs.type ?? attrs.variant), Title: title, Blocks: blocks };
    }
    if (nodeType === 'codeblock' || nodeType === 'code_block') {
        const spans = parseProseMirrorInline(raw.content);
        const code = spans.map((s) => s.Text).join('');
        return { Kind: 'code', Language: readString(attrs, 'language', 'lang'), Code: code };
    }
    if (nodeType === 'horizontalrule' || nodeType === 'horizontal_rule' || nodeType === 'divider') {
        return { Kind: 'divider' };
    }
    if (nodeType === 'table') {
        return parseProseMirrorTable(raw);
    }
    if (nodeType === 'image') {
        return {
            Kind: 'image',
            Alt: readString(attrs, 'alt', 'title') ?? 'Image',
            Url: readString(attrs, 'src', 'url'),
        };
    }
    if (nodeType === 'mjblock' || nodeType === 'mj_block' || nodeType === 'liveblock') {
        return buildMjBlockFromRecord(attrs);
    }

    const fallbackBlocks = parseProseMirrorBlocks(raw.content);
    if (fallbackBlocks.length === 1) return fallbackBlocks[0];
    if (fallbackBlocks.length > 1) return { Kind: 'blockquote', Blocks: fallbackBlocks };
    return null;
}

function parseProseMirrorBlocks(nodes: unknown): RichDocBlock[] {
    if (!Array.isArray(nodes)) return [];
    const blocks: RichDocBlock[] = [];
    for (const node of nodes) {
        // ProseMirror paragraphs may embed inline `image` nodes; extract them as sibling image
        // blocks while preserving any surrounding inline text as paragraph blocks.
        if (
            isRecord(node) &&
            typeof node.type === 'string' &&
            node.type.toLowerCase() === 'paragraph' &&
            Array.isArray(node.content) &&
            node.content.some((c) => isRecord(c) && typeof c.type === 'string' && c.type.toLowerCase() === 'image')
        ) {
            let pendingInline: unknown[] = [];
            const flushInline = () => {
                if (pendingInline.length === 0) return;
                const spans = parseProseMirrorInline(pendingInline);
                if (spans.length > 0) {
                    blocks.push({ Kind: 'paragraph', Spans: spans });
                }
                pendingInline = [];
            };
            for (const child of node.content) {
                if (isRecord(child) && typeof child.type === 'string' && child.type.toLowerCase() === 'image') {
                    flushInline();
                    const imgAttrs = isRecord(child.attrs) ? child.attrs : {};
                    blocks.push({
                        Kind: 'image',
                        Alt: readString(imgAttrs, 'alt', 'title') ?? 'Image',
                        Url: readString(imgAttrs, 'src', 'url'),
                    });
                } else {
                    pendingInline.push(child);
                }
            }
            flushInline();
            continue;
        }
        const parsed = parseProseMirrorBlock(node);
        if (parsed) blocks.push(parsed);
    }
    return blocks;
}

function parseEditorJsBlock(raw: unknown): RichDocBlock | null {
    if (!isRecord(raw) || typeof raw.type !== 'string') return null;
    const t = raw.type.toLowerCase();
    const data = isRecord(raw.data) ? raw.data : raw;

    if (t === 'header' || t === 'heading') {
        const text = stripBasicHtml(readString(data, 'text', 'title') ?? '');
        if (!text) return null;
        return { Kind: 'heading', Level: clampHeadingLevel(data.level ?? 2), Spans: [{ Text: text }] };
    }
    if (t === 'paragraph' || t === 'text') {
        const text = stripBasicHtml(readString(data, 'text', 'content') ?? '');
        if (!text) return null;
        return { Kind: 'paragraph', Spans: [{ Text: text }] };
    }
    if (t === 'list' || t === 'checklist') {
        const rawItems = Array.isArray(data.items) ? data.items : [];
        const ordered = String(data.style ?? '').toLowerCase() === 'ordered';
        const items: RichDocListItem[] = [];
        for (const item of rawItems) {
            if (typeof item === 'string' && item.trim()) {
                items.push({ Spans: [{ Text: stripBasicHtml(item.trim()) }] });
            } else if (isRecord(item)) {
                const txt = stripBasicHtml(readString(item, 'text', 'content', 'label') ?? '');
                if (txt) {
                    items.push({
                        ...(t === 'checklist' || typeof item.checked === 'boolean' ? { Checked: Boolean(item.checked) } : {}),
                        Spans: [{ Text: txt }],
                    });
                }
            }
        }
        return items.length > 0 ? { Kind: 'list', Ordered: ordered, Items: items } : null;
    }
    if (t === 'quote' || t === 'blockquote') {
        const text = stripBasicHtml(readString(data, 'text', 'quote') ?? '');
        const caption = readString(data, 'caption', 'attribution');
        if (!text) return null;
        const inner: RichDocBlock[] = [{ Kind: 'paragraph', Spans: [{ Text: text }] }];
        if (caption) inner.push({ Kind: 'paragraph', Spans: [{ Text: `— ${caption}`, Italic: true }] });
        return { Kind: 'blockquote', Blocks: inner };
    }
    if (t === 'callout' || t === 'warning' || t === 'alert') {
        const title = readString(data, 'title');
        const msg = stripBasicHtml(readString(data, 'message', 'text', 'body') ?? '');
        return {
            Kind: 'callout',
            Tone: normalizeCalloutTone(t === 'warning' ? 'warning' : data.tone ?? data.type),
            Title: title,
            Blocks: msg ? [{ Kind: 'paragraph', Spans: [{ Text: msg }] }] : [],
        };
    }
    if (t === 'code') {
        const code = readString(data, 'code', 'text') ?? '';
        return code ? { Kind: 'code', Language: readString(data, 'language', 'lang'), Code: code } : null;
    }
    if (t === 'table' && Array.isArray(data.content)) {
        const matrix = (data.content as unknown[])
            .filter(Array.isArray)
            .map((r) => (r as unknown[]).map((c) => stripBasicHtml(String(c ?? ''))));
        if (matrix.length === 0) return null;
        const withHeadings = data.withHeadings !== false;
        const headers = withHeadings ? matrix[0] : matrix[0].map((_, idx) => `Column ${idx + 1}`);
        const rows = withHeadings ? matrix.slice(1) : matrix;
        return { Kind: 'table', Headers: headers, Rows: rows };
    }
    if (t === 'delimiter' || t === 'divider' || t === 'hr') {
        return { Kind: 'divider' };
    }
    if (t === 'image') {
        const file = isRecord(data.file) ? data.file : {};
        return {
            Kind: 'image',
            Alt: readString(data, 'caption', 'alt') ?? 'Image',
            Url: readString(file, 'url') ?? readString(data, 'url', 'src'),
        };
    }
    return null;
}

function stripBasicHtml(input: string): string {
    return input
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/?[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .trim();
}

function buildMjBlockFromRecord(spec: Record<string, unknown>): RichDocBlock {
    const blockType = readString(spec, 'BlockType', 'blockType', 'Kind', 'kind', 'Type', 'type') ?? 'MJ Block';
    const entityName = readString(spec, 'EntityName', 'entityName');
    const viewId = readString(spec, 'ViewID', 'viewId', 'UserViewID', 'userViewId');
    const queryId = readString(spec, 'QueryID', 'queryId', 'SavedQueryID', 'savedQueryId');
    const dashboardId = readString(spec, 'DashboardID', 'dashboardId');
    const artifactId = readString(spec, 'ArtifactID', 'artifactId');
    const versionId = readString(spec, 'VersionID', 'versionId');
    const extraFilter = readString(spec, 'ExtraFilter', 'extraFilter');
    const orderBy = readString(spec, 'OrderBy', 'orderBy');
    const pageId = readString(spec, 'PageID', 'pageId');
    const sheetId = readString(spec, 'SheetID', 'sheetId');
    const parameters = isRecord(spec.Parameters)
        ? spec.Parameters
        : isRecord(spec.parameters)
          ? spec.parameters
          : undefined;
    const title =
        readString(spec, 'Title', 'title', 'Name', 'name', 'DashboardName', 'ViewName', 'QueryName') ??
        entityName ??
        blockType;
    const mode = readString(spec, 'Mode', 'mode');
    const subtitleParts = [blockType, entityName, mode].filter((p): p is string => Boolean(p));
    return {
        Kind: 'mj-block',
        BlockType: blockType,
        Title: title,
        Subtitle: subtitleParts.length > 0 ? subtitleParts.join(' · ') : undefined,
        ViewID: viewId,
        QueryID: queryId,
        DashboardID: dashboardId,
        EntityName: entityName,
        ExtraFilter: extraFilter,
        OrderBy: orderBy,
        Parameters: parameters,
        ArtifactID: artifactId,
        VersionID: versionId,
        PageID: pageId,
        SheetID: sheetId,
    };
}

function parseMlExperiment(obj: Record<string, unknown>): ParsedRichDocument | null {
    const rawLeaderboard = Array.isArray(obj.Leaderboard)
        ? obj.Leaderboard
        : Array.isArray(obj.leaderboard)
          ? obj.leaderboard
          : null;
    const rawFeature = Array.isArray(obj.FeatureImportance)
        ? obj.FeatureImportance
        : Array.isArray(obj.featureImportance)
          ? obj.featureImportance
          : null;
    const hasMlSignature = Boolean(
        rawLeaderboard ||
            rawFeature ||
            obj.BestModel ||
            obj.BestModelID ||
            obj.bestModelId ||
            obj.TargetMetric ||
            obj.targetMetric ||
            obj.GateOutcome,
    );
    if (!hasMlSignature) return null;

    const report = isRecord(obj.report) ? obj.report : {};
    const title = readString(obj, 'Name', 'name') ?? readString(report, 'name');
    const goal = readString(obj, 'Goal', 'goal');
    const summary = readString(obj, 'Summary', 'summary') ?? readString(report, 'summary');
    const markdown = readString(obj, 'Markdown', 'markdown') ?? readString(report, 'markdown');
    const targetMetric = readString(obj, 'TargetMetric', 'targetMetric') ?? 'Score';
    const gateOutcome = readString(obj, 'GateOutcome');

    const badges: Array<{ Label: string; Value: string }> = [];
    if (targetMetric) badges.push({ Label: 'Metric', Value: targetMetric });
    if (gateOutcome) badges.push({ Label: 'Decision', Value: gateOutcome });
    const bestModel = isRecord(obj.BestModel) ? obj.BestModel : null;
    const bestName = (bestModel ? readString(bestModel, 'Name') : undefined) ?? readString(report, 'bestModelName');
    if (bestName) badges.push({ Label: 'Best Model', Value: bestName });

    const leaderboard: MlLeaderboardEntry[] = [];
    if (rawLeaderboard) {
        const validEntries = rawLeaderboard.filter(isRecord);
        const winnerStated = validEntries.some(
            (e) => e.isWinner !== undefined || e.IsWinner !== undefined,
        );
        const normalizedRows = validEntries
            .map((entry, idx) => {
                const rank =
                    typeof entry.rank === 'number' && Number.isFinite(entry.rank) && entry.rank > 0
                        ? entry.rank
                        : typeof entry.Rank === 'number' && Number.isFinite(entry.Rank) && entry.Rank > 0
                          ? entry.Rank
                          : idx + 1;
                const label =
                    readString(
                        entry,
                        'algorithm',
                        'algorithmName',
                        'Algorithm',
                        'ModelName',
                        'Name',
                        'model',
                        'name',
                        'IterationName',
                    ) ?? `Run #${rank}`;
                // Canonical MJ ML leaderboard uses numeric `Metric`, lowercase `metricName`, and `isWinner`.
                const numericScore =
                    typeof entry.Metric === 'number' && Number.isFinite(entry.Metric)
                        ? entry.Metric
                        : typeof entry.score === 'number' && Number.isFinite(entry.score)
                          ? entry.score
                          : typeof entry.Score === 'number' && Number.isFinite(entry.Score)
                            ? entry.Score
                            : typeof entry.Value === 'number' && Number.isFinite(entry.Value)
                              ? entry.Value
                              : typeof entry.value === 'number' && Number.isFinite(entry.value)
                                ? entry.value
                                : typeof entry.ValidationScore === 'number' &&
                                    Number.isFinite(entry.ValidationScore)
                                  ? entry.ValidationScore
                                  : null;
                const metric =
                    readString(entry, 'metricName', 'MetricName', 'metric') ??
                    (typeof entry.Metric === 'string' && entry.Metric.trim() ? entry.Metric.trim() : undefined) ??
                    targetMetric;
                const scoreStr =
                    numericScore !== null
                        ? numericScore.toFixed(4).replace(/\.?0+$/, '')
                        : typeof entry.Score === 'string' && entry.Score.trim()
                          ? entry.Score.trim()
                          : typeof entry.score === 'string' && entry.score.trim()
                            ? entry.score.trim()
                            : '—';
                const explicitWinner = entry.isWinner === true || entry.IsWinner === true;
                return {
                    Rank: rank,
                    Label: label,
                    MetricName: metric,
                    Score: scoreStr,
                    HasMeasuredScore: numericScore !== null,
                    IsWinner: explicitWinner,
                };
            })
            .sort((a, b) => a.Rank - b.Rank);

        if (!winnerStated && normalizedRows.length > 0 && normalizedRows[0].HasMeasuredScore) {
            normalizedRows[0] = { ...normalizedRows[0], IsWinner: true };
        }

        // Preserve any explicit winner even when its numeric rank sits past the top 12 candidates.
        const maxLeaderboardDisplay = 12;
        const visibleRows =
            normalizedRows.length <= maxLeaderboardDisplay
                ? normalizedRows
                : (() => {
                      const top = normalizedRows.slice(0, maxLeaderboardDisplay);
                      const overflowWinners = normalizedRows
                          .slice(maxLeaderboardDisplay)
                          .filter((r) => r.IsWinner);
                      if (overflowWinners.length === 0) return top;
                      const keptHead = top.slice(0, Math.max(0, maxLeaderboardDisplay - overflowWinners.length));
                      return [...keptHead, ...overflowWinners];
                  })();

        for (const row of visibleRows) {
            leaderboard.push({
                Rank: row.Rank,
                Label: row.Label,
                MetricName: row.MetricName,
                Score: row.Score,
                IsWinner: row.IsWinner,
            });
        }
    }

    const featureImportance: MlFeatureImportanceBar[] = [];
    if (rawFeature) {
        const extracted = rawFeature
            .map((f) => {
                if (!isRecord(f)) return null;
                const feature = readString(f, 'feature', 'Feature', 'name', 'Name');
                const val = Number(f.importance ?? f.Importance ?? f.weight ?? f.Weight ?? f.value ?? f.Value);
                if (!feature || !Number.isFinite(val)) return null;
                return { Feature: feature, Importance: Math.abs(val) };
            })
            .filter((x): x is { Feature: string; Importance: number } => x !== null)
            .slice(0, 10);
        const maxImp = Math.max(...extracted.map((e) => e.Importance), 0.0001);
        for (const item of extracted) {
            featureImportance.push({
                Feature: item.Feature,
                Importance: item.Importance,
                WidthPercent: Math.max(4, Math.round((item.Importance / maxImp) * 100)),
            });
        }
    }

    const plainText = [title, goal, summary, markdown].filter(Boolean).join('\n');
    return {
        SourceKind: 'ml-experiment',
        Title: title,
        Subtitle: goal,
        Summary: summary,
        Badges: badges,
        Markdown: markdown,
        Leaderboard: leaderboard.length > 0 ? leaderboard : undefined,
        FeatureImportance: featureImportance.length > 0 ? featureImportance : undefined,
        PlainText: plainText || 'ML Experiment Results',
    };
}

function parseMediaProduction(obj: Record<string, unknown>, typeName: string): ParsedRichDocument | null {
    const t = typeName.trim().toLowerCase();
    const mediaKind = readString(obj, 'MediaKind', 'mediaKind');
    const isMediaType =
        t.includes('video production') ||
        t.includes('audio production') ||
        t.includes('image production') ||
        t === 'media';
    const hasMediaFields = Boolean(mediaKind || Array.isArray(obj.Beats) || Array.isArray(obj.Storyboard) || Array.isArray(obj.Iterations));
    if (!isMediaType && !mediaKind) return null;
    if (!hasMediaFields && !isRecord(obj.Brief)) return null;

    const brief = isRecord(obj.Brief) ? obj.Brief : {};
    const title = readString(obj, 'Title', 'Name') ?? readString(brief, 'Title', 'Topic') ?? 'Media Production';
    const summary =
        readString(brief, 'Prompt', 'Objective', 'Summary', 'KeyMessage', 'Purpose', 'Script') ??
        readString(obj, 'Prompt', 'Description', 'Summary');
    const audience = readString(brief, 'Audience', 'TargetAudience');
    const format = readString(obj, 'VideoFormat', 'AspectRatio', 'FormatStyle') ?? readString(brief, 'FormatStyle', 'AspectRatio');

    const badges: Array<{ Label: string; Value: string }> = [];
    if (mediaKind) badges.push({ Label: 'Media', Value: mediaKind });
    if (format) badges.push({ Label: 'Format', Value: format });
    if (audience) badges.push({ Label: 'Audience', Value: audience });

    const beats: MediaProductionBeat[] = [];
    const rawBeats = Array.isArray(obj.Beats)
        ? obj.Beats
        : Array.isArray(obj.Storyboard)
          ? obj.Storyboard
          : Array.isArray(obj.Scenes)
            ? obj.Scenes
            : [];
    rawBeats.forEach((b, idx) => {
        if (!isRecord(b)) return;
        const bTitle = readString(b, 'Title', 'Name', 'Label') ?? `Beat ${idx + 1}`;
        const bSummary = readString(b, 'Narration', 'Script', 'VisualPrompt', 'Prompt', 'Description', 'Text') ?? '';
        const dur = typeof b.DurationSeconds === 'number' ? `${b.DurationSeconds}s` : undefined;
        beats.push({
            Title: bTitle,
            Summary: bSummary,
            DurationLabel: dur,
            Kind: readString(b, 'Kind', 'BeatType'),
        });
    });

    const plainText = [title, summary, ...beats.map((b) => `${b.Title}: ${b.Summary}`)].filter(Boolean).join('\n');
    return {
        SourceKind: 'media-production',
        Title: title,
        Subtitle: audience ? `Audience: ${audience}` : undefined,
        Summary: summary,
        Badges: badges,
        MediaBeats: beats.length > 0 ? beats : undefined,
        PlainText: plainText,
    };
}

function parseNarrativeReportOrWrappedDoc(obj: Record<string, unknown>, typeName: string): ParsedRichDocument | null {
    const t = typeName.trim().toLowerCase();

    // Research Content: { report: { markdown, html, summary }, goal }
    if (isRecord(obj.report)) {
        const md = readString(obj.report, 'markdown', 'body', 'content');
        const html = readString(obj.report, 'html');
        if (md || html) {
            const title = readString(obj.report, 'title', 'name') ?? readString(obj, 'title', 'name', 'goal');
            const summary = readString(obj.report, 'summary') ?? readString(obj, 'summary');
            const sources = Array.isArray(obj.sources) ? obj.sources.length : undefined;
            const badges = sources !== undefined ? [{ Label: 'Sources', Value: String(sources) }] : undefined;
            return {
                SourceKind: 'research-report',
                Title: title,
                Summary: summary,
                Badges: badges,
                Markdown: md,
                Html: html,
                PlainText: md ?? (html ? stripBasicHtml(html) : title ?? ''),
            };
        }
    }

    // Marketing Content: { content: { body }, copywriter: { initialDraft }, editor: { revisedDraft } }
    const contentRec = isRecord(obj.content) ? obj.content : null;
    const copywriterRec = isRecord(obj.copywriter) ? obj.copywriter : null;
    const editorRec = isRecord(obj.editor) ? obj.editor : null;
    const marketingBody =
        (contentRec ? readString(contentRec, 'body', 'markdown') : undefined) ??
        (editorRec ? readString(editorRec, 'revisedDraft') : undefined) ??
        (copywriterRec ? readString(copywriterRec, 'initialDraft') : undefined);
    if (marketingBody) {
        const title = (contentRec ? readString(contentRec, 'title', 'headline') : undefined) ?? readString(obj, 'title', 'name');
        const badges: Array<{ Label: string; Value: string }> = [];
        const audience = readString(obj, 'targetAudience', 'audience');
        if (audience) badges.push({ Label: 'Audience', Value: audience });
        return {
            SourceKind: 'marketing-content',
            Title: title,
            Badges: badges.length > 0 ? badges : undefined,
            Markdown: marketingBody,
            PlainText: marketingBody,
        };
    }

    // Generic JSON carrying displayHtml / displayMarkdown / markdown / html (matching JsonArtifactViewerPlugin)
    const displayHtml = readString(obj, 'displayHtml', 'html');
    const displayMarkdown = readString(obj, 'displayMarkdown', 'markdown');
    if (displayHtml || displayMarkdown) {
        const title = readString(obj, 'title', 'name', 'subject');
        const summary = readString(obj, 'summary', 'description');
        return {
            SourceKind: displayHtml && !displayMarkdown ? 'wrapped-html' : 'wrapped-markdown',
            Title: title,
            Summary: summary,
            Html: displayHtml,
            Markdown: displayMarkdown,
            PlainText: displayMarkdown ?? (displayHtml ? stripBasicHtml(displayHtml) : title ?? ''),
        };
    }

    // Email Draft / Summary JSON carrying { subject, body } or { summary, keyPoints }
    if (t.includes('email') || t.includes('summary') || t.includes('doc') || t.includes('note') || t.includes('report')) {
        const body = readString(obj, 'body', 'text', 'summary', 'content');
        if (body) {
            const title = readString(obj, 'subject', 'title', 'name');
            return {
                SourceKind: 'wrapped-markdown',
                Title: title,
                Markdown: body,
                PlainText: title ? `${title}\n${body}` : body,
            };
        }
    }

    return null;
}

/**
 * Attempts to parse an already-parsed JSON artifact payload as a rich document,
 * narrative report, ML experiment report, or media production brief.
 * Returns `null` when the payload does not match a known document shape.
 */
export function ParseRichDocumentArtifact(parsed: unknown, typeName: string = ''): ParsedRichDocument | null {
    if (!isRecord(parsed)) return null;

    // 1. ProseMirror / TipTap JSON: { type: 'doc', content: [...] } (even when empty)
    if (parsed.type === 'doc' && Array.isArray(parsed.content)) {
        const blocks = parseProseMirrorBlocks(parsed.content);
        return {
            SourceKind: 'prosemirror',
            Title: readString(parsed, 'title', 'name'),
            Blocks: blocks,
            PlainText: blocksToPlainText(blocks),
        };
    }

    // 2. EditorJS / Block-based document JSON: { blocks: [{ type, data }, ...] }
    if (Array.isArray(parsed.blocks) && parsed.blocks.length > 0) {
        const blocks = parsed.blocks
            .map((b) => parseEditorJsBlock(b))
            .filter((b): b is RichDocBlock => b !== null);
        if (blocks.length > 0) {
            return {
                SourceKind: 'editor-blocks',
                Title: readString(parsed, 'title', 'name'),
                Blocks: blocks,
                PlainText: blocksToPlainText(blocks),
            };
        }
    }

    // 3. ML Experiment Results
    const mlDoc = parseMlExperiment(parsed);
    if (mlDoc) return mlDoc;

    // 4. Media Production (Video / Audio / Image)
    const mediaDoc = parseMediaProduction(parsed, typeName);
    if (mediaDoc) return mediaDoc;

    // 5. Research Content / Marketing Content / JSON-wrapped Markdown or HTML
    return parseNarrativeReportOrWrappedDoc(parsed, typeName);
}

/**
 * Preprocesses a raw Markdown Document string to separate YAML frontmatter metadata
 * and `:::mj-block ... :::` live-block directives from standard Markdown body segments.
 */
export function ParseMarkdownDocumentContent(raw: string): ParsedMarkdownDocument {
    const metadata: Array<{ Key: string; Value: string }> = [];
    let body = raw ?? '';

    // Strip leading YAML frontmatter (`---\n...\n---`)
    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(body);
    if (fmMatch) {
        const fmLines = fmMatch[1].split(/\r?\n/);
        for (const line of fmLines) {
            const kv = /^([A-Za-z0-9_\- ]+):\s*(.+)$/.exec(line.trim());
            if (!kv) continue;
            const key = kv[1].trim();
            const val = kv[2].trim().replace(/^['"]|['"]$/g, '');
            // Skip verbose internal design-config JSON values from pill metadata
            if (val && !val.startsWith('{') && !val.startsWith('[') && val.length <= 80) {
                metadata.push({ Key: key, Value: val });
            }
        }
        body = body.slice(fmMatch[0].length);
    }

    // Parse `:::mj-block ... :::` directives (including indented directives) so raw JSON never leaks.
    const segments: MarkdownDocSegment[] = [];
    const blockRe = /^[ \t]*:::mj-block[^\n]*\r?\n([\s\S]*?)\r?\n[ \t]*:::[ \t]*$/gm;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = blockRe.exec(body)) !== null) {
        const preceding = body.slice(lastIndex, match.index).trim();
        if (preceding) {
            segments.push({ Kind: 'markdown', Content: preceding });
        }
        const blockBody = match[1].trim();
        let parsedBlock: RichDocBlock | null = null;
        try {
            const json = JSON.parse(blockBody) as unknown;
            if (isRecord(json)) {
                parsedBlock = buildMjBlockFromRecord(json);
            }
        } catch {
            // Non-JSON block directive; render label fallback
        }
        if (parsedBlock && parsedBlock.Kind === 'mj-block') {
            segments.push({
                Kind: 'mj-block',
                BlockType: parsedBlock.BlockType,
                Title: parsedBlock.Title,
                Subtitle: parsedBlock.Subtitle,
                ViewID: parsedBlock.ViewID,
                QueryID: parsedBlock.QueryID,
                DashboardID: parsedBlock.DashboardID,
                EntityName: parsedBlock.EntityName,
                ExtraFilter: parsedBlock.ExtraFilter,
                OrderBy: parsedBlock.OrderBy,
                Parameters: parsedBlock.Parameters,
                ArtifactID: parsedBlock.ArtifactID,
                VersionID: parsedBlock.VersionID,
                PageID: parsedBlock.PageID,
                SheetID: parsedBlock.SheetID,
            });
        } else {
            segments.push({
                Kind: 'mj-block',
                BlockType: 'Live MJ Block',
                Title: 'Embedded MJ Data Block',
            });
        }
        lastIndex = blockRe.lastIndex;
    }

    const tail = body.slice(lastIndex).trim();
    if (tail) {
        segments.push({ Kind: 'markdown', Content: tail });
    }
    if (segments.length === 0 && body.trim().length > 0) {
        segments.push({ Kind: 'markdown', Content: body });
    }

    return { Metadata: metadata, Segments: segments };
}
