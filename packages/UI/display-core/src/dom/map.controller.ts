/**
 * Pure L1 Vanilla DOM Map Controller (`MJMapController`).
 * Delegates point markers, zoom-aware marker clustering, GeoJSON/TopoJSON polygon choropleth
 * shading (US states & world countries via `GeoResolver`), and per-record GeoJSON boundary
 * polygons directly to `@memberjunction/geo-maps` (`MapCore.createEngine`), paired with a
 * smooth continuous Canvas 2D Gaussian radial-gradient density heatmap overlay for `heatmap` mode
 * and a graceful jsdom/headless SVG fallback for Node unit tests.
 */

import type * as LeafletNS from 'leaflet';
import * as MapCoreImport from '@memberjunction/geo-maps';
import type {
  GeoResolver,
  MapEngine,
  MarkerClickEvent,
  MoveEndEvent,
  RegionClickEvent,
  RenderCompleteEvent,
} from '@memberjunction/geo-maps';
import { IdsEqual } from '../utils/id-compare.util.js';
import { SpatialFilterEngine } from '../engines/spatial-filter.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { MapBoundingBoxFilter, MapViewConfigSpec, MapViewRenderMode } from '../types/display-config.js';
import {
  BuildAccessibleDataTable,
  BuildVisibleDataTable,
  FocusElementWithClearance,
  FormatPlainValue,
  NextA11yId,
  OpenAccessibleModalDialog,
  SetRovingTabIndex,
  CreateHtmlElement,
  CreateSvgElement,
  ResolveRecordKey,
} from './dom-a11y.js';
import {
  BaseDisplayController,
  type BaseDisplayControllerOptions,
  type BaseDisplayControllerState,
} from './dom-controller-base.js';
import {
  AfterMapBoundsChangeEventArgs,
  AfterMapModeChangeEventArgs,
  AfterMapPinSelectEventArgs,
  AfterMapRegionSelectEventArgs,
  BeforeMapBoundsChangeEventArgs,
  BeforeMapModeChangeEventArgs,
  BeforeMapPinSelectEventArgs,
  BeforeMapRegionSelectEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

/** Framework-agnostic geographic boundary resolver (e.g. `GeoDataEngine.Instance`). */
export type MapGeoResolver = GeoResolver;

/** Extended map render mode including per-record GeoJSON boundaries. */
export type ExtendedMapRenderMode = MapViewRenderMode | 'boundary';

/** Persisted Map controller state. */
export interface MapControllerState extends BaseDisplayControllerState<MapViewConfigSpec> {
  spatialBoundsFilter: MapBoundingBoxFilter | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Map controller event map. */
export interface MapEventMap extends BaseDisplayEventMap<MapControllerState> {
  BeforeMapBoundsChange: BeforeMapBoundsChangeEventArgs;
  AfterMapBoundsChange: AfterMapBoundsChangeEventArgs;
  BeforeMapPinSelect: BeforeMapPinSelectEventArgs;
  AfterMapPinSelect: AfterMapPinSelectEventArgs;
  BeforeMapPinOpen: BeforeMapPinSelectEventArgs;
  AfterMapPinOpen: AfterMapPinSelectEventArgs;
  BeforeMapRegionSelect: BeforeMapRegionSelectEventArgs;
  AfterMapRegionSelect: AfterMapRegionSelectEventArgs;
  BeforeMapModeChange: BeforeMapModeChangeEventArgs;
  AfterMapModeChange: AfterMapModeChangeEventArgs;
}

/** Constructor and update options for {@link MJMapController}. */
export interface MJMapControllerOptions extends BaseDisplayControllerOptions<MapViewConfigSpec> {
  SpatialBoundsFilter?: MapBoundingBoxFilter | null;
  GeoResolver?: MapGeoResolver | null;
  BoundaryField?: string;
  HasBoundaryField?: boolean;
  ClusterMarkers?: boolean;
  MaxPopupRecords?: number;
  InitialCenter?: { lat: number; lng: number };
  InitialZoom?: number;
  GetRecordId?: (record: Record<string, unknown>) => string;
  GetRecordName?: (record: Record<string, unknown>) => string;
  OnMoveEnd?: (state: MoveEndEvent) => void;
  TotalRecordCount?: number;
  MarkerCount?: number | null;
  IsLoading?: boolean;
  RenderLoading?: (container: HTMLElement) => void;
}

interface MappedPin {
  Key: string;
  Label: string;
  Lat: number;
  Lng: number;
  Record: DisplayRecord;
}

interface MapCoreRuntime {
  createEngine: typeof MapCoreImport.createEngine;
  spatialCluster: typeof MapCoreImport.spatialCluster;
}

const FALLBACK_SVG_W = 720; // Equirectangular 2:1 fallback projection width
const FALLBACK_SVG_H = 360; // Equirectangular 2:1 fallback projection height
const DEFAULT_CENTER_LAT = 20; // Default world overview latitude center
const DEFAULT_CENTER_LNG = 0; // Default world overview longitude center
const DEFAULT_ZOOM_LEVEL = 2; // Default world overview zoom level
const FIT_BOUNDS_PADDING_PX = 36; // Padding inside Leaflet fitBounds viewport
const FIT_BOUNDS_MAX_ZOOM = 14; // Cap auto-fit zoom so single-pin views remain contextual
const DEFAULT_MAX_POPUP_RECORDS = 5; // Default record cap inside cluster/region popups
const HEAT_RADIUS_PX = 34; // Gaussian radial blur radius for continuous density heatmap canvas
const HEAT_CLUSTER_DEGREES = 2.0; // Spatial cluster radius in degrees for interactive heatmap hotspots
const HEAT_LUT_SIZE = 256; // Standard 8-bit alpha-to-RGBA thermal color lookup table length
const RGBA_STRIDE = 4; // Bytes per pixel in Canvas ImageData (R, G, B, A)
const ALPHA_CHANNEL_OFFSET = 3; // Alpha byte offset within a 4-byte RGBA pixel
const MIN_HEAT_ALPHA = 6; // Alpha floor suppressing faint background haze on heatmap canvas
const INVALIDATE_DELAY_MS = 100; // Short defer so flex layout settles before Leaflet invalidates tiles
const DOUBLE_INVALIDATE_DELAY_MS = 450; // Secondary tile invalidation after initial tiles load

const DEFAULT_MAP_CONFIG: MapViewConfigSpec = {
  renderMode: 'point',
  latitudeField: 'Latitude',
  longitudeField: 'Longitude',
  labelField: 'Name',
  showUnmappedIndicator: true,
};

function resolveMapCore(): MapCoreRuntime {
  const candidate = MapCoreImport as unknown as { default?: MapCoreRuntime } & MapCoreRuntime;
  return candidate.default ?? candidate;
}

/** Builds a 256-entry thermal RGBA lookup table (cool blue → cyan → emerald → amber → crimson). */
function buildHeatmapColorLut(): Uint8ClampedArray {
  const stops: ReadonlyArray<{ Pos: number; R: number; G: number; B: number; A: number }> = [
    { Pos: 0.0, R: 37, G: 99, B: 235, A: 0 },
    { Pos: 0.2, R: 56, G: 189, B: 248, A: 135 },
    { Pos: 0.45, R: 52, G: 211, B: 153, A: 180 },
    { Pos: 0.68, R: 250, G: 204, B: 21, A: 215 },
    { Pos: 0.85, R: 249, G: 115, B: 22, A: 235 },
    { Pos: 1.0, R: 220, G: 38, B: 38, A: 250 },
  ];
  const lut = new Uint8ClampedArray(HEAT_LUT_SIZE * RGBA_STRIDE);
  for (let i = 0; i < HEAT_LUT_SIZE; i++) {
    const t = i / (HEAT_LUT_SIZE - 1);
    let lo = stops[0]!;
    let hi = stops[stops.length - 1]!;
    for (let s = 0; s < stops.length - 1; s++) {
      if (t >= stops[s]!.Pos && t <= stops[s + 1]!.Pos) {
        lo = stops[s]!;
        hi = stops[s + 1]!;
        break;
      }
    }
    const span = Math.max(0.0001, hi.Pos - lo.Pos);
    const localT = Math.max(0, Math.min(1, (t - lo.Pos) / span));
    const idx = i * RGBA_STRIDE;
    lut[idx] = Math.round(lo.R + (hi.R - lo.R) * localT);
    lut[idx + 1] = Math.round(lo.G + (hi.G - lo.G) * localT);
    lut[idx + 2] = Math.round(lo.B + (hi.B - lo.B) * localT);
    lut[idx + 3] = Math.round(lo.A + (hi.A - lo.A) * localT);
  }
  return lut;
}

const HEATMAP_LUT = buildHeatmapColorLut();

/** Pure L1 vanilla DOM Map controller delegating to `@memberjunction/geo-maps` with Canvas 2D heatmap & jsdom fallback. */
export class MJMapController extends BaseDisplayController<
  MapViewConfigSpec,
  MapControllerState,
  MapEventMap
> {
  public readonly Modality = 'Map';
  private boundsFilter: MapBoundingBoxFilter | null;
  private renderMode: ExtendedMapRenderMode;
  private geoResolver: MapGeoResolver | null;
  private boundaryField: string;
  private hasBoundaryField: boolean;
  private clusterMarkers: boolean;
  private maxPopupRecords: number;
  private initialCenter: { lat: number; lng: number };
  private initialZoom: number;
  private customGetRecordId?: (record: Record<string, unknown>) => string;
  private customGetRecordName?: (record: Record<string, unknown>) => string;
  private onMoveEndCallback?: (state: MoveEndEvent) => void;
  private totalRecordCount = 0;
  private explicitMarkerCount: number | null = null;
  private isLoading = false;
  private renderLoadingSlot?: (container: HTMLElement) => void;

  private shellEl: HTMLElement | null = null;
  private mapHostEl: HTMLElement | null = null;
  private healthEl: HTMLElement | null = null;
  private truncatedEl: HTMLElement | null = null;
  private loadingEl: HTMLElement | null = null;
  private modeGroupEl: HTMLElement | null = null;
  private clearBoundsBtn: HTMLButtonElement | null = null;
  private legendEl: HTMLElement | null = null;
  private legendTextEl: HTMLElement | null = null;
  private legendScaleEl: HTMLElement | null = null;
  private srTableHostEl: HTMLElement | null = null;
  private mapSummaryEl: HTMLElement | null = null;
  private mapTableHostEl: HTMLElement | null = null;
  private mapStageEl: HTMLElement | null = null;
  private mapTableToggleBtn: HTMLButtonElement | null = null;
  private mapPopupEl: HTMLElement | null = null;
  private drawAreaBtn: HTMLButtonElement | null = null;
  private isDrawAreaMode = false;
  private drawAreaOverlayEl: HTMLElement | null = null;
  private drawBoxEl: HTMLElement | null = null;
  private drawStartPoint: { X: number; Y: number } | null = null;
  private readonly dynamicListeners: Array<{ Target: EventTarget; Type: string; Listener: EventListenerOrEventListenerObject }> = [];
  private modeButtons: Map<ExtendedMapRenderMode, HTMLButtonElement> = new Map();

  private geoEngine: MapEngine | null = null;
  private geoEngineConfigSig = '';
  private leafletMap: LeafletNS.Map | null = null;
  private leafletLoading = false;
  private heatCanvas: HTMLCanvasElement | null = null;
  private heatHotspotLayer: LeafletNS.LayerGroup | null = null;
  private heatRedrawBound: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private invalidateTimerA: ReturnType<typeof setTimeout> | null = null;
  private invalidateTimerB: ReturnType<typeof setTimeout> | null = null;
  private lastVisiblePins: MappedPin[] = [];
  private lastRenderStatsCount = 0;

  constructor(options: MJMapControllerOptions = {}) {
    super(DEFAULT_MAP_CONFIG, options);
    this.boundsFilter = options.SpatialBoundsFilter ?? null;
    this.renderMode = this.config.renderMode ?? 'point';
    this.geoResolver = options.GeoResolver ?? null;
    this.boundaryField = options.BoundaryField ?? 'BoundaryGeoJSON';
    this.hasBoundaryField = Boolean(options.HasBoundaryField);
    this.clusterMarkers = options.ClusterMarkers ?? Boolean(this.config.clusterEnabled || this.renderMode === 'cluster');
    this.maxPopupRecords = options.MaxPopupRecords ?? DEFAULT_MAX_POPUP_RECORDS;
    this.initialCenter = options.InitialCenter ?? { lat: DEFAULT_CENTER_LAT, lng: DEFAULT_CENTER_LNG };
    this.initialZoom = options.InitialZoom ?? DEFAULT_ZOOM_LEVEL;
    this.customGetRecordId = options.GetRecordId;
    this.customGetRecordName = options.GetRecordName;
    this.onMoveEndCallback = options.OnMoveEnd;
    this.totalRecordCount = options.TotalRecordCount ?? 0;
    this.explicitMarkerCount = options.MarkerCount ?? null;
    this.isLoading = Boolean(options.IsLoading);
    this.renderLoadingSlot = options.RenderLoading;
    this.MountIfProvided(options.Container);
  }

  public get SpatialBoundsFilter(): MapBoundingBoxFilter | null {
    return this.boundsFilter;
  }

  public get RenderMode(): ExtendedMapRenderMode {
    return this.renderMode;
  }

  public get GeoResolver(): MapGeoResolver | null {
    return this.geoResolver;
  }

  /** Updates map options including `GeoResolver`, `BoundaryField`, and `ClusterMarkers`. */
  public override Update(options: Partial<Omit<MJMapControllerOptions, 'Container'>>): void {
    if (options.GeoResolver !== undefined) this.geoResolver = options.GeoResolver ?? null;
    if (options.BoundaryField !== undefined) this.boundaryField = options.BoundaryField;
    if (options.HasBoundaryField !== undefined) this.hasBoundaryField = Boolean(options.HasBoundaryField);
    if (options.ClusterMarkers !== undefined) this.clusterMarkers = Boolean(options.ClusterMarkers);
    if (options.MaxPopupRecords !== undefined) this.maxPopupRecords = options.MaxPopupRecords;
    if (options.InitialCenter !== undefined) this.initialCenter = options.InitialCenter;
    if (options.InitialZoom !== undefined) this.initialZoom = options.InitialZoom;
    if (options.GetRecordId !== undefined) this.customGetRecordId = options.GetRecordId;
    if (options.GetRecordName !== undefined) this.customGetRecordName = options.GetRecordName;
    if (options.OnMoveEnd !== undefined) this.onMoveEndCallback = options.OnMoveEnd;
    if (options.TotalRecordCount !== undefined) this.totalRecordCount = options.TotalRecordCount ?? 0;
    if (options.MarkerCount !== undefined) this.explicitMarkerCount = options.MarkerCount ?? null;
    if (options.IsLoading !== undefined) this.isLoading = Boolean(options.IsLoading);
    if (options.RenderLoading !== undefined) this.renderLoadingSlot = options.RenderLoading;
    if (options.SpatialBoundsFilter !== undefined) this.boundsFilter = options.SpatialBoundsFilter ?? null;
    super.Update(options);
  }

  /** Switches map render mode (`point`, `cluster`, `choropleth`, `heatmap`, `boundary`). */
  public SetRenderMode(mode: ExtendedMapRenderMode): boolean {
    if (this.destroyed) return false;
    const prev = this.renderMode;
    if (prev !== mode) {
      const before = new BeforeMapModeChangeEventArgs(this, prev, mode);
      if (!this.EmitBefore('BeforeMapModeChange', before)) return false;
    }
    this.renderMode = mode;
    if (mode === 'point' || mode === 'cluster' || mode === 'choropleth' || mode === 'heatmap') {
      this.config = { ...this.config, renderMode: mode };
    }
    if (mode === 'cluster') {
      this.clusterMarkers = true;
    }
    if (this.IsMounted) this.Refresh();
    if (prev !== mode) {
      this.EmitAfter('AfterMapModeChange', new AfterMapModeChangeEventArgs(this, mode));
    }
    this.Announce(`Map render mode set to ${mode}.`);
    return true;
  }

  /** Fits the Leaflet viewport to all currently visible pins. */
  public FitToView(): void {
    if (this.destroyed || !this.leafletMap || this.lastVisiblePins.length === 0) return;
    this.fitLeafletToPins(this.lastVisiblePins);
  }

  /** Applies or clears a bounding-box spatial filter; cancelable via `BeforeMapBoundsChange`. */
  public SetBoundsFilter(bounds: MapBoundingBoxFilter | null): boolean {
    if (this.destroyed) return false;
    const before = new BeforeMapBoundsChangeEventArgs(this, this.boundsFilter, bounds);
    if (!this.EmitBefore('BeforeMapBoundsChange', before)) return false;
    this.boundsFilter = bounds;
    if (this.IsMounted) this.Refresh();
    const visible = this.extractPins(this.GetFilteredRecords()).length;
    this.EmitAfter('AfterMapBoundsChange', new AfterMapBoundsChangeEventArgs(this, bounds, visible));
    this.Announce(bounds ? `Spatial bounds filter applied (${visible} visible).` : 'Spatial bounds filter cleared.');
    return true;
  }

  /** Selects a map pin; cancelable via `BeforeMapPinSelect`. */
  public SelectPin(pinKey: string, latitude: number, longitude: number): boolean {
    if (this.destroyed) return false;
    const before = new BeforeMapPinSelectEventArgs(this, pinKey, latitude, longitude);
    if (!this.EmitBefore('BeforeMapPinSelect', before)) return false;
    if (this.SelectItems([pinKey])) {
      this.EmitAfter('AfterMapPinSelect', new AfterMapPinSelectEventArgs(this, pinKey, latitude, longitude));
      this.Announce(`Selected map pin ${pinKey}.`);
      return true;
    }
    return false;
  }

  /** Requests opening a map pin's underlying record; cancelable via `BeforeMapPinOpen`. */
  public OpenPin(pinKey: string, latitude: number, longitude: number): boolean {
    if (this.destroyed) return false;
    const before = new BeforeMapPinSelectEventArgs(this, pinKey, latitude, longitude);
    if (!this.EmitBefore('BeforeMapPinOpen', before)) return false;
    this.EmitAfter('AfterMapPinOpen', new AfterMapPinSelectEventArgs(this, pinKey, latitude, longitude));
    return true;
  }

  public override GetState(): MapControllerState {
    return {
      ...super.GetState(),
      spatialBoundsFilter: this.boundsFilter,
    };
  }

  protected override HasExternalData(): boolean {
    return !this.slots.RenderEmpty;
  }

  protected override PreserveDomOnRefresh(): boolean {
    return true;
  }

  protected override OnConfigChange(): void {
    if (this.config.renderMode) {
      this.renderMode = this.config.renderMode;
    }
    if (this.config.clusterEnabled !== undefined) {
      this.clusterMarkers = Boolean(this.config.clusterEnabled || this.renderMode === 'cluster');
    }
  }

  protected override OnStateApply(state: Partial<MapControllerState>): void {
    if (state.spatialBoundsFilter !== undefined) this.boundsFilter = state.spatialBoundsFilter;
    if (state.config?.renderMode) this.renderMode = state.config.renderMode;
  }

  protected override OnDestroyInstance(): void {
    this.clearTimers();
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.clearDynamicListeners();
    this.teardownHeatmapOverlay();
    this.destroyGeoEngine();
    this.shellEl = null;
    this.mapHostEl = null;
    this.healthEl = null;
    this.clearBoundsBtn = null;
    this.legendEl = null;
    this.legendTextEl = null;
    this.legendScaleEl = null;
    this.srTableHostEl = null;
    this.mapSummaryEl = null;
    this.mapTableHostEl = null;
    this.mapStageEl = null;
    this.mapTableToggleBtn = null;
    this.cancelAreaDraw();
    this.mapPopupEl = null;
    this.drawAreaBtn = null;
    this.drawAreaOverlayEl = null;
    this.drawBoxEl = null;
    this.modeButtons.clear();
  }

  /** Toggles pointer drag-to-draw bounding-box spatial selection mode on the map stage. */
  public ToggleAreaDrawMode(forceState?: boolean): void {
    if (this.destroyed || !this.mapStageEl) return;
    const next = forceState ?? !this.isDrawAreaMode;
    this.isDrawAreaMode = next;
    if (this.drawAreaBtn) {
      this.drawAreaBtn.setAttribute('aria-pressed', String(next));
      this.drawAreaBtn.classList.toggle('active', next);
    }
    if (!next) {
      this.cancelAreaDraw();
      return;
    }
    const doc = this.mapStageEl.ownerDocument;
    if (!this.drawAreaOverlayEl || !this.drawAreaOverlayEl.isConnected) {
      const overlay = CreateHtmlElement(doc, 'div', {
        class: 'mj-map-draw-overlay',
        role: 'region',
        tabindex: '0',
        'data-mj-map-draw-overlay': 'true',
        'aria-label': 'Area selection active. Drag to draw a bounding box, press Enter to filter to the current visible map area, or press Escape to cancel.',
      });
      overlay.style.position = 'absolute';
      overlay.style.inset = '0';
      overlay.style.cursor = 'crosshair';
      overlay.style.zIndex = '600';
      const box = CreateHtmlElement(doc, 'div', { class: 'mj-map-draw-box', 'data-mj-map-draw-box': 'true' });
      box.style.position = 'absolute';
      box.style.display = 'none';
      box.style.pointerEvents = 'none';
      box.style.border = '2px dashed var(--mj-brand-primary)';
      box.style.background = 'color-mix(in srgb, var(--mj-brand-primary) 16%, transparent)';
      overlay.appendChild(box);
      this.Listen(overlay, 'pointerdown', (ev) => this.onDrawAreaPointerDown(ev as PointerEvent));
      this.Listen(overlay, 'pointermove', (ev) => this.onDrawAreaPointerMove(ev as PointerEvent));
      this.Listen(overlay, 'pointerup', (ev) => this.onDrawAreaPointerUp(ev as PointerEvent));
      this.Listen(overlay, 'pointercancel', () => this.cancelAreaDraw());
      this.Listen(overlay, 'keydown', (ev) => this.onDrawAreaKeyDown(ev as KeyboardEvent));
      this.mapStageEl.appendChild(overlay);
      this.drawAreaOverlayEl = overlay;
      this.drawBoxEl = box;
    }
    this.drawAreaOverlayEl.style.display = '';
    this.drawAreaOverlayEl.focus?.();
    this.Announce('Draw area mode active. Drag across the map, press Enter to filter to current viewport, or press Escape to cancel.');
  }

  private cancelAreaDraw(): void {
    this.isDrawAreaMode = false;
    this.drawStartPoint = null;
    if (this.drawAreaBtn) {
      this.drawAreaBtn.setAttribute('aria-pressed', 'false');
      this.drawAreaBtn.classList.remove('active');
    }
    if (this.drawBoxEl) {
      this.drawBoxEl.style.display = 'none';
    }
    if (this.drawAreaOverlayEl) {
      this.drawAreaOverlayEl.style.display = 'none';
    }
  }

  private onDrawAreaKeyDown(ev: KeyboardEvent): void {
    if (!this.isDrawAreaMode) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      this.cancelAreaDraw();
      this.drawAreaBtn?.focus?.();
      this.Announce('Area selection cancelled.');
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      this.applyViewportBoundsFilterFromKeyboard();
    }
  }

  private applyViewportBoundsFilterFromKeyboard(): void {
    const b = this.leafletMap?.getBounds();
    this.cancelAreaDraw();
    if (b) {
      this.SetBoundsFilter({ North: b.getNorth(), South: b.getSouth(), East: b.getEast(), West: b.getWest() });
    }
  }

  private onDrawAreaPointerDown(ev: PointerEvent): void {
    if (!this.isDrawAreaMode || !this.drawAreaOverlayEl || !this.drawBoxEl) return;
    ev.preventDefault();
    if (typeof this.drawAreaOverlayEl.setPointerCapture === 'function' && Number.isFinite(ev.pointerId)) {
      try {
        this.drawAreaOverlayEl.setPointerCapture(ev.pointerId);
      } catch {
        // Synthetic pointer events in tests may not have an active pointerId
      }
    }
    const rect = this.drawAreaOverlayEl.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    this.drawStartPoint = { X: x, Y: y };
    this.drawBoxEl.style.left = `${x}px`;
    this.drawBoxEl.style.top = `${y}px`;
    this.drawBoxEl.style.width = '0px';
    this.drawBoxEl.style.height = '0px';
    this.drawBoxEl.style.display = 'block';
  }

  private onDrawAreaPointerMove(ev: PointerEvent): void {
    if (!this.drawStartPoint || !this.drawAreaOverlayEl || !this.drawBoxEl) return;
    const rect = this.drawAreaOverlayEl.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    const left = Math.min(this.drawStartPoint.X, x);
    const top = Math.min(this.drawStartPoint.Y, y);
    const width = Math.abs(x - this.drawStartPoint.X);
    const height = Math.abs(y - this.drawStartPoint.Y);
    this.drawBoxEl.style.left = `${left}px`;
    this.drawBoxEl.style.top = `${top}px`;
    this.drawBoxEl.style.width = `${width}px`;
    this.drawBoxEl.style.height = `${height}px`;
  }

  private onDrawAreaPointerUp(ev: PointerEvent): void {
    if (!this.drawStartPoint || !this.drawAreaOverlayEl) return;
    if (typeof this.drawAreaOverlayEl.releasePointerCapture === 'function' && Number.isFinite(ev.pointerId)) {
      try {
        this.drawAreaOverlayEl.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore if pointer was not captured
      }
    }
    const rect = this.drawAreaOverlayEl.getBoundingClientRect();
    const x1 = Math.min(this.drawStartPoint.X, ev.clientX - rect.left);
    const y1 = Math.min(this.drawStartPoint.Y, ev.clientY - rect.top);
    const x2 = Math.max(this.drawStartPoint.X, ev.clientX - rect.left);
    const y2 = Math.max(this.drawStartPoint.Y, ev.clientY - rect.top);
    this.cancelAreaDraw();
    const minDragPx = 6; // Ignore accidental clicks when drawing a spatial bounding box
    if (x2 - x1 < minDragPx || y2 - y1 < minDragPx) return;
    const bounds = this.projectStageRectToBounds(x1, y1, x2, y2, rect.width, rect.height);
    if (bounds) {
      this.SetBoundsFilter(bounds);
    }
  }

  private projectStageRectToBounds(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    stageWidth: number,
    stageHeight: number,
  ): MapBoundingBoxFilter | null {
    const mapWithProject = this.leafletMap as unknown as {
      containerPointToLatLng?: (pt: [number, number]) => { lat: number; lng: number };
    } | null;
    if (mapWithProject?.containerPointToLatLng) {
      const nw = mapWithProject.containerPointToLatLng([x1, y1]);
      const se = mapWithProject.containerPointToLatLng([x2, y2]);
      return {
        North: Math.max(nw.lat, se.lat),
        South: Math.min(nw.lat, se.lat),
        East: Math.max(nw.lng, se.lng),
        West: Math.min(nw.lng, se.lng),
      };
    }
    if (stageWidth <= 0 || stageHeight <= 0 || this.lastVisiblePins.length === 0) {
      return null;
    }
    const bb = SpatialFilterEngine.ComputeBoundingBox(
      this.lastVisiblePins.map((p) => ({ Lat: p.Lat, Lng: p.Lng })),
    );
    if (!bb) return null;
    const minCoordSpan = 0.001; // Floor preventing division/collapse on single-pin datasets
    const lngSpan = Math.max(bb.East - bb.West, minCoordSpan);
    const latSpan = Math.max(bb.North - bb.South, minCoordSpan);
    return {
      West: bb.West + (x1 / stageWidth) * lngSpan,
      East: bb.West + (x2 / stageWidth) * lngSpan,
      North: bb.North - (y1 / stageHeight) * latSpan,
      South: bb.North - (y2 / stageHeight) * latSpan,
    };
  }

  /** Opens an accessible "Select by list" dialog as a keyboard alternative to map lasso selection (D4). */
  public OpenFeatureListDialog(opener?: HTMLElement | null): void {
    if (this.destroyed || !this.rootElement) return;
    const doc = this.rootElement.ownerDocument;
    const close = OpenAccessibleModalDialog(doc, {
      Title: `Select features (${this.lastVisiblePins.length})`,
      MountTarget: this.rootElement,
      OpenerElement: opener ?? (doc.activeElement as HTMLElement | null),
      RenderBody: (body, dismiss) => {
        const list = CreateHtmlElement(doc, 'div', { role: 'list', 'aria-label': 'Map features' });
        for (const pin of this.lastVisiblePins) {
          const item = CreateHtmlElement(doc, 'div', { role: 'listitem', class: 'mj-a11y-dialog-field' });
          const cbId = NextA11yId('map-feat');
          const label = CreateHtmlElement(doc, 'label', { for: cbId });
          const cb = CreateHtmlElement(doc, 'input', {
            id: cbId,
            type: 'checkbox',
            'data-mj-map-list-select': pin.Key,
          });
          cb.checked = this.IsKeySelected(pin.Key);
          cb.addEventListener('change', () => {
            const next = cb.checked
              ? Array.from(new Set([...this.SelectedKeys, pin.Key]))
              : this.SelectedKeys.filter((k) => !IdsEqual(k, pin.Key));
            this.SelectItems(next);
          });
          label.appendChild(cb);
          label.appendChild(doc.createTextNode(` ${pin.Label} (${pin.Lat.toFixed(3)}, ${pin.Lng.toFixed(3)})`));
          item.appendChild(label);
          list.appendChild(item);
        }
        body.appendChild(list);
        const footer = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-dialog-footer' });
        const doneBtn = CreateHtmlElement(doc, 'button', { type: 'button', class: 'mj-a11y-action-btn' }, 'Done');
        doneBtn.addEventListener('click', dismiss);
        footer.appendChild(doneBtn);
        body.appendChild(footer);
      },
    });
    this.TrackOverlayCleanup(close);
  }

  private openMarkerPopup(doc: Document, pin: MappedPin, markerEl: HTMLElement | SVGElement | null): void {
    this.closeMarkerPopup(false);
    if (!this.mapStageEl) return;
    const popup = CreateHtmlElement(doc, 'div', {
      class: 'mj-a11y-popover',
      role: 'dialog',
      'aria-label': `Details for ${pin.Label}`,
      'data-mj-map-popup': pin.Key,
      tabindex: '-1',
    });
    popup.appendChild(CreateHtmlElement(doc, 'strong', { class: 'mj-map-popup-title' }, pin.Label));
    const previewList = CreateHtmlElement(doc, 'dl', { class: 'mj-map-popup-fields' });
    const excludedFields = new Set(
      [this.config.latitudeField, this.config.longitudeField, this.config.labelField, this.keyField].filter((f): f is string => Boolean(f)).map((f) => f.toLowerCase()),
    );
    let shownPreviewCount = 0;
    const maxPreviewFields = 3; // Compact pin preview card shows up to 3 visible non-coordinate fields
    for (const field of this.GetVisibleFields()) {
      if (shownPreviewCount >= maxPreviewFields) break;
      if (field.IsKey || excludedFields.has(field.Name.toLowerCase())) continue;
      const rawVal = pin.Record[field.Name];
      if (rawVal === null || rawVal === undefined || String(rawVal).trim() === '') continue;
      const formattedVal = FormatPlainValue(rawVal);
      if (!formattedVal) continue;
      previewList.appendChild(CreateHtmlElement(doc, 'dt', undefined, field.DisplayName ?? field.Name));
      previewList.appendChild(CreateHtmlElement(doc, 'dd', undefined, formattedVal));
      shownPreviewCount++;
    }
    if (shownPreviewCount > 0) {
      popup.appendChild(previewList);
    }
    popup.appendChild(CreateHtmlElement(doc, 'div', { class: 'mj-map-popup-coords' }, `Lat: ${pin.Lat.toFixed(4)}, Lng: ${pin.Lng.toFixed(4)}`));
    const actionsRow = CreateHtmlElement(doc, 'div', { class: 'mj-map-popup-actions' });
    const openBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-a11y-action-btn mj-map-popup-open-btn',
      'data-mj-map-open-record': pin.Key,
      'aria-label': `Open ${pin.Label} record`,
    }, 'Open Record');
    openBtn.addEventListener('click', () => {
      this.OpenPin(pin.Key, pin.Lat, pin.Lng);
      this.closeMarkerPopup(false);
    });
    actionsRow.appendChild(openBtn);
    const closeBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-a11y-action-btn',
      'aria-label': `Close ${pin.Label} details`,
    }, 'Close');
    const dismiss = (): void => {
      this.closeMarkerPopup(false);
      FocusElementWithClearance(markerEl);
    };
    closeBtn.addEventListener('click', dismiss);
    popup.addEventListener('keydown', (ev) => {
      if ((ev as KeyboardEvent).key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        dismiss();
      }
    });
    actionsRow.appendChild(closeBtn);
    popup.appendChild(actionsRow);
    this.mapStageEl.appendChild(popup);
    this.mapPopupEl = popup;
    FocusElementWithClearance(closeBtn);
    this.Announce(`${pin.Label}: latitude ${pin.Lat.toFixed(3)}, longitude ${pin.Lng.toFixed(3)}.`);
  }

  private closeMarkerPopup(returnToViewport: boolean): void {
    if (this.mapPopupEl) {
      this.mapPopupEl.remove();
      this.mapPopupEl = null;
    }
    if (returnToViewport && this.mapHostEl) {
      FocusElementWithClearance(this.mapHostEl);
    }
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const allPins = this.extractPins(records, true);
    const visiblePins = this.boundsFilter
      ? allPins.filter((p) => SpatialFilterEngine.PointInBoundingBox({ Lat: p.Lat, Lng: p.Lng }, this.boundsFilter!))
      : allPins;
    this.lastVisiblePins = visiblePins;
    const health = SpatialFilterEngine.ComputeSpatialHealth(records.length, allPins.length);

    if (!this.shellEl || !content.contains(this.shellEl)) {
      content.textContent = '';
      this.buildShell(doc, content);
    }

    if (this.shellEl) {
      this.shellEl.setAttribute('data-render-mode', this.renderMode);
    }

    // Ensure boundary button exists iff hasBoundaryField is true
    if (this.modeGroupEl) {
      const existingBoundaryBtn = this.modeButtons.get('boundary');
      if (this.hasBoundaryField && !existingBoundaryBtn) {
        const btn = CreateHtmlElement(doc, 'button', {
          type: 'button',
          class: `mj-map-mode-btn${this.renderMode === 'boundary' ? ' active' : ''}`,
          'aria-pressed': String(this.renderMode === 'boundary'),
          'data-map-mode': 'boundary',
        });
        btn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-draw-polygon', 'aria-hidden': 'true' }));
        btn.appendChild(doc.createTextNode(' Boundary'));
        this.Listen(btn, 'click', () => this.SetRenderMode('boundary'));
        this.modeButtons.set('boundary', btn);
        this.modeGroupEl.appendChild(btn);
      } else if (!this.hasBoundaryField && existingBoundaryBtn) {
        existingBoundaryBtn.remove();
        this.modeButtons.delete('boundary');
      }
    }

    // Update toolbar mode active states
    const effectiveButtonMode: ExtendedMapRenderMode = this.renderMode === 'cluster' ? 'point' : this.renderMode;
    for (const [mode, btn] of this.modeButtons.entries()) {
      const active = mode === effectiveButtonMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }



    if (this.truncatedEl) {
      const isTruncated = this.totalRecordCount > 0 && records.length < this.totalRecordCount;
      this.truncatedEl.style.display = isTruncated ? '' : 'none';
      this.truncatedEl.textContent = isTruncated ? `Showing ${records.length} of ${this.totalRecordCount}` : '';
    }

    if (this.loadingEl) {
      this.loadingEl.style.display = this.isLoading ? '' : 'none';
      if (this.isLoading) {
        if (this.renderLoadingSlot) {
          this.renderLoadingSlot(this.loadingEl);
        } else if (!this.loadingEl.textContent) {
          this.loadingEl.textContent = 'Loading map...';
        }
      } else {
        this.loadingEl.textContent = '';
      }
    }

    if (this.healthEl) {
      this.healthEl.style.display = this.config.showUnmappedIndicator === false ? 'none' : '';
      if (this.explicitMarkerCount !== null) {
        this.healthEl.textContent = this.explicitMarkerCount === 1
          ? '1 location mapped'
          : `${this.explicitMarkerCount} locations mapped`;
      } else {
        this.healthEl.textContent = `Mapped ${health.MappedCount} of ${health.TotalRecords} (${health.MappedPercent}%)`;
      }
    }

    if (this.clearBoundsBtn) {
      this.clearBoundsBtn.style.display = this.boundsFilter ? '' : 'none';
    }

    this.updateLegend(visiblePins.length);

    this.lastVisiblePins = [...visiblePins];
    const generatedSummary = `${this.ariaLabel} (${this.renderMode} mode): ${visiblePins.length} mapped location(s) of ${health.TotalRecords} record(s).`;
    if (this.mapSummaryEl) {
      this.mapSummaryEl.textContent = this.summary ?? generatedSummary;
    }
    if (this.mapTableToggleBtn) {
      this.mapTableToggleBtn.style.display = this.hideTableToggle ? 'none' : '';
      this.mapTableToggleBtn.setAttribute('aria-pressed', String(this.isTableViewActive));
      this.mapTableToggleBtn.textContent = this.isTableViewActive ? 'View as map' : 'View as table';
    }
    if (this.mapStageEl && this.mapTableHostEl) {
      if (this.isTableViewActive && !this.hideTableToggle) {
        this.mapStageEl.style.display = 'none';
        this.mapTableHostEl.style.display = '';
        this.mapTableHostEl.textContent = '';
        this.mapTableHostEl.appendChild(
          BuildVisibleDataTable(
            doc,
            `${this.ariaLabel} coordinates`,
            ['Label', 'Latitude', 'Longitude'],
            visiblePins.map((p) => [p.Label, p.Lat.toFixed(4), p.Lng.toFixed(4)]),
          ),
        );
      } else {
        this.mapStageEl.style.display = '';
        this.mapTableHostEl.style.display = 'none';
        this.mapTableHostEl.textContent = '';
      }
    }

    // Render either real @memberjunction/geo-maps Leaflet engine (browser) or accessible SVG fallback (jsdom)
    if (this.mapHostEl) {
      const filteredRecords = visiblePins.map((p) => p.Record);
      const usedGeoMaps = this.tryRenderGeoMaps(doc, this.mapHostEl, filteredRecords, visiblePins);
      if (!usedGeoMaps) {
        this.renderFallbackSvg(doc, this.mapHostEl, visiblePins);
      }
    }

    if (this.srTableHostEl) {
      this.srTableHostEl.textContent = '';
      this.srTableHostEl.appendChild(
        BuildAccessibleDataTable(
          doc,
          `${this.ariaLabel} coordinates`,
          ['Label', 'Latitude', 'Longitude'],
          visiblePins.map((p) => [p.Label, p.Lat.toFixed(4), p.Lng.toFixed(4)]),
        ),
      );
    }
  }

  private buildShell(doc: Document, content: HTMLElement): void {
    this.cancelAreaDraw();
    this.drawAreaOverlayEl = null;
    this.drawBoxEl = null;
    const wrap = CreateHtmlElement(doc, 'div', {
      class: 'mj-map-view-wrapper',
      'data-mj-map': 'true',
      'data-render-mode': this.renderMode,
    });
    this.shellEl = wrap;

    const toolbar = CreateHtmlElement(doc, 'div', {
      class: 'mj-map-toolbar',
      role: 'toolbar',
      'aria-label': 'Map display controls',
    });

    const modeGroup = CreateHtmlElement(doc, 'div', {
      class: 'mj-map-mode-buttons',
      role: 'group',
      'aria-label': 'Map render modes',
    });
    this.modeGroupEl = modeGroup;
    this.modeButtons.clear();
    const modes: Array<{ Mode: ExtendedMapRenderMode; Label: string; Icon: string }> = [
      { Mode: 'point', Label: 'Points', Icon: 'fa-solid fa-location-dot' },
      { Mode: 'choropleth', Label: 'Regions', Icon: 'fa-solid fa-map' },
      { Mode: 'heatmap', Label: 'Heat Map', Icon: 'fa-solid fa-fire' },
    ];
    if (this.hasBoundaryField) {
      modes.push({ Mode: 'boundary', Label: 'Boundary', Icon: 'fa-solid fa-draw-polygon' });
    }
    for (const m of modes) {
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-map-mode-btn${this.renderMode === m.Mode ? ' active' : ''}`,
        'aria-pressed': String(this.renderMode === m.Mode),
        'data-map-mode': m.Mode,
      });
      if (m.Mode === 'boundary' && !this.hasBoundaryField) {
        btn.style.display = 'none';
      }
      btn.appendChild(CreateHtmlElement(doc, 'i', { class: m.Icon, 'aria-hidden': 'true' }));
      btn.appendChild(doc.createTextNode(` ${m.Label}`));
      this.Listen(btn, 'click', () => this.SetRenderMode(m.Mode));
      this.modeButtons.set(m.Mode, btn);
      modeGroup.appendChild(btn);
    }
    toolbar.appendChild(modeGroup);

    const rightGroup = CreateHtmlElement(doc, 'div', { class: 'mj-map-toolbar-right' });
    const health = CreateHtmlElement(doc, 'div', {
      class: 'mj-map-info',
      'data-mj-map-health': 'true',
    });
    this.healthEl = health;
    rightGroup.appendChild(health);

    const truncated = CreateHtmlElement(doc, 'span', { class: 'mj-map-truncated' });
    truncated.style.display = 'none';
    this.truncatedEl = truncated;
    rightGroup.appendChild(truncated);

    const fitBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-map-mode-btn',
      title: 'Fit all mapped locations in view',
      'data-map-action': 'fit',
      'data-mj-map-recenter': 'true',
      'aria-label': 'Recenter and fit all pins to view',
    });
    fitBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-expand', 'aria-hidden': 'true' }));
    fitBtn.appendChild(doc.createTextNode(' Fit'));
    this.Listen(fitBtn, 'click', () => this.FitToView());
    rightGroup.appendChild(fitBtn);

    const drawAreaBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-map-mode-btn',
      title: 'Drag on the map to draw a bounding-box area filter',
      'data-map-action': 'draw-area',
      'aria-pressed': 'false',
    });
    drawAreaBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-vector-square', 'aria-hidden': 'true' }));
    drawAreaBtn.appendChild(doc.createTextNode(' Draw Area'));
    this.Listen(drawAreaBtn, 'click', () => this.ToggleAreaDrawMode());
    this.drawAreaBtn = drawAreaBtn;
    rightGroup.appendChild(drawAreaBtn);

    const filterBoundsBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-map-mode-btn',
      title: 'Filter records to the current visible map area',
      'data-map-action': 'filter-bounds',
    });
    filterBoundsBtn.appendChild(CreateHtmlElement(doc, 'i', { class: 'fa-solid fa-crop-simple', 'aria-hidden': 'true' }));
    filterBoundsBtn.appendChild(doc.createTextNode(' Filter View'));
    this.Listen(filterBoundsBtn, 'click', () => this.applyCurrentMapBoundsFilter());
    rightGroup.appendChild(filterBoundsBtn);

    const clearBoundsBtn = CreateHtmlElement(doc, 'button', {
      type: 'button',
      class: 'mj-map-mode-btn',
      title: 'Clear spatial bounds filter',
      'data-map-action': 'clear-bounds',
    }, 'Clear Bounds');
    clearBoundsBtn.style.display = this.boundsFilter ? '' : 'none';
    this.Listen(clearBoundsBtn, 'click', () => this.SetBoundsFilter(null));
    this.clearBoundsBtn = clearBoundsBtn;
    rightGroup.appendChild(clearBoundsBtn);

    const zoomInBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-map-mode-btn', 'aria-label': 'Zoom in map', 'data-mj-map-zoom-in': 'true' },
      '+',
    );
    this.Listen(zoomInBtn, 'click', () => this.ZoomIn());
    rightGroup.appendChild(zoomInBtn);

    const zoomOutBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-map-mode-btn', 'aria-label': 'Zoom out map', 'data-mj-map-zoom-out': 'true' },
      '−',
    );
    this.Listen(zoomOutBtn, 'click', () => this.ZoomOut());
    rightGroup.appendChild(zoomOutBtn);

    const selectListBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-map-mode-btn', 'aria-label': 'Select map features by list', 'data-mj-map-select-list': 'true' },
      'Select by list',
    );
    this.Listen(selectListBtn, 'click', () => this.OpenFeatureListDialog(selectListBtn));
    rightGroup.appendChild(selectListBtn);

    const tableToggleBtn = CreateHtmlElement(
      doc,
      'button',
      {
        type: 'button',
        class: 'mj-a11y-table-toggle',
        'aria-pressed': String(this.isTableViewActive),
        'data-mj-table-toggle': 'true',
      },
      'View as table',
    );
    this.Listen(tableToggleBtn, 'click', () => this.ToggleTableView());
    this.mapTableToggleBtn = tableToggleBtn;
    rightGroup.appendChild(tableToggleBtn);

    toolbar.appendChild(rightGroup);
    wrap.appendChild(toolbar);

    const summaryId = NextA11yId('map-summary');
    const summaryBar = CreateHtmlElement(doc, 'div', { class: 'mj-a11y-visual-bar' });
    const summaryP = CreateHtmlElement(doc, 'p', { id: summaryId, class: 'mj-a11y-summary-text', 'data-mj-summary': 'true' }, '');
    this.mapSummaryEl = summaryP;
    summaryBar.appendChild(summaryP);
    wrap.appendChild(summaryBar);
    if (this.rootElement) {
      this.rootElement.setAttribute('aria-describedby', summaryId);
    }

    const tableHost = CreateHtmlElement(doc, 'div', { 'data-mj-map-table-host': 'true' });
    tableHost.style.display = 'none';
    this.mapTableHostEl = tableHost;
    wrap.appendChild(tableHost);

    const stage = CreateHtmlElement(doc, 'div', { class: 'mj-map-stage' });
    this.mapStageEl = stage;
    const mapHost = CreateHtmlElement(doc, 'div', {
      class: 'mj-map-container mj-map-leaflet-canvas',
      role: 'group',
      tabindex: '0',
      'aria-label': `${this.ariaLabel} viewport. Arrow keys pan, plus or minus zoom, Enter or M browses markers.`,
      'data-mj-map-canvas': 'true',
      'data-mj-map-viewport': 'true',
    });
    this.Listen(mapHost, 'keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      if (ke.key === 'Escape' && this.isDrawAreaMode) {
        ke.preventDefault();
        this.cancelAreaDraw();
        this.drawAreaBtn?.focus?.();
        this.Announce('Area selection cancelled.');
        return;
      }
      if (!this.keyboardNavigation) return;
      if (ke.target !== mapHost) return;
      if (ke.key === 'ArrowUp' || ke.key === 'ArrowDown' || ke.key === 'ArrowLeft' || ke.key === 'ArrowRight') {
        ke.preventDefault();
        const dx = ke.key === 'ArrowLeft' ? -60 : ke.key === 'ArrowRight' ? 60 : 0;
        const dy = ke.key === 'ArrowUp' ? -60 : ke.key === 'ArrowDown' ? 60 : 0;
        this.leafletMap?.panBy([dx, dy], { animate: !this.reducedMotion });
        this.Announce(`Panned map ${ke.key.replace('Arrow', '').toLowerCase()}.`);
      } else if (ke.key === '+' || ke.key === '=') {
        ke.preventDefault();
        this.ZoomIn();
      } else if (ke.key === '-' || ke.key === '_') {
        ke.preventDefault();
        this.ZoomOut();
      } else if (ke.key === 'Enter' || ke.key === 'm' || ke.key === 'M') {
        ke.preventDefault();
        const pins = Array.from((this.mapStageEl ?? mapHost).querySelectorAll<HTMLElement | SVGElement>('[data-pin-key]'));
        if (pins.length > 0) {
          SetRovingTabIndex(pins, 0);
          FocusElementWithClearance(pins[0]);
          this.Announce(`Entered marker list with ${pins.length} markers. Use arrows to browse, Enter for details, Escape to return to map viewport.`);
        }
      }
    });
    this.mapHostEl = mapHost;
    const loadingEl = CreateHtmlElement(doc, 'div', { class: 'mj-map-loading' });
    loadingEl.style.display = 'none';
    this.loadingEl = loadingEl;
    stage.appendChild(mapHost);
    stage.appendChild(loadingEl);
    wrap.appendChild(stage);

    const legend = CreateHtmlElement(doc, 'div', {
      class: 'mj-map-legend',
      'data-mj-map-legend': 'true',
    });
    const legendText = CreateHtmlElement(doc, 'span', { class: 'mj-map-legend-text' });
    const legendScale = CreateHtmlElement(doc, 'span', { class: 'mj-map-legend-scale' });
    legend.appendChild(legendText);
    legend.appendChild(legendScale);
    this.legendEl = legend;
    this.legendTextEl = legendText;
    this.legendScaleEl = legendScale;
    wrap.appendChild(legend);

    const srHost = CreateHtmlElement(doc, 'div', { 'data-mj-map-sr-host': 'true' });
    this.srTableHostEl = srHost;
    wrap.appendChild(srHost);

    content.appendChild(wrap);
  }

  private updateLegend(visibleCount: number, loadingBoundaries: boolean = false): void {
    if (!this.legendTextEl || !this.legendScaleEl) return;
    const doc = this.legendScaleEl.ownerDocument;
    this.legendScaleEl.textContent = '';

    if (this.renderMode === 'choropleth') {
      if (loadingBoundaries) {
        this.legendTextEl.textContent = `Loading region boundaries for ${visibleCount} mapped records…`;
      } else if (!this.geoResolver) {
        this.legendTextEl.textContent = `Regions mode requires geographic boundary data (${visibleCount} locations)`;
      } else {
        this.legendTextEl.textContent = `Shaded regions · ${visibleCount} mapped records`;
      }
      this.legendScaleEl.appendChild(CreateHtmlElement(doc, 'span', undefined, 'Low'));
      this.legendScaleEl.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-map-legend-bar mj-map-legend-bar--choropleth', 'aria-hidden': 'true' }));
      this.legendScaleEl.appendChild(CreateHtmlElement(doc, 'span', undefined, 'High'));
      return;
    }

    if (this.renderMode === 'heatmap') {
      this.legendTextEl.textContent = `Density heat map · ${visibleCount} records`;
      this.legendScaleEl.appendChild(CreateHtmlElement(doc, 'span', undefined, 'Sparse'));
      this.legendScaleEl.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-map-legend-bar', 'aria-hidden': 'true' }));
      this.legendScaleEl.appendChild(CreateHtmlElement(doc, 'span', undefined, 'Dense'));
      return;
    }

    if (this.renderMode === 'boundary') {
      this.legendTextEl.textContent = `Boundary polygons · ${visibleCount} records`;
      return;
    }

    this.legendTextEl.textContent = `Locations: ${visibleCount}`;
  }

  private tryRenderGeoMaps(
    doc: Document,
    host: HTMLElement,
    filteredRecords: Record<string, unknown>[],
    visiblePins: readonly MappedPin[],
  ): boolean {
    if (this.isHeadlessJsdom(doc)) return false;

    try {
      const L = this.getLeaflet();
      if (!L) {
        this.ensureLeafletAsync();
        return false;
      }

      const latField = this.config.latitudeField ?? '__mj_Latitude';
      const lngField = this.config.longitudeField ?? '__mj_Longitude';
      const engineSig = `${latField}::${lngField}::${this.boundaryField}::${this.geoResolver ? 'geo' : 'nogeo'}`;

      if (!this.geoEngine || this.geoEngineConfigSig !== engineSig) {
        this.teardownHeatmapOverlay();
        this.destroyGeoEngine();
        host.textContent = '';

        const mapCore = resolveMapCore();
        const engine = mapCore.createEngine({
          container: host as HTMLDivElement,
          center: this.initialCenter,
          zoom: this.initialZoom,
          latitudeField: latField,
          longitudeField: lngField,
          boundaryField: this.boundaryField,
          clusterMarkers: this.clusterMarkers,
          geoResolver: this.geoResolver ?? undefined,
          maxPopupRecords: this.maxPopupRecords,
          getRecordId: (record: Record<string, unknown>) => this.resolveMapRecordId(record),
          getRecordName: (record: Record<string, unknown>) => this.resolveMapRecordName(record),
          onMarkerClick: (ev: MarkerClickEvent) => {
            this.SelectPin(ev.recordId, ev.lat, ev.lng);
          },
          onRegionClick: (ev: RegionClickEvent) => {
            this.handleRegionClick(ev);
          },
          onPopupRecordClick: (recordId: string) => {
            const match = this.lastVisiblePins.find((p) => p.Key === recordId);
            this.SelectPin(recordId, match?.Lat ?? 0, match?.Lng ?? 0);
          },
          onMoveEnd: (state: MoveEndEvent) => {
            this.onMoveEndCallback?.(state);
          },
          onRenderComplete: (stats: RenderCompleteEvent) => {
            this.lastRenderStatsCount = stats.markerCount;
            if (!this.destroyed) {
              this.updateLegend(this.lastVisiblePins.length, false);
            }
          },
        });

        this.geoEngine = engine;
        this.geoEngineConfigSig = engineSig;
        this.leafletMap = (engine.getMap() as LeafletNS.Map | null) ?? null;
        this.observeContainerResize(host);
        this.scheduleInvalidateSize();
      } else {
        this.geoEngine.setClusterMarkers(this.clusterMarkers || this.renderMode === 'cluster');
      }

      this.teardownHeatmapOverlay();

      if (this.renderMode === 'heatmap') {
        // Render empty point layer via geoEngine to clear prior choropleth/markers, then draw smooth Canvas 2D Gaussian heatmap + interactive hotspots
        this.geoEngine.render([], 'point');
        this.renderContinuousCanvasHeatmap(visiblePins);
        this.fitLeafletToPins(visiblePins);
        return true;
      }

      const engineMode = this.renderMode === 'cluster' ? 'point' : this.renderMode;
      const asyncBoundaryLoad =
        engineMode === 'choropleth' && Boolean(this.geoResolver) && this.geoResolver?.Loaded !== true;
      if (asyncBoundaryLoad) {
        this.updateLegend(visiblePins.length, true);
      }

      this.geoEngine.render(filteredRecords, engineMode);
      if (this.leafletMap) {
        this.leafletMap.invalidateSize(false);
      }
      return true;
    } catch {
      this.teardownHeatmapOverlay();
      this.destroyGeoEngine();
      return false;
    }
  }

  /**
   * Renders a continuous Gaussian radial-gradient Canvas 2D density heatmap directly inside
   * Leaflet's `overlayPane` (re-projecting smoothly on zoom/pan), plus transparent interactive
   * cluster hotspots for click-to-inspect popups & `AfterMapRegionSelect`.
   */
  private renderContinuousCanvasHeatmap(pins: readonly MappedPin[]): void {
    const map = this.leafletMap;
    if (!map) return;

    const overlayPane = map.getPanes().overlayPane;
    const doc = overlayPane.ownerDocument;
    const canvas = doc.createElement('canvas');
    canvas.className = 'mj-map-heat-canvas leaflet-zoom-hide';
    canvas.setAttribute('data-mj-heatmap-canvas', 'true');
    overlayPane.appendChild(canvas);
    this.heatCanvas = canvas;

    const L = this.getLeaflet();
    if (!L) return;

    const redraw = (): void => {
      if (this.destroyed || !this.leafletMap || !this.heatCanvas) return;
      const size = this.leafletMap.getSize();
      if (size.x <= 0 || size.y <= 0) return;

      const topLeft = this.leafletMap.containerPointToLayerPoint([0, 0]);
      L.DomUtil.setPosition(this.heatCanvas, topLeft);
      this.heatCanvas.width = size.x;
      this.heatCanvas.height = size.y;
      this.heatCanvas.style.width = `${size.x}px`;
      this.heatCanvas.style.height = `${size.y}px`;

      const ctx = this.heatCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.clearRect(0, 0, size.x, size.y);
      if (pins.length === 0) return;

      const radius = HEAT_RADIUS_PX;
      // Scale individual point alpha gently so dense clusters saturate while sparse areas stay cool
      const pointAlpha = Math.max(0.18, Math.min(0.65, 3.2 / Math.sqrt(Math.max(1, pins.length))));

      for (const pin of pins) {
        const pt = this.leafletMap.latLngToContainerPoint([pin.Lat, pin.Lng]);
        if (pt.x < -radius || pt.y < -radius || pt.x > size.x + radius || pt.y > size.y + radius) {
          continue;
        }
        const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, radius);
        grad.addColorStop(0, `rgba(0, 0, 0, ${pointAlpha})`);
        grad.addColorStop(0.5, `rgba(0, 0, 0, ${pointAlpha * 0.45})`);
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      const img = ctx.getImageData(0, 0, size.x, size.y);
      const data = img.data;
      for (let i = 0; i < data.length; i += RGBA_STRIDE) {
        const a = data[i + ALPHA_CHANNEL_OFFSET]!;
        if (a < MIN_HEAT_ALPHA) {
          data[i + ALPHA_CHANNEL_OFFSET] = 0;
          continue;
        }
        const lutOffset = a * RGBA_STRIDE;
        data[i] = HEATMAP_LUT[lutOffset]!;
        data[i + 1] = HEATMAP_LUT[lutOffset + 1]!;
        data[i + 2] = HEATMAP_LUT[lutOffset + 2]!;
        data[i + 3] = HEATMAP_LUT[lutOffset + 3]!;
      }
      ctx.putImageData(img, 0, 0);
    };

    this.heatRedrawBound = redraw;
    map.on('moveend zoomend resize', redraw);

    // Transparent interactive spatial-cluster hotspots so clicking any heat peak opens cluster popup / drilldown
    const mapCore = resolveMapCore();
    const clusters = mapCore.spatialCluster(
      pins.map((p) => ({ lat: p.Lat, lng: p.Lng, record: p.Record })),
      HEAT_CLUSTER_DEGREES,
    );
    const hotspotLayer = L.layerGroup().addTo(map);
    this.heatHotspotLayer = hotspotLayer;
    for (const cl of clusters) {
      const hitRadius = Math.min(18 + cl.records.length * 3, 44);
      const hitCircle = L.circleMarker([cl.centerLat, cl.centerLng], {
        radius: hitRadius,
        stroke: false,
        fillOpacity: 0.01,
        interactive: true,
      });
      const sampleNames = cl.records
        .slice(0, this.maxPopupRecords)
        .map((r) => this.resolveMapRecordName(r))
        .join(', ');
      // Pass a DOM element with textContent instead of an HTML string so untrusted record labels cannot execute scripts in Leaflet tooltips
      const tooltipEl = CreateHtmlElement(
        doc,
        'span',
        { class: 'mj-map-heat-tooltip' },
        `${cl.records.length} record${cl.records.length === 1 ? '' : 's'}${sampleNames ? ` — ${sampleNames}` : ''}`,
      );
      hitCircle.bindTooltip(tooltipEl, { direction: 'top', sticky: true });
      hitCircle.on('click', () => {
        this.handleRegionClick({
          regionName: `Density cluster (${cl.records.length} records)`,
          groupBy: 'cluster',
          recordCount: cl.records.length,
          records: cl.records,
        });
      });
      hotspotLayer.addLayer(hitCircle);
    }

    redraw();
  }

  private teardownHeatmapOverlay(): void {
    if (this.leafletMap && this.heatRedrawBound) {
      this.leafletMap.off('moveend zoomend resize', this.heatRedrawBound);
      this.heatRedrawBound = null;
    }
    if (this.heatCanvas) {
      this.heatCanvas.remove();
      this.heatCanvas = null;
    }
    if (this.heatHotspotLayer) {
      this.heatHotspotLayer.clearLayers();
      this.heatHotspotLayer.remove();
      this.heatHotspotLayer = null;
    }
  }

  private handleRegionClick(ev: RegionClickEvent): void {
    if (this.destroyed) return;
    const before = new BeforeMapRegionSelectEventArgs(
      this,
      ev.regionName,
      ev.groupBy,
      ev.recordCount,
      ev.records,
    );
    if (!this.EmitBefore('BeforeMapRegionSelect', before)) return;
    this.EmitAfter(
      'AfterMapRegionSelect',
      new AfterMapRegionSelectEventArgs(this, ev.regionName, ev.groupBy, ev.recordCount, ev.records),
    );
    this.Announce(`Selected region ${ev.regionName} (${ev.recordCount} records).`);
  }

  private destroyGeoEngine(): void {
    if (this.geoEngine) {
      try {
        this.geoEngine.destroy();
      } catch {
        // Ignore teardown errors during container removal
      }
      this.geoEngine = null;
    }
    this.leafletMap = null;
    this.geoEngineConfigSig = '';
  }

  private scheduleInvalidateSize(): void {
    this.clearTimers();
    this.invalidateTimerA = setTimeout(() => {
      if (!this.destroyed && this.geoEngine) {
        this.geoEngine.invalidateSize();
      }
    }, INVALIDATE_DELAY_MS);
    this.invalidateTimerB = setTimeout(() => {
      if (!this.destroyed && this.geoEngine) {
        this.geoEngine.invalidateSize();
      }
    }, DOUBLE_INVALIDATE_DELAY_MS);
  }

  private clearTimers(): void {
    if (this.invalidateTimerA !== null) {
      clearTimeout(this.invalidateTimerA);
      this.invalidateTimerA = null;
    }
    if (this.invalidateTimerB !== null) {
      clearTimeout(this.invalidateTimerB);
      this.invalidateTimerB = null;
    }
  }

  private renderFallbackSvg(doc: Document, host: HTMLElement, pins: readonly MappedPin[]): void {
    this.clearDynamicListeners();
    host.textContent = '';
    this.mapStageEl?.querySelector('[data-mj-map-marker-list="true"]')?.remove();

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-map-svg',
      viewBox: `0 0 ${FALLBACK_SVG_W} ${FALLBACK_SVG_H}`,
      'aria-hidden': 'true',
      focusable: 'false',
    });

    svg.appendChild(
      CreateSvgElement(doc, 'rect', {
        x: '0',
        y: '0',
        width: String(FALLBACK_SVG_W),
        height: String(FALLBACK_SVG_H),
        class: 'mj-map-bg',
      }),
    );

    const markerList = CreateHtmlElement(doc, 'div', {
      class: 'mj-map-marker-list mj-a11y-sr-only-focusable',
      role: 'list',
      'aria-label': `${this.ariaLabel} markers`,
      'data-mj-map-marker-list': 'true',
    });

    const pinEls: HTMLElement[] = [];
    pins.forEach((pin, idx) => {
      const x = ((pin.Lng + 180) / 360) * FALLBACK_SVG_W;
      const y = ((90 - pin.Lat) / 180) * FALLBACK_SVG_H;
      svg.appendChild(
        CreateSvgElement(doc, 'circle', {
          cx: String(Number(x.toFixed(2))),
          cy: String(Number(y.toFixed(2))),
          r: this.renderMode === 'heatmap' ? '14' : '6',
          fill: 'var(--mj-display-map-pin-bg)',
          ...(this.renderMode === 'heatmap' ? { 'fill-opacity': '0.35' } : {}),
        }),
      );

      const li = CreateHtmlElement(doc, 'div', { role: 'listitem' });
      const pinBtn = CreateHtmlElement(
        doc,
        'button',
        {
          type: 'button',
          class: `mj-map-pin-btn${this.IsKeySelected(pin.Key) ? ' selected' : ''}`,
          tabindex: '-1',
          'data-pin-key': pin.Key,
          'aria-label': `${pin.Label} (${pin.Lat.toFixed(2)}, ${pin.Lng.toFixed(2)})`,
        },
        pin.Label,
      );
      this.listenDynamic(pinBtn, 'click', () => this.SelectPin(pin.Key, pin.Lat, pin.Lng));
      this.listenDynamic(pinBtn, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        if (ke.key === 'ArrowRight' || ke.key === 'ArrowDown') {
          ke.preventDefault();
          const next = (idx + 1) % pinEls.length;
          SetRovingTabIndex(pinEls, next);
          FocusElementWithClearance(pinEls[next]);
        } else if (ke.key === 'ArrowLeft' || ke.key === 'ArrowUp') {
          ke.preventDefault();
          const prev = (idx - 1 + pinEls.length) % pinEls.length;
          SetRovingTabIndex(pinEls, prev);
          FocusElementWithClearance(pinEls[prev]);
        } else if (ke.key === 'Enter') {
          ke.preventDefault();
          this.SelectPin(pin.Key, pin.Lat, pin.Lng);
          this.openMarkerPopup(doc, pin, pinBtn);
        } else if (ke.key === ' ') {
          ke.preventDefault();
          this.SelectPin(pin.Key, pin.Lat, pin.Lng);
        } else if (ke.key === 'Escape') {
          ke.preventDefault();
          for (const el of pinEls) el.setAttribute('tabindex', '-1');
          this.closeMarkerPopup(true);
          this.Announce('Exited marker mode back to map viewport.');
        }
      });
      pinEls.push(pinBtn);
      li.appendChild(pinBtn);
      markerList.appendChild(li);
    });

    host.appendChild(svg);
    if (this.mapStageEl) {
      this.mapStageEl.appendChild(markerList);
    }
  }

  private getLeaflet(): typeof LeafletNS | null {
    const globalWithL = globalThis as { L?: typeof LeafletNS };
    return globalWithL.L ?? null;
  }

  private ensureLeafletAsync(): void {
    if (this.leafletLoading || this.destroyed || typeof window === 'undefined') return;
    this.leafletLoading = true;
    void import(/* dynamic-import: browser-only library touches window at import time */ 'leaflet')
      .then((mod) => {
        const resolved = (mod as { default?: typeof LeafletNS }).default ?? (mod as unknown as typeof LeafletNS);
        const globalWithL = globalThis as { L?: typeof LeafletNS };
        if (!globalWithL.L) {
          globalWithL.L = resolved;
        }
        this.leafletLoading = false;
        if (!this.destroyed) {
          this.Refresh();
        }
      })
      .catch(() => {
        this.leafletLoading = false;
      });
  }

  private fitLeafletToPins(pins: readonly MappedPin[]): void {
    const L = this.getLeaflet();
    if (!L || !this.leafletMap || pins.length === 0) return;
    if (pins.length === 1) {
      this.leafletMap.setView([pins[0]!.Lat, pins[0]!.Lng], Math.min(10, FIT_BOUNDS_MAX_ZOOM), {
        animate: !this.reducedMotion,
      });
      return;
    }
    const bounds = L.latLngBounds(pins.map((p) => [p.Lat, p.Lng] as [number, number]));
    if (bounds.isValid()) {
      this.leafletMap.fitBounds(bounds, {
        padding: [FIT_BOUNDS_PADDING_PX, FIT_BOUNDS_PADDING_PX],
        maxZoom: FIT_BOUNDS_MAX_ZOOM,
        animate: !this.reducedMotion,
      });
    }
  }

  private applyCurrentMapBoundsFilter(): void {
    if (this.leafletMap) {
      const b = this.leafletMap.getBounds();
      this.SetBoundsFilter({
        North: b.getNorth(),
        South: b.getSouth(),
        East: b.getEast(),
        West: b.getWest(),
      });
      return;
    }
    const computed = SpatialFilterEngine.ComputeBoundingBox(
      this.lastVisiblePins.map((p) => ({ Lat: p.Lat, Lng: p.Lng })),
    );
    this.SetBoundsFilter(computed);
  }

  private observeContainerResize(host: HTMLElement): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.geoEngine) {
        this.geoEngine.invalidateSize();
        this.heatRedrawBound?.();
      }
    });
    this.resizeObserver.observe(host);
  }

  private isHeadlessJsdom(doc: Document): boolean {
    const ua = doc.defaultView?.navigator?.userAgent ?? '';
    return /jsdom/i.test(ua);
  }

  private syncSelectedPinClasses(): void {
    if (!this.mapHostEl) return;
    (this.mapStageEl ?? this.mapHostEl).querySelectorAll<HTMLElement>('[data-pin-key]').forEach((el) => {
      const key = el.getAttribute('data-pin-key') ?? '';
      el.classList.toggle('selected', this.IsKeySelected(key));
    });
  }

  private listenDynamic(target: EventTarget, type: string, listener: EventListenerOrEventListenerObject): void {
    target.addEventListener(type, listener);
    this.dynamicListeners.push({ Target: target, Type: type, Listener: listener });
  }

  private clearDynamicListeners(): void {
    while (this.dynamicListeners.length > 0) {
      const entry = this.dynamicListeners.pop()!;
      entry.Target.removeEventListener(entry.Type, entry.Listener);
    }
  }

  private resolveMapRecordId(record: Record<string, unknown>): string {
    if (this.customGetRecordId) {
      return this.customGetRecordId(record);
    }
    return ResolveRecordKey(record as DisplayRecord, this.keyField, 0);
  }

  private resolveMapRecordName(record: Record<string, unknown>): string {
    if (this.customGetRecordName) {
      return this.customGetRecordName(record);
    }
    const labelField = this.config.labelField ?? 'Name';
    return this.GetAllowedFieldText(record as DisplayRecord, labelField, this.resolveMapRecordId(record));
  }

  private extractPins(records: readonly DisplayRecord[], ignoreBounds: boolean = false): MappedPin[] {
    const latField = this.config.latitudeField ?? 'Latitude';
    const lngField = this.config.longitudeField ?? 'Longitude';
    const labelField = this.config.labelField ?? 'Name';
    if (this.GetDeniedFieldSet().has(latField.toLowerCase()) || this.GetDeniedFieldSet().has(lngField.toLowerCase())) {
      return [];
    }
    const pins: MappedPin[] = [];
    records.forEach((rec, i) => {
      const rawLat = rec[latField];
      const rawLng = rec[lngField];
      if (rawLat === null || rawLat === undefined || rawLng === null || rawLng === undefined) return;
      const lat = Number(rawLat);
      const lng = Number(rawLng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      if (lat === 0 && lng === 0) return;
      if (!ignoreBounds && this.boundsFilter && !SpatialFilterEngine.PointInBoundingBox({ Lat: lat, Lng: lng }, this.boundsFilter)) {
        return;
      }
      const key = this.customGetRecordId ? this.customGetRecordId(rec) : ResolveRecordKey(rec, this.keyField, i);
      const label = this.customGetRecordName
        ? this.customGetRecordName(rec)
        : this.GetAllowedFieldText(rec, labelField, key);
      pins.push({ Key: key, Label: label, Lat: lat, Lng: lng, Record: rec });
    });
    return pins;
  }
}
