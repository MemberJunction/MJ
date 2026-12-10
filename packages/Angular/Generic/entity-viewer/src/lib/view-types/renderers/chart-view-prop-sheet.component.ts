import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ChartAggregateOp,
  ChartCategorySort,
  ChartDateBucket,
  ChartType,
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
export interface ChartViewConfig {
  /** Chart visualization type (`'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter'`). */
  chartType?: ChartType;
  /** Primary category / X-axis field name. */
  categoryField?: string;
  /** Numeric measure / Y-axis field name. */
  valueField?: string;
  /** Optional series grouping field name. */
  seriesField?: string;
  /** Aggregation operator (`'count' | 'sum' | 'avg' | 'min' | 'max'`). */
  op?: ChartAggregateOp;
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

const CHART_TYPE_OPTIONS: readonly ChartDropdownOption[] = [
  { Value: 'bar', Label: 'Bar' },
  { Value: 'line', Label: 'Line' },
  { Value: 'area', Label: 'Area' },
  { Value: 'donut', Label: 'Donut' },
  { Value: 'pie', Label: 'Pie' },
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
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Quarter' },
  { Value: 'year', Label: 'Year' },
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
 * Property sheet for {@link ChartViewType} implementing {@link IViewPropSheet}.
 * Uses searchable `<mj-dropdown [Filterable]="true">` pickers sorted by {@link ResolveSmartViewDefaults}.
 */
@Component({
  standalone: false,
  selector: 'mj-chart-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="chart-prop-sheet">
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
        <span class="chart-prop-label">Category / X field</span>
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
        <span class="chart-prop-label">Value / Y field</span>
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
        <span class="chart-prop-label">Series breakdown</span>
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

      @if (IsCategoryDateField) {
        <div class="chart-prop-row">
          <span class="chart-prop-label">Date bucket</span>
          <mj-dropdown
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
        <span class="chart-prop-label">Top N slices</span>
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
  `,
  styles: [`
    .chart-prop-sheet {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      padding: 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .chart-prop-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 180px;
    }
    .chart-prop-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
    }
  `],
})
export class ChartViewPropSheetComponent extends BaseAngularComponent implements IViewPropSheet<ChartViewConfig> {
  private _entity: EntityInfo | null = null;
  private _smartDefaultCategory: string | null = null;
  private _smartDefaultMeasure: string | null = null;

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

  public readonly ChartTypeOptions = CHART_TYPE_OPTIONS;
  public readonly ChartOpOptions = CHART_OP_OPTIONS;
  public readonly DateBucketOptions = CHART_DATE_BUCKET_OPTIONS;
  public readonly TopNOptions = CHART_TOP_N_OPTIONS;
  public readonly GroupOtherOptions = CHART_GROUP_OTHER_OPTIONS;
  public readonly LegendPositionOptions = CHART_LEGEND_POSITION_OPTIONS;

  /** Eligible category / dimension fields on the active entity, ranked by smart suitability. */
  public CategoryFields: EntityFieldInfo[] = [];

  /** Eligible numeric measure fields on the active entity, ranked by smart suitability. */
  public NumericFields: EntityFieldInfo[] = [];

  /** Filterable dropdown options for Category / X field (recommended fields sorted first). */
  public CategoryFieldOptions: ChartDropdownOption[] = [];

  /** Filterable dropdown options for Value / Y field. */
  public ValueFieldOptions: ChartDropdownOption[] = [];

  /** Filterable dropdown options for Series breakdown field. */
  public SeriesFieldOptions: ChartDropdownOption[] = [];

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
    if (!field) {
      return false;
    }
    return IsDateOnlySQLType(field.Type) || field.Type?.toLowerCase().includes('date') === true;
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

  public OnSeriesFieldChange(val: unknown): void {
    const str = typeof val === 'string' ? val : '';
    this.Patch({ seriesField: str || undefined });
  }

  public OnDateBucketChange(val: unknown): void {
    this.Patch({ dateBucket: (typeof val === 'string' && val ? val : 'month') as ChartDateBucket });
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
