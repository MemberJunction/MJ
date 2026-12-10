import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ChartAggregateOp,
  ChartCategorySort,
  ChartDateBucket,
  ChartType,
} from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';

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
}

const NUMERIC_TYPES = new Set([
  'int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real', 'money', 'smallmoney', 'integer', 'double precision',
]);

/**
 * Property sheet for {@link ChartViewType} implementing {@link IViewPropSheet}.
 */
@Component({
  standalone: false,
  selector: 'mj-chart-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="chart-prop-sheet">
      <label class="chart-prop-row">
        <span>Chart type</span>
        <select
          class="mj-input"
          data-testid="chart-type-select"
          [value]="EffectiveChartType"
          (change)="Patch({ chartType: ReadChartType($event) })">
          <option value="bar">Bar</option>
          <option value="line">Line</option>
          <option value="area">Area</option>
          <option value="donut">Donut</option>
          <option value="pie">Pie</option>
          <option value="scatter">Scatter</option>
        </select>
      </label>

      <label class="chart-prop-row">
        <span>Category / X field</span>
        <select
          class="mj-input"
          data-testid="chart-category-field-select"
          [value]="EffectiveCategoryField"
          (change)="Patch({ categoryField: ReadSelectValue($event) })">
          @for (field of CategoryFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === EffectiveCategoryField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

      <label class="chart-prop-row">
        <span>Aggregation</span>
        <select
          class="mj-input"
          data-testid="chart-op-select"
          [value]="EffectiveOp"
          (change)="Patch({ op: ReadOp($event) })">
          <option value="count">Count</option>
          <option value="sum">Sum</option>
          <option value="avg">Average</option>
          <option value="min">Minimum</option>
          <option value="max">Maximum</option>
        </select>
      </label>

      <label class="chart-prop-row">
        <span>Value / Y field</span>
        <select
          class="mj-input"
          data-testid="chart-value-field-select"
          [value]="EffectiveValueField"
          (change)="Patch({ valueField: ReadOptionalValue($event) })">
          <option value="">(record count)</option>
          @for (field of NumericFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === EffectiveValueField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

      <label class="chart-prop-row">
        <span>Series breakdown</span>
        <select
          class="mj-input"
          data-testid="chart-series-field-select"
          [value]="config.seriesField ?? ''"
          (change)="Patch({ seriesField: ReadOptionalValue($event) })">
          <option value="">(single series)</option>
          @for (field of CategoryFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === config.seriesField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

      @if (IsCategoryDateField) {
        <label class="chart-prop-row">
          <span>Date bucket</span>
          <select
            class="mj-input"
            data-testid="chart-date-bucket-select"
            [value]="config.dateBucket ?? 'month'"
            (change)="Patch({ dateBucket: ReadDateBucket($event) })">
            <option value="day">Day</option>
            <option value="week">Week</option>
            <option value="month">Month</option>
            <option value="quarter">Quarter</option>
            <option value="year">Year</option>
          </select>
        </label>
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
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
      min-width: 150px;
    }
  `],
})
export class ChartViewPropSheetComponent extends BaseAngularComponent implements IViewPropSheet<ChartViewConfig> {
  private _entity: EntityInfo | null = null;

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

  /** Eligible category / dimension fields on the active entity. */
  public CategoryFields: EntityFieldInfo[] = [];

  /** Eligible numeric measure fields on the active entity. */
  public NumericFields: EntityFieldInfo[] = [];

  /** Active chart type (defaults to `'bar'`). */
  get EffectiveChartType(): ChartType {
    return this.config?.chartType ?? 'bar';
  }

  /** Active category field name. */
  get EffectiveCategoryField(): string {
    return this.config?.categoryField ?? this.CategoryFields[0]?.Name ?? '';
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
    return this.EffectiveOp === 'count' ? '' : (this.NumericFields[0]?.Name ?? '');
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

  /** Reads `<select>` value safely. */
  public ReadSelectValue(event: Event): string {
    return (event.target as HTMLSelectElement | null)?.value ?? '';
  }

  /** Reads optional `<select>` value (`undefined` when blank). */
  public ReadOptionalValue(event: Event): string | undefined {
    const val = this.ReadSelectValue(event);
    return val ? val : undefined;
  }

  /** Parses chart type selection safely. */
  public ReadChartType(event: Event): ChartType {
    return (this.ReadSelectValue(event) || 'bar') as ChartType;
  }

  /** Parses aggregate operator selection safely. */
  public ReadOp(event: Event): ChartAggregateOp {
    return (this.ReadSelectValue(event) || 'count') as ChartAggregateOp;
  }

  /** Parses date bucket selection safely. */
  public ReadDateBucket(event: Event): ChartDateBucket {
    return (this.ReadSelectValue(event) || 'month') as ChartDateBucket;
  }

  private refreshFields(): void {
    if (!this._entity) {
      this.CategoryFields = [];
      this.NumericFields = [];
      return;
    }
    const user: UserInfo | undefined = this.ProviderToUse?.CurrentUser;
    const denied = user
      ? new Set(Array.from(this._entity.GetDeniedReadFields(user)).map((n) => n.toLowerCase()))
      : new Set<string>();
    const readable = this._entity.Fields.filter(
      (f) => !f.Name.startsWith('__mj_') && !denied.has(f.Name.toLowerCase())
    );
    this.CategoryFields = readable.filter((f) => !f.IsPrimaryKey);
    this.NumericFields = readable.filter((f) => NUMERIC_TYPES.has((f.Type ?? '').toLowerCase()));
  }
}
