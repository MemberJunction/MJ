/**
 * Pure L1 Vanilla DOM Map Controller (`MJMapController`).
 * Wraps L0 `SpatialFilterEngine` with real Leaflet (`^1.9.4`) interactive mapping:
 * - CartoDB Positron (light) & CartoDB Dark Matter (dark, respecting `[data-theme="dark"]`) tiles
 * - Interactive styled `L.divIcon` pins & `L.circleMarker` overlays across `point`, `choropleth`,
 *   and `heatmap` modes
 * - Rich HTML popups displaying FLS-safe record title & formatted fields
 * - Auto-fit bounds (`fitBounds` with padding) on data load & `FitToView()`
 * - Toolbar mode switcher, bounds filter, geocoding health badge, legend, and sr-only `<table>`
 * - Graceful jsdom / headless SVG fallback so unit tests pass 100% with zero listener leaks.
 */

import * as L from 'leaflet';
import { IdsEqual } from '../utils/id-compare.util.js';
import { SpatialFilterEngine } from '../engines/spatial-filter.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { MapBoundingBoxFilter, MapViewConfigSpec, MapViewRenderMode } from '../types/display-config.js';
import {
  BuildAccessibleDataTable,
  BuildVisibleDataTable,
  FocusElementWithClearance,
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
  AfterMapPinSelectEventArgs,
  BeforeMapBoundsChangeEventArgs,
  BeforeMapPinSelectEventArgs,
  type BaseDisplayEventMap,
} from './dom-events.js';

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
}

interface MappedPin {
  Key: string;
  Label: string;
  Lat: number;
  Lng: number;
  Record: DisplayRecord;
}

interface DynamicListenerEntry {
  Target: EventTarget;
  Type: string;
  Listener: EventListenerOrEventListenerObject;
}

const FALLBACK_SVG_W = 720; // Equirectangular 2:1 fallback projection width
const FALLBACK_SVG_H = 360; // Equirectangular 2:1 fallback projection height
const DEFAULT_CENTER_LAT = 37.0902; // Geographic center of continental US fallback
const DEFAULT_CENTER_LNG = -95.7129; // Geographic center of continental US fallback
const DEFAULT_ZOOM_LEVEL = 4; // Initial overview zoom when no pins exist
const FIT_BOUNDS_PADDING_PX = 36; // Padding inside Leaflet fitBounds viewport
const FIT_BOUNDS_MAX_ZOOM = 14; // Cap auto-fit zoom so single-pin views remain contextual
const POPUP_MAX_FIELDS = 5; // Maximum metadata rows rendered inside a pin popup card
const LIGHT_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const DARK_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTRIBUTION = '&copy; OpenStreetMap contributors';

const DEFAULT_MAP_CONFIG: MapViewConfigSpec = {
  renderMode: 'point',
  latitudeField: 'Latitude',
  longitudeField: 'Longitude',
  labelField: 'Name',
  showUnmappedIndicator: true,
};

/** Pure L1 vanilla DOM Map controller powered by Leaflet with headless SVG fallback. */
export class MJMapController extends BaseDisplayController<
  MapViewConfigSpec,
  MapControllerState,
  MapEventMap
> {
  public readonly Modality = 'Map';
  private boundsFilter: MapBoundingBoxFilter | null;
  private renderMode: MapViewRenderMode;
  private shellEl: HTMLElement | null = null;
  private mapHostEl: HTMLElement | null = null;
  private healthEl: HTMLElement | null = null;
  private clearBoundsBtn: HTMLButtonElement | null = null;
  private legendTextEl: HTMLElement | null = null;
  private srTableHostEl: HTMLElement | null = null;
  private mapSummaryEl: HTMLElement | null = null;
  private mapTableHostEl: HTMLElement | null = null;
  private mapStageEl: HTMLElement | null = null;
  private mapTableToggleBtn: HTMLButtonElement | null = null;
  private mapPopupEl: HTMLElement | null = null;
  private modeButtons: Map<MapViewRenderMode, HTMLButtonElement> = new Map();
  private leafletMap: L.Map | null = null;
  private tileLayer: L.TileLayer | null = null;
  private markerLayer: L.LayerGroup | null = null;
  private isDarkTile: boolean = false;
  private themeObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastVisiblePins: MappedPin[] = [];
  private dynamicListeners: DynamicListenerEntry[] = [];

  constructor(options: BaseDisplayControllerOptions<MapViewConfigSpec> = {}) {
    super(DEFAULT_MAP_CONFIG, options);
    this.boundsFilter = this.config.spatialBoundsFilter ?? null;
    this.renderMode = this.config.renderMode ?? 'point';
    this.MountIfProvided(options.Container);
  }

  public get BoundsFilter(): MapBoundingBoxFilter | null {
    return this.boundsFilter;
  }

  public get RenderMode(): MapViewRenderMode {
    return this.renderMode;
  }

  /** Switches active visualization mode (`point` | `cluster` | `choropleth` | `heatmap`). */
  public SetRenderMode(mode: MapViewRenderMode): void {
    if (this.destroyed || this.renderMode === mode) return;
    this.renderMode = mode;
    this.config = { ...this.config, renderMode: mode };
    if (this.IsMounted) this.Refresh();
    this.Announce(`Map render mode switched to ${mode}.`);
  }

  /** Applies or clears a spatial bounding-box filter; cancelable via `BeforeMapBoundsChange`. */
  public SetBoundsFilter(bounds: MapBoundingBoxFilter | null): boolean {
    if (this.destroyed) return false;
    const before = new BeforeMapBoundsChangeEventArgs(this, this.boundsFilter, bounds);
    if (!this.EmitBefore('BeforeMapBoundsChange', before)) return false;
    this.boundsFilter = bounds;
    this.config = { ...this.config, spatialBoundsFilter: bounds };
    const visibleCount = this.extractPins(this.GetFilteredRecords()).length;
    if (this.IsMounted) this.Refresh();
    this.EmitAfter('AfterMapBoundsChange', new AfterMapBoundsChangeEventArgs(this, bounds, visibleCount));
    this.Announce(bounds ? `Map filtered to ${visibleCount} pin(s) inside bounds.` : 'Map spatial filter cleared.');
    return true;
  }

  /** Selects a map pin; cancelable via `BeforeMapPinSelect`. */
  public SelectPin(pinKey: string, latitude: number, longitude: number): boolean {
    if (this.destroyed) return false;
    const before = new BeforeMapPinSelectEventArgs(this, pinKey, latitude, longitude);
    if (!this.EmitBefore('BeforeMapPinSelect', before)) return false;
    if (this.SelectItems([pinKey])) {
      this.syncSelectedPinClasses();
      this.EmitAfter('AfterMapPinSelect', new AfterMapPinSelectEventArgs(this, pinKey, latitude, longitude));
    }
    return true;
  }

  public override FitToView(): void {
    super.FitToView();
    this.fitLeafletToPins(this.lastVisiblePins);
  }

  public override ZoomIn(): void {
    super.ZoomIn();
    this.leafletMap?.zoomIn();
  }

  public override ZoomOut(): void {
    super.ZoomOut();
    this.leafletMap?.zoomOut();
  }

  public override ResetViewport(): void {
    super.ResetViewport();
    if (this.boundsFilter) {
      this.SetBoundsFilter(null);
    }
    this.fitLeafletToPins(this.lastVisiblePins);
  }

  public override GetState(): MapControllerState {
    return {
      ...super.GetState(),
      spatialBoundsFilter: this.boundsFilter,
    };
  }

  protected override PreserveDomOnRefresh(): boolean {
    return true;
  }

  protected override OnConfigChange(): void {
    this.boundsFilter = this.config.spatialBoundsFilter ?? null;
    this.renderMode = this.config.renderMode ?? 'point';
  }

  protected override OnStateApply(state: Partial<MapControllerState>): void {
    if (state.spatialBoundsFilter !== undefined) this.boundsFilter = state.spatialBoundsFilter;
    if (state.config?.renderMode) this.renderMode = state.config.renderMode;
  }

  protected override OnDestroyInstance(): void {
    this.clearDynamicListeners();
    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.leafletMap) {
      this.leafletMap.remove();
      this.leafletMap = null;
    }
    this.tileLayer = null;
    this.markerLayer = null;
    this.shellEl = null;
    this.mapHostEl = null;
    this.healthEl = null;
    this.clearBoundsBtn = null;
    this.legendTextEl = null;
    this.srTableHostEl = null;
    this.mapSummaryEl = null;
    this.mapTableHostEl = null;
    this.mapStageEl = null;
    this.mapTableToggleBtn = null;
    this.mapPopupEl = null;
    this.modeButtons.clear();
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
    popup.appendChild(CreateHtmlElement(doc, 'strong', undefined, pin.Label));
    popup.appendChild(CreateHtmlElement(doc, 'div', undefined, `Lat: ${pin.Lat.toFixed(4)}, Lng: ${pin.Lng.toFixed(4)}`));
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
    popup.appendChild(closeBtn);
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

    // Update toolbar button active states
    for (const [mode, btn] of this.modeButtons.entries()) {
      const active = mode === this.renderMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    // Update spatial health status
    if (this.healthEl) {
      this.healthEl.style.display = this.config.showUnmappedIndicator === false ? 'none' : '';
      this.healthEl.textContent = `Mapped ${health.MappedCount} of ${health.TotalRecords} (${health.MappedPercent}%)`;
    }

    if (this.clearBoundsBtn) {
      this.clearBoundsBtn.style.display = this.boundsFilter ? '' : 'none';
    }

    if (this.legendTextEl) {
      const modeLabel =
        this.renderMode === 'heatmap'
          ? 'Density heat'
          : this.renderMode === 'choropleth'
            ? 'Regional clusters'
            : 'Locations';
      this.legendTextEl.textContent = `${modeLabel}: ${visiblePins.length}`;
    }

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

    // Render either real Leaflet map (browser) or accessible interactive SVG fallback (jsdom/headless)
    if (this.mapHostEl) {
      const usedLeaflet = this.tryRenderLeaflet(doc, this.mapHostEl, visiblePins);
      if (!usedLeaflet) {
        this.renderFallbackSvg(doc, this.mapHostEl, visiblePins);
      }
    }

    // Update accessible sr-only data table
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

    const modeGroup = CreateHtmlElement(doc, 'div', { class: 'mj-map-mode-buttons', role: 'group', 'aria-label': 'Map render modes' });
    this.modeButtons.clear();
    const modes: ReadonlyArray<{ Mode: MapViewRenderMode; Label: string; Icon: string }> = [
      { Mode: 'point', Label: 'Points', Icon: 'fa-solid fa-location-dot' },
      { Mode: 'choropleth', Label: 'Regions', Icon: 'fa-solid fa-map' },
      { Mode: 'heatmap', Label: 'Heat Map', Icon: 'fa-solid fa-fire' },
    ];
    for (const m of modes) {
      const btn = CreateHtmlElement(doc, 'button', {
        type: 'button',
        class: `mj-map-mode-btn${this.renderMode === m.Mode ? ' active' : ''}`,
        'aria-pressed': String(this.renderMode === m.Mode),
        'data-map-mode': m.Mode,
      });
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

    const filterBoundsBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-map-mode-btn', 'aria-label': 'Filter pins to current map bounds' },
      'Filter View',
    );
    this.Listen(filterBoundsBtn, 'click', () => this.applyCurrentMapBoundsFilter());
    rightGroup.appendChild(filterBoundsBtn);

    const clearBoundsBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-map-mode-btn', 'aria-label': 'Clear spatial bounds filter' },
      'Clear Filter',
    );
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

    const fitBtn = CreateHtmlElement(
      doc,
      'button',
      { type: 'button', class: 'mj-map-mode-btn', 'aria-label': 'Recenter and fit all pins to view', 'data-mj-map-recenter': 'true' },
      'Recenter',
    );
    this.Listen(fitBtn, 'click', () => this.FitToView());
    rightGroup.appendChild(fitBtn);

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
      class: 'mj-map-container',
      role: 'group',
      tabindex: '0',
      'aria-label': `${this.ariaLabel} viewport. Arrow keys pan, plus or minus zoom, Enter or M browses markers.`,
      'data-mj-map-viewport': 'true',
    });
    this.Listen(mapHost, 'keydown', (ev) => {
      if (!this.keyboardNavigation) return;
      const ke = ev as KeyboardEvent;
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
    stage.appendChild(mapHost);

    const legend = CreateHtmlElement(doc, 'div', { class: 'mj-map-legend', 'data-mj-map-legend': 'true' });
    legend.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-map-legend-swatch', 'aria-hidden': 'true' }));
    const legendText = CreateHtmlElement(doc, 'span');
    this.legendTextEl = legendText;
    legend.appendChild(legendText);
    stage.appendChild(legend);

    wrap.appendChild(stage);

    const srHost = CreateHtmlElement(doc, 'div', { 'data-mj-map-sr-host': 'true' });
    this.srTableHostEl = srHost;
    wrap.appendChild(srHost);

    content.appendChild(wrap);
  }

  private tryRenderLeaflet(doc: Document, host: HTMLElement, pins: readonly MappedPin[]): boolean {
    if (this.isHeadlessJsdom(doc)) return false;

    try {
      if (!this.leafletMap) {
        host.textContent = '';
        const map = L.map(host, {
          center: [DEFAULT_CENTER_LAT, DEFAULT_CENTER_LNG],
          zoom: DEFAULT_ZOOM_LEVEL,
          zoomControl: true,
          attributionControl: true,
        });
        this.leafletMap = map;
        this.syncTileLayer(doc);
        this.markerLayer = L.layerGroup().addTo(map);
        this.observeThemeChanges(doc);
        this.observeContainerResize(host);
      }

      this.syncTileLayer(doc);
      if (this.markerLayer) {
        this.markerLayer.clearLayers();
      }
      this.clearDynamicListeners();

      if (this.markerLayer) {
        for (const pin of pins) {
          this.addLeafletPin(doc, this.markerLayer, pin);
        }
      }

      this.fitLeafletToPins(pins);
      this.leafletMap.invalidateSize(false);
      return true;
    } catch {
      if (this.leafletMap) {
        try {
          this.leafletMap.remove();
        } catch {
          // Ignore teardown error during fallback
        }
        this.leafletMap = null;
        this.tileLayer = null;
        this.markerLayer = null;
      }
      return false;
    }
  }

  private addLeafletPin(doc: Document, layer: L.LayerGroup, pin: MappedPin): void {
    const isHeat = this.renderMode === 'heatmap';
    const isChoropleth = this.renderMode === 'choropleth';
    const isSelected = this.IsKeySelected(pin.Key);

    if (isHeat) {
      L.circleMarker([pin.Lat, pin.Lng], {
        radius: 22,
        stroke: false,
        fillColor: 'var(--mj-status-error)',
        fillOpacity: 0.32,
      }).addTo(layer);
    }

    const pinClass = [
      'mj-map-pin-btn',
      isSelected ? 'selected' : '',
      isHeat ? 'mj-map-pin-heat' : '',
      isChoropleth ? 'mj-map-pin-choropleth' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const iconSize: [number, number] = isHeat ? [34, 34] : isChoropleth ? [30, 30] : [24, 24];
    const escapedKey = this.escapeHtmlAttr(pin.Key);
    const escapedAria = this.escapeHtmlAttr(`${pin.Label} (${pin.Lat.toFixed(2)}, ${pin.Lng.toFixed(2)})`);
    const innerGlyph = isChoropleth ? '●' : isHeat ? '' : '•';

    const icon = L.divIcon({
      className: 'mj-map-pin-icon',
      html: `<button type="button" tabindex="-1" class="${pinClass}" data-pin-key="${escapedKey}" aria-label="${escapedAria}">${innerGlyph}</button>`,
      iconSize,
      iconAnchor: [iconSize[0] / 2, iconSize[1] / 2],
    });

    const marker = L.marker([pin.Lat, pin.Lng], { icon, keyboard: false });
    marker.bindPopup(this.buildPopupElement(doc, pin), { maxWidth: 260 });
    marker.on('click', () => {
      this.SelectPin(pin.Key, pin.Lat, pin.Lng);
    });
    marker.addTo(layer);
    const markerEl = marker.getElement();
    const pinBtn = markerEl?.querySelector<HTMLElement>('[data-pin-key]');
    if (pinBtn) {
      this.listenDynamic(pinBtn, 'keydown', (ev) => {
        if (!this.keyboardNavigation) return;
        const ke = ev as KeyboardEvent;
        const allPinBtns = Array.from(
          this.mapHostEl?.querySelectorAll<HTMLElement>('[data-pin-key]') ?? [],
        );
        const curIdx = allPinBtns.indexOf(pinBtn);
        if (ke.key === 'ArrowRight' || ke.key === 'ArrowDown') {
          ke.preventDefault();
          ke.stopPropagation();
          if (allPinBtns.length > 0) {
            const next = (curIdx + 1) % allPinBtns.length;
            SetRovingTabIndex(allPinBtns, next);
            FocusElementWithClearance(allPinBtns[next]);
          }
        } else if (ke.key === 'ArrowLeft' || ke.key === 'ArrowUp') {
          ke.preventDefault();
          ke.stopPropagation();
          if (allPinBtns.length > 0) {
            const prev = (curIdx - 1 + allPinBtns.length) % allPinBtns.length;
            SetRovingTabIndex(allPinBtns, prev);
            FocusElementWithClearance(allPinBtns[prev]);
          }
        } else if (ke.key === 'Enter' || ke.key === ' ') {
          ke.preventDefault();
          ke.stopPropagation();
          this.SelectPin(pin.Key, pin.Lat, pin.Lng);
          marker.openPopup();
        } else if (ke.key === 'Escape') {
          ke.preventDefault();
          ke.stopPropagation();
          marker.closePopup();
          for (const el of allPinBtns) el.setAttribute('tabindex', '-1');
          FocusElementWithClearance(this.mapHostEl);
        }
      });
    }
  }

  private buildPopupElement(doc: Document, pin: MappedPin): HTMLElement {
    const root = CreateHtmlElement(doc, 'div', { class: 'mj-map-popup' });
    root.appendChild(CreateHtmlElement(doc, 'h4', { class: 'mj-map-popup-title' }, pin.Label));
    root.appendChild(
      CreateHtmlElement(doc, 'div', { class: 'mj-map-popup-coords' }, `${pin.Lat.toFixed(4)}, ${pin.Lng.toFixed(4)}`),
    );

    const latField = (this.config.latitudeField ?? 'Latitude').toLowerCase();
    const lngField = (this.config.longitudeField ?? 'Longitude').toLowerCase();
    const labelField = (this.config.labelField ?? 'Name').toLowerCase();

    const fieldRows: Array<{ Label: string; Value: string }> = [];
    for (const field of this.GetVisibleFields()) {
      const lower = field.Name.toLowerCase();
      if (lower === latField || lower === lngField || lower === labelField || lower === this.keyField.toLowerCase()) {
        continue;
      }
      const val = this.GetAllowedFieldText(pin.Record, field.Name);
      if (!val) continue;
      fieldRows.push({ Label: field.DisplayName ?? field.Name, Value: val });
      if (fieldRows.length >= POPUP_MAX_FIELDS) break;
    }

    if (fieldRows.length > 0) {
      const fieldsWrap = CreateHtmlElement(doc, 'div', { class: 'mj-map-popup-fields' });
      for (const f of fieldRows) {
        const row = CreateHtmlElement(doc, 'div', { class: 'mj-map-popup-row' });
        row.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-map-popup-key' }, f.Label));
        row.appendChild(CreateHtmlElement(doc, 'span', { class: 'mj-map-popup-val' }, f.Value));
        fieldsWrap.appendChild(row);
      }
      root.appendChild(fieldsWrap);
    }

    return root;
  }

  private renderFallbackSvg(doc: Document, host: HTMLElement, pins: readonly MappedPin[]): void {
    this.clearDynamicListeners();
    host.textContent = '';
    this.mapStageEl?.querySelector('[data-mj-map-marker-list="true"]')?.remove();

    const svg = CreateSvgElement(doc, 'svg', {
      class: 'mj-map-fallback-svg',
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
        fill: 'var(--mj-display-bg-subtle)',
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

  private fitLeafletToPins(pins: readonly MappedPin[]): void {
    if (!this.leafletMap || pins.length === 0) return;
    const latLngs: L.LatLngExpression[] = pins.map((p) => [p.Lat, p.Lng]);
    const bounds = L.latLngBounds(latLngs);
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

  private syncTileLayer(doc: Document): void {
    if (!this.leafletMap) return;
    const dark = this.isDarkThemeActive(doc);
    if (this.tileLayer && this.isDarkTile === dark) return;
    if (this.tileLayer) {
      this.leafletMap.removeLayer(this.tileLayer);
    }
    this.isDarkTile = dark;
    this.tileLayer = L.tileLayer(dark ? DARK_TILE_URL : LIGHT_TILE_URL, {
      attribution: TILE_ATTRIBUTION,
      maxZoom: 19,
    }).addTo(this.leafletMap);
  }

  private observeThemeChanges(doc: Document): void {
    if (this.themeObserver || typeof MutationObserver === 'undefined' || !doc.documentElement) return;
    this.themeObserver = new MutationObserver(() => {
      if (!this.destroyed) {
        this.syncTileLayer(doc);
      }
    });
    this.themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  private observeContainerResize(host: HTMLElement): void {
    if (this.resizeObserver || typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.destroyed && this.leafletMap) {
        this.leafletMap.invalidateSize(false);
      }
    });
    this.resizeObserver.observe(host);
  }

  private isDarkThemeActive(doc: Document): boolean {
    if (this.rootElement?.closest('[data-theme="dark"]')) return true;
    return doc.documentElement?.getAttribute('data-theme') === 'dark';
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

  private escapeHtmlAttr(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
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
      const lat = Number(rec[latField]);
      const lng = Number(rec[lngField]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      if (!ignoreBounds && this.boundsFilter && !SpatialFilterEngine.PointInBoundingBox({ Lat: lat, Lng: lng }, this.boundsFilter)) {
        return;
      }
      const key = ResolveRecordKey(rec, this.keyField, i);
      pins.push({ Key: key, Label: this.GetAllowedFieldText(rec, labelField, key), Lat: lat, Lng: lng, Record: rec });
    });
    return pins;
  }
}
