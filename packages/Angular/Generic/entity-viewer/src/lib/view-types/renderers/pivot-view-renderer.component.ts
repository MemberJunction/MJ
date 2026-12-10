import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { BuildPkString, PivotAggregatorEngine, PivotTableProjection } from '@memberjunction/viewing-core';
import { IViewRenderer, ViewDataRequest } from '../view-type.contracts';
import { PivotViewConfig, PivotViewPropSheetComponent } from './pivot-view-prop-sheet.component';

/**
 * Pure-TypeScript/Angular cross-tabulation pivot view renderer (`PivotViewType`) implementing
 * {@link IViewRenderer}. Consumes `@memberjunction/viewing-core`'s {@link PivotAggregatorEngine}
 * for multi-dimensional bucketing, FLS filtering, row/column totals, and grand totals, and
 * supports interactive cell drilldown.
 */
@Component({
  standalone: false,
  selector: 'mj-pivot-view-renderer',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pivot-view-shell">
      <div class="pivot-view-toolbar">
        <div class="pivot-toolbar-left">
          <i class="fa-solid fa-table-cells" aria-hidden="true"></i>
          <span class="pivot-summary-text">
            {{ Projection.Rows.length }} row groups × {{ Projection.ColumnKeys.length }} columns
            ({{ Projection.TotalInputRecords }} records)
          </span>
        </div>
        <div class="pivot-toolbar-right">
          <button
            mjButton
            type="button"
            Variant="outline"
            Size="sm"
            AriaLabel="Pivot settings"
            [Toggleable]="true"
            [(Selected)]="ShowSettings"
            (click)="Cdr.markForCheck()">
            <i class="fa-solid fa-sliders" aria-hidden="true"></i>
            <span>Settings</span>
          </button>
        </div>
      </div>

      @if (ShowSettings) {
        <mj-pivot-view-prop-sheet
          [entity]="entity"
          [config]="config"
          (configChange)="OnPropSheetConfigChange($event)">
        </mj-pivot-view-prop-sheet>
      }

      @if (Projection.OmittedFlsFields.length > 0) {
        <div class="pivot-fls-notice" role="status">
          <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
          <span>Omitted restricted fields: {{ Projection.OmittedFlsFields.join(', ') }}</span>
        </div>
      }

      @if (Projection.Rows.length === 0) {
        <div class="pivot-empty-wrap">
          <mj-empty-state
            Icon="fa-solid fa-table-cells"
            Title="No records to cross-tabulate"
            Message="Adjust filters or assign row and column dimensions in Pivot settings." />
        </div>
      } @else {
        <div class="pivot-table-scroll">
          <table class="pivot-table" data-testid="pivot-matrix-table">
            <thead>
              <tr>
                @for (rowField of Projection.RowFields; track rowField) {
                  <th class="pivot-row-header" scope="col">{{ rowField }}</th>
                }
                @if (Projection.RowFields.length === 0) {
                  <th class="pivot-row-header" scope="col">Summary</th>
                }
                @for (colKey of Projection.ColumnKeys; track colKey; let ci = $index) {
                  <th
                    class="pivot-col-header"
                    scope="col"
                    [attr.colspan]="Projection.MetricLabels.length">
                    {{ FormatColumnHeader(ci) }}
                  </th>
                }
                <th
                  class="pivot-col-header pivot-total-header"
                  scope="col"
                  [attr.colspan]="Projection.MetricLabels.length">
                  Row Total
                </th>
              </tr>
              @if (Projection.MetricLabels.length > 1) {
                <tr>
                  @for (rowField of Projection.RowFields; track rowField) {
                    <th class="pivot-metric-sub"></th>
                  }
                  @if (Projection.RowFields.length === 0) {
                    <th class="pivot-metric-sub"></th>
                  }
                  @for (colKey of Projection.ColumnKeys; track colKey) {
                    @for (metric of Projection.MetricLabels; track metric) {
                      <th class="pivot-metric-sub" scope="col">{{ metric }}</th>
                    }
                  }
                  @for (metric of Projection.MetricLabels; track metric) {
                    <th class="pivot-metric-sub pivot-total-header" scope="col">{{ metric }}</th>
                  }
                </tr>
              }
            </thead>
            <tbody>
              @for (row of Projection.Rows; track row.Key) {
                <tr class="pivot-data-row">
                  @for (label of row.RowLabels; track $index) {
                    <th class="pivot-row-label" scope="row">{{ label }}</th>
                  }
                  @if (row.RowLabels.length === 0) {
                    <th class="pivot-row-label" scope="row">All Records</th>
                  }
                  @for (colKey of Projection.ColumnKeys; track colKey; let ci = $index) {
                    @for (metric of Projection.MetricLabels; track metric) {
                      <td
                        class="pivot-data-cell"
                        [class.selected]="IsCellSelected(row.Key, colKey)"
                        (click)="OnCellClicked(row.RowLabels, colKey, ci)">
                        {{ FormatNumber(GetCellValue(row, colKey, metric)) }}
                      </td>
                    }
                  }
                  @for (metric of Projection.MetricLabels; track metric) {
                    <td class="pivot-row-total-cell">
                      {{ FormatNumber(row.RowTotals[metric] ?? null) }}
                    </td>
                  }
                </tr>
              }
            </tbody>
            @if (config.showGrandTotals !== false) {
              <tfoot>
                <tr class="pivot-grand-total-row">
                  <th
                    class="pivot-row-label"
                    scope="row"
                    [attr.colspan]="MathMax(1, Projection.RowFields.length)">
                    Grand Total
                  </th>
                  @for (colKey of Projection.ColumnKeys; track colKey) {
                    @for (metric of Projection.MetricLabels; track metric) {
                      <td class="pivot-col-total-cell">
                        {{ FormatNumber(GetColumnTotal(colKey, metric)) }}
                      </td>
                    }
                  }
                  @for (metric of Projection.MetricLabels; track metric) {
                    <td class="pivot-grand-total-cell">
                      {{ FormatNumber(Projection.GrandTotals[metric] ?? null) }}
                    </td>
                  }
                </tr>
              </tfoot>
            }
          </table>
        </div>

        @if (DrilldownTitle) {
          <div class="pivot-drilldown-panel" data-testid="pivot-drilldown-panel">
            <div class="pivot-drilldown-header">
              <span>Drilldown: <strong>{{ DrilldownTitle }}</strong> ({{ DrilldownRecords.length }})</span>
              <button
                mjButton
                type="button"
                Variant="icon"
                Size="sm"
                AriaLabel="Close drilldown"
                (click)="ClearDrilldown()">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
            <div class="pivot-drilldown-list">
              @for (rec of DrilldownRecords.slice(0, 25); track $index) {
                <button
                  mjButton
                  type="button"
                  Variant="flat"
                  Size="sm"
                  (click)="recordSelected.emit(rec)"
                  (dblclick)="recordOpened.emit(rec)">
                  {{ DescribeRecord(rec) }}
                </button>
              }
            </div>
          </div>
        }
      }
    </div>
  `,
  styles: [`
    .pivot-view-shell {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--mj-bg-surface);
    }
    .pivot-view-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .pivot-toolbar-left,
    .pivot-toolbar-right {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .pivot-summary-text {
      font-size: 13px;
      color: var(--mj-text-secondary);
    }
    .pivot-fls-notice {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
      font-size: 12px;
      border-bottom: 1px solid var(--mj-border-default);
    }
    .pivot-empty-wrap {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .pivot-table-scroll {
      flex: 1 1 auto;
      min-height: 0;
      overflow: auto;
    }
    .pivot-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
    }
    .pivot-row-header,
    .pivot-col-header,
    .pivot-metric-sub {
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-secondary);
      border-bottom: 1px solid var(--mj-border-default);
      border-right: 1px solid var(--mj-border-subtle);
      text-align: left;
      font-weight: 600;
      position: sticky;
      top: 0;
    }
    .pivot-col-header,
    .pivot-metric-sub {
      text-align: right;
    }
    .pivot-row-label {
      padding: 8px 12px;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      border-bottom: 1px solid var(--mj-border-subtle);
      border-right: 1px solid var(--mj-border-default);
      text-align: left;
      font-weight: 500;
    }
    .pivot-data-cell,
    .pivot-row-total-cell,
    .pivot-col-total-cell,
    .pivot-grand-total-cell {
      padding: 8px 12px;
      border-bottom: 1px solid var(--mj-border-subtle);
      border-right: 1px solid var(--mj-border-subtle);
      text-align: right;
      font-variant-numeric: tabular-nums;
      color: var(--mj-text-primary);
    }
    .pivot-data-cell {
      cursor: pointer;
    }
    .pivot-data-cell:hover,
    .pivot-data-cell.selected {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
    }
    .pivot-total-header,
    .pivot-row-total-cell,
    .pivot-col-total-cell,
    .pivot-grand-total-row {
      background: var(--mj-bg-surface-sunken);
      font-weight: 600;
    }
    .pivot-drilldown-panel {
      flex: 0 0 auto;
      max-height: 180px;
      overflow: auto;
      border-top: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      padding: 8px 12px;
    }
    .pivot-drilldown-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      color: var(--mj-text-secondary);
      margin-bottom: 6px;
    }
    .pivot-drilldown-list {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
  `],
})
export class PivotViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<PivotViewConfig>, OnInit {
  protected readonly Cdr = inject(ChangeDetectorRef);

  private _entity: EntityInfo | null = null;
  private _records: IViewRenderer['records'] = [];
  private _config: PivotViewConfig = {};
  private _totalRecordCount?: number;
  private _requestedLoadAllForEntityId: string | null = null;

  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
    this._entity = value;
    if (changed) {
      this._requestedLoadAllForEntityId = null;
      this.ClearDrilldown();
    }
    this.rebuildProjection();
    if (changed) {
      this.maybeRequestLoadAll();
    }
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  @Input()
  set records(value: IViewRenderer['records']) {
    this._records = Array.isArray(value) ? [...value] : [];
    this.rebuildProjection();
  }
  get records(): IViewRenderer['records'] {
    return this._records;
  }

  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;

  @Input()
  set config(value: PivotViewConfig) {
    this._config = value ?? {};
    this.rebuildProjection();
  }
  get config(): PivotViewConfig {
    return this._config;
  }

  @Input()
  set totalRecordCount(value: number | undefined) {
    this._totalRecordCount = value;
    this.maybeRequestLoadAll();
  }
  get totalRecordCount(): number | undefined {
    return this._totalRecordCount;
  }

  @Input() page?: number;
  @Input() pageSize?: number;
  @Input() isLoading?: boolean;
  @Input() alternateBaseView: string | null = null;

  @Output() recordSelected: IViewRenderer['recordSelected'] = new EventEmitter();
  @Output() recordOpened: IViewRenderer['recordOpened'] = new EventEmitter();
  @Output() configChanged = new EventEmitter<PivotViewConfig>();
  @Output() dataRequest = new EventEmitter<ViewDataRequest>();

  /** Latest computed cross-tabulation table from {@link PivotAggregatorEngine}. */
  public Projection: PivotTableProjection = {
    RowFields: [],
    ColumnFields: [],
    MetricLabels: [],
    ColumnKeys: [],
    ColumnHeaders: [],
    Rows: [],
    ColumnTotals: new Map(),
    GrandTotals: {},
    TotalInputRecords: 0,
    OmittedFlsFields: [],
  };

  /** True when inline Pivot settings are visible. */
  public ShowSettings = false;

  /** Active cell drilldown key for highlight styling. */
  public SelectedCellKey: string | null = null;

  /** Title shown above the active drilldown strip. */
  public DrilldownTitle: string | null = null;

  /** Matching source records for the clicked pivot cell. */
  public DrilldownRecords: IViewRenderer['records'] = [];

  ngOnInit(): void {
    this.rebuildProjection();
    this.maybeRequestLoadAll();
  }

  /** Helper exposing `Math.max` for Angular template expressions. */
  public MathMax(a: number, b: number): number {
    return Math.max(a, b);
  }

  /** Applies property-sheet edits and re-aggregates the pivot projection. */
  public OnPropSheetConfigChange(updated: PivotViewConfig): void {
    this._config = { ...updated };
    this.configChanged.emit(this._config);
    this.ClearDrilldown();
    this.rebuildProjection();
  }

  /** Renders column tuple headers cleanly. */
  public FormatColumnHeader(colIndex: number): string {
    const parts = this.Projection.ColumnHeaders[colIndex] ?? [];
    return parts.length > 0 ? parts.join(' / ') : 'Total';
  }

  /** Reads a numeric cell metric from a {@link PivotTableProjection} row. */
  public GetCellValue(
    row: PivotTableProjection['Rows'][number],
    colKey: string,
    metric: string
  ): number | null {
    return row.Cells.get(colKey)?.[metric] ?? null;
  }

  /** Reads a numeric column total from the projection. */
  public GetColumnTotal(colKey: string, metric: string): number | null {
    return this.Projection.ColumnTotals.get(colKey)?.[metric] ?? null;
  }

  /** Formats numeric pivot cells with localized separators. */
  public FormatNumber(value: number | null): string {
    if (value == null || !Number.isFinite(value)) {
      return '—';
    }
    return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  /** True if `(rowKey, colKey)` matches the currently clicked drilldown cell. */
  public IsCellSelected(rowKey: string, colKey: string): boolean {
    return this.SelectedCellKey === `${rowKey}::${colKey}`;
  }

  /** Filters underlying records matching the clicked cell's row + column dimension tuple. */
  public OnCellClicked(rowLabels: string[], colKey: string, colIndex: number): void {
    const colLabels = this.Projection.ColumnHeaders[colIndex] ?? [];
    const blankLabel = this._config.blankLabel ?? '(Blank)';

    this.DrilldownRecords = this._records.filter((rec) => {
      for (let i = 0; i < this.Projection.RowFields.length; i++) {
        const val = this.formatDimValue(rec[this.Projection.RowFields[i]], blankLabel);
        if (val !== rowLabels[i]) {
          return false;
        }
      }
      for (let i = 0; i < this.Projection.ColumnFields.length; i++) {
        const val = this.formatDimValue(rec[this.Projection.ColumnFields[i]], blankLabel);
        if (val !== colLabels[i]) {
          return false;
        }
      }
      return true;
    });

    const rowTitle = rowLabels.length > 0 ? rowLabels.join(' / ') : 'All';
    const colTitle = colLabels.length > 0 ? colLabels.join(' / ') : 'Total';
    this.SelectedCellKey = `${rowLabels.join('\u0001')}::${colKey}`;
    this.DrilldownTitle = `${rowTitle} × ${colTitle}`;
    if (this.DrilldownRecords.length > 0) {
      this.recordSelected.emit(this.DrilldownRecords[0]);
    }
    this.Cdr.markForCheck();
  }

  /** Clears the active cell drilldown panel. */
  public ClearDrilldown(): void {
    this.SelectedCellKey = null;
    this.DrilldownTitle = null;
    this.DrilldownRecords = [];
  }

  /** Toggles the inline Pivot property sheet cleanly under OnPush. */
  public ToggleSettings(): void {
    this.ShowSettings = !this.ShowSettings;
    this.Cdr.markForCheck();
  }

  /** Produces a readable label for a record in the drilldown strip. */
  public DescribeRecord(record: IViewRenderer['records'][number]): string {
    const nameField = this._entity?.NameField?.Name;
    if (nameField && record[nameField] != null) {
      return String(record[nameField]);
    }
    if (this._entity) {
      const pk = BuildPkString(record, this._entity);
      if (pk) {
        return pk;
      }
    }
    return 'Record';
  }

  private rebuildProjection(): void {
    const rowFields = this.resolveEffectiveRowFields();
    const columnFields = this.resolveEffectiveColumnFields(rowFields);
    this.Projection = PivotAggregatorEngine.Build(
      this._records,
      {
        RowFields: rowFields,
        ColumnFields: columnFields,
        Values: PivotViewPropSheetComponent.ToEngineValues(this._config),
        BlankLabel: this._config.blankLabel,
      },
      this._entity,
      this.currentUser
    );
    this.Cdr.markForCheck();
  }

  private resolveEffectiveRowFields(): string[] {
    if (this._config.rowFields !== undefined) {
      return [...this._config.rowFields];
    }
    const firstDim = this.defaultDimensionFields()[0];
    return firstDim ? [firstDim] : [];
  }

  private resolveEffectiveColumnFields(rowFields: string[]): string[] {
    if (this._config.columnFields !== undefined) {
      return [...this._config.columnFields];
    }
    const secondDim = this.defaultDimensionFields().find((name) => !rowFields.includes(name));
    return secondDim ? [secondDim] : [];
  }

  private defaultDimensionFields(): string[] {
    if (!this._entity) {
      return [];
    }
    return this._entity.Fields
      .filter((f) => !f.IsPrimaryKey && !f.Name.startsWith('__mj_'))
      .map((f) => f.Name);
  }

  private formatDimValue(value: IViewRenderer['records'][number][string], blankLabel: string): string {
    if (value == null) {
      return blankLabel;
    }
    const str = String(value).trim();
    return str === '' ? blankLabel : str;
  }

  private maybeRequestLoadAll(): void {
    if (!this._entity) {
      return;
    }
    if (this._requestedLoadAllForEntityId === this._entity.ID) {
      return;
    }
    const hasMoreRows = this._totalRecordCount != null && this._totalRecordCount > this._records.length;
    if (this._records.length === 0 || hasMoreRows) {
      this._requestedLoadAllForEntityId = this._entity.ID;
      this.dataRequest.emit({ loadAll: true });
    }
  }

  private get currentUser(): UserInfo | undefined {
    return this.ProviderToUse?.CurrentUser;
  }
}

/** Tree-shaking guard preserving {@link PivotViewRendererComponent} and {@link PivotViewPropSheetComponent}. */
export function LoadPivotViewRenderer(): void {
  // no-op
}
