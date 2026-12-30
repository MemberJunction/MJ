/**
 * Pure L0 layout & routing worker job contract and deterministic executor
 * exposed via `@memberjunction/diagram-core/layout-job` (§5.2).
 *
 * Transfers ONLY validated geometry, IDs, ports, locked flags, and measured labels —
 * never MJ providers, secrets, card payloads, or opaque domain `Data`.
 * Zero DOM globals; importable from Web Workers, Node, and browser bundles.
 */
import { CanonicalDiagramKey, CloneDiagramValue, DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import {
    AutoLayoutDiagramDocument,
    EstimateDiagramEdgeLabelSize,
    NormalizeNodePortsForDirection,
    type DiagramHierarchicalLayoutOptions,
} from './layout.js';
import { EditableDiagramLayers, NormalizeDiagramDocument } from './model-validation.js';
import { ComputeDiagramRevision } from './operations.js';
import {
    BuildDiagramObstacleRects,
    ComputeDiagramEdgeRoute,
    ResolveDiagramSolidObstacleRects,
    ResolveEdgeEndpointGeometry,
    ResolveEdgeLabelPlacement,
    type DiagramObstacleRect,
    type DiagramRouteResult,
} from './routing.js';
import type {
    DiagramBounds,
    DiagramDocument,
    DiagramEdge,
    DiagramEdgeRouting,
    DiagramGroup,
    DiagramLayoutDirection,
    DiagramNode,
    DiagramPoint,
    DiagramPort,
    DiagramRect,
    DiagramShapeKind,
    DiagramSide,
    DiagramSize,
} from './types.js';

/** Supported layout/routing worker job modes. */
export type DiagramLayoutJobKind = 'layout' | 'route' | 'layout-and-route';

/** Default edge label pill height (px) matching `routing.ts` for identical label-avoidance geometry. */
const DEFAULT_LABEL_PILL_HEIGHT_PX = 28; // Matches routing.ts DEFAULT_LABEL_PILL_HEIGHT_PX.

/** Execution mode reported honestly in job metrics (fallback is never reported as `'worker'`). */
export type DiagramLayoutJobExecutionMode = 'worker' | 'sync-fallback' | 'progressive-fallback';

/** Sanitized node geometry transferred into a layout/routing worker (no Data or Card payloads). */
export interface DiagramLayoutJobNode {
    ID: string;
    Kind?: DiagramShapeKind;
    Position: DiagramPoint;
    Size: DiagramSize;
    Ports: readonly DiagramPort[];
    GroupID?: string | null;
    Locked?: boolean;
}

/** Sanitized edge descriptor transferred into a layout/routing worker (no Data payloads). */
export interface DiagramLayoutJobEdge {
    ID: string;
    SourceNodeID: string;
    SourcePortID?: string;
    SourceSide?: DiagramSide;
    TargetNodeID: string;
    TargetPortID?: string;
    TargetSide?: DiagramSide;
    Routing?: DiagramEdgeRouting;
    StrokeWidth?: number;
    Waypoints?: readonly DiagramPoint[];
    Label?: string;
    MeasuredLabelSize?: DiagramSize;
    Locked?: boolean;
}

/** Sanitized group geometry transferred into a layout/routing worker. */
export interface DiagramLayoutJobGroup {
    ID: string;
    Kind: DiagramGroup['Kind'];
    Position: DiagramPoint;
    Size: DiagramSize;
    ParentGroupID?: string | null;
    Locked?: boolean;
    Collapsed?: boolean;
    Padding?: number;
    HeaderHeight?: number;
}

/** Structured-clone-safe job request payload sent to a Web Worker or local executor. */
export interface DiagramLayoutJobRequest {
    JobID: string;
    Revision: number;
    DocumentID: string;
    /** Canonical document content revision hash captured when the job request was built. */
    DocumentRevision?: string;
    PageID?: string;
    LayerID?: string;
    Kind: DiagramLayoutJobKind;
    Direction: DiagramLayoutDirection;
    DefaultRouting: DiagramEdgeRouting;
    Nodes: readonly DiagramLayoutJobNode[];
    Edges: readonly DiagramLayoutJobEdge[];
    Groups: readonly DiagramLayoutJobGroup[];
    Options?: Omit<DiagramHierarchicalLayoutOptions, 'Direction' | 'MeasuredSizes'>;
}

/** Serializable route output produced for one edge inside a layout job. */
export interface DiagramLayoutJobRouteResult {
    PathD: string;
    Points: readonly DiagramPoint[];
    LabelPoint: DiagramPoint;
    LabelRect: DiagramRect;
    Bounds: DiagramBounds;
    Degraded: boolean;
}

/** Execution metrics reported alongside a layout job result. */
export interface DiagramLayoutJobMetrics {
    ExecutionMode: DiagramLayoutJobExecutionMode;
    DurationMs: number;
    NodeCount: number;
    EdgeCount: number;
    DegradedRouteCount: number;
}

/** Edge attachment sides normalized by a directional layout job. */
export interface DiagramLayoutJobEdgeSides {
    SourceSide?: DiagramSide;
    TargetSide?: DiagramSide;
}

/** Structured-clone-safe job result returned from a Web Worker or local executor. */
export interface DiagramLayoutJobResult {
    JobID: string;
    Revision: number;
    DocumentID: string;
    /** Canonical document content revision hash copied from the originating request for stale-apply detection. */
    DocumentRevision?: string;
    PageID?: string;
    LayerID?: string;
    Kind?: DiagramLayoutJobKind;
    Direction?: DiagramLayoutDirection;
    NodePositions: Readonly<Record<string, DiagramPoint>>;
    NodePorts?: Readonly<Record<string, readonly DiagramPort[]>>;
    EdgeSides?: Readonly<Record<string, DiagramLayoutJobEdgeSides>>;
    GroupBounds: Readonly<Record<string, DiagramRect>>;
    Routes: Readonly<Record<string, DiagramLayoutJobRouteResult>>;
    Metrics: DiagramLayoutJobMetrics;
}

/** Typed error raised when applying a layout job result whose document or revision no longer matches. */
export class DiagramLayoutJobStaleError extends Error {
    public readonly Code = 'STALE_REVISION' as const;
    public constructor(
        public readonly JobID: string,
        public readonly ResultRevision: number,
        public readonly ExpectedRevision: number | undefined,
        public readonly ResultDocumentRevision: string | undefined,
        public readonly CurrentDocumentRevision: string | undefined,
        message: string,
    ) {
        super(message);
        this.name = 'DiagramLayoutJobStaleError';
    }
}

/** Options controlling staleness verification in `ApplyDiagramLayoutJobResult`. */
export interface ApplyDiagramLayoutJobOptions {
    /** Current monotonic job revision held by the caller; rejects when `result.Revision !== ExpectedRevision`. */
    ExpectedRevision?: number;
    /** Explicit canonical document revision hash to verify against `result.DocumentRevision`. */
    ExpectedDocumentRevision?: string;
}

/** Structured-clone-safe error payload returned from a worker. */
export interface DiagramLayoutJobErrorPayload {
    JobID: string;
    Revision: number;
    Code: 'INVALID_INPUT' | 'CANCELLED' | 'EXECUTION_FAILED';
    Message: string;
}

/** Message envelope posted from host to diagram layout worker. */
export type DiagramLayoutWorkerMessage =
    | { Type: 'run'; Request: DiagramLayoutJobRequest }
    | { Type: 'cancel'; JobID: string };

/** Message envelope posted from diagram layout worker back to host. */
export type DiagramLayoutWorkerResponse =
    | { Type: 'result'; Result: DiagramLayoutJobResult }
    | { Type: 'progress'; JobID: string; Revision: number; Completed: number; Total: number }
    | { Type: 'error'; Error: DiagramLayoutJobErrorPayload };

/** Options for `BuildDiagramLayoutJobRequest`. */
export interface BuildDiagramLayoutJobOptions {
    JobID: string;
    Revision: number;
    Kind: DiagramLayoutJobKind;
    PageID?: string;
    LayerID?: string;
    Direction?: DiagramLayoutDirection;
    DefaultRouting?: DiagramEdgeRouting;
    Options?: Omit<DiagramHierarchicalLayoutOptions, 'Direction' | 'MeasuredSizes'>;
}

function isFiniteNumber(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

function assertFinitePoint(pt: unknown, label: string): void {
    if (!pt || typeof pt !== 'object') throw new Error(`${label} must be a point`);
    const p = pt as Partial<DiagramPoint>;
    if (!isFiniteNumber(p.X) || !isFiniteNumber(p.Y)) throw new Error(`${label} coordinates must be finite`);
}

function assertPositiveSize(sz: unknown, label: string): void {
    if (!sz || typeof sz !== 'object') throw new Error(`${label} must be a size`);
    const s = sz as Partial<DiagramSize>;
    if (!isFiniteNumber(s.Width) || !isFiniteNumber(s.Height) || s.Width <= 0 || s.Height <= 0) {
        throw new Error(`${label} dimensions must be finite positive numbers`);
    }
}

/**
 * Extracts a sanitized, structured-clone-safe `DiagramLayoutJobRequest` from a
 * `DiagramDocument`. Strips all opaque `Data`, `Card`, `Metadata`, and hidden elements.
 */
export function BuildDiagramLayoutJobRequest(
    doc: DiagramDocument,
    options: BuildDiagramLayoutJobOptions,
): DiagramLayoutJobRequest {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    const targetPageID = options.PageID ?? normalized.Pages![0]!.ID;
    const pageExists = normalized.Pages!.some((p) => DiagramIdsEqual(p.ID, targetPageID));
    if (!pageExists) throw new Error(`Unknown diagram page "${targetPageID}"`);

    const visibleLayers = new DiagramIdSet(
        normalized.Layers!
            .filter((l) => DiagramIdsEqual(l.PageID, targetPageID) && l.Visible)
            .map((l) => l.ID),
    );
    const lockedLayers = new DiagramIdSet(
        normalized.Layers!
            .filter((l) => DiagramIdsEqual(l.PageID, targetPageID) && l.Locked)
            .map((l) => l.ID),
    );

    const nodes: DiagramLayoutJobNode[] = [];
    const includedNodeIDs = new DiagramIdSet();
    for (const n of normalized.Nodes) {
        if (!DiagramIdsEqual(n.PageID, targetPageID) || !visibleLayers.Has(n.LayerID)) continue;
        const outsideLayerScope = options.LayerID !== undefined && !DiagramIdsEqual(n.LayerID, options.LayerID);
        includedNodeIDs.Add(n.ID);
        nodes.push({
            ID: n.ID,
            Kind: n.Kind,
            Position: { X: n.Position.X, Y: n.Position.Y },
            Size: { Width: n.Size.Width, Height: n.Size.Height },
            Ports: n.Ports.map((p) => ({ ...p })),
            GroupID: n.GroupID ?? null,
            Locked: Boolean(n.Locked || lockedLayers.Has(n.LayerID) || outsideLayerScope),
        });
    }

    const edges: DiagramLayoutJobEdge[] = [];
    for (const e of normalized.Edges) {
        if (!DiagramIdsEqual(e.PageID, targetPageID) || !visibleLayers.Has(e.LayerID)) continue;
        if (!includedNodeIDs.Has(e.SourceNodeID) || !includedNodeIDs.Has(e.TargetNodeID)) continue;
        const outsideLayerScope = options.LayerID !== undefined && !DiagramIdsEqual(e.LayerID, options.LayerID);
        edges.push({
            ID: e.ID,
            SourceNodeID: e.SourceNodeID,
            SourcePortID: e.SourcePortID,
            SourceSide: e.SourceSide,
            TargetNodeID: e.TargetNodeID,
            TargetPortID: e.TargetPortID,
            TargetSide: e.TargetSide,
            Routing: e.Routing,
            ...(e.StrokeWidth !== undefined ? { StrokeWidth: e.StrokeWidth } : {}),
            Waypoints: e.Waypoints?.map((wp) => ({ X: wp.X, Y: wp.Y })),
            Label: e.Label,
            MeasuredLabelSize: e.Label ? EstimateDiagramEdgeLabelSize(e.Label) : undefined,
            Locked: Boolean(lockedLayers.Has(e.LayerID) || outsideLayerScope),
        });
    }

    const groups: DiagramLayoutJobGroup[] = [];
    for (const g of normalized.Groups) {
        if (!DiagramIdsEqual(g.PageID, targetPageID) || !visibleLayers.Has(g.LayerID)) continue;
        const outsideLayerScope = options.LayerID !== undefined && !DiagramIdsEqual(g.LayerID, options.LayerID);
        groups.push({
            ID: g.ID,
            Kind: g.Kind,
            Position: { X: g.Position.X, Y: g.Position.Y },
            Size: { Width: g.Size.Width, Height: g.Size.Height },
            ParentGroupID: g.ParentGroupID ?? null,
            Locked: Boolean(g.Locked || lockedLayers.Has(g.LayerID) || outsideLayerScope),
            Collapsed: g.Collapsed,
            Padding: g.Padding,
            HeaderHeight: g.HeaderHeight,
        });
    }

    const request: DiagramLayoutJobRequest = {
        JobID: options.JobID,
        Revision: options.Revision,
        DocumentID: normalized.ID,
        DocumentRevision: ComputeDiagramRevision(normalized),
        PageID: targetPageID,
        LayerID: options.LayerID,
        Kind: options.Kind,
        Direction: options.Direction ?? normalized.Direction ?? 'horizontal',
        DefaultRouting: options.DefaultRouting ?? normalized.DefaultRouting ?? 'orthogonal',
        Nodes: nodes,
        Edges: edges,
        Groups: groups,
        Options: options.Options ? CloneDiagramValue(options.Options) : undefined,
    };
    return ValidateDiagramLayoutJobRequest(request);
}

/** Fail-closed runtime validator for incoming layout/routing job payloads. */
export function ValidateDiagramLayoutJobRequest(raw: unknown): DiagramLayoutJobRequest {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('Layout job request must be an object');
    }
    const req = raw as Partial<DiagramLayoutJobRequest>;
    if (typeof req.JobID !== 'string' || !req.JobID.trim()) throw new Error('Layout job requires a non-empty JobID');
    if (typeof req.DocumentID !== 'string' || !req.DocumentID.trim()) throw new Error('Layout job requires a DocumentID');
    if (req.DocumentRevision !== undefined && (typeof req.DocumentRevision !== 'string' || !req.DocumentRevision.trim())) {
        throw new Error('Layout job DocumentRevision must be a non-empty string when provided');
    }
    if (!Number.isInteger(req.Revision) || (req.Revision as number) < 0) {
        throw new Error('Layout job Revision must be a non-negative integer');
    }
    if (req.Kind !== 'layout' && req.Kind !== 'route' && req.Kind !== 'layout-and-route') {
        throw new Error(`Invalid layout job Kind "${String(req.Kind)}"`);
    }
    if (req.Direction !== 'horizontal' && req.Direction !== 'vertical') {
        throw new Error(`Invalid layout Direction "${String(req.Direction)}"`);
    }
    if (req.DefaultRouting !== 'orthogonal' && req.DefaultRouting !== 'curved' && req.DefaultRouting !== 'straight') {
        throw new Error(`Invalid DefaultRouting "${String(req.DefaultRouting)}"`);
    }
    if (!Array.isArray(req.Nodes) || !Array.isArray(req.Edges) || !Array.isArray(req.Groups)) {
        throw new Error('Layout job requires Nodes, Edges, and Groups arrays');
    }
    for (let i = 0; i < req.Nodes.length; i++) {
        const n = req.Nodes[i]!;
        if (typeof n.ID !== 'string' || !n.ID.trim()) throw new Error(`Nodes[${i}].ID is invalid`);
        assertFinitePoint(n.Position, `Nodes[${i}].Position`);
        assertPositiveSize(n.Size, `Nodes[${i}].Size`);
    }
    for (let i = 0; i < req.Groups.length; i++) {
        const g = req.Groups[i]!;
        if (typeof g.ID !== 'string' || !g.ID.trim()) throw new Error(`Groups[${i}].ID is invalid`);
        assertFinitePoint(g.Position, `Groups[${i}].Position`);
        assertPositiveSize(g.Size, `Groups[${i}].Size`);
    }
    for (let i = 0; i < req.Edges.length; i++) {
        const e = req.Edges[i]!;
        if (typeof e.ID !== 'string' || !e.ID.trim()) throw new Error(`Edges[${i}].ID is invalid`);
        if (typeof e.SourceNodeID !== 'string' || typeof e.TargetNodeID !== 'string') {
            throw new Error(`Edges[${i}] endpoints are invalid`);
        }
        if (e.Waypoints) {
            for (let j = 0; j < e.Waypoints.length; j++) assertFinitePoint(e.Waypoints[j], `Edges[${i}].Waypoints[${j}]`);
        }
    }
    return req as DiagramLayoutJobRequest;
}

function buildSyntheticNodesAndGroups(
    request: DiagramLayoutJobRequest,
    nodePositions: Readonly<Record<string, DiagramPoint>>,
    nodePorts?: Readonly<Record<string, readonly DiagramPort[]>>,
): { Nodes: DiagramNode[]; Groups: DiagramGroup[] } {
    const nodes: DiagramNode[] = request.Nodes.map((n) => ({
        ID: n.ID,
        Kind: n.Kind ?? 'process',
        Label: '',
        Position: nodePositions[n.ID] ? { ...nodePositions[n.ID]! } : { ...n.Position },
        Size: { ...n.Size },
        Ports: (nodePorts?.[n.ID] ?? n.Ports).map((p) => ({ ...p })),
        GroupID: n.GroupID ?? null,
        Locked: n.Locked,
    }));
    const groups: DiagramGroup[] = request.Groups.map((g) => ({
        ID: g.ID,
        Kind: g.Kind,
        Label: '',
        Position: { ...g.Position },
        Size: { ...g.Size },
        ParentGroupID: g.ParentGroupID ?? null,
        Locked: g.Locked,
        Collapsed: g.Collapsed,
        Padding: g.Padding,
        HeaderHeight: g.HeaderHeight,
    }));
    return { Nodes: nodes, Groups: groups };
}

function buildSyntheticEdges(
    edges: readonly DiagramLayoutJobEdge[],
    edgeSides?: Readonly<Record<string, DiagramLayoutJobEdgeSides>>,
): DiagramEdge[] {
    return edges.map((e) => {
        const hasSideOverride = edgeSides !== undefined && Object.prototype.hasOwnProperty.call(edgeSides, e.ID);
        const sideOverride = hasSideOverride ? edgeSides[e.ID] : undefined;
        return {
            ID: e.ID,
            SourceNodeID: e.SourceNodeID,
            SourcePortID: e.SourcePortID,
            SourceSide: hasSideOverride ? sideOverride?.SourceSide : e.SourceSide,
            TargetNodeID: e.TargetNodeID,
            TargetPortID: e.TargetPortID,
            TargetSide: hasSideOverride ? sideOverride?.TargetSide : e.TargetSide,
            Routing: e.Routing,
            ...(e.StrokeWidth !== undefined ? { StrokeWidth: e.StrokeWidth } : {}),
            Waypoints: e.Waypoints?.map((wp) => ({ ...wp })),
            Label: e.Label,
        };
    });
}

function serializeRouteMap(
    routes: DiagramIdMap<DiagramRouteResult>,
    edges: readonly DiagramLayoutJobEdge[],
): { Serialized: Record<string, DiagramLayoutJobRouteResult>; DegradedCount: number } {
    const out: Record<string, DiagramLayoutJobRouteResult> = {};
    let degradedCount = 0;
    for (const edge of edges) {
        const r = routes.Get(edge.ID);
        if (!r) continue;
        if (r.Degraded) degradedCount++;
        out[edge.ID] = {
            PathD: r.PathD,
            Points: r.Points.map((pt) => ({ X: pt.X, Y: pt.Y })),
            LabelPoint: { X: r.LabelPoint.X, Y: r.LabelPoint.Y },
            LabelRect: { ...r.LabelRect },
            Bounds: { ...r.Bounds },
            Degraded: r.Degraded,
        };
    }
    return { Serialized: out, DegradedCount: degradedCount };
}

function runSinglePageLayoutForJob(request: DiagramLayoutJobRequest): {
    NodePositions: Record<string, DiagramPoint>;
    NodePorts: Record<string, DiagramPort[]>;
    EdgeSides: Record<string, DiagramLayoutJobEdgeSides>;
    GroupBounds: Record<string, DiagramRect>;
} {
    const initialPositions: Record<string, DiagramPoint> = {};
    for (const n of request.Nodes) initialPositions[n.ID] = { X: n.Position.X, Y: n.Position.Y };

    const { Nodes, Groups } = buildSyntheticNodesAndGroups(request, initialPositions);
    const editableEdges = request.Edges.filter((e) => !e.Locked);
    const syntheticDoc: DiagramDocument = {
        ID: request.DocumentID,
        Direction: request.Direction,
        DefaultRouting: request.DefaultRouting,
        Nodes,
        Edges: buildSyntheticEdges(editableEdges),
        Groups,
    };

    // Delegate to the exact single-page algorithm used by DiagramDocumentStore.PreviewAutoLayout
    // so locked-obstacle shifts, port normalization, edge-side updates, and group auto-sizing match identically.
    const laid = AutoLayoutDiagramDocument(syntheticDoc, {
        ...request.Options,
        Direction: request.Direction,
    });

    const nodePositions: Record<string, DiagramPoint> = {};
    const nodePorts: Record<string, DiagramPort[]> = {};
    for (const n of laid.Nodes) {
        nodePositions[n.ID] = { X: n.Position.X, Y: n.Position.Y };
        if (!n.Locked) {
            nodePorts[n.ID] = n.Ports.map((p) => ({ ...p }));
        }
    }

    const edgeSides: Record<string, DiagramLayoutJobEdgeSides> = {};
    for (const e of laid.Edges) {
        edgeSides[e.ID] = {
            ...(e.SourceSide !== undefined ? { SourceSide: e.SourceSide } : {}),
            ...(e.TargetSide !== undefined ? { TargetSide: e.TargetSide } : {}),
        };
    }

    const groupBounds: Record<string, DiagramRect> = {};
    for (const g of laid.Groups) {
        if (g.Locked || g.Collapsed) continue;
        groupBounds[g.ID] = { X: g.Position.X, Y: g.Position.Y, Width: g.Size.Width, Height: g.Size.Height };
    }

    return { NodePositions: nodePositions, NodePorts: nodePorts, EdgeSides: edgeSides, GroupBounds: groupBounds };
}

/**
 * Pure deterministic layout/routing job executor runnable inside a Web Worker or
 * synchronous fallback. Produces identical geometry to `DiagramDocumentStore.PreviewAutoLayout`
 * and `ComputeDiagramRoutes`.
 */
export function ExecuteDiagramLayoutJob(
    rawRequest: DiagramLayoutJobRequest,
    executionMode: DiagramLayoutJobExecutionMode = 'worker',
): DiagramLayoutJobResult {
    const request = ValidateDiagramLayoutJobRequest(rawRequest);
    const startMs = Date.now();
    let nodePositions: Record<string, DiagramPoint> = {};
    let nodePorts: Record<string, DiagramPort[]> | undefined;
    let edgeSides: Record<string, DiagramLayoutJobEdgeSides> | undefined;
    let groupBounds: Record<string, DiagramRect> = {};

    for (const n of request.Nodes) {
        nodePositions[n.ID] = { X: n.Position.X, Y: n.Position.Y };
    }

    if (request.Kind === 'layout' || request.Kind === 'layout-and-route') {
        const laid = runSinglePageLayoutForJob(request);
        nodePositions = laid.NodePositions;
        nodePorts = laid.NodePorts;
        edgeSides = laid.EdgeSides;
        groupBounds = laid.GroupBounds;
    }

    let routes: Record<string, DiagramLayoutJobRouteResult> = {};
    let degradedCount = 0;
    if (request.Kind === 'route' || request.Kind === 'layout-and-route') {
        const routeRequest: DiagramLayoutJobRequest =
            nodePorts || edgeSides
                ? {
                      ...request,
                      Nodes: request.Nodes.map((n) => (nodePorts?.[n.ID] ? { ...n, Ports: nodePorts[n.ID]! } : n)),
                      Edges: request.Edges.map((e) => {
                          if (!edgeSides || !Object.prototype.hasOwnProperty.call(edgeSides, e.ID)) return e;
                          const sides = edgeSides[e.ID]!;
                          return { ...e, SourceSide: sides.SourceSide, TargetSide: sides.TargetSide };
                      }),
                  }
                : request;
        const batch = ExecuteDiagramRouteBatch(routeRequest, nodePositions, 0, routeRequest.Edges.length);
        routes = batch.Routes;
        degradedCount = batch.DegradedCount;
    }

    return {
        JobID: request.JobID,
        Revision: request.Revision,
        DocumentID: request.DocumentID,
        ...(request.DocumentRevision !== undefined ? { DocumentRevision: request.DocumentRevision } : {}),
        PageID: request.PageID,
        ...(request.LayerID !== undefined ? { LayerID: request.LayerID } : {}),
        Kind: request.Kind,
        Direction: request.Direction,
        NodePositions: nodePositions,
        ...(nodePorts ? { NodePorts: nodePorts } : {}),
        ...(edgeSides ? { EdgeSides: edgeSides } : {}),
        GroupBounds: groupBounds,
        Routes: routes,
        Metrics: {
            ExecutionMode: executionMode,
            DurationMs: Math.max(0, Date.now() - startMs),
            NodeCount: request.Nodes.length,
            EdgeCount: request.Edges.length,
            DegradedRouteCount: degradedCount,
        },
    };
}

function routeSingleJobEdge(
    edge: DiagramEdge,
    jobEdge: DiagramLayoutJobEdge,
    nodeByID: DiagramIdMap<DiagramNode>,
    rectByID: DiagramIdMap<DiagramObstacleRect>,
    obstacles: readonly DiagramObstacleRect[],
    request: DiagramLayoutJobRequest,
    occupiedLabelRects: readonly DiagramRect[],
): DiagramRouteResult | null {
    const srcNode = nodeByID.Get(edge.SourceNodeID);
    const tgtNode = nodeByID.Get(edge.TargetNodeID);
    const srcRect = rectByID.Get(edge.SourceNodeID);
    const tgtRect = rectByID.Get(edge.TargetNodeID);
    if (!srcNode || !tgtNode || !srcRect || !tgtRect) return null;

    const src = ResolveEdgeEndpointGeometry(srcNode, srcRect, edge.SourcePortID, edge.SourceSide, 'output', request.Direction, {
        OppositeRect: tgtRect,
    });
    const tgt = ResolveEdgeEndpointGeometry(tgtNode, tgtRect, edge.TargetPortID, edge.TargetSide, 'input', request.Direction, {
        OppositeRect: srcRect,
    });
    const labelSize = edge.Label
        ? (jobEdge.MeasuredLabelSize ?? EstimateDiagramEdgeLabelSize(edge.Label))
        : { Width: 0, Height: DEFAULT_LABEL_PILL_HEIGHT_PX };
    const labelStyle = ResolveEdgeLabelPlacement(
        srcNode.Kind,
        srcRect,
        src.Point,
        tgtNode.Kind,
        tgtRect,
        tgt.Point,
        edge.Label,
        edge.StrokeWidth,
    );

    return ComputeDiagramEdgeRoute({
        Source: src.Point,
        SourceSide: src.Side,
        Target: tgt.Point,
        TargetSide: tgt.Side,
        Routing: edge.Routing ?? request.DefaultRouting,
        LabelWidth: labelSize.Width,
        LabelHeight: labelSize.Height || DEFAULT_LABEL_PILL_HEIGHT_PX,
        LabelPlacement: labelStyle.LabelPlacement,
        AboveLineGap: labelStyle.AboveLineGap,
        OccupiedLabelRects: occupiedLabelRects,
        Waypoints: edge.Waypoints,
        SourceObstacleID: srcNode.ID,
        TargetObstacleID: tgtNode.ID,
        Obstacles: obstacles,
    });
}

/**
 * Computes routes for a bounded slice of `request.Edges` against all page node
 * obstacles, carrying occupied label rectangles across batches so progressive
 * fallback produces identical routes to a single-pass route calculation.
 */
export function ExecuteDiagramRouteBatch(
    request: DiagramLayoutJobRequest,
    nodePositions: Readonly<Record<string, DiagramPoint>>,
    startIndex: number,
    batchSize: number,
    occupiedLabelRects: readonly DiagramRect[] = [],
): { Routes: Record<string, DiagramLayoutJobRouteResult>; DegradedCount: number; OccupiedLabelRects: DiagramRect[] } {
    const nextOccupied = occupiedLabelRects.map((r) => ({ ...r }));
    const sliceEdges = request.Edges.slice(startIndex, startIndex + batchSize);
    if (sliceEdges.length === 0 || request.Nodes.length === 0) {
        return { Routes: {}, DegradedCount: 0, OccupiedLabelRects: nextOccupied };
    }
    const { Nodes } = buildSyntheticNodesAndGroups(request, nodePositions);
    const nodeRects = BuildDiagramObstacleRects(Nodes);
    const obstacles = ResolveDiagramSolidObstacleRects(Nodes, nodeRects);
    const nodeByID = new DiagramIdMap<DiagramNode>();
    const rectByID = new DiagramIdMap<DiagramObstacleRect>();
    for (const node of Nodes) nodeByID.Set(node.ID, node);
    for (const rect of nodeRects) rectByID.Set(rect.ID, rect);

    const routeMap = new DiagramIdMap<DiagramRouteResult>();
    const syntheticEdges = buildSyntheticEdges(sliceEdges);
    for (let i = 0; i < syntheticEdges.length; i++) {
        const edge = syntheticEdges[i]!;
        const routed = routeSingleJobEdge(edge, sliceEdges[i]!, nodeByID, rectByID, obstacles, request, nextOccupied);
        if (!routed) continue;
        routeMap.Set(edge.ID, routed);
        if (edge.Label) {
            nextOccupied.push({ ...routed.LabelRect });
        }
    }
    const { Serialized, DegradedCount } = serializeRouteMap(routeMap, sliceEdges);
    return { Routes: Serialized, DegradedCount, OccupiedLabelRects: nextOccupied };
}

/**
 * Applies a completed `DiagramLayoutJobResult` onto a cloned `DiagramDocument`,
 * strictly respecting node/group locks, collapsed groups, locked layers, page/layer scope,
 * layout direction, port normalization, and edge-side updates.
 *
 * Rejects stale results with `DiagramLayoutJobStaleError` (`Code: 'STALE_REVISION'`) whenever:
 * - `options.ExpectedRevision` is provided and does not match `result.Revision`, or
 * - `result.DocumentRevision` (automatically stamped by `BuildDiagramLayoutJobRequest`) no longer
 *   matches the current document's canonical revision (or `options.ExpectedDocumentRevision`),
 *   preventing an in-flight job from silently overwriting concurrent drags or edits.
 */
export function ApplyDiagramLayoutJobResult(
    doc: DiagramDocument,
    result: DiagramLayoutJobResult,
    options?: ApplyDiagramLayoutJobOptions,
): DiagramDocument {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    if (!DiagramIdsEqual(normalized.ID, result.DocumentID)) {
        throw new Error(`Layout job result DocumentID "${result.DocumentID}" does not match "${normalized.ID}"`);
    }
    if (options?.ExpectedRevision !== undefined && result.Revision !== options.ExpectedRevision) {
        throw new DiagramLayoutJobStaleError(
            result.JobID,
            result.Revision,
            options.ExpectedRevision,
            result.DocumentRevision,
            undefined,
            `Layout job "${result.JobID}" revision ${result.Revision} is stale (expected revision ${options.ExpectedRevision}).`,
        );
    }
    if (options?.ExpectedDocumentRevision !== undefined) {
        if (result.DocumentRevision !== options.ExpectedDocumentRevision) {
            throw new DiagramLayoutJobStaleError(
                result.JobID,
                result.Revision,
                options.ExpectedRevision,
                result.DocumentRevision,
                options.ExpectedDocumentRevision,
                `Layout job "${result.JobID}" document revision "${result.DocumentRevision ?? 'none'}" does not match expected "${options.ExpectedDocumentRevision}".`,
            );
        }
    } else if (result.DocumentRevision !== undefined) {
        const currentDocRevision = ComputeDiagramRevision(normalized);
        if (currentDocRevision !== result.DocumentRevision) {
            throw new DiagramLayoutJobStaleError(
                result.JobID,
                result.Revision,
                options?.ExpectedRevision,
                result.DocumentRevision,
                currentDocRevision,
                `Layout job "${result.JobID}" is stale because the document changed while the job was in flight.`,
            );
        }
    }
    if (result.Kind === 'route') {
        return CloneDiagramValue(normalized);
    }

    const editable = EditableDiagramLayers(normalized);
    const posByKey = new Map<string, DiagramPoint>();
    for (const [id, pt] of Object.entries(result.NodePositions)) {
        posByKey.set(CanonicalDiagramKey(id), { X: Math.round(pt.X), Y: Math.round(pt.Y) });
    }
    const portsByKey = new Map<string, DiagramPort[]>();
    if (result.NodePorts) {
        for (const [id, ports] of Object.entries(result.NodePorts)) {
            portsByKey.set(CanonicalDiagramKey(id), ports.map((p) => ({ ...p })));
        }
    }
    const edgeSidesByKey = new Map<string, DiagramLayoutJobEdgeSides>();
    if (result.EdgeSides) {
        for (const [id, sides] of Object.entries(result.EdgeSides)) {
            edgeSidesByKey.set(CanonicalDiagramKey(id), { ...sides });
        }
    }
    const groupByKey = new Map<string, DiagramRect>();
    for (const [id, rect] of Object.entries(result.GroupBounds)) {
        groupByKey.set(CanonicalDiagramKey(id), {
            X: Math.round(rect.X),
            Y: Math.round(rect.Y),
            Width: Math.round(rect.Width),
            Height: Math.round(rect.Height),
        });
    }

    const inScope = (pageID: string | undefined, layerID: string | undefined): boolean =>
        (!result.PageID || DiagramIdsEqual(pageID, result.PageID)) &&
        (!result.LayerID || DiagramIdsEqual(layerID, result.LayerID));

    const cloned = CloneDiagramValue(normalized);
    if (result.Direction && !result.LayerID) {
        cloned.Direction = result.Direction;
    }
    cloned.Nodes = cloned.Nodes.map((n) => {
        if (n.Locked || !editable.Has(n.LayerID) || !inScope(n.PageID, n.LayerID)) return n;
        const key = CanonicalDiagramKey(n.ID);
        const pt = posByKey.get(key);
        const explicitPorts = portsByKey.get(key);
        const nextPorts = explicitPorts ?? (result.Direction ? NormalizeNodePortsForDirection(n.Ports, result.Direction) : n.Ports);
        return pt || explicitPorts || result.Direction
            ? { ...n, Position: pt ?? n.Position, Ports: nextPorts }
            : n;
    });
    cloned.Edges = cloned.Edges.map((e) => {
        if (!editable.Has(e.LayerID) || !inScope(e.PageID, e.LayerID)) return e;
        const sideUpdate = edgeSidesByKey.get(CanonicalDiagramKey(e.ID));
        if (!sideUpdate) return e;
        const nextEdge: DiagramEdge = { ...e };
        if (sideUpdate.SourceSide !== undefined) nextEdge.SourceSide = sideUpdate.SourceSide;
        else delete nextEdge.SourceSide;
        if (sideUpdate.TargetSide !== undefined) nextEdge.TargetSide = sideUpdate.TargetSide;
        else delete nextEdge.TargetSide;
        return nextEdge;
    });
    cloned.Groups = cloned.Groups.map((g) => {
        if (g.Locked || g.Collapsed || !editable.Has(g.LayerID) || !inScope(g.PageID, g.LayerID)) return g;
        const rect = groupByKey.get(CanonicalDiagramKey(g.ID));
        return rect ? { ...g, Position: { X: rect.X, Y: rect.Y }, Size: { Width: rect.Width, Height: rect.Height } } : g;
    });
    return cloned;
}
