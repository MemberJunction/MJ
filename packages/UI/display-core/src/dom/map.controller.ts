/**
 * Pure L1 Vanilla DOM Map Controller (`MJMapController`).
 * Wraps L0 `SpatialFilterEngine` rendering a zero-dependency equirectangular SVG map
 * with point/cluster/choropleth/heatmap modes, bounding-box filtering, geocoding health summary,
 * cancelable pin/bounds events, and mandatory screen-reader `<table>` fallback.
 */

import { SpatialFilterEngine } from '../engines/spatial-filter.engine.js';
import type { DisplayRecord } from '../types/dataset-schema.js';
import type { MapBoundingBoxFilter, MapViewConfigSpec } from '../types/display-config.js';
import {
  BuildAccessibleDataTable,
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

const MAP_WIDTH = 720; // Equirectangular 2:1 projection width
const MAP_HEIGHT = 360; // Equirectangular 2:1 projection height

const DEFAULT_MAP_CONFIG: MapViewConfigSpec = {
  renderMode: 'point',
  latitudeField: 'Latitude',
  longitudeField: 'Longitude',
  labelField: 'Name',
  showUnmappedIndicator: true,
};

/** Pure L1 vanilla DOM Map controller. */
export class MJMapController extends BaseDisplayController<
  MapViewConfigSpec,
  MapControllerState,
  MapEventMap
> {
  public readonly Modality = 'Map';
  private boundsFilter: MapBoundingBoxFilter | null;

  constructor(options: BaseDisplayControllerOptions<MapViewConfigSpec> = {}) {
    super(DEFAULT_MAP_CONFIG, options);
    this.boundsFilter = this.config.spatialBoundsFilter ?? null;
    this.MountIfProvided(options.Container);
  }

  public get BoundsFilter(): MapBoundingBoxFilter | null {
    return this.boundsFilter;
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
      this.EmitAfter('AfterMapPinSelect', new AfterMapPinSelectEventArgs(this, pinKey, latitude, longitude));
    }
    return true;
  }

  public override GetState(): MapControllerState {
    return {
      ...super.GetState(),
      spatialBoundsFilter: this.boundsFilter,
    };
  }

  protected override OnConfigChange(): void {
    this.boundsFilter = this.config.spatialBoundsFilter ?? null;
  }

  protected override OnStateApply(state: Partial<MapControllerState>): void {
    if (state.spatialBoundsFilter !== undefined) this.boundsFilter = state.spatialBoundsFilter;
  }

  protected RenderContent(doc: Document, content: HTMLElement, records: readonly DisplayRecord[]): void {
    const allPins = this.extractPins(records, true);
    const visiblePins = this.boundsFilter
      ? allPins.filter((p) => SpatialFilterEngine.PointInBoundingBox({ Lat: p.Lat, Lng: p.Lng }, this.boundsFilter!))
      : allPins;
    const health = SpatialFilterEngine.ComputeSpatialHealth(records.length, allPins.length);

    const wrap = CreateHtmlElement(doc, 'div', {
      'data-mj-map': 'true',
      'data-render-mode': this.config.renderMode ?? 'point',
    });

    if (this.config.showUnmappedIndicator) {
      wrap.appendChild(CreateHtmlElement(doc, 'div', {
        role: 'status',
        'data-mj-map-health': 'true',
      }, `Mapped ${health.MappedCount} of ${health.TotalRecords} (${health.MappedPercent}%)`));
    }

    const svg = CreateSvgElement(doc, 'svg', {
      viewBox: `0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`,
      role: 'img',
      'aria-label': `${this.ariaLabel} (${visiblePins.length} pins)`,
    });
    svg.appendChild(CreateSvgElement(doc, 'rect', {
      x: '0',
      y: '0',
      width: String(MAP_WIDTH),
      height: String(MAP_HEIGHT),
      fill: 'var(--mj-display-bg-subtle)',
    }));

    for (const pin of visiblePins) {
      const x = ((pin.Lng + 180) / 360) * MAP_WIDTH;
      const y = ((90 - pin.Lat) / 180) * MAP_HEIGHT;
      const circle = CreateSvgElement(doc, 'circle', {
        cx: String(Number(x.toFixed(2))),
        cy: String(Number(y.toFixed(2))),
        r: this.config.renderMode === 'heatmap' ? '14' : '6',
        fill: 'var(--mj-display-map-pin-bg)',
        ...(this.config.renderMode === 'heatmap' ? { 'fill-opacity': '0.35' } : {}),
        'data-pin-key': pin.Key,
        tabindex: '0',
        role: 'button',
        'aria-label': `${pin.Label} (${pin.Lat.toFixed(2)}, ${pin.Lng.toFixed(2)})`,
      });
      this.Listen(circle, 'click', () => this.SelectPin(pin.Key, pin.Lat, pin.Lng));
      this.Listen(circle, 'keydown', (ev) => {
        const key = (ev as KeyboardEvent).key;
        if (key === 'Enter' || key === ' ') {
          ev.preventDefault();
          this.SelectPin(pin.Key, pin.Lat, pin.Lng);
        }
      });
      svg.appendChild(circle);
    }

    wrap.appendChild(svg);
    wrap.appendChild(
      BuildAccessibleDataTable(
        doc,
        `${this.ariaLabel} coordinates`,
        ['Label', 'Latitude', 'Longitude'],
        visiblePins.map((p) => [p.Label, p.Lat.toFixed(4), p.Lng.toFixed(4)]),
      ),
    );
    content.appendChild(wrap);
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
