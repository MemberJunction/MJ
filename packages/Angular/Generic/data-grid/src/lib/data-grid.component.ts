import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EmbeddedViewRef,
  EventEmitter,
  Input,
  OnDestroy,
  Output,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  inject,
} from '@angular/core';
import type {
  DisplayFieldValue,
  DisplayRecord,
  GridColumnSummaryOp,
  GridConditionalFormatRule,
  GridMasterDetailSlotConfig,
  GridViewConfigSpec,
  IDataFieldSchema,
  IDatasetSchema,
  SortDirection,
  SortState,
} from '@memberjunction/display-core';
import {
  MJGridController,
  type DisplayExportFormat,
  type GridSlotHooks,
} from '@memberjunction/display-core/dom';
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
import {
  DATA_GRID_DENSITY_ROW_HEIGHTS,
  type DataGridCellTemplateContext,
  type DataGridColumnDef,
  type DataGridDensity,
  type DataGridDetailRowContext,
  type DataGridSelectionMode,
  type DataGridState,
} from './data-grid.types';

const DEFAULT_HEADER_HEIGHT_PX = 40; // Default AG Grid header bar height in px
const DEFAULT_DETAIL_ROW_HEIGHT_PX = 240; // Default expanded master-detail panel height in px

/**
 * Pure L1A standalone Angular data grid — thin containment shell over
 * `@memberjunction/display-core/dom` {@link MJGridController}.
 * Zero recreated grid rendering, zero duplicated widget CSS, zero MJ runtime deps.
 */
@Component({
  standalone: true,
  selector: 'mj-data-grid',
  host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-data-grid' },
  templateUrl: './data-grid.component.html',
  styleUrls: ['./data-grid.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJDataGridComponent implements AfterViewInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly viewContainerRef = inject(ViewContainerRef);

  @ViewChild('l1Host', { static: true }) private l1Host?: ElementRef<HTMLElement>;

  private controller: MJGridController | null = null;
  private readonly chromeSlotViews: EmbeddedViewRef<unknown>[] = [];
  private readonly contentSlotViews = new Map<HTMLElement, EmbeddedViewRef<unknown>>();
  private isMounted = false;
  private lastSelectionEmitKey = '';

  private rows: DisplayRecord[] = [];
  private columns: DataGridColumnDef[] | null = null;
  private schema: IDatasetSchema | null = null;
  private rowKeyField = 'ID';
  private selectionMode: DataGridSelectionMode = 'none';
  private density: DataGridDensity = 'comfortable';
  private rowHeightOverride: number | null = null;
  private headerHeight = DEFAULT_HEADER_HEIGHT_PX;
  private showToolbar = false;
  private showColumnFilters = false;
  private showSearch = true;
  private showFooterTotals = false;
  private loading = false;
  private emptyMessage = 'No records to display.';
  private ariaLabel = 'Data grid';
  private searchText = '';
  private sortState: SortState[] = [];
  private columnSummaries: Record<string, GridColumnSummaryOp> = {};
  private conditionalFormatRules: GridConditionalFormatRule[] = [];
  private readOnly = false;
  private editable = false;
  private keyboardNavigation = true;
  private rowExpandable = false;
  private allowMultipleExpanded = true;
  private detailRowHeight = DEFAULT_DETAIL_ROW_HEIGHT_PX;
  private detailRowHeightPx: number | null = null;
  private allowMultiSelect: boolean | undefined = undefined;
  private multiSelectActive = false;
  private selectedRowKeys: string[] = [];
  private expandedRowKeys: string[] = [];
  private masterDetailConfig: GridMasterDetailSlotConfig | null = null;
  private nestingDepth = 0;

  private detailRowTemplate: TemplateRef<DataGridDetailRowContext> | null = null;
  private cellTemplate: TemplateRef<DataGridCellTemplateContext> | null = null;
  private toolbarTemplate: TemplateRef<unknown> | null = null;
  private emptyStateTemplate: TemplateRef<unknown> | null = null;

  // ── Inputs (strict PascalCase, setter-driven) ───────────

  @Input()
  public set Rows(value: DisplayRecord[] | null | undefined) {
    this.rows = value ? [...value] : [];
    this.syncController();
  }
  public get Rows(): DisplayRecord[] {
    return this.rows;
  }

  @Input()
  public set Columns(value: DataGridColumnDef[] | null | undefined) {
    this.columns = value ? [...value] : null;
    this.syncController();
  }
  public get Columns(): DataGridColumnDef[] | null {
    return this.columns;
  }

  @Input()
  public set Schema(value: IDatasetSchema | null | undefined) {
    this.schema = value ?? null;
    this.syncController();
  }
  public get Schema(): IDatasetSchema | null {
    return this.schema;
  }

  @Input()
  public set RowKeyField(value: string) {
    const next = value || 'ID';
    if (next === this.rowKeyField) return;
    this.rowKeyField = next;
    this.syncController();
  }
  public get RowKeyField(): string {
    return this.rowKeyField;
  }

  @Input()
  public set SelectionMode(value: DataGridSelectionMode) {
    if (value === this.selectionMode) return;
    this.selectionMode = value;
    this.syncController();
  }
  public get SelectionMode(): DataGridSelectionMode {
    return this.selectionMode;
  }

  @Input()
  public set Density(value: DataGridDensity) {
    if (value === this.density) return;
    this.density = value;
    if (this.controller) {
      this.controller.SetDensity(value);
    }
  }
  public get Density(): DataGridDensity {
    return this.density;
  }

  @Input()
  public set RowHeight(value: number | null) {
    if (value === this.rowHeightOverride) return;
    this.rowHeightOverride = value;
    this.syncController();
  }
  public get RowHeight(): number | null {
    return this.rowHeightOverride;
  }

  @Input()
  public set HeaderHeight(value: number) {
    const next = value > 0 ? value : DEFAULT_HEADER_HEIGHT_PX;
    if (next === this.headerHeight) return;
    this.headerHeight = next;
    this.syncController();
  }
  public get HeaderHeight(): number {
    return this.headerHeight;
  }

  @Input()
  public set ShowToolbar(value: boolean) {
    if (value === this.showToolbar) return;
    this.showToolbar = value;
    this.syncController();
  }
  public get ShowToolbar(): boolean {
    return this.showToolbar;
  }

  @Input()
  public set ShowSearch(value: boolean) {
    if (value === this.showSearch) return;
    this.showSearch = value;
    this.syncController();
  }
  public get ShowSearch(): boolean {
    return this.showSearch;
  }

  @Input()
  public set ShowFooterTotals(value: boolean) {
    if (value === this.showFooterTotals) return;
    this.showFooterTotals = value;
    this.syncController();
  }
  public get ShowFooterTotals(): boolean {
    return this.showFooterTotals;
  }

  @Input()
  public set Loading(value: boolean) {
    if (value === this.loading) return;
    this.loading = value;
    this.cdr.markForCheck();
  }
  public get Loading(): boolean {
    return this.loading;
  }

  @Input()
  public set EmptyMessage(value: string) {
    const next = value ?? 'No records to display.';
    if (next === this.emptyMessage) return;
    this.emptyMessage = next;
    this.syncController();
  }
  public get EmptyMessage(): string {
    return this.emptyMessage;
  }

  
  private _ariaLabelledBy?: string;
  private _summary?: string;
  private _hideTableToggle = false;

  @Input()
  public get AriaLabelledBy(): string | undefined {
    return this._ariaLabelledBy;
  }
  public set AriaLabelledBy(value: string | undefined) {
    this._ariaLabelledBy = value;
    this.syncController();
  }

  @Input()
  public get Summary(): string | undefined {
    return this._summary;
  }
  public set Summary(value: string | undefined) {
    this._summary = value;
    this.syncController();
  }

  @Input()
  public get HideTableToggle(): boolean {
    return this._hideTableToggle;
  }
  public set HideTableToggle(value: boolean) {
    this._hideTableToggle = Boolean(value);
    this.syncController();
  }

  @Input()
  public set AriaLabel(value: string) {
    const next = value ?? 'Data grid';
    if (next === this.ariaLabel) return;
    this.ariaLabel = next;
    this.syncController();
  }
  public get AriaLabel(): string {
    return this.ariaLabel;
  }

  @Input()
  public set SearchText(value: string) {
    const next = value ?? '';
    if (next === this.searchText) return;
    this.searchText = next;
    this.controller?.SetQuickFilter(next);
  }
  public get SearchText(): string {
    return this.searchText;
  }

  @Input()
  public set SortState(value: SortState[] | null | undefined) {
    const nextList = value ? [...value] : [];
    const prevPrimary = this.sortState[0];
    const nextPrimary = nextList[0];
    const unchanged =
      this.sortState.length === nextList.length &&
      (prevPrimary?.field ?? null) === (nextPrimary?.field ?? null) &&
      (prevPrimary?.direction ?? null) === (nextPrimary?.direction ?? null);
    this.sortState = nextList;
    if (unchanged) return;
    if (this.controller) {
      this.controller.SyncSortState(nextPrimary?.field ?? null, (nextPrimary?.direction ?? null) as SortDirection);
    }
  }
  public get SortState(): SortState[] {
    return this.sortState;
  }

  @Input()
  public set ColumnSummaries(value: Record<string, GridColumnSummaryOp> | null | undefined) {
    this.columnSummaries = value ? { ...value } : {};
    this.syncController();
  }
  public get ColumnSummaries(): Record<string, GridColumnSummaryOp> {
    return this.columnSummaries;
  }

  @Input()
  public set ConditionalFormatRules(value: GridConditionalFormatRule[] | null | undefined) {
    this.conditionalFormatRules = value ? [...value] : [];
    this.syncController();
  }
  public get ConditionalFormatRules(): GridConditionalFormatRule[] {
    return this.conditionalFormatRules;
  }

  @Input()
  public set ReadOnly(value: boolean) {
    if (value === this.readOnly) return;
    this.readOnly = value;
    this.syncController();
  }
  public get ReadOnly(): boolean {
    return this.readOnly;
  }

  @Input()
  public set Editable(value: boolean) {
    if (value === this.editable) return;
    this.editable = value;
    this.syncController();
  }
  public get Editable(): boolean {
    return this.editable;
  }

  @Input()
  public set KeyboardNavigation(value: boolean) {
    if (value === this.keyboardNavigation) return;
    this.keyboardNavigation = value;
    this.syncController();
  }
  public get KeyboardNavigation(): boolean {
    return this.keyboardNavigation;
  }

  /** Opt-in AG Grid per-column header filter controls (default `false` to stay crisp next to server-side "Just Ask"). */
  @Input()
  public set ShowColumnFilters(value: boolean) {
    const next = Boolean(value);
    if (next === this.showColumnFilters) return;
    this.showColumnFilters = next;
    this.syncController();
  }
  public get ShowColumnFilters(): boolean {
    return this.showColumnFilters;
  }

  /** Optional declarative master-detail configuration forwarded to `MJGridController`. */
  @Input()
  public set MasterDetailConfig(value: GridMasterDetailSlotConfig | null | undefined) {
    this.masterDetailConfig = value ?? null;
    if (value?.enabled !== undefined) {
      this.rowExpandable = Boolean(value.enabled);
    }
    this.syncController();
  }
  public get MasterDetailConfig(): GridMasterDetailSlotConfig | null {
    return this.masterDetailConfig;
  }

  /** Zero-based nesting depth for recursive master-detail grids (0 = root grid). */
  @Input()
  public set NestingDepth(value: number) {
    const next = Math.max(0, Math.floor(Number(value) || 0));
    if (next === this.nestingDepth) return;
    this.nestingDepth = next;
    if (this.controller && this.isMounted) {
      this.controller.Depth = next;
    }
  }
  public get NestingDepth(): number {
    return this.nestingDepth;
  }

  @Input()
  public set RowExpandable(value: boolean) {
    if (value === this.rowExpandable) return;
    this.rowExpandable = value;
    if (this.controller) {
      this.controller.RowExpandable = value;
    }
    this.syncController();
  }
  public get RowExpandable(): boolean {
    return this.rowExpandable;
  }

  @Input()
  public set AllowMultipleExpanded(value: boolean) {
    if (value === this.allowMultipleExpanded) return;
    this.allowMultipleExpanded = value;
    this.syncController();
  }
  public get AllowMultipleExpanded(): boolean {
    return this.allowMultipleExpanded;
  }

  @Input()
  public set DetailRowHeight(value: number) {
    const next = value > 0 ? value : DEFAULT_DETAIL_ROW_HEIGHT_PX;
    if (next === this.detailRowHeight) return;
    this.detailRowHeight = next;
    this.syncController();
  }
  public get DetailRowHeight(): number {
    return this.detailRowHeight;
  }

  /** Optional user-preferred expanded detail row height in pixels (null = auto-fit). */
  @Input()
  public set DetailRowHeightPx(value: number | null | undefined) {
    const next = typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
    if (next === this.detailRowHeightPx) return;
    this.detailRowHeightPx = next;
    if (this.controller && this.isMounted) {
      this.controller.SetDetailRowHeight(next, false);
    }
  }
  public get DetailRowHeightPx(): number | null {
    return this.detailRowHeightPx;
  }

  /** Enables multi-row selection mode (defaults to true at Depth 0, false on nested sub-grids). Checkboxes stay hidden at rest until active. */
  @Input()
  public set AllowMultiSelect(value: boolean | undefined) {
    if (value === this.allowMultiSelect) return;
    this.allowMultiSelect = value;
    if (this.controller && this.isMounted) {
      this.controller.AllowMultiSelect = value;
    }
  }
  public get AllowMultiSelect(): boolean | undefined {
    return this.allowMultiSelect;
  }

  /** Controls whether multi-row checkbox selection mode is currently active (checkboxes hidden at rest). */
  @Input()
  public set MultiSelectActive(value: boolean) {
    const next = Boolean(value);
    if (next === this.multiSelectActive) return;
    this.multiSelectActive = next;
    if (this.controller && this.isMounted) {
      this.controller.SetMultiSelectActive(next, false);
    }
  }
  public get MultiSelectActive(): boolean {
    return this.controller ? this.controller.MultiSelectActive : this.multiSelectActive;
  }

  /** Controlled selected row keys pushed from the host (syncs AG Grid checkboxes without re-emitting identical sets). */
  @Input()
  public set SelectedRowKeys(value: readonly string[] | null | undefined) {
    const next = value ? [...value] : [];
    const nextSig = next.join('\u0000');
    const prevSig = this.selectedRowKeys.join('\u0000');
    if (nextSig === prevSig && (!this.controller || this.controller.SelectedKeys.join('\u0000') === nextSig)) {
      return;
    }
    this.selectedRowKeys = next;
    this.lastSelectionEmitKey = nextSig;
    if (this.controller && this.isMounted) {
      this.controller.SelectItems(next);
    }
  }
  public get SelectedRowKeys(): string[] {
    return this.controller ? [...this.controller.SelectedKeys] : [...this.selectedRowKeys];
  }

  @Input()
  public set ExpandedRowKeys(value: string[] | null | undefined) {
    this.expandedRowKeys = value ? [...value] : [];
    if (this.controller) {
      this.controller.ApplyState({ expandedKeys: this.expandedRowKeys });
    }
  }
  public get ExpandedRowKeys(): string[] {
    return this.controller ? [...this.controller.ExpandedKeys] : [...this.expandedRowKeys];
  }

  @Input()
  public set DetailRowTemplate(value: TemplateRef<DataGridDetailRowContext> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.detailRowTemplate);
    this.detailRowTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get DetailRowTemplate(): TemplateRef<DataGridDetailRowContext> | null {
    return this.detailRowTemplate;
  }

  @Input()
  public set CellTemplate(value: TemplateRef<DataGridCellTemplateContext> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.cellTemplate);
    this.cellTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get CellTemplate(): TemplateRef<DataGridCellTemplateContext> | null {
    return this.cellTemplate;
  }

  @Input()
  public set ToolbarTemplate(value: TemplateRef<unknown> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.toolbarTemplate);
    this.toolbarTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get ToolbarTemplate(): TemplateRef<unknown> | null {
    return this.toolbarTemplate;
  }

  @Input()
  public set EmptyStateTemplate(value: TemplateRef<unknown> | null) {
    const presenceChanged = Boolean(value) !== Boolean(this.emptyStateTemplate);
    this.emptyStateTemplate = value;
    this.handleSlotTemplateChange(presenceChanged);
  }
  public get EmptyStateTemplate(): TemplateRef<unknown> | null {
    return this.emptyStateTemplate;
  }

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
  /** Emitted when the user resizes a master-detail row via the bottom splitter or double-clicks to reset (null). */
  @Output() public readonly DetailRowHeightChanged = new EventEmitter<number | null>();
  /** Emitted when the user toggles multi-row selection mode via the grid toolbar. */
  @Output() public readonly MultiSelectActiveChanged = new EventEmitter<boolean>();

  // ── Public Getters ─────────────────────────────────────────────────────────

  /** Contained L1 vanilla DOM controller instance (available after view init). */
  public get Controller(): MJGridController | null {
    return this.controller;
  }

  public get ResolvedRowHeight(): number {
    return this.rowHeightOverride ?? DATA_GRID_DENSITY_ROW_HEIGHTS[this.density];
  }

  public get MasterRowCount(): number {
    return this.controller ? this.controller.Records.length : this.rows.length;
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  public ngAfterViewInit(): void {
    this.mountController();
  }

  public ngOnDestroy(): void {
    this.destroyController();
  }

  // ── Imperative Public API (100% delegated to contained MJGridController) ───

  public GetGridApi(): ReturnType<MJGridController['GetGridApi']> {
    return this.controller?.GetGridApi() ?? null;
  }

  public ExpandRow(key: string): boolean {
    return this.controller?.ExpandRow(key) ?? false;
  }

  public CollapseRow(key: string): boolean {
    return this.controller?.CollapseRow(key) ?? false;
  }

  public ToggleRow(key: string): boolean {
    return this.controller?.ToggleRowExpand(key) ?? false;
  }

  public ToggleRowExpand(key: string): boolean {
    return this.controller?.ToggleRowExpand(key) ?? false;
  }

  public ExpandAll(): void {
    if (!this.controller || !this.rowExpandable) return;
    if (!this.allowMultipleExpanded && this.rows.length > 0) {
      this.controller.ExpandRow(this.resolveRowKey(this.rows[0]!, 0));
      return;
    }
    this.controller.ExpandAll();
    this.expandedRowKeys = [...this.controller.ExpandedKeys];
    this.emitStateChanged();
  }

  public CollapseAll(): void {
    if (!this.controller) return;
    this.controller.CollapseAll();
    this.expandedRowKeys = [];
    this.emitStateChanged();
  }

  public IsRowExpanded(key: string): boolean {
    return this.controller ? this.controller.ExpandedKeys.includes(key) : this.expandedRowKeys.includes(key);
  }

  public SelectRows(keys: readonly string[]): void {
    this.controller?.SelectItems(keys);
  }

  public SelectItems(keys: readonly string[]): boolean {
    return this.controller?.SelectItems(keys) ?? false;
  }

  public ClearSelection(): void {
    this.controller?.ClearSelection();
  }

  public ScrollToRow(key: string): void {
    this.controller?.ScrollToItem(key);
  }

  public Refresh(): void {
    this.controller?.Refresh();
  }

  public ResetColumns(): void {
    this.controller?.GetGridApi()?.resetColumnState();
    this.controller?.Refresh();
  }

  public Export(format: DisplayExportFormat = 'csv'): string {
    const out = this.controller?.Export(format) ?? '';
    this.ExportRequested.emit(out);
    return out;
  }

  public ExportTsv(includeHeaders: boolean = true): string {
    const raw = this.controller?.Export('tsv') ?? '';
    const out = includeHeaders ? raw : raw.split('\n').slice(1).join('\n');
    this.ExportRequested.emit(out);
    return out;
  }

  public GetState(): DataGridState {
    const l1State = this.controller?.GetState();
    const columnWidths: Record<string, number> = {};
    const columnOrder: string[] = [];
    const colStates = this.controller?.GetGridApi()?.getColumnState();
    if (Array.isArray(colStates)) {
      for (const cs of colStates) {
        if (cs.colId === '__mjExpand') continue;
        columnOrder.push(cs.colId);
        if (typeof cs.width === 'number') {
          columnWidths[cs.colId] = cs.width;
        }
      }
    }
    const sortState: SortState[] =
      l1State?.sortField && l1State.sortDirection
        ? [{ field: l1State.sortField, direction: l1State.sortDirection }]
        : [...this.sortState];
    return {
      ExpandedRowKeys: l1State ? [...l1State.expandedKeys] : [...this.expandedRowKeys],
      SelectedRowKeys: l1State ? [...l1State.selectedKeys] : [],
      SortState: sortState,
      SearchText: this.controller?.QuickFilterText ?? this.searchText,
      ColumnWidths: columnWidths,
      ColumnOrder: columnOrder,
    };
  }

  public ApplyState(state: DataGridState): void {
    this.searchText = state.SearchText ?? '';
    this.sortState = [...(state.SortState ?? [])];
    this.expandedRowKeys = [...(state.ExpandedRowKeys ?? [])];
    const primary = this.sortState[0];
    if (this.controller) {
      this.controller.SetQuickFilter(this.searchText);
      this.controller.ApplyState({
        expandedKeys: this.expandedRowKeys,
        selectedKeys: [...(state.SelectedRowKeys ?? [])],
        sortField: primary?.field ?? null,
        sortDirection: (primary?.direction ?? null) as SortDirection,
      });
    }
  }

  // ── Private L1 Containment Plumbing ────────────────────────────────────────

  private mountController(): void {
    const host = this.l1Host?.nativeElement;
    if (!host) return;
    this.destroyController();

    const primarySort = this.sortState[0];
    const ctrl = new MJGridController({
      Records: this.rows,
      Schema: this.buildEffectiveSchema(),
      Config: this.buildConfig(),
      KeyField: this.rowKeyField,
      AriaLabel: this.ariaLabel,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this.keyboardNavigation,
      EmptyMessage: this.emptyMessage,
      RowExpandable: this.rowExpandable,
      Depth: this.nestingDepth,
      AllowMultiSelect: this.allowMultiSelect,
      MultiSelectActive: this.multiSelectActive,
      OnMultiSelectActiveChanged: (active: boolean) => {
        this.multiSelectActive = active;
        this.MultiSelectActiveChanged.emit(active);
        this.cdr.markForCheck();
      },
      DetailRowHeightPx: this.detailRowHeightPx,
      OnDetailHeightChanged: (heightPx: number | null) => {
        this.detailRowHeightPx = heightPx;
        this.DetailRowHeightChanged.emit(heightPx);
        this.cdr.markForCheck();
      },
      SortField: primarySort?.field ?? null,
      SortDirection: (primarySort?.direction ?? null) as SortDirection,
      QuickFilterText: this.searchText,
      Slots: this.buildSlots(),
    });

    this.wireControllerEvents(ctrl);
    this.controller = ctrl;
    if (this.selectedRowKeys.length > 0) {
      this.lastSelectionEmitKey = this.selectedRowKeys.join('\u0000');
      ctrl.SelectItems(this.selectedRowKeys);
    }
    ctrl.Mount(host);
    this.isMounted = true;
  }

  private destroyController(): void {
    this.isMounted = false;
    this.destroyAllSlotViews();
    if (this.controller) {
      this.controller.Destroy();
      this.controller = null;
    }
  }

  private handleSlotTemplateChange(presenceChanged: boolean): void {
    if (!this.isMounted || !this.controller) return;
    if (presenceChanged) {
      const snapshot = this.controller.GetState();
      this.mountController();
      this.controller?.ApplyState(snapshot);
      return;
    }
    this.controller.Refresh();
  }

  private syncController(): void {
    if (!this.controller || !this.isMounted) return;
    this.controller.Update({
      Records: this.rows,
      Schema: this.buildEffectiveSchema(),
      Config: this.buildConfig(),
      KeyField: this.rowKeyField,
      AriaLabel: this.ariaLabel,
      AriaLabelledBy: this._ariaLabelledBy,
      Summary: this._summary,
      HideTableToggle: this._hideTableToggle,
      KeyboardNavigation: this.keyboardNavigation,
      EmptyMessage: this.emptyMessage,
    });
  }

  private buildConfig(): GridViewConfigSpec {
    const pinnedLeft: string[] = [];
    const pinnedRight: string[] = [];
    const mergedSummaries: Record<string, GridColumnSummaryOp> = { ...this.columnSummaries };

    if (this.columns) {
      for (const col of this.columns) {
        if (col.Pinned === 'left') pinnedLeft.push(col.Field);
        if (col.Pinned === 'right') pinnedRight.push(col.Field);
        if (col.SummaryOp && col.SummaryOp !== 'none' && !(col.Field in mergedSummaries)) {
          mergedSummaries[col.Field] = col.SummaryOp;
        }
      }
    }

    const anyColEditable = Boolean(this.columns?.some((c) => c.Editable));
    return {
      density: this.density,
      ...(this.rowHeightOverride !== null ? { rowHeight: this.rowHeightOverride } : {}),
      showToolbar: this.showToolbar,
      showColumnFilters: this.showColumnFilters,
      showTotalsFooter: this.showFooterTotals,
      columnSummaries: mergedSummaries,
      conditionalFormatRules: [...this.conditionalFormatRules],
      pinnedLeftFields: pinnedLeft,
      pinnedRightFields: pinnedRight,
      selectionMode: this.selectionMode === 'multiple' ? 'multi' : this.selectionMode,
      ...(this.allowMultiSelect !== undefined ? { allowMultiSelect: this.allowMultiSelect } : {}),
      enableInlineEdit: !this.readOnly && (this.editable || anyColEditable),
      masterDetail: {
        ...(this.masterDetailConfig ?? {}),
        enabled: this.rowExpandable,
        allowMultipleExpanded: this.masterDetailConfig?.allowMultipleExpanded ?? this.allowMultipleExpanded,
        detailHeightPx: this.masterDetailConfig?.detailHeightPx ?? this.masterDetailConfig?.detailHeight ?? this.detailRowHeight,
        defaultExpandedKeys:
          this.expandedRowKeys.length > 0
            ? [...this.expandedRowKeys]
            : [...(this.masterDetailConfig?.defaultExpandedKeys ?? [])],
      },
    };
  }

  private buildEffectiveSchema(): IDatasetSchema | null {
    if (!this.columns || this.columns.length === 0) {
      return this.schema;
    }
    const baseFieldsByName = new Map<string, IDataFieldSchema>();
    for (const f of this.schema?.Fields ?? []) {
      baseFieldsByName.set(f.Name.toLowerCase(), f);
    }
    const fields: IDataFieldSchema[] = this.columns
      .filter((col) => !col.Hidden)
      .map((col) => {
        const base = baseFieldsByName.get(col.Field.toLowerCase());
        return {
          ...(base ?? {}),
          Name: col.Field,
          DisplayName: col.HeaderName ?? base?.DisplayName ?? col.Field,
          DataType: col.DataType ?? base?.DataType ?? 'string',
          IsDateOnly: col.IsDateOnly ?? base?.IsDateOnly,
          IsEditable: !this.readOnly && (col.Editable ?? this.editable),
          Capabilities: {
            ...(base?.Capabilities ?? {}),
            Sortable: col.Sortable !== false,
            Filterable: col.Filterable !== false,
            DefaultVisible: true,
            ...(col.Width !== undefined ? { DefaultColumnWidth: col.Width } : {}),
          },
        };
      });
    return {
      Name: this.schema?.Name ?? 'Grid',
      TitleField: this.schema?.TitleField,
      KeyFields: this.schema?.KeyFields ?? [this.rowKeyField],
      Fields: fields,
    };
  }

  private buildSlots(): Partial<GridSlotHooks> {
    const slots: Partial<GridSlotHooks> = {};
    if (this.detailRowTemplate) {
      slots.RenderDetailRow = (container: HTMLElement, record: DisplayRecord, rowKey: string) => {
        const tpl = this.detailRowTemplate;
        if (!tpl) return;
        return this.mountContentSlot(container, tpl, {
          $implicit: record,
          Row: record,
          RowKey: rowKey,
          RowIndex: this.findRowIndex(rowKey),
          Collapse: () => {
            this.CollapseRow(rowKey);
          },
        });
      };
    }
    if (this.cellTemplate) {
      slots.RenderCell = (
        container: HTMLElement,
        value: DisplayFieldValue,
        field: IDataFieldSchema,
        record: DisplayRecord,
      ) => {
        const tpl = this.cellTemplate;
        if (!tpl) return;
        this.mountContentSlot(container, tpl, {
          $implicit: value,
          Value: value,
          Row: record,
          Field: field.Name,
          RowKey: this.resolveRowKey(record, 0),
        });
      };
    }
    if (this.toolbarTemplate) {
      slots.RenderToolbar = (container: HTMLElement) => {
        const tpl = this.toolbarTemplate;
        if (tpl) this.mountChromeSlot(container, tpl, {});
      };
    }
    if (this.emptyStateTemplate) {
      slots.RenderEmpty = (container: HTMLElement) => {
        const tpl = this.emptyStateTemplate;
        if (tpl) this.mountContentSlot(container, tpl, {});
      };
    }
    return slots;
  }

  private wireControllerEvents(ctrl: MJGridController): void {
    ctrl.On('BeforeRowExpand', (ev) => {
      const row = ev.Record ?? {};
      const idx = this.findRowIndex(ev.RowKey);
      if (ev.Expanding) {
        const args = new BeforeDataGridRowExpandEventArgs(this, row, ev.RowKey, idx);
        this.BeforeRowExpand.emit(args);
        if (args.Cancel) {
          ev.Cancel = true;
          ev.CancelReason = args.CancelReason;
        }
      } else {
        const args = new BeforeDataGridRowCollapseEventArgs(this, row, ev.RowKey, idx);
        this.BeforeRowCollapse.emit(args);
        if (args.Cancel) {
          ev.Cancel = true;
          ev.CancelReason = args.CancelReason;
        }
      }
    });

    ctrl.On('AfterRowExpand', (ev) => {
      this.expandedRowKeys = [...ev.ExpandedKeys];
      const located = this.findRow(ev.RowKey);
      if (ev.Expanded) {
        this.AfterRowExpand.emit(new AfterDataGridRowExpandEventArgs(this, located.Row, ev.RowKey, located.Index));
      } else {
        this.AfterRowCollapse.emit(new AfterDataGridRowCollapseEventArgs(this, located.Row, ev.RowKey, located.Index));
      }
      this.emitStateChanged();
    });

    ctrl.On('BeforeRowSelect', (ev) => {
      if (this.selectionMode === 'none') {
        ev.Cancel = true;
        return;
      }
      const row = ev.Record ?? {};
      const idx = this.findRowIndex(ev.RowKey);
      const args = new BeforeDataGridRowSelectEventArgs(
        this,
        row,
        ev.RowKey,
        idx,
        ctrl.SelectedKeys.length > 0,
      );
      this.BeforeRowSelect.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterRowSelect', (ev) => {
      const located = this.findRow(ev.RowKey);
      const keys = [...ev.SelectedKeys];
      this.AfterRowSelect.emit(new AfterDataGridRowSelectEventArgs(this, located.Row, ev.RowKey, located.Index, keys));
      this.emitSelectionIfChanged(keys);
    });

    ctrl.On('AfterSelectionChange', (ev) => {
      this.emitSelectionIfChanged([...ev.SelectedKeys]);
    });

    ctrl.On('BeforeItemActivate', (ev) => {
      const row = ev.Record ?? {};
      const idx = this.findRowIndex(ev.ItemKey);
      const args = new BeforeDataGridRowDoubleClickEventArgs(this, row, ev.ItemKey, idx);
      this.BeforeRowDoubleClick.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterItemActivate', (ev) => {
      const row = ev.Record ?? {};
      const idx = this.findRowIndex(ev.ItemKey);
      this.AfterRowDoubleClick.emit(new AfterDataGridRowDoubleClickEventArgs(this, row, ev.ItemKey, idx));
    });

    ctrl.On('BeforeCellEdit', (ev) => {
      const located = this.findRow(ev.RowKey);
      const args = new BeforeDataGridCellEditEventArgs(
        this,
        located.Row,
        ev.RowKey,
        located.Index,
        ev.Field,
        ev.PreviousValue,
        ev.NextValue,
      );
      this.BeforeCellEdit.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      } else if (args.ModifiedValue !== undefined) {
        ev.NextValue = args.ModifiedValue;
      }
    });

    ctrl.On('AfterCellEdit', (ev) => {
      const located = this.findRow(ev.RowKey);
      this.AfterCellEdit.emit(
        new AfterDataGridCellEditEventArgs(
          this,
          located.Row,
          ev.RowKey,
          located.Index,
          ev.Field,
          ev.PreviousValue,
          ev.NextValue,
        ),
      );
    });

    ctrl.On('BeforeSortChange', (ev) => {
      const nextSort: SortState[] = ev.Field && ev.Direction ? [{ field: ev.Field, direction: ev.Direction }] : [];
      const args = new BeforeDataGridSortChangeEventArgs(this, nextSort);
      this.BeforeSortChange.emit(args);
      if (args.Cancel) {
        ev.Cancel = true;
        ev.CancelReason = args.CancelReason;
      }
    });

    ctrl.On('AfterSortChange', (ev) => {
      const nextSort: SortState[] = ev.Field && ev.Direction ? [{ field: ev.Field, direction: ev.Direction }] : [];
      this.sortState = nextSort;
      this.AfterSortChange.emit(new AfterDataGridSortChangeEventArgs(this, nextSort));
      this.emitStateChanged();
    });

    ctrl.On('AfterColumnResize', (ev) => {
      this.AfterColumnResize.emit(new AfterDataGridColumnResizeEventArgs(this, ev.Field, ev.Width));
      this.emitStateChanged();
    });

    ctrl.On('AfterColumnMove', (ev) => {
      this.AfterColumnMove.emit(new AfterDataGridColumnMoveEventArgs(this, ev.Field, ev.ToIndex));
      this.emitStateChanged();
    });

    ctrl.On('AfterRefresh', () => {
      this.pruneDisconnectedSlotViews();
    });
  }

  private emitSelectionIfChanged(keys: string[]): void {
    const sig = keys.join('\u0000');
    if (sig === this.lastSelectionEmitKey) return;
    this.lastSelectionEmitKey = sig;
    this.SelectionChanged.emit(keys);
    this.emitStateChanged();
  }

  private emitStateChanged(): void {
    if (!this.isMounted) return;
    this.StateChanged.emit(this.GetState());
  }

  private resolveRowKey(row: DisplayRecord, fallbackIndex: number): string {
    const raw = row[this.rowKeyField];
    return raw !== null && raw !== undefined && String(raw).length > 0 ? String(raw) : `row-${fallbackIndex}`;
  }

  private findRowIndex(key: string): number {
    for (let i = 0; i < this.rows.length; i++) {
      if (this.resolveRowKey(this.rows[i]!, i) === key) return i;
    }
    return -1;
  }

  private findRow(key: string): { Row: DisplayRecord; Index: number } {
    const idx = this.findRowIndex(key);
    return idx >= 0 ? { Row: this.rows[idx]!, Index: idx } : { Row: {}, Index: -1 };
  }

  private mountChromeSlot<TContext>(container: HTMLElement, template: TemplateRef<TContext>, context: TContext): void {
    const viewRef = this.viewContainerRef.createEmbeddedView(template, context);
    this.chromeSlotViews.push(viewRef);
    container.textContent = '';
    for (const node of viewRef.rootNodes) {
      container.appendChild(node as Node);
    }
    viewRef.detectChanges();
  }

  private mountContentSlot<TContext>(container: HTMLElement, template: TemplateRef<TContext>, context: TContext): () => void {
    const existing = this.contentSlotViews.get(container);
    if (existing && !existing.destroyed) {
      existing.destroy();
    }
    const viewRef = this.viewContainerRef.createEmbeddedView(template, context);
    this.contentSlotViews.set(container, viewRef);
    container.textContent = '';
    for (const node of viewRef.rootNodes) {
      container.appendChild(node as Node);
    }
    viewRef.detectChanges();
    return () => {
      if (this.contentSlotViews.get(container) === viewRef) {
        this.contentSlotViews.delete(container);
      }
      if (!viewRef.destroyed) {
        viewRef.destroy();
      }
    };
  }

  private pruneDisconnectedSlotViews(): void {
    for (const [container, view] of Array.from(this.contentSlotViews.entries())) {
      if (!container.isConnected) {
        if (!view.destroyed) view.destroy();
        this.contentSlotViews.delete(container);
      }
    }
  }

  private destroyAllSlotViews(): void {
    while (this.chromeSlotViews.length > 0) {
      const view = this.chromeSlotViews.pop();
      if (view && !view.destroyed) view.destroy();
    }
    for (const view of this.contentSlotViews.values()) {
      if (!view.destroyed) view.destroy();
    }
    this.contentSlotViews.clear();
  }
}
