import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ContentChild,
  ElementRef,
  EmbeddedViewRef,
  EventEmitter,
  HostListener,
  Input,
  OnDestroy,
  Output,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  inject,
} from '@angular/core';
import type {
  ClusterHullSummary,
  ClusterViewConfigSpec,
  DisplayFieldValue,
  DisplayRecord,
} from '@memberjunction/display-core';
import {
  MJClusterScatterController,
  type AfterClusterSelectEventArgs,
  type BeforeClusterSelectEventArgs,
  type ClusterScatterSlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterPointClickEventArgs,
  AfterPointHoverEventArgs,
  AfterViewportChangeEventArgs,
  BeforePointClickEventArgs,
  BeforePointHoverEventArgs,
  BeforeViewportZoomEventArgs,
  ClusterLabelEditedEventArgs,
  ClusterSelectedEventArgs,
  ClusterSelectionChangedEventArgs,
} from './cluster-scatter.events';
import {
  DEFAULT_CLUSTER_SCATTER_COLORS,
  type ClusterPointSlotContext,
  type ClusterScatterCluster,
  type ClusterScatterPoint,
  type ClusterScatterState,
  type ClusterViewportRect,
  type ClusterViewportTransform,
} from './cluster-scatter.types';

const DEFAULT_WIDTH = 1000; // Default logical SVG viewport width
const DEFAULT_HEIGHT = 700; // Default logical SVG viewport height
const KEYBOARD_ZOOM_IN_FACTOR = 0.85; // Multiplicative shrink factor for zoom in
const KEYBOARD_ZOOM_OUT_FACTOR = 1.15; // Multiplicative expand factor for zoom out
const CLUSTER_ZOOM_PADDING = 80; // Logical viewBox padding around a zoomed cluster
const DEFAULT_YAW = 0.6; // Default 3D camera yaw in radians
const DEFAULT_PITCH = 0.45; // Default 3D camera pitch in radians
const INTERNAL_KEY_FIELD = '__mj_cluster_key'; // Synthetic key field passed to MJClusterScatterController
const INTERNAL_X_FIELD = '__mj_cluster_x'; // Synthetic X field passed to MJClusterScatterController
const INTERNAL_Y_FIELD = '__mj_cluster_y'; // Synthetic Y field passed to MJClusterScatterController
const INTERNAL_CLUSTER_FIELD = '__mj_cluster_id'; // Synthetic cluster ID field passed to MJClusterScatterController
const INTERNAL_LABEL_FIELD = 'Name'; // Label field resolved by MJClusterScatterController

/**
 * Pure L1A thin Angular containment shell over `@memberjunction/display-core/dom`
 * `MJClusterScatterController`. Zero recreated SVG/DOM or duplicated CSS — all D3
 * scatter rendering, convex hulls, centroids, k-NN connectors, legend pills, zoom/pan,
 * hover tooltips, and WCAG 2.1 AA sr-only data table come directly from `MJClusterScatterController`
 * and `@memberjunction/display-core/display-widgets.css`.
 */
@Component({
  selector: 'mj-cluster-scatter-canvas',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-cluster-scatter-canvas' },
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
export class ClusterScatterCanvasComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly vcr = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true })
  private l1Host?: ElementRef<HTMLDivElement>;

  // ---- Data Inputs ----
  private _points: ClusterScatterPoint[] = [];
  @Input()
  public get Points(): ClusterScatterPoint[] {
    return this._points;
  }
  public set Points(value: ClusterScatterPoint[]) {
    this._points = value ?? [];
    this.rebuildPointLookup();
    if (this._points.length === 0) {
      this.SelectedPoint = null;
      this.HoveredPoint = null;
      this.ShowDetailPanel = false;
    }
    this.syncController();
    this.cdr.markForCheck();
  }

  private _clusters: ClusterScatterCluster[] = [];
  @Input()
  public get Clusters(): ClusterScatterCluster[] {
    return this._clusters;
  }
  public set Clusters(value: ClusterScatterCluster[]) {
    this._clusters = value ?? [];
    if (
      this._clusters.length === 0 ||
      (this.EditingClusterId !== null && !this._clusters.some((c) => c.Id === this.EditingClusterId))
    ) {
      this.EditingClusterId = null;
      this.EditingLabelDraft = '';
    }
    this.syncController();
    this.cdr.markForCheck();
  }

  private _config?: Partial<ClusterViewConfigSpec>;
  @Input()
  public get Config(): Partial<ClusterViewConfigSpec> | undefined {
    return this._config;
  }
  public set Config(value: Partial<ClusterViewConfigSpec> | undefined) {
    this._config = value;
    this.syncController();
  }

  private _colorBy: 'cluster' | 'entity' = 'cluster';
  @Input()
  public get ColorBy(): 'cluster' | 'entity' {
    return this._colorBy;
  }
  public set ColorBy(value: 'cluster' | 'entity') {
    this._colorBy = value ?? 'cluster';
    this.syncController();
  }

  private _isLoading: boolean = false;
  @Input()
  public get IsLoading(): boolean {
    return this._isLoading;
  }
  public set IsLoading(value: boolean) {
    const next = Boolean(value);
    if (this._isLoading !== next) {
      this._isLoading = next;
      this.syncController();
      this.cdr.markForCheck();
    }
  }

  @Input() DotRadius: number = 5;
  @Input() DotOpacity: number = 0.75;
  @Input() HighlightRadius: number = 8;

  private _showLegend: boolean = true;
  @Input()
  public get ShowLegend(): boolean {
    return this._showLegend;
  }
  public set ShowLegend(value: boolean) {
    const next = value !== false;
    if (this._showLegend !== next) {
      this._showLegend = next;
      this.syncController();
      this.cdr.markForCheck();
    }
  }
  @Input() ShowTooltip: boolean = true;
  @Input() TooltipFields: string[] = [];
  @Input() FieldPriority: string[] = [];
  @Input() FieldDisplayNames: Record<string, string> = {};
  @Input() ColorPalette: string[] = [];
  @Input() EnableZoom: boolean = true;
  @Input() EnablePan: boolean = true;
  @Input() AnimateTransitions: boolean = true;

  private _selectedPointIds: Set<string> = new Set<string>();
  @Input()
  public get SelectedPointIds(): Set<string> {
    return this._selectedPointIds;
  }
  public set SelectedPointIds(value: Set<string>) {
    this._selectedPointIds = value ? new Set(value) : new Set<string>();
    if (this.controller && !this.controller.IsDestroyed) {
      if (this._selectedPointIds.size > 0) {
        this.controller.SelectItems(Array.from(this._selectedPointIds));
      } else {
        this.controller.ClearSelection();
      }
      this.controller.Refresh();
    }
  }

  private _showConvexHulls: boolean = true;
  @Input()
  public get ShowConvexHulls(): boolean {
    return this._showConvexHulls;
  }
  public set ShowConvexHulls(value: boolean) {
    if (this._showConvexHulls !== value) {
      this._showConvexHulls = Boolean(value);
      this.syncController();
    }
  }

  private _showOutlierCallouts: boolean = true;
  @Input()
  public get ShowOutlierCallouts(): boolean {
    return this._showOutlierCallouts;
  }
  public set ShowOutlierCallouts(value: boolean) {
    if (this._showOutlierCallouts !== value) {
      this._showOutlierCallouts = Boolean(value);
      this.syncController();
    }
  }

  private _showSemanticLabels: boolean = true;
  @Input()
  public get ShowSemanticLabels(): boolean {
    return this._showSemanticLabels;
  }
  public set ShowSemanticLabels(value: boolean) {
    if (this._showSemanticLabels !== value) {
      this._showSemanticLabels = Boolean(value);
      this.syncController();
    }
  }

  @Input() NeighborHighlightCount: number = 5;
  @Input() MinZoom: number = 0.5;
  @Input() MaxZoom: number = 10;

  private _ariaLabel: string = 'Cluster scatter plot';
  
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
    return this._ariaLabel;
  }
  public set AriaLabel(value: string) {
    this._ariaLabel = value || 'Cluster scatter plot';
    this.syncController();
  }

  private _keyboardNavigation: boolean = true;
  @Input()
  public get KeyboardNavigation(): boolean {
    return this._keyboardNavigation;
  }
  public set KeyboardNavigation(value: boolean) {
    this._keyboardNavigation = Boolean(value);
    this.syncController();
  }

  private _hideTableToggle: boolean = false;
  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    const next = Boolean(value);
    if (this._hideTableToggle !== next) {
      this._hideTableToggle = next;
      this.syncController();
    }
  }

  // ---- TemplateRef Slots ----
  @Input() EmptyTemplate?: TemplateRef<void>;
  @Input() LoadingTemplate?: TemplateRef<void>;
  @Input() TooltipTemplate?: TemplateRef<ClusterPointSlotContext>;
  @Input() DetailCardTemplate?: TemplateRef<ClusterPointSlotContext>;

  @ContentChild('emptyTemplate') ContentEmptyTemplate?: TemplateRef<void>;
  @ContentChild('loadingTemplate') ContentLoadingTemplate?: TemplateRef<void>;
  @ContentChild('tooltipTemplate') ContentTooltipTemplate?: TemplateRef<ClusterPointSlotContext>;
  @ContentChild('detailCardTemplate') ContentDetailCardTemplate?: TemplateRef<ClusterPointSlotContext>;

  // ---- Canonical L0 Outputs ----
  @Output() BeforePointClick = new EventEmitter<BeforePointClickEventArgs<ClusterScatterCanvasComponent>>();
  @Output() AfterPointClick = new EventEmitter<AfterPointClickEventArgs<ClusterScatterCanvasComponent>>();
  @Output() BeforePointHover = new EventEmitter<BeforePointHoverEventArgs<ClusterScatterCanvasComponent>>();
  @Output() AfterPointHover = new EventEmitter<AfterPointHoverEventArgs<ClusterScatterCanvasComponent>>();
  @Output() BeforeZoom = new EventEmitter<BeforeViewportZoomEventArgs<ClusterScatterCanvasComponent>>();
  @Output() ViewportChanged = new EventEmitter<AfterViewportChangeEventArgs<ClusterScatterCanvasComponent>>();
  @Output() SelectionChanged = new EventEmitter<ClusterSelectionChangedEventArgs<ClusterScatterCanvasComponent>>();
  @Output() ClusterSelected = new EventEmitter<ClusterSelectedEventArgs<ClusterScatterCanvasComponent>>();
  @Output() LabelEdited = new EventEmitter<ClusterLabelEditedEventArgs<ClusterScatterCanvasComponent>>();
  @Output() OpenRecordRequested = new EventEmitter<ClusterScatterPoint>();

  // ---- Public State (backward-compatible delegation surface) ----
  public ViewBox: number[] = [0, 0, DEFAULT_WIDTH, DEFAULT_HEIGHT];
  public Yaw: number = DEFAULT_YAW;
  public Pitch: number = DEFAULT_PITCH;
  public HoveredPoint: ClusterScatterPoint | null = null;
  public SelectedPoint: ClusterScatterPoint | null = null;
  public HighlightedKey: string | null = null;
  public ShowDetailPanel: boolean = false;
  public ClusterMembersExpanded: boolean = true;
  public EditingClusterId: number | null = null;
  public EditingLabelDraft: string = '';
  public ShowAccessibleTable: boolean = false;
  public LiveAnnouncement: string = '';

  private controller: MJClusterScatterController | null = null;
  private slotViews = new Map<string, EmbeddedViewRef<unknown>>();
  private pointByKey = new Map<string, ClusterScatterPoint>();
  private focusedPointIndex: number = -1;

  /** Underlying pure L1 `MJClusterScatterController` instance once mounted. */
  public get Controller(): MJClusterScatterController | null {
    return this.controller;
  }

  public get ClusterHulls(): readonly ClusterHullSummary[] {
    return this.controller?.Hulls ?? [];
  }

  public get ViewBoxString(): string {
    return this.ViewBox.join(' ');
  }

  public get Is3D(): boolean {
    return this._points.some((p) => p.Z != null);
  }

  public get RenderPoints(): ClusterScatterPoint[] {
    if (!this.Is3D) return this._points;
    return [...this._points].sort((a, b) => (a.Z ?? 0) - (b.Z ?? 0));
  }

  public get ClusterMembers(): ClusterScatterPoint[] {
    if (!this.SelectedPoint) return [];
    const cid = this.SelectedPoint.ClusterId;
    return this._points.filter((p) => p.ClusterId === cid);
  }

  public get EffectiveEmptyTemplate(): TemplateRef<void> | undefined {
    return this.EmptyTemplate ?? this.ContentEmptyTemplate;
  }

  public get EffectiveLoadingTemplate(): TemplateRef<void> | undefined {
    return this.LoadingTemplate ?? this.ContentLoadingTemplate;
  }

  public get EffectiveTooltipTemplate(): TemplateRef<ClusterPointSlotContext> | undefined {
    return this.TooltipTemplate ?? this.ContentTooltipTemplate;
  }

  public get EffectiveDetailCardTemplate(): TemplateRef<ClusterPointSlotContext> | undefined {
    return this.DetailCardTemplate ?? this.ContentDetailCardTemplate;
  }

  public ngAfterViewInit(): void {
    this.mountController();
  }

  public ngOnDestroy(): void {
    this.destroyAllSlotViews();
    if (this.controller) {
      this.controller.Destroy();
      this.controller = null;
    }
  }

  // ---- Imperative Public API ----

  public Refresh(): void {
    if (this.controller && !this.controller.IsDestroyed) {
      this.syncController();
      this.controller.Refresh();
    }
    this.cdr.markForCheck();
  }

  public ZoomIn(): void {
    if (!this.EnableZoom) return;
    const proposed = this.computeZoomedViewport(KEYBOARD_ZOOM_IN_FACTOR);
    if (!this.applyViewportWithCancelCheck(proposed)) return;
    this.controller?.ZoomIn();
  }

  public ZoomOut(): void {
    if (!this.EnableZoom) return;
    const proposed = this.computeZoomedViewport(KEYBOARD_ZOOM_OUT_FACTOR);
    if (!this.applyViewportWithCancelCheck(proposed)) return;
    this.controller?.ZoomOut();
  }

  public ResetViewport(): void {
    const proposed: ClusterViewportRect = { MinX: 0, MinY: 0, Width: DEFAULT_WIDTH, Height: DEFAULT_HEIGHT };
    if (!this.applyViewportWithCancelCheck(proposed)) return;
    this.controller?.ResetViewport();
  }

  public ResetZoom(): void {
    this.ResetViewport();
  }

  public FitToView(): void {
    this.controller?.FitToView();
    this.ResetViewport();
  }

  public ResetRotation(): void {
    this.Yaw = DEFAULT_YAW;
    this.Pitch = DEFAULT_PITCH;
    this.cdr.markForCheck();
  }

  public GetViewportTransform(): ClusterViewportTransform {
    const scale = this.ViewBox[2] > 0 ? DEFAULT_WIDTH / this.ViewBox[2] : 1;
    return {
      TranslateX: -this.ViewBox[0] * scale,
      TranslateY: -this.ViewBox[1] * scale,
      Scale: scale,
    };
  }

  public SetViewportTransform(vt: ClusterViewportTransform): void {
    const safeScale = vt.Scale > 0 ? vt.Scale : 1;
    const width = DEFAULT_WIDTH / safeScale;
    const height = DEFAULT_HEIGHT / safeScale;
    const minX = -vt.TranslateX / safeScale;
    const minY = -vt.TranslateY / safeScale;
    this.ViewBox = [minX, minY, width, height];
    this.ViewportChanged.emit(
      new AfterViewportChangeEventArgs(this, { MinX: minX, MinY: minY, Width: width, Height: height }),
    );
    this.cdr.markForCheck();
  }

  public ZoomToCluster(clusterId: number): void {
    const members = this._points.filter((p) => p.ClusterId === clusterId);
    if (members.length === 0) return;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of members) {
      if (p.X < minX) minX = p.X;
      if (p.X > maxX) maxX = p.X;
      if (p.Y < minY) minY = p.Y;
      if (p.Y > maxY) maxY = p.Y;
    }
    const vx = minX - CLUSTER_ZOOM_PADDING;
    const vy = minY - CLUSTER_ZOOM_PADDING;
    const vw = Math.max(1, maxX - minX + CLUSTER_ZOOM_PADDING * 2);
    const vh = Math.max(1, maxY - minY + CLUSTER_ZOOM_PADDING * 2);
    this.applyViewportWithCancelCheck({ MinX: vx, MinY: vy, Width: vw, Height: vh });
  }

  public GetVisiblePoints(): ClusterScatterPoint[] {
    const [minX, minY, w, h] = this.ViewBox;
    const maxX = minX + w;
    const maxY = minY + h;
    return this._points.filter((p) => p.X >= minX && p.X <= maxX && p.Y >= minY && p.Y <= maxY);
  }

  public SelectItems(ids: readonly string[]): void {
    this._selectedPointIds = new Set(ids);
    this.HighlightedKey = ids.length > 0 ? ids[0] : null;
    this.SelectedPoint = this.HighlightedKey ? (this.pointByKey.get(this.HighlightedKey) ?? null) : null;
    this.controller?.SelectItems(ids);
    this.SelectionChanged.emit(new ClusterSelectionChangedEventArgs(this, this._selectedPointIds));
    this.cdr.markForCheck();
  }

  public ClearSelection(): void {
    this._selectedPointIds = new Set<string>();
    this.SelectedPoint = null;
    this.HighlightedKey = null;
    this.ShowDetailPanel = false;
    this.controller?.ClearSelection();
    this.SelectionChanged.emit(new ClusterSelectionChangedEventArgs(this, this._selectedPointIds));
    this.cdr.markForCheck();
  }

  public HighlightCluster(clusterId: number): void {
    const ids = this._points.filter((p) => p.ClusterId === clusterId).map((p) => p.VectorKey);
    this.SelectItems(ids);
    const cluster = this._clusters.find((c) => c.Id === clusterId);
    this.ClusterSelected.emit(
      new ClusterSelectedEventArgs(
        this,
        clusterId,
        cluster?.Label ?? `Cluster ${clusterId + 1}`,
        this.GetClusterColor(clusterId),
        ids.length,
      ),
    );
  }

  public ExportSVG(): string {
    const svg = this.l1Host?.nativeElement?.querySelector('svg');
    return svg ? svg.outerHTML : '';
  }

  public CloseDetailPanel(): void {
    this.ShowDetailPanel = false;
    this.SelectedPoint = null;
    this.cdr.markForCheck();
  }

  public ToggleAccessibleTable(): void {
    this.ShowAccessibleTable = !this.ShowAccessibleTable;
    this.applyAccessibleTableVisibility();
    this.LiveAnnouncement = this.ShowAccessibleTable ? 'Cluster data table shown.' : 'Cluster data table hidden.';
    this.cdr.markForCheck();
  }

  public ToggleClusterMembers(): void {
    this.ClusterMembersExpanded = !this.ClusterMembersExpanded;
    this.cdr.markForCheck();
  }

  public CommitLabelEdit(cluster: ClusterScatterCluster): void {
    const nextLabel = this.EditingLabelDraft.trim();
    const oldLabel = cluster.Label;
    this.EditingClusterId = null;
    this.EditingLabelDraft = '';
    if (nextLabel && nextLabel !== oldLabel) {
      cluster.Label = nextLabel;
      this.LabelEdited.emit(new ClusterLabelEditedEventArgs(this, cluster.Id, oldLabel, nextLabel));
      this.syncController();
    }
    this.cdr.markForCheck();
  }

  public CancelLabelEdit(): void {
    this.EditingClusterId = null;
    this.EditingLabelDraft = '';
    this.cdr.markForCheck();
  }

  public GetState(): ClusterScatterState {
    return {
      Viewport: this.GetViewportTransform(),
      SelectedPointIds: Array.from(this._selectedPointIds),
      Yaw: this.Yaw,
      Pitch: this.Pitch,
    };
  }

  public ApplyState(state: Partial<ClusterScatterState>): void {
    if (state.Viewport) this.SetViewportTransform(state.Viewport);
    if (state.SelectedPointIds) this.SelectItems(state.SelectedPointIds);
    if (state.Yaw !== undefined) this.Yaw = state.Yaw;
    if (state.Pitch !== undefined) this.Pitch = state.Pitch;
    this.cdr.markForCheck();
  }

  // ---- Interaction Handlers ----

  public OnPointClick(point: ClusterScatterPoint): void {
    if (this.controller && !this.controller.IsDestroyed) {
      this.controller.SelectClusterPoint(point.ClusterId, point.VectorKey, false);
      return;
    }
    this.selectPointDirectly(point);
  }

  public OnPointMouseEnter(point: ClusterScatterPoint, _event?: MouseEvent): void {
    const before = new BeforePointHoverEventArgs(this, point);
    this.BeforePointHover.emit(before);
    if (before.Cancel) return;
    this.HoveredPoint = point;
    this.AfterPointHover.emit(new AfterPointHoverEventArgs(this, point));
    this.cdr.markForCheck();
  }

  public OnPointMouseLeave(): void {
    this.HoveredPoint = null;
    this.AfterPointHover.emit(new AfterPointHoverEventArgs(this, null));
    this.cdr.markForCheck();
  }

  public OnHullClick(clusterId: number, _event?: MouseEvent): void {
    this.HighlightCluster(clusterId);
  }

  public IsSelected(point: ClusterScatterPoint): boolean {
    return this._selectedPointIds.has(point.VectorKey);
  }

  public PX(point: ClusterScatterPoint, _is3D?: boolean): number {
    return point.X;
  }

  public PY(point: ClusterScatterPoint, _is3D?: boolean): number {
    return point.Y;
  }

  public GetPointRadius(point: ClusterScatterPoint, _is3D?: boolean): number {
    return this.IsSelected(point) || this.HighlightedKey === point.VectorKey ? this.HighlightRadius : this.DotRadius;
  }

  public GetPointOpacity(_point: ClusterScatterPoint, _is3D?: boolean): number {
    return this.DotOpacity;
  }

  public GetPointColor(point: ClusterScatterPoint): string {
    return this.GetClusterColor(point.ClusterId);
  }

  public GetClusterColor(clusterId: number): string {
    if (clusterId < 0) return 'var(--mj-text-muted)';
    const cluster = this._clusters.find((c) => c.Id === clusterId);
    if (cluster?.Color) return cluster.Color;
    const palette = this.ColorPalette.length > 0 ? this.ColorPalette : DEFAULT_CLUSTER_SCATTER_COLORS;
    return palette[Math.abs(clusterId) % palette.length];
  }

  public GetClusterLabel(point: ClusterScatterPoint): string {
    if (point.ClusterId < 0) return 'Outlier';
    return this.GetClusterLabelById(point.ClusterId) || `Cluster ${point.ClusterId + 1}`;
  }

  public GetClusterLabelById(clusterId: number): string {
    if (clusterId < 0) return 'Outlier';
    return this._clusters.find((c) => c.Id === clusterId)?.Label ?? '';
  }

  // ---- Keyboard Accessibility ----

  @HostListener('keydown', ['$event'])
  public OnKeyDown(event: KeyboardEvent): void {
    if (!this._keyboardNavigation) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'BUTTON')
    ) {
      return;
    }

    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        if (this._points.length > 0) {
          event.preventDefault();
          this.focusedPointIndex = (this.focusedPointIndex + 1) % this._points.length;
          this.HighlightedKey = this._points[this.focusedPointIndex].VectorKey;
          this.cdr.markForCheck();
        }
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        if (this._points.length > 0) {
          event.preventDefault();
          this.focusedPointIndex =
            this.focusedPointIndex <= 0 ? this._points.length - 1 : this.focusedPointIndex - 1;
          this.HighlightedKey = this._points[this.focusedPointIndex].VectorKey;
          this.cdr.markForCheck();
        }
        break;
      case 'Enter':
      case ' ':
        if (this.HighlightedKey) {
          const pt = this.pointByKey.get(this.HighlightedKey);
          if (pt) {
            event.preventDefault();
            this.OnPointClick(pt);
          }
        }
        break;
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
      case 'Escape':
        if (this.ShowDetailPanel) {
          event.preventDefault();
          this.CloseDetailPanel();
        }
        break;
    }
  }

  // ---- Pure L1 Containment Wiring ----

  private mountController(): void {
    const hostEl = this.l1Host?.nativeElement;
    if (!hostEl) return;

    const ctrl = new MJClusterScatterController({
      Container: hostEl,
      Records: this.projectPointsForL1(),
      Config: this.buildL1Config(),
      KeyField: INTERNAL_KEY_FIELD,
      XField: INTERNAL_X_FIELD,
      YField: INTERNAL_Y_FIELD,
      ClusterIdField: INTERNAL_CLUSTER_FIELD,
      IsLoading: this._isLoading,
      ShowLegend: this._showLegend,
      NeighborHighlightCount: this.NeighborHighlightCount,
      AriaLabel: this._ariaLabel,
<<<<<<< HEAD
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
=======
>>>>>>> origin/feat/ux-cluster-view-polish
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this._keyboardNavigation,
      Slots: this.buildSlotHooks(),
    });
    this.controller = ctrl;

    ctrl.On('BeforeClusterSelect', (l1Args: BeforeClusterSelectEventArgs) => {
      if (!l1Args.PointId) return;
      const point = this.pointByKey.get(l1Args.PointId);
      if (!point) return;
      const before = new BeforePointClickEventArgs(this, point);
      this.BeforePointClick.emit(before);
      if (before.Cancel) {
        l1Args.Cancel = true;
        l1Args.CancelReason = before.CancelReason;
      }
    });

    ctrl.On('AfterClusterSelect', (l1Args: AfterClusterSelectEventArgs) => {
      if (!l1Args.PointId) {
<<<<<<< HEAD
        const cluster = this._clusters.find((c) => c.Id === l1Args.ClusterId);
        if (cluster) {
          this.ClusterSelected.emit(new ClusterSelectedEventArgs(this, cluster.Id, cluster.Label, cluster.Color, cluster.MemberCount));
          this.cdr.markForCheck();
        }
=======
        if (this.SelectedPoint && this.SelectedPoint.ClusterId !== l1Args.ClusterId) {
          this.SelectedPoint = null;
          this.HighlightedKey = null;
          this._selectedPointIds = new Set<string>();
        }
        const members = this._points.filter((p) => p.ClusterId === l1Args.ClusterId);
        const label = this.GetClusterLabelById(l1Args.ClusterId) || `Cluster ${l1Args.ClusterId + 1}`;
        this.ClusterSelected.emit(
          new ClusterSelectedEventArgs(
            this,
            l1Args.ClusterId,
            label,
            this.GetClusterColor(l1Args.ClusterId),
            members.length,
          ),
        );
        this.LiveAnnouncement = `Selected ${label}.`;
        this.cdr.markForCheck();
>>>>>>> origin/feat/ux-cluster-view-polish
        return;
      }
      const point = this.pointByKey.get(l1Args.PointId);
      if (!point) return;
      this._selectedPointIds = new Set(ctrl.SelectedKeys.length > 0 ? ctrl.SelectedKeys : [point.VectorKey]);
      this.SelectedPoint = point;
      this.HighlightedKey = point.VectorKey;
      this.ShowDetailPanel = true;
      this.AfterPointClick.emit(new AfterPointClickEventArgs(this, point));
      this.SelectionChanged.emit(new ClusterSelectionChangedEventArgs(this, this._selectedPointIds));
      this.LiveAnnouncement = `Selected ${point.Label}.`;
      this.cdr.markForCheck();
    });

    ctrl.On('AfterRefresh', () => {
      this.applyAccessibleTableVisibility();
      this.cdr.markForCheck();
    });

    if (this._selectedPointIds.size > 0) {
      ctrl.SelectItems(Array.from(this._selectedPointIds));
      ctrl.Refresh();
    }
    this.applyAccessibleTableVisibility();
  }

  private syncController(): void {
    if (!this.controller || this.controller.IsDestroyed) return;
    this.controller.Update({
      Records: this.projectPointsForL1(),
      Config: this.buildL1Config(),
      KeyField: INTERNAL_KEY_FIELD,
      IsLoading: this._isLoading,
      ShowLegend: this._showLegend,
      NeighborHighlightCount: this.NeighborHighlightCount,
      AriaLabel: this._ariaLabel,
<<<<<<< HEAD
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
=======
>>>>>>> origin/feat/ux-cluster-view-polish
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this._keyboardNavigation,
      Slots: this.buildSlotHooks(),
    });
  }

  private buildL1Config(): ClusterViewConfigSpec {
    return {
      ...(this._config ?? {}),
      colorBy: this._colorBy,
      showConvexHulls: this._showConvexHulls,
      showOutlierCallouts: this._showOutlierCallouts,
      showSemanticLabels: this._showSemanticLabels,
      cachedLabels:
        this._clusters.length > 0
          ? { fingerprint: this._clusters.map((c) => `${c.Id}:${c.Label}`).join("|"), updatedAt: "", labels: this._clusters.map((c) => ({ clusterId: c.Id, label: c.Label })) }
          : this._config?.cachedLabels,
    };
  }

  private buildSlotHooks(): Partial<ClusterScatterSlotHooks> {
    const slots: Partial<ClusterScatterSlotHooks> = {};
    const emptyTpl = this.EffectiveEmptyTemplate;
    if (emptyTpl) {
      slots.RenderEmpty = (container: HTMLElement) => {
        this.projectSlot('empty', container, emptyTpl, undefined);
      };
    }
    const detailTpl = this.EffectiveDetailCardTemplate;
    if (detailTpl) {
      slots.RenderClusterCard = (container: HTMLElement, record: DisplayRecord, _clusterId: number) => {
        const key = String(record[INTERNAL_KEY_FIELD] ?? '');
        const point = this.pointByKey.get(key);
        if (!point) return;
        this.projectSlot('detail', container, detailTpl, this.buildPointSlotContext(point));
      };
    }
    return slots;
  }

  private projectSlot<TCtx>(slotKey: string, container: HTMLElement, template: TemplateRef<TCtx>, context: TCtx): void {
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

  private buildPointSlotContext(point: ClusterScatterPoint): ClusterPointSlotContext {
    const entries = Object.entries(point.Metadata ?? {}).map(([Key, Value]) => ({
      Key,
      Label: this.FieldDisplayNames[Key] ?? Key,
      Value,
    }));
    return {
      $implicit: point,
      Point: point,
      ClusterLabel: this.GetClusterLabel(point),
      ClusterColor: this.GetPointColor(point),
      Entries: entries,
    };
  }

  private projectPointsForL1(): DisplayRecord[] {
    return this._points.map((pt) => {
      const rec: Record<string, DisplayFieldValue> = {};
      for (const [k, v] of Object.entries(pt.Metadata ?? {})) {
        if (
          v === null ||
          v === undefined ||
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean' ||
          v instanceof Date
        ) {
          rec[k] = v;
        }
      }
      rec[INTERNAL_KEY_FIELD] = pt.VectorKey;
      rec[INTERNAL_X_FIELD] = pt.X;
      rec[INTERNAL_Y_FIELD] = pt.Y;
      rec[INTERNAL_CLUSTER_FIELD] = pt.ClusterId;
      rec[INTERNAL_LABEL_FIELD] = pt.Label;
      return rec;
    });
  }

  private rebuildPointLookup(): void {
    this.pointByKey.clear();
    for (const pt of this._points) {
      this.pointByKey.set(pt.VectorKey, pt);
    }
  }

  private selectPointDirectly(point: ClusterScatterPoint): void {
    const before = new BeforePointClickEventArgs(this, point);
    this.BeforePointClick.emit(before);
    if (before.Cancel) return;
    this._selectedPointIds = new Set([point.VectorKey]);
    this.SelectedPoint = point;
    this.HighlightedKey = point.VectorKey;
    this.ShowDetailPanel = true;
    this.AfterPointClick.emit(new AfterPointClickEventArgs(this, point));
    this.SelectionChanged.emit(new ClusterSelectionChangedEventArgs(this, this._selectedPointIds));
    this.cdr.markForCheck();
  }

  private computeZoomedViewport(factor: number): ClusterViewportRect {
    const [x, y, w, h] = this.ViewBox;
    const minW = DEFAULT_WIDTH / Math.max(1, this.MaxZoom);
    const maxW = DEFAULT_WIDTH / Math.max(0.1, this.MinZoom);
    const nextW = Math.max(minW, Math.min(maxW, w * factor));
    const nextH = (nextW / DEFAULT_WIDTH) * DEFAULT_HEIGHT;
    const cx = x + w / 2;
    const cy = y + h / 2;
    return { MinX: cx - nextW / 2, MinY: cy - nextH / 2, Width: nextW, Height: nextH };
  }

  private applyViewportWithCancelCheck(proposed: ClusterViewportRect): boolean {
    const before = new BeforeViewportZoomEventArgs(this, proposed);
    this.BeforeZoom.emit(before);
    if (before.Cancel) return false;
    this.ViewBox = [proposed.MinX, proposed.MinY, proposed.Width, proposed.Height];
    this.ViewportChanged.emit(new AfterViewportChangeEventArgs(this, proposed));
    this.cdr.markForCheck();
    return true;
  }

  private applyAccessibleTableVisibility(): void {
    const table = this.l1Host?.nativeElement?.querySelector<HTMLElement>('table.mj-sr-only, table');
    if (table) {
      table.classList.toggle('mj-sr-only', !this.ShowAccessibleTable);
    }
  }
}
