/**
 * Pure schema-grouped grid layout for the ERD canvas.
 *
 * Given an array of `ERDNode`s and layout options, this function returns:
 *   - laid-out nodes (x, y, width, height, visibleFields, hasMore)
 *   - edges with orthogonal 3-segment paths
 *   - schema bands (background rectangles per schema)
 *   - total canvas dimensions
 *
 * No Angular, no D3, no side effects — easily unit-tested.
 *
 * Ported from the Claude Design prototype's `layout.js`.  Semantics:
 *   - Entities grouped by schema (nulls go into a `"_"` synthetic schema).
 *   - Per-schema columns: ≤3 entities → 1 col, ≤8 → 2 cols, else 3 cols.
 *   - Band heights aligned to the tallest band for visual coherence.
 *   - Edge routing: exit source on nearer side → horizontal → enter target.
 *   - Self-reference: loop above the source card.
 */

import { NormalizeUUID } from '@memberjunction/global';
import type { DiagramDocument, DiagramRouteCache } from '@memberjunction/diagram-core';
import type { ERDCardinality, ERDNode, ERDField, ERDRouteDiagnostics } from '../interfaces/erd-types';
import { BuildNormalizedDeniedFieldsMap } from '../utils/entity-to-erd-adapter';
import { MeasureErdCardFields, RouteErdLayoutWithDiagramCore } from './diagram-erd';

// ──────────────────────────────────────────────────────────────────────────
// Public types
// ──────────────────────────────────────────────────────────────────────────

export interface LaidOutNode extends ERDNode {
    x: number;
    y: number;
    width: number;
    height: number;
    /** Fields rendered on the card (subset of `fields` based on expansion + keys-only mode). */
    visibleFields: ERDField[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** True when the node has more fields than `visibleFields` shows. */
    hasMore: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface LaidOutEdge {
    id: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    sourceId: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    targetId: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Source Y coordinate (row of the source field in the card). */
    sourceY: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Polyline points for the edge, screen coordinates. */
    points: Array<[number, number]>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** True when source === target. */
    selfReference: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** True when the edge exits right of the source (vs. left). */
    goingRight: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** The source field that owns the FK. */
    sourceField: ERDField;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Rounded orthogonal SVG path produced by `@memberjunction/diagram-core`. */
    pathD?: string;  // case-violation-ok-legacy-back-compat: matches LaidOutEdge camelCase contract
    /** Source endpoint crow's-foot cardinality. */
    sourceCardinality?: ERDCardinality;  // case-violation-ok-legacy-back-compat: matches LaidOutEdge camelCase contract
    /** Target endpoint crow's-foot cardinality. */
    targetCardinality?: ERDCardinality;  // case-violation-ok-legacy-back-compat: matches LaidOutEdge camelCase contract
    /** Unobstructed label center point from `@memberjunction/diagram-core`. */
    labelPoint?: { x: number; y: number };  // case-violation-ok-legacy-back-compat: matches LaidOutEdge camelCase contract
    /** True when obstacle clearance was geometrically impossible. */
    degraded?: boolean;  // case-violation-ok-legacy-back-compat: matches LaidOutEdge camelCase contract
    /** True when routing fell back to a perimeter/channel highway candidate. */
    usedFallback?: boolean;  // case-violation-ok-legacy-back-compat: matches LaidOutEdge camelCase contract
    /** True when the edge label pill overlaps an obstacle or sibling label. */
    labelOverlapsObstacle?: boolean;  // case-violation-ok-legacy-back-compat: matches LaidOutEdge camelCase contract
}

export interface LaidOutBand {
    schemaName: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    x: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    y: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    width: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    height: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

export interface ErdLayout {
    nodes: LaidOutNode[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    edges: LaidOutEdge[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    bands: LaidOutBand[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    totalWidth: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    totalHeight: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Separate routing diagnostics (degraded, fallback, label overlap counts). */
    routeDiagnostics?: ERDRouteDiagnostics;  // case-violation-ok-legacy-back-compat: matches ErdLayout camelCase contract
    /** Canonical `@memberjunction/diagram-core` document snapshot for viewport, minimap, and exports. */
    diagramDocument?: DiagramDocument;  // case-violation-ok-legacy-back-compat: matches ErdLayout camelCase contract
}

export interface ErdLayoutOptions {
    /** Width of every node card. Default 220. */
    nodeWidth?: number;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
    /** Header row height. Default 36. */
    HeaderHeight?: number;
    /** Per-field row height. Default 22. */
    fieldHeight?: number;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
    /** Reserved footer height for the "+N more" toggle. Default 22. */
    MoreToggleHeight?: number;
    /** Horizontal gap between nodes in the same schema. Default 48. */
    NodeGapX?: number;
    /** Vertical gap between nodes in the same schema column. Default 30. */
    NodeGapY?: number;
    /** Gap between schema bands. Default 80. */
    SchemaGapX?: number;
    /** Inner horizontal padding inside a band. Default 28. */
    BandPadX?: number;
    /** Height reserved for the band title row. Default 56. */
    BandTitleHeight?: number;
    /** Bottom padding inside a band. Default 28. */
    BandPadBottom?: number;
    /** Outer canvas padding. Default 40. */
    CanvasPad?: number;
    /** Set of node IDs currently expanded to show all fields. */
    expandedNodeIds?: ReadonlySet<string>;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
    /**
     * When true, all fields are shown on each node regardless of PK/FK status —
     * "+N more" toggle is not drawn.  Default: false.
     */
    showAllFields?: boolean;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
    /** Order of schemas from left to right.  Inferred from nodes if not provided. */
    SchemaOrder?: ReadonlyArray<string>;
    /** Optional incremental spatial route cache reused across expand/collapse & drag updates. */
    RouteCache?: DiagramRouteCache;
    /** Optional map of Entity ID -> denied field names omitted for FLS-restricted viewers. */
    DeniedFieldsByEntityId?: ReadonlyMap<string, ReadonlySet<string>>;
    /** Draw crow's-foot cardinality markers on adapted diagram edges. Default: true */
    CrowsFoot?: boolean;
}

// ──────────────────────────────────────────────────────────────────────────
// Implementation
// ──────────────────────────────────────────────────────────────────────────

const DEFAULT_SCHEMA = '_';

/**
 * Compute a schema-grouped grid layout for the given nodes.  Pure function.
 */
export function ComputeErdLayout(nodes: ERDNode[], options: ErdLayoutOptions = {}): ErdLayout {
    const nodeW = options.nodeWidth ?? 220;
    const headerH = options.HeaderHeight ?? 36;
    const fieldH = options.fieldHeight ?? 22;
    const moreH = options.MoreToggleHeight ?? 22;
    const gapX = options.NodeGapX ?? 48;
    const gapY = options.NodeGapY ?? 30;
    const schemaGap = options.SchemaGapX ?? 80;
    const bandPadX = options.BandPadX ?? 28;
    const bandTitleH = options.BandTitleHeight ?? 56;
    const bandPadBottom = options.BandPadBottom ?? 28;
    const canvasPad = options.CanvasPad ?? 40;
    const expandedIds = options.expandedNodeIds ?? new Set<string>();
    const expandedNormalized = new Set<string>(Array.from(expandedIds, (id) => NormalizeUUID(id)));
    const normalizedDenied = BuildNormalizedDeniedFieldsMap(options.DeniedFieldsByEntityId);
    const showAll = options.showAllFields ?? false;

    // 1. Group by schema.
    const bySchema = new Map<string, ERDNode[]>();
    for (const n of nodes) {
        const s = n.schemaName || DEFAULT_SCHEMA;
        const list = bySchema.get(s);
        if (list) list.push(n);
        else bySchema.set(s, [n]);
    }

    // 2. Determine schema order.
    const schemas = options.SchemaOrder?.slice() ?? [...bySchema.keys()].sort();
    for (const [s] of bySchema) {
        if (!schemas.includes(s)) schemas.push(s);
    }

    // 3. Sort entities inside each schema alphabetically by name.
    for (const list of bySchema.values()) {
        list.sort((a, b) => a.name.localeCompare(b.name));
    }

    // 4. Lay out nodes within each band.
    const laidOutNodes: LaidOutNode[] = [];
    const bands: LaidOutBand[] = [];
    let curX = canvasPad;
    let maxBandH = 0;

    for (const schema of schemas) {
        const list = bySchema.get(schema) ?? [];
        if (list.length === 0) continue;

        const cols = colsFor(list.length);
        const bandW = bandPadX * 2 + cols * nodeW + (cols - 1) * gapX;

        // Column-major placement: column i gets every `cols`-th entry.
        const colLists: ERDNode[][] = Array.from({ length: cols }, () => []);
        list.forEach((ent, i) => colLists[i % cols].push(ent));

        const bandStartX = curX + bandPadX;
        const bandStartY = canvasPad + bandTitleH;

        const colHeights: number[] = [];

        colLists.forEach((col, colIdx) => {
            let y = 0;
            for (const ent of col) {
                const normId = NormalizeUUID(ent.id);
                const expanded = expandedIds.has(ent.id) || expandedNormalized.has(normId) || showAll;
                const denied = normalizedDenied.get(normId);
                const { AuthorizedFields, VisibleFields, HasMore, Height } = MeasureErdCardFields(
                    ent,
                    expanded,
                    showAll,
                    headerH,
                    fieldH,
                    moreH,
                    denied,
                );
                laidOutNodes.push({
                    ...ent,
                    fields: AuthorizedFields,
                    x: bandStartX + colIdx * (nodeW + gapX),
                    y: bandStartY + y,
                    width: nodeW,
                    height: Height,
                    visibleFields: VisibleFields,
                    hasMore: HasMore,
                });
                y += Height + gapY;
            }
            colHeights.push(y - gapY);
        });

        const bandH = Math.max(...colHeights, 100) + bandTitleH + bandPadBottom;
        bands.push({ schemaName: schema, x: curX, y: canvasPad, width: bandW, height: bandH });
        maxBandH = Math.max(maxBandH, bandH);
        curX += bandW + schemaGap;
    }

    // 5. Align all band heights to the tallest.
    for (const b of bands) b.height = maxBandH;

    const totalWidth = Math.max(curX - schemaGap + canvasPad, canvasPad * 2);
    const totalHeight = canvasPad + maxBandH + canvasPad;

    // 6. Build obstacle-avoiding orthogonal FK edges via @memberjunction/diagram-core.
    const routed = RouteErdLayoutWithDiagramCore(laidOutNodes, bands, {
        HeaderHeight: headerH,
        FieldHeight: fieldH,
        MoreToggleHeight: moreH,
        BandHeaderHeight: Math.max(24, bandTitleH - 14),
        RouteCache: options.RouteCache,
        DeniedFieldsByEntityId: normalizedDenied,
        CrowsFoot: options.CrowsFoot ?? true,
    });

    return {
        nodes: laidOutNodes,
        edges: routed.Edges,
        bands,
        totalWidth,
        totalHeight,
        routeDiagnostics: routed.Diagnostics,
        diagramDocument: routed.Document,
    };
}

/** @deprecated Use {@link ComputeErdLayout}. */
export function computeErdLayout(nodes: ERDNode[], options: ErdLayoutOptions = {}): ErdLayout {
    return ComputeErdLayout(nodes, options);
}

/**
 * Column count for a schema band.  Targets a roughly square aspect ratio,
 * capped at 12 columns so cards remain recognizable when the user zooms
 * out to see the whole band.  A single schema with hundreds of entities
 * would otherwise produce an unreadable vertical strip.
 */
function colsFor(count: number): number {
    if (count <= 3) return 1;
    if (count <= 8) return 2;
    if (count <= 20) return 3;
    if (count <= 40) return 4;
    if (count <= 75) return 6;
    if (count <= 120) return 8;
    if (count <= 200) return 10;
    return 12;
}

/** Convert a polyline to an SVG path string. */
export function PointsToPath(points: ReadonlyArray<readonly [number, number]>): string {
    if (!points || points.length === 0) return '';
    let d = `M${points[0][0]} ${points[0][1]}`;
    for (let i = 1; i < points.length; i++) d += ` L${points[i][0]} ${points[i][1]}`;
    return d;
}

/** @deprecated Use {@link PointsToPath}. */
export function pointsToPath(points: ReadonlyArray<readonly [number, number]>): string {
    return PointsToPath(points);
}

/**
 * Return the set of node IDs one hop from the given node (inclusive).
 * Used for focus and hover highlight modes.
 */
export function GetNeighbors(nodes: ReadonlyArray<ERDNode>, id: string): Set<string> {
    const result = new Set<string>([id]);
    for (const n of nodes) {
        for (const f of n.fields) {
            if (!f.relatedNodeId) continue;
            if (n.id === id || f.relatedNodeId === id) {
                result.add(n.id);
                result.add(f.relatedNodeId);
            }
        }
    }
    return result;
}

/** @deprecated Use {@link GetNeighbors}. */
export function getNeighbors(nodes: ReadonlyArray<ERDNode>, id: string): Set<string> {
    return GetNeighbors(nodes, id);
}
