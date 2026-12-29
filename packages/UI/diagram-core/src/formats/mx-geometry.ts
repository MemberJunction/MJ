/**
 * Typed mxGraph style parser/serializer and shape/marker mappings for `.drawio` (§3.2).
 */
import { DiagramIdsEqual } from '../ids.js';
import type { DiagramCardinality, DiagramEdgeLineStyle, DiagramEdgeRouting, DiagramMarkerKind, DiagramNode, DiagramShapeKind, DiagramSide } from '../types.js';
import { RoundFormatPx, SanitizeImportedColor } from './contract.js';

export interface MxCellStyle {
    BaseShape?: string; Shape?: string; Rounded: boolean; Dashed: boolean; Dotted: boolean; Curved: boolean; Html: boolean;
    FillColor?: string; StrokeColor?: string; StrokeWidth?: number; StartArrow?: string; EndArrow?: string; EdgeStyle?: string;
    ExitX?: number; ExitY?: number; EntryX?: number; EntryY?: number; Swimlane: boolean; Group: boolean; TextOnly: boolean; EdgeLabel: boolean;
}

export function ParseMxStyle(raw: string | undefined): MxCellStyle {
    const r: MxCellStyle = { Rounded: false, Dashed: false, Dotted: false, Curved: false, Html: false, Swimlane: false, Group: false, TextOnly: false, EdgeLabel: false };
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
        else if (k === 'rounded') r.Rounded = flag();
        else if (k === 'dashed') r.Dashed = flag();
        else if (k === 'dashPattern' && /^1\s+[1-4]$|^2\s+[2-4]$/.test(v)) r.Dotted = true;
        else if (k === 'curved') r.Curved = flag();
        else if (k === 'html') r.Html = flag();
        else if (k === 'fillColor') r.FillColor = SanitizeImportedColor(v);
        else if (k === 'strokeColor') r.StrokeColor = SanitizeImportedColor(v);
        else if (k === 'strokeWidth') { const n = num(); if (n && n > 0) r.StrokeWidth = n; }
        else if (k === 'startArrow') r.StartArrow = v;
        else if (k === 'endArrow') r.EndArrow = v;
        else if (k === 'edgeStyle') r.EdgeStyle = v;
        else if (k === 'exitX') r.ExitX = num();
        else if (k === 'exitY') r.ExitY = num();
        else if (k === 'entryX') r.EntryX = num();
        else if (k === 'entryY') r.EntryY = num();
    }
    return r;
}

export function MapMxStyleToShapeKind(style: MxCellStyle): DiagramShapeKind {
    const t = (style.Shape || style.BaseShape || '').toLowerCase();
    if (t === 'rhombus' || t.includes('decision')) return 'decision';
    if (t === 'ellipse' || t.includes('terminator') || t.includes('start') || t.includes('stadium')) return 'start-end';
    if (t.includes('cylinder') || t.includes('database') || t.includes('datastore')) return 'database';
    if (t === 'process' || t.includes('subprocess')) return 'subprocess';
    if (t === 'parallelogram' || t.includes('data')) return 'data';
    if (t.includes('document')) return 'document';
    if (t === 'umlactor' || t === 'actor') return 'actor';
    if (t === 'trapezoid' || t.includes('manual')) return 'manual-operation';
    if (t === 'note') return 'note';
    if (t === 'callout') return 'callout';
    if (t === 'umllifeline' || t === 'lifeline') return 'lifeline';
    if (t === 'table' || t === 'partialrectangle') return 'table';
    if (t === 'offpageconnector' || t === 'page-reference') return 'page-reference';
    if (style.Swimlane) return 'swimlane';
    if (style.Group) return 'group';
    return 'process';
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
    none: { Marker: 'none' }, classic: { Marker: 'arrow' }, classicThin: { Marker: 'arrow' }, block: { Marker: 'arrow' },
    blockThin: { Marker: 'arrow' }, open: { Marker: 'open-arrow' }, openThin: { Marker: 'open-arrow' },
    diamond: { Marker: 'diamond' }, diamondThin: { Marker: 'diamond' }, oval: { Marker: 'circle' },
    ERone: { Marker: 'one', Cardinality: 'one' }, ERmandOne: { Marker: 'one', Cardinality: 'one' },
    ERzeroToOne: { Marker: 'zero-or-one', Cardinality: 'zero-or-one' },
    ERoneToMany: { Marker: 'one-or-many', Cardinality: 'one-or-many' },
    ERzeroToMany: { Marker: 'zero-or-many', Cardinality: 'zero-or-many' }, ERmany: { Marker: 'crow-foot' },
};

export function MapMxArrowToMarker(raw: string | undefined): { Marker?: DiagramMarkerKind; Cardinality?: DiagramCardinality } {
    return !raw ? {} : MX_ARROW_MAP[raw] ?? { Marker: 'arrow' };
}

const MARKER_TO_MX: Partial<Record<DiagramMarkerKind, string>> = {
    none: 'none', 'open-arrow': 'open', diamond: 'diamond', 'open-diamond': 'diamond', circle: 'oval',
    one: 'ERmandOne', 'zero-or-one': 'ERzeroToOne', 'one-or-many': 'ERoneToMany', 'zero-or-many': 'ERzeroToMany', 'crow-foot': 'ERmany',
};

export function MapMarkerToMxArrow(marker: DiagramMarkerKind | undefined, cardinality?: DiagramCardinality): string {
    return MARKER_TO_MX[cardinality ?? marker ?? 'none'] ?? 'classic';
}

export function MapMxEdgeRouting(style: MxCellStyle): { Routing: DiagramEdgeRouting; LineStyle: DiagramEdgeLineStyle } {
    const Routing: DiagramEdgeRouting = style.Curved ? 'curved' : style.EdgeStyle === 'none' || style.EdgeStyle === 'straight' ? 'straight' : 'orthogonal';
    return { Routing, LineStyle: style.Dotted ? 'dotted' : style.Dashed ? 'dashed' : 'solid' };
}

export function InferMxSideFromRatios(x: number | undefined, y: number | undefined): DiagramSide | undefined {
    if (x === undefined || y === undefined) return undefined;
    const cx = Math.max(0, Math.min(1, x)), cy = Math.max(0, Math.min(1, y));
    const m = Math.min(cx, 1 - cx, cy, 1 - cy);
    if (m >= 0.45) return undefined;
    return m === cx ? 'left' : m === 1 - cx ? 'right' : m === cy ? 'top' : 'bottom';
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
