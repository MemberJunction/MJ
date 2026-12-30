/**
 * Pure L0 authorized graph subset extractor & MJ Diagram converter (`@memberjunction/display-core`, §5.8).
 *
 * Accepts strictly allowlisted DTOs (`ID`, `Label`, `Category`, approved `ParentID`, finite `X`/`Y`,
 * `SourceID`, `TargetID`, direction/style, and edge labels), omitting hidden endpoints and never
 * copying raw `TData`, source chunks, record links, or hidden provenance into the resulting diagram.
 */

import {
  AutoSizeDiagramGroups,
  CanonicalDiagramKey,
  ComputeHierarchicalLayout,
  DIAGRAM_SCHEMA_VERSION,
  NormalizeDiagramDocument,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramEdgeLineStyle,
  type DiagramGroup,
  type DiagramLayoutDirection,
  type DiagramNode,
  type DiagramNodeSizeLookup,
  type DiagramSize,
} from '@memberjunction/diagram-core';
import { GraphLayoutEngine, type GraphEdgeInput, type GraphNodeInput } from './graph-layout.engine.js';
import { IdsEqual } from '../utils/id-compare.util.js';

/** Default width (px) for nodes converted from a Knowledge Graph subset. */
export const DEFAULT_GRAPH_DIAGRAM_NODE_WIDTH_PX = 200; // Legible card width for graph concept labels.
/** Default height (px) for nodes converted from a Knowledge Graph subset. */
export const DEFAULT_GRAPH_DIAGRAM_NODE_HEIGHT_PX = 76; // Compact two-line node card height.
/** Default horizontal spacing (px) when preserving already-spaced graph canvas coordinates. */
const DEFAULT_GRAPH_COORD_SCALE = 1; // Preserves already-spaced graph canvas pixel coordinates.
/** Minimum bounding span (px) below which input coordinates are treated as collapsed and re-laid out. */
const MIN_VALID_COORD_SPAN_PX = 24; // Detects unpositioned (0,0) or overlapping graph inputs.
/** Minimum clearance (px) required between node cards when reusing raw graph coordinates. */
const MIN_CARD_CLEARANCE_PX = 24; // Prevents tight force/circular graph layouts from producing overlapping cards.
/** Minimum clearance (px) required between unrelated cluster group boxes when reusing raw graph coordinates. */
const MIN_GROUP_CLEARANCE_PX = 24; // Prevents scattered force/hierarchy nodes from producing overlapping cluster groups.
/** Minimum empty group width (px) matching AutoSizeDiagramGroups so macro layout blocks match final group boxes. */
const MIN_CLUSTER_GROUP_WIDTH_PX = 260; // Aligns macro cluster width with ComputeGroupBoundsForChildren floor.
/** Minimum empty group height (px) matching AutoSizeDiagramGroups so macro layout blocks match final group boxes. */
const MIN_CLUSTER_GROUP_HEIGHT_PX = 160; // Aligns macro cluster height with ComputeGroupBoundsForChildren floor.
/** Default separation (px) between sibling cards laid out inside the same cluster group. */
const DEFAULT_CLUSTER_INTRA_NODE_SEP_PX = 48; // Keeps cards inside a cluster legible without bloating group bounds.
/** Default horizontal rank gutter (px) inside a cluster group. */
const DEFAULT_CLUSTER_INTRA_HORIZ_GUTTER_PX = 120; // Room for intra-cluster orthogonal connectors and edge labels.
/** Default vertical rank gutter (px) inside a cluster group. */
const DEFAULT_CLUSTER_INTRA_VERT_GUTTER_PX = 92; // Room for intra-cluster vertical connectors and edge labels.
/** Default separation (px) between macro cluster blocks and ungrouped cards. */
const DEFAULT_CLUSTER_MACRO_NODE_SEP_PX = 64; // Guarantees clear visual separation between distinct clusters.
/** Default horizontal rank gutter (px) between macro cluster blocks. */
const DEFAULT_CLUSTER_MACRO_HORIZ_GUTTER_PX = 128; // Guarantees clear corridor for cross-cluster orthogonal routes.
/** Default vertical rank gutter (px) between macro cluster blocks. */
const DEFAULT_CLUSTER_MACRO_VERT_GUTTER_PX = 96; // Guarantees clear corridor for vertical cross-cluster routes.
/** Default outer margin (px) around the cluster-aware macro layout. */
const DEFAULT_CLUSTER_MACRO_MARGIN_PX = 48; // Keeps diagram groups clear of the canvas origin.
/** Default fallback shelf gap (px) if macro Dagre ever produces colliding block bounds. */
const DEFAULT_CLUSTER_FALLBACK_GAP_PX = 56; // Guarantees zero overlapping macro blocks on cyclic cluster graphs.
/** Default inner padding (px) around member cards inside a graph cluster group. */
const DEFAULT_CLUSTER_PADDING_PX = 28; // Matches cluster DiagramGroup Padding for exact AutoSizeDiagramGroups parity.
/** Default header height (px) reserved at the top of a graph cluster group. */
const DEFAULT_CLUSTER_HEADER_HEIGHT_PX = 36; // Matches cluster DiagramGroup HeaderHeight for exact AutoSizeDiagramGroups parity.
/** Maximum character length for converted node, edge, cluster, or diagram labels. */
export const MAX_GRAPH_DIAGRAM_LABEL_CHARS = 180; // Bounds converted labels in persisted diagram JSON.

/** Semantic MJ design tokens cycled deterministically across category/parent clusters (zero hardcoded hex). */
const CLUSTER_ACCENT_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
];

/** Closed allowlisted node DTO accepted from a Knowledge Graph view (§5.8). */
export interface AuthorizedGraphNodeDto {
  ID: string;
  Label: string;
  Category?: string;
  ParentID?: string | null;
  X?: number;
  Y?: number;
  Weight?: number;
}

/** Closed allowlisted edge DTO accepted from a Knowledge Graph view (§5.8). */
export interface AuthorizedGraphEdgeDto {
  ID: string;
  SourceID: string;
  TargetID: string;
  Label?: string;
  Directed?: boolean;
  LineStyle?: DiagramEdgeLineStyle;
  Weight?: number;
}

/** Active selection scope used to extract the authorized visible graph subset (§5.8). */
export type GraphSubsetScopeKind =
  | 'multi-selection'
  | 'selected-edge'
  | 'single-node-neighborhood'
  | 'visible-graph';

/** Selection state passed into {@link ExtractAuthorizedGraphSubset}. */
export interface GraphSubsetSelectionInput {
  SelectedNodeIDs?: readonly string[];
  SelectedEdgeID?: string | null;
}

/** Deterministic cluster summary computed for preview confirmation and group creation. */
export interface GraphDiagramClusterSummary {
  ClusterKey: string;
  Label: string;
  NodeIDs: string[];
  AccentToken: string;
}

/** Authorized visible subset extracted according to §5.8 selection semantics. */
export interface ExtractedGraphSubset {
  Scope: GraphSubsetScopeKind;
  Nodes: AuthorizedGraphNodeDto[];
  Edges: AuthorizedGraphEdgeDto[];
  Clusters: GraphDiagramClusterSummary[];
  ClusterCount: number;
  OmittedEdgeCount: number;
}

/** Conversion options for {@link ConvertGraphSubsetToDiagram}. */
export interface GraphToDiagramOptions {
  Title?: string;
  DiagramID?: string;
  Direction?: DiagramLayoutDirection;
  CreateCategoryClusters?: boolean;
  NodeWidth?: number;
  NodeHeight?: number;
}

/** Result of converting an authorized graph subset into an editable MJ Diagram document. */
export interface GraphToDiagramResult {
  Document: DiagramDocument;
  Scope: GraphSubsetScopeKind;
  NodeCount: number;
  EdgeCount: number;
  ClusterCount: number;
  RemappedNodeIds: Readonly<Record<string, string>>;
  RemappedEdgeIds: Readonly<Record<string, string>>;
  OmittedEdgeCount: number;
}

function sanitizeLabel(raw: string | undefined | null, fallback: string): string {
  const cleaned = (raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!cleaned) {
    return fallback;
  }
  return cleaned.length > MAX_GRAPH_DIAGRAM_LABEL_CHARS
    ? cleaned.slice(0, MAX_GRAPH_DIAGRAM_LABEL_CHARS)
    : cleaned;
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Constructs a fresh closed {@link AuthorizedGraphNodeDto} containing ONLY allowlisted fields.
 * Never spreads the source object, guaranteeing raw `TData`, source chunks, links, and hidden
 * provenance are completely excluded (§5.8).
 */
export function SanitizeAuthorizedGraphNode(raw: AuthorizedGraphNodeDto): AuthorizedGraphNodeDto | null {
  const id = typeof raw?.ID === 'string' ? raw.ID.trim() : '';
  if (!id) {
    return null;
  }
  const dto: AuthorizedGraphNodeDto = {
    ID: id,
    Label: sanitizeLabel(raw.Label, id),
  };
  if (typeof raw.Category === 'string' && raw.Category.trim().length > 0) {
    dto.Category = sanitizeLabel(raw.Category, '');
  }
  if (typeof raw.ParentID === 'string' && raw.ParentID.trim().length > 0) {
    dto.ParentID = raw.ParentID.trim();
  }
  else if (raw.ParentID === null) {
    dto.ParentID = null;
  }
  if (isFiniteNum(raw.X) && isFiniteNum(raw.Y)) {
    dto.X = Math.round(raw.X * 100) / 100;
    dto.Y = Math.round(raw.Y * 100) / 100;
  }
  if (isFiniteNum(raw.Weight)) {
    dto.Weight = raw.Weight;
  }
  return dto;
}

/**
 * Constructs a fresh closed {@link AuthorizedGraphEdgeDto} containing ONLY allowlisted fields.
 * Never spreads the source object or retains hidden provenance (§5.8).
 */
export function SanitizeAuthorizedGraphEdge(raw: AuthorizedGraphEdgeDto): AuthorizedGraphEdgeDto | null {
  const id = typeof raw?.ID === 'string' ? raw.ID.trim() : '';
  const sourceId = typeof raw?.SourceID === 'string' ? raw.SourceID.trim() : '';
  const targetId = typeof raw?.TargetID === 'string' ? raw.TargetID.trim() : '';
  if (!id || !sourceId || !targetId) {
    return null;
  }
  const dto: AuthorizedGraphEdgeDto = {
    ID: id,
    SourceID: sourceId,
    TargetID: targetId,
    Directed: raw.Directed !== false,
  };
  if (typeof raw.Label === 'string' && raw.Label.trim().length > 0) {
    dto.Label = sanitizeLabel(raw.Label, '');
  }
  if (raw.LineStyle === 'solid' || raw.LineStyle === 'dashed' || raw.LineStyle === 'dotted') {
    dto.LineStyle = raw.LineStyle;
  }
  if (isFiniteNum(raw.Weight)) {
    dto.Weight = raw.Weight;
  }
  return dto;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Case-insensitive lookup key for UUIDs (SQL Server vs PostgreSQL), exact for opaque string IDs. */
function graphLookupKey(id: string): string {
  const trimmed = id.trim();
  return UUID_PATTERN.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function deterministicClustersFor(nodes: readonly AuthorizedGraphNodeDto[]): GraphDiagramClusterSummary[] {
  const nodeByKey = new Map<string, AuthorizedGraphNodeDto>(nodes.map((n) => [graphLookupKey(n.ID), n]));
  const parentKeysWithChildren = new Set<string>();
  for (const node of nodes) {
    if (node.ParentID) {
      const pKey = graphLookupKey(node.ParentID);
      if (nodeByKey.has(pKey) && !IdsEqual(node.ParentID, node.ID)) {
        parentKeysWithChildren.add(pKey);
      }
    }
  }
  const groups = new Map<string, { Label: string; NodeIDs: string[] }>();

  for (const node of nodes) {
    // Prefer an approved visible ParentID cluster when present; parent anchors co-group with their children; otherwise group by Category.
    let key: string | null = null;
    let label = '';
    const ownKey = graphLookupKey(node.ID);
    if (node.ParentID && nodeByKey.has(graphLookupKey(node.ParentID))) {
      const parent = nodeByKey.get(graphLookupKey(node.ParentID))!;
      key = `parent:${parent.ID}`;
      label = parent.Label;
    }
    else if (parentKeysWithChildren.has(ownKey)) {
      key = `parent:${node.ID}`;
      label = node.Label;
    }
    else if (node.Category) {
      key = `category:${node.Category.toLowerCase()}`;
      label = node.Category;
    }
    if (!key) {
      continue;
    }
    const existing = groups.get(key);
    if (existing) {
      existing.NodeIDs.push(node.ID);
    }
    else {
      groups.set(key, { Label: label, NodeIDs: [node.ID] });
    }
  }

  return Array.from(groups.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([clusterKey, entry], idx) => ({
      ClusterKey: clusterKey,
      Label: entry.Label,
      NodeIDs: [...entry.NodeIDs].sort((a, b) => a.localeCompare(b)),
      AccentToken: CLUSTER_ACCENT_TOKENS[idx % CLUSTER_ACCENT_TOKENS.length]!,
    }));
}

/**
 * Extracts the authorized visible graph subset matching §5.8 selection precedence:
 * 1. Explicit multi-selection (>= 2 visible nodes) → those nodes + visible induced edges.
 * 2. Selected edge (visible endpoints) → both endpoints + that edge.
 * 3. Single selected visible node → its visible 1-hop neighborhood.
 * 4. No selection → all filtered visible nodes and visible edges.
 *
 * Strictly omits edges with any hidden/filtered endpoint and strips `ParentID` pointers
 * referencing nodes outside the extracted visible subset.
 */
export function ExtractAuthorizedGraphSubset(
  filteredNodes: readonly AuthorizedGraphNodeDto[],
  visibleEdges: readonly AuthorizedGraphEdgeDto[],
  selection?: GraphSubsetSelectionInput | null,
): ExtractedGraphSubset {
  const sanitizedNodes: AuthorizedGraphNodeDto[] = [];
  const nodeByKey = new Map<string, AuthorizedGraphNodeDto>();
  for (const raw of filteredNodes) {
    const clean = SanitizeAuthorizedGraphNode(raw);
    if (!clean) {
      continue;
    }
    const lookupKey = graphLookupKey(clean.ID);
    if (!nodeByKey.has(lookupKey)) {
      nodeByKey.set(lookupKey, clean);
      sanitizedNodes.push(clean);
    }
  }

  const sanitizedVisibleEdges: AuthorizedGraphEdgeDto[] = [];
  let omittedEdgeCount = 0;
  const seenEdgeKeys = new Set<string>();
  for (const raw of visibleEdges) {
    const clean = SanitizeAuthorizedGraphEdge(raw);
    if (!clean) {
      omittedEdgeCount++;
      continue;
    }
    const sourceNode = nodeByKey.get(graphLookupKey(clean.SourceID));
    const targetNode = nodeByKey.get(graphLookupKey(clean.TargetID));
    if (!sourceNode || !targetNode) {
      omittedEdgeCount++;
      continue;
    }
    const edgeKey = graphLookupKey(clean.ID);
    if (!seenEdgeKeys.has(edgeKey)) {
      seenEdgeKeys.add(edgeKey);
      sanitizedVisibleEdges.push({
        ...clean,
        SourceID: sourceNode.ID,
        TargetID: targetNode.ID,
      });
    }
  }

  const selectedVisibleNodes = Array.from(new Set(
    (selection?.SelectedNodeIDs ?? [])
      .map((id) => nodeByKey.get(graphLookupKey(id))?.ID)
      .filter((id): id is string => Boolean(id)),
  ));
  const selectedVisibleEdge = selection?.SelectedEdgeID
    ? sanitizedVisibleEdges.find((e) => IdsEqual(e.ID, selection.SelectedEdgeID!.trim())) ?? null
    : null;

  let scope: GraphSubsetScopeKind;
  let pickedNodeIds: Set<string>;
  let pickedEdges: AuthorizedGraphEdgeDto[];

  if (selectedVisibleNodes.length >= 2) {
    scope = 'multi-selection';
    pickedNodeIds = new Set(selectedVisibleNodes);
    pickedEdges = sanitizedVisibleEdges.filter(
      (e) => pickedNodeIds.has(e.SourceID) && pickedNodeIds.has(e.TargetID),
    );
  }
  else if (selectedVisibleEdge) {
    scope = 'selected-edge';
    pickedNodeIds = new Set([selectedVisibleEdge.SourceID, selectedVisibleEdge.TargetID]);
    pickedEdges = [selectedVisibleEdge];
  }
  else if (selectedVisibleNodes.length === 1) {
    scope = 'single-node-neighborhood';
    const focusId = selectedVisibleNodes[0]!;
    const graphNodes: GraphNodeInput[] = sanitizedNodes.map((n) => ({ ID: n.ID, Label: n.Label, Category: n.Category }));
    const graphEdges: GraphEdgeInput[] = sanitizedVisibleEdges.map((e) => ({
      ID: e.ID,
      SourceID: e.SourceID,
      TargetID: e.TargetID,
      Label: e.Label,
      Directed: e.Directed,
    }));
    const hood = GraphLayoutEngine.FilterNeighborhood(graphNodes, graphEdges, focusId, 1);
    pickedNodeIds = new Set(hood.Nodes.map((n) => n.ID));
    pickedEdges = sanitizedVisibleEdges.filter(
      (e) => pickedNodeIds.has(e.SourceID) && pickedNodeIds.has(e.TargetID),
    );
  }
  else {
    scope = 'visible-graph';
    pickedNodeIds = new Set(sanitizedNodes.map((n) => n.ID));
    pickedEdges = sanitizedVisibleEdges;
  }

  // Strip any ParentID referencing a hidden/unselected node so hidden provenance never leaks.
  const finalNodes: AuthorizedGraphNodeDto[] = sanitizedNodes
    .filter((n) => pickedNodeIds.has(n.ID))
    .sort((a, b) => a.ID.localeCompare(b.ID))
    .map((n) => {
      const clean: AuthorizedGraphNodeDto = { ID: n.ID, Label: n.Label };
      if (n.Category) clean.Category = n.Category;
      if (n.ParentID) {
        const resolvedParent = nodeByKey.get(graphLookupKey(n.ParentID));
        if (resolvedParent && pickedNodeIds.has(resolvedParent.ID) && !IdsEqual(resolvedParent.ID, n.ID)) {
          clean.ParentID = resolvedParent.ID;
        }
      }
      if (isFiniteNum(n.X) && isFiniteNum(n.Y)) {
        clean.X = n.X;
        clean.Y = n.Y;
      }
      if (isFiniteNum(n.Weight)) clean.Weight = n.Weight;
      return clean;
    });

  const finalEdges = [...pickedEdges].sort((a, b) => a.ID.localeCompare(b.ID));
  const clusters = deterministicClustersFor(finalNodes);

  return {
    Scope: scope,
    Nodes: finalNodes,
    Edges: finalEdges,
    Clusters: clusters,
    ClusterCount: clusters.length,
    OmittedEdgeCount: omittedEdgeCount,
  };
}

function allocateDeterministicId(
  rawId: string,
  prefix: string,
  usedCanonicalKeys: Set<string>,
): string {
  const safeBase = rawId.replace(/[^A-Za-z0-9_.:-]/g, '_').replace(/^_+/, '') || prefix;
  let candidate = safeBase;
  let suffix = 2;
  const keyOf = (id: string): string => CanonicalDiagramKey(id).toLowerCase();
  while (usedCanonicalKeys.has(keyOf(candidate))) {
    candidate = `${safeBase}-${suffix}`;
    suffix++;
  }
  usedCanonicalKeys.add(keyOf(candidate));
  return candidate;
}

function hasUsableCoordinates(nodes: readonly AuthorizedGraphNodeDto[]): boolean {
  if (nodes.length === 0) {
    return true;
  }
  if (!nodes.every((n) => isFiniteNum(n.X) && isFiniteNum(n.Y))) {
    return false;
  }
  if (nodes.length === 1) {
    return true;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const n of nodes) {
    minX = Math.min(minX, n.X!);
    maxX = Math.max(maxX, n.X!);
    minY = Math.min(minY, n.Y!);
    maxY = Math.max(maxY, n.Y!);
  }
  return (maxX - minX) >= MIN_VALID_COORD_SPAN_PX || (maxY - minY) >= MIN_VALID_COORD_SPAN_PX;
}

interface BoxRect {
  X: number;
  Y: number;
  Width: number;
  Height: number;
}

interface MacroLayoutBlock {
  ID: string;
  Width: number;
  Height: number;
  Group?: DiagramGroup;
  Members: DiagramNode[];
  RelativePositions: Map<string, { X: number; Y: number }>;
  Padding: number;
  HeaderHeight: number;
}

function rectsOverlapWithMargin(a: BoxRect, b: BoxRect, marginPx: number): boolean {
  return (
    a.X < b.X + b.Width + marginPx &&
    a.X + a.Width + marginPx > b.X &&
    a.Y < b.Y + b.Height + marginPx &&
    a.Y + a.Height + marginPx > b.Y
  );
}

function hasNodeCardCollisions(nodes: readonly DiagramNode[], marginPx: number): boolean {
  for (let i = 0; i < nodes.length; i++) {
    const a: BoxRect = {
      X: nodes[i]!.Position.X,
      Y: nodes[i]!.Position.Y,
      Width: nodes[i]!.Size.Width,
      Height: nodes[i]!.Size.Height,
    };
    for (let j = i + 1; j < nodes.length; j++) {
      const b: BoxRect = {
        X: nodes[j]!.Position.X,
        Y: nodes[j]!.Position.Y,
        Width: nodes[j]!.Size.Width,
        Height: nodes[j]!.Size.Height,
      };
      if (rectsOverlapWithMargin(a, b, marginPx)) {
        return true;
      }
    }
  }
  return false;
}

function hasUnrelatedGroupCollisions(groups: readonly DiagramGroup[], marginPx: number): boolean {
  for (let i = 0; i < groups.length; i++) {
    const gi = groups[i]!;
    const ri: BoxRect = { X: gi.Position.X, Y: gi.Position.Y, Width: gi.Size.Width, Height: gi.Size.Height };
    for (let j = i + 1; j < groups.length; j++) {
      const gj = groups[j]!;
      const related =
        (gi.ParentGroupID && IdsEqual(gi.ParentGroupID, gj.ID)) ||
        (gj.ParentGroupID && IdsEqual(gj.ParentGroupID, gi.ID));
      if (related) {
        continue;
      }
      const rj: BoxRect = { X: gj.Position.X, Y: gj.Position.Y, Width: gj.Size.Width, Height: gj.Size.Height };
      if (rectsOverlapWithMargin(ri, rj, marginPx)) {
        return true;
      }
    }
  }
  return false;
}

function hasNonMemberNodeInsideGroup(
  nodes: readonly DiagramNode[],
  groups: readonly DiagramGroup[],
  marginPx: number,
): boolean {
  for (const group of groups) {
    const gRect: BoxRect = {
      X: group.Position.X,
      Y: group.Position.Y,
      Width: group.Size.Width,
      Height: group.Size.Height,
    };
    for (const node of nodes) {
      if (node.GroupID && IdsEqual(node.GroupID, group.ID)) {
        continue;
      }
      const nRect: BoxRect = {
        X: node.Position.X,
        Y: node.Position.Y,
        Width: node.Size.Width,
        Height: node.Size.Height,
      };
      if (rectsOverlapWithMargin(nRect, gRect, marginPx)) {
        return true;
      }
    }
  }
  return false;
}

function hasCollisionFreeInputCoordinates(
  subsetNodes: readonly AuthorizedGraphNodeDto[],
  diagramNodes: readonly DiagramNode[],
  groups: readonly DiagramGroup[],
): boolean {
  if (!hasUsableCoordinates(subsetNodes)) {
    return false;
  }
  if (hasNodeCardCollisions(diagramNodes, MIN_CARD_CLEARANCE_PX)) {
    return false;
  }
  if (groups.length === 0) {
    return true;
  }
  const sizedGroups = AutoSizeDiagramGroups({ Nodes: [...diagramNodes], Groups: [...groups] });
  if (hasUnrelatedGroupCollisions(sizedGroups, MIN_GROUP_CLEARANCE_PX)) {
    return false;
  }
  return !hasNonMemberNodeInsideGroup(diagramNodes, sizedGroups, MIN_CARD_CLEARANCE_PX);
}

function layoutSingleClusterMembers(
  members: readonly DiagramNode[],
  edges: readonly DiagramEdge[],
  direction: DiagramLayoutDirection,
): { RelativePositions: Map<string, { X: number; Y: number }>; InnerWidth: number; InnerHeight: number } {
  const memberIds = new Set(members.map((m) => m.ID));
  const intraEdges = edges.filter((e) => memberIds.has(e.SourceNodeID) && memberIds.has(e.TargetNodeID));
  const sizeMap = new Map<string, DiagramSize>(members.map((m) => [m.ID, m.Size]));
  const sizeLookup: DiagramNodeSizeLookup = { Get: (id: string) => sizeMap.get(id) };
  const layout = ComputeHierarchicalLayout(members, intraEdges, {
    Direction: direction,
    MeasuredSizes: sizeLookup,
    NodeSeparation: DEFAULT_CLUSTER_INTRA_NODE_SEP_PX,
    HorizontalRankGutter: DEFAULT_CLUSTER_INTRA_HORIZ_GUTTER_PX,
    VerticalRankGutter: DEFAULT_CLUSTER_INTRA_VERT_GUTTER_PX,
    Margin: 0,
  });

  const rawRects = members.map((m) => {
    const pos = layout.Positions.get(m.ID) ?? { X: 0, Y: 0 };
    return { ID: m.ID, X: Math.round(pos.X), Y: Math.round(pos.Y), Width: m.Size.Width, Height: m.Size.Height };
  });
  resolveRectOverlapsInPlace(rawRects, MIN_CARD_CLEARANCE_PX);

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const r of rawRects) {
    minX = Math.min(minX, r.X);
    minY = Math.min(minY, r.Y);
    maxX = Math.max(maxX, r.X + r.Width);
    maxY = Math.max(maxY, r.Y + r.Height);
  }
  const rel = new Map<string, { X: number; Y: number }>();
  for (const r of rawRects) {
    rel.set(r.ID, { X: Math.round(r.X - minX), Y: Math.round(r.Y - minY) });
  }
  return {
    RelativePositions: rel,
    InnerWidth: Math.max(0, Math.round(maxX - minX)),
    InnerHeight: Math.max(0, Math.round(maxY - minY)),
  };
}

function resolveRectOverlapsInPlace(rects: Array<BoxRect & { ID: string }>, gapPx: number): void {
  let hasCollision = false;
  for (let i = 0; i < rects.length && !hasCollision; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      if (rectsOverlapWithMargin(rects[i]!, rects[j]!, gapPx)) {
        hasCollision = true;
        break;
      }
    }
  }
  if (!hasCollision) {
    return;
  }

  const ordered = [...rects].sort((a, b) => a.Y - b.Y || a.X - b.X || a.ID.localeCompare(b.ID));
  const cols = Math.max(1, Math.ceil(Math.sqrt(ordered.length)));
  let cursorX = DEFAULT_CLUSTER_MACRO_MARGIN_PX;
  let cursorY = DEFAULT_CLUSTER_MACRO_MARGIN_PX;
  let rowHeight = 0;
  for (let idx = 0; idx < ordered.length; idx++) {
    const item = ordered[idx]!;
    if (idx > 0 && idx % cols === 0) {
      cursorX = DEFAULT_CLUSTER_MACRO_MARGIN_PX;
      cursorY += rowHeight + gapPx;
      rowHeight = 0;
    }
    item.X = Math.round(cursorX);
    item.Y = Math.round(cursorY);
    cursorX += item.Width + gapPx;
    rowHeight = Math.max(rowHeight, item.Height);
  }
}

function buildMacroBlocks(
  diagramNodes: readonly DiagramNode[],
  diagramEdges: readonly DiagramEdge[],
  groups: readonly DiagramGroup[],
  direction: DiagramLayoutDirection,
): { Blocks: MacroLayoutBlock[]; BlockIdByNodeId: Map<string, string> } {
  const blocks: MacroLayoutBlock[] = [];
  const blockIdByNodeId = new Map<string, string>();
  const membersByGroupId = new Map<string, DiagramNode[]>();
  const ungrouped: DiagramNode[] = [];

  for (const node of diagramNodes) {
    if (node.GroupID) {
      const list = membersByGroupId.get(node.GroupID) ?? [];
      list.push(node);
      membersByGroupId.set(node.GroupID, list);
    } else {
      ungrouped.push(node);
    }
  }

  for (const group of groups) {
    const members = membersByGroupId.get(group.ID);
    if (!members || members.length === 0) {
      continue;
    }
    const pad = group.Padding ?? DEFAULT_CLUSTER_PADDING_PX;
    const header = group.HeaderHeight ?? DEFAULT_CLUSTER_HEADER_HEIGHT_PX;
    const inner = layoutSingleClusterMembers(members, diagramEdges, direction);
    const outerW = Math.max(MIN_CLUSTER_GROUP_WIDTH_PX, inner.InnerWidth + pad * 2);
    const outerH = Math.max(MIN_CLUSTER_GROUP_HEIGHT_PX, inner.InnerHeight + pad * 2 + header);
    const blockId = `macro-group:${group.ID}`;
    blocks.push({
      ID: blockId,
      Width: outerW,
      Height: outerH,
      Group: group,
      Members: members,
      RelativePositions: inner.RelativePositions,
      Padding: pad,
      HeaderHeight: header,
    });
    for (const m of members) {
      blockIdByNodeId.set(m.ID, blockId);
    }
  }

  for (const node of ungrouped) {
    const blockId = `macro-node:${node.ID}`;
    blocks.push({
      ID: blockId,
      Width: node.Size.Width,
      Height: node.Size.Height,
      Members: [node],
      RelativePositions: new Map([[node.ID, { X: 0, Y: 0 }]]),
      Padding: 0,
      HeaderHeight: 0,
    });
    blockIdByNodeId.set(node.ID, blockId);
  }

  return { Blocks: blocks, BlockIdByNodeId: blockIdByNodeId };
}

function buildInterBlockEdges(
  diagramEdges: readonly DiagramEdge[],
  blockIdByNodeId: ReadonlyMap<string, string>,
): Array<{ SourceNodeID: string; TargetNodeID: string; Label?: string }> {
  const bestLabelByPair = new Map<string, { SourceNodeID: string; TargetNodeID: string; Label?: string }>();
  for (const edge of diagramEdges) {
    const srcBlock = blockIdByNodeId.get(edge.SourceNodeID);
    const tgtBlock = blockIdByNodeId.get(edge.TargetNodeID);
    if (!srcBlock || !tgtBlock || srcBlock === tgtBlock) {
      continue;
    }
    const pairKey = `${srcBlock}->${tgtBlock}`;
    const existing = bestLabelByPair.get(pairKey);
    const nextLabel = edge.Label?.trim() || undefined;
    if (!existing || ((nextLabel?.length ?? 0) > (existing.Label?.length ?? 0))) {
      bestLabelByPair.set(pairKey, { SourceNodeID: srcBlock, TargetNodeID: tgtBlock, Label: nextLabel });
    }
  }
  return Array.from(bestLabelByPair.values());
}

function applyClusterAwareHierarchicalLayout(
  diagramNodes: DiagramNode[],
  diagramEdges: readonly DiagramEdge[],
  groups: readonly DiagramGroup[],
  direction: DiagramLayoutDirection,
): void {
  if (diagramNodes.length === 0) {
    return;
  }

  const { Blocks: blocks, BlockIdByNodeId: blockIdByNodeId } = buildMacroBlocks(
    diagramNodes,
    diagramEdges,
    groups,
    direction,
  );
  const macroEdges = buildInterBlockEdges(diagramEdges, blockIdByNodeId);
  const macroSizes = new Map<string, DiagramSize>(
    blocks.map((b) => [b.ID, { Width: b.Width, Height: b.Height }]),
  );
  const macroSizeLookup: DiagramNodeSizeLookup = { Get: (id: string) => macroSizes.get(id) };
  const macroNodes = blocks.map((b) => ({ ID: b.ID, Size: { Width: b.Width, Height: b.Height } }));
  const macroLayout = ComputeHierarchicalLayout(macroNodes, macroEdges, {
    Direction: direction,
    MeasuredSizes: macroSizeLookup,
    NodeSeparation: DEFAULT_CLUSTER_MACRO_NODE_SEP_PX,
    HorizontalRankGutter: DEFAULT_CLUSTER_MACRO_HORIZ_GUTTER_PX,
    VerticalRankGutter: DEFAULT_CLUSTER_MACRO_VERT_GUTTER_PX,
    Margin: DEFAULT_CLUSTER_MACRO_MARGIN_PX,
  });

  const blockRects = blocks.map((b) => {
    const pos = macroLayout.Positions.get(b.ID) ?? { X: DEFAULT_CLUSTER_MACRO_MARGIN_PX, Y: DEFAULT_CLUSTER_MACRO_MARGIN_PX };
    return { ID: b.ID, X: Math.round(pos.X), Y: Math.round(pos.Y), Width: b.Width, Height: b.Height };
  });
  resolveRectOverlapsInPlace(blockRects, DEFAULT_CLUSTER_FALLBACK_GAP_PX);

  const placedByBlockId = new Map(blockRects.map((r) => [r.ID, r]));
  for (const block of blocks) {
    const placed = placedByBlockId.get(block.ID);
    if (!placed) {
      continue;
    }
    for (const member of block.Members) {
      const rel = block.RelativePositions.get(member.ID) ?? { X: 0, Y: 0 };
      member.Position = {
        X: Math.round(placed.X + block.Padding + rel.X),
        Y: Math.round(placed.Y + block.HeaderHeight + block.Padding + rel.Y),
      };
    }
  }
}

/**
 * Converts an authorized visible graph subset into a normalized, editable canonical {@link DiagramDocument}
 * with deterministic collision remapping, semantic cluster groups, and cluster-aware hierarchical
 * layout fallback whenever coordinates are missing or produce card/group overlaps (§5.8).
 */
export function ConvertGraphSubsetToDiagram(
  subset: ExtractedGraphSubset,
  options: GraphToDiagramOptions = {},
): GraphToDiagramResult {
  const direction: DiagramLayoutDirection = options.Direction ?? 'horizontal';
  const nodeWidth = Math.max(120, options.NodeWidth ?? DEFAULT_GRAPH_DIAGRAM_NODE_WIDTH_PX);
  const nodeHeight = Math.max(48, options.NodeHeight ?? DEFAULT_GRAPH_DIAGRAM_NODE_HEIGHT_PX);
  const title = sanitizeLabel(options.Title, 'Knowledge Graph Diagram');
  const diagramId = sanitizeLabel(options.DiagramID, 'graph-diagram-1');
  const pageId = 'page-1';
  const layerId = 'layer-1';

  const usedNodeKeys = new Set<string>();
  const remappedNodeIds: Record<string, string> = {};
  for (const node of subset.Nodes) {
    remappedNodeIds[node.ID] = allocateDeterministicId(node.ID, 'node', usedNodeKeys);
  }

  const usedEdgeKeys = new Set<string>();
  const remappedEdgeIds: Record<string, string> = {};
  for (const edge of subset.Edges) {
    remappedEdgeIds[edge.ID] = allocateDeterministicId(edge.ID, 'edge', usedEdgeKeys);
  }

  const createClusters = options.CreateCategoryClusters !== false && subset.Clusters.length > 0;
  const usedGroupKeys = new Set<string>();
  const groupIdByNodeId = new Map<string, string>();
  const groups: DiagramGroup[] = [];

  if (createClusters) {
    for (const cluster of subset.Clusters) {
      if (cluster.NodeIDs.length === 0) {
        continue;
      }
      const groupId = allocateDeterministicId(`cluster-${cluster.ClusterKey}`, 'group', usedGroupKeys);
      groups.push({
        ID: groupId,
        Kind: 'group',
        Label: cluster.Label,
        PageID: pageId,
        LayerID: layerId,
        Position: { X: 0, Y: 0 },
        Size: { Width: nodeWidth + 64, Height: nodeHeight + 96 },
        AccentColor: cluster.AccentToken,
        Padding: DEFAULT_CLUSTER_PADDING_PX,
        HeaderHeight: DEFAULT_CLUSTER_HEADER_HEIGHT_PX,
      });
      for (const rawNodeId of cluster.NodeIDs) {
        if (!groupIdByNodeId.has(rawNodeId)) {
          groupIdByNodeId.set(rawNodeId, groupId);
        }
      }
    }
  }

  const diagramNodes: DiagramNode[] = subset.Nodes.map((n, index) => {
    const mappedId = remappedNodeIds[n.ID]!;
    const groupId = groupIdByNodeId.get(n.ID);
    return {
      ID: mappedId,
      Kind: 'process',
      Label: n.Label,
      Subtitle: n.Category,
      PageID: pageId,
      LayerID: layerId,
      ZIndex: index + 1,
      Position: {
        X: isFiniteNum(n.X) ? Math.round(n.X * DEFAULT_GRAPH_COORD_SCALE) : 0,
        Y: isFiniteNum(n.Y) ? Math.round(n.Y * DEFAULT_GRAPH_COORD_SCALE) : 0,
      },
      Size: { Width: nodeWidth, Height: nodeHeight },
      Ports: [],
      ...(groupId ? { GroupID: groupId } : {}),
    };
  });

  const diagramEdges: DiagramEdge[] = subset.Edges.map((e, index) => ({
    ID: remappedEdgeIds[e.ID]!,
    SourceNodeID: remappedNodeIds[e.SourceID]!,
    TargetNodeID: remappedNodeIds[e.TargetID]!,
    Label: e.Label,
    LineStyle: e.LineStyle ?? 'solid',
    EndMarker: e.Directed === false ? 'none' : 'arrow',
    StartMarker: 'none',
    Routing: 'orthogonal',
    PageID: pageId,
    LayerID: layerId,
    ZIndex: index + 1,
  }));

  if (diagramNodes.length > 0 && !hasCollisionFreeInputCoordinates(subset.Nodes, diagramNodes, groups)) {
    applyClusterAwareHierarchicalLayout(diagramNodes, diagramEdges, groups, direction);
  }

  let draftDoc: DiagramDocument = {
    SchemaVersion: DIAGRAM_SCHEMA_VERSION,
    ID: diagramId,
    Title: title,
    Direction: direction,
    DefaultRouting: 'orthogonal',
    GridSize: 16,
    Pages: [{ ID: pageId, Name: 'Graph View', Order: 0 }],
    Layers: [{ ID: layerId, PageID: pageId, Name: 'Default', Order: 0, Visible: true, Locked: false }],
    Nodes: diagramNodes,
    Edges: diagramEdges,
    Groups: groups,
    Annotations: [],
  };

  if (draftDoc.Groups.length > 0) {
    const sizedGroups = AutoSizeDiagramGroups(draftDoc);
    draftDoc = { ...draftDoc, Groups: sizedGroups };
  }

  const normalized = NormalizeDiagramDocument(draftDoc);
  return {
    Document: normalized,
    Scope: subset.Scope,
    NodeCount: normalized.Nodes.length,
    EdgeCount: normalized.Edges.length,
    ClusterCount: normalized.Groups.length,
    RemappedNodeIds: remappedNodeIds,
    RemappedEdgeIds: remappedEdgeIds,
    OmittedEdgeCount: subset.OmittedEdgeCount,
  };
}
