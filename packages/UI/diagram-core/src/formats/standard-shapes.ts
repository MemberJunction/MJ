/**
 * Standard Import (`.lucid`) shape, endpoint, style, and safety validation helpers (§3.2).
 */
import type { DiagramEdgeLineStyle, DiagramEdgeRouting, DiagramMarkerKind, DiagramShapeKind, DiagramSide } from '../types.js';
import { FailFormat, SanitizeImportedColor } from './contract.js';

const EXTERNAL_ASSET_RE = /^(?:https?:|\/\/|file:|javascript:|vbscript:|data:)/i;

const STANDARD_TO_KIND: Record<string, DiagramShapeKind> = {
    rectangle: 'process', process: 'process', block: 'process', decision: 'decision', diamond: 'decision',
    terminator: 'start-end', startend: 'start-end', 'start-end': 'start-end', oval: 'start-end', circle: 'start-end',
    database: 'database', cylinder: 'database', datastore: 'database', predefinedprocess: 'subprocess', subprocess: 'subprocess',
    data: 'data', parallelogram: 'data', document: 'document', actor: 'actor', person: 'actor',
    manualoperation: 'manual-operation', trapezoid: 'manual-operation', note: 'note', stickynote: 'sticky', sticky: 'sticky',
    callout: 'callout', swimlane: 'swimlane', container: 'group', group: 'group', table: 'table', entity: 'table',
    lifeline: 'lifeline', pagelink: 'page-reference', offpagereference: 'page-reference', 'page-reference': 'page-reference', text: 'custom',
};

const KIND_TO_STANDARD: Partial<Record<DiagramShapeKind, string>> = {
    decision: 'decision', 'start-end': 'terminator', database: 'database', subprocess: 'predefinedProcess',
    data: 'data', document: 'document', actor: 'actor', 'manual-operation': 'manualOperation', note: 'note',
    sticky: 'stickyNote', callout: 'callout', swimlane: 'swimlane', group: 'container', table: 'table',
    lifeline: 'lifeline', 'page-reference': 'offPageReference',
};

const STANDARD_TO_MARKER: Record<string, DiagramMarkerKind> = {
    '': 'none', none: 'none', openarrow: 'open-arrow', 'open-arrow': 'open-arrow', diamond: 'diamond',
    filleddiamond: 'diamond', opendiamond: 'open-diamond', hollowdiamond: 'open-diamond', circle: 'circle',
    dot: 'circle', crowfoot: 'crow-foot', many: 'crow-foot', one: 'one', zeroorone: 'zero-or-one',
    oneormany: 'one-or-many', zeroormany: 'zero-or-many',
};

const MARKER_TO_STANDARD: Partial<Record<DiagramMarkerKind, string>> = {
    none: 'none', 'open-arrow': 'openArrow', diamond: 'diamond', 'open-diamond': 'openDiamond', circle: 'circle',
    'crow-foot': 'crowFoot', one: 'one', 'zero-or-one': 'zeroOrOne', 'one-or-many': 'oneOrMany', 'zero-or-many': 'zeroOrMany',
};

export function MapStandardShapeTypeToKind(rawType: string): { Kind: DiagramShapeKind; Unsupported: boolean } {
    const key = rawType.trim().toLowerCase();
    return Object.hasOwn(STANDARD_TO_KIND, key) ? { Kind: STANDARD_TO_KIND[key]!, Unsupported: false } : { Kind: 'process', Unsupported: true };
}

export function MapKindToStandardShapeType(kind: DiagramShapeKind): string {
    return KIND_TO_STANDARD[kind] ?? 'process';
}

export function MapStandardEndpointMarker(raw: string | undefined): DiagramMarkerKind {
    const key = (raw ?? '').trim().toLowerCase();
    return Object.hasOwn(STANDARD_TO_MARKER, key) ? STANDARD_TO_MARKER[key]! : 'arrow';
}

export function MapMarkerToStandardEndpoint(marker: DiagramMarkerKind | undefined): string {
    return !marker ? 'none' : MARKER_TO_STANDARD[marker] ?? 'arrow';
}

export function MapStandardStrokeStyle(raw: string | undefined): DiagramEdgeLineStyle {
    const v = (raw ?? '').trim().toLowerCase();
    return v === 'dashed' ? 'dashed' : v === 'dotted' ? 'dotted' : 'solid';
}

export function MapStandardLineRouting(raw: string | undefined): DiagramEdgeRouting {
    const v = (raw ?? '').trim().toLowerCase();
    return v === 'curved' ? 'curved' : v === 'straight' ? 'straight' : 'orthogonal';
}

export function InferStandardEndpointSide(pos: { x?: unknown; y?: unknown } | undefined): DiagramSide | undefined {
    if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number' || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return undefined;
    const cx = Math.max(0, Math.min(1, pos.x)), cy = Math.max(0, Math.min(1, pos.y));
    const m = Math.min(cx, 1 - cx, cy, 1 - cy);
    return m === cx ? 'left' : m === 1 - cx ? 'right' : m === cy ? 'top' : 'bottom';
}

export function SideToStandardPosition(side: DiagramSide | undefined): { x: number; y: number } {
    const map: Partial<Record<DiagramSide, { x: number; y: number }>> = {
        left: { x: 0, y: 0.5 }, right: { x: 1, y: 0.5 }, top: { x: 0.5, y: 0 }, bottom: { x: 0.5, y: 1 },
    };
    return (side && map[side]) ?? { x: 0.5, y: 0.5 };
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
