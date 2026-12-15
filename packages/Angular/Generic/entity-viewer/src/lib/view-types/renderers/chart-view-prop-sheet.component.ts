import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ChartAggregateOp,
  ChartCategorySort,
  ChartDateBucket,
  ChartType,
  PivotNumberFormat,
  ResolveSmartViewDefaults,
} from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';
import { PersistedDrilldownTab } from './drilldown-tabs.helper';

/** Legend placement options for Chart view types. */
export type ChartLegendPosition = 'right' | 'bottom' | 'hidden';

/** Default Top-N slice cap applied to pie/donut charts when `topN` is unset. */
export const DEFAULT_PIE_CHART_TOP_N = 8;

/**
 * Serializable configuration persisted for a Chart view type (`ChartViewType`).
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ChartViewConfig {
  /** Chart visualization type (`'bar' | 'line' | 'area' | 'pie' | 'donut' | 'combo' | 'scatter'`). */
  chartType?: ChartType;
  /** Primary category / X-axis field name. */
  categoryField?: string;
  /** Numeric measure / Y-axis field name. */
  valueField?: string;
  /** Secondary numeric measure plotted as an overlay line when `chartType === 'combo'`. */
  secondaryValueField?: string;
  /** Aggregation operator for `secondaryValueField` in `'combo'` mode (default `'avg'`). */
  secondaryOp?: ChartAggregateOp;
  /** Display label for the secondary combo line series. */
  secondarySeriesLabel?: string;
  /** Optional series grouping field name. */
  seriesField?: string;
  /** Aggregation operator (`'count' | 'sum' | 'avg' | 'min' | 'max'`). */
  op?: ChartAggregateOp;
  /** Number formatting preset applied to primary axis, tooltips, data labels, and Donut KPI. */
  valueFormat?: PivotNumberFormat;
  /** Date bucketing granularity when grouping by a date/datetime field. */
  dateBucket?: ChartDateBucket;
  /** Category sort order (`'category' | 'value_desc' | 'value_asc'`). */
  sortBy?: ChartCategorySort;
  /** Maximum top categories before collapsing tail into overflow slice (legacy alias for `topN`). */
  maxCategories?: number;
  /** Optional Top-N category/slice limit (`null` = show all; defaults to `8` for pie/donut). */
  topN?: number | null;
  /** Whether to roll remaining tail categories into an `"Other"` bucket when `topN` is active (default `true`). */
  groupOther?: boolean;
  /** Label for collapsed overflow categories (default `'Other'`). */
  groupOverflowLabel?: string;
  /** Legend placement (`'right' | 'bottom' | 'hidden'`; defaults to `'right'` for pie/donut). */
  legendPosition?: ChartLegendPosition;
  /** Stacked bar/area toggle. */
  stacked?: boolean;
  /** Bar orientation (`'vertical' | 'horizontal'`). */
  orientation?: 'vertical' | 'horizontal';
  /** Whether to draw data labels directly on chart marks. */
  showDataLabels?: boolean;
  /** Whether to draw an OLS linear regression trendline + R² badge on scatter plots. */
  showTrendline?: boolean;
  /** Series names toggled off via interactive legend clicks. */
  hiddenSeries?: string[];
  /** Compact Home Dashboard / Docs / Slides card mode (hides toolbar and studio popover chrome). */
  compactCardMode?: boolean;
  /** Legacy single-tab persisted drilldown category label (migrated into `drilldownTabs`). */
  drilldownCategory?: string | null;
  /** Serializable open multi-tab drill-down slices (no raw record arrays). */
  drilldownTabs?: PersistedDrilldownTab[];
  /** Currently focused drill-down tab ID. */
  activeDrilldownTabId?: string | null;
  /** Vertical `<mj-split-pane>` drill-down bottom pane percentage (20–75). */
  drilldownSplitSize?: number;
}

/** Option item bound to `<mj-dropdown>` inside the Chart property sheet. */
export interface ChartDropdownOption {
  Value: string;
  Label: string;
}

/** Visual tile descriptor for the 9-type Chart Type Gallery. */
export interface ChartGalleryTile {
  Id: string;
  Label: string;
  Icon: string;
  ChartType: ChartType;
  Stacked?: boolean;
  Orientation?: 'vertical' | 'horizontal';
}

const CHART_GALLERY_TILES: readonly ChartGalleryTile[] = [
  { Id: 'bar', Label: 'Bar', Icon: 'fa-solid fa-chart-column', ChartType: 'bar', Stacked: false, Orientation: 'vertical' },
  { Id: 'stacked', Label: 'Stacked', Icon: 'fa-solid fa-layer-group', ChartType: 'bar', Stacked: true, Orientation: 'vertical' },
  { Id: 'hbar', Label: 'H-Bar', Icon: 'fa-solid fa-bars-staggered', ChartType: 'bar', Stacked: false, Orientation: 'horizontal' },
  { Id: 'line', Label: 'Line', Icon: 'fa-solid fa-chart-line', ChartType: 'line', Stacked: false },
  { Id: 'area', Label: 'Area', Icon: 'fa-solid fa-chart-area', ChartType: 'area', Stacked: true },
  { Id: 'donut', Label: 'Donut', Icon: 'fa-regular fa-circle-dot', ChartType: 'donut' },
  { Id: 'pie', Label: 'Pie', Icon: 'fa-solid fa-chart-pie', ChartType: 'pie' },
  { Id: 'combo', Label: 'Combo', Icon: 'fa-solid fa-chart-simple', ChartType: 'combo', Stacked: true },
  { Id: 'scatter', Label: 'Scatter', Icon: 'fa-solid fa-braille', ChartType: 'scatter' },
];

const CHART_TYPE_OPTIONS: readonly ChartDropdownOption[] = [
  { Value: 'bar', Label: 'Bar' },
  { Value: 'line', Label: 'Line' },
  { Value: 'area', Label: 'Area' },
  { Value: 'donut', Label: 'Donut' },
  { Value: 'pie', Label: 'Pie' },
  { Value: 'combo', Label: 'Combo (Bar + Line)' },
  { Value: 'scatter', Label: 'Scatter' },
];

const CHART_OP_OPTIONS: readonly ChartDropdownOption[] = [
  { Value: 'count', Label: 'Count' },
  { Value: 'sum', Label: 'Sum' },
  { Value: 'avg', Label: 'Average' },
  { Value: 'min', Label: 'Minimum' },
  { Value: 'max', Label: 'Maximum' },
];

const CHART_DATE_BUCKET_OPTIONS: readonly ChartDropdownOption[] = [
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Wk' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Qtr' },
  { Value: 'year', Label: 'Year' },
];

const CHART_SORT_OPTIONS: readonly ChartDropdownOption[] = [
  { Value: 'category', Label: 'Label (A–Z / Chronological)' },
  { Value: 'value_desc', Label: 'Value (High → Low)' },
  { Value: 'value_asc', Label: 'Value (Low → High)' },
];

const CHART_FORMAT_OPTIONS: readonly ChartDropdownOption[] = [
  { Value: 'number', Label: 'Number' },
  { Value: 'currency', Label: 'Currency ($)' },
  { Value: 'compact', Label: 'Compact (1.2K)' },
  { Value: 'percent', Label: 'Percent (%)' },
  { Value: 'integer', Label: 'Integer' },
];

const CHART_TOP_N_OPTIONS: readonly ChartDropdownOption[] = [
  { Value: '5', Label: 'Top 5' },
  { Value: '8', Label: 'Top 8' },
  { Value: '10', Label: 'Top 10' },
  { Value: '15', Label: 'Top 15' },
  { Value: 'all', Label: 'All' },
];

const CHART_GROUP_OTHER_OPTIONS: readonly ChartDropdownOption[] = [
  { Value: 'true', Label: 'Group as "Other"' },
  { Value: 'false', Label: 'Hide remaining' },
];

const CHART_LEGEND_POSITION_OPTIONS: readonly ChartDropdownOption[] = [
  { Value: 'right', Label: 'Right' },
  { Value: 'bottom', Label: 'Bottom' },
  { Value: 'hidden', Label: 'Hidden' },
];

/**
 * Next-Gen Chart Studio configuration property sheet implementing {@link IViewPropSheet}.
 * Features a 9-tile visual Chart Type Gallery, searchable `<mj-dropdown [Filterable]="true">`
 * pickers, auto date-bucketing pills, Combo secondary measure controls, Sort/Top-N/Format,
 * Data Labels, and Scatter OLS Trendline toggle.
 */
@Component({
  standalone: false,
  selector: 'mj-chart-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="chart-prop-sheet" [class.chart-prop-sheet--popover]="PopoverMode">
      <!-- 9-TILE VISUAL CHART TYPE GALLERY -->
      <div class="chart-gallery-section">
        <span class="chart-section-heading">CHART TYPE GALLERY</span>
        <div class="chart-gallery-grid" data-testid="chart-gallery" role="radiogroup" aria-label="Chart type gallery">
          @for (tile of ChartGalleryTiles; track tile.Id) {
            <button
              type="button"
              class="chart-gallery-tile"
              [class.active]="ActiveGalleryTileId === tile.Id"
              [attr.data-testid]="'chart-gallery-tile-' + tile.Id"
              [attr.aria-pressed]="ActiveGalleryTileId === tile.Id"
              (click)="SelectGalleryTile(tile)">
              <i [class]="tile.Icon" aria-hidden="true"></i>
              <span>{{ tile.Label }}</span>
            </button>
          }
        </div>
      </div>

      <!-- CORE DROPDOWNS -->
      <div class="chart-prop-grid">
        <div class="chart-prop-row">
          <span class="chart-prop-label">Chart type</span>
          <mj-dropdown
            AriaLabel="Chart type"
            data-testid="chart-type-select"
            [Data]="ChartTypeOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="EffectiveChartType"
            (ValueChange)="OnChartTypeChange($event)">
          </mj-dropdown>
        </div>

        <div class="chart-prop-row">
          <span class="chart-prop-label">Category / X-Axis</span>
          <mj-dropdown
            AriaLabel="Category field"
            data-testid="chart-category-field-select"
            [Data]="CategoryFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="EffectiveCategoryField"
            (ValueChange)="OnCategoryFieldChange($event)">
          </mj-dropdown>
        </div>

        <div class="chart-prop-row">
          <span class="chart-prop-label">Split / Stack By</span>
          <mj-dropdown
            AriaLabel="Series breakdown"
            data-testid="chart-series-field-select"
            [Data]="SeriesFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="config.seriesField ?? ''"
            (ValueChange)="OnSeriesFieldChange($event)">
          </mj-dropdown>
        </div>

        <div class="chart-prop-row">
          <span class="chart-prop-label">Aggregation</span>
          <mj-dropdown
            AriaLabel="Aggregation"
            data-testid="chart-op-select"
            [Data]="ChartOpOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="EffectiveOp"
            (ValueChange)="OnOpChange($event)">
          </mj-dropdown>
        </div>

        <div class="chart-prop-row">
          <span class="chart-prop-label">Primary Measure / Y</span>
          <mj-dropdown
            AriaLabel="Value field"
            data-testid="chart-value-field-select"
            [Data]="ValueFieldOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="EffectiveValueField"
            (ValueChange)="OnValueFieldChange($event)">
          </mj-dropdown>
        </div>

        <div class="chart-prop-row">
          <span class="chart-prop-label">Value Format</span>
          <mj-dropdown
            AriaLabel="Value format"
            data-testid="chart-value-format-select"
            [Data]="FormatOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [ngModel]="config.valueFormat ?? 'number'"
            (ValueChange)="OnValueFormatChange($event)">
          </mj-dropdown>
        </div>

        @if (EffectiveChartType === 'combo') {
          <div class="chart-prop-row">
            <span class="chart-prop-label">Secondary Line Field</span>
            <mj-dropdown
              AriaLabel="Secondary measure field"
              data-testid="chart-secondary-value-field-select"
              [Data]="ValueFieldOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="config.secondaryValueField ?? EffectiveValueField"
              (ValueChange)="OnSecondaryValueFieldChange($event)">
            </mj-dropdown>
          </div>

          <div class="chart-prop-row">
            <span class="chart-prop-label">Secondary Line Op</span>
            <mj-dropdown
              AriaLabel="Secondary aggregation"
              data-testid="chart-secondary-op-select"
              [Data]="ChartOpOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="config.secondaryOp ?? 'avg'"
              (ValueChange)="OnSecondaryOpChange($event)">
            </mj-dropdown>
          </div>
        }

        @if (IsCategoryDateField) {
          <div class="chart-prop-row chart-prop-row--full">
            <span class="chart-prop-label">Auto Date Bucketing</span>
            <div class="chart-bucket-pills" role="group" aria-label="Date bucketing">
              @for (opt of DateBucketOptions; track opt.Value) {
                <button
                  type="button"
                  class="chart-bucket-pill"
                  [class.active]="(config.dateBucket ?? 'month') === opt.Value"
                  [attr.data-testid]="'chart-date-bucket-pill-' + opt.Value"
                  (click)="OnDateBucketChange(opt.Value)">
                  {{ opt.Label }}
                </button>
              }
            </div>
            <mj-dropdown
              class="chart-visually-compact"
              AriaLabel="Date bucket"
              data-testid="chart-date-bucket-select"
              [Data]="DateBucketOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [Filterable]="true"
              [ngModel]="config.dateBucket ?? 'month'"
              (ValueChange)="OnDateBucketChange($event)">
            </mj-dropdown>
          </div>
        }

        <div class="chart-prop-row">
          <span class="chart-prop-label">Sort Order</span>
          <mj-dropdown
            AriaLabel="Sort order"
            data-testid="chart-sort-select"
            [Data]="SortOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [ngModel]="config.sortBy ?? 'category'"
            (ValueChange)="OnSortByChange($event)">
          </mj-dropdown>
        </div>

        <div class="chart-prop-row">
          <span class="chart-prop-label">Top-N Rollup</span>
          <mj-dropdown
            AriaLabel="Top N slices"
            data-testid="chart-top-n-select"
            [Data]="TopNOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [ngModel]="EffectiveTopNValue"
            (ValueChange)="OnTopNChange($event)">
          </mj-dropdown>
        </div>

        @if (EffectiveTopNValue !== 'all') {
          <div class="chart-prop-row">
            <span class="chart-prop-label">Remaining items</span>
            <mj-dropdown
              AriaLabel="Remaining items grouping"
              data-testid="chart-group-other-select"
              [Data]="GroupOtherOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="EffectiveGroupOtherValue"
              (ValueChange)="OnGroupOtherChange($event)">
            </mj-dropdown>
          </div>
        }

        <div class="chart-prop-row">
          <span class="chart-prop-label">Legend</span>
          <mj-dropdown
            AriaLabel="Legend position"
            data-testid="chart-legend-position-select"
            [Data]="LegendPositionOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [ngModel]="EffectiveLegendPosition"
            (ValueChange)="OnLegendPositionChange($event)">
          </mj-dropdown>
        </div>
      </div>

      <!-- DISPLAY TOGGLES -->
      <div class="chart-toggles-section">
        <label class="chart-toggle-row">
          <span>Show Data Labels</span>
          <input
            type="checkbox"
            class="chart-toggle-input"
            data-testid="chart-data-labels-toggle"
            [checked]="!!config.showDataLabels"
            (change)="OnShowDataLabelsChange($event)" />
        </label>

        @if (EffectiveChartType === 'scatter') {
          <label class="chart-toggle-row">
            <span>OLS Regression Trendline (R²)</span>
            <input
              type="checkbox"
              class="chart-toggle-input"
              data-testid="chart-trendline-toggle"
              [checked]="config.showTrendline !== false"
              (change)="OnShowTrendlineChange($event)" />
          </label>
        }
      </div>
    </div>
  `,
  styles: [`
    .chart-prop-sheet {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .chart-prop-sheet--popover {
      background: transparent;
      border-bottom: none;
      padding: 12px;
    }
    .chart-section-heading {
      display: block;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.06em;
      color: var(--mj-text-muted);
      margin-bottom: 6px;
    }
    .chart-gallery-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 6px;
    }
    .chart-gallery-tile {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 4px;
      padding: 8px 6px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-secondary);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
    }
    .chart-gallery-tile:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .chart-gallery-tile.active {
      border-color: var(--mj-brand-primary);
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      font-weight: 600;
    }
    .chart-prop-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .chart-prop-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .chart-prop-row--full {
      grid-column: 1 / -1;
    }
    .chart-prop-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }
    .chart-bucket-pills {
      display: flex;
      gap: 4px;
      background: var(--mj-bg-surface-sunken);
      padding: 3px;
      border-radius: 6px;
    }
    .chart-bucket-pill {
      flex: 1 1 0;
      border: none;
      border-radius: 4px;
      padding: 4px 6px;
      font-size: 11px;
      font-weight: 500;
      background: transparent;
      color: var(--mj-text-secondary);
      cursor: pointer;
    }
    .chart-bucket-pill.active {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      font-weight: 600;
    }
    .chart-visually-compact {
      margin-top: 2px;
    }
    .chart-toggles-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid var(--mj-border-subtle);
    }
    .chart-toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-primary);
      cursor: pointer;
    }
    .chart-toggle-input {
      accent-color: var(--mj-brand-primary);
      width: 15px;
      height: 15px;
      cursor: pointer;
    }
  `],
})
export class ChartViewPropSheetComponent extends BaseAngularComponent implements IViewPropSheet<ChartViewConfig> {
  private _entity: EntityInfo | null = null;
  private _smartDefaultCategory: string | null = null;
  private _smartDefaultMeasure: string | null = null;

  @Input() PopoverMode = false;

  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.refreshFields();
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input() config: ChartViewConfig = {};
  @Output() configChange = new EventEmitter<ChartViewConfig>();

  public readonly ChartGalleryTiles = CHART_GALLERY_TILES;
  public readonly ChartTypeOptions = CHART_TYPE_OPTIONS;
  public readonly ChartOpOptions = CHART_OP_OPTIONS;
  public readonly DateBucketOptions = CHART_DATE_BUCKET_OPTIONS;
  public readonly SortOptions = CHART_SORT_OPTIONS;
  public readonly FormatOptions = CHART_FORMAT_OPTIONS;
  public readonly TopNOptions = CHART_TOP_N_OPTIONS;
  public readonly GroupOtherOptions = CHART_GROUP_OTHER_OPTIONS;
  public readonly LegendPositionOptions = CHART_LEGEND_POSITION_OPTIONS;

  public CategoryFields: EntityFieldInfo[] = [];
  public NumericFields: EntityFieldInfo[] = [];
  public CategoryFieldOptions: ChartDropdownOption[] = [];
  public ValueFieldOptions: ChartDropdownOption[] = [];
  public SeriesFieldOptions: ChartDropdownOption[] = [];

  /** Active gallery tile ID matching current `(chartType, stacked, orientation)`. */
  get ActiveGalleryTileId(): string {
    const t = this.EffectiveChartType;
    if (t === 'bar') {
      if (this.config?.orientation === 'horizontal') return 'hbar';
      if (this.config?.stacked) return 'stacked';
      return 'bar';
    }
    return t;
  }

  /** Active chart type (defaults to `'bar'`). */
  get EffectiveChartType(): ChartType {
    return this.config?.chartType ?? 'bar';
  }

  /** Active category field name (config override → smart default → first ranked field). */
  get EffectiveCategoryField(): string {
    return this.config?.categoryField ?? this._smartDefaultCategory ?? this.CategoryFields[0]?.Name ?? '';
  }

  /** Active aggregation operation (defaults to `'count'`). */
  get EffectiveOp(): ChartAggregateOp {
    return this.config?.op ?? 'count';
  }

  /** Active numeric value field name, if set. */
  get EffectiveValueField(): string {
    if (this.config?.valueField !== undefined) {
      return this.config.valueField;
    }
    return this.EffectiveOp === 'count' ? '' : (this._smartDefaultMeasure ?? this.NumericFields[0]?.Name ?? '');
  }

  /** Effective Top-N dropdown value (`'5' | '8' | '10' | '15' | 'all'`). */
  get EffectiveTopNValue(): string {
    if (this.config?.topN !== undefined) {
      return this.config.topN == null ? 'all' : String(this.config.topN);
    }
    if (this.config?.maxCategories != null) {
      return String(this.config.maxCategories);
    }
    return this.EffectiveChartType === 'pie' || this.EffectiveChartType === 'donut'
      ? String(DEFAULT_PIE_CHART_TOP_N)
      : 'all';
  }

  /** Effective Group-as-Other dropdown value (`'true' | 'false'`). */
  get EffectiveGroupOtherValue(): string {
    return this.config?.groupOther === false ? 'false' : 'true';
  }

  /** Effective legend position (`'right' | 'bottom' | 'hidden'`). */
  get EffectiveLegendPosition(): ChartLegendPosition {
    if (this.config?.legendPosition) {
      return this.config.legendPosition;
    }
    return this.EffectiveChartType === 'pie' || this.EffectiveChartType === 'donut' ? 'right' : 'bottom';
  }

  /** True when the effective category field is temporal. */
  get IsCategoryDateField(): boolean {
    const field = this.CategoryFields.find((f) => f.Name === this.EffectiveCategoryField);
    if (!field) return false;
    return IsDateOnlySQLType(field.Type) || field.Type?.toLowerCase().includes('date') === true;
  }

  /** Applies one of the 9 visual gallery tiles cleanly. */
  public SelectGalleryTile(tile: ChartGalleryTile): void {
    const patch: Partial<ChartViewConfig> = { chartType: tile.ChartType };
    if (tile.Stacked !== undefined) {
      patch.stacked = tile.Stacked;
    }
    if (tile.Orientation !== undefined) {
      patch.orientation = tile.Orientation;
    }
    if (tile.ChartType === 'combo' && !this.config.secondaryValueField) {
      patch.secondaryValueField = this.EffectiveValueField || this.NumericFields[0]?.Name;
      patch.secondaryOp = this.config.secondaryOp ?? 'avg';
    }
    if (tile.ChartType === 'scatter' && this.config.showTrendline === undefined) {
      patch.showTrendline = true;
    }
    this.Patch(patch);
  }

  /** Emits a partial patch merged with the existing configuration. */
  public Patch(change: Partial<ChartViewConfig>): void {
    this.config = { ...(this.config ?? {}), ...change };
    this.configChange.emit(this.config);
  }

  public OnChartTypeChange(val: unknown): void {
    this.Patch({ chartType: (typeof val === 'string' && val ? val : 'bar') as ChartType });
  }

  public OnCategoryFieldChange(val: unknown): void {
    this.Patch({ categoryField: typeof val === 'string' ? val : '' });
  }

  public OnOpChange(val: unknown): void {
    this.Patch({ op: (typeof val === 'string' && val ? val : 'count') as ChartAggregateOp });
  }

  public OnValueFieldChange(val: unknown): void {
    const str = typeof val === 'string' ? val : '';
    this.Patch({ valueField: str || undefined });
  }

  public OnSecondaryValueFieldChange(val: unknown): void {
    const str = typeof val === 'string' ? val : '';
    this.Patch({ secondaryValueField: str || undefined });
  }

  public OnSecondaryOpChange(val: unknown): void {
    this.Patch({ secondaryOp: (typeof val === 'string' && val ? val : 'avg') as ChartAggregateOp });
  }

  public OnValueFormatChange(val: unknown): void {
    this.Patch({ valueFormat: (typeof val === 'string' && val ? val : 'number') as PivotNumberFormat });
  }

  public OnSeriesFieldChange(val: unknown): void {
    const str = typeof val === 'string' ? val : '';
    this.Patch({ seriesField: str || undefined });
  }

  public OnDateBucketChange(val: unknown): void {
    this.Patch({ dateBucket: (typeof val === 'string' && val ? val : 'month') as ChartDateBucket });
  }

  public OnSortByChange(val: unknown): void {
    this.Patch({ sortBy: (typeof val === 'string' && val ? val : 'category') as ChartCategorySort });
  }

  public OnTopNChange(val: unknown): void {
    if (val === 'all' || val === '' || val == null) {
      this.Patch({ topN: null, maxCategories: undefined });
      return;
    }
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0) {
      this.Patch({ topN: Math.round(parsed), maxCategories: undefined });
    }
  }

  public OnGroupOtherChange(val: unknown): void {
    this.Patch({ groupOther: val !== 'false' && val !== false });
  }

  public OnLegendPositionChange(val: unknown): void {
    const pos: ChartLegendPosition =
      val === 'right' || val === 'bottom' || val === 'hidden' ? val : 'right';
    this.Patch({ legendPosition: pos });
  }

  public OnShowDataLabelsChange(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.Patch({ showDataLabels: checked });
  }

  public OnShowTrendlineChange(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.Patch({ showTrendline: checked });
  }

  private refreshFields(): void {
    if (!this._entity) {
      this.CategoryFields = [];
      this.NumericFields = [];
      this.CategoryFieldOptions = [];
      this.ValueFieldOptions = [{ Value: '', Label: '(record count)' }];
      this.SeriesFieldOptions = [{ Value: '', Label: '(single series)' }];
      this._smartDefaultCategory = null;
      this._smartDefaultMeasure = null;
      return;
    }
    const user: UserInfo | undefined = this.ProviderToUse?.CurrentUser;
    const defaults = ResolveSmartViewDefaults(this._entity, user);
    this._smartDefaultCategory = defaults.ChartCategoryField;
    this._smartDefaultMeasure = defaults.ChartMeasureField;

    this.CategoryFields = defaults.RankedCategoricalFields.map((c) => c.Field);
    this.NumericFields = defaults.RankedMeasureFields.map((m) => m.Field);

    this.CategoryFieldOptions = defaults.RankedCategoricalFields.map((c) => ({
      Value: c.Field.Name,
      Label: c.IsRecommended ? `★ ${c.Field.DisplayNameOrName}` : c.Field.DisplayNameOrName,
    }));
    this.ValueFieldOptions = [
      { Value: '', Label: '(record count)' },
      ...defaults.RankedMeasureFields.map((m) => ({
        Value: m.Field.Name,
        Label: m.IsRecommended ? `★ ${m.Field.DisplayNameOrName}` : m.Field.DisplayNameOrName,
      })),
    ];
    this.SeriesFieldOptions = [
      { Value: '', Label: '(single series)' },
      ...this.CategoryFieldOptions,
    ];
  }
}
