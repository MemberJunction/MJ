import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ContentChild,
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
import {
  AreHierarchyGroupDescriptorsEqual,
  HierarchyLayoutEngine,
  type DisplayRecord,
  type HierarchyGroupDescriptor,
  type HierarchyViewConfigSpec,
  type PositionedHierarchyGroup,
  type PositionedHierarchyLink,
  type PositionedHierarchyNode,
} from '@memberjunction/display-core';
import {
  BuildHierarchyExportFileName,
  DownloadHierarchyExportFile,
  MJHierarchyController,
  type HierarchySlotHooks,
} from '@memberjunction/display-core/dom';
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
  HierarchyExportRequestedEventArgs,
  HierarchyNodeActionEventArgs,
  HierarchyNodeInteractionEventArgs,
  HierarchyOrientationChangeEventArgs,
} from './hierarchy-canvas.events';
import type {
  HierarchyCanvasExportFormat,
  HierarchyCanvasGroup,
  HierarchyCanvasLink,
  HierarchyCanvasNode,
  HierarchyCanvasNodeStyle,
  HierarchyCanvasOrientation,
  HierarchyCanvasPngExportResult,
  HierarchyCanvasRenderedGroup,
  HierarchyCanvasRenderedNode,
  HierarchyCanvasState,
  HierarchyNodeSlotContext,
  HierarchyToolbarSlotContext,
} from './hierarchy-canvas.types';

const DEFAULT_NODE_WIDTH = 220; // Default node card width in SVG user space
const DEFAULT_NODE_HEIGHT = 84; // Default node card height in SVG user space
const DEFAULT_SIBLING_SPACING = 32; // Horizontal spacing between sibling nodes
const DEFAULT_LEVEL_SPACING = 72; // Vertical/radial spacing between hierarchy levels
const DEFAULT_RADIAL_STEP_PX = 160; // Radial ring step distance in radial mode
const MIN_ZOOM = 0.2; // Minimum allowed canvas zoom scale
const MAX_ZOOM = 2.5; // Maximum allowed canvas zoom scale
const ZOOM_STEP = 1.25; // Multiplicative step for ZoomIn / ZoomOut
const ZOOM_PERSIST_EPSILON = 0.0051; // Absorbs 2-decimal toFixed(2) persistence rounding (<= 0.005) without stalling fine wheel zoom

function idsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Pure L1A Angular thin containment shell over {@link MJHierarchyController}
 * (`@memberjunction/display-core/dom`), delegating TB/LR placement, explicit
 * Department/Division group sizing, orthogonal routing, viewport math, and
 * SVG/PNG export to `@memberjunction/diagram-core` (§5.6).
 */
@Component({
  selector: 'mj-hierarchy-canvas',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-hierarchy-canvas' },
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div #l1Host class="mj-ng-l1-host"></div>`,
  styles: [`
    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
    }

    .mj-ng-l1-host {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
    }
  `],
})
export class HierarchyCanvasComponent<TData = Record<string, unknown>> implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly vcr = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true })
  private l1HostRef!: ElementRef<HTMLDivElement>;

  private controller: MJHierarchyController | null = null;
  private readonly embeddedViews: EmbeddedViewRef<unknown>[] = [];
  private readonly hostCleanups: Array<() => void> = [];
  private nodeInputMap = new Map<string, HierarchyCanvasNode<TData>>();
  private collapsedIds = new Set<string>();
  private hasSeededInitialExpandDepth = false;
  private hasCompletedInitialFit = false;
  private hasExplicitZoomInput = false;
  private syncingFromController = false;

  private nodes: HierarchyCanvasNode<TData>[] = [];
  private groups: HierarchyCanvasGroup[] = [];
  private orientation: HierarchyCanvasOrientation = 'top-to-bottom';
  private focusNodeId: string | null = null;
  private selectedNodeId: string | null = null;
  private zoomLevel = 1;
  private panX = 0;
  private panY = 0;
  private nodeStyle: HierarchyCanvasNodeStyle = 'card';
  private nodeWidth = DEFAULT_NODE_WIDTH;
  private nodeHeight = DEFAULT_NODE_HEIGHT;
  private siblingSpacing = DEFAULT_SIBLING_SPACING;
  private levelSpacing = DEFAULT_LEVEL_SPACING;
  private radialStepPx = DEFAULT_RADIAL_STEP_PX;
  private initialExpandDepth = 0;
  private defaultIcon = 'fa-solid fa-sitemap';
  private defaultColor = 'var(--mj-brand-primary)';
  private allowDragDropReparent = false;
  private allowNodeActions = true;
  private showSearch = true;
  private showToolbar = true;
  private showOrientationSwitcher = true;
  private showExportActions = true;
  private showDataTableAlternative = true;
  private autoRootFocus = true;
  private isLoading = false;
  private errorMessage: string | null = null;
  private emptyMessage = 'No hierarchy records found.';
  private height = '100%';
  private minHeight = '500px';
  private ariaLabel = 'Interactive hierarchy canvas';
  private keyboardNavigation = true;
  private searchQuery = '';
  private configOverride: Partial<HierarchyViewConfigSpec> | null = null;

  // --------------- Inputs (setter pattern) ---------------

  @Input()
  public get Nodes(): HierarchyCanvasNode<TData>[] {
    return this.nodes;
  }
  public set Nodes(value: HierarchyCanvasNode<TData>[]) {
    this.nodes = Array.isArray(value) ? [...value] : [];
    if (this.nodes.length > 0 && !this.hasSeededInitialExpandDepth && this.initialExpandDepth > 0) {
      this.seedCollapsedIdsFromInitialDepth();
    }
    if (this.controller) {
      this.syncController();
      if (!this.hasCompletedInitialFit && this.nodes.length > 0) {
        this.applyInitialFit();
      }
    }
  }

  /** Optional explicit host-supplied Department/Division group descriptors (never inferred from labels). */
  @Input()
  public get Groups(): HierarchyCanvasGroup[] {
    return this.groups;
  }
  public set Groups(value: HierarchyCanvasGroup[]) {
    const next = Array.isArray(value) ? [...value] : [];
    if (AreHierarchyGroupDescriptorsEqual(this.groups, next)) {
      return;
    }
    this.groups = next;
    if (this.controller && !this.syncingFromController) {
      if (this.hasCompletedInitialFit) {
        this.mirrorControllerViewport();
      }
      this.controller.SetGroups(this.toGroupDescriptors());
      this.mirrorControllerLayout();
      this.applySavedTransformIfInitialized();
      this.cdr.markForCheck();
    }
  }

  @Input()
  public get Orientation(): HierarchyCanvasOrientation {
    return this.orientation;
  }
  public set Orientation(value: HierarchyCanvasOrientation) {
    if (value && value !== this.orientation) {
      this.orientation = value;
      this.scheduleSync();
    }
  }

  @Input()
  public get FocusNodeId(): string | null {
    return this.focusNodeId;
  }
  public set FocusNodeId(value: string | null) {
    this.focusNodeId = value ?? null;
    this.scheduleSync();
  }

  @Input()
  public get SelectedNodeId(): string | null {
    return this.selectedNodeId;
  }
  public set SelectedNodeId(value: string | null) {
    this.selectedNodeId = value ?? null;
    if (this.controller) {
      if (this.selectedNodeId) {
        this.controller.SelectItems([this.selectedNodeId]);
      } else {
        this.controller.ClearSelection();
      }
    }
  }

  @Input()
  public get ZoomLevel(): number {
    return this.zoomLevel;
  }
  public set ZoomLevel(value: number | undefined) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      this.hasExplicitZoomInput = true;
      const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));
      if (this.controller && Math.abs(clamped - this.controller.Viewport.Scale) <= ZOOM_PERSIST_EPSILON) {
        return;
      }
      this.SetZoomLevel(clamped, false);
    }
  }

  @Input()
  public get SearchQuery(): string {
    return this.searchQuery;
  }
  public set SearchQuery(value: string) {
    this.Search(value ?? '');
  }

  @Input()
  public get Config(): Partial<HierarchyViewConfigSpec> | null {
    return this.configOverride;
  }
  public set Config(value: Partial<HierarchyViewConfigSpec> | null) {
    this.configOverride = value;
    this.scheduleSync();
  }

  @Input()
  public get NodeStyle(): HierarchyCanvasNodeStyle {
    return this.nodeStyle;
  }
  public set NodeStyle(value: HierarchyCanvasNodeStyle) {
    this.nodeStyle = value;
    this.scheduleSync();
  }

  @Input()
  public get NodeWidth(): number {
    return this.nodeWidth;
  }
  public set NodeWidth(value: number) {
    this.nodeWidth = value;
    this.scheduleSync();
  }

  @Input()
  public get NodeHeight(): number {
    return this.nodeHeight;
  }
  public set NodeHeight(value: number) {
    this.nodeHeight = value;
    this.scheduleSync();
  }

  @Input()
  public get SiblingSpacing(): number {
    return this.siblingSpacing;
  }
  public set SiblingSpacing(value: number) {
    this.siblingSpacing = value;
    this.scheduleSync();
  }

  @Input()
  public get LevelSpacing(): number {
    return this.levelSpacing;
  }
  public set LevelSpacing(value: number) {
    this.levelSpacing = value;
    this.scheduleSync();
  }

  @Input()
  public get RadialStepPx(): number {
    return this.radialStepPx;
  }
  public set RadialStepPx(value: number) {
    this.radialStepPx = value;
    this.scheduleSync();
  }

  @Input()
  public get InitialExpandDepth(): number {
    return this.initialExpandDepth;
  }
  public set InitialExpandDepth(value: number) {
    this.initialExpandDepth = value;
    if (this.nodes.length > 0 && !this.hasSeededInitialExpandDepth && value > 0) {
      this.seedCollapsedIdsFromInitialDepth();
      this.scheduleSync();
    }
  }

  @Input()
  public get DefaultIcon(): string {
    return this.defaultIcon;
  }
  public set DefaultIcon(value: string) {
    this.defaultIcon = value;
    this.scheduleSync();
  }

  @Input()
  public get DefaultColor(): string {
    return this.defaultColor;
  }
  public set DefaultColor(value: string) {
    this.defaultColor = value;
    this.scheduleSync();
  }

  @Input()
  public get AllowDragDropReparent(): boolean {
    return this.allowDragDropReparent;
  }
  public set AllowDragDropReparent(value: boolean) {
    this.allowDragDropReparent = value;
    this.scheduleSync();
  }

  @Input()
  public get AllowNodeActions(): boolean {
    return this.allowNodeActions;
  }
  public set AllowNodeActions(value: boolean) {
    this.allowNodeActions = value;
    this.scheduleSync();
  }

  @Input()
  public get ShowSearch(): boolean {
    return this.showSearch;
  }
  public set ShowSearch(value: boolean) {
    this.showSearch = value;
    this.scheduleSync();
  }

  @Input()
  public get ShowToolbar(): boolean {
    return this.showToolbar;
  }
  public set ShowToolbar(value: boolean) {
    this.showToolbar = value;
    this.scheduleSync();
  }

  @Input()
  public get ShowOrientationSwitcher(): boolean {
    return this.showOrientationSwitcher;
  }
  public set ShowOrientationSwitcher(value: boolean) {
    this.showOrientationSwitcher = value;
    this.scheduleSync();
  }

  @Input()
  public get ShowExportActions(): boolean {
    return this.showExportActions;
  }
  public set ShowExportActions(value: boolean) {
    this.showExportActions = value;
    this.scheduleSync();
  }

  @Input()
  public get ShowDataTableAlternative(): boolean {
    return this.showDataTableAlternative;
  }
  public set ShowDataTableAlternative(value: boolean) {
    this.showDataTableAlternative = value;
    this.scheduleSync();
  }

  @Input()
  public get AutoRootFocus(): boolean {
    return this.autoRootFocus;
  }
  public set AutoRootFocus(value: boolean) {
    this.autoRootFocus = value;
  }

  @Input()
  public get IsLoading(): boolean {
    return this.isLoading;
  }
  public set IsLoading(value: boolean) {
    this.isLoading = value;
  }

  @Input()
  public get ErrorMessage(): string | null {
    return this.errorMessage;
  }
  public set ErrorMessage(value: string | null) {
    this.errorMessage = value;
  }

  @Input()
  public get EmptyMessage(): string {
    return this.emptyMessage;
  }
  public set EmptyMessage(value: string) {
    this.emptyMessage = value;
    this.scheduleSync();
  }

  @Input()
  public get Height(): string {
    return this.height;
  }
  public set Height(value: string) {
    this.height = value;
  }

  @Input()
  public get MinHeight(): string {
    return this.minHeight;
  }
  public set MinHeight(value: string) {
    this.minHeight = value;
  }

  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.syncController();
  }

  @Input()
  public get Summary(): string | undefined {
    return this._summary;
  }
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.syncController();
  }

  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    this._hideTableToggle = Boolean(value);
    this.syncController();
  }

  @Input()
  public get AriaLabel(): string {
    return this.ariaLabel;
  }
  public set AriaLabel(value: string) {
    this.ariaLabel = value;
    this.scheduleSync();
  }

  @Input()
  public get KeyboardNavigation(): boolean {
    return this.keyboardNavigation;
  }
  public set KeyboardNavigation(value: boolean) {
    this.keyboardNavigation = value;
    this.scheduleSync();
  }

  // --------------- TemplateRef Slots ---------------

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

  // --------------- Outputs (pinned §5.6 contract) ---------------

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
  @Output() ExportRequested = new EventEmitter<HierarchyExportRequestedEventArgs<HierarchyCanvasComponent<TData>>>();

  // --------------- Public state mirrored from L1 ---------------

  public RenderedNodes: HierarchyCanvasRenderedNode<TData>[] = [];
  public RenderedLinks: HierarchyCanvasLink[] = [];
  public RenderedGroups: HierarchyCanvasRenderedGroup[] = [];
  public MatchingNodeCount = 0;
  public KeyboardMoveSourceId: string | null = null;
  public KeyboardMoveCandidateIds: Array<string | null> = [];
  public KeyboardMoveCandidateIndex = 0;
  public ShowAccessibleTable = false;
  public DetailDrawerNode: HierarchyCanvasRenderedNode<TData> | null = null;
  public CanvasTransform = 'translate(0, 0) scale(1)';

  /** Underlying L1 vanilla DOM controller instance. */
  public get Controller(): MJHierarchyController | null {
    return this.controller;
  }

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
      Orientation: this.orientation,
      ZoomLevel: this.zoomLevel,
      NodeCount: this.nodes.length,
      MatchedCount: this.MatchingNodeCount,
    };
  }

  public get ActiveMoveCandidateId(): string | null | undefined {
    if (!this.KeyboardMoveSourceId) return undefined;
    return this.KeyboardMoveCandidateIds[this.KeyboardMoveCandidateIndex];
  }

  // --------------- Lifecycle ---------------

  public ngAfterViewInit(): void {
    const hostEl = this.l1HostRef.nativeElement;
    if (this.nodes.length > 0 && !this.hasSeededInitialExpandDepth && this.initialExpandDepth > 0) {
      this.seedCollapsedIdsFromInitialDepth();
    }

    this.controller = new MJHierarchyController({
      AriaLabel: this.ariaLabel,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this.keyboardNavigation,
      EmptyMessage: this.emptyMessage,
      Groups: this.toGroupDescriptors(),
      ShowToolbar: this.showToolbar,
      ShowOrientationSwitcher: this.showOrientationSwitcher,
      ShowExportActions: this.showExportActions,
      RadialStepPx: this.radialStepPx,
      OnExportAction: (format) => this.handleControllerExportAction(format),
      OnOrientationAction: (prev, next) => this.handleControllerOrientationAction(prev, next),
      OnViewportChange: (vp) => this.handleControllerViewportChange(vp),
      Config: this.buildControllerConfig(),
      Slots: this.buildSlotHooks(),
    });

    this.wireControllerEvents();
    this.attachHostListeners(hostEl);
    this.controller.Mount(hostEl);
    this.syncController();

    if (this.nodes.length > 0) {
      this.applyInitialFit();
    }
  }

  public ngOnDestroy(): void {
    for (const cleanup of this.hostCleanups) {
      cleanup();
    }
    this.hostCleanups.length = 0;
    this.clearEmbeddedViews();
    this.controller?.Destroy();
    this.controller = null;
  }

  // --------------- Imperative API ---------------

  public Refresh(): void {
    this.RefreshRequested.emit();
    this.syncController();
    this.cdr.markForCheck();
  }

  public SetOrientation(next: HierarchyCanvasOrientation): void {
    if (next === this.orientation) return;
    const prev = this.orientation;
    this.orientation = next;
    if (this.controller) {
      this.syncingFromController = true;
      try {
        this.controller.Orientation = next;
        this.mirrorControllerLayout();
        this.mirrorControllerViewport();
      } finally {
        this.syncingFromController = false;
      }
    }
    this.OrientationChange.emit(new HierarchyOrientationChangeEventArgs(this, prev, next));
    this.cdr.markForCheck();
  }

  public ExpandAll(): void {
    this.collapsedIds.clear();
    if (this.controller) {
      this.controller.ExpandAll();
      this.mirrorControllerLayout();
    }
    this.cdr.markForCheck();
  }

  public CollapseAll(): void {
    const parentIds = new Set<string>();
    for (const node of this.nodes) {
      if (node.ParentID) parentIds.add(node.ParentID);
    }
    this.collapsedIds = parentIds;
    if (this.controller) {
      this.controller.CollapseAll();
      this.mirrorControllerLayout();
    }
    this.cdr.markForCheck();
  }

  public ExpandNode(id: string): boolean {
    if (!this.collapsedIds.has(id)) return false;
    if (!this.controller) {
      this.collapsedIds.delete(id);
      return true;
    }
    const ok = this.controller.ToggleNode(id);
    if (ok) {
      this.collapsedIds.delete(id);
      this.mirrorControllerLayout();
    }
    return ok;
  }

  public CollapseNode(id: string): boolean {
    if (this.collapsedIds.has(id)) return false;
    if (!this.controller) {
      this.collapsedIds.add(id);
      return true;
    }
    const ok = this.controller.ToggleNode(id);
    if (ok) {
      this.collapsedIds.add(id);
      this.mirrorControllerLayout();
    }
    return ok;
  }

  public ToggleNodeExpansion(node: HierarchyCanvasRenderedNode<TData>, event?: Event): void {
    event?.stopPropagation();
    if (node.IsExpanded) {
      this.CollapseNode(node.ID);
    } else {
      this.ExpandNode(node.ID);
    }
  }

  public ExpandToNode(id: string): void {
    let cursor = this.nodes.find((n) => idsMatch(n.ID, id))?.ParentID ?? null;
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      this.collapsedIds.delete(cursor);
      cursor = this.nodes.find((n) => idsMatch(n.ID, cursor))?.ParentID ?? null;
    }
    this.syncController();
  }

  public SetFocusRoot(nodeId?: string | null): boolean {
    const next = nodeId ?? null;
    if (next === this.focusNodeId) return true;
    if (next !== null && !this.nodes.some((n) => idsMatch(n.ID, next))) {
      return false;
    }
    const prev = this.focusNodeId;
    const before = new BeforeFocusChangeEventArgs(this, prev, next);
    this.BeforeFocusChange.emit(before);
    if (before.Cancel) return false;

    this.focusNodeId = next;
    if (this.controller) {
      this.controller.SetFocusNode(next);
      this.mirrorControllerLayout();
      this.mirrorControllerViewport();
    }
    this.AfterFocusChange.emit(new AfterFocusChangeEventArgs(this, prev, next));
    this.cdr.markForCheck();
    return true;
  }

  public ResetFocus(): void {
    this.SetFocusRoot(null);
  }

  public SelectItems(ids: string[]): void {
    const first = ids[0] ?? null;
    if (!first) {
      this.ClearSelection();
      return;
    }
    if (this.controller) {
      this.controller.SelectNode(first);
    } else {
      this.selectedNodeId = first;
    }
  }

  public ClearSelection(): void {
    this.selectedNodeId = null;
    this.controller?.ClearSelection();
    this.cdr.markForCheck();
  }

  public Search(query: string): void {
    this.searchQuery = query;
    if (this.controller) {
      this.controller.SetSearchQuery(query);
      this.mirrorControllerLayout();
    }
    this.cdr.markForCheck();
  }

  public ClearSearch(): void {
    this.Search('');
  }

  public ZoomIn(): void {
    this.SetZoomLevel(this.zoomLevel * ZOOM_STEP, true);
  }

  public ZoomOut(): void {
    this.SetZoomLevel(this.zoomLevel / ZOOM_STEP, true);
  }

  public SetZoomLevel(scale: number, emit: boolean = true): void {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, scale));
    if (this.controller) {
      this.syncingFromController = true;
      try {
        this.controller.SetZoomLevel(clamped, false);
        this.mirrorControllerViewport();
      } finally {
        this.syncingFromController = false;
      }
    } else {
      this.zoomLevel = clamped;
      this.CanvasTransform = `translate(${this.panX.toFixed(1)}, ${this.panY.toFixed(1)}) scale(${clamped.toFixed(3)})`;
    }
    if (emit) {
      this.ZoomChange.emit(this.zoomLevel);
    }
    this.cdr.markForCheck();
  }

  public FitToView(): void {
    this.fitViewport(true);
  }

  public ResetViewport(): void {
    this.panX = 0;
    this.panY = 0;
    this.zoomLevel = 1;
    if (this.controller) {
      this.syncingFromController = true;
      try {
        this.controller.SetViewport({ X: 0, Y: 0, Scale: 1 }, false);
        this.mirrorControllerViewport();
      } finally {
        this.syncingFromController = false;
      }
    } else {
      this.CanvasTransform = 'translate(0.0, 0.0) scale(1.000)';
    }
    this.cdr.markForCheck();
  }

  public CenterOnNode(nodeId: string): void {
    if (!this.controller) return;
    if (this.controller.CenterOnNode(nodeId)) {
      this.mirrorControllerViewport();
      this.cdr.markForCheck();
    }
  }

  public ReparentNode(nodeId: string, newParentId: string | null): boolean {
    if (!this.allowDragDropReparent || !this.controller) return false;
    return this.controller.ReparentNode(nodeId, newParentId);
  }

  public StartKeyboardMove(nodeId: string): void {
    if (!this.allowDragDropReparent) return;
    this.KeyboardMoveSourceId = nodeId;
    this.KeyboardMoveCandidateIds = [
      null,
      ...this.nodes.filter((n) => !idsMatch(n.ID, nodeId)).map((n) => n.ID),
    ];
    this.KeyboardMoveCandidateIndex = 0;
    this.cdr.markForCheck();
  }

  public CancelKeyboardMove(): void {
    this.KeyboardMoveSourceId = null;
    this.KeyboardMoveCandidateIds = [];
    this.KeyboardMoveCandidateIndex = 0;
    this.cdr.markForCheck();
  }

  public ToggleAccessibleTable(): void {
    this.ShowAccessibleTable = !this.ShowAccessibleTable;
    this.cdr.markForCheck();
  }

  /** Exports standalone concrete SVG via `@memberjunction/diagram-core`. */
  public ExportAsSVG(): string {
    const exported = this.controller?.ExportSvg({ Title: this.ariaLabel });
    if (exported?.Svg) return exported.Svg;
    const svg = this.l1HostRef?.nativeElement.querySelector('svg.mj-hc-svg');
    return svg ? svg.outerHTML : '';
  }

  /** Exports Retina 2× browser Canvas 2D PNG via `@memberjunction/diagram-core/dom`. */
  public async ExportAsPNG(options?: {
    Scale?: number;
    TransparentBackground?: boolean;
  }): Promise<HierarchyCanvasPngExportResult | null> {
    if (!this.controller) return null;
    const exported = await this.controller.ExportPng({
      Title: this.ariaLabel,
      Scale: options?.Scale,
      TransparentBackground: options?.TransparentBackground,
    });
    if (!exported) return null;
    return {
      Blob: exported.Blob,
      Bytes: exported.Bytes,
      Width: exported.Width,
      Height: exported.Height,
      Scale: exported.Scale,
      MimeType: exported.MimeType,
    };
  }

  public GetState(): HierarchyCanvasState {
    const liveViewport = this.controller?.Viewport;
    return {
      Orientation: this.orientation,
      FocusNodeId: this.focusNodeId,
      SelectedNodeId: this.selectedNodeId,
      CollapsedNodeIds: Array.from(this.collapsedIds),
      ZoomLevel: liveViewport ? liveViewport.Scale : this.zoomLevel,
      PanX: liveViewport ? liveViewport.X : this.panX,
      PanY: liveViewport ? liveViewport.Y : this.panY,
      SearchQuery: this.searchQuery,
    };
  }

  public ApplyState(state: Partial<HierarchyCanvasState>): void {
    if (state.Orientation) this.orientation = state.Orientation;
    if (state.FocusNodeId !== undefined) this.focusNodeId = state.FocusNodeId;
    if (state.SelectedNodeId !== undefined) this.selectedNodeId = state.SelectedNodeId;
    if (state.CollapsedNodeIds) this.collapsedIds = new Set(state.CollapsedNodeIds);
    if (state.SearchQuery !== undefined) this.searchQuery = state.SearchQuery;
    const liveViewport = this.controller?.Viewport;
    const targetPanX = state.PanX ?? liveViewport?.X ?? this.panX;
    const targetPanY = state.PanY ?? liveViewport?.Y ?? this.panY;
    const targetZoom = state.ZoomLevel ?? liveViewport?.Scale ?? this.zoomLevel;
    this.panX = targetPanX;
    this.panY = targetPanY;
    this.zoomLevel = targetZoom;
    this.syncController();
    this.applyViewportToController(targetPanX, targetPanY, targetZoom);
    this.cdr.markForCheck();
  }

  public OnNodeClick(node: HierarchyCanvasRenderedNode<TData>, event: MouseEvent): void {
    this.NodeClick.emit(new HierarchyNodeInteractionEventArgs(this, node, event));
    if (this.controller) {
      this.controller.SelectNode(node.ID);
    }
  }

  public OnNodeDoubleClick(node: HierarchyCanvasRenderedNode<TData>, event: MouseEvent): void {
    this.NodeDoubleClick.emit(new HierarchyNodeInteractionEventArgs(this, node, event));
    this.controller?.OpenDetailPanel(node.ID);
  }

  public OnNodeAction(node: HierarchyCanvasRenderedNode<TData>, action: string, event: Event): void {
    event.stopPropagation();
    this.NodeAction.emit(new HierarchyNodeActionEventArgs(this, node, action, event));
  }

  public CloseDetailsDrawer(): void {
    this.DetailDrawerNode = null;
    this.controller?.OpenDetailPanel(null);
    this.cdr.markForCheck();
  }

  public BuildNodeSlotContext(node: HierarchyCanvasRenderedNode<TData>): HierarchyNodeSlotContext<TData> {
    return {
      $implicit: node,
      Node: node,
      IsSelected: this.selectedNodeId !== null && idsMatch(this.selectedNodeId, node.ID),
      IsFocusRoot: this.focusNodeId !== null && idsMatch(this.focusNodeId, node.ID),
      IsReparentTarget: false,
    };
  }

  public GetMoveTargetLabel(candidateId: string | null): string {
    if (candidateId === null) return '(Top-Level Root)';
    return this.nodes.find((n) => idsMatch(n.ID, candidateId))?.Name ?? candidateId;
  }

  public OnKeyDown(event: KeyboardEvent): void {
    if (!this.keyboardNavigation) return;
    if (this.KeyboardMoveSourceId) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.CancelKeyboardMove();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
        event.preventDefault();
        const len = Math.max(1, this.KeyboardMoveCandidateIds.length);
        this.KeyboardMoveCandidateIndex = (this.KeyboardMoveCandidateIndex + 1) % len;
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const len = Math.max(1, this.KeyboardMoveCandidateIds.length);
        this.KeyboardMoveCandidateIndex = (this.KeyboardMoveCandidateIndex - 1 + len) % len;
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const src = this.KeyboardMoveSourceId;
        const target = this.ActiveMoveCandidateId ?? null;
        this.CancelKeyboardMove();
        this.ReparentNode(src, target);
      }
    }
  }

  // --------------- Private helpers ---------------

  private scheduleSync(): void {
    if (this.controller && !this.syncingFromController) {
      this.syncController();
    }
  }

  private syncController(): void {
    if (!this.controller) return;
    if (this.hasCompletedInitialFit) {
      this.mirrorControllerViewport();
    }
    this.clearEmbeddedViews();
    this.nodeInputMap.clear();

    const records: DisplayRecord[] = [];
    for (const node of this.nodes) {
      this.nodeInputMap.set(node.ID, node);
      records.push({
        ID: node.ID,
        Name: node.Name,
        ParentID: node.ParentID,
        Subtitle: node.Subtitle ?? '',
        Icon: node.Icon ?? this.defaultIcon,
        Color: node.Color ?? this.defaultColor,
      });
    }

    this.controller.SetChromeOptions({
      ShowToolbar: this.showToolbar,
      ShowOrientationSwitcher: this.showOrientationSwitcher,
      ShowExportActions: this.showExportActions,
      RadialStepPx: this.radialStepPx,
      OnExportAction: (format) => this.handleControllerExportAction(format),
      OnOrientationAction: (prev, next) => this.handleControllerOrientationAction(prev, next),
      OnViewportChange: (vp) => this.handleControllerViewportChange(vp),
    });

    this.syncingFromController = true;
    try {
      this.controller.SetGroups(this.toGroupDescriptors());
      this.controller.Update({
        Records: records,
        KeyField: 'ID',
        AriaLabel: this.ariaLabel,
        AriaLabelledBy: this._ariaLabelledBy,
        Summary: this._summary,
        HideTableToggle: this._hideTableToggle,
        KeyboardNavigation: this.keyboardNavigation,
        EmptyMessage: this.emptyMessage,
        Config: this.buildControllerConfig(),
        Slots: this.buildSlotHooks(),
      });

      if (this.searchQuery) {
        this.controller.SetSearchQuery(this.searchQuery);
      }
      if (this.selectedNodeId) {
        this.controller.SelectItems([this.selectedNodeId]);
      }
    } finally {
      this.syncingFromController = false;
    }

    this.mirrorControllerLayout();
    this.applySavedTransformIfInitialized();
  }

  private toGroupDescriptors(): HierarchyGroupDescriptor[] {
    return this.groups.map((g) => ({
      ID: g.ID,
      Label: g.Label,
      Kind: g.Kind,
      Subtitle: g.Subtitle,
      ParentGroupID: g.ParentGroupID,
      MemberNodeIds: g.MemberNodeIds,
      AccentColor: g.AccentColor,
    }));
  }

  private buildControllerConfig(): HierarchyViewConfigSpec {
    return {
      parentField: 'ParentID',
      nameField: 'Name',
      subtitleField: 'Subtitle',
      iconField: 'Icon',
      colorField: 'Color',
      orientation: this.orientation,
      nodeStyle: this.nodeStyle,
      allowDragDropReparent: this.allowDragDropReparent,
      showSearch: this.showSearch,
      nodeWidth: this.nodeWidth,
      nodeHeight: this.nodeHeight,
      siblingSpacing: this.siblingSpacing,
      levelSpacing: this.levelSpacing,
      initialExpandDepth: 0,
      collapsedNodeIds: Array.from(this.collapsedIds),
      focusRecordId: this.focusNodeId,
      ...(this.configOverride ?? {}),
    };
  }

  private buildSlotHooks(): Partial<HierarchySlotHooks> {
    const slots: Partial<HierarchySlotHooks> = {};
    const nodeTpl = this.EffectiveNodeTemplate;
    if (nodeTpl) {
      slots.RenderNodeCard = (container, positioned) => {
        const rendered = this.toRenderedNode(positioned);
        this.mountTemplate(container, nodeTpl, this.BuildNodeSlotContext(rendered));
      };
    }
    const detailTpl = this.EffectiveDetailDrawerTemplate;
    if (detailTpl) {
      slots.RenderDetailPanel = (container, positioned) => {
        const rendered = this.toRenderedNode(positioned);
        this.mountTemplate(container, detailTpl, this.BuildNodeSlotContext(rendered));
      };
    }
    const emptyTpl = this.EffectiveEmptyTemplate;
    if (emptyTpl) {
      slots.RenderEmpty = (container) => {
        this.mountTemplate(container, emptyTpl, undefined);
      };
    }
    const toolbarTpl = this.EffectiveToolbarActionsTemplate;
    if (toolbarTpl) {
      slots.RenderToolbar = (container) => {
        this.mountTemplate(container, toolbarTpl, this.ToolbarContext);
      };
    }
    return slots;
  }

  private wireControllerEvents(): void {
    if (!this.controller) return;

    this.controller.On('BeforeRefresh', () => {
      this.clearEmbeddedViews();
    });

    this.controller.On('AfterViewportChange', () => {
      if (this.syncingFromController) return;
      this.mirrorControllerViewport();
      this.ZoomChange.emit(this.zoomLevel);
      this.cdr.markForCheck();
    });

    this.controller.On('BeforeNodeSelect', (args) => {
      const rendered = this.findRenderedNode(args.NodeId);
      if (!rendered) return;
      const before = new BeforeHierarchyNodeSelectEventArgs(this, rendered);
      this.BeforeNodeSelect.emit(before);
      if (before.Cancel) {
        args.Cancel = true;
        args.CancelReason = before.CancelReason;
      }
    });

    this.controller.On('AfterNodeSelect', (args) => {
      this.selectedNodeId = args.NodeId;
      const rendered = this.findRenderedNode(args.NodeId);
      if (rendered) {
        this.AfterNodeSelect.emit(new AfterHierarchyNodeSelectEventArgs(this, rendered));
      }
      this.cdr.markForCheck();
    });

    this.controller.On('BeforeNodeToggle', (args) => {
      const rendered = this.findRenderedNode(args.NodeId);
      if (!rendered) return;
      if (args.Collapsing) {
        const before = new BeforeHierarchyNodeCollapseEventArgs(this, rendered);
        this.BeforeNodeCollapse.emit(before);
        if (before.Cancel) {
          args.Cancel = true;
          args.CancelReason = before.CancelReason;
        }
      } else {
        const before = new BeforeHierarchyNodeExpandEventArgs(this, rendered);
        this.BeforeNodeExpand.emit(before);
        if (before.Cancel) {
          args.Cancel = true;
          args.CancelReason = before.CancelReason;
        }
      }
    });

    this.controller.On('AfterNodeToggle', (args) => {
      if (args.Collapsed) {
        this.collapsedIds.add(args.NodeId);
      } else {
        this.collapsedIds.delete(args.NodeId);
      }
      this.mirrorControllerLayout();
      const rendered = this.findRenderedNode(args.NodeId);
      if (rendered) {
        if (args.Collapsed) {
          this.AfterNodeCollapse.emit(new AfterHierarchyNodeCollapseEventArgs(this, rendered));
        } else {
          this.AfterNodeExpand.emit(new AfterHierarchyNodeExpandEventArgs(this, rendered));
        }
      }
      this.cdr.markForCheck();
    });

    this.controller.On('BeforeNodeReparent', (args) => {
      const rendered = this.findRenderedNode(args.NodeId) ?? this.buildFallbackRenderedNode(args.NodeId);
      if (!rendered) return;
      const newParent = args.NextParentId ? this.findRenderedNode(args.NextParentId) : null;
      const before = new BeforeNodeReparentEventArgs(
        this,
        rendered,
        args.PreviousParentId,
        args.NextParentId,
        newParent,
      );
      this.BeforeNodeReparent.emit(before);
      if (before.Cancel) {
        args.Cancel = true;
        args.CancelReason = before.CancelReason;
      }
    });

    this.controller.On('AfterNodeReparent', (args) => {
      this.syncingFromController = true;
      try {
        this.nodes = this.nodes.map((n) =>
          idsMatch(n.ID, args.NodeId) ? { ...n, ParentID: args.NextParentId } : n,
        );
        this.nodeInputMap.clear();
        for (const n of this.nodes) this.nodeInputMap.set(n.ID, n);
        this.mirrorControllerLayout();
        const rendered = this.findRenderedNode(args.NodeId) ?? this.buildFallbackRenderedNode(args.NodeId);
        const newParent = args.NextParentId ? this.findRenderedNode(args.NextParentId) : null;
        if (rendered) {
          this.AfterNodeReparent.emit(
            new AfterNodeReparentEventArgs(this, rendered, args.PreviousParentId, args.NextParentId, newParent),
          );
        }
      } finally {
        this.syncingFromController = false;
      }
      this.cdr.markForCheck();
    });
  }

  private handleControllerExportAction(format: HierarchyCanvasExportFormat): void {
    const evt = new HierarchyExportRequestedEventArgs(this, format);
    this.ExportRequested.emit(evt);
    if (evt.Cancel) return;
    const doc = this.l1HostRef?.nativeElement?.ownerDocument;
    const fileName = BuildHierarchyExportFileName(this.ariaLabel, format);
    if (format === 'svg') {
      try {
        const svg = this.ExportAsSVG();
        if (!svg) {
          this.controller?.AnnounceStatus('SVG export failed: no hierarchy content available.', 'assertive');
          return;
        }
        const ok = DownloadHierarchyExportFile(svg, 'image/svg+xml;charset=utf-8', fileName, doc);
        this.controller?.AnnounceStatus(
          ok ? `Downloaded ${fileName}.` : 'SVG export failed: browser download API is unavailable.',
          ok ? 'polite' : 'assertive',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.controller?.AnnounceStatus(`SVG export failed: ${msg}`, 'assertive');
      }
      return;
    }

    void this.ExportAsPNG()
      .then((result) => {
        if (!result || result.Bytes.byteLength === 0) {
          this.controller?.AnnounceStatus('PNG export failed: empty PNG output.', 'assertive');
          return;
        }
        const ok = DownloadHierarchyExportFile(result.Blob, result.MimeType, fileName, doc);
        this.controller?.AnnounceStatus(
          ok ? `Downloaded ${fileName}.` : 'PNG export failed: browser download API is unavailable.',
          ok ? 'polite' : 'assertive',
        );
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.controller?.AnnounceStatus(`PNG export failed: ${msg}`, 'assertive');
      });
  }

  private handleControllerViewportChange(vp: { X: number; Y: number; Scale: number }): void {
    if (this.syncingFromController || !this.hasCompletedInitialFit) return;
    this.panX = vp.X;
    this.panY = vp.Y;
    this.zoomLevel = vp.Scale;
    this.CanvasTransform =
      this.controller?.CanvasTransform ??
      `translate(${vp.X.toFixed(1)}, ${vp.Y.toFixed(1)}) scale(${vp.Scale.toFixed(3)})`;
  }

  private handleControllerOrientationAction(
    prev: HierarchyCanvasOrientation,
    next: HierarchyCanvasOrientation,
  ): void {
    if (this.syncingFromController) return;
    this.orientation = next;
    this.mirrorControllerLayout();
    this.mirrorControllerViewport();
    this.OrientationChange.emit(new HierarchyOrientationChangeEventArgs(this, prev, next));
    this.cdr.markForCheck();
  }

  private attachHostListeners(hostEl: HTMLElement): void {
    const onClick = (ev: Event): void => {
      if (!(ev instanceof MouseEvent)) return;
      const card = (ev.target as Element | null)?.closest<HTMLElement>('[data-node-id]');
      const nodeId = card?.getAttribute('data-node-id');
      if (!nodeId) return;
      const rendered = this.findRenderedNode(nodeId);
      if (rendered) {
        this.NodeClick.emit(new HierarchyNodeInteractionEventArgs(this, rendered, ev));
      }
    };
    const onDblClick = (ev: Event): void => {
      if (!(ev instanceof MouseEvent)) return;
      const card = (ev.target as Element | null)?.closest<HTMLElement>('[data-node-id]');
      const nodeId = card?.getAttribute('data-node-id');
      if (!nodeId) return;
      const rendered = this.findRenderedNode(nodeId);
      if (rendered) {
        this.NodeDoubleClick.emit(new HierarchyNodeInteractionEventArgs(this, rendered, ev));
      }
    };
    const onKeyDown = (ev: Event): void => {
      if (ev instanceof KeyboardEvent) {
        this.OnKeyDown(ev);
      }
    };

    hostEl.addEventListener('click', onClick);
    hostEl.addEventListener('dblclick', onDblClick);
    hostEl.addEventListener('keydown', onKeyDown);

    this.hostCleanups.push(
      () => hostEl.removeEventListener('click', onClick),
      () => hostEl.removeEventListener('dblclick', onDblClick),
      () => hostEl.removeEventListener('keydown', onKeyDown),
    );
  }

  private mirrorControllerLayout(): void {
    const layout = this.controller?.Layout;
    if (!layout) {
      this.RenderedNodes = [];
      this.RenderedLinks = [];
      this.RenderedGroups = [];
      this.MatchingNodeCount = 0;
      return;
    }
    const matchedIds = new Set(layout.Nodes.filter((n) => n.IsMatched || n.IsOnMatchPath).map((n) => n.ID));
    this.RenderedNodes = layout.Nodes.map((n) => this.toRenderedNode(n));
    this.RenderedLinks = layout.Links.map((link) => this.toCanvasLink(link, matchedIds));
    this.RenderedGroups = layout.Groups.map((g) => this.toRenderedGroup(g));
    this.MatchingNodeCount = layout.MatchedNodeIds.length;
  }

  private mirrorControllerViewport(): void {
    if (!this.controller) return;
    const vp = this.controller.Viewport;
    this.panX = vp.X;
    this.panY = vp.Y;
    this.zoomLevel = vp.Scale;
    this.CanvasTransform = this.controller.CanvasTransform;
  }

  private toRenderedGroup(group: PositionedHierarchyGroup): HierarchyCanvasRenderedGroup {
    return {
      ID: group.ID,
      Label: group.Label,
      Kind: group.Kind,
      Subtitle: group.Subtitle,
      ParentGroupID: group.ParentGroupID,
      MemberNodeIds: [...group.MemberNodeIds],
      X: group.X,
      Y: group.Y,
      Width: group.Width,
      Height: group.Height,
      HeaderHeight: group.HeaderHeight,
      AccentColor: group.AccentColor,
    };
  }

  private toCanvasLink(link: PositionedHierarchyLink, matchedIds: ReadonlySet<string>): HierarchyCanvasLink {
    return {
      Key: `${link.ParentID}->${link.ChildID}`,
      ParentID: link.ParentID,
      ChildID: link.ChildID,
      PathData: link.PathD ?? `M ${link.X1} ${link.Y1} L ${link.X2} ${link.Y2}`,
      IsOnMatchPath: matchedIds.has(link.ParentID) && matchedIds.has(link.ChildID),
      Degraded: link.Degraded,
    };
  }

  private toRenderedNode(pos: PositionedHierarchyNode): HierarchyCanvasRenderedNode<TData> {
    const input = this.nodeInputMap.get(pos.ID);
    return {
      ID: pos.ID,
      Name: pos.Name,
      ParentID: pos.ParentKey,
      Subtitle: input?.Subtitle ?? pos.Subtitle,
      Icon: input?.Icon ?? pos.Icon ?? this.defaultIcon,
      Color: input?.Color ?? pos.Color ?? this.defaultColor,
      X: pos.X,
      Y: pos.Y,
      Depth: pos.Depth,
      DirectChildCount: pos.DirectChildCount,
      TotalDescendantCount: pos.TotalDescendantCount,
      IsExpanded: pos.IsExpanded,
      IsSelected: this.selectedNodeId !== null && idsMatch(this.selectedNodeId, pos.ID),
      IsMatched: pos.IsMatched,
      IsOnMatchPath: pos.IsOnMatchPath,
      IsFocusRoot: this.focusNodeId !== null && idsMatch(this.focusNodeId, pos.ID),
      Data: input?.Data,
    };
  }

  private findRenderedNode(nodeId: string): HierarchyCanvasRenderedNode<TData> | null {
    return this.RenderedNodes.find((n) => idsMatch(n.ID, nodeId)) ?? null;
  }

  private buildFallbackRenderedNode(nodeId: string): HierarchyCanvasRenderedNode<TData> | null {
    const input = this.nodes.find((n) => idsMatch(n.ID, nodeId));
    if (!input) return null;
    return {
      ID: input.ID,
      Name: input.Name,
      ParentID: input.ParentID ?? null,
      Subtitle: input.Subtitle,
      Icon: input.Icon ?? this.defaultIcon,
      Color: input.Color ?? this.defaultColor,
      X: 0,
      Y: 0,
      Depth: 0,
      DirectChildCount: 0,
      TotalDescendantCount: 0,
      IsExpanded: !this.collapsedIds.has(input.ID),
      IsSelected: this.selectedNodeId !== null && idsMatch(this.selectedNodeId, input.ID),
      IsMatched: false,
      IsOnMatchPath: false,
      IsFocusRoot: this.focusNodeId !== null && idsMatch(this.focusNodeId, input.ID),
      Data: input.Data,
    };
  }

  private seedCollapsedIdsFromInitialDepth(): void {
    this.hasSeededInitialExpandDepth = true;
    const layout = HierarchyLayoutEngine.BuildLayout(
      this.nodes.map((n) => ({
        ID: n.ID,
        Name: n.Name,
        ParentID: n.ParentID,
      })),
      {
        Orientation: this.orientation,
        NodeWidth: this.nodeWidth,
        NodeHeight: this.nodeHeight,
      },
    );
    this.collapsedIds.clear();
    for (const n of layout.Nodes) {
      if (n.Depth >= this.initialExpandDepth && n.DirectChildCount > 0) {
        this.collapsedIds.add(n.ID);
      }
    }
  }

  private applyInitialFit(): void {
    this.hasCompletedInitialFit = true;
    if (this.hasExplicitZoomInput) {
      this.fitViewport(false, this.zoomLevel);
    } else {
      this.fitViewport(false);
    }
  }

  private applySavedTransformIfInitialized(): void {
    if (this.hasCompletedInitialFit) {
      this.applyViewportToController(this.panX, this.panY, this.zoomLevel);
    }
  }

  private fitViewport(emitZoom: boolean, preserveScale?: number): void {
    if (!this.controller) return;
    this.syncingFromController = true;
    try {
      const fitted = this.controller.FitViewport(false, preserveScale);
      if (!fitted) return;
      this.mirrorControllerViewport();
    } finally {
      this.syncingFromController = false;
    }
    if (emitZoom) {
      this.ZoomChange.emit(this.zoomLevel);
    }
  }

  private applyViewportToController(x: number, y: number, scale: number): void {
    if (!this.controller) return;
    this.syncingFromController = true;
    try {
      this.controller.SetViewport({ X: x, Y: y, Scale: scale }, false);
      this.mirrorControllerViewport();
    } finally {
      this.syncingFromController = false;
    }
  }

  private mountTemplate<TCtx>(
    container: HTMLElement,
    template: TemplateRef<TCtx>,
    context: TCtx,
  ): void {
    const view = this.vcr.createEmbeddedView(template, context);
    view.detectChanges();
    for (const rootNode of view.rootNodes) {
      container.appendChild(rootNode as Node);
    }
    this.embeddedViews.push(view);
  }

  private clearEmbeddedViews(): void {
    for (const view of this.embeddedViews) {
      view.destroy();
    }
    this.embeddedViews.length = 0;
  }
}
