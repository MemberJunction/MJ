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
  /** Maximum top categories before collapsing tail into overflow slice. */
  maxCategories?: number;
  /** Label for collapsed overflow categories (default `'Other'`). */
  groupOverflowLabel?: string;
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
