/**
 * Pure L0 layout & spatial alignment engine for `@memberjunction/diagram-core`:
 * - Label-aware hierarchical auto-layout (Dagre LR/TB + dynamic rank-gutter expansion)
 * - Node alignment (`AlignDiagramNodes`) and equal-gap distribution (`DistributeDiagramNodes`)
 * - Grid snapping (`SnapPointToGrid`) and magnetic alignment snap guides (`ComputeAlignmentGuides`)
 * - Container / swimlane auto-sizing (`ComputeGroupBoundsForChildren`, `AutoSizeDiagramGroups`)
 */
import dagre from '@dagrejs/dagre';
import { CanonicalDiagramKey, CloneDiagramValue, DiagramIdMap, DiagramIdSet, DiagramIdsEqual } from './ids.js';
import type { DiagramNodeSizeLookup } from './routing.js';
import type {
    DiagramAlignment,
    DiagramDistributionAxis,
    DiagramDocument,
    DiagramEdge,
    DiagramGroup,
    DiagramLayoutDirection,
    DiagramNode,
    DiagramPoint,
    DiagramRect,
    DiagramSide,
    DiagramSize,
    DiagramSnapGuide,
} from './types.js';

/** Default node card width (px) used during hierarchical layout when unmeasured. */
export const DEFAULT_DIAGRAM_NODE_WIDTH = 240;
/** Default node card height (px) allowing comfortable multi-line titles and badges. */
export const DEFAULT_DIAGRAM_NODE_HEIGHT = 100;
/** Minimum node width (px) enforced when computing hierarchical spacing so cards never collapse. */
const MIN_LAYOUT_NODE_WIDTH_PX = 80;
/** Minimum node height (px) enforced when computing hierarchical spacing. */
const MIN_LAYOUT_NODE_HEIGHT_PX = 44;
/** Generous perpendicular spacing (px) between sibling branches so orthogonal elbows breathe. */
export const DEFAULT_DIAGRAM_NODE_SEPARATION = 108;
/** Base clear horizontal gutter (px) between consecutive columns in left-to-right layouts. */
export const DEFAULT_HORIZONTAL_RANK_GUTTER = 168;
/** Base clear vertical gutter (px) between consecutive rows in top-to-bottom layouts. */
export const DEFAULT_VERTICAL_RANK_GUTTER = 124;
/** Extra breathing room (px) added around an edge label pill inside a rank gutter. */
const LABEL_GUTTER_PADDING_PX = 56;
/** Approximate glyph advance width (px) at 11-12px medium UI font for pill width estimation. */
const LABEL_CHAR_WIDTH_PX = 6.8;
/** Horizontal padding + border allowance (px) inside an edge label pill. */
const LABEL_PILL_CHROME_PX = 36;
/** Minimum estimated pill width (px) used when expanding rank gutters for short edge labels. */
const MIN_LABEL_PILL_WIDTH_PX = 76;
/** Maximum estimated pill width (px) capping gutter expansion for unusually verbose labels. */
const MAX_LABEL_PILL_WIDTH_PX = 300;
/** Fixed estimated height (px) for a single-line edge label pill. */
const LABEL_PILL_HEIGHT_PX = 30;
/** Outer margin (px) around the perimeter of an auto-arranged diagram. */
const LAYOUT_MARGIN_PX = 48;
/** Coordinate tolerance (px) for clustering mixed-size cards into the same topological rank. */
const RANK_CLUSTER_EPSILON_PX = 24;
/** Default inner padding (px) around member nodes inside an auto-sized group or swimlane. */
export const DEFAULT_GROUP_PADDING_PX = 32;
/** Default header bar height (px) reserved at the top of an auto-sized group or swimlane. */
export const DEFAULT_GROUP_HEADER_HEIGHT_PX = 44;
/** Default minimum empty group width (px) when a group has zero member nodes. */
const MIN_GROUP_WIDTH_PX = 260;
/** Default minimum empty group height (px) when a group has zero member nodes. */
const MIN_GROUP_HEIGHT_PX = 160;
/** Default snap threshold (px) for magnetic alignment guide detection during dragging. */
export const DEFAULT_ALIGNMENT_SNAP_THRESHOLD_PX = 8;
/** Maximum nested group depth guard preventing infinite recursion on malformed cyclic group graphs. */
const MAX_GROUP_NESTING_DEPTH = 32;

/** Minimal node shape accepted by `ComputeHierarchicalLayout`. */
export interface DiagramLayoutNodeInput {
    ID: string;
    Size?: Partial<DiagramSize>;
    /** Optional explicit group ID for compound/cluster hierarchical layout. */
    GroupID?: string | null;
}

/** Minimal group descriptor accepted by `ComputeHierarchicalLayout` for compound layout. */
export interface DiagramLayoutGroupInput {
    ID: string;
    ParentGroupID?: string | null;
}

/** Minimal edge shape accepted by `ComputeHierarchicalLayout`. */
export interface DiagramLayoutEdgeInput {
    SourceNodeID: string;
    TargetNodeID: string;
    Label?: string;
}

/** Optional tuning overrides for `ComputeHierarchicalLayout`. */
export interface DiagramHierarchicalLayoutOptions {
    Direction?: DiagramLayoutDirection;
    MeasuredSizes?: DiagramNodeSizeLookup;
    NodeSeparation?: number;
    EdgeSeparation?: number;
    HorizontalRankGutter?: number;
    VerticalRankGutter?: number;
    MinNodeWidth?: number;
    MinNodeHeight?: number;
    DefaultNodeWidth?: number;
    DefaultNodeHeight?: number;
    Margin?: number;
    /** Optional explicit group hierarchy enabling compound cluster placement in Dagre. */
    Groups?: readonly DiagramLayoutGroupInput[];
}

/** Optional tuning overrides and v2 page/layer scope filters for `AutoLayoutDiagramDocument`. */
export interface DiagramDocumentLayoutOptions extends DiagramHierarchicalLayoutOptions {
    /** Optional page filter when laying out a multi-page v2 document. */
    PageID?: string;
    /** Optional layer filter when laying out a multi-layer v2 document. */
    LayerID?: string;
}

/** Normalizes shorthand (`'TB'`, `'LR'`) and canonical layout directions to `DiagramLayoutDirection`. */
export function NormalizeDiagramLayoutDirection(
    direction: DiagramLayoutDirection | 'TB' | 'LR' | undefined,
): DiagramLayoutDirection | undefined {
    if (direction === 'TB' || direction === 'vertical') return 'vertical';
    if (direction === 'LR' || direction === 'horizontal') return 'horizontal';
    return undefined;
}

/** Result of `ComputeHierarchicalLayout`, preserving caller node IDs as keys. */
export interface DiagramLayoutResult {
    Positions: Map<string, DiagramPoint>;
}

/** Estimates rendered pill dimensions for an edge label string without DOM measurement. */
export function EstimateDiagramEdgeLabelSize(label: string | undefined | null): DiagramSize {
    const trimmed = (label ?? '').trim();
    if (!trimmed) return { Width: 0, Height: 0 };
    const raw = Math.round(trimmed.length * LABEL_CHAR_WIDTH_PX + LABEL_PILL_CHROME_PX);
    return {
        Width: Math.min(MAX_LABEL_PILL_WIDTH_PX, Math.max(MIN_LABEL_PILL_WIDTH_PX, raw)),
        Height: LABEL_PILL_HEIGHT_PX,
    };
}

/**
 * Pure label-aware Visio/Lucidchart-caliber hierarchical layout:
 * 1. Runs Dagre with canonical UUID-safe keys and measured card dimensions.
 * 2. Expands consecutive rank gutters whenever an edge between adjacent ranks carries
 *    a label so edge label pills always sit in clear whitespace and never clip cards.
 */
export function ComputeHierarchicalLayout(
    nodes: readonly DiagramLayoutNodeInput[],
    edges: readonly DiagramLayoutEdgeInput[],
    options?: DiagramHierarchicalLayoutOptions,
): DiagramLayoutResult {
    const positions = new Map<string, DiagramPoint>();
    if (nodes.length === 0) return { Positions: positions };

    const direction = options?.Direction ?? 'horizontal';
    const isHoriz = direction === 'horizontal';
    const baseRankSep = isHoriz
        ? (options?.HorizontalRankGutter ?? DEFAULT_HORIZONTAL_RANK_GUTTER)
        : (options?.VerticalRankGutter ?? DEFAULT_VERTICAL_RANK_GUTTER);
    const nodeSep = options?.NodeSeparation ?? DEFAULT_DIAGRAM_NODE_SEPARATION;
    const minW = options?.MinNodeWidth ?? MIN_LAYOUT_NODE_WIDTH_PX;
    const minH = options?.MinNodeHeight ?? MIN_LAYOUT_NODE_HEIGHT_PX;
    const defaultW = options?.DefaultNodeWidth ?? DEFAULT_DIAGRAM_NODE_WIDTH;
    const defaultH = options?.DefaultNodeHeight ?? DEFAULT_DIAGRAM_NODE_HEIGHT;
    const margin = options?.Margin ?? LAYOUT_MARGIN_PX;

    const canonicalToOriginalID = new Map<string, string>();
    const sizeByKey = new Map<string, DiagramSize>();
    const nodeGroupKeyByNodeKey = new Map<string, string>();

    for (const node of nodes) {
        const key = CanonicalDiagramKey(node.ID);
        if (!key) continue;
        canonicalToOriginalID.set(key, node.ID);
        const measured = options?.MeasuredSizes?.Get(node.ID);
        sizeByKey.set(key, {
            Width: Math.max(minW, measured?.Width ?? node.Size?.Width ?? defaultW),
            Height: Math.max(minH, measured?.Height ?? node.Size?.Height ?? defaultH),
        });
        const grpKey = node.GroupID ? CanonicalDiagramKey(node.GroupID) : '';
        if (grpKey) nodeGroupKeyByNodeKey.set(key, grpKey);
    }

    const { graph, dagreIdByKey } = buildDagreLayoutGraph(
        sizeByKey,
        nodeGroupKeyByNodeKey,
        edges,
        options?.Groups,
        {
            rankdir: isHoriz ? 'LR' : 'TB',
            nodesep: nodeSep,
            ranksep: baseRankSep,
            edgesep: options?.EdgeSeparation ?? 36,
            marginx: margin,
            marginy: margin,
        },
    );

    dagre.layout(graph);

    const keyPositions = new Map<string, DiagramPoint>();
    for (const [key, sz] of sizeByKey.entries()) {
        const safeDagreId = dagreIdByKey.get(key);
        const laid = safeDagreId ? graph.node(safeDagreId) : undefined;
        if (laid) {
            keyPositions.set(key, {
                X: Math.round(laid.x - sz.Width / 2),
                Y: Math.round(laid.y - sz.Height / 2),
            });
        }
    }

    expandRankGuttersForLabels(edges, keyPositions, sizeByKey, isHoriz, baseRankSep);

    for (const [key, originalID] of canonicalToOriginalID.entries()) {
        const pos = keyPositions.get(key);
        if (pos) positions.set(originalID, pos);
    }
    return { Positions: positions };
}

function buildDagreLayoutGraph(
    sizeByKey: ReadonlyMap<string, DiagramSize>,
    nodeGroupKeyByNodeKey: ReadonlyMap<string, string>,
    edges: readonly DiagramLayoutEdgeInput[],
    groups: readonly DiagramLayoutGroupInput[] | undefined,
    graphConfig: { rankdir: 'LR' | 'TB'; nodesep: number; ranksep: number; edgesep: number; marginx: number; marginy: number },
): { graph: dagre.graphlib.Graph; dagreIdByKey: Map<string, string> } {
    const retainedGroups = collectRetainedCompoundGroups(groups, nodeGroupKeyByNodeKey);
    const useCompound = retainedGroups.size > 0;
    const graph = useCompound ? new dagre.graphlib.Graph({ compound: true }) : new dagre.graphlib.Graph();
    graph.setGraph(useCompound ? { ...graphConfig, ranker: 'tight-tree' } : graphConfig);
    graph.setDefaultEdgeLabel(() => ({}));

    // Prefix internal Dagre keys so valid opaque IDs like "constructor" or "__proto__" never collide with JS Object.prototype
    const dagreIdByKey = new Map<string, string>();
    let dagreIdx = 0;
    for (const [key, sz] of sizeByKey.entries()) {
        const safeDagreId = `dg_${dagreIdx++}`;
        dagreIdByKey.set(key, safeDagreId);
        graph.setNode(safeDagreId, { width: sz.Width, height: sz.Height });
    }
    if (useCompound) {
        wireCompoundGroups(graph, retainedGroups, nodeGroupKeyByNodeKey, dagreIdByKey);
    }
    for (const edge of edges) {
        const srcDagre = dagreIdByKey.get(CanonicalDiagramKey(edge.SourceNodeID));
        const tgtDagre = dagreIdByKey.get(CanonicalDiagramKey(edge.TargetNodeID));
        if (!srcDagre || !tgtDagre) continue;
        graph.setEdge(srcDagre, tgtDagre);
    }
    return { graph, dagreIdByKey };
}

function collectRetainedCompoundGroups(
    groups: readonly DiagramLayoutGroupInput[] | undefined,
    nodeGroupKeyByNodeKey: ReadonlyMap<string, string>,
): Map<string, string | null> {
    const result = new Map<string, string | null>();
    if (!groups || groups.length === 0 || nodeGroupKeyByNodeKey.size === 0) return result;

    const parentByKey = new Map<string, string | null>();
    for (const g of groups) {
        const key = CanonicalDiagramKey(g.ID);
        if (!key || parentByKey.has(key)) continue;
        const pKey = g.ParentGroupID ? CanonicalDiagramKey(g.ParentGroupID) : '';
        parentByKey.set(key, pKey || null);
    }
    const retained = new Set<string>();
    for (const grpKey of nodeGroupKeyByNodeKey.values()) {
        if (parentByKey.has(grpKey)) retained.add(grpKey);
    }
    let added = true;
    while (added) {
        added = false;
        for (const key of Array.from(retained)) {
            const pKey = parentByKey.get(key);
            if (pKey && parentByKey.has(pKey) && !retained.has(pKey) && !wouldLayoutGroupCycle(parentByKey, key, pKey)) {
                retained.add(pKey);
                added = true;
            }
        }
    }
    for (const key of retained) {
        const pKey = parentByKey.get(key) ?? null;
        const validParent = pKey && retained.has(pKey) && !wouldLayoutGroupCycle(parentByKey, key, pKey) ? pKey : null;
        result.set(key, validParent);
    }
    return result;
}

function wouldLayoutGroupCycle(
    parentByKey: ReadonlyMap<string, string | null>,
    childKey: string,
    candidateParentKey: string,
): boolean {
    if (childKey === candidateParentKey) return true;
    let cur: string | null = candidateParentKey;
    const seen = new Set<string>([childKey]);
    let hops = 0;
    while (cur && hops < MAX_GROUP_NESTING_DEPTH) {
        if (seen.has(cur)) return true;
        seen.add(cur);
        cur = parentByKey.get(cur) ?? null;
        hops++;
    }
    return false;
}

function wireCompoundGroups(
    graph: dagre.graphlib.Graph,
    retainedGroups: ReadonlyMap<string, string | null>,
    nodeGroupKeyByNodeKey: ReadonlyMap<string, string>,
    dagreIdByKey: ReadonlyMap<string, string>,
): void {
    const grpDagreByKey = new Map<string, string>();
    let grpIdx = 0;
    for (const grpKey of retainedGroups.keys()) {
        const safeGrpId = `grp_${grpIdx++}`;
        grpDagreByKey.set(grpKey, safeGrpId);
        graph.setNode(safeGrpId, {});
    }
    for (const [grpKey, parentKey] of retainedGroups.entries()) {
        if (!parentKey) continue;
        const childId = grpDagreByKey.get(grpKey);
        const parentId = grpDagreByKey.get(parentKey);
        if (childId && parentId) graph.setParent(childId, parentId);
    }
    for (const [nodeKey, grpKey] of nodeGroupKeyByNodeKey.entries()) {
        const nodeId = dagreIdByKey.get(nodeKey);
        const grpId = grpDagreByKey.get(grpKey);
        if (nodeId && grpId) graph.setParent(nodeId, grpId);
    }
}

interface RankCluster {
    NodeKeys: string[];
    RefCenter: number;
    MinStart: number;
    MaxEnd: number;
}

function expandRankGuttersForLabels(
    edges: readonly DiagramLayoutEdgeInput[],
    positions: Map<string, DiagramPoint>,
    sizeByKey: ReadonlyMap<string, DiagramSize>,
    isHoriz: boolean,
    baseRankSep: number,
): void {
    const items: Array<{ Key: string; Center: number; Start: number; End: number }> = [];
    for (const [key, pos] of positions.entries()) {
        const sz = sizeByKey.get(key);
        if (!sz) continue;
        const start = isHoriz ? pos.X : pos.Y;
        const span = isHoriz ? sz.Width : sz.Height;
        items.push({ Key: key, Center: start + span / 2, Start: start, End: start + span });
    }
    if (items.length <= 1) return;
    items.sort((a, b) => a.Center - b.Center);

    const ranks: RankCluster[] = [];
    for (const item of items) {
        const last = ranks[ranks.length - 1];
        if (!last || item.Center - last.RefCenter > RANK_CLUSTER_EPSILON_PX) {
            ranks.push({ NodeKeys: [item.Key], RefCenter: item.Center, MinStart: item.Start, MaxEnd: item.End });
        } else {
            last.NodeKeys.push(item.Key);
            last.MinStart = Math.min(last.MinStart, item.Start);
            last.MaxEnd = Math.max(last.MaxEnd, item.End);
        }
    }
    if (ranks.length <= 1) return;

    const rankOfKey = new Map<string, number>();
    ranks.forEach((group, idx) => {
        for (const k of group.NodeKeys) rankOfKey.set(k, idx);
    });

    const requiredGutter = computeRequiredRankGutters(edges, rankOfKey, ranks.length, isHoriz, baseRankSep);
    applyCumulativeRankShifts(ranks, requiredGutter, positions, isHoriz);
}

function computeRequiredRankGutters(
    edges: readonly DiagramLayoutEdgeInput[],
    rankOfKey: ReadonlyMap<string, number>,
    rankCount: number,
    isHoriz: boolean,
    baseRankSep: number,
): number[] {
    const required = new Array<number>(rankCount - 1).fill(baseRankSep);
    for (const edge of edges) {
        const rSrc = rankOfKey.get(CanonicalDiagramKey(edge.SourceNodeID));
        const rTgt = rankOfKey.get(CanonicalDiagramKey(edge.TargetNodeID));
        if (rSrc === undefined || rTgt === undefined || rSrc === rTgt) continue;
        const labelSz = EstimateDiagramEdgeLabelSize(edge.Label);
        if (labelSz.Width <= 0) continue;

        const minR = Math.min(rSrc, rTgt);
        const maxR = Math.max(rSrc, rTgt);
        if (maxR - minR === 1) {
            const needed = isHoriz
                ? labelSz.Width + LABEL_GUTTER_PADDING_PX
                : Math.max(baseRankSep, labelSz.Height + LABEL_GUTTER_PADDING_PX);
            required[minR] = Math.max(required[minR]!, needed);
        }
    }
    return required;
}

function applyCumulativeRankShifts(
    ranks: readonly RankCluster[],
    requiredGutter: readonly number[],
    positions: Map<string, DiagramPoint>,
    isHoriz: boolean,
): void {
    let cumulativeShift = 0;
    for (let r = 0; r < ranks.length - 1; r++) {
        const currentGap = ranks[r + 1]!.MinStart - ranks[r]!.MaxEnd;
        const desiredGap = requiredGutter[r]!;
        if (currentGap < desiredGap) {
            cumulativeShift += Math.round(desiredGap - currentGap);
        }
        if (cumulativeShift > 0) {
            for (const key of ranks[r + 1]!.NodeKeys) {
                const pos = positions.get(key);
                if (!pos) continue;
                positions.set(key, isHoriz ? { X: pos.X + cumulativeShift, Y: pos.Y } : { X: pos.X, Y: pos.Y + cumulativeShift });
            }
        }
    }
}

/**
 * Aligns 2+ unlocked nodes along an edge or center line, returning a map of updated positions.
 */
export function AlignDiagramNodes(
    nodes: readonly Pick<DiagramNode, 'ID' | 'Position' | 'Size' | 'Locked'>[],
    alignment: DiagramAlignment,
): Map<string, DiagramPoint> {
    const result = new Map<string, DiagramPoint>();
    const movable = nodes.filter((n) => n.Locked !== true);
    if (movable.length < 2) return result;

    const minX = Math.min(...movable.map((n) => n.Position.X));
    const maxRight = Math.max(...movable.map((n) => n.Position.X + n.Size.Width));
    const minY = Math.min(...movable.map((n) => n.Position.Y));
    const maxBottom = Math.max(...movable.map((n) => n.Position.Y + n.Size.Height));
    const centerX = (minX + maxRight) / 2;
    const centerY = (minY + maxBottom) / 2;

    for (const node of movable) {
        let nextX = node.Position.X;
        let nextY = node.Position.Y;
        switch (alignment) {
            case 'left': nextX = minX; break;
            case 'center-x': nextX = Math.round(centerX - node.Size.Width / 2); break;
            case 'right': nextX = Math.round(maxRight - node.Size.Width); break;
            case 'top': nextY = minY; break;
            case 'center-y': nextY = Math.round(centerY - node.Size.Height / 2); break;
            case 'bottom': nextY = Math.round(maxBottom - node.Size.Height); break;
        }
        result.set(node.ID, { X: nextX, Y: nextY });
    }
    return result;
}

/**
 * Distributes 3+ unlocked nodes with equal edge-to-edge gaps along the chosen axis,
 * keeping the two outermost nodes anchored in place.
 */
export function DistributeDiagramNodes(
    nodes: readonly Pick<DiagramNode, 'ID' | 'Position' | 'Size' | 'Locked'>[],
    axis: DiagramDistributionAxis,
): Map<string, DiagramPoint> {
    const result = new Map<string, DiagramPoint>();
    const movable = nodes.filter((n) => n.Locked !== true);
    if (movable.length < 3) return result;

    const isHoriz = axis === 'horizontal';
    const sorted = [...movable].sort((a, b) =>
        isHoriz ? a.Position.X - b.Position.X : a.Position.Y - b.Position.Y,
    );

    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    const startEdge = isHoriz ? first.Position.X : first.Position.Y;
    const endEdge = isHoriz ? last.Position.X + last.Size.Width : last.Position.Y + last.Size.Height;
    const totalNodeSpan = sorted.reduce((sum, n) => sum + (isHoriz ? n.Size.Width : n.Size.Height), 0);
    const gap = (endEdge - startEdge - totalNodeSpan) / (sorted.length - 1);

    let cursor = startEdge;
    for (let i = 0; i < sorted.length; i++) {
        const node = sorted[i]!;
        if (i === 0) {
            result.set(node.ID, { ...node.Position });
        } else if (i === sorted.length - 1) {
            result.set(node.ID, { ...node.Position });
        } else {
            result.set(
                node.ID,
                isHoriz ? { X: Math.round(cursor), Y: node.Position.Y } : { X: node.Position.X, Y: Math.round(cursor) },
            );
        }
        cursor += (isHoriz ? node.Size.Width : node.Size.Height) + gap;
    }
    return result;
}

/** Snaps a point to the nearest grid multiple when `gridSize > 1`. */
export function SnapPointToGrid(point: DiagramPoint, gridSize: number): DiagramPoint {
    if (!Number.isFinite(gridSize) || gridSize <= 1) {
        return { X: Math.round(point.X), Y: Math.round(point.Y) };
    }
    return {
        X: Math.round(point.X / gridSize) * gridSize,
        Y: Math.round(point.Y / gridSize) * gridSize,
    };
}

/** Magnetic snap result emitted during interactive node dragging. */
export interface DiagramAlignmentSnapResult {
    Position: DiagramPoint;
    Guides: DiagramSnapGuide[];
}

/**
 * Detects horizontal and vertical edge/center alignments against sibling rectangles
 * within `threshold` px and returns snapped coordinates plus guide segments to draw.
 */
export function ComputeAlignmentGuides(
    movingRect: DiagramRect,
    siblingRects: readonly DiagramRect[],
    threshold: number = DEFAULT_ALIGNMENT_SNAP_THRESHOLD_PX,
): DiagramAlignmentSnapResult {
    const guides: DiagramSnapGuide[] = [];
    let bestDx = threshold + 1;
    let bestDy = threshold + 1;
    let snappedX = movingRect.X;
    let snappedY = movingRect.Y;
    let vGuide: DiagramSnapGuide | null = null;
    let hGuide: DiagramSnapGuide | null = null;

    const movingXs = [movingRect.X, movingRect.X + movingRect.Width / 2, movingRect.X + movingRect.Width];
    const movingYs = [movingRect.Y, movingRect.Y + movingRect.Height / 2, movingRect.Y + movingRect.Height];

    for (const sib of siblingRects) {
        const sibXs = [sib.X, sib.X + sib.Width / 2, sib.X + sib.Width];
        const sibYs = [sib.Y, sib.Y + sib.Height / 2, sib.Y + sib.Height];

        for (let i = 0; i < 3; i++) {
            for (let j = 0; j < 3; j++) {
                const dx = sibXs[j]! - movingXs[i]!;
                if (Math.abs(dx) <= threshold && Math.abs(dx) < Math.abs(bestDx)) {
                    bestDx = dx;
                    snappedX = Math.round(movingRect.X + dx);
                    vGuide = {
                        Axis: 'vertical',
                        Coordinate: Math.round(sibXs[j]!),
                        Start: Math.min(movingRect.Y, sib.Y) - 16,
                        End: Math.max(movingRect.Y + movingRect.Height, sib.Y + sib.Height) + 16,
                    };
                }
                const dy = sibYs[j]! - movingYs[i]!;
                if (Math.abs(dy) <= threshold && Math.abs(dy) < Math.abs(bestDy)) {
                    bestDy = dy;
                    snappedY = Math.round(movingRect.Y + dy);
                    hGuide = {
                        Axis: 'horizontal',
                        Coordinate: Math.round(sibYs[j]!),
                        Start: Math.min(movingRect.X, sib.X) - 16,
                        End: Math.max(movingRect.X + movingRect.Width, sib.X + sib.Width) + 16,
                    };
                }
            }
        }
    }

    if (vGuide) guides.push(vGuide);
    if (hGuide) guides.push(hGuide);
    return { Position: { X: snappedX, Y: snappedY }, Guides: guides };
}

/**
 * Computes the bounding rectangle required for a group/swimlane to frame its child nodes
 * (and optional child groups) cleanly with header and padding room.
 */
export function ComputeGroupBoundsForChildren(
    group: DiagramGroup,
    childRects: readonly DiagramRect[],
): { Position: DiagramPoint; Size: DiagramSize } {
    if (childRects.length === 0) {
        return {
            Position: { ...group.Position },
            Size: {
                Width: Math.max(MIN_GROUP_WIDTH_PX, group.Size.Width),
                Height: Math.max(MIN_GROUP_HEIGHT_PX, group.Size.Height),
            },
        };
    }

    const pad = group.Padding ?? DEFAULT_GROUP_PADDING_PX;
    const header = group.HeaderHeight ?? DEFAULT_GROUP_HEADER_HEIGHT_PX;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const r of childRects) {
        minX = Math.min(minX, r.X);
        minY = Math.min(minY, r.Y);
        maxX = Math.max(maxX, r.X + r.Width);
        maxY = Math.max(maxY, r.Y + r.Height);
    }

    return {
        Position: { X: Math.round(minX - pad), Y: Math.round(minY - pad - header) },
        Size: {
            Width: Math.max(MIN_GROUP_WIDTH_PX, Math.round(maxX - minX + pad * 2)),
            Height: Math.max(MIN_GROUP_HEIGHT_PX, Math.round(maxY - minY + pad * 2 + header)),
        },
    };
}

/**
 * Auto-sizes unlocked groups/swimlanes bottom-up (cycle-safe), honoring
 * `measuredSizes`, layer locks/visibility, and optional scope filters.
 */
export function AutoSizeDiagramGroups(
    doc: Pick<DiagramDocument, 'Nodes' | 'Groups'> & { Layers?: DiagramDocument['Layers'] },
    measuredSizes?: DiagramNodeSizeLookup,
    scope?: { PageID?: string; LayerID?: string; GroupIDs?: DiagramIdSet },
): DiagramGroup[] {
    if (doc.Groups.length === 0) return [];
    const editableLayers = doc.Layers?.length
        ? new DiagramIdSet(doc.Layers.filter((l) => l.Visible && !l.Locked).map((l) => l.ID))
        : null;
    const groupByID = new DiagramIdMap<DiagramGroup>();
    const updatedByID = new DiagramIdMap<DiagramGroup>();
    for (const g of doc.Groups) {
        groupByID.Set(g.ID, g);
        updatedByID.Set(g.ID, { ...g, Position: { ...g.Position }, Size: { ...g.Size } });
    }

    const depthOf = (id: string): number => {
        let cur = groupByID.Get(id)?.ParentGroupID ?? null;
        let depth = 0;
        const visited = new Set<string>([CanonicalDiagramKey(id)]);
        while (cur && depth < MAX_GROUP_NESTING_DEPTH) {
            const key = CanonicalDiagramKey(cur);
            if (visited.has(key)) break;
            visited.add(key);
            depth++;
            cur = groupByID.Get(cur)?.ParentGroupID ?? null;
        }
        return depth;
    };

    const ordered = [...doc.Groups].sort((a, b) => depthOf(b.ID) - depthOf(a.ID));

    for (const group of ordered) {
        if (group.Locked || group.Collapsed) continue;
        if (editableLayers && group.LayerID && !editableLayers.Has(group.LayerID)) continue;
        if (scope?.PageID !== undefined && !DiagramIdsEqual(group.PageID, scope.PageID)) continue;
        if (scope?.LayerID !== undefined && !DiagramIdsEqual(group.LayerID, scope.LayerID)) continue;
        if (scope?.GroupIDs && !scope.GroupIDs.Has(group.ID)) continue;
        const groupKey = CanonicalDiagramKey(group.ID);
        const childRects: DiagramRect[] = [];

        for (const node of doc.Nodes) {
            if (node.GroupID && CanonicalDiagramKey(node.GroupID) === groupKey) {
                const measured = measuredSizes?.Get(node.ID);
                childRects.push({
                    X: node.Position.X,
                    Y: node.Position.Y,
                    Width: measured?.Width ?? node.Size.Width,
                    Height: measured?.Height ?? node.Size.Height,
                });
            }
        }
        for (const other of updatedByID.Values()) {
            if (other.ParentGroupID && CanonicalDiagramKey(other.ParentGroupID) === groupKey) {
                childRects.push({
                    X: other.Position.X,
                    Y: other.Position.Y,
                    Width: other.Size.Width,
                    Height: other.Size.Height,
                });
            }
        }

        const current = updatedByID.Get(group.ID)!;
        const resized = ComputeGroupBoundsForChildren(current, childRects);
        updatedByID.Set(group.ID, { ...current, Position: resized.Position, Size: resized.Size });
    }

    return doc.Groups.map((g) => updatedByID.Get(g.ID) ?? g);
}

/**
 * Normalizes directional input/output port sides to match a flow layout direction
 * (`horizontal` -> `left`/`right`; `vertical` -> `top`/`bottom`), leaving
 * bidirectional ports on their current side.
 */
export function NormalizeNodePortsForDirection<T extends { Direction: 'input' | 'output' | 'both'; Side?: DiagramSide }>(
    ports: readonly T[],
    direction: DiagramLayoutDirection,
): T[] {
    const inputSide: DiagramSide = direction === 'horizontal' ? 'left' : 'top';
    const outputSide: DiagramSide = direction === 'horizontal' ? 'right' : 'bottom';
    return ports.map((port) => ({
        ...port,
        Side: port.Direction === 'input' ? inputSide : port.Direction === 'output' ? outputSide : port.Side,
    }));
}

/**
 * Applies hierarchical auto-layout and group auto-sizing to a document.
 * Preserves locked nodes/layers and lays out v2 pages independently.
 */
export function AutoLayoutDiagramDocument(doc: DiagramDocument, options?: DiagramDocumentLayoutOptions): DiagramDocument {
    if (doc.Pages?.length && doc.Layers?.length) {
        return autoLayoutPagedDocument(doc, options);
    }
    if (options?.PageID !== undefined || options?.LayerID !== undefined) {
        return CloneDiagramValue(doc);
    }
    return autoLayoutSinglePage(doc, options);
}

function autoLayoutPagedDocument(doc: DiagramDocument, options?: DiagramDocumentLayoutOptions): DiagramDocument {
    const currentDirection = doc.Direction ?? 'horizontal';
    const direction = options?.Direction ?? currentDirection;
    const hasPageFilter = options?.PageID !== undefined;
    const hasLayerFilter = options?.LayerID !== undefined;
    const isScoped = hasPageFilter || hasLayerFilter;
    const requestedLayer = hasLayerFilter ? doc.Layers!.find((l) => DiagramIdsEqual(l.ID, options!.LayerID)) : undefined;
    const targetPageID = hasPageFilter ? options!.PageID : requestedLayer?.PageID;
    const targetPages = isScoped
        ? (targetPageID !== undefined ? doc.Pages!.filter((p) => DiagramIdsEqual(p.ID, targetPageID)) : [])
        : doc.Pages!;
    const { PageID: _pageID, LayerID: _layerID, ...singlePageOptions } = options ?? {};
    const laidNodes = new DiagramIdMap<DiagramNode>(), laidEdges = new DiagramIdMap<DiagramEdge>(), laidGroups = new DiagramIdMap<DiagramGroup>();
    const setOmittedEdgeSides = isScoped && direction !== currentDirection;
    let hasEditableTargets = false;
    for (const page of targetPages) {
        const pageLayers = doc.Layers!.filter((l) => DiagramIdsEqual(l.PageID, page.ID));
        const editable = new DiagramIdSet(
            pageLayers
                .filter((l) => l.Visible && !l.Locked && (!hasLayerFilter || DiagramIdsEqual(l.ID, options!.LayerID)))
                .map((l) => l.ID),
        );
        if (editable.Size === 0) continue;
        const obstacles = new DiagramIdSet(pageLayers.filter((l) => l.Visible && !editable.Has(l.ID)).map((l) => l.ID));
        const subNodes = doc.Nodes.flatMap((n) => {
            if (!DiagramIdsEqual(n.PageID, page.ID)) return [];
            if (editable.Has(n.LayerID)) return [n];
            return obstacles.Has(n.LayerID) ? [{ ...n, Locked: true }] : [];
        });
        const subGroups = doc.Groups.filter((g) => DiagramIdsEqual(g.PageID, page.ID) && editable.Has(g.LayerID));
        if (!subNodes.some((n) => !n.Locked) && !subGroups.some((g) => !g.Locked && !g.Collapsed)) continue;
        hasEditableTargets = true;
        const laid = autoLayoutSinglePage(
            {
                ID: doc.ID, SchemaVersion: doc.SchemaVersion, Direction: direction, Nodes: subNodes,
                Groups: subGroups,
                Edges: doc.Edges.filter((e) => DiagramIdsEqual(e.PageID, page.ID)),
            },
            { ...singlePageOptions, Direction: direction },
            setOmittedEdgeSides,
        );
        for (const n of laid.Nodes) if (editable.Has(n.LayerID)) laidNodes.Set(n.ID, n);
        for (const e of laid.Edges) if (editable.Has(e.LayerID)) laidEdges.Set(e.ID, e);
        for (const g of laid.Groups) laidGroups.Set(g.ID, g);
    }
    const cloned = CloneDiagramValue(doc);
    const nextDirection = !isScoped && hasEditableTargets ? direction : cloned.Direction;
    return {
        ...cloned,
        ...(nextDirection !== undefined ? { Direction: nextDirection } : {}),
        Nodes: cloned.Nodes.map((n) => laidNodes.Get(n.ID) ?? n),
        Edges: cloned.Edges.map((e) => laidEdges.Get(e.ID) ?? e),
        Groups: cloned.Groups.map((g) => laidGroups.Get(g.ID) ?? g),
    };
}

function autoLayoutSinglePage(
    doc: DiagramDocument,
    options?: DiagramHierarchicalLayoutOptions,
    setOmittedEdgeSides = false,
): DiagramDocument {
    const direction = options?.Direction ?? doc.Direction ?? 'horizontal';
    const movableNodes = doc.Nodes.filter((n) => !n.Locked);
    const lockedNodes = doc.Nodes.filter((n) => n.Locked);
    if (movableNodes.length === 0 && !doc.Groups.some((g) => !g.Locked && !g.Collapsed)) {
        return CloneDiagramValue(doc);
    }

    const movableIDs = new DiagramIdSet(movableNodes.map((n) => n.ID));
    const movableEdges = doc.Edges.filter((e) => movableIDs.Has(e.SourceNodeID) && movableIDs.Has(e.TargetNodeID));
    const laid = ComputeHierarchicalLayout(movableNodes, movableEdges, { ...options, Direction: direction });

    let shiftX = 0;
    let shiftY = 0;
    if (lockedNodes.length > 0 && movableNodes.length > 0) {
        const sizeOf = (n: DiagramNode): DiagramSize => {
            const measured = options?.MeasuredSizes?.Get(n.ID);
            return {
                Width: measured?.Width ?? n.Size.Width,
                Height: measured?.Height ?? n.Size.Height,
            };
        };
        const overlapsAnyLocked = (): boolean => {
            for (const m of movableNodes) {
                const pos = laid.Positions.get(m.ID);
                if (!pos) continue;
                const mx = pos.X + shiftX;
                const my = pos.Y + shiftY;
                const ms = sizeOf(m);
                for (const l of lockedNodes) {
                    const ls = sizeOf(l);
                    if (
                        mx < l.Position.X + ls.Width + 24 &&
                        mx + ms.Width + 24 > l.Position.X &&
                        my < l.Position.Y + ls.Height + 24 &&
                        my + ms.Height + 24 > l.Position.Y
                    ) {
                        return true;
                    }
                }
            }
            return false;
        };
        if (overlapsAnyLocked()) {
            let maxLockedBottom = Number.NEGATIVE_INFINITY;
            let minMovableTop = Number.POSITIVE_INFINITY;
            for (const l of lockedNodes) {
                maxLockedBottom = Math.max(maxLockedBottom, l.Position.Y + sizeOf(l).Height);
            }
            for (const m of movableNodes) {
                const pos = laid.Positions.get(m.ID);
                if (pos) minMovableTop = Math.min(minMovableTop, pos.Y);
            }
            if (Number.isFinite(maxLockedBottom) && Number.isFinite(minMovableTop)) {
                shiftY = Math.round(maxLockedBottom + DEFAULT_DIAGRAM_NODE_SEPARATION - minMovableTop);
            }
        }
    }

    const nextNodes: DiagramNode[] = doc.Nodes.map((node) => {
        const clonedNode = CloneDiagramValue(node);
        if (clonedNode.Locked) {
            return clonedNode;
        }
        const pos = laid.Positions.get(node.ID);
        return {
            ...clonedNode,
            Position: pos ? { X: pos.X + shiftX, Y: pos.Y + shiftY } : clonedNode.Position,
            Ports: NormalizeNodePortsForDirection(clonedNode.Ports, direction),
        };
    });

    const nodeByID = new DiagramIdMap<DiagramNode>();
    for (const n of nextNodes) nodeByID.Set(n.ID, n);
    const defaultSrcSide: DiagramSide = direction === 'horizontal' ? 'right' : 'bottom';
    const defaultTgtSide: DiagramSide = direction === 'horizontal' ? 'left' : 'top';

    const nextEdges: DiagramEdge[] = doc.Edges.map((edge) => {
        const clonedEdge = CloneDiagramValue(edge);
        const srcNode = nodeByID.Get(clonedEdge.SourceNodeID);
        const tgtNode = nodeByID.Get(clonedEdge.TargetNodeID);
        if (srcNode && !srcNode.Locked) {
            if (clonedEdge.SourcePortID) {
                if (srcNode.Ports.length > 0) clonedEdge.SourceSide = undefined;
            } else if ((clonedEdge.SourceSide && clonedEdge.SourceSide !== 'auto') || (setOmittedEdgeSides && !clonedEdge.SourceSide)) {
                clonedEdge.SourceSide = defaultSrcSide;
            }
        }
        if (tgtNode && !tgtNode.Locked) {
            if (clonedEdge.TargetPortID) {
                if (tgtNode.Ports.length > 0) clonedEdge.TargetSide = undefined;
            } else if ((clonedEdge.TargetSide && clonedEdge.TargetSide !== 'auto') || (setOmittedEdgeSides && !clonedEdge.TargetSide)) {
                clonedEdge.TargetSide = defaultTgtSide;
            }
        }
        return clonedEdge;
    });

    const nextGroups = AutoSizeDiagramGroups(
        { Nodes: nextNodes, Groups: CloneDiagramValue(doc.Groups) },
        options?.MeasuredSizes,
    );
    return {
        ...CloneDiagramValue(doc),
        Direction: direction,
        Nodes: nextNodes,
        Edges: nextEdges,
        Groups: nextGroups,
    };
}
