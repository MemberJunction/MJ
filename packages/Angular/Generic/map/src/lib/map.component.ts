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
import * as MapCore from '@memberjunction/geo-maps';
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
const MIN_ZOOM_LEVEL = 1; // Leaflet global minimum zoom level
const MAX_ZOOM_LEVEL = 18; // Leaflet standard street-level maximum zoom
const KEYBOARD_PAN_STEP_PX = 80; // Accessible keyboard pan increment in pixels
const MAX_POPUP_RECORDS_DEFAULT = 5; // Default cap for clustered marker popups

/**
 * Pure L1A standalone Angular map widget wrapping `@memberjunction/geo-maps`.
 * Zero MemberJunction runtime dependencies. Supports point, cluster, boundary,
 * choropleth, and heatmap modes; canonical `MJCancellableEventArgs` `Before*`/`After*`
 * events; rich imperative API; `TemplateRef` slots; and WCAG 2.1 AA accessibility
 * including keyboard controls and a screen-reader accessible data table alternative.
 */
@Component({
  selector: 'mj-map',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './map.component.html',
  styleUrls: ['./map.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MapComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('mapContainer', { static: false })
  private mapContainer?: ElementRef<HTMLDivElement>;

  // ---- Data & Field Mapping Inputs ----
  private _records: Record<string, unknown>[] = [];
  @Input()
  public get Records(): Record<string, unknown>[] {
    return this._records;
  }
  public set Records(value: Record<string, unknown>[]) {
    this._records = value ?? [];
    this.refreshAccessibleRows();
    if (this.initialized) {
      this.scheduleRender();
    }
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
      if (this.initialized) {
        this.cdr.markForCheck();
      }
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
      if (this.initialized) {
        this.cdr.markForCheck();
      }
    }
  }

  @Input() BoundaryField: string = 'BoundaryGeoJSON';
  @Input() HasBoundaryField: boolean = false;
  @Input() TotalRecordCount: number = 0;
  @Input() MaxPopupRecords: number = MAX_POPUP_RECORDS_DEFAULT;
  @Input() GeoResolver?: MapCore.GeoResolver;

  private _getRecordId?: (record: Record<string, unknown>) => string;
  @Input()
  public get GetRecordId(): ((record: Record<string, unknown>) => string) | undefined {
    return this._getRecordId;
  }
  public set GetRecordId(value: ((record: Record<string, unknown>) => string) | undefined) {
    if (this._getRecordId !== value) {
      this._getRecordId = value;
      this.refreshAccessibleRows();
      if (this.initialized) {
        this.cdr.markForCheck();
      }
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
      if (this.initialized) {
        this.cdr.markForCheck();
      }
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
      if (this.initialized) {
        this.scheduleRender();
      }
    }
  }

  private _clusterMarkers: boolean = false;
  @Input()
  public get ClusterMarkers(): boolean {
    return this._clusterMarkers;
  }
  public set ClusterMarkers(value: boolean) {
    if (this._clusterMarkers !== value) {
      this._clusterMarkers = value;
      this.applyClusterSetting();
    }
  }

  @Input() CenterLat: number = DEFAULT_CENTER_LAT;
  @Input() CenterLng: number = DEFAULT_CENTER_LNG;
  @Input() ZoomLevel: number = DEFAULT_ZOOM_LEVEL;
  @Input() SelectedRecordID: string | null = null;
  @Input() ShowToolbar: boolean = true;
  @Input() ShowDataTableAlternative: boolean = true;
  @Input() AriaLabel: string = 'Interactive map';
  @Input() KeyboardNavigation: boolean = true;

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
  @Output() BeforeRegionSelect = new EventEmitter<BeforeRegionSelectEventArgs<MapComponent>>();
  @Output() AfterRegionSelect = new EventEmitter<AfterRegionSelectEventArgs<MapComponent>>();
  @Output() BeforeRenderModeChange = new EventEmitter<BeforeRenderModeChangeEventArgs<MapComponent>>();
  @Output() AfterRenderModeChange = new EventEmitter<AfterRenderModeChangeEventArgs<MapComponent>>();
  @Output() ViewportChange = new EventEmitter<MapViewportChangeEventArgs<MapComponent>>();

  // ---- Public State ----
  private _isLoading: boolean = true;
  public get IsLoading(): boolean {
    return this._isLoading;
  }
  public set IsLoading(value: boolean) {
    if (this._isLoading !== value) {
      this._isLoading = value;
      this.cdr.markForCheck();
    }
  }

  private _markerCount: number = 0;
  public get MarkerCount(): number {
    return this._markerCount;
  }
  public set MarkerCount(value: number) {
    if (this._markerCount !== value) {
      this._markerCount = value;
      this.cdr.markForCheck();
    }
  }
  public ShowAccessibleTable: boolean = false;
  public LiveAnnouncement: string = '';
  public AccessibleRows: AccessibleMapRow[] = [];

  private engine: MapCore.MapEngine | null = null;
  private visibilityObserver: IntersectionObserver | null = null;
  private pendingRender: boolean = false;
  private autoModeApplied: boolean = false;
  private initialized: boolean = false;
  private renderTimer?: ReturnType<typeof setTimeout>;
  private initTimer?: ReturnType<typeof setTimeout>;
  private secondInvalidateTimer?: ReturnType<typeof setTimeout>;
  private accessibleRows: AccessibleMapRow[] = [];

  public get IsTruncated(): boolean {
    return this.TotalRecordCount > 0 && this._records.length < this.TotalRecordCount;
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
      MarkerCount: this.MarkerCount,
      ZoomLevel: this.ZoomLevel,
    };
  }

  public ngOnInit(): void {
    this.initialized = true;
    this.refreshAccessibleRows();
    if (this._renderMode === 'boundary' && !this.HasBoundaryField) {
      const prev = this._renderMode;
      this._renderMode = 'point';
      this.AfterRenderModeChange.emit(new AfterRenderModeChangeEventArgs(this, prev, 'point'));
    }
  }

  public ngAfterViewInit(): void {
    if (typeof IntersectionObserver === 'undefined') {
      return;
    }
    this.visibilityObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        if (entry.isIntersecting && !this.engine) {
          this.initializeMap();
        } else if (entry.isIntersecting && this.engine) {
          this.engine.invalidateSize();
          if (this.pendingRender) {
            this.doRender();
            this.pendingRender = false;
          }
        }
      },
      { threshold: 0.1 },
    );

    if (this.mapContainer?.nativeElement) {
      this.visibilityObserver.observe(this.mapContainer.nativeElement);
    }
  }

  public ngOnDestroy(): void {
    clearTimeout(this.renderTimer);
    clearTimeout(this.initTimer);
    clearTimeout(this.secondInvalidateTimer);
    this.visibilityObserver?.disconnect();
    this.visibilityObserver = null;
    this.engine?.destroy();
    this.engine = null;
  }

  // ---- Imperative Public API ----

  /** Re-renders records against the active map engine. */
  public Refresh(): void {
    this.refreshAccessibleRows();
    if (this.engine) {
      this.engine.invalidateSize();
      this.doRender();
    } else {
      this.pendingRender = true;
    }
    this.cdr.markForCheck();
  }

  /** Tears down and re-initializes the map engine (e.g. when field mappings change). */
  public Reinitialize(): void {
    if (this.engine) {
      this.engine.destroy();
      this.engine = null;
    }
    this.autoModeApplied = false;
    this.IsLoading = true;
    this.cdr.markForCheck();
    if (this.mapContainer?.nativeElement) {
      this.initializeMap();
    } else {
      this.pendingRender = true;
    }
  }

  /** Switches rendering mode, honoring cancelable `BeforeRenderModeChange`. */
  public SetRenderMode(mode: StandaloneMapRenderMode): boolean {
    if (mode === this._renderMode) {
      this.doRender();
      return true;
    }
    const before = new BeforeRenderModeChangeEventArgs(this, this._renderMode, mode);
    this.BeforeRenderModeChange.emit(before);
    if (before.Cancel) {
      return false;
    }
    const prev = this._renderMode;
    this._renderMode = mode;
    this.AfterRenderModeChange.emit(new AfterRenderModeChangeEventArgs(this, prev, mode));
    this.announce(`Map mode changed to ${this.formatModeLabel(mode)}.`);
    this.doRender();
    this.cdr.markForCheck();
    return true;
  }

  /** Selects a marker by record ID, honoring cancelable `BeforeMarkerSelect`. */
  public SelectMarker(recordId: string): boolean {
    const row = this.accessibleRows.find((r) => r.RecordID === recordId);
    if (!row) return false;
    return this.handleMarkerSelection(row.RecordID, row.Latitude ?? 0, row.Longitude ?? 0, row.Record);
  }

  /** Clears the active marker selection. */
  public ClearSelection(): void {
    this.SelectedRecordID = null;
    this.announce('Map selection cleared.');
    this.cdr.markForCheck();
  }

  /** Zooms in by one level. */
  public ZoomIn(): void {
    this.applyZoom(Math.min(MAX_ZOOM_LEVEL, this.ZoomLevel + 1));
  }

  /** Zooms out by one level. */
  public ZoomOut(): void {
    this.applyZoom(Math.max(MIN_ZOOM_LEVEL, this.ZoomLevel - 1));
  }

  /** Resets the viewport to the default global center and zoom. */
  public ResetViewport(): void {
    this.CenterLat = DEFAULT_CENTER_LAT;
    this.CenterLng = DEFAULT_CENTER_LNG;
    this.ZoomLevel = DEFAULT_ZOOM_LEVEL;
    const map = this.getLeafletMap();
    map?.setView([this.CenterLat, this.CenterLng], this.ZoomLevel);
    this.ViewportChange.emit(new MapViewportChangeEventArgs(this, this.GetState()));
    this.announce('Map viewport reset.');
    this.cdr.markForCheck();
  }

  /** Fits the map viewport to display all rendered markers. */
  public FitToView(): void {
    this.Refresh();
    this.announce(`Map fitted to ${this.MarkerCount} locations.`);
  }

  /** Toggles the visible WCAG accessible data table alternative. */
  public ToggleAccessibleTable(): void {
    this.ShowAccessibleTable = !this.ShowAccessibleTable;
    this.announce(this.ShowAccessibleTable ? 'Map data table shown.' : 'Map data table hidden.');
    this.cdr.markForCheck();
  }

  /** Returns the current map viewport and clustering state. */
  public GetState(): StandaloneMapState {
    return {
      ZoomLevel: this.ZoomLevel,
      CenterLat: this.CenterLat,
      CenterLng: this.CenterLng,
      ClusterMarkers: this._clusterMarkers,
    };
  }

  /** Applies a saved viewport and clustering state. */
  public ApplyState(state: Partial<StandaloneMapState>): void {
    if (state.CenterLat !== undefined) this.CenterLat = state.CenterLat;
    if (state.CenterLng !== undefined) this.CenterLng = state.CenterLng;
    if (state.ZoomLevel !== undefined) this.ZoomLevel = state.ZoomLevel;
    if (state.ClusterMarkers !== undefined) this._clusterMarkers = state.ClusterMarkers;
    const map = this.getLeafletMap();
    map?.setView([this.CenterLat, this.CenterLng], this.ZoomLevel);
    this.applyClusterSetting();
    this.cdr.markForCheck();
  }

  /** Projects a pixel point relative to the map container into lat/lng coordinates. */
  public ContainerPointToLatLng(x: number, y: number): StandaloneMapGeoPoint | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const map = this.getLeafletMap();
    if (!map) return null;
    const pointArg: [number, number] | { x: number; y: number } =
      typeof L !== 'undefined' && typeof L.point === 'function' ? L.point(x, y) : [x, y];
    const projected = map.containerPointToLatLng(pointArg);
    if (!projected || !Number.isFinite(projected.lat) || !Number.isFinite(projected.lng)) return null;
    return { Lat: projected.lat, Lng: projected.lng };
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

  /** Returns the bounding rect of the inner map container element. */
  public GetMapContainerRect(): DOMRect | null {
    return this.mapContainer?.nativeElement?.getBoundingClientRect() ?? null;
  }

  // ---- Keyboard Accessibility ----

  @HostListener('keydown', ['$event'])
  public OnKeyDown(event: KeyboardEvent): void {
    if (!this.KeyboardNavigation) return;
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
      return;
    }
    this.handleKeyboardShortcut(event);
  }

  public OnAccessibleRowActivate(row: AccessibleMapRow): void {
    this.handleMarkerSelection(row.RecordID, row.Latitude ?? 0, row.Longitude ?? 0, row.Record);
  }

  // ---- Private Helpers ----

  private handleKeyboardShortcut(event: KeyboardEvent): void {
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
      case 'ArrowUp':
        this.panByOffset(0, -KEYBOARD_PAN_STEP_PX, event);
        break;
      case 'ArrowDown':
        this.panByOffset(0, KEYBOARD_PAN_STEP_PX, event);
        break;
      case 'ArrowLeft':
        this.panByOffset(-KEYBOARD_PAN_STEP_PX, 0, event);
        break;
      case 'ArrowRight':
        this.panByOffset(KEYBOARD_PAN_STEP_PX, 0, event);
        break;
      case 'Escape':
        if (this.SelectedRecordID !== null) {
          event.preventDefault();
          this.ClearSelection();
        }
        break;
    }
  }

  private panByOffset(dx: number, dy: number, event: KeyboardEvent): void {
    const map = this.getLeafletMap();
    if (!map || typeof map.panBy !== 'function') return;
    event.preventDefault();
    map.panBy([dx, dy]);
  }

  private applyZoom(nextZoom: number): void {
    this.ZoomLevel = nextZoom;
    const map = this.getLeafletMap();
    if (map && typeof map.setZoom === 'function') {
      map.setZoom(nextZoom);
    } else if (map) {
      map.setView([this.CenterLat, this.CenterLng], nextZoom);
    }
    this.ViewportChange.emit(new MapViewportChangeEventArgs(this, this.GetState()));
    this.announce(`Map zoom level ${nextZoom}.`);
    this.cdr.markForCheck();
  }

  private applyClusterSetting(): void {
    if (!this.engine) {
      this.pendingRender = true;
      return;
    }
    if (typeof this.engine.setClusterMarkers === 'function') {
      this.engine.setClusterMarkers(this._clusterMarkers);
    } else {
      this.doRender();
    }
    this.MarkerCount = this.engine.getStats().markerCount;
    this.cdr.markForCheck();
  }

  private scheduleRender(): void {
    this.AccessibleRows = this.accessibleRows;
    if (!this.engine) {
      this.pendingRender = true;
      this.cdr.markForCheck();
      return;
    }
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => {
      if (this.engine) {
        this.engine.invalidateSize();
        this.doRender();
      }
    }, 100);
  }

  private initializeMap(): void {
    if (!this.mapContainer?.nativeElement || this.engine) return;
    const resolver = this.GetRecordId ?? ((rec: Record<string, unknown>) => String(rec['ID'] ?? rec['id'] ?? ''));
    const nameResolver =
      this.GetRecordName ?? ((rec: Record<string, unknown>) => String(rec['Name'] ?? rec['name'] ?? 'Record'));

    this.engine = MapCore.createEngine({
      container: this.mapContainer.nativeElement,
      center: { lat: this.CenterLat, lng: this.CenterLng },
      zoom: this.ZoomLevel,
      latitudeField: this.LatitudeField,
      longitudeField: this.LongitudeField,
      boundaryField: this.BoundaryField,
      clusterMarkers: this._clusterMarkers,
      geoResolver: this.GeoResolver,
      getRecordId: resolver,
      getRecordName: nameResolver,
      onMarkerClick: (event: MapCore.MarkerClickEvent) => {
        this.handleMarkerSelection(event.recordId, event.lat, event.lng, event.record);
      },
      onRegionClick: (event: MapCore.RegionClickEvent) => {
        this.handleRegionSelection(
          event.regionName,
          event.groupBy as StandaloneChoroplethGroupBy,
          event.recordCount,
          event.records,
        );
      },
      onPopupRecordClick: (recordId: string) => {
        this.SelectMarker(recordId);
      },
      onMoveEnd: (state: MapCore.MoveEndEvent) => {
        this.ZoomLevel = state.zoom;
        this.CenterLat = state.centerLat;
        this.CenterLng = state.centerLng;
        this.ViewportChange.emit(new MapViewportChangeEventArgs(this, this.GetState()));
      },
      maxPopupRecords: this.MaxPopupRecords,
    });

    this.initTimer = setTimeout(() => {
      if (!this.engine) return;
      this.engine.invalidateSize();
      this.doRender();
      this.IsLoading = false;
      this.cdr.markForCheck();
      this.secondInvalidateTimer = setTimeout(() => {
        this.engine?.invalidateSize();
      }, 500);
    }, 100);
  }

  private doRender(): void {
    if (!this.engine) return;
    this.engine.render(this._records, this._renderMode);
    this.MarkerCount = this.engine.getStats().markerCount;
    this.cdr.markForCheck();

    if (
      !this.autoModeApplied &&
      this._renderMode === 'point' &&
      this.MarkerCount === 0 &&
      this._records.length > 0 &&
      this.recordsHaveBoundaryData()
    ) {
      this.autoModeApplied = true;
      this.SetRenderMode('boundary');
    }
  }

  private handleMarkerSelection(
    recordId: string,
    lat: number,
    lng: number,
    record: Record<string, unknown>,
  ): boolean {
    const before = new BeforeMarkerSelectEventArgs(this, recordId, lat, lng, record);
    this.BeforeMarkerSelect.emit(before);
    if (before.Cancel) return false;
    this.SelectedRecordID = recordId;
    this.AfterMarkerSelect.emit(new AfterMarkerSelectEventArgs(this, recordId, lat, lng, record));
    this.announce(`Selected location ${recordId}.`);
    this.cdr.markForCheck();
    return true;
  }

  private handleRegionSelection(
    regionName: string,
    groupBy: StandaloneChoroplethGroupBy,
    recordCount: number,
    records: Record<string, unknown>[],
  ): boolean {
    const before = new BeforeRegionSelectEventArgs(this, regionName, groupBy, recordCount, records);
    this.BeforeRegionSelect.emit(before);
    if (before.Cancel) return false;
    this.AfterRegionSelect.emit(new AfterRegionSelectEventArgs(this, regionName, groupBy, recordCount, records));
    this.announce(`Selected region ${regionName} with ${recordCount} records.`);
    this.cdr.markForCheck();
    return true;
  }

  private recordsHaveBoundaryData(): boolean {
    for (const record of this._records) {
      const value = this.readField(record, this.BoundaryField);
      if (value != null && value !== '') return true;
    }
    return false;
  }

  private refreshAccessibleRows(): void {
    this.accessibleRows = this.buildAccessibleRows();
    this.AccessibleRows = this.accessibleRows;
  }

  private buildAccessibleRows(): AccessibleMapRow[] {
    const idFn = this.GetRecordId ?? ((rec: Record<string, unknown>) => String(rec['ID'] ?? rec['id'] ?? ''));
    const nameFn = this.GetRecordName ?? ((rec: Record<string, unknown>) => String(rec['Name'] ?? rec['name'] ?? 'Location'));
    return this._records.map((rec) => ({
      RecordID: idFn(rec),
      Name: nameFn(rec),
      Latitude: this.readNumeric(rec, this.LatitudeField),
      Longitude: this.readNumeric(rec, this.LongitudeField),
      Record: rec,
    }));
  }

  private readField(record: Record<string, unknown>, fieldName: string): unknown {
    return record[fieldName];
  }

  private readNumeric(record: Record<string, unknown>, fieldName: string): number | null {
    const raw = this.readField(record, fieldName);
    if (raw == null || raw === '') return null;
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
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

  private announce(message: string): void {
    this.LiveAnnouncement = message;
  }

  private getLeafletMap(): (L.Map & {
    containerPointToLatLng(point: [number, number] | { x: number; y: number }): { lat: number; lng: number };
  }) | null {
    const raw = this.engine?.getMap();
    if (!raw || typeof raw !== 'object') return null;
    const candidate = raw as Partial<L.Map>;
    if (typeof candidate.containerPointToLatLng !== 'function') return null;
    return candidate as L.Map & {
      containerPointToLatLng(point: [number, number] | { x: number; y: number }): { lat: number; lng: number };
    };
  }
}
