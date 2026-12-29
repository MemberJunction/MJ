/**
 * Typed mxGraph style parser/serializer and shape/marker mappings for `.drawio` (§3.2).
 */
import { DiagramIdsEqual } from '../ids.js';
import type { DiagramCardinality, DiagramEdgeLineStyle, DiagramEdgeRouting, DiagramMarkerKind, DiagramNode, DiagramShapeKind, DiagramSide } from '../types.js';
import { RoundFormatPx, SanitizeImportedColor } from './contract.js';

export interface MxCellStyle {
    BaseShape?: string; Shape?: string; Rounded: boolean; ExplicitRounded?: boolean; Dashed: boolean; Dotted: boolean; Curved: boolean; Html: boolean;
    FillColor?: string; StrokeColor?: string; StrokeWidth?: number; StartArrow?: string; EndArrow?: string;
    StartFill?: boolean; EndFill?: boolean; EdgeStyle?: string;
    ExitX?: number; ExitY?: number; EntryX?: number; EntryY?: number; Swimlane: boolean; Group: boolean; TextOnly: boolean; EdgeLabel: boolean;
    Rotation?: number; Image?: string; GradientColor?: string; Opacity?: number; FillOpacity?: number; StrokeOpacity?: number;
    Shadow: boolean; Glass: boolean; FlipH: boolean; FlipV: boolean;
}

const ROTATION_EPSILON = 1e-6; // Tolerance (degrees) treating near-zero/360 rotations as axis-aligned

export function ParseMxStyle(raw: string | undefined): MxCellStyle {
    const r: MxCellStyle = {
        Rounded: false, Dashed: false, Dotted: false, Curved: false, Html: false, Swimlane: false, Group: false,
        TextOnly: false, EdgeLabel: false, Shadow: false, Glass: false, FlipH: false, FlipV: false,
    };
    if (!raw) return r;
    const entries = raw.split(';');
    for (let i = 0; i < entries.length; i++) {
        const part = entries[i]!.trim();
        if (!part) continue;
        const eq = part.indexOf('=');
        if (eq < 0) {
            const tok = part.toLowerCase();
            if (i === 0) r.BaseShape = tok;
            if (tok === 'swimlane') r.Swimlane = true;
            if (tok === 'group') r.Group = true;
            if (tok === 'text') r.TextOnly = true;
            if (tok === 'edgelabel') r.EdgeLabel = true;
            continue;
        }
        const k = part.slice(0, eq).trim(), v = part.slice(eq + 1).trim();
        const num = () => { const n = Number(v); return Number.isFinite(n) ? n : undefined; };
        const flag = () => v === '1' || v === 'true';
        if (k === 'shape') { r.Shape = v.toLowerCase(); if (r.Shape === 'swimlane') r.Swimlane = true; }
        else if (k === 'rounded') { r.Rounded = flag(); r.ExplicitRounded = r.Rounded; }
        else if (k === 'dashed') r.Dashed = flag();
        else if (k === 'dashPattern' && /^1\s+[1-4]$|^2\s+[2-4]$/.test(v)) r.Dotted = true;
        else if (k === 'curved') r.Curved = flag();
        else if (k === 'html') r.Html = flag();
        else if (k === 'fillColor') r.FillColor = SanitizeImportedColor(v);
        else if (k === 'strokeColor') r.StrokeColor = SanitizeImportedColor(v);
        else if (k === 'strokeWidth') { const n = num(); if (n && n > 0) r.StrokeWidth = n; }
        else if (k === 'startArrow') r.StartArrow = v;
        else if (k === 'endArrow') r.EndArrow = v;
        else if (k === 'startFill') r.StartFill = flag();
        else if (k === 'endFill') r.EndFill = flag();
        else if (k === 'edgeStyle') r.EdgeStyle = v;
        else if (k === 'exitX') r.ExitX = num();
        else if (k === 'exitY') r.ExitY = num();
        else if (k === 'entryX') r.EntryX = num();
        else if (k === 'entryY') r.EntryY = num();
        else if (k === 'rotation') { const n = num(); if (n !== undefined && Math.abs(n % 360) > ROTATION_EPSILON) r.Rotation = n; }
        else if (k === 'image' && v && v.toLowerCase() !== 'none') r.Image = v;
        else if (k === 'gradientColor' && v && v.toLowerCase() !== 'none') r.GradientColor = v;
        else if (k === 'opacity') { const n = num(); if (n !== undefined && n >= 0 && n < 100) r.Opacity = n; }
        else if (k === 'fillOpacity') { const n = num(); if (n !== undefined && n >= 0 && n < 100) r.FillOpacity = n; }
        else if (k === 'strokeOpacity') { const n = num(); if (n !== undefined && n >= 0 && n < 100) r.StrokeOpacity = n; }
        else if (k === 'shadow') r.Shadow = flag();
        else if (k === 'glass') r.Glass = flag();
        else if (k === 'flipH') r.FlipH = flag();
        else if (k === 'flipV') r.FlipV = flag();
    }
    return r;
}

const PLAIN_MX_PROCESS_SHAPES: ReadonlySet<string> = new Set(['', 'rectangle', 'rect', 'rounded', 'square', 'box', 'text']);

export function MapMxStyleToShapeKind(style: MxCellStyle): { Kind: DiagramShapeKind; Unsupported: boolean; SourceShape?: string } {
    const t = (style.Shape || style.BaseShape || '').toLowerCase();
    if (t === 'image') return { Kind: 'process', Unsupported: true, SourceShape: 'image' };
    if (t === 'rhombus' || t === 'decision' || t === 'mxgraph.flowchart.decision') return { Kind: 'decision', Unsupported: false };
    if (t === 'ellipse' || t === 'terminator' || t === 'stadium' || t === 'mxgraph.flowchart.terminator' || t === 'mxgraph.flowchart.start_1' || t === 'mxgraph.flowchart.start_2') {
        return { Kind: 'start-end', Unsupported: false };
    }
    if (t === 'cylinder' || t === 'cylinder3' || t === 'database' || t === 'datastore' || t === 'mxgraph.flowchart.database' || t === 'mxgraph.flowchart.direct_data') {
        return { Kind: 'database', Unsupported: false };
    }
    if (t === 'process' || t === 'subprocess' || t === 'mxgraph.flowchart.predefined_process') return { Kind: 'subprocess', Unsupported: false };
    if (t === 'parallelogram' || t === 'data' || t === 'mxgraph.flowchart.data') return { Kind: 'data', Unsupported: false };
    if (t === 'document' || t === 'mxgraph.flowchart.document') return { Kind: 'document', Unsupported: false };
    if (t === 'umlactor' || t === 'actor') return { Kind: 'actor', Unsupported: false };
    if (t === 'trapezoid' || t === 'manual-operation' || t === 'mxgraph.flowchart.manual_operation') return { Kind: 'manual-operation', Unsupported: false };
    if (t === 'sticky' || t === 'stickynote') return { Kind: 'sticky', Unsupported: false };
    if (t === 'note') return { Kind: style.ExplicitRounded === false ? 'sticky' : 'note', Unsupported: false };
    if (t === 'callout') return { Kind: 'callout', Unsupported: false };
    if (t === 'umllifeline' || t === 'lifeline') return { Kind: 'lifeline', Unsupported: false };
    if (t === 'table' || t === 'partialrectangle') return { Kind: 'table', Unsupported: false };
    if (t === 'offpageconnector' || t === 'page-reference') return { Kind: 'page-reference', Unsupported: false };
    if (style.Swimlane) return { Kind: 'swimlane', Unsupported: false };
    if (style.Group) return { Kind: 'group', Unsupported: false };
    if (PLAIN_MX_PROCESS_SHAPES.has(t)) return { Kind: 'process', Unsupported: false };
    return { Kind: 'process', Unsupported: true, SourceShape: style.Shape || style.BaseShape };
}

const MX_SHAPE_TOKENS: Partial<Record<DiagramShapeKind, string>> = {
    decision: 'rhombus;', 'start-end': 'rounded=1;arcSize=50;shape=terminator;', database: 'shape=cylinder3;',
    subprocess: 'shape=process;', data: 'shape=parallelogram;', document: 'shape=document;', actor: 'shape=umlActor;',
    'manual-operation': 'shape=trapezoid;', note: 'shape=note;', sticky: 'shape=note;rounded=0;', callout: 'shape=callout;',
    lifeline: 'shape=umlLifeline;', table: 'shape=table;', 'page-reference': 'shape=offPageConnector;',
    swimlane: 'swimlane;', group: 'group;',
};

export function FormatMxVertexStyle(kind: DiagramShapeKind, fillColor: string, strokeColor: string, fontColor: string): string {
    return `${MX_SHAPE_TOKENS[kind] ?? 'rounded=1;'}whiteSpace=wrap;html=0;fillColor=${fillColor};strokeColor=${strokeColor};fontColor=${fontColor};`;
}

const MX_ARROW_MAP: Record<string, { Marker: DiagramMarkerKind; Cardinality?: DiagramCardinality }> = {
    none: { Marker: 'none' }, classic: { Marker: 'arrow' }, classicThin: { Marker: 'arrow' }, block: { Marker: 'triangle' },
    blockThin: { Marker: 'triangle' }, open: { Marker: 'open-arrow' }, openThin: { Marker: 'open-arrow' },
    diamond: { Marker: 'diamond' }, diamondThin: { Marker: 'diamond' }, oval: { Marker: 'circle' },
    ERone: { Marker: 'one', Cardinality: 'one' }, ERmandOne: { Marker: 'one', Cardinality: 'one' },
    ERzeroToOne: { Marker: 'zero-or-one', Cardinality: 'zero-or-one' },
    ERoneToMany: { Marker: 'one-or-many', Cardinality: 'one-or-many' },
    ERzeroToMany: { Marker: 'zero-or-many', Cardinality: 'zero-or-many' }, ERmany: { Marker: 'crow-foot' },
};

export function MapMxArrowToMarker(raw: string | undefined, filled?: boolean): { Marker?: DiagramMarkerKind; Cardinality?: DiagramCardinality } {
    if (!raw) return {};
    if (filled === false) {
        if (raw === 'block' || raw === 'blockThin') return { Marker: 'open-triangle' };
        if (raw === 'diamond' || raw === 'diamondThin') return { Marker: 'open-diamond' };
    }
    return MX_ARROW_MAP[raw] ?? { Marker: 'arrow' };
}

const MARKER_TO_MX_SPEC: Record<DiagramMarkerKind, { Arrow: string; Fill?: 0 | 1 }> = {
    none: { Arrow: 'none' },
    arrow: { Arrow: 'classic' },
    'open-arrow': { Arrow: 'open' },
    triangle: { Arrow: 'block', Fill: 1 },
    'open-triangle': { Arrow: 'block', Fill: 0 },
    diamond: { Arrow: 'diamond', Fill: 1 },
    'open-diamond': { Arrow: 'diamond', Fill: 0 },
    circle: { Arrow: 'oval', Fill: 1 },
    'crow-foot': { Arrow: 'ERmany' },
    one: { Arrow: 'ERmandOne' },
    'zero-or-one': { Arrow: 'ERzeroToOne' },
    'one-or-many': { Arrow: 'ERoneToMany' },
    'zero-or-many': { Arrow: 'ERzeroToMany' },
};

export function FormatMxArrowStyle(marker: DiagramMarkerKind | undefined, cardinality?: DiagramCardinality): { Arrow: string; Fill?: 0 | 1 } {
    const key = cardinality ?? marker ?? 'none';
    return Object.hasOwn(MARKER_TO_MX_SPEC, key) ? MARKER_TO_MX_SPEC[key] : { Arrow: 'classic' };
}

export function MapMarkerToMxArrow(marker: DiagramMarkerKind | undefined, cardinality?: DiagramCardinality): string {
    return FormatMxArrowStyle(marker, cardinality).Arrow;
}

export function MapMxEdgeRouting(style: MxCellStyle): { Routing: DiagramEdgeRouting; LineStyle: DiagramEdgeLineStyle } {
    const es = style.EdgeStyle?.trim().toLowerCase();
    const Routing: DiagramEdgeRouting = style.Curved
        ? 'curved'
        : !es || es === 'none' || es === 'straight'
            ? 'straight'
            : 'orthogonal';
    return { Routing, LineStyle: style.Dotted ? 'dotted' : style.Dashed ? 'dashed' : 'solid' };
}

export interface ResolvedMxEndpoint {
    Side?: DiagramSide;
    OffsetRatio?: number;
    OffPerimeter?: boolean;
    Interior?: boolean;
}

const MX_INTERIOR_MARGIN = 0.45; // Perimeter margin threshold distinguishing interior ratios from edge sides
const MX_PERIMETER_SNAP_TOLERANCE = 0.05; // Distance tolerance within which a coordinate is considered on a shape perimeter

/** Resolves mxGraph exitX/exitY or entryX/entryY into side and exact perimeter offset ratio. */
export function ResolveMxEndpointAttachment(x: number | undefined, y: number | undefined): ResolvedMxEndpoint {
    if (x === undefined && y === undefined) return {};
    const cx = Math.max(0, Math.min(1, x ?? 0.5)), cy = Math.max(0, Math.min(1, y ?? 0.5));
    const dLeft = cx, dRight = 1 - cx, dTop = cy, dBottom = 1 - cy;
    const m = Math.min(dLeft, dRight, dTop, dBottom);
    if (m >= MX_INTERIOR_MARGIN) return { Interior: true };
    if (m === dLeft) return { Side: 'left', OffsetRatio: RoundFormatPx(cy), ...(dLeft > MX_PERIMETER_SNAP_TOLERANCE ? { OffPerimeter: true } : {}) };
    if (m === dRight) return { Side: 'right', OffsetRatio: RoundFormatPx(cy), ...(dRight > MX_PERIMETER_SNAP_TOLERANCE ? { OffPerimeter: true } : {}) };
    if (m === dTop) return { Side: 'top', OffsetRatio: RoundFormatPx(cx), ...(dTop > MX_PERIMETER_SNAP_TOLERANCE ? { OffPerimeter: true } : {}) };
    return { Side: 'bottom', OffsetRatio: RoundFormatPx(cx), ...(dBottom > MX_PERIMETER_SNAP_TOLERANCE ? { OffPerimeter: true } : {}) };
}

export function InferMxSideFromRatios(x: number | undefined, y: number | undefined): DiagramSide | undefined {
    if (x === undefined || y === undefined) return undefined;
    return ResolveMxEndpointAttachment(x, y).Side;
}

export function SideToMxRatios(side: DiagramSide | undefined): { X: number; Y: number } | undefined {
    const map: Partial<Record<DiagramSide, { X: number; Y: number }>> = {
        left: { X: 0, Y: 0.5 }, right: { X: 1, Y: 0.5 }, top: { X: 0.5, Y: 0 }, bottom: { X: 0.5, Y: 1 },
    };
    return side ? map[side] : undefined;
}

/** Derives mxGraph perimeter ratios from an edge's port attachment or explicit side, signaling loss for unresolvable ports. */
export function PortOrSideToMxRatios(
    node: DiagramNode | undefined,
    portId: string | undefined,
    side: DiagramSide | undefined,
): { Ratios?: { X: number; Y: number }; PortLost: boolean } {
    if (portId) {
        const port = node?.Ports.find((p) => DiagramIdsEqual(p.ID, portId));
        if (port && port.Side !== 'auto') {
            const r = RoundFormatPx(Math.max(0, Math.min(1, port.OffsetRatio ?? 0.5)));
            if (port.Side === 'left') return { Ratios: { X: 0, Y: r }, PortLost: false };
            if (port.Side === 'right') return { Ratios: { X: 1, Y: r }, PortLost: false };
            if (port.Side === 'top') return { Ratios: { X: r, Y: 0 }, PortLost: false };
            if (port.Side === 'bottom') return { Ratios: { X: r, Y: 1 }, PortLost: false };
        }
        return { Ratios: SideToMxRatios(side), PortLost: true };
    }
    return { Ratios: SideToMxRatios(side), PortLost: false };
}
