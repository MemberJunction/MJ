/**
 * Standard Import (`.lucid`) shape, endpoint, style, and safety validation helpers (§3.2).
 */
import { DiagramIdsEqual } from '../ids.js';
import type {
    DiagramCardinality, DiagramEdgeLineStyle, DiagramEdgeRouting, DiagramMarkerKind,
    DiagramNode, DiagramShapeKind, DiagramSide,
} from '../types.js';
import { FailFormat, RoundFormatPx, SanitizeImportedColor } from './contract.js';

const EXTERNAL_ASSET_RE = /^(?:https?:|\/\/|file:|javascript:|vbscript:|data:)/i;

const STANDARD_TO_KIND: Record<string, DiagramShapeKind> = {
    rectangle: 'process', process: 'process', block: 'process', decision: 'decision', diamond: 'decision',
    terminator: 'start-end', startend: 'start-end', 'start-end': 'start-end', oval: 'start-end', circle: 'start-end',
    database: 'database', cylinder: 'database', datastore: 'database', predefinedprocess: 'subprocess', subprocess: 'subprocess',
    data: 'data', parallelogram: 'data', document: 'document', actor: 'actor', person: 'actor',
    manualoperation: 'manual-operation', trapezoid: 'manual-operation', note: 'note', stickynote: 'sticky', sticky: 'sticky',
    callout: 'callout', swimlane: 'swimlane', container: 'group', group: 'group', table: 'table', entity: 'table',
    lifeline: 'lifeline', pagelink: 'page-reference', offpage: 'page-reference', offpagelink: 'page-reference',
    offpagereference: 'page-reference', 'page-reference': 'page-reference', text: 'custom',
};

const KIND_TO_STANDARD: Partial<Record<DiagramShapeKind, string>> = {
    decision: 'decision', 'start-end': 'terminator', database: 'database', subprocess: 'predefinedProcess',
    data: 'data', document: 'document', actor: 'actor', 'manual-operation': 'manualOperation', note: 'note',
    sticky: 'stickyNote', callout: 'callout', swimlane: 'swimlane', group: 'container', table: 'table',
    lifeline: 'lifeline', 'page-reference': 'offPageLink',
};

const STANDARD_TO_ENDPOINT: Record<string, { Marker: DiagramMarkerKind; Cardinality?: DiagramCardinality }> = {
    '': { Marker: 'none' },
    none: { Marker: 'none' },
    arrow: { Marker: 'arrow' },
    openarrow: { Marker: 'open-arrow' },
    'open-arrow': { Marker: 'open-arrow' },
    hollowarrow: { Marker: 'open-triangle' },
    generalization: { Marker: 'open-triangle' },
    composition: { Marker: 'diamond' },
    diamond: { Marker: 'diamond' },
    filleddiamond: { Marker: 'diamond' },
    aggregation: { Marker: 'open-diamond' },
    opendiamond: { Marker: 'open-diamond' },
    hollowdiamond: { Marker: 'open-diamond' },
    closedcircle: { Marker: 'circle' },
    opencircle: { Marker: 'circle' },
    circle: { Marker: 'circle' },
    dot: { Marker: 'circle' },
    many: { Marker: 'crow-foot' },
    crowfoot: { Marker: 'crow-foot' },
    one: { Marker: 'one', Cardinality: 'one' },
    exactlyone: { Marker: 'one', Cardinality: 'one' },
    zeroorone: { Marker: 'zero-or-one', Cardinality: 'zero-or-one' },
    oneormore: { Marker: 'one-or-many', Cardinality: 'one-or-many' },
    oneormany: { Marker: 'one-or-many', Cardinality: 'one-or-many' },
    zeroormore: { Marker: 'zero-or-many', Cardinality: 'zero-or-many' },
    zeroormany: { Marker: 'zero-or-many', Cardinality: 'zero-or-many' },
};

const MARKER_TO_STANDARD: Partial<Record<DiagramMarkerKind, string>> = {
    none: 'none',
    arrow: 'arrow',
    'open-arrow': 'openArrow',
    'open-triangle': 'hollowArrow',
    triangle: 'hollowArrow',
    diamond: 'composition',
    'open-diamond': 'aggregation',
    circle: 'closedCircle',
    'crow-foot': 'many',
    one: 'exactlyOne',
    'zero-or-one': 'zeroOrOne',
    'one-or-many': 'oneOrMore',
    'zero-or-many': 'zeroOrMore',
};

export function MapStandardShapeTypeToKind(rawType: string): { Kind: DiagramShapeKind; Unsupported: boolean } {
    const key = rawType.trim().toLowerCase();
    return Object.hasOwn(STANDARD_TO_KIND, key) ? { Kind: STANDARD_TO_KIND[key]!, Unsupported: false } : { Kind: 'process', Unsupported: true };
}

export function MapKindToStandardShapeType(kind: DiagramShapeKind): string {
    return KIND_TO_STANDARD[kind] ?? 'process';
}

export function MapStandardEndpointStyle(
    raw: string | undefined,
    fallbackMarker: DiagramMarkerKind = 'arrow',
): { Marker: DiagramMarkerKind; Cardinality?: DiagramCardinality; Unsupported: boolean } {
    if (raw === undefined) return { Marker: fallbackMarker, Unsupported: false };
    const key = raw.trim().toLowerCase();
    if (Object.hasOwn(STANDARD_TO_ENDPOINT, key)) {
        const match = STANDARD_TO_ENDPOINT[key]!;
        return { Marker: match.Marker, ...(match.Cardinality ? { Cardinality: match.Cardinality } : {}), Unsupported: false };
    }
    return { Marker: 'arrow', Unsupported: true };
}

export function MapStandardEndpointMarker(raw: string | undefined): DiagramMarkerKind {
    return MapStandardEndpointStyle(raw, 'arrow').Marker;
}

export function MapMarkerToStandardEndpoint(marker: DiagramMarkerKind | undefined): string {
    return !marker ? 'none' : MARKER_TO_STANDARD[marker] ?? 'arrow';
}

/** Returns true when a marker kind cannot be distinguished losslessly in Standard Import endpoint styles. */
export function IsStandardMarkerLossy(marker: DiagramMarkerKind | undefined): boolean {
    return marker === 'triangle';
}

export function MapStandardStrokeStyle(raw: string | undefined): DiagramEdgeLineStyle {
    const v = (raw ?? '').trim().toLowerCase();
    return v === 'dashed' ? 'dashed' : v === 'dotted' ? 'dotted' : 'solid';
}

export function MapStandardLineRouting(raw: string | undefined): DiagramEdgeRouting {
    const v = (raw ?? '').trim().toLowerCase();
    return v === 'curved' ? 'curved' : v === 'straight' ? 'straight' : 'orthogonal';
}

export function MapRoutingToStandardLineType(routing: DiagramEdgeRouting | undefined): 'straight' | 'elbow' | 'curved' {
    return routing === 'straight' ? 'straight' : routing === 'curved' ? 'curved' : 'elbow';
}

export interface ResolvedStandardEndpoint {
    Side?: DiagramSide;
    OffsetRatio?: number;
    OffPerimeter?: boolean;
    Interior?: boolean;
}

const SI_INTERIOR_MARGIN = 0.45; // Perimeter margin threshold distinguishing interior ratios from edge sides
const SI_PERIMETER_SNAP_TOLERANCE = 0.05; // Distance tolerance within which a coordinate is considered on a shape perimeter

/** Resolves Standard Import relative endpoint `{ x, y }` into side and exact perimeter offset ratio. */
export function ResolveStandardEndpointAttachment(pos: { x?: unknown; y?: unknown } | undefined): ResolvedStandardEndpoint {
    if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number' || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return {};
    const cx = Math.max(0, Math.min(1, pos.x)), cy = Math.max(0, Math.min(1, pos.y));
    const dLeft = cx, dRight = 1 - cx, dTop = cy, dBottom = 1 - cy;
    const m = Math.min(dLeft, dRight, dTop, dBottom);
    if (m >= SI_INTERIOR_MARGIN) return { Interior: true };
    if (m === dLeft) return { Side: 'left', OffsetRatio: RoundFormatPx(cy), ...(dLeft > SI_PERIMETER_SNAP_TOLERANCE ? { OffPerimeter: true } : {}) };
    if (m === dRight) return { Side: 'right', OffsetRatio: RoundFormatPx(cy), ...(dRight > SI_PERIMETER_SNAP_TOLERANCE ? { OffPerimeter: true } : {}) };
    if (m === dTop) return { Side: 'top', OffsetRatio: RoundFormatPx(cx), ...(dTop > SI_PERIMETER_SNAP_TOLERANCE ? { OffPerimeter: true } : {}) };
    return { Side: 'bottom', OffsetRatio: RoundFormatPx(cx), ...(dBottom > SI_PERIMETER_SNAP_TOLERANCE ? { OffPerimeter: true } : {}) };
}

export function InferStandardEndpointSide(pos: { x?: unknown; y?: unknown } | undefined): DiagramSide | undefined {
    return ResolveStandardEndpointAttachment(pos).Side;
}

export function SideToStandardPosition(side: DiagramSide | undefined): { x: number; y: number } | undefined {
    const map: Partial<Record<DiagramSide, { x: number; y: number }>> = {
        left: { x: 0, y: 0.5 }, right: { x: 1, y: 0.5 }, top: { x: 0.5, y: 0 }, bottom: { x: 0.5, y: 1 },
    };
    return side ? map[side] : undefined;
}

/** Derives Standard Import relative position from a port attachment or explicit side, signaling loss for unresolvable ports. */
export function PortOrSideToStandardPosition(
    node: DiagramNode | undefined,
    portId: string | undefined,
    side: DiagramSide | undefined,
): { Position?: { x: number; y: number }; PortLost: boolean } {
    if (portId) {
        const port = node?.Ports.find((p) => DiagramIdsEqual(p.ID, portId));
        if (port && port.Side !== 'auto') {
            const r = RoundFormatPx(Math.max(0, Math.min(1, port.OffsetRatio ?? 0.5)));
            if (port.Side === 'left') return { Position: { x: 0, y: r }, PortLost: false };
            if (port.Side === 'right') return { Position: { x: 1, y: r }, PortLost: false };
            if (port.Side === 'top') return { Position: { x: r, y: 0 }, PortLost: false };
            if (port.Side === 'bottom') return { Position: { x: r, y: 1 }, PortLost: false };
        }
        return { Position: SideToStandardPosition(side), PortLost: true };
    }
    return { Position: SideToStandardPosition(side), PortLost: false };
}

export function AssertNoExternalAssetUrl(raw: unknown, fieldPath: string): void {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (trimmed && (EXTERNAL_ASSET_RE.test(trimmed) || trimmed.includes('..') || trimmed.includes('\0'))) {
        FailFormat('LUCID_EXTERNAL_ASSET_REJECTED', `External or unsafe asset reference rejected at '${fieldPath}'.`, 'lucid');
    }
}

export function ExtractStandardStyleColor(styleObj: Record<string, unknown> | undefined, key: 'stroke' | 'fill'): string | undefined {
    if (!styleObj) return undefined;
    const sec = styleObj[key];
    if (typeof sec === 'string') return SanitizeImportedColor(sec);
    if (typeof sec === 'object' && sec !== null && !Array.isArray(sec)) {
        const color = (sec as Record<string, unknown>).color;
        if (typeof color === 'string') return SanitizeImportedColor(color);
    }
    return undefined;
}
