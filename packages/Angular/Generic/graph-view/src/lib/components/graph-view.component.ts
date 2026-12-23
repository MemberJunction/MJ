import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EmbeddedViewRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    TemplateRef,
    ViewChild,
    ViewContainerRef,
    inject,
} from '@angular/core';
import type {
    GraphEdgeInput,
    GraphLayoutMode as L1GraphLayoutMode,
    GraphNodeInput,
    GraphViewConfigSpec,
} from '@memberjunction/display-core';
import {
    MJGraphController,
    type AfterGraphFocusChangeEventArgs,
    type AfterGraphLayoutChangeEventArgs,
    type AfterGraphNodeSelectEventArgs,
    type BeforeGraphFocusChangeEventArgs,
    type BeforeGraphLayoutChangeEventArgs,
    type BeforeGraphNodeSelectEventArgs,
    type DisplaySlotHooks,
} from '@memberjunction/display-core/dom';
import {
    GraphCategoryConfig,
    GraphEdge,
    GraphGroundingItem,
    GraphLayoutMode,
    GraphNode,
    GraphNodeTemplateContext,
    GraphPhysicsConfig,
    GraphViewState,
} from '../models/graph-models';
import {
    BeforeCategoryFilterEventArgs,
    BeforeEdgeSelectEventArgs,
    BeforeHopExpandEventArgs,
    BeforeLayoutChangeEventArgs,
    BeforeNodeActionEventArgs,
    BeforeNodeNavigateEventArgs,
    BeforeNodeSelectEventArgs,
    EdgeSelectedEventArgs,
    GraphNodeActionKind,
    HopExpandedEventArgs,
    LayoutChangedEventArgs,
    NodeActionEventArgs,
    NodeNavigatedEventArgs,
    NodeSelectedEventArgs,
    ViewportTransformEventArgs,
} from '../events/graph-events';
import { GraphIdsEqual, NormalizeGraphId } from '../utils/graph-id.util';

const DEFAULT_PHYSICS_REPULSION = -400; // Default node repulsion force
const DEFAULT_PHYSICS_LINK_DISTANCE = 140; // Default ideal spring link distance
const DEFAULT_PHYSICS_GRAVITY = 0.08; // Default centering gravity strength
const DEFAULT_PHYSICS_DAMPING = 0.85; // Default velocity damping coefficient
const DEFAULT_PHYSICS_WARMUP_TICKS = 300; // Default max simulation iterations
const ZOOM_STEP_FACTOR = 1.25; // Multiplicative step for ZoomIn / ZoomOut
const MIN_SCALE = 0.25; // Minimum viewport zoom scale
const MAX_SCALE = 4.0; // Maximum viewport zoom scale
const DEFAULT_MAX_HOP_DISTANCE = 2; // Default neighborhood expansion depth

export const DEFAULT_GRAPH_CATEGORIES: GraphCategoryConfig[] = [
    { Category: 'person', Label: 'Person', Color: 'var(--mj-status-success)', IconClass: 'fa-solid fa-user' },
    { Category: 'organization', Label: 'Organization', Color: 'var(--mj-status-info)', IconClass: 'fa-solid fa-building' },
    { Category: 'committee', Label: 'Committee', Color: 'var(--mj-brand-primary)', IconClass: 'fa-solid fa-landmark' },
    { Category: 'account', Label: 'Holding / Account', Color: 'var(--mj-status-warning)', IconClass: 'fa-solid fa-building-flag' },
    { Category: 'asset', Label: 'Asset', Color: 'var(--mj-status-error)', IconClass: 'fa-solid fa-gem' },
    { Category: 'group', Label: 'Group', Color: 'var(--mj-status-info)', IconClass: 'fa-solid fa-users' },
    { Category: 'custom', Label: 'Custom', Color: 'var(--mj-text-muted)', IconClass: 'fa-solid fa-circle-nodes' },
];

/**
 * Pure L1A thin Angular containment shell over `@memberjunction/display-core/dom`
 * `MJGraphController`. Zero recreated SVG/DOM or duplicated CSS — all D3 force/circular/
 * hierarchy/grid layout rendering, draggable nodes, pan/zoom toolbar, search, directional
 * arrowheads, category legend filtering, hover tooltips, and WCAG 2.1 AA sr-only table
 * come directly from `MJGraphController` and `@memberjunction/display-core/display-widgets.css`.
 */
@Component({
    selector: 'mj-graph-view',
    standalone: true,
    template: `<div #l1Host class="mj-ng-l1-host"></div>`,
    styles: [
        `
            :host {
                display: flex;
                flex-direction: column;
                width: 100%;
                height: 100%;
                min-width: 0;
                min-height: 0;
            }
            .mj-ng-l1-host {
                flex: 1 1 auto;
                display: flex;
                flex-direction: column;
                width: 100%;
                height: 100%;
                min-width: 0;
                min-height: 0;
            }
        `,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GraphViewComponent implements AfterViewInit, OnDestroy {
    private static nextInstanceId = 0;

    private readonly cdr = inject(ChangeDetectorRef);
    private readonly vcr = inject(ViewContainerRef);

    @ViewChild('l1Host', { static: true })
    private l1Host?: ElementRef<HTMLDivElement>;

    // ---- Inputs (setter pattern, zero ngOnChanges) ----
    private _title: string = 'Network Graph';
    @Input()
    public get Title(): string {
        return this._title;
    }
    public set Title(value: string) {
        this._title = value || 'Network Graph';
        this.syncControllerConfig();
    }

    private _nodes: GraphNode[] = [];
    @Input()
    public get Nodes(): GraphNode[] {
        return this._nodes;
    }
    public set Nodes(value: GraphNode[]) {
        this._nodes = value ?? [];
        this.rebuildLookups();
        this.applyLocalFilterState();
        if (this.mounted) {
            this.remountController();
        }
    }

    private _edges: GraphEdge[] = [];
    @Input()
    public get Edges(): GraphEdge[] {
        return this._edges;
    }
    public set Edges(value: GraphEdge[]) {
        this._edges = value ?? [];
        this.applyLocalFilterState();
        if (this.mounted) {
            this.remountController();
        }
    }

    private _categories: GraphCategoryConfig[] = DEFAULT_GRAPH_CATEGORIES;
    @Input()
    public get Categories(): GraphCategoryConfig[] {
        return this._categories;
    }
    public set Categories(value: GraphCategoryConfig[]) {
        this._categories = value ?? DEFAULT_GRAPH_CATEGORIES;
    }

    private _config?: Partial<GraphViewConfigSpec>;
    @Input()
    public get Config(): Partial<GraphViewConfigSpec> | undefined {
        return this._config;
    }
    public set Config(value: Partial<GraphViewConfigSpec> | undefined) {
        this._config = value;
        if (value?.layoutMode) {
            this._layoutMode = value.layoutMode;
        }
        this.syncControllerConfig();
    }

    private _layoutMode: GraphLayoutMode = 'force';
    @Input()
    public get LayoutMode(): GraphLayoutMode {
        return this._layoutMode;
    }
    public set LayoutMode(value: GraphLayoutMode) {
        if (this._layoutMode !== value) {
            this._layoutMode = value ?? 'force';
            this.syncControllerConfig();
        }
    }

    private _maxHopDistance: number = DEFAULT_MAX_HOP_DISTANCE;
    @Input()
    public get MaxHopDistance(): number {
        return this._maxHopDistance;
    }
    public set MaxHopDistance(value: number) {
        this._maxHopDistance = value ?? DEFAULT_MAX_HOP_DISTANCE;
        this.syncControllerConfig();
    }

    private _selectedNodeId?: string;
    @Input()
    public get SelectedNodeId(): string | undefined {
        return this._selectedNodeId;
    }
    public set SelectedNodeId(value: string | undefined) {
        this._selectedNodeId = value;
        this.SelectedNode = value ? (this.findNodeById(value) ?? null) : null;
        if (this.controller && !this.controller.IsDestroyed) {
            if (value) {
                this.controller.SelectItems([value]);
            } else {
                this.controller.ClearSelection();
            }
        }
    }

    private _focalNodeId?: string;
    @Input()
    public get FocalNodeId(): string | undefined {
        return this._focalNodeId;
    }
    public set FocalNodeId(value: string | undefined) {
        this._focalNodeId = value;
        if (value !== undefined) {
            this.NeighborhoodFocusNodeId = value || null;
            this.syncControllerConfig();
        }
    }

    private _activeCategoryFilter: string | null = null;
    @Input()
    public get ActiveCategoryFilter(): string | null {
        return this._activeCategoryFilter;
    }
    public set ActiveCategoryFilter(value: string | null) {
        if (this._activeCategoryFilter !== value) {
            this._activeCategoryFilter = value ?? null;
            this.applyLocalFilterState();
            this.syncControllerConfig();
        }
    }

    @Input() public AutoOpenInspector: boolean = false;
    @Input() public CanApproveNodes: boolean = false;
    @Input() public ShowToolbar: boolean = true;
    @Input() public ShowLegend: boolean = true;
    @Input() public ShowInspector: boolean = true;
    @Input() public InspectorCustomTemplate?: TemplateRef<{ $implicit: GraphNode }>;
    @Input() public ToolbarActionsTemplate?: TemplateRef<void>;
    @Input() public EmptyStateTemplate?: TemplateRef<void>;
    @Input() public NodeTooltipTemplate?: TemplateRef<GraphNodeTemplateContext>;

    private _ariaLabel?: string;
    
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.syncControllerConfig();
  }

  @Input()
  public get Summary(): string | undefined {
    return this._summary;
  }
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.syncControllerConfig();
  }

  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    this._hideTableToggle = Boolean(value);
    this.syncControllerConfig();
  }

  @Input()
    public get AriaLabel(): string | undefined {
        return this._ariaLabel;
    }
    public set AriaLabel(value: string | undefined) {
        this._ariaLabel = value;
        this.syncControllerConfig();
    }

    private _keyboardNavigation: boolean = true;
    @Input()
    public get KeyboardNavigation(): boolean {
        return this._keyboardNavigation;
    }
    public set KeyboardNavigation(value: boolean) {
        this._keyboardNavigation = Boolean(value);
        this.syncControllerConfig();
    }

    @Input() public Searchable: boolean = true;
    @Input() public AutoFitOnLoad: boolean = true;
    @Input() public Physics: GraphPhysicsConfig = {
        Repulsion: DEFAULT_PHYSICS_REPULSION,
        LinkDistance: DEFAULT_PHYSICS_LINK_DISTANCE,
        Gravity: DEFAULT_PHYSICS_GRAVITY,
        Damping: DEFAULT_PHYSICS_DAMPING,
        MaxIterations: DEFAULT_PHYSICS_WARMUP_TICKS,
    };

    // ---- Outputs ----
    @Output() public BeforeNodeSelect = new EventEmitter<BeforeNodeSelectEventArgs>();
    @Output() public NodeSelected = new EventEmitter<NodeSelectedEventArgs>();

    @Output() public BeforeEdgeSelect = new EventEmitter<BeforeEdgeSelectEventArgs>();
    @Output() public EdgeSelected = new EventEmitter<EdgeSelectedEventArgs>();

    @Output() public BeforeHopExpand = new EventEmitter<BeforeHopExpandEventArgs>();
    @Output() public HopExpanded = new EventEmitter<HopExpandedEventArgs>();

    @Output() public BeforeLayoutChange = new EventEmitter<BeforeLayoutChangeEventArgs>();
    @Output() public LayoutChanged = new EventEmitter<LayoutChangedEventArgs>();

    @Output() public BeforeNodeNavigate = new EventEmitter<BeforeNodeNavigateEventArgs>();
    @Output() public NodeNavigated = new EventEmitter<NodeNavigatedEventArgs>();

    @Output() public BeforeNodeAction = new EventEmitter<BeforeNodeActionEventArgs>();
    @Output() public NodeAction = new EventEmitter<NodeActionEventArgs>();

    @Output() public CategoryFilterChanged = new EventEmitter<string | null>();
    @Output() public BeforeCategoryFilter = new EventEmitter<BeforeCategoryFilterEventArgs<GraphViewComponent>>();

    @Output() public ViewportTransform = new EventEmitter<ViewportTransformEventArgs>();

    // ---- Public State ----
    public FilteredNodes: GraphNode[] = [];
    public SelectedNode: GraphNode | null = null;
    public SelectedEdge: GraphEdge | null = null;
    public HoveredNode: GraphNode | null = null;
    public SearchQuery: string = '';
    public NeighborhoodFocusNodeId: string | null = null;
    public NeighborhoodMaxHops: number | null = null;
    public ConnectedComponentCount: number = 0;
    public HasCycles: boolean = false;
    public LiveAnnouncement: string = '';
    public readonly KeyboardHelpId = `mj-graph-help-${++GraphViewComponent.nextInstanceId}`;
    public Scale: number = 1.0;
    public PanX: number = 0;
    public PanY: number = 0;

    private controller: MJGraphController | null = null;
    private slotViews = new Map<string, EmbeddedViewRef<unknown>>();
    private nodeByNormalizedId = new Map<string, GraphNode>();
    private mounted: boolean = false;

    /** Underlying pure L1 `MJGraphController` instance once mounted. */
    public get Controller(): MJGraphController | null {
        return this.controller;
    }

    public ngAfterViewInit(): void {
        this.mounted = true;
        this.mountController();
    }

    public ngOnDestroy(): void {
        this.mounted = false;
        this.destroyAllSlotViews();
        if (this.controller) {
            this.controller.Destroy();
            this.controller = null;
        }
    }

    // ---- Imperative Public API ----

    public ZoomIn(): void {
        this.Scale = Math.min(MAX_SCALE, this.Scale * ZOOM_STEP_FACTOR);
        this.controller?.ZoomIn();
        this.emitViewportTransform();
    }

    public ZoomOut(): void {
        this.Scale = Math.max(MIN_SCALE, this.Scale / ZOOM_STEP_FACTOR);
        this.controller?.ZoomOut();
        this.emitViewportTransform();
    }

    public FitToView(): void {
        this.controller?.FitToView();
        this.emitViewportTransform();
    }

    public AutoFitToView(_padding: number = 40): void {
        this.FitToView();
    }

    public ResetViewport(): void {
        this.Scale = 1.0;
        this.PanX = 0;
        this.PanY = 0;
        this.controller?.ResetViewport();
        this.emitViewportTransform();
    }

    public Refresh(): void {
        this.applyLocalFilterState();
        this.controller?.Refresh();
        this.syncFromControllerLayout();
        this.cdr.markForCheck();
    }

    public Rearrange(): void {
        this.remountController();
    }

    public SetLayoutMode(mode: GraphLayoutMode): void {
        if (this.controller && !this.controller.IsDestroyed) {
            this.controller.SetLayoutMode(this.toL1LayoutMode(mode));
            return;
        }
        const before = new BeforeLayoutChangeEventArgs(mode, this._layoutMode, this);
        this.BeforeLayoutChange.emit(before);
        if (before.Cancel) return;
        const prev = this._layoutMode;
        this._layoutMode = mode;
        this.LayoutChanged.emit(new LayoutChangedEventArgs(mode, prev, this));
    }

    public SelectNode(id: string): void {
        const node = this.findNodeById(id);
        if (!node) return;
        if (this.controller && !this.controller.IsDestroyed) {
            this.controller.SelectNode(node.ID);
            return;
        }
        this.selectNodeDirect(node);
    }

    public ClearSelection(): void {
        this.SelectedNode = null;
        this._selectedNodeId = undefined;
        this.SelectedEdge = null;
        this.controller?.ClearSelection();
        this.cdr.markForCheck();
    }

    public SearchNodes(query: string): void {
        this.SearchQuery = query ?? '';
        this.applyLocalFilterState();
        const searchInput = this.l1Host?.nativeElement?.querySelector<HTMLInputElement>('input.mj-graph-search');
        if (searchInput) {
            searchInput.value = this.SearchQuery;
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        this.cdr.markForCheck();
    }

    public FilterByNeighborhood(nodeId: string, maxHops: number = this._maxHopDistance): void {
        if (this.controller && !this.controller.IsDestroyed) {
            this.controller.SetFocusNode(nodeId, maxHops);
            return;
        }
        this.NeighborhoodFocusNodeId = nodeId;
        this.NeighborhoodMaxHops = maxHops;
        this.applyLocalFilterState();
    }

    public ClearNeighborhoodFilter(): void {
        this.NeighborhoodFocusNodeId = null;
        this.NeighborhoodMaxHops = null;
        if (this.controller && !this.controller.IsDestroyed) {
            this.controller.SetFocusNode(null, this._maxHopDistance);
        }
        this.applyLocalFilterState();
    }

    public ExpandHops(nodeId: string, depth: number): void {
        this.FilterByNeighborhood(nodeId, depth);
    }

    public ToggleCategoryFilter(category: string | null): void {
        const next = category && this._activeCategoryFilter?.toLowerCase() === category.toLowerCase() ? null : category;
        const before = new BeforeCategoryFilterEventArgs<GraphViewComponent>(next, this._activeCategoryFilter, this);
        this.BeforeCategoryFilter.emit(before);
        if (before.Cancel) return;
        this._activeCategoryFilter = next;
        this.applyLocalFilterState();
        this.syncControllerConfig();
        this.CategoryFilterChanged.emit(next);
        this.cdr.markForCheck();
    }

    public IsCategoryFilterActive(category: string): boolean {
        return this._activeCategoryFilter !== null && this._activeCategoryFilter.toLowerCase() === category.toLowerCase();
    }

    public ApplyFilters(): void {
        this.applyLocalFilterState();
        this.syncControllerConfig();
        this.cdr.markForCheck();
    }

    public GetState(): GraphViewState {
        return {
            LayoutMode: this._layoutMode,
            ActiveCategoryFilter: this._activeCategoryFilter,
            SearchQuery: this.SearchQuery,
            SelectedNodeId: this.SelectedNode?.ID ?? null,
            NeighborhoodFocusNodeId: this.NeighborhoodFocusNodeId,
            NeighborhoodMaxHops: this.NeighborhoodMaxHops,
            Viewport: { Scale: this.Scale, PanX: this.PanX, PanY: this.PanY },
        };
    }

    public ApplyState(state: Partial<GraphViewState>): void {
        if (state.LayoutMode !== undefined) {
            this._layoutMode = state.LayoutMode;
        }
        if (state.ActiveCategoryFilter !== undefined) {
            this._activeCategoryFilter = state.ActiveCategoryFilter;
        }
        if (state.SearchQuery !== undefined) {
            this.SearchQuery = state.SearchQuery;
        }
        if (state.NeighborhoodFocusNodeId !== undefined) {
            this.NeighborhoodFocusNodeId = state.NeighborhoodFocusNodeId;
            if (state.NeighborhoodFocusNodeId === null) {
                this.NeighborhoodMaxHops = null;
            }
        }
        if (state.NeighborhoodMaxHops !== undefined) {
            this.NeighborhoodMaxHops = state.NeighborhoodMaxHops;
        }
        if (state.SelectedNodeId !== undefined) {
            this.SelectedNodeId = state.SelectedNodeId ?? undefined;
        }
        if (state.Viewport) {
            this.Scale = state.Viewport.Scale;
            this.PanX = state.Viewport.PanX;
            this.PanY = state.Viewport.PanY;
        }
        this.applyLocalFilterState();
        this.syncControllerConfig();
        this.cdr.markForCheck();
    }

    public Export(format: 'json' | 'csv'): string {
        if (this.controller && !this.controller.IsDestroyed) {
            return this.controller.Export(format);
        }
        if (format === 'json') {
            return JSON.stringify({ Nodes: this.FilteredNodes, Edges: this.VisibleEdges }, null, 2);
        }
        const header = 'ID,Label,Category';
        const rows = this.FilteredNodes.map((n) => `${n.ID},"${n.Label.replace(/"/g, '""')}",${n.Category ?? ''}`);
        return [header, ...rows].join('\n');
    }

    // ---- Interaction & Navigation Helpers ----

    public OnNodeClick(node: GraphNode, _event?: MouseEvent): void {
        this.SelectNode(node.ID);
    }

    public OnEdgeClick(edge: GraphEdge, _event?: MouseEvent): void {
        const src = this.findNodeById(edge.SourceID) ?? null;
        const tgt = this.findNodeById(edge.TargetID) ?? null;
        const before = new BeforeEdgeSelectEventArgs(edge, src, tgt, this);
        this.BeforeEdgeSelect.emit(before);
        if (before.Cancel) return;
        this.SelectedEdge = edge;
        this.EdgeSelected.emit(new EdgeSelectedEventArgs(edge, src, tgt, this));
        this.cdr.markForCheck();
    }

    public OnNodeMouseEnter(node: GraphNode, _event?: MouseEvent): void {
        this.HoveredNode = node;
    }

    public OnNodeMouseLeave(): void {
        this.HoveredNode = null;
    }

    public NavigateToEntity(node: GraphNode): void {
        const entityName = typeof node.Data?.['EntityName'] === 'string' ? node.Data['EntityName'] : undefined;
        const recordId = typeof node.Data?.['RecordID'] === 'string' ? node.Data['RecordID'] : node.ID;
        const before = new BeforeNodeNavigateEventArgs(node, entityName, recordId, this);
        this.BeforeNodeNavigate.emit(before);
        if (before.Cancel) return;
        this.NodeNavigated.emit(new NodeNavigatedEventArgs(node, entityName, recordId, this));
    }

    public NavigateToGrounding(node: GraphNode, grounding: GraphGroundingItem): void {
        const before = new BeforeNodeNavigateEventArgs(node, grounding.TargetEntityName, grounding.TargetRecordID, this);
        this.BeforeNodeNavigate.emit(before);
        if (before.Cancel) return;
        this.NodeNavigated.emit(new NodeNavigatedEventArgs(node, grounding.TargetEntityName, grounding.TargetRecordID, this));
    }

    public TriggerNodeAction(
        node: GraphNode,
        action: GraphNodeActionKind,
        payload?: Record<string, unknown>,
    ): void {
        const before = new BeforeNodeActionEventArgs(node, action, payload, this);
        this.BeforeNodeAction.emit(before);
        if (before.Cancel) return;
        this.NodeAction.emit(new NodeActionEventArgs(node, action, payload, this));
    }

    // ---- Read-Only Query Helpers ----

    public get VisibleEdges(): GraphEdge[] {
        const visibleIds = new Set(this.FilteredNodes.map((n) => NormalizeGraphId(n.ID)));
        return this._edges.filter(
            (e) => visibleIds.has(NormalizeGraphId(e.SourceID)) && visibleIds.has(NormalizeGraphId(e.TargetID)),
        );
    }

    public get ConflictCount(): number {
        return this._nodes.reduce((sum, n) => sum + (n.Conflicts?.length ?? 0), 0);
    }

    public get ProposedCount(): number {
        return this._nodes.filter((n) => n.Status === 'Proposed' || n.Status === 'Draft').length;
    }

    public GetNodeX(id: string): number {
        const pos = this.controller?.Layout?.Nodes.find((n) => GraphIdsEqual(n.ID, id));
        if (pos) return pos.X;
        const node = this.findNodeById(id);
        return node?.X ?? node?.x ?? 0;
    }

    public GetNodeY(id: string): number {
        const pos = this.controller?.Layout?.Nodes.find((n) => GraphIdsEqual(n.ID, id));
        if (pos) return pos.Y;
        const node = this.findNodeById(id);
        return node?.Y ?? node?.y ?? 0;
    }

    public GetCategoryConfig(category?: string): GraphCategoryConfig {
        const key = (category ?? 'custom').toLowerCase();
        return (
            this._categories.find((c) => c.Category.toLowerCase() === key) ??
            DEFAULT_GRAPH_CATEGORIES.find((c) => c.Category.toLowerCase() === key) ??
            DEFAULT_GRAPH_CATEGORIES[DEFAULT_GRAPH_CATEGORIES.length - 1]
        );
    }

    public get ActiveCategories(): GraphCategoryConfig[] {
        const present = new Set(this._nodes.map((n) => (n.Category ?? 'custom').toLowerCase()));
        return this._categories.filter((c) => present.has(c.Category.toLowerCase()));
    }

    public GetCategoryLabel(category?: string): string {
        return this.GetCategoryConfig(category).Label;
    }

    public GetNodeColor(node: GraphNode): string {
        return node.Color ?? this.GetCategoryConfig(node.Category).Color;
    }

    public GetNodeIcon(node: GraphNode): string {
        return node.IconClass ?? this.GetCategoryConfig(node.Category).IconClass ?? 'fa-solid fa-circle-nodes';
    }

    public GetNodeEdgeCount(id: string): number {
        return this._edges.filter((e) => GraphIdsEqual(e.SourceID, id) || GraphIdsEqual(e.TargetID, id)).length;
    }

    public IsNodeSelected(node: GraphNode): boolean {
        return this.SelectedNode !== null && GraphIdsEqual(this.SelectedNode.ID, node.ID);
    }

    public IsFocalNode(node: GraphNode): boolean {
        const focal = this.NeighborhoodFocusNodeId ?? this._focalNodeId;
        return focal != null && GraphIdsEqual(focal, node.ID);
    }

    // ---- Pure L1 Containment Wiring ----

    private mountController(): void {
        const hostEl = this.l1Host?.nativeElement;
        if (!hostEl) return;

        this.rebuildLookups();
        this.applyLocalFilterState();

        const ctrl = new MJGraphController({
            Container: hostEl,
            Nodes: this.toL1Nodes(),
            Edges: this.toL1Edges(),
            Config: this.buildL1Config(),
            AriaLabel: this._ariaLabel || this._title,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
            KeyboardNavigation: this._keyboardNavigation,
            Slots: this.buildSlotHooks(),
        });
        this.controller = ctrl;

        ctrl.On('BeforeGraphNodeSelect', (l1Args: BeforeGraphNodeSelectEventArgs) => {
            const node = this.findNodeById(l1Args.NodeId);
            if (!node) return;
            const before = new BeforeNodeSelectEventArgs(node, this.SelectedNode, this);
            this.BeforeNodeSelect.emit(before);
            if (before.Cancel) {
                l1Args.Cancel = true;
                l1Args.CancelReason = before.CancelReason;
            }
        });

        ctrl.On('AfterGraphNodeSelect', (l1Args: AfterGraphNodeSelectEventArgs) => {
            const node = this.findNodeById(l1Args.NodeId);
            if (!node) return;
            const prev = this.SelectedNode;
            this.SelectedNode = node;
            this._selectedNodeId = node.ID;
            this.NodeSelected.emit(new NodeSelectedEventArgs(node, prev, this));
            this.LiveAnnouncement = `Selected node ${node.Label}.`;
            this.cdr.markForCheck();
        });

        ctrl.On('BeforeGraphLayoutChange', (l1Args: BeforeGraphLayoutChangeEventArgs) => {
            const before = new BeforeLayoutChangeEventArgs(l1Args.NextMode, l1Args.PreviousMode, this);
            this.BeforeLayoutChange.emit(before);
            if (before.Cancel) {
                l1Args.Cancel = true;
                l1Args.CancelReason = before.CancelReason;
            }
        });

        ctrl.On('AfterGraphLayoutChange', (l1Args: AfterGraphLayoutChangeEventArgs) => {
            const prev = this._layoutMode;
            this._layoutMode = l1Args.Mode;
            this.syncFromControllerLayout();
            this.LayoutChanged.emit(new LayoutChangedEventArgs(l1Args.Mode, prev, this));
            this.cdr.markForCheck();
        });

        ctrl.On('BeforeGraphFocusChange', (l1Args: BeforeGraphFocusChangeEventArgs) => {
            if (!l1Args.NextFocusNodeId) return;
            const node = this.findNodeById(l1Args.NextFocusNodeId);
            if (!node) return;
            const before = new BeforeHopExpandEventArgs(
                node,
                l1Args.MaxHops,
                this.NeighborhoodMaxHops ?? 0,
                this,
            );
            this.BeforeHopExpand.emit(before);
            if (before.Cancel) {
                l1Args.Cancel = true;
                l1Args.CancelReason = before.CancelReason;
            }
        });

        ctrl.On('AfterGraphFocusChange', (l1Args: AfterGraphFocusChangeEventArgs) => {
            this.NeighborhoodFocusNodeId = l1Args.FocusNodeId;
            this.NeighborhoodMaxHops = l1Args.FocusNodeId ? l1Args.MaxHops : null;
            this.syncFromControllerLayout();
            if (l1Args.FocusNodeId) {
                const node = this.findNodeById(l1Args.FocusNodeId);
                if (node) {
                    this.HopExpanded.emit(
                        new HopExpandedEventArgs(node, this.FilteredNodes, this.VisibleEdges, l1Args.MaxHops, this),
                    );
                }
            }
            this.cdr.markForCheck();
        });

        ctrl.On('AfterRefresh', () => {
            this.syncFromControllerLayout();
            this.cdr.markForCheck();
        });

        this.syncFromControllerLayout();
        if (this._selectedNodeId) {
            ctrl.SelectItems([this._selectedNodeId]);
        }
    }

    private remountController(): void {
        this.destroyAllSlotViews();
        if (this.controller) {
            this.controller.Destroy();
            this.controller = null;
        }
        this.mountController();
    }

    private syncControllerConfig(): void {
        if (!this.controller || this.controller.IsDestroyed) return;
        this.controller.Update({
            Config: this.buildL1Config(),
            AriaLabel: this._ariaLabel || this._title,
      ...(this._ariaLabelledBy !== undefined ? { AriaLabelledBy: this._ariaLabelledBy } : {}),
      ...(this._summary !== undefined ? { Summary: this._summary } : {}),
      HideTableToggle: this._hideTableToggle,
            KeyboardNavigation: this._keyboardNavigation,
            Slots: this.buildSlotHooks(),
        });
        this.syncFromControllerLayout();
    }

    private buildL1Config(): GraphViewConfigSpec {
        const hiddenCategories = this.computeHiddenCategoriesForL1();
        return {
            ...(this._config ?? {}),
            layoutMode: this.toL1LayoutMode(this._layoutMode),
            focusNodeId: this.NeighborhoodFocusNodeId ?? this._focalNodeId ?? null,
            maxHops: this.NeighborhoodMaxHops ?? this._maxHopDistance,
            hiddenCategories,
        };
    }

    private computeHiddenCategoriesForL1(): string[] {
        if (!this._activeCategoryFilter) {
            return this._config?.hiddenCategories ? [...this._config.hiddenCategories] : [];
        }
        const activeLower = this._activeCategoryFilter.toLowerCase();
        const hidden = new Set<string>();
        for (const n of this._nodes) {
            const cat = n.Category ?? 'custom';
            if (cat.toLowerCase() !== activeLower) {
                hidden.add(cat);
            }
        }
        return Array.from(hidden);
    }

    private buildSlotHooks(): Partial<DisplaySlotHooks> {
        const slots: Partial<DisplaySlotHooks> = {};
        if (this.EmptyStateTemplate) {
            const tpl = this.EmptyStateTemplate;
            slots.RenderEmpty = (container: HTMLElement) => {
                this.projectSlot('empty', container, tpl, undefined);
            };
        }
        if (this.ToolbarActionsTemplate) {
            const tpl = this.ToolbarActionsTemplate;
            slots.RenderToolbar = (container: HTMLElement) => {
                this.projectSlot('toolbar', container, tpl, undefined);
            };
        }
        return slots;
    }

    private projectSlot<TCtx>(
        slotKey: string,
        container: HTMLElement,
        template: TemplateRef<TCtx>,
        context: TCtx,
    ): void {
        const existing = this.slotViews.get(slotKey);
        if (existing) {
            existing.destroy();
            this.slotViews.delete(slotKey);
        }
        const view = this.vcr.createEmbeddedView(template, context);
        view.detectChanges();
        this.slotViews.set(slotKey, view);
        container.textContent = '';
        for (const node of view.rootNodes) {
            container.appendChild(node as Node);
        }
    }

    private destroyAllSlotViews(): void {
        for (const view of this.slotViews.values()) {
            view.destroy();
        }
        this.slotViews.clear();
    }

    private toL1Nodes(): GraphNodeInput[] {
        return this._nodes.map((n) => ({
            ID: n.ID,
            Label: n.Label,
            Category: n.Category,
            Weight: n.Radius,
        }));
    }

    private toL1Edges(): GraphEdgeInput[] {
        return this._edges.map((e) => ({
            ID: e.ID,
            SourceID: e.SourceID,
            TargetID: e.TargetID,
            Label: e.Label,
            Weight: e.Weight,
            Directed: e.Direction !== 'undirected',
        }));
    }

    private toL1LayoutMode(mode: GraphLayoutMode): L1GraphLayoutMode {
        if (mode === 'force' || mode === 'circular' || mode === 'hierarchy' || mode === 'grid') {
            return mode;
        }
        return 'force';
    }

    private syncFromControllerLayout(): void {
        const layout = this.controller?.Layout;
        if (!layout) return;
        this.ConnectedComponentCount = layout.ConnectedComponents.length;
        this.HasCycles = layout.HasCycles;
        const layoutIds = new Set(layout.Nodes.map((n) => NormalizeGraphId(n.ID)));
        this.FilteredNodes = this._nodes.filter((n) => layoutIds.has(NormalizeGraphId(n.ID)));
    }

    private applyLocalFilterState(): void {
        const catFilter = this._activeCategoryFilter?.toLowerCase() ?? null;
        const query = this.SearchQuery.trim().toLowerCase();
        this.FilteredNodes = this._nodes.filter((n) => {
            if (catFilter && (n.Category ?? '').toLowerCase() !== catFilter) return false;
            if (query && !n.Label.toLowerCase().includes(query) && !n.ID.toLowerCase().includes(query)) return false;
            return true;
        });
    }

    private rebuildLookups(): void {
        this.nodeByNormalizedId.clear();
        for (const n of this._nodes) {
            const key = NormalizeGraphId(n.ID);
            if (!this.nodeByNormalizedId.has(key)) {
                this.nodeByNormalizedId.set(key, n);
            }
        }
    }

    private findNodeById(id: string): GraphNode | undefined {
        return this.nodeByNormalizedId.get(NormalizeGraphId(id));
    }

    private selectNodeDirect(node: GraphNode): void {
        const before = new BeforeNodeSelectEventArgs(node, this.SelectedNode, this);
        this.BeforeNodeSelect.emit(before);
        if (before.Cancel) return;
        const prev = this.SelectedNode;
        this.SelectedNode = node;
        this._selectedNodeId = node.ID;
        this.NodeSelected.emit(new NodeSelectedEventArgs(node, prev, this));
        this.cdr.markForCheck();
    }

    private emitViewportTransform(): void {
        this.ViewportTransform.emit(
            new ViewportTransformEventArgs({ Scale: this.Scale, PanX: this.PanX, PanY: this.PanY }, this),
        );
    }
}
