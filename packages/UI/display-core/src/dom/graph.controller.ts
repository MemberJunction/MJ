import { IdsEqual } from '../utils/id-compare.util.js';
/**
 * Pure L1 Vanilla DOM Graph Controller (`MJGraphController`).
 * Wraps L0 `GraphLayoutEngine` with real D3 (`forceSimulation`, `forceLink`, `forceManyBody`,
 * `forceCenter`, `forceCollide`, `zoom`, `drag`, `select`) supporting `force`, `circular`,
 * `hierarchy`, and `grid` layouts, interactive draggable nodes, pan/zoom toolbar, search,
 * directional SVG arrowheads, hover neighbor highlighting, N-hop neighborhood focus,
 * category legend filtering, cancelable events, keyboard navigation, and sr-only `<table>`.
 */

import * as d3 from 'd3';
import {
  GraphLayoutEngine,
  type GraphEdgeInput,
  type GraphLayoutResult,
  type GraphNodeInput,
  type PositionedGraphEdge,
  type PositionedGraphNode,
} from '../engines/graph-layout.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import {
  SchemaFieldsToExportColumns,
  type ExportColumnSpec,
  type TabularExportSnapshot,
} from '../utils/export-workbook.util.js';
import type { GraphLayoutMode, GraphViewConfigSpec } from '../types/display-config.js';
import {
  BuildAccessibleDataTable,
  CreateHtmlElement,
  CreateSvgElement,
  FocusElementWithClearance,
  MoveRovingFocus,
  ResolveRecordKey,
  SetRovingTabIndex,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
} from './dom-controller-base.js';
import {
  AfterGraphEdgeSelectEventArgs,
  AfterSelectionChangeEventArgs,
  AfterGraphFocusChangeEventArgs,
  AfterGraphLayoutChangeEventArgs,
  AfterGraphNodeSelectEventArgs,
  BeforeGraphEdgeSelectEventArgs,
  BeforeGraphFocusChangeEventArgs,
  BeforeGraphLayoutChangeEventArgs,
  BeforeGraphNodeSelectEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Persisted Graph controller state. */
export interface GraphControllerState extends BaseDisplayControllerState<GraphViewConfigSpec> {
  layoutMode: GraphLayoutMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  focusNodeId: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  maxHops: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  hiddenCategories: string[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Graph controller event map. */
export interface GraphEventMap extends BaseDisplayEventMap<GraphControllerState> {
  BeforeGraphNodeSelect: BeforeGraphNodeSelectEventArgs;
  AfterGraphNodeSelect: AfterGraphNodeSelectEventArgs;
  BeforeGraphEdgeSelect: BeforeGraphEdgeSelectEventArgs;
  AfterGraphEdgeSelect: AfterGraphEdgeSelectEventArgs;
  BeforeGraphFocusChange: BeforeGraphFocusChangeEventArgs;
  AfterGraphFocusChange: AfterGraphFocusChangeEventArgs;
  BeforeGraphLayoutChange: BeforeGraphLayoutChangeEventArgs;
  AfterGraphLayoutChange: AfterGraphLayoutChangeEventArgs;
}

/** Construction options for {@link MJGraphController}. */
export interface MJGraphControllerOptions extends BaseDisplayControllerOptions<GraphViewConfigSpec> {
  Nodes?: readonly GraphNodeInput[];
  Edges?: readonly GraphEdgeInput[];
}

interface SimNode extends d3.SimulationNodeDatum {
  ID: string;
  Label: string;
  Category?: string;
  Weight?: number;
  Degree: number;
  Radius: number;
  x: number;
  y: number;
}

interface SimLink extends d3.SimulationLinkDatum<SimNode> {
  ID: string;
  SourceID: string;
  TargetID: string;
  Label?: string;
  Directed: boolean;
}

const CANVAS_W = 960; // Default SVG canvas coordinate width
const CANVAS_H = 640; // Default SVG canvas coordinate height
const FORCE_WARMUP_TICKS = 80; // Synchronous initial D3 force ticks for immediate clean spread
const FORCE_CHARGE_STRENGTH = -140; // Repulsion force separating unconnected nodes
const FORCE_LINK_DISTANCE = 85; // Ideal spring rest length between connected nodes
const FORCE_COLLIDE_PADDING = 14; // Extra collision margin around node radii for label clearance
const MIN_NODE_RADIUS = 16; // Minimum graph node circle radius
const MAX_NODE_RADIUS = 28; // Maximum graph node circle radius
const FIT_PADDING_PX = 68; // Auto-fit canvas viewport padding around graph bounds
const MIN_ZOOM_SCALE = 0.25; // Minimum D3 zoom scale
const MAX_ZOOM_SCALE = 4.0; // Maximum D3 zoom scale
const ZOOM_BTN_STEP = 1.28; // Multiplicative step for toolbar ZoomIn / ZoomOut buttons
const LABEL_MAX_CHARS = 18; // Max node label length before ellipsis truncation
const LABEL_CHAR_W = 6.6; // Estimated glyph width for pill halo background sizing
const LABEL_PAD_X = 14; // Horizontal pill padding around node labels

const CATEGORY_COLOR_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-color-accent-purple, var(--mj-brand-primary))',
  'var(--mj-color-accent-teal, var(--mj-status-info))',
];

const DEFAULT_GRAPH_CONFIG: GraphViewConfigSpec = {
  layoutMode: 'force',
  sourceField: 'SourceID',
  targetField: 'TargetID',
  edgeLabelField: 'Label',
  nodeCategoryField: 'Category',
  maxHops: 2,
  showEdgeLabels: true,
  directedEdges: true,
  hiddenCategories: [],
};

/** Pure L1 vanilla DOM Graph controller powered by D3 force simulation, drag, and zoom. */
export class MJGraphController extends BaseDisplayController<
  GraphViewConfigSpec,
  GraphControllerState,
  GraphEventMap
> {
  public readonly Modality = 'Graph';
  private explicitNodes: GraphNodeInput[] | null;
  private explicitEdges: GraphEdgeInput[] | null;
  private layoutMode: GraphLayoutMode;
  private focusNodeId: string | null;
  private maxHops: number;
  private hiddenCategories: Set<string>;
  private searchQuery: string = '';
  private lastLayout: GraphLayoutResult | null = null;
  private simulation: d3.Simulation<SimNode, SimLink> | null = null;
  private svgSelection: d3.Selection<SVGSVGElement, unknown, null, undefined> | null = null;
  private zoomLayerSelection: d3.Selection<SVGGElement, unknown, null, undefined> | null = null;
  private zoomBehavior: d3.ZoomBehavior<SVGSVGElement, unknown> | null = null;
  private currentTransform: d3.ZoomTransform = d3.zoomIdentity;
  private simNodes: SimNode[] = [];
  private tooltipEl: HTMLElement | null = null;
  private tooltipHideTimer: ReturnType<typeof setTimeout> | null = null;
  private layoutPaused: boolean = false;
  private traversalHistory: string[] = [];
  private activeNeighborIndexByNode = new Map<string, number>();
  private selectedEdgeId: string | null = null;
  private wrapperEl: HTMLElement | null = null;

  constructor(options: MJGraphControllerOptions = {}) {
    super(DEFAULT_GRAPH_CONFIG, options);
    this.explicitNodes = options.Nodes ? [...options.Nodes] : null;
    this.explicitEdges = options.Edges ? [...options.Edges] : null;
    this.layoutMode = this.config.layoutMode ?? 'force';
    this.focusNodeId = this.config.focusNodeId ?? null;
    this.maxHops = this.config.maxHops ?? 2;
    this.hiddenCategories = new Set(this.config.hiddenCategories ?? []);
    this.MountIfProvided(options.Container);
  }

  public get LayoutMode(): GraphLayoutMode {
    return this.layoutMode;
  }

  public get FocusNodeId(): string | null {
    return this.focusNodeId;
  }

  public get Layout(): GraphLayoutResult | null {
    return this.lastLayout;
  }

  /** Currently selected node IDs (single or multi-select). */
  public get SelectedNodeIds(): readonly string[] {
    return this.SelectedKeys;
  }

  /** Currently selected edge ID, if any. */
  public get SelectedEdgeId(): string | null {
    return this.selectedEdgeId;
  }

  /** Switches graph layout algorithm; cancelable via `BeforeGraphLayoutChange`. */
  public SetLayoutMode(nextMode: GraphLayoutMode): boolean {
    if (this.destroyed || nextMode === this.layoutMode) return true;
    const before = new BeforeGraphLayoutChangeEventArgs(this, this.layoutMode, nextMode);
    if (!this.EmitBefore('BeforeGraphLayoutChange', before)) return false;
    this.layoutMode = nextMode;
    this.config = { ...this.config, layoutMode: nextMode };
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterGraphLayoutChange', new AfterGraphLayoutChangeEventArgs(this, nextMode));
    this.Announce(`Graph layout switched to ${nextMode}.`);
    return true;
  }

  /** Focuses on an N-hop neighborhood centered at `nodeId`; cancelable via `BeforeGraphFocusChange`. */
  public SetFocusNode(nodeId: string | null, maxHops: number = this.maxHops): boolean {
    if (this.destroyed) return false;
    const before = new BeforeGraphFocusChangeEventArgs(this, this.focusNodeId, nodeId, maxHops);
    if (!this.EmitBefore('BeforeGraphFocusChange', before)) return false;
    this.focusNodeId = nodeId;
    this.maxHops = Math.max(1, Math.round(maxHops));
    this.config = { ...this.config, focusNodeId: nodeId, maxHops: this.maxHops };
    if (this.IsMounted) this.Refresh();
    const visibleCount = this.lastLayout?.Nodes.length ?? 0;
    this.EmitAfter('AfterGraphFocusChange', new AfterGraphFocusChangeEventArgs(this, nodeId, this.maxHops, visibleCount));
    this.Announce(nodeId ? `Focused on ${nodeId} within ${this.maxHops} hop(s).` : 'Graph focus cleared.');
    return true;
  }

  /** Selects a graph node (single-select); cancelable via `BeforeGraphNodeSelect`. */
  public SelectNode(nodeId: string): boolean {
    if (this.destroyed) return false;
    const before = new BeforeGraphNodeSelectEventArgs(this, nodeId);
    if (!this.EmitBefore('BeforeGraphNodeSelect', before)) return false;
    this.selectedEdgeId = null;
    if (this.SelectItems([nodeId])) {
      this.syncSelectedClasses();
      this.EmitAfter('AfterGraphNodeSelect', new AfterGraphNodeSelectEventArgs(this, nodeId));
    }
    return true;
  }

  /**
   * Toggles a node in or out of multi-selection (keyboard `Shift+Space` / `Ctrl+Space` or
   * pointer `Shift/Ctrl/Cmd+Click`). Cancelable via `BeforeGraphNodeSelect` and `BeforeSelectionChange`.
   */
  public ToggleNodeSelection(nodeId: string): boolean {
    if (this.destroyed) return false;
    const current = Array.from(this.selectedKeys);
    const alreadySelected = current.some((k) => IdsEqual(k, nodeId));
    if (!alreadySelected) {
      const before = new BeforeGraphNodeSelectEventArgs(this, nodeId);
      if (!this.EmitBefore('BeforeGraphNodeSelect', before)) return false;
    }
    const next = alreadySelected
      ? current.filter((k) => !IdsEqual(k, nodeId))
      : [...current, nodeId];
    this.selectedEdgeId = null;
    if (!this.SelectItems(next)) return false;
    this.syncSelectedClasses();
    const label = this.simNodes.find((n) => IdsEqual(n.ID, nodeId))?.Label ?? nodeId;
    if (!alreadySelected) {
      this.EmitAfter('AfterGraphNodeSelect', new AfterGraphNodeSelectEventArgs(this, nodeId));
      this.Announce(`Added ${label} to selection (${next.length} selected).`);
    } else {
      this.Announce(`Removed ${label} from selection (${next.length} selected).`);
    }
    return true;
  }

  /** Replaces the current multi-selection with `nodeIds`; cancelable via `BeforeSelectionChange`. */
  public SelectNodes(nodeIds: readonly string[]): boolean {
    if (this.destroyed) return false;
    this.selectedEdgeId = null;
    const ok = this.SelectItems(nodeIds);
    if (ok) {
      this.syncSelectedClasses();
    }
    return ok;
  }

  /** Selects or clears a single graph edge; cancelable via `BeforeGraphEdgeSelect`. */
  public SelectEdge(edgeId: string | null): boolean {
    if (this.destroyed) return false;
    if (!edgeId) {
      const hadEdge = this.selectedEdgeId != null;
      this.selectedEdgeId = null;
      this.syncSelectedClasses();
      if (hadEdge) {
        const keys = [...this.SelectedKeys];
        this.EmitAfter('AfterSelectionChange', new AfterSelectionChangeEventArgs(this, keys));
      }
      return true;
    }
    const edge = this.lastLayout?.Edges.find((e) => IdsEqual(e.ID, edgeId));
    if (!edge) return false;
    const before = new BeforeGraphEdgeSelectEventArgs(this, edge.ID, edge.SourceID, edge.TargetID);
    if (!this.EmitBefore('BeforeGraphEdgeSelect', before)) return false;
    this.SelectItems([]);
    this.selectedEdgeId = edge.ID;
    this.syncSelectedClasses();
    this.EmitAfter('AfterGraphEdgeSelect', new AfterGraphEdgeSelectEventArgs(this, edge.ID, edge.SourceID, edge.TargetID));
    this.Announce(`Selected edge ${edge.Label || edge.ID}.`);
    return true;
  }

  public override SelectItems(keys: readonly string[]): boolean {
    if (keys.length > 0) {
      this.selectedEdgeId = null;
    }
    const ok = super.SelectItems(keys);
    if (ok) {
      this.syncSelectedClasses();
    }
    return ok;
  }

  public override ClearSelection(): boolean {
    const hadEdge = this.selectedEdgeId != null;
    const hadNodes = this.SelectedKeys.length > 0;
    this.selectedEdgeId = null;
    const ok = super.ClearSelection();
    if (ok) {
      this.syncSelectedClasses();
      if (hadEdge && !hadNodes) {
        this.EmitAfter('AfterSelectionChange', new AfterSelectionChangeEventArgs(this, []));
      }
    }
    return ok;
  }

  /** Toggles visibility of a node category in the legend. */
  public ToggleCategory(category: string): void {
    if (this.hiddenCategories.has(category)) this.hiddenCategories.delete(category);
    else this.hiddenCategories.add(category);
    this.config = { ...this.config, hiddenCategories: Array.from(this.hiddenCategories) };
    if (this.IsMounted) this.Refresh();
  }

  public override FitToView(): void {
    super.FitToView();
    this.applyFitTransform();
  }

  public override ZoomIn(): void {
    super.ZoomIn();
    this.scaleCanvasBy(ZOOM_BTN_STEP);
  }

  public override ZoomOut(): void {
    super.ZoomOut();
    this.scaleCanvasBy(1 / ZOOM_BTN_STEP);
  }

  public override ResetViewport(): void {
    super.ResetViewport();
    this.applyTransform(d3.zoomIdentity);
  }

  public override GetState(): GraphControllerState {
    return {
      ...super.GetState(),
      layoutMode: this.layoutMode,
      focusNodeId: this.focusNodeId,
      maxHops: this.maxHops,
      hiddenCategories: Array.from(this.hiddenCategories),
    };
  }

  protected override OnConfigChange(): void {
    this.layoutMode = this.config.layoutMode ?? 'force';
    this.focusNodeId = this.config.focusNodeId ?? null;
    this.maxHops = this.config.maxHops ?? 2;
    this.hiddenCategories = new Set(this.config.hiddenCategories ?? []);
  }

  protected override OnStateApply(state: Partial<GraphControllerState>): void {
    if (state.layoutMode) this.layoutMode = state.layoutMode;
    if (state.focusNodeId !== undefined) this.focusNodeId = state.focusNodeId;
    if (typeof state.maxHops === 'number') this.maxHops = state.maxHops;
    if (state.hiddenCategories) this.hiddenCategories = new Set(state.hiddenCategories);
  }

  protected override HasExternalData(): boolean {
    return Boolean(this.explicitNodes && this.explicitNodes.length > 0);
  }

  protected override CleanupBeforeRender(): void {
    this.cancelTooltipHide();
    this.stopSimulation();
    if (this.svgSelection) {
      this.svgSelection.on('.zoom', null);
    }
    this.svgSelection = null;
    this.zoomLayerSelection = null;
    this.zoomBehavior = null;
    this.tooltipEl = null;
    this.wrapperEl = null;
  }

  public override GetExportSnapshot(): TabularExportSnapshot {
    return this.GetExportSnapshotForRecords(this.records);
  }

  public override GetExportSnapshotForRecords(records: readonly DisplayRecord[]): TabularExportSnapshot {
    if (this.explicitNodes && this.explicitNodes.length > 0) {
      const rawEdges = this.explicitEdges ?? [];
      let visibleNodes = this.explicitNodes.filter(
        (n) => !n.Category || !this.hiddenCategories.has(n.Category),
      );
      const visibleNodeIds = new Set(visibleNodes.map((n) => n.ID));
      let visibleEdges = rawEdges.filter(
        (e) => visibleNodeIds.has(e.SourceID) && visibleNodeIds.has(e.TargetID),
      );
      if (this.focusNodeId && visibleNodeIds.has(this.focusNodeId)) {
        const hood = GraphLayoutEngine.FilterNeighborhood(
          visibleNodes,
          visibleEdges,
          this.focusNodeId,
          this.maxHops,
        );
        visibleNodes = hood.Nodes;
        visibleEdges = hood.Edges;
      }
      const degreeById = new Map<string, number>();
      for (const edge of visibleEdges) {
        degreeById.set(edge.SourceID, (degreeById.get(edge.SourceID) ?? 0) + 1);
        degreeById.set(edge.TargetID, (degreeById.get(edge.TargetID) ?? 0) + 1);
      }
      const columns: ExportColumnSpec[] = [
        { Name: 'ID', Header: 'ID', Type: 'string' },
        { Name: 'Label', Header: 'Label', Type: 'string' },
        { Name: 'Category', Header: 'Category', Type: 'string' },
        { Name: 'Weight', Header: 'Weight', Type: 'number' },
        { Name: 'Degree', Header: 'Connections', Type: 'number' },
      ];
      const rows: DisplayRecord[] = visibleNodes.map((node) => ({
        ID: node.ID,
        Label: node.Label,
        Category: node.Category ?? null,
        Weight: node.Weight ?? null,
        Degree: degreeById.get(node.ID) ?? 0,
      }));
      return { Columns: columns, Rows: rows };
    }

    const visibleFields = this.GetVisibleFields();
    const categoryField = this.config.nodeCategoryField;
    // Search in GraphDisplay only highlights/dims nodes without removing them from view,
    // so export preserves every visible (non-hidden-category) record.
    const filtered = this.FilterRecords(records).filter((rec) => {
      if (this.hiddenCategories.size > 0 && categoryField) {
        const cat = rec[categoryField];
        if (cat !== null && cat !== undefined && this.hiddenCategories.has(String(cat))) {
          return false;
        }
      }
      return true;
    });
    return {
      Columns: SchemaFieldsToExportColumns(visibleFields),
      Rows: filtered.map((r) => this.StripDeniedFields(r)),
    };
  }

  protected override OnDestroyInstance(): void {
    this.CleanupBeforeRender();
  }

  /** Pauses or resumes force-directed graph simulation (V6). Auto-paused under `prefers-reduced-motion`. */
  public ToggleLayoutPause(paused?: boolean): boolean {
    const next = paused !== undefined ? paused : !this.layoutPaused;
    this.layoutPaused = next;
    if (next) {
      this.stopSimulation();
    }
    if (this.IsMounted) this.Refresh();
    this.Announce(next ? 'Graph layout simulation paused.' : 'Graph layout simulation resumed.');
    return this.layoutPaused;
  }

  public get LayoutPaused(): boolean {
    return this.layoutPaused || this.reducedMotion;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const sourceField = this.config.sourceField ?? 'SourceID';
    const targetField = this.config.targetField ?? 'TargetID';
    if (!this.explicitNodes && (this.IsFieldDenied(sourceField) || this.IsFieldDenied(targetField))) {
      const restricted = CreateHtmlElement(doc, 'div', { class: 'mj-graph-wrapper', 'data-mj-graph': 'true' });
      restricted.appendChild(
        CreateHtmlElement(doc, 'div', { class: 'mj-graph-restricted' }, 'Graph relationship fields are restricted.'),
      );
      content.appendChild(restricted);
      return;
    }

    const rawGraph = this.extractGraph(records);
    const categories = Array.from(
      new Set(rawGraph.Nodes.map((n) => n.Category).filter((c): c is string => Boolean(c))),
    );
    const visibleNodes = rawGraph.Nodes.filter((n) => !n.Category || !this.hiddenCategories.has(n.Category));
    const visibleNodeIds = new Set(visibleNodes.map((n) => n.ID));
    const visibleEdges = rawGraph.Edges.filter((e) => visibleNodeIds.has(e.SourceID) && visibleNodeIds.has(e.TargetID));

    let layoutNodes = visibleNodes;
    let layoutEdges = visibleEdges;
    if (this.focusNodeId && visibleNodeIds.has(this.focusNodeId)) {
      const hood = GraphLayoutEngine.FilterNeighborhood(visibleNodes, visibleEdges, this.focusNodeId, this.maxHops);
      layoutNodes = hood.Nodes;
      layoutEdges = hood.Edges;
    }

    const baseLayout = GraphLayoutEngine.ComputeLayout(layoutNodes, layoutEdges, {
      Mode: this.layoutMode,
      Width: CANVAS_W,
      Height: CANVAS_H,
    });
    const simNodes = this.buildSimNodes(baseLayout.Nodes);
    const simLinks = this.buildSimLinks(baseLayout.Edges, simNodes);

    if (this.layoutMode === 'force' && simNodes.length > 0) {
      this.runForceWarmup(simNodes, simLinks);
      if (this.LayoutPaused) {
        this.stopSimulation();
      }
    }
    this.simNodes = simNodes;
    this.lastLayout = this.rebuildLayoutResult(baseLayout, simNodes, simLinks);

    const categoryColors = this.buildCategoryColorMap(categories);
    const wrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-graph-wrapper',
      'data-mj-graph': 'true',
      'data-layout-mode': this.layoutMode,
    });
    this.wrapperEl = wrap;

    wrap.appendChild(this.renderToolbar(doc));

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-graph-svg-canvas',
      viewBox: `0 0 ${CANVAS_W} ${CANVAS_H}`,
      role: 'group',
      'aria-label': `${this.ariaLabel} (${simNodes.length} nodes, ${simLinks.length} edges)`,
    });
    this.appendArrowheadDefs(doc, svg);

    const svgSel = d3.select(svg);
    this.svgSelection = svgSel;
    const zoomLayer = svgSel.append('g').attr('class', 'mj-graph-zoom-layer');
    this.zoomLayerSelection = zoomLayer;

    const adjacency = this.buildAdjacencyMap(simLinks);

    const edgesGroup = zoomLayer.append('g').attr('class', 'mj-graph-edges');
    const edgeEls: Array<HTMLElement | SVGElement> = [];
    const edgeLines = edgesGroup
      .selectAll<SVGLineElement, SimLink>('line')
      .data(simLinks)
      .join('line')
      .attr('class', (d) => `mj-edge-path${this.selectedEdgeId && IdsEqual(this.selectedEdgeId, d.ID) ? ' is-selected is-highlighted' : ''}`)
      .attr('data-edge-id', (d) => d.ID)
      .attr('role', 'button')
      .attr('aria-label', (d) => `Edge ${d.Label || d.ID}`)
      .attr('aria-pressed', (d) => String(Boolean(this.selectedEdgeId && IdsEqual(this.selectedEdgeId, d.ID))))
      .attr('marker-end', (d) => (d.Directed ? 'url(#mj-graph-arrow-default)' : null));

    edgeLines.each((datum, idx, groups) => {
      const lineEl = groups[idx];
      if (!lineEl) return;
      edgeEls.push(lineEl);
      this.Listen(lineEl, 'click', (ev) => {
        ev.stopPropagation();
        SetRovingTabIndex(edgeEls, idx);
        this.SelectEdge(datum.ID);
      });
      this.Listen(lineEl, 'focus', () => {
        SetRovingTabIndex(edgeEls, idx);
      });
      this.Listen(lineEl, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        if (ke.key === 'Enter' || ke.key === ' ') {
          ke.preventDefault();
          ke.stopPropagation();
          this.SelectEdge(datum.ID);
        } else if (ke.key === 'ArrowRight' || ke.key === 'ArrowDown') {
          ke.preventDefault();
          ke.stopPropagation();
          MoveRovingFocus(edgeEls, idx, 1);
        } else if (ke.key === 'ArrowLeft' || ke.key === 'ArrowUp') {
          ke.preventDefault();
          ke.stopPropagation();
          MoveRovingFocus(edgeEls, idx, -1);
        } else if (ke.key === 'Home') {
          ke.preventDefault();
          ke.stopPropagation();
          SetRovingTabIndex(edgeEls, 0);
          FocusElementWithClearance(edgeEls[0]);
        } else if (ke.key === 'End') {
          ke.preventDefault();
          ke.stopPropagation();
          SetRovingTabIndex(edgeEls, edgeEls.length - 1);
          FocusElementWithClearance(edgeEls[edgeEls.length - 1]);
        } else if (ke.key === 'Escape') {
          ke.preventDefault();
          ke.stopPropagation();
          if (this.selectedEdgeId !== null || this.selectedKeys.size > 0) {
            this.ClearSelection();
          }
        }
      });
    });
    if (edgeEls.length > 0) {
      const activeEdgeIdx = this.selectedEdgeId
        ? Math.max(0, simLinks.findIndex((l) => IdsEqual(l.ID, this.selectedEdgeId!)))
        : 0;
      SetRovingTabIndex(edgeEls, activeEdgeIdx);
    }

    const showLabels = this.config.showEdgeLabels !== false;
    const edgeLabels = showLabels
      ? edgesGroup
          .selectAll<SVGTextElement, SimLink>('text')
          .data(simLinks.filter((l) => Boolean(l.Label)))
          .join('text')
          .attr('class', 'mj-edge-text')
          .text((d) => d.Label ?? '')
      : null;

    const nodesGroup = zoomLayer.append('g').attr('class', 'mj-graph-nodes');
    const nodeEls: Array<HTMLElement | SVGElement> = [];

    const nodeGroups = nodesGroup
      .selectAll<SVGGElement, SimNode>('g')
      .data(simNodes)
      .join('g')
      .attr('class', (d) => `mj-node-group${this.IsKeySelected(d.ID) ? ' is-selected' : ''}`)
      .attr('role', 'button')
      .attr('aria-label', (d) => `${d.Label}${d.Category ? `, ${d.Category}` : ''}, ${d.Degree} ${d.Degree === 1 ? 'connection' : 'connections'}`)
      .attr('data-node-id', (d) => d.ID)
      .attr('aria-pressed', (d) => String(this.IsKeySelected(d.ID)));

    nodeGroups
      .append('circle')
      .attr('class', 'mj-node-halo')
      .attr('r', (d) => d.Radius + 5);

    nodeGroups
      .append('circle')
      .attr('class', 'mj-node-circle')
      .attr('r', (d) => d.Radius)
      .attr('fill', (d) => (d.Category ? categoryColors.get(d.Category) : undefined) ?? CATEGORY_COLOR_TOKENS[0]!);

    nodeGroups
      .append('text')
      .attr('class', 'mj-node-glyph')
      .text((d) => this.nodeGlyph(d.Label));

    nodeGroups.each((datum, idx, groups) => {
      const groupEl = groups[idx];
      if (!groupEl) return;
      const gSel = d3.select(groupEl);
      const displayLabel = this.truncateLabel(datum.Label, LABEL_MAX_CHARS);
      const pillW = Math.max(36, Math.round(displayLabel.length * LABEL_CHAR_W + LABEL_PAD_X));
      const labelY = datum.Radius + 15;

      gSel
        .append('rect')
        .attr('class', 'mj-node-label-bg')
        .attr('x', String(-pillW / 2))
        .attr('y', String(labelY - 9))
        .attr('width', String(pillW))
        .attr('height', '18')
        .attr('rx', '9');

      gSel
        .append('text')
        .attr('class', 'mj-node-label')
        .attr('y', String(labelY))
        .text(displayLabel);

      this.Listen(groupEl, 'click', (ev) => {
        ev.stopPropagation();
        const mouseEv = ev as MouseEvent;
        if (mouseEv.shiftKey || mouseEv.metaKey || mouseEv.ctrlKey) {
          this.ToggleNodeSelection(datum.ID);
        } else {
          this.SelectNode(datum.ID);
        }
      });
      this.Listen(groupEl, 'dblclick', (ev) => {
        ev.stopPropagation();
        this.SetFocusNode(datum.ID, 1);
      });
      this.Listen(groupEl, 'mouseenter', (ev) => {
        this.applyNeighborHighlight(datum.ID, adjacency, nodeGroups, edgeLines, edgeLabels);
        this.showNodeTooltip(datum, ev as MouseEvent);
      });
      this.Listen(groupEl, 'mousemove', (ev) => this.positionTooltip(ev as MouseEvent));
      this.Listen(groupEl, 'mouseleave', () => {
        this.clearNeighborHighlight(nodeGroups, edgeLines, edgeLabels);
        this.scheduleTooltipHide();
      });
      this.Listen(groupEl, 'focus', () => {
        this.applyNeighborHighlight(datum.ID, adjacency, nodeGroups, edgeLines, edgeLabels);
        this.showNodeTooltip(datum);
      });
      this.Listen(groupEl, 'blur', () => {
        this.clearNeighborHighlight(nodeGroups, edgeLines, edgeLabels);
        this.hideTooltip();
      });
      this.Listen(groupEl, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        const incidentEdges = simLinks.filter((l) => IdsEqual(l.SourceID, datum.ID) || IdsEqual(l.TargetID, datum.ID));
        if (ke.key === 'ArrowDown' || ke.key === 'ArrowUp') {
          ke.preventDefault();
          if (incidentEdges.length > 0) {
            const cur = this.activeNeighborIndexByNode.get(datum.ID) ?? -1;
            const delta = ke.key === 'ArrowDown' ? 1 : -1;
            const nextEdgeIdx = ((cur + delta) % incidentEdges.length + incidentEdges.length) % incidentEdges.length;
            this.activeNeighborIndexByNode.set(datum.ID, nextEdgeIdx);
            const edge = incidentEdges[nextEdgeIdx]!;
            const isOutgoing = IdsEqual(edge.SourceID, datum.ID);
            const neighborId = isOutgoing ? edge.TargetID : edge.SourceID;
            const neighbor = simNodes.find((n) => IdsEqual(n.ID, neighborId));
            if (!neighbor) return;
            const edgeLabel = edge.Label ? ` (${edge.Label})` : '';
            const dirText = isOutgoing
              ? `${datum.Label} to ${neighbor.Label}${edgeLabel}`
              : `${neighbor.Label} to ${datum.Label}${edgeLabel}`;
            this.Announce(
              `Neighbor ${nextEdgeIdx + 1} of ${incidentEdges.length}: ${neighbor.Label}${neighbor.Category ? `, ${neighbor.Category}` : ''}, edge ${dirText}. Press Enter to travel.`,
            );
          } else {
            MoveRovingFocus(nodeEls, idx, ke.key === 'ArrowDown' ? 1 : -1);
          }
        } else if (ke.key === 'Enter') {
          ke.preventDefault();
          const chosenEdgeIdx = this.activeNeighborIndexByNode.get(datum.ID);
          if (chosenEdgeIdx !== undefined && incidentEdges[chosenEdgeIdx]) {
            const edge = incidentEdges[chosenEdgeIdx]!;
            const neighborId = IdsEqual(edge.SourceID, datum.ID) ? edge.TargetID : edge.SourceID;
            const targetIdx = simNodes.findIndex((n) => IdsEqual(n.ID, neighborId));
            const neighbor = targetIdx >= 0 ? simNodes[targetIdx] : undefined;
            if (!neighbor) return;
            if (targetIdx >= 0 && nodeEls[targetIdx]) {
              this.traversalHistory.push(datum.ID);
              this.activeNeighborIndexByNode.delete(datum.ID);
              SetRovingTabIndex(nodeEls, targetIdx);
              FocusElementWithClearance(nodeEls[targetIdx]);
              this.SelectNode(neighbor.ID);
              this.Announce(`Traveled to ${neighbor.Label}${neighbor.Category ? `, ${neighbor.Category}` : ''}, ${neighbor.Degree} connections.`);
              return;
            }
          }
          this.SelectNode(datum.ID);
        } else if (ke.key === 'Backspace' || (ke.altKey && ke.key === 'ArrowLeft')) {
          ke.preventDefault();
          const prevId = this.traversalHistory.pop();
          if (prevId) {
            const prevIdx = simNodes.findIndex((n) => IdsEqual(n.ID, prevId));
            if (prevIdx >= 0 && nodeEls[prevIdx]) {
              SetRovingTabIndex(nodeEls, prevIdx);
              FocusElementWithClearance(nodeEls[prevIdx]);
              this.SelectNode(prevId);
              this.Announce(`Returned to ${simNodes[prevIdx]!.Label}.`);
            }
          }
        } else if (ke.key === 'e' || ke.key === 'E' || ke.key === 'ArrowRight') {
          ke.preventDefault();
          this.SetFocusNode(datum.ID, 1);
          this.Announce(`Expanded ${incidentEdges.length} neighbor(s) of ${datum.Label}.`);
        } else if (ke.key === 'ArrowLeft') {
          ke.preventDefault();
          MoveRovingFocus(nodeEls, idx, -1);
        } else if (ke.key === 'Home') {
          ke.preventDefault();
          SetRovingTabIndex(nodeEls, 0);
          FocusElementWithClearance(nodeEls[0]);
        } else if (ke.key === 'End') {
          ke.preventDefault();
          SetRovingTabIndex(nodeEls, nodeEls.length - 1);
          FocusElementWithClearance(nodeEls[nodeEls.length - 1]);
        } else if (ke.key === ' ') {
          ke.preventDefault();
          if (ke.shiftKey || ke.metaKey || ke.ctrlKey) {
            this.ToggleNodeSelection(datum.ID);
          } else {
            this.SelectNode(datum.ID);
          }
        } else if ((ke.key === 'a' || ke.key === 'A') && (ke.metaKey || ke.ctrlKey)) {
          ke.preventDefault();
          this.SelectNodes(simNodes.map((n) => n.ID));
        } else if (ke.key === 'Escape') {
          ke.preventDefault();
          ke.stopPropagation();
          const hadNeighbor = this.activeNeighborIndexByNode.delete(datum.ID);
          const hadTooltip = Boolean(this.tooltipEl?.classList.contains('visible'));
          this.hideTooltip();
          if (!hadNeighbor && !hadTooltip && (this.selectedKeys.size > 0 || this.selectedEdgeId !== null)) {
            this.ClearSelection();
          }
        }
      });

      nodeEls.push(groupEl);
    });

    const syncPositions = (): void => {
      edgeLines
        .attr('x1', (d) => this.resolveLinkEnd(d.source).x.toFixed(1))
        .attr('y1', (d) => this.resolveLinkEnd(d.source).y.toFixed(1))
        .attr('x2', (d) => this.computeArrowEndpoint(d).x.toFixed(1))
        .attr('y2', (d) => this.computeArrowEndpoint(d).y.toFixed(1));

      if (edgeLabels) {
        edgeLabels
          .attr('x', (d) => ((this.resolveLinkEnd(d.source).x + this.resolveLinkEnd(d.target).x) / 2).toFixed(1))
          .attr('y', (d) => ((this.resolveLinkEnd(d.source).y + this.resolveLinkEnd(d.target).y) / 2 - 4).toFixed(1));
      }

      nodeGroups.attr('transform', (d) => `translate(${d.x.toFixed(1)}, ${d.y.toFixed(1)})`);
    };

    syncPositions();

    const dragBehavior = d3
      .drag<SVGGElement, SimNode>()
      .on('start', (_event, d) => {
        d.fx = d.x;
        d.fy = d.y;
        if (this.layoutMode === 'force' && this.simulation && !this.LayoutPaused) {
          this.simulation.on('tick', syncPositions);
          this.simulation.alphaTarget(0.2).restart();
        }
      })
      .on('drag', (event: d3.D3DragEvent<SVGGElement, SimNode, SimNode>, d) => {
        d.x = event.x;
        d.y = event.y;
        d.fx = event.x;
        d.fy = event.y;
        syncPositions();
      })
      .on('end', (_event, d) => {
        d.fx = null;
        d.fy = null;
        if (this.layoutMode === 'force' && this.simulation) {
          this.simulation.alphaTarget(0);
        }
        if (this.lastLayout) {
          this.lastLayout = this.rebuildLayoutResult(this.lastLayout, this.simNodes, simLinks);
        }
      });
    nodeGroups.call(dragBehavior);

    const zoomBehavior = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([MIN_ZOOM_SCALE, MAX_ZOOM_SCALE])
      .on('zoom', (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
        this.currentTransform = event.transform;
        zoomLayer.attr('transform', event.transform.toString());
      });
    this.zoomBehavior = zoomBehavior;
    svgSel.call(zoomBehavior);

    SetRovingTabIndex(nodeEls, 0);
    wrap.appendChild(svg);

    const tooltip = CreateHtmlElement(doc, 'div', {
      class: 'mj-graph-tooltip',
      role: 'tooltip',
      'aria-hidden': 'true',
    });
    this.tooltipEl = tooltip;
    this.Listen(tooltip, 'mouseenter', () => {
      this.cancelTooltipHide();
      tooltip.classList.add('visible');
      tooltip.setAttribute('aria-hidden', 'false');
    });
    this.Listen(tooltip, 'mouseleave', () => this.scheduleTooltipHide());
    wrap.appendChild(tooltip);

    if (categories.length > 0) {
      wrap.appendChild(this.renderLegend(doc, categories, categoryColors));
    }

    const pauseBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-a11y-action-btn',
      'aria-pressed': String(this.LayoutPaused),
      'data-mj-graph-pause': 'true',
      ...(this.reducedMotion ? { disabled: 'true', title: 'Simulation paused due to prefers-reduced-motion' } : {}),
    }, this.LayoutPaused ? 'Resume layout' : 'Pause layout');
    this.Listen(pauseBtn, 'click', () => this.ToggleLayoutPause());

    const nodeLabelMap = new Map(simNodes.map((n) => [n.ID, n.Label]));
    const summaryText = `${this.ariaLabel} (${this.layoutMode} layout): ${simNodes.length} node(s) and ${simLinks.length} edge(s)${categories.length > 0 ? ` across ${categories.length} categories` : ''}.`;

    this.RenderVisualA11yHost(doc, content, {
      SummaryText: summaryText,
      TableCaption: `${this.ariaLabel} graph connections`,
      Headers: ['Source', 'Target', 'Relationship'],
      Rows: this.lastLayout.Edges.length > 0
        ? this.lastLayout.Edges.map((e) => [
            nodeLabelMap.get(e.SourceID) ?? e.SourceID,
            nodeLabelMap.get(e.TargetID) ?? e.TargetID,
            e.Label ?? 'connected to',
          ])
        : simNodes.map((n) => [n.Label, '(isolated)', n.Category ?? '']),
      ExtraActions: [pauseBtn],
      RenderVisual: (visualHost) => {
        visualHost.appendChild(wrap);
      },
    });
    this.applySearchHighlight();
    this.applyFitTransform();
  }

  private renderToolbar(doc: Document): HTMLElement {
    const toolbar = CreateHtmlElement(doc, 'div', {
      class: 'mj-graph-toolbar',
      role: 'toolbar',
      'aria-label': 'Graph controls',
    });

    const searchWrap = CreateHtmlElement(doc, 'div', { class: 'mj-graph-search-wrap' });
    searchWrap.appendChild(
      CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-magnifying-glass mj-graph-search-icon', 'aria-hidden': 'true' }),
    );
    const searchInput = CreateHtmlElement(doc, 'input', {
      type: 'search',
      class: 'mj-graph-search-input',
      placeholder: 'Search nodes...',
      'aria-label': 'Search graph nodes',
      value: this.searchQuery,
    });
    this.Listen(searchInput, 'input', () => {
      this.searchQuery = searchInput.value;
      this.applySearchHighlight();
    });
    searchWrap.appendChild(searchInput);
    toolbar.appendChild(searchWrap);

    toolbar.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-graph-separator', 'aria-hidden': 'true' }));

    const layoutGroup = CreateHtmlElement(doc, 'div', {
      class: 'mj-graph-layout-group',
      role: 'group',
      'aria-label': 'Graph layout mode',
    });
    const modes: ReadonlyArray<{ Mode: GraphLayoutMode; Label: string }> = [
      { Mode: 'force', Label: 'Force' },
      { Mode: 'circular', Label: 'Circular' },
      { Mode: 'hierarchy', Label: 'Hierarchy' },
      { Mode: 'grid', Label: 'Grid' },
    ];
    for (const item of modes) {
      const btn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: `mj-graph-tool-btn${this.layoutMode === item.Mode ? ' active' : ''}`,
          'aria-pressed': String(this.layoutMode === item.Mode),
          'data-layout-btn': item.Mode,
        },
        item.Label,
      );
      this.Listen(btn, 'click', () => this.SetLayoutMode(item.Mode));
      layoutGroup.appendChild(btn);
    }
    toolbar.appendChild(layoutGroup);

    toolbar.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-graph-separator', 'aria-hidden': 'true' }));

    const zoomGroup = CreateHtmlElement(doc, 'div', { class: 'mj-graph-zoom-group', role: 'group', 'aria-label': 'Zoom controls' });
    const zoomActions: ReadonlyArray<{ Label: string; Aria: string; Action: () => void }> = [
      { Label: '+', Aria: 'Zoom in', Action: () => this.ZoomIn() },
      { Label: '−', Aria: 'Zoom out', Action: () => this.ZoomOut() },
      { Label: 'Fit', Aria: 'Fit graph to view', Action: () => this.FitToView() },
      { Label: 'Reset', Aria: 'Reset graph view', Action: () => this.ResetViewport() },
    ];
    for (const za of zoomActions) {
      const btn = CreateHtmlElement(doc, 'button', { type: 'button', class: 'mj-graph-tool-btn', 'aria-label': za.Aria }, za.Label);
      this.Listen(btn, 'click', za.Action);
      zoomGroup.appendChild(btn);
    }
    toolbar.appendChild(zoomGroup);

    if (this.focusNodeId) {
      const badge = CreateHtmlElement(doc, 'div', { class: 'mj-graph-focus-badge' });
      badge.appendChild(CreateHtmlElement(doc, 'span', undefined, `Focus: ${this.focusNodeId}`));
      const clearBtn = CreateHtmlElement(
        doc,
        'button',
        { type: 'button', class: 'mj-graph-focus-clear', 'aria-label': 'Clear neighborhood focus' },
        '×',
      );
      this.Listen(clearBtn, 'click', () => this.SetFocusNode(null));
      badge.appendChild(clearBtn);
      toolbar.appendChild(badge);
    }

    return toolbar;
  }

  private renderLegend(
    doc: Document,
    categories: readonly string[],
    categoryColors: ReadonlyMap<string, string>,
  ): HTMLElement {
    const legend = CreateHtmlElement(doc, 'div', {
      class: 'mj-graph-legend',
      role: 'group',
      'aria-label': 'Graph categories',
      'data-mj-graph-legend': 'true',
    });
    const catSymbols = ['●', '■', '▲', '◆', '✚', '★'];
    categories.forEach((cat, cIdx) => {
      const isVisible = !this.hiddenCategories.has(cat);
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-graph-legend-item${isVisible ? '' : ' is-dimmed'}`,
        'aria-pressed': String(isVisible),
        'data-category-toggle': cat,
      });
      const dot = CreateHtmlElement(doc, 'span', { class: 'mj-graph-legend-dot', 'aria-hidden': 'true' });
      dot.style.backgroundColor = categoryColors.get(cat) ?? CATEGORY_COLOR_TOKENS[0]!;
      btn.appendChild(dot);
      btn.appendChild(CreateHtmlElement(doc, 'span', { 'aria-hidden': 'true' }, catSymbols[cIdx % catSymbols.length]!));
      btn.appendChild(CreateHtmlElement(doc, 'span', undefined, cat));
      this.Listen(btn, 'click', () => this.ToggleCategory(cat));
      legend.appendChild(btn);
    });
    return legend;
  }

  private appendArrowheadDefs(doc: Document, svg: SVGSVGElement): void {
    const defs = CreateSvgElement(doc, 'defs');
    const makeMarker = (id: string, cls: string): SVGMarkerElement => {
      const marker = CreateSvgElement(doc, 'marker', {
        id,
        viewBox: '0 -5 10 10',
        refX: '9',
        refY: '0',
        markerWidth: '7',
        markerHeight: '7',
        orient: 'auto',
      });
      marker.appendChild(CreateSvgElement(doc, 'path', { d: 'M0,-4L10,0L0,4Z', class: cls }));
      return marker;
    };
    defs.appendChild(makeMarker('mj-graph-arrow-default', 'mj-edge-arrow-default'));
    defs.appendChild(makeMarker('mj-graph-arrow-highlight', 'mj-edge-arrow-highlight'));
    svg.appendChild(defs);
  }

  private buildSimNodes(nodes: readonly PositionedGraphNode[]): SimNode[] {
    return nodes.map((n) => ({
      ID: n.ID,
      Label: n.Label,
      Category: n.Category,
      Weight: n.Weight,
      Degree: n.Degree,
      Radius: Math.max(MIN_NODE_RADIUS, Math.min(MAX_NODE_RADIUS, MIN_NODE_RADIUS + (n.Weight ?? n.Degree) * 1.4)),
      x: n.X,
      y: n.Y,
    }));
  }

  private buildSimLinks(edges: readonly PositionedGraphEdge[], nodes: readonly SimNode[]): SimLink[] {
    const nodeById = new Map(nodes.map((n) => [n.ID, n]));
    const out: SimLink[] = [];
    for (const e of edges) {
      const src = nodeById.get(e.SourceID);
      const tgt = nodeById.get(e.TargetID);
      if (!src || !tgt) continue;
      out.push({
        ID: e.ID,
        SourceID: e.SourceID,
        TargetID: e.TargetID,
        Label: e.Label,
        Directed: e.Directed !== false,
        source: src,
        target: tgt,
      });
    }
    return out;
  }

  private runForceWarmup(nodes: SimNode[], links: SimLink[]): void {
    this.stopSimulation();
    const sim = d3
      .forceSimulation<SimNode>(nodes)
      .force(
        'link',
        d3
          .forceLink<SimNode, SimLink>(links)
          .id((d) => d.ID)
          .distance(FORCE_LINK_DISTANCE),
      )
      .force('charge', d3.forceManyBody<SimNode>().strength(FORCE_CHARGE_STRENGTH))
      .force('center', d3.forceCenter(CANVAS_W / 2, CANVAS_H / 2))
        .force('x', d3.forceX(CANVAS_W / 2).strength(0.14))
        .force('y', d3.forceY(CANVAS_H / 2).strength(0.14))
      .force('collide', d3.forceCollide<SimNode>((d) => d.Radius + FORCE_COLLIDE_PADDING))
      .stop();

    sim.tick(FORCE_WARMUP_TICKS);
    this.simulation = sim;
  }

  private stopSimulation(): void {
    if (this.simulation) {
      this.simulation.stop();
      this.simulation = null;
    }
  }

  private rebuildLayoutResult(
    base: GraphLayoutResult,
    simNodes: readonly SimNode[],
    simLinks: readonly SimLink[],
  ): GraphLayoutResult {
    const nodeMap = new Map(simNodes.map((n) => [n.ID, n]));
    const positionedNodes: PositionedGraphNode[] = simNodes.map((n) => ({
      ID: n.ID,
      Label: n.Label,
      Category: n.Category,
      Weight: n.Weight,
      X: n.x,
      Y: n.y,
      Degree: n.Degree,
    }));
    const positionedEdges: PositionedGraphEdge[] = simLinks.map((l) => {
      const s = nodeMap.get(l.SourceID);
      const t = nodeMap.get(l.TargetID);
      return {
        ID: l.ID,
        SourceID: l.SourceID,
        TargetID: l.TargetID,
        Label: l.Label,
        Directed: l.Directed,
        X1: s?.x ?? 0,
        Y1: s?.y ?? 0,
        X2: t?.x ?? 0,
        Y2: t?.y ?? 0,
      };
    });
    const bounds = this.computeNodeBounds(simNodes);
    return {
      ...base,
      Nodes: positionedNodes,
      Edges: positionedEdges,
      Bounds: bounds,
    };
  }

  private computeNodeBounds(nodes: readonly SimNode[]): { MinX: number; MinY: number; MaxX: number; MaxY: number } {
    if (nodes.length === 0) return { MinX: 0, MinY: 0, MaxX: CANVAS_W, MaxY: CANVAS_H };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      if (n.x - n.Radius < minX) minX = n.x - n.Radius;
      if (n.y - n.Radius < minY) minY = n.y - n.Radius;
      if (n.x + n.Radius > maxX) maxX = n.x + n.Radius;
      if (n.y + n.Radius + 24 > maxY) maxY = n.y + n.Radius + 24;
    }
    return { MinX: minX, MinY: minY, MaxX: maxX, MaxY: maxY };
  }

  private applyFitTransform(): void {
    if (this.simNodes.length === 0 || !this.zoomLayerSelection) return;
    const bounds = this.computeNodeBounds(this.simNodes);
    const graphW = Math.max(1, bounds.MaxX - bounds.MinX);
    const graphH = Math.max(1, bounds.MaxY - bounds.MinY);
    const availW = Math.max(120, CANVAS_W - FIT_PADDING_PX * 2);
    const availH = Math.max(120, CANVAS_H - FIT_PADDING_PX * 2);
    const scale = Math.max(MIN_ZOOM_SCALE, Math.min(1.15, Math.min(availW / graphW, availH / graphH)));
    const cx = (bounds.MinX + bounds.MaxX) / 2;
    const cy = (bounds.MinY + bounds.MaxY) / 2;
    const tx = CANVAS_W / 2 - cx * scale;
    const ty = CANVAS_H / 2 - cy * scale;
    this.applyTransform(d3.zoomIdentity.translate(tx, ty).scale(scale));
  }

  private scaleCanvasBy(factor: number): void {
    const nextK = Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, this.currentTransform.k * factor));
    const ratio = nextK / this.currentTransform.k;
    const tx = CANVAS_W / 2 - (CANVAS_W / 2 - this.currentTransform.x) * ratio;
    const ty = CANVAS_H / 2 - (CANVAS_H / 2 - this.currentTransform.y) * ratio;
    this.applyTransform(d3.zoomIdentity.translate(tx, ty).scale(nextK));
  }

  private applyTransform(transform: d3.ZoomTransform): void {
    this.currentTransform = transform;
    if (this.zoomLayerSelection) {
      this.zoomLayerSelection.attr('transform', transform.toString());
    }
    if (this.svgSelection && this.zoomBehavior) {
      this.svgSelection.property('__zoom', transform);
    }
  }

  private resolveLinkEnd(end: string | number | SimNode): SimNode {
    if (typeof end === 'object' && end !== null) return end;
    return this.simNodes.find((n) => IdsEqual(n.ID, String(end))) ?? { ID: '', Label: '', Degree: 0, Radius: MIN_NODE_RADIUS, x: 0, y: 0 };
  }

  private computeArrowEndpoint(link: SimLink): { x: number; y: number } {
    const src = this.resolveLinkEnd(link.source);
    const tgt = this.resolveLinkEnd(link.target);
    const dx = tgt.x - src.x;
    const dy = tgt.y - src.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return { x: tgt.x, y: tgt.y };
    const inset = link.Directed ? tgt.Radius + 4 : tgt.Radius;
    return {
      x: tgt.x - (dx / dist) * inset,
      y: tgt.y - (dy / dist) * inset,
    };
  }

  private buildAdjacencyMap(links: readonly SimLink[]): Map<string, Set<string>> {
    const adj = new Map<string, Set<string>>();
    for (const l of links) {
      let sSet = adj.get(l.SourceID);
      if (!sSet) { sSet = new Set(); adj.set(l.SourceID, sSet); }
      sSet.add(l.TargetID);

      let tSet = adj.get(l.TargetID);
      if (!tSet) { tSet = new Set(); adj.set(l.TargetID, tSet); }
      tSet.add(l.SourceID);
    }
    return adj;
  }

  private applyNeighborHighlight(
    hoveredId: string,
    adjacency: ReadonlyMap<string, Set<string>>,
    nodeGroups: d3.Selection<SVGGElement, SimNode, SVGGElement, unknown>,
    edgeLines: d3.Selection<SVGLineElement, SimLink, SVGGElement, unknown>,
    edgeLabels: d3.Selection<SVGTextElement, SimLink, SVGGElement, unknown> | null,
  ): void {
    const neighbors = adjacency.get(hoveredId) ?? new Set<string>();
    nodeGroups
      .classed('is-highlighted', (d) => IdsEqual(d.ID, hoveredId) || neighbors.has(d.ID))
      .classed('is-dimmed', (d) => !IdsEqual(d.ID, hoveredId) && !neighbors.has(d.ID));

    edgeLines
      .classed('is-highlighted', (d) => d.SourceID === hoveredId || d.TargetID === hoveredId)
      .classed('is-dimmed', (d) => d.SourceID !== hoveredId && d.TargetID !== hoveredId)
      .attr('marker-end', (d) => {
        if (!d.Directed) return null;
        return d.SourceID === hoveredId || d.TargetID === hoveredId
          ? 'url(#mj-graph-arrow-highlight)'
          : 'url(#mj-graph-arrow-default)';
      });

    if (edgeLabels) {
      edgeLabels
        .classed('is-highlighted', (d) => d.SourceID === hoveredId || d.TargetID === hoveredId)
        .classed('is-dimmed', (d) => d.SourceID !== hoveredId && d.TargetID !== hoveredId);
    }
  }

  private clearNeighborHighlight(
    nodeGroups: d3.Selection<SVGGElement, SimNode, SVGGElement, unknown>,
    edgeLines: d3.Selection<SVGLineElement, SimLink, SVGGElement, unknown>,
    edgeLabels: d3.Selection<SVGTextElement, SimLink, SVGGElement, unknown> | null,
  ): void {
    nodeGroups.classed('is-highlighted', false).classed('is-dimmed', false);
    edgeLines
      .classed('is-highlighted', false)
      .classed('is-dimmed', false)
      .attr('marker-end', (d) => (d.Directed ? 'url(#mj-graph-arrow-default)' : null));
    if (edgeLabels) {
      edgeLabels.classed('is-highlighted', false).classed('is-dimmed', false);
    }
  }

  private applySearchHighlight(): void {
    if (!this.zoomLayerSelection) return;
    const q = this.searchQuery.trim().toLowerCase();
    this.zoomLayerSelection
      .selectAll<SVGGElement, SimNode>('.mj-node-group')
      .classed('is-search-match', (d) => Boolean(q) && (d.Label.toLowerCase().includes(q) || d.ID.toLowerCase().includes(q)))
      .classed('is-dimmed', (d) => Boolean(q) && !d.Label.toLowerCase().includes(q) && !d.ID.toLowerCase().includes(q));
  }

  private syncSelectedClasses(): void {
    if (!this.zoomLayerSelection) return;
    this.zoomLayerSelection
      .selectAll<SVGGElement, SimNode>('.mj-node-group')
      .classed('is-selected', (d) => this.IsKeySelected(d.ID))
      .attr('aria-pressed', (d) => String(this.IsKeySelected(d.ID)));
    this.zoomLayerSelection
      .selectAll<SVGLineElement, SimLink>('.mj-edge-path')
      .classed('is-selected', (d) => Boolean(this.selectedEdgeId && IdsEqual(this.selectedEdgeId, d.ID)))
      .classed('is-highlighted', (d) => Boolean(this.selectedEdgeId && IdsEqual(this.selectedEdgeId, d.ID)))
      .attr('aria-pressed', (d) => String(Boolean(this.selectedEdgeId && IdsEqual(this.selectedEdgeId, d.ID))));
  }

  private showNodeTooltip(node: SimNode, ev?: MouseEvent): void {
    this.cancelTooltipHide();
    if (!this.tooltipEl) return;
    const doc = this.tooltipEl.ownerDocument;
    this.tooltipEl.textContent = '';
    this.tooltipEl.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-graph-tooltip-title' }, node.Label));
    const parts: string[] = [`${node.Degree} connection${node.Degree === 1 ? '' : 's'}`];
    if (node.Category) parts.unshift(node.Category);
    this.tooltipEl.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-graph-tooltip-meta' }, parts.join(' • ')));
    this.tooltipEl.classList.add('visible');
    this.tooltipEl.setAttribute('aria-hidden', 'false');
    if (ev) this.positionTooltip(ev);
  }

  private positionTooltip(ev: MouseEvent): void {
    if (!this.tooltipEl || !this.wrapperEl) return;
    const rect = this.wrapperEl.getBoundingClientRect();
    const x = Math.max(8, Math.min((rect.width || CANVAS_W) - 200, ev.clientX - rect.left + 14));
    const y = Math.max(8, Math.min((rect.height || CANVAS_H) - 70, ev.clientY - rect.top - 16));
    this.tooltipEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }

  private cancelTooltipHide(): void {
    if (this.tooltipHideTimer !== null) {
      clearTimeout(this.tooltipHideTimer);
      this.tooltipHideTimer = null;
    }
  }

  private scheduleTooltipHide(): void {
    this.cancelTooltipHide();
    this.tooltipHideTimer = setTimeout(() => {
      this.tooltipHideTimer = null;
      this.hideTooltip();
    }, 120); // Grace window allowing pointer to travel from node into hoverable tooltip (WCAG 1.4.13)
  }

  private hideTooltip(): void {
    this.cancelTooltipHide();
    if (!this.tooltipEl) return;
    this.tooltipEl.classList.remove('visible');
    this.tooltipEl.setAttribute('aria-hidden', 'true');
  }

  private buildCategoryColorMap(categories: readonly string[]): Map<string, string> {
    const map = new Map<string, string>();
    categories.forEach((cat, idx) => {
      map.set(cat, CATEGORY_COLOR_TOKENS[idx % CATEGORY_COLOR_TOKENS.length]!);
    });
    return map;
  }

  private nodeGlyph(label: string): string {
    const parts = label.trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]!.charAt(0)}${parts[1]!.charAt(0)}`.toUpperCase();
    }
    return (label.trim().slice(0, 2) || '•').toUpperCase();
  }

  private truncateLabel(label: string, maxChars: number): string {
    if (label.length <= maxChars) return label;
    return `${label.slice(0, Math.max(1, maxChars - 1))}…`;
  }

  private extractGraph(records: readonly DisplayRecord[]): { Nodes: GraphNodeInput[]; Edges: GraphEdgeInput[] } {
    if (this.explicitNodes && this.explicitEdges) {
      return { Nodes: this.explicitNodes, Edges: this.explicitEdges };
    }
    const sourceField = this.config.sourceField ?? 'SourceID';
    const targetField = this.config.targetField ?? 'TargetID';
    const labelField = this.config.edgeLabelField ?? 'Label';
    const categoryField = this.config.nodeCategoryField ?? 'Category';
    if (this.IsFieldDenied(sourceField) || this.IsFieldDenied(targetField)) {
      return { Nodes: [], Edges: [] };
    }
    const nodeMap = new Map<string, GraphNodeInput>();
    const edges: GraphEdgeInput[] = [];

    records.forEach((rec, i) => {
      const srcVal = this.GetAllowedFieldValue(rec, sourceField);
      const tgtVal = this.GetAllowedFieldValue(rec, targetField);
      const src = srcVal != null ? String(srcVal) : '';
      const tgt = tgtVal != null ? String(tgtVal) : '';
      if (!src || !tgt) return;
      const catVal = categoryField ? this.GetAllowedFieldValue(rec, categoryField) : undefined;
      const catStr = catVal != null && String(catVal).trim() ? String(catVal) : undefined;
      if (!nodeMap.has(src)) nodeMap.set(src, { ID: src, Label: src, Category: catStr });
      if (!nodeMap.has(tgt)) nodeMap.set(tgt, { ID: tgt, Label: tgt, Category: catStr });
      const edgeLabelVal = labelField ? this.GetAllowedFieldValue(rec, labelField) : undefined;
      edges.push({
        ID: ResolveRecordKey(rec, this.keyField, i),
        SourceID: src,
        TargetID: tgt,
        Label: edgeLabelVal != null ? String(edgeLabelVal) : undefined,
        Directed: this.config.directedEdges !== false,
      });
    });

    return { Nodes: Array.from(nodeMap.values()), Edges: edges };
  }
}
