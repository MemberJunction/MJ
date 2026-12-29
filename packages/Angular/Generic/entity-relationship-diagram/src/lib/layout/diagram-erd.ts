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
    type DiagramNode,
    type DiagramObstacleRect,
    type DiagramPoint,
    type DiagramPort,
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
 * Derives crow's-foot source and target cardinality from field optionality and relationship type.
 */
export function ResolveErdCardinality(
    sourceField: ERDField,
    relationshipType?: ERDLink['relationshipType'],
): { SourceCardinality: ERDCardinality; TargetCardinality: ERDCardinality } {
    const isNullable = sourceField.allowsNull === true;
    if (relationshipType === 'one-to-one') {
        return {
            SourceCardinality: isNullable ? 'zero-or-one' : 'one',
            TargetCardinality: isNullable ? 'zero-or-one' : 'one',
        };
    }
    if (relationshipType === 'many-to-many') {
        return { SourceCardinality: 'zero-or-many', TargetCardinality: 'zero-or-many' };
    }
    return {
        SourceCardinality: isNullable ? 'zero-or-many' : 'one-or-many',
        TargetCardinality: isNullable ? 'zero-or-one' : 'one',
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
            Subtitle: node.schemaName,
            Description: node.description,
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
        EstimateLabelSize: (lbl) => ({
            Width: lbl ? Math.max(24, Math.round(lbl.length * 6.5 + 10)) : 0,
            Height: 18,
        }),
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
