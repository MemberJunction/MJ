import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  TemplateRef,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { AgGridAngular } from 'ag-grid-angular';
import {
  AllCommunityModule,
  ModuleRegistry,
  themeAlpine,
  type CellClickedEvent,
  type CellKeyDownEvent,
  type CellValueChangedEvent,
  type ColDef,
  type ColumnMovedEvent,
  type ColumnResizedEvent,
  type ColumnState,
  type FullWidthCellKeyDownEvent,
  type GetRowIdParams,
  type GridApi,
  type GridOptions,
  type GridPreDestroyedEvent,
  type GridReadyEvent,
  type IRowNode,
  type IsFullWidthRowParams,
  type PostSortRowsParams,
  type RowClickedEvent,
  type RowDoubleClickedEvent,
  type RowHeightParams,
  type RowSelectionOptions,
  type SelectionChangedEvent,
  type SortChangedEvent,
  type Theme,
} from 'ag-grid-community';
import {
  ColumnLayoutEngine,
  FieldFormatterEngine,
  GridFormattingEngine,
  type DisplayFieldValue,
  type DisplayRecord,
  type GridColumnFooterSummary,
  type GridColumnSummaryOp,
  type GridConditionalFormatRule,
  type GridMasterDetailState,
  type IDatasetSchema,
  type SortState,
} from '@memberjunction/display-core';
import {
  AfterDataGridCellEditEventArgs,
  AfterDataGridColumnMoveEventArgs,
  AfterDataGridColumnResizeEventArgs,
  AfterDataGridRowClickEventArgs,
  AfterDataGridRowCollapseEventArgs,
  AfterDataGridRowDoubleClickEventArgs,
  AfterDataGridRowExpandEventArgs,
  AfterDataGridRowSelectEventArgs,
  AfterDataGridSortChangeEventArgs,
  BeforeDataGridCellEditEventArgs,
  BeforeDataGridColumnMoveEventArgs,
  BeforeDataGridColumnResizeEventArgs,
  BeforeDataGridRowClickEventArgs,
  BeforeDataGridRowCollapseEventArgs,
  BeforeDataGridRowDoubleClickEventArgs,
  BeforeDataGridRowExpandEventArgs,
  BeforeDataGridRowSelectEventArgs,
  BeforeDataGridSortChangeEventArgs,
} from './data-grid.events';
import { MJDataGridDetailCellRendererComponent } from './data-grid-detail-cell-renderer.component';
import { MJDataGridExpanderCellRendererComponent } from './data-grid-expander-cell-renderer.component';
import {
  DATA_GRID_DENSITY_ROW_HEIGHTS,
  IsDataGridDetailRow,
  type DataGridCellTemplateContext,
  type DataGridColumnDef,
  type DataGridDensity,
  type DataGridDetailRendererParams,
  type DataGridDetailRowContext,
  type DataGridDetailSentinelRow,
  type DataGridExpanderRendererParams,
  type DataGridInternalRow,
  type DataGridSelectionMode,
  type DataGridState,
} from './data-grid.types';

ModuleRegistry.registerModules([AllCommunityModule]);

const DEFAULT_HEADER_HEIGHT_PX = 40; // Default AG Grid header bar height in px
const DEFAULT_DETAIL_ROW_HEIGHT_PX = 240; // Default expanded master-detail panel height in px
const EXPANDER_COLUMN_WIDTH_PX = 44; // Accessible tap target width for chevron toggle button
const DEFAULT_COLUMN_MIN_WIDTH_PX = 80; // Prevents header/value clipping on resize
const DETAIL_KEY_PREFIX = '__mj_detail__';
const EXPANDER_COL_ID = '__mj_expander__';

/**
 * Pure L1A standalone Angular data grid built strictly on MIT `ag-grid-community`
 * (`ag-grid-angular`) with zero AG Grid Enterprise and zero MemberJunction core dependencies.
 *
 * Includes a first-class master-detail row-expansion slot implemented purely via
 * AG Grid Community's `isFullWidthRow` + `fullWidthCellRenderer` + dynamic `getRowHeight`.
 */
@Component({
  standalone: true,
  selector: 'mj-data-grid',
  imports: [AgGridAngular, NgTemplateOutlet],
  templateUrl: './data-grid.component.html',
  styleUrls: ['./data-grid.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class MJDataGridComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  private rows: DisplayRecord[] = [];
  private columns: DataGridColumnDef[] | null = null;
  private schema: IDatasetSchema | null = null;
  private rowKeyField = 'ID';
  private selectionMode: DataGridSelectionMode = 'none';
  private density: DataGridDensity = 'comfortable';
  private rowHeightOverride: number | null = null;
  private headerHeight = DEFAULT_HEADER_HEIGHT_PX;
  private rowExpandable = false;
  private allowMultipleExpanded = true;
  private detailRowTemplate: TemplateRef<DataGridDetailRowContext> | null = null;
  private detailRowHeight = DEFAULT_DETAIL_ROW_HEIGHT_PX;
  private detailState: GridMasterDetailState = GridFormattingEngine.CreateMasterDetailState();
  private columnSummaries: Record<string, GridColumnSummaryOp> = {};
  private conditionalFormatRules: GridConditionalFormatRule[] = [];
  private searchText = '';
  private sortState: SortState[] = [];
  private selectedKeys = new Set<string>();
  private readOnly = false;
  private editable = false;
  private keyboardNavigation = true;
  private ariaLabel = 'Data grid';
  private gridApi: GridApi<DataGridInternalRow> | null = null;
  private isInitialized = false;
  private lastColumnState: ColumnState[] = [];
  private fieldBounds = new Map<string, { Min: number; Max: number }>();
  private readonly onDetailCollapse = (key: string): void => {
    this.CollapseRow(key);
  };
  private cachedFullWidthParams: DataGridDetailRendererParams = {
    Template: null,
    OnCollapse: this.onDetailCollapse,
    AriaLabelPrefix: this.ariaLabel,
  };

  // ── Public view models & AG Grid bindings ──────────────────────────────────

  public ColumnDefs: ColDef<DataGridInternalRow>[] = [];
  public DisplayedRows: DataGridInternalRow[] = [];
  public FooterSummaries: GridColumnFooterSummary[] = [];
  public DefaultColDef: ColDef<DataGridInternalRow> = this.buildDefaultColDef();
  public RowSelectionConfig: RowSelectionOptions<DataGridInternalRow> | undefined = undefined;
  public LiveAnnouncement = '';
  public readonly DetailCellRenderer = MJDataGridDetailCellRendererComponent;
  public readonly GridOptions: GridOptions<DataGridInternalRow> = {
    onGridPreDestroyed: (event) => {
      this.OnGridPreDestroyed(event);
    },
  };
  public readonly GridTheme: Theme = themeAlpine.withParams({
    backgroundColor: 'var(--mj-bg-surface)',
    foregroundColor: 'var(--mj-text-primary)',
    headerBackgroundColor: 'var(--mj-bg-surface-card)',
    headerTextColor: 'var(--mj-text-primary)',
    borderColor: 'var(--mj-border-default)',
    rowHoverColor: 'var(--mj-display-grid-row-bg-hover, var(--mj-bg-surface-hover))',
    selectedRowBackgroundColor: 'color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface))',
    oddRowBackgroundColor: 'var(--mj-bg-surface)',
    accentColor: 'var(--mj-brand-primary)',
    fontFamily: 'var(--mj-font-family, inherit)',
  });

  /** MIT AG Grid Community callback marking synthetic detail sentinel rows as full-width. */
  public readonly IsFullWidthRow = (params: IsFullWidthRowParams<DataGridInternalRow>): boolean =>
    IsDataGridDetailRow(params.rowNode.data);

  /** MIT AG Grid Community dynamic height callback sizing detail rows separately from master rows. */
  public readonly GetRowHeight = (params: RowHeightParams<DataGridInternalRow>): number =>
    IsDataGridDetailRow(params.data) ? this.detailRowHeight : this.ResolvedRowHeight;

  /** MIT AG Grid Community row-identity callback separating master and detail sentinel keys. */
  public readonly GetRowId = (params: GetRowIdParams<DataGridInternalRow>): string => {
    if (IsDataGridDetailRow(params.data)) {
      return params.data.__mjDetailKey;
    }
    return this.resolveRowKey(params.data, 0);
  };

  /** MIT AG Grid Community callback keeping every detail sentinel row attached beneath its parent after sorting. */
  public readonly PostSortRows = (params: PostSortRowsParams<DataGridInternalRow>): void => {
    const detailsByParent = new Map<string, IRowNode<DataGridInternalRow>[]>();
    const masterNodes: IRowNode<DataGridInternalRow>[] = [];
    for (const node of params.nodes) {
      if (IsDataGridDetailRow(node.data)) {
        const list = detailsByParent.get(node.data.__mjParentKey);
        if (list) {
          list.push(node);
        } else {
          detailsByParent.set(node.data.__mjParentKey, [node]);
        }
      } else {
        masterNodes.push(node);
      }
    }
    if (detailsByParent.size === 0) return;

    const reordered: IRowNode<DataGridInternalRow>[] = [];
    for (let i = 0; i < masterNodes.length; i++) {
      const node = masterNodes[i]!;
      reordered.push(node);
      if (node.data && !IsDataGridDetailRow(node.data)) {
        const key = this.resolveRowKey(node.data, i);
        const sentinels = detailsByParent.get(key);
        if (sentinels) {
          reordered.push(...sentinels);
          detailsByParent.delete(key);
        }
      }
    }
    params.nodes.splice(0, params.nodes.length, ...reordered);
  };

  /** Stable cached parameters handed to {@link MJDataGridDetailCellRendererComponent}. */
  public get FullWidthCellRendererParams(): DataGridDetailRendererParams {
    return this.cachedFullWidthParams;
  }

  // ── Inputs (strict PascalCase, setter-driven) ──────────────────────────────

  @Input()
  public set Rows(value: DisplayRecord[] | null | undefined) {
    this.rows = value ? [...value] : [];
    if (this.shouldInferColumnsFromRows()) {
      this.rebuildColumns();
    }
    this.rebuildProjection();
  }
  public get Rows(): DisplayRecord[] {
    return this.rows;
  }

  @Input()
  public set Columns(value: DataGridColumnDef[] | null | undefined) {
    this.columns = value ? [...value] : null;
    this.rebuildColumnsAndSummaries();
  }
  public get Columns(): DataGridColumnDef[] | null {
    return this.columns;
  }

  @Input()
  public set Schema(value: IDatasetSchema | null | undefined) {
    this.schema = value ?? null;
    this.rebuildColumnsAndSummaries();
  }
  public get Schema(): IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set RowKeyField(value: string) {
    if (value === this.rowKeyField) return;
    this.rowKeyField = value || 'ID';
    this.rebuildProjection();
  }
  public get RowKeyField(): string {
    return this.rowKeyField;
  }

  @Input()
  public set SelectionMode(value: DataGridSelectionMode) {
    if (value === this.selectionMode) return;
    this.selectionMode = value;
    this.RowSelectionConfig = this.buildRowSelection(value);
    this.cdr.markForCheck();
  }
  public get SelectionMode(): DataGridSelectionMode {
    return this.selectionMode;
  }

  @Input()
  public set Density(value: DataGridDensity) {
    if (value === this.density) return;
    this.density = value;
    this.getActiveGridApi()?.resetRowHeights();
    this.cdr.markForCheck();
  }
  public get Density(): DataGridDensity {
    return this.density;
  }

  @Input()
  public set RowHeight(value: number | null) {
    this.rowHeightOverride = value;
    this.getActiveGridApi()?.resetRowHeights();
    this.cdr.markForCheck();
  }
  public get RowHeight(): number | null {
    return this.rowHeightOverride;
  }

  @Input()
  public set HeaderHeight(value: number) {
    this.headerHeight = value > 0 ? value : DEFAULT_HEADER_HEIGHT_PX;
    this.cdr.markForCheck();
  }
  public get HeaderHeight(): number {
    return this.headerHeight;
  }

  @Input() public ShowToolbar = false;
  @Input() public ShowSearch = true;
  @Input() public ShowFooterTotals = false;
  @Input() public Loading = false;
  @Input() public EmptyMessage = 'No records to display.';

  @Input()
  public set AriaLabel(value: string) {
    const next = value ?? 'Data grid';
    if (next === this.ariaLabel) return;
    this.ariaLabel = next;
    this.refreshFullWidthParams();
    this.cdr.markForCheck();
  }
  public get AriaLabel(): string {
    return this.ariaLabel;
  }

  @Input()
  public set SearchText(value: string) {
    const next = value ?? '';
    if (next === this.searchText) return;
    this.searchText = next;
    this.rebuildProjection();
  }
  public get SearchText(): string {
    return this.searchText;
  }

  @Input()
  public set SortState(value: SortState[] | null | undefined) {
    this.sortState = value ? [...value] : [];
    this.rebuildProjection();
    if (this.getActiveGridApi()) {
      this.applySortStateToGrid();
      this.captureColumnState();
    }
  }
  public get SortState(): SortState[] {
    return this.sortState;
  }

  @Input()
  public set ColumnSummaries(value: Record<string, GridColumnSummaryOp> | null | undefined) {
    this.columnSummaries = value ? { ...value } : {};
    this.rebuildFooterSummaries();
  }
  public get ColumnSummaries(): Record<string, GridColumnSummaryOp> {
    return this.columnSummaries;
  }

  @Input()
  public set ConditionalFormatRules(value: GridConditionalFormatRule[] | null | undefined) {
    this.conditionalFormatRules = value ? [...value] : [];
    this.fieldBounds = GridFormattingEngine.ComputeFieldBounds(this.rows, this.conditionalFormatRules);
    this.rebuildColumns();
  }
  public get ConditionalFormatRules(): GridConditionalFormatRule[] {
    return this.conditionalFormatRules;
  }

  @Input()
  public set ReadOnly(value: boolean) {
    this.readOnly = value;
    this.DefaultColDef = this.buildDefaultColDef();
    this.rebuildColumns();
  }
  public get ReadOnly(): boolean {
    return this.readOnly;
  }

  @Input()
  public set Editable(value: boolean) {
    this.editable = value;
    this.DefaultColDef = this.buildDefaultColDef();
    this.rebuildColumns();
  }
  public get Editable(): boolean {
    return this.editable;
  }

  @Input()
  public set KeyboardNavigation(value: boolean) {
    this.keyboardNavigation = value;
    this.cdr.markForCheck();
  }
  public get KeyboardNavigation(): boolean {
    return this.keyboardNavigation;
  }

  // ── Master-detail row expansion inputs ─────────────────────────────────────

  @Input()
  public set RowExpandable(value: boolean) {
    if (value === this.rowExpandable) return;
    this.rowExpandable = value;
    this.rebuildColumns();
    this.rebuildDisplayedRows();
  }
  public get RowExpandable(): boolean {
    return this.rowExpandable;
  }

  @Input()
  public set AllowMultipleExpanded(value: boolean) {
    this.allowMultipleExpanded = value;
    this.detailState = {
      ExpandedKeys: new Set(this.detailState.ExpandedKeys),
      AllowMultipleExpanded: value,
    };
  }
  public get AllowMultipleExpanded(): boolean {
    return this.allowMultipleExpanded;
  }

  @Input()
  public set DetailRowTemplate(value: TemplateRef<DataGridDetailRowContext> | null) {
    if (value === this.detailRowTemplate) return;
    this.detailRowTemplate = value;
    this.refreshFullWidthParams();
    this.getActiveGridApi()?.redrawRows();
    this.cdr.markForCheck();
  }
  public get DetailRowTemplate(): TemplateRef<DataGridDetailRowContext> | null {
    return this.detailRowTemplate;
  }

  @Input()
  public set DetailRowHeight(value: number) {
    this.detailRowHeight = value > 0 ? value : DEFAULT_DETAIL_ROW_HEIGHT_PX;
    this.getActiveGridApi()?.resetRowHeights();
    this.cdr.markForCheck();
  }
  public get DetailRowHeight(): number {
    return this.detailRowHeight;
  }

  @Input()
  public set ExpandedRowKeys(value: string[] | null | undefined) {
    this.detailState = {
      ExpandedKeys: new Set(value ?? []),
      AllowMultipleExpanded: this.allowMultipleExpanded,
    };
    this.rebuildDisplayedRows();
    this.refreshExpanderColumn();
    this.getActiveGridApi()?.resetRowHeights();
  }
  public get ExpandedRowKeys(): string[] {
    return Array.from(this.detailState.ExpandedKeys);
  }

  // ── Optional TemplateRef slots ─────────────────────────────────────────────

  @Input() public CellTemplate: TemplateRef<DataGridCellTemplateContext> | null = null;
  @Input() public ToolbarTemplate: TemplateRef<unknown> | null = null;
  @Input() public EmptyStateTemplate: TemplateRef<unknown> | null = null;

  // ── Outputs (uniform MJCancellableEventArgs Before* / After*) ──────────────

  @Output() public readonly BeforeRowExpand = new EventEmitter<BeforeDataGridRowExpandEventArgs>();
  @Output() public readonly AfterRowExpand = new EventEmitter<AfterDataGridRowExpandEventArgs>();
  @Output() public readonly BeforeRowCollapse = new EventEmitter<BeforeDataGridRowCollapseEventArgs>();
  @Output() public readonly AfterRowCollapse = new EventEmitter<AfterDataGridRowCollapseEventArgs>();
  @Output() public readonly BeforeRowSelect = new EventEmitter<BeforeDataGridRowSelectEventArgs>();
  @Output() public readonly AfterRowSelect = new EventEmitter<AfterDataGridRowSelectEventArgs>();
  @Output() public readonly BeforeRowClick = new EventEmitter<BeforeDataGridRowClickEventArgs>();
  @Output() public readonly AfterRowClick = new EventEmitter<AfterDataGridRowClickEventArgs>();
  @Output() public readonly BeforeRowDoubleClick = new EventEmitter<BeforeDataGridRowDoubleClickEventArgs>();
  @Output() public readonly AfterRowDoubleClick = new EventEmitter<AfterDataGridRowDoubleClickEventArgs>();
  @Output() public readonly BeforeCellEdit = new EventEmitter<BeforeDataGridCellEditEventArgs>();
  @Output() public readonly AfterCellEdit = new EventEmitter<AfterDataGridCellEditEventArgs>();
  @Output() public readonly BeforeSortChange = new EventEmitter<BeforeDataGridSortChangeEventArgs>();
  @Output() public readonly AfterSortChange = new EventEmitter<AfterDataGridSortChangeEventArgs>();
  @Output() public readonly BeforeColumnResize = new EventEmitter<BeforeDataGridColumnResizeEventArgs>();
  @Output() public readonly AfterColumnResize = new EventEmitter<AfterDataGridColumnResizeEventArgs>();
  @Output() public readonly BeforeColumnMove = new EventEmitter<BeforeDataGridColumnMoveEventArgs>();
  @Output() public readonly AfterColumnMove = new EventEmitter<AfterDataGridColumnMoveEventArgs>();
  @Output() public readonly SelectionChanged = new EventEmitter<string[]>();
  @Output() public readonly SearchTextChanged = new EventEmitter<string>();
  @Output() public readonly StateChanged = new EventEmitter<DataGridState>();
  @Output() public readonly ExportRequested = new EventEmitter<string>();

  public get ResolvedRowHeight(): number {
    return this.rowHeightOverride ?? DATA_GRID_DENSITY_ROW_HEIGHTS[this.density];
  }

  public get MasterRowCount(): number {
    return this.getFilteredSortedRows().length;
  }

  public get SelectedRowKeys(): string[] {
    return Array.from(this.selectedKeys);
  }

  public ngOnInit(): void {
    this.isInitialized = true;
    this.RowSelectionConfig = this.buildRowSelection(this.selectionMode);
    this.rebuildColumnsAndSummaries();
    this.rebuildProjection();
  }

  // ── Imperative Public API ──────────────────────────────────────────────────

  /** Expands the master row matching `key`, honoring synchronous `BeforeRowExpand` cancellation. */
  public ExpandRow(key: string): boolean {
    if (!this.rowExpandable || this.detailState.ExpandedKeys.has(key)) {
      return false;
    }
    const located = this.findMasterRow(key);
    if (!located) return false;

    const beforeArgs = new BeforeDataGridRowExpandEventArgs(this, located.Row, key, located.Index);
    this.BeforeRowExpand.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.announce(`Expansion canceled for row ${key}${beforeArgs.CancelReason ? `: ${beforeArgs.CancelReason}` : ''}`);
      return false;
    }

    this.detailState = GridFormattingEngine.ToggleMasterDetailRow(this.detailState, key);
    this.rebuildDisplayedRows();
    this.refreshExpanderColumn();
    this.getActiveGridApi()?.resetRowHeights();
    this.AfterRowExpand.emit(new AfterDataGridRowExpandEventArgs(this, located.Row, key, located.Index));
    this.announce(`Expanded details for row ${key}`);
    this.emitStateChanged();
    return true;
  }

  /** Collapses the master row matching `key`, honoring synchronous `BeforeRowCollapse` cancellation. */
  public CollapseRow(key: string): boolean {
    if (!this.detailState.ExpandedKeys.has(key)) {
      return false;
    }
    const located = this.findMasterRow(key);
    const row = located?.Row ?? {};
    const index = located?.Index ?? -1;

    const beforeArgs = new BeforeDataGridRowCollapseEventArgs(this, row, key, index);
    this.BeforeRowCollapse.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.announce(`Collapse canceled for row ${key}`);
      return false;
    }

    this.detailState = GridFormattingEngine.ToggleMasterDetailRow(this.detailState, key);
    this.rebuildDisplayedRows();
    this.refreshExpanderColumn();
    this.getActiveGridApi()?.resetRowHeights();
    this.AfterRowCollapse.emit(new AfterDataGridRowCollapseEventArgs(this, row, key, index));
    this.announce(`Collapsed details for row ${key}`);
    this.emitStateChanged();
    return true;
  }

  /** Toggles expansion for the master row matching `key`. */
  public ToggleRow(key: string): boolean {
    return this.IsRowExpanded(key) ? this.CollapseRow(key) : this.ExpandRow(key);
  }

  /** Expands all master rows (when `AllowMultipleExpanded` is true), honoring `BeforeRowExpand`. */
  public ExpandAll(): void {
    if (!this.rowExpandable) return;
    const rows = this.getFilteredSortedRows();
    if (!this.allowMultipleExpanded) {
      if (rows.length > 0) {
        this.ExpandRow(this.resolveRowKey(rows[0]!, 0));
      }
      return;
    }
    rows.forEach((row, idx) => {
      this.ExpandRow(this.resolveRowKey(row, idx));
    });
  }

  /** Collapses all expanded master rows, honoring `BeforeRowCollapse`. */
  public CollapseAll(): void {
    const keys = Array.from(this.detailState.ExpandedKeys);
    for (const key of keys) {
      this.CollapseRow(key);
    }
  }

  /** Returns true when `key` is currently expanded. */
  public IsRowExpanded(key: string): boolean {
    return this.detailState.ExpandedKeys.has(key);
  }

  /** Programmatically selects the supplied row keys (honoring `BeforeRowSelect`). */
  public SelectRows(keys: readonly string[]): void {
    const next = new Set<string>();
    keys.forEach((key, i) => {
      const located = this.findMasterRow(key);
      if (!located) return;
      const beforeArgs = new BeforeDataGridRowSelectEventArgs(
        this,
        located.Row,
        key,
        located.Index,
        i > 0,
      );
      this.BeforeRowSelect.emit(beforeArgs);
      if (beforeArgs.Cancel) return;
      next.add(key);
      this.AfterRowSelect.emit(
        new AfterDataGridRowSelectEventArgs(this, located.Row, key, located.Index, Array.from(next)),
      );
    });
    this.selectedKeys = next;
    this.syncAgGridSelection();
    this.SelectionChanged.emit(Array.from(this.selectedKeys));
    this.announce(`${this.selectedKeys.size} row(s) selected`);
    this.emitStateChanged();
    this.cdr.markForCheck();
  }

  /** Clears all selected rows. */
  public ClearSelection(): void {
    this.selectedKeys.clear();
    this.getActiveGridApi()?.deselectAll();
    this.SelectionChanged.emit([]);
    this.announce('Selection cleared');
    this.emitStateChanged();
    this.cdr.markForCheck();
  }

  /** Scrolls the viewport to bring the master row matching `key` into view. */
  public ScrollToRow(key: string): void {
    const idx = this.DisplayedRows.findIndex((r) => !IsDataGridDetailRow(r) && this.resolveRowKey(r, 0) === key);
    if (idx >= 0) {
      this.getActiveGridApi()?.ensureIndexVisible(idx, 'middle');
    }
  }

  /** Rebuilds columns, projected rows, and footer summaries. */
  public Refresh(): void {
    this.rebuildColumnsAndSummaries();
    this.rebuildProjection();
    const api = this.getActiveGridApi();
    api?.refreshCells({ force: true });
    api?.resetRowHeights();
  }

  /** Resets column widths and order back to their declared defaults. */
  public ResetColumns(): void {
    this.getActiveGridApi()?.resetColumnState();
    this.rebuildColumns();
    this.captureColumnState();
  }

  /** Exports visible master rows and ordered columns as Excel/Sheets-compatible TSV. */
  public ExportTsv(includeHeaders: boolean = true): string {
    const visibleFields = this.resolveColumns()
      .filter((col) => !col.Hidden)
      .map((col) => col.Field);
    const tsv = GridFormattingEngine.FormatRangeAsTsv(
      this.getFilteredSortedRows(),
      visibleFields,
      includeHeaders,
    );
    this.ExportRequested.emit(tsv);
    return tsv;
  }

  /** Captures the current grid runtime state. */
  public GetState(): DataGridState {
    const columnWidths: Record<string, number> = {};
    const columnOrder: string[] = [];
    for (const colState of this.getColumnStateSafe()) {
      if (colState.colId === EXPANDER_COL_ID) continue;
      columnOrder.push(colState.colId);
      if (typeof colState.width === 'number') {
        columnWidths[colState.colId] = colState.width;
      }
    }
    return {
      ExpandedRowKeys: Array.from(this.detailState.ExpandedKeys),
      SelectedRowKeys: Array.from(this.selectedKeys),
      SortState: [...this.sortState],
      SearchText: this.searchText,
      ColumnWidths: columnWidths,
      ColumnOrder: columnOrder,
    };
  }

  /** Restores a previously captured grid runtime state. */
  public ApplyState(state: DataGridState): void {
    this.searchText = state.SearchText ?? '';
    this.sortState = [...(state.SortState ?? [])];
    this.selectedKeys = new Set(state.SelectedRowKeys ?? []);
    this.detailState = {
      ExpandedKeys: new Set(state.ExpandedRowKeys ?? []),
      AllowMultipleExpanded: this.allowMultipleExpanded,
    };
    this.rebuildProjection();
    const api = this.getActiveGridApi();
    if (api) {
      this.applySortStateToGrid();
      this.captureColumnState();
    }
    this.refreshExpanderColumn();
    api?.resetRowHeights();
    this.syncAgGridSelection();
  }

  // ── AG Grid Event Handlers ─────────────────────────────────────────────────

  public OnGridReady(event: GridReadyEvent<DataGridInternalRow>): void {
    this.gridApi = event.api;
    if (this.sortState.length > 0) {
      this.applySortStateToGrid();
    }
    this.syncAgGridSelection();
    this.captureColumnState();
    this.cdr.markForCheck();
  }

  public OnGridPreDestroyed(event?: GridPreDestroyedEvent<DataGridInternalRow>): void {
    if (!event || !event.api || this.gridApi === event.api) {
      this.gridApi = null;
    }
  }

  public OnGridColumnsChanged(): void {
    if (this.lastColumnState.length === 0 || this.columnIdSetChanged()) {
      this.captureColumnState();
    }
  }

  public OnRowClicked(event: RowClickedEvent<DataGridInternalRow>): void {
    if (!event.data || IsDataGridDetailRow(event.data)) return;
    const key = this.resolveRowKey(event.data, event.rowIndex ?? 0);
    const idx = this.resolveMasterIndex(key, event.rowIndex ?? 0);
    const beforeArgs = new BeforeDataGridRowClickEventArgs(this, event.data, key, idx);
    this.BeforeRowClick.emit(beforeArgs);
    if (beforeArgs.Cancel) return;
    this.AfterRowClick.emit(new AfterDataGridRowClickEventArgs(this, event.data, key, idx));
  }

  public OnCellClicked(event: CellClickedEvent<DataGridInternalRow>): void {
    if (!event.data || IsDataGridDetailRow(event.data)) return;
    const field = event.colDef.field;
    if (!field) return;
    const key = this.resolveRowKey(event.data, event.rowIndex ?? 0);
    const idx = this.resolveMasterIndex(key, event.rowIndex ?? 0);
    const beforeArgs = new BeforeDataGridRowClickEventArgs(this, event.data, key, idx, field);
    this.BeforeRowClick.emit(beforeArgs);
    if (beforeArgs.Cancel) return;
    this.AfterRowClick.emit(new AfterDataGridRowClickEventArgs(this, event.data, key, idx, field));
  }

  public OnRowDoubleClicked(event: RowDoubleClickedEvent<DataGridInternalRow>): void {
    if (!event.data || IsDataGridDetailRow(event.data)) return;
    const key = this.resolveRowKey(event.data, event.rowIndex ?? 0);
    const idx = this.resolveMasterIndex(key, event.rowIndex ?? 0);
    const beforeArgs = new BeforeDataGridRowDoubleClickEventArgs(this, event.data, key, idx);
    this.BeforeRowDoubleClick.emit(beforeArgs);
    if (beforeArgs.Cancel) return;
    this.AfterRowDoubleClick.emit(new AfterDataGridRowDoubleClickEventArgs(this, event.data, key, idx));
  }

  public OnCellValueChanged(event: CellValueChangedEvent<DataGridInternalRow>): void {
    if (!event.data || IsDataGridDetailRow(event.data)) return;
    const field = event.colDef.field;
    if (!field) return;
    const key = this.resolveRowKey(event.data, event.rowIndex ?? 0);
    const idx = this.resolveMasterIndex(key, event.rowIndex ?? 0);
    const oldVal = event.oldValue as DisplayFieldValue;
    const newVal = event.newValue as DisplayFieldValue;
    const beforeArgs = new BeforeDataGridCellEditEventArgs(this, event.data, key, idx, field, oldVal, newVal);
    this.BeforeCellEdit.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      event.data[field] = oldVal;
      this.getActiveGridApi()?.refreshCells({ rowNodes: [event.node], columns: [field], force: true });
      this.announce(`Edit canceled for ${field}`);
      return;
    }
    const finalVal = beforeArgs.ModifiedValue !== undefined ? beforeArgs.ModifiedValue : newVal;
    event.data[field] = finalVal;
    this.AfterCellEdit.emit(new AfterDataGridCellEditEventArgs(this, event.data, key, idx, field, oldVal, finalVal));
    this.rebuildFooterSummaries();
    this.announce(`Updated ${field}`);
  }

  public OnCellKeyDown(
    event: CellKeyDownEvent<DataGridInternalRow> | FullWidthCellKeyDownEvent<DataGridInternalRow>,
  ): void {
    if (!this.keyboardNavigation || !event.data) return;
    const keyboardEvent = event.event as KeyboardEvent | null;
    if (!keyboardEvent) return;
    if (IsDataGridDetailRow(event.data)) {
      if (keyboardEvent.key === 'Escape') {
        keyboardEvent.preventDefault();
        this.CollapseRow(event.data.__mjParentKey);
      }
      return;
    }
    if (!('colDef' in event)) return;
    const key = this.resolveRowKey(event.data, event.rowIndex ?? 0);
    if (this.rowExpandable && event.colDef.colId === EXPANDER_COL_ID) {
      if (keyboardEvent.key === 'ArrowRight') {
        keyboardEvent.preventDefault();
        this.ExpandRow(key);
      } else if (keyboardEvent.key === 'ArrowLeft') {
        keyboardEvent.preventDefault();
        this.CollapseRow(key);
      } else if (keyboardEvent.key === 'Enter' || keyboardEvent.key === ' ') {
        keyboardEvent.preventDefault();
        this.ToggleRow(key);
      }
      return;
    }
    if (this.rowExpandable && keyboardEvent.altKey) {
      if (keyboardEvent.key === 'ArrowRight') {
        keyboardEvent.preventDefault();
        this.ExpandRow(key);
      } else if (keyboardEvent.key === 'ArrowLeft') {
        keyboardEvent.preventDefault();
        this.CollapseRow(key);
      }
    }
  }

  public OnSortChanged(_event: SortChangedEvent<DataGridInternalRow>): void {
    const colStates = this.getColumnStateSafe();
    const nextSort = this.extractSortState(colStates);
    if (this.sortStatesEqual(nextSort, this.sortState)) return;
    const beforeArgs = new BeforeDataGridSortChangeEventArgs(this, nextSort);
    this.BeforeSortChange.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.applySortStateToGrid();
      this.announce('Sort change canceled');
      return;
    }
    this.sortState = nextSort;
    this.captureColumnState();
    this.AfterSortChange.emit(new AfterDataGridSortChangeEventArgs(this, nextSort));
    this.announce(nextSort.length > 0 ? `Sorted by ${nextSort.map((s) => `${s.field} ${s.direction}`).join(', ')}` : 'Sort cleared');
    this.emitStateChanged();
  }

  public OnColumnResized(event: ColumnResizedEvent<DataGridInternalRow>): void {
    if (!event.finished || !event.column) return;
    const field = event.column.getColId();
    const width = event.column.getActualWidth();
    const previous = this.lastColumnState.find((col) => col.colId === field);
    if (previous && typeof previous.width === 'number' && previous.width === width) return;
    const beforeArgs = new BeforeDataGridColumnResizeEventArgs(this, field, width);
    this.BeforeColumnResize.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.restoreColumnState();
      this.announce(`Resize canceled for ${field}`);
      return;
    }
    this.captureColumnState();
    this.AfterColumnResize.emit(new AfterDataGridColumnResizeEventArgs(this, field, width));
    this.emitStateChanged();
  }

  public OnColumnMoved(event: ColumnMovedEvent<DataGridInternalRow>): void {
    if (!event.finished || !event.column || event.toIndex === undefined) return;
    const currentOrder = this.getColumnStateSafe();
    if (this.lastColumnState.length > 0 && this.columnOrdersEqual(currentOrder, this.lastColumnState)) return;
    const field = event.column.getColId();
    const beforeArgs = new BeforeDataGridColumnMoveEventArgs(this, field, event.toIndex);
    this.BeforeColumnMove.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.restoreColumnState();
      this.announce(`Column move canceled for ${field}`);
      return;
    }
    this.captureColumnState();
    this.AfterColumnMove.emit(new AfterDataGridColumnMoveEventArgs(this, field, event.toIndex));
    this.emitStateChanged();
  }

  public OnSelectionChanged(_event: SelectionChangedEvent<DataGridInternalRow>): void {
    const selectedNodes = this.getActiveGridApi()?.getSelectedNodes() ?? [];
    const prevKeys = new Set(this.selectedKeys);
    const nextKeys = new Set<string>();
    const acceptedAfter: Array<{ Row: DisplayRecord; Key: string; Index: number }> = [];
    const canceledNodes: IRowNode<DataGridInternalRow>[] = [];

    for (const node of selectedNodes) {
      const data = node.data;
      if (!data || IsDataGridDetailRow(data)) continue;
      const key = this.resolveRowKey(data, node.rowIndex ?? 0);
      if (prevKeys.has(key)) {
        nextKeys.add(key);
        continue;
      }
      const idx = this.resolveMasterIndex(key, node.rowIndex ?? 0);
      const beforeArgs = new BeforeDataGridRowSelectEventArgs(this, data, key, idx, nextKeys.size > 0);
      this.BeforeRowSelect.emit(beforeArgs);
      if (beforeArgs.Cancel) {
        canceledNodes.push(node);
        continue;
      }
      nextKeys.add(key);
      acceptedAfter.push({ Row: data, Key: key, Index: idx });
    }

    if (canceledNodes.length > 0 && nextKeys.size === 0 && prevKeys.size > 0) {
      this.selectedKeys = prevKeys;
      this.syncAgGridSelectionNodes();
      this.announce('Selection canceled');
      this.cdr.markForCheck();
      return;
    }

    for (const node of canceledNodes) {
      node.setSelected(false);
    }

    if (this.setsEqual(nextKeys, prevKeys)) {
      this.cdr.markForCheck();
      return;
    }

    const finalKeys = Array.from(nextKeys);
    this.selectedKeys = nextKeys;
    for (const entry of acceptedAfter) {
      this.AfterRowSelect.emit(
        new AfterDataGridRowSelectEventArgs(this, entry.Row, entry.Key, entry.Index, finalKeys),
      );
    }
    this.SelectionChanged.emit(finalKeys);
    this.announce(`${finalKeys.length} row(s) selected`);
    this.emitStateChanged();
  }

  public OnSearchEvent(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.OnSearchInput(target?.value ?? '');
  }

  public OnSearchInput(value: string): void {
    this.searchText = value;
    this.SearchTextChanged.emit(value);
    this.rebuildProjection();
    this.emitStateChanged();
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private rebuildColumnsAndSummaries(): void {
    this.fieldBounds = GridFormattingEngine.ComputeFieldBounds(this.rows, this.conditionalFormatRules);
    this.rebuildColumns();
    this.rebuildFooterSummaries();
  }

  private rebuildProjection(): void {
    this.fieldBounds = GridFormattingEngine.ComputeFieldBounds(this.rows, this.conditionalFormatRules);
    this.rebuildDisplayedRows();
    this.rebuildFooterSummaries();
  }

  private rebuildDisplayedRows(): void {
    const masterRows = this.getFilteredSortedRows();
    const out: DataGridInternalRow[] = [];
    for (let i = 0; i < masterRows.length; i++) {
      const row = masterRows[i]!;
      out.push(row);
      if (this.rowExpandable) {
        const key = this.resolveRowKey(row, i);
        if (this.detailState.ExpandedKeys.has(key)) {
          const sentinel: DataGridDetailSentinelRow = {
            __mjIsDetailRow: true,
            __mjDetailKey: `${DETAIL_KEY_PREFIX}${key}`,
            __mjParentKey: key,
            __mjParentRow: row,
            __mjParentIndex: i,
          };
          out.push(sentinel);
        }
      }
    }
    this.DisplayedRows = out;
    this.cdr.markForCheck();
  }

  private rebuildColumns(): void {
    const defs: ColDef<DataGridInternalRow>[] = [];
    if (this.rowExpandable) {
      defs.push(this.buildExpanderColDef());
    }
    for (const col of this.resolveColumns()) {
      defs.push(this.buildAgColDef(col));
    }
    this.ColumnDefs = defs;
    this.cdr.markForCheck();
  }

  private rebuildFooterSummaries(): void {
    const merged: Record<string, GridColumnSummaryOp> = { ...this.columnSummaries };
    for (const col of this.resolveColumns()) {
      if (col.SummaryOp && col.SummaryOp !== 'none' && !(col.Field in merged)) {
        merged[col.Field] = col.SummaryOp;
      }
    }
    this.FooterSummaries =
      Object.keys(merged).length > 0
        ? GridFormattingEngine.ComputeFooterSummaries(this.getFilteredSortedRows(), merged)
        : [];
    this.cdr.markForCheck();
  }

  private buildExpanderColDef(): ColDef<DataGridInternalRow> {
    const rendererParams: DataGridExpanderRendererParams = {
      IsExpanded: (key: string) => this.detailState.ExpandedKeys.has(key),
      OnToggle: (key: string) => {
        this.ToggleRow(key);
      },
      GetRowKey: (row: DisplayRecord, rowIndex: number) => this.resolveRowKey(row, rowIndex),
      GetRowLabel: (row: DisplayRecord, rowKey: string) => this.resolveRowLabel(row, rowKey),
    };
    return {
      colId: EXPANDER_COL_ID,
      headerName: '',
      width: EXPANDER_COLUMN_WIDTH_PX,
      minWidth: EXPANDER_COLUMN_WIDTH_PX,
      maxWidth: EXPANDER_COLUMN_WIDTH_PX,
      pinned: 'left',
      sortable: false,
      filter: false,
      resizable: false,
      editable: false,
      suppressMovable: true,
      cellRenderer: MJDataGridExpanderCellRendererComponent,
      cellRendererParams: rendererParams,
    };
  }

  private buildAgColDef(col: DataGridColumnDef): ColDef<DataGridInternalRow> {
    const colDef: ColDef<DataGridInternalRow> = {
      colId: col.Field,
      field: col.Field,
      headerName: col.HeaderName ?? col.Field,
      headerTooltip: col.HeaderTooltip,
      width: col.Width,
      minWidth: col.MinWidth ?? DEFAULT_COLUMN_MIN_WIDTH_PX,
      maxWidth: col.MaxWidth,
      flex: col.Flex,
      hide: Boolean(col.Hidden),
      pinned: col.Pinned ?? undefined,
      sortable: col.Sortable !== false,
      filter: col.Filterable !== false,
      filterValueGetter: (params) => {
        const data = params.data;
        if (!data) return undefined;
        return IsDataGridDetailRow(data) ? data.__mjParentRow[col.Field] : data[col.Field];
      },
      resizable: col.Resizable !== false,
      editable: !this.readOnly && (col.Editable ?? this.editable),
      cellClass: (params) => this.buildConditionalCellClass(col.Field, params.value),
      valueFormatter: (params) => {
        if (!params.data || IsDataGridDetailRow(params.data)) return '';
        if (col.ValueFormatter) {
          return col.ValueFormatter(params.value as DisplayFieldValue, params.data);
        }
        return this.formatValue(params.value as DisplayFieldValue, col);
      },
    };
    return colDef;
  }

  private buildConditionalCellClass(field: string, value: unknown): string {
    if (this.conditionalFormatRules.length === 0) return '';
    const evalResult = GridFormattingEngine.EvaluateCell(
      field,
      value as DisplayFieldValue,
      this.conditionalFormatRules,
      this.fieldBounds,
    );
    if (!evalResult.Matched || !evalResult.Style) return '';
    return `mj-dg-cf-${evalResult.Style} mj-dg-tone-${evalResult.Tone ?? 'info'}`;
  }

  private buildDefaultColDef(): ColDef<DataGridInternalRow> {
    return {
      sortable: true,
      filter: true,
      resizable: true,
      editable: !this.readOnly && this.editable,
      minWidth: DEFAULT_COLUMN_MIN_WIDTH_PX,
    };
  }

  private buildRowSelection(mode: DataGridSelectionMode): RowSelectionOptions<DataGridInternalRow> | undefined {
    const isRowSelectable = (node: IRowNode<DataGridInternalRow>): boolean =>
      Boolean(node.data) && !IsDataGridDetailRow(node.data);
    if (mode === 'none') return undefined;
    if (mode === 'single') {
      return { mode: 'singleRow', checkboxes: false, enableClickSelection: true, isRowSelectable };
    }
    if (mode === 'multiple') {
      return { mode: 'multiRow', checkboxes: false, enableClickSelection: true, isRowSelectable };
    }
    return { mode: 'multiRow', checkboxes: true, headerCheckbox: true, enableClickSelection: true, isRowSelectable };
  }

  private shouldInferColumnsFromRows(): boolean {
    return (
      (!this.columns || this.columns.length === 0) &&
      (!this.schema || this.schema.Fields.length === 0)
    );
  }

  private refreshFullWidthParams(): void {
    if (
      this.cachedFullWidthParams.Template === this.detailRowTemplate &&
      this.cachedFullWidthParams.AriaLabelPrefix === this.ariaLabel
    ) {
      return;
    }
    this.cachedFullWidthParams = {
      Template: this.detailRowTemplate,
      OnCollapse: this.onDetailCollapse,
      AriaLabelPrefix: this.ariaLabel,
    };
  }

  private getActiveGridApi(): GridApi<DataGridInternalRow> | null {
    if (!this.gridApi || this.gridApi.isDestroyed?.()) {
      return null;
    }
    return this.gridApi;
  }

  private getColumnStateSafe(): ColumnState[] {
    const api = this.getActiveGridApi();
    if (!api) return [];
    const state = api.getColumnState();
    return Array.isArray(state) ? state : [];
  }

  private captureColumnState(): void {
    const api = this.getActiveGridApi();
    if (!api) return;
    const state = api.getColumnState();
    if (!Array.isArray(state)) return;
    this.lastColumnState = state.map((col) => ({ ...col }));
  }

  private applySortStateToGrid(): void {
    const api = this.getActiveGridApi();
    if (!api) return;
    api.applyColumnState({
      defaultState: { sort: null },
      state: this.sortState.map((s, idx) => ({
        colId: s.field,
        sort: s.direction,
        sortIndex: idx,
      })),
    });
  }

  private restoreColumnState(): void {
    const api = this.getActiveGridApi();
    if (!api) return;
    if (this.lastColumnState.length > 0) {
      api.applyColumnState({ state: this.lastColumnState, applyOrder: true });
    } else {
      this.applySortStateToGrid();
    }
  }

  private refreshExpanderColumn(): void {
    this.getActiveGridApi()?.refreshCells({ columns: [EXPANDER_COL_ID], force: true });
  }

  private extractSortState(colStates: readonly ColumnState[]): SortState[] {
    return colStates
      .filter((c) => c.sort === 'asc' || c.sort === 'desc')
      .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0))
      .map((c) => ({ field: c.colId, direction: c.sort ?? null }));
  }

  private sortStatesEqual(a: readonly SortState[], b: readonly SortState[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i]!.field !== b[i]!.field || a[i]!.direction !== b[i]!.direction) {
        return false;
      }
    }
    return true;
  }

  private columnOrdersEqual(a: readonly ColumnState[], b: readonly ColumnState[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i]!.colId !== b[i]!.colId) {
        return false;
      }
    }
    return true;
  }

  private columnIdSetChanged(): boolean {
    const current = this.getColumnStateSafe();
    if (current.length !== this.lastColumnState.length) return true;
    const prevIds = new Set(this.lastColumnState.map((c) => c.colId));
    return current.some((c) => !prevIds.has(c.colId));
  }

  private setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
    if (a.size !== b.size) return false;
    for (const item of a) {
      if (!b.has(item)) return false;
    }
    return true;
  }

  private resolveColumns(): DataGridColumnDef[] {
    if (this.columns && this.columns.length > 0) {
      return this.columns;
    }
    if (this.schema && this.schema.Fields.length > 0) {
      const visible = this.schema.Fields.filter((f) => ColumnLayoutEngine.ShouldShowField(f));
      const ordered = ColumnLayoutEngine.SortFieldsByImportance(
        visible.length > 0 ? visible : ColumnLayoutEngine.GetDefaultFieldsFallback(this.schema),
      );
      return ordered.map((f) => ({
        Field: f.Name,
        HeaderName: f.DisplayName,
        DataType: f.DataType === 'binary' || f.DataType === 'vector' ? 'string' : f.DataType,
        IsDateOnly: f.IsDateOnly,
        Width: ColumnLayoutEngine.EstimateColumnWidth(f),
        Sortable: f.Capabilities?.Sortable !== false,
        Filterable: f.Capabilities?.Filterable !== false,
        Editable: f.IsEditable,
        HeaderTooltip: ColumnLayoutEngine.BuildHeaderTooltip(f),
      }));
    }
    const first = this.rows[0];
    if (!first) return [];
    return Object.keys(first)
      .filter((k) => !k.startsWith('__mj_'))
      .map((k) => ({ Field: k, HeaderName: k }));
  }

  private getFilteredSortedRows(): DisplayRecord[] {
    const query = this.searchText.trim().toLowerCase();
    const filtered = query
      ? this.rows.filter((row) =>
          Object.values(row).some((val) => val !== null && val !== undefined && String(val).toLowerCase().includes(query)),
        )
      : this.rows;
    if (this.sortState.length === 0) return [...filtered];
    return [...filtered].sort((a, b) => this.compareRows(a, b));
  }

  private compareRows(a: DisplayRecord, b: DisplayRecord): number {
    for (const s of this.sortState) {
      if (!s.direction) continue;
      const av = a[s.field];
      const bv = b[s.field];
      if (av === bv) continue;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      const cmp =
        typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av).localeCompare(String(bv));
      if (cmp !== 0) return s.direction === 'desc' ? -cmp : cmp;
    }
    return 0;
  }

  private formatValue(value: DisplayFieldValue, col: DataGridColumnDef): string {
    if (value === null || value === undefined) return '';
    return FieldFormatterEngine.FormatDisplayValue(value, {
      Name: col.Field,
      DataType: col.DataType ?? 'string',
      IsDateOnly: col.IsDateOnly,
    });
  }

  private resolveRowKey(row: DisplayRecord, fallbackIndex: number): string {
    const raw = row[this.rowKeyField];
    if (raw !== null && raw !== undefined && String(raw).length > 0) {
      return String(raw);
    }
    return `row-${fallbackIndex}`;
  }

  private resolveRowLabel(row: DisplayRecord, fallbackKey: string): string {
    const titleField = this.schema?.TitleField ?? 'Name';
    const raw = row[titleField] ?? row['Title'] ?? row['Name'];
    return raw !== null && raw !== undefined && String(raw).trim().length > 0 ? String(raw) : fallbackKey;
  }

  private findMasterRow(key: string): { Row: DisplayRecord; Index: number } | null {
    const master = this.getFilteredSortedRows();
    for (let i = 0; i < master.length; i++) {
      const row = master[i]!;
      if (this.resolveRowKey(row, i) === key) {
        return { Row: row, Index: i };
      }
    }
    return null;
  }

  private resolveMasterIndex(key: string, fallback: number): number {
    return this.findMasterRow(key)?.Index ?? fallback;
  }

  private syncAgGridSelection(): void {
    if (!this.getActiveGridApi()) return;
    this.syncAgGridSelectionNodes();
  }

  private syncAgGridSelectionNodes(): void {
    const api = this.getActiveGridApi();
    if (!api) return;
    api.forEachNode((node) => {
      if (!node.data || IsDataGridDetailRow(node.data)) return;
      const key = this.resolveRowKey(node.data, node.rowIndex ?? 0);
      node.setSelected(this.selectedKeys.has(key));
    });
  }

  private announce(message: string): void {
    this.LiveAnnouncement = message;
    this.cdr.markForCheck();
  }

  private emitStateChanged(): void {
    if (!this.isInitialized) return;
    this.StateChanged.emit(this.GetState());
  }
}
