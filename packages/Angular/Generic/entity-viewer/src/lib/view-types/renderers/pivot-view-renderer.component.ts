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
import { EntityInfo, RunViewParams, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  BuildPkString,
  PivotAggregatorEngine,
  PivotTableProjection,
  ResolveSmartViewDefaults,
} from '@memberjunction/viewing-core';
import { AfterRowClickEventArgs, AfterRowDoubleClickEventArgs } from '../../entity-data-grid/events/grid-events';
import { IViewRenderer, ViewDataRequest, ViewDrilldownFilterRequest } from '../view-type.contracts';
import { PivotDrilldownSelection, PivotViewConfig, PivotViewPropSheetComponent } from './pivot-view-prop-sheet.component';

const PIVOT_DRILLDOWN_SETTING_PREFIX = 'mj.view.drilldown.pivot.';

/** Chip entry displayed in the Pivot drill-down breadcrumb bar. */
export interface PivotDrilldownChip {
  Field: string;
  FieldLabel: string;
  Value: string;
}

/**
 * Pure-TypeScript/Angular cross-tabulation pivot view renderer (`PivotViewType`) implementing
 * {@link IViewRenderer}. Uses {@link ResolveSmartViewDefaults} for smart initial row/column
 * dimensions and renders an interactive `<mj-entity-data-grid>` drill-down panel on cell,
 * row-header, or column-header click with persisted state and "Open as Grid Filter".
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
          [Provider]="Provider"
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
        <div class="pivot-table-scroll" [class.pivot-table-scroll--with-drilldown]="DrilldownTitle !== null">
          <table class="pivot-table" data-testid="pivot-matrix-table">
            <thead>
              <tr>
                @for (rowField of Projection.RowFields; track rowField) {
                  <th class="pivot-row-header" scope="col">{{ GetFieldDisplayName(rowField) }}</th>
                }
                @if (Projection.RowFields.length === 0) {
                  <th class="pivot-row-header" scope="col">Summary</th>
                }
                @for (colKey of Projection.ColumnKeys; track colKey; let ci = $index) {
                  <th
                    class="pivot-col-header pivot-clickable-header"
                    scope="col"
                    title="Click to drill down to this column"
                    [attr.colspan]="Projection.MetricLabels.length"
                    (click)="OnColumnHeaderClicked(colKey, ci)">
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
                    <th
                      class="pivot-row-label pivot-clickable-header"
                      scope="row"
                      title="Click to drill down to this row"
                      (click)="OnRowHeaderClicked(row.RowLabels)">
                      {{ label }}
                    </th>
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
                    <td
                      class="pivot-row-total-cell pivot-clickable-header"
                      title="Click to drill down to this row"
                      (click)="OnRowHeaderClicked(row.RowLabels)">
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
                  @for (colKey of Projection.ColumnKeys; track colKey; let ci = $index) {
                    @for (metric of Projection.MetricLabels; track metric) {
                      <td
                        class="pivot-col-total-cell pivot-clickable-header"
                        title="Click to drill down to this column"
                        (click)="OnColumnHeaderClicked(colKey, ci)">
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

        @if (DrilldownTitle !== null) {
          <div class="pivot-drilldown-panel" data-testid="pivot-drilldown-panel">
            <div class="pivot-drilldown-breadcrumb">
              <div class="pivot-drilldown-chips">
                <i class="fa-solid fa-filter pivot-drilldown-icon" aria-hidden="true"></i>
                @for (chip of DrilldownChips; track chip.Field + ':' + chip.Value) {
                  <span class="pivot-drilldown-chip">
                    <span class="pivot-drilldown-chip-field">{{ chip.FieldLabel }}:</span>
                    <strong>{{ chip.Value }}</strong>
                  </span>
                }
                @if (DrilldownChips.length === 0) {
                  <span class="pivot-drilldown-chip"><strong>{{ DrilldownTitle }}</strong></span>
                }
                <span class="pivot-drilldown-count">{{ DrilldownRecords.length }} {{ DrilldownRecords.length === 1 ? 'record' : 'records' }}</span>
              </div>
              <div class="pivot-drilldown-actions">
                <button
                  mjButton
                  type="button"
                  Variant="outline"
                  Size="sm"
                  data-testid="pivot-drilldown-open-grid-btn"
                  (click)="OnOpenDrilldownAsGridFilter()">
                  <i class="fa-solid fa-table" aria-hidden="true"></i>
                  <span>Open as Grid Filter</span>
                </button>
                <button
                  mjButton
                  type="button"
                  Variant="icon"
                  Size="sm"
                  AriaLabel="Close drilldown"
                  data-testid="pivot-drilldown-close-btn"
                  (click)="ClearDrilldown(true)">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
            </div>
            <div class="pivot-drilldown-grid-wrap">
              @if (entity && DrilldownGridParams) {
                <mj-entity-data-grid
                  [Provider]="Provider"
                  [Data]="DrilldownRecords"
                  [Params]="DrilldownGridParams"
                  [AllowLoad]="false"
                  [AutoLoadEntityActions]="false"
                  [ShowToolbar]="false"
                  [ShowPager]="false"
                  [SelectionMode]="'none'"
                  [Height]="240"
                  (AfterRowClick)="OnDrilldownRowClick($event)"
                  (AfterRowDoubleClick)="OnDrilldownRowDoubleClick($event)">
                </mj-entity-data-grid>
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
      flex-shrink: 0;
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
    .pivot-table-scroll--with-drilldown {
      flex: 1 1 52%;
      min-height: 160px;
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
    .pivot-clickable-header {
      cursor: pointer;
    }
    .pivot-clickable-header:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-brand-primary);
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
      display: flex;
      flex-direction: column;
      border-top: 2px solid var(--mj-brand-primary);
      background: var(--mj-bg-surface);
    }
    .pivot-drilldown-breadcrumb {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .pivot-drilldown-chips,
    .pivot-drilldown-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .pivot-drilldown-icon {
      color: var(--mj-brand-primary);
      font-size: 12px;
    }
    .pivot-drilldown-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-text-primary);
      border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
    }
    .pivot-drilldown-chip-field {
      color: var(--mj-text-secondary);
    }
    .pivot-drilldown-count {
      font-size: 12px;
      font-weight: 500;
      color: var(--mj-text-muted);
    }
    .pivot-drilldown-grid-wrap {
      height: 240px;
      min-height: 180px;
      overflow: hidden;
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
  private _smartRowField: string | null = null;
  private _smartColField: string | null = null;
  private _drilldownGridParams: RunViewParams | null = null;
  private _activeDrilldown: PivotDrilldownSelection | null = null;

  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
    this._entity = value;
    if (changed) {
      this._requestedLoadAllForEntityId = null;
      this._drilldownGridParams = value ? { EntityName: value.Name } : null;
      this.refreshSmartDefaults();
      this.ClearDrilldown(false);
      this.restorePersistedDrilldown();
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
    if (this._activeDrilldown) {
      this.applyDrilldownSelection(this._activeDrilldown, false);
    }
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
    if (this._config.drilldown && !this._activeDrilldown) {
      this.applyDrilldownSelection(this._config.drilldown, false);
    }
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
  @Output() DrilldownToGridRequested = new EventEmitter<ViewDrilldownFilterRequest>();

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

  /** Title shown above the active drilldown panel. */
  public DrilldownTitle: string | null = null;

  /** Active dimension/value chips shown in the drill-down breadcrumb bar. */
  public DrilldownChips: PivotDrilldownChip[] = [];

  /** Matching source records for the clicked pivot cell/header. */
  public DrilldownRecords: IViewRenderer['records'] = [];

  get DrilldownGridParams(): RunViewParams | null {
    return this._drilldownGridParams;
  }

  ngOnInit(): void {
    this.refreshSmartDefaults();
    this.rebuildProjection();
    this.restorePersistedDrilldown();
    this.maybeRequestLoadAll();
  }

  /** Helper exposing `Math.max` for Angular template expressions. */
  public MathMax(a: number, b: number): number {
    return Math.max(a, b);
  }

  /** Resolves a field's DisplayName for headers and breadcrumb chips. */
  public GetFieldDisplayName(fieldName: string): string {
    const f = this._entity?.Fields.find((x) => x.Name.toLowerCase() === fieldName.toLowerCase());
    return f?.DisplayNameOrName ?? fieldName;
  }

  /** Applies property-sheet edits and re-aggregates the pivot projection. */
  public OnPropSheetConfigChange(updated: PivotViewConfig): void {
    this._config = { ...updated, drilldown: null };
    this.configChanged.emit(this._config);
    this.ClearDrilldown(true);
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
    this.applyDrilldownSelection({ RowLabels: [...rowLabels], ColumnLabels: [...colLabels], ColKey: colKey }, true);
  }

  /** Drills down to all records matching a clicked Pivot row header or row total cell. */
  public OnRowHeaderClicked(rowLabels: string[]): void {
    this.applyDrilldownSelection({ RowLabels: [...rowLabels], ColumnLabels: [], ColKey: '__row__' }, true);
  }

  /** Drills down to all records matching a clicked Pivot column header or column total cell. */
  public OnColumnHeaderClicked(colKey: string, colIndex: number): void {
    const colLabels = this.Projection.ColumnHeaders[colIndex] ?? [];
    this.applyDrilldownSelection({ RowLabels: [], ColumnLabels: [...colLabels], ColKey: colKey }, true);
  }

  /** Clicking a row in the drill-down grid opens it in the Record Inspector Drawer. */
  public OnDrilldownRowClick(event: AfterRowClickEventArgs): void {
    if (event.row) {
      this.recordSelected.emit(event.row);
    }
  }

  /** Double-clicking a row in the drill-down grid opens the full record. */
  public OnDrilldownRowDoubleClick(event: AfterRowDoubleClickEventArgs): void {
    if (event.row) {
      this.recordOpened.emit(event.row);
    }
  }

  /** Switches the workspace to Grid mode filtered to the active Pivot drill-down chips. */
  public OnOpenDrilldownAsGridFilter(): void {
    if (this.DrilldownChips.length === 0) {
      return;
    }
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    this.DrilldownToGridRequested.emit({
      Filters: this.DrilldownChips.map((chip) => ({
        Field: chip.Field,
        Value: chip.Value === blankLabel ? null : chip.Value,
        IsBlank: chip.Value === blankLabel,
      })),
      Label: this.DrilldownTitle ?? 'Pivot slice',
    });
  }

  /** Clears the active cell drilldown panel. */
  public ClearDrilldown(persist = false): void {
    this._activeDrilldown = null;
    this.SelectedCellKey = null;
    this.DrilldownTitle = null;
    this.DrilldownChips = [];
    this.DrilldownRecords = [];
    if (persist) {
      this.persistDrilldownState(null);
      if (this._config.drilldown) {
        this._config = { ...this._config, drilldown: null };
        this.configChanged.emit(this._config);
      }
    }
    this.Cdr.markForCheck();
  }

  /** Toggles the inline Pivot property sheet cleanly under OnPush. */
  public ToggleSettings(): void {
    this.ShowSettings = !this.ShowSettings;
    this.Cdr.markForCheck();
  }

  /** Produces a readable label for a record. */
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

  private applyDrilldownSelection(selection: PivotDrilldownSelection, persist: boolean): void {
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    const rowLabels = selection.RowLabels ?? [];
    const colLabels = selection.ColumnLabels ?? [];
    this._activeDrilldown = selection;

    this.DrilldownRecords = this._records.filter((rec) => {
      for (let i = 0; i < rowLabels.length && i < this.Projection.RowFields.length; i++) {
        const val = this.formatDimValue(rec[this.Projection.RowFields[i]], blankLabel);
        if (val !== rowLabels[i]) {
          return false;
        }
      }
      for (let i = 0; i < colLabels.length && i < this.Projection.ColumnFields.length; i++) {
        const val = this.formatDimValue(rec[this.Projection.ColumnFields[i]], blankLabel);
        if (val !== colLabels[i]) {
          return false;
        }
      }
      return true;
    });

    const chips: PivotDrilldownChip[] = [];
    for (let i = 0; i < rowLabels.length && i < this.Projection.RowFields.length; i++) {
      const field = this.Projection.RowFields[i];
      chips.push({ Field: field, FieldLabel: this.GetFieldDisplayName(field), Value: rowLabels[i] });
    }
    for (let i = 0; i < colLabels.length && i < this.Projection.ColumnFields.length; i++) {
      const field = this.Projection.ColumnFields[i];
      chips.push({ Field: field, FieldLabel: this.GetFieldDisplayName(field), Value: colLabels[i] });
    }
    this.DrilldownChips = chips;

    const rowTitle = rowLabels.length > 0 ? rowLabels.join(' / ') : 'All';
    const colTitle = colLabels.length > 0 ? colLabels.join(' / ') : 'Total';
    this.SelectedCellKey =
      rowLabels.length > 0 && selection.ColKey && selection.ColKey !== '__row__'
        ? `${rowLabels.join('\u0001')}::${selection.ColKey}`
        : null;
    this.DrilldownTitle = `${rowTitle} × ${colTitle}`;

    if (persist) {
      this.persistDrilldownState(selection);
      this._config = { ...this._config, drilldown: selection };
      this.configChanged.emit(this._config);
      if (this.DrilldownRecords.length > 0) {
        this.recordSelected.emit(this.DrilldownRecords[0]);
      }
    }
    this.Cdr.markForCheck();
  }

  private refreshSmartDefaults(): void {
    if (!this._entity) {
      this._smartRowField = null;
      this._smartColField = null;
      return;
    }
    const defaults = ResolveSmartViewDefaults(this._entity, this.currentUser);
    this._smartRowField = defaults.PivotRowField;
    this._smartColField = defaults.PivotColumnField;
  }

  private persistDrilldownState(selection: PivotDrilldownSelection | null): void {
    if (!this._entity?.ID) {
      return;
    }
    try {
      const key = `${PIVOT_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`;
      UserInfoEngine.Instance.SetSettingDebounced(key, selection ? JSON.stringify(selection) : '');
    } catch {
      // Safe fallback in unit tests
    }
  }

  private restorePersistedDrilldown(): void {
    if (this._config.drilldown) {
      this.applyDrilldownSelection(this._config.drilldown, false);
      return;
    }
    if (!this._entity?.ID) {
      return;
    }
    try {
      const raw = UserInfoEngine.Instance.GetSetting(`${PIVOT_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`);
      if (raw && raw.trim().length > 0) {
        const parsed = SafeJSONParse<PivotDrilldownSelection>(raw, false);
        if (parsed && ((parsed.RowLabels?.length ?? 0) > 0 || (parsed.ColumnLabels?.length ?? 0) > 0)) {
          this.applyDrilldownSelection(parsed, false);
        }
      }
    } catch {
      // Safe fallback in unit tests
    }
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
    if (this._smartRowField) {
      return [this._smartRowField];
    }
    const firstDim = this.defaultDimensionFields()[0];
    return firstDim ? [firstDim] : [];
  }

  private resolveEffectiveColumnFields(rowFields: string[]): string[] {
    if (this._config.columnFields !== undefined) {
      return [...this._config.columnFields];
    }
    if (this._smartColField && !rowFields.includes(this._smartColField)) {
      return [this._smartColField];
    }
    const secondDim = this.defaultDimensionFields().find((name) => !rowFields.includes(name));
    return secondDim ? [secondDim] : [];
  }

  private defaultDimensionFields(): string[] {
    if (!this._entity) {
      return [];
    }
    return ResolveSmartViewDefaults(this._entity, this.currentUser).RankedCategoricalFields.map((c) => c.Field.Name);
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
