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
import {
  BuildDrilldownTabId,
  ClampDrilldownSplitSize,
  CloseDrilldownTab,
  DEFAULT_DRILLDOWN_SPLIT_SIZE,
  DrilldownTabPredicate,
  HydrateDrilldownTabs,
  HydratedDrilldownTab,
  MAX_DRILLDOWN_SPLIT_SIZE,
  MIN_DRILLDOWN_SPLIT_SIZE,
  NormalizePersistedDrilldownTabs,
  OpenOrFocusDrilldownTab,
  PersistedDrilldownState,
  PersistedDrilldownTab,
  ResolveActiveDrilldownTabId,
} from './drilldown-tabs.helper';

const PIVOT_DRILLDOWN_SETTING_PREFIX = 'mj.view.drilldown.pivot.';

/** Chip entry displayed for a Pivot drill-down tab's active dimension predicates. */
export interface PivotDrilldownChip {
  Field: string;
  FieldLabel: string;
  Value: string;
}

/**
 * Pure-TypeScript/Angular cross-tabulation pivot view renderer (`PivotViewType`) implementing
 * {@link IViewRenderer}. Uses {@link ResolveSmartViewDefaults} for smart initial row/column
 * dimensions and renders a multi-tab `<mj-drilldown-tabs-pane>` inside a resizable vertical
 * `<mj-split-pane>` on cell, row-header, or column-header click.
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

      <ng-template #pivotMatrix>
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
      </ng-template>

      @if (Projection.Rows.length === 0) {
        <div class="pivot-empty-wrap">
          <mj-empty-state
            Icon="fa-solid fa-table-cells"
            Title="No records to cross-tabulate"
            Message="Adjust filters or assign row and column dimensions in Pivot settings." />
        </div>
      } @else if (HydratedDrilldownTabs.length > 0) {
        <div class="pivot-split-container">
          <mj-split-pane
            Direction="vertical"
            Unit="percent"
            PrimaryPane="second"
            [PrimarySize]="DrilldownSplitSize"
            [DefaultSize]="DefaultDrilldownSplitSize"
            [MinSize]="MinDrilldownSplitSize"
            [MaxSize]="MaxDrilldownSplitSize"
            [Collapsible]="false"
            AriaLabel="Resize pivot drill-down pane"
            (PrimarySizeChange)="OnDrilldownSplitSizeChange($event)"
            (ResizeEnd)="OnDrilldownSplitResizeEnd($event)">
            <div paneFirst class="pivot-table-scroll pivot-table-scroll--split">
              <ng-container *ngTemplateOutlet="pivotMatrix"></ng-container>
            </div>
            <div paneSecond class="pivot-drilldown-split-pane">
              <mj-drilldown-tabs-pane
                [Provider]="Provider"
                [Entity]="entity"
                [Tabs]="HydratedDrilldownTabs"
                [ActiveTabId]="ActiveDrilldownTabId"
                [GridParams]="DrilldownGridParams"
                TestIdPrefix="pivot"
                (TabSelected)="OnDrilldownTabSelected($event)"
                (TabClosed)="OnDrilldownTabClosed($event)"
                (CloseAllRequested)="ClearDrilldown(true)"
                (OpenAsGridFilterRequested)="OnOpenDrilldownTabAsGridFilter($event)"
                (RowClicked)="OnDrilldownRowClick($event)"
                (RowDoubleClicked)="OnDrilldownRowDoubleClick($event)">
              </mj-drilldown-tabs-pane>
            </div>
          </mj-split-pane>
        </div>
      } @else {
        <div class="pivot-table-scroll">
          <ng-container *ngTemplateOutlet="pivotMatrix"></ng-container>
        </div>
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
    .pivot-split-container {
      flex: 1 1 auto;
      min-height: 0;
      height: 100%;
      overflow: hidden;
    }
    .pivot-table-scroll {
      flex: 1 1 auto;
      min-height: 0;
      overflow: auto;
    }
    .pivot-table-scroll--split {
      height: 100%;
    }
    .pivot-drilldown-split-pane {
      height: 100%;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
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
  `],
})
export class PivotViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<PivotViewConfig>, OnInit {
  protected readonly Cdr = inject(ChangeDetectorRef);

  public readonly DefaultDrilldownSplitSize = DEFAULT_DRILLDOWN_SPLIT_SIZE;
  public readonly MinDrilldownSplitSize = MIN_DRILLDOWN_SPLIT_SIZE;
  public readonly MaxDrilldownSplitSize = MAX_DRILLDOWN_SPLIT_SIZE;

  private _entity: EntityInfo | null = null;
  private _records: IViewRenderer['records'] = [];
  private _config: PivotViewConfig = {};
  private _totalRecordCount?: number;
  private _requestedLoadAllForEntityId: string | null = null;
  private _smartRowField: string | null = null;
  private _smartColField: string | null = null;
  private _drilldownGridParams: RunViewParams | null = null;
  private drilldownTabs: PersistedDrilldownTab[] = [];
  private hasExplicitDrilldownConfig = false;

  private _savedViewId: string | null = null;

  /** ID of the persisted `MJ: User Views` record backing the active view, or `null` for Default/unsaved views. */
  @Input()
  set SavedViewID(value: string | null) {
    const normalized = value?.trim() || null;
    const changed = !UUIDsEqual(this._savedViewId, normalized);
    this._savedViewId = normalized;
    if (changed && normalized && !this.hasExplicitDrilldownConfig) {
      // Never leak tabs hydrated from the per-entity default-view setting into a saved view.
      this.clearDrilldownInMemory(false);
      this.applyDrilldownFromConfig(this._config);
      this.Cdr.markForCheck();
    }
  }
  get SavedViewID(): string | null {
    return this._savedViewId;
  }

  @Input()
  set entity(value: EntityInfo | null) {
    const changed = !UUIDsEqual(this._entity?.ID, value?.ID);
    this._entity = value;
    if (changed) {
      this._requestedLoadAllForEntityId = null;
      this._drilldownGridParams = value ? { EntityName: value.Name } : null;
      this.hasExplicitDrilldownConfig = false;
      this.refreshSmartDefaults();
      this.clearDrilldownInMemory(false);
    }
    this.rebuildProjection();
    if (changed) {
      this.restorePersistedDrilldown();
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
    this.rehydrateDrilldownTabs();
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
    this.applyDrilldownFromConfig(this._config);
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

  /** Open hydrated drill-down tabs rendered inside `<mj-drilldown-tabs-pane>`. */
  public HydratedDrilldownTabs: HydratedDrilldownTab[] = [];

  /** Currently focused drill-down tab ID. */
  public ActiveDrilldownTabId: string | null = null;

  /** Current bottom pane percentage for the vertical `<mj-split-pane>`. */
  public DrilldownSplitSize: number = DEFAULT_DRILLDOWN_SPLIT_SIZE;

  /** Serializable open drill-down tabs (for testing and inspection). */
  get DrilldownTabs(): PersistedDrilldownTab[] {
    return this.drilldownTabs;
  }

  /** Active tab's label (kept for backward compatibility with single-tab callers/tests). */
  get DrilldownTitle(): string | null {
    return this.activeHydratedTab?.Tab.label ?? null;
  }

  /** Active tab's dimension chips (kept for backward compatibility with single-tab callers/tests). */
  get DrilldownChips(): PivotDrilldownChip[] {
    const active = this.activeHydratedTab;
    if (!active) {
      return [];
    }
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    return active.Tab.filterPredicates.map((p) => ({
      Field: p.Field,
      FieldLabel: p.FieldLabel ?? this.GetFieldDisplayName(p.Field),
      Value: p.IsBlank || p.Value == null ? blankLabel : p.Value,
    }));
  }

  /** Active tab's matching source records (kept for backward compatibility with single-tab callers/tests). */
  get DrilldownRecords(): IViewRenderer['records'] {
    return this.activeHydratedTab?.Records ?? [];
  }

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

  /** Applies property-sheet edits, re-aggregates the pivot, and clears stale tabs while preserving split size. */
  public OnPropSheetConfigChange(updated: PivotViewConfig): void {
    this.clearDrilldownInMemory(false);
    this._config = {
      ...updated,
      drilldown: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    this.persistDefaultDrilldownState();
    this.configChanged.emit(this._config);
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

  /** True if `(rowKey, colKey)` matches the currently active drill-down tab. */
  public IsCellSelected(rowKey: string, colKey: string): boolean {
    const active = this.activeHydratedTab;
    if (!active) {
      return false;
    }
    const row = this.Projection.Rows.find((r) => r.Key === rowKey);
    const colIndex = this.Projection.ColumnKeys.indexOf(colKey);
    if (!row || colIndex === -1) {
      return false;
    }
    const colLabels = this.Projection.ColumnHeaders[colIndex] ?? [];
    const candidatePredicates = this.buildPredicates(row.RowLabels, colLabels);
    if (candidatePredicates.length === 0) {
      return false;
    }
    return BuildDrilldownTabId(candidatePredicates) === active.Tab.id;
  }

  /** Opens or focuses a drill-down tab for the clicked cross-tab cell's row + column tuple. */
  public OnCellClicked(rowLabels: string[], _colKey: string, colIndex: number): void {
    const colLabels = this.Projection.ColumnHeaders[colIndex] ?? [];
    this.openOrFocusPivotSelection(rowLabels, colLabels);
  }

  /** Opens or focuses a drill-down tab for a clicked Pivot row header or row total cell. */
  public OnRowHeaderClicked(rowLabels: string[]): void {
    this.openOrFocusPivotSelection(rowLabels, []);
  }

  /** Opens or focuses a drill-down tab for a clicked Pivot column header or column total cell. */
  public OnColumnHeaderClicked(_colKey: string, colIndex: number): void {
    const colLabels = this.Projection.ColumnHeaders[colIndex] ?? [];
    this.openOrFocusPivotSelection([], colLabels);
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

  /** Activates an open drill-down tab and persists the active tab ID. */
  public OnDrilldownTabSelected(tabId: string): void {
    if (tabId === this.ActiveDrilldownTabId || !this.drilldownTabs.some((t) => t.id === tabId)) {
      return;
    }
    this.ActiveDrilldownTabId = tabId;
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  /** Closes a single drill-down tab, focuses an adjacent tab (or hides pane when empty), and persists. */
  public OnDrilldownTabClosed(tabId: string): void {
    const result = CloseDrilldownTab(this.drilldownTabs, this.ActiveDrilldownTabId, tabId);
    this.drilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  /** Updates live split size as the vertical gutter is dragged. */
  public OnDrilldownSplitSizeChange(size: number): void {
    this.DrilldownSplitSize = ClampDrilldownSplitSize(size);
    this.Cdr.markForCheck();
  }

  /** Persists the vertical splitter size once drag/keyboard resize completes. */
  public OnDrilldownSplitResizeEnd(size: number): void {
    this.DrilldownSplitSize = ClampDrilldownSplitSize(size);
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  /** Switches the workspace to Grid mode filtered to the given drill-down tab's predicates. */
  public OnOpenDrilldownTabAsGridFilter(tab: PersistedDrilldownTab): void {
    if (!tab || tab.filterPredicates.length === 0) {
      return;
    }
    this.DrilldownToGridRequested.emit({
      Filters: tab.filterPredicates.map((p) => ({
        Field: p.Field,
        Value: p.IsBlank ? null : p.Value,
        IsBlank: Boolean(p.IsBlank),
      })),
      Label: tab.label,
    });
  }

  /** Backward-compatible entry point opening the active tab as a Grid filter. */
  public OnOpenDrilldownAsGridFilter(): void {
    const active = this.activeHydratedTab;
    if (active) {
      this.OnOpenDrilldownTabAsGridFilter(active.Tab);
    }
  }

  /** Closes all open drill-down tabs while preserving the user's vertical split size preference. */
  public ClearDrilldown(persist = false): void {
    this.clearDrilldownInMemory(false);
    if (persist) {
      this.commitDrilldownConfigChange();
    }
    this.Cdr.markForCheck();
  }

  /**
   * Implements {@link IViewRenderer.ResetDrilldownTabs}: closes open drill-down tabs when the
   * view's active filters change so stale slices aren't left hanging, while preserving `DrilldownSplitSize`.
   */
  public ResetDrilldownTabs(): void {
    const hadTabs = this.drilldownTabs.length > 0 || Boolean(this._config.drilldown);
    this.hasExplicitDrilldownConfig = true;
    this.clearDrilldownInMemory(false);
    this._config = {
      ...this._config,
      drilldown: null,
      drilldownTabs: [],
      activeDrilldownTabId: null,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    if (hadTabs) {
      this.persistDefaultDrilldownState();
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

  private get activeHydratedTab(): HydratedDrilldownTab | null {
    if (this.HydratedDrilldownTabs.length === 0) {
      return null;
    }
    if (this.ActiveDrilldownTabId) {
      const match = this.HydratedDrilldownTabs.find((entry) => entry.Tab.id === this.ActiveDrilldownTabId);
      if (match) {
        return match;
      }
    }
    return this.HydratedDrilldownTabs[0];
  }

  private buildPredicates(rowLabels: readonly string[], colLabels: readonly string[]): DrilldownTabPredicate[] {
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    const predicates: DrilldownTabPredicate[] = [];
    for (let i = 0; i < rowLabels.length && i < this.Projection.RowFields.length; i++) {
      const field = this.Projection.RowFields[i];
      const val = rowLabels[i];
      const isBlank = val === blankLabel;
      predicates.push({
        Field: field,
        FieldLabel: this.GetFieldDisplayName(field),
        Value: isBlank ? null : val,
        IsBlank: isBlank,
      });
    }
    for (let i = 0; i < colLabels.length && i < this.Projection.ColumnFields.length; i++) {
      const field = this.Projection.ColumnFields[i];
      const val = colLabels[i];
      const isBlank = val === blankLabel;
      predicates.push({
        Field: field,
        FieldLabel: this.GetFieldDisplayName(field),
        Value: isBlank ? null : val,
        IsBlank: isBlank,
      });
    }
    return predicates;
  }

  private buildTabFromSelection(rowLabels: readonly string[], colLabels: readonly string[]): PersistedDrilldownTab | null {
    const predicates = this.buildPredicates(rowLabels, colLabels);
    if (predicates.length === 0) {
      return null;
    }
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    const label = predicates
      .map((p) => `${p.FieldLabel ?? p.Field}: ${p.IsBlank || p.Value == null ? blankLabel : p.Value}`)
      .join(' × ');
    return {
      id: BuildDrilldownTabId(predicates),
      label,
      filterPredicates: predicates,
    };
  }

  private openOrFocusPivotSelection(rowLabels: readonly string[], colLabels: readonly string[]): void {
    const candidate = this.buildTabFromSelection(rowLabels, colLabels);
    if (!candidate) {
      return;
    }
    const result = OpenOrFocusDrilldownTab(this.drilldownTabs, candidate);
    this.drilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.commitDrilldownConfigChange();
    this.Cdr.markForCheck();
  }

  private commitDrilldownConfigChange(): void {
    this.hasExplicitDrilldownConfig = true;
    this._config = {
      ...this._config,
      drilldown: null,
      drilldownTabs: this.drilldownTabs.map((t) => ({
        id: t.id,
        label: t.label,
        filterPredicates: t.filterPredicates.map((p) => ({ ...p })),
      })),
      activeDrilldownTabId: this.ActiveDrilldownTabId,
      drilldownSplitSize: this.DrilldownSplitSize,
    };
    this.persistDefaultDrilldownState();
    this.configChanged.emit(this._config);
  }

  private applyDrilldownFromConfig(cfg: PivotViewConfig): void {
    if (cfg.drilldownSplitSize != null) {
      this.DrilldownSplitSize = ClampDrilldownSplitSize(cfg.drilldownSplitSize);
    }

    if (Array.isArray(cfg.drilldownTabs)) {
      this.hasExplicitDrilldownConfig = true;
      this.drilldownTabs = NormalizePersistedDrilldownTabs(cfg.drilldownTabs);
      this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, cfg.activeDrilldownTabId);
      this.rehydrateDrilldownTabs();
      return;
    }

    // Legacy single-tab migration (`drilldown`)
    if (cfg.drilldown) {
      const migrated = this.buildTabFromSelection(
        cfg.drilldown.RowLabels ?? [],
        cfg.drilldown.ColumnLabels ?? []
      );
      if (migrated) {
        this.hasExplicitDrilldownConfig = true;
        this.drilldownTabs = [migrated];
        this.ActiveDrilldownTabId = migrated.id;
        this.rehydrateDrilldownTabs();
      }
    }
  }

  private clearDrilldownInMemory(resetSplitSize: boolean): void {
    this.drilldownTabs = [];
    this.ActiveDrilldownTabId = null;
    this.HydratedDrilldownTabs = [];
    if (resetSplitSize) {
      this.DrilldownSplitSize = DEFAULT_DRILLDOWN_SPLIT_SIZE;
    }
  }

  private rehydrateDrilldownTabs(): void {
    const blankLabel = this._config.blankLabel ?? '(Blank)';
    this.HydratedDrilldownTabs = HydrateDrilldownTabs(this.drilldownTabs, this._records, blankLabel);
    this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, this.ActiveDrilldownTabId);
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

  private persistDefaultDrilldownState(): void {
    // Only write the per-entity fallback setting for unsaved/default views — saved views persist via DisplayState.viewTypeConfigs.
    if (this.SavedViewID || !this._entity?.ID) {
      return;
    }
    try {
      const key = `${PIVOT_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`;
      const payload: PersistedDrilldownState = {
        drilldownTabs: this.drilldownTabs,
        activeDrilldownTabId: this.ActiveDrilldownTabId,
        drilldownSplitSize: this.DrilldownSplitSize,
      };
      const serialized = JSON.stringify(payload);
      // Persist immediately so an instant browser refresh after adding/removing tabs never loses the change.
      if (typeof UserInfoEngine.Instance.SetSetting === 'function') {
        void UserInfoEngine.Instance.SetSetting(key, serialized);
      } else {
        UserInfoEngine.Instance.SetSettingDebounced(key, serialized);
      }
    } catch {
      // Safe fallback in unit tests
    }
  }

  private restorePersistedDrilldown(): void {
    if (this.hasExplicitDrilldownConfig || Array.isArray(this._config.drilldownTabs) || this._config.drilldown) {
      this.applyDrilldownFromConfig(this._config);
      return;
    }
    if (this.SavedViewID || !this._entity?.ID) {
      return;
    }
    try {
      const raw = UserInfoEngine.Instance.GetSetting(`${PIVOT_DRILLDOWN_SETTING_PREFIX}${this._entity.ID}`);
      if (!raw || raw.trim().length === 0) {
        return;
      }
      const parsed = SafeJSONParse<PersistedDrilldownState & PivotDrilldownSelection>(raw, false);
      if (!parsed) {
        return;
      }
      if (Array.isArray(parsed.drilldownTabs) || parsed.drilldownSplitSize != null) {
        if (parsed.drilldownSplitSize != null) {
          this.DrilldownSplitSize = ClampDrilldownSplitSize(parsed.drilldownSplitSize);
        }
        this.drilldownTabs = NormalizePersistedDrilldownTabs(parsed.drilldownTabs);
        this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.drilldownTabs, parsed.activeDrilldownTabId);
        this.rehydrateDrilldownTabs();
        return;
      }
      // Legacy PivotDrilldownSelection migration
      if ((parsed.RowLabels?.length ?? 0) > 0 || (parsed.ColumnLabels?.length ?? 0) > 0) {
        const migrated = this.buildTabFromSelection(parsed.RowLabels ?? [], parsed.ColumnLabels ?? []);
        if (migrated) {
          this.drilldownTabs = [migrated];
          this.ActiveDrilldownTabId = migrated.id;
          this.rehydrateDrilldownTabs();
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
