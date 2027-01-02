/**
 * @fileoverview Pure L0 parser for visual diagram artifacts:
 * - MJ `DiagramDocument` JSON (`Nodes`, `Edges`, `Groups`, `Pages`, `Annotations`)
 * - MJ `Workflow` Flow draft JSON (`SchemaVersion: 1`, `Kind: 'Flow'`, `StepsByID`, `PathsByID`)
 * - MJ `Whiteboard` snapshot JSON (`Pages[].Items[]` / `Items[]` — stickies, shapes, connectors, text, markdown)
 * - Generic node-edge / Foblex / ReactFlow JSON (`nodes`, `edges`/`connections`/`links`)
 * - Excalidraw JSON (`type: 'excalidraw'`, `elements`)
 * - Mermaid JSON (`{ mermaid: '...' }`) or raw Mermaid syntax (`flowchart`, `graph`, `sequenceDiagram`, `stateDiagram`, `erDiagram`)
 *
 * Includes deterministic hierarchical auto-layout when nodes lack explicit positions so every
 * diagram renders cleanly in the native SVG viewer.
 */

import { StripHtmlComments } from './html-text';

/** Visual geometry shape rendered on the native SVG diagram canvas. */
export type ParsedDiagramNodeShape =
    | 'rect'
    | 'rounded'
    | 'diamond'
    | 'pill'
    | 'sticky'
    | 'card'
    | 'note';

/** Semantic status tone for a diagram node. */
export type ParsedDiagramNodeStatus = 'default' | 'success' | 'warning' | 'error' | 'active';

/** One normalized node positioned on a diagram page. */
export interface ParsedDiagramNode {
    readonly ID: string;
    readonly PageID: string;
    readonly Label: string;
    readonly Subtitle?: string;
    readonly Description?: string;
    readonly TypeLabel?: string;
    readonly Shape: ParsedDiagramNodeShape;
    readonly Status: ParsedDiagramNodeStatus;
    readonly X: number;
    readonly Y: number;
    readonly Width: number;
    readonly Height: number;
    readonly GroupID?: string;
}

/** One normalized directed or undirected connector between two nodes. */
export interface ParsedDiagramEdge {
    readonly ID: string;
    readonly PageID: string;
    readonly SourceNodeID: string;
    readonly TargetNodeID: string;
    readonly Label?: string;
    readonly Dashed: boolean;
    readonly Directed: boolean;
}

/** One normalized swimlane or group container. */
export interface ParsedDiagramGroup {
    readonly ID: string;
    readonly PageID: string;
    readonly Label: string;
    readonly X: number;
    readonly Y: number;
    readonly Width: number;
    readonly Height: number;
}

/** One page tab inside a multi-page diagram or whiteboard. */
export interface ParsedDiagramPage {
    readonly ID: string;
    readonly Name: string;
}

/** 2D coordinate on a diagram or whiteboard canvas. */
export interface ParsedDiagramPoint {
    readonly X: number;
    readonly Y: number;
}

/** One freehand ink stroke on a whiteboard page. */
export interface ParsedDiagramStroke {
    readonly ID: string;
    readonly PageID: string;
    readonly Points: readonly ParsedDiagramPoint[];
    readonly Color?: string;
    readonly StrokeWidth?: number;
}

/** One free-ended or partially anchored connector on a whiteboard page. */
export interface ParsedDiagramFreeEdge {
    readonly ID: string;
    readonly PageID: string;
    readonly Points: readonly ParsedDiagramPoint[];
    readonly Label?: string;
    readonly Dashed: boolean;
    readonly Directed: boolean;
    readonly Color?: string;
}

/** Complete normalized visual diagram model ready for {@link DiagramArtifactView}. */
export interface ParsedDiagramModel {
    readonly SourceKind: 'mj-diagram' | 'mj-workflow' | 'mj-whiteboard' | 'generic-graph' | 'excalidraw' | 'mermaid';
    readonly Title: string;
    readonly Description?: string;
    readonly Direction: 'horizontal' | 'vertical';
    readonly Pages: readonly ParsedDiagramPage[];
    readonly Nodes: readonly ParsedDiagramNode[];
    readonly Edges: readonly ParsedDiagramEdge[];
    readonly Groups: readonly ParsedDiagramGroup[];
    readonly Strokes?: readonly ParsedDiagramStroke[];
    readonly FreeEdges?: readonly ParsedDiagramFreeEdge[];
    readonly MermaidSource?: string;
}

const DEFAULT_NODE_WIDTH = 168; // Comfortable SVG box width for readable labels on mobile viewports
const DEFAULT_NODE_HEIGHT = 62; // Fits title + optional subtitle inside SVG node box
const LAYOUT_H_GAP = 56; // Horizontal clearance between sibling nodes in auto-layout
const LAYOUT_V_GAP = 64; // Vertical clearance between ranked layers in auto-layout
const LAYOUT_MARGIN = 24; // Outer canvas padding around auto-laid-out nodes

function isRecord(val: unknown): val is Record<string, unknown> {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function readStr(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
    for (const k of keys) {
        const v = obj[k];
        if (typeof v === 'string' && v.trim().length > 0) return v.trim();
    }
    return undefined;
}

function readNum(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
    for (const k of keys) {
        const v = obj[k];
        if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
    return undefined;
}

function normalizeShape(raw: unknown): ParsedDiagramNodeShape {
    const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (s.includes('diamond') || s.includes('decision') || s.includes('condition') || s.includes('branch')) return 'diamond';
    if (s.includes('ellipse') || s.includes('circle') || s.includes('pill') || s.includes('start') || s.includes('end') || s.includes('terminal')) return 'pill';
    if (s.includes('sticky')) return 'sticky';
    if (s.includes('entity') || s.includes('erd') || s.includes('card') || s.includes('table')) return 'card';
    if (s.includes('note') || s.includes('callout') || s.includes('text')) return 'note';
    if (s === 'rect' || s === 'rectangle') return 'rect';
    return 'rounded';
}

function normalizeStatus(raw: unknown): ParsedDiagramNodeStatus {
    const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (s === 'success' || s === 'complete' || s === 'completed' || s === 'ok' || s === 'done') return 'success';
    if (s === 'warning' || s === 'warn' || s === 'pending') return 'warning';
    if (s === 'error' || s === 'failed' || s === 'danger') return 'error';
    if (s === 'active' || s === 'running' || s === 'in-progress') return 'active';
    return 'default';
}

/** Deterministic hierarchical BFS auto-layout for nodes that lack explicit coordinates. */
function autoLayoutNodes(
    nodes: readonly Omit<ParsedDiagramNode, 'X' | 'Y'>[],
    edges: readonly ParsedDiagramEdge[],
    direction: 'horizontal' | 'vertical',
): ParsedDiagramNode[] {
    if (nodes.length === 0) return [];
    const incomingCount = new Map<string, number>();
    const outgoing = new Map<string, string[]>();
    for (const n of nodes) {
        incomingCount.set(n.ID, 0);
        outgoing.set(n.ID, []);
    }
    for (const e of edges) {
        if (outgoing.has(e.SourceNodeID) && incomingCount.has(e.TargetNodeID)) {
            outgoing.get(e.SourceNodeID)!.push(e.TargetNodeID);
            incomingCount.set(e.TargetNodeID, (incomingCount.get(e.TargetNodeID) ?? 0) + 1);
        }
    }

    const layerById = new Map<string, number>();
    const queue: string[] = [];
    for (const n of nodes) {
        if ((incomingCount.get(n.ID) ?? 0) === 0) {
            layerById.set(n.ID, 0);
            queue.push(n.ID);
        }
    }
    if (queue.length === 0) {
        layerById.set(nodes[0].ID, 0);
        queue.push(nodes[0].ID);
    }

    let head = 0;
    while (head < queue.length) {
        const curr = queue[head++];
        const currLayer = layerById.get(curr) ?? 0;
        for (const next of outgoing.get(curr) ?? []) {
            if (!layerById.has(next)) {
                layerById.set(next, currLayer + 1);
                queue.push(next);
            }
        }
    }
    for (const n of nodes) {
        if (!layerById.has(n.ID)) {
            layerById.set(n.ID, 0);
        }
    }

    const layers = new Map<number, Array<Omit<ParsedDiagramNode, 'X' | 'Y'>>>();
    for (const n of nodes) {
        const layer = layerById.get(n.ID) ?? 0;
        const bucket = layers.get(layer) ?? [];
        bucket.push(n);
        layers.set(layer, bucket);
    }

    const positioned: ParsedDiagramNode[] = [];
    const sortedLayerKeys = [...layers.keys()].sort((a, b) => a - b);
    for (const layerIdx of sortedLayerKeys) {
        const bucket = layers.get(layerIdx) ?? [];
        bucket.forEach((n, slotIdx) => {
            const x =
                direction === 'horizontal'
                    ? LAYOUT_MARGIN + layerIdx * (DEFAULT_NODE_WIDTH + LAYOUT_H_GAP)
                    : LAYOUT_MARGIN + slotIdx * (DEFAULT_NODE_WIDTH + LAYOUT_H_GAP);
            const y =
                direction === 'horizontal'
                    ? LAYOUT_MARGIN + slotIdx * (DEFAULT_NODE_HEIGHT + LAYOUT_V_GAP)
                    : LAYOUT_MARGIN + layerIdx * (DEFAULT_NODE_HEIGHT + LAYOUT_V_GAP);
            positioned.push({ ...n, X: x, Y: y });
        });
    }
    return positioned;
}

function parseMjDiagramDocument(obj: Record<string, unknown>): ParsedDiagramModel | null {
    if (!Array.isArray(obj.Nodes) || !Array.isArray(obj.Edges)) return null;

    const rawPages = Array.isArray(obj.Pages) ? obj.Pages.filter(isRecord) : [];
    const pages: ParsedDiagramPage[] =
        rawPages.length > 0
            ? rawPages.map((p, idx) => ({
                  ID: readStr(p, 'ID') ?? `page-${idx + 1}`,
                  Name: readStr(p, 'Name') ?? `Page ${idx + 1}`,
              }))
            : [{ ID: 'page-1', Name: 'Page 1' }];
    const defaultPageId = pages[0].ID;

    const rawLayers = Array.isArray(obj.Layers) ? obj.Layers.filter(isRecord) : [];
    const hiddenLayerIds = new Set<string>();
    for (const layer of rawLayers) {
        const layerId = readStr(layer, 'ID');
        if (layerId && layer.Visible === false) {
            hiddenLayerIds.add(layerId);
        }
    }
    const isHiddenByLayer = (rec: Record<string, unknown>): boolean => {
        const layerId = readStr(rec, 'LayerID');
        return Boolean(layerId && hiddenLayerIds.has(layerId));
    };

    const direction: 'horizontal' | 'vertical' = obj.Direction === 'horizontal' ? 'horizontal' : 'vertical';
    const rawNodes = obj.Nodes.filter(isRecord).filter((n) => !isHiddenByLayer(n));
    const rawEdges = obj.Edges.filter(isRecord).filter((e) => !isHiddenByLayer(e));
    const rawGroups = Array.isArray(obj.Groups) ? obj.Groups.filter(isRecord).filter((g) => !isHiddenByLayer(g)) : [];
    const rawAnnotations = Array.isArray(obj.Annotations)
        ? obj.Annotations.filter(isRecord).filter((a) => !isHiddenByLayer(a))
        : [];

    const visibleNodeIds = new Set<string>();
    let allHaveCoords = rawNodes.length > 0;
    const partialNodes = rawNodes.map((n, idx) => {
        const pos = isRecord(n.Position) ? n.Position : null;
        const size = isRecord(n.Size) ? n.Size : null;
        const x = pos ? readNum(pos, 'X', 'x') : undefined;
        const y = pos ? readNum(pos, 'Y', 'y') : undefined;
        if (x === undefined || y === undefined) allHaveCoords = false;
        const nodeId = readStr(n, 'ID') ?? `node-${idx + 1}`;
        visibleNodeIds.add(nodeId);
        return {
            ID: nodeId,
            PageID: readStr(n, 'PageID') ?? defaultPageId,
            Label: readStr(n, 'Label', 'Name') ?? `Node ${idx + 1}`,
            Subtitle: readStr(n, 'Subtitle'),
            Description: readStr(n, 'Description'),
            TypeLabel: readStr(n, 'Type', 'Kind'),
            Shape: normalizeShape(n.Kind ?? n.Type),
            Status: normalizeStatus(n.Status),
            Width: Math.max(100, size ? (readNum(size, 'Width', 'width') ?? DEFAULT_NODE_WIDTH) : DEFAULT_NODE_WIDTH),
            Height: Math.max(44, size ? (readNum(size, 'Height', 'height') ?? DEFAULT_NODE_HEIGHT) : DEFAULT_NODE_HEIGHT),
            GroupID: readStr(n, 'GroupID'),
            X: x ?? 0,
            Y: y ?? 0,
        };
    });

    const edges: ParsedDiagramEdge[] = rawEdges
        .filter((e) => e.Hidden !== true)
        .map((e, idx) => ({
            ID: readStr(e, 'ID') ?? `edge-${idx + 1}`,
            PageID: readStr(e, 'PageID') ?? defaultPageId,
            SourceNodeID: readStr(e, 'SourceNodeID') ?? '',
            TargetNodeID: readStr(e, 'TargetNodeID') ?? '',
            Label: readStr(e, 'Label', 'LabelDetail'),
            Dashed: e.LineStyle === 'dashed' || e.LineStyle === 'dotted',
            Directed: e.EndMarker !== 'none',
        }))
        .filter(
            (e) =>
                e.SourceNodeID.length > 0 &&
                e.TargetNodeID.length > 0 &&
                visibleNodeIds.has(e.SourceNodeID) &&
                visibleNodeIds.has(e.TargetNodeID),
        );

    const laidOutNodes = allHaveCoords ? partialNodes : autoLayoutNodes(partialNodes, edges, direction);

    // Parse canonical `Annotations` (sticky, callout, label) so annotation-bearing and annotation-only pages render.
    const annotationNodes: ParsedDiagramNode[] = rawAnnotations.map((a, idx) => {
        const pos = isRecord(a.Position) ? a.Position : {};
        const size = isRecord(a.Size) ? a.Size : {};
        const annKind = (readStr(a, 'Kind') ?? 'label').toLowerCase();
        const shape: ParsedDiagramNodeShape = annKind === 'sticky' ? 'sticky' : 'note';
        const tone = readStr(a, 'Tone')?.toLowerCase();
        const status: ParsedDiagramNodeStatus =
            tone === 'success' || tone === 'positive'
                ? 'success'
                : tone === 'warning' || tone === 'warn'
                  ? 'warning'
                  : tone === 'danger' || tone === 'error'
                    ? 'error'
                    : 'default';
        return {
            ID: readStr(a, 'ID') ?? `annotation-${idx + 1}`,
            PageID: readStr(a, 'PageID') ?? defaultPageId,
            Label: readStr(a, 'Text', 'Label') ?? 'Note',
            Description: readStr(a, 'Text'),
            TypeLabel: annKind,
            Shape: shape,
            Status: status,
            X: readNum(pos, 'X', 'x') ?? LAYOUT_MARGIN + idx * 180,
            Y: readNum(pos, 'Y', 'y') ?? LAYOUT_MARGIN,
            Width: Math.max(110, readNum(size, 'Width', 'width') ?? 160),
            Height: Math.max(44, readNum(size, 'Height', 'height') ?? 64),
        };
    });

    const nodes = [...laidOutNodes, ...annotationNodes];

    const groups: ParsedDiagramGroup[] = rawGroups.map((g, idx) => {
        const pos = isRecord(g.Position) ? g.Position : {};
        const size = isRecord(g.Size) ? g.Size : {};
        return {
            ID: readStr(g, 'ID') ?? `group-${idx + 1}`,
            PageID: readStr(g, 'PageID') ?? defaultPageId,
            Label: readStr(g, 'Label', 'Name') ?? `Group ${idx + 1}`,
            X: readNum(pos, 'X', 'x') ?? 0,
            Y: readNum(pos, 'Y', 'y') ?? 0,
            Width: readNum(size, 'Width', 'width') ?? 260,
            Height: readNum(size, 'Height', 'height') ?? 180,
        };
    });

    return {
        SourceKind: 'mj-diagram',
        Title: readStr(obj, 'Title', 'Name') ?? 'Diagram',
        Description: readStr(obj, 'Description'),
        Direction: direction,
        Pages: pages,
        Nodes: nodes,
        Edges: edges,
        Groups: groups,
    };
}

function parseMjWorkflowDraft(obj: Record<string, unknown>): ParsedDiagramModel | null {
    if (obj.Kind !== 'Flow' || !isRecord(obj.StepsByID)) return null;
    const agent = isRecord(obj.Agent) ? obj.Agent : {};
    const stepsById = obj.StepsByID;
    const pathsById = isRecord(obj.PathsByID) ? obj.PathsByID : {};
    const pageId = 'workflow-main';

    const edges: ParsedDiagramEdge[] = [];
    for (const [pathId, rawPath] of Object.entries(pathsById)) {
        if (!isRecord(rawPath)) continue;
        const src = readStr(rawPath, 'OriginStepID', 'SourceStepID', 'FromStepID');
        const dst = readStr(rawPath, 'DestinationStepID', 'TargetStepID', 'ToStepID');
        if (!src || !dst) continue;
        edges.push({
            ID: readStr(rawPath, 'ID') ?? pathId,
            PageID: pageId,
            SourceNodeID: src,
            TargetNodeID: dst,
            Label: readStr(rawPath, 'Condition', 'Label', 'Name'),
            Dashed: Boolean(readStr(rawPath, 'Condition')),
            Directed: true,
        });
    }

    const rawNodes: Array<Omit<ParsedDiagramNode, 'X' | 'Y'>> = [];
    for (const [stepId, rawStep] of Object.entries(stepsById)) {
        if (!isRecord(rawStep)) continue;
        const stepType = readStr(rawStep, 'StepType', 'Type') ?? 'Step';
        rawNodes.push({
            ID: readStr(rawStep, 'ID') ?? stepId,
            PageID: pageId,
            Label: readStr(rawStep, 'Name', 'Label') ?? stepId,
            Subtitle: stepType,
            Description: readStr(rawStep, 'Description'),
            TypeLabel: stepType,
            Shape: normalizeShape(stepType),
            Status: normalizeStatus(rawStep.Status),
            Width: DEFAULT_NODE_WIDTH,
            Height: DEFAULT_NODE_HEIGHT,
        });
    }

    const nodes = autoLayoutNodes(rawNodes, edges, 'vertical');
    return {
        SourceKind: 'mj-workflow',
        Title: readStr(agent, 'Name') ?? readStr(obj, 'Title', 'Name') ?? 'Workflow',
        Description: readStr(agent, 'Description') ?? readStr(obj, 'Description'),
        Direction: 'vertical',
        Pages: [{ ID: pageId, Name: 'Workflow' }],
        Nodes: nodes,
        Edges: edges,
        Groups: [],
    };
}

function parsePoint(raw: unknown): ParsedDiagramPoint | null {
    if (Array.isArray(raw) && raw.length >= 2) {
        const x = Number(raw[0]);
        const y = Number(raw[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) return { X: x, Y: y };
        return null;
    }
    if (!isRecord(raw)) return null;
    const x = readNum(raw, 'X', 'x');
    const y = readNum(raw, 'Y', 'y');
    if (x !== undefined && y !== undefined) return { X: x, Y: y };
    return null;
}

function parsePointArray(raw: unknown): ParsedDiagramPoint[] {
    if (!Array.isArray(raw)) return [];
    const pts: ParsedDiagramPoint[] = [];
    for (const entry of raw) {
        const pt = parsePoint(entry);
        if (pt) pts.push(pt);
    }
    return pts;
}

function parseWhiteboardItems(
    items: readonly unknown[],
    pageId: string,
    nodesOut: ParsedDiagramNode[],
    edgesOut: ParsedDiagramEdge[],
    strokesOut: ParsedDiagramStroke[],
    freeEdgesOut: ParsedDiagramFreeEdge[],
): void {
    const pendingConnectors: Array<{ ID: string; Raw: Record<string, unknown> }> = [];
    const pageNodesById = new Map<string, ParsedDiagramNode>();

    items.forEach((raw, idx) => {
        if (!isRecord(raw) || typeof raw.Kind !== 'string') return;
        const id = readStr(raw, 'ID', 'id') ?? `wb-${pageId}-${idx + 1}`;
        const kind = raw.Kind.toLowerCase();
        if (kind === 'connector') {
            pendingConnectors.push({ ID: id, Raw: raw });
            return;
        }
        if (kind === 'ink') {
            const rawPts = parsePointArray(raw.Points ?? raw.points);
            if (rawPts.length >= 2) {
                const offsetX = readNum(raw, 'X', 'x') ?? 0;
                const offsetY = readNum(raw, 'Y', 'y') ?? 0;
                // Canonical MJ whiteboard ink stores absolute points (X/Y typically 0), while relative strokes shift by X/Y.
                const pts =
                    offsetX !== 0 || offsetY !== 0
                        ? rawPts.map((p) => ({ X: p.X + offsetX, Y: p.Y + offsetY }))
                        : rawPts;
                strokesOut.push({
                    ID: id,
                    PageID: pageId,
                    Points: pts,
                    Color: readStr(raw, 'Color', 'color'),
                    StrokeWidth: readNum(raw, 'StrokeWidth', 'strokeWidth', 'Width') ?? 2.4,
                });
            }
            return;
        }
        const x = readNum(raw, 'X', 'x') ?? 0;
        const y = readNum(raw, 'Y', 'y') ?? 0;
        const w = Math.max(110, readNum(raw, 'W', 'w', 'Width', 'width') ?? DEFAULT_NODE_WIDTH);
        const h = Math.max(52, readNum(raw, 'H', 'h', 'Height', 'height') ?? DEFAULT_NODE_HEIGHT);
        const label =
            readStr(raw, 'Label', 'Title', 'Name', 'Text', 'label', 'title', 'text') ??
            (kind === 'markdown' ? readStr(raw, 'Markdown', 'markdown')?.slice(0, 80) : undefined) ??
            kind;
        const shape: ParsedDiagramNodeShape =
            kind === 'sticky'
                ? 'sticky'
                : kind === 'shape'
                  ? normalizeShape(raw.Shape)
                  : kind === 'text' || kind === 'markdown'
                    ? 'note'
                    : 'card';
        const node: ParsedDiagramNode = {
            ID: id,
            PageID: pageId,
            Label: label,
            Subtitle: readStr(raw, 'Sub', 'Author', 'author'),
            Description: readStr(raw, 'Markdown', 'markdown', 'Text', 'text'),
            TypeLabel: kind,
            Shape: shape,
            Status: raw.Author === 'agent' || raw.author === 'agent' ? 'active' : 'default',
            X: x,
            Y: y,
            Width: w,
            Height: h,
        };
        nodesOut.push(node);
        pageNodesById.set(node.ID, node);
    });

    for (const { ID: id, Raw: raw } of pendingConnectors) {
        const fromId = readStr(raw, 'FromItemID', 'fromItemId', 'from');
        const toId = readStr(raw, 'ToItemID', 'toItemId', 'to');
        const label = readStr(raw, 'Label', 'label', 'Text', 'text');
        const dashed = raw.Dashed === true || raw.dashed === true;
        if (fromId && toId && pageNodesById.has(fromId) && pageNodesById.has(toId)) {
            edgesOut.push({
                ID: id,
                PageID: pageId,
                SourceNodeID: fromId,
                TargetNodeID: toId,
                ...(label ? { Label: label } : {}),
                Dashed: dashed,
                Directed: true,
            });
            continue;
        }
        // Free-ended or half-anchored connector: resolve coordinates from endpoints / anchored nodes / waypoints.
        const fromNode = fromId ? pageNodesById.get(fromId) : undefined;
        const toNode = toId ? pageNodesById.get(toId) : undefined;
        const fromPt =
            parsePoint(raw.FromPoint ?? raw.fromPoint) ??
            (fromNode
                ? { X: fromNode.X + fromNode.Width / 2, Y: fromNode.Y + fromNode.Height / 2 }
                : null);
        const toPt =
            parsePoint(raw.ToPoint ?? raw.toPoint) ??
            (toNode
                ? { X: toNode.X + toNode.Width / 2, Y: toNode.Y + toNode.Height / 2 }
                : null);
        const waypoints = parsePointArray(raw.Waypoints ?? raw.waypoints);
        const explicitPts = parsePointArray(raw.Points ?? raw.points);
        const pts: ParsedDiagramPoint[] =
            fromPt && toPt
                ? [fromPt, ...waypoints, toPt]
                : explicitPts.length >= 2
                  ? explicitPts
                  : [];
        if (pts.length >= 2) {
            freeEdgesOut.push({
                ID: id,
                PageID: pageId,
                Points: pts,
                ...(label ? { Label: label } : {}),
                Dashed: dashed,
                Directed: true,
                Color: readStr(raw, 'Color', 'color'),
            });
        }
    }
}

function parseMjWhiteboard(obj: Record<string, unknown>, typeName: string): ParsedDiagramModel | null {
    const rawPages = Array.isArray(obj.Pages) ? obj.Pages.filter(isRecord) : null;
    const flatItems = Array.isArray(obj.Items) ? obj.Items : null;
    const isWhiteboardType = typeName.trim().toLowerCase().includes('whiteboard');
    const pagesHaveItems = Boolean(rawPages && rawPages.some((p) => Array.isArray(p.Items)));
    const flatLooksWhiteboard = Boolean(
        flatItems && flatItems.some((i) => isRecord(i) && typeof i.Kind === 'string' && ['sticky', 'shape', 'connector', 'ink', 'text', 'markdown'].includes(i.Kind.toLowerCase())),
    );
    if (!pagesHaveItems && !flatLooksWhiteboard && !isWhiteboardType) return null;
    if (!pagesHaveItems && !flatItems) return null;

    const pages: ParsedDiagramPage[] = [];
    const nodes: ParsedDiagramNode[] = [];
    const edges: ParsedDiagramEdge[] = [];
    const strokes: ParsedDiagramStroke[] = [];
    const freeEdges: ParsedDiagramFreeEdge[] = [];

    if (rawPages && pagesHaveItems) {
        rawPages.forEach((p, idx) => {
            const pid = readStr(p, 'ID') ?? `page-${idx + 1}`;
            pages.push({ ID: pid, Name: readStr(p, 'Name') ?? `Page ${idx + 1}` });
            if (Array.isArray(p.Items)) {
                parseWhiteboardItems(p.Items, pid, nodes, edges, strokes, freeEdges);
            }
        });
    } else if (flatItems) {
        pages.push({ ID: 'page-1', Name: 'Page 1' });
        parseWhiteboardItems(flatItems, 'page-1', nodes, edges, strokes, freeEdges);
    }

    if (nodes.length === 0 && strokes.length === 0 && freeEdges.length === 0 && !isWhiteboardType) return null;
    return {
        SourceKind: 'mj-whiteboard',
        Title: readStr(obj, 'Title', 'Name') ?? 'Whiteboard',
        Direction: 'horizontal',
        Pages: pages.length > 0 ? pages : [{ ID: 'page-1', Name: 'Page 1' }],
        Nodes: nodes,
        Edges: edges,
        Groups: [],
        ...(strokes.length > 0 ? { Strokes: strokes } : {}),
        ...(freeEdges.length > 0 ? { FreeEdges: freeEdges } : {}),
    };
}

function parseExcalidraw(obj: Record<string, unknown>): ParsedDiagramModel | null {
    if (obj.type !== 'excalidraw' || !Array.isArray(obj.elements)) return null;
    const rawEls = obj.elements.filter(isRecord).filter((e) => e.isDeleted !== true);
    const textByContainer = new Map<string, string>();
    for (const el of rawEls) {
        if (el.type === 'text' && typeof el.containerId === 'string' && typeof el.text === 'string') {
            textByContainer.set(el.containerId, el.text.trim());
        }
    }

    const nodes: ParsedDiagramNode[] = [];
    const edges: ParsedDiagramEdge[] = [];
    const pageId = 'excalidraw-1';

    rawEls.forEach((el, idx) => {
        const t = typeof el.type === 'string' ? el.type : '';
        const id = readStr(el, 'id') ?? `ex-${idx + 1}`;
        if (t === 'arrow' || t === 'line') {
            const start = isRecord(el.startBinding) ? readStr(el.startBinding, 'elementId') : undefined;
            const end = isRecord(el.endBinding) ? readStr(el.endBinding, 'elementId') : undefined;
            if (start && end) {
                edges.push({
                    ID: id,
                    PageID: pageId,
                    SourceNodeID: start,
                    TargetNodeID: end,
                    Label: textByContainer.get(id),
                    Dashed: el.strokeStyle === 'dashed' || el.strokeStyle === 'dotted',
                    Directed: t === 'arrow',
                });
            }
            return;
        }
        if (t === 'text' && typeof el.containerId === 'string') return;
        const label = textByContainer.get(id) ?? readStr(el, 'text', 'label') ?? t;
        nodes.push({
            ID: id,
            PageID: pageId,
            Label: label,
            TypeLabel: t,
            Shape: normalizeShape(t),
            Status: 'default',
            X: readNum(el, 'x') ?? 0,
            Y: readNum(el, 'y') ?? 0,
            Width: Math.max(96, readNum(el, 'width') ?? DEFAULT_NODE_WIDTH),
            Height: Math.max(44, readNum(el, 'height') ?? DEFAULT_NODE_HEIGHT),
        });
    });

    if (nodes.length === 0) return null;
    return {
        SourceKind: 'excalidraw',
        Title: readStr(obj, 'title', 'name') ?? 'Diagram',
        Direction: 'horizontal',
        Pages: [{ ID: pageId, Name: 'Canvas' }],
        Nodes: nodes,
        Edges: edges,
        Groups: [],
    };
}

function parseGenericGraph(obj: Record<string, unknown>): ParsedDiagramModel | null {
    const rawNodes = Array.isArray(obj.nodes) ? obj.nodes.filter(isRecord) : null;
    const rawEdges = Array.isArray(obj.edges)
        ? obj.edges.filter(isRecord)
        : Array.isArray(obj.connections)
          ? obj.connections.filter(isRecord)
          : Array.isArray(obj.links)
            ? obj.links.filter(isRecord)
            : null;
    if (!rawNodes || rawNodes.length === 0) return null;
    if (!rawEdges) return null;

    const pageId = 'graph-1';
    const edges: ParsedDiagramEdge[] = rawEdges
        .map((e, idx) => ({
            ID: readStr(e, 'id', 'ID') ?? `edge-${idx + 1}`,
            PageID: pageId,
            SourceNodeID: readStr(e, 'source', 'from', 'sourceNodeId', 'SourceNodeID') ?? '',
            TargetNodeID: readStr(e, 'target', 'to', 'targetNodeId', 'TargetNodeID') ?? '',
            Label: readStr(e, 'label', 'Label'),
            Dashed: e.dashed === true || e.style === 'dashed',
            Directed: e.directed !== false,
        }))
        .filter((e) => e.SourceNodeID.length > 0 && e.TargetNodeID.length > 0);

    let allHaveCoords = true;
    const partialNodes = rawNodes.map((n, idx) => {
        const pos = isRecord(n.position) ? n.position : n;
        const data = isRecord(n.data) ? n.data : {};
        const x = readNum(pos, 'x', 'X');
        const y = readNum(pos, 'y', 'Y');
        if (x === undefined || y === undefined) allHaveCoords = false;
        return {
            ID: readStr(n, 'id', 'ID') ?? `node-${idx + 1}`,
            PageID: pageId,
            Label: readStr(n, 'label', 'name', 'title') ?? readStr(data, 'label', 'name', 'title') ?? `Node ${idx + 1}`,
            Subtitle: readStr(n, 'subtitle') ?? readStr(data, 'subtitle'),
            Description: readStr(n, 'description') ?? readStr(data, 'description'),
            TypeLabel: readStr(n, 'type', 'kind'),
            Shape: normalizeShape(n.shape ?? n.type ?? n.kind),
            Status: normalizeStatus(n.status ?? data.status),
            Width: Math.max(100, readNum(n, 'width') ?? DEFAULT_NODE_WIDTH),
            Height: Math.max(44, readNum(n, 'height') ?? DEFAULT_NODE_HEIGHT),
            X: x ?? 0,
            Y: y ?? 0,
        };
    });

    const direction: 'horizontal' | 'vertical' =
        String(obj.direction ?? '').toLowerCase() === 'lr' || obj.direction === 'horizontal'
            ? 'horizontal'
            : 'vertical';
    const nodes = allHaveCoords ? partialNodes : autoLayoutNodes(partialNodes, edges, direction);

    return {
        SourceKind: 'generic-graph',
        Title: readStr(obj, 'title', 'name') ?? 'Diagram',
        Description: readStr(obj, 'description'),
        Direction: direction,
        Pages: [{ ID: pageId, Name: 'Diagram' }],
        Nodes: nodes,
        Edges: edges,
        Groups: [],
    };
}

/** True when a raw string starts with a recognizable Mermaid diagram header. */
export function LooksLikeMermaidDiagram(raw: string): boolean {
    return hasMermaidHeader(StripHtmlComments(raw ?? '').trim());
}

function hasMermaidHeader(trimmed: string): boolean {
    return /^(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)\b|^sequenceDiagram\b|^stateDiagram(?:-v2)?\b|^erDiagram\b|^classDiagram\b/i.test(
        trimmed,
    );
}

function cleanMermaidNodeToken(
    token: string,
): { ID: string; Label: string; Shape: ParsedDiagramNodeShape; HasExplicitLabel: boolean } {
    const trimmed = token.trim();
    const patterns: Array<{ Re: RegExp; Shape: ParsedDiagramNodeShape }> = [
        { Re: /^([A-Za-z0-9_-]+)\(\[([^\]]+)\]\)$/, Shape: 'pill' },
        { Re: /^([A-Za-z0-9_-]+)\(\(([^)]+)\)\)$/, Shape: 'pill' },
        { Re: /^([A-Za-z0-9_-]+)\{([^}]+)\}$/, Shape: 'diamond' },
        { Re: /^([A-Za-z0-9_-]+)\[([^\]]+)\]$/, Shape: 'rect' },
        { Re: /^([A-Za-z0-9_-]+)\(([^)]+)\)$/, Shape: 'rounded' },
    ];
    for (const p of patterns) {
        const m = p.Re.exec(trimmed);
        if (m) {
            return { ID: m[1], Label: m[2].replace(/^["']|["']$/g, '').trim(), Shape: p.Shape, HasExplicitLabel: true };
        }
    }
    const bareId = trimmed.replace(/[^A-Za-z0-9_-]/g, '') || 'node';
    return { ID: bareId, Label: trimmed.replace(/^["']|["']$/g, ''), Shape: 'rounded', HasExplicitLabel: false };
}

const MERMAID_ARROWS = ['-->', '-.->', '==>', '---'];

/** Parses common Mermaid syntax (flowchart, graph, sequence, state) into a visual diagram model. */
export function ParseMermaidText(source: string, title?: string): ParsedDiagramModel | null {
    const trimmed = StripHtmlComments(source ?? '').trim();
    if (!hasMermaidHeader(trimmed)) return null;

    const lines = trimmed
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('%%'));

    const header = lines[0] ?? '';
    const direction: 'horizontal' | 'vertical' = /\b(?:LR|RL)\b/i.test(header) ? 'horizontal' : 'vertical';
    const pageId = 'mermaid-1';
    const nodeMap = new Map<string, Omit<ParsedDiagramNode, 'X' | 'Y'>>();
    const explicitLabeledIds = new Set<string>();
    const edges: ParsedDiagramEdge[] = [];

    const ensureNode = (rawToken: string) => {
        const parsed = cleanMermaidNodeToken(rawToken);
        const existing = nodeMap.get(parsed.ID);
        if (!existing || (!explicitLabeledIds.has(parsed.ID) && parsed.HasExplicitLabel)) {
            nodeMap.set(parsed.ID, {
                ID: parsed.ID,
                PageID: pageId,
                Label: parsed.Label,
                Shape: parsed.Shape,
                Status: 'default',
                Width: DEFAULT_NODE_WIDTH,
                Height: DEFAULT_NODE_HEIGHT,
            });
            if (parsed.HasExplicitLabel) {
                explicitLabeledIds.add(parsed.ID);
            }
        }
        return parsed.ID;
    };

    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (/^(?:subgraph|end|style|classDef|class|linkStyle|direction)\b/i.test(line)) continue;

        // Sequence diagram: `Alice ->> Bob: Hello`
        const seqMatch = /^([A-Za-z0-9_ -]+?)\s*(->>|-->>|->|-->)\s*([A-Za-z0-9_ -]+?)\s*:\s*(.+)$/.exec(line);
        if (seqMatch && /^sequenceDiagram/i.test(header)) {
            const src = ensureNode(seqMatch[1].trim());
            const dst = ensureNode(seqMatch[3].trim());
            edges.push({
                ID: `m-edge-${edges.length + 1}`,
                PageID: pageId,
                SourceNodeID: src,
                TargetNodeID: dst,
                Label: seqMatch[4].trim(),
                Dashed: seqMatch[2].startsWith('--'),
                Directed: true,
            });
            continue;
        }

        // Flowchart / State arrow(s), including chained links: `A --> B --> C` or `A -->|Yes| B -.-> C` or `A -- Yes --> B`
        const segments: string[] = [];
        const ops: Array<{ Arrow: string; Label?: string }> = [];
        let lastIdx = 0;
        for (let cursor = 0; cursor < line.length; cursor++) {
            const arrow = MERMAID_ARROWS.find((token) => line.startsWith(token, cursor));
            if (!arrow) continue;
            const segment = line.slice(lastIdx, cursor);
            const before = /--\s([^-\n]+)\s$/.exec(segment);
            segments.push(segment.slice(0, before?.index).trim());
            lastIdx = cursor + arrow.length;
            const after = before ? null : /^\s*\|([^|]+)\|/.exec(line.slice(lastIdx));
            const label = (before?.[1] ?? after?.[1])?.trim() || undefined;
            ops.push({ Arrow: arrow, Label: label });
            lastIdx += after?.[0].length ?? 0;
            cursor = lastIdx - 1;
        }
        if (ops.length > 0) {
            segments.push(line.slice(lastIdx).trim());
            if (segments.every((seg) => seg.length > 0)) {
                for (let sIdx = 0; sIdx < ops.length; sIdx++) {
                    const src = ensureNode(segments[sIdx]);
                    const dst = ensureNode(segments[sIdx + 1]);
                    edges.push({
                        ID: `m-edge-${edges.length + 1}`,
                        PageID: pageId,
                        SourceNodeID: src,
                        TargetNodeID: dst,
                        ...(ops[sIdx].Label ? { Label: ops[sIdx].Label } : {}),
                        Dashed: ops[sIdx].Arrow === '-.->',
                        Directed: ops[sIdx].Arrow !== '---',
                    });
                }
                continue;
            }
        }

        // Standalone labeled node declaration
        if (/^[A-Za-z0-9_-]+[\[\(\{].+[\]\)\}]$/.test(line)) {
            ensureNode(line);
        }
    }

    const rawNodes = [...nodeMap.values()];
    if (rawNodes.length === 0) return null;
    const nodes = autoLayoutNodes(rawNodes, edges, direction);

    return {
        SourceKind: 'mermaid',
        Title: title || 'Mermaid Diagram',
        Direction: direction,
        Pages: [{ ID: pageId, Name: 'Diagram' }],
        Nodes: nodes,
        Edges: edges,
        Groups: [],
        MermaidSource: trimmed,
    };
}

/**
 * Attempts to parse an already-parsed JSON object as a visual diagram (MJ Diagram, Workflow,
 * Whiteboard, Excalidraw, Foblex/generic node-edge graph, or Mermaid-wrapped JSON).
 */
export function ParseDiagramArtifact(parsed: unknown, typeName: string = ''): ParsedDiagramModel | null {
    if (!isRecord(parsed)) return null;

    // 1. MJ Workflow Flow draft
    const workflow = parseMjWorkflowDraft(parsed);
    if (workflow) return workflow;

    // 2. MJ DiagramDocument
    const mjDiagram = parseMjDiagramDocument(parsed);
    if (mjDiagram) return mjDiagram;

    // 3. MJ Whiteboard
    const whiteboard = parseMjWhiteboard(parsed, typeName);
    if (whiteboard) return whiteboard;

    // 4. Excalidraw
    const excalidraw = parseExcalidraw(parsed);
    if (excalidraw) return excalidraw;

    // 5. Mermaid-in-JSON: { mermaid: "flowchart TD..." } or { diagram: "graph LR..." }
    const mermaidStr = readStr(parsed, 'mermaid', 'mermaidCode', 'diagram', 'code');
    if (mermaidStr && LooksLikeMermaidDiagram(mermaidStr)) {
        return ParseMermaidText(mermaidStr, readStr(parsed, 'title', 'name'));
    }

    // 6. Generic node-edge graph (Foblex / ReactFlow / custom)
    return parseGenericGraph(parsed);
}
