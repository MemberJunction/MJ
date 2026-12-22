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
  Output,
  TemplateRef,
  ViewChild,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ClusterGeometryEngine, type ClusterPoint2D } from '@memberjunction/display-core';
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

const DEFAULT_WIDTH = 1000; // Default SVG viewBox logical width
const DEFAULT_HEIGHT = 700; // Default SVG viewBox logical height
const HULL_EXPANSION_SVG_UNITS = 14; // Clearance so hull stroke never bisects boundary dots
const SEMANTIC_BADGE_OFFSET_Y = 18; // Vertical clearance placing badge above hull apex
const MIN_HULL_BADGE_WIDTH = 80; // Fits compact labels such as "Cluster 1 (5)"
const MAX_HULL_BADGE_WIDTH = 260; // Prevents wide badges colliding across clusters
const BADGE_CHAR_WIDTH_SVG = 6.6; // Conservative char advance at 11px semi-bold
const BADGE_HORIZONTAL_PADDING_SVG = 22; // Inner horizontal padding in pill badge
const BADGE_EDGE_MARGIN_SVG = 8; // Margin from SVG viewBox edges
const KEYBOARD_ZOOM_IN_FACTOR = 0.85; // Multiplicative shrink factor for keyboard zoom in
const KEYBOARD_ZOOM_OUT_FACTOR = 1.15; // Multiplicative expand factor for keyboard zoom out
const DEFAULT_YAW = 0.6; // Default 3D camera yaw in radians
const DEFAULT_PITCH = 0.45; // Default 3D camera pitch in radians

interface ClusterHullRenderModel {
  ClusterId: number;
  PointsAttr: string;
  CentroidX: number;
  CentroidY: number;
  BadgeX: number;
  BadgeY: number;
  BadgeWidth: number;
  Color: string;
  Label: string;
  DisplayBadgeText: string;
  FullBadgeText: string;
  PointCount: number;
}

interface NeighborConnectorLine {
  Key: string;
  X1: number;
  Y1: number;
  X2: number;
  Y2: number;
}

/**
 * Pure L1A standalone Angular cluster scatter plot widget.
 * Zero MemberJunction runtime dependencies; uses `ClusterGeometryEngine` from
 * `@memberjunction/display-core`, canonical `MJCancellableEventArgs` events,
 * and `TemplateRef` slots (`TooltipTemplate`, `DetailCardTemplate`, `EmptyTemplate`,
 * `LoadingTemplate`) so host apps can project any custom card component.
 */
@Component({
  selector: 'mj-cluster-scatter-canvas',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './cluster-scatter.component.html',
  styleUrls: ['./cluster-scatter.component.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClusterScatterCanvasComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('svgElement', { static: false })
  private svgRef?: ElementRef<SVGSVGElement>;

  // ---- Data Inputs ----
  private _points: ClusterScatterPoint[] = [];
  @Input()
  public get Points(): ClusterScatterPoint[] {
    return this._points;
  }
  public set Points(value: ClusterScatterPoint[]) {
    this._points = value ?? [];
    if (this._points.length === 0) {
      this.SelectedPoint = null;
      this.HoveredPoint = null;
      this.ShowDetailPanel = false;
    }
    this.computeCentroids();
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
    this.computeCentroids();
    this.cdr.markForCheck();
  }

  @Input() ColorBy: 'cluster' | 'entity' = 'cluster';
  @Input() IsLoading: boolean = false;
  @Input() DotRadius: number = 5;
  @Input() DotOpacity: number = 0.75;
  @Input() HighlightRadius: number = 8;
  @Input() ShowLegend: boolean = true;
  @Input() ShowTooltip: boolean = true;
  @Input() TooltipFields: string[] = [];
  @Input() FieldPriority: string[] = [];
  @Input() FieldDisplayNames: Record<string, string> = {};
  @Input() ColorPalette: string[] = [];
  @Input() EnableZoom: boolean = true;
  @Input() EnablePan: boolean = true;
  @Input() AnimateTransitions: boolean = true;
  @Input() ShowConvexHulls: boolean = true;
  @Input() ShowOutlierCallouts: boolean = true;
  @Input() ShowSemanticLabels: boolean = true;
  @Input() NeighborHighlightCount: number = 5;
  @Input() MinZoom: number = 0.5;
  @Input() MaxZoom: number = 10;
  @Input() ShowOpenAction: boolean = true;
  @Input() OpenActionLabel: string = 'Open Record';
  @Input() ShowDataTableAlternative: boolean = true;
  @Input() AriaLabel: string = 'Cluster scatter plot';
  @Input() KeyboardNavigation: boolean = true;

  private _selectedPointIds: Set<string> = new Set<string>();
  @Input()
  public get SelectedPointIds(): Set<string> {
    return this._selectedPointIds;
  }
  public set SelectedPointIds(value: Set<string>) {
    this._selectedPointIds = value ?? new Set<string>();
    this.cdr.markForCheck();
  }

  // ---- TemplateRef Slots ----
  @Input() TooltipTemplate?: TemplateRef<ClusterPointSlotContext>;
  @Input() DetailCardTemplate?: TemplateRef<ClusterPointSlotContext>;
  @Input() EmptyTemplate?: TemplateRef<void>;
  @Input() LoadingTemplate?: TemplateRef<void>;

  @ContentChild('tooltipTemplate') ContentTooltipTemplate?: TemplateRef<ClusterPointSlotContext>;
  @ContentChild('detailCardTemplate') ContentDetailCardTemplate?: TemplateRef<ClusterPointSlotContext>;
  @ContentChild('emptyTemplate') ContentEmptyTemplate?: TemplateRef<void>;
  @ContentChild('loadingTemplate') ContentLoadingTemplate?: TemplateRef<void>;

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

  // ---- Public State ----
  public ViewBoxString: string = `0 0 ${DEFAULT_WIDTH} ${DEFAULT_HEIGHT}`;
  public HoveredPoint: ClusterScatterPoint | null = null;
  public TooltipX: number = 0;
  public TooltipY: number = 0;
  public HighlightedKey: string | null = null;
  public SelectedPoint: ClusterScatterPoint | null = null;
  public ShowDetailPanel: boolean = false;
  public ClusterMembersExpanded: boolean = true;
  public ShowAccessibleTable: boolean = false;
  public LiveAnnouncement: string = '';
  public EditingClusterId: number | null = null;
  public EditingLabelDraft: string = '';
  public Yaw: number = DEFAULT_YAW;
  public Pitch: number = DEFAULT_PITCH;

  public HorizontalGridLines: number[] = [175, 350, 525];
  public VerticalGridLines: number[] = [250, 500, 750];
  public ClusterCentroids: Array<{ ClusterId: number; Cx: number; Cy: number; R: number; Color: string }> = [];
  public ClusterHulls: ClusterHullRenderModel[] = [];
  public OutlierPointIds: Set<string> = new Set<string>();
  public HoveredNeighborIds: Set<string> = new Set<string>();
  public HoveredNeighborLines: NeighborConnectorLine[] = [];
  public TooltipEntries: Array<{ Key: string; Label: string; Value: unknown }> = [];
  public DetailEntries: Array<{ Key: string; Label: string; Value: unknown }> = [];
  public ClusterMembers: ClusterScatterPoint[] = [];

  private viewBox: number[] = [0, 0, DEFAULT_WIDTH, DEFAULT_HEIGHT];
  private focusedPointIndex: number = -1;
  private entityColorMap = new Map<string, string>();
  private isPanning = false;
  private panStartX = 0;
  private panStartY = 0;
  private panStartViewBox: number[] = [0, 0, DEFAULT_WIDTH, DEFAULT_HEIGHT];
  private isRotating = false;
  private rotateStartX = 0;
  private rotateStartY = 0;
  private rotateStartYaw = DEFAULT_YAW;
  private rotateStartPitch = DEFAULT_PITCH;
  private boundOnMouseMove: ((e: MouseEvent) => void) | null = null;
  private boundOnMouseUp: ((e: MouseEvent) => void) | null = null;

  public get EffectiveTooltipTemplate(): TemplateRef<ClusterPointSlotContext> | undefined {
    return this.TooltipTemplate ?? this.ContentTooltipTemplate;
  }

  public get EffectiveDetailCardTemplate(): TemplateRef<ClusterPointSlotContext> | undefined {
    return this.DetailCardTemplate ?? this.ContentDetailCardTemplate;
  }

  public get EffectiveEmptyTemplate(): TemplateRef<void> | undefined {
    return this.EmptyTemplate ?? this.ContentEmptyTemplate;
  }

  public get EffectiveLoadingTemplate(): TemplateRef<void> | undefined {
    return this.LoadingTemplate ?? this.ContentLoadingTemplate;
  }

  public get ViewBox(): number[] {
    return this.viewBox;
  }
  public set ViewBox(value: number[]) {
    this.viewBox = value;
    this.ViewBoxString = value.join(' ');
  }

  public get Is3D(): boolean {
    return this._points.some((p) => p.Z != null);
  }

  public get EntityLegend(): Array<{ Name: string; Color: string; Count: number }> {
    if (this.ColorBy !== 'entity') return [];
    const counts = new Map<string, number>();
    for (const p of this._points) {
      const name = this.readEntityLabel(p);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()].map(([Name, Count]) => ({
      Name,
      Count,
      Color: this.getEntityColorByName(Name),
    }));
  }

  public get ProjectedClusterLabels(): Array<{ X: number; Y: number; ClusterId: number; Color: string }> {
    if (!this.Is3D) return [];
    const groups = new Map<number, ClusterScatterPoint[]>();
    for (const p of this._points) {
      if (p.ClusterId < 0) continue;
      const list = groups.get(p.ClusterId) ?? [];
      list.push(p);
      groups.set(p.ClusterId, list);
    }
    const palette = this.getActivePalette();
    const labels: Array<{ X: number; Y: number; ClusterId: number; Color: string }> = [];
    for (const [cid, pts] of groups) {
      const sx = pts.reduce((s, p) => s + this.PX(p, true), 0) / pts.length;
      const sy = pts.reduce((s, p) => s + this.PY(p, true), 0) / pts.length;
      const cluster = this._clusters.find((c) => c.Id === cid);
      labels.push({ X: sx, Y: sy, ClusterId: cid, Color: cluster?.Color ?? palette[cid % palette.length] });
    }
    return labels;
  }

  public get RenderPoints(): ClusterScatterPoint[] {
    if (!this.Is3D) return this._points;
    return this._points
      .map((point) => ({ point, depth: this.depthNorm(point) }))
      .sort((a, b) => a.depth - b.depth)
      .map((item) => item.point);
  }

  public get AccessibleSummary(): string {
    return `Scatter plot with ${this._points.length} points across ${this._clusters.length} clusters.`;
  }

  public ngAfterViewInit(): void {
    if (typeof document === 'undefined') return;
    this.boundOnMouseMove = (e: MouseEvent) => this.onMouseMove(e);
    this.boundOnMouseUp = () => this.onMouseUp();
    document.addEventListener('mousemove', this.boundOnMouseMove);
    document.addEventListener('mouseup', this.boundOnMouseUp);
  }

  public ngOnDestroy(): void {
    if (typeof document === 'undefined') return;
    if (this.boundOnMouseMove) document.removeEventListener('mousemove', this.boundOnMouseMove);
    if (this.boundOnMouseUp) document.removeEventListener('mouseup', this.boundOnMouseUp);
  }

  // ---- Imperative Public API ----

  /** Recomputes centroids, convex hulls, and outlier rings. */
  public Refresh(): void {
    this.computeCentroids();
    this.cdr.markForCheck();
  }

  /** Zooms in around the viewport center. */
  public ZoomIn(): void {
    this.applyZoomFactor(KEYBOARD_ZOOM_IN_FACTOR);
  }

  /** Zooms out around the viewport center. */
  public ZoomOut(): void {
    this.applyZoomFactor(KEYBOARD_ZOOM_OUT_FACTOR);
  }

  /** Fits all points cleanly into the visible viewport. */
  public FitToView(): void {
    if (this._points.length === 0) {
      this.ResetViewport();
      return;
    }
    const bounds = this.computeBounds(this._points);
    const pad = 60;
    const width = Math.max(200, bounds.MaxX - bounds.MinX + pad * 2);
    const height = Math.max(140, bounds.MaxY - bounds.MinY + pad * 2);
    this.applyViewport({ MinX: bounds.MinX - pad, MinY: bounds.MinY - pad, Width: width, Height: height });
    this.announce('Scatter plot fitted to all points.');
  }

  /** Resets the viewport to the default bounds. */
  public ResetViewport(): void {
    this.applyViewport({ MinX: 0, MinY: 0, Width: DEFAULT_WIDTH, Height: DEFAULT_HEIGHT });
    this.announce('Scatter plot viewport reset.');
  }

  /** Resets 3D orbit angles to default. */
  public ResetRotation(): void {
    this.Yaw = DEFAULT_YAW;
    this.Pitch = DEFAULT_PITCH;
    this.announce('3D rotation reset.');
    this.cdr.markForCheck();
  }

  /** Zooms the viewport to frame a specific cluster. */
  public ZoomToCluster(clusterId: number): void {
    const members = this._points.filter((p) => p.ClusterId === clusterId);
    if (members.length === 0) return;
    const bounds = this.computeBounds(members);
    const pad = 80;
    let width = bounds.MaxX - bounds.MinX + pad * 2;
    let height = bounds.MaxY - bounds.MinY + pad * 2;
    let minX = bounds.MinX - pad;
    let minY = bounds.MinY - pad;
    if (width < 200) {
      minX += (width - 200) / 2;
      width = 200;
    }
    if (height < 140) {
      minY += (height - 140) / 2;
      height = 140;
    }
    this.applyViewport({ MinX: minX, MinY: minY, Width: width, Height: height });
    this.announce(`Zoomed to cluster ${this.GetClusterLabelById(clusterId) || clusterId + 1}.`);
  }

  /** Selects points by VectorKey, replacing nothing unless cleared first. */
  public SelectItems(ids: string[]): void {
    const next = new Set(this._selectedPointIds);
    for (const id of ids) next.add(id);
    this._selectedPointIds = next;
    this.SelectionChanged.emit(new ClusterSelectionChangedEventArgs(this, next));
    this.announce(`${next.size} point${next.size === 1 ? '' : 's'} selected.`);
    this.cdr.markForCheck();
  }

  /** Clears all selected points and highlight ring. */
  public ClearSelection(): void {
    this._selectedPointIds = new Set<string>();
    this.HighlightedKey = null;
    this.SelectionChanged.emit(new ClusterSelectionChangedEventArgs(this, this._selectedPointIds));
    this.announce('Selection cleared.');
    this.cdr.markForCheck();
  }

  /** Highlights every point belonging to a cluster. */
  public HighlightCluster(clusterId: number): void {
    const keys = this._points.filter((p) => p.ClusterId === clusterId).map((p) => p.VectorKey);
    this._selectedPointIds = new Set(keys);
    this.SelectionChanged.emit(new ClusterSelectionChangedEventArgs(this, this._selectedPointIds));
    this.announce(`Highlighted ${keys.length} points in cluster ${this.GetClusterLabelById(clusterId) || clusterId + 1}.`);
    this.cdr.markForCheck();
  }

  /** Returns points currently inside the SVG viewBox bounds. */
  public GetVisiblePoints(): ClusterScatterPoint[] {
    const [minX, minY, width, height] = this.viewBox;
    const maxX = minX + width;
    const maxY = minY + height;
    return this._points.filter((p) => p.X >= minX && p.X <= maxX && p.Y >= minY && p.Y <= maxY);
  }

  /** Returns the current serialized viewport transform. */
  public GetViewportTransform(): ClusterViewportTransform {
    return {
      TranslateX: this.viewBox[0],
      TranslateY: this.viewBox[1],
      Scale: DEFAULT_WIDTH / this.viewBox[2],
    };
  }

  /** Restores a previously saved viewport transform. */
  public SetViewportTransform(vt: ClusterViewportTransform): void {
    const width = DEFAULT_WIDTH / vt.Scale;
    const height = DEFAULT_HEIGHT / vt.Scale;
    this.ViewBox = [vt.TranslateX, vt.TranslateY, width, height];
    this.cdr.markForCheck();
  }

  /** Returns serializable viewport, selection, and 3D rotation state. */
  public GetState(): ClusterScatterState {
    return {
      Viewport: this.GetViewportTransform(),
      SelectedPointIds: [...this._selectedPointIds],
      Yaw: this.Yaw,
      Pitch: this.Pitch,
    };
  }

  /** Applies a previously saved state snapshot. */
  public ApplyState(state: Partial<ClusterScatterState>): void {
    if (state.Viewport) this.SetViewportTransform(state.Viewport);
    if (state.SelectedPointIds) this._selectedPointIds = new Set(state.SelectedPointIds);
    if (state.Yaw !== undefined) this.Yaw = state.Yaw;
    if (state.Pitch !== undefined) this.Pitch = state.Pitch;
    this.cdr.markForCheck();
  }

  /** Serializes the rendered SVG scatter plot to a markup string. */
  public ExportSVG(): string {
    if (!this.svgRef?.nativeElement) return '';
    return new XMLSerializer().serializeToString(this.svgRef.nativeElement);
  }

  /** Toggles the visible WCAG accessible cluster/point table alternative. */
  public ToggleAccessibleTable(): void {
    this.ShowAccessibleTable = !this.ShowAccessibleTable;
    this.announce(this.ShowAccessibleTable ? 'Data table view shown.' : 'Data table view hidden.');
    this.cdr.markForCheck();
  }

  // ---- Template & Interaction Handlers ----

  public PX(point: ClusterScatterPoint, is3D?: boolean): number {
    if (point.Z == null || !(typeof is3D === 'boolean' ? is3D : this.Is3D)) return point.X;
    return 500 + this.rotate(point).X;
  }

  public PY(point: ClusterScatterPoint, is3D?: boolean): number {
    if (point.Z == null || !(typeof is3D === 'boolean' ? is3D : this.Is3D)) return point.Y;
    return 350 + this.rotate(point).Y;
  }

  public GetPointColor(point: ClusterScatterPoint): string {
    if (this.ColorBy === 'entity') return this.getEntityColorByName(this.readEntityLabel(point));
    if (point.ClusterId < 0) return 'var(--mj-text-muted)';
    const palette = this.getActivePalette();
    const cluster = this._clusters.find((c) => c.Id === point.ClusterId);
    return cluster?.Color ?? palette[point.ClusterId % palette.length];
  }

  public GetPointRadius(point: ClusterScatterPoint, is3D?: boolean): number {
    if (this._selectedPointIds.has(point.VectorKey)) return this.HighlightRadius;
    if (typeof is3D === 'boolean' ? is3D : this.Is3D) {
      return this.DotRadius * (0.6 + 0.7 * this.depthNorm(point));
    }
    return this.DotRadius;
  }

  public GetPointOpacity(point: ClusterScatterPoint, is3D?: boolean): number {
    if (this.HoveredPoint && this.HoveredPoint.VectorKey !== point.VectorKey) {
      return this.HoveredNeighborIds.has(point.VectorKey)
        ? Math.min(1, this.DotOpacity + 0.2)
        : this.DotOpacity * 0.5;
    }
    if (typeof is3D === 'boolean' ? is3D : this.Is3D) {
      return this.DotOpacity * (0.55 + 0.45 * this.depthNorm(point));
    }
    return this.DotOpacity;
  }

  public GetClusterLabel(point: ClusterScatterPoint): string {
    if (point.ClusterId < 0) return 'Outlier';
    return this.GetClusterLabelById(point.ClusterId) || `Cluster ${point.ClusterId + 1}`;
  }

  public GetClusterLabelById(clusterId: number): string {
    return this._clusters.find((c) => c.Id === clusterId)?.Label ?? '';
  }

  public GetClusterColor(clusterId: number): string {
    if (clusterId < 0) return 'var(--mj-text-muted)';
    const cluster = this._clusters.find((c) => c.Id === clusterId);
    if (cluster?.Color) return cluster.Color;
    const palette = this.getActivePalette();
    return palette[clusterId % palette.length];
  }

  public IsOutlier(point: ClusterScatterPoint): boolean {
    return this.OutlierPointIds.has(point.VectorKey);
  }

  public IsHoveredNeighbor(point: ClusterScatterPoint): boolean {
    return this.HoveredNeighborIds.has(point.VectorKey);
  }

  public IsSelected(point: ClusterScatterPoint): boolean {
    return this._selectedPointIds.has(point.VectorKey);
  }

  public IsHighlighted(point: ClusterScatterPoint): boolean {
    return this.HighlightedKey === point.VectorKey;
  }

  public BuildSlotContext(
    point: ClusterScatterPoint,
    entries: Array<{ Key: string; Label: string; Value: unknown }>,
  ): ClusterPointSlotContext {
    return {
      $implicit: point,
      Point: point,
      ClusterLabel: this.GetClusterLabel(point),
      ClusterColor: this.GetClusterColor(point.ClusterId),
      Entries: entries,
    };
  }

  public OnPointMouseEnter(point: ClusterScatterPoint, event: MouseEvent): void {
    const before = new BeforePointHoverEventArgs(this, point);
    this.BeforePointHover.emit(before);
    if (before.Cancel) return;
    this.HoveredPoint = point;
    this.TooltipX = event.clientX + 16;
    this.TooltipY = event.clientY - 10;
    this.TooltipEntries = this.buildTooltipEntries(point);
    this.computeHoveredNeighbors(point);
    this.AfterPointHover.emit(new AfterPointHoverEventArgs(this, point));
    this.cdr.markForCheck();
  }

  public OnPointMouseLeave(): void {
    this.HoveredPoint = null;
    this.TooltipEntries = [];
    this.HoveredNeighborIds = new Set<string>();
    this.HoveredNeighborLines = [];
    this.AfterPointHover.emit(new AfterPointHoverEventArgs(this, null));
    this.cdr.markForCheck();
  }

  public OnPointClick(point: ClusterScatterPoint): void {
    const before = new BeforePointClickEventArgs(this, point);
    this.BeforePointClick.emit(before);
    if (before.Cancel) return;

    this.HighlightedKey = point.VectorKey;
    const next = new Set(this._selectedPointIds);
    if (next.has(point.VectorKey)) next.delete(point.VectorKey);
    else next.add(point.VectorKey);
    this._selectedPointIds = next;
    this.SelectionChanged.emit(new ClusterSelectionChangedEventArgs(this, next));
    this.selectPointForDetail(point);
    this.AfterPointClick.emit(new AfterPointClickEventArgs(this, point));
    this.announce(`Selected point ${point.Label} in ${this.GetClusterLabel(point)}.`);
    this.cdr.markForCheck();
  }

  public OnHullClick(clusterId: number, event: MouseEvent): void {
    event.stopPropagation();
    const cluster = this._clusters.find((c) => c.Id === clusterId);
    if (cluster) {
      this.OnClusterLegendClick(cluster);
      return;
    }
    const memberCount = this._points.filter((p) => p.ClusterId === clusterId).length;
    this.ClusterSelected.emit(
      new ClusterSelectedEventArgs(
        this,
        clusterId,
        this.GetClusterLabelById(clusterId) || `Cluster ${clusterId + 1}`,
        this.GetClusterColor(clusterId),
        memberCount,
      ),
    );
  }

  public OnClusterLegendClick(cluster: ClusterScatterCluster): void {
    this.ClusterSelected.emit(
      new ClusterSelectedEventArgs(this, cluster.Id, cluster.Label, cluster.Color, cluster.MemberCount),
    );
    this.announce(`Selected cluster ${cluster.Label} (${cluster.MemberCount} items).`);
  }

  public StartLabelEdit(cluster: ClusterScatterCluster, event: MouseEvent): void {
    event.stopPropagation();
    this.EditingClusterId = cluster.Id;
    this.EditingLabelDraft = cluster.Label;
    this.cdr.markForCheck();
  }

  public CommitLabelEdit(cluster: ClusterScatterCluster): void {
    if (this.EditingClusterId !== cluster.Id) return;
    const oldLabel = cluster.Label;
    const newLabel = this.EditingLabelDraft.trim();
    if (newLabel.length > 0 && newLabel !== oldLabel) {
      this._clusters = this._clusters.map((c) => (c.Id === cluster.Id ? { ...c, Label: newLabel } : c));
      this.computeHullsAndOutliers();
      this.LabelEdited.emit(new ClusterLabelEditedEventArgs(this, cluster.Id, oldLabel, newLabel));
      this.announce(`Renamed cluster ${oldLabel} to ${newLabel}.`);
    }
    this.EditingClusterId = null;
    this.EditingLabelDraft = '';
    this.cdr.markForCheck();
  }

  public CancelLabelEdit(): void {
    this.EditingClusterId = null;
    this.EditingLabelDraft = '';
    this.cdr.markForCheck();
  }

  public OnLabelEditKeydown(event: KeyboardEvent, cluster: ClusterScatterCluster): void {
    if (event.key === 'Enter') this.CommitLabelEdit(cluster);
    else if (event.key === 'Escape') this.CancelLabelEdit();
  }

  public OnWheel(event: WheelEvent): void {
    event.preventDefault();
    if (!this.EnableZoom) return;
    this.applyZoomFactor(event.deltaY > 0 ? 1.1 : 0.9);
  }

  public OnMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    if (this.Is3D) {
      this.isRotating = true;
      this.rotateStartX = event.clientX;
      this.rotateStartY = event.clientY;
      this.rotateStartYaw = this.Yaw;
      this.rotateStartPitch = this.Pitch;
      return;
    }
    if (!this.EnablePan) return;
    this.isPanning = true;
    this.panStartX = event.clientX;
    this.panStartY = event.clientY;
    this.panStartViewBox = [...this.viewBox];
  }

  public CloseDetailPanel(): void {
    this.ShowDetailPanel = false;
    this.SelectedPoint = null;
    this.DetailEntries = [];
    this.ClusterMembers = [];
    this.announce('Detail panel closed.');
    this.cdr.markForCheck();
  }

  public OnOpenRecordClick(): void {
    if (this.SelectedPoint) {
      this.OpenRecordRequested.emit(this.SelectedPoint);
    }
  }

  public OnClusterMemberClick(point: ClusterScatterPoint): void {
    this.HighlightedKey = point.VectorKey;
    this.selectPointForDetail(point);
    this.cdr.markForCheck();
  }

  public ToggleClusterMembers(): void {
    this.ClusterMembersExpanded = !this.ClusterMembersExpanded;
    this.cdr.markForCheck();
  }

  @HostListener('keydown', ['$event'])
  public OnKeyDown(event: KeyboardEvent): void {
    if (!this.KeyboardNavigation) return;
    this.handleKeyDown(event);
  }

  // ---- Private Helpers ----

  private isInteractiveTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return target.closest('button, select, a, input, textarea') !== null;
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.isInteractiveTarget(event.target)) return;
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
      case 'Escape':
        if (this.ShowDetailPanel) {
          event.preventDefault();
          this.CloseDetailPanel();
        }
        break;
      case 'ArrowRight':
      case 'ArrowDown':
        if (this._points.length > 0) {
          event.preventDefault();
          this.moveFocusedPoint(1);
        }
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        if (this._points.length > 0) {
          event.preventDefault();
          this.moveFocusedPoint(-1);
        }
        break;
      case 'Home':
        if (this._points.length > 0) {
          event.preventDefault();
          this.focusPointAt(0);
        }
        break;
      case 'End':
        if (this._points.length > 0) {
          event.preventDefault();
          this.focusPointAt(this._points.length - 1);
        }
        break;
      case 'Enter':
      case ' ':
        if (this.focusedPointIndex >= 0 && this.focusedPointIndex < this._points.length) {
          event.preventDefault();
          this.OnPointClick(this._points[this.focusedPointIndex]);
        }
        break;
    }
  }

  private moveFocusedPoint(delta: number): void {
    const next = this.focusedPointIndex < 0
      ? 0
      : (this.focusedPointIndex + delta + this._points.length) % this._points.length;
    this.focusPointAt(next);
  }

  private focusPointAt(index: number): void {
    this.focusedPointIndex = index;
    const pt = this._points[index];
    this.HighlightedKey = pt.VectorKey;
    this.announce(`Point ${index + 1} of ${this._points.length}: ${pt.Label}, ${this.GetClusterLabel(pt)}.`);
    this.cdr.markForCheck();
  }

  private applyZoomFactor(zoomFactor: number): void {
    const [minX, minY, width, height] = this.viewBox;
    const newWidth = Math.max(DEFAULT_WIDTH * this.MinZoom, Math.min(DEFAULT_WIDTH * this.MaxZoom, width * zoomFactor));
    const newHeight = Math.max(DEFAULT_HEIGHT * this.MinZoom, Math.min(DEFAULT_HEIGHT * this.MaxZoom, height * zoomFactor));
    const centerX = minX + width / 2;
    const centerY = minY + height / 2;
    this.applyViewport({
      MinX: centerX - newWidth / 2,
      MinY: centerY - newHeight / 2,
      Width: newWidth,
      Height: newHeight,
    });
  }

  private applyViewport(proposed: ClusterViewportRect): void {
    const before = new BeforeViewportZoomEventArgs(this, proposed);
    this.BeforeZoom.emit(before);
    if (before.Cancel) return;
    this.ViewBox = [proposed.MinX, proposed.MinY, proposed.Width, proposed.Height];
    this.ViewportChanged.emit(new AfterViewportChangeEventArgs(this, proposed));
    this.cdr.markForCheck();
  }

  private onMouseMove(event: MouseEvent): void {
    if (this.isRotating) {
      this.Yaw = this.rotateStartYaw + (event.clientX - this.rotateStartX) * 0.01;
      this.Pitch = Math.max(-1.3, Math.min(1.3, this.rotateStartPitch + (event.clientY - this.rotateStartY) * 0.01));
      this.cdr.markForCheck();
      return;
    }
    if (!this.isPanning || !this.svgRef?.nativeElement) return;
    const rect = this.svgRef.nativeElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = ((event.clientX - this.panStartX) * this.panStartViewBox[2]) / rect.width;
    const dy = ((event.clientY - this.panStartY) * this.panStartViewBox[3]) / rect.height;
    this.applyViewport({
      MinX: this.panStartViewBox[0] - dx,
      MinY: this.panStartViewBox[1] - dy,
      Width: this.panStartViewBox[2],
      Height: this.panStartViewBox[3],
    });
  }

  private onMouseUp(): void {
    this.isPanning = false;
    this.isRotating = false;
  }

  private rotate(point: ClusterScatterPoint): { X: number; Y: number; Z: number } {
    const x0 = point.X - 500;
    const y0 = point.Y - 350;
    const z0 = (point.Z ?? 500) - 500;
    const cy = Math.cos(this.Yaw);
    const sy = Math.sin(this.Yaw);
    const x1 = x0 * cy + z0 * sy;
    const z1 = -x0 * sy + z0 * cy;
    const cp = Math.cos(this.Pitch);
    const sp = Math.sin(this.Pitch);
    return { X: x1, Y: y0 * cp - z1 * sp, Z: y0 * sp + z1 * cp };
  }

  private depthNorm(point: ClusterScatterPoint): number {
    if (point.Z == null) return 1;
    return Math.max(0, Math.min(1, (this.rotate(point).Z + 600) / 1200));
  }

  private readEntityLabel(point: ClusterScatterPoint): string {
    return String(point.Metadata?.['EntityName'] ?? point.Metadata?.['Entity'] ?? 'Unknown');
  }

  private getEntityColorByName(name: string): string {
    let color = this.entityColorMap.get(name);
    if (!color) {
      const palette = this.getActivePalette();
      color = palette[this.entityColorMap.size % palette.length];
      this.entityColorMap.set(name, color);
    }
    return color;
  }

  private getActivePalette(): readonly string[] {
    return this.ColorPalette.length > 0 ? this.ColorPalette : DEFAULT_CLUSTER_SCATTER_COLORS;
  }

  private selectPointForDetail(point: ClusterScatterPoint): void {
    this.SelectedPoint = point;
    this.ShowDetailPanel = true;
    this.DetailEntries = this.buildDetailEntries(point);
    this.ClusterMembers = this._points
      .filter((p) => p.ClusterId === point.ClusterId)
      .sort((a, b) => a.Label.localeCompare(b.Label));
  }

  private computeCentroids(): void {
    if (!this._points.length || !this._clusters.length) {
      this.ClusterCentroids = [];
      this.ClusterHulls = [];
      this.OutlierPointIds = new Set<string>();
      return;
    }
    this.ClusterCentroids = this._clusters.map((cluster) => {
      const members = this._points.filter((p) => p.ClusterId === cluster.Id);
      if (members.length === 0) return { ClusterId: cluster.Id, Cx: 500, Cy: 350, R: 80, Color: cluster.Color };
      const cx = members.reduce((s, p) => s + p.X, 0) / members.length;
      const cy = members.reduce((s, p) => s + p.Y, 0) / members.length;
      const maxDist = Math.max(...members.map((p) => Math.hypot(p.X - cx, p.Y - cy)), 40);
      return { ClusterId: cluster.Id, Cx: cx, Cy: cy, R: Math.min(maxDist + 30, 200), Color: cluster.Color };
    });
    this.computeHullsAndOutliers();
  }

  private computeHullsAndOutliers(): void {
    const points2D: ClusterPoint2D[] = this._points.map((p) => ({
      Id: p.VectorKey,
      X: p.X,
      Y: p.Y,
      ClusterId: p.ClusterId,
    }));
    const summaries = ClusterGeometryEngine.ComputeClusterHulls(points2D);
    const outliers = new Set<string>();
    const palette = this.getActivePalette();
    const hulls: ClusterHullRenderModel[] = [];

    for (const summary of summaries) {
      for (const oid of summary.OutlierIds) outliers.add(oid);
      const cluster = this._clusters.find((c) => c.Id === summary.ClusterId);
      const color = cluster?.Color ?? palette[summary.ClusterId % palette.length];
      const label = cluster?.Label ?? `Cluster ${summary.ClusterId + 1}`;
      const expanded = summary.HullVertices.map((v) => {
        const dx = v.X - summary.Centroid.X;
        const dy = v.Y - summary.Centroid.Y;
        const dist = Math.hypot(dx, dy) || 1;
        return { X: v.X + (dx / dist) * HULL_EXPANSION_SVG_UNITS, Y: v.Y + (dy / dist) * HULL_EXPANSION_SVG_UNITS };
      });
      const minY = expanded.length > 0 ? Math.min(...expanded.map((v) => v.Y)) : summary.Centroid.Y - 24;
      const fullBadgeText = `${label} (${summary.PointCount})`;
      const maxChars = Math.floor((MAX_HULL_BADGE_WIDTH - BADGE_HORIZONTAL_PADDING_SVG) / BADGE_CHAR_WIDTH_SVG);
      const suffix = ` (${summary.PointCount})`;
      const displayBadgeText =
        fullBadgeText.length <= maxChars
          ? fullBadgeText
          : `${label.slice(0, Math.max(4, maxChars - suffix.length - 1)).trimEnd()}…${suffix}`;
      const badgeWidth = Math.max(
        MIN_HULL_BADGE_WIDTH,
        Math.min(MAX_HULL_BADGE_WIDTH, Math.ceil(displayBadgeText.length * BADGE_CHAR_WIDTH_SVG + BADGE_HORIZONTAL_PADDING_SVG)),
      );
      const half = badgeWidth / 2 + BADGE_EDGE_MARGIN_SVG;
      const badgeX = Math.max(half, Math.min(DEFAULT_WIDTH - half, summary.Centroid.X));
      hulls.push({
        ClusterId: summary.ClusterId,
        PointsAttr: expanded.length >= 3 ? expanded.map((v) => `${v.X.toFixed(1)},${v.Y.toFixed(1)}`).join(' ') : '',
        CentroidX: summary.Centroid.X,
        CentroidY: summary.Centroid.Y,
        BadgeX: badgeX,
        BadgeY: Math.max(18, minY - SEMANTIC_BADGE_OFFSET_Y),
        BadgeWidth: badgeWidth,
        Color: color,
        Label: label,
        DisplayBadgeText: displayBadgeText,
        FullBadgeText: fullBadgeText,
        PointCount: summary.PointCount,
      });
    }

    this.OutlierPointIds = outliers;
    this.ClusterHulls = hulls;
  }

  private computeHoveredNeighbors(point: ClusterScatterPoint): void {
    if (this._points.length < 2 || this.NeighborHighlightCount <= 0) {
      this.HoveredNeighborIds = new Set<string>();
      this.HoveredNeighborLines = [];
      return;
    }
    const is3D = this.Is3D;
    const pts2D: ClusterPoint2D[] = this._points.map((p) => ({
      Id: p.VectorKey,
      X: this.PX(p, is3D),
      Y: this.PY(p, is3D),
      ClusterId: p.ClusterId,
    }));
    const neighbors = ClusterGeometryEngine.FindNearestNeighbors(pts2D, point.VectorKey, this.NeighborHighlightCount);
    const byKey = new Map(this._points.map((p) => [p.VectorKey, p]));
    const ids = new Set<string>();
    const lines: NeighborConnectorLine[] = [];
    const x1 = this.PX(point, is3D);
    const y1 = this.PY(point, is3D);
    for (const n of neighbors) {
      ids.add(n.Id);
      const target = byKey.get(n.Id);
      if (target) {
        lines.push({ Key: `${point.VectorKey}_${n.Id}`, X1: x1, Y1: y1, X2: this.PX(target, is3D), Y2: this.PY(target, is3D) });
      }
    }
    this.HoveredNeighborIds = ids;
    this.HoveredNeighborLines = lines;
  }

  private computeBounds(points: ClusterScatterPoint[]): { MinX: number; MinY: number; MaxX: number; MaxY: number } {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of points) {
      if (p.X < minX) minX = p.X;
      if (p.X > maxX) maxX = p.X;
      if (p.Y < minY) minY = p.Y;
      if (p.Y > maxY) maxY = p.Y;
    }
    return { MinX: minX, MinY: minY, MaxX: maxX, MaxY: maxY };
  }

  private buildTooltipEntries(point: ClusterScatterPoint): Array<{ Key: string; Label: string; Value: unknown }> {
    const entries = Object.entries(point.Metadata ?? {});
    const filtered = this.TooltipFields.length > 0 ? entries.filter(([k]) => this.TooltipFields.includes(k)) : entries;
    return this.sortByPriority(
      filtered.map(([Key, Value]) => ({ Key, Label: this.FieldDisplayNames[Key] ?? Key, Value })),
    );
  }

  private buildDetailEntries(point: ClusterScatterPoint): Array<{ Key: string; Label: string; Value: unknown }> {
    const hidden = new Set(['Name', 'Entity', 'EntityIcon', 'RecordID', 'TemplateID', '__mj_UpdatedAt', '__mj_CreatedAt']);
    const raw = Object.entries(point.Metadata ?? {})
      .filter(([k, v]) => !hidden.has(k) && v != null && String(v).trim() !== '')
      .map(([Key, Value]) => ({ Key, Label: this.FieldDisplayNames[Key] ?? Key, Value }));
    return this.sortByPriority(raw);
  }

  private sortByPriority<T extends { Key: string }>(entries: T[]): T[] {
    if (this.FieldPriority.length === 0) return entries;
    const priorityMap = new Map(this.FieldPriority.map((key, idx) => [key, idx]));
    return [...entries].sort((a, b) => (priorityMap.get(a.Key) ?? 99999) - (priorityMap.get(b.Key) ?? 99999));
  }

  private announce(message: string): void {
    this.LiveAnnouncement = message;
  }
}
