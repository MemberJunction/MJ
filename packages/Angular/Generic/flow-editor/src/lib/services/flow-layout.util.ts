import dagre from '@dagrejs/dagre';
import type { FlowConnection, FlowLayoutDirection, FlowLayoutResult, FlowNode, FlowPosition } from '../interfaces/flow-types';

/** Balanced default step card width (px) matching `.mj-flow-node-body`. */
export const DEFAULT_FLOW_NODE_WIDTH = 240;
/** Balanced default step card height (px) allowing comfortable 2-line titles and badges. */
export const DEFAULT_FLOW_NODE_HEIGHT = 100;
/** Generous perpendicular spacing (px) between sibling branches so orthogonal elbows breathe. */
export const DEFAULT_FLOW_NODE_SEPARATION = 108;
/** Base clear horizontal gutter (px) between columns in left-to-right workflows. */
export const DEFAULT_HORIZONTAL_RANK_GUTTER = 168;
/** Base clear vertical gutter (px) between rows in top-to-bottom workflows. */
export const DEFAULT_VERTICAL_RANK_GUTTER = 124;
/** Extra horizontal breathing room (px) added around an edge label pill inside a rank gutter. */
const LABEL_GUTTER_PADDING_PX = 56;
/** Approximate glyph width (px) at 11px medium font for estimating edge label pill width. */
const LABEL_CHAR_WIDTH_PX = 6.8;
/** Minimum estimated pill width (px) used when expanding gutters for short edge labels. */
const MIN_LABEL_PILL_WIDTH_PX = 76;
/** Maximum estimated pill width (px) capping gutter expansion for unusually verbose labels. */
const MAX_LABEL_PILL_WIDTH_PX = 300;
/** Fixed estimated height (px) for a single-line edge label pill. */
const LABEL_PILL_HEIGHT_PX = 30;
/** Canvas margin (px) around the outer perimeter of an auto-arranged layout. */
const LAYOUT_MARGIN_PX = 48;
/** Coordinate tolerance (px) for grouping nodes into the same topological rank column/row. */
const RANK_CLUSTER_EPSILON_PX = 24;

export interface FlowNodeSizeMap {
  Get(nodeID: string): { Width: number; Height: number } | undefined;
}

export function EstimateEdgeLabelSize(label: string | undefined | null): { Width: number; Height: number } {
  const trimmed = (label ?? '').trim();
  if (!trimmed) return { Width: 0, Height: 0 };
  const raw = Math.round(trimmed.length * LABEL_CHAR_WIDTH_PX + 36);
  return {
    Width: Math.min(MAX_LABEL_PILL_WIDTH_PX, Math.max(MIN_LABEL_PILL_WIDTH_PX, raw)),
    Height: LABEL_PILL_HEIGHT_PX,
  };
}

/**
 * Pure label-aware Visio/FigJam-caliber flow layout:
 * 1. Runs Dagre with generous rank and sibling separation + measured card dimensions.
 * 2. Expands consecutive rank gutters whenever an edge between those ranks carries a label
 *    so condition/branch pills always sit in clear whitespace and never clip against cards.
 */
export function ComputeLabelAwareFlowLayout(
  nodes: readonly FlowNode[],
  connections: readonly FlowConnection[],
  direction: FlowLayoutDirection = 'horizontal',
  measuredSizes?: FlowNodeSizeMap
): FlowLayoutResult {
  const positions = new Map<string, FlowPosition>();
  if (nodes.length === 0) return { Positions: positions };

  const isHoriz = direction === 'horizontal';
  const baseRankSep = isHoriz ? DEFAULT_HORIZONTAL_RANK_GUTTER : DEFAULT_VERTICAL_RANK_GUTTER;

  const sizeByID = new Map<string, { Width: number; Height: number }>();
  for (const node of nodes) {
    const measured = measuredSizes?.Get(node.ID);
    sizeByID.set(node.ID, {
      Width: Math.max(200, measured?.Width ?? node.Size?.Width ?? DEFAULT_FLOW_NODE_WIDTH),
      Height: Math.max(80, measured?.Height ?? node.Size?.Height ?? DEFAULT_FLOW_NODE_HEIGHT),
    });
  }

  const graph = new dagre.graphlib.Graph();
  graph.setGraph({
    rankdir: isHoriz ? 'LR' : 'TB',
    nodesep: DEFAULT_FLOW_NODE_SEPARATION,
    ranksep: baseRankSep,
    edgesep: 36,
    marginx: LAYOUT_MARGIN_PX,
    marginy: LAYOUT_MARGIN_PX,
  });
  graph.setDefaultEdgeLabel(() => ({}));

  for (const node of nodes) {
    const sz = sizeByID.get(node.ID)!;
    graph.setNode(node.ID, { width: sz.Width, height: sz.Height });
  }

  for (const conn of connections) {
    if (!graph.hasNode(conn.SourceNodeID) || !graph.hasNode(conn.TargetNodeID)) continue;
    // Do not set edge width/height here: Dagre inserts a virtual label rank that doubles ranksep.
    // `expandRankGuttersForLabels` below applies exact label-aware gutters in a single pass.
    graph.setEdge(conn.SourceNodeID, conn.TargetNodeID);
  }

  dagre.layout(graph);

  for (const node of nodes) {
    const layoutNode = graph.node(node.ID);
    const sz = sizeByID.get(node.ID)!;
    if (layoutNode) {
      positions.set(node.ID, {
        X: Math.round(layoutNode.x - sz.Width / 2),
        Y: Math.round(layoutNode.y - sz.Height / 2),
      });
    }
  }

  expandRankGuttersForLabels(nodes, connections, positions, sizeByID, isHoriz, baseRankSep);
  return { Positions: positions };
}

function expandRankGuttersForLabels(
  nodes: readonly FlowNode[],
  connections: readonly FlowConnection[],
  positions: Map<string, FlowPosition>,
  sizeByID: ReadonlyMap<string, { Width: number; Height: number }>,
  isHoriz: boolean,
  baseRankSep: number
): void {
  // Cluster nodes into ordered primary-axis ranks by CENTER coordinate (matching Dagre's alignment)
  // so mixed-height cards (e.g., an 80px Action beside a 160px ForEach) stay in the same row.
  const items = nodes
    .map((node) => {
      const pos = positions.get(node.ID);
      const sz = sizeByID.get(node.ID)!;
      if (!pos) return null;
      const start = isHoriz ? pos.X : pos.Y;
      const span = isHoriz ? sz.Width : sz.Height;
      return { ID: node.ID, Center: start + span / 2, Start: start, End: start + span };
    })
    .filter((item): item is { ID: string; Center: number; Start: number; End: number } => item !== null)
    .sort((a, b) => a.Center - b.Center);

  if (items.length <= 1) return;

  interface RankGroup {
    NodeIDs: string[];
    RefCenter: number;
    MinStart: number;
    MaxEnd: number;
  }

  const ranks: RankGroup[] = [];
  for (const item of items) {
    const last = ranks[ranks.length - 1];
    if (!last || item.Center - last.RefCenter > RANK_CLUSTER_EPSILON_PX) {
      ranks.push({ NodeIDs: [item.ID], RefCenter: item.Center, MinStart: item.Start, MaxEnd: item.End });
    } else {
      last.NodeIDs.push(item.ID);
      last.MinStart = Math.min(last.MinStart, item.Start);
      last.MaxEnd = Math.max(last.MaxEnd, item.End);
    }
  }

  if (ranks.length <= 1) return;

  const rankOfNode = new Map<string, number>();
  ranks.forEach((group, idx) => {
    for (const id of group.NodeIDs) rankOfNode.set(id, idx);
  });

  // Compute required clear gutter between each consecutive rank pair based on labels crossing that gap
  const requiredGutterAfterRank = new Array<number>(ranks.length - 1).fill(baseRankSep);
  for (const conn of connections) {
    const rSrc = rankOfNode.get(conn.SourceNodeID);
    const rTgt = rankOfNode.get(conn.TargetNodeID);
    if (rSrc === undefined || rTgt === undefined || rSrc === rTgt) continue;
    const labelSz = EstimateEdgeLabelSize(conn.Label);
    if (labelSz.Width <= 0) continue;

    const minR = Math.min(rSrc, rTgt);
    const maxR = Math.max(rSrc, rTgt);
    // Adjacent rank links place the entire pill in the single gutter between minR and minR + 1
    if (maxR - minR === 1) {
      const needed = isHoriz
        ? labelSz.Width + LABEL_GUTTER_PADDING_PX
        : Math.max(baseRankSep, labelSz.Height + LABEL_GUTTER_PADDING_PX);
      requiredGutterAfterRank[minR] = Math.max(requiredGutterAfterRank[minR], needed);
    }
  }

  // Shift downstream ranks smoothly whenever the current gutter is narrower than required
  let cumulativeShift = 0;
  for (let r = 0; r < ranks.length - 1; r++) {
    const currentGap = ranks[r + 1].MinStart - ranks[r].MaxEnd;
    const desiredGap = requiredGutterAfterRank[r];
    if (currentGap < desiredGap) {
      cumulativeShift += Math.round(desiredGap - currentGap);
    }
    if (cumulativeShift > 0) {
      for (const nodeID of ranks[r + 1].NodeIDs) {
        const pos = positions.get(nodeID);
        if (!pos) continue;
        if (isHoriz) {
          positions.set(nodeID, { X: pos.X + cumulativeShift, Y: pos.Y });
        } else {
          positions.set(nodeID, { X: pos.X, Y: pos.Y + cumulativeShift });
        }
      }
    }
  }
}
