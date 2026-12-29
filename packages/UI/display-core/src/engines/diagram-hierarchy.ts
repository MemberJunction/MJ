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
const GROUP_SIBLING_BASE_GAP_PX = 24; // Extra whitespace between adjacent Department/Division group borders
const GROUP_RANK_BASE_GAP_PX = 32; // Extra whitespace between parent/child ranks when groups are active
const HIERARCHY_CORNER_RADIUS_PX = 8; // Rounded orthogonal elbow radius for hierarchy connectors
const HIERARCHY_PORT_STUB_OFFSET_PX = 16; // Exit/entry stub length before first orthogonal bend
const HIERARCHY_ROUTE_CLEARANCE_PX = 10; // Obstacle clearance margin around hierarchy cards
const DEFAULT_FIT_PADDING_PX = 48; // Viewport breathing room around hierarchy bounds
const DEFAULT_MIN_SCALE = 0.2; // Minimum interactive zoom scale for large hierarchies
const DEFAULT_MAX_SCALE = 2.5; // Maximum interactive zoom scale for close card inspection
const DEFAULT_MAX_FIT_SCALE = 1.05; // Auto-fit ceiling so compact hierarchies stay balanced
const MIN_LAYOUT_WIDTH_FLOOR_PX = 80; // Lower bound passed to ComputeHierarchicalLayout MinNodeWidth
const MIN_LAYOUT_HEIGHT_FLOOR_PX = 44; // Lower bound passed to ComputeHierarchicalLayout MinNodeHeight
const MAX_GROUP_NESTING_GUARD = 32; // Cycle-breaking depth guard when ordering nested groups

const DEFAULT_GROUP_ACCENT_BY_KIND: Readonly<Record<HierarchyGroupKind, string>> = {
  division: 'var(--mj-status-info)',
  department: 'var(--mj-brand-primary)',
  group: 'var(--mj-status-success)',
};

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

  const visibleNodeByKey = new Map<string, { ID: string; X: number; Y: number }>();
  for (const node of positionedNodes) {
    visibleNodeByKey.set(NormalizeIdKey(node.ID), node);
  }

  const descriptorByKey = new Map<string, HierarchyGroupDescriptor>();
  const directMembersByGroupKey = new Map<string, string[]>();
  for (const desc of groupDescriptors) {
    const gKey = NormalizeIdKey(desc.ID);
    if (!gKey || descriptorByKey.has(gKey)) continue;
    descriptorByKey.set(gKey, desc);
    const visibleMembers: string[] = [];
    const seenMemberKeys = new Set<string>();
    for (const memberId of desc.MemberNodeIds ?? []) {
      const mKey = NormalizeIdKey(memberId);
      const matchedNode = visibleNodeByKey.get(mKey);
      if (matchedNode && !seenMemberKeys.has(mKey)) {
        seenMemberKeys.add(mKey);
        visibleMembers.push(matchedNode.ID);
      }
    }
    directMembersByGroupKey.set(gKey, visibleMembers);
  }

  const retainedKeys = collectNonEmptyGroupKeys(descriptorByKey, directMembersByGroupKey);
  if (retainedKeys.size === 0) return [];

  const groupDepths = computeGroupNestingDepths(descriptorByKey, retainedKeys);
  const nodeGroupAssignment = assignDeepestGroupPerNode(descriptorByKey, retainedKeys, directMembersByGroupKey, groupDepths);

  const diagramNodes: DiagramNode[] = positionedNodes.map((n) => ({
    ID: n.ID,
    Kind: 'process',
    Label: n.ID,
    Position: { X: n.X, Y: n.Y },
    Size: { Width: nodeWidth, Height: nodeHeight },
    GroupID: nodeGroupAssignment.get(NormalizeIdKey(n.ID)) ?? null,
    Ports: [],
  }));

  const diagramGroups: DiagramGroup[] = Array.from(retainedKeys).map((gKey) => {
    const desc = descriptorByKey.get(gKey)!;
    const parentKey = desc.ParentGroupID ? NormalizeIdKey(desc.ParentGroupID) : '';
    const validParentId =
      parentKey && retainedKeys.has(parentKey) && !wouldGroupCycle(descriptorByKey, gKey, parentKey)
        ? descriptorByKey.get(parentKey)!.ID
        : null;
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
  const orderedKeys = Array.from(retainedKeys).sort((a, b) => {
    const depthDiff = (groupDepths.get(a) ?? 0) - (groupDepths.get(b) ?? 0);
    if (depthDiff !== 0) return depthDiff;
    return a.localeCompare(b);
  });

  return orderedKeys.map((gKey) => {
    const desc = descriptorByKey.get(gKey)!;
    const box = sizedByKey.get(gKey)!;
    const kind: HierarchyGroupKind = desc.Kind ?? 'group';
    return {
      ID: desc.ID,
      Label: desc.Label,
      Kind: kind,
      Subtitle: desc.Subtitle,
      ParentGroupID: box.ParentGroupID ?? null,
      MemberNodeIds: directMembersByGroupKey.get(gKey) ?? [],
      X: Number(box.Position.X.toFixed(2)),
      Y: Number(box.Position.Y.toFixed(2)),
      Width: Number(box.Size.Width.toFixed(2)),
      Height: Number(box.Size.Height.toFixed(2)),
      HeaderHeight: box.HeaderHeight ?? DEFAULT_GROUP_HEADER_HEIGHT_PX,
      AccentColor: box.AccentColor ?? ResolveHierarchyGroupAccent(kind, desc.AccentColor),
    };
  });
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
  const hasGroups = Boolean(input.Groups && input.Groups.length > 0);
  const nestingLevels = hasGroups ? computeMaxDescriptorNesting(input.Groups!) : 0;
  const groupSiblingMin = computeGroupAwareSiblingSeparation(input.Orientation, nestingLevels);
  const groupRankMin = computeGroupAwareRankGutter(input.Orientation, nestingLevels);
  const nodeSep = hasGroups ? Math.max(input.SiblingSpacing, groupSiblingMin) : input.SiblingSpacing;
  const rankGutter = hasGroups ? Math.max(input.LevelSpacing, groupRankMin) : input.LevelSpacing;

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
      NodeSeparation: nodeSep,
      HorizontalRankGutter: rankGutter,
      VerticalRankGutter: rankGutter,
      DefaultNodeWidth: input.NodeWidth,
      DefaultNodeHeight: input.NodeHeight,
      MinNodeWidth: Math.min(MIN_LAYOUT_WIDTH_FLOOR_PX, input.NodeWidth),
      MinNodeHeight: Math.min(MIN_LAYOUT_HEIGHT_FLOOR_PX, input.NodeHeight),
      Margin: 0,
    },
  );

  const positionedLight: Array<{ ID: string; X: number; Y: number }> = [];
  for (const node of input.Nodes) {
    const pt = laid.Positions.get(node.ID) ?? { X: 0, Y: 0 };
    positions.set(node.ID, pt);
    positionedLight.push({ ID: node.ID, X: pt.X, Y: pt.Y });
  }

  const groups = ProjectHierarchyGroups(positionedLight, input.Groups, input.NodeWidth, input.NodeHeight);
  const groupIdByNodeKey = buildNodeGroupLookup(groups);
  const ports = createDirectionalPorts(input.Orientation);

  const diagramDoc: Pick<DiagramDocument, 'Nodes' | 'Edges' | 'Direction' | 'DefaultRouting' | 'Groups'> = {
    Direction: direction,
    DefaultRouting: 'orthogonal',
    Groups: groups.map((g) => toDiagramGroup(g)),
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
      EndMarker: 'none',
    })),
  };

  const routedMap = ComputeDiagramRoutes(diagramDoc, {
    Radius: HIERARCHY_CORNER_RADIUS_PX,
    Offset: HIERARCHY_PORT_STUB_OFFSET_PX,
    Clearance: HIERARCHY_ROUTE_CLEARANCE_PX,
    IncludeGroupHeaderObstacles: false,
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
  const defaultColor = options?.DefaultColor ?? 'var(--mj-brand-primary)';
  const isRadial = layout.Orientation === 'radial';
  const direction: DiagramLayoutDirection = layout.Orientation === 'left-to-right' ? 'horizontal' : 'vertical';
  const groupIdByNodeKey = buildNodeGroupLookup(layout.Groups);
  const ports = layout.Orientation === 'radial' ? createRadialPorts() : createDirectionalPorts(layout.Orientation);

  const nodes: DiagramNode[] = layout.Nodes.map((n) => ({
    ID: n.ID,
    Kind: 'process',
    Label: n.Name,
    ...(n.Subtitle ? { Subtitle: n.Subtitle } : {}),
    AccentColor: n.Color ?? defaultColor,
    GroupID: groupIdByNodeKey.get(NormalizeIdKey(n.ID)) ?? null,
    Position: { X: n.X, Y: n.Y },
    Size: { Width: nodeWidth, Height: nodeHeight },
    Ports: ports.map((p) => ({ ...p, ID: `${n.ID}:${p.ID}` })),
  }));

  const edges: DiagramEdge[] = layout.Links.map((link) => {
    const edge: DiagramEdge = {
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
    };
    if (!isRadial && link.Points && link.Points.length > 2) {
      edge.Waypoints = link.Points.slice(1, -1).map((pt) => ({ X: pt.X, Y: pt.Y }));
    }
    return edge;
  });

  return {
    SchemaVersion: DIAGRAM_SCHEMA_VERSION,
    ID: options?.DocumentID ?? 'hierarchy-diagram',
    Title: options?.Title ?? 'Hierarchy Diagram',
    Direction: direction,
    DefaultRouting: isRadial ? 'straight' : 'orthogonal',
    Groups: layout.Groups.map((g) => toDiagramGroup(g)),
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
    const bounds = ComputeDocumentBounds({
      Nodes: layout.Nodes.map((n) => ({
        ID: n.ID,
        Kind: 'process',
        Label: n.Name,
        Position: { X: n.X, Y: n.Y },
        Size: { Width: nodeW, Height: nodeH },
        Ports: [],
      })),
      Groups: layout.Groups.map((g) => toDiagramGroup(g)),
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

function toDiagramGroup(group: PositionedHierarchyGroup): DiagramGroup {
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
  };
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

function computeMaxDescriptorNesting(descriptors: readonly HierarchyGroupDescriptor[]): number {
  const byKey = new Map<string, HierarchyGroupDescriptor>();
  for (const d of descriptors) {
    const k = NormalizeIdKey(d.ID);
    if (k) byKey.set(k, d);
  }
  let maxDepth = 1;
  for (const key of byKey.keys()) {
    let depth = 1;
    let cur = byKey.get(key)?.ParentGroupID ?? null;
    const seen = new Set<string>([key]);
    while (cur && depth < MAX_GROUP_NESTING_GUARD) {
      const pKey = NormalizeIdKey(cur);
      if (!byKey.has(pKey) || seen.has(pKey)) break;
      seen.add(pKey);
      depth++;
      cur = byKey.get(pKey)?.ParentGroupID ?? null;
    }
    if (depth > maxDepth) maxDepth = depth;
  }
  return maxDepth;
}

function computeGroupAwareSiblingSeparation(
  orientation: Exclude<HierarchyOrientation, 'radial'>,
  nestingLevels: number,
): number {
  const levels = Math.max(1, nestingLevels);
  if (orientation === 'left-to-right') {
    // Siblings stack vertically in LR: clear nested top headers + top/bottom padding between adjacent groups
    return levels * (DEFAULT_GROUP_HEADER_HEIGHT_PX + DEFAULT_GROUP_PADDING_PX * 2) + GROUP_SIBLING_BASE_GAP_PX;
  }
  // Siblings sit side-by-side in TB: clear nested left/right padding between adjacent groups
  return (levels + 1) * DEFAULT_GROUP_PADDING_PX * 2 + GROUP_SIBLING_BASE_GAP_PX;
}

function computeGroupAwareRankGutter(
  orientation: Exclude<HierarchyOrientation, 'radial'>,
  nestingLevels: number,
): number {
  const levels = Math.max(1, nestingLevels);
  if (orientation === 'left-to-right') {
    // Ranks advance horizontally in LR: clear nested side padding + orthogonal elbow room
    return levels * DEFAULT_GROUP_PADDING_PX * 2 + GROUP_RANK_BASE_GAP_PX;
  }
  // Ranks advance vertically in TB: clear nested group header + padding + orthogonal elbow room
  return levels * (DEFAULT_GROUP_HEADER_HEIGHT_PX + DEFAULT_GROUP_PADDING_PX) + GROUP_RANK_BASE_GAP_PX;
}
