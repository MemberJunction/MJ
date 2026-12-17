import {
    Component,
    Input,
    Output,
    EventEmitter,
    OnInit,
    OnDestroy,
    OnChanges,
    SimpleChanges,
    ElementRef,
    ViewChild,
    ChangeDetectorRef,
    AfterViewInit,
    inject
} from '@angular/core';
import { EntityInfo, ResolveMapLatitudeField, ResolveMapLongitudeField } from '@memberjunction/core';
import { GeoDataEngine } from '@memberjunction/core-entities';
import {
    MapRenderMode,
    MapDisplayState,
    MapMarkerClickEvent,
    MapRegionClickEvent,
    MapGeoPoint,
    MapPixelRect,
    MapGeoBounds,
} from './map-view.types';
import * as MapCore from '@memberjunction/geo-maps';
// Leaflet is loaded as a global script at runtime via angular.json scripts array.
// The L namespace is available globally — see leaflet.d.ts for type declarations.

/**
 * MapViewComponent — Leaflet-based map visualization for geo-enabled MJ entities.
 *
 * Reads `__mj_Latitude` and `__mj_Longitude` from entity records (or custom field overrides)
 * and renders them as interactive markers on an OpenStreetMap tile layer.
 *
 * Supports three rendering modes:
 * - **point** (default): Individual markers with optional clustering
 * - **choropleth**: Region shading by country/state (requires BoundaryGeoJSON)
 * - **heatmap**: Density visualization
 *
 * Delegates all rendering logic to @memberjunction/geo-maps.
 * This component is a thin Angular wrapper managing lifecycle, inputs/outputs,
 * and IntersectionObserver-based deferred initialization.
 */
@Component({
    standalone: false,
    selector: 'mj-map-view',
    templateUrl: './map-view.component.html',
    styleUrls: ['./map-view.component.css']
})
export class MapViewComponent implements OnInit, AfterViewInit, OnDestroy, OnChanges {
    private cdr = inject(ChangeDetectorRef);

    @ViewChild('mapContainer', { static: false })
    private mapContainer!: ElementRef<HTMLDivElement>;

    /** Entity metadata for the displayed records. */
    @Input() Entity!: EntityInfo;

    /** Array of entity records to render on the map. Accepts BaseEntity[] or plain Record objects. */
    @Input() Records: Record<string, unknown>[] = [];

    /**
     * Latitude field name. If left at the default, auto-resolves to the field
     * on `Entity` tagged with `ExtendedType='GeoLatitude'`.
     */
    @Input() LatitudeField: string = '__mj_Latitude';

    /** Longitude field name. Same auto-resolution as LatitudeField. */
    @Input() LongitudeField: string = '__mj_Longitude';

    /** Current render mode. */
    @Input() RenderMode: MapRenderMode = 'point';

    /** Field name containing GeoJSON boundary data on each record (for boundary mode). */
    @Input() BoundaryField: string = 'BoundaryGeoJSON';


    /** Persisted display state from UserView. */
    @Input() DisplayState: Partial<MapDisplayState> | null = null;

    /**
     * Total record count from the server (before any client-side cap).
     * When this exceeds the number of Records passed in, the map shows
     * a truncation indicator so the user knows not all data is displayed.
     */
    @Input() TotalRecordCount: number = 0;

    /** Emitted when a marker is clicked. */
    @Output() MarkerClick = new EventEmitter<MapMarkerClickEvent>();

    /** Emitted when a choropleth region is clicked. */
    @Output() RegionClick = new EventEmitter<MapRegionClickEvent>();

    /** Emitted when display state changes (for persistence). */
    @Output() DisplayStateChange = new EventEmitter<MapDisplayState>();

    /** Emitted when render mode changes (supports two-way binding: [(RenderMode)]). */
    @Output() RenderModeChange = new EventEmitter<MapRenderMode>();

    private engine: MapCore.MapEngine | null = null;
    private visibilityObserver: IntersectionObserver | null = null;
    private pendingRender = false;
    private autoModeApplied = false;
    private lastClusterMarkers = false;
    IsLoading = true;
    MarkerCount = 0;

    /** Effective point clustering setting derived from DisplayState. */
    private get effectiveClusterMarkers(): boolean {
        return this.DisplayState?.ClusterMarkers === true;
    }

    /** Whether the displayed records are truncated (more exist than were loaded). */
    get IsTruncated(): boolean {
        return this.TotalRecordCount > 0 && this.Records.length < this.TotalRecordCount;
    }

    /** True when the entity has a per-record boundary GeoJSON field — gates the Boundary toolbar button. */
    get HasBoundaryField(): boolean {
        if (!this.Entity) return false;
        const fieldName = this.BoundaryField || 'BoundaryGeoJSON';
        return this.Entity.Fields.some(f => f.Name === fieldName);
    }

    /**
     * Resolve a lat/lng field name. Explicit override wins; otherwise picks the
     * field tagged with the matching `ExtendedType` on `Entity`.
     */
    private get effectiveLatitudeField(): string {
        if (!this.Entity) return this.LatitudeField || '__mj_Latitude';
        return ResolveMapLatitudeField(this.Entity, this.LatitudeField);
    }
    private get effectiveLongitudeField(): string {
        if (!this.Entity) return this.LongitudeField || '__mj_Longitude';
        return ResolveMapLongitudeField(this.Entity, this.LongitudeField);
    }

    ngOnInit(): void {
        // Snap saved 'boundary' → 'point' when the entity has no boundary field
        // (the button is hidden, so the user would be stuck on it).
        if (this.RenderMode === 'boundary' && !this.HasBoundaryField) {
            this.RenderMode = 'point';
            this.RenderModeChange.emit(this.RenderMode);
        }
    }

    ngAfterViewInit(): void {
        // Use IntersectionObserver to detect when the map container becomes visible.
        // Leaflet requires the container to have actual dimensions before initialization.
        // Since the map starts hidden (grid view is default), we defer init until visible.
        this.visibilityObserver = new IntersectionObserver((entries) => {
            const entry = entries[0];
            if (entry.isIntersecting && !this.engine) {
                // First time visible — initialize the map
                this.initializeMap();
            } else if (entry.isIntersecting && this.engine) {
                // Becoming visible again — fix tile rendering and re-fit
                this.engine.invalidateSize();
                if (this.pendingRender) {
                    this.doRender();
                    this.pendingRender = false;
                }
            }
        }, { threshold: 0.1 });

        if (this.mapContainer?.nativeElement) {
            this.visibilityObserver.observe(this.mapContainer.nativeElement);
        }
    }

    ngOnChanges(changes: SimpleChanges): void {
        // Entity change invalidates per-Entity config (lat/lng field names,
        // Boundary visibility) cached at engine-init. Tear down so the next
        // render rebuilds against the new Entity.
        if (changes['Entity'] && !changes['Entity'].firstChange && this.engine) {
            this.engine.destroy();
            this.engine = null;
            this.autoModeApplied = false;
            this.IsLoading = true;
            this.cdr.detectChanges();
            if (this.mapContainer?.nativeElement) {
                this.initializeMap();
            } else {
                this.pendingRender = true;
            }
            return;
        }

        const nextCluster = this.effectiveClusterMarkers;
        const clusterChanged = Boolean(changes['DisplayState']) && nextCluster !== this.lastClusterMarkers;
        if (clusterChanged) {
            this.lastClusterMarkers = nextCluster;
        }

        if (changes['Records'] || changes['RenderMode']) {
            if (this.engine) {
                setTimeout(() => {
                    if (this.engine) {
                        this.engine.invalidateSize();
                        if (clusterChanged && typeof this.engine.setClusterMarkers === 'function') {
                            this.engine.setClusterMarkers(this.lastClusterMarkers);
                        }
                        this.doRender();
                    }
                }, 100);
            } else {
                // Map not initialized yet — mark for render when visible
                this.pendingRender = true;
            }
        } else if (clusterChanged) {
            if (this.engine) {
                if (typeof this.engine.setClusterMarkers === 'function') {
                    this.engine.setClusterMarkers(this.lastClusterMarkers);
                } else {
                    this.doRender();
                }
                this.MarkerCount = this.engine.getStats().markerCount;
                this.cdr.detectChanges();
            } else {
                this.pendingRender = true;
            }
        }
    }

    ngOnDestroy(): void {
        if (this.visibilityObserver) {
            this.visibilityObserver.disconnect();
            this.visibilityObserver = null;
        }
        if (this.engine) {
            this.engine.destroy();
            this.engine = null;
        }
    }

    /**
     * Initialize the map engine via MapCore.
     */
    private initializeMap(): void {
        if (!this.mapContainer?.nativeElement || this.engine) return;

        this.lastClusterMarkers = this.effectiveClusterMarkers;

        this.engine = MapCore.createEngine({
            container: this.mapContainer.nativeElement,
            center: {
                lat: this.DisplayState?.CenterLat ?? 20,
                lng: this.DisplayState?.CenterLng ?? 0
            },
            zoom: this.DisplayState?.ZoomLevel ?? 2,
            latitudeField: this.effectiveLatitudeField,
            longitudeField: this.effectiveLongitudeField,
            boundaryField: this.BoundaryField,
            clusterMarkers: this.lastClusterMarkers,
            geoResolver: GeoDataEngine.Instance,
            getRecordId: (record: Record<string, unknown>) => {
                const pkFields = this.Entity?.PrimaryKeys ?? [];
                return pkFields.map(pk => this.getField(record, pk.Name)).join('||');
            },
            getRecordName: (record: Record<string, unknown>) => {
                const nameField = this.Entity?.NameField;
                return nameField ? String(this.getField(record, nameField.Name) ?? '') : 'Record';
            },
            onMarkerClick: (event: MapCore.MarkerClickEvent) => {
                this.MarkerClick.emit({
                    RecordID: event.recordId,
                    Latitude: event.lat,
                    Longitude: event.lng,
                    Record: event.record
                });
            },
            onRegionClick: (event: MapCore.RegionClickEvent) => {
                this.RegionClick.emit({
                    RegionName: event.regionName,
                    GroupBy: event.groupBy as 'country' | 'state_province',
                    RecordCount: event.recordCount,
                    Records: event.records
                });
            },
            onPopupRecordClick: (recordId: string) => {
                const record = this.Records.find(r => {
                    const pkFields = this.Entity?.PrimaryKeys ?? [];
                    const id = pkFields.map(pk => this.getField(r, pk.Name)).join('||');
                    return id === recordId;
                });
                if (record) {
                    const lat = this.getNumericField(record, this.effectiveLatitudeField) ?? 0;
                    const lng = this.getNumericField(record, this.effectiveLongitudeField) ?? 0;
                    this.MarkerClick.emit({
                        RecordID: recordId,
                        Latitude: lat,
                        Longitude: lng,
                        Record: record
                    });
                }
            },
            onMoveEnd: (state: MapCore.MoveEndEvent) => {
                this.DisplayStateChange.emit({
                    ZoomLevel: state.zoom,
                    CenterLat: state.centerLat,
                    CenterLng: state.centerLng,
                    ClusterMarkers: this.effectiveClusterMarkers
                });
            },
            maxPopupRecords: 5
        });

        // invalidateSize after a short delay to ensure tile rendering is correct
        // then render markers and fit bounds
        setTimeout(() => {
            if (this.engine) {
                this.engine.invalidateSize();
                this.doRender();
                this.IsLoading = false;
                this.cdr.detectChanges();

                // Double-invalidate after tiles start loading to fix partial rendering
                setTimeout(() => {
                    if (this.engine) this.engine.invalidateSize();
                }, 500);
            }
        }, 100);
    }

    /**
     * Render records using the current mode, update marker count.
     */
    private doRender(): void {
        if (!this.engine) return;
        this.engine.render(this.Records, this.RenderMode);
        this.MarkerCount = this.engine.getStats().markerCount;
        this.cdr.detectChanges();

        // One-shot: if 'point' rendered nothing but records carry GeoJSON
        // (e.g. MJ: Countries), flip to 'boundary' so the map isn't blank.
        // autoModeApplied prevents second-guessing manual mode changes.
        if (!this.autoModeApplied
            && this.RenderMode === 'point'
            && this.MarkerCount === 0
            && this.Records.length > 0
            && this.recordsHaveBoundaryData()) {
            this.autoModeApplied = true;
            this.SetRenderMode('boundary');
        }
    }

    /**
     * True if at least one loaded record carries a non-empty value in the boundary field.
     */
    private recordsHaveBoundaryData(): boolean {
        const field = this.BoundaryField;
        for (const record of this.Records) {
            const val = this.getField(record, field);
            if (val != null && val !== '') return true;
        }
        return false;
    }

    /**
     * Set rendering mode (called from template toolbar buttons).
     */
    SetRenderMode(mode: MapRenderMode): void {
        this.RenderMode = mode;
        this.RenderModeChange.emit(mode);
        this.doRender();
    }

    /**
     * Projects a pixel point relative to the Leaflet map container into geographic coordinates
     * using the live Leaflet map zoom, pan, and projection. Returns `null` when the map is not mounted.
     */
    public ContainerPointToLatLng(x: number, y: number): MapGeoPoint | null {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return null;
        }
        const leafletMap = this.getProjectableMap();
        if (!leafletMap) {
            return null;
        }
        const pointArg: [number, number] | { x: number; y: number } =
            typeof L !== 'undefined' && typeof L.point === 'function' ? L.point(x, y) : [x, y];
        const projected = leafletMap.containerPointToLatLng(pointArg);
        if (!projected || !Number.isFinite(projected.lat) || !Number.isFinite(projected.lng)) {
            return null;
        }
        return { Lat: projected.lat, Lng: projected.lng };
    }

    /**
     * Projects a container-relative pixel rectangle into geographic bounding-box coordinates
     * using the live Leaflet map viewport. Returns `null` when the map is not mounted.
     */
    public PixelRectToGeoBounds(rect: MapPixelRect): MapGeoBounds | null {
        const topLeft = this.ContainerPointToLatLng(rect.MinX, rect.MinY);
        const bottomRight = this.ContainerPointToLatLng(rect.MaxX, rect.MaxY);
        if (!topLeft || !bottomRight) {
            return null;
        }
        return {
            North: Math.max(topLeft.Lat, bottomRight.Lat),
            South: Math.min(topLeft.Lat, bottomRight.Lat),
            East: Math.max(topLeft.Lng, bottomRight.Lng),
            West: Math.min(topLeft.Lng, bottomRight.Lng),
        };
    }

    /**
     * Returns the live DOM bounding rect of the inner Leaflet map container so overlay coordinates
     * can be translated accurately into container-relative pixel coordinates.
     */
    public GetMapContainerRect(): DOMRect | null {
        return this.mapContainer?.nativeElement?.getBoundingClientRect() ?? null;
    }

    private getProjectableMap(): {
        containerPointToLatLng(point: [number, number] | { x: number; y: number }): { lat: number; lng: number };
    } | null {
        const rawMap = this.engine?.getMap();
        if (!rawMap || typeof rawMap !== 'object') {
            return null;
        }
        const candidate = rawMap as {
            containerPointToLatLng?: (point: [number, number] | { x: number; y: number }) => { lat: number; lng: number };
        };
        if (typeof candidate.containerPointToLatLng !== 'function') {
            return null;
        }
        return candidate as {
            containerPointToLatLng(point: [number, number] | { x: number; y: number }): { lat: number; lng: number };
        };
    }

    /**
     * Get a field value from a record, supporting both BaseEntity (with .Get()) and plain objects.
     */
    private getField(record: Record<string, unknown>, fieldName: string): unknown {
        if ('Get' in record && typeof record['Get'] === 'function') {
            return (record as { Get: (name: string) => unknown }).Get(fieldName);
        }
        return record[fieldName];
    }

    /**
     * Get a numeric field value from a record, returning null if not a valid number.
     */
    private getNumericField(record: Record<string, unknown>, fieldName: string): number | null {
        const val = this.getField(record, fieldName);
        if (val == null) return null;
        const num = Number(val);
        return isNaN(num) ? null : num;
    }
}
