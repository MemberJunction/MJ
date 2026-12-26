/**
 * Pure L0 deterministic Hierarchy tree layout engine supporting:
 * - Top-down org chart (`'top-to-bottom'`)
 * - Left-to-right taxonomy (`'left-to-right'`)
 * - Compact radial layout (`'radial'`)
 * - Real-time path search & ancestor auto-expansion
 * - Subtree focus & cycle guard (breaks parent cycles cleanly without infinite recursion)
 * Zero MJ runtime, zero framework, zero D3/DOM dependencies.
 */

import type { HierarchyOrientation } from '../types/display-config.js';
import { IdsEqual } from '../utils/id-compare.util.js';

/** Input node descriptor for {@link HierarchyLayoutEngine.BuildLayout}. */
export interface HierarchyNodeInput {
  ID: string;
  Name: string;
  ParentID?: string | null;
  Subtitle?: string;
  Icon?: string;
  Color?: string;
}

/** Positioned hierarchy node output. */
export interface PositionedHierarchyNode extends HierarchyNodeInput {
  X: number;
  Y: number;
  Depth: number;
  DirectChildCount: number;
  TotalDescendantCount: number;
  IsExpanded: boolean;
  IsMatched: boolean;
  IsOnMatchPath: boolean;
  ParentKey: string | null;
}

/** Directed parent -> child link between positioned nodes. */
export interface PositionedHierarchyLink {
  ParentID: string;
  ChildID: string;
  X1: number;
  Y1: number;
  X2: number;
  Y2: number;
}

/** Layout options controlling spacing, orientation, expansion, focus, and search. */
export interface HierarchyLayoutOptions {
  Orientation?: HierarchyOrientation;
  NodeWidth?: number;
  NodeHeight?: number;
  SiblingSpacing?: number;
  LevelSpacing?: number;
  RadialStepPx?: number;
  CollapsedNodeIds?: ReadonlySet<string> | readonly string[];
  InitialExpandDepth?: number;
  FocusNodeId?: string | null;
  SearchQuery?: string | null;
}

/** Result returned by {@link HierarchyLayoutEngine.BuildLayout}. */
export interface HierarchyLayoutResult {
  Orientation: HierarchyOrientation;
  Nodes: PositionedHierarchyNode[];
  Links: PositionedHierarchyLink[];
  MatchedNodeIds: string[];
  ExpandedForSearchIds: string[];
  BrokenCycleEdges: Array<{ ChildID: string; ParentID: string }>;
  Bounds: { MinX: number; MinY: number; MaxX: number; MaxY: number };
}

const DEFAULT_NODE_WIDTH = 220; // Default org-chart card width in pixels
const DEFAULT_NODE_HEIGHT = 84; // Default org-chart card height in pixels
const DEFAULT_SIBLING_SPACING = 32; // Horizontal/vertical gap between sibling subtrees
const DEFAULT_LEVEL_SPACING = 68; // Gap between hierarchy depth levels
const DEFAULT_RADIAL_STEP_PX = 130; // Radial ring step per depth level

interface TreeRecord {
  Input: HierarchyNodeInput;
  ParentKey: string | null;
  Children: string[];
  Depth: number;
  TotalDescendants: number;
}

/** Pure deterministic L0 Hierarchy layout engine. */
export class HierarchyLayoutEngine {
  /** Builds a cycle-safe positioned tree layout in top-down, left-to-right, or compact radial orientation. */
  public static BuildLayout(
    inputs: readonly HierarchyNodeInput[],
    options?: HierarchyLayoutOptions,
  ): HierarchyLayoutResult {
    const orientation: HierarchyOrientation = options?.Orientation ?? 'top-to-bottom';
    const nodeWidth = options?.NodeWidth ?? DEFAULT_NODE_WIDTH;
    const nodeHeight = options?.NodeHeight ?? DEFAULT_NODE_HEIGHT;
    const siblingSpacing = options?.SiblingSpacing ?? DEFAULT_SIBLING_SPACING;
    const levelSpacing = options?.LevelSpacing ?? DEFAULT_LEVEL_SPACING;
    const radialStep = options?.RadialStepPx ?? DEFAULT_RADIAL_STEP_PX;

    const { records, roots, brokenCycles } = this.buildSafeForest(inputs);
    if (records.size === 0) {
      return {
        Orientation: orientation,
        Nodes: [],
        Links: [],
        MatchedNodeIds: [],
        ExpandedForSearchIds: [],
        BrokenCycleEdges: brokenCycles,
        Bounds: { MinX: 0, MinY: 0, MaxX: 0, MaxY: 0 },
      };
    }

    const activeRoots = options?.FocusNodeId && records.has(options.FocusNodeId) ? [options.FocusNodeId] : roots;
    this.computeDepthsAndCounts(records, activeRoots);

    const searchHits = this.searchPaths(records, options?.SearchQuery ?? '');
    const collapsedSet = this.toStringSet(options?.CollapsedNodeIds);
    const expandedForSearch = new Set(searchHits.AncestorIds);
    const maxExpand = options?.InitialExpandDepth ?? 0;

    const isExpanded = (rec: TreeRecord): boolean => {
      if (expandedForSearch.has(rec.Input.ID)) return true;
      if (collapsedSet.has(rec.Input.ID)) return false;
      if (maxExpand > 0 && rec.Depth >= maxExpand) return false;
      return true;
    };

    const visibleIds = this.collectVisibleNodes(records, activeRoots, isExpanded);
    const coords = this.assignCoordinates(orientation, records, activeRoots, visibleIds, isExpanded, {
      nodeWidth,
      nodeHeight,
      siblingSpacing,
      levelSpacing,
      radialStep,
    });

    const matchSet = new Set(searchHits.MatchedIds);
    const pathSet = new Set([...searchHits.MatchedIds, ...searchHits.AncestorIds]);
    const nodes: PositionedHierarchyNode[] = [];
    const links: PositionedHierarchyLink[] = [];

    for (const id of visibleIds) {
      const rec = records.get(id)!;
      const pt = coords.get(id) ?? { X: 0, Y: 0 };
      nodes.push({
        ...rec.Input,
        X: Number(pt.X.toFixed(2)),
        Y: Number(pt.Y.toFixed(2)),
        Depth: rec.Depth,
        DirectChildCount: rec.Children.length,
        TotalDescendantCount: rec.TotalDescendants,
        IsExpanded: isExpanded(rec),
        IsMatched: matchSet.has(id),
        IsOnMatchPath: pathSet.has(id),
        ParentKey: rec.ParentKey,
      });
      if (isExpanded(rec)) {
        for (const childId of rec.Children) {
          if (!visibleIds.has(childId)) continue;
          const childPt = coords.get(childId) ?? { X: 0, Y: 0 };
          links.push({ ParentID: id, ChildID: childId, X1: Number(pt.X.toFixed(2)), Y1: Number(pt.Y.toFixed(2)), X2: Number(childPt.X.toFixed(2)), Y2: Number(childPt.Y.toFixed(2)) });
        }
      }
    }

    return {
      Orientation: orientation,
      Nodes: nodes,
      Links: links,
      MatchedNodeIds: searchHits.MatchedIds,
      ExpandedForSearchIds: searchHits.AncestorIds,
      BrokenCycleEdges: brokenCycles,
      Bounds: this.computeBounds(nodes),
    };
  }

  /** Finds ancestor chain IDs from root down to `nodeId` (cycle-safe). */
  public static GetAncestorPath(inputs: readonly HierarchyNodeInput[], nodeId: string): string[] {
    const { records } = this.buildSafeForest(inputs);
    const path: string[] = [];
    const visited = new Set<string>();
    let cur = records.get(nodeId)?.ParentKey ?? null;
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      path.unshift(cur);
      cur = records.get(cur)?.ParentKey ?? null;
    }
    return path;
  }

  private static buildSafeForest(inputs: readonly HierarchyNodeInput[]): {
    records: Map<string, TreeRecord>;
    roots: string[];
    brokenCycles: Array<{ ChildID: string; ParentID: string }>;
  } {
    const records = new Map<string, TreeRecord>();
    const brokenCycles: Array<{ ChildID: string; ParentID: string }> = [];
    const sorted = [...inputs].sort((a, b) => a.ID.localeCompare(b.ID));

    for (const item of sorted) {
      records.set(item.ID, { Input: item, ParentKey: null, Children: [], Depth: 0, TotalDescendants: 0 });
    }

    // Assign parent pointers while breaking self-links and ancestor cycles deterministically
    for (const item of sorted) {
      const parentId = item.ParentID ?? null;
      if (!parentId || !records.has(parentId)) continue;
      if (IdsEqual(parentId, item.ID) || this.wouldCreateCycle(records, item.ID, parentId)) {
        brokenCycles.push({ ChildID: item.ID, ParentID: parentId });
        continue;
      }
      records.get(item.ID)!.ParentKey = parentId;
      records.get(parentId)!.Children.push(item.ID);
    }

    for (const rec of records.values()) {
      rec.Children.sort((a, b) => {
        const na = records.get(a)?.Input.Name ?? a;
        const nb = records.get(b)?.Input.Name ?? b;
        return na.localeCompare(nb) || a.localeCompare(b);
      });
    }

    const roots = sorted.map((n) => n.ID).filter((id) => records.get(id)?.ParentKey === null);
    return { records, roots, brokenCycles };
  }

  private static wouldCreateCycle(records: ReadonlyMap<string, TreeRecord>, childId: string, candidateParentId: string): boolean {
    let cur: string | null = candidateParentId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (cur === childId) return true;
      seen.add(cur);
      cur = records.get(cur)?.ParentKey ?? null;
    }
    return false;
  }

  private static computeDepthsAndCounts(records: Map<string, TreeRecord>, roots: readonly string[]): void {
    const dfs = (id: string, depth: number): number => {
      const rec = records.get(id)!;
      rec.Depth = depth;
      let total = 0;
      for (const childId of rec.Children) {
        total += 1 + dfs(childId, depth + 1);
      }
      rec.TotalDescendants = total;
      return total;
    };
    for (const rootId of roots) dfs(rootId, 0);
  }

  private static searchPaths(records: ReadonlyMap<string, TreeRecord>, query: string): { MatchedIds: string[]; AncestorIds: string[] } {
    const q = query.trim().toLowerCase();
    if (!q) return { MatchedIds: [], AncestorIds: [] };
    const matchedIds: string[] = [];
    const ancestorSet = new Set<string>();

    for (const [id, rec] of records.entries()) {
      const hay = `${rec.Input.Name} ${rec.Input.Subtitle ?? ''} ${id}`.toLowerCase();
      if (!hay.includes(q)) continue;
      matchedIds.push(id);
      let p = rec.ParentKey;
      while (p && !ancestorSet.has(p)) {
        ancestorSet.add(p);
        p = records.get(p)?.ParentKey ?? null;
      }
    }
    return { MatchedIds: matchedIds, AncestorIds: Array.from(ancestorSet) };
  }

  private static collectVisibleNodes(
    records: ReadonlyMap<string, TreeRecord>,
    roots: readonly string[],
    isExpanded: (rec: TreeRecord) => boolean,
  ): Set<string> {
    const visible = new Set<string>();
    const visit = (id: string): void => {
      const rec = records.get(id);
      if (!rec || visible.has(id)) return;
      visible.add(id);
      if (isExpanded(rec)) {
        for (const childId of rec.Children) visit(childId);
      }
    };
    for (const r of roots) visit(r);
    return visible;
  }

  private static assignCoordinates(
    orientation: HierarchyOrientation,
    records: ReadonlyMap<string, TreeRecord>,
    roots: readonly string[],
    visibleIds: ReadonlySet<string>,
    isExpanded: (rec: TreeRecord) => boolean,
    dims: { nodeWidth: number; nodeHeight: number; siblingSpacing: number; levelSpacing: number; radialStep: number },
  ): Map<string, { X: number; Y: number }> {
    const coords = new Map<string, { X: number; Y: number }>();
    const breadthStep = orientation === 'left-to-right' ? dims.nodeHeight + dims.siblingSpacing : dims.nodeWidth + dims.siblingSpacing;
    const depthStep = orientation === 'left-to-right' ? dims.nodeWidth + dims.levelSpacing : dims.nodeHeight + dims.levelSpacing;

    const leafCursor = { Value: 0 };
    const placeCartesian = (id: string, depth: number): number => {
      const rec = records.get(id)!;
      const children = isExpanded(rec) ? rec.Children.filter((cid) => visibleIds.has(cid)) : [];
      let breadth: number;
      if (children.length === 0) {
        breadth = leafCursor.Value;
        leafCursor.Value += breadthStep;
      } else {
        const positions = children.map((cid) => placeCartesian(cid, depth + 1));
        breadth = (positions[0]! + positions[positions.length - 1]!) / 2;
      }
      const dPos = depth * depthStep;
      coords.set(id, orientation === 'left-to-right' ? { X: dPos, Y: breadth } : { X: breadth, Y: dPos });
      return breadth;
    };

    if (orientation === 'radial') {
      // Count leaves for proportional angular wedges
      const leaves: string[] = [];
      const collectLeaves = (id: string): void => {
        const rec = records.get(id)!;
        const children = isExpanded(rec) ? rec.Children.filter((cid) => visibleIds.has(cid)) : [];
        if (children.length === 0) leaves.push(id);
        else for (const cid of children) collectLeaves(cid);
      };
      for (const r of roots) collectLeaves(r);
      const totalLeaves = Math.max(1, leaves.length);
      let leafIndex = 0;

      const placeRadial = (id: string, depth: number): number => {
        const rec = records.get(id)!;
        const children = isExpanded(rec) ? rec.Children.filter((cid) => visibleIds.has(cid)) : [];
        let angle: number;
        if (children.length === 0) {
          angle = (2 * Math.PI * leafIndex) / totalLeaves - Math.PI / 2;
          leafIndex++;
        } else {
          const angles = children.map((cid) => placeRadial(cid, depth + 1));
          angle = (angles[0]! + angles[angles.length - 1]!) / 2;
        }
        const radius = roots.length === 1 && depth === 0 ? 0 : (depth + (roots.length > 1 ? 1 : 0)) * dims.radialStep;
        coords.set(id, { X: radius * Math.cos(angle), Y: radius * Math.sin(angle) });
        return angle;
      };
      for (const r of roots) placeRadial(r, 0);
      return coords;
    }

    for (const r of roots) placeCartesian(r, 0);
    return coords;
  }

  private static toStringSet(input?: ReadonlySet<string> | readonly string[]): Set<string> {
    if (!input) return new Set();
    return input instanceof Set ? new Set(input) : new Set(input);
  }

  private static computeBounds(nodes: readonly PositionedHierarchyNode[]): { MinX: number; MinY: number; MaxX: number; MaxY: number } {
    if (nodes.length === 0) return { MinX: 0, MinY: 0, MaxX: 0, MaxY: 0 };
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    for (const n of nodes) {
      if (n.X < minX) minX = n.X;
      if (n.Y < minY) minY = n.Y;
      if (n.X > maxX) maxX = n.X;
      if (n.Y > maxY) maxY = n.Y;
    }
    return { MinX: minX, MinY: minY, MaxX: maxX, MaxY: maxY };
  }
}
