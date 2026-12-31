/**
 * @fileoverview Pure L1A types for `@memberjunction/ng-hierarchy-canvas`.
 * Zero MemberJunction runtime dependencies.
 */

import type {
  HierarchyGroupKind,
  HierarchyNodeInput,
  HierarchyOrientation,
} from '@memberjunction/display-core';

/** Layout orientation alias matching `HierarchyOrientation` in `@memberjunction/display-core`. */
export type HierarchyCanvasOrientation = HierarchyOrientation;

/** Node card style variant. */
export type HierarchyCanvasNodeStyle = 'card' | 'compact';

/** Group container classification for explicit host-supplied Department/Division descriptors. */
export type HierarchyCanvasGroupKind = HierarchyGroupKind;

/** Export formats supported by `<mj-hierarchy-canvas>` toolbar actions and imperative helpers. */
export type HierarchyCanvasExportFormat = 'svg' | 'png';

/** Explicit host-supplied group descriptor (Department, Division, or custom container). */
export interface HierarchyCanvasGroup {
  ID: string;
  Label: string;
  Kind?: HierarchyCanvasGroupKind;
  Subtitle?: string;
  ParentGroupID?: string | null;
  MemberNodeIds: readonly string[];
  AccentColor?: string;
}

/** Positioned group container mirrored from `@memberjunction/diagram-core` `AutoSizeDiagramGroups`. */
export interface HierarchyCanvasRenderedGroup {
  ID: string;
  Label: string;
  Kind: HierarchyCanvasGroupKind;
  Subtitle?: string;
  ParentGroupID: string | null;
  MemberNodeIds: string[];
  X: number;
  Y: number;
  Width: number;
  Height: number;
  HeaderHeight: number;
  AccentColor: string;
}

/** Browser Canvas 2D PNG export payload returned by `HierarchyCanvasComponent.ExportAsPNG`. */
export interface HierarchyCanvasPngExportResult {
  Blob: Blob;
  Bytes: Uint8Array;
  Width: number;
  Height: number;
  Scale: number;
  MimeType: 'image/png';
}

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

/** Positioned link rendered between parent and child nodes (orthogonal in TB/LR, straight in radial). */
export interface HierarchyCanvasLink {
  Key: string;
  ParentID: string;
  ChildID: string;
  PathData: string;
  IsOnMatchPath: boolean;
  Degraded?: boolean;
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
