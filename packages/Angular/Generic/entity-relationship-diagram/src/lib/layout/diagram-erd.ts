/**
 * Pure adapter mapping rich ERD table cards, authorized fields, schema bands, and FK
 * relationships onto `@memberjunction/diagram-core` documents, row-aligned ports,
 * obstructing SQL schema headers, crow's-foot cardinality markers, and corridor-indexed
 * A* orthogonal routing (§5.5).
 */
import { NormalizeUUID } from '@memberjunction/global';
import {
    CanonicalDiagramKey,
    ComputeDiagramRoutes,
    DiagramIdMap,
    DiagramIdSet,
    DiagramIdsEqual,
    DiagramRouteCache,
    DIAGRAM_SCHEMA_VERSION,
    type DiagramCardinality,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramInflatedBox,
    type DiagramNode,
    type DiagramObstacleRect,
    type DiagramPoint,
    type DiagramPort,
    type DiagramRect,
    type DiagramRouteResult,
} from '@memberjunction/diagram-core';
import type { ERDCardinality, ERDField, ERDLink, ERDNode, ERDRouteDiagnostics } from '../interfaces/erd-types';
import type { LaidOutBand, LaidOutEdge, LaidOutNode } from './compute-erd-layout';
import { BuildNormalizedDeniedFieldsMap, FilterAuthorizedERDFields } from '../utils/entity-to-erd-adapter';

/** Default ERD card header row height (px). */
export const DEFAULT_ERD_HEADER_HEIGHT_PX = 36; // Matches erd-diagram card header strip height.
/** Default ERD field row height (px). */
export const DEFAULT_ERD_FIELD_HEIGHT_PX = 22; // Matches erd-diagram foreignObject field row height.
/** Default ERD "+N more fields" footer height (px). */
export const DEFAULT_ERD_MORE_HEIGHT_PX = 22; // Matches erd-diagram collapsed fields footer toggle.
/** Default SQL schema band header exclusion height (px). */
const DEFAULT_SCHEMA_HEADER_EXCLUSION_PX = 42; // Covers uppercase schema title inside band top padding.
/** Vertical padding below the last field row inside an ERD card (px). */
const CARD_BODY_BASE_PADDING_PX = 8; // Matches compute-erd-layout card vertical padding.
/** Extra bottom margin on expanded cards without "+N more" toggle (px). */
const CARD_EXPANDED_FOOTER_PAD_PX = 4; // Matches compute-erd-layout expanded card bottom pad.
/** Default orthogonal corner rounding radius (px) for ERD FK connectors. */
const DEFAULT_ERD_CORNER_RADIUS_PX = 8; // Crisp orthogonal elbows suited to dense table grids.
/** Default port exit stub length (px) clearing crow's-foot cardinality glyphs. */
const DEFAULT_ERD_STUB_OFFSET_PX = 18; // Leaves room for 14-16px crow's-foot start/end markers.
/** Default sibling obstacle clearance (px) between FK lines and table cards. */
const DEFAULT_ERD_CLEARANCE_PX = 12; // Fits cleanly inside 48px inter-column / 30px inter-row gutters.
/** Minimum normalized port offset ratio avoiding exact card corner overlap. */
const MIN_PORT_OFFSET_RATIO = 0.05; // Keeps ports cleanly inside vertical card edges.
/** Maximum normalized port offset ratio avoiding exact card corner overlap. */
const MAX_PORT_OFFSET_RATIO = 0.95; // Keeps ports cleanly inside vertical card edges.
/** Estimated monospace character advance (px) for 11px ERD FK edge labels. */
export const ERD_LABEL_CHAR_WIDTH_PX = 6.8; // Matches 11px monospace font advance in Chromium & SVG exports.
/** Horizontal padding (px) added inside ERD FK edge label pills. */
export const ERD_LABEL_PADDING_X_PX = 12; // 6px left + 6px right breathing room inside pill border.
/** Pill height (px) for ERD FK edge labels. */
export const ERD_LABEL_PILL_HEIGHT_PX = 18; // Fits 11px monospace text with 3.5px top/bottom padding.
/** Minimum clear horizontal span (px) required to show a truncated resting FK label pill. */
const MIN_TRUNCATED_ERD_LABEL_WIDTH_PX = 64; // Fits >= 6 characters plus ellipsis without unreadable micro-stubs.
/** Clearance margin (px) maintained around cards, headers, terminal markers, and sibling labels. */
const MIN_ERD_LABEL_MARGIN_PX = 4; // Keeps resting FK pills visibly clear of adjacent boxes and crow's-foot glyphs.
/** Half-thickness (px) of crow's-foot terminal marker stub exclusion zone for FK labels. */
const ERD_MARKER_HALF_THICKNESS_PX = 8; // Covers half of 10-14px crow's-foot marker height plus breathing room.

/** Measured pill layout for a single ERD FK edge label. */
export interface ErdEdgeLabelPlacement {
    X: number;
    Y: number;
    Width: number;
    Height: number;
    Text: string;
    FullText: string;
    Truncated: boolean;
    Hovered: boolean;
}

/**
 * Estimates consistent ERD edge label pill dimensions shared by routing, canvas rendering,
 * and SVG/PNG exports.
 */
export function EstimateErdLabelSize(label: string | undefined): { Width: number; Height: number } {
    if (!label) return { Width: 0, Height: ERD_LABEL_PILL_HEIGHT_PX };
    return {
        Width: Math.max(24, Math.ceil(label.length * ERD_LABEL_CHAR_WIDTH_PX + ERD_LABEL_PADDING_X_PX)),
        Height: ERD_LABEL_PILL_HEIGHT_PX,
    };
}

/** Options controlling ERD -> DiagramDocument adaptation and orthogonal routing. */
export interface ErdDiagramAdapterOptions {
    HeaderHeight?: number;
    FieldHeight?: number;
    MoreToggleHeight?: number;
    BandHeaderHeight?: number;
    RouteCache?: DiagramRouteCache;
    Title?: string;
    DeniedFieldsByEntityId?: ReadonlyMap<string, ReadonlySet<string>>;
    ShowRelationshipLabels?: boolean;
    CrowsFoot?: boolean;
    Direction?: 'horizontal' | 'vertical';
    /** Optional subset of edge IDs to route incrementally while reusing cached results for all other edges. */
    OnlyEdgeIDs?: DiagramIdSet;
}

/** Result returned by `RouteErdLayoutWithDiagramCore`. */
export interface ErdRoutedDiagramResult {
    Document: DiagramDocument;
    Edges: LaidOutEdge[];
    Routes: DiagramIdMap<DiagramRouteResult>;
    HeaderObstacles: DiagramObstacleRect[];
    Diagnostics: ERDRouteDiagnostics;
}

/**
 * Computes authorized visible fields and exact card height for an ERD table node.
 */
export function MeasureErdCardFields(
    node: ERDNode,
    expanded: boolean,
    showAll: boolean,
    headerH: number = DEFAULT_ERD_HEADER_HEIGHT_PX,
    fieldH: number = DEFAULT_ERD_FIELD_HEIGHT_PX,
    moreH: number = DEFAULT_ERD_MORE_HEIGHT_PX,
    deniedFieldNames?: ReadonlySet<string>,
): { AuthorizedFields: ERDField[]; VisibleFields: ERDField[]; HasMore: boolean; Height: number } {
    const authorizedFields = FilterAuthorizedERDFields(node.fields, deniedFieldNames);
    const visibleFields = expanded || showAll
        ? authorizedFields
        : authorizedFields.filter((f) => f.isPrimaryKey || Boolean(f.relatedNodeId));
    const hasMore = !expanded && !showAll && authorizedFields.length > visibleFields.length;
    const rowCount = Math.max(visibleFields.length, 1);
    const height = headerH + rowCount * fieldH + CARD_BODY_BASE_PADDING_PX + (hasMore ? moreH : CARD_EXPANDED_FOOTER_PAD_PX);
    return { AuthorizedFields: authorizedFields, VisibleFields: visibleFields, HasMore: hasMore, Height: height };
}

/**
 * Derives crow's-foot source (child FK) and target (parent PK) cardinality from FK column
 * nullability and relationship type.
 *
 * `NOT NULL` on a child FK column guarantees every child row references exactly one parent
 * (`TargetCardinality: 'one'`), whereas a nullable FK allows zero or one parent (`'zero-or-one'`).
 * Neither constraint requires a parent row to have at least one child, so the child (source)
 * side defaults to optional (`'zero-or-many'`, or `'zero-or-one'` for one-to-one) unless a true
 * minimum-child constraint is known.
 */
export function ResolveErdCardinality(
    sourceField: ERDField,
    relationshipType?: ERDLink['relationshipType'],
): { SourceCardinality: ERDCardinality; TargetCardinality: ERDCardinality } {
    const isNullable = sourceField.allowsNull === true;
    const targetCardinality: ERDCardinality = isNullable ? 'zero-or-one' : 'one';
    if (relationshipType === 'one-to-one') {
        return {
            SourceCardinality: 'zero-or-one',
            TargetCardinality: targetCardinality,
        };
    }
    if (relationshipType === 'many-to-many') {
        return { SourceCardinality: 'zero-or-many', TargetCardinality: 'zero-or-many' };
    }
    return {
        SourceCardinality: 'zero-or-many',
        TargetCardinality: targetCardinality,
    };
}

/**
 * Builds stable row-aligned left/right ports for visible fields plus a collapsed-row
 * aggregate port and header anchor port for self-links and hidden fields.
 */
export function BuildErdNodePorts(
    node: LaidOutNode,
    headerH: number = DEFAULT_ERD_HEADER_HEIGHT_PX,
    fieldH: number = DEFAULT_ERD_FIELD_HEIGHT_PX,
): DiagramPort[] {
    const ports: DiagramPort[] = [];
    const safeH = Math.max(1, node.height);
    const clampRatio = (yOffset: number): number =>
        Math.max(MIN_PORT_OFFSET_RATIO, Math.min(MAX_PORT_OFFSET_RATIO, Math.round((yOffset / safeH) * 10000) / 10000));

    // Top-center port for clean self-referencing loopback entry above the card header
    ports.push({
        ID: `${node.id}:self-top`,
        Direction: 'input',
        Side: 'top',
        OffsetRatio: 0.5,
        Multiple: true,
        Category: 'self-loop',
    });

    // Header fallback ports when a node has zero PK/visible target rows
    const headerCenterRatio = clampRatio(headerH * 0.5);
    ports.push(
        { ID: `${node.id}:hdr-left`, Direction: 'both', Side: 'left', OffsetRatio: headerCenterRatio, Multiple: true, Category: 'header' },
        { ID: `${node.id}:hdr-right`, Direction: 'both', Side: 'right', OffsetRatio: headerCenterRatio, Multiple: true, Category: 'header' },
    );

    for (let i = 0; i < node.visibleFields.length; i++) {
        const field = node.visibleFields[i]!;
        if (field.isAuthorized === false) continue;
        const rowCenterOffset = headerH + i * fieldH + fieldH * 0.5;
        const ratio = clampRatio(rowCenterOffset);
        const fKey = fieldPortKey(field);
        ports.push(
            {
                ID: `${node.id}:f:${fKey}:left`,
                Direction: 'both',
                Side: 'left',
                OffsetRatio: ratio,
                Multiple: true,
                Label: field.name,
                Category: field.isPrimaryKey ? 'pk' : field.relatedNodeId ? 'fk' : 'column',
            },
            {
                ID: `${node.id}:f:${fKey}:right`,
                Direction: 'both',
                Side: 'right',
                OffsetRatio: ratio,
                Multiple: true,
                Label: field.name,
                Category: field.isPrimaryKey ? 'pk' : field.relatedNodeId ? 'fk' : 'column',
            },
        );
    }

    // Aggregate port for fields hidden behind the "+N more fields" collapse toggle
    const hiddenAnchorY = node.hasMore
        ? headerH + node.visibleFields.length * fieldH + CARD_BODY_BASE_PADDING_PX + 7
        : safeH * 0.5;
    const hiddenRatio = clampRatio(hiddenAnchorY);
    ports.push(
        { ID: `${node.id}:hidden:left`, Direction: 'both', Side: 'left', OffsetRatio: hiddenRatio, Multiple: true, Category: 'collapsed-aggregate' },
        { ID: `${node.id}:hidden:right`, Direction: 'both', Side: 'right', OffsetRatio: hiddenRatio, Multiple: true, Category: 'collapsed-aggregate' },
    );

    return ports;
}

/**
 * Converts SQL schema bands into obstructing `'header'` rectangles so orthogonal FK
 * connectors never cut through schema band labels.
 */
export function BuildErdHeaderObstacles(
    bands: readonly LaidOutBand[],
    bandHeaderHeight: number = DEFAULT_SCHEMA_HEADER_EXCLUSION_PX,
): DiagramObstacleRect[] {
    const rects: DiagramObstacleRect[] = [];
    for (const band of bands) {
        if (band.width <= 0 || band.height <= 0) continue;
        rects.push({
            ID: `header:schema:${band.schemaName}`,
            Kind: 'header',
            X: band.x,
            Y: band.y,
            Width: band.width,
            Height: Math.min(band.height, Math.max(20, bandHeaderHeight)),
        });
    }
    return rects;
}

/**
 * Adapts laid-out ERD table cards and schema bands into a canonical `DiagramDocument`
 * with ER semantic metadata (omitting all unauthorized fields).
 */
export function BuildErdDiagramDocument(
    nodes: readonly LaidOutNode[],
    bands: readonly LaidOutBand[],
    options: ErdDiagramAdapterOptions = {},
): DiagramDocument {
    const headerH = options.HeaderHeight ?? DEFAULT_ERD_HEADER_HEIGHT_PX;
    const fieldH = options.FieldHeight ?? DEFAULT_ERD_FIELD_HEIGHT_PX;
    const bandHeaderH = options.BandHeaderHeight ?? DEFAULT_SCHEMA_HEADER_EXCLUSION_PX;
    const pageId = 'erd-page-1';
    const layerId = 'erd-layer-1';

    const groupIdBySchema = new Map<string, string>();
    const groups: DiagramGroup[] = bands.map((band) => {
        const gid = `schema:${band.schemaName}`;
        groupIdBySchema.set(band.schemaName, gid);
        return {
            ID: gid,
            PageID: pageId,
            LayerID: layerId,
            Kind: 'group',
            Label: band.schemaName,
            Position: { X: band.x, Y: band.y },
            Size: { Width: band.width, Height: band.height },
            HeaderHeight: bandHeaderH,
        };
    });

    const normalizedDenied = BuildNormalizedDeniedFieldsMap(options.DeniedFieldsByEntityId);
    const nodeById = new DiagramIdMap<LaidOutNode>();
    const erEntities: Record<string, { Name: string; Type: string; PK?: boolean; FK?: boolean }[]> = {};
    const diagramNodes: DiagramNode[] = [];

    for (const node of nodes) {
        nodeById.Set(node.id, node);
        const denied = normalizedDenied.get(NormalizeUUID(node.id));
        const authorizedFields = FilterAuthorizedERDFields(node.fields, denied);
        const visibleAuthorized = FilterAuthorizedERDFields(node.visibleFields, denied);
        const sanitizedNode: LaidOutNode = {
            ...node,
            fields: authorizedFields,
            visibleFields: visibleAuthorized,
        };
        const schemaKey = node.schemaName || '_';
        const groupId = groupIdBySchema.get(schemaKey) ?? null;
        const pkCount = authorizedFields.filter((f) => f.isPrimaryKey).length;
        const fkCount = authorizedFields.filter((f) => Boolean(f.relatedNodeId)).length;

        erEntities[CanonicalDiagramKey(node.id)] = visibleAuthorized.map((f) => ({
            Name: f.name,
            Type: f.type || 'string',
            ...(f.isPrimaryKey ? { PK: true } : {}),
            ...(f.relatedNodeId ? { FK: true } : {}),
        }));

        diagramNodes.push({
            ID: node.id,
            PageID: pageId,
            LayerID: layerId,
            Kind: 'table',
            Type: 'Entity',
            Label: node.name,
            ...(typeof node.schemaName === 'string' && node.schemaName.length > 0 ? { Subtitle: node.schemaName } : {}),
            ...(typeof node.description === 'string' && node.description.length > 0 ? { Description: node.description } : {}),
            GroupID: groupId,
            Position: { X: node.x, Y: node.y },
            Size: { Width: node.width, Height: node.height },
            Ports: BuildErdNodePorts(sanitizedNode, headerH, fieldH),
            Badges: [
                ...(pkCount > 0 ? [{ Label: 'PK', Value: String(pkCount), Tone: 'warning' as const }] : []),
                ...(fkCount > 0 ? [{ Label: 'FK', Value: String(fkCount), Tone: 'brand' as const }] : []),
            ],
        });
    }

    const edges: DiagramEdge[] = [];
    const showCrowsFoot = options.CrowsFoot ?? true;

    for (const src of nodes) {
        const srcDenied = normalizedDenied.get(NormalizeUUID(src.id));
        const srcAuthorized = FilterAuthorizedERDFields(src.fields, srcDenied);
        const srcVisible = FilterAuthorizedERDFields(src.visibleFields, srcDenied);

        for (const f of srcAuthorized) {
            if (!f.relatedNodeId) continue;
            const tgt = nodeById.Get(f.relatedNodeId);
            if (!tgt) continue;
            const tgtDenied = normalizedDenied.get(NormalizeUUID(tgt.id));
            const tgtVisible = FilterAuthorizedERDFields(tgt.visibleFields, tgtDenied);

            const isSelf = DiagramIdsEqual(src.id, tgt.id);
            const goingRight = isSelf ? true : (tgt.x + tgt.width / 2) >= (src.x + src.width / 2);
            const srcSide: 'left' | 'right' = goingRight ? 'right' : 'left';
            const tgtSide: 'left' | 'right' = goingRight ? 'left' : 'right';

            const srcVisibleMatch = srcVisible.find((vf) => vf.name === f.name);
            const srcPortId = srcVisibleMatch
                ? `${src.id}:f:${fieldPortKey(srcVisibleMatch)}:${srcSide}`
                : `${src.id}:hidden:${srcSide}`;

            const tgtPortId = resolveTargetPortId(tgt, tgtVisible, f.relatedFieldName, tgtSide, isSelf);
            const { SourceCardinality, TargetCardinality } = ResolveErdCardinality(f);
            const edgeId = `${src.id}--${f.name}--${tgt.id}`;

            edges.push({
                ID: edgeId,
                PageID: pageId,
                LayerID: layerId,
                SourceNodeID: src.id,
                SourcePortID: srcPortId,
                SourceSide: srcSide,
                TargetNodeID: tgt.id,
                TargetPortID: tgtPortId,
                TargetSide: isSelf ? 'top' : tgtSide,
                Label: f.name,
                Routing: 'orthogonal',
                LineStyle: f.allowsNull ? 'dashed' : 'solid',
                SourceCardinality,
                TargetCardinality,
                StartMarker: showCrowsFoot ? SourceCardinality : 'none',
                EndMarker: showCrowsFoot ? TargetCardinality : 'arrow',
            });
        }
    }

    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: 'mj-erd-diagram',
        Title: options.Title ?? 'Entity Relationship Diagram',
        Direction: options.Direction ?? 'horizontal',
        DefaultRouting: 'orthogonal',
        Pages: [{ ID: pageId, Name: 'ERD', Order: 0 }],
        Layers: [{ ID: layerId, PageID: pageId, Name: 'Entities', Order: 0, Visible: true, Locked: false }],
        Groups: groups,
        Nodes: diagramNodes,
        Edges: edges,
        SemanticModel: { Kind: 'er', Entities: erEntities },
    };
}

/**
 * Routes all ERD foreign-key connectors using `@memberjunction/diagram-core`'s corridor-indexed
 * A* orthogonal router, honoring table cards, SQL schema header exclusions, row-aligned ports,
 * collapsed-row aggregate ports, self-link loopbacks, and incremental route caching.
 */
export function RouteErdLayoutWithDiagramCore(
    nodes: readonly LaidOutNode[],
    bands: readonly LaidOutBand[],
    options: ErdDiagramAdapterOptions = {},
): ErdRoutedDiagramResult {
    const headerH = options.HeaderHeight ?? DEFAULT_ERD_HEADER_HEIGHT_PX;
    const fieldH = options.FieldHeight ?? DEFAULT_ERD_FIELD_HEIGHT_PX;
    const bandHeaderH = options.BandHeaderHeight ?? DEFAULT_SCHEMA_HEADER_EXCLUSION_PX;

    const doc = BuildErdDiagramDocument(nodes, bands, options);
    const headerObstacles = BuildErdHeaderObstacles(bands, bandHeaderH);
    const routes = ComputeDiagramRoutes(doc, {
        Cache: options.RouteCache,
        HeaderObstacles: headerObstacles,
        IncludeGroupHeaderObstacles: false,
        OnlyEdgeIDs: options.OnlyEdgeIDs,
        Radius: DEFAULT_ERD_CORNER_RADIUS_PX,
        Offset: DEFAULT_ERD_STUB_OFFSET_PX,
        Clearance: DEFAULT_ERD_CLEARANCE_PX,
        EstimateLabelSize: EstimateErdLabelSize,
    });

    const nodeById = new DiagramIdMap<LaidOutNode>();
    for (const n of nodes) nodeById.Set(n.id, n);

    const edges: LaidOutEdge[] = [];
    let degradedCount = 0;
    let fallbackCount = 0;
    let labelOverlapCount = 0;

    for (const edge of doc.Edges) {
        const src = nodeById.Get(edge.SourceNodeID);
        const tgt = nodeById.Get(edge.TargetNodeID);
        const routed = routes.Get(edge.ID);
        if (!src || !tgt || !routed) continue;

        const sourceField = src.fields.find((f) => f.name === edge.Label && DiagramIdsEqual(f.relatedNodeId, tgt.id))
            ?? src.fields.find((f) => f.name === edge.Label);
        if (!sourceField) continue;

        const fieldIdx = src.visibleFields.findIndex((vf) => vf.name === sourceField.name);
        const sourceY = fieldIdx >= 0
            ? src.y + headerH + fieldIdx * fieldH + fieldH / 2
            : routed.Points[0]?.Y ?? (src.y + src.height / 2);

        const selfReference = DiagramIdsEqual(src.id, tgt.id);
        const goingRight = selfReference ? true : (tgt.x + tgt.width / 2) >= (src.x + src.width / 2);
        const tuplePoints: Array<[number, number]> = routed.Points.map((pt: DiagramPoint) => [pt.X, pt.Y]);

        if (routed.Degraded) degradedCount++;
        if (routed.UsedFallback) fallbackCount++;
        if (routed.LabelOverlapsObstacle) labelOverlapCount++;

        edges.push({
            id: edge.ID,
            sourceId: src.id,
            targetId: tgt.id,
            sourceY,
            points: tuplePoints,
            pathD: routed.PathD,
            selfReference,
            goingRight,
            sourceField,
            sourceCardinality: (routed.SourceCardinality ?? edge.SourceCardinality) as DiagramCardinality | undefined,
            targetCardinality: (routed.TargetCardinality ?? edge.TargetCardinality) as DiagramCardinality | undefined,
            labelPoint: { x: routed.LabelPoint.X, y: routed.LabelPoint.Y },
            degraded: routed.Degraded,
            usedFallback: routed.UsedFallback ?? false,
            labelOverlapsObstacle: routed.LabelOverlapsObstacle,
        });
    }

    return {
        Document: doc,
        Edges: edges,
        Routes: routes,
        HeaderObstacles: headerObstacles,
        Diagnostics: {
            TotalEdges: edges.length,
            DegradedCount: degradedCount,
            FallbackCount: fallbackCount,
            LabelOverlapCount: labelOverlapCount,
        },
    };
}

function fieldPortKey(field: ERDField): string {
    return (field.id || field.name).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function resolveTargetPortId(
    target: LaidOutNode,
    targetVisible: readonly ERDField[],
    relatedFieldName: string | undefined,
    side: 'left' | 'right',
    isSelf: boolean,
): string {
    if (isSelf) {
        return `${target.id}:self-top`;
    }
    const targetField = relatedFieldName
        ? targetVisible.find((f) => f.name.toLowerCase() === relatedFieldName.toLowerCase())
        : targetVisible.find((f) => f.isPrimaryKey);
    if (targetField) {
        return `${target.id}:f:${fieldPortKey(targetField)}:${side}`;
    }
    if (target.hasMore) {
        return `${target.id}:hidden:${side}`;
    }
    return `${target.id}:hdr-${side}`;
}

/**
 * Computes collision-free resting FK edge label placements guaranteed to stay clear of
 * every table card, SQL schema header, terminal cardinality marker stub, and sibling label.
 * Cramped labels are shifted/truncated into unobstructed horizontal spans when at least
 * `MIN_TRUNCATED_ERD_LABEL_WIDTH_PX` is free, or hidden at rest and revealed in full when
 * the user hovers or focuses that edge (`HoveredEdgeId`).
 */
export function ComputeErdEdgeLabels(
    edges: readonly LaidOutEdge[],
    nodes: readonly LaidOutNode[],
    bands: readonly LaidOutBand[],
    options?: { CrowsFoot?: boolean; HoveredEdgeId?: string | null },
): DiagramIdMap<ErdEdgeLabelPlacement> {
    const result = new DiagramIdMap<ErdEdgeLabelPlacement>();
    const crowsFoot = options?.CrowsFoot ?? true;
    const hoveredId = options?.HoveredEdgeId ?? null;
    const round2 = (n: number): number => Math.round(n * 100) / 100;

    const baseObstacles: DiagramInflatedBox[] = [];
    for (const n of nodes) {
        baseObstacles.push({
            Left: n.x - MIN_ERD_LABEL_MARGIN_PX,
            Right: n.x + n.width + MIN_ERD_LABEL_MARGIN_PX,
            Top: n.y - MIN_ERD_LABEL_MARGIN_PX,
            Bottom: n.y + n.height + MIN_ERD_LABEL_MARGIN_PX,
        });
    }
    for (const h of BuildErdHeaderObstacles(bands)) {
        baseObstacles.push({
            Left: h.X - MIN_ERD_LABEL_MARGIN_PX,
            Right: h.X + h.Width + MIN_ERD_LABEL_MARGIN_PX,
            Top: h.Y - MIN_ERD_LABEL_MARGIN_PX,
            Bottom: h.Y + h.Height + MIN_ERD_LABEL_MARGIN_PX,
        });
    }

    const placedLabelBoxes: DiagramInflatedBox[] = [];
    const pillH = ERD_LABEL_PILL_HEIGHT_PX;
    const halfH = pillH / 2;

    const rectHitsAny = (rect: DiagramRect, boxes: readonly DiagramInflatedBox[]): boolean => {
        const right = rect.X + rect.Width;
        const bottom = rect.Y + rect.Height;
        for (let i = 0; i < boxes.length; i++) {
            const b = boxes[i]!;
            if (right > b.Left && rect.X < b.Right && bottom > b.Top && rect.Y < b.Bottom) {
                return true;
            }
        }
        return false;
    };

    const makeStubBox = (tip: readonly [number, number], neighbor: readonly [number, number], len: number): DiagramInflatedBox | null => {
        const dx = neighbor[0] - tip[0];
        const dy = neighbor[1] - tip[1];
        const segLen = Math.hypot(dx, dy);
        if (segLen < 1) return null;
        const span = Math.min(len, segLen);
        const ux = dx / segLen;
        const uy = dy / segLen;
        const ex = tip[0] + ux * span;
        const ey = tip[1] + uy * span;
        const padX = (Math.abs(uy) > 0.5 ? ERD_MARKER_HALF_THICKNESS_PX : 0) + MIN_ERD_LABEL_MARGIN_PX;
        const padY = (Math.abs(ux) > 0.5 ? ERD_MARKER_HALF_THICKNESS_PX : 0) + MIN_ERD_LABEL_MARGIN_PX;
        return {
            Left: Math.min(tip[0], ex) - padX,
            Right: Math.max(tip[0], ex) + padX,
            Top: Math.min(tip[1], ey) - padY,
            Bottom: Math.max(tip[1], ey) + padY,
        };
    };

    const buildEdgeStubBoxes = (edge: LaidOutEdge): DiagramInflatedBox[] => {
        if (edge.points.length < 2) return [];
        const stubs: DiagramInflatedBox[] = [];
        const stubLen = crowsFoot ? DEFAULT_ERD_STUB_OFFSET_PX : 14;
        if (crowsFoot) {
            const startBox = makeStubBox(edge.points[0]!, edge.points[1]!, stubLen);
            if (startBox) stubs.push(startBox);
        }
        const endBox = makeStubBox(edge.points[edge.points.length - 1]!, edge.points[edge.points.length - 2]!, stubLen);
        if (endBox) stubs.push(endBox);
        return stubs;
    };

    for (const edge of edges) {
        if (edge.selfReference) continue;
        const fullText = edge.sourceField.name?.trim() ?? '';
        if (!fullText) continue;

        const fullSize = EstimateErdLabelSize(fullText);
        const isHovered = Boolean(hoveredId && DiagramIdsEqual(hoveredId, edge.id));
        const fallbackAnchor = resolveFallbackEdgeAnchor(edge);

        if (isHovered) {
            if (fallbackAnchor) {
                result.Set(edge.id, {
                    X: round2(fallbackAnchor.x),
                    Y: round2(fallbackAnchor.y),
                    Width: fullSize.Width,
                    Height: pillH,
                    Text: fullText,
                    FullText: fullText,
                    Truncated: false,
                    Hovered: true,
                });
            }
            continue;
        }

        const stubBoxes = buildEdgeStubBoxes(edge);

        // Fast path: router's anchor is already unobstructed and verified clear of cards, headers, marker stubs, & sibling labels
        if (!edge.labelOverlapsObstacle && fallbackAnchor) {
            const fullRect: DiagramRect = {
                X: fallbackAnchor.x - fullSize.Width / 2,
                Y: fallbackAnchor.y - halfH,
                Width: fullSize.Width,
                Height: pillH,
            };
            if (
                !rectHitsAny(fullRect, baseObstacles) &&
                !rectHitsAny(fullRect, stubBoxes) &&
                !rectHitsAny(fullRect, placedLabelBoxes)
            ) {
                result.Set(edge.id, {
                    X: round2(fallbackAnchor.x),
                    Y: round2(fallbackAnchor.y),
                    Width: fullSize.Width,
                    Height: pillH,
                    Text: fullText,
                    FullText: fullText,
                    Truncated: false,
                    Hovered: false,
                });
                placedLabelBoxes.push({
                    Left: fullRect.X - MIN_ERD_LABEL_MARGIN_PX,
                    Right: fullRect.X + fullRect.Width + MIN_ERD_LABEL_MARGIN_PX,
                    Top: fullRect.Y - MIN_ERD_LABEL_MARGIN_PX,
                    Bottom: fullRect.Y + fullRect.Height + MIN_ERD_LABEL_MARGIN_PX,
                });
                continue;
            }
        }

        // Fallback: search horizontal segments for the widest unobstructed interval clear of cards, headers, stubs & siblings
        const allBlockers: DiagramInflatedBox[] = [...baseObstacles, ...stubBoxes, ...placedLabelBoxes];
        let bestSpan: { Left: number; Right: number; Y: number; Width: number } | null = null;
        for (let i = 0; i < edge.points.length - 1; i++) {
            const [x1, y1] = edge.points[i]!;
            const [x2, y2] = edge.points[i + 1]!;
            if (Math.abs(y2 - y1) > 1) continue;
            const segMinX = Math.min(x1, x2);
            const segMaxX = Math.max(x1, x2);
            const leftPad = i > 0 ? MIN_ERD_LABEL_MARGIN_PX : 0;
            const rightPad = i < edge.points.length - 2 ? MIN_ERD_LABEL_MARGIN_PX : 0;
            const startX = segMinX + leftPad;
            const endX = segMaxX - rightPad;
            if (endX - startX < MIN_TRUNCATED_ERD_LABEL_WIDTH_PX) continue;

            const intervals = subtractHorizontalBlockers(startX, endX, y1 - halfH, y1 + halfH, allBlockers);
            for (const interval of intervals) {
                const width = interval.Right - interval.Left;
                if (width >= MIN_TRUNCATED_ERD_LABEL_WIDTH_PX && (!bestSpan || width > bestSpan.Width)) {
                    bestSpan = { Left: interval.Left, Right: interval.Right, Y: y1, Width: width };
                }
            }
        }

        if (!bestSpan) continue;

        let displayText = fullText;
        let pillWidth = fullSize.Width;
        let truncated = false;
        if (bestSpan.Width < fullSize.Width) {
            const maxChars = Math.floor((bestSpan.Width - ERD_LABEL_PADDING_X_PX) / ERD_LABEL_CHAR_WIDTH_PX);
            if (maxChars < 6) continue;
            displayText = `${fullText.slice(0, maxChars - 1)}…`;
            pillWidth = Math.min(bestSpan.Width, Math.ceil(displayText.length * ERD_LABEL_CHAR_WIDTH_PX + ERD_LABEL_PADDING_X_PX));
            truncated = true;
        }
        const centerX = round2((bestSpan.Left + bestSpan.Right) / 2);
        const centerY = round2(bestSpan.Y);
        result.Set(edge.id, {
            X: centerX,
            Y: centerY,
            Width: round2(pillWidth),
            Height: pillH,
            Text: displayText,
            FullText: fullText,
            Truncated: truncated,
            Hovered: false,
        });
        placedLabelBoxes.push({
            Left: centerX - pillWidth / 2 - MIN_ERD_LABEL_MARGIN_PX,
            Right: centerX + pillWidth / 2 + MIN_ERD_LABEL_MARGIN_PX,
            Top: centerY - halfH - MIN_ERD_LABEL_MARGIN_PX,
            Bottom: centerY + halfH + MIN_ERD_LABEL_MARGIN_PX,
        });
    }

    return result;
}

function resolveFallbackEdgeAnchor(edge: LaidOutEdge): { x: number; y: number } | null {
    if (edge.labelPoint && Number.isFinite(edge.labelPoint.x) && Number.isFinite(edge.labelPoint.y)) {
        return edge.labelPoint;
    }
    const pts = edge.points;
    if (pts.length < 2) return null;
    let bestIdx = 0;
    let bestLen = -1;
    for (let i = 0; i < pts.length - 1; i++) {
        const [x1, y1] = pts[i]!;
        const [x2, y2] = pts[i + 1]!;
        const len = Math.hypot(x2 - x1, y2 - y1) * (Math.abs(y2 - y1) < 1 ? 2 : 1);
        if (len > bestLen) {
            bestLen = len;
            bestIdx = i;
        }
    }
    const [ax, ay] = pts[bestIdx]!;
    const [bx, by] = pts[bestIdx + 1]!;
    return { x: (ax + bx) / 2, y: (ay + by) / 2 };
}

function subtractHorizontalBlockers(
    startX: number,
    endX: number,
    bandTop: number,
    bandBottom: number,
    blockers: readonly DiagramInflatedBox[],
): Array<{ Left: number; Right: number }> {
    let intervals: Array<{ Left: number; Right: number }> = [{ Left: startX, Right: endX }];
    for (let i = 0; i < blockers.length && intervals.length > 0; i++) {
        const b = blockers[i]!;
        if (b.Bottom <= bandTop || b.Top >= bandBottom) continue;
        if (b.Right <= startX || b.Left >= endX) continue;
        const next: Array<{ Left: number; Right: number }> = [];
        for (const iv of intervals) {
            if (b.Right <= iv.Left || b.Left >= iv.Right) {
                next.push(iv);
            } else {
                if (b.Left > iv.Left) next.push({ Left: iv.Left, Right: b.Left });
                if (b.Right < iv.Right) next.push({ Left: b.Right, Right: iv.Right });
            }
        }
        intervals = next;
    }
    return intervals;
}
