import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { PivotAggregateOp, PivotValueConfig } from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';

/**
 * Serializable value metric entry stored inside {@link PivotViewConfig}.
 */
export interface PivotViewValueSpec {
  field: string;
  op: PivotAggregateOp;
  label?: string;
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
}

const NUMERIC_SQL_TYPES = new Set([
  'int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real', 'money', 'smallmoney', 'integer', 'double precision',
]);

/**
 * Configuration property sheet for {@link PivotViewType} implementing {@link IViewPropSheet}.
 */
@Component({
  standalone: false,
  selector: 'mj-pivot-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="pivot-prop-sheet">
      <label class="pivot-prop-row">
        <span>Row dimension</span>
        <select
          class="mj-input"
          data-testid="pivot-row-field-select"
          [value]="PrimaryRowField"
          (change)="UpdateSingleRowField(ReadSelectValue($event))">
          <option value="">(single total row)</option>
          @for (field of DimensionFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === PrimaryRowField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

      <label class="pivot-prop-row">
        <span>Column dimension</span>
        <select
          class="mj-input"
          data-testid="pivot-column-field-select"
          [value]="PrimaryColumnField"
          (change)="UpdateSingleColumnField(ReadSelectValue($event))">
          <option value="">(total column only)</option>
          @for (field of DimensionFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === PrimaryColumnField">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>

      <label class="pivot-prop-row">
        <span>Aggregation</span>
        <select
          class="mj-input"
          data-testid="pivot-op-select"
          [value]="PrimaryMetric.op"
          (change)="UpdatePrimaryMetricOp(ReadSelectValue($event))">
          <option value="count">Count</option>
          <option value="count_distinct">Count Distinct</option>
          <option value="sum">Sum</option>
          <option value="avg">Average</option>
          <option value="min">Minimum</option>
          <option value="max">Maximum</option>
        </select>
      </label>

      <label class="pivot-prop-row">
        <span>Measure field</span>
        <select
          class="mj-input"
          data-testid="pivot-value-field-select"
          [value]="PrimaryMetric.field"
          (change)="UpdatePrimaryMetricField(ReadSelectValue($event))">
          <option value="*">All Records (*)</option>
          @for (field of MeasureFields; track field.Name) {
            <option [value]="field.Name" [selected]="field.Name === PrimaryMetric.field">
              {{ field.DisplayNameOrName }}
            </option>
          }
        </select>
      </label>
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
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-secondary);
      min-width: 160px;
    }
  `],
})
export class PivotViewPropSheetComponent extends BaseAngularComponent implements IViewPropSheet<PivotViewConfig> {
  private _entity: EntityInfo | null = null;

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

  /** Available grouping/dimension fields on the entity. */
  public DimensionFields: EntityFieldInfo[] = [];

  /** Available measure fields (numeric + identifier fields). */
  public MeasureFields: EntityFieldInfo[] = [];

  /** First configured row field name, or default dimension field when unconfigured. */
  get PrimaryRowField(): string {
    if (this.config?.rowFields !== undefined) {
      return this.config.rowFields[0] ?? '';
    }
    return this.DimensionFields[0]?.Name ?? '';
  }

  /** First configured column field name, or secondary dimension field when unconfigured. */
  get PrimaryColumnField(): string {
    if (this.config?.columnFields !== undefined) {
      return this.config.columnFields[0] ?? '';
    }
    return this.DimensionFields[1]?.Name ?? '';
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
    const op = opRaw as PivotAggregateOp;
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

  /** Reads a `<select>` value cleanly. */
  public ReadSelectValue(event: Event): string {
    const target = event.target as HTMLSelectElement | null;
    return target?.value ?? '';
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
      return;
    }
    const user: UserInfo | undefined = this.ProviderToUse?.CurrentUser;
    const denied = user
      ? new Set(Array.from(this._entity.GetDeniedReadFields(user)).map((n) => n.toLowerCase()))
      : new Set<string>();
    const visibleFields = this._entity.Fields.filter(
      (f) => !f.Name.startsWith('__mj_') && !denied.has(f.Name.toLowerCase())
    );
    this.DimensionFields = visibleFields.filter((f) => !f.IsPrimaryKey);
    const numeric = visibleFields.filter((f) => NUMERIC_SQL_TYPES.has((f.Type ?? '').toLowerCase()));
    this.MeasureFields = numeric.length > 0 ? numeric : visibleFields;
  }
}
