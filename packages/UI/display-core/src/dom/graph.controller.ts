/**
 * Pure L1 Vanilla DOM Graph Controller (`MJGraphController`).
 * Wraps L0 `GraphLayoutEngine` supporting `force`, `circular`, `hierarchy`, and `grid` layouts,
 * N-hop neighborhood focus filtering, category legend filtering, cancelable events,
 * keyboard node navigation, and mandatory screen-reader `<table>` fallback.
 */

import {
  GraphLayoutEngine,
  type GraphEdgeInput,
  type GraphLayoutResult,
  type GraphNodeInput,
} from '../engines/graph-layout.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { GraphLayoutMode, GraphViewConfigSpec } from '../types/display-config.js';
import {
  BuildAccessibleDataTable,
  CreateHtmlElement,
  CreateSvgElement,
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
  AfterGraphFocusChangeEventArgs,
  AfterGraphLayoutChangeEventArgs,
  AfterGraphNodeSelectEventArgs,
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

/** Pure L1 vanilla DOM Graph controller. */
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
  private lastLayout: GraphLayoutResult | null = null;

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

  /** Selects a graph node; cancelable via `BeforeGraphNodeSelect`. */
  public SelectNode(nodeId: string): boolean {
    if (this.destroyed) return false;
    const before = new BeforeGraphNodeSelectEventArgs(this, nodeId);
    if (!this.EmitBefore('BeforeGraphNodeSelect', before)) return false;
    if (this.SelectItems([nodeId])) {
      this.EmitAfter('AfterGraphNodeSelect', new AfterGraphNodeSelectEventArgs(this, nodeId));
    }
    return true;
  }

  /** Toggles visibility of a node category in the legend. */
  public ToggleCategory(category: string): void {
    if (this.hiddenCategories.has(category)) this.hiddenCategories.delete(category);
    else this.hiddenCategories.add(category);
    this.config = { ...this.config, hiddenCategories: Array.from(this.hiddenCategories) };
    if (this.IsMounted) this.Refresh();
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

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const sourceField = this.config.sourceField ?? 'SourceID';
    const targetField = this.config.targetField ?? 'TargetID';
    if (!this.explicitNodes && (this.IsFieldDenied(sourceField) || this.IsFieldDenied(targetField))) {
      const restricted = CreateHtmlElement(doc, 'div', { 'data-mj-graph': 'true' });
      restricted.appendChild(CreateHtmlElement(doc, 'div', { role: 'alert' }, 'Graph relationship fields are restricted.'));
      content.appendChild(restricted);
      return;
    }

    const rawGraph = this.extractGraph(records);
    const categories = Array.from(new Set(rawGraph.Nodes.map((n) => n.Category).filter((c): c is string => Boolean(c))));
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

    const layout = GraphLayoutEngine.ComputeLayout(layoutNodes, layoutEdges, { Mode: this.layoutMode });
    this.lastLayout = layout;

    const wrap = CreateHtmlElement(doc, 'div', {
      'data-mj-graph': 'true',
      'data-layout-mode': this.layoutMode,
    });

    const svg = CreateSvgElement(doc, 'svg', {
      viewBox: '0 0 960 640',
      role: 'img',
      'aria-label': `${this.ariaLabel} (${layout.Nodes.length} nodes, ${layout.Edges.length} edges)`,
    });

    for (const edge of layout.Edges) {
      svg.appendChild(CreateSvgElement(doc, 'line', {
        x1: String(Number(edge.X1.toFixed(1))),
        y1: String(Number(edge.Y1.toFixed(1))),
        x2: String(Number(edge.X2.toFixed(1))),
        y2: String(Number(edge.Y2.toFixed(1))),
        stroke: 'var(--mj-display-graph-edge)',
        'stroke-width': '1.5',
        'data-edge-id': edge.ID,
      }));
    }

    const nodeEls: Array<HTMLElement | SVGElement> = [];
    layout.Nodes.forEach((node, idx) => {
      const g = CreateSvgElement(doc, 'g', {
        transform: `translate(${node.X.toFixed(1)}, ${node.Y.toFixed(1)})`,
        role: 'button',
        'aria-label': `${node.Label} (${node.Degree} connections)`,
        'data-node-id': node.ID,
        'aria-selected': String(this.IsKeySelected(node.ID)),
      });
      g.appendChild(CreateSvgElement(doc, 'circle', {
        r: String(Math.max(10, Math.min(24, 10 + (node.Weight ?? node.Degree) * 1.5))),
        fill: 'var(--mj-display-graph-node-bg)',
        stroke: this.IsKeySelected(node.ID) ? 'var(--mj-display-graph-edge-active)' : 'var(--mj-display-graph-node-border)',
        'stroke-width': '2',
      }));
      g.appendChild(CreateSvgElement(doc, 'text', {
        'text-anchor': 'middle',
        dy: '4',
        fill: 'var(--mj-display-text)',
      }, node.Label));

      this.Listen(g, 'click', () => this.SelectNode(node.ID));
      this.Listen(g, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        if (ke.key === 'ArrowRight' || ke.key === 'ArrowDown') { ke.preventDefault(); MoveRovingFocus(nodeEls, idx, 1); }
        else if (ke.key === 'ArrowLeft' || ke.key === 'ArrowUp') { ke.preventDefault(); MoveRovingFocus(nodeEls, idx, -1); }
        else if (ke.key === 'Enter' || ke.key === ' ') { ke.preventDefault(); this.SelectNode(node.ID); }
      });
      nodeEls.push(g);
      svg.appendChild(g);
    });

    SetRovingTabIndex(nodeEls, 0);
    wrap.appendChild(svg);

    if (categories.length > 0) {
      const legend = CreateHtmlElement(doc, 'div', { role: 'group', 'aria-label': 'Graph categories', 'data-mj-graph-legend': 'true' });
      for (const cat of categories) {
        const btn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          'aria-pressed': String(!this.hiddenCategories.has(cat)),
          'data-category-toggle': cat,
        }, cat);
        this.Listen(btn, 'click', () => this.ToggleCategory(cat));
        legend.appendChild(btn);
      }
      wrap.appendChild(legend);
    }

    wrap.appendChild(
      BuildAccessibleDataTable(
        doc,
        `${this.ariaLabel} graph edges`,
        ['Source', 'Target', 'Label'],
        layout.Edges.map((e) => [e.SourceID, e.TargetID, e.Label ?? '']),
      ),
    );
    content.appendChild(wrap);
  }

  private extractGraph(records: readonly DisplayRecord[]): { Nodes: GraphNodeInput[]; Edges: GraphEdgeInput[] } {
    if (this.explicitNodes && this.explicitEdges) {
      return { Nodes: this.explicitNodes, Edges: this.explicitEdges };
    }
    const sourceField = this.config.sourceField ?? 'SourceID';
    const targetField = this.config.targetField ?? 'TargetID';
    const labelField = this.config.edgeLabelField ?? 'Label';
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
      if (!nodeMap.has(src)) nodeMap.set(src, { ID: src, Label: src });
      if (!nodeMap.has(tgt)) nodeMap.set(tgt, { ID: tgt, Label: tgt });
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
