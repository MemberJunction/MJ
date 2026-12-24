/**
 * @fileoverview Pure L1A types for `@memberjunction/ng-cluster-scatter`.
 * Depends only on L0 `@memberjunction/display-core` design-token constants (zero MJ core/entities dependencies).
 */

import { CLUSTER_PALETTE_TOKENS } from '@memberjunction/display-core';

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

/** Default accessible categorical token palette for clusters (delegates to L0 `display-core` design tokens). */
export const DEFAULT_CLUSTER_SCATTER_COLORS: readonly string[] = CLUSTER_PALETTE_TOKENS;
