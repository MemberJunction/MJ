/**
 * Pure L0 validation, versioned JSON import/export, standalone SVG vector export,
 * and Mermaid flowchart export for `@memberjunction/diagram-core`.
 */
import { DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import { DEFAULT_ERD_HEADER_HEIGHT_PX, DEFAULT_ERD_ROW_HEIGHT_PX, ResolveVisibleErdFields } from './erd-layout.js';
import { EstimateDiagramEdgeLabelSize } from './layout.js';
import { RESTRICTED_CARD_PLACEHOLDER_LABEL } from './scene.js';
import { ExportErdDiagramToMermaid, ValidateDiagramV2Extensions } from './v2-validation.js';
import { ComputeDiagramRoutes, type DiagramRouteResult } from './routing.js';
import { DIAGRAM_SCHEMA_VERSION } from './types.js';
import type {
    DiagramCardinality, DiagramDocument, DiagramEdge, DiagramEdgeRouting, DiagramGroup,
    DiagramLayoutDirection, DiagramMarkerKind, DiagramNode, DiagramShapeKind, DiagramValidationIssue,
} from './types.js';
import {
    CheckDiagramColor,
    DiagramPaintComparator,
    NormalizeDiagramDocument,
    ParseDiagramJson,
    SerializeDiagramJson,
    ValidateDiagramDocument as validateCoreDiagramDocument,
} from './model-validation.js';
import { ComputeDocumentBounds, ComputeFitViewport, type DiagramFitViewportOptions } from './viewport.js';

/** Default outer padding (px) around exported SVG vector diagrams. */
const DEFAULT_SVG_EXPORT_PADDING_PX = 36;

/**
 * Validates structural invariants of a `DiagramDocument`, combining the strict
 * canonical v2 model validator with ERD & Live-Data extension checks.
 */
export function ValidateDiagramDocument(doc: DiagramDocument, maxTokens?: number): DiagramValidationIssue[] {
    const coreIssues = validateCoreDiagramDocument(doc, maxTokens);
    const v2Issues = ValidateDiagramV2Extensions(doc).filter(
        (v) => v.Code !== 'invalid-schema-version' && v.Code !== 'future-schema-version',
    );
    return [...coreIssues, ...v2Issues];
}
/** Visual palette for standalone SVG export (can use CSS custom properties or concrete theme values). */
export interface DiagramSvgExportTheme {
    Background: string;
    Surface: string;
    SurfaceCard: string;
    Border: string;
    BorderStrong: string;
    TextPrimary: string;
    TextSecondary: string;
    Accent: string;
    EdgeStroke: string;
}

/** Optional settings for `ExportDiagramToSvg`. */
export interface DiagramSvgExportOptions {
    PageID?: string;
    /** Lower the native document token limit before page selection. */
    MaxTokens?: number;
    Padding?: number;
    Theme?: Partial<DiagramSvgExportTheme>;
    /** When true (default), references MJ semantic CSS variables with clean light-mode fallbacks. */
    UseSemanticTokens?: boolean;
    /** Optional effective routing style overriding `doc.DefaultRouting` for edges without per-edge `Routing`. */
    DefaultRouting?: DiagramEdgeRouting;
    /** Optional effective flow direction overriding `doc.Direction`. */
    DefaultDirection?: DiagramLayoutDirection;
    /** When true, masks all live data cards as "Restricted card" for detached export. */
    MaskLiveCards?: boolean;
}

const DEFAULT_SVG_TOKEN_THEME: DiagramSvgExportTheme = {
    Background: 'var(--mj-bg-canvas, #f8fafc)',
    Surface: 'var(--mj-bg-surface, #ffffff)',
    SurfaceCard: 'var(--mj-bg-surface-card, #f1f5f9)',
    Border: 'var(--mj-border-default, #cbd5e1)',
    BorderStrong: 'var(--mj-border-strong, #94a3b8)',
    TextPrimary: 'var(--mj-text-primary, #1e293b)',
    TextSecondary: 'var(--mj-text-secondary, #475569)',
    Accent: 'var(--mj-brand-primary, #0076b6)',
    EdgeStroke: 'var(--mj-text-muted, #64748b)',
};

const DEFAULT_SVG_STATIC_THEME: DiagramSvgExportTheme = {
    Background: '#f8fafc',
    Surface: '#ffffff',
    SurfaceCard: '#f1f5f9',
    Border: '#cbd5e1',
    BorderStrong: '#94a3b8',
    TextPrimary: '#1e293b',
    TextSecondary: '#475569',
    Accent: '#0076b6',
    EdgeStroke: '#64748b',
};

/** Serialize the complete v2 document within the optional lower token limit. */
export function ExportDiagramToJson(doc: DiagramDocument, pretty = true, targetVersion: number = DIAGRAM_SCHEMA_VERSION, maxTokens?: number): string {
    if (targetVersion !== DIAGRAM_SCHEMA_VERSION) throw new Error('Unsupported diagram version or downgrade');
    return SerializeDiagramJson(doc, pretty, maxTokens);
}

/** Apply the token limit both before parsing and after upgrading legacy input. */
export function ImportDiagramFromJson(raw: string, maxTokens?: number): DiagramDocument {
    return ParseDiagramJson(raw, maxTokens);
}

function escapeXml(value: string): string {
    // XML 1.0 excludes these code points even as character references. Unicode
    // mode matches lone surrogates while preserving valid supplementary text.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(value)) {
        throw new Error('Diagram text contains a character unsupported by XML 1.0');
    }
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function resolveSvgTheme(options?: DiagramSvgExportOptions): DiagramSvgExportTheme {
    const base = options?.UseSemanticTokens === false ? DEFAULT_SVG_STATIC_THEME : DEFAULT_SVG_TOKEN_THEME;
    const theme = { ...base, ...options?.Theme };
    for (const [role, value] of Object.entries(theme)) CheckDiagramColor(value, 'Theme.' + role);
    return theme;
}

/**
 * Exports a `DiagramDocument` to a clean, self-contained vector SVG string
 * containing swimlanes/groups, stencil shapes, routed edges with arrowheads,
 * and unobstructed edge label pills.
 */
export function ExportDiagramToSvg(doc: DiagramDocument, options?: DiagramSvgExportOptions): string {
    doc = visiblePage(NormalizeDiagramDocument(doc, { wire: true, maxTokens: options?.MaxTokens }), options?.PageID);
    const theme = resolveSvgTheme({ ...options, Theme: { ...doc.Theme?.Tokens, ...options?.Theme } });
    if (options?.Padding !== undefined && (!Number.isFinite(options.Padding) || options.Padding < 0)) throw new Error('Invalid padding');
    const pad = options?.Padding ?? DEFAULT_SVG_EXPORT_PADDING_PX;
    const routes = ComputeDiagramRoutes(doc, {
        EstimateLabelSize: EstimateDiagramEdgeLabelSize,
        DefaultRouting: options?.DefaultRouting,
        DefaultDirection: options?.DefaultDirection,
    });

    const routeBounds = [...routes.Values()].map((r) => r.Bounds);
    const notes = (doc.Annotations ?? []).map((a): DiagramNode => ({
        ID: a.ID, LayerID: a.LayerID, ZIndex: a.ZIndex, Kind: a.Kind === 'label' ? 'custom' : a.Kind, Label: a.Text, Position: a.Position, Size: a.Size, Ports: [],
    }));
    const bounds = ComputeDocumentBounds(doc, { ExtraBounds: routeBounds, ExtraRects: notes.map(n => ({ ...n.Position, ...n.Size })) }) ?? {
        MinX: 0,
        MinY: 0,
        MaxX: 640,
        MaxY: 360,
        Width: 640,
        Height: 360,
    };

    const vx = Math.floor(bounds.MinX - pad);
    const vy = Math.floor(bounds.MinY - pad);
    // Round both extremes outwards so a fractional origin cannot clip the far edge.
    const vw = Math.max(1, Math.ceil(bounds.MaxX + pad) - vx);
    const vh = Math.max(1, Math.ceil(bounds.MaxY + pad) - vy);

    const parts: string[] = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}" role="img" aria-label="${escapeXml(doc.Title ?? 'Diagram')}">`,
        `<title>${escapeXml(doc.Title ?? 'Diagram')}</title>`,
        buildSvgDefs(theme),
        `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${escapeXml(theme.Background)}" />`,
    ];

    const maskLive = options?.MaskLiveCards ?? false;
    const items = [
        ...doc.Groups.map(item => ({
            item,
            rank: 0,
            render: () => {
                const safeGroup = maskLive && item.Binding ? { ...item, Label: RESTRICTED_CARD_PLACEHOLDER_LABEL, Subtitle: undefined } : item;
                return renderSvgGroup(safeGroup, theme);
            },
        })),
        ...doc.Edges.filter(item => !item.Hidden).map(item => ({
            item,
            rank: 1,
            render: () => {
                const route = routes.Get(item.ID);
                return route ? renderSvgEdge(item, route, theme) : '';
            },
        })),
        ...doc.Nodes.filter(item => !item.BoundRecordHandle).map(item => ({
            item,
            rank: 2,
            render: () => renderSvgNode(item, theme, false, maskLive),
        })),
        ...notes.map(item => ({
            item,
            rank: 3,
            render: () => {
                const origAnn = (doc.Annotations ?? []).find(a => DiagramIdsEqual(a.ID, item.ID));
                const safeNote = maskLive && origAnn?.Card ? { ...item, Label: RESTRICTED_CARD_PLACEHOLDER_LABEL } : item;
                return renderSvgNode(safeNote, theme, true, maskLive);
            },
        })),
    ];
    // Equal-z paint order is group, edge, node, annotation. IDs only order peers.
    items.sort(DiagramPaintComparator(doc.Layers!));
    for (const entry of items) parts.push(entry.render());

    parts.push('</svg>');
    return parts.join('\n');
}

function buildSvgDefs(theme: DiagramSvgExportTheme): string {
    const stroke = escapeXml(theme.EdgeStroke);
    return [
        '<defs>',
        `<marker id="mj-exp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="${stroke}"/></marker>`,
        `<marker id="mj-exp-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round"/></marker>`,
        `<marker id="mj-exp-diamond" viewBox="0 0 12 10" refX="10" refY="5" markerWidth="9" markerHeight="8" orient="auto-start-reverse"><path d="M 1 5 L 6 1 L 11 5 L 6 9 z" fill="${stroke}"/></marker>`,
        `<marker id="mj-exp-circle" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><circle cx="5" cy="5" r="3.5" fill="${stroke}"/></marker>`,
        ...Object.entries(markerPaths).map(([kind, path]) =>
            `<marker id="mj-exp-${kind}" viewBox="0 0 16 10" refX="16" refY="5" markerWidth="12" markerHeight="8" orient="auto-start-reverse"><path d="${path}" stroke="${stroke}" fill="${kind === 'triangle' ? stroke : 'none'}"/></marker>`),
        `<marker id="mj-exp-zero-one" viewBox="0 0 18 12" refX="16" refY="6" markerWidth="14" markerHeight="10" orient="auto-start-reverse"><circle cx="5" cy="6" r="3" fill="${escapeXml(theme.Background)}" stroke="${stroke}" stroke-width="1.5"/><path d="M 12 1 L 12 11" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round"/></marker>`,
        `<marker id="mj-exp-one-many" viewBox="0 0 16 12" refX="14" refY="6" markerWidth="14" markerHeight="10" orient="auto-start-reverse"><path d="M 4 1 L 4 11 M 6 6 L 14 1 M 6 6 L 14 6 M 6 6 L 14 11" fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round"/></marker>`,
        `<marker id="mj-exp-zero-many" viewBox="0 0 18 12" refX="16" refY="6" markerWidth="15" markerHeight="10" orient="auto-start-reverse"><circle cx="4" cy="6" r="2.8" fill="${escapeXml(theme.Background)}" stroke="${stroke}" stroke-width="1.5"/><path d="M 8 6 L 16 1 M 8 6 L 16 6 M 8 6 L 16 11" fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round"/></marker>`,
        '</defs>',
    ].join('');
}

function markerUrl(kind: DiagramMarkerKind, cardinality?: DiagramCardinality): string {
    const resolved = kind === 'arrow' || kind === 'none' ? cardinality ?? kind : kind;
    if (resolved === 'none') return '';
    return `url(#mj-exp-${resolved === 'open-arrow' ? 'open' : resolved})`;
}

function renderSvgGroup(group: DiagramGroup, theme: DiagramSvgExportTheme): string {
    const { X, Y } = group.Position;
    const { Width, Height } = group.Size;
    const headerH = group.HeaderHeight ?? 36;
    const dash = group.Kind === 'swimlane' ? '' : ' stroke-dasharray="6 4"';
    const accent = escapeXml(group.AccentColor ?? theme.Accent);
    return [
        `<g data-group-id="${escapeXml(group.ID)}">`,
        `<rect x="${X}" y="${Y}" width="${Width}" height="${Height}" rx="12" fill="${escapeXml(theme.SurfaceCard)}" fill-opacity="0.72" stroke="${escapeXml(theme.BorderStrong)}" stroke-width="1.5"${dash}/>`,
        `<rect x="${X}" y="${Y}" width="${Width}" height="${headerH}" rx="12" fill="${accent}" fill-opacity="0.12"/>`,
        `<text x="${X + 14}" y="${Y + Math.round(headerH * 0.65)}" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(group.Label)}</text>`,
        '</g>',
    ].join('');
}

function renderSvgEdge(edge: DiagramEdge, route: DiagramRouteResult, theme: DiagramSvgExportTheme): string {
    const stroke = escapeXml(edge.Color ?? theme.EdgeStroke);
    const width = edge.StrokeWidth ?? 2;
    const dash = edge.LineStyle === 'dashed' ? ' stroke-dasharray="7 4"' : edge.LineStyle === 'dotted' ? ' stroke-dasharray="2.5 3.5"' : '';
    const startAttr = markerUrl(edge.StartMarker ?? 'none', edge.SourceCardinality);
    const endAttr = markerUrl(edge.EndMarker ?? 'arrow', edge.TargetCardinality);
    const markers = `${startAttr ? ` marker-start="${startAttr}"` : ''}${endAttr ? ` marker-end="${endAttr}"` : ''}`;

    const elements: string[] = [
        `<g data-edge-id="${escapeXml(edge.ID)}">`,
        `<path d="${escapeXml(route.PathD)}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${dash}${markers}/>`,
    ];
    if (edge.Label) {
        const lr = route.LabelRect;
        elements.push(
            `<rect x="${lr.X}" y="${lr.Y}" width="${lr.Width}" height="${lr.Height}" rx="${Math.round(lr.Height / 2)}" fill="${escapeXml(theme.Surface)}" stroke="${escapeXml(theme.BorderStrong)}" stroke-width="1.2"/>`,
            `<text x="${route.LabelPoint.X}" y="${route.LabelPoint.Y + 4}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11.5" font-weight="500" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(edge.Label)}</text>`,
        );
    }
    elements.push('</g>');
    return elements.join('');
}

function renderSvgNode(node: DiagramNode, theme: DiagramSvgExportTheme, annotation = false, maskLive = false): string {
    const { X, Y } = node.Position;
    const { Width, Height } = node.Size;
    const cx = X + Width / 2;
    const cy = Y + Height * labelY(node.Kind);
    const accent = escapeXml(node.AccentColor ?? theme.Accent);
    const fill = escapeXml(theme.Surface);
    const border = escapeXml(theme.BorderStrong);
    const masked = maskLive && Boolean(node.Card);
    const labelText = masked ? RESTRICTED_CARD_PLACEHOLDER_LABEL : node.Label;
    const subtitleText = masked ? undefined : node.Subtitle;

    if (!annotation && !masked && node.Kind === 'table' && node.ErdBinding) {
        return renderSvgErdTableNode(node, theme, accent, fill, border);
    }

    const shapeMarkup = annotation && node.Kind === 'custom' ? '' : buildSvgStencilShape(node.Kind, X, Y, Width, Height, fill, border, accent);
    const subtitleY = subtitleText ? cy - 4 : cy + 4;
    const textParts: string[] = [
        `<text x="${cx}" y="${subtitleY}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(labelText)}</text>`,
    ];
    if (subtitleText) {
        textParts.push(
            `<text x="${cx}" y="${cy + 14}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" fill="${escapeXml(theme.TextSecondary)}">${escapeXml(subtitleText)}</text>`,
        );
    }
    return `<g data-${annotation ? 'annotation' : 'node'}-id="${escapeXml(node.ID)}">${shapeMarkup}${textParts.join('')}</g>`;
}

function renderSvgErdTableNode(
    node: DiagramNode,
    theme: DiagramSvgExportTheme,
    accent: string,
    fill: string,
    border: string,
): string {
    const { X, Y } = node.Position;
    const { Width, Height } = node.Size;
    const fields = node.Collapsed || !node.ErdBinding ? [] : ResolveVisibleErdFields(node.ErdBinding);
    const parts: string[] = [
        `<g data-node-id="${escapeXml(node.ID)}" data-erd-entity="${escapeXml(node.ErdBinding?.EntityName ?? node.Label)}">`,
        `<rect x="${X}" y="${Y}" width="${Width}" height="${Height}" rx="10" fill="${fill}" stroke="${border}" stroke-width="1.4"/>`,
        `<rect x="${X}" y="${Y}" width="${Width}" height="4" rx="2" fill="${accent}"/>`,
        `<text x="${X + 12}" y="${Y + 24}" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(node.Label)}</text>`,
        `<text x="${X + 12}" y="${Y + 42}" font-family="system-ui, sans-serif" font-size="10.5" fill="${escapeXml(theme.TextSecondary)}">${escapeXml(node.ErdBinding?.SchemaName ?? node.Subtitle ?? '')}</text>`,
        `<line x1="${X}" y1="${Y + DEFAULT_ERD_HEADER_HEIGHT_PX - 4}" x2="${X + Width}" y2="${Y + DEFAULT_ERD_HEADER_HEIGHT_PX - 4}" stroke="${escapeXml(theme.Border)}" stroke-width="1"/>`,
    ];
    fields.forEach((f, idx) => {
        const rowY = Y + DEFAULT_ERD_HEADER_HEIGHT_PX + idx * DEFAULT_ERD_ROW_HEIGHT_PX + 14;
        const prefix = f.PrimaryKey ? 'PK ' : '';
        parts.push(
            `<text x="${X + 12}" y="${rowY}" font-family="system-ui, sans-serif" font-size="11.5" font-weight="${f.PrimaryKey ? '600' : '400'}" fill="${escapeXml(theme.TextPrimary)}">${escapeXml(prefix + f.Name)}</text>`,
            `<text x="${X + Width - 10}" y="${rowY}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10.5" fill="${escapeXml(theme.TextSecondary)}">${escapeXml(f.Type)}</text>`,
        );
    });
    parts.push('</g>');
    return parts.join('');
}

function buildSvgStencilShape(
    kind: DiagramShapeKind,
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
    border: string,
    accent: string,
): string {
    const path = stencilPath(kind);
    if (path) {
        return `<path d="${path}" transform="translate(${x} ${y}) scale(${w / 100} ${h / 100})" vector-effect="non-scaling-stroke" fill="${kind === 'actor' ? 'none' : fill}" stroke="${accent}" stroke-width="2"/>`;
    }
    switch (kind) {
        case 'decision': {
            const pts = `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`;
            return `<polygon points="${pts}" fill="${fill}" stroke="${accent}" stroke-width="2"/>`;
        }
        case 'start-end':
            return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.round(h / 2)}" fill="${fill}" stroke="${accent}" stroke-width="2"/>`;
        case 'database': {
            const ry = Math.min(14, Math.max(8, Math.round(h * 0.14)));
            const body = `M ${x} ${y + ry} L ${x} ${y + h - ry} A ${w / 2} ${ry} 0 0 0 ${x + w} ${y + h - ry} L ${x + w} ${y + ry}`;
            return `<path d="${body}" fill="${fill}" stroke="${accent}" stroke-width="1.8"/><ellipse cx="${x + w / 2}" cy="${y + ry}" rx="${w / 2}" ry="${ry}" fill="${fill}" stroke="${accent}" stroke-width="1.8"/>`;
        }
        case 'note': {
            const fold = 16;
            const path = `M ${x} ${y} L ${x + w - fold} ${y} L ${x + w} ${y + fold} L ${x + w} ${y + h} L ${x} ${y + h} Z`;
            const corner = `M ${x + w - fold} ${y} L ${x + w - fold} ${y + fold} L ${x + w} ${y + fold}`;
            return `<path d="${path}" fill="${fill}" stroke="${border}" stroke-width="1.5"/><path d="${corner}" fill="none" stroke="${border}" stroke-width="1.5"/>`;
        }
        default:
            return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${fill}" stroke="${border}" stroke-width="1.5"/><rect x="${x}" y="${y}" width="5" height="${h}" rx="2.5" fill="${accent}"/>`;
    }
}

/** Complete lowercase set of Mermaid 11 flowchart lexer keyword tokens. */
const MERMAID_RESERVED_KEYWORDS: ReadonlySet<string> = new Set<string>([
    'end',
    'graph',
    'subgraph',
    'flowchart',
    'flowchart_elk',
    'direction',
    'style',
    'class',
    'classdef',
    'click',
    'linkstyle',
    'interpolate',
    'default',
    'call',
    'href',
    'acctitle',
    'accdescr',
    '_self',
    '_blank',
    '_parent',
    '_top',
    'lr',
    'rl',
    'tb',
    'bt',
    'td',
    'br',
    'v',
    'o',
    'x',
]);

function allocateMermaidId(raw: string, fallbackPrefix: string, fallbackIdx: number, used: Set<string>): string {
    const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, '_');
    const startsAlpha = /^[a-zA-Z]/.test(cleaned);
    const isReserved = MERMAID_RESERVED_KEYWORDS.has(cleaned.toLowerCase());
    const base = startsAlpha && !isReserved ? cleaned : `${fallbackPrefix}_${isReserved ? cleaned : `${fallbackIdx}_${cleaned}`}`;
    if (!used.has(base)) {
        used.add(base);
        return base;
    }
    let suffix = 2;
    while (used.has(`${base}_${suffix}`)) {
        suffix++;
    }
    const unique = `${base}_${suffix}`;
    used.add(unique);
    return unique;
}

function escapeMermaidText(text: string): string {
    return text.replace(/<(?=[!/?a-z])/gi, '&lt;').replace(/"/g, '&quot;').replace(/\r\n?|\n/g, '<br/>').replace(/\|/g, '/');
}

function formatMermaidNode(id: string, node: DiagramNode, maskLive = false): string {
    const label = escapeMermaidText(maskLive && node.Card ? RESTRICTED_CARD_PLACEHOLDER_LABEL : node.Label);
    switch (node.Kind) {
        case 'decision': return `${id}{"${label}"}`;
        case 'start-end': return `${id}(["${label}"])`;
        case 'database': return `${id}[("${label}")]`;
        case 'note': return `${id}>"${label}"]`;
        default: return `${id}["${label}"]`;
    }
}

/**
 * Exports a `DiagramDocument` into clean Mermaid `flowchart LR` / `TD` syntax
 * with collision-free identifiers, shape-appropriate node delimiters, subgraphs
 * for groups/swimlanes, and labeled edges. Only visible layers on the selected
 * page (defaulting to the first in page order) are shared.
 */
export function ExportDiagramToMermaid(
    doc: DiagramDocument,
    pageIdOrOptions?: string | { PageID?: string; MaxTokens?: number; MaskLiveCards?: boolean },
    maxTokensArg?: number,
): string {
    const pageID = typeof pageIdOrOptions === 'string' ? pageIdOrOptions : pageIdOrOptions?.PageID;
    const maxTokens =
        typeof pageIdOrOptions === 'object' && pageIdOrOptions !== null ? pageIdOrOptions.MaxTokens : maxTokensArg;
    const maskLive = typeof pageIdOrOptions === 'object' && pageIdOrOptions !== null ? (pageIdOrOptions.MaskLiveCards ?? false) : false;
    doc = visiblePage(NormalizeDiagramDocument(doc, { wire: true, maxTokens }), pageID);
    if (doc.Preset === 'erd' && doc.Nodes.some((n) => Boolean(n.ErdBinding))) {
        return ExportErdDiagramToMermaid(doc);
    }
    const dir = doc.Direction === 'vertical' ? 'TD' : 'LR';
    const lines: string[] = [`flowchart ${dir}`];
    const usedIds = new Set<string>();
    const idMap = new DiagramIdMap<string>();
    const members = new DiagramIdMap<string[]>();
    const ungrouped: string[] = [];
    for (const group of doc.Groups) members.Set(group.ID, []);
    for (const [idx, node] of doc.Nodes.entries()) {
        if (node.BoundRecordHandle) continue;
        const id = allocateMermaidId(node.ID, 'n', idx, usedIds);
        idMap.Set(node.ID, id);
        const bucket = members.Get(node.GroupID) ?? ungrouped;
        bucket.push(formatMermaidNode(id, node, maskLive));
    }
    for (const [idx, group] of doc.Groups.entries()) {
        const id = allocateMermaidId(group.ID, 'g', idx, usedIds);
        const nodes = members.Get(group.ID)!;
        if (!nodes.length) continue;
        const groupLabel = maskLive && group.Binding ? RESTRICTED_CARD_PLACEHOLDER_LABEL : group.Label;
        lines.push(`    subgraph ${id}["${escapeMermaidText(groupLabel)}"]`);
        for (const line of nodes) lines.push('        ' + line);
        lines.push('    end');
    }
    for (const line of ungrouped) lines.push('    ' + line);

    for (const edge of doc.Edges) {
        const src = idMap.Get(edge.SourceNodeID);
        const tgt = idMap.Get(edge.TargetNodeID);
        if (!src || !tgt) continue;
        const connector = edge.LineStyle === 'dashed' || edge.LineStyle === 'dotted' ? '-.->' : '-->';
        if (edge.Label?.trim()) {
            lines.push(`    ${src} ${connector}|"${escapeMermaidText(edge.Label.trim())}"| ${tgt}`);
        } else {
            lines.push(`    ${src} ${connector} ${tgt}`);
        }
    }

    return lines.join('\n');
}

/** 100 × 100 stencil geometry shared by detached SVG and injected SVG elements.
 * All coordinates are local to the node, scaled to its authored CSS pixel size. */
function stencilPath(kind: DiagramShapeKind): string | undefined {
    switch (kind) {
        case 'subprocess': return 'M0 0H100V100H0Z M10 0V100 M90 0V100';
        case 'data': return 'M15 0H100L85 100H0Z';
        case 'document': return 'M0 0H100V88C65 55 35 120 0 88Z';
        case 'actor': return 'M50 0A6 10 0 1 1 50 20A6 10 0 1 1 50 0 M50 20V46L35 70 M50 46L65 70 M32 29H68';
        case 'manual-operation': return 'M0 0H100L85 100H15Z';
        case 'sticky': return 'M0 0H100V75L80 100H0Z M80 100V75H100';
        case 'callout': return 'M0 0H100V80H40L20 100V80H0Z';
        case 'page-reference': return 'M0 0H100V70L50 100L0 70Z';
        case 'lifeline': return 'M0 0H100V30H0Z M50 30V38 M50 44V52 M50 58V66 M50 72V80 M50 86V94';
        case 'table': return 'M0 0H100V100H0Z M0 30H100 M0 65H100 M30 30V100';
        case 'card': return 'M0 0H100V100H0Z M0 16H100 M6 8H12 M16 8H22';
    }
}

function labelY(kind: DiagramShapeKind): number {
    switch (kind) {
        case 'actor': return 0.86;
        case 'table': case 'lifeline': return 0.15;
        case 'callout': case 'page-reference': return 0.4;
        default: return 0.5;
    }
}

interface SvgPart {
    setAttribute(name: string, value: string): void;
    textContent: string | null;
}

/** L1 hosts inject createElementNS via a factory. No HTML parsing, global document,
 * card parameters or opaque host data enter the rendered subtree.
 * MJDiagramCanvasController does not yet use this helper. PR1-S07 owns live
 * stencil rendering, marker definitions and both endpoint cardinalities. */
export function RenderDiagramStencil<T extends SvgPart>(
    node: DiagramNode, create: (tag: 'path' | 'text') => T, tokens: Partial<DiagramSvgExportTheme> = {},
): T[] {
    const path = stencilPath(node.Kind);
    if (!path) return []; // Existing canvas primitives own the original stencil set.
    const theme = resolveSvgTheme({ Theme: tokens, UseSemanticTokens: false });
    const { Width, Height } = node.Size;
    const outline = create('path');
    outline.setAttribute('d', path);
    outline.setAttribute('transform', `scale(${Width / 100} ${Height / 100})`);
    outline.setAttribute('fill', node.Kind === 'actor' ? 'none' : theme.Surface);
    const accent = node.AccentColor ?? theme.Accent;
    CheckDiagramColor(accent, 'AccentColor');
    outline.setAttribute('stroke', accent);
    outline.setAttribute('stroke-width', '2');
    outline.setAttribute('vector-effect', 'non-scaling-stroke');
    const label = create('text');
    label.setAttribute('x', String(Width / 2));
    label.setAttribute('y', String(Height * labelY(node.Kind)));
    label.setAttribute('font-family', 'system-ui, sans-serif');
    label.setAttribute('font-size', '13');
    label.setAttribute('font-weight', '600');
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('dominant-baseline', 'middle');
    label.setAttribute('fill', theme.TextPrimary);
    label.textContent = node.Label;
    return [outline, label];
}

const markerPaths = {
    'open-diamond': 'M0 5L8 1L16 5L8 9Z',
    'triangle': 'M4 1L16 5L4 9Z',
    'open-triangle': 'M4 1L16 5L4 9Z',
    'crow-foot': 'M8 5L16 0 M8 5L16 10',
    'one': 'M6 0V10 M11 0V10',
    'zero-or-one': 'M1 5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0 M11 0V10',
    'one-or-many': 'M5 0V10 M8 5L16 0 M8 5L16 10',
    'zero-or-many': 'M1 5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0 M8 5L16 0 M8 5L16 10',
};

function visiblePage(doc: DiagramDocument, pageID?: string): DiagramDocument {
    const page = pageID ?? doc.Pages![0]!.ID;
    if (!doc.Pages!.some(p => DiagramIdsEqual(p.ID, page))) throw new Error('Unknown diagram page');
    const layers = new DiagramIdSet(doc.Layers!.filter(l => l.Visible && DiagramIdsEqual(l.PageID, page)).map(l => l.ID));
    const visible = (item: { LayerID?: string }) => layers.Has(item.LayerID);
    const nodes = doc.Nodes.filter(visible);
    const ids = new DiagramIdSet(nodes.map(n => n.ID));
    return {
        ...doc, Nodes: nodes, Groups: doc.Groups.filter(visible), Annotations: doc.Annotations?.filter(visible),
        Edges: doc.Edges.filter(e => visible(e) && ids.Has(e.SourceNodeID) && ids.Has(e.TargetNodeID)),
    };
}

/** Fit only the visible contents of the requested page, including notes and routed edges. */
export function ComputeDiagramPageFit(
    doc: DiagramDocument, pageID: string, width: number, height: number, options?: DiagramFitViewportOptions,
) {
    const page = visiblePage(NormalizeDiagramDocument(doc), pageID);
    const rects = [...page.Groups, ...page.Nodes, ...(page.Annotations ?? [])].map(item => ({ ...item.Position, ...item.Size }));
    for (const route of ComputeDiagramRoutes(page).Values()) {
        const { MinX, MinY, Width, Height } = route.Bounds;
        rects.push({ X: MinX, Y: MinY, Width, Height });
    }
    return ComputeFitViewport(rects, width, height, options);
}
