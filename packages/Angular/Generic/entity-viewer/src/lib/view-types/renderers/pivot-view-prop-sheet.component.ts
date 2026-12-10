import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { PivotAggregateOp, PivotValueConfig, ResolveSmartViewDefaults } from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';
import { PersistedDrilldownTab } from './drilldown-tabs.helper';

/**
 * Serializable value metric entry stored inside {@link PivotViewConfig}.
 */
export interface PivotViewValueSpec {
  field: string;
  op: PivotAggregateOp;
  label?: string;
}

/** Persisted drilldown selection for Pivot view refresh restoration. */
export interface PivotDrilldownSelection {
  RowLabels?: string[];
  ColumnLabels?: string[];
  ColKey?: string;
}

/**
 * Configuration persisted for a Pivot view type (`PivotViewType`).
 */
export interface PivotViewConfig {
  /** Primary row grouping field names. */
  rowFields?: string[];
  /** Primary column grouping field names. */
  columnFields?: string[];
  /** Metric aggregations computed per cell. */
  values?: PivotViewValueSpec[];
  /** Label shown for blank/null dimension values. */
  blankLabel?: string;
  /** Whether to render column and grand total footer rows (default `true`). */
  showGrandTotals?: boolean;
  /** Legacy single-tab persisted drilldown selection (migrated into `drilldownTabs`). */
  drilldown?: PivotDrilldownSelection | null;
  /** Serializable open multi-tab drill-down slices (no raw record arrays). */
  drilldownTabs?: PersistedDrilldownTab[];
  /** Currently focused drill-down tab ID. */
  activeDrilldownTabId?: string | null;
  /** Vertical `<mj-split-pane>` drill-down bottom pane percentage (20–75). */
  drilldownSplitSize?: number;
}

/** Option item bound to `<mj-dropdown>` inside the Pivot property sheet. */
export interface PivotDropdownOption {
  Value: string;
  Label: string;
}

const PIVOT_OP_OPTIONS: readonly PivotDropdownOption[] = [
  { Value: 'count', Label: 'Count' },
  { Value: 'count_distinct', Label: 'Count Distinct' },
  { Value: 'sum', Label: 'Sum' },
  { Value: 'avg', Label: 'Average' },
  { Value: 'min', Label: 'Minimum' },
  { Value: 'max', Label: 'Maximum' },
];

/**
 * Configuration property sheet for {@link PivotViewType} implementing {@link IViewPropSheet}.
 * Uses searchable `<mj-dropdown [Filterable]="true">` pickers sorted by {@link ResolveSmartViewDefaults}.
 */
@Component({
  standalone: false,
  selector: 'mj-pivot-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="pivot-prop-sheet">
      <div class="pivot-prop-row">
        <span class="pivot-prop-label">Row dimension</span>
        <mj-dropdown
          AriaLabel="Row dimension"
          data-testid="pivot-row-field-select"
          [Data]="RowDimensionOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="PrimaryRowField"
          (ValueChange)="UpdateSingleRowField(AsString($event))">
        </mj-dropdown>
      </div>

      <div class="pivot-prop-row">
        <span class="pivot-prop-label">Column dimension</span>
        <mj-dropdown
          AriaLabel="Column dimension"
          data-testid="pivot-column-field-select"
          [Data]="ColumnDimensionOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="PrimaryColumnField"
          (ValueChange)="UpdateSingleColumnField(AsString($event))">
        </mj-dropdown>
      </div>

      <div class="pivot-prop-row">
        <span class="pivot-prop-label">Aggregation</span>
        <mj-dropdown
          AriaLabel="Aggregation"
          data-testid="pivot-op-select"
          [Data]="PivotOpOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="PrimaryMetric.op"
          (ValueChange)="UpdatePrimaryMetricOp(AsString($event))">
        </mj-dropdown>
      </div>

      <div class="pivot-prop-row">
        <span class="pivot-prop-label">Measure field</span>
        <mj-dropdown
          AriaLabel="Measure field"
          data-testid="pivot-value-field-select"
          [Data]="MeasureFieldOptions"
          TextField="Label"
          ValueField="Value"
          [ValuePrimitive]="true"
          [Filterable]="true"
          [ngModel]="PrimaryMetric.field"
          (ValueChange)="UpdatePrimaryMetricField(AsString($event))">
        </mj-dropdown>
      </div>
    </div>
  `,
  styles: [`
    .pivot-prop-sheet {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      padding: 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .pivot-prop-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 180px;
    }
    .pivot-prop-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
    }
  `],
})
export class PivotViewPropSheetComponent extends BaseAngularComponent implements IViewPropSheet<PivotViewConfig> {
  private _entity: EntityInfo | null = null;
  private _smartRowField: string | null = null;
  private _smartColField: string | null = null;

  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this.refreshFieldLists();
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input() config: PivotViewConfig = {};
  @Output() configChange = new EventEmitter<PivotViewConfig>();

  public readonly PivotOpOptions = PIVOT_OP_OPTIONS;

  /** Available grouping/dimension fields on the entity, ranked by smart suitability. */
  public DimensionFields: EntityFieldInfo[] = [];

  /** Available measure fields (numeric + fallback). */
  public MeasureFields: EntityFieldInfo[] = [];

  public RowDimensionOptions: PivotDropdownOption[] = [];
  public ColumnDimensionOptions: PivotDropdownOption[] = [];
  public MeasureFieldOptions: PivotDropdownOption[] = [];

  /** First configured row field name, or smart default dimension field when unconfigured. */
  get PrimaryRowField(): string {
    if (this.config?.rowFields !== undefined) {
      return this.config.rowFields[0] ?? '';
    }
    return this._smartRowField ?? this.DimensionFields[0]?.Name ?? '';
  }

  /** First configured column field name, or smart secondary dimension field when unconfigured. */
  get PrimaryColumnField(): string {
    if (this.config?.columnFields !== undefined) {
      return this.config.columnFields[0] ?? '';
    }
    return this._smartColField ?? this.DimensionFields[1]?.Name ?? '';
  }

  /** First configured metric definition, defaulting to count(`*`). */
  get PrimaryMetric(): PivotViewValueSpec {
    return this.config?.values?.[0] ?? { field: '*', op: 'count', label: 'Count' };
  }

  /** Converts a UI config to the L0 engine's {@link PivotValueConfig} array. */
  public static ToEngineValues(config: PivotViewConfig | undefined): PivotValueConfig[] {
    const specs = config?.values?.length
      ? config.values
      : [{ field: '*', op: 'count' as PivotAggregateOp, label: 'Count' }];
    return specs.map((s) => ({
      Field: s.field || '*',
      Op: s.op ?? 'count',
      Label: s.label,
    }));
  }

  /** Updates the single primary row dimension. */
  public UpdateSingleRowField(fieldName: string): void {
    this.patch({ rowFields: fieldName ? [fieldName] : [] });
  }

  /** Updates the single primary column dimension. */
  public UpdateSingleColumnField(fieldName: string): void {
    this.patch({ columnFields: fieldName ? [fieldName] : [] });
  }

  /** Updates the aggregation operator on the primary metric. */
  public UpdatePrimaryMetricOp(opRaw: string): void {
    const op = (opRaw || 'count') as PivotAggregateOp;
    const current = this.PrimaryMetric;
    const field = op === 'count' && !current.field ? '*' : current.field;
    this.patch({
      values: [{ field, op, label: this.formatMetricLabel(op, field) }],
    });
  }

  /** Updates the measure field on the primary metric. */
  public UpdatePrimaryMetricField(field: string): void {
    const current = this.PrimaryMetric;
    const op: PivotAggregateOp = field === '*' && current.op !== 'count' ? 'count' : current.op;
    this.patch({
      values: [{ field: field || '*', op, label: this.formatMetricLabel(op, field || '*') }],
    });
  }

  public AsString(val: unknown): string {
    return typeof val === 'string' ? val : '';
  }

  private patch(change: Partial<PivotViewConfig>): void {
    this.config = { ...(this.config ?? {}), ...change };
    this.configChange.emit(this.config);
  }

  private formatMetricLabel(op: PivotAggregateOp, field: string): string {
    if (op === 'count' && field === '*') {
      return 'Count';
    }
    return `${op}(${field})`;
  }

  private refreshFieldLists(): void {
    if (!this._entity) {
      this.DimensionFields = [];
      this.MeasureFields = [];
      this.RowDimensionOptions = [{ Value: '', Label: '(single total row)' }];
      this.ColumnDimensionOptions = [{ Value: '', Label: '(total column only)' }];
      this.MeasureFieldOptions = [{ Value: '*', Label: 'All Records (*)' }];
      this._smartRowField = null;
      this._smartColField = null;
      return;
    }
    const user: UserInfo | undefined = this.ProviderToUse?.CurrentUser;
    const defaults = ResolveSmartViewDefaults(this._entity, user);
    this._smartRowField = defaults.PivotRowField;
    this._smartColField = defaults.PivotColumnField;

    this.DimensionFields = defaults.RankedCategoricalFields.map((c) => c.Field);
    const rankedNumeric = defaults.RankedMeasureFields.map((m) => m.Field);
    this.MeasureFields = rankedNumeric.length > 0 ? rankedNumeric : this.DimensionFields;

    const dimOptions: PivotDropdownOption[] = defaults.RankedCategoricalFields.map((c) => ({
      Value: c.Field.Name,
      Label: c.IsRecommended ? `★ ${c.Field.DisplayNameOrName}` : c.Field.DisplayNameOrName,
    }));
    this.RowDimensionOptions = [{ Value: '', Label: '(single total row)' }, ...dimOptions];
    this.ColumnDimensionOptions = [{ Value: '', Label: '(total column only)' }, ...dimOptions];
    this.MeasureFieldOptions = [
      { Value: '*', Label: 'All Records (*)' },
      ...(defaults.RankedMeasureFields.length > 0
        ? defaults.RankedMeasureFields.map((m) => ({
            Value: m.Field.Name,
            Label: m.IsRecommended ? `★ ${m.Field.DisplayNameOrName}` : m.Field.DisplayNameOrName,
          }))
        : dimOptions),
    ];
  }
}
