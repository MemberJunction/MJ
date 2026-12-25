import { ChangeDetectorRef, Component, EventEmitter, inject, Input, Output, ViewEncapsulation } from '@angular/core';
import {
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  ResolveMapLatitudeField,
  ResolveMapLongitudeField,
} from '@memberjunction/core';
import { MapDisplayState, MapRenderMode } from '@memberjunction/ng-map-view';
import { MapViewConfigSpec, MapViewRenderMode } from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';

/**
 * Persisted configuration for the Map view type, extending the shared {@link MapViewConfigSpec}
 * with typed `<mj-map-view>` display state and backward-compatible `boundary` render mode.
 */
export interface MapViewConfig extends Omit<MapViewConfigSpec, 'renderMode' | 'displayState'> {
  renderMode?: MapViewRenderMode | MapRenderMode; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  displayState?: MapDisplayState; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

interface MapPropDropdownOption {
  Value: string;
  Label: string;
}

const MAP_RENDER_MODE_OPTIONS: readonly MapPropDropdownOption[] = [
  { Value: 'point', Label: 'Points' },
  { Value: 'cluster', Label: 'Cluster' },
  { Value: 'choropleth', Label: 'Choropleth' },
  { Value: 'heatmap', Label: 'Heatmap' },
];

/** Default initial map zoom level when `displayState.ZoomLevel` is unset. */
const DEFAULT_MAP_ZOOM_LEVEL = 2; // World overview fallback matching MapViewRendererComponent
/** Minimum valid map tile zoom level. */
const MIN_MAP_ZOOM_LEVEL = 1; // Leaflet minimum zoom bound
/** Maximum valid map tile zoom level. */
const MAX_MAP_ZOOM_LEVEL = 18; // Standard OSM/Leaflet street-level zoom ceiling

/**
 * Returns true when a field is an internal audit column that should not appear in user field pickers,
 * while permitting built-in geocoding columns (`__mj_Latitude`, `__mj_Longitude`).
 */
function isNonGeoSystemField(fieldName: string): boolean {
  const lower = fieldName.toLowerCase();
  if (!lower.startsWith('__mj_')) {
    return false;
  }
  return lower !== '__mj_latitude' && lower !== '__mj_longitude';
}

/**
 * Configuration property sheet for {@link MapViewType} (`IViewPropSheet<MapViewConfig>`).
 * Exposes render mode (`point | cluster | choropleth | heatmap`), coordinate field overrides,
 * pin label / color-by / region / metric fields, default zoom level, marker clustering, and
 * unmapped record health indicator toggle.
 */
@Component({
  standalone: false,
  selector: 'mj-map-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="map-prop-sheet" data-testid="map-prop-sheet">
      <div class="map-prop-grid">
        <div class="map-prop-row">
          <span class="map-prop-label">Render Mode</span>
          <mj-dropdown
            AriaLabel="Render Mode"
            data-testid="map-render-mode-select"
            [Data]="RenderModeOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [ngModel]="RenderMode"
            (ValueChange)="OnRenderModeChange($event)">
          </mj-dropdown>
        </div>

        <div class="map-prop-row">
          <span class="map-prop-label">Color By</span>
          <mj-dropdown
            AriaLabel="Color By"
            data-testid="map-colorby-select"
            [Data]="OptionalCategoricalFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="ColorByField"
            (ValueChange)="OnOptionalFieldChange('colorByField', $event)">
          </mj-dropdown>
        </div>

        <div class="map-prop-row">
          <span class="map-prop-label">Pin Label Field</span>
          <mj-dropdown
            AriaLabel="Pin Label Field"
            data-testid="map-label-field-select"
            [Data]="OptionalAllFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="LabelField"
            (ValueChange)="OnOptionalFieldChange('labelField', $event)">
          </mj-dropdown>
        </div>

        <div class="map-prop-row">
          <span class="map-prop-label">Latitude Field</span>
          <mj-dropdown
            AriaLabel="Latitude Field"
            data-testid="map-latitude-field-select"
            [Data]="OptionalCoordinateFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="LatitudeField"
            (ValueChange)="OnOptionalFieldChange('latitudeField', $event)">
          </mj-dropdown>
        </div>

        <div class="map-prop-row">
          <span class="map-prop-label">Longitude Field</span>
          <mj-dropdown
            AriaLabel="Longitude Field"
            data-testid="map-longitude-field-select"
            [Data]="OptionalCoordinateFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="LongitudeField"
            (ValueChange)="OnOptionalFieldChange('longitudeField', $event)">
          </mj-dropdown>
        </div>

        @if (RenderMode === 'choropleth') {
          <div class="map-prop-row">
            <span class="map-prop-label">Region Field</span>
            <mj-dropdown
              AriaLabel="Region Field"
              data-testid="map-region-field-select"
              [Data]="OptionalStringFieldOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="RegionField"
              (ValueChange)="OnOptionalFieldChange('regionField', $event)">
            </mj-dropdown>
          </div>
        }

        @if (RenderMode === 'choropleth' || RenderMode === 'heatmap') {
          <div class="map-prop-row">
            <span class="map-prop-label">Weight / Metric Field</span>
            <mj-dropdown
              AriaLabel="Weight / Metric Field"
              data-testid="map-metric-field-select"
              [Data]="OptionalNumericFieldOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="MetricField"
              (ValueChange)="OnOptionalFieldChange('metricField', $event)">
            </mj-dropdown>
          </div>
        }

        <div class="map-prop-row map-prop-row--compact">
          <label class="map-prop-label" for="map-default-zoom">Default Zoom</label>
          <input
            id="map-default-zoom"
            data-testid="map-default-zoom-input"
            type="number"
            class="map-prop-input"
            min="1"
            max="18"
            [ngModel]="DefaultZoom"
            (ngModelChange)="OnDefaultZoomChange($event)" />
        </div>
      </div>

      <div class="map-prop-toggles">
        <label class="map-prop-toggle" data-testid="map-cluster-toggle">
          <mj-switch
            [ngModel]="ClusterEnabled"
            (ngModelChange)="OnClusterEnabledChange($event)">
          </mj-switch>
          <span>Cluster Markers</span>
        </label>

        <label class="map-prop-toggle" data-testid="map-unmapped-toggle">
          <mj-switch
            [ngModel]="ShowUnmappedIndicator"
            (ngModelChange)="Patch({ showUnmappedIndicator: $event })">
          </mj-switch>
          <span>Show Unmapped Health Pill</span>
        </label>
      </div>
    </div>
  `,
  styles: [`
    .map-prop-sheet {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 12px;
      background: var(--mj-bg-surface);
    }
    .map-prop-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
    }
    .map-prop-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 175px;
    }
    .map-prop-row--compact {
      min-width: 110px;
      max-width: 140px;
    }
    .map-prop-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
    }
    .map-prop-input {
      height: 32px;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 13px;
    }
    .map-prop-input:focus {
      outline: none;
      border-color: var(--mj-border-focus);
    }
    .map-prop-toggles {
      display: flex;
      flex-wrap: wrap;
      gap: 18px;
      padding-top: 8px;
      border-top: 1px solid var(--mj-border-subtle);
    }
    .map-prop-toggle {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: var(--mj-text-primary);
      cursor: pointer;
    }
  `],
})
export class MapViewPropSheetComponent implements IViewPropSheet<MapViewConfig> {
  private readonly cdr = inject(ChangeDetectorRef);
  private _entity: EntityInfo | null = null;

  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.rebuildFieldOptions();
    this.cdr.markForCheck();
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input() config: MapViewConfig = {};

  @Output() configChange = new EventEmitter<MapViewConfig>();

  public readonly RenderModeOptions = MAP_RENDER_MODE_OPTIONS;

  public OptionalAllFieldOptions: MapPropDropdownOption[] = [];
  public OptionalCategoricalFieldOptions: MapPropDropdownOption[] = [];
  public OptionalStringFieldOptions: MapPropDropdownOption[] = [];
  public OptionalNumericFieldOptions: MapPropDropdownOption[] = [];
  public OptionalCoordinateFieldOptions: MapPropDropdownOption[] = [];

  public get RenderMode(): MapViewRenderMode {
    const raw = this.config?.renderMode;
    if (raw === 'point' || raw === 'cluster' || raw === 'choropleth' || raw === 'heatmap') {
      return raw;
    }
    return this.config?.clusterEnabled ? 'cluster' : 'point';
  }

  public get ColorByField(): string {
    return this.config?.colorByField ?? '';
  }

  public get LabelField(): string {
    return this.config?.labelField ?? '';
  }

  public get LatitudeField(): string {
    if (this.config?.latitudeField) {
      return this.config.latitudeField;
    }
    const resolved = this._entity ? ResolveMapLatitudeField(this._entity, '__mj_Latitude') : '';
    return this.hasField(resolved) ? resolved : '';
  }

  public get LongitudeField(): string {
    if (this.config?.longitudeField) {
      return this.config.longitudeField;
    }
    const resolved = this._entity ? ResolveMapLongitudeField(this._entity, '__mj_Longitude') : '';
    return this.hasField(resolved) ? resolved : '';
  }

  public get RegionField(): string {
    return this.config?.regionField ?? '';
  }

  public get MetricField(): string {
    return this.config?.metricField ?? '';
  }

  public get DefaultZoom(): number {
    return this.config?.displayState?.ZoomLevel ?? DEFAULT_MAP_ZOOM_LEVEL;
  }

  public get ClusterEnabled(): boolean {
    if (this.config?.clusterEnabled !== undefined) {
      return this.config.clusterEnabled;
    }
    return this.RenderMode === 'cluster';
  }

  public get ShowUnmappedIndicator(): boolean {
    return this.config?.showUnmappedIndicator ?? true;
  }

  public OnRenderModeChange(val: unknown): void {
    if (val !== 'point' && val !== 'cluster' && val !== 'choropleth' && val !== 'heatmap') {
      return;
    }
    const clusterEnabled = val === 'cluster';
    const nextDisplayState: MapDisplayState = {
      ...(this.config?.displayState ?? {}),
      ClusterMarkers: clusterEnabled,
    };
    this.Patch({
      renderMode: val,
      clusterEnabled,
      displayState: nextDisplayState,
    });
  }

  public OnOptionalFieldChange(
    key: 'colorByField' | 'labelField' | 'latitudeField' | 'longitudeField' | 'regionField' | 'metricField',
    val: unknown
  ): void {
    const str = typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
    this.Patch({ [key]: str });
  }

  public OnDefaultZoomChange(val: unknown): void {
    const parsed = Number(val);
    if (!Number.isFinite(parsed)) {
      return;
    }
    const clamped = Math.min(MAX_MAP_ZOOM_LEVEL, Math.max(MIN_MAP_ZOOM_LEVEL, Math.round(parsed)));
    const nextDisplayState: MapDisplayState = {
      ...(this.config?.displayState ?? {}),
      ZoomLevel: clamped,
    };
    this.Patch({ displayState: nextDisplayState });
  }

  public OnClusterEnabledChange(enabled: boolean): void {
    const nextRenderMode: MapViewRenderMode =
      enabled && this.RenderMode === 'point'
        ? 'cluster'
        : !enabled && this.RenderMode === 'cluster'
          ? 'point'
          : this.RenderMode;
    const nextDisplayState: MapDisplayState = {
      ...(this.config?.displayState ?? {}),
      ClusterMarkers: enabled,
    };
    this.Patch({
      renderMode: nextRenderMode,
      clusterEnabled: enabled,
      displayState: nextDisplayState,
    });
  }

  public Patch(change: Partial<MapViewConfig>): void {
    this.config = { ...(this.config ?? {}), ...change };
    this.configChange.emit(this.config);
    this.cdr.markForCheck();
  }

  private hasField(fieldName: string): boolean {
    if (!fieldName || !this._entity?.Fields) {
      return false;
    }
    return this._entity.Fields.some((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
  }

  private rebuildFieldOptions(): void {
    const allFields = this._entity?.Fields ?? [];
    const userFields = allFields.filter((f) => !f.IsPrimaryKey && !f.Name.toLowerCase().startsWith('__mj_'));
    const coordFields = allFields.filter(
      (f) => !f.IsPrimaryKey && !isNonGeoSystemField(f.Name) && f.TSType === EntityFieldTSType.Number
    );

    const autoOpt: MapPropDropdownOption = { Value: '', Label: '(Auto / None)' };
    this.OptionalAllFieldOptions = [autoOpt, ...this.toOptions(userFields)];
    this.OptionalCategoricalFieldOptions = [
      { Value: '', Label: '(None)' },
      ...this.toOptions(
        userFields.filter((f) => f.TSType === EntityFieldTSType.String || f.TSType === EntityFieldTSType.Boolean)
      ),
    ];
    this.OptionalStringFieldOptions = [
      autoOpt,
      ...this.toOptions(userFields.filter((f) => f.TSType === EntityFieldTSType.String)),
    ];
    this.OptionalNumericFieldOptions = [
      { Value: '', Label: '(Record Count)' },
      ...this.toOptions(userFields.filter((f) => f.TSType === EntityFieldTSType.Number)),
    ];
    this.OptionalCoordinateFieldOptions = [autoOpt, ...this.toOptions(coordFields)];
  }

  private toOptions(fields: EntityFieldInfo[]): MapPropDropdownOption[] {
    return fields.map((f) => ({ Value: f.Name, Label: f.DisplayNameOrName }));
  }
}
