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
  OnInit,
  Output,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  inject,
} from '@angular/core';
import type * as MapCore from '@memberjunction/geo-maps';
import type {
  DisplayFieldValue,
  DisplayRecord,
  MapBoundingBoxFilter,
  MapViewConfigSpec,
  MapViewRenderMode,
} from '@memberjunction/display-core';
import {
  MJMapController,
  type AfterMapBoundsChangeEventArgs,
  type AfterMapModeChangeEventArgs,
  type AfterMapPinSelectEventArgs,
  type AfterMapRegionSelectEventArgs,
  type BeforeMapBoundsChangeEventArgs,
  type BeforeMapModeChangeEventArgs,
  type BeforeMapPinSelectEventArgs,
  type BeforeMapRegionSelectEventArgs,
  type DisplaySlotHooks,
} from '@memberjunction/display-core/dom';
import {
  AfterMarkerSelectEventArgs,
  AfterRegionSelectEventArgs,
  AfterRenderModeChangeEventArgs,
  BeforeMarkerSelectEventArgs,
  BeforeRegionSelectEventArgs,
  BeforeRenderModeChangeEventArgs,
  MapViewportChangeEventArgs,
} from './map.events';
import type {
  AccessibleMapRow,
  MapToolbarSlotContext,
  StandaloneChoroplethGroupBy,
  StandaloneMapGeoBounds,
  StandaloneMapGeoPoint,
  StandaloneMapPixelRect,
  StandaloneMapRenderMode,
  StandaloneMapState,
} from './map.types';

const DEFAULT_CENTER_LAT = 20; // Default world-view latitude center
const DEFAULT_CENTER_LNG = 0; // Default prime-meridian longitude center
const DEFAULT_ZOOM_LEVEL = 2; // Default world-overview zoom level
const MIN_ZOOM_LEVEL = 1; // Global minimum zoom level
const MAX_ZOOM_LEVEL = 18; // Standard street-level maximum zoom
const MAX_POPUP_RECORDS_DEFAULT = 5; // Default cap for clustered marker popups
const INTERNAL_KEY_FIELD = '__mj_map_key'; // Synthetic normalized key field passed to MJMapController
const INTERNAL_LABEL_FIELD = '__mj_map_label'; // Synthetic normalized label field passed to MJMapController
const LAT_SPAN_DEGREES = 180; // Full latitude span (-90 to +90) for equirectangular pixel projection
const LNG_SPAN_DEGREES = 360; // Full longitude span (-180 to +180) for equirectangular pixel projection

/**
 * Pure L1A thin Angular containment shell over `@memberjunction/display-core/dom`
 * `MJMapController`. Zero recreated map DOM/CSS — all Leaflet/SVG rendering, toolbar,
 * legend, spatial filtering, popups, and WCAG 2.1 AA sr-only data table come directly
 * from `MJMapController` and `@memberjunction/display-core/display-widgets.css`.
 */
@Component({
  selector: 'mj-map',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-map' },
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
export class MapComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly vcr = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true })
  private l1Host?: ElementRef<HTMLDivElement>;

  // ---- Data & Field Mapping Inputs ----
  private _records: Record<string, unknown>[] = [];
  @Input()
  public get Records(): Record<string, unknown>[] {
    return this._records;
  }
  public set Records(value: Record<string, unknown>[]) {
    this._records = value ?? [];
    this.refreshAccessibleRows();
    this.syncController();
  }

  private _latitudeField: string = 'latitude';
  @Input()
  public get LatitudeField(): string {
    return this._latitudeField;
  }
  public set LatitudeField(value: string) {
    if (this._latitudeField !== value) {
      this._latitudeField = value;
      this.refreshAccessibleRows();
      this.syncController();
    }
  }

  private _longitudeField: string = 'longitude';
  @Input()
  public get LongitudeField(): string {
    return this._longitudeField;
  }
  public set LongitudeField(value: string) {
    if (this._longitudeField !== value) {
      this._longitudeField = value;
      this.refreshAccessibleRows();
      this.syncController();
    }
  }

  private _boundaryField: string = 'BoundaryGeoJSON';
  @Input()
  public get BoundaryField(): string {
    return this._boundaryField;
  }
  public set BoundaryField(value: string) {
    if (this._boundaryField !== value) {
      this._boundaryField = value;
      this.syncController();
    }
  }

  private _hasBoundaryField: boolean = false;
  @Input()
  public get HasBoundaryField(): boolean {
    return this._hasBoundaryField;
  }
  public set HasBoundaryField(value: boolean) {
    const next = Boolean(value);
    if (this._hasBoundaryField !== next) {
      this._hasBoundaryField = next;
      this.syncController();
    }
  }

  private _totalRecordCount: number = 0;
  @Input()
  public get TotalRecordCount(): number {
    return this._totalRecordCount;
  }
  public set TotalRecordCount(value: number) {
    const next = value ?? 0;
    if (this._totalRecordCount !== next) {
      this._totalRecordCount = next;
      this.syncController();
    }
  }

  private _maxPopupRecords: number = MAX_POPUP_RECORDS_DEFAULT;
  @Input()
  public get MaxPopupRecords(): number {
    return this._maxPopupRecords;
  }
  public set MaxPopupRecords(value: number) {
    this._maxPopupRecords = value ?? MAX_POPUP_RECORDS_DEFAULT;
  }

  private _geoResolver?: MapCore.GeoResolver;
  @Input()
  public get GeoResolver(): MapCore.GeoResolver | undefined {
    return this._geoResolver;
  }
  public set GeoResolver(value: MapCore.GeoResolver | undefined) {
    if (this._geoResolver !== value) {
      this._geoResolver = value;
      this.syncController();
    }
  }

  private _getRecordId?: (record: Record<string, unknown>) => string;
  @Input()
  public get GetRecordId(): ((record: Record<string, unknown>) => string) | undefined {
    return this._getRecordId;
  }
  public set GetRecordId(value: ((record: Record<string, unknown>) => string) | undefined) {
    if (this._getRecordId !== value) {
      this._getRecordId = value;
      this.refreshAccessibleRows();
      this.syncController();
    }
  }

  private _getRecordName?: (record: Record<string, unknown>) => string;
  @Input()
  public get GetRecordName(): ((record: Record<string, unknown>) => string) | undefined {
    return this._getRecordName;
  }
  public set GetRecordName(value: ((record: Record<string, unknown>) => string) | undefined) {
    if (this._getRecordName !== value) {
      this._getRecordName = value;
      this.refreshAccessibleRows();
      this.syncController();
    }
  }

  // ---- Render Mode & Viewport Inputs ----
  private _renderMode: StandaloneMapRenderMode = 'point';
  @Input()
  public get RenderMode(): StandaloneMapRenderMode {
    return this._renderMode;
  }
  public set RenderMode(value: StandaloneMapRenderMode) {
    if (this._renderMode !== value) {
      this._renderMode = value;
      this.syncController();
    }
  }

  private _clusterMarkers: boolean = false;
  @Input()
  public get ClusterMarkers(): boolean {
    return this._clusterMarkers;
  }
  public set ClusterMarkers(value: boolean) {
    if (this._clusterMarkers !== value) {
      this._clusterMarkers = Boolean(value);
      this.syncController();
    }
  }

  private _config?: Partial<MapViewConfigSpec>;
  @Input()
  public get Config(): Partial<MapViewConfigSpec> | undefined {
    return this._config;
  }
  public set Config(value: Partial<MapViewConfigSpec> | undefined) {
    this._config = value;
    if (value?.renderMode) {
      this._renderMode = this.fromL1RenderMode(value.renderMode);
    }
    this.syncController();
  }

  private _centerLat: number = DEFAULT_CENTER_LAT;
  @Input()
  public get CenterLat(): number {
    return this._centerLat;
  }
  public set CenterLat(value: number) {
    this._centerLat = value;
  }

  private _centerLng: number = DEFAULT_CENTER_LNG;
  @Input()
  public get CenterLng(): number {
    return this._centerLng;
  }
  public set CenterLng(value: number) {
    this._centerLng = value;
  }

  private _zoomLevel: number = DEFAULT_ZOOM_LEVEL;
  @Input()
  public get ZoomLevel(): number {
    return this._zoomLevel;
  }
  public set ZoomLevel(value: number) {
    this._zoomLevel = value;
  }

  private _selectedRecordID: string | null = null;
  @Input()
  public get SelectedRecordID(): string | null {
    return this._selectedRecordID;
  }
  public set SelectedRecordID(value: string | null) {
    this._selectedRecordID = value;
    if (this.controller && !this.controller.IsDestroyed) {
      if (value) {
        this.controller.SelectItems([value]);
      } else {
        this.controller.ClearSelection();
      }
    }
  }

  private _showToolbar: boolean = true;
  @Input()
  public get ShowToolbar(): boolean {
    return this._showToolbar;
  }
  public set ShowToolbar(value: boolean) {
    this._showToolbar = Boolean(value);
  }

  private _showDataTableAlternative: boolean = true;
  @Input()
  public get ShowDataTableAlternative(): boolean {
    return this._showDataTableAlternative;
  }
  public set ShowDataTableAlternative(value: boolean) {
    this._showDataTableAlternative = Boolean(value);
  }

  private _ariaLabel: string = 'Interactive map';
  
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
    this._ariaLabel = value || 'Interactive map';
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

  // ---- TemplateRef Slots ----
  @Input() LoadingTemplate?: TemplateRef<void>;
  @Input() EmptyTemplate?: TemplateRef<void>;
  @Input() ToolbarActionsTemplate?: TemplateRef<MapToolbarSlotContext>;

  @ContentChild('loadingTemplate') ContentLoadingTemplate?: TemplateRef<void>;
  @ContentChild('emptyTemplate') ContentEmptyTemplate?: TemplateRef<void>;
  @ContentChild('toolbarActionsTemplate') ContentToolbarActionsTemplate?: TemplateRef<MapToolbarSlotContext>;

  // ---- Canonical L0 Outputs ----
  @Output() BeforeMarkerSelect = new EventEmitter<BeforeMarkerSelectEventArgs<MapComponent>>();
  @Output() AfterMarkerSelect = new EventEmitter<AfterMarkerSelectEventArgs<MapComponent>>();
  @Output() AfterMarkerOpen = new EventEmitter<AfterMarkerSelectEventArgs<MapComponent>>();
  @Output() BeforeRegionSelect = new EventEmitter<BeforeRegionSelectEventArgs<MapComponent>>();
  @Output() AfterRegionSelect = new EventEmitter<AfterRegionSelectEventArgs<MapComponent>>();
  @Output() BeforeRenderModeChange = new EventEmitter<BeforeRenderModeChangeEventArgs<MapComponent>>();
  @Output() AfterRenderModeChange = new EventEmitter<AfterRenderModeChangeEventArgs<MapComponent>>();
  @Output() ViewportChange = new EventEmitter<MapViewportChangeEventArgs<MapComponent>>();
  @Output() BeforeBoundsChange = new EventEmitter<BeforeMapBoundsChangeEventArgs>();
  @Output() AfterBoundsChange = new EventEmitter<AfterMapBoundsChangeEventArgs>();

  // ---- Public State ----
  private _isLoading: boolean = true;
  public get IsLoading(): boolean {
    return this._isLoading;
  }
  public set IsLoading(value: boolean) {
    if (this._isLoading !== value) {
      this._isLoading = value;
      this.syncController();
      this.cdr.markForCheck();
    }
  }

  private _markerCount: number = 0;
  private _hasExplicitMarkerCount: boolean = false;
  public get MarkerCount(): number {
    return this._markerCount;
  }
  public set MarkerCount(value: number) {
    this._hasExplicitMarkerCount = true;
    if (this._markerCount !== value) {
      this._markerCount = value;
      this.syncController();
      this.cdr.markForCheck();
    }
  }

  public ShowAccessibleTable: boolean = false;
  public LiveAnnouncement: string = '';
  public AccessibleRows: AccessibleMapRow[] = [];

  private controller: MJMapController | null = null;
  private slotViews = new Map<string, EmbeddedViewRef<unknown>>();
  private accessibleRows: AccessibleMapRow[] = [];
  private rowByKey = new Map<string, AccessibleMapRow>();

  /** Underlying pure L1 `MJMapController` instance once mounted. */
  public get Controller(): MJMapController | null {
    return this.controller;
  }

  public get IsTruncated(): boolean {
    return this._totalRecordCount > 0 && this._records.length < this._totalRecordCount;
  }

  public get EffectiveLoadingTemplate(): TemplateRef<void> | undefined {
    return this.LoadingTemplate ?? this.ContentLoadingTemplate;
  }

  public get EffectiveEmptyTemplate(): TemplateRef<void> | undefined {
    return this.EmptyTemplate ?? this.ContentEmptyTemplate;
  }

  public get EffectiveToolbarActionsTemplate(): TemplateRef<MapToolbarSlotContext> | undefined {
    return this.ToolbarActionsTemplate ?? this.ContentToolbarActionsTemplate;
  }

  public get ToolbarSlotContext(): MapToolbarSlotContext {
    return {
      RenderMode: this._renderMode,
      MarkerCount: this._markerCount,
      ZoomLevel: this._zoomLevel,
    };
  }

  public ngOnInit(): void {
    this.refreshAccessibleRows();
    if (this._renderMode === 'boundary' && !this._hasBoundaryField) {
      const prev = this._renderMode;
      this._renderMode = 'point';
      this.AfterRenderModeChange.emit(new AfterRenderModeChangeEventArgs(this, prev, 'point'));
    }
  }

  public ngAfterViewInit(): void {
    this.mountController();
  }

  public ngOnDestroy(): void {
    this.destroySlotViews();
    if (this.controller) {
      this.controller.Destroy();
      this.controller = null;
    }
  }

  // ---- Imperative Public API ----

  /** Re-renders records against the contained L1 `MJMapController`. */
  public Refresh(): void {
    this.refreshAccessibleRows();
    if (this.controller && !this.controller.IsDestroyed) {
      this.syncController();
      this.controller.Refresh();
    }
    this.cdr.markForCheck();
  }

  /** Tears down and re-mounts the contained L1 `MJMapController`. */
  public Reinitialize(): void {
    this.destroySlotViews();
    if (this.controller) {
      this.controller.Destroy();
      this.controller = null;
    }
    this.mountController();
    this.cdr.markForCheck();
  }

  /** Switches rendering mode, honoring cancelable `BeforeRenderModeChange`. */
  public SetRenderMode(mode: StandaloneMapRenderMode): boolean {
    if (mode === this._renderMode) {
      this.controller?.Refresh();
      return true;
    }
    const before = new BeforeRenderModeChangeEventArgs(this, this._renderMode, mode);
    this.BeforeRenderModeChange.emit(before);
    if (before.Cancel) {
      return false;
    }
    const prev = this._renderMode;
    this._renderMode = mode;
    this.controller?.SetRenderMode(this.toL1RenderMode(mode));
    this.AfterRenderModeChange.emit(new AfterRenderModeChangeEventArgs(this, prev, mode));
    this.LiveAnnouncement = `Map mode changed to ${this.formatModeLabel(mode)}.`;
    this.cdr.markForCheck();
    return true;
  }

  /** Applies or clears a spatial bounding-box filter on the L1 controller. */
  public SetBoundsFilter(bounds: MapBoundingBoxFilter | null): boolean {
    return this.controller?.SetBoundsFilter(bounds) ?? false;
  }

  /** Selects a marker by record ID via `MJMapController.SelectPin()`, honoring `BeforeMarkerSelect`. */
  public SelectMarker(recordId: string): boolean {
    const row = this.rowByKey.get(recordId);
    if (!row) return false;
    const lat = row.Latitude ?? 0;
    const lng = row.Longitude ?? 0;
    if (this.controller && !this.controller.IsDestroyed) {
      return this.controller.SelectPin(row.RecordID, lat, lng);
    }
    return this.emitMarkerSelectionDirect(row.RecordID, lat, lng, row.Record);
  }

  /** Clears the active marker selection. */
  public ClearSelection(): void {
    this._selectedRecordID = null;
    this.controller?.ClearSelection();
    this.LiveAnnouncement = 'Map selection cleared.';
    this.cdr.markForCheck();
  }

  /** Zooms in by one level. */
  public ZoomIn(): void {
    this._zoomLevel = Math.min(MAX_ZOOM_LEVEL, this._zoomLevel + 1);
    this.controller?.ZoomIn();
    this.ViewportChange.emit(new MapViewportChangeEventArgs(this, this.GetState()));
    this.LiveAnnouncement = `Map zoom level ${this._zoomLevel}.`;
    this.cdr.markForCheck();
  }

  /** Zooms out by one level. */
  public ZoomOut(): void {
    this._zoomLevel = Math.max(MIN_ZOOM_LEVEL, this._zoomLevel - 1);
    this.controller?.ZoomOut();
    this.ViewportChange.emit(new MapViewportChangeEventArgs(this, this.GetState()));
    this.LiveAnnouncement = `Map zoom level ${this._zoomLevel}.`;
    this.cdr.markForCheck();
  }

  /** Resets the viewport to the default global center and zoom. */
  public ResetViewport(): void {
    this._centerLat = DEFAULT_CENTER_LAT;
    this._centerLng = DEFAULT_CENTER_LNG;
    this._zoomLevel = DEFAULT_ZOOM_LEVEL;
    this.controller?.ResetViewport();
    this.ViewportChange.emit(new MapViewportChangeEventArgs(this, this.GetState()));
    this.LiveAnnouncement = 'Map viewport reset.';
    this.cdr.markForCheck();
  }

  /** Fits the map viewport to display all rendered markers. */
  public FitToView(): void {
    this.controller?.FitToView();
    this.LiveAnnouncement = `Map fitted to ${this._markerCount} locations.`;
    this.cdr.markForCheck();
  }

  /** Toggles visibility of the L1 controller's accessible data table alternative. */
  public ToggleAccessibleTable(): void {
    this.ShowAccessibleTable = !this.ShowAccessibleTable;
    this.applyAccessibleTableVisibility();
    this.LiveAnnouncement = this.ShowAccessibleTable ? 'Map data table shown.' : 'Map data table hidden.';
    this.cdr.markForCheck();
  }

  /** Returns the current map viewport and clustering state. */
  public GetState(): StandaloneMapState {
    return {
      ZoomLevel: this._zoomLevel,
      CenterLat: this._centerLat,
      CenterLng: this._centerLng,
      ClusterMarkers: this._clusterMarkers,
    };
  }

  /** Applies a saved viewport and clustering state. */
  public ApplyState(state: Partial<StandaloneMapState>): void {
    if (state.CenterLat !== undefined) this._centerLat = state.CenterLat;
    if (state.CenterLng !== undefined) this._centerLng = state.CenterLng;
    if (state.ZoomLevel !== undefined) this._zoomLevel = state.ZoomLevel;
    if (state.ClusterMarkers !== undefined) this._clusterMarkers = state.ClusterMarkers;
    this.syncController();
    this.cdr.markForCheck();
  }

  /** Projects a pixel point relative to the map container into lat/lng coordinates. */
  public ContainerPointToLatLng(x: number, y: number): StandaloneMapGeoPoint | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const rect = this.GetMapContainerRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const lng = (x / rect.width) * LNG_SPAN_DEGREES - LNG_SPAN_DEGREES / 2;
    const lat = LAT_SPAN_DEGREES / 2 - (y / rect.height) * LAT_SPAN_DEGREES;
    return { Lat: lat, Lng: lng };
  }

  /** Projects a pixel rectangle into geographic bounding-box coordinates. */
  public PixelRectToGeoBounds(rect: StandaloneMapPixelRect): StandaloneMapGeoBounds | null {
    const topLeft = this.ContainerPointToLatLng(rect.MinX, rect.MinY);
    const bottomRight = this.ContainerPointToLatLng(rect.MaxX, rect.MaxY);
    if (!topLeft || !bottomRight) return null;
    return {
      North: Math.max(topLeft.Lat, bottomRight.Lat),
      South: Math.min(topLeft.Lat, bottomRight.Lat),
      East: Math.max(topLeft.Lng, bottomRight.Lng),
      West: Math.min(topLeft.Lng, bottomRight.Lng),
    };
  }

  /** Returns the bounding rect of the L1 map host element. */
  public GetMapContainerRect(): DOMRect | null {
    const mapContainer = this.l1Host?.nativeElement?.querySelector('.mj-map-container');
    if (mapContainer) {
      return mapContainer.getBoundingClientRect();
    }
    return this.l1Host?.nativeElement?.getBoundingClientRect() ?? null;
  }

  // ---- Keyboard Accessibility ----

  @HostListener('keydown', ['$event'])
  public OnKeyDown(event: KeyboardEvent): void {
    if (!this._keyboardNavigation) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
      return;
    }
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
        if (this._selectedRecordID !== null) {
          event.preventDefault();
          this.ClearSelection();
        }
        break;
    }
  }

  public OnAccessibleRowActivate(row: AccessibleMapRow): void {
    this.SelectMarker(row.RecordID);
  }

  // ---- Pure L1 Containment Wiring ----

  private mountController(): void {
    const hostEl = this.l1Host?.nativeElement;
    if (!hostEl) return;

    const ctrl = new MJMapController({
      Container: hostEl,
      Records: this.projectRecordsForL1(),
      Config: this.buildL1Config(),
      KeyField: INTERNAL_KEY_FIELD,
      AriaLabel: this._ariaLabel,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this._keyboardNavigation,
      GeoResolver: this._geoResolver ?? null,
      BoundaryField: this._boundaryField,
      HasBoundaryField: this._hasBoundaryField,
      ClusterMarkers: this._clusterMarkers,
      MaxPopupRecords: this._maxPopupRecords,
      GetRecordId: this._getRecordId,
      GetRecordName: this._getRecordName,
      TotalRecordCount: this._totalRecordCount,
      MarkerCount: this._hasExplicitMarkerCount ? this._markerCount : null,
      IsLoading: this._isLoading,
      RenderLoading: this.buildLoadingRenderer(),
      Slots: this.buildSlotHooks(),
    });
    this.controller = ctrl;

    ctrl.On('BeforeMapPinSelect', (l1Args: BeforeMapPinSelectEventArgs) => {
      const row = this.rowByKey.get(l1Args.PinKey);
      const before = new BeforeMarkerSelectEventArgs(
        this,
        l1Args.PinKey,
        l1Args.Latitude,
        l1Args.Longitude,
        row?.Record ?? {},
      );
      this.BeforeMarkerSelect.emit(before);
      if (before.Cancel) {
        l1Args.Cancel = true;
        l1Args.CancelReason = before.CancelReason;
      }
    });

    ctrl.On('AfterMapPinSelect', (l1Args: AfterMapPinSelectEventArgs) => {
      const row = this.rowByKey.get(l1Args.PinKey);
      this._selectedRecordID = l1Args.PinKey;
      this.AfterMarkerSelect.emit(
        new AfterMarkerSelectEventArgs(this, l1Args.PinKey, l1Args.Latitude, l1Args.Longitude, row?.Record ?? {}),
      );
      this.LiveAnnouncement = `Selected location ${l1Args.PinKey}.`;
      this.cdr.markForCheck();
    });

    ctrl.On('AfterMapPinOpen', (l1Args: AfterMapPinSelectEventArgs) => {
      const row = this.rowByKey.get(l1Args.PinKey);
      this.AfterMarkerOpen.emit(
        new AfterMarkerSelectEventArgs(this, l1Args.PinKey, l1Args.Latitude, l1Args.Longitude, row?.Record ?? {}),
      );
    });

    ctrl.On('BeforeMapRegionSelect', (l1Args: BeforeMapRegionSelectEventArgs) => {
      const before = new BeforeRegionSelectEventArgs(
        this,
        l1Args.RegionName,
        (l1Args.GroupBy as StandaloneChoroplethGroupBy) || 'country',
        l1Args.RecordCount,
        [...l1Args.Records],
      );
      this.BeforeRegionSelect.emit(before);
      if (before.Cancel) {
        l1Args.Cancel = true;
        l1Args.CancelReason = before.CancelReason;
      }
    });

    ctrl.On('AfterMapRegionSelect', (l1Args: AfterMapRegionSelectEventArgs) => {
      this.AfterRegionSelect.emit(
        new AfterRegionSelectEventArgs(
          this,
          l1Args.RegionName,
          (l1Args.GroupBy as StandaloneChoroplethGroupBy) || 'country',
          l1Args.RecordCount,
          [...l1Args.Records],
        ),
      );
      this.cdr.markForCheck();
    });

    ctrl.On('BeforeMapModeChange', (l1Args: BeforeMapModeChangeEventArgs) => {
      const before = new BeforeRenderModeChangeEventArgs(
        this,
        l1Args.PreviousMode as StandaloneMapRenderMode,
        l1Args.NextMode as StandaloneMapRenderMode,
      );
      this.BeforeRenderModeChange.emit(before);
      if (before.Cancel) {
        l1Args.Cancel = true;
        l1Args.CancelReason = before.CancelReason;
      }
    });

    ctrl.On('AfterMapModeChange', (l1Args: AfterMapModeChangeEventArgs) => {
      const prevMode = this._renderMode;
      const nextMode = l1Args.Mode as StandaloneMapRenderMode;
      if (nextMode !== prevMode) {
        this._renderMode = nextMode;
        this.AfterRenderModeChange.emit(new AfterRenderModeChangeEventArgs(this, prevMode, nextMode));
      }
      this.cdr.markForCheck();
    });

    ctrl.On('BeforeMapBoundsChange', (l1Args: BeforeMapBoundsChangeEventArgs) => {
      this.BeforeBoundsChange.emit(l1Args);
    });

    ctrl.On('AfterMapBoundsChange', (l1Args: AfterMapBoundsChangeEventArgs) => {
      this.AfterBoundsChange.emit(l1Args);
      this.ViewportChange.emit(new MapViewportChangeEventArgs(this, this.GetState()));
      this.cdr.markForCheck();
    });

    ctrl.On('AfterRefresh', () => {
      this.applyAccessibleTableVisibility();
      this.cdr.markForCheck();
    });

    this.applyAccessibleTableVisibility();
  }

  private syncController(): void {
    if (!this.controller || this.controller.IsDestroyed) return;
    this.controller.Update({
      Records: this.projectRecordsForL1(),
      Config: this.buildL1Config(),
      KeyField: INTERNAL_KEY_FIELD,
      AriaLabel: this._ariaLabel,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this._keyboardNavigation,
      GeoResolver: this._geoResolver ?? null,
      BoundaryField: this._boundaryField,
      HasBoundaryField: this._hasBoundaryField,
      ClusterMarkers: this._clusterMarkers,
      MaxPopupRecords: this._maxPopupRecords,
      GetRecordId: this._getRecordId,
      GetRecordName: this._getRecordName,
      TotalRecordCount: this._totalRecordCount,
      MarkerCount: this._hasExplicitMarkerCount ? this._markerCount : null,
      IsLoading: this._isLoading,
      RenderLoading: this.buildLoadingRenderer(),
      Slots: this.buildSlotHooks(),
    });
  }

  private buildLoadingRenderer(): ((container: HTMLElement) => void) | undefined {
    const loadingTpl = this.LoadingTemplate ?? this.ContentLoadingTemplate;
    if (!loadingTpl) return undefined;
    return (container: HTMLElement) => {
      this.projectTemplateInto('loading', container, loadingTpl, undefined);
    };
  }

  private buildL1Config(): MapViewConfigSpec {
    return {
      ...(this._config ?? {}),
      renderMode: this.toL1RenderMode(this._renderMode),
      latitudeField: this._latitudeField,
      longitudeField: this._longitudeField,
      labelField: INTERNAL_LABEL_FIELD,
      clusterEnabled: this._clusterMarkers,
      showUnmappedIndicator: true,
    };
  }

  private buildSlotHooks(): Partial<DisplaySlotHooks> {
    const slots: Partial<DisplaySlotHooks> = {};
    const emptyTpl = this.EffectiveEmptyTemplate;
    if (emptyTpl) {
      slots.RenderEmpty = (container: HTMLElement) => {
        this.projectTemplateInto("empty", container, emptyTpl, undefined);
      };
    }
    const toolbarTpl = this.EffectiveToolbarActionsTemplate;
    if (toolbarTpl) {
      slots.RenderToolbar = (container: HTMLElement) => {
        this.projectTemplateInto("toolbar", container, toolbarTpl, this.ToolbarSlotContext);
      };
    }
    return slots;
  }

  private projectTemplateInto<TCtx>(slotKey: string, container: HTMLElement, template: TemplateRef<TCtx>, context: TCtx): void {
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

  private destroySlotViews(): void {
    for (const view of this.slotViews.values()) {
      view.destroy();
    }
    this.slotViews.clear();
  }

  private projectRecordsForL1(): DisplayRecord[] {
    return this.accessibleRows.map((row) => {
      const projected: Record<string, DisplayFieldValue> = {};
      for (const [k, v] of Object.entries(row.Record)) {
        if (
          v === null ||
          v === undefined ||
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean' ||
          v instanceof Date
        ) {
          projected[k] = v;
        }
      }
      projected[INTERNAL_KEY_FIELD] = row.RecordID;
      projected[INTERNAL_LABEL_FIELD] = row.Name;
      if (row.Latitude !== null) {
        projected[this._latitudeField] = row.Latitude;
      }
      if (row.Longitude !== null) {
        projected[this._longitudeField] = row.Longitude;
      }
      return projected;
    });
  }

  private emitMarkerSelectionDirect(
    recordId: string,
    lat: number,
    lng: number,
    record: Record<string, unknown>,
  ): boolean {
    const before = new BeforeMarkerSelectEventArgs(this, recordId, lat, lng, record);
    this.BeforeMarkerSelect.emit(before);
    if (before.Cancel) return false;
    this._selectedRecordID = recordId;
    this.AfterMarkerSelect.emit(new AfterMarkerSelectEventArgs(this, recordId, lat, lng, record));
    this.LiveAnnouncement = `Selected location ${recordId}.`;
    this.cdr.markForCheck();
    return true;
  }

  private refreshAccessibleRows(): void {
    const idFn = this._getRecordId ?? ((rec: Record<string, unknown>) => String(rec['ID'] ?? rec['id'] ?? ''));
    const nameFn =
      this._getRecordName ?? ((rec: Record<string, unknown>) => String(rec['Name'] ?? rec['name'] ?? 'Location'));
    let validCount = 0;
    const rows: AccessibleMapRow[] = [];
    this.rowByKey.clear();
    for (const rec of this._records) {
      const lat = this.readNumeric(rec, this._latitudeField);
      const lng = this.readNumeric(rec, this._longitudeField);
      if (lat !== null && lng !== null) {
        validCount++;
      }
      const row: AccessibleMapRow = {
        RecordID: idFn(rec),
        Name: nameFn(rec),
        Latitude: lat,
        Longitude: lng,
        Record: rec,
      };
      rows.push(row);
      this.rowByKey.set(row.RecordID, row);
    }
    this.accessibleRows = rows;
    this.AccessibleRows = rows;
    this._markerCount = validCount;
  }

  private applyAccessibleTableVisibility(): void {
    const table = this.l1Host?.nativeElement?.querySelector<HTMLElement>('[data-mj-map-sr-host] table');
    if (table) {
      table.classList.toggle('mj-sr-only', !this.ShowAccessibleTable);
    }
  }

  private readNumeric(record: Record<string, unknown>, fieldName: string): number | null {
    const raw = record[fieldName];
    if (raw == null || raw === '') return null;
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
  }

  private toL1RenderMode(mode: StandaloneMapRenderMode): MapViewRenderMode {
    if (mode === 'choropleth' || mode === 'heatmap') return mode;
    if (mode === 'point' && this._clusterMarkers) return 'cluster';
    return 'point';
  }

  private fromL1RenderMode(mode: MapViewRenderMode | 'boundary'): StandaloneMapRenderMode {
    if (mode === 'boundary') return 'boundary';
    if (mode === 'choropleth' || mode === 'heatmap') return mode;
    return 'point';
  }

  private formatModeLabel(mode: StandaloneMapRenderMode): string {
    switch (mode) {
      case 'point':
        return 'Points';
      case 'boundary':
        return 'Boundary';
      case 'choropleth':
        return 'Regions';
      case 'heatmap':
        return 'Heat Map';
    }
  }

  /** Exposed for region selection bridging by L2 consumers when needed. */
  public SelectRegion(
    regionName: string,
    groupBy: StandaloneChoroplethGroupBy,
    recordCount: number,
    records: Record<string, unknown>[],
  ): boolean {
    const before = new BeforeRegionSelectEventArgs(this, regionName, groupBy, recordCount, records);
    this.BeforeRegionSelect.emit(before);
    if (before.Cancel) return false;
    this.AfterRegionSelect.emit(new AfterRegionSelectEventArgs(this, regionName, groupBy, recordCount, records));
    this.LiveAnnouncement = `Selected region ${regionName} with ${recordCount} records.`;
    this.cdr.markForCheck();
    return true;
  }
}
