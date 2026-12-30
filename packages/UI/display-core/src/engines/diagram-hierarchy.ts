/**
 * Pure L0 adapter delegating Hierarchy Canvas TB/LR placement, explicit
 * Department/Division group sizing, orthogonal connector routing, viewport
 * fit/zoom math, and canonical `DiagramDocument` projection to
 * `@memberjunction/diagram-core` (§5.6).
 *
 * Zero DOM, zero Angular, zero MemberJunction runtime dependencies.
 * Never infers group membership from node label text — all Department and
 * Division containers originate strictly from explicit host descriptors.
 */

import {
  AutoSizeDiagramGroups,
  CanonicalDiagramKey,
  ComputeDiagramRoutes,
  ComputeDocumentBounds,
  ComputeFitViewport,
  ComputeHierarchicalLayout,
  DEFAULT_ORTHOGONAL_CLEARANCE,
  DEFAULT_ORTHOGONAL_OFFSET,
  DEFAULT_ORTHOGONAL_RADIUS,
  DIAGRAM_SCHEMA_VERSION,
  ZoomViewportAtPoint,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramGroup,
  type DiagramLayoutDirection,
  type DiagramNode,
  type DiagramPoint,
  type DiagramPort,
  type DiagramRect,
  type DiagramRouteResult,
  type DiagramViewport,
} from '@memberjunction/diagram-core';
import type { HierarchyOrientation } from '../types/display-config.js';
import { IdsEqual, NormalizeIdKey } from '../utils/id-compare.util.js';

/** Semantic classification for an explicit host-supplied hierarchy group container. */
/** Shared depth-based accent token palette used by both live canvas cards and diagram exports. */
export const HIERARCHY_DEPTH_ACCENT_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-color-accent-purple, var(--mj-brand-primary))',
];

export type HierarchyGroupKind = 'department' | 'division' | 'group';

/** Explicit host-supplied group descriptor (Department, Division, or custom container). */
export interface HierarchyGroupDescriptor {
  ID: string;
  Label: string;
  Kind?: HierarchyGroupKind;
  Subtitle?: string;
  ParentGroupID?: string | null;
  MemberNodeIds: readonly string[];
  AccentColor?: string;
}

/** Positioned group bounding box computed via `AutoSizeDiagramGroups`. */
export interface PositionedHierarchyGroup {
  ID: string;
  Label: string;
  Kind: HierarchyGroupKind;
  Subtitle?: string;
  ParentGroupID: string | null;
  MemberNodeIds: string[];
  X: number;
  Y: number;
  Width: number;
  Height: number;
  HeaderHeight: number;
  AccentColor: string;
  /** Nesting depth (`0` for outermost Divisions, `1+` for nested Departments) governing paint order. */
  Depth?: number;
  /** True when a non-contiguous group was split into separate boxes to avoid enclosing non-members. */
  IsSplit?: boolean;
  /** Original group descriptor ID when `IsSplit` is true. */
  SplitFromGroupID?: string;
  /** Diagnostic explaining a fallback split when single-box containment was geometrically impossible. */
  Diagnostic?: string;
}

/** Minimal positioned node fields needed for group projection, document building, and viewport math. */
export interface HierarchyDiagramNodeLike {
  ID: string;
  Name: string;
  ParentKey: string | null;
  Subtitle?: string;
  Icon?: string;
  Color?: string;
  X: number;
  Y: number;
  Depth: number;
}

/** Minimal positioned link fields needed for document building and orthogonal routing. */
export interface HierarchyDiagramLinkLike {
  ParentID: string;
  ChildID: string;
  X1: number;
  Y1: number;
  X2: number;
  Y2: number;
  PathD?: string;
  Points?: readonly DiagramPoint[];
  Degraded?: boolean;
}

/** Minimal layout result shape accepted by projection and viewport helpers. */
export interface HierarchyDiagramLayoutLike {
  Orientation: HierarchyOrientation;
  Nodes: readonly HierarchyDiagramNodeLike[];
  Links: readonly HierarchyDiagramLinkLike[];
  Groups: readonly PositionedHierarchyGroup[];
}

/** Input parameters for delegating TB/LR hierarchy placement and routing to `@memberjunction/diagram-core`. */
export interface HierarchyDiagramPlacementInput {
  Nodes: ReadonlyArray<{
    ID: string;
    Name: string;
    ParentKey: string | null;
    Subtitle?: string;
    Color?: string;
  }>;
  Links: ReadonlyArray<{ ParentID: string; ChildID: string }>;
  Orientation: Exclude<HierarchyOrientation, 'radial'>;
  NodeWidth: number;
  NodeHeight: number;
  SiblingSpacing: number;
  LevelSpacing: number;
  Groups?: readonly HierarchyGroupDescriptor[];
}

/** Delegated TB/LR node coordinates, auto-sized groups, and orthogonal link routes. */
export interface HierarchyDiagramPlacementResult {
  Positions: Map<string, DiagramPoint>;
  Groups: PositionedHierarchyGroup[];
  Routes: Map<string, DiagramRouteResult>;
}

/** Options controlling `BuildHierarchyDiagramDocument`. */
export interface HierarchyDiagramDocumentOptions {
  DocumentID?: string;
  Title?: string;
  NodeWidth?: number;
  NodeHeight?: number;
  DefaultColor?: string;
}

/** Options controlling `ComputeHierarchyFitViewport`. */
export interface HierarchyFitViewportOptions {
  NodeWidth?: number;
  NodeHeight?: number;
  Padding?: number;
  MinScale?: number;
  MaxScale?: number;
  PreserveScale?: number;
}

const DEFAULT_HIERARCHY_NODE_WIDTH_PX = 220; // Default org-chart card width in canvas pixels
const DEFAULT_HIERARCHY_NODE_HEIGHT_PX = 84; // Default org-chart card height in canvas pixels
const DEFAULT_GROUP_PADDING_PX = 20; // Inner padding framing cards inside Department/Division containers
const DEFAULT_GROUP_HEADER_HEIGHT_PX = 32; // Top header bar height inside Department/Division containers
const MIN_DIAGRAM_GROUP_WIDTH_PX = 260; // Matches diagram-core ComputeGroupBoundsForChildren minimum group width
const MIN_DIAGRAM_GROUP_HEIGHT_PX = 160; // Matches diagram-core ComputeGroupBoundsForChildren minimum group height
const GROUP_SIBLING_BASE_GAP_PX = 36; // Clear whitespace between adjacent Department/Division group borders
const GROUP_RANK_BASE_GAP_PX = 48; // Clear whitespace between parent/child ranks when groups are active
const DEFAULT_FIT_PADDING_PX = 48; // Viewport breathing room around hierarchy bounds
const DEFAULT_MIN_SCALE = 0.2; // Minimum interactive zoom scale for large hierarchies
const DEFAULT_MAX_SCALE = 2.5; // Maximum interactive zoom scale for close card inspection
const DEFAULT_MAX_FIT_SCALE = 1.05; // Auto-fit ceiling so compact hierarchies stay balanced
const MIN_LAYOUT_WIDTH_FLOOR_PX = 80; // Lower bound passed to ComputeHierarchicalLayout MinNodeWidth
const MIN_LAYOUT_HEIGHT_FLOOR_PX = 44; // Lower bound passed to ComputeHierarchicalLayout MinNodeHeight
const MAX_GROUP_NESTING_GUARD = 32; // Cycle-breaking depth guard when ordering nested groups

/** Shared routing options matching `BuildDiagramScene` defaults so live hierarchy links and SVG/PNG exports are identical (§5.6). */
export const HIERARCHY_ROUTE_OPTIONS = {
  Radius: DEFAULT_ORTHOGONAL_RADIUS,
  Offset: DEFAULT_ORTHOGONAL_OFFSET,
  Clearance: DEFAULT_ORTHOGONAL_CLEARANCE,
  IncludeGroupHeaderObstacles: false,
} as const;

const DEFAULT_GROUP_ACCENT_BY_KIND: Readonly<Record<HierarchyGroupKind, string>> = {
  division: 'var(--mj-status-info)',
  department: 'var(--mj-brand-primary)',
  group: 'var(--mj-status-success)',
};

/** Structural equality check for host-supplied Department/Division group descriptor arrays. */
export function AreHierarchyGroupDescriptorsEqual(
  a: readonly HierarchyGroupDescriptor[] | null | undefined,
  b: readonly HierarchyGroupDescriptor[] | null | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const ga = left[i]!;
    const gb = right[i]!;
    if (
      !IdsEqual(ga.ID, gb.ID) ||
      ga.Label !== gb.Label ||
      (ga.Kind ?? 'group') !== (gb.Kind ?? 'group') ||
      (ga.Subtitle ?? '') !== (gb.Subtitle ?? '') ||
      !IdsEqual(ga.ParentGroupID ?? null, gb.ParentGroupID ?? null) ||
      (ga.AccentColor ?? '') !== (gb.AccentColor ?? '')
    ) {
      return false;
    }
    const ma = ga.MemberNodeIds ?? [];
    const mb = gb.MemberNodeIds ?? [];
    if (ma.length !== mb.length) return false;
    for (let j = 0; j < ma.length; j++) {
      if (!IdsEqual(ma[j], mb[j])) return false;
    }
  }
  return true;
}

/** Resolves the semantic design-token accent for an explicit hierarchy group descriptor. */
export function ResolveHierarchyGroupAccent(
  kind: HierarchyGroupKind = 'group',
  explicitAccent?: string,
): string {
  const trimmed = explicitAccent?.trim();
  if (trimmed && trimmed.length > 0) return trimmed;
  return DEFAULT_GROUP_ACCENT_BY_KIND[kind];
}

/** Formats a `DiagramViewport` into the canonical SVG `transform` attribute string. */
export function FormatDiagramViewportTransform(viewport: DiagramViewport): string {
  return `translate(${viewport.X.toFixed(1)}, ${viewport.Y.toFixed(1)}) scale(${viewport.Scale.toFixed(3)})`;
}

/**
 * Projects explicit host-supplied Department/Division group descriptors onto positioned
 * hierarchy nodes using `AutoSizeDiagramGroups` from `@memberjunction/diagram-core`.
 *
 * Strictly uses `descriptor.MemberNodeIds` — never infers membership from node labels.
 */
export function ProjectHierarchyGroups(
  positionedNodes: ReadonlyArray<{ ID: string; X: number; Y: number }>,
  groupDescriptors: readonly HierarchyGroupDescriptor[] | undefined,
  nodeWidth: number = DEFAULT_HIERARCHY_NODE_WIDTH_PX,
  nodeHeight: number = DEFAULT_HIERARCHY_NODE_HEIGHT_PX,
): PositionedHierarchyGroup[] {
  if (!groupDescriptors || groupDescriptors.length === 0 || positionedNodes.length === 0) {
    return [];
  }

  const resolved = resolveGroupMembership(
    positionedNodes.map((n) => n.ID),
    groupDescriptors,
  );
  if (resolved.RetainedKeys.size === 0) return [];

  const diagramNodes: DiagramNode[] = positionedNodes.map((n) => ({
    ID: n.ID,
    Kind: 'process',
    Label: n.ID,
    Position: { X: n.X, Y: n.Y },
    Size: { Width: nodeWidth, Height: nodeHeight },
    GroupID: resolved.NodeGroupAssignment.get(NormalizeIdKey(n.ID)) ?? null,
    Ports: [],
  }));

  const diagramGroups: DiagramGroup[] = Array.from(resolved.RetainedKeys).map((gKey) => {
    const desc = resolved.DescriptorByKey.get(gKey)!;
    const validParentId = resolved.ValidParentIdByKey.get(gKey) ?? null;
    const kind: HierarchyGroupKind = desc.Kind ?? 'group';
    return {
      ID: desc.ID,
      Kind: kind === 'division' ? 'swimlane' : 'group',
      Label: desc.Label,
      Subtitle: desc.Subtitle,
      ParentGroupID: validParentId,
      Position: { X: 0, Y: 0 },
      Size: { Width: nodeWidth, Height: nodeHeight },
      Padding: DEFAULT_GROUP_PADDING_PX,
      HeaderHeight: DEFAULT_GROUP_HEADER_HEIGHT_PX,
      AccentColor: ResolveHierarchyGroupAccent(kind, desc.AccentColor),
    };
  });

  const sized = AutoSizeDiagramGroups({ Nodes: diagramNodes, Groups: diagramGroups });
  const sizedByKey = new Map<string, DiagramGroup>();
  for (const g of sized) {
    sizedByKey.set(NormalizeIdKey(g.ID), g);
  }

  // Paint outer containers (lower depth, e.g., Divisions) before inner containers (Departments)
  const orderedKeys = Array.from(resolved.RetainedKeys).sort((a, b) => {
    const depthDiff = (resolved.GroupDepths.get(a) ?? 0) - (resolved.GroupDepths.get(b) ?? 0);
    if (depthDiff !== 0) return depthDiff;
    return a.localeCompare(b);
  });

  const projected: PositionedHierarchyGroup[] = orderedKeys.map((gKey) => {
    const desc = resolved.DescriptorByKey.get(gKey)!;
    const box = sizedByKey.get(gKey)!;
    const kind: HierarchyGroupKind = desc.Kind ?? 'group';
    return {
      ID: desc.ID,
      Label: desc.Label,
      Kind: kind,
      Subtitle: desc.Subtitle,
      ParentGroupID: box.ParentGroupID ?? null,
      MemberNodeIds: resolved.AssignedMembersByGroupKey.get(gKey) ?? [],
      X: Number(box.Position.X.toFixed(2)),
      Y: Number(box.Position.Y.toFixed(2)),
      Width: Number(box.Size.Width.toFixed(2)),
      Height: Number(box.Size.Height.toFixed(2)),
      HeaderHeight: box.HeaderHeight ?? DEFAULT_GROUP_HEADER_HEIGHT_PX,
      AccentColor: box.AccentColor ?? ResolveHierarchyGroupAccent(kind, desc.AccentColor),
      Depth: resolved.GroupDepths.get(gKey) ?? 0,
    };
  });

  return enforceDisjointGroupBoxes(projected, positionedNodes, nodeWidth, nodeHeight);
}

/**
 * Delegates TB and LR hierarchy placement, explicit group auto-sizing, and
 * obstacle-avoiding orthogonal link routing to `@memberjunction/diagram-core`.
 */
export function ComputeDiagramHierarchyPlacement(
  input: HierarchyDiagramPlacementInput,
): HierarchyDiagramPlacementResult {
  const positions = new Map<string, DiagramPoint>();
  const routes = new Map<string, DiagramRouteResult>();
  if (input.Nodes.length === 0) {
    return { Positions: positions, Groups: [], Routes: routes };
  }

  const direction: DiagramLayoutDirection = input.Orientation === 'left-to-right' ? 'horizontal' : 'vertical';
  const resolved = resolveGroupMembership(
    input.Nodes.map((n) => n.ID),
    input.Groups,
  );
  const hasActiveGroups = resolved.RetainedKeys.size > 0;

  const computedPositions = hasActiveGroups
    ? computeGroupedHierarchyPositions(input, direction, resolved)
    : computeFlatHierarchyPositions(input, direction);

  const positionedLight: Array<{ ID: string; X: number; Y: number }> = [];
  for (const node of input.Nodes) {
    const pt = computedPositions.get(node.ID) ?? { X: 0, Y: 0 };
    positions.set(node.ID, pt);
    positionedLight.push({ ID: node.ID, X: pt.X, Y: pt.Y });
  }

  const groups = ProjectHierarchyGroups(positionedLight, input.Groups, input.NodeWidth, input.NodeHeight);
  const groupIdByNodeKey = buildNodeGroupLookup(groups);
  const ports = createDirectionalPorts(input.Orientation);

  // Omit Groups from the routing document and use diagram-core default routing options so
  // live TB/LR routes match `BuildDiagramScene` SVG/PNG exports identically (Points & PathD).
  const diagramDoc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting'> = {
    Direction: direction,
    DefaultRouting: 'orthogonal',
    Nodes: input.Nodes.map((n) => {
      const pt = positions.get(n.ID) ?? { X: 0, Y: 0 };
      return {
        ID: n.ID,
        Kind: 'process',
        Label: n.Name,
        Subtitle: n.Subtitle,
        AccentColor: n.Color,
        GroupID: groupIdByNodeKey.get(NormalizeIdKey(n.ID)) ?? null,
        Position: { X: pt.X, Y: pt.Y },
        Size: { Width: input.NodeWidth, Height: input.NodeHeight },
        Ports: ports.map((p) => ({ ...p, ID: `${n.ID}:${p.ID}` })),
      };
    }),
    Edges: input.Links.map((l) => ({
      ID: `${l.ParentID}->${l.ChildID}`,
      SourceNodeID: l.ParentID,
      SourcePortID: `${l.ParentID}:out`,
      TargetNodeID: l.ChildID,
      TargetPortID: `${l.ChildID}:in`,
      Routing: 'orthogonal',
      StartMarker: 'none',
      EndMarker: 'none',
    })),
  };

  const routedMap = ComputeDiagramRoutes(diagramDoc, {
    DefaultDirection: direction,
    DefaultRouting: 'orthogonal',
    Radius: HIERARCHY_ROUTE_OPTIONS.Radius,
    Offset: HIERARCHY_ROUTE_OPTIONS.Offset,
    Clearance: HIERARCHY_ROUTE_OPTIONS.Clearance,
  });

  for (const link of input.Links) {
    const edgeKey = `${link.ParentID}->${link.ChildID}`;
    const routed = routedMap.Get(edgeKey);
    if (routed) {
      routes.set(edgeKey, routed);
    }
  }

  return { Positions: positions, Groups: groups, Routes: routes };
}

/**
 * Projects any `HierarchyLayoutResult` (TB, LR, or radial) into a canonical
 * `DiagramDocument` (`SchemaVersion: 2`) suitable for `BuildDiagramScene`,
 * standalone SVG serialization, and browser Canvas 2D PNG export.
 */
export function BuildHierarchyDiagramDocument(
  layout: HierarchyDiagramLayoutLike,
  options?: HierarchyDiagramDocumentOptions,
): DiagramDocument {
  const nodeWidth = options?.NodeWidth ?? DEFAULT_HIERARCHY_NODE_WIDTH_PX;
  const nodeHeight = options?.NodeHeight ?? DEFAULT_HIERARCHY_NODE_HEIGHT_PX;
  const explicitDefaultColor = options?.DefaultColor;
  const isRadial = layout.Orientation === 'radial';
  const direction: DiagramLayoutDirection = layout.Orientation === 'left-to-right' ? 'horizontal' : 'vertical';
  const groupIdByNodeKey = buildNodeGroupLookup(layout.Groups);
  const ports = layout.Orientation === 'radial' ? createRadialPorts() : createDirectionalPorts(layout.Orientation);

  const nodes: DiagramNode[] = layout.Nodes.map((n) => ({
    ID: n.ID,
    Kind: 'process',
    Label: n.Name,
    ...(n.Subtitle ? { Subtitle: n.Subtitle } : {}),
    AccentColor: n.Color ?? explicitDefaultColor ?? HIERARCHY_DEPTH_ACCENT_TOKENS[Math.abs(n.Depth) % HIERARCHY_DEPTH_ACCENT_TOKENS.length] ?? 'var(--mj-brand-primary)',
    GroupID: groupIdByNodeKey.get(NormalizeIdKey(n.ID)) ?? null,
    Position: { X: n.X, Y: n.Y },
    Size: { Width: nodeWidth, Height: nodeHeight },
    Ports: ports.map((p) => ({ ...p, ID: `${n.ID}:${p.ID}` })),
  }));

  const edges: DiagramEdge[] = layout.Links.map((link) => ({
    ID: `${link.ParentID}->${link.ChildID}`,
    SourceNodeID: link.ParentID,
    TargetNodeID: link.ChildID,
    Routing: isRadial ? 'straight' : 'orthogonal',
    StartMarker: 'none',
    EndMarker: 'none',
    ...(!isRadial
      ? {
          SourcePortID: `${link.ParentID}:out`,
          TargetPortID: `${link.ChildID}:in`,
        }
      : {}),
  }));

  const maxGroupDepth = computeMaxPositionedGroupDepth(layout.Groups);

  return {
    SchemaVersion: DIAGRAM_SCHEMA_VERSION,
    ID: options?.DocumentID ?? 'hierarchy-diagram',
    Title: options?.Title ?? 'Hierarchy Diagram',
    Direction: direction,
    DefaultRouting: isRadial ? 'straight' : 'orthogonal',
    Groups: layout.Groups.map((g) => toDiagramGroup(g, maxGroupDepth)),
    Nodes: nodes,
    Edges: edges,
  };
}

/**
 * Computes a fitted `DiagramViewport` covering all visible hierarchy nodes and
 * Department/Division group containers via `@memberjunction/diagram-core`.
 */
export function ComputeHierarchyFitViewport(
  layout: HierarchyDiagramLayoutLike,
  viewportWidth: number,
  viewportHeight: number,
  options?: HierarchyFitViewportOptions,
): DiagramViewport | null {
  if (layout.Nodes.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return null;
  }

  const nodeW = options?.NodeWidth ?? DEFAULT_HIERARCHY_NODE_WIDTH_PX;
  const nodeH = options?.NodeHeight ?? DEFAULT_HIERARCHY_NODE_HEIGHT_PX;
  const minScale = options?.MinScale ?? DEFAULT_MIN_SCALE;
  const maxScale = options?.MaxScale ?? DEFAULT_MAX_FIT_SCALE;
  const padding = options?.Padding ?? DEFAULT_FIT_PADDING_PX;

  const rects: DiagramRect[] = [
    ...layout.Nodes.map((n) => ({ X: n.X, Y: n.Y, Width: nodeW, Height: nodeH })),
    ...layout.Groups.map((g) => ({ X: g.X, Y: g.Y, Width: g.Width, Height: g.Height })),
  ];

  if (options?.PreserveScale !== undefined && Number.isFinite(options.PreserveScale)) {
    const scale = Math.max(minScale, Math.min(DEFAULT_MAX_SCALE, options.PreserveScale));
    const maxGroupDepth = computeMaxPositionedGroupDepth(layout.Groups);
    const bounds = ComputeDocumentBounds({
      Nodes: layout.Nodes.map((n) => ({
        ID: n.ID,
        Kind: 'process',
        Label: n.Name,
        Position: { X: n.X, Y: n.Y },
        Size: { Width: nodeW, Height: nodeH },
        Ports: [],
      })),
      Groups: layout.Groups.map((g) => toDiagramGroup(g, maxGroupDepth)),
    });
    if (!bounds) return null;
    const centerX = (bounds.MinX + bounds.MaxX) / 2;
    const centerY = (bounds.MinY + bounds.MaxY) / 2;
    return {
      X: viewportWidth / 2 - centerX * scale,
      Y: viewportHeight / 2 - centerY * scale,
      Scale: scale,
    };
  }

  return ComputeFitViewport(rects, viewportWidth, viewportHeight, {
    Padding: padding,
    MinScale: minScale,
    MaxScale: maxScale,
    DefaultWidth: nodeW,
    DefaultHeight: nodeH,
  });
}

/** Delegates cursor-anchored or center-anchored hierarchy zoom to `@memberjunction/diagram-core`. */
export function ZoomHierarchyViewportAtPoint(
  viewport: DiagramViewport,
  nextScale: number,
  anchorScreenPoint: DiagramPoint,
  minScale: number = DEFAULT_MIN_SCALE,
  maxScale: number = DEFAULT_MAX_SCALE,
): DiagramViewport {
  return ZoomViewportAtPoint(viewport, nextScale, anchorScreenPoint, minScale, maxScale);
}

/** Computes a `DiagramViewport` centered on a specific positioned hierarchy node. */
export function CenterHierarchyViewportOnNode(
  node: Pick<HierarchyDiagramNodeLike, 'X' | 'Y'>,
  nodeWidth: number,
  nodeHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  scale: number,
): DiagramViewport {
  const cx = node.X + nodeWidth / 2;
  const cy = node.Y + nodeHeight / 2;
  return {
    X: viewportWidth / 2 - cx * scale,
    Y: viewportHeight / 2 - cy * scale,
    Scale: scale,
  };
}

/** Builds a straight center-to-center SVG path used in radial mode when no orthogonal route applies. */
export function BuildRadialHierarchyLinkPath(
  link: Pick<HierarchyDiagramLinkLike, 'X1' | 'Y1' | 'X2' | 'Y2'>,
  nodeWidth: number,
  nodeHeight: number,
): string {
  const sx = link.X1 + nodeWidth / 2;
  const sy = link.Y1 + nodeHeight / 2;
  const tx = link.X2 + nodeWidth / 2;
  const ty = link.Y2 + nodeHeight / 2;
  return `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`;
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

function createDirectionalPorts(orientation: Exclude<HierarchyOrientation, 'radial'>): DiagramPort[] {
  if (orientation === 'left-to-right') {
    return [
      { ID: 'in', Direction: 'input', Side: 'left', OffsetRatio: 0.5 },
      { ID: 'out', Direction: 'output', Side: 'right', OffsetRatio: 0.5 },
    ];
  }
  return [
    { ID: 'in', Direction: 'input', Side: 'top', OffsetRatio: 0.5 },
    { ID: 'out', Direction: 'output', Side: 'bottom', OffsetRatio: 0.5 },
  ];
}

function createRadialPorts(): DiagramPort[] {
  return [{ ID: 'center', Direction: 'both', Side: 'auto', OffsetRatio: 0.5 }];
}

function toDiagramGroup(group: PositionedHierarchyGroup, maxGroupDepth: number): DiagramGroup {
  const depth = group.Depth ?? 0;
  // Keep every group strictly below edges/nodes (ZIndex 0) while painting outer Divisions before nested Departments.
  const zIndex = depth - maxGroupDepth - 1;
  return {
    ID: group.ID,
    Kind: group.Kind === 'division' ? 'swimlane' : 'group',
    Label: group.Label,
    ...(group.Subtitle ? { Subtitle: group.Subtitle } : {}),
    ParentGroupID: group.ParentGroupID,
    Position: { X: group.X, Y: group.Y },
    Size: { Width: group.Width, Height: group.Height },
    HeaderHeight: group.HeaderHeight,
    Padding: DEFAULT_GROUP_PADDING_PX,
    AccentColor: group.AccentColor,
    ZIndex: zIndex,
  };
}

interface ResolvedGroupMembership {
  DescriptorByKey: Map<string, HierarchyGroupDescriptor>;
  RetainedKeys: Set<string>;
  GroupDepths: Map<string, number>;
  ValidParentIdByKey: Map<string, string | null>;
  NodeGroupAssignment: Map<string, string>;
  AssignedMembersByGroupKey: Map<string, string[]>;
}

function resolveGroupMembership(
  visibleNodeIds: readonly string[],
  groupDescriptors: readonly HierarchyGroupDescriptor[] | undefined,
): ResolvedGroupMembership {
  const descriptorByKey = new Map<string, HierarchyGroupDescriptor>();
  const validParentIdByKey = new Map<string, string | null>();
  const assignedMembersByGroupKey = new Map<string, string[]>();
  if (!groupDescriptors || groupDescriptors.length === 0 || visibleNodeIds.length === 0) {
    return {
      DescriptorByKey: descriptorByKey,
      RetainedKeys: new Set(),
      GroupDepths: new Map(),
      ValidParentIdByKey: validParentIdByKey,
      NodeGroupAssignment: new Map(),
      AssignedMembersByGroupKey: assignedMembersByGroupKey,
    };
  }

  const visibleIdByKey = new Map<string, string>();
  for (const id of visibleNodeIds) visibleIdByKey.set(NormalizeIdKey(id), id);

  const rawDirectByGroupKey = new Map<string, string[]>();
  for (const desc of groupDescriptors) {
    const gKey = NormalizeIdKey(desc.ID);
    if (!gKey || descriptorByKey.has(gKey)) continue;
    descriptorByKey.set(gKey, desc);
    const visibleMembers: string[] = [];
    const seen = new Set<string>();
    for (const memberId of desc.MemberNodeIds ?? []) {
      const mKey = NormalizeIdKey(memberId);
      const matched = visibleIdByKey.get(mKey);
      if (matched && !seen.has(mKey)) {
        seen.add(mKey);
        visibleMembers.push(matched);
      }
    }
    rawDirectByGroupKey.set(gKey, visibleMembers);
  }

  const initialRetained = collectNonEmptyGroupKeys(descriptorByKey, rawDirectByGroupKey);
  if (initialRetained.size === 0) {
    return {
      DescriptorByKey: descriptorByKey,
      RetainedKeys: new Set(),
      GroupDepths: new Map(),
      ValidParentIdByKey: validParentIdByKey,
      NodeGroupAssignment: new Map(),
      AssignedMembersByGroupKey: assignedMembersByGroupKey,
    };
  }

  const initialDepths = computeGroupNestingDepths(descriptorByKey, initialRetained);
  const nodeGroupAssignment = assignDeepestGroupPerNode(descriptorByKey, initialRetained, rawDirectByGroupKey, initialDepths);
  for (const gKey of initialRetained) assignedMembersByGroupKey.set(gKey, []);
  for (const [mKey, groupId] of nodeGroupAssignment.entries()) {
    const gKey = NormalizeIdKey(groupId);
    const matchedId = visibleIdByKey.get(mKey);
    if (matchedId) {
      assignedMembersByGroupKey.get(gKey)?.push(matchedId);
    }
  }

  // Re-prune any group whose sole members were claimed by a deeper/higher-priority group
  const retainedKeys = collectNonEmptyGroupKeys(descriptorByKey, assignedMembersByGroupKey);
  const groupDepths = computeGroupNestingDepths(descriptorByKey, retainedKeys);
  for (const gKey of retainedKeys) {
    const desc = descriptorByKey.get(gKey)!;
    const pKey = desc.ParentGroupID ? NormalizeIdKey(desc.ParentGroupID) : '';
    const validParent =
      pKey && retainedKeys.has(pKey) && !wouldGroupCycle(descriptorByKey, gKey, pKey)
        ? descriptorByKey.get(pKey)!.ID
        : null;
    validParentIdByKey.set(gKey, validParent);
  }

  return {
    DescriptorByKey: descriptorByKey,
    RetainedKeys: retainedKeys,
    GroupDepths: groupDepths,
    ValidParentIdByKey: validParentIdByKey,
    NodeGroupAssignment: nodeGroupAssignment,
    AssignedMembersByGroupKey: assignedMembersByGroupKey,
  };
}

function computeMaxPositionedGroupDepth(groups: readonly PositionedHierarchyGroup[]): number {
  if (groups.length === 0) return 0;
  const byKey = new Map<string, PositionedHierarchyGroup>();
  for (const g of groups) byKey.set(NormalizeIdKey(g.ID), g);
  let maxDepth = 0;
  for (const g of groups) {
    let depth = g.Depth;
    if (depth === undefined) {
      depth = 0;
      let cur = g.ParentGroupID ? NormalizeIdKey(g.ParentGroupID) : null;
      const seen = new Set<string>([NormalizeIdKey(g.ID)]);
      while (cur && depth < MAX_GROUP_NESTING_GUARD) {
        if (!byKey.has(cur) || seen.has(cur)) break;
        seen.add(cur);
        depth++;
        const nextParent = byKey.get(cur)?.ParentGroupID;
        cur = nextParent ? NormalizeIdKey(nextParent) : null;
      }
    }
    if (depth > maxDepth) maxDepth = depth;
  }
  return maxDepth;
}

function rectsStrictlyOverlap(a: DiagramRect, b: DiagramRect): boolean {
  return a.X < b.X + b.Width && a.X + a.Width > b.X && a.Y < b.Y + b.Height && a.Y + a.Height > b.Y;
}

function isGroupAncestor(
  ancestorKey: string,
  candidateDescendantKey: string,
  byKey: ReadonlyMap<string, PositionedHierarchyGroup>,
): boolean {
  let cur = byKey.get(candidateDescendantKey)?.ParentGroupID ?? null;
  let hops = 0;
  const seen = new Set<string>([candidateDescendantKey]);
  while (cur && hops < MAX_GROUP_NESTING_GUARD) {
    const pKey = NormalizeIdKey(cur);
    if (pKey === ancestorKey) return true;
    if (seen.has(pKey)) break;
    seen.add(pKey);
    cur = byKey.get(pKey)?.ParentGroupID ?? null;
    hops++;
  }
  return false;
}

function buildFullMemberKeysByGroup(
  groups: readonly PositionedHierarchyGroup[],
  byKey: ReadonlyMap<string, PositionedHierarchyGroup>,
): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const g of groups) {
    const gKey = NormalizeIdKey(g.ID);
    const members = new Set<string>(g.MemberNodeIds.map((id) => NormalizeIdKey(id)));
    for (const other of groups) {
      const oKey = NormalizeIdKey(other.ID);
      if (oKey !== gKey && isGroupAncestor(gKey, oKey, byKey)) {
        for (const id of other.MemberNodeIds) members.add(NormalizeIdKey(id));
      }
    }
    map.set(gKey, members);
  }
  return map;
}

function groupHasGeometryViolation(
  group: PositionedHierarchyGroup,
  allGroups: readonly PositionedHierarchyGroup[],
  byKey: ReadonlyMap<string, PositionedHierarchyGroup>,
  fullMembers: ReadonlySet<string>,
  positionedNodes: ReadonlyArray<{ ID: string; X: number; Y: number }>,
  nodeWidth: number,
  nodeHeight: number,
): boolean {
  const gKey = NormalizeIdKey(group.ID);
  const gRect: DiagramRect = { X: group.X, Y: group.Y, Width: group.Width, Height: group.Height };
  for (const node of positionedNodes) {
    if (fullMembers.has(NormalizeIdKey(node.ID))) continue;
    if (rectsStrictlyOverlap(gRect, { X: node.X, Y: node.Y, Width: nodeWidth, Height: nodeHeight })) {
      return true;
    }
  }
  for (const other of allGroups) {
    const oKey = NormalizeIdKey(other.ID);
    if (oKey === gKey) continue;
    if (isGroupAncestor(gKey, oKey, byKey) || isGroupAncestor(oKey, gKey, byKey)) continue;
    if (rectsStrictlyOverlap(gRect, { X: other.X, Y: other.Y, Width: other.Width, Height: other.Height })) {
      return true;
    }
  }
  return false;
}

function computeClusterBox(
  nodes: ReadonlyArray<{ ID: string; X: number; Y: number }>,
  nodeWidth: number,
  nodeHeight: number,
  headerHeight: number,
): DiagramRect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const n of nodes) {
    minX = Math.min(minX, n.X);
    minY = Math.min(minY, n.Y);
    maxX = Math.max(maxX, n.X + nodeWidth);
    maxY = Math.max(maxY, n.Y + nodeHeight);
  }
  return {
    X: Number((minX - DEFAULT_GROUP_PADDING_PX).toFixed(2)),
    Y: Number((minY - DEFAULT_GROUP_PADDING_PX - headerHeight).toFixed(2)),
    Width: Number((maxX - minX + DEFAULT_GROUP_PADDING_PX * 2).toFixed(2)),
    Height: Number((maxY - minY + DEFAULT_GROUP_PADDING_PX * 2 + headerHeight).toFixed(2)),
  };
}

function splitOffendingGroup(
  group: PositionedHierarchyGroup,
  memberNodes: ReadonlyArray<{ ID: string; X: number; Y: number }>,
  nonMemberRects: readonly DiagramRect[],
  placedGroupRects: readonly DiagramRect[],
  nodeWidth: number,
  nodeHeight: number,
): PositionedHierarchyGroup[] {
  const sorted = [...memberNodes].sort((a, b) => a.X - b.X || a.Y - b.Y || a.ID.localeCompare(b.ID));
  const clusters: Array<Array<{ ID: string; X: number; Y: number }>> = [];
  for (const member of sorted) {
    let placed = false;
    for (const cluster of clusters) {
      const candidateBox = computeClusterBox([...cluster, member], nodeWidth, nodeHeight, group.HeaderHeight);
      const hitsNonMember = nonMemberRects.some((r) => rectsStrictlyOverlap(candidateBox, r));
      const hitsOtherGroup = placedGroupRects.some((r) => rectsStrictlyOverlap(candidateBox, r));
      if (!hitsNonMember && !hitsOtherGroup) {
        cluster.push(member);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push([member]);
  }
  const diagnostic = 'Split group container to prevent enclosing non-member nodes or overlapping unrelated groups.';
  return clusters.map((cluster, idx) => {
    const box = computeClusterBox(cluster, nodeWidth, nodeHeight, group.HeaderHeight);
    const suffix = clusters.length > 1 ? ` (${idx + 1}/${clusters.length})` : '';
    return {
      ...group,
      ID: clusters.length > 1 ? `${group.ID}__part_${idx + 1}` : group.ID,
      Label: `${group.Label}${suffix}`,
      ParentGroupID: null,
      MemberNodeIds: cluster.map((m) => m.ID),
      X: box.X,
      Y: box.Y,
      Width: box.Width,
      Height: box.Height,
      Depth: 0,
      IsSplit: true,
      SplitFromGroupID: group.ID,
      Diagnostic: diagnostic,
    };
  });
}

/**
 * Verifies that every projected group box encloses only its members and stays disjoint
 * from unrelated groups; falls back to split boxes with diagnostics when impossible
 * (e.g. non-contiguous memberships in radial layouts).
 */
function enforceDisjointGroupBoxes(
  groups: PositionedHierarchyGroup[],
  positionedNodes: ReadonlyArray<{ ID: string; X: number; Y: number }>,
  nodeWidth: number,
  nodeHeight: number,
): PositionedHierarchyGroup[] {
  if (groups.length === 0) return groups;
  const byKey = new Map<string, PositionedHierarchyGroup>();
  for (const g of groups) byKey.set(NormalizeIdKey(g.ID), g);
  const fullMembersByKey = buildFullMemberKeysByGroup(groups, byKey);

  const offendingKeys = new Set<string>();
  for (const g of groups) {
    const gKey = NormalizeIdKey(g.ID);
    const fullMembers = fullMembersByKey.get(gKey) ?? new Set<string>();
    if (groupHasGeometryViolation(g, groups, byKey, fullMembers, positionedNodes, nodeWidth, nodeHeight)) {
      offendingKeys.add(gKey);
    }
  }
  if (offendingKeys.size === 0) return groups;

  const nodeByKey = new Map<string, { ID: string; X: number; Y: number }>();
  for (const n of positionedNodes) nodeByKey.set(NormalizeIdKey(n.ID), n);

  const retained: PositionedHierarchyGroup[] = [];
  const placedRects: DiagramRect[] = [];
  for (const g of groups) {
    if (!offendingKeys.has(NormalizeIdKey(g.ID))) {
      retained.push(g);
      placedRects.push({ X: g.X, Y: g.Y, Width: g.Width, Height: g.Height });
    }
  }

  for (const g of groups) {
    const gKey = NormalizeIdKey(g.ID);
    if (!offendingKeys.has(gKey)) continue;
    const directNodes = g.MemberNodeIds
      .map((id) => nodeByKey.get(NormalizeIdKey(id)))
      .filter((n): n is { ID: string; X: number; Y: number } => Boolean(n));
    if (directNodes.length === 0) continue;
    const fullMembers = fullMembersByKey.get(gKey) ?? new Set<string>();
    const nonMemberRects = positionedNodes
      .filter((n) => !fullMembers.has(NormalizeIdKey(n.ID)))
      .map((n) => ({ X: n.X, Y: n.Y, Width: nodeWidth, Height: nodeHeight }));
    const parts = splitOffendingGroup(g, directNodes, nonMemberRects, placedRects, nodeWidth, nodeHeight);
    for (const part of parts) {
      retained.push(part);
      placedRects.push({ X: part.X, Y: part.Y, Width: part.Width, Height: part.Height });
    }
  }

  return retained.sort((a, b) => (a.Depth ?? 0) - (b.Depth ?? 0) || a.ID.localeCompare(b.ID));
}

function collectNonEmptyGroupKeys(
  descriptorByKey: ReadonlyMap<string, HierarchyGroupDescriptor>,
  directMembersByGroupKey: ReadonlyMap<string, string[]>,
): Set<string> {
  const retained = new Set<string>();
  for (const [gKey, members] of directMembersByGroupKey.entries()) {
    if (members.length > 0) {
      retained.add(gKey);
    }
  }
  // Propagate upward so outer Divisions wrapping non-empty Departments are retained
  let added = true;
  while (added) {
    added = false;
    for (const gKey of Array.from(retained)) {
      const parentId = descriptorByKey.get(gKey)?.ParentGroupID;
      if (!parentId) continue;
      const pKey = NormalizeIdKey(parentId);
      if (descriptorByKey.has(pKey) && !retained.has(pKey) && !wouldGroupCycle(descriptorByKey, gKey, pKey)) {
        retained.add(pKey);
        added = true;
      }
    }
  }
  return retained;
}

function wouldGroupCycle(
  descriptorByKey: ReadonlyMap<string, HierarchyGroupDescriptor>,
  childKey: string,
  candidateParentKey: string,
): boolean {
  if (IdsEqual(childKey, candidateParentKey)) return true;
  let cur: string | null = candidateParentKey;
  const visited = new Set<string>([childKey]);
  let hops = 0;
  while (cur && hops < MAX_GROUP_NESTING_GUARD) {
    if (visited.has(cur)) return true;
    visited.add(cur);
    const parentId: string | null = descriptorByKey.get(cur)?.ParentGroupID ?? null;
    cur = parentId ? NormalizeIdKey(parentId) : null;
    hops++;
  }
  return false;
}

function computeGroupNestingDepths(
  descriptorByKey: ReadonlyMap<string, HierarchyGroupDescriptor>,
  retainedKeys: ReadonlySet<string>,
): Map<string, number> {
  const depths = new Map<string, number>();
  for (const gKey of retainedKeys) {
    let depth = 0;
    let cur = descriptorByKey.get(gKey)?.ParentGroupID ?? null;
    const visited = new Set<string>([gKey]);
    while (cur && depth < MAX_GROUP_NESTING_GUARD) {
      const pKey = NormalizeIdKey(cur);
      if (!retainedKeys.has(pKey) || visited.has(pKey)) break;
      visited.add(pKey);
      depth++;
      cur = descriptorByKey.get(pKey)?.ParentGroupID ?? null;
    }
    depths.set(gKey, depth);
  }
  return depths;
}

function assignDeepestGroupPerNode(
  descriptorByKey: ReadonlyMap<string, HierarchyGroupDescriptor>,
  retainedKeys: ReadonlySet<string>,
  directMembersByGroupKey: ReadonlyMap<string, string[]>,
  groupDepths: ReadonlyMap<string, number>,
): Map<string, string> {
  const assignment = new Map<string, { GroupID: string; Depth: number; CanonicalKey: string }>();
  for (const gKey of retainedKeys) {
    const desc = descriptorByKey.get(gKey)!;
    const depth = groupDepths.get(gKey) ?? 0;
    const canonical = CanonicalDiagramKey(desc.ID);
    for (const memberId of directMembersByGroupKey.get(gKey) ?? []) {
      const mKey = NormalizeIdKey(memberId);
      const prev = assignment.get(mKey);
      if (!prev || depth > prev.Depth || (depth === prev.Depth && canonical.localeCompare(prev.CanonicalKey) < 0)) {
        assignment.set(mKey, { GroupID: desc.ID, Depth: depth, CanonicalKey: canonical });
      }
    }
  }
  const result = new Map<string, string>();
  for (const [mKey, val] of assignment.entries()) {
    result.set(mKey, val.GroupID);
  }
  return result;
}

function buildNodeGroupLookup(groups: readonly PositionedHierarchyGroup[]): Map<string, string> {
  const lookup = new Map<string, string>();
  // Groups are ordered parent-before-child; later (inner) groups override outer ones
  for (const g of groups) {
    for (const memberId of g.MemberNodeIds) {
      lookup.set(NormalizeIdKey(memberId), g.ID);
    }
  }
  return lookup;
}

function computeFlatHierarchyPositions(
  input: HierarchyDiagramPlacementInput,
  direction: DiagramLayoutDirection,
): Map<string, DiagramPoint> {
  const laid = ComputeHierarchicalLayout(
    input.Nodes.map((n) => ({
      ID: n.ID,
      Size: { Width: input.NodeWidth, Height: input.NodeHeight },
    })),
    input.Links.map((l) => ({
      SourceNodeID: l.ParentID,
      TargetNodeID: l.ChildID,
    })),
    {
      Direction: direction,
      NodeSeparation: input.SiblingSpacing,
      HorizontalRankGutter: input.LevelSpacing,
      VerticalRankGutter: input.LevelSpacing,
      DefaultNodeWidth: input.NodeWidth,
      DefaultNodeHeight: input.NodeHeight,
      MinNodeWidth: Math.min(MIN_LAYOUT_WIDTH_FLOOR_PX, input.NodeWidth),
      MinNodeHeight: Math.min(MIN_LAYOUT_HEIGHT_FLOOR_PX, input.NodeHeight),
      Margin: 0,
    },
  );
  const positions = new Map<string, DiagramPoint>();
  for (const node of input.Nodes) {
    const pt = laid.Positions.get(node.ID) ?? { X: 0, Y: 0 };
    positions.set(node.ID, { X: Math.round(pt.X), Y: Math.round(pt.Y) });
  }
  return positions;
}

interface LayoutContainerItem {
  ItemID: string;
  Width: number;
  Height: number;
}

function nodeContainerKey(nodeId: string): string {
  return `n:${nodeId}`;
}

function groupContainerKey(groupKey: string): string {
  return `g:${groupKey}`;
}

/**
 * Bottom-up recursive cluster layout delegating every container level (nested Departments,
 * outer Divisions, and top-level canvas) to `ComputeHierarchicalLayout` from
 * `@memberjunction/diagram-core`. Every container reserves the exact outer box dimensions
 * matching `AutoSizeDiagramGroups` (`ComputeGroupBoundsForChildren`), guaranteeing strictly
 * disjoint, member-only Department/Division containers on unbalanced trees and cross-group
 * reparents without modifying `@memberjunction/diagram-core`.
 */
function computeGroupedHierarchyPositions(
  input: HierarchyDiagramPlacementInput,
  direction: DiagramLayoutDirection,
  resolved: ResolvedGroupMembership,
): Map<string, DiagramPoint> {
  const parentGroupKeyByKey = new Map<string, string | null>();
  const childGroupKeysByKey = new Map<string, string[]>();
  const topGroupKeys: string[] = [];

  for (const gKey of resolved.RetainedKeys) {
    const parentId = resolved.ValidParentIdByKey.get(gKey) ?? null;
    const parentKey = parentId ? NormalizeIdKey(parentId) : null;
    parentGroupKeyByKey.set(gKey, parentKey);
    if (!childGroupKeysByKey.has(gKey)) childGroupKeysByKey.set(gKey, []);
  }
  for (const gKey of Array.from(resolved.RetainedKeys).sort((a, b) => a.localeCompare(b))) {
    const pKey = parentGroupKeyByKey.get(gKey) ?? null;
    if (pKey && childGroupKeysByKey.has(pKey)) {
      childGroupKeysByKey.get(pKey)!.push(gKey);
    } else {
      topGroupKeys.push(gKey);
    }
  }

  const ungroupedNodeIds = input.Nodes.filter((n) => !resolved.NodeGroupAssignment.has(NormalizeIdKey(n.ID))).map(
    (n) => n.ID,
  );

  const resolveChildItemInContainer = (nodeId: string, containerGroupKey: string | null): string | null => {
    const assignedGroupId = resolved.NodeGroupAssignment.get(NormalizeIdKey(nodeId)) ?? null;
    if (containerGroupKey === null) {
      if (!assignedGroupId) return nodeContainerKey(nodeId);
      let cur = NormalizeIdKey(assignedGroupId);
      let hops = 0;
      while (hops < MAX_GROUP_NESTING_GUARD) {
        const nextParent = parentGroupKeyByKey.get(cur) ?? null;
        if (!nextParent) return groupContainerKey(cur);
        cur = nextParent;
        hops++;
      }
      return groupContainerKey(cur);
    }
    if (!assignedGroupId) return null;
    let cur = NormalizeIdKey(assignedGroupId);
    if (cur === containerGroupKey) return nodeContainerKey(nodeId);
    let hops = 0;
    while (hops < MAX_GROUP_NESTING_GUARD) {
      const nextParent = parentGroupKeyByKey.get(cur) ?? null;
      if (!nextParent) return null;
      if (nextParent === containerGroupKey) return groupContainerKey(cur);
      cur = nextParent;
      hops++;
    }
    return null;
  };

  // Process nested groups bottom-up (deepest first) so parent groups know exact child box sizes
  const bottomUpGroupKeys = Array.from(resolved.RetainedKeys).sort((a, b) => {
    const depthDiff = (resolved.GroupDepths.get(b) ?? 0) - (resolved.GroupDepths.get(a) ?? 0);
    if (depthDiff !== 0) return depthDiff;
    return a.localeCompare(b);
  });

  const groupBoxSizeByKey = new Map<string, { Width: number; Height: number }>();
  const groupChildOffsetsByKey = new Map<string, Map<string, DiagramPoint>>();
  const minW = Math.min(MIN_LAYOUT_WIDTH_FLOOR_PX, input.NodeWidth);
  const minH = Math.min(MIN_LAYOUT_HEIGHT_FLOOR_PX, input.NodeHeight);

  for (const gKey of bottomUpGroupKeys) {
    const items: LayoutContainerItem[] = [];
    for (const nodeId of resolved.AssignedMembersByGroupKey.get(gKey) ?? []) {
      items.push({ ItemID: nodeContainerKey(nodeId), Width: input.NodeWidth, Height: input.NodeHeight });
    }
    for (const subKey of childGroupKeysByKey.get(gKey) ?? []) {
      const subSize = groupBoxSizeByKey.get(subKey)!;
      items.push({ ItemID: groupContainerKey(subKey), Width: subSize.Width, Height: subSize.Height });
    }
    const internalEdges = buildAcyclicContractedEdges(input.Links, (id) => resolveChildItemInContainer(id, gKey));
    const subLaid = ComputeHierarchicalLayout(
      items.map((item) => ({ ID: item.ItemID, Size: { Width: item.Width, Height: item.Height } })),
      internalEdges,
      {
        Direction: direction,
        NodeSeparation: input.SiblingSpacing,
        HorizontalRankGutter: input.LevelSpacing,
        VerticalRankGutter: input.LevelSpacing,
        DefaultNodeWidth: input.NodeWidth,
        DefaultNodeHeight: input.NodeHeight,
        MinNodeWidth: minW,
        MinNodeHeight: minH,
        Margin: 0,
      },
    );

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const item of items) {
      const pt = subLaid.Positions.get(item.ItemID) ?? { X: 0, Y: 0 };
      minX = Math.min(minX, pt.X);
      minY = Math.min(minY, pt.Y);
      maxX = Math.max(maxX, pt.X + item.Width);
      maxY = Math.max(maxY, pt.Y + item.Height);
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      maxX = input.NodeWidth;
      maxY = input.NodeHeight;
    }

    const offsets = new Map<string, DiagramPoint>();
    for (const item of items) {
      const pt = subLaid.Positions.get(item.ItemID) ?? { X: 0, Y: 0 };
      offsets.set(item.ItemID, {
        X: Math.round(pt.X - minX + DEFAULT_GROUP_PADDING_PX),
        Y: Math.round(pt.Y - minY + DEFAULT_GROUP_PADDING_PX + DEFAULT_GROUP_HEADER_HEIGHT_PX),
      });
    }
    groupChildOffsetsByKey.set(gKey, offsets);
    groupBoxSizeByKey.set(gKey, {
      Width: Math.max(MIN_DIAGRAM_GROUP_WIDTH_PX, Math.round(maxX - minX + DEFAULT_GROUP_PADDING_PX * 2)),
      Height: Math.max(
        MIN_DIAGRAM_GROUP_HEIGHT_PX,
        Math.round(maxY - minY + DEFAULT_GROUP_PADDING_PX * 2 + DEFAULT_GROUP_HEADER_HEIGHT_PX),
      ),
    });
  }

  // Lay out top-level canvas treating each outermost Division/Department as a solid block
  const rootItems: LayoutContainerItem[] = [
    ...ungroupedNodeIds.map((nodeId) => ({
      ItemID: nodeContainerKey(nodeId),
      Width: input.NodeWidth,
      Height: input.NodeHeight,
    })),
    ...topGroupKeys.map((topKey) => {
      const sz = groupBoxSizeByKey.get(topKey)!;
      return { ItemID: groupContainerKey(topKey), Width: sz.Width, Height: sz.Height };
    }),
  ];
  const rootEdges = buildAcyclicContractedEdges(input.Links, (id) => resolveChildItemInContainer(id, null));
  const rootLaid = ComputeHierarchicalLayout(
    rootItems.map((item) => ({ ID: item.ItemID, Size: { Width: item.Width, Height: item.Height } })),
    rootEdges,
    {
      Direction: direction,
      NodeSeparation: Math.max(input.SiblingSpacing, GROUP_SIBLING_BASE_GAP_PX),
      HorizontalRankGutter: Math.max(input.LevelSpacing, GROUP_RANK_BASE_GAP_PX),
      VerticalRankGutter: Math.max(input.LevelSpacing, GROUP_RANK_BASE_GAP_PX),
      DefaultNodeWidth: input.NodeWidth,
      DefaultNodeHeight: input.NodeHeight,
      MinNodeWidth: minW,
      MinNodeHeight: minH,
      Margin: 0,
    },
  );

  // Propagate world coordinates top-down from root layout into nested containers
  const positions = new Map<string, DiagramPoint>();
  const placeGroup = (gKey: string, originX: number, originY: number): void => {
    const offsets = groupChildOffsetsByKey.get(gKey);
    for (const nodeId of resolved.AssignedMembersByGroupKey.get(gKey) ?? []) {
      const off = offsets?.get(nodeContainerKey(nodeId)) ?? {
        X: DEFAULT_GROUP_PADDING_PX,
        Y: DEFAULT_GROUP_PADDING_PX + DEFAULT_GROUP_HEADER_HEIGHT_PX,
      };
      positions.set(nodeId, { X: Math.round(originX + off.X), Y: Math.round(originY + off.Y) });
    }
    for (const subKey of childGroupKeysByKey.get(gKey) ?? []) {
      const off = offsets?.get(groupContainerKey(subKey)) ?? {
        X: DEFAULT_GROUP_PADDING_PX,
        Y: DEFAULT_GROUP_PADDING_PX + DEFAULT_GROUP_HEADER_HEIGHT_PX,
      };
      placeGroup(subKey, Math.round(originX + off.X), Math.round(originY + off.Y));
    }
  };

  for (const nodeId of ungroupedNodeIds) {
    const pt = rootLaid.Positions.get(nodeContainerKey(nodeId)) ?? { X: 0, Y: 0 };
    positions.set(nodeId, { X: Math.round(pt.X), Y: Math.round(pt.Y) });
  }
  for (const topKey of topGroupKeys) {
    const pt = rootLaid.Positions.get(groupContainerKey(topKey)) ?? { X: 0, Y: 0 };
    placeGroup(topKey, Math.round(pt.X), Math.round(pt.Y));
  }

  return positions;
}

function buildAcyclicContractedEdges(
  links: ReadonlyArray<{ ParentID: string; ChildID: string }>,
  resolveItem: (nodeId: string) => string | null,
): Array<{ SourceNodeID: string; TargetNodeID: string }> {
  const counts = new Map<string, { Source: string; Target: string; Count: number }>();
  for (const link of links) {
    const src = resolveItem(link.ParentID);
    const tgt = resolveItem(link.ChildID);
    if (!src || !tgt || src === tgt) continue;
    const key = `${src}\0${tgt}`;
    const existing = counts.get(key);
    if (existing) {
      existing.Count++;
    } else {
      counts.set(key, { Source: src, Target: tgt, Count: 1 });
    }
  }

  // Prefer higher-weight flow edges first so cross-group parent->child direction stays intuitive
  const candidates = Array.from(counts.values()).sort(
    (a, b) => b.Count - a.Count || a.Source.localeCompare(b.Source) || a.Target.localeCompare(b.Target),
  );
  const adjacency = new Map<string, Set<string>>();
  const result: Array<{ SourceNodeID: string; TargetNodeID: string }> = [];

  const canReach = (start: string, target: string): boolean => {
    const stack: string[] = [start];
    const visited = new Set<string>([start]);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === target) return true;
      const nexts = adjacency.get(cur);
      if (!nexts) continue;
      for (const nxt of nexts) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          stack.push(nxt);
        }
      }
    }
    return false;
  };

  for (const c of candidates) {
    if (canReach(c.Target, c.Source)) continue;
    if (!adjacency.has(c.Source)) adjacency.set(c.Source, new Set());
    adjacency.get(c.Source)!.add(c.Target);
    result.push({ SourceNodeID: c.Source, TargetNodeID: c.Target });
  }
  return result;
}
