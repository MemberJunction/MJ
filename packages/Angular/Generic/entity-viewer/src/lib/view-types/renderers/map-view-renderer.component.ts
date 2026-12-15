import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  Input,
  OnChanges,
  OnInit,
  Output,
  SimpleChanges,
  ViewChild,
  ViewEncapsulation,
} from '@angular/core';
import {
  EntityFieldTSType,
  EntityInfo,
  IMetadataProvider,
  ResolveMapLatitudeField,
  ResolveMapLongitudeField,
  RunViewParams,
} from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  MapDisplayState,
  MapMarkerClickEvent,
  MapRenderMode,
  MapViewComponent,
} from '@memberjunction/ng-map-view';
import {
  GeoPoint2D,
  MapBoundingBoxFilter,
  MapViewConfigSpec,
  MapViewRenderMode,
  SpatialFilterUtil,
  SpatialHealthSummary,
} from '@memberjunction/viewing-core';
import { AfterRowClickEventArgs, AfterRowDoubleClickEventArgs } from '../../entity-data-grid/events/grid-events';
import { IViewRenderer, ViewDataRequest, ViewDrilldownFilterRequest, ViewRelatedRecordNavigation } from '../view-type.contracts';
import {
  BuildDrilldownTabId,
  ClampDrilldownSplitSize,
  CloseDrilldownTab,
  DEFAULT_DRILLDOWN_SPLIT_SIZE,
  HydratedDrilldownTab,
  OpenOrFocusDrilldownTab,
  PersistedDrilldownTab,
  ResolveActiveDrilldownTabId,
} from './drilldown-tabs.helper';

/** Semantic token palette for Map Color-By legend swatches and drill-down tabs. */
const MAP_CATEGORY_PALETTE: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-status-info)',
  'var(--mj-brand-primary-hover)',
  'var(--mj-status-success-text)',
  'var(--mj-status-warning-text)',
];

/** Maximum key preview fields displayed inside the floating Pin Preview Card. */
const MAX_PIN_PREVIEW_FIELDS = 4; // UX density: keeps floating pin card scannable over the map canvas
/** Minimum drag distance in pixels before treating a pointer gesture as a bounding-box lasso. */
const MIN_LASSO_DRAG_PX = 8; // Input threshold: prevents accidental clicks from triggering spatial filters

interface MapColorLegendEntry {
  Value: string;
  Count: number;
  ColorToken: string;
  Records: Record<string, unknown>[];
}

interface PinPreviewField {
  Label: string;
  Value: string;
}

interface MapDropdownOption {
  Value: string;
  Label: string;
}

/**
 * Persisted configuration for the Map view type, extending the shared {@link MapViewConfigSpec}
 * with typed `<mj-map-view>` display state and backward-compatible `boundary` render mode.
 */
export interface MapViewConfig extends Omit<MapViewConfigSpec, 'renderMode' | 'displayState'> {
  renderMode?: MapViewRenderMode | MapRenderMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  displayState?: MapDisplayState; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/**
 * MapViewRendererComponent
 * ------------------------
 * World-class spatial studio renderer hosting `<mj-map-view>` with:
 * - Floating glass mode bar (`Points | Cluster | Choropleth | Heat`)
 * - `Color By` field picker + interactive legend
 * - Geocoded vs Unmapped spatial health pill (`SpatialFilterUtil.ComputeSpatialHealth()`)
 * - Spatial Bounding-Box / Lasso filter mode opening matching records in `<mj-drilldown-tabs-pane>`
 * - Rich Pin Hover/Click Preview Card with key entity fields + "Open Record" CTA
 */
@Component({
  standalone: false,
  selector: 'mj-map-view-renderer',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (entity) {
      <div class="map-studio-shell" data-testid="map-view-renderer">
        <div class="map-studio-body">
          @if (HydratedDrilldownTabs.length > 0) {
            <mj-split-pane
              Direction="vertical"
              Unit="percent"
              PrimaryPane="second"
              [PrimarySize]="DrilldownSplitSize"
              (ResizeEnd)="OnSplitResizeEnd($event)">
              <div paneFirst class="map-canvas-stage">
                <ng-container *ngTemplateOutlet="mapCanvasTpl"></ng-container>
              </div>
              <div paneSecond class="map-drilldown-wrap">
                <mj-drilldown-tabs-pane
                  [Provider]="ProviderToUse"
                  [Entity]="entity"
                  [Tabs]="HydratedDrilldownTabs"
                  [ActiveTabId]="ActiveDrilldownTabId"
                  [GridParams]="DrilldownGridParams"
                  TestIdPrefix="map"
                  (TabSelected)="OnSelectDrilldownTab($event)"
                  (TabClosed)="OnCloseDrilldownTab($event)"
                  (CloseAllRequested)="ResetDrilldownTabs()"
                  (OpenAsGridFilterRequested)="OnOpenAsGridFilter($event)"
                  (RowClicked)="OnDrilldownRowClicked($event)"
                  (RowDoubleClicked)="OnDrilldownRowDoubleClicked($event)"
                  (OpenRelatedRecordRequested)="openRelatedRecordRequested.emit($event)">
                </mj-drilldown-tabs-pane>
              </div>
            </mj-split-pane>
          } @else {
            <div class="map-canvas-stage">
              <ng-container *ngTemplateOutlet="mapCanvasTpl"></ng-container>
            </div>
          }
        </div>
      </div>

      <ng-template #mapCanvasTpl>
        <div class="map-canvas-inner">
          <mj-map-view
            [Entity]="entity"
            [Records]="records"
            [TotalRecordCount]="totalRecordCount ?? 0"
            [LatitudeField]="EffectiveLatitudeField"
            [LongitudeField]="EffectiveLongitudeField"
            [RenderMode]="ActiveRenderMode"
            [DisplayState]="ActiveDisplayState"
            (MarkerClick)="OnMarkerClick($event)"
            (RenderModeChange)="OnMapRenderModeChange($event)"
            (DisplayStateChange)="OnDisplayStateChange($event)">
          </mj-map-view>

          <!-- Floating Glass Control Bar -->
          <div class="map-glass-bar" data-testid="map-glass-mode-bar">
            <div class="map-mode-pills" role="group" aria-label="Map layer mode">
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="SelectedStudioMode === 'point' ? 'primary' : 'outline'"
                data-testid="map-mode-point"
                (click)="SetStudioMode('point')">
                <i class="fa-solid fa-location-dot" aria-hidden="true"></i>
                <span>Points</span>
              </button>
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="SelectedStudioMode === 'cluster' ? 'primary' : 'outline'"
                data-testid="map-mode-cluster"
                (click)="SetStudioMode('cluster')">
                <i class="fa-solid fa-circle-nodes" aria-hidden="true"></i>
                <span>Cluster</span>
              </button>
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="SelectedStudioMode === 'choropleth' ? 'primary' : 'outline'"
                data-testid="map-mode-choropleth"
                (click)="SetStudioMode('choropleth')">
                <i class="fa-solid fa-earth-americas" aria-hidden="true"></i>
                <span>Choropleth</span>
              </button>
              <button
                mjButton
                type="button"
                Size="sm"
                [Variant]="SelectedStudioMode === 'heatmap' ? 'primary' : 'outline'"
                data-testid="map-mode-heatmap"
                (click)="SetStudioMode('heatmap')">
                <i class="fa-solid fa-fire" aria-hidden="true"></i>
                <span>Heat</span>
              </button>
            </div>

            <div class="map-glass-divider"></div>

            <div class="map-colorby-picker" data-testid="map-colorby-picker">
              <span class="map-glass-label">Color by</span>
              <mj-dropdown
                AriaLabel="Color by field"
                [Data]="ColorByOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [Filterable]="true"
                [ngModel]="ColorByField"
                (ValueChange)="OnColorByFieldChange($event)">
              </mj-dropdown>
            </div>

            <button
              mjButton
              type="button"
              Size="sm"
              [Variant]="IsLassoMode ? 'primary' : 'outline'"
              data-testid="map-lasso-toggle-btn"
              (click)="ToggleLassoMode()">
              <i class="fa-solid fa-vector-square" aria-hidden="true"></i>
              <span>{{ IsLassoMode ? 'Drawing Area...' : 'Area Filter' }}</span>
            </button>

            @if (ShowUnmappedIndicator) {
              <button
                type="button"
                class="map-health-pill"
                [class.map-health-pill--warn]="SpatialHealth.UnmappedCount > 0"
                data-testid="map-spatial-health-pill"
                (click)="OpenUnmappedDrilldown()">
                <i class="fa-solid fa-location-crosshairs" aria-hidden="true"></i>
                <span>{{ SpatialHealth.MappedCount }}/{{ SpatialHealth.TotalRecords }} Geocoded</span>
                @if (SpatialHealth.UnmappedCount > 0) {
                  <span class="map-health-unmapped">· {{ SpatialHealth.UnmappedCount }} Unmapped</span>
                }
              </button>
            }
          </div>

          <!-- Interactive Spatial Bounding-Box / Lasso Draw Overlay -->
          @if (IsLassoMode) {
            <div
              class="map-lasso-overlay"
              data-testid="map-lasso-overlay"
              (pointerdown)="OnLassoPointerDown($event)"
              (pointermove)="OnLassoPointerMove($event)"
              (pointerup)="OnLassoPointerUp($event)">
              <div class="map-lasso-hint">Drag across the map to select records inside an area</div>
              @if (LassoBoxRect) {
                <div
                  class="map-lasso-rect"
                  [style.left.px]="LassoBoxRect.Left"
                  [style.top.px]="LassoBoxRect.Top"
                  [style.width.px]="LassoBoxRect.Width"
                  [style.height.px]="LassoBoxRect.Height">
                </div>
              }
            </div>
          }

          <!-- Color-By Interactive Legend -->
          @if (LegendEntries.length > 0) {
            <div class="map-legend-card" data-testid="map-color-legend">
              <div class="map-legend-title">{{ ColorByFieldLabel }}</div>
              <div class="map-legend-list">
                @for (entry of LegendEntries; track entry.Value) {
                  <button
                    type="button"
                    class="map-legend-item"
                    data-testid="map-legend-item"
                    (click)="OpenLegendCategoryDrilldown(entry)">
                    <span class="map-legend-swatch" [style.background]="entry.ColorToken"></span>
                    <span class="map-legend-label">{{ entry.Value }}</span>
                    <span class="map-legend-count">{{ entry.Count }}</span>
                  </button>
                }
              </div>
            </div>
          }

          <!-- Rich Pin Preview Card -->
          @if (ActivePreviewRecord) {
            <div class="map-pin-preview-card" data-testid="map-pin-preview-card">
              <div class="map-pin-preview-header">
                <div class="map-pin-preview-title-wrap">
                  <h4 class="map-pin-preview-title">{{ ActivePreviewTitle }}</h4>
                  @if (ActivePreviewCoords) {
                    <span class="map-pin-preview-coords">{{ ActivePreviewCoords }}</span>
                  }
                </div>
                <button
                  type="button"
                  class="map-pin-preview-close"
                  aria-label="Close pin preview"
                  (click)="ClosePinPreview()">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
              @if (ActivePreviewFields.length > 0) {
                <dl class="map-pin-preview-fields">
                  @for (pf of ActivePreviewFields; track pf.Label) {
                    <div class="map-pin-preview-row">
                      <dt>{{ pf.Label }}</dt>
                      <dd>{{ pf.Value }}</dd>
                    </div>
                  }
                </dl>
              }
              <div class="map-pin-preview-footer">
                <button
                  mjButton
                  type="button"
                  Variant="primary"
                  Size="sm"
                  data-testid="map-pin-open-record-btn"
                  (click)="OpenPreviewRecord()">
                  <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                  <span>Open Record</span>
                </button>
              </div>
            </div>
          }
        </div>
      </ng-template>
    } @else {
      <mj-empty-state
        class="map-view-renderer-empty-fill"
        Icon="fa-solid fa-map-location-dot"
        Title="No entity selected to map." />
    }
  `,
  styles: [`
    mj-map-view-renderer {
      display: block;
      height: 100%;
      isolation: isolate;
      position: relative;
      z-index: 1;
    }
    .map-view-renderer-empty-fill {
      height: 100%;
    }
    .map-studio-shell,
    .map-studio-body,
    .map-canvas-stage,
    .map-canvas-inner {
      width: 100%;
      height: 100%;
      min-height: 0;
      position: relative;
    }
    .map-studio-shell {
      display: flex;
      flex-direction: column;
    }
    .map-studio-body {
      flex: 1 1 auto;
    }
    /* Hide the inner <mj-map-view> legacy toolbar since MapViewRenderer provides the unified floating glass studio bar */
    mj-map-view-renderer .mj-map-toolbar {
      display: none !important;
    }
    .map-drilldown-wrap {
      width: 100%;
      height: 100%;
      min-height: 0;
    }
    .map-glass-bar {
      position: absolute;
      top: 12px;
      left: 52px;
      right: 12px;
      z-index: 1100;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 10px;
      background: color-mix(in srgb, var(--mj-bg-surface) 88%, transparent);
      backdrop-filter: blur(10px);
      border: 1px solid var(--mj-border-default);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.1);
    }
    .map-mode-pills {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .map-glass-divider {
      width: 1px;
      height: 20px;
      background: var(--mj-border-default);
    }
    .map-colorby-picker {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 170px;
    }
    .map-glass-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
      white-space: nowrap;
    }
    .map-health-pill {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--mj-status-success-border);
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .map-health-pill--warn {
      border-color: var(--mj-status-warning-border);
      background: var(--mj-status-warning-bg);
      color: var(--mj-status-warning-text);
    }
    .map-health-unmapped {
      text-decoration: underline;
    }
    .map-lasso-overlay {
      position: absolute;
      inset: 0;
      z-index: 1050;
      cursor: crosshair;
      background: color-mix(in srgb, var(--mj-brand-primary) 6%, transparent);
    }
    .map-lasso-hint {
      position: absolute;
      bottom: 16px;
      left: 50%;
      transform: translateX(-50%);
      padding: 6px 12px;
      border-radius: 999px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-brand-primary);
      color: var(--mj-text-primary);
      font-size: 12px;
      font-weight: 500;
      pointer-events: none;
    }
    .map-lasso-rect {
      position: absolute;
      border: 2px dashed var(--mj-brand-primary);
      background: color-mix(in srgb, var(--mj-brand-primary) 16%, transparent);
      border-radius: 4px;
      pointer-events: none;
    }
    .map-legend-card {
      position: absolute;
      left: 12px;
      bottom: 16px;
      z-index: 1100;
      min-width: 160px;
      max-width: 240px;
      max-height: 220px;
      overflow-y: auto;
      padding: 10px;
      border-radius: 10px;
      background: color-mix(in srgb, var(--mj-bg-surface) 92%, transparent);
      backdrop-filter: blur(8px);
      border: 1px solid var(--mj-border-default);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.12);
    }
    .map-legend-title {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      color: var(--mj-text-secondary);
      margin-bottom: 6px;
    }
    .map-legend-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .map-legend-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 6px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--mj-text-primary);
      font-size: 12px;
      text-align: left;
      cursor: pointer;
    }
    .map-legend-item:hover {
      background: var(--mj-bg-surface-hover);
    }
    .map-legend-swatch {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .map-legend-label {
      flex: 1 1 auto;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .map-legend-count {
      font-size: 11px;
      color: var(--mj-text-muted);
      font-variant-numeric: tabular-nums;
    }
    .map-pin-preview-card {
      position: absolute;
      right: 16px;
      bottom: 16px;
      z-index: 1100;
      width: 280px;
      padding: 12px;
      border-radius: 12px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.16);
    }
    .map-pin-preview-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }
    .map-pin-preview-title-wrap {
      min-width: 0;
    }
    .map-pin-preview-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .map-pin-preview-coords {
      font-size: 11px;
      color: var(--mj-text-muted);
      font-variant-numeric: tabular-nums;
    }
    .map-pin-preview-close {
      width: 24px;
      height: 24px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--mj-text-muted);
      cursor: pointer;
    }
    .map-pin-preview-close:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .map-pin-preview-fields {
      margin: 0 0 10px 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .map-pin-preview-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
    }
    .map-pin-preview-row dt {
      color: var(--mj-text-muted);
    }
    .map-pin-preview-row dd {
      margin: 0;
      font-weight: 500;
      color: var(--mj-text-primary);
      text-align: right;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .map-pin-preview-footer {
      display: flex;
      justify-content: flex-end;
    }
  `],
})
export class MapViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<MapViewConfig>, OnInit, OnChanges
{
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild(MapViewComponent)
  public MapView?: MapViewComponent;

  // ---- IViewRenderer inputs (camelCase per host contract) ----
  @Input() entity: EntityInfo | null = null;
  @Input() records: Record<string, unknown>[] = [];
  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;

  @Input()
  set provider(value: IMetadataProvider | null | undefined) {
    this.Provider = value ?? null;
  }
  get provider(): IMetadataProvider | null | undefined {
    return this.Provider;
  }

  private _config: MapViewConfig = {};
  @Input()
  set config(value: MapViewConfig) {
    this._config = value ?? {};
    this.applyConfig();
  }
  get config(): MapViewConfig {
    return this._config;
  }

  @Input() totalRecordCount?: number;
  @Input() page?: number;
  @Input() pageSize?: number;
  @Input() isLoading?: boolean;

  // ---- IViewRenderer outputs ----
  @Output() recordSelected = new EventEmitter<unknown>();
  @Output() recordOpened = new EventEmitter<unknown>();
  @Output() configChanged = new EventEmitter<MapViewConfig>();
  @Output() dataRequest = new EventEmitter<ViewDataRequest>();
  @Output() DrilldownToGridRequested = new EventEmitter<ViewDrilldownFilterRequest>();
  /** NAVIGATION: a drill-down grid foreign-key click asks the outer app to open the related record. */
  @Output() openRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>();

  // ---- Render state ----
  public ActiveRenderMode: MapRenderMode = 'point';
  public SelectedStudioMode: MapViewRenderMode = 'point';

  /** @deprecated Use {@link ActiveRenderMode}. */
  public get activeRenderMode(): MapRenderMode {
    return this.ActiveRenderMode;
  }
  /** @deprecated Use {@link ActiveRenderMode}. */
  public set activeRenderMode(value: MapRenderMode) {
    this.ActiveRenderMode = value;
  }

  public ActiveDisplayState: Partial<MapDisplayState> | null = null;

  /** @deprecated Use {@link ActiveDisplayState}. */
  public get activeDisplayState(): Partial<MapDisplayState> | null {
    return this.ActiveDisplayState;
  }
  /** @deprecated Use {@link ActiveDisplayState}. */
  public set activeDisplayState(value: Partial<MapDisplayState> | null) {
    this.ActiveDisplayState = value;
  }

  // ---- Spatial Studio state ----
  public ColorByOptions: MapDropdownOption[] = [];
  public LegendEntries: MapColorLegendEntry[] = [];
  public SpatialHealth: SpatialHealthSummary = { TotalRecords: 0, MappedCount: 0, UnmappedCount: 0, MappedPercent: 100 };
  public IsLassoMode = false;
  public LassoBoxRect: { Left: number; Top: number; Width: number; Height: number } | null = null;
  private lassoAnchor: { X: number; Y: number } | null = null;

  public ActivePreviewRecord: Record<string, unknown> | null = null;
  public ActivePreviewTitle = '';
  public ActivePreviewCoords = '';
  public ActivePreviewFields: PinPreviewField[] = [];

  public DrilldownTabs: PersistedDrilldownTab[] = [];
  public HydratedDrilldownTabs: HydratedDrilldownTab[] = [];
  public ActiveDrilldownTabId: string | null = null;
  public DrilldownSplitSize = DEFAULT_DRILLDOWN_SPLIT_SIZE;
  public DrilldownGridParams: RunViewParams | null = null;
  private tabRecordsById = new Map<string, Record<string, unknown>[]>();

  public get ColorByField(): string {
    return this._config.colorByField ?? '';
  }

  public get ColorByFieldLabel(): string {
    if (!this.ColorByField) return '';
    const f = this.entity?.Fields.find((field) => field.Name.toLowerCase() === this.ColorByField.toLowerCase());
    return f?.DisplayNameOrName ?? this.ColorByField;
  }

  public get EffectiveLatitudeField(): string {
    return (
      this._config.latitudeField?.trim() ||
      (this.entity ? ResolveMapLatitudeField(this.entity, '__mj_Latitude') : '__mj_Latitude')
    );
  }

  public get EffectiveLongitudeField(): string {
    return (
      this._config.longitudeField?.trim() ||
      (this.entity ? ResolveMapLongitudeField(this.entity, '__mj_Longitude') : '__mj_Longitude')
    );
  }

  public get ShowUnmappedIndicator(): boolean {
    return this._config.showUnmappedIndicator ?? true;
  }

  ngOnInit(): void {
    this.dataRequest.emit({ loadAll: true });
    this.DrilldownGridParams = this.entity ? { EntityName: this.entity.Name } : null;
    this.rebuildColorByOptions();
    this.recomputeSpatialState();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['entity']) {
      this.DrilldownGridParams = this.entity ? { EntityName: this.entity.Name } : null;
      this.rebuildColorByOptions();
    }
    if (changes['entity'] || changes['records'] || changes['config']) {
      this.recomputeSpatialState();
    }
  }

  public SetStudioMode(mode: MapViewRenderMode): void {
    this.SelectedStudioMode = mode;
    const underlyingMode: MapRenderMode = mode === 'cluster' ? 'point' : mode;
    const clusterEnabled = mode === 'cluster';
    const nextDisplayState: MapDisplayState = {
      ZoomLevel: this.ActiveDisplayState?.ZoomLevel ?? 2,
      CenterLat: this.ActiveDisplayState?.CenterLat ?? 20,
      CenterLng: this.ActiveDisplayState?.CenterLng ?? 0,
      ClusterMarkers: clusterEnabled,
    };
    this.ActiveRenderMode = underlyingMode;
    this.ActiveDisplayState = nextDisplayState;
    this._config = {
      ...this._config,
      renderMode: mode,
      clusterEnabled,
      displayState: nextDisplayState,
    };
    this.configChanged.emit(this._config);
    this.cdr.markForCheck();
  }

  public OnColorByFieldChange(val: unknown): void {
    const fieldName = typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
    this._config = { ...this._config, colorByField: fieldName };
    this.configChanged.emit(this._config);
    this.rebuildLegend();
    this.cdr.markForCheck();
  }

  public ToggleLassoMode(): void {
    this.IsLassoMode = !this.IsLassoMode;
    this.LassoBoxRect = null;
    this.lassoAnchor = null;
    this.cdr.markForCheck();
  }

  public OnLassoPointerDown(event: PointerEvent): void {
    const target = event.currentTarget as HTMLElement | null;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    this.lassoAnchor = { X: event.clientX - rect.left, Y: event.clientY - rect.top };
    this.LassoBoxRect = { Left: this.lassoAnchor.X, Top: this.lassoAnchor.Y, Width: 0, Height: 0 };
  }

  public OnLassoPointerMove(event: PointerEvent): void {
    if (!this.lassoAnchor) return;
    const target = event.currentTarget as HTMLElement | null;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const curX = event.clientX - rect.left;
    const curY = event.clientY - rect.top;
    this.LassoBoxRect = {
      Left: Math.min(this.lassoAnchor.X, curX),
      Top: Math.min(this.lassoAnchor.Y, curY),
      Width: Math.abs(curX - this.lassoAnchor.X),
      Height: Math.abs(curY - this.lassoAnchor.Y),
    };
    this.cdr.markForCheck();
  }

  public OnLassoPointerUp(event: PointerEvent): void {
    const target = event.currentTarget as HTMLElement | null;
    const box = this.LassoBoxRect;
    this.lassoAnchor = null;
    this.LassoBoxRect = null;
    this.IsLassoMode = false;

    if (!target || !box || (box.Width < MIN_LASSO_DRAG_PX && box.Height < MIN_LASSO_DRAG_PX)) {
      this.cdr.markForCheck();
      return;
    }

    if (!this.MapView) {
      this.cdr.markForCheck();
      return;
    }

    const overlayRect = target.getBoundingClientRect();
    const mapContainerRect = this.MapView.GetMapContainerRect();
    const offsetX = mapContainerRect ? overlayRect.left - mapContainerRect.left : 0;
    const offsetY = mapContainerRect ? overlayRect.top - mapContainerRect.top : 0;

    const bounds = this.MapView.PixelRectToGeoBounds({
      MinX: box.Left + offsetX,
      MinY: box.Top + offsetY,
      MaxX: box.Left + box.Width + offsetX,
      MaxY: box.Top + box.Height + offsetY,
    });
    if (!bounds) {
      this.cdr.markForCheck();
      return;
    }

    this.ApplySpatialBoundsFilter(bounds);
  }

  /**
   * Filters geocoded records inside `bounds` via {@link SpatialFilterUtil.PointInBoundingBox}
   * and opens a matching tab in `<mj-drilldown-tabs-pane>`.
   */
  public ApplySpatialBoundsFilter(bounds: MapBoundingBoxFilter): Record<string, unknown>[] {
    const pointFor = this.createPointReader();
    const matched = this.records.filter((rec) => {
      const pt = pointFor(rec);
      return pt != null && SpatialFilterUtil.PointInBoundingBox(pt, bounds);
    });
    this._config = { ...this._config, spatialBoundsFilter: bounds };
    this.configChanged.emit(this._config);
    const label = `Area (${bounds.South.toFixed(1)}°, ${bounds.West.toFixed(1)}° → ${bounds.North.toFixed(1)}°, ${bounds.East.toFixed(1)}°)`;
    this.openCustomDrilldownTab(`spatial_bbox_${bounds.South.toFixed(2)}_${bounds.West.toFixed(2)}`, label, matched, 'var(--mj-brand-primary)');
    return matched;
  }

  /**
   * Filters geocoded records inside `polygon` via {@link SpatialFilterUtil.PointInPolygon}
   * and opens a matching tab in `<mj-drilldown-tabs-pane>`.
   */
  public ApplySpatialPolygonFilter(polygon: readonly GeoPoint2D[], label = 'Lasso Selection'): Record<string, unknown>[] {
    const pointFor = this.createPointReader();
    const matched = this.records.filter((rec) => {
      const pt = pointFor(rec);
      return pt != null && SpatialFilterUtil.PointInPolygon(pt, polygon);
    });
    this.openCustomDrilldownTab(`spatial_poly_${polygon.length}_${matched.length}`, label, matched, 'var(--mj-brand-primary)');
    return matched;
  }

  public OpenLegendCategoryDrilldown(entry: MapColorLegendEntry): void {
    const field = this.ColorByField || 'Category';
    const predicates = [{ Field: field, FieldLabel: this.ColorByFieldLabel, Value: entry.Value }];
    const tabId = BuildDrilldownTabId(predicates);
    this.openCustomDrilldownTab(tabId, `${this.ColorByFieldLabel}: ${entry.Value}`, entry.Records, entry.ColorToken, predicates);
  }

  public OpenUnmappedDrilldown(): void {
    if (this.SpatialHealth.UnmappedCount === 0) return;
    const pointFor = this.createPointReader();
    const unmapped = this.records.filter((r) => pointFor(r) == null);
    this.openCustomDrilldownTab('map_unmapped', 'Unmapped Records', unmapped, 'var(--mj-status-warning)');
  }

  public ClosePinPreview(): void {
    this.ActivePreviewRecord = null;
    this.ActivePreviewFields = [];
    this.cdr.markForCheck();
  }

  public OpenPreviewRecord(): void {
    if (this.ActivePreviewRecord) {
      this.recordOpened.emit(this.ActivePreviewRecord);
    }
  }

  OnMarkerClick(event: MapMarkerClickEvent): void {
    this.recordSelected.emit(event.Record);
    this.populatePinPreview(event.Record, event.Latitude, event.Longitude);
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link OnMarkerClick}. */
  onMarkerClick(event: MapMarkerClickEvent): void {
    return this.OnMarkerClick(event);
  }

  OnMapRenderModeChange(mode: MapRenderMode): void {
    this.OnRenderModeChange(mode);
  }

  OnRenderModeChange(mode: MapRenderMode): void {
    const clusterEnabled = mode === 'point' && this.SelectedStudioMode === 'cluster';
    const nextStudioMode: MapViewRenderMode = clusterEnabled
      ? 'cluster'
      : mode === 'boundary'
        ? 'point'
        : mode;
    const nextDisplayState: MapDisplayState = {
      ...(this.ActiveDisplayState ?? {}),
      ClusterMarkers: clusterEnabled,
    };
    this.ActiveRenderMode = mode;
    this.SelectedStudioMode = nextStudioMode;
    this.ActiveDisplayState = nextDisplayState;
    this._config = {
      ...this._config,
      renderMode: clusterEnabled ? 'cluster' : mode,
      clusterEnabled,
      displayState: nextDisplayState,
    };
    this.configChanged.emit(this._config);
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link OnRenderModeChange}. */
  onRenderModeChange(mode: MapRenderMode): void {
    return this.OnRenderModeChange(mode);
  }

  OnDisplayStateChange(state: MapDisplayState): void {
    const normalized: MapDisplayState = {
      ...state,
      ClusterMarkers: this.SelectedStudioMode === 'cluster',
    };
    this._config = { ...this._config, displayState: normalized };
    this.ActiveDisplayState = normalized;
    this.configChanged.emit(this._config);
  }

  /** @deprecated Use {@link OnDisplayStateChange}. */
  onDisplayStateChange(state: MapDisplayState): void {
    return this.OnDisplayStateChange(state);
  }

  public OnSelectDrilldownTab(tabId: string): void {
    this.ActiveDrilldownTabId = tabId;
    this.cdr.markForCheck();
  }

  public OnCloseDrilldownTab(tabId: string): void {
    const next = CloseDrilldownTab(this.DrilldownTabs, this.ActiveDrilldownTabId, tabId);
    this.DrilldownTabs = next.Tabs;
    this.ActiveDrilldownTabId = next.ActiveTabId;
    this.tabRecordsById.delete(tabId);
    this.syncHydratedTabs();
    this.cdr.markForCheck();
  }

  public ResetDrilldownTabs(): void {
    this.DrilldownTabs = [];
    this.HydratedDrilldownTabs = [];
    this.ActiveDrilldownTabId = null;
    this.tabRecordsById.clear();
    this.cdr.markForCheck();
  }

  public OnSplitResizeEnd(size: number): void {
    this.DrilldownSplitSize = ClampDrilldownSplitSize(size);
  }

  public OnOpenAsGridFilter(tab: PersistedDrilldownTab): void {
    this.DrilldownToGridRequested.emit({
      Filters: tab.filterPredicates.map((p) => ({
        Field: p.Field,
        Value: p.Value,
        IsBlank: p.IsBlank,
      })),
      Label: tab.label,
    });
  }

  public OnDrilldownRowClicked(event: AfterRowClickEventArgs): void {
    if (event.row) this.recordSelected.emit(event.row);
  }

  public OnDrilldownRowDoubleClicked(event: AfterRowDoubleClickEventArgs): void {
    if (event.row) this.recordOpened.emit(event.row);
  }

  private applyConfig(): void {
    const rawMode = this._config.renderMode;
    if (rawMode === 'cluster') {
      this.SelectedStudioMode = 'cluster';
      this.ActiveRenderMode = 'point';
    } else if (rawMode === 'choropleth' || rawMode === 'heatmap' || rawMode === 'point') {
      this.SelectedStudioMode = rawMode;
      this.ActiveRenderMode = rawMode;
    } else if (rawMode === 'boundary') {
      this.SelectedStudioMode = 'point';
      this.ActiveRenderMode = 'boundary';
    } else {
      this.SelectedStudioMode = this._config.clusterEnabled ? 'cluster' : 'point';
      this.ActiveRenderMode = 'point';
    }
    const clusterEnabled = this.SelectedStudioMode === 'cluster';
    this.ActiveDisplayState = {
      ...(this._config.displayState ?? {}),
      ClusterMarkers: clusterEnabled,
    };
    this.recomputeSpatialState();
  }

  private recomputeSpatialState(): void {
    let mappedCount = 0;
    const pointFor = this.createPointReader();
    for (const rec of this.records ?? []) {
      if (pointFor(rec) != null) {
        mappedCount++;
      }
    }
    this.SpatialHealth = SpatialFilterUtil.ComputeSpatialHealth(this.records?.length ?? 0, mappedCount);
    this.rebuildLegend();
    this.cdr.markForCheck();
  }

  private rebuildColorByOptions(): void {
    const fields = (this.entity?.Fields ?? []).filter(
      (f) =>
        (f.TSType === EntityFieldTSType.String || f.TSType === EntityFieldTSType.Boolean) &&
        !f.IsPrimaryKey &&
        !f.Name.toLowerCase().startsWith('__mj_')
    );
    this.ColorByOptions = [
      { Value: '', Label: '(None)' },
      ...fields.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName })),
    ];
  }

  private rebuildLegend(): void {
    const field = this.ColorByField;
    if (!field) {
      this.LegendEntries = [];
      return;
    }
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const rec of this.records ?? []) {
      const raw = rec[field];
      const key = raw == null || String(raw).trim() === '' ? '(Blank)' : String(raw).trim();
      let list = groups.get(key);
      if (!list) {
        list = [];
        groups.set(key, list);
      }
      list.push(rec);
    }
    this.LegendEntries = Array.from(groups.entries())
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
      .slice(0, 12)
      .map(([val, recs], idx) => ({
        Value: val,
        Count: recs.length,
        ColorToken: MAP_CATEGORY_PALETTE[idx % MAP_CATEGORY_PALETTE.length],
        Records: recs,
      }));
  }

  /** Resolve the current entity and overrides once for a single synchronous scan. */
  private createPointReader(): (record: Record<string, unknown>) => GeoPoint2D | null {
    if (!this.records?.length) return () => null;
    const latField = this.EffectiveLatitudeField;
    const lngField = this.EffectiveLongitudeField;
    return record => this.extractGeoPoint(record, latField, lngField);
  }

  private extractGeoPoint(record: Record<string, unknown>, latField: string, lngField: string): GeoPoint2D | null {
    const rawLat = record[latField];
    const rawLng = record[lngField];
    if (rawLat == null || rawLng == null || rawLat === '' || rawLng === '') return null;
    const lat = Number(rawLat);
    const lng = Number(rawLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { Lat: lat, Lng: lng };
  }

  private populatePinPreview(record: Record<string, unknown>, lat: number, lng: number): void {
    this.ActivePreviewRecord = record;
    const titleField = this._config.labelField || this.entity?.NameField?.Name || 'Name';
    const rawTitle = record[titleField];
    this.ActivePreviewTitle = rawTitle != null && String(rawTitle).trim() ? String(rawTitle) : 'Selected Pin';
    this.ActivePreviewCoords = Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(4)}, ${lng.toFixed(4)}` : '';

    const fields = (this.entity?.Fields ?? []).filter(
      (f) =>
        !f.IsPrimaryKey &&
        f.Name !== titleField &&
        !f.Name.toLowerCase().startsWith('__mj_') &&
        (f.DefaultInView || f.Name === this.ColorByField)
    );
    const preview: PinPreviewField[] = [];
    for (const f of fields) {
      if (preview.length >= MAX_PIN_PREVIEW_FIELDS) break;
      const val = record[f.Name];
      if (val != null && String(val).trim() !== '') {
        preview.push({ Label: f.DisplayNameOrName, Value: String(val) });
      }
    }
    this.ActivePreviewFields = preview;
  }

  private openCustomDrilldownTab(
    id: string,
    label: string,
    records: Record<string, unknown>[],
    accentColor: string,
    predicates: PersistedDrilldownTab['filterPredicates'] = [{ Field: '__spatial__', Value: label }]
  ): void {
    const tab: PersistedDrilldownTab = { id, label, filterPredicates: predicates, accentColor };
    this.tabRecordsById.set(id, records);
    const res = OpenOrFocusDrilldownTab(this.DrilldownTabs, tab);
    this.DrilldownTabs = res.Tabs;
    this.ActiveDrilldownTabId = res.ActiveTabId;
    this.syncHydratedTabs();
    this.cdr.markForCheck();
  }

  private syncHydratedTabs(): void {
    this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.DrilldownTabs, this.ActiveDrilldownTabId);
    this.HydratedDrilldownTabs = this.DrilldownTabs.map((tab) => ({
      Tab: tab,
      Records: this.tabRecordsById.get(tab.id) ?? [],
    }));
  }
}

/** Tree-shaking guard. */
export function LoadMapViewRenderer(): void {
  // no-op; presence prevents tree-shaking of this component
}
