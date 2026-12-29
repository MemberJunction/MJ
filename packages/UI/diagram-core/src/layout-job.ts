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
    AutoSizeDiagramGroups,
    ComputeHierarchicalLayout,
    EstimateDiagramEdgeLabelSize,
    type DiagramHierarchicalLayoutOptions,
} from './layout.js';
import { EditableDiagramLayers, NormalizeDiagramDocument } from './model-validation.js';
import { ComputeDiagramRoutes, type DiagramRouteResult } from './routing.js';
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
    DiagramSide,
    DiagramSize,
} from './types.js';

/** Supported layout/routing worker job modes. */
export type DiagramLayoutJobKind = 'layout' | 'route' | 'layout-and-route';

/** Execution mode reported honestly in job metrics (fallback is never reported as `'worker'`). */
export type DiagramLayoutJobExecutionMode = 'worker' | 'sync-fallback' | 'progressive-fallback';

/** Sanitized node geometry transferred into a layout/routing worker (no Data or Card payloads). */
export interface DiagramLayoutJobNode {
    ID: string;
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
    Waypoints?: readonly DiagramPoint[];
    Label?: string;
    MeasuredLabelSize?: DiagramSize;
}

/** Sanitized group geometry transferred into a layout/routing worker. */
export interface DiagramLayoutJobGroup {
    ID: string;
    Kind: DiagramGroup['Kind'];
    Position: DiagramPoint;
    Size: DiagramSize;
    ParentGroupID?: string | null;
    Locked?: boolean;
    Padding?: number;
    HeaderHeight?: number;
}

/** Structured-clone-safe job request payload sent to a Web Worker or local executor. */
export interface DiagramLayoutJobRequest {
    JobID: string;
    Revision: number;
    DocumentID: string;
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

/** Structured-clone-safe job result returned from a Web Worker or local executor. */
export interface DiagramLayoutJobResult {
    JobID: string;
    Revision: number;
    DocumentID: string;
    PageID?: string;
    NodePositions: Readonly<Record<string, DiagramPoint>>;
    GroupBounds: Readonly<Record<string, DiagramRect>>;
    Routes: Readonly<Record<string, DiagramLayoutJobRouteResult>>;
    Metrics: DiagramLayoutJobMetrics;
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
        edges.push({
            ID: e.ID,
            SourceNodeID: e.SourceNodeID,
            SourcePortID: e.SourcePortID,
            SourceSide: e.SourceSide,
            TargetNodeID: e.TargetNodeID,
            TargetPortID: e.TargetPortID,
            TargetSide: e.TargetSide,
            Routing: e.Routing,
            Waypoints: e.Waypoints?.map((wp) => ({ X: wp.X, Y: wp.Y })),
            Label: e.Label,
            MeasuredLabelSize: e.Label ? EstimateDiagramEdgeLabelSize(e.Label) : undefined,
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
            Padding: g.Padding,
            HeaderHeight: g.HeaderHeight,
        });
    }

    const request: DiagramLayoutJobRequest = {
        JobID: options.JobID,
        Revision: options.Revision,
        DocumentID: normalized.ID,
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
): { Nodes: DiagramNode[]; Groups: DiagramGroup[] } {
    const nodes: DiagramNode[] = request.Nodes.map((n) => ({
        ID: n.ID,
        Kind: 'process',
        Label: '',
        Position: nodePositions[n.ID] ? { ...nodePositions[n.ID]! } : { ...n.Position },
        Size: { ...n.Size },
        Ports: n.Ports.map((p) => ({ ...p })),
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
        Padding: g.Padding,
        HeaderHeight: g.HeaderHeight,
    }));
    return { Nodes: nodes, Groups: groups };
}

function buildSyntheticEdges(edges: readonly DiagramLayoutJobEdge[]): DiagramEdge[] {
    return edges.map((e) => ({
        ID: e.ID,
        SourceNodeID: e.SourceNodeID,
        SourcePortID: e.SourcePortID,
        SourceSide: e.SourceSide,
        TargetNodeID: e.TargetNodeID,
        TargetPortID: e.TargetPortID,
        TargetSide: e.TargetSide,
        Routing: e.Routing,
        Waypoints: e.Waypoints?.map((wp) => ({ ...wp })),
        Label: e.Label,
    }));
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

/**
 * Pure deterministic layout/routing job executor runnable inside a Web Worker or
 * synchronous fallback. Produces identical geometry to `ComputeHierarchicalLayout`
 * and `ComputeDiagramRoutes`.
 */
export function ExecuteDiagramLayoutJob(
    rawRequest: DiagramLayoutJobRequest,
    executionMode: DiagramLayoutJobExecutionMode = 'worker',
): DiagramLayoutJobResult {
    const request = ValidateDiagramLayoutJobRequest(rawRequest);
    const startMs = Date.now();
    const nodePositions: Record<string, DiagramPoint> = {};
    const groupBounds: Record<string, DiagramRect> = {};

    for (const n of request.Nodes) {
        nodePositions[n.ID] = { X: n.Position.X, Y: n.Position.Y };
    }

    if (request.Kind === 'layout' || request.Kind === 'layout-and-route') {
        const layoutResult = ComputeHierarchicalLayout(
            request.Nodes.map((n) => ({ ID: n.ID, Size: n.Size })),
            request.Edges.map((e) => ({ SourceNodeID: e.SourceNodeID, TargetNodeID: e.TargetNodeID, Label: e.Label })),
            { ...request.Options, Direction: request.Direction },
        );
        for (const n of request.Nodes) {
            if (n.Locked) continue;
            const pos = layoutResult.Positions.get(n.ID);
            if (pos) nodePositions[n.ID] = { X: pos.X, Y: pos.Y };
        }
        const { Nodes, Groups } = buildSyntheticNodesAndGroups(request, nodePositions);
        const sizedGroups = AutoSizeDiagramGroups({ Nodes, Groups });
        for (const g of sizedGroups) {
            if (g.Locked) continue;
            groupBounds[g.ID] = { X: g.Position.X, Y: g.Position.Y, Width: g.Size.Width, Height: g.Size.Height };
        }
    }

    let routes: Record<string, DiagramLayoutJobRouteResult> = {};
    let degradedCount = 0;
    if (request.Kind === 'route' || request.Kind === 'layout-and-route') {
        const batch = ExecuteDiagramRouteBatch(request, nodePositions, 0, request.Edges.length);
        routes = batch.Routes;
        degradedCount = batch.DegradedCount;
    }

    return {
        JobID: request.JobID,
        Revision: request.Revision,
        DocumentID: request.DocumentID,
        PageID: request.PageID,
        NodePositions: nodePositions,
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

/**
 * Computes routes for a bounded slice of `request.Edges` against all page node
 * obstacles, enabling progressive chunked routing in no-worker fallback mode.
 */
export function ExecuteDiagramRouteBatch(
    request: DiagramLayoutJobRequest,
    nodePositions: Readonly<Record<string, DiagramPoint>>,
    startIndex: number,
    batchSize: number,
): { Routes: Record<string, DiagramLayoutJobRouteResult>; DegradedCount: number } {
    const sliceEdges = request.Edges.slice(startIndex, startIndex + batchSize);
    if (sliceEdges.length === 0) return { Routes: {}, DegradedCount: 0 };
    const { Nodes } = buildSyntheticNodesAndGroups(request, nodePositions);
    const labelSizeByText = new Map<string, DiagramSize>();
    for (const edge of sliceEdges) {
        if (edge.Label && edge.MeasuredLabelSize) {
            labelSizeByText.set(edge.Label, edge.MeasuredLabelSize);
        }
    }
    const routeMap = ComputeDiagramRoutes(
        {
            Nodes,
            Edges: buildSyntheticEdges(sliceEdges),
            Direction: request.Direction,
            DefaultRouting: request.DefaultRouting,
        },
        {
            DefaultDirection: request.Direction,
            DefaultRouting: request.DefaultRouting,
            EstimateLabelSize: (label) => (label ? (labelSizeByText.get(label) ?? EstimateDiagramEdgeLabelSize(label)) : { Width: 0, Height: 0 }),
        },
    );
    const { Serialized, DegradedCount } = serializeRouteMap(routeMap, sliceEdges);
    return { Routes: Serialized, DegradedCount };
}

/**
 * Applies a completed `DiagramLayoutJobResult` onto a cloned `DiagramDocument`,
 * strictly respecting node locks and locked layers.
 */
export function ApplyDiagramLayoutJobResult(
    doc: DiagramDocument,
    result: DiagramLayoutJobResult,
): DiagramDocument {
    const normalized = NormalizeDiagramDocument(doc, { wire: true });
    if (!DiagramIdsEqual(normalized.ID, result.DocumentID)) {
        throw new Error(`Layout job result DocumentID "${result.DocumentID}" does not match "${normalized.ID}"`);
    }
    const editable = EditableDiagramLayers(normalized);
    const posByKey = new Map<string, DiagramPoint>();
    for (const [id, pt] of Object.entries(result.NodePositions)) {
        posByKey.set(CanonicalDiagramKey(id), { X: Math.round(pt.X), Y: Math.round(pt.Y) });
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

    const cloned = CloneDiagramValue(normalized);
    cloned.Nodes = cloned.Nodes.map((n) => {
        if (n.Locked || !editable.Has(n.LayerID)) return n;
        if (result.PageID && !DiagramIdsEqual(n.PageID, result.PageID)) return n;
        const pt = posByKey.get(CanonicalDiagramKey(n.ID));
        return pt ? { ...n, Position: pt } : n;
    });
    cloned.Groups = cloned.Groups.map((g) => {
        if (g.Locked || !editable.Has(g.LayerID)) return g;
        if (result.PageID && !DiagramIdsEqual(g.PageID, result.PageID)) return g;
        const rect = groupByKey.get(CanonicalDiagramKey(g.ID));
        return rect ? { ...g, Position: { X: rect.X, Y: rect.Y }, Size: { Width: rect.Width, Height: rect.Height } } : g;
    });
    return cloned;
}
