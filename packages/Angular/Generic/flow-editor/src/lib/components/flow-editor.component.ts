import {
  Component, Input, Output, EventEmitter, ViewChild, OnInit, AfterViewInit, OnDestroy,
  ChangeDetectorRef, ElementRef, ViewEncapsulation, ChangeDetectionStrategy, HostListener
} from '@angular/core';
import { Subject } from 'rxjs';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  F_CONNECTION_BUILDERS,
  FFlowComponent, FCanvasComponent, FZoomDirective, FCreateConnectionEvent,
  FCreateNodeEvent, FSelectionChangeEvent, FCanvasChangeEvent, FMoveNodesEvent,
  FReassignConnectionEvent,
} from '@foblex/flow';
import {
  FlowNode, FlowConnection, FlowNodeTypeConfig, FlowNodeAddedEvent,
  FlowNodeMovedEvent, FlowConnectionCreatedEvent, FlowConnectionReassignedEvent,
  FlowSelectionChangedEvent,
  FlowCanvasClickEvent, FlowPosition, FlowLayoutDirection, FlowRoutingStyle,
  FlowContextMenuTarget, FlowContextMenuAction, FlowContextMenuItem,
  FlowBeforeContextMenuEventArgs, FlowAfterContextMenuActionEventArgs,
  FlowToolbarAlign, FlowToolbarVisibility,
} from '../interfaces/flow-types';
import {
  BuildDiagramObstacleRects,
  ComputeCanvasClickPlacement,
  ComputeDiagramRoutes,
  DEFAULT_DIAGRAM_NODE_SEPARATION,
  DiagramIdMap,
  DiagramIdSet,
  DiagramIdsEqual,
  EstimateDiagramEdgeLabelSize,
  NormalizeNodePortsForDirection,
  type DiagramEdge,
  type DiagramNode,
} from '@memberjunction/diagram-core';
import { FlowStateService } from '../services/flow-state.service';
import { FlowLayoutService } from '../services/flow-layout.service';
import {
  CreateObstacleAvoidingOrthogonalBuilder,
  FLOW_ORTHOGONAL_CONNECTION_TYPE,
  FlowObstacleRegistryService,
} from '../services/orthogonal-connection-builder.service';
import {
  ComputeCappedFitViewport,
  FlowViewportStore,
  MAX_FIT_SCALE,
} from '../services/flow-viewport.util';

/**
 * Generic, entity-agnostic visual flow editor component.
 * Wraps Foblex Flow to provide a clean MJ-style API.
 *
 * Usage:
 * ```html
 * <mj-flow-editor
 *   [Nodes]="myNodes"
 *   [Connections]="myConnections"
 *   [NodeTypes]="myNodeTypes"
 *   (NodeSelected)="onNodeSelected($event)"
 *   (ConnectionCreated)="onConnectionCreated($event)">
 * </mj-flow-editor>
 * ```
 */
@Component({
  standalone: false,
  selector: 'mj-flow-editor',
  templateUrl: './flow-editor.component.html',
  styleUrls: ['./flow-editor.component.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.Default,
  providers: [
    FlowStateService,
    FlowLayoutService,
    FlowObstacleRegistryService,
    {
      provide: F_CONNECTION_BUILDERS,
      deps: [FlowObstacleRegistryService],
      useFactory: (registry: FlowObstacleRegistryService) => ({
        [FLOW_ORTHOGONAL_CONNECTION_TYPE]: CreateObstacleAvoidingOrthogonalBuilder(registry),
      }),
    },
  ]
})
export class FlowEditorComponent implements OnInit, AfterViewInit, OnDestroy {
  /** Foblex connection builder key for Visio-style obstacle-avoiding orthogonal routing. */
  public readonly OrthogonalConnectionType = FLOW_ORTHOGONAL_CONNECTION_TYPE;

  // ── Inputs ──────────────────────────────────────────────────
  private _nodes: FlowNode[] = [];
  @Input()
  set Nodes(value: FlowNode[]) {
    this._nodes = value ?? [];
    this.syncObstacleRects();
    this.scheduleDomMeasure();
  }
  get Nodes(): FlowNode[] {
    return this._nodes;
  }
  private _connections: FlowConnection[] = [];
  @Input()
  set Connections(value: FlowConnection[]) {
    this._connections = value ?? [];
    this.recomputeLabelPositions();
  }
  get Connections(): FlowConnection[] {
    return this._connections;
  }
  @Input() NodeTypes: FlowNodeTypeConfig[] = [];
  @Input() ReadOnly = false;
  @Input() ShowMinimap = true;
  @Input() ShowPalette = true;
  @Input() ShowGrid = true;
  @Input() ShowStatusBar = true;
  /**
   * Legacy on/off. `false` forces the toolbar fully off (no recover tab). Prefer
   * `ToolbarVisibility` when the host wants shown / minimized / hidden with a way back.
   */
  @Input() ShowToolbar = true;
  /** Full bar, a restore chip, or a recover tab. Ignored when `ShowToolbar` is false. */
  @Input() ToolbarVisibility: FlowToolbarVisibility = 'shown';
  /** Left / center / right along the top of the canvas. */
  @Input() ToolbarAlign: FlowToolbarAlign = 'center';
  @Input() ShowLegend = false;
  @Input() GridSize = 20;
  @Input() AutoLayoutDirection: FlowLayoutDirection = 'vertical';
  /** Edge routing style: Visio-style obstacle-avoiding right-angle arrows ('orthogonal') or smooth Bézier ('curved'). */
  @Input() RoutingStyle: FlowRoutingStyle = 'orthogonal';
  /** Expand inline X-Ray telemetry slots on nodes that supply telemetry. */
  @Input() XRayEnabled = false;
  /** Enable left-gutter breakpoint clicking directly on nodes. */
  @Input() AllowBreakpointClick = false;
  /**
   * Optional persistence key (e.g. `'agent:<id>'` or `'run:<id>'`). When set, pan `{ x, y }`
   * and zoom `scale` are automatically restored on mount and saved per-user via `UserInfoEngine`.
   */
  private _viewportKey: string | null = null;
  @Input()
  set ViewportKey(value: string | null) {
    const normalized = value?.trim() || null;
    if (normalized === this._viewportKey) return;
    this._viewportKey = normalized;
    this.hasAutoFitted = false;
    this.viewportOwnedByUser = false;
    if (this.initialized && this.fCanvas && this.Nodes.length > 0) {
      this.applyInitialViewport();
    }
  }
  get ViewportKey(): string | null {
    return this._viewportKey;
  }
  /** Background color for connection labels */
  // Design tokens, not literals — the canvas renders on both themes, and a near-white pill on a
  // dark canvas made the least important element the most visually dominant thing on screen.
  @Input() ConnectionLabelBackground = 'var(--mj-bg-surface)';
  /** Border color for connection labels */
  @Input() ConnectionLabelBorderColor = 'var(--mj-border-strong)';
  /** Text color for connection labels */
  @Input() ConnectionLabelTextColor = 'var(--mj-text-primary)';

  /** Only draggable/authorable node types appear in the authoring palette sidebar. */
  public get PaletteNodeTypes(): FlowNodeTypeConfig[] {
    return this.NodeTypes.filter(nt => nt.Draggable !== false);
  }

  /** Title for the canvas empty-state overlay — depends on read-only mode. */
  public get EmptyStateTitle(): string {
    return this.ReadOnly
      ? 'No steps defined for this workflow'
      : 'Click a step in the palette — or drag one onto the canvas — to start building your workflow';
  }

  // ── Outputs ─────────────────────────────────────────────────
  @Output() NodeSelected = new EventEmitter<FlowNode | null>();
  @Output() NodeAdded = new EventEmitter<FlowNodeAddedEvent>();
  @Output() NodeRemoved = new EventEmitter<FlowNode>();
  @Output() NodeMoved = new EventEmitter<FlowNodeMovedEvent>();
  @Output() ConnectionCreated = new EventEmitter<FlowConnectionCreatedEvent>();
  @Output() ConnectionRemoved = new EventEmitter<FlowConnection>();
  @Output() ConnectionReassigned = new EventEmitter<FlowConnectionReassignedEvent>();
  @Output() ConnectionSelected = new EventEmitter<FlowConnection | null>();
  @Output() SelectionChanged = new EventEmitter<FlowSelectionChangedEvent>();
  @Output() CanvasClicked = new EventEmitter<FlowCanvasClickEvent>();
  @Output() NodesChanged = new EventEmitter<FlowNode[]>();
  @Output() ConnectionsChanged = new EventEmitter<FlowConnection[]>();
  @Output() NodeEditRequested = new EventEmitter<FlowNode>();
  @Output() ConnectionEditRequested = new EventEmitter<FlowConnection>();
  /** Host may replace `Items` or `Cancel` the menu. Debug attaches here — the canvas stays blind. */
  @Output() BeforeContextMenu = new EventEmitter<FlowBeforeContextMenuEventArgs>();
  @Output() AfterContextMenuAction = new EventEmitter<FlowAfterContextMenuActionEventArgs>();
  @Output() GridToggled = new EventEmitter<boolean>();
  @Output() MinimapToggled = new EventEmitter<boolean>();
  @Output() LegendToggled = new EventEmitter<boolean>();
  /** Emitted when the user flips layout orientation (LR ⇄ TB) from the canvas toolbar. */
  @Output() LayoutDirectionChanged = new EventEmitter<FlowLayoutDirection>();
  /** Emitted when the user switches arrow routing between Orthogonal and Curved. */
  @Output() RoutingStyleChanged = new EventEmitter<FlowRoutingStyle>();
  /** Emitted when the user clicks a node's left-gutter breakpoint dot. */
  @Output() NodeBreakpointClicked = new EventEmitter<FlowNode>();
  /** Emitted when the user clicks the `+` quick-add affordance on a node's output port. */
  @Output() NodeQuickAddClicked = new EventEmitter<FlowNode>();
  /** Emitted when the user clicks the inline `Run This Step` action inside a node's X-Ray slot. */
  @Output() NodeRunStepClicked = new EventEmitter<FlowNode>();
  /** The person changed shown / minimized / hidden from the canvas chrome. */
  @Output() ToolbarVisibilityChanged = new EventEmitter<FlowToolbarVisibility>();

  /** What the template actually paints — `ShowToolbar === false` is a hard hide. */
  public get EffectiveToolbarVisibility(): FlowToolbarVisibility {
    return this.ShowToolbar ? this.ToolbarVisibility : 'hidden';
  }

  public SetToolbarVisibility(next: FlowToolbarVisibility): void {
    if (!this.ShowToolbar) return;
    if (this.ToolbarVisibility === next) return;
    this.ToolbarVisibility = next;
    this.ToolbarVisibilityChanged.emit(next);
  }

  // ── View Children ───────────────────────────────────────────
  @ViewChild(FFlowComponent) protected fFlow: FFlowComponent | undefined;
  @ViewChild(FCanvasComponent) protected fCanvas: FCanvasComponent | undefined;
  @ViewChild('fZoomRef') protected fZoom: FZoomDirective | undefined;
  @ViewChild('canvasArea') protected canvasArea: ElementRef<HTMLElement> | undefined;

  // ── Internal State ──────────────────────────────────────────
  protected zoomLevel = 100;
  protected canvasPosition = { x: 0, y: 0 };
  protected canvasScale = 1;
  /** After the first auto-fit, later fLoaded events must not snap the viewport back. */
  private hasAutoFitted = false;
  /** True once the person zooms or pans — remounts restore this viewport instead of fitting. */
  private viewportOwnedByUser = false;
  private applyingProgrammaticViewport = false;
  protected selectedNodeIDs: string[] = [];
  protected selectedConnectionIDs: string[] = [];
  protected panMode = false;
  protected spacePressed = false;

  /** Trigger function for canvas panning — allows panning in pan mode OR while holding Space. */
  protected canvasMoveTriggerFn = (_event: MouseEvent | TouchEvent): boolean => {
    return this.panMode || this.spacePressed;
  };

  /* Context menu state */
  protected contextMenuVisible = false;
  protected contextMenuX = 0;
  protected contextMenuY = 0;
  protected contextMenuTargetType: FlowContextMenuTarget = 'node';
  protected contextMenuNode: FlowNode | null = null;
  protected contextMenuConnection: FlowConnection | null = null;
  protected contextMenuItems: FlowContextMenuItem[] = [];

  private destroy$ = new Subject<void>();
  /** Set in ngOnDestroy. The auto-fit timers are not cancelled, so one can still fire afterwards. */
  private destroyed = false;
  private initialized = false;
  private lastConnectionClickTime = 0;

  /** How many click-placed nodes are cascaded before the offset wraps back to the viewport centre. */
  private static readonly CLICK_CASCADE_STEPS = 6;
  /** Pixels (canvas units) each cascaded click-placed node is offset by. */
  private static readonly CLICK_CASCADE_OFFSET = 40;
  private clickPlacementIndex = 0;

  private viewportStore = new FlowViewportStore({
    Get: (key) => {
      try { return UserInfoEngine.Instance.GetSetting(key); } catch { return undefined; }
    },
    Set: (key, value) => {
      try { UserInfoEngine.Instance.SetSettingDebounced(key, value); } catch { /* noop */ }
    },
  });

  private measuredSizes = new Map<string, { Width: number; Height: number }>();
  private observedNodeElements = new Set<Element>();
  private labelPositions = new Map<string, number>();
  private nodeResizeObserver: ResizeObserver | null = null;
  private measureRafId: number | null = null;

  constructor(
    private cdr: ChangeDetectorRef,
    private stateService: FlowStateService,
    private layoutService: FlowLayoutService,
    private obstacleRegistry?: FlowObstacleRegistryService
  ) {}

  /** Fallback node footprint (px) used for flow-editor obstacle geometry prior to DOM measurement. */
  private static readonly FALLBACK_OBSTACLE_WIDTH = 232;
  /** Fallback node height (px) used for flow-editor obstacle geometry prior to DOM measurement. */
  private static readonly FALLBACK_OBSTACLE_HEIGHT = 96;

  private syncObstacleRects(): void {
    if (!this.obstacleRegistry) return;
    const rects = BuildDiagramObstacleRects(
      this._nodes.map((node) => ({
        ID: node.ID,
        Position: node.Position,
        Size: { Width: node.Size?.Width ?? 0, Height: node.Size?.Height ?? 0 },
      })),
      { Get: (id) => this.measuredSizes.get(id) },
      { Width: FlowEditorComponent.FALLBACK_OBSTACLE_WIDTH, Height: FlowEditorComponent.FALLBACK_OBSTACLE_HEIGHT },
    );
    this.obstacleRegistry.SetObstacles(rects);
    this.recomputeLabelPositions();
  }

  private scheduleDomMeasure(): void {
    if (this.destroyed || typeof requestAnimationFrame !== 'function') return;
    if (this.measureRafId !== null) cancelAnimationFrame(this.measureRafId);
    this.measureRafId = requestAnimationFrame(() => {
      this.measureRafId = null;
      if (!this.destroyed) {
        this.syncNodeResizeObservations();
        this.readMeasuredNodeSizes();
      }
    });
  }

  /** Syncs ResizeObserver subscriptions ONLY when the DOM node set changes — never inside the callback. */
  private syncNodeResizeObservations(): void {
    const container = this.canvasArea?.nativeElement;
    if (!container || typeof ResizeObserver === 'undefined') return;
    if (!this.nodeResizeObserver) {
      this.nodeResizeObserver = new ResizeObserver(() => {
        if (!this.destroyed) this.readMeasuredNodeSizes();
      });
    }
    const currentElements = new Set<Element>(Array.from(container.querySelectorAll('mj-flow-node[data-node-id]')));
    for (const prev of this.observedNodeElements) {
      if (!currentElements.has(prev)) {
        this.nodeResizeObserver.unobserve(prev);
        this.observedNodeElements.delete(prev);
      }
    }
    for (const el of currentElements) {
      if (!this.observedNodeElements.has(el)) {
        this.nodeResizeObserver.observe(el);
        this.observedNodeElements.add(el);
      }
    }
  }

  /** Pure size read (never mutates ResizeObserver subscriptions) so callbacks never re-trigger themselves. */
  private readMeasuredNodeSizes(): void {
    const container = this.canvasArea?.nativeElement;
    if (!container) return;
    const elements = container.querySelectorAll<HTMLElement>('mj-flow-node[data-node-id]');
    let changed = false;

    elements.forEach((el) => {
      const id = el.getAttribute('data-node-id');
      if (!id) return;
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      if (width > 0 && height > 0) {
        const prev = this.measuredSizes.get(id);
        if (!prev || Math.abs(prev.Width - width) > 1 || Math.abs(prev.Height - height) > 1) {
          this.measuredSizes.set(id, { Width: width, Height: height });
          changed = true;
        }
      }
    });

    if (changed) {
      this.syncObstacleRects();
      this.fFlow?.redraw();
      this.cdr.markForCheck();
    }
  }

  private recomputeLabelPositions(): void {
    this.labelPositions.clear();
    if (this.RoutingStyle !== 'orthogonal' || !this.obstacleRegistry) return;

    const labeledConnections = this._connections.filter((conn) => Boolean(conn.Label));
    if (labeledConnections.length === 0) return;

    const fallbackSize = {
      Width: FlowEditorComponent.FALLBACK_OBSTACLE_WIDTH,
      Height: FlowEditorComponent.FALLBACK_OBSTACLE_HEIGHT,
    };
    const diagramNodes: DiagramNode[] = this._nodes.map((node) => ({
      ID: node.ID,
      Kind: 'process',
      Label: node.Label,
      Position: { X: node.Position.X, Y: node.Position.Y },
      Size: { Width: node.Size?.Width ?? 0, Height: node.Size?.Height ?? 0 },
      Ports: node.Ports.map((p) => ({
        ID: p.ID,
        Direction: p.Direction,
        Side: p.Side ?? 'auto',
        Multiple: p.Multiple,
        Disabled: p.Disabled,
        Label: p.Label,
      })),
    }));
    const diagramEdges: DiagramEdge[] = labeledConnections.map((conn) => ({
      ID: conn.ID,
      SourceNodeID: conn.SourceNodeID,
      SourcePortID: conn.SourcePortID,
      TargetNodeID: conn.TargetNodeID,
      TargetPortID: conn.TargetPortID,
      Label: conn.Label,
      Routing: 'orthogonal',
    }));

    const routes = ComputeDiagramRoutes(
      {
        Nodes: diagramNodes,
        Edges: diagramEdges,
        Direction: this.AutoLayoutDirection,
        DefaultRouting: 'orthogonal',
      },
      {
        Cache: this.obstacleRegistry.GetRouteCache(),
        MeasuredSizes: { Get: (id) => this.measuredSizes.get(id) },
        FallbackNodeSize: fallbackSize,
        DefaultDirection: this.AutoLayoutDirection,
        DefaultRouting: 'orthogonal',
        EstimateLabelSize: EstimateDiagramEdgeLabelSize,
        // Match FlowNodeComponent's omitted-side defaults (input -> top, output -> bottom)
        OmittedSideDefaults: { Input: 'top', Output: 'bottom' },
      },
    );

    for (const conn of labeledConnections) {
      const routed = routes.Get(conn.ID);
      if (routed) {
        this.labelPositions.set(conn.ID, routed.LabelPosition);
      }
    }
  }

  protected getConnectionLabelPosition(conn: FlowConnection): number {
    if (this.RoutingStyle !== 'orthogonal') return 0.5;
    return this.labelPositions.get(conn.ID) ?? 0.5;
  }

  // ── Lifecycle ───────────────────────────────────────────────

  ngOnInit(): void {
    this.initialized = true;
  }

  ngAfterViewInit(): void {
    this.scheduleDomMeasure();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.measureRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.measureRafId);
      this.measureRafId = null;
    }
    this.nodeResizeObserver?.disconnect();
    this.nodeResizeObserver = null;
    this.observedNodeElements.clear();
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ── Public Methods ──────────────────────────────────────────

  /** Restores saved viewport if `ViewportKey` has one, otherwise fits capped at MAX_FIT_SCALE. */
  FitOrRestoreViewport(): void {
    const saved = this.viewportStore.Load(this._viewportKey);
    if (saved) {
      this.hasAutoFitted = true;
      this.applyProgrammaticViewport(saved.x, saved.y, saved.scale);
      return;
    }
    this.ZoomToFit(false);
  }

  /**
   * Fit all steps within the viewport, capped at MAX_FIT_SCALE (95%) so small 1–5 step workflows
   * stay crisp and centered instead of over-zooming to 200%+. Persists when triggered explicitly.
   */
  ZoomToFit(persist: boolean = true): void {
    // A fit scheduled with setTimeout (a ViewportKey change, AutoArrange, a host's own timer) can
    // land after the editor is gone. Foblex's canvas then registers a destroy hook on a destroyed
    // view, which throws NG0911.
    if (this.destroyed) return;
    const el = this.canvasArea?.nativeElement;
    const vw = el?.clientWidth ?? 0;
    const vh = el?.clientHeight ?? 0;
    const fitted = ComputeCappedFitViewport(this.Nodes, vw, vh, { padding: 36 });
    if (fitted) {
      this.applyProgrammaticViewport(fitted.x, fitted.y, fitted.scale);
      this.hasAutoFitted = true;
      if (persist && this._viewportKey) {
        this.viewportStore.Save(this._viewportKey, fitted);
      }
      return;
    }

    // Fallback when container dimensions are not measurable yet (e.g., jsdom tests)
    this.applyingProgrammaticViewport = true;
    this.fCanvas?.fitToScreen({ x: 120, y: 120 }, false);
    const currentScale = this.fCanvas?.getScale() ?? this.canvasScale;
    if (currentScale > MAX_FIT_SCALE) {
      this.canvasScale = MAX_FIT_SCALE;
      this.updateZoomLevel(MAX_FIT_SCALE);
      this.fCanvas?.setScale(MAX_FIT_SCALE);
    }
    this.hasAutoFitted = true;
    queueMicrotask(() => { this.applyingProgrammaticViewport = false; });
  }

  /** Zoom in one step */
  ZoomIn(): void {
    this.viewportOwnedByUser = true;
    if (this.fZoom) {
      this.fZoom.zoomIn();
    } else {
      const newScale = Math.min(this.canvasScale + 0.15, 3);
      this.fCanvas?.setScale(newScale);
      this.updateZoomLevel(newScale);
    }
  }

  /** Zoom out one step */
  ZoomOut(): void {
    this.viewportOwnedByUser = true;
    if (this.fZoom) {
      this.fZoom.zoomOut();
    } else {
      const newScale = Math.max(this.canvasScale - 0.15, 0.1);
      this.fCanvas?.setScale(newScale);
      this.updateZoomLevel(newScale);
    }
  }

  /** Run auto-layout using dagre and align unlocked node port sides to the active flow direction. */
  AutoArrange(direction?: FlowLayoutDirection): void {
    const dir = direction ?? this.AutoLayoutDirection;
    this.AutoLayoutDirection = dir;
    this.pushUndoState();
    this.syncPortSidesToDirection(dir);

    const movableNodes = this.Nodes.filter((node) => !node.Locked);
    const lockedNodes = this.Nodes.filter((node) => node.Locked);
    const movableIds = new DiagramIdSet(movableNodes.map((n) => n.ID));
    const movableConnections = this.Connections.filter(
      (c) => movableIds.Has(c.SourceNodeID) && movableIds.Has(c.TargetNodeID),
    );
    const result = this.layoutService.CalculateLayout(movableNodes, movableConnections, dir, {
      Get: (id) => this.measuredSizes.get(id),
    });

    const shiftY = this.computeLockedNodeClearanceShiftY(movableNodes, lockedNodes, result.Positions);
    for (const node of this.Nodes) {
      if (node.Locked) continue;
      const newPos = result.Positions.get(node.ID);
      if (newPos) {
        node.Position = { X: newPos.X, Y: newPos.Y + shiftY };
      }
    }
    this.syncObstacleRects();
    this.NodesChanged.emit(this.Nodes);
    this.cdr.detectChanges();
    setTimeout(() => this.ZoomToFit(), 100);
  }

  private computeLockedNodeClearanceShiftY(
    movableNodes: readonly FlowNode[],
    lockedNodes: readonly FlowNode[],
    positions: ReadonlyMap<string, FlowPosition>,
  ): number {
    if (lockedNodes.length === 0 || movableNodes.length === 0) return 0;
    const sizeOf = (n: FlowNode): { Width: number; Height: number } => {
      const m = this.measuredSizes.get(n.ID);
      return {
        Width: m?.Width ?? (n.Size?.Width || FlowEditorComponent.FALLBACK_OBSTACLE_WIDTH),
        Height: m?.Height ?? (n.Size?.Height || FlowEditorComponent.FALLBACK_OBSTACLE_HEIGHT),
      };
    };
    const gap = 12;
    let overlaps = false;
    for (const m of movableNodes) {
      const pos = positions.get(m.ID);
      if (!pos) continue;
      const ms = sizeOf(m);
      for (const l of lockedNodes) {
        const ls = sizeOf(l);
        if (
          pos.X < l.Position.X + ls.Width + gap &&
          pos.X + ms.Width + gap > l.Position.X &&
          pos.Y < l.Position.Y + ls.Height + gap &&
          pos.Y + ms.Height + gap > l.Position.Y
        ) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) break;
    }
    if (!overlaps) return 0;

    let maxLockedBottom = Number.NEGATIVE_INFINITY;
    let minMovableTop = Number.POSITIVE_INFINITY;
    for (const l of lockedNodes) {
      maxLockedBottom = Math.max(maxLockedBottom, l.Position.Y + sizeOf(l).Height);
    }
    for (const m of movableNodes) {
      const pos = positions.get(m.ID);
      if (pos) minMovableTop = Math.min(minMovableTop, pos.Y);
    }
    if (!Number.isFinite(maxLockedBottom) || !Number.isFinite(minMovableTop)) return 0;
    return Math.round(maxLockedBottom + DEFAULT_DIAGRAM_NODE_SEPARATION - minMovableTop);
  }

  /** Aligns input/output port sides with LR ('left'/'right') or TB ('top'/'bottom') layout direction, preserving locked nodes. */
  private syncPortSidesToDirection(dir: FlowLayoutDirection): void {
    this.Nodes = this.Nodes.map((node) =>
      node.Locked
        ? node
        : {
            ...node,
            Ports: NormalizeNodePortsForDirection(node.Ports, dir),
          },
    );
  }

  /** Center the canvas on a specific node */
  CenterOnNode(nodeId: string): void {
    this.fCanvas?.centerGroupOrNode(nodeId, true);
  }

  /** Programmatically select a node */
  SelectNode(nodeId: string): void {
    this.fFlow?.select([nodeId], []);
    const node = this.Nodes.find(n => DiagramIdsEqual(n.ID, nodeId)) ?? null;
    this.NodeSelected.emit(node);
  }

  /** Clear all selection */
  ClearSelection(): void {
    this.fFlow?.clearSelection();
    this.selectedNodeIDs = [];
    this.selectedConnectionIDs = [];
    this.NodeSelected.emit(null);
    this.ConnectionSelected.emit(null);
  }

  /** Update a node's visual status */
  SetNodeStatus(nodeId: string, status: FlowNode['Status'], message?: string): void {
    const node = this.Nodes.find(n => DiagramIdsEqual(n.ID, nodeId));
    if (node) {
      node.Status = status;
      node.StatusMessage = message;
      this.cdr.detectChanges();
    }
  }

  /** Update a node's visual properties and push a new object reference so
   *  OnPush child components (FlowNodeComponent) detect the change. */
  UpdateNode(nodeId: string, changes: Partial<Pick<FlowNode, 'Label' | 'Subtitle' | 'Icon' | 'Status' | 'StatusMessage' | 'IsStartNode' | 'Badges' | 'Data'>>): void {
    const idx = this.Nodes.findIndex(n => DiagramIdsEqual(n.ID, nodeId));
    if (idx === -1) return;
    // Create a new object reference so the OnPush FlowNodeComponent picks up the change
    this.Nodes[idx] = { ...this.Nodes[idx], ...changes };
    this.cdr.detectChanges();
  }

  /** Update a connection's visual properties in-place (label, color, style, etc.) */
  UpdateConnection(connId: string, changes: Partial<Pick<FlowConnection, 'Label' | 'LabelIcon' | 'LabelIconColor' | 'LabelDetail' | 'Color' | 'StrokeWidth' | 'Style' | 'Animated'>>): void {
    const conn = this.Connections.find(c => DiagramIdsEqual(c.ID, connId));
    if (!conn) return;
    Object.assign(conn, changes);
    this.cdr.detectChanges();
  }

  /** Highlight a sequence of nodes (e.g., execution path) */
  HighlightPath(nodeIds: string[]): void {
    // First index of each ID (same answer as findIndex), built once so the node and connection
    // passes are linear rather than nodes x path and connections x path.
    const pathIndex = new DiagramIdMap<number>();
    nodeIds.forEach((id, i) => {
      if (!pathIndex.Has(id)) pathIndex.Set(id, i);
    });
    for (const node of this.Nodes) {
      if (pathIndex.Has(node.ID)) {
        node.Status = 'running';
      }
    }
    // Highlight connections along the path
    for (const conn of this.Connections) {
      const srcIdx = pathIndex.Get(conn.SourceNodeID) ?? -1;
      const tgtIdx = pathIndex.Get(conn.TargetNodeID) ?? -1;
      if (srcIdx >= 0 && tgtIdx >= 0 && tgtIdx === srcIdx + 1) {
        conn.Animated = true;
      }
    }
    this.cdr.detectChanges();
  }

  /** Clear all node status highlights */
  ClearHighlights(): void {
    for (const node of this.Nodes) {
      node.Status = 'default';
      node.StatusMessage = undefined;
    }
    for (const conn of this.Connections) {
      conn.Animated = false;
    }
    this.cdr.detectChanges();
  }

  /** Undo the last operation */
  Undo(): void {
    const snapshot = this.stateService.Undo(this.Nodes, this.Connections);
    if (snapshot) {
      this.Nodes = snapshot.Nodes;
      this.Connections = snapshot.Connections;
      this.NodesChanged.emit(this.Nodes);
      this.ConnectionsChanged.emit(this.Connections);
      this.cdr.detectChanges();
    }
  }

  /** Redo the last undone operation */
  Redo(): void {
    const snapshot = this.stateService.Redo(this.Nodes, this.Connections);
    if (snapshot) {
      this.Nodes = snapshot.Nodes;
      this.Connections = snapshot.Connections;
      this.NodesChanged.emit(this.Nodes);
      this.ConnectionsChanged.emit(this.Connections);
      this.cdr.detectChanges();
    }
  }

  get CanUndo(): boolean {
    return this.stateService.CanUndo;
  }

  get CanRedo(): boolean {
    return this.stateService.CanRedo;
  }

  /** Delete the currently selected nodes and connections */
  DeleteSelected(): void {
    if (this.ReadOnly || (this.selectedNodeIDs.length === 0 && this.selectedConnectionIDs.length === 0)) {
      return;
    }
    this.pushUndoState();
    this.removeSelectedItems();
    this.ClearSelection();
  }

  // ── Foblex Event Handlers ──────────────────────────────────

  /** Called when Foblex flow finishes loading */
  protected onFlowLoaded(): void {
    if (this.Nodes.length === 0) return;
    if (this.viewportOwnedByUser || this.hasAutoFitted) {
      this.restoreViewport();
      return;
    }
    this.applyInitialViewport();
  }

  /** Restores persisted viewport for `ViewportKey` when available, otherwise fits with max-zoom cap. */
  private applyInitialViewport(): void {
    const saved = this.viewportStore.Load(this._viewportKey);
    if (saved) {
      this.hasAutoFitted = true;
      this.applyProgrammaticViewport(saved.x, saved.y, saved.scale);
      return;
    }
    this.hasAutoFitted = true;
    setTimeout(() => this.ZoomToFit(false), 120);
  }

  private applyProgrammaticViewport(x: number, y: number, scale: number): void {
    this.applyingProgrammaticViewport = true;
    this.canvasPosition = { x, y };
    this.canvasScale = scale;
    this.updateZoomLevel(scale);
    this.fCanvas?.setScale(scale);
    this.fCanvas?.redraw();
    this.cdr.markForCheck();
    queueMicrotask(() => { this.applyingProgrammaticViewport = false; });
  }

  /** Canvas zoom/pan changed */
  protected onCanvasChange(event: FCanvasChangeEvent): void {
    this.canvasPosition = event.position;
    this.canvasScale = event.scale;
    this.updateZoomLevel(event.scale);
    if (!this.applyingProgrammaticViewport) {
      this.viewportOwnedByUser = true;
      if (this._viewportKey) {
        this.viewportStore.Save(this._viewportKey, {
          x: event.position.x,
          y: event.position.y,
          scale: event.scale,
        });
      }
    }
  }

  private restoreViewport(): void {
    if (!this.fCanvas) return;
    this.applyProgrammaticViewport(this.canvasPosition.x, this.canvasPosition.y, this.canvasScale);
  }

  /** User drew a new connection */
  protected onCreateConnection(event: FCreateConnectionEvent): void {
    if (!event.fInputId || this.ReadOnly) return;
    this.pushUndoState();

    // Derive node IDs from port IDs (ports are named nodeID-input / nodeID-output)
    const sourceNodeID = this.findNodeByPortId(event.fOutputId);
    const targetNodeID = this.findNodeByPortId(event.fInputId);

    if (!sourceNodeID || !targetNodeID) return;

    // Resolve actual port IDs — when fConnectOnNode is enabled, Foblex may
    // send the node ID itself instead of a port ID. Map to the correct port.
    const sourcePortID = this.resolvePortId(event.fOutputId, sourceNodeID, 'output');
    const targetPortID = this.resolvePortId(event.fInputId, targetNodeID, 'input');

    // Prevent duplicate connections
    const exists = this.Connections.some(
      c => DiagramIdsEqual(c.SourcePortID, sourcePortID) && DiagramIdsEqual(c.TargetPortID, targetPortID)
    );
    if (exists) return;

    this.ConnectionCreated.emit({
      SourceNodeID: sourceNodeID,
      SourcePortID: sourcePortID,
      TargetNodeID: targetNodeID,
      TargetPortID: targetPortID
    });
  }

  /** User reassigned (dragged) an existing connection endpoint to a new node */
  protected onReassignConnection(event: FReassignConnectionEvent): void {
    if (this.ReadOnly) return;

    const conn = this.Connections.find(c => DiagramIdsEqual(c.ID, event.connectionId));
    if (!conn) return;

    // If dropped on empty space (no new target/source), discard the reassignment
    if (event.isTargetReassign && !event.newTargetId) return;
    if (event.isSourceReassign && !event.newSourceId) return;

    this.pushUndoState();

    const oldSourceNodeID = conn.SourceNodeID;
    const oldSourcePortID = conn.SourcePortID;
    const oldTargetNodeID = conn.TargetNodeID;
    const oldTargetPortID = conn.TargetPortID;

    // Resolve new endpoints
    let newSourceNodeID = oldSourceNodeID;
    let newSourcePortID = oldSourcePortID;
    let newTargetNodeID = oldTargetNodeID;
    let newTargetPortID = oldTargetPortID;

    if (event.isSourceReassign && event.newSourceId) {
      newSourceNodeID = this.findNodeByPortId(event.newSourceId) ?? oldSourceNodeID;
      newSourcePortID = this.resolvePortId(event.newSourceId, newSourceNodeID, 'output');
    }

    if (event.isTargetReassign && event.newTargetId) {
      newTargetNodeID = this.findNodeByPortId(event.newTargetId) ?? oldTargetNodeID;
      newTargetPortID = this.resolvePortId(event.newTargetId, newTargetNodeID, 'input');
    }

    // Prevent self-connections
    if (DiagramIdsEqual(newSourceNodeID, newTargetNodeID)) return;

    // Prevent duplicates
    const duplicate = this.Connections.some(
      c => !DiagramIdsEqual(c.ID, conn.ID) &&
           DiagramIdsEqual(c.SourcePortID, newSourcePortID) &&
           DiagramIdsEqual(c.TargetPortID, newTargetPortID)
    );
    if (duplicate) return;

    // Update the connection in-place
    conn.SourceNodeID = newSourceNodeID;
    conn.SourcePortID = newSourcePortID;
    conn.TargetNodeID = newTargetNodeID;
    conn.TargetPortID = newTargetPortID;

    this.ConnectionReassigned.emit({
      ConnectionID: conn.ID,
      OldSourceNodeID: oldSourceNodeID,
      OldSourcePortID: oldSourcePortID,
      OldTargetNodeID: oldTargetNodeID,
      OldTargetPortID: oldTargetPortID,
      NewSourceNodeID: newSourceNodeID,
      NewSourcePortID: newSourcePortID,
      NewTargetNodeID: newTargetNodeID,
      NewTargetPortID: newTargetPortID
    });

    this.ConnectionsChanged.emit(this.Connections);
    this.cdr.detectChanges();
  }

  /** External item dropped from palette */
  protected onCreateNode(event: FCreateNodeEvent): void {
    const config = this.NodeTypes.find(nt => nt.Type === (event.data as string));
    if (!config) return;

    // event.rect is already normalized to canvas coordinates by Foblex's
    // GetNormalizedElementRectExecution (via RoundedRect.fromCenter).
    // Do NOT pass it through getPositionInFlow() again — that double-normalizes
    // and places the node far from the actual drop point.
    // Use the center of the preview rect (≈ cursor position at drop time).
    this.addNodeFromPalette(config, {
      X: event.rect.x + event.rect.width / 2,
      Y: event.rect.y + event.rect.height / 2
    });
  }

  /**
   * A palette entry was clicked (or activated from the keyboard) rather than dragged.
   *
   * Deliberately routed into the SAME `addNodeFromPalette` the drop path uses. A separate
   * click-only creation path would be a second way for a node to come into existence, and the two
   * would drift — which is exactly the failure this fixes, one level up.
   */
  protected onPaletteNodeTypeActivated(config: FlowNodeTypeConfig): void {
    this.addNodeFromPalette(config, this.nextClickDropPosition());
  }

  /** The one place a palette-originated node is created and announced. */
  private addNodeFromPalette(config: FlowNodeTypeConfig, dropPosition: FlowPosition): void {
    if (this.ReadOnly) return;
    this.pushUndoState();
    const newNode = this.createDefaultNode(config, dropPosition);
    this.NodeAdded.emit({ Node: newNode, DropPosition: dropPosition });
  }

  /**
   * Where a clicked step lands: the middle of what the author is currently looking at, cascaded so
   * consecutive clicks don't bury each other under one box.
   *
   * A click carries no coordinates, so *some* position has to be invented. The viewport centre is
   * the only choice that is guaranteed on screen at any zoom or pan — placing at the canvas origin
   * would drop steps off-screen the moment the author has scrolled anywhere.
   */
  private nextClickDropPosition(): FlowPosition {
    const rect = this.canvasArea?.nativeElement.getBoundingClientRect();
    return ComputeCanvasClickPlacement(
      { X: this.canvasPosition.x, Y: this.canvasPosition.y, Scale: this.canvasScale || 1 },
      rect?.width ?? 800,
      rect?.height ?? 600,
      0,
      0,
      this.clickPlacementIndex++,
      FlowEditorComponent.CLICK_CASCADE_OFFSET,
      FlowEditorComponent.CLICK_CASCADE_STEPS,
    );
  }

  /** Selection changed in Foblex */
  protected onSelectionChange(event: FSelectionChangeEvent): void {
    const timeSinceClick = Date.now() - this.lastConnectionClickTime;

    // If a direct connection click just fired, skip this Foblex callback
    // to avoid double-processing / overwriting the direct click result.
    if (timeSinceClick < 200) {
      return;
    }

    this.selectedNodeIDs = event.fNodeIds ?? [];
    this.selectedConnectionIDs = event.fConnectionIds ?? [];

    this.SelectionChanged.emit({
      SelectedNodeIDs: this.selectedNodeIDs,
      SelectedConnectionIDs: this.selectedConnectionIDs
    });

    // Emit specific node/connection selection events.
    // IMPORTANT: When selecting a connection, emit NodeSelected(null) FIRST so
    // that consumers clear their node state before the connection event opens
    // the connection properties panel.
    if (this.selectedNodeIDs.length === 1) {
      const node = this.Nodes.find(n => DiagramIdsEqual(n.ID, this.selectedNodeIDs[0]));
      this.ConnectionSelected.emit(null);
      this.NodeSelected.emit(node ?? null);
    } else if (this.selectedConnectionIDs.length === 1) {
      const conn = this.Connections.find(c => DiagramIdsEqual(c.ID, this.selectedConnectionIDs[0]));
      this.NodeSelected.emit(null);
      this.ConnectionSelected.emit(conn ?? null);
    } else if (this.selectedNodeIDs.length === 0 && this.selectedConnectionIDs.length === 0) {
      this.NodeSelected.emit(null);
      this.ConnectionSelected.emit(null);
    }
  }

  /** Nodes moved on canvas */
  protected onNodesMoved(event: FMoveNodesEvent): void {
    if (this.ReadOnly || !event.fNodes || event.fNodes.length === 0) return;
    this.pushUndoState();

    const nodesByID = new DiagramIdMap<FlowNode>();
    for (const node of this.Nodes) {
      nodesByID.Set(node.ID, node);
    }
    for (const moved of event.fNodes) {
      const node = nodesByID.Get(moved.id);
      if (node && !node.Locked) {
        const oldPosition = { ...node.Position };
        node.Position = { X: moved.position.x, Y: moved.position.y };
        this.NodeMoved.emit({
          NodeID: node.ID,
          OldPosition: oldPosition,
          NewPosition: node.Position
        });
      }
    }
    this.syncObstacleRects();
    this.NodesChanged.emit(this.Nodes);
  }

  // ── Toolbar Event Handlers ─────────────────────────────────

  protected onRoutingStyleToggled(style: FlowRoutingStyle): void {
    this.RoutingStyle = style;
    this.syncObstacleRects();
    this.RoutingStyleChanged.emit(style);
    this.cdr.detectChanges();
  }

  protected trackConnectionByStyle(_index: number, conn: FlowConnection): string {
    return `${conn.ID}:${this.RoutingStyle}`;
  }

  protected onGridToggled(show: boolean): void {
    this.ShowGrid = show;
    this.GridToggled.emit(show);
    this.cdr.detectChanges();
  }

  protected onMinimapToggled(show: boolean): void {
    this.ShowMinimap = show;
    this.MinimapToggled.emit(show);
    this.cdr.detectChanges();
  }

  protected onLegendToggled(show: boolean): void {
    this.ShowLegend = show;
    this.LegendToggled.emit(show);
    this.cdr.detectChanges();
  }

  protected onPanModeToggled(enabled: boolean): void {
    this.panMode = enabled;
    this.cdr.detectChanges();
  }

  protected onLayoutDirectionToggled(direction: FlowLayoutDirection): void {
    this.AutoLayoutDirection = direction;
    this.LayoutDirectionChanged.emit(direction);
    if (this.Nodes.length > 0) {
      this.AutoArrange(direction);
    } else {
      this.cdr.detectChanges();
    }
  }

  // ── Context Menu ───────────────────────────────────────────

  protected onNodeContextMenu(event: MouseEvent, node: FlowNode): void {
    event.preventDefault();
    event.stopPropagation();
    this.openContextMenu(event, 'node', node, null);
  }

  /** Direct click on a connection — ensures ConnectionSelected fires reliably */
  protected onConnectionClicked(event: MouseEvent, conn: FlowConnection): void {
    // Do NOT stopPropagation — let Foblex handle its own visual selection.
    // Record the time so onSelectionChange can skip double-processing.
    this.lastConnectionClickTime = Date.now();
    this.selectedConnectionIDs = [conn.ID];
    this.selectedNodeIDs = [];
    this.NodeSelected.emit(null);
    this.ConnectionSelected.emit(conn);
    this.cdr.detectChanges();
  }

  protected onConnectionContextMenu(event: MouseEvent, conn: FlowConnection): void {
    event.preventDefault();
    event.stopPropagation();
    this.openContextMenu(event, 'connection', null, conn);
  }

  protected onContextMenuAction(action: FlowContextMenuAction): void {
    // Capture the target BEFORE closing: hideContextMenu() nulls contextMenuNode and
    // contextMenuConnection, so reading them afterwards found nothing and every branch below fell
    // through — the menu closed and neither Remove nor Edit did anything, for nodes or connections.
    const targetType = this.contextMenuTargetType;
    const node = this.contextMenuNode;
    const connection = this.contextMenuConnection;

    this.hideContextMenu();

    if (!this.ReadOnly && action === 'edit') {
      if (targetType === 'node' && node) {
        this.NodeEditRequested.emit(node);
      } else if (targetType === 'connection' && connection) {
        this.ConnectionEditRequested.emit(connection);
      }
    } else if (!this.ReadOnly && action === 'remove') {
      if (targetType === 'node' && node) {
        this.pushUndoState();
        this.removeNodeById(node.ID);
      } else if (targetType === 'connection' && connection) {
        this.pushUndoState();
        this.removeConnectionById(connection.ID);
      }
    }

    this.AfterContextMenuAction.emit(
      new FlowAfterContextMenuActionEventArgs(action, targetType, node, connection),
    );
  }

  @HostListener('document:click')
  protected onDocumentClick(): void {
    if (this.contextMenuVisible) {
      this.hideContextMenu();
    }
  }

  private openContextMenu(
    event: MouseEvent,
    targetType: FlowContextMenuTarget,
    node: FlowNode | null,
    connection: FlowConnection | null
  ): void {
    const defaults = this.ReadOnly ? [] : defaultContextMenuItems(targetType);
    const before = new FlowBeforeContextMenuEventArgs(targetType, node, connection, event, defaults);
    this.BeforeContextMenu.emit(before);
    if (before.Cancel || before.Items.length === 0) return;

    this.contextMenuTargetType = targetType;
    this.contextMenuNode = node;
    this.contextMenuConnection = connection;
    this.contextMenuItems = before.Items;
    this.contextMenuX = event.clientX;
    this.contextMenuY = event.clientY;
    this.contextMenuVisible = true;
    this.cdr.detectChanges();
  }

  private hideContextMenu(): void {
    this.contextMenuVisible = false;
    this.contextMenuNode = null;
    this.contextMenuConnection = null;
    this.cdr.detectChanges();
  }

  private removeNodeById(nodeId: string): void {
    const node = this.Nodes.find(n => DiagramIdsEqual(n.ID, nodeId));
    if (!node) return;

    this.Nodes = this.Nodes.filter(n => !DiagramIdsEqual(n.ID, nodeId));

    /* Remove connections attached to this node */
    const orphaned = this.Connections.filter(
      c => DiagramIdsEqual(c.SourceNodeID, nodeId) || DiagramIdsEqual(c.TargetNodeID, nodeId)
    );
    this.Connections = this.Connections.filter(
      c => !DiagramIdsEqual(c.SourceNodeID, nodeId) && !DiagramIdsEqual(c.TargetNodeID, nodeId)
    );
    for (const conn of orphaned) {
      this.ConnectionRemoved.emit(conn);
    }
    this.NodeRemoved.emit(node);
    this.NodesChanged.emit(this.Nodes);
    this.ConnectionsChanged.emit(this.Connections);
    this.cdr.detectChanges();
  }

  private removeConnectionById(connId: string): void {
    const conn = this.Connections.find(c => DiagramIdsEqual(c.ID, connId));
    if (!conn) return;

    this.Connections = this.Connections.filter(c => !DiagramIdsEqual(c.ID, connId));
    this.ConnectionRemoved.emit(conn);
    this.ConnectionsChanged.emit(this.Connections);
    this.cdr.detectChanges();
  }

  // ── Keyboard Shortcuts ─────────────────────────────────────

  @HostListener('keydown', ['$event'])
  protected onKeyDown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const isTyping = target != null && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

    if (event.code === 'Space' && !isTyping) {
      if (!this.spacePressed) {
        this.spacePressed = true;
        this.cdr.detectChanges();
      }
      event.preventDefault();
      return;
    }

    if (this.ReadOnly) return;

    const isCtrlOrMeta = event.ctrlKey || event.metaKey;

    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (isTyping) return;
      event.preventDefault();
      this.DeleteSelected();
    } else if (isCtrlOrMeta && event.key === 'z' && !event.shiftKey) {
      event.preventDefault();
      this.Undo();
    } else if (isCtrlOrMeta && (event.key === 'y' || (event.key === 'z' && event.shiftKey))) {
      event.preventDefault();
      this.Redo();
    } else if (isCtrlOrMeta && event.key === 'a') {
      event.preventDefault();
      this.fFlow?.selectAll();
    }
  }

  @HostListener('document:keyup', ['$event'])
  protected onKeyUp(event: KeyboardEvent): void {
    if (event.code === 'Space' && this.spacePressed) {
      this.spacePressed = false;
      this.cdr.detectChanges();
    }
  }

  // ── TrackBy Functions ───────────────────────────────────────

  protected trackNodeById(_index: number, node: FlowNode): string {
    return node.ID;
  }

  protected trackConnectionById(_index: number, conn: FlowConnection): string {
    return conn.ID;
  }

  // ── Helper Methods ─────────────────────────────────────────

  GetTypeConfig(type: string): FlowNodeTypeConfig | null {
    return this.NodeTypes.find(nt => nt.Type === type) ?? null;
  }

  /** Get the connectable side string for Foblex based on port side */
  GetConnectableSide(side: string | undefined): string {
    switch (side) {
      case 'left': return 'left';
      case 'right': return 'right';
      case 'top': return 'top';
      case 'bottom': return 'bottom';
      default: return 'auto';
    }
  }

  get SelectedCount(): number {
    return this.selectedNodeIDs.length + this.selectedConnectionIDs.length;
  }

  /** @deprecated Use {@link SelectedCount}. */
  get selectedCount(): number {
    return this.SelectedCount;
  }

  private pushUndoState(): void {
    this.stateService.PushState(this.Nodes, this.Connections);
  }

  private updateZoomLevel(scale: number): void {
    this.zoomLevel = Math.round(scale * 100);
    this.cdr.detectChanges();
  }

  private findNodeByPortId(portId: string): string | null {
    for (const node of this.Nodes) {
      for (const port of node.Ports) {
        if (DiagramIdsEqual(port.ID, portId)) {
          return node.ID;
        }
      }
    }
    // When fConnectOnNode is enabled, Foblex may send the node ID itself
    // instead of a port ID. Check for a direct node ID match as fallback.
    const directMatch = this.Nodes.find(n => DiagramIdsEqual(n.ID, portId));
    if (directMatch) {
      return directMatch.ID;
    }
    return null;
  }

  /**
   * When fConnectOnNode is enabled, Foblex may send a node ID instead of a port ID.
   * This resolves the raw ID to the correct port ID for the given direction.
   */
  private resolvePortId(rawId: string, nodeId: string, direction: 'input' | 'output'): string {
    const node = this.Nodes.find(n => DiagramIdsEqual(n.ID, nodeId));
    if (!node) return rawId;

    // If the rawId already matches a port on this node, use it as-is
    const exactPort = node.Ports.find(p => DiagramIdsEqual(p.ID, rawId));
    if (exactPort) return rawId;

    // Otherwise, find the first port matching the expected direction
    const dirPort = node.Ports.find(p => p.Direction === direction);
    return dirPort ? dirPort.ID : rawId;
  }

  private createDefaultNode(config: FlowNodeTypeConfig, position: FlowPosition): FlowNode {
    const id = this.generateId();
    const inputSide = this.AutoLayoutDirection === 'horizontal' ? 'left' as const : 'top' as const;
    const outputSide = this.AutoLayoutDirection === 'horizontal' ? 'right' as const : 'bottom' as const;
    const defaultPorts = config.DefaultPorts ?? [
      { ID: `${id}-input`, Direction: 'input' as const, Side: inputSide, Multiple: true },
      { ID: `${id}-output`, Direction: 'output' as const, Side: outputSide, Multiple: true }
    ];

    return {
      ID: id,
      Type: config.Type,
      Label: config.Label,
      Icon: config.Icon,
      Status: 'default',
      Position: position,
      Ports: defaultPorts.map(p => ({
        ...p,
        Side: p.Direction === 'input' ? inputSide : outputSide,
        ID: p.ID.startsWith(id) ? p.ID : `${id}-${p.ID}`
      }))
    };
  }

  private removeSelectedItems(): void {
    // Remove selected connections (case-insensitive for RFC-4122 UUIDs, exact for opaque IDs)
    const selectedConnections = new DiagramIdSet(this.selectedConnectionIDs);
    const removedConnections = this.Connections.filter(c => selectedConnections.Has(c.ID));
    this.Connections = this.Connections.filter(c => !selectedConnections.Has(c.ID));
    for (const conn of removedConnections) {
      this.ConnectionRemoved.emit(conn);
    }

    // Remove selected nodes and their connections
    const deletedNodeIDs = new DiagramIdSet(this.selectedNodeIDs);
    const removedNodes = this.Nodes.filter(n => deletedNodeIDs.Has(n.ID));
    this.Nodes = this.Nodes.filter(n => !deletedNodeIDs.Has(n.ID));

    // Also remove connections attached to deleted nodes
    const orphanedConnections = this.Connections.filter(
      c => deletedNodeIDs.Has(c.SourceNodeID) || deletedNodeIDs.Has(c.TargetNodeID)
    );
    this.Connections = this.Connections.filter(
      c => !deletedNodeIDs.Has(c.SourceNodeID) && !deletedNodeIDs.Has(c.TargetNodeID)
    );

    for (const conn of orphanedConnections) {
      this.ConnectionRemoved.emit(conn);
    }
    for (const node of removedNodes) {
      this.NodeRemoved.emit(node);
    }

    this.NodesChanged.emit(this.Nodes);
    this.ConnectionsChanged.emit(this.Connections);
    this.cdr.detectChanges();
  }

  private generateId(): string {
    return 'flow-' + Math.random().toString(36).substring(2, 11);
  }
}

function defaultContextMenuItems(target: FlowContextMenuTarget): FlowContextMenuItem[] {
    const noun = target === 'node' ? 'Step' : 'Path';
    return [
        { ID: 'edit', Label: `Edit ${noun}`, Icon: 'fa-pen-to-square' },
        { ID: 'remove', Label: `Remove ${noun}`, Icon: 'fa-trash-can', Danger: true },
    ];
}
