/**
 * Thin compatibility adapter delegating label-aware hierarchical auto-layout
 * and edge label sizing to `@memberjunction/diagram-core`.
 */
import {
  ComputeHierarchicalLayout,
  DEFAULT_DIAGRAM_NODE_HEIGHT,
  DEFAULT_DIAGRAM_NODE_SEPARATION,
  DEFAULT_DIAGRAM_NODE_WIDTH,
  DEFAULT_HORIZONTAL_RANK_GUTTER as DIAGRAM_HORIZONTAL_RANK_GUTTER,
  DEFAULT_VERTICAL_RANK_GUTTER as DIAGRAM_VERTICAL_RANK_GUTTER,
  EstimateDiagramEdgeLabelSize,
} from '@memberjunction/diagram-core';
import type { FlowConnection, FlowLayoutDirection, FlowLayoutResult, FlowNode } from '../interfaces/flow-types';

/** Balanced default step card width (px) matching `.mj-flow-node-body`. */
export const DEFAULT_FLOW_NODE_WIDTH = DEFAULT_DIAGRAM_NODE_WIDTH;
/** Balanced default step card height (px) allowing comfortable 2-line titles and badges. */
export const DEFAULT_FLOW_NODE_HEIGHT = DEFAULT_DIAGRAM_NODE_HEIGHT;
/** Generous perpendicular spacing (px) between sibling branches so orthogonal elbows breathe. */
export const DEFAULT_FLOW_NODE_SEPARATION = DEFAULT_DIAGRAM_NODE_SEPARATION;
/** Base clear horizontal gutter (px) between columns in left-to-right workflows. */
export const DEFAULT_HORIZONTAL_RANK_GUTTER = DIAGRAM_HORIZONTAL_RANK_GUTTER;
/** Base clear vertical gutter (px) between rows in top-to-bottom workflows. */
export const DEFAULT_VERTICAL_RANK_GUTTER = DIAGRAM_VERTICAL_RANK_GUTTER;
/** Minimum step card width (px) preserved for flow editor layout parity. */
const FLOW_MIN_NODE_WIDTH_PX = 200;
/** Minimum step card height (px) preserved for flow editor layout parity. */
const FLOW_MIN_NODE_HEIGHT_PX = 80;

export interface FlowNodeSizeMap {
  Get(nodeID: string): { Width: number; Height: number } | undefined;
}

/** Estimates rendered pill dimensions for a flow edge label via `@memberjunction/diagram-core`. */
export function EstimateEdgeLabelSize(label: string | undefined | null): { Width: number; Height: number } {
  return EstimateDiagramEdgeLabelSize(label);
}

/**
 * Pure label-aware Visio/FigJam-caliber flow layout delegating directly to
 * `ComputeHierarchicalLayout` in `@memberjunction/diagram-core`.
 */
export function ComputeLabelAwareFlowLayout(
  nodes: readonly FlowNode[],
  connections: readonly FlowConnection[],
  direction: FlowLayoutDirection = 'vertical',
  measuredSizes?: FlowNodeSizeMap,
  spacingOverrides?: { NodeSeparation?: number; VerticalRankGutter?: number; HorizontalRankGutter?: number },
): FlowLayoutResult {
  const laidOut = ComputeHierarchicalLayout(nodes, connections, {
    Direction: direction,
    MeasuredSizes: measuredSizes,
    NodeSeparation: spacingOverrides?.NodeSeparation ?? DEFAULT_FLOW_NODE_SEPARATION,
    VerticalRankGutter: spacingOverrides?.VerticalRankGutter ?? DEFAULT_VERTICAL_RANK_GUTTER,
    HorizontalRankGutter: spacingOverrides?.HorizontalRankGutter ?? DEFAULT_HORIZONTAL_RANK_GUTTER,
    MinNodeWidth: FLOW_MIN_NODE_WIDTH_PX,
    MinNodeHeight: FLOW_MIN_NODE_HEIGHT_PX,
    DefaultNodeWidth: DEFAULT_FLOW_NODE_WIDTH,
    DefaultNodeHeight: DEFAULT_FLOW_NODE_HEIGHT,
  });
  return { Positions: laidOut.Positions };
}
