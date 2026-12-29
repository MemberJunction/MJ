/**
 * Pure L0 Editable ERD conversion, field signature hashing, crow-foot cardinality
 * derivation, row port synthesis, and collision-free incremental placement engine.
 *
 * Guarantees:
 * - Zero movement or resize of ANY existing node, zone, annotation, or manual edge.
 * - Deterministic ordering by schema, descending placed FK neighbors, then ordinal canonical ID.
 * - Bounded grid-ring search with zone overflow and fixed-page `no-space` reporting.
 */
import { CanonicalDiagramKey, CreateDiagramId, DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import type {
    ErdCaptureNodeInput,
    ErdCaptureScopeInput,
    ErdEntityBinding,
    ErdFieldDescriptor,
    ErdForeignKey,
    ErdLayoutResult,
    ErdPlacement,
    ErdZonePlacement,
} from './erd-live-types.js';
import {
    DIAGRAM_SCHEMA_VERSION,
    type DiagramCardinality,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramMarkerKind,
    type DiagramNode,
    type DiagramPlacement,
    type DiagramPoint,
    type DiagramPort,
    type DiagramRect,
    type DiagramSize,
} from './types.js';

/** Default ERD card width (px) when host capture omits a measured size. */
export const DEFAULT_ERD_CARD_WIDTH_PX = 248; // standard legible ERD table card width for field + SQL type
/** Default ERD card header height (px) above the first field row. */
export const DEFAULT_ERD_HEADER_HEIGHT_PX = 58; // title + schema subtitle + row count header band
/** Default height (px) per field row inside an ERD table card. */
export const DEFAULT_ERD_ROW_HEIGHT_PX = 24; // single field row height matching canvas port alignment
/** Default bottom padding (px) inside an ERD table card. */
export const DEFAULT_ERD_CARD_BOTTOM_PAD_PX = 10; // breathing room beneath the final field row
/** Default padding (px) between an ERD zone border and interior cards. */
export const DEFAULT_ERD_ZONE_PADDING_PX = 24; // inner margin inside shaded schema zones
/** Default header band height (px) reserved at the top of a schema zone. */
export const DEFAULT_ERD_ZONE_HEADER_PX = 40; // header height kept obstacle-free inside schema zones
/** Default grid cell step (px) for incremental ring search when doc.GridSize is unset. */
export const DEFAULT_ERD_SEARCH_GRID_PX = 24; // aligned to standard 24px diagram grid snapping
/** Default half-thickness (px) around protected manual edge segments during collision checks. */
const MANUAL_EDGE_CORRIDOR_HALF_WIDTH_PX = 12; // prevents new cards from covering authored manual wires
/** Default minimum clearance (px) enforced when caller passes a smaller value. */
const MIN_ERD_CLEARANCE_PX = 8; // minimum visual gap between adjacent cards and zones

/** Derived crow-foot cardinality metadata for an authorized ERD foreign key. */
export interface ErdDerivedCardinality {
    SourceCardinality: DiagramCardinality;
    TargetCardinality: DiagramCardinality;
    StartMarker: DiagramMarkerKind;
    EndMarker: DiagramMarkerKind;
    SelfLoop: boolean;
    Notation: '1:1' | '0..1:1' | '1:N' | '0..1:N';
}

/**
 * Computes a deterministic, presentation-independent signature hash over an entity's
 * authorized fields (FieldID, Name, Type, Ordinal, Nullable, PrimaryKey).
 * Excludes timestamps, aliases, visibility flags, and presentation metadata.
 */
export function ComputeErdFieldSignatureHash(fields: readonly ErdFieldDescriptor[]): string {
    const normalized = [...fields]
        .map((f) => ({
            id: CanonicalDiagramKey(f.FieldID),
            name: f.Name.trim(),
            type: f.Type.trim().toLowerCase(),
            ordinal: f.Ordinal,
            nullable: f.Nullable ? 1 : 0,
            pk: f.PrimaryKey ? 1 : 0,
        }))
        .sort((a, b) => compareOrdinal(a.id, b.id) || a.ordinal - b.ordinal || compareOrdinal(a.name, b.name));

    const payload = normalized
        .map((f) => `${f.id}|${f.name}|${f.type}|${f.ordinal}|${f.nullable}|${f.pk}`)
        .join('\n');
    return computeDualFnvHex(payload);
}

/**
 * Computes a deterministic hash across a selected subset of ERD entity bindings and
 * their incident foreign keys for optimistic concurrency checks in `ApplyErdSchemaRefresh`.
 */
export function ComputeErdBaselineHash(
    entities: readonly Pick<ErdEntityBinding, 'EntityID' | 'FieldSignatureHash'>[],
    foreignKeys: readonly ErdForeignKey[],
): string {
    const entityParts = [...entities]
        .map((e) => `${CanonicalDiagramKey(e.EntityID)}:${e.FieldSignatureHash}`)
        .sort(compareOrdinal);
    const fkParts = [...foreignKeys]
        .map(canonicalizeForeignKeySignature)
        .sort(compareOrdinal);
    return computeDualFnvHex(`E\n${entityParts.join('\n')}\nFK\n${fkParts.join('\n')}`);
}

/**
 * Computes a canonical order-independent signature string for an `ErdForeignKey`
 * using stable FieldIDs (never positional indices).
 */
export function CanonicalizeErdForeignKey(fk: ErdForeignKey): string {
    return canonicalizeForeignKeySignature(fk);
}

/**
 * Derives crow-foot endpoint cardinality markers from trusted foreign key metadata.
 * Parent end (source) is the referenced key; child end (target) holds the FK column(s).
 */
export function DeriveErdCardinality(fk: ErdForeignKey): ErdDerivedCardinality {
    const selfLoop = DiagramIdsEqual(fk.ChildEntityID, fk.ParentEntityID);
    const sourceCardinality: DiagramCardinality = fk.Optional ? 'zero-or-one' : 'one';
    const targetCardinality: DiagramCardinality = fk.Unique ? 'zero-or-one' : 'zero-or-many';
    const notation: ErdDerivedCardinality['Notation'] = fk.Unique
        ? fk.Optional
            ? '0..1:1'
            : '1:1'
        : fk.Optional
          ? '0..1:N'
          : '1:N';

    return {
        SourceCardinality: sourceCardinality,
        TargetCardinality: targetCardinality,
        StartMarker: sourceCardinality,
        EndMarker: targetCardinality,
        SelfLoop: selfLoop,
        Notation: notation,
    };
}

/** Returns the deterministic aggregate port ID used for collapsed or hidden ERD rows. */
export function GetErdAggregatePortId(entityId: string, side: 'left' | 'right' = 'left'): string {
    return `${CanonicalDiagramKey(entityId)}:erd-agg:${side}`;
}

/** Returns the deterministic row port ID keyed by stable FieldID. */
export function GetErdFieldPortId(entityId: string, fieldId: string, side: 'left' | 'right'): string {
    return `${CanonicalDiagramKey(entityId)}:field:${CanonicalDiagramKey(fieldId)}:${side}`;
}

/** Computes visible fields after applying FieldSelection and per-field overrides. */
export function ResolveVisibleErdFields(binding: ErdEntityBinding): ErdFieldDescriptor[] {
    const visibleNameSet = new Set(binding.VisibleFieldNames.map((n) => n.trim().toLowerCase()));
    const entries = binding.Fields.map((field) => {
        const override = binding.FieldOverrides[field.FieldID] ?? binding.FieldOverrides[CanonicalDiagramKey(field.FieldID)];
        const isExplicitlyVisible = override?.Visible;
        const included =
            isExplicitlyVisible !== undefined
                ? isExplicitlyVisible
                : binding.FieldSelection === 'all'
                  ? true
                  : visibleNameSet.has(field.Name.trim().toLowerCase());
        const sortOrder = override?.Order ?? field.Ordinal;
        return { field, included, sortOrder };
    });

    return entries
        .filter((e) => e.included)
        .sort((a, b) => a.sortOrder - b.sortOrder || compareOrdinal(CanonicalDiagramKey(a.field.FieldID), CanonicalDiagramKey(b.field.FieldID)))
        .map((e) => e.field);
}

/** Computes the recommended height (px) for an ERD table card given its visible row count. */
export function EstimateErdCardHeight(visibleFieldCount: number, collapsed = false): number {
    if (collapsed) {
        return DEFAULT_ERD_HEADER_HEIGHT_PX + DEFAULT_ERD_CARD_BOTTOM_PAD_PX;
    }
    const rows = Math.max(1, visibleFieldCount);
    return DEFAULT_ERD_HEADER_HEIGHT_PX + rows * DEFAULT_ERD_ROW_HEIGHT_PX + DEFAULT_ERD_CARD_BOTTOM_PAD_PX;
}

/**
 * Synthesizes stable left/right field ports keyed by FieldID plus aggregate ports
 * for collapsed/hidden rows.
 */
export function BuildErdNodePorts(
    binding: ErdEntityBinding,
    nodeHeight: number,
    collapsed = false,
): DiagramPort[] {
    const safeHeight = Math.max(DEFAULT_ERD_HEADER_HEIGHT_PX + DEFAULT_ERD_ROW_HEIGHT_PX, nodeHeight);
    const ports: DiagramPort[] = [
        {
            ID: GetErdAggregatePortId(binding.EntityID, 'left'),
            Direction: 'both',
            Side: 'left',
            OffsetRatio: Math.min(0.4, (DEFAULT_ERD_HEADER_HEIGHT_PX * 0.5) / safeHeight),
            Multiple: true,
            Label: 'Aggregate (Left)',
            Category: 'erd-aggregate',
        },
        {
            ID: GetErdAggregatePortId(binding.EntityID, 'right'),
            Direction: 'both',
            Side: 'right',
            OffsetRatio: Math.min(0.4, (DEFAULT_ERD_HEADER_HEIGHT_PX * 0.5) / safeHeight),
            Multiple: true,
            Label: 'Aggregate (Right)',
            Category: 'erd-aggregate',
        },
    ];

    if (collapsed) {
        return ports;
    }

    const visibleFields = ResolveVisibleErdFields(binding);
    visibleFields.forEach((field, index) => {
        const rowCenterY = DEFAULT_ERD_HEADER_HEIGHT_PX + (index + 0.5) * DEFAULT_ERD_ROW_HEIGHT_PX;
        const offsetRatio = clampUnit(rowCenterY / safeHeight);
        ports.push(
            {
                ID: GetErdFieldPortId(binding.EntityID, field.FieldID, 'left'),
                Direction: 'both',
                Side: 'left',
                OffsetRatio: offsetRatio,
                Multiple: true,
                Label: field.Name,
                Category: 'erd-field',
            },
            {
                ID: GetErdFieldPortId(binding.EntityID, field.FieldID, 'right'),
                Direction: 'both',
                Side: 'right',
                OffsetRatio: offsetRatio,
                Multiple: true,
                Label: field.Name,
                Category: 'erd-field',
            },
        );
    });
    return ports;
}

/**
 * Converts a captured authorized ERD scope from EntityAdmin / DatabaseDesigner /
 * Entity Form / `<mj-erd-composite>` into an independent canonical v2 `DiagramDocument`.
 */
export function BuildErdDiagramDocumentFromCapture(capture: ErdCaptureScopeInput): DiagramDocument {
    const pageId = 'page_erd_1';
    const layerId = 'layer_erd_main';
    const groups: DiagramGroup[] = [];
    const schemaGroupIdByName = new Map<string, string>();

    for (const zone of capture.SchemaZones ?? []) {
        const schemaKey = zone.SchemaName.trim().toLowerCase();
        const groupId = `zone_schema_${sanitizeSlug(zone.SchemaName)}`;
        schemaGroupIdByName.set(schemaKey, groupId);
        groups.push({
            ID: groupId,
            Kind: 'group',
            Label: zone.Label ?? zone.SchemaName,
            Subtitle: zone.SchemaName,
            SchemaName: zone.SchemaName,
            PageID: pageId,
            LayerID: layerId,
            Position: { X: zone.Position.X, Y: zone.Position.Y },
            Size: { Width: zone.Size.Width, Height: zone.Size.Height },
            AccentColor: zone.AccentColor,
            Padding: DEFAULT_ERD_ZONE_PADDING_PX,
            HeaderHeight: DEFAULT_ERD_ZONE_HEADER_PX,
        });
    }

    const nodes: DiagramNode[] = [];
    const nodeByEntity = new DiagramIdMap<DiagramNode>();
    const schemaPositions = computeSchemaBandedFallbackPositions(capture.Nodes);

    for (let i = 0; i < capture.Nodes.length; i++) {
        const rawNode = capture.Nodes[i]!;
        const fallbackPos = schemaPositions.get(CanonicalDiagramKey(rawNode.EntityID)) ?? {
            X: 48 + (i % 3) * 320,
            Y: 96 + Math.floor(i / 3) * 260,
        };
        const node = buildErdNodeFromCapture(rawNode, capture.CapturedAt, pageId, layerId, schemaGroupIdByName, fallbackPos);
        nodes.push(node);
        nodeByEntity.Set(rawNode.EntityID, node);
    }

    ensureMissingSchemaGroups(nodes, groups, schemaGroupIdByName, pageId, layerId);
    const edges = buildInducedSchemaEdges(capture.ForeignKeys, nodeByEntity, pageId, layerId);

    return {
        SchemaVersion: DIAGRAM_SCHEMA_VERSION,
        ID: capture.DocumentID ?? CreateDiagramId('erd'),
        Title: capture.Title.trim() || 'Editable ERD',
        Description: capture.Description,
        Direction: 'horizontal',
        DefaultRouting: 'orthogonal',
        GridSize: DEFAULT_ERD_SEARCH_GRID_PX,
        Preset: 'erd',
        Pages: [{ ID: pageId, Name: 'ERD', Order: 0 }],
        Layers: [{ ID: layerId, PageID: pageId, Name: 'Schema', Order: 0, Visible: true, Locked: false }],
        Annotations: [],
        InitialViewport: capture.InitialViewport,
        Nodes: nodes,
        Edges: edges,
        Groups: groups,
        Metadata: capture.SourceOrigin ? { SourceOrigin: capture.SourceOrigin } : undefined,
    };
}

/**
 * Pure-L0 incremental placement engine for adding new ERD entity cards onto an existing
 * diagram page without moving or resizing ANY existing node, zone, annotation, or manual wire.
 */
export function ComputeIncrementalErdLayout(
    doc: DiagramDocument,
    target: DiagramPlacement,
    additions: readonly { Binding: ErdEntityBinding; Size: DiagramSize }[],
    links: readonly ErdForeignKey[],
    clearance: number,
    maxRings: number,
): ErdLayoutResult {
    if (additions.length === 0) {
        return { Kind: 'placed', Cards: [], NewZones: [], RerouteEdgeIDs: [] };
    }

    const safeClearance = Math.max(MIN_ERD_CLEARANCE_PX, Number.isFinite(clearance) ? clearance : MIN_ERD_CLEARANCE_PX);
    const safeMaxRings = Math.max(1, Math.floor(Number.isFinite(maxRings) ? maxRings : 1));
    const gridStep = Math.max(8, Math.round(doc.GridSize ?? DEFAULT_ERD_SEARCH_GRID_PX));
    const page = doc.Pages?.find((p) => DiagramIdsEqual(p.ID, target.PageID));
    const pageBounds = page?.Size ? { X: 0, Y: 0, Width: page.Size.Width, Height: page.Size.Height } : null;

    const context = buildPlacementContext(doc, target.PageID, safeClearance);
    const pending = deduplicateAdditions(additions, context.ExistingEntityIDs);
    const cards: ErdPlacement[] = [];
    const newZones: ErdZonePlacement[] = [];
    const placedRectsByEntity = cloneIdMap(context.ExistingEntityRects);
    const placedZoneBySchema = new Map<string, DiagramGroup>(context.UnlockedSchemaZones);

    while (pending.length > 0) {
        const nextIndex = pickNextAdditionIndex(pending, placedRectsByEntity, links);
        const item = pending.splice(nextIndex, 1)[0]!;
        const placed = placeSingleAddition(
            item,
            context,
            placedRectsByEntity,
            placedZoneBySchema,
            links,
            safeClearance,
            safeMaxRings,
            gridStep,
            pageBounds,
            newZones,
        );
        if (!placed) {
            return { Kind: 'no-space', EntityID: item.Binding.EntityID };
        }
        cards.push(placed.Placement);
        placedRectsByEntity.Set(item.Binding.EntityID, placed.Rect);
        context.Obstacles.push(inflateRect(placed.Rect, safeClearance));
    }

    const rerouteEdgeIDs = computeRerouteEdgeIDs(doc, target.PageID, cards, additions, links);
    return {
        Kind: 'placed',
        Cards: cards,
        NewZones: newZones,
        RerouteEdgeIDs: rerouteEdgeIDs,
    };
}

/** Deterministic edge ID for a schema-origin ERD foreign key. */
export function BuildSchemaEdgeId(fk: ErdForeignKey, pageId?: string): string {
    const relKey = CanonicalDiagramKey(fk.RelationshipID);
    return pageId ? `fk_${CanonicalDiagramKey(pageId)}_${relKey}` : `fk_${relKey}`;
}

/** Builds a single schema-origin `DiagramEdge` with row/aggregate ports and crow-foot markers. */
export function BuildSchemaEdgeFromForeignKey(
    fk: ErdForeignKey,
    parentNode: DiagramNode,
    childNode: DiagramNode,
    pageId: string,
    layerId: string,
): DiagramEdge {
    const card = DeriveErdCardinality(fk);
    const firstPair = fk.Pairs[0]!;
    const sourcePortId = resolvePreferredFieldPort(parentNode, firstPair.ParentFieldID, 'right');
    const targetPortId = resolvePreferredFieldPort(childNode, firstPair.ChildFieldID, card.SelfLoop ? 'right' : 'left');
    const childFieldName =
        childNode.ErdBinding?.Fields.find((f) => DiagramIdsEqual(f.FieldID, firstPair.ChildFieldID))?.Name ?? fk.Name;

    return {
        ID: BuildSchemaEdgeId(fk, pageId),
        SourceNodeID: parentNode.ID,
        SourcePortID: sourcePortId,
        SourceSide: 'right',
        TargetNodeID: childNode.ID,
        TargetPortID: targetPortId,
        TargetSide: card.SelfLoop ? 'right' : 'left',
        Label: fk.Name ?? childFieldName,
        Routing: 'orthogonal',
        LineStyle: 'solid',
        StartMarker: card.StartMarker,
        EndMarker: card.EndMarker,
        SourceCardinality: card.SourceCardinality,
        TargetCardinality: card.TargetCardinality,
        PageID: pageId,
        LayerID: layerId,
        Origin: 'schema',
        ForeignKey: fk,
    };
}

// ---------------------------------------------------------------------------
// Internal helpers (decomposed, zero mutation of caller inputs)
// ---------------------------------------------------------------------------

interface PlacementContext {
    Obstacles: DiagramRect[];
    UnrelatedZones: DiagramRect[];
    ExistingEntityIDs: DiagramIdSet;
    ExistingEntityRects: DiagramIdMap<DiagramRect>;
    UnlockedSchemaZones: Map<string, DiagramGroup>;
    ExistingGroupIDs: DiagramIdSet;
}

function buildPlacementContext(doc: DiagramDocument, pageId: string, clearance: number): PlacementContext {
    const obstacles: DiagramRect[] = [];
    const unrelatedZones: DiagramRect[] = [];
    const existingEntityIDs = new DiagramIdSet();
    const existingEntityRects = new DiagramIdMap<DiagramRect>();
    const unlockedSchemaZones = new Map<string, DiagramGroup>();
    const existingGroupIDs = new DiagramIdSet();
    const lockedLayerIds = new DiagramIdSet(
        (doc.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, pageId) && l.Locked).map((l) => l.ID),
    );

    const isOnPage = (elPageId?: string): boolean => !elPageId || DiagramIdsEqual(elPageId, pageId);

    for (const node of doc.Nodes) {
        if (!isOnPage(node.PageID)) continue;
        const rect: DiagramRect = {
            X: node.Position.X,
            Y: node.Position.Y,
            Width: node.Size.Width,
            Height: node.Size.Height,
        };
        obstacles.push(inflateRect(rect, clearance));
        if (node.ErdBinding) {
            existingEntityIDs.Add(node.ErdBinding.EntityID);
            existingEntityRects.Set(node.ErdBinding.EntityID, rect);
        }
    }

    for (const ann of doc.Annotations ?? []) {
        if (!DiagramIdsEqual(ann.PageID, pageId)) continue;
        obstacles.push(
            inflateRect({ X: ann.Position.X, Y: ann.Position.Y, Width: ann.Size.Width, Height: ann.Size.Height }, clearance),
        );
    }

    for (const group of doc.Groups) {
        existingGroupIDs.Add(group.ID);
        if (!isOnPage(group.PageID)) continue;
        const groupLocked = Boolean(group.Locked) || (group.LayerID ? lockedLayerIds.Has(group.LayerID) : false);
        const headerH = group.HeaderHeight ?? DEFAULT_ERD_ZONE_HEADER_PX;
        obstacles.push(
            inflateRect({ X: group.Position.X, Y: group.Position.Y, Width: group.Size.Width, Height: headerH }, clearance / 2),
        );
        const schemaName = group.SchemaName?.trim().toLowerCase();
        if (schemaName && !groupLocked && !unlockedSchemaZones.has(schemaName)) {
            unlockedSchemaZones.set(schemaName, group);
        } else {
            unrelatedZones.push(
                inflateRect(
                    { X: group.Position.X, Y: group.Position.Y, Width: group.Size.Width, Height: group.Size.Height },
                    clearance,
                ),
            );
        }
    }

    reserveProtectedManualEdgeSegments(doc, pageId, obstacles);

    return {
        Obstacles: obstacles,
        UnrelatedZones: unrelatedZones,
        ExistingEntityIDs: existingEntityIDs,
        ExistingEntityRects: existingEntityRects,
        UnlockedSchemaZones: unlockedSchemaZones,
        ExistingGroupIDs: existingGroupIDs,
    };
}

function reserveProtectedManualEdgeSegments(doc: DiagramDocument, pageId: string, obstacles: DiagramRect[]): void {
    const nodeById = new DiagramIdMap<DiagramNode>();
    for (const n of doc.Nodes) {
        nodeById.Set(n.ID, n);
    }
    for (const edge of doc.Edges) {
        if (edge.Origin === 'schema' || edge.Hidden) continue;
        if (edge.PageID && !DiagramIdsEqual(edge.PageID, pageId)) continue;
        if (!edge.Waypoints || edge.Waypoints.length === 0) continue;
        const src = nodeById.Get(edge.SourceNodeID);
        const tgt = nodeById.Get(edge.TargetNodeID);
        if (!src || !tgt) continue;
        const pts: DiagramPoint[] = [
            { X: src.Position.X + src.Size.Width / 2, Y: src.Position.Y + src.Size.Height / 2 },
            ...edge.Waypoints,
            { X: tgt.Position.X + tgt.Size.Width / 2, Y: tgt.Position.Y + tgt.Size.Height / 2 },
        ];
        for (let i = 0; i < pts.length - 1; i++) {
            const a = pts[i]!;
            const b = pts[i + 1]!;
            obstacles.push({
                X: Math.min(a.X, b.X) - MANUAL_EDGE_CORRIDOR_HALF_WIDTH_PX,
                Y: Math.min(a.Y, b.Y) - MANUAL_EDGE_CORRIDOR_HALF_WIDTH_PX,
                Width: Math.abs(a.X - b.X) + MANUAL_EDGE_CORRIDOR_HALF_WIDTH_PX * 2,
                Height: Math.abs(a.Y - b.Y) + MANUAL_EDGE_CORRIDOR_HALF_WIDTH_PX * 2,
            });
        }
    }
}

function deduplicateAdditions(
    additions: readonly { Binding: ErdEntityBinding; Size: DiagramSize }[],
    existingEntityIDs: DiagramIdSet,
): { Binding: ErdEntityBinding; Size: DiagramSize }[] {
    const seen = new DiagramIdSet(existingEntityIDs.ToArray());
    const result: { Binding: ErdEntityBinding; Size: DiagramSize }[] = [];
    for (const add of additions) {
        if (seen.Has(add.Binding.EntityID)) continue;
        seen.Add(add.Binding.EntityID);
        result.push(add);
    }
    return result;
}

interface AdditionSortKey {
    Schema: string;
    PlacedNeighbors: number;
    CanonicalID: string;
}

function pickNextAdditionIndex(
    pending: readonly { Binding: ErdEntityBinding; Size: DiagramSize }[],
    placedRectsByEntity: DiagramIdMap<DiagramRect>,
    links: readonly ErdForeignKey[],
): number {
    let bestIdx = 0;
    let bestKey = scoreAddition(pending[0]!, placedRectsByEntity, links);
    for (let i = 1; i < pending.length; i++) {
        const candidate = scoreAddition(pending[i]!, placedRectsByEntity, links);
        if (compareAdditionScore(candidate, bestKey) < 0) {
            bestIdx = i;
            bestKey = candidate;
        }
    }
    return bestIdx;
}

function scoreAddition(
    item: { Binding: ErdEntityBinding; Size: DiagramSize },
    placedRectsByEntity: DiagramIdMap<DiagramRect>,
    links: readonly ErdForeignKey[],
): AdditionSortKey {
    const entityId = item.Binding.EntityID;
    const neighborIds = new DiagramIdSet();
    for (const fk of links) {
        if (DiagramIdsEqual(fk.ChildEntityID, entityId) && placedRectsByEntity.Has(fk.ParentEntityID)) {
            neighborIds.Add(fk.ParentEntityID);
        } else if (DiagramIdsEqual(fk.ParentEntityID, entityId) && placedRectsByEntity.Has(fk.ChildEntityID)) {
            neighborIds.Add(fk.ChildEntityID);
        }
    }
    return {
        Schema: item.Binding.SchemaName.trim().toLowerCase(),
        PlacedNeighbors: neighborIds.Size,
        CanonicalID: CanonicalDiagramKey(entityId),
    };
}

function compareAdditionScore(a: AdditionSortKey, b: AdditionSortKey): number {
    const schemaDiff = compareOrdinal(a.Schema, b.Schema);
    if (schemaDiff !== 0) return schemaDiff;
    if (a.PlacedNeighbors !== b.PlacedNeighbors) return b.PlacedNeighbors - a.PlacedNeighbors;
    return compareOrdinal(a.CanonicalID, b.CanonicalID);
}

function placeSingleAddition(
    item: { Binding: ErdEntityBinding; Size: DiagramSize },
    context: PlacementContext,
    placedRectsByEntity: DiagramIdMap<DiagramRect>,
    placedZoneBySchema: Map<string, DiagramGroup>,
    links: readonly ErdForeignKey[],
    clearance: number,
    maxRings: number,
    gridStep: number,
    pageBounds: DiagramRect | null,
    newZones: ErdZonePlacement[],
): { Placement: ErdPlacement; Rect: DiagramRect } | null {
    const schemaKey = item.Binding.SchemaName.trim().toLowerCase();
    const neighborRects = collectPlacedNeighborRects(item.Binding.EntityID, placedRectsByEntity, links);
    const existingZone = placedZoneBySchema.get(schemaKey);

    if (existingZone) {
        const interior = getZoneInterior(existingZone);
        const insideSeed = computeSeedPoint(neighborRects, interior, item.Size, gridStep);
        const insidePos = searchGridRings(
            insideSeed,
            item.Size,
            neighborRects,
            context.Obstacles,
            [],
            interior,
            pageBounds,
            gridStep,
            maxRings,
        );
        if (insidePos) {
            return {
                Placement: { EntityID: item.Binding.EntityID, GroupID: existingZone.ID, Position: insidePos },
                Rect: { X: insidePos.X, Y: insidePos.Y, Width: item.Size.Width, Height: item.Size.Height },
            };
        }
    }

    const zoneSize: DiagramSize = {
        Width: item.Size.Width + DEFAULT_ERD_ZONE_PADDING_PX * 2,
        Height: item.Size.Height + DEFAULT_ERD_ZONE_HEADER_PX + DEFAULT_ERD_ZONE_PADDING_PX * 2,
    };
    const freeZoneSeed = computeFreeZoneSeed(existingZone, neighborRects, context, clearance, gridStep);
    const solidBlocks = buildAllZoneObstacles(context, placedZoneBySchema, clearance);
    const zonePos = searchGridRings(
        freeZoneSeed,
        zoneSize,
        neighborRects,
        context.Obstacles,
        solidBlocks,
        null,
        pageBounds,
        gridStep,
        maxRings,
    );
    if (!zonePos) {
        return null;
    }

    const zoneId = allocateUniqueZoneId(item.Binding.SchemaName, context.ExistingGroupIDs);
    newZones.push({ ID: zoneId, SchemaName: item.Binding.SchemaName, Position: zonePos, Size: zoneSize });

    const syntheticGroup: DiagramGroup = {
        ID: zoneId,
        Kind: 'group',
        Label: item.Binding.SchemaName,
        SchemaName: item.Binding.SchemaName,
        Position: zonePos,
        Size: zoneSize,
        Padding: DEFAULT_ERD_ZONE_PADDING_PX,
        HeaderHeight: DEFAULT_ERD_ZONE_HEADER_PX,
    };
    placedZoneBySchema.set(schemaKey, syntheticGroup);
    context.Obstacles.push(
        inflateRect({ X: zonePos.X, Y: zonePos.Y, Width: zoneSize.Width, Height: DEFAULT_ERD_ZONE_HEADER_PX }, clearance / 2),
    );

    const cardPos: DiagramPoint = {
        X: zonePos.X + DEFAULT_ERD_ZONE_PADDING_PX,
        Y: zonePos.Y + DEFAULT_ERD_ZONE_HEADER_PX + DEFAULT_ERD_ZONE_PADDING_PX,
    };
    return {
        Placement: { EntityID: item.Binding.EntityID, GroupID: zoneId, Position: cardPos },
        Rect: { X: cardPos.X, Y: cardPos.Y, Width: item.Size.Width, Height: item.Size.Height },
    };
}

function searchGridRings(
    seed: DiagramPoint,
    size: DiagramSize,
    neighborRects: readonly DiagramRect[],
    obstacles: readonly DiagramRect[],
    solidZones: readonly DiagramRect[],
    confinement: DiagramRect | null,
    pageBounds: DiagramRect | null,
    gridStep: number,
    maxRings: number,
): DiagramPoint | null {
    const baseX = Math.round(seed.X / gridStep) * gridStep;
    const baseY = Math.round(seed.Y / gridStep) * gridStep;
    const stepX = Math.max(gridStep, Math.ceil((size.Width + gridStep) / 4 / gridStep) * gridStep);
    const stepY = Math.max(gridStep, Math.ceil((size.Height + gridStep) / 4 / gridStep) * gridStep);

    for (let ring = 0; ring <= maxRings; ring++) {
        const candidates = enumerateRingCandidates(baseX, baseY, ring, stepX, stepY);
        const feasible: DiagramPoint[] = [];

        for (const pt of candidates) {
            const rect: DiagramRect = { X: pt.X, Y: pt.Y, Width: size.Width, Height: size.Height };
            if (confinement && !isRectInside(rect, confinement)) continue;
            if (pageBounds && !isRectInside(rect, pageBounds)) continue;
            if (rect.X < 0 || rect.Y < 0) continue;
            if (collidesAny(rect, obstacles) || collidesAny(rect, solidZones)) continue;
            feasible.push(pt);
        }

        if (feasible.length > 0) {
            feasible.sort((a, b) => rankCandidatePoint(a, b, size, neighborRects));
            return feasible[0]!;
        }
    }
    return null;
}

function enumerateRingCandidates(baseX: number, baseY: number, ring: number, stepX: number, stepY: number): DiagramPoint[] {
    if (ring === 0) {
        return [{ X: baseX, Y: baseY }];
    }
    const pts: DiagramPoint[] = [];
    for (let dx = -ring; dx <= ring; dx++) {
        pts.push({ X: baseX + dx * stepX, Y: baseY - ring * stepY });
        pts.push({ X: baseX + dx * stepX, Y: baseY + ring * stepY });
    }
    for (let dy = -ring + 1; dy <= ring - 1; dy++) {
        pts.push({ X: baseX - ring * stepX, Y: baseY + dy * stepY });
        pts.push({ X: baseX + ring * stepX, Y: baseY + dy * stepY });
    }
    return pts;
}

function rankCandidatePoint(
    a: DiagramPoint,
    b: DiagramPoint,
    size: DiagramSize,
    neighborRects: readonly DiagramRect[],
): number {
    const distA = sumManhattanToNeighbors(a, size, neighborRects);
    const distB = sumManhattanToNeighbors(b, size, neighborRects);
    if (distA !== distB) return distA - distB;
    if (a.Y !== b.Y) return a.Y - b.Y;
    return a.X - b.X;
}

function sumManhattanToNeighbors(pt: DiagramPoint, size: DiagramSize, neighborRects: readonly DiagramRect[]): number {
    const cx = pt.X + size.Width / 2;
    const cy = pt.Y + size.Height / 2;
    let total = 0;
    for (const r of neighborRects) {
        total += Math.abs(cx - (r.X + r.Width / 2)) + Math.abs(cy - (r.Y + r.Height / 2));
    }
    return total;
}

function computeSeedPoint(
    neighborRects: readonly DiagramRect[],
    interior: DiagramRect,
    size: DiagramSize,
    gridStep: number,
): DiagramPoint {
    if (neighborRects.length === 0) {
        return { X: snapFloor(interior.X, gridStep), Y: snapFloor(interior.Y, gridStep) };
    }
    const xs = neighborRects.map((r) => r.X + r.Width / 2 - size.Width / 2).sort((a, b) => a - b);
    const ys = neighborRects.map((r) => r.Y + r.Height / 2 - size.Height / 2).sort((a, b) => a - b);
    const mid = Math.floor(xs.length / 2);
    const clampedX = Math.max(interior.X, Math.min(interior.X + interior.Width - size.Width, xs[mid]!));
    const clampedY = Math.max(interior.Y, Math.min(interior.Y + interior.Height - size.Height, ys[mid]!));
    return { X: clampedX, Y: clampedY };
}

function computeFreeZoneSeed(
    existingZone: DiagramGroup | undefined,
    neighborRects: readonly DiagramRect[],
    context: PlacementContext,
    clearance: number,
    gridStep: number,
): DiagramPoint {
    if (existingZone) {
        return {
            X: Math.round((existingZone.Position.X + existingZone.Size.Width + clearance) / gridStep) * gridStep,
            Y: Math.round(existingZone.Position.Y / gridStep) * gridStep,
        };
    }
    if (neighborRects.length > 0) {
        const xs = neighborRects.map((r) => r.X + r.Width + clearance * 2).sort((a, b) => a - b);
        const ys = neighborRects.map((r) => r.Y).sort((a, b) => a - b);
        const mid = Math.floor(xs.length / 2);
        return { X: Math.max(24, xs[mid]!), Y: Math.max(24, ys[mid]!) };
    }
    let maxRight = 24;
    for (const r of context.Obstacles) {
        maxRight = Math.max(maxRight, r.X + r.Width + clearance);
    }
    return {
        X: Math.round(Math.max(24, maxRight) / gridStep) * gridStep,
        Y: Math.round(48 / gridStep) * gridStep,
    };
}

function buildAllZoneObstacles(
    context: PlacementContext,
    placedZoneBySchema: Map<string, DiagramGroup>,
    clearance: number,
): DiagramRect[] {
    const zones = [...context.UnrelatedZones];
    for (const g of placedZoneBySchema.values()) {
        zones.push(
            inflateRect({ X: g.Position.X, Y: g.Position.Y, Width: g.Size.Width, Height: g.Size.Height }, clearance),
        );
    }
    return zones;
}

function collectPlacedNeighborRects(
    entityId: string,
    placedRectsByEntity: DiagramIdMap<DiagramRect>,
    links: readonly ErdForeignKey[],
): DiagramRect[] {
    const rects: DiagramRect[] = [];
    const seen = new DiagramIdSet();
    for (const fk of links) {
        const otherId = DiagramIdsEqual(fk.ChildEntityID, entityId)
            ? fk.ParentEntityID
            : DiagramIdsEqual(fk.ParentEntityID, entityId)
              ? fk.ChildEntityID
              : null;
        if (!otherId || seen.Has(otherId)) continue;
        const rect = placedRectsByEntity.Get(otherId);
        if (rect) {
            seen.Add(otherId);
            rects.push(rect);
        }
    }
    return rects;
}

function computeRerouteEdgeIDs(
    doc: DiagramDocument,
    pageId: string,
    cards: readonly ErdPlacement[],
    additions: readonly { Binding: ErdEntityBinding; Size: DiagramSize }[],
    links: readonly ErdForeignKey[],
): string[] {
    const addedSizeByEntity = new DiagramIdMap<DiagramSize>();
    for (const add of additions) {
        addedSizeByEntity.Set(add.Binding.EntityID, add.Size);
    }
    const addedRects: DiagramRect[] = cards.map((c) => {
        const size = addedSizeByEntity.Get(c.EntityID) ?? { Width: DEFAULT_ERD_CARD_WIDTH_PX, Height: 160 };
        return { X: c.Position.X, Y: c.Position.Y, Width: size.Width, Height: size.Height };
    });

    const nodeById = new DiagramIdMap<DiagramNode>();
    for (const n of doc.Nodes) {
        nodeById.Set(n.ID, n);
    }

    const rerouteSet = new DiagramIdSet();
    for (const edge of doc.Edges) {
        if (edge.Origin !== 'schema' || edge.Hidden) continue;
        if (edge.PageID && !DiagramIdsEqual(edge.PageID, pageId)) continue;
        const src = nodeById.Get(edge.SourceNodeID);
        const tgt = nodeById.Get(edge.TargetNodeID);
        if (!src || !tgt) continue;
        const bbox: DiagramRect = {
            X: Math.min(src.Position.X, tgt.Position.X),
            Y: Math.min(src.Position.Y, tgt.Position.Y),
            Width: Math.abs(src.Position.X - tgt.Position.X) + Math.max(src.Size.Width, tgt.Size.Width),
            Height: Math.abs(src.Position.Y - tgt.Position.Y) + Math.max(src.Size.Height, tgt.Size.Height),
        };
        if (addedRects.some((r) => rectsOverlap(r, bbox))) {
            rerouteSet.Add(edge.ID);
        }
    }

    const addedEntityIds = new DiagramIdSet(cards.map((c) => c.EntityID));
    for (const fk of links) {
        if (addedEntityIds.Has(fk.ChildEntityID) || addedEntityIds.Has(fk.ParentEntityID)) {
            rerouteSet.Add(BuildSchemaEdgeId(fk));
        }
    }

    return rerouteSet.ToArray().sort(compareOrdinal);
}

function computeSchemaBandedFallbackPositions(rawNodes: readonly ErdCaptureNodeInput[]): Map<string, DiagramPoint> {
    const out = new Map<string, DiagramPoint>();
    const bySchema = new Map<string, ErdCaptureNodeInput[]>();
    for (const node of rawNodes) {
        if (node.Position) continue;
        const schema = (node.SchemaName || 'dbo').trim();
        const list = bySchema.get(schema) ?? [];
        list.push(node);
        bySchema.set(schema, list);
    }
    const sortedSchemas = Array.from(bySchema.keys()).sort(compareOrdinal);
    const colsPerRow = 3; // balanced 3-up ERD band layout
    const colPitchX = 304; // card width (264) + 40px horizontal gutter
    const rowGapY = 40; // vertical breathing room between rows inside a schema band
    const bandGapY = 96; // vertical separation between distinct schema zones
    let cursorY = 84;

    for (const schema of sortedSchemas) {
        const list = bySchema.get(schema) ?? [];
        let rowStartY = cursorY;
        let rowMaxH = 0;
        for (let idx = 0; idx < list.length; idx++) {
            const item = list[idx]!;
            const col = idx % colsPerRow;
            if (idx > 0 && col === 0) {
                rowStartY += rowMaxH + rowGapY;
                rowMaxH = 0;
            }
            const visibleCount = item.Fields.filter((f) => f.Visible !== false).length;
            const estH = item.Size?.Height ?? EstimateErdCardHeight(visibleCount, Boolean(item.Collapsed));
            out.set(CanonicalDiagramKey(item.EntityID), {
                X: 56 + col * colPitchX,
                Y: rowStartY,
            });
            if (estH > rowMaxH) rowMaxH = estH;
        }
        cursorY = rowStartY + rowMaxH + bandGapY;
    }
    return out;
}

function buildErdNodeFromCapture(
    raw: ErdCaptureNodeInput,
    capturedAt: string,
    pageId: string,
    layerId: string,
    schemaGroupIdByName: Map<string, string>,
    fallbackPos: DiagramPoint,
): DiagramNode {
    const fields: ErdFieldDescriptor[] = raw.Fields.map((f) => ({
        FieldID: f.FieldID,
        Name: f.Name,
        Type: f.Type,
        Ordinal: f.Ordinal,
        Nullable: f.Nullable,
        PrimaryKey: f.PrimaryKey,
    }));
    const hasHiddenExplicit = raw.Fields.some((f) => f.Visible === false);
    const visibleNames = raw.Fields.filter((f) => f.Visible !== false).map((f) => f.Name);
    const binding: ErdEntityBinding = {
        EntityID: raw.EntityID,
        EntityName: raw.EntityName,
        SchemaName: raw.SchemaName,
        CapturedAt: capturedAt,
        FieldSignatureHash: ComputeErdFieldSignatureHash(fields),
        FieldSelection: hasHiddenExplicit ? 'selected' : 'all',
        VisibleFieldNames: visibleNames,
        FieldOverrides: {},
        Fields: fields,
    };

    const width = raw.Size?.Width ?? DEFAULT_ERD_CARD_WIDTH_PX;
    const height = raw.Size?.Height ?? EstimateErdCardHeight(visibleNames.length, Boolean(raw.Collapsed));
    const position: DiagramPoint = raw.Position
        ? { X: raw.Position.X, Y: raw.Position.Y }
        : fallbackPos;

    const schemaKey = raw.SchemaName.trim().toLowerCase();
    return {
        ID: `erd_entity_${CanonicalDiagramKey(raw.EntityID)}`,
        Kind: 'table',
        Type: 'Entity',
        Label: raw.EntityName,
        Subtitle: raw.SchemaName,
        AccentColor: raw.AccentColor,
        Position: position,
        Size: { Width: width, Height: height },
        Ports: BuildErdNodePorts(binding, height, Boolean(raw.Collapsed)),
        Badges: raw.RowCountLabel ? [{ Label: 'Rows', Value: raw.RowCountLabel, Tone: 'neutral' }] : undefined,
        GroupID: schemaGroupIdByName.get(schemaKey) ?? null,
        PageID: pageId,
        LayerID: layerId,
        Collapsed: raw.Collapsed,
        LayoutPin: raw.Position ? 'user' : 'auto',
        ErdBinding: binding,
    };
}

function ensureMissingSchemaGroups(
    nodes: DiagramNode[],
    groups: DiagramGroup[],
    schemaGroupIdByName: Map<string, string>,
    pageId: string,
    layerId: string,
): void {
    const ungroupedBySchema = new Map<string, DiagramNode[]>();
    for (const node of nodes) {
        const schemaName = node.ErdBinding?.SchemaName;
        if (!schemaName || node.GroupID) continue;
        const key = schemaName.trim().toLowerCase();
        const list = ungroupedBySchema.get(key) ?? [];
        list.push(node);
        ungroupedBySchema.set(key, list);
    }

    for (const [key, members] of ungroupedBySchema.entries()) {
        const schemaName = members[0]!.ErdBinding!.SchemaName;
        const groupId = `zone_schema_${sanitizeSlug(schemaName)}`;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const m of members) {
            minX = Math.min(minX, m.Position.X);
            minY = Math.min(minY, m.Position.Y);
            maxX = Math.max(maxX, m.Position.X + m.Size.Width);
            maxY = Math.max(maxY, m.Position.Y + m.Size.Height);
            m.GroupID = groupId;
        }
        schemaGroupIdByName.set(key, groupId);
        groups.push({
            ID: groupId,
            Kind: 'group',
            Label: schemaName,
            Subtitle: schemaName,
            SchemaName: schemaName,
            PageID: pageId,
            LayerID: layerId,
            Position: { X: minX - DEFAULT_ERD_ZONE_PADDING_PX, Y: minY - DEFAULT_ERD_ZONE_HEADER_PX - DEFAULT_ERD_ZONE_PADDING_PX },
            Size: {
                Width: maxX - minX + DEFAULT_ERD_ZONE_PADDING_PX * 2,
                Height: maxY - minY + DEFAULT_ERD_ZONE_HEADER_PX + DEFAULT_ERD_ZONE_PADDING_PX * 2,
            },
            Padding: DEFAULT_ERD_ZONE_PADDING_PX,
            HeaderHeight: DEFAULT_ERD_ZONE_HEADER_PX,
        });
    }
}

function buildInducedSchemaEdges(
    foreignKeys: readonly ErdForeignKey[],
    nodeByEntity: DiagramIdMap<DiagramNode>,
    pageId: string,
    layerId: string,
): DiagramEdge[] {
    const edges: DiagramEdge[] = [];
    const seenEdgeSigs = new Set<string>();

    for (const fk of foreignKeys) {
        const parentNode = nodeByEntity.Get(fk.ParentEntityID);
        const childNode = nodeByEntity.Get(fk.ChildEntityID);
        if (!parentNode?.ErdBinding || !childNode?.ErdBinding) continue;
        if (fk.Pairs.length === 0) continue;

        const sig = canonicalizeForeignKeySignature(fk);
        if (seenEdgeSigs.has(sig)) continue;
        seenEdgeSigs.add(sig);

        const parentFields = new DiagramIdSet(parentNode.ErdBinding.Fields.map((f) => f.FieldID));
        const childFields = new DiagramIdSet(childNode.ErdBinding.Fields.map((f) => f.FieldID));
        const allKeyColsAuthorized = fk.Pairs.every(
            (p) => parentFields.Has(p.ParentFieldID) && childFields.Has(p.ChildFieldID),
        );
        if (!allKeyColsAuthorized) continue;

        edges.push(BuildSchemaEdgeFromForeignKey(fk, parentNode, childNode, pageId, layerId));
    }

    return edges;
}

function resolvePreferredFieldPort(node: DiagramNode, fieldId: string, side: 'left' | 'right'): string {
    if (!node.ErdBinding) {
        return node.Ports[0]?.ID ?? '';
    }
    const desired = GetErdFieldPortId(node.ErdBinding.EntityID, fieldId, side);
    if (!node.Collapsed && node.Ports.some((p) => DiagramIdsEqual(p.ID, desired))) {
        return desired;
    }
    return GetErdAggregatePortId(node.ErdBinding.EntityID, side);
}

function canonicalizeForeignKeySignature(fk: ErdForeignKey): string {
    const pairs = [...fk.Pairs]
        .map((p) => `${CanonicalDiagramKey(p.ChildFieldID)}->${CanonicalDiagramKey(p.ParentFieldID)}`)
        .sort(compareOrdinal);
    return `${CanonicalDiagramKey(fk.RelationshipID)}|${CanonicalDiagramKey(fk.ChildEntityID)}|${CanonicalDiagramKey(fk.ParentEntityID)}|${pairs.join(',')}|${fk.Optional ? 1 : 0}|${fk.Unique ? 1 : 0}`;
}

function getZoneInterior(group: DiagramGroup): DiagramRect {
    const pad = group.Padding ?? DEFAULT_ERD_ZONE_PADDING_PX;
    const header = group.HeaderHeight ?? DEFAULT_ERD_ZONE_HEADER_PX;
    return {
        X: group.Position.X + pad,
        Y: group.Position.Y + header + pad,
        Width: Math.max(0, group.Size.Width - pad * 2),
        Height: Math.max(0, group.Size.Height - header - pad * 2),
    };
}

function allocateUniqueZoneId(schemaName: string, existingGroupIDs: DiagramIdSet): string {
    const base = `zone_schema_${sanitizeSlug(schemaName)}`;
    if (!existingGroupIDs.Has(base)) {
        existingGroupIDs.Add(base);
        return base;
    }
    let counter = 2;
    while (existingGroupIDs.Has(`${base}_overflow_${counter}`)) {
        counter += 1;
    }
    const id = `${base}_overflow_${counter}`;
    existingGroupIDs.Add(id);
    return id;
}

function cloneIdMap<T>(source: DiagramIdMap<T>): DiagramIdMap<T> {
    const copy = new DiagramIdMap<T>();
    for (const [k, v] of source.Entries()) {
        copy.Set(k, v);
    }
    return copy;
}

function sanitizeSlug(value: string): string {
    return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'schema';
}

function inflateRect(r: DiagramRect, pad: number): DiagramRect {
    return { X: r.X - pad, Y: r.Y - pad, Width: r.Width + pad * 2, Height: r.Height + pad * 2 };
}

function rectsOverlap(a: DiagramRect, b: DiagramRect): boolean {
    return a.X < b.X + b.Width && a.X + a.Width > b.X && a.Y < b.Y + b.Height && a.Y + a.Height > b.Y;
}

function collidesAny(rect: DiagramRect, obstacles: readonly DiagramRect[]): boolean {
    for (const obs of obstacles) {
        if (rectsOverlap(rect, obs)) return true;
    }
    return false;
}

function isRectInside(inner: DiagramRect, outer: DiagramRect): boolean {
    return (
        inner.X >= outer.X &&
        inner.Y >= outer.Y &&
        inner.X + inner.Width <= outer.X + outer.Width &&
        inner.Y + inner.Height <= outer.Y + outer.Height
    );
}

function snapFloor(value: number, step: number): number {
    return Math.ceil(value / step) * step;
}

function clampUnit(value: number): number {
    return Math.max(0.05, Math.min(0.95, value));
}

function compareOrdinal(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic 64-bit dual-lane FNV-1a hex digest with zero Node/WebCrypto dependency. */
function computeDualFnvHex(input: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
    }
    return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}
