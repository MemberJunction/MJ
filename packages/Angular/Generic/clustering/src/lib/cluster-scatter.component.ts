/**
 * @fileoverview Thin L2A MemberJunction wrapper over pure L1A `<mj-cluster-scatter-canvas>`
 * (`@memberjunction/ng-cluster-scatter`).
 *
 * Supplies MJ-specific chrome via `TemplateRef` slots (`<mj-entity-card>` for hover
 * tooltips & detail drawer, `<mj-empty-state>` for empty state) and bridges L0 canonical
 * `MJCancellableEventArgs` outputs to the existing `ClusterScatterComponent` contract.
 * All SVG rendering, convex hulls, 3D projection, k-NN connectors, keyboard selection,
 * and WCAG 2.1 AA accessible data table live exclusively in `<mj-cluster-scatter-canvas>`.
 */

import {
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnChanges,
    Output,
    SimpleChanges,
    TemplateRef,
    ViewChild,
    ViewEncapsulation,
    inject,
} from '@angular/core';
import {
    AfterPointClickEventArgs,
    AfterPointHoverEventArgs,
    AfterViewportChangeEventArgs,
    BeforePointClickEventArgs,
    BeforePointHoverEventArgs,
    BeforeViewportZoomEventArgs,
    ClusterLabelEditedEventArgs,
    ClusterScatterCanvasComponent,
    ClusterSelectedEventArgs,
    ClusterSelectionChangedEventArgs,
} from '@memberjunction/ng-cluster-scatter';
import {
    CancelableEvent,
    ClusterInfo,
    ClusterPoint,
    ClusterSelectedEvent,
    ClusterVisualizationResult,
    ViewportRect,
    ViewportTransform,
} from './clustering.types';

const DEFAULT_VIEWBOX: number[] = [0, 0, 1000, 700];

@Component({
    standalone: false,
    selector: 'mj-cluster-scatter',
    templateUrl: './cluster-scatter.component.html',
    styleUrls: ['./cluster-scatter.component.css'],
    encapsulation: ViewEncapsulation.None,
})
export class ClusterScatterComponent implements OnChanges {
    private readonly cdr = inject(ChangeDetectorRef);

    @ViewChild('canvas', { static: false })
    public Canvas?: ClusterScatterCanvasComponent;

    // ================================================================
    // Data Inputs
    // ================================================================

    @Input() Points: ClusterPoint[] = [];
    @Input() Clusters: ClusterInfo[] = [];
    @Input() ColorBy: 'cluster' | 'entity' = 'cluster';
    @Input() IsLoading = false;

    // ================================================================
    // Customization Inputs
    // ================================================================

    @Input() DotRadius = 5;
    @Input() DotOpacity = 0.75;
    @Input() HighlightRadius = 8;
    @Input() ShowLegend = true;
    @Input() ShowTooltip = true;
    @Input() TooltipFields: string[] = [];
    @Input() FieldPriority: string[] = [];
    @Input() FieldDisplayNames: Record<string, string> = {};
    @Input() EntityName: string | null = null;
    @Input() TooltipTemplate?: TemplateRef<{ $implicit: ClusterPoint; EntityName: string | null }>;
    @Input() DetailCardTemplate?: TemplateRef<{ $implicit: ClusterPoint; EntityName: string | null }>;
    @Input() ColorPalette: string[] = [];
    @Input() EnableZoom = true;
    @Input() EnablePan = true;
    @Input() AnimateTransitions = true;
    @Input() SelectedPointIds: Set<string> = new Set<string>();
    @Input() ShowConvexHulls = true;
    @Input() ShowOutlierCallouts = true;
    @Input() ShowSemanticLabels = true;
    @Input() NeighborHighlightCount = 5;
    @Input() MinZoom = 0.5;
    @Input() MaxZoom = 10;
    @Input() HideTableToggle = false;

    // ================================================================
    // Outputs (backward-compatible L2A event surface)
    // ================================================================

    @Output() PointClicked = new EventEmitter<ClusterPoint>();
    @Output() OpenRecordRequested = new EventEmitter<ClusterPoint>();
    @Output() PointHovered = new EventEmitter<ClusterPoint | null>();
    @Output() BeforePointClick = new EventEmitter<CancelableEvent<ClusterPoint>>();
    @Output() BeforePointHover = new EventEmitter<CancelableEvent<ClusterPoint>>();
    @Output() BeforeZoom = new EventEmitter<CancelableEvent<ViewportRect>>();
    @Output() AfterClusteringComplete = new EventEmitter<ClusterVisualizationResult>();
    @Output() ClusterSelected = new EventEmitter<ClusterSelectedEvent>();
    @Output() SelectionChanged = new EventEmitter<Set<string>>();
    @Output() ViewportChanged = new EventEmitter<ViewportRect>();
    @Output() LabelEdited = new EventEmitter<{ ClusterId: number; OldLabel: string; NewLabel: string }>();

    // ================================================================
    // Delegated State Getters / Setters
    // ================================================================

    public get ViewBox(): number[] {
        return this.Canvas?.ViewBox ?? DEFAULT_VIEWBOX;
    }
    public set ViewBox(value: number[]) {
        if (this.Canvas) {
            this.Canvas.ViewBox = value;
        }
    }

    public get ViewBoxString(): string {
        return this.Canvas?.ViewBoxString ?? DEFAULT_VIEWBOX.join(' ');
    }

    public get Is3D(): boolean {
        return this.Canvas?.Is3D ?? this.Points.some((p) => p.Z != null);
    }

    public get RenderPoints(): ClusterPoint[] {
        return this.Canvas?.RenderPoints ?? this.Points;
    }

    public get Yaw(): number {
        return this.Canvas?.Yaw ?? 0.6;
    }
    public set Yaw(value: number) {
        if (this.Canvas) {
            this.Canvas.Yaw = value;
            this.Canvas.Refresh();
        }
    }

    public get Pitch(): number {
        return this.Canvas?.Pitch ?? 0.45;
    }
    public set Pitch(value: number) {
        if (this.Canvas) {
            this.Canvas.Pitch = value;
            this.Canvas.Refresh();
        }
    }

    public get HoveredPoint(): ClusterPoint | null {
        return this.Canvas?.HoveredPoint ?? null;
    }

    public get SelectedPoint(): ClusterPoint | null {
        return this.Canvas?.SelectedPoint ?? null;
    }

    public get HighlightedKey(): string | null {
        return this.Canvas?.HighlightedKey ?? null;
    }

    public get ShowDetailPanel(): boolean {
        return this.Canvas?.ShowDetailPanel ?? false;
    }

    public get ClusterMembersExpanded(): boolean {
        return this.Canvas?.ClusterMembersExpanded ?? true;
    }

    public get ClusterMembers(): ClusterPoint[] {
        return this.Canvas?.ClusterMembers ?? [];
    }

    public get EditingClusterId(): number | null {
        return this.Canvas?.EditingClusterId ?? null;
    }
    public set EditingClusterId(value: number | null) {
        if (this.Canvas) {
            this.Canvas.EditingClusterId = value;
        }
    }

    public get EditingLabelDraft(): string {
        return this.Canvas?.EditingLabelDraft ?? '';
    }
    public set EditingLabelDraft(value: string) {
        if (this.Canvas) {
            this.Canvas.EditingLabelDraft = value;
        }
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if ((changes['Points'] || changes['Clusters']) && this.Points.length > 0 && this.Clusters.length > 0) {
            this.AfterClusteringComplete.emit({
                Points: this.Points,
                Clusters: this.Clusters,
                Metrics: {
                    SilhouetteScore: 0,
                    ClusterCount: this.Clusters.length,
                    ComputationTimeMs: 0,
                    RecordCount: this.Points.length,
                    OutlierCount: this.Points.filter((p) => p.ClusterId < 0).length,
                },
                Config: {
                    EntityName: this.EntityName ?? '',
                    EntityDocumentID: '',
                    Algorithm: 'kmeans',
                    K: this.Clusters.length,
                    Epsilon: 0,
                    MinPoints: 0,
                    DistanceMetric: 'cosine',
                    MaxRecords: this.Points.length,
                    Filter: '',
                },
            });
        }
    }

    // ================================================================
    // Event Bridges (L1A MJCancellableEventArgs -> L2A contract)
    // ================================================================

    public OnCanvasBeforePointClick(event: BeforePointClickEventArgs<ClusterScatterCanvasComponent>): void {
        const cancelable: CancelableEvent<ClusterPoint> = { Data: event.Point, Cancel: event.Cancel };
        this.BeforePointClick.emit(cancelable);
        if (cancelable.Cancel) {
            event.Cancel = true;
        }
    }

    public OnCanvasAfterPointClick(event: AfterPointClickEventArgs<ClusterScatterCanvasComponent>): void {
        this.PointClicked.emit(event.Point);
    }

    public OnCanvasBeforePointHover(event: BeforePointHoverEventArgs<ClusterScatterCanvasComponent>): void {
        const cancelable: CancelableEvent<ClusterPoint> = { Data: event.Point, Cancel: event.Cancel };
        this.BeforePointHover.emit(cancelable);
        if (cancelable.Cancel) {
            event.Cancel = true;
        }
    }

    public OnCanvasAfterPointHover(event: AfterPointHoverEventArgs<ClusterScatterCanvasComponent>): void {
        this.PointHovered.emit(event.Point);
    }

    public OnCanvasBeforeZoom(event: BeforeViewportZoomEventArgs<ClusterScatterCanvasComponent>): void {
        const cancelable: CancelableEvent<ViewportRect> = { Data: event.ProposedViewport, Cancel: event.Cancel };
        this.BeforeZoom.emit(cancelable);
        if (cancelable.Cancel) {
            event.Cancel = true;
        }
    }

    public OnCanvasViewportChanged(event: AfterViewportChangeEventArgs<ClusterScatterCanvasComponent>): void {
        this.ViewportChanged.emit(event.Viewport);
    }

    public OnCanvasSelectionChanged(event: ClusterSelectionChangedEventArgs<ClusterScatterCanvasComponent>): void {
        const next = new Set(event.SelectedPointIds);
        this.SelectedPointIds = next;
        this.SelectionChanged.emit(next);
    }

    public OnCanvasClusterSelected(event: ClusterSelectedEventArgs<ClusterScatterCanvasComponent>): void {
        this.ClusterSelected.emit({
            ClusterId: event.ClusterId,
            Label: event.Label,
            Color: event.Color,
            MemberCount: event.MemberCount,
        });
    }

    public OnCanvasLabelEdited(event: ClusterLabelEditedEventArgs<ClusterScatterCanvasComponent>): void {
        this.Clusters = this.Clusters.map((c) =>
            c.Id === event.ClusterId ? { ...c, Label: event.NewLabel } : c,
        );
        this.LabelEdited.emit({
            ClusterId: event.ClusterId,
            OldLabel: event.OldLabel,
            NewLabel: event.NewLabel,
        });
        this.cdr.markForCheck();
    }

    // ================================================================
    // Delegated Public API
    // ================================================================

    public GetViewBoxString(): string {
        return this.ViewBox.join(' ');
    }

    public GetViewportTransform(): ViewportTransform {
        return this.Canvas?.GetViewportTransform() ?? { TranslateX: 0, TranslateY: 0, Scale: 1 };
    }

    public SetViewportTransform(vt: ViewportTransform): void {
        this.Canvas?.SetViewportTransform(vt);
    }

    public ZoomToCluster(clusterId: number): void {
        this.Canvas?.ZoomToCluster(clusterId);
    }

    public ResetZoom(): void {
        this.Canvas?.ResetViewport();
    }

    public ResetRotation(): void {
        this.Canvas?.ResetRotation();
    }

    public GetVisiblePoints(): ClusterPoint[] {
        return this.Canvas?.GetVisiblePoints() ?? [];
    }

    public SelectPoints(ids: string[]): void {
        this.Canvas?.SelectItems(ids);
    }

    public ClearSelection(): void {
        this.Canvas?.ClearSelection();
    }

    public HighlightCluster(clusterId: number): void {
        this.Canvas?.HighlightCluster(clusterId);
    }

    public ExportSVG(): string {
        return this.Canvas?.ExportSVG() ?? '';
    }

    public CloseDetailPanel(): void {
        this.Canvas?.CloseDetailPanel();
    }

    public ToggleAccessibleTable(): void {
        this.Canvas?.ToggleAccessibleTable();
    }

    public ToggleClusterMembers(): void {
        this.Canvas?.ToggleClusterMembers();
    }

    public Refresh(): void {
        this.Canvas?.Refresh();
    }

    public CommitLabelEdit(cluster: ClusterInfo): void {
        this.Canvas?.CommitLabelEdit(cluster);
    }

    public CancelLabelEdit(): void {
        this.Canvas?.CancelLabelEdit();
    }

    public OnPointMouseEnter(point: ClusterPoint, event: MouseEvent): void {
        this.Canvas?.OnPointMouseEnter(point, event);
    }

    public OnPointMouseLeave(): void {
        this.Canvas?.OnPointMouseLeave();
    }

    public OnPointClick(point: ClusterPoint): void {
        this.Canvas?.OnPointClick(point);
    }

    public OnHullClick(clusterId: number, event: MouseEvent): void {
        this.Canvas?.OnHullClick(clusterId, event);
    }

    public PX(point: ClusterPoint, is3D: boolean): number;
    public PX(point: ClusterPoint): number;
    public PX(point: ClusterPoint, is3D?: boolean): number {
        return this.Canvas ? this.Canvas.PX(point, is3D) : point.X;
    }

    public PY(point: ClusterPoint, is3D: boolean): number;
    public PY(point: ClusterPoint): number;
    public PY(point: ClusterPoint, is3D?: boolean): number {
        return this.Canvas ? this.Canvas.PY(point, is3D) : point.Y;
    }

    public GetPointRadius(point: ClusterPoint, is3D: boolean): number;
    public GetPointRadius(point: ClusterPoint): number;
    public GetPointRadius(point: ClusterPoint, is3D?: boolean): number {
        return this.Canvas ? this.Canvas.GetPointRadius(point, is3D) : this.DotRadius;
    }

    public GetPointOpacity(point: ClusterPoint, is3D: boolean): number;
    public GetPointOpacity(point: ClusterPoint): number;
    public GetPointOpacity(point: ClusterPoint, is3D?: boolean): number {
        return this.Canvas ? this.Canvas.GetPointOpacity(point, is3D) : this.DotOpacity;
    }

    public GetPointColor(point: ClusterPoint): string {
        return this.Canvas ? this.Canvas.GetPointColor(point) : 'var(--mj-text-muted)';
    }

    public GetClusterLabel(point: ClusterPoint): string {
        return this.Canvas ? this.Canvas.GetClusterLabel(point) : '';
    }

    public GetClusterLabelById(clusterId: number): string {
        return this.Canvas ? this.Canvas.GetClusterLabelById(clusterId) : '';
    }

    public GetClusterColor(clusterId: number): string {
        return this.Canvas ? this.Canvas.GetClusterColor(clusterId) : 'var(--mj-text-muted)';
    }

    public IsSelected(point: ClusterPoint): boolean {
        return this.SelectedPointIds.has(point.VectorKey);
    }

    public IsHighlighted(point: ClusterPoint): boolean {
        return this.HighlightedKey === point.VectorKey;
    }
}
