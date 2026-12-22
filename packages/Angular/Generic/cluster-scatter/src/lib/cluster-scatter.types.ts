/**
 * @fileoverview Pure L1A types for `@memberjunction/ng-cluster-scatter`.
 * Zero MemberJunction runtime dependencies.
 */

/** A single projected data point rendered in the scatter plot. */
export interface ClusterScatterPoint {
  X: number;
  Y: number;
  Z?: number;
  ClusterId: number;
  Label: string;
  VectorKey: string;
  Metadata: Record<string, unknown>;
}

/** Summary descriptor for a cluster shown in legend, hulls, and labels. */
export interface ClusterScatterCluster {
  Id: number;
  Label: string;
  Color: string;
  MemberCount: number;
}

/** Visible SVG viewport rectangle in viewBox units. */
export interface ClusterViewportRect {
  MinX: number;
  MinY: number;
  Width: number;
  Height: number;
}

/** Serializable viewport pan/zoom transform. */
export interface ClusterViewportTransform {
  TranslateX: number;
  TranslateY: number;
  Scale: number;
}

/** Serializable state returned by `GetState()` and accepted by `ApplyState()`. */
export interface ClusterScatterState {
  Viewport: ClusterViewportTransform;
  SelectedPointIds: string[];
  Yaw: number;
  Pitch: number;
}

/** Context passed into `TooltipTemplate` and `DetailCardTemplate` slots. */
export interface ClusterPointSlotContext {
  $implicit: ClusterScatterPoint;
  Point: ClusterScatterPoint;
  ClusterLabel: string;
  ClusterColor: string;
  Entries: Array<{ Key: string; Label: string; Value: unknown }>;
}

/** Default 10-color accessible categorical palette for clusters. */
export const DEFAULT_CLUSTER_SCATTER_COLORS: readonly string[] = [
  '#5b8def',
  '#34d399',
  '#fbbf24',
  '#f472b6',
  '#a78bfa',
  '#fb923c',
  '#22d3ee',
  '#f87171',
  '#4ade80',
  '#e879f9',
];
