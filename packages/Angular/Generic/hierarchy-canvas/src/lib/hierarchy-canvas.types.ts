/**
 * @fileoverview Pure L1A types for `@memberjunction/ng-hierarchy-canvas`.
 * Zero MemberJunction runtime dependencies.
 */

import type { HierarchyNodeInput, HierarchyOrientation } from '@memberjunction/display-core';

/** Layout orientation alias matching `HierarchyOrientation` in `@memberjunction/display-core`. */
export type HierarchyCanvasOrientation = HierarchyOrientation;

/** Node card style variant. */
export type HierarchyCanvasNodeStyle = 'card' | 'compact';

/** Input item accepted by `<mj-hierarchy-canvas>`. */
export interface HierarchyCanvasNode<TData = Record<string, unknown>> extends HierarchyNodeInput {
  Data?: TData;
}

/** Positioned view-model rendered by `<mj-hierarchy-canvas>`. */
export interface HierarchyCanvasRenderedNode<TData = Record<string, unknown>> {
  ID: string;
  Name: string;
  ParentID: string | null;
  Subtitle?: string;
  Icon?: string;
  Color?: string;
  X: number;
  Y: number;
  Depth: number;
  DirectChildCount: number;
  TotalDescendantCount: number;
  IsExpanded: boolean;
  IsSelected: boolean;
  IsMatched: boolean;
  IsOnMatchPath: boolean;
  IsFocusRoot: boolean;
  Data?: TData;
}

/** Positioned Bezier link rendered between parent and child nodes. */
export interface HierarchyCanvasLink {
  Key: string;
  ParentID: string;
  ChildID: string;
  PathData: string;
  IsOnMatchPath: boolean;
}

/** Serializable viewport, expansion, orientation, and focus state. */
export interface HierarchyCanvasState {
  Orientation: HierarchyCanvasOrientation;
  ZoomLevel: number;
  PanX: number;
  PanY: number;
  CollapsedNodeIds: string[];
  FocusNodeId: string | null;
  SelectedNodeId: string | null;
  SearchQuery: string;
}

/** Context passed into `NodeTemplate` / `NodeActionsTemplate` / `DetailDrawerTemplate`. */
export interface HierarchyNodeSlotContext<TData = Record<string, unknown>> {
  $implicit: HierarchyCanvasRenderedNode<TData>;
  Node: HierarchyCanvasRenderedNode<TData>;
  IsSelected: boolean;
  IsFocusRoot: boolean;
  IsReparentTarget: boolean;
}

/** Context passed into `ToolbarActionsTemplate`. */
export interface HierarchyToolbarSlotContext {
  Orientation: HierarchyCanvasOrientation;
  ZoomLevel: number;
  NodeCount: number;
  MatchedCount: number;
}
