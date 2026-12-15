import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ChartDateBucket,
  NormalizePivotCellVisualization,
  PivotAggregateOp,
  PivotNumberFormat,
  PivotShowAs,
  PivotValueConfig,
  ResolveSmartViewDefaults,
} from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';
import { PersistedDrilldownTab } from './drilldown-tabs.helper';

/** Visual overlay applied to pivot data cells. */
export type PivotCellVisualization = 'none' | 'heatmap' | 'databars';

/**
 * Serializable value metric entry stored inside {@link PivotViewConfig}.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface PivotViewValueSpec {
  field: string;
  op: PivotAggregateOp;
  label?: string;
  showAs?: PivotShowAs;
  format?: PivotNumberFormat;
  currencyCode?: string;
  decimals?: number;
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
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface PivotViewConfig {
  /** Primary row grouping field names (supports multi-level row hierarchies). */
  rowFields?: string[];
  /** Primary column grouping field names. */
  columnFields?: string[];
  /** Metric aggregations computed per cell (supports multiple metrics, ShowAs, Format). */
  values?: PivotViewValueSpec[];
  /** Label shown for blank/null dimension values. */
  blankLabel?: string;
  /** Whether to render column and grand total footer rows (default `true`). */
  showGrandTotals?: boolean;
  /** Whether to emit collapsible parent subtotal rows for multi-level row hierarchies (default `true` when >1 row field). */
  showSubtotals?: boolean;
  /** Serialized parent row keys currently collapsed in multi-level row hierarchies. */
  collapsedRowKeys?: string[];
  /** Optional date bucketing granularity per dimension field name. */
  dateBuckets?: Record<string, ChartDateBucket>;
  /** Conditional cell visualization (`'none' | 'heatmap' | 'databars'`, default `'none'`). */
  cellVisualization?: PivotCellVisualization;
  /** @deprecated Legacy alias normalized into `cellVisualization` by {@link NormalizePivotCellVisualization}. */
  heatmapMode?: 'none' | 'heatmap' | 'data_bars' | 'databars';
  /** Row sort direction (`'asc' | 'desc'`, default `'asc'`). */
  sortDirection?: 'asc' | 'desc';
  /** Compact Home Dashboard / Docs / Slides card mode (hides toolbar and Field Wells chrome). */
  compactCardMode?: boolean;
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

const PIVOT_SHOW_AS_OPTIONS: readonly PivotDropdownOption[] = [
  { Value: 'value', Label: 'Value' },
  { Value: 'percent_of_row', Label: '% of Row' },
  { Value: 'percent_of_col', Label: '% of Column' },
  { Value: 'percent_of_total', Label: '% of Total' },
];

const PIVOT_FORMAT_OPTIONS: readonly PivotDropdownOption[] = [
  { Value: 'number', Label: 'Number' },
  { Value: 'currency', Label: 'Currency ($)' },
  { Value: 'percent', Label: 'Percent (%)' },
  { Value: 'compact', Label: 'Compact (1.2K)' },
  { Value: 'integer', Label: 'Integer' },
];

const PIVOT_DATE_BUCKET_OPTIONS: readonly PivotDropdownOption[] = [
  { Value: '', Label: 'Exact' },
  { Value: 'day', Label: 'Day' },
  { Value: 'week', Label: 'Week' },
  { Value: 'month', Label: 'Month' },
  { Value: 'quarter', Label: 'Quarter' },
  { Value: 'year', Label: 'Year' },
];

/**
 * Next-Gen Pivot Field Wells & Configuration property sheet implementing {@link IViewPropSheet}.
 * Supports multi-level row/column hierarchies, date bucketing, multiple value metrics with
 * `ShowAs` + `Format`, subtotal/grand-total toggles, and works both inside the collapsible
 * right-hand Field Wells drawer (`DrawerMode = true`) and standalone in config panels.
 */
@Component({
  standalone: false,
  selector: 'mj-pivot-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="pivot-prop-sheet" [class.pivot-prop-sheet--drawer]="DrawerMode">
      <!-- ROWS (HIERARCHY) WELL -->
      <section class="pivot-well-section" data-testid="pivot-rows-well">
        <div class="pivot-well-header">
          <span class="pivot-well-title">ROWS (HIERARCHY)</span>
          <button
            type="button"
            class="pivot-well-add-btn"
            data-testid="pivot-add-row-btn"
            [disabled]="AvailableRowFieldsToAdd.length === 0"
            (click)="AddNextRowField()">
            + Add
          </button>
        </div>

        <div class="pivot-well-item">
          <mj-dropdown
            AriaLabel="Row dimension"
            data-testid="pivot-row-field-select"
            [Data]="RowDimensionOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="PrimaryRowField"
            (ValueChange)="UpdateRowFieldAt(0, AsString($event))">
          </mj-dropdown>
          @if (IsDateField(PrimaryRowField)) {
            <mj-dropdown
              class="pivot-bucket-select"
              AriaLabel="Row date bucket"
              data-testid="pivot-row-date-bucket-select"
              [Data]="DateBucketOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="GetDateBucket(PrimaryRowField)"
              (ValueChange)="UpdateDateBucket(PrimaryRowField, AsString($event))">
            </mj-dropdown>
          }
        </div>

        @for (rowField of ExtraRowFields; track rowField; let idx = $index) {
          <div class="pivot-well-chip" data-testid="pivot-extra-row-chip">
            <span class="pivot-well-chip-name">{{ GetFieldDisplayName(rowField) }}</span>
            @if (IsDateField(rowField)) {
              <mj-dropdown
                class="pivot-bucket-select"
                AriaLabel="Date bucket"
                [Data]="DateBucketOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [ngModel]="GetDateBucket(rowField)"
                (ValueChange)="UpdateDateBucket(rowField, AsString($event))">
              </mj-dropdown>
            }
            <div class="pivot-well-chip-actions">
              <button type="button" class="pivot-icon-btn" title="Move up" (click)="MoveRowField(idx + 1, -1)">
                <i class="fa-solid fa-chevron-up" aria-hidden="true"></i>
              </button>
              <button type="button" class="pivot-icon-btn" title="Remove row level" data-testid="pivot-remove-row-btn" (click)="RemoveRowFieldAt(idx + 1)">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        }
      </section>

      <!-- COLUMNS WELL -->
      <section class="pivot-well-section" data-testid="pivot-columns-well">
        <div class="pivot-well-header">
          <span class="pivot-well-title">COLUMNS</span>
          <button
            type="button"
            class="pivot-well-add-btn"
            data-testid="pivot-add-col-btn"
            [disabled]="AvailableColumnFieldsToAdd.length === 0"
            (click)="AddNextColumnField()">
            + Add
          </button>
        </div>

        <div class="pivot-well-item">
          <mj-dropdown
            AriaLabel="Column dimension"
            data-testid="pivot-column-field-select"
            [Data]="ColumnDimensionOptions"
            TextField="Label"
            ValueField="Value"
            [ValuePrimitive]="true"
            [Filterable]="true"
            [ngModel]="PrimaryColumnField"
            (ValueChange)="UpdateColumnFieldAt(0, AsString($event))">
          </mj-dropdown>
          @if (IsDateField(PrimaryColumnField)) {
            <mj-dropdown
              class="pivot-bucket-select"
              AriaLabel="Column date bucket"
              data-testid="pivot-col-date-bucket-select"
              [Data]="DateBucketOptions"
              TextField="Label"
              ValueField="Value"
              [ValuePrimitive]="true"
              [ngModel]="GetDateBucket(PrimaryColumnField)"
              (ValueChange)="UpdateDateBucket(PrimaryColumnField, AsString($event))">
            </mj-dropdown>
          }
        </div>

        @for (colField of ExtraColumnFields; track colField; let idx = $index) {
          <div class="pivot-well-chip" data-testid="pivot-extra-col-chip">
            <span class="pivot-well-chip-name">{{ GetFieldDisplayName(colField) }}</span>
            <div class="pivot-well-chip-actions">
              <button type="button" class="pivot-icon-btn" title="Move up" (click)="MoveColumnField(idx + 1, -1)">
                <i class="fa-solid fa-chevron-up" aria-hidden="true"></i>
              </button>
              <button type="button" class="pivot-icon-btn" title="Remove column level" (click)="RemoveColumnFieldAt(idx + 1)">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        }
      </section>

      <!-- VALUES (MEASURES) WELL -->
      <section class="pivot-well-section" data-testid="pivot-values-well">
        <div class="pivot-well-header">
          <span class="pivot-well-title">VALUES (MEASURES)</span>
          <button
            type="button"
            class="pivot-well-add-btn"
            data-testid="pivot-add-metric-btn"
            (click)="AddMetric()">
            + Add
          </button>
        </div>

        @for (metric of EffectiveMetrics; track $index; let mi = $index) {
          <div class="pivot-metric-card" data-testid="pivot-metric-card">
            <div class="pivot-metric-row">
              <mj-dropdown
                AriaLabel="Aggregation"
                [attr.data-testid]="mi === 0 ? 'pivot-op-select' : 'pivot-op-select-' + mi"
                [Data]="PivotOpOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [Filterable]="true"
                [ngModel]="metric.op"
                (ValueChange)="UpdateMetricAt(mi, { op: AsOp($event) })">
              </mj-dropdown>
              <mj-dropdown
                AriaLabel="Measure field"
                [attr.data-testid]="mi === 0 ? 'pivot-value-field-select' : 'pivot-value-field-select-' + mi"
                [Data]="MeasureFieldOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [Filterable]="true"
                [ngModel]="metric.field"
                (ValueChange)="UpdateMetricAt(mi, { field: AsString($event) || '*' })">
              </mj-dropdown>
              @if (EffectiveMetrics.length > 1) {
                <button
                  type="button"
                  class="pivot-icon-btn"
                  title="Remove measure"
                  data-testid="pivot-remove-metric-btn"
                  (click)="RemoveMetricAt(mi)">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              }
            </div>
            <div class="pivot-metric-row pivot-metric-row--sub">
              <mj-dropdown
                AriaLabel="Show values as"
                [attr.data-testid]="mi === 0 ? 'pivot-show-as-select' : 'pivot-show-as-select-' + mi"
                [Data]="ShowAsOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [ngModel]="metric.showAs ?? 'value'"
                (ValueChange)="UpdateMetricAt(mi, { showAs: AsShowAs($event) })">
              </mj-dropdown>
              <mj-dropdown
                AriaLabel="Number format"
                [attr.data-testid]="mi === 0 ? 'pivot-format-select' : 'pivot-format-select-' + mi"
                [Data]="FormatOptions"
                TextField="Label"
                ValueField="Value"
                [ValuePrimitive]="true"
                [ngModel]="metric.format ?? 'number'"
                (ValueChange)="UpdateMetricAt(mi, { format: AsFormat($event) })">
              </mj-dropdown>
            </div>
          </div>
        }
      </section>

      <!-- DISPLAY OPTIONS -->
      <section class="pivot-well-section" data-testid="pivot-display-options">
        <div class="pivot-well-header">
          <span class="pivot-well-title">DISPLAY OPTIONS</span>
        </div>

        <label class="pivot-toggle-row">
          <span class="pivot-toggle-label">Row Subtotals</span>
          <input
            type="checkbox"
            class="pivot-toggle-input"
            data-testid="pivot-subtotals-toggle"
            [checked]="config.showSubtotals !== false"
            (change)="ToggleSubtotals($event)" />
        </label>

        <label class="pivot-toggle-row">
          <span class="pivot-toggle-label">Sticky Grand Totals</span>
          <input
            type="checkbox"
            class="pivot-toggle-input"
            data-testid="pivot-grand-totals-toggle"
            [checked]="config.showGrandTotals !== false"
            (change)="ToggleGrandTotals($event)" />
        </label>

        <div class="pivot-toggle-row">
          <span class="pivot-toggle-label">Cell Visual</span>
          <div class="pivot-seg-group" role="group" aria-label="Cell visualization">
            <button
              type="button"
              class="pivot-seg-btn"
              data-testid="pivot-prop-viz-none"
              [class.active]="EffectiveCellVisualization === 'none'"
              (click)="UpdateCellVisualization('none')">Plain</button>
            <button
              type="button"
              class="pivot-seg-btn"
              data-testid="pivot-prop-viz-heatmap"
              [class.active]="EffectiveCellVisualization === 'heatmap'"
              (click)="UpdateCellVisualization('heatmap')">Heatmap</button>
            <button
              type="button"
              class="pivot-seg-btn"
              data-testid="pivot-prop-viz-databars"
              [class.active]="EffectiveCellVisualization === 'databars'"
              (click)="UpdateCellVisualization('databars')">Data Bars</button>
          </div>
        </div>

        <div class="pivot-toggle-row">
          <span class="pivot-toggle-label">Row Sort</span>
          <div class="pivot-seg-group">
            <button
              type="button"
              class="pivot-seg-btn"
              [class.active]="(config.sortDirection ?? 'asc') === 'asc'"
              (click)="UpdateSortDirection('asc')">A–Z</button>
            <button
              type="button"
              class="pivot-seg-btn"
              [class.active]="config.sortDirection === 'desc'"
              (click)="UpdateSortDirection('desc')">Z–A</button>
          </div>
        </div>
      </section>
    </div>
  `,
  styles: [`
    .pivot-prop-sheet {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      padding: 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .pivot-prop-sheet--drawer {
      flex-direction: column;
      flex-wrap: nowrap;
      border-bottom: none;
      background: transparent;
      padding: 12px;
      gap: 16px;
    }
    .pivot-well-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 210px;
      flex: 1 1 220px;
    }
    .pivot-prop-sheet--drawer .pivot-well-section {
      flex: 0 0 auto;
      min-width: 0;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--mj-border-subtle);
    }
    .pivot-prop-sheet--drawer .pivot-well-section:last-child {
      border-bottom: none;
      padding-bottom: 0;
    }
    .pivot-well-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pivot-well-title {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.05em;
      color: var(--mj-text-muted);
    }
    .pivot-well-add-btn {
      border: none;
      background: transparent;
      color: var(--mj-brand-primary);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      padding: 2px 6px;
      border-radius: 4px;
    }
    .pivot-well-add-btn:hover:not(:disabled) {
      background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
    }
    .pivot-well-add-btn:disabled {
      opacity: 0.4;
      cursor: default;
    }
    .pivot-well-item {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .pivot-well-chip {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      font-size: 12px;
      color: var(--mj-text-primary);
    }
    .pivot-well-chip-name {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    .pivot-well-chip-actions {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }
    .pivot-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--mj-text-muted);
      cursor: pointer;
      font-size: 11px;
    }
    .pivot-icon-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .pivot-metric-card {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px;
      border-radius: 8px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
    }
    .pivot-metric-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .pivot-metric-row > mj-dropdown {
      flex: 1 1 0;
      min-width: 0;
    }
    .pivot-toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--mj-text-primary);
      cursor: pointer;
    }
    .pivot-toggle-label {
      font-weight: 500;
    }
    .pivot-toggle-input {
      accent-color: var(--mj-brand-primary);
      width: 15px;
      height: 15px;
      cursor: pointer;
    }
    .pivot-seg-group {
      display: inline-flex;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      overflow: hidden;
      background: var(--mj-bg-surface);
    }
    .pivot-seg-btn {
      border: none;
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      cursor: pointer;
    }
    .pivot-seg-btn.active {
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }
  `],
})
export class PivotViewPropSheetComponent extends BaseAngularComponent implements IViewPropSheet<PivotViewConfig> {
  private _entity: EntityInfo | null = null;
  private _smartRowField: string | null = null;
  private _smartColField: string | null = null;

  @Input() DrawerMode = false;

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
  public readonly ShowAsOptions = PIVOT_SHOW_AS_OPTIONS;
  public readonly FormatOptions = PIVOT_FORMAT_OPTIONS;
  public readonly DateBucketOptions = PIVOT_DATE_BUCKET_OPTIONS;

  /** Available grouping/dimension fields on the entity, ranked by smart suitability. */
  public DimensionFields: EntityFieldInfo[] = [];

  /** Available measure fields (numeric + fallback). */
  public MeasureFields: EntityFieldInfo[] = [];

  public RowDimensionOptions: PivotDropdownOption[] = [];
  public ColumnDimensionOptions: PivotDropdownOption[] = [];
  public MeasureFieldOptions: PivotDropdownOption[] = [];

  /** Active row field hierarchy (explicit config or smart default). */
  get EffectiveRowFields(): string[] {
    if (Array.isArray(this.config?.rowFields)) {
      return [...this.config.rowFields];
    }
    const primary = this._smartRowField ?? this.DimensionFields[0]?.Name;
    return primary ? [primary] : [];
  }

  /** Active column fields (explicit config or smart default). */
  get EffectiveColumnFields(): string[] {
    if (Array.isArray(this.config?.columnFields)) {
      return [...this.config.columnFields];
    }
    const primary = this._smartColField ?? this.DimensionFields[1]?.Name;
    return primary ? [primary] : [];
  }

  /** First configured row field name, or smart default dimension field when unconfigured. */
  get PrimaryRowField(): string {
    return this.EffectiveRowFields[0] ?? '';
  }

  /** Secondary+ row fields beyond level 0. */
  get ExtraRowFields(): string[] {
    return this.EffectiveRowFields.slice(1);
  }

  /** First configured column field name, or smart secondary dimension field when unconfigured. */
  get PrimaryColumnField(): string {
    return this.EffectiveColumnFields[0] ?? '';
  }

  /** Secondary+ column fields beyond level 0. */
  get ExtraColumnFields(): string[] {
    return this.EffectiveColumnFields.slice(1);
  }

  /** Normalized cell visualization mode supporting both canonical `cellVisualization` and legacy `heatmapMode`. */
  get EffectiveCellVisualization(): PivotCellVisualization {
    return NormalizePivotCellVisualization(this.config as Record<string, unknown>);
  }

  /** Active metrics list (defaults to single Count metric). */
  get EffectiveMetrics(): PivotViewValueSpec[] {
    return Array.isArray(this.config?.values) && this.config.values.length > 0
      ? this.config.values
      : [{ field: '*', op: 'count', label: 'Count' }];
  }

  /** First configured metric definition, defaulting to count(`*`). */
  get PrimaryMetric(): PivotViewValueSpec {
    return this.EffectiveMetrics[0];
  }

  /** Dimension fields not yet used in Rows. */
  get AvailableRowFieldsToAdd(): EntityFieldInfo[] {
    const used = new Set(this.EffectiveRowFields.map((f) => f.toLowerCase()));
    return this.DimensionFields.filter((f) => !used.has(f.Name.toLowerCase()));
  }

  /** Dimension fields not yet used in Columns. */
  get AvailableColumnFieldsToAdd(): EntityFieldInfo[] {
    const used = new Set(this.EffectiveColumnFields.map((f) => f.toLowerCase()));
    return this.DimensionFields.filter((f) => !used.has(f.Name.toLowerCase()));
  }

  /** Converts a UI config to the L0 engine's {@link PivotValueConfig} array. */
  public static ToEngineValues(config: PivotViewConfig | undefined): PivotValueConfig[] {
    const specs = Array.isArray(config?.values) && config.values.length > 0
      ? config.values
      : [{ field: '*', op: 'count' as PivotAggregateOp, label: 'Count' }];
    return specs.map((s) => ({
      Field: s.field || '*',
      Op: s.op ?? 'count',
      Label: s.label,
      ShowAs: s.showAs,
      Format: s.format,
      CurrencyCode: s.currencyCode,
      Decimals: s.decimals,
    }));
  }

  public GetFieldDisplayName(fieldName: string): string {
    const f = this._entity?.Fields.find((x) => x.Name.toLowerCase() === fieldName.toLowerCase());
    return f?.DisplayNameOrName ?? fieldName;
  }

  public IsDateField(fieldName: string): boolean {
    if (!fieldName || !this._entity) return false;
    const f = this._entity.Fields.find((x) => x.Name.toLowerCase() === fieldName.toLowerCase());
    if (!f) return false;
    return IsDateOnlySQLType(f.Type) || f.Type?.toLowerCase().includes('date') === true;
  }

  public GetDateBucket(fieldName: string): string {
    return this.config?.dateBuckets?.[fieldName] ?? '';
  }

  public UpdateDateBucket(fieldName: string, bucketRaw: string): void {
    if (!fieldName) return;
    const next = { ...(this.config?.dateBuckets ?? {}) };
    if (bucketRaw) {
      next[fieldName] = bucketRaw as ChartDateBucket;
    } else {
      delete next[fieldName];
    }
    this.patch({ dateBuckets: next });
  }

  /** Updates the single primary row dimension (kept for backward compatibility). */
  public UpdateSingleRowField(fieldName: string): void {
    this.patch({ rowFields: fieldName ? [fieldName] : [] });
  }

  /** Updates the single primary column dimension (kept for backward compatibility). */
  public UpdateSingleColumnField(fieldName: string): void {
    this.patch({ columnFields: fieldName ? [fieldName] : [] });
  }

  public UpdateRowFieldAt(index: number, fieldName: string): void {
    const next = [...this.EffectiveRowFields];
    if (!fieldName) {
      next.splice(index, 1);
    } else {
      next[index] = fieldName;
    }
    this.patch({ rowFields: next.filter(Boolean) });
  }

  public AddNextRowField(): void {
    const candidate = this.AvailableRowFieldsToAdd[0];
    if (!candidate) return;
    this.patch({
      rowFields: [...this.EffectiveRowFields, candidate.Name],
      showSubtotals: this.config.showSubtotals ?? true,
    });
  }

  public RemoveRowFieldAt(index: number): void {
    const next = [...this.EffectiveRowFields];
    next.splice(index, 1);
    this.patch({ rowFields: next });
  }

  public MoveRowField(index: number, delta: number): void {
    const next = [...this.EffectiveRowFields];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    this.patch({ rowFields: next });
  }

  public UpdateColumnFieldAt(index: number, fieldName: string): void {
    const next = [...this.EffectiveColumnFields];
    if (!fieldName) {
      next.splice(index, 1);
    } else {
      next[index] = fieldName;
    }
    this.patch({ columnFields: next.filter(Boolean) });
  }

  public AddNextColumnField(): void {
    const candidate = this.AvailableColumnFieldsToAdd[0];
    if (!candidate) return;
    this.patch({ columnFields: [...this.EffectiveColumnFields, candidate.Name] });
  }

  public RemoveColumnFieldAt(index: number): void {
    const next = [...this.EffectiveColumnFields];
    next.splice(index, 1);
    this.patch({ columnFields: next });
  }

  public MoveColumnField(index: number, delta: number): void {
    const next = [...this.EffectiveColumnFields];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    this.patch({ columnFields: next });
  }

  /** Updates the aggregation operator on the primary metric (kept for backward compatibility). */
  public UpdatePrimaryMetricOp(opRaw: string): void {
    this.UpdateMetricAt(0, { op: this.AsOp(opRaw) });
  }

  /** Updates the measure field on the primary metric (kept for backward compatibility). */
  public UpdatePrimaryMetricField(field: string): void {
    this.UpdateMetricAt(0, { field: field || '*' });
  }

  public UpdateMetricAt(index: number, patchSpec: Partial<PivotViewValueSpec>): void {
    const next = this.EffectiveMetrics.map((m) => ({ ...m }));
    const cur = next[index] ?? { field: '*', op: 'count' as PivotAggregateOp };
    const merged: PivotViewValueSpec = { ...cur, ...patchSpec };
    if (merged.field === '*' && merged.op !== 'count') {
      merged.op = 'count';
    }
    merged.label = this.formatMetricLabel(merged.op, merged.field, merged.showAs);
    next[index] = merged;
    this.patch({ values: next });
  }

  public AddMetric(): void {
    const existing = this.EffectiveMetrics.map((m) => ({ ...m }));
    const firstNumeric = this.MeasureFields[0]?.Name;
    const nextSpec: PivotViewValueSpec = existing.length === 1 && existing[0].showAs !== 'percent_of_row'
      ? {
          field: existing[0].field,
          op: existing[0].op,
          showAs: 'percent_of_row',
          format: 'percent',
          label: '% Row',
        }
      : {
          field: firstNumeric ?? '*',
          op: firstNumeric ? 'sum' : 'count',
          label: firstNumeric ? `sum(${firstNumeric})` : 'Count',
        };
    this.patch({ values: [...existing, nextSpec] });
  }

  public RemoveMetricAt(index: number): void {
    const next = this.EffectiveMetrics.filter((_, i) => i !== index);
    if (next.length > 0) {
      this.patch({ values: next });
    }
  }

  public ToggleSubtotals(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.patch({ showSubtotals: checked });
  }

  public ToggleGrandTotals(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.patch({ showGrandTotals: checked });
  }

  public UpdateCellVisualization(mode: PivotCellVisualization): void {
    const { heatmapMode: _legacyHeatmapMode, ...rest } = this.config ?? {};
    this.config = { ...rest, cellVisualization: mode };
    this.configChange.emit(this.config);
  }

  public UpdateSortDirection(dir: 'asc' | 'desc'): void {
    this.patch({ sortDirection: dir });
  }

  public AsString(val: unknown): string {
    return typeof val === 'string' ? val : '';
  }

  public AsOp(val: unknown): PivotAggregateOp {
    const s = typeof val === 'string' ? val : 'count';
    return (s || 'count') as PivotAggregateOp;
  }

  public AsShowAs(val: unknown): PivotShowAs {
    const s = typeof val === 'string' ? val : 'value';
    return (s || 'value') as PivotShowAs;
  }

  public AsFormat(val: unknown): PivotNumberFormat {
    const s = typeof val === 'string' ? val : 'number';
    return (s || 'number') as PivotNumberFormat;
  }

  private patch(change: Partial<PivotViewConfig>): void {
    this.config = { ...(this.config ?? {}), ...change };
    this.configChange.emit(this.config);
  }

  private formatMetricLabel(op: PivotAggregateOp, field: string, showAs?: PivotShowAs): string {
    const base = op === 'count' && field === '*' ? 'Count' : `${op}(${field})`;
    switch (showAs) {
      case 'percent_of_row':
        return `% Row (${base})`;
      case 'percent_of_col':
        return `% Col (${base})`;
      case 'percent_of_total':
        return `% Total (${base})`;
      default:
        return base;
    }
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
