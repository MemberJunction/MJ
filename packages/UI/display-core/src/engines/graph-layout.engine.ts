/**
 * Pure L0 deterministic Graph network layout engine supporting force-directed,
 * circular, hierarchy, and grid layouts, plus N-hop neighborhood filtering and cycle-safe traversal.
 * Zero MJ runtime, zero framework, zero D3/DOM dependencies.
 */

import type { GraphLayoutMode } from '../types/display-config.js';

/** Graph node input descriptor. */
export interface GraphNodeInput {
  ID: string;
  Label: string;
  Category?: string;
  Weight?: number;
  ParentID?: string | null;
}

/** Graph edge input descriptor. */
export interface GraphEdgeInput {
  ID: string;
  SourceID: string;
  TargetID: string;
  Label?: string;
  Weight?: number;
  Directed?: boolean;
}

/** Positioned node output from {@link GraphLayoutEngine.ComputeLayout}. */
export interface PositionedGraphNode extends GraphNodeInput {
  X: number;
  Y: number;
  Degree: number;
  HopDistance?: number;
}

/** Positioned edge connecting two resolved coordinates. */
export interface PositionedGraphEdge extends GraphEdgeInput {
  X1: number;
  Y1: number;
  X2: number;
  Y2: number;
}

/** Physics configuration for deterministic force-directed layout. */
export interface GraphLayoutOptions {
  Mode?: GraphLayoutMode;
  Width?: number;
  Height?: number;
  Repulsion?: number;
  LinkDistance?: number;
  Gravity?: number;
  Damping?: number;
  Iterations?: number;
  Padding?: number;
}

/** Complete layout result returned by {@link GraphLayoutEngine.ComputeLayout}. */
export interface GraphLayoutResult {
  Mode: GraphLayoutMode;
  Nodes: PositionedGraphNode[];
  Edges: PositionedGraphEdge[];
  Bounds: { MinX: number; MinY: number; MaxX: number; MaxY: number };
  ConnectedComponents: string[][];
  HasCycles: boolean;
}

/** Filtered N-hop neighborhood subgraph. */
export interface GraphNeighborhoodResult {
  FocusNodeId: string;
  MaxHops: number;
  Nodes: Array<GraphNodeInput & { HopDistance: number }>;
  Edges: GraphEdgeInput[];
}

const DEFAULT_WIDTH = 960; // Standard layout canvas width
const DEFAULT_HEIGHT = 640; // Standard layout canvas height
const DEFAULT_PADDING = 48; // Visual breathing margin around perimeter nodes
const DEFAULT_REPULSION = 420; // Coulomb repulsion constant for balanced node spread
const DEFAULT_LINK_DISTANCE = 120; // Ideal spring rest length between connected nodes
const DEFAULT_GRAVITY = 0.04; // Weak centering pull keeping disconnected components visible
const DEFAULT_DAMPING = 0.85; // Velocity decay ensuring deterministic convergence
const FORCE_LAYOUT_SETTLE_STEPS = 160; // Deterministic physics settling step count for repeatable layout coordinates

/** Pure deterministic L0 Graph layout & traversal engine. */
export class GraphLayoutEngine {
  /** Computes deterministic 2D coordinates for `nodes` and `edges` across all 4 layout modes. */
  public static ComputeLayout(
    nodes: readonly GraphNodeInput[],
    edges: readonly GraphEdgeInput[],
    options?: GraphLayoutOptions,
  ): GraphLayoutResult {
    const mode: GraphLayoutMode = options?.Mode ?? 'force';
    const width = options?.Width ?? DEFAULT_WIDTH;
    const height = options?.Height ?? DEFAULT_HEIGHT;
    const padding = options?.Padding ?? DEFAULT_PADDING;

    const sortedNodes = [...nodes].sort((a, b) => a.ID.localeCompare(b.ID));
    const nodeIds = new Set(sortedNodes.map((n) => n.ID));
    const validEdges = edges.filter((e) => nodeIds.has(e.SourceID) && nodeIds.has(e.TargetID));

    const degree = new Map<string, number>();
    for (const n of sortedNodes) degree.set(n.ID, 0);
    for (const e of validEdges) {
      degree.set(e.SourceID, (degree.get(e.SourceID) ?? 0) + 1);
      if (e.TargetID !== e.SourceID) degree.set(e.TargetID, (degree.get(e.TargetID) ?? 0) + 1);
    }

    const coords = this.computeCoordinates(mode, sortedNodes, validEdges, width, height, padding, options);
    const positionedNodes: PositionedGraphNode[] = sortedNodes.map((n) => {
      const pt = coords.get(n.ID) ?? { X: width / 2, Y: height / 2 };
      return { ...n, X: pt.X, Y: pt.Y, Degree: degree.get(n.ID) ?? 0 };
    });
    const positionedEdges: PositionedGraphEdge[] = validEdges.map((e) => {
      const s = coords.get(e.SourceID) ?? { X: 0, Y: 0 };
      const t = coords.get(e.TargetID) ?? { X: 0, Y: 0 };
      return { ...e, X1: s.X, Y1: s.Y, X2: t.X, Y2: t.Y };
    });

    return {
      Mode: mode,
      Nodes: positionedNodes,
      Edges: positionedEdges,
      Bounds: this.computeBounds(positionedNodes),
      ConnectedComponents: this.FindConnectedComponents(sortedNodes, validEdges),
      HasCycles: this.DetectCycle(sortedNodes, validEdges),
    };
  }

  /** Extracts the N-hop neighborhood subgraph centered on `focusNodeId` (cycle-safe BFS). */
  public static FilterNeighborhood(
    nodes: readonly GraphNodeInput[],
    edges: readonly GraphEdgeInput[],
    focusNodeId: string,
    maxHops: number,
  ): GraphNeighborhoodResult {
    const safeHops = Math.max(0, Math.floor(maxHops));
    const nodeMap = new Map<string, GraphNodeInput>();
    for (const n of nodes) nodeMap.set(n.ID, n);
    if (!nodeMap.has(focusNodeId)) {
      return { FocusNodeId: focusNodeId, MaxHops: safeHops, Nodes: [], Edges: [] };
    }

    const adj = this.buildUndirectedAdjacency(nodes, edges);
    const distances = new Map<string, number>([[focusNodeId, 0]]);
    const queue: string[] = [focusNodeId];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const dist = distances.get(current) ?? 0;
      if (dist >= safeHops) continue;
      const neighbors = Array.from(adj.get(current) ?? []).sort((a, b) => a.localeCompare(b));
      for (const next of neighbors) {
        if (!distances.has(next)) {
          distances.set(next, dist + 1);
          queue.push(next);
        }
      }
    }

    const subNodes = Array.from(distances.entries())
      .sort(([aId, aDist], [bId, bDist]) => aDist - bDist || aId.localeCompare(bId))
      .map(([id, dist]) => ({ ...nodeMap.get(id)!, HopDistance: dist }));
    const subEdges = edges.filter((e) => distances.has(e.SourceID) && distances.has(e.TargetID));

    return { FocusNodeId: focusNodeId, MaxHops: safeHops, Nodes: subNodes, Edges: subEdges };
  }

  /** Finds connected components deterministically treating edges as undirected. */
  public static FindConnectedComponents(
    nodes: readonly GraphNodeInput[],
    edges: readonly GraphEdgeInput[],
  ): string[][] {
    const adj = this.buildUndirectedAdjacency(nodes, edges);
    const visited = new Set<string>();
    const components: string[][] = [];
    const sortedIds = nodes.map((n) => n.ID).sort((a, b) => a.localeCompare(b));

    for (const startId of sortedIds) {
      if (visited.has(startId)) continue;
      const comp: string[] = [];
      const stack: string[] = [startId];
      visited.add(startId);
      while (stack.length > 0) {
        const cur = stack.pop()!;
        comp.push(cur);
        for (const nxt of adj.get(cur) ?? []) {
          if (!visited.has(nxt)) { visited.add(nxt); stack.push(nxt); }
        }
      }
      comp.sort((a, b) => a.localeCompare(b));
      components.push(comp);
    }
    return components;
  }

  /** Detects directed cycles safely using iterative 3-color DFS (never overflows stack). */
  public static DetectCycle(
    nodes: readonly GraphNodeInput[],
    edges: readonly GraphEdgeInput[],
  ): boolean {
    const out = new Map<string, string[]>();
    for (const n of nodes) out.set(n.ID, []);
    for (const e of edges) {
      if (e.SourceID === e.TargetID) return true;
      out.get(e.SourceID)?.push(e.TargetID);
    }
    const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
    for (const n of nodes) {
      if ((color.get(n.ID) ?? 0) !== 0) continue;
      const stack: Array<{ Id: string; NextIdx: number }> = [{ Id: n.ID, NextIdx: 0 }];
      color.set(n.ID, 1);
      while (stack.length > 0) {
        const top = stack[stack.length - 1]!;
        const neighbors = out.get(top.Id) ?? [];
        if (top.NextIdx >= neighbors.length) {
          color.set(top.Id, 2);
          stack.pop();
          continue;
        }
        const nxt = neighbors[top.NextIdx]!;
        top.NextIdx++;
        const state = color.get(nxt) ?? 0;
        if (state === 1) return true;
        if (state === 0) {
          color.set(nxt, 1);
          stack.push({ Id: nxt, NextIdx: 0 });
        }
      }
    }
    return false;
  }

  private static computeCoordinates(
    mode: GraphLayoutMode,
    nodes: readonly GraphNodeInput[],
    edges: readonly GraphEdgeInput[],
    width: number,
    height: number,
    padding: number,
    options?: GraphLayoutOptions,
  ): Map<string, { X: number; Y: number }> {
    if (nodes.length === 0) return new Map();
    if (mode === 'circular') return this.layoutCircular(nodes, width, height, padding);
    if (mode === 'grid') return this.layoutGrid(nodes, width, height, padding);
    if (mode === 'hierarchy') return this.layoutHierarchy(nodes, edges, width, height, padding);
    return this.layoutForce(nodes, edges, width, height, options);
  }

  private static layoutCircular(nodes: readonly GraphNodeInput[], width: number, height: number, padding: number): Map<string, { X: number; Y: number }> {
    const map = new Map<string, { X: number; Y: number }>();
    const cx = width / 2;
    const cy = height / 2;
    const r = Math.max(20, Math.min(width, height) / 2 - padding);
    nodes.forEach((n, idx) => {
      const angle = nodes.length === 1 ? 0 : (2 * Math.PI * idx) / nodes.length - Math.PI / 2;
      map.set(n.ID, {
        X: Number((cx + r * Math.cos(angle)).toFixed(2)),
        Y: Number((cy + r * Math.sin(angle)).toFixed(2)),
      });
    });
    return map;
  }

  private static layoutGrid(nodes: readonly GraphNodeInput[], width: number, height: number, padding: number): Map<string, { X: number; Y: number }> {
    const map = new Map<string, { X: number; Y: number }>();
    const cols = Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
    const rows = Math.max(1, Math.ceil(nodes.length / cols));
    const usableW = Math.max(1, width - padding * 2);
    const usableH = Math.max(1, height - padding * 2);
    nodes.forEach((n, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = cols === 1 ? width / 2 : padding + (col / (cols - 1)) * usableW;
      const y = rows === 1 ? height / 2 : padding + (row / (rows - 1)) * usableH;
      map.set(n.ID, { X: Number(x.toFixed(2)), Y: Number(y.toFixed(2)) });
    });
    return map;
  }

  private static layoutHierarchy(
    nodes: readonly GraphNodeInput[],
    edges: readonly GraphEdgeInput[],
    width: number,
    height: number,
    padding: number,
  ): Map<string, { X: number; Y: number }> {
    const inDeg = new Map<string, number>();
    const out = new Map<string, string[]>();
    for (const n of nodes) { inDeg.set(n.ID, 0); out.set(n.ID, []); }
    for (const e of edges) {
      if (e.SourceID === e.TargetID) continue;
      out.get(e.SourceID)?.push(e.TargetID);
      inDeg.set(e.TargetID, (inDeg.get(e.TargetID) ?? 0) + 1);
    }

    const level = new Map<string, number>();
    const roots = nodes.filter((n) => (inDeg.get(n.ID) ?? 0) === 0).map((n) => n.ID);
    const queue = roots.length > 0 ? [...roots] : [nodes[0]!.ID];
    for (const r of queue) level.set(r, 0);
    // Cycle-safe BFS level assignment
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const curLvl = level.get(cur) ?? 0;
      for (const nxt of out.get(cur) ?? []) {
        if (!level.has(nxt)) { level.set(nxt, curLvl + 1); queue.push(nxt); }
      }
    }
    for (const n of nodes) if (!level.has(n.ID)) level.set(n.ID, 0);

    const byLevel = new Map<number, string[]>();
    let maxLevel = 0;
    for (const n of nodes) {
      const lvl = level.get(n.ID) ?? 0;
      if (lvl > maxLevel) maxLevel = lvl;
      let list = byLevel.get(lvl);
      if (!list) { list = []; byLevel.set(lvl, list); }
      list.push(n.ID);
    }

    const map = new Map<string, { X: number; Y: number }>();
    const usableW = Math.max(1, width - padding * 2);
    const usableH = Math.max(1, height - padding * 2);
    for (const [lvl, ids] of byLevel.entries()) {
      const y = maxLevel === 0 ? height / 2 : padding + (lvl / maxLevel) * usableH;
      ids.forEach((id, idx) => {
        const x = ids.length === 1 ? width / 2 : padding + (idx / (ids.length - 1)) * usableW;
        map.set(id, { X: Number(x.toFixed(2)), Y: Number(y.toFixed(2)) });
      });
    }
    return map;
  }

  private static layoutForce(
    nodes: readonly GraphNodeInput[],
    edges: readonly GraphEdgeInput[],
    width: number,
    height: number,
    options?: GraphLayoutOptions,
  ): Map<string, { X: number; Y: number }> {
    const cx = width / 2;
    const cy = height / 2;
    const repulsion = options?.Repulsion ?? DEFAULT_REPULSION;
    const linkDist = options?.LinkDistance ?? DEFAULT_LINK_DISTANCE;
    const gravity = options?.Gravity ?? DEFAULT_GRAVITY;
    const damping = options?.Damping ?? DEFAULT_DAMPING;
    const iterations = Math.max(1, options?.Iterations ?? FORCE_LAYOUT_SETTLE_STEPS);

    // Deterministic golden-angle initial seeding (zero Math.random())
    const pos = nodes.map((n, idx) => {
      const angle = idx * 2.399963229728653;
      const radius = 24 * Math.sqrt(idx + 1);
      return { Id: n.ID, X: cx + radius * Math.cos(angle), Y: cy + radius * Math.sin(angle), VX: 0, VY: 0 };
    });
    const idxById = new Map<string, number>();
    pos.forEach((p, i) => idxById.set(p.Id, i));

    for (let iter = 0; iter < iterations; iter++) {
      // Pairwise repulsion
      for (let i = 0; i < pos.length; i++) {
        for (let j = i + 1; j < pos.length; j++) {
          const a = pos[i]!;
          const b = pos[j]!;
          const dx = b.X - a.X || 0.01;
          const dy = b.Y - a.Y || 0.01;
          const distSq = Math.max(16, dx * dx + dy * dy);
          const dist = Math.sqrt(distSq);
          const force = (repulsion * repulsion) / distSq / 100;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          a.VX -= fx; a.VY -= fy;
          b.VX += fx; b.VY += fy;
        }
      }
      // Spring attraction along edges
      for (const e of edges) {
        const si = idxById.get(e.SourceID);
        const ti = idxById.get(e.TargetID);
        if (si === undefined || ti === undefined || si === ti) continue;
        const a = pos[si]!;
        const b = pos[ti]!;
        const dx = b.X - a.X || 0.01;
        const dy = b.Y - a.Y || 0.01;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const delta = (dist - linkDist) * 0.08;
        const fx = (dx / dist) * delta;
        const fy = (dy / dist) * delta;
        a.VX += fx; a.VY += fy;
        b.VX -= fx; b.VY -= fy;
      }
      // Center gravity + damped velocity integration
      for (const p of pos) {
        p.VX = (p.VX + (cx - p.X) * gravity) * damping;
        p.VY = (p.VY + (cy - p.Y) * gravity) * damping;
        p.X += p.VX;
        p.Y += p.VY;
      }
    }

    const out = new Map<string, { X: number; Y: number }>();
    for (const p of pos) {
      out.set(p.Id, { X: Number(p.X.toFixed(2)), Y: Number(p.Y.toFixed(2)) });
    }
    return out;
  }

  private static buildUndirectedAdjacency(nodes: readonly GraphNodeInput[], edges: readonly GraphEdgeInput[]): Map<string, Set<string>> {
    const adj = new Map<string, Set<string>>();
    for (const n of nodes) adj.set(n.ID, new Set());
    for (const e of edges) {
      if (!adj.has(e.SourceID) || !adj.has(e.TargetID)) continue;
      adj.get(e.SourceID)!.add(e.TargetID);
      adj.get(e.TargetID)!.add(e.SourceID);
    }
    return adj;
  }

  private static computeBounds(nodes: readonly PositionedGraphNode[]): { MinX: number; MinY: number; MaxX: number; MaxY: number } {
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

export {
  DEFAULT_GRAPH_DIAGRAM_NODE_WIDTH_PX,
  DEFAULT_GRAPH_DIAGRAM_NODE_HEIGHT_PX,
  MAX_GRAPH_DIAGRAM_LABEL_CHARS,
  SanitizeAuthorizedGraphNode,
  SanitizeAuthorizedGraphEdge,
  ExtractAuthorizedGraphSubset,
  ConvertGraphSubsetToDiagram,
  type AuthorizedGraphNodeDto,
  type AuthorizedGraphEdgeDto,
  type GraphSubsetScopeKind,
  type GraphSubsetSelectionInput,
  type GraphDiagramClusterSummary,
  type ExtractedGraphSubset,
  type GraphToDiagramOptions,
  type GraphToDiagramResult,
} from './graph-to-diagram.js';
