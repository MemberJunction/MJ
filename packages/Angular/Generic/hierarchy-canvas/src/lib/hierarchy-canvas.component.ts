import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ContentChild,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnDestroy,
  OnInit,
  Output,
  TemplateRef,
  ViewChild,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HierarchyLayoutEngine, type PositionedHierarchyLink } from '@memberjunction/display-core';
import {
  AfterFocusChangeEventArgs,
  AfterHierarchyNodeCollapseEventArgs,
  AfterHierarchyNodeExpandEventArgs,
  AfterHierarchyNodeSelectEventArgs,
  AfterNodeReparentEventArgs,
  BeforeFocusChangeEventArgs,
  BeforeHierarchyNodeCollapseEventArgs,
  BeforeHierarchyNodeExpandEventArgs,
  BeforeHierarchyNodeSelectEventArgs,
  BeforeNodeReparentEventArgs,
  HierarchyNodeActionEventArgs,
  HierarchyNodeInteractionEventArgs,
  HierarchyOrientationChangeEventArgs,
} from './hierarchy-canvas.events';
import type {
  HierarchyCanvasLink,
  HierarchyCanvasNode,
  HierarchyCanvasNodeStyle,
  HierarchyCanvasOrientation,
  HierarchyCanvasRenderedNode,
  HierarchyCanvasState,
  HierarchyNodeSlotContext,
  HierarchyToolbarSlotContext,
} from './hierarchy-canvas.types';

const DEFAULT_NODE_WIDTH = 230; // Default org-chart card width in pixels
const DEFAULT_NODE_HEIGHT = 90; // Default org-chart card height in pixels
const DEFAULT_SIBLING_SPACING = 36; // Gap between sibling subtrees
const DEFAULT_LEVEL_SPACING = 72; // Gap between hierarchy levels
const DEFAULT_RADIAL_STEP_PX = 145; // Ring step radius in compact radial layout
const MIN_ZOOM_SCALE = 0.15; // Minimum allowed canvas zoom factor
const MAX_ZOOM_SCALE = 4.0; // Maximum allowed canvas zoom factor
const ZOOM_IN_MULTIPLIER = 1.25; // Zoom in step multiplier
const ZOOM_OUT_MULTIPLIER = 0.8; // Zoom out step multiplier
const FIT_PADDING_PX = 48; // Margin around fitted hierarchy bounds
const FALLBACK_VIEWPORT_W = 800; // Default viewport width before DOM measurement
const FALLBACK_VIEWPORT_H = 520; // Default viewport height before DOM measurement
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Case-insensitive UUID equality helper preserving exact matching for non-UUID IDs (zero `@memberjunction/global` dep). */
function idsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return UUID_PATTERN.test(a) && UUID_PATTERN.test(b) && a.toLowerCase() === b.toLowerCase();
}

/**
 * Pure L1A standalone Angular interactive hierarchy and org-chart canvas (`<mj-hierarchy-canvas>`).
 * Zero MemberJunction runtime dependencies — powered by `HierarchyLayoutEngine` from
 * `@memberjunction/display-core`.
 *
 * Supports:
 * - Top-down org chart (`top-to-bottom`), left-to-right taxonomy (`left-to-right`), compact radial (`radial`)
 * - Real-time path search & ancestor auto-expansion
 * - Subtree focus & reset
 * - Cancelable pointer drag-to-reparent AND full keyboard move-to-reparent (`BeforeNodeReparent`)
 * - Zoom/pan persistence (`ZoomLevel` / `ZoomChange`)
 * - Custom `TemplateRef` slots (`NodeTemplate`, `NodeActionsTemplate`, `DetailDrawerTemplate`, etc.)
 * - WCAG 2.1 AA keyboard navigation, screen-reader accessible outline table, live region, reduced motion
 */
@Component({
  selector: 'mj-hierarchy-canvas',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './hierarchy-canvas.component.html',
  styleUrls: ['./hierarchy-canvas.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HierarchyCanvasComponent<TData = Record<string, unknown>> implements OnInit, AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('canvasContainer', { static: false })
  private canvasContainer?: ElementRef<HTMLDivElement>;

  @ViewChild('svgElement', { static: false })
  private svgRef?: ElementRef<SVGSVGElement>;

  // ---- Data & Layout Inputs ----
  private _nodes: HierarchyCanvasNode<TData>[] = [];
  @Input()
  public get Nodes(): HierarchyCanvasNode<TData>[] {
    return this._nodes;
  }
  public set Nodes(value: HierarchyCanvasNode<TData>[]) {
    this._nodes = value ?? [];
    this.dataMap = new Map(this._nodes.map((n) => [n.ID, n]));
    this.applyActiveAutoFocus();
    if (this.ngInitialized) {
      this.seedInitialExpandIfNeeded();
    }
    this.rebuildLayout();
    this.maybeInitialAutoFit();
    this.cdr.markForCheck();
  }

  private _orientation: HierarchyCanvasOrientation = 'top-to-bottom';
  @Input()
  public get Orientation(): HierarchyCanvasOrientation {
    return this._orientation;
  }
  public set Orientation(value: HierarchyCanvasOrientation) {
    if (this._orientation !== value) {
      this._orientation = value;
      this.rebuildLayout();
      if (this.hasInitialAutoFit) {
        this.fitToView(false, false);
      }
      this.cdr.markForCheck();
    }
  }

  private _focusNodeId: string | null = null;
  @Input()
  public get FocusNodeId(): string | null {
    return this._focusNodeId;
  }
  public set FocusNodeId(value: string | null) {
    if (this._focusNodeId !== value) {
      this._focusNodeId = value;
      this.rebuildLayout();
      this.cdr.markForCheck();
    }
  }

  private _selectedNodeId: string | null = null;
  @Input()
  public get SelectedNodeId(): string | null {
    return this._selectedNodeId;
  }
  public set SelectedNodeId(value: string | null) {
    if (this._selectedNodeId !== value) {
      this._selectedNodeId = value;
      if (value) this.expandAncestorsForNode(value);
      this.rebuildLayout();
      this.cdr.markForCheck();
    }
  }

  private _zoomLevel: number = 1;
  @Input()
  public get ZoomLevel(): number {
    return this._zoomLevel;
  }
  public set ZoomLevel(value: number | undefined) {
    if (value !== undefined && Number.isFinite(value) && value > 0) {
      this.hasExplicitZoom = true;
      this._zoomLevel = this.clampZoom(value);
      this.updateTransformString();
      this.cdr.markForCheck();
    }
  }

  @Input() NodeStyle: HierarchyCanvasNodeStyle = 'card';
  @Input() NodeWidth: number = DEFAULT_NODE_WIDTH;
  @Input() NodeHeight: number = DEFAULT_NODE_HEIGHT;
  @Input() SiblingSpacing: number = DEFAULT_SIBLING_SPACING;
  @Input() LevelSpacing: number = DEFAULT_LEVEL_SPACING;
  @Input() RadialStepPx: number = DEFAULT_RADIAL_STEP_PX;
  @Input() InitialExpandDepth: number = 0;
  @Input() DefaultIcon: string = 'fa-solid fa-sitemap';
  @Input() DefaultColor: string = 'var(--mj-brand-primary)';
  @Input() AllowDragDropReparent: boolean = false;
  @Input() AllowNodeActions: boolean = true;
  @Input() ShowSearch: boolean = true;
  @Input() ShowToolbar: boolean = true;
  @Input() ShowOrientationSwitcher: boolean = true;
  @Input() ShowDataTableAlternative: boolean = true;
  @Input() AutoRootFocus: boolean = true;
  @Input() IsLoading: boolean = false;
  @Input() ErrorMessage: string | null = null;
  @Input() EmptyMessage: string = 'No hierarchy records found.';
  @Input() Height: string = '100%';
  @Input() MinHeight: string = '500px';
  @Input() AriaLabel: string = 'Interactive hierarchy canvas';
  @Input() KeyboardNavigation: boolean = true;

  // ---- TemplateRef Slots ----
  @Input() NodeTemplate?: TemplateRef<HierarchyNodeSlotContext<TData>>;
  @Input() NodeActionsTemplate?: TemplateRef<HierarchyNodeSlotContext<TData>>;
  @Input() DetailDrawerTemplate?: TemplateRef<HierarchyNodeSlotContext<TData>>;
  @Input() ToolbarActionsTemplate?: TemplateRef<HierarchyToolbarSlotContext>;
  @Input() EmptyTemplate?: TemplateRef<void>;
  @Input() LoadingTemplate?: TemplateRef<void>;

  @ContentChild('nodeTemplate') ContentNodeTemplate?: TemplateRef<HierarchyNodeSlotContext<TData>>;
  @ContentChild('nodeActionsTemplate') ContentNodeActionsTemplate?: TemplateRef<HierarchyNodeSlotContext<TData>>;
  @ContentChild('detailDrawerTemplate') ContentDetailDrawerTemplate?: TemplateRef<HierarchyNodeSlotContext<TData>>;
  @ContentChild('toolbarActionsTemplate') ContentToolbarActionsTemplate?: TemplateRef<HierarchyToolbarSlotContext>;
  @ContentChild('emptyTemplate') ContentEmptyTemplate?: TemplateRef<void>;
  @ContentChild('loadingTemplate') ContentLoadingTemplate?: TemplateRef<void>;

  // ---- Canonical L0 Outputs ----
  @Output() NodeClick = new EventEmitter<HierarchyNodeInteractionEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() NodeDoubleClick = new EventEmitter<HierarchyNodeInteractionEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() BeforeNodeSelect = new EventEmitter<BeforeHierarchyNodeSelectEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() AfterNodeSelect = new EventEmitter<AfterHierarchyNodeSelectEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() BeforeNodeExpand = new EventEmitter<BeforeHierarchyNodeExpandEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() AfterNodeExpand = new EventEmitter<AfterHierarchyNodeExpandEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() BeforeNodeCollapse = new EventEmitter<BeforeHierarchyNodeCollapseEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() AfterNodeCollapse = new EventEmitter<AfterHierarchyNodeCollapseEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() BeforeNodeReparent = new EventEmitter<BeforeNodeReparentEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() AfterNodeReparent = new EventEmitter<AfterNodeReparentEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() BeforeFocusChange = new EventEmitter<BeforeFocusChangeEventArgs<HierarchyCanvasComponent<TData>>>();
  @Output() AfterFocusChange = new EventEmitter<AfterFocusChangeEventArgs<HierarchyCanvasComponent<TData>>>();
  @Output() NodeAction = new EventEmitter<HierarchyNodeActionEventArgs<TData, HierarchyCanvasComponent<TData>>>();
  @Output() OrientationChange = new EventEmitter<HierarchyOrientationChangeEventArgs<HierarchyCanvasComponent<TData>>>();
  @Output() ZoomChange = new EventEmitter<number>();
  @Output() RefreshRequested = new EventEmitter<void>();

  // ---- Public State ----
  public RenderedNodes: HierarchyCanvasRenderedNode<TData>[] = [];
  public RenderedLinks: HierarchyCanvasLink[] = [];
  public SearchQuery: string = '';
  public MatchingNodeCount: number = 0;
  public SelectedNode: HierarchyCanvasRenderedNode<TData> | null = null;
  public FocusedRootNode: HierarchyCanvasRenderedNode<TData> | null = null;
  public ShowDetailsDrawer: boolean = false;
  public ShowAccessibleTable: boolean = false;
  public CanvasTransform: string = 'translate(0, 0) scale(1)';
  public LiveAnnouncement: string = '';

  // Drag / keyboard reparent state
  public DraggingNodeId: string | null = null;
  public DropTargetNodeId: string | null = null;
  public KeyboardMoveSourceId: string | null = null;
  public KeyboardMoveCandidateIds: Array<string | null> = [];
  public KeyboardMoveCandidateIndex: number = 0;

  private dataMap = new Map<string, HierarchyCanvasNode<TData>>();
  private collapsedIds = new Set<string>();
  private panX: number = 0;
  private panY: number = 0;
  private isPanning: boolean = false;
  private panStartX: number = 0;
  private panStartY: number = 0;
  private panOriginX: number = 0;
  private panOriginY: number = 0;
  private resizeObserver: ResizeObserver | null = null;
  private autoFocusApplied: boolean = false;
  private ngInitialized: boolean = false;
  private viewInitialized: boolean = false;
  private hasInitialAutoFit: boolean = false;
  private hasExplicitZoom: boolean = false;
  private initialExpandSeeded: boolean = false;

  public get EffectiveNodeTemplate(): TemplateRef<HierarchyNodeSlotContext<TData>> | undefined {
    return this.NodeTemplate ?? this.ContentNodeTemplate;
  }
  public get EffectiveNodeActionsTemplate(): TemplateRef<HierarchyNodeSlotContext<TData>> | undefined {
    return this.NodeActionsTemplate ?? this.ContentNodeActionsTemplate;
  }
  public get EffectiveDetailDrawerTemplate(): TemplateRef<HierarchyNodeSlotContext<TData>> | undefined {
    return this.DetailDrawerTemplate ?? this.ContentDetailDrawerTemplate;
  }
  public get EffectiveToolbarActionsTemplate(): TemplateRef<HierarchyToolbarSlotContext> | undefined {
    return this.ToolbarActionsTemplate ?? this.ContentToolbarActionsTemplate;
  }
  public get EffectiveEmptyTemplate(): TemplateRef<void> | undefined {
    return this.EmptyTemplate ?? this.ContentEmptyTemplate;
  }
  public get EffectiveLoadingTemplate(): TemplateRef<void> | undefined {
    return this.LoadingTemplate ?? this.ContentLoadingTemplate;
  }
  public get ToolbarContext(): HierarchyToolbarSlotContext {
    return {
      Orientation: this._orientation,
      ZoomLevel: this._zoomLevel,
      NodeCount: this.RenderedNodes.length,
      MatchedCount: this.MatchingNodeCount,
    };
  }
  public get ActiveMoveCandidateId(): string | null | undefined {
    if (!this.KeyboardMoveSourceId) return undefined;
    return this.KeyboardMoveCandidateIds[this.KeyboardMoveCandidateIndex];
  }

  public ngOnInit(): void {
    this.ngInitialized = true;
    this.applyActiveAutoFocus();
    this.seedInitialExpandIfNeeded();
    this.rebuildLayout();
  }

  public ngAfterViewInit(): void {
    this.viewInitialized = true;
    this.rebuildLayout();
    this.maybeInitialAutoFit();
    if (typeof ResizeObserver !== 'undefined' && this.canvasContainer?.nativeElement) {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.RenderedNodes.length > 0) this.cdr.markForCheck();
      });
      this.resizeObserver.observe(this.canvasContainer.nativeElement);
    }
  }

  public ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  // ---- Imperative Public API ----

  /** Recomputes layout and requests host refresh. */
  public Refresh(): void {
    this.rebuildLayout();
    this.RefreshRequested.emit();
    this.cdr.markForCheck();
  }

  /** Switches layout orientation (`top-to-bottom`, `left-to-right`, `radial`). */
  public SetOrientation(next: HierarchyCanvasOrientation): void {
    if (next === this._orientation) return;
    const prev = this._orientation;
    this._orientation = next;
    this.OrientationChange.emit(new HierarchyOrientationChangeEventArgs(this, prev, next));
    this.rebuildLayout();
    this.FitToView();
    this.announce(`Layout changed to ${next}.`);
    this.cdr.markForCheck();
  }

  /** Expands all nodes. */
  public ExpandAll(): void {
    this.collapsedIds.clear();
    this.rebuildLayout();
    this.announce('Expanded all hierarchy nodes.');
    this.cdr.markForCheck();
  }

  /** Collapses all non-root nodes. */
  public CollapseAll(): void {
    this.collapsedIds.clear();
    for (const node of this._nodes) {
      if (node.ParentID) this.collapsedIds.add(node.ID);
    }
    this.rebuildLayout();
    this.announce('Collapsed all sub-branches.');
    this.cdr.markForCheck();
  }

  /** Expands a single node if permitted by `BeforeNodeExpand`. */
  public ExpandNode(id: string): boolean {
    const node = this.RenderedNodes.find((n) => idsEqual(n.ID, id));
    if (!node || node.IsExpanded) return false;
    const before = new BeforeHierarchyNodeExpandEventArgs(this, node);
    this.BeforeNodeExpand.emit(before);
    if (before.Cancel) return false;
    this.collapsedIds.delete(node.ID);
    this.rebuildLayout();
    const updated = this.RenderedNodes.find((n) => idsEqual(n.ID, id)) ?? node;
    this.AfterNodeExpand.emit(new AfterHierarchyNodeExpandEventArgs(this, updated));
    this.announce(`Expanded ${node.Name}.`);
    this.cdr.markForCheck();
    return true;
  }

  /** Collapses a single node if permitted by `BeforeNodeCollapse`. */
  public CollapseNode(id: string): boolean {
    const node = this.RenderedNodes.find((n) => idsEqual(n.ID, id));
    if (!node || !node.IsExpanded) return false;
    const before = new BeforeHierarchyNodeCollapseEventArgs(this, node);
    this.BeforeNodeCollapse.emit(before);
    if (before.Cancel) return false;
    this.collapsedIds.add(id);
    this.rebuildLayout();
    const updated = this.RenderedNodes.find((n) => idsEqual(n.ID, id)) ?? node;
    this.AfterNodeCollapse.emit(new AfterHierarchyNodeCollapseEventArgs(this, updated));
    this.announce(`Collapsed ${node.Name}.`);
    this.cdr.markForCheck();
    return true;
  }

  /** Toggles expand/collapse state for a node. */
  public ToggleNodeExpansion(node: HierarchyCanvasRenderedNode<TData>, event?: Event): void {
    event?.stopPropagation();
    if (node.IsExpanded) this.CollapseNode(node.ID);
    else this.ExpandNode(node.ID);
  }

  /** Expands every ancestor of `id` so it is visible in the layout. */
  public ExpandToNode(id: string): void {
    this.expandAncestorsForNode(id);
    this.rebuildLayout();
    this.cdr.markForCheck();
  }

  /** Focuses the view on a single subtree rooted at `nodeId`, or clears focus when omitted. */
  public SetFocusRoot(nodeId?: string | null): boolean {
    const nextId = nodeId ?? null;
    if (nextId === this._focusNodeId) return true;
    const before = new BeforeFocusChangeEventArgs(this, this._focusNodeId, nextId);
    this.BeforeFocusChange.emit(before);
    if (before.Cancel) return false;
    const prev = this._focusNodeId;
    this._focusNodeId = nextId;
    this.rebuildLayout();
    this.FitToView();
    this.AfterFocusChange.emit(new AfterFocusChangeEventArgs(this, prev, nextId));
    this.announce(nextId ? `Focused subtree ${this.FocusedRootNode?.Name ?? nextId}.` : 'Showing full hierarchy.');
    this.cdr.markForCheck();
    return true;
  }

  /** Clears subtree focus and shows the full hierarchy. */
  public ResetFocus(): void {
    this.SetFocusRoot(null);
  }

  /** Selects nodes by ID (uses the first ID for single-node selection). */
  public SelectItems(ids: string[]): void {
    const targetId = ids[0] ?? null;
    if (!targetId) {
      this.ClearSelection();
      return;
    }
    const node = this.RenderedNodes.find((n) => idsEqual(n.ID, targetId));
    if (node) {
      this.selectNode(node, false);
    } else {
      this._selectedNodeId = targetId;
      this.expandAncestorsForNode(targetId);
      this.rebuildLayout();
      this.cdr.markForCheck();
    }
  }

  /** Clears active node selection and closes the detail drawer. */
  public ClearSelection(): void {
    this._selectedNodeId = null;
    this.SelectedNode = null;
    this.ShowDetailsDrawer = false;
    this.rebuildLayout();
    this.cdr.markForCheck();
  }

  /** Runs live path search and auto-expands ancestors of all matches. */
  public Search(query: string): void {
    this.SearchQuery = query;
    this.rebuildLayout();
    const firstMatch = this.RenderedNodes.find((n) => n.IsMatched);
    if (firstMatch) this.CenterOnNode(firstMatch.ID);
    this.announce(
      this.SearchQuery.trim()
        ? `${this.MatchingNodeCount} matching node${this.MatchingNodeCount === 1 ? '' : 's'}.`
        : 'Search cleared.',
    );
    this.cdr.markForCheck();
  }

  /** Clears the active search query. */
  public ClearSearch(): void {
    this.Search('');
  }

  /** Zooms in by one step and emits `ZoomChange`. */
  public ZoomIn(): void {
    this.SetZoomLevel(this._zoomLevel * ZOOM_IN_MULTIPLIER, true);
  }

  /** Zooms out by one step and emits `ZoomChange`. */
  public ZoomOut(): void {
    this.SetZoomLevel(this._zoomLevel * ZOOM_OUT_MULTIPLIER, true);
  }

  /** Sets zoom scale explicitly (clamped to `[0.15, 4.0]`). */
  public SetZoomLevel(scale: number, emit: boolean = true): void {
    const next = this.clampZoom(scale);
    const { Width, Height } = this.getViewportSize();
    const cx = Width / 2;
    const cy = Height / 2;
    const ratio = next / (this._zoomLevel || 1);
    this.panX = cx - (cx - this.panX) * ratio;
    this.panY = cy - (cy - this.panY) * ratio;
    this._zoomLevel = next;
    this.updateTransformString();
    if (emit) this.ZoomChange.emit(next);
    this.cdr.markForCheck();
  }

  /** Fits the visible hierarchy cleanly inside the viewport. */
  public FitToView(): void {
    this.fitToView(true, false);
  }

  /** Resets zoom and pan transform to fit all visible nodes. */
  public ResetViewport(): void {
    this.FitToView();
    this.announce('Hierarchy viewport reset.');
  }

  /** Centers the viewport on a specific node ID. */
  public CenterOnNode(nodeId: string): void {
    const node = this.RenderedNodes.find((n) => idsEqual(n.ID, nodeId));
    if (!node) return;
    const { Width, Height } = this.getViewportSize();
    const cx = node.X + this.NodeWidth / 2;
    const cy = node.Y + this.NodeHeight / 2;
    this.panX = Width / 2 - cx * this._zoomLevel;
    this.panY = Height / 2 - cy * this._zoomLevel;
    this.updateTransformString();
    this.cdr.markForCheck();
  }

  /**
   * Reparents `nodeId` under `newParentId` (or `null` to promote to root).
   * Rejects self-parenting and ancestor cycles, and honors cancelable `BeforeNodeReparent`.
   */
  public ReparentNode(nodeId: string, newParentId: string | null): boolean {
    const node = this.RenderedNodes.find((n) => idsEqual(n.ID, nodeId));
    const sourceNode = this.dataMap.get(nodeId);
    if (!node || !sourceNode) return false;
    const oldParentId = sourceNode.ParentID ?? null;
    if (oldParentId === newParentId) return false;
    if (newParentId && (newParentId === nodeId || this.isDescendant(nodeId, newParentId))) {
      this.announce('Cannot move a node into itself or its own descendant.');
      return false;
    }

    const newParentRendered = newParentId ? this.RenderedNodes.find((n) => idsEqual(n.ID, newParentId)) ?? null : null;
    const before = new BeforeNodeReparentEventArgs(this, node, oldParentId, newParentId, newParentRendered);
    this.BeforeNodeReparent.emit(before);
    if (before.Cancel) {
      this.announce(before.CancelReason || 'Reparent canceled.');
      return false;
    }

    this._nodes = this._nodes.map((n) => (idsEqual(n.ID, nodeId) ? { ...n, ParentID: newParentId } : n));
    this.dataMap = new Map(this._nodes.map((n) => [n.ID, n]));
    if (newParentId) this.collapsedIds.delete(newParentId);
    this.rebuildLayout();
    const updated = this.RenderedNodes.find((n) => idsEqual(n.ID, nodeId)) ?? node;
    this.AfterNodeReparent.emit(new AfterNodeReparentEventArgs(this, updated, oldParentId, newParentId, newParentRendered));
    this.announce(`Moved ${node.Name} under ${newParentRendered ? newParentRendered.Name : 'top-level root'}.`);
    this.cdr.markForCheck();
    return true;
  }

  /** Opens keyboard reparent move mode for the given node (WCAG 2.1 AA drag alternative). */
  public StartKeyboardMove(nodeId: string): void {
    if (!this.AllowDragDropReparent) return;
    const validTargets: Array<string | null> = [null];
    for (const n of this._nodes) {
      if (!idsEqual(n.ID, nodeId) && !this.isDescendant(nodeId, n.ID)) {
        validTargets.push(n.ID);
      }
    }
    this.KeyboardMoveSourceId = nodeId;
    this.KeyboardMoveCandidateIds = validTargets;
    this.KeyboardMoveCandidateIndex = 0;
    const src = this.dataMap.get(nodeId);
    this.announce(`Move mode for ${src?.Name ?? nodeId}. Use Up and Down arrows to choose a new parent, Enter to confirm, Escape to cancel.`);
    this.cdr.markForCheck();
  }

  /** Cancels active keyboard reparent move mode. */
  public CancelKeyboardMove(): void {
    this.KeyboardMoveSourceId = null;
    this.KeyboardMoveCandidateIds = [];
    this.KeyboardMoveCandidateIndex = 0;
    this.announce('Move canceled.');
    this.cdr.markForCheck();
  }

  /** Toggles the visible WCAG accessible outline data table alternative. */
  public ToggleAccessibleTable(): void {
    this.ShowAccessibleTable = !this.ShowAccessibleTable;
    this.announce(this.ShowAccessibleTable ? 'Hierarchy outline table shown.' : 'Hierarchy outline table hidden.');
    this.cdr.markForCheck();
  }

  /** Returns the current serialized SVG markup. */
  public ExportAsSVG(): string {
    return this.svgRef?.nativeElement ? this.svgRef.nativeElement.outerHTML : '';
  }

  /** Returns serializable viewport, orientation, focus, expansion, and search state. */
  public GetState(): HierarchyCanvasState {
    return {
      Orientation: this._orientation,
      ZoomLevel: this._zoomLevel,
      PanX: this.panX,
      PanY: this.panY,
      CollapsedNodeIds: [...this.collapsedIds],
      FocusNodeId: this._focusNodeId,
      SelectedNodeId: this._selectedNodeId,
      SearchQuery: this.SearchQuery,
    };
  }

  /** Applies a previously saved canvas state snapshot. */
  public ApplyState(state: Partial<HierarchyCanvasState>): void {
    if (state.Orientation) this._orientation = state.Orientation;
    if (state.CollapsedNodeIds) {
      this.collapsedIds = new Set(state.CollapsedNodeIds);
      this.initialExpandSeeded = true;
    }
    if (state.FocusNodeId !== undefined) this._focusNodeId = state.FocusNodeId;
    if (state.SelectedNodeId !== undefined) this._selectedNodeId = state.SelectedNodeId;
    if (state.SearchQuery !== undefined) this.SearchQuery = state.SearchQuery;
    if (state.ZoomLevel !== undefined) {
      this.hasExplicitZoom = true;
      this._zoomLevel = this.clampZoom(state.ZoomLevel);
    }
    if (state.PanX !== undefined) {
      this.panX = state.PanX;
      this.hasInitialAutoFit = true;
    }
    if (state.PanY !== undefined) {
      this.panY = state.PanY;
      this.hasInitialAutoFit = true;
    }
    this.rebuildLayout();
    this.updateTransformString();
    this.cdr.markForCheck();
  }

  // ---- Template Interaction Handlers ----

  public OnNodeClick(node: HierarchyCanvasRenderedNode<TData>, event: MouseEvent): void {
    event.stopPropagation();
    this.NodeClick.emit(new HierarchyNodeInteractionEventArgs(this, node, event));
    this.selectNode(node, true);
  }

  public OnNodeDoubleClick(node: HierarchyCanvasRenderedNode<TData>, event: MouseEvent): void {
    event.stopPropagation();
    this.NodeDoubleClick.emit(new HierarchyNodeInteractionEventArgs(this, node, event));
  }

  public OnNodeAction(node: HierarchyCanvasRenderedNode<TData>, action: string, event: Event): void {
    event.stopPropagation();
    this.NodeAction.emit(new HierarchyNodeActionEventArgs(this, node, action, event));
    if (action === 'focus') {
      this.SetFocusRoot(node.ID);
    } else if (action === 'reset-focus') {
      this.ResetFocus();
    } else if (action === 'reparent') {
      this.StartKeyboardMove(node.ID);
    }
  }

  public CloseDetailsDrawer(): void {
    this.ShowDetailsDrawer = false;
    this.cdr.markForCheck();
  }

  public OnDragStart(node: HierarchyCanvasRenderedNode<TData>, event: DragEvent): void {
    if (!this.AllowDragDropReparent) {
      event.preventDefault();
      return;
    }
    this.DraggingNodeId = node.ID;
    event.dataTransfer?.setData('text/plain', node.ID);
  }

  public OnDragOver(node: HierarchyCanvasRenderedNode<TData>, event: DragEvent): void {
    if (!this.AllowDragDropReparent || !this.DraggingNodeId || idsEqual(this.DraggingNodeId, node.ID)) return;
    if (this.isDescendant(this.DraggingNodeId, node.ID)) return;
    event.preventDefault();
    this.DropTargetNodeId = node.ID;
  }

  public OnDropOnNode(node: HierarchyCanvasRenderedNode<TData>, event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const sourceId = this.DraggingNodeId || event.dataTransfer?.getData('text/plain') || null;
    this.DraggingNodeId = null;
    this.DropTargetNodeId = null;
    if (sourceId && !idsEqual(sourceId, node.ID)) {
      this.ReparentNode(sourceId, node.ID);
    }
  }

  public OnDragEnd(): void {
    this.DraggingNodeId = null;
    this.DropTargetNodeId = null;
  }

  public OnCanvasWheel(event: WheelEvent): void {
    event.preventDefault();
    const factor = event.deltaY > 0 ? ZOOM_OUT_MULTIPLIER : ZOOM_IN_MULTIPLIER;
    this.SetZoomLevel(this._zoomLevel * factor, true);
  }

  public OnCanvasPointerDown(event: PointerEvent): void {
    const target = event.target as HTMLElement | null;
    if (event.button !== 0 || target?.closest('.mj-node-card') || target?.closest('.mj-details-drawer')) return;
    this.isPanning = true;
    this.panStartX = event.clientX;
    this.panStartY = event.clientY;
    this.panOriginX = this.panX;
    this.panOriginY = this.panY;
  }

  public OnCanvasPointerMove(event: PointerEvent): void {
    if (!this.isPanning) return;
    this.panX = this.panOriginX + (event.clientX - this.panStartX);
    this.panY = this.panOriginY + (event.clientY - this.panStartY);
    this.updateTransformString();
  }

  public OnCanvasPointerUp(): void {
    this.isPanning = false;
  }

  public BuildNodeSlotContext(node: HierarchyCanvasRenderedNode<TData>): HierarchyNodeSlotContext<TData> {
    return {
      $implicit: node,
      Node: node,
      IsSelected: node.IsSelected,
      IsFocusRoot: node.IsFocusRoot,
      IsReparentTarget: idsEqual(this.DropTargetNodeId, node.ID) || idsEqual(this.ActiveMoveCandidateId ?? null, node.ID),
    };
  }

  public GetMoveTargetLabel(candidateId: string | null): string {
    if (!candidateId) return 'Top-level (Root)';
    return this.dataMap.get(candidateId)?.Name ?? candidateId;
  }

  @HostListener('keydown', ['$event'])
  public OnKeyDown(event: KeyboardEvent): void {
    if (!this.KeyboardNavigation) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

    if (this.KeyboardMoveSourceId) {
      this.handleKeyboardMoveKey(event);
      return;
    }
    this.handleNavigationKey(event);
  }

  // ---- Private Helpers ----

  private handleKeyboardMoveKey(event: KeyboardEvent): void {
    const count = this.KeyboardMoveCandidateIds.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      this.KeyboardMoveCandidateIndex = (this.KeyboardMoveCandidateIndex + 1) % count;
      this.announce(`Target parent: ${this.GetMoveTargetLabel(this.KeyboardMoveCandidateIds[this.KeyboardMoveCandidateIndex])}.`);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      this.KeyboardMoveCandidateIndex = (this.KeyboardMoveCandidateIndex - 1 + count) % count;
      this.announce(`Target parent: ${this.GetMoveTargetLabel(this.KeyboardMoveCandidateIds[this.KeyboardMoveCandidateIndex])}.`);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const src = this.KeyboardMoveSourceId!;
      const dest = this.KeyboardMoveCandidateIds[this.KeyboardMoveCandidateIndex] ?? null;
      this.KeyboardMoveSourceId = null;
      this.KeyboardMoveCandidateIds = [];
      this.ReparentNode(src, dest);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.CancelKeyboardMove();
    }
    this.cdr.markForCheck();
  }

  private handleNavigationKey(event: KeyboardEvent): void {
    const visible = this.RenderedNodes;
    const currentIndex = this._selectedNodeId ? visible.findIndex((n) => idsEqual(n.ID, this._selectedNodeId)) : -1;
    switch (event.key) {
      case '+':
      case '=':
        event.preventDefault();
        this.ZoomIn();
        break;
      case '-':
        event.preventDefault();
        this.ZoomOut();
        break;
      case '0':
        event.preventDefault();
        this.ResetViewport();
        break;
      case 'ArrowDown':
      case 'ArrowRight':
        if (visible.length > 0) {
          event.preventDefault();
          const next = visible[(currentIndex + 1) % visible.length];
          this.selectNode(next, false);
        }
        break;
      case 'ArrowUp':
      case 'ArrowLeft':
        if (visible.length > 0) {
          event.preventDefault();
          const prev = visible[(currentIndex - 1 + visible.length) % visible.length];
          this.selectNode(prev, false);
        }
        break;
      case 'e':
        if (this.SelectedNode && this.SelectedNode.DirectChildCount > 0) {
          event.preventDefault();
          this.ExpandNode(this.SelectedNode.ID);
        }
        break;
      case 'c':
        if (this.SelectedNode && this.SelectedNode.DirectChildCount > 0) {
          event.preventDefault();
          this.CollapseNode(this.SelectedNode.ID);
        }
        break;
      case 'f':
        if (this.SelectedNode) {
          event.preventDefault();
          this.SetFocusRoot(this.SelectedNode.ID);
        }
        break;
      case 'm':
        if (this.SelectedNode && this.AllowDragDropReparent) {
          event.preventDefault();
          this.StartKeyboardMove(this.SelectedNode.ID);
        }
        break;
      case 'Escape':
        if (this.ShowDetailsDrawer) {
          event.preventDefault();
          this.CloseDetailsDrawer();
        } else if (this._focusNodeId) {
          event.preventDefault();
          this.ResetFocus();
        }
        break;
    }
  }

  private selectNode(node: HierarchyCanvasRenderedNode<TData>, openDrawer: boolean): void {
    const before = new BeforeHierarchyNodeSelectEventArgs(this, node);
    this.BeforeNodeSelect.emit(before);
    if (before.Cancel) return;
    this._selectedNodeId = node.ID;
    this.ShowDetailsDrawer = openDrawer;
    this.rebuildLayout();
    const updated = this.RenderedNodes.find((n) => idsEqual(n.ID, node.ID)) ?? node;
    this.SelectedNode = updated;
    this.AfterNodeSelect.emit(new AfterHierarchyNodeSelectEventArgs(this, updated));
    this.announce(`Selected ${node.Name}.`);
    this.cdr.markForCheck();
  }

  private rebuildLayout(): void {
    const result = HierarchyLayoutEngine.BuildLayout(this._nodes, {
      Orientation: this._orientation,
      NodeWidth: this.NodeWidth,
      NodeHeight: this.NodeHeight,
      SiblingSpacing: this.SiblingSpacing,
      LevelSpacing: this.LevelSpacing,
      RadialStepPx: this.RadialStepPx,
      CollapsedNodeIds: this.collapsedIds,
      InitialExpandDepth: 0,
      FocusNodeId: this._focusNodeId,
      SearchQuery: this.SearchQuery,
    });

    this.MatchingNodeCount = result.MatchedNodeIds.length;
    this.RenderedNodes = result.Nodes.map((n) => {
      const original = this.dataMap.get(n.ID);
      return {
        ID: n.ID,
        Name: n.Name,
        ParentID: n.ParentKey,
        Subtitle: n.Subtitle,
        Icon: n.Icon ?? this.DefaultIcon,
        Color: n.Color ?? this.DefaultColor,
        X: n.X,
        Y: n.Y,
        Depth: n.Depth,
        DirectChildCount: n.DirectChildCount,
        TotalDescendantCount: n.TotalDescendantCount,
        IsExpanded: n.IsExpanded,
        IsSelected: idsEqual(n.ID, this._selectedNodeId),
        IsMatched: n.IsMatched,
        IsOnMatchPath: n.IsOnMatchPath,
        IsFocusRoot: idsEqual(n.ID, this._focusNodeId),
        Data: original?.Data,
      };
    });

    const pathIds = new Set(result.Nodes.filter((n) => n.IsOnMatchPath).map((n) => n.ID));
    this.RenderedLinks = result.Links.map((link) => ({
      Key: `${link.ParentID}->${link.ChildID}`,
      ParentID: link.ParentID,
      ChildID: link.ChildID,
      PathData: this.buildLinkPath(link),
      IsOnMatchPath: pathIds.has(link.ParentID) && pathIds.has(link.ChildID),
    }));

    this.SelectedNode = this._selectedNodeId
      ? this.RenderedNodes.find((n) => idsEqual(n.ID, this._selectedNodeId)) ?? null
      : null;
    this.FocusedRootNode = this._focusNodeId
      ? this.RenderedNodes.find((n) => idsEqual(n.ID, this._focusNodeId)) ?? null
      : null;
  }

  private buildLinkPath(link: PositionedHierarchyLink): string {
    if (this._orientation === 'left-to-right') {
      const sx = link.X1 + this.NodeWidth;
      const sy = link.Y1 + this.NodeHeight / 2;
      const tx = link.X2;
      const ty = link.Y2 + this.NodeHeight / 2;
      const mx = (sx + tx) / 2;
      return `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`;
    }
    if (this._orientation === 'radial') {
      const sx = link.X1 + this.NodeWidth / 2;
      const sy = link.Y1 + this.NodeHeight / 2;
      const tx = link.X2 + this.NodeWidth / 2;
      const ty = link.Y2 + this.NodeHeight / 2;
      return `M ${sx} ${sy} L ${tx} ${ty}`;
    }
    const sx = link.X1 + this.NodeWidth / 2;
    const sy = link.Y1 + this.NodeHeight;
    const tx = link.X2 + this.NodeWidth / 2;
    const ty = link.Y2;
    const my = (sy + ty) / 2;
    return `M ${sx} ${sy} C ${sx} ${my}, ${tx} ${my}, ${tx} ${ty}`;
  }

  private seedInitialExpandIfNeeded(): void {
    if (this.initialExpandSeeded || this._nodes.length === 0) return;
    this.initialExpandSeeded = true;
    if (this.InitialExpandDepth <= 0) return;
    const fullLayout = HierarchyLayoutEngine.BuildLayout(this._nodes, {
      FocusNodeId: this._focusNodeId,
      InitialExpandDepth: 0,
    });
    for (const n of fullLayout.Nodes) {
      if (n.Depth >= this.InitialExpandDepth && n.DirectChildCount > 0) {
        this.collapsedIds.add(n.ID);
      }
    }
    if (this._selectedNodeId) {
      this.expandAncestorsForNode(this._selectedNodeId);
    }
  }

  private maybeInitialAutoFit(): void {
    if (this.hasInitialAutoFit || !this.viewInitialized || this.RenderedNodes.length === 0) return;
    this.hasInitialAutoFit = true;
    this.fitToView(false, this.hasExplicitZoom);
  }

  private fitToView(emit: boolean, preserveZoom: boolean): void {
    if (this.RenderedNodes.length === 0) return;
    const bounds = this.computeVisualBounds();
    const { Width, Height } = this.getViewportSize();
    let scale: number;
    if (preserveZoom) {
      scale = this._zoomLevel;
    } else {
      const availW = Math.max(Width - FIT_PADDING_PX * 2, 100);
      const availH = Math.max(Height - FIT_PADDING_PX * 2, 100);
      const treeW = Math.max(bounds.MaxX - bounds.MinX, 1);
      const treeH = Math.max(bounds.MaxY - bounds.MinY, 1);
      scale = this.clampZoom(Math.min(availW / treeW, availH / treeH, 1.05));
      this._zoomLevel = scale;
    }
    const centerX = (bounds.MinX + bounds.MaxX) / 2;
    const centerY = (bounds.MinY + bounds.MaxY) / 2;
    this.panX = Width / 2 - centerX * scale;
    this.panY = Height / 2 - centerY * scale;
    this.updateTransformString();
    if (emit) this.ZoomChange.emit(scale);
    this.cdr.markForCheck();
  }

  private applyActiveAutoFocus(): void {
    if (this.autoFocusApplied || !this.AutoRootFocus || !this._selectedNodeId || this._focusNodeId) return;
    const roots = this._nodes.filter((n) => !n.ParentID || !this.dataMap.has(n.ParentID));
    if (roots.length <= 1) return;
    const ancestors = HierarchyLayoutEngine.GetAncestorPath(this._nodes, this._selectedNodeId);
    if (ancestors.length > 0) {
      this._focusNodeId = ancestors[0];
      this.autoFocusApplied = true;
    }
  }

  private expandAncestorsForNode(nodeId: string): void {
    const ancestors = HierarchyLayoutEngine.GetAncestorPath(this._nodes, nodeId);
    for (const ancId of ancestors) this.collapsedIds.delete(ancId);
  }

  private isDescendant(potentialAncestorId: string, candidateId: string): boolean {
    const ancestors = HierarchyLayoutEngine.GetAncestorPath(this._nodes, candidateId);
    return ancestors.includes(potentialAncestorId);
  }

  private computeVisualBounds(): { MinX: number; MinY: number; MaxX: number; MaxY: number } {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of this.RenderedNodes) {
      if (n.X < minX) minX = n.X;
      if (n.Y < minY) minY = n.Y;
      if (n.X + this.NodeWidth > maxX) maxX = n.X + this.NodeWidth;
      if (n.Y + this.NodeHeight > maxY) maxY = n.Y + this.NodeHeight;
    }
    return { MinX: minX, MinY: minY, MaxX: maxX, MaxY: maxY };
  }

  private getViewportSize(): { Width: number; Height: number } {
    const el = this.canvasContainer?.nativeElement;
    const rect = el?.getBoundingClientRect();
    return {
      Width: rect && rect.width > 50 ? rect.width : el?.clientWidth || FALLBACK_VIEWPORT_W,
      Height: rect && rect.height > 50 ? rect.height : el?.clientHeight || FALLBACK_VIEWPORT_H,
    };
  }

  private clampZoom(scale: number): number {
    return Math.max(MIN_ZOOM_SCALE, Math.min(MAX_ZOOM_SCALE, scale));
  }

  private updateTransformString(): void {
    this.CanvasTransform = `translate(${this.panX.toFixed(1)}, ${this.panY.toFixed(1)}) scale(${this._zoomLevel.toFixed(3)})`;
  }

  private announce(message: string): void {
    this.LiveAnnouncement = message;
  }
}
