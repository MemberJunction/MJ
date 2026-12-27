import {
    Component,
    Input,
    Output,
    EventEmitter,
    OnInit,
    OnDestroy,
    ChangeDetectorRef,
    ChangeDetectionStrategy,
    ElementRef,
    ViewChild
} from '@angular/core';
import { trigger, transition, style, animate } from '@angular/animations';
import { Subject } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import { MJQueryEntityExtended, UserInfoEngine } from '@memberjunction/core-entities';
import { FormatDateOnly, IsDateOnlySQLType, LogError } from '@memberjunction/core';
import { ExcelAddinClient } from '@memberjunction/excel-addin';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { PageChangeEvent } from '@memberjunction/ng-pagination';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { IsNonGroupedIntegerFieldName, type DisplayFieldValue, type DisplayRecord, type SortState } from '@memberjunction/display-core';
import {
    MJDataGridComponent,
    type AfterDataGridRowClickEventArgs,
    type AfterDataGridRowDoubleClickEventArgs,
    type AfterDataGridSortChangeEventArgs,
    type DataGridColumnDataType,
    type DataGridColumnDef,
    type DataGridDensity,
    type DataGridState
} from '@memberjunction/ng-data-grid';
import {
    ExportService,
    ExportDialogConfig,
    ExportDialogResult
} from '@memberjunction/ng-export-service';
import {
    ExportOptions,
    ExportResult,
    ExportColumn,
    ExportData
} from '@memberjunction/export-engine';
import {
    QueryGridSelectionMode,
    QueryGridColumnConfig,
    QueryGridSortState,
    QueryGridState,
    QueryGridVisualConfig,
    DEFAULT_QUERY_VISUAL_CONFIG,
    QueryRowClickEvent,
    QueryEntityLinkClickEvent,
    EntityLinkRecordKey,
    QueryGridStateChangedEvent,
    QuerySelectionChangedEvent,
    BuildColumnsForResult,
    ResultColumnNames,
    GetQueryGridStateKey,
    QueryParameterValues
} from './models/query-grid-types';
import { RowDetailEntityLinkEvent } from '../query-row-detail/query-row-detail.component';
import { CanOpenQueryInExcel, OPEN_QUERY_IN_EXCEL_TOOLTIP, ToExcelParameterValues } from './open-in-excel';

const QUERY_DENSITY_ROW_HEIGHTS: Readonly<Record<DataGridDensity, number>> = {
    compact: 28,
    comfortable: 36,
    spacious: 44
};

const NATURAL_ROW_KEY_FIELDS = ['ID', 'Id', 'id', 'RowNumber', 'RowNum', '__row_index'] as const;

/** Lightweight backwards-compatible column summary exposed alongside `DataGridColumns`. */
export interface QueryGridColumnSummary {
    field: string;
    headerName: string;
    headerTooltip?: string;
}

/**
 * Thin L3A query results data grid wrapping pure L1A `<mj-data-grid>` (`@memberjunction/ng-data-grid`).
 *
 * Preserves all query-aware chrome and contracts:
 * - Result-driven column derivation & `MJ: Query Fields` formatting/entity-linking
 * - Unified Export Snapshot dialog & live Open-in-Excel workbook download
 * - Server-side pagination footer (`<mj-pagination>`)
 * - Row Detail slide-over drawer (`<mj-query-row-detail>`)
 * - Per-user grid state persistence (`UserInfoEngine`)
 */
@Component({
    standalone: false,
    selector: 'mj-query-data-grid',
    templateUrl: './query-data-grid.component.html',
    styleUrls: ['./query-data-grid.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    animations: [
        trigger('fadeIn', [
            transition(':enter', [
                style({ opacity: 0, transform: 'translateY(-8px)' }),
                animate('150ms ease-out', style({ opacity: 1, transform: 'translateY(0)' }))
            ]),
            transition(':leave', [
                animate('100ms ease-in', style({ opacity: 0, transform: 'translateY(-8px)' }))
            ])
        ])
    ]
})
export class QueryDataGridComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    private static _nextExcelMenuInstanceId = 0;

    @ViewChild('dataGrid') public DataGrid?: MJDataGridComponent;
    @ViewChild('excelMenuTrigger') private _excelMenuTrigger?: ElementRef<HTMLButtonElement>;

    // ========================================
    // Inputs
    // ========================================

    private _queryInfo: MJQueryEntityExtended | null = null;
    @Input()
    set QueryInfo(value: MJQueryEntityExtended | null) {
        const previous = this._queryInfo;
        if (previous && value !== previous) {
            this.FlushState();
        }
        this._queryInfo = value;
        if (value && value !== previous) {
            this.onQueryInfoChanged();
        }
    }
    get QueryInfo(): MJQueryEntityExtended | null {
        return this._queryInfo;
    }

    private _columnConfigs: QueryGridColumnConfig[] | null = null;
    @Input()
    set ColumnConfigs(value: QueryGridColumnConfig[] | null) {
        this._columnConfigs = value;
        if (value) {
            this._resultColumnsSignature = null;
            this.Columns = [...value];
            this.rebuildDataGridColumns();
            if (this._data.length > 0) {
                this.syncConfiguredColumnsToResult();
            }
            this.cdr.markForCheck();
        }
    }
    get ColumnConfigs(): QueryGridColumnConfig[] | null {
        return this._columnConfigs;
    }

    private _data: Record<string, unknown>[] = [];
    @Input()
    set Data(value: Record<string, unknown>[]) {
        this._data = value || [];
        this.SelectedRows = [];
        this.ResolvedRowKeyField = this.detectRowKeyField(this._data);
        if (this._data.length > 0) {
            if (this._columnConfigs) {
                this.syncConfiguredColumnsToResult();
            } else {
                this.syncColumnsToResult();
            }
        }
        this.cdr.markForCheck();
    }
    get Data(): Record<string, unknown>[] {
        return this._data;
    }

    @Input() SelectionMode: QueryGridSelectionMode = 'single';
    @Input() ShowToolbar: boolean = true;
    @Input() ShowRowCount: boolean = true;
    @Input() ShowSelectionCount: boolean = true;
    @Input() ShowExport: boolean = true;
    @Input() ShowOpenInExcel: boolean = true;
    @Input() ShowRefresh: boolean = true;
    @Input() AllowSorting: boolean = true;
    @Input() AllowColumnResize: boolean = true;
    @Input() AllowColumnReorder: boolean = true;
    @Input() Height: string = '100%';

    private _visualConfig: QueryGridVisualConfig = {};
    @Input()
    set VisualConfig(value: QueryGridVisualConfig) {
        this._visualConfig = value || {};
        this._mergedVisualConfig = { ...DEFAULT_QUERY_VISUAL_CONFIG, ...this._visualConfig };
        this.applyVisualConfig();
        this.rebuildDataGridColumns();
        this.cdr.markForCheck();
    }
    get VisualConfig(): QueryGridVisualConfig {
        return this._visualConfig;
    }

    @Input() InitialGridState: QueryGridState | null = null;
    @Input() PersistState: boolean = true;
    @Input() IsLoading: boolean = false;
    @Input() ParameterValues: QueryParameterValues | null = null;
    @Input() TotalRowCount: number = 0;
    @Input() PageNumber: number = 1;
    @Input() PageSize: number = 100;
    @Input() ExportDataProvider: (() => Promise<Record<string, unknown>[]>) | null = null;

    // ========================================
    // Outputs
    // ========================================

    @Output() RowClick = new EventEmitter<QueryRowClickEvent>();
    @Output() RowDoubleClick = new EventEmitter<QueryRowClickEvent>();
    @Output() EntityLinkClick = new EventEmitter<QueryEntityLinkClickEvent>();
    @Output() SelectionChange = new EventEmitter<QuerySelectionChangedEvent>();
    @Output() GridStateChange = new EventEmitter<QueryGridStateChangedEvent>();
    @Output() RefreshRequest = new EventEmitter<void>();
    @Output() PageChange = new EventEmitter<PageChangeEvent>();

    // ========================================
    // Public State
    // ========================================

    public Columns: QueryGridColumnConfig[] = [];
    public DataGridColumns: DataGridColumnDef[] = [];
    public SortState: QueryGridSortState[] = [];
    public DataGridSortState: SortState[] = [];
    public SelectedRows: Record<string, unknown>[] = [];
    public ResolvedRowKeyField: string = 'ID';

    public ShowExportDialog: boolean = false;
    public ExportDialogConfig: ExportDialogConfig | null = null;
    public IsPreparingExport: boolean = false;
    public ShowExcelMenu: boolean = false;
    public IsOpeningInExcel: boolean = false;
    public readonly ExcelMenuId = `mj-query-grid-excel-menu-${++QueryDataGridComponent._nextExcelMenuInstanceId}`;
    public readonly OpenInExcelTooltip = OPEN_QUERY_IN_EXCEL_TOOLTIP;

    public ShowRowDetailPanel: boolean = false;
    public RowDetailData: Record<string, unknown> | null = null;
    public RowDetailIndex: number = 0;

    private _excelAddinEnabled: boolean = false;
    private _resultColumnsSignature: string | null = null;
    private _mergedVisualConfig: Required<QueryGridVisualConfig> = DEFAULT_QUERY_VISUAL_CONFIG;
    private _columnsByField = new Map<string, QueryGridColumnConfig>();
    private destroy$ = new Subject<void>();
    private stateChangeSubject = new Subject<QueryGridStateChangedEvent>();
    private statePersistSubject = new Subject<QueryGridState>();

    constructor(
        private cdr: ChangeDetectorRef,
        private elementRef: ElementRef,
        private exportService: ExportService
    ) {
        super();
        this.stateChangeSubject.pipe(
            debounceTime(500),
            takeUntil(this.destroy$)
        ).subscribe(event => {
            this.GridStateChange.emit(event);
            if (this.PersistState && this._queryInfo) {
                this.statePersistSubject.next(event.state);
            }
        });

        this.statePersistSubject.pipe(
            debounceTime(1000),
            takeUntil(this.destroy$)
        ).subscribe(state => {
            void this.persistGridState(state);
        });
    }

    ngOnInit(): void {
        this._mergedVisualConfig = { ...DEFAULT_QUERY_VISUAL_CONFIG, ...this.VisualConfig };
        this.applyVisualConfig();
    }

    ngOnDestroy(): void {
        this.FlushState();
        document.removeEventListener('click', this.handleExcelMenuOutsideClick);
        this.destroy$.next();
        this.destroy$.complete();
    }

    // ========================================
    // Public Getters
    // ========================================

    public get DisplayRows(): DisplayRecord[] {
        return this._data as DisplayRecord[];
    }

    /** Backwards-compatible column metadata summary derived from `DataGridColumns`. */
    public get ColumnDefs(): ReadonlyArray<QueryGridColumnSummary> {
        return this.DataGridColumns.map(col => ({
            field: col.Field,
            headerName: col.HeaderName ?? col.Field,
            ...(col.HeaderTooltip ? { headerTooltip: col.HeaderTooltip } : {})
        }));
    }

    public get HasEntityLinkColumns(): boolean {
        return this.Columns.some(c => c.visible && c.isEntityLink && Boolean(c.targetEntityName));
    }

    public get ResolvedDensity(): DataGridDensity {
        const padding = this._mergedVisualConfig.cellPadding;
        if (padding === 'compact') return 'compact';
        if (padding === 'comfortable') return 'spacious';
        return 'comfortable';
    }

    public get ResolvedRowHeight(): number {
        return QUERY_DENSITY_ROW_HEIGHTS[this.ResolvedDensity];
    }

    public get RowCount(): number {
        return this._data.length;
    }

    public get SelectionCount(): number {
        return this.SelectedRows.length;
    }

    public get CanOpenInExcel(): boolean {
        const query = this._queryInfo;
        if (!query) return false;
        return CanOpenQueryInExcel(this.ShowOpenInExcel, query.ID, this._excelAddinEnabled, this.ParameterValues, query.QueryParameters ?? []);
    }

    public GetSelectedRows(): Record<string, unknown>[] {
        return this.SelectedRows;
    }

    public GetContainerClasses(): Record<string, boolean> {
        const cfg = this._mergedVisualConfig;
        return {
            [`padding-${cfg.cellPadding}`]: true,
            [`header-${cfg.headerStyle}`]: true,
            [`alternate-rows-${cfg.alternateRowContrast}`]: cfg.alternateRows,
            'hover-transitions': cfg.hoverTransitions
        };
    }

    public GetEntityLinkColumn(field: string): QueryGridColumnConfig | null {
        const col = this._columnsByField.get(field);
        return col && col.isEntityLink && col.targetEntityName ? col : null;
    }

    public FormatFieldValue(value: DisplayFieldValue, field: string): string {
        const col = this._columnsByField.get(field);
        return col ? this.formatCellValue(value, col) : (value === null || value === undefined ? '' : String(value));
    }

    public FormatCellValue(value: unknown, col: QueryGridColumnConfig): string {
        return this.formatCellValue(value, col);
    }

    // ========================================
    // Column & State Synchronization
    // ========================================

    private onQueryInfoChanged(): void {
        if (!this._queryInfo) {
            this.Columns = [];
            this.DataGridColumns = [];
            this._columnsByField.clear();
            return;
        }
        this._resultColumnsSignature = null;
        this.Columns = [];
        this.DataGridColumns = [];
        this._columnsByField.clear();
        if (!this._columnConfigs) {
            this.syncColumnsToResult();
        }
        void this.resolveExcelAddinAvailability();
        this.cdr.markForCheck();
    }

    private syncColumnsToResult(): void {
        if (this._data.length === 0) return;
        const signature = ResultColumnNames(this._data).join('\u0000');
        if (signature === this._resultColumnsSignature && this.Columns.length > 0) return;
        this._resultColumnsSignature = signature;
        this.Columns = BuildColumnsForResult(this._data, this._queryInfo?.QueryFields ?? [], this.ProviderToUse);
        this.applyStartingGridState();
        this.rebuildDataGridColumns();
    }

    private syncConfiguredColumnsToResult(): void {
        if (this._data.length === 0) return;
        const signature = ResultColumnNames(this._data).join('\u0000');
        if (signature === this._resultColumnsSignature) return;
        this._resultColumnsSignature = signature;
        const present = new Set(ResultColumnNames(this._data));
        this.Columns = (this._columnConfigs ?? []).filter(c => present.has(c.field));
        this.rebuildDataGridColumns();
    }

    private applyStartingGridState(): void {
        if (!this._queryInfo) return;
        if (this.InitialGridState) {
            this.applyColumnStateFromGridState(this.InitialGridState);
        } else {
            this.loadPersistedState();
        }
    }

    private applyColumnStateFromGridState(state: QueryGridState): void {
        if (state.columns) {
            for (const colState of state.columns) {
                const column = this.Columns.find(c => c.field === colState.field);
                if (column) {
                    if (colState.width !== undefined) column.width = colState.width;
                    column.visible = colState.visible;
                    column.order = colState.order;
                    column.pinned = colState.pinned || null;
                }
            }
            this.Columns.sort((a, b) => a.order - b.order);
        }
        if (state.sort) {
            this.SortState = [...state.sort];
            this.DataGridSortState = state.sort
                .slice()
                .sort((a, b) => a.index - b.index)
                .map(s => ({ field: s.field, direction: s.direction }));
        }
    }

    private rebuildDataGridColumns(): void {
        this._columnsByField.clear();
        for (const col of this.Columns) {
            this._columnsByField.set(col.field, col);
        }

        this.DataGridColumns = this.Columns
            .filter(c => c.visible)
            .map((col): DataGridColumnDef => ({
                Field: col.field,
                HeaderName: col.title,
                DataType: this.mapSqlTypeToGridDataType(col.sqlBaseType),
                IsDateOnly: IsDateOnlySQLType(col.sqlBaseType),
                Width: col.width,
                MinWidth: col.minWidth,
                MaxWidth: col.maxWidth,
                Flex: col.flex,
                Sortable: this.AllowSorting && col.sortable,
                Resizable: this.AllowColumnResize && col.resizable,
                Pinned: col.pinned ?? null,
                Hidden: false,
                HeaderTooltip: col.description || undefined,
                ValueFormatter: (value: DisplayFieldValue) => this.formatCellValue(value, col)
            }));
    }

    private mapSqlTypeToGridDataType(sqlBaseType: string): DataGridColumnDataType {
        const base = sqlBaseType.toLowerCase();
        if (['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real', 'money', 'smallmoney'].includes(base)) {
            return 'number';
        }
        if (base === 'bit') return 'boolean';
        if (IsDateOnlySQLType(base)) return 'date';
        if (['datetime', 'datetime2', 'smalldatetime', 'datetimeoffset'].includes(base)) {
            return 'datetime';
        }
        if (base === 'uniqueidentifier') return 'uuid';
        return 'string';
    }

    private detectRowKeyField(rows: Record<string, unknown>[]): string {
        const first = rows[0];
        if (!first) return 'ID';
        for (const field of NATURAL_ROW_KEY_FIELDS) {
            if (first[field] !== undefined && first[field] !== null) {
                return field;
            }
        }
        return 'ID';
    }

    private formatCellValue(value: unknown, col: QueryGridColumnConfig): string {
        if (value === null || value === undefined) {
            return '';
        }
        const baseType = col.sqlBaseType.toLowerCase();
        if (baseType === 'bit') {
            return this._mergedVisualConfig.booleanIcons ? (value ? '✓' : '✗') : (value ? 'Yes' : 'No');
        }
        if (['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset'].includes(baseType)) {
            const date = new Date(value as string);
            if (isNaN(date.getTime())) return String(value);
            if (IsDateOnlySQLType(baseType)) {
                return this._mergedVisualConfig.friendlyDates
                    ? FormatDateOnly(date, { year: 'numeric', month: 'short', day: 'numeric' }, 'en-US')
                    : date.toISOString().slice(0, 10);
            }
            return this._mergedVisualConfig.friendlyDates
                ? date.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
                : date.toISOString();
        }
        if (['money', 'smallmoney'].includes(baseType)) {
            const num = Number(value);
            if (!isNaN(num)) {
                return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(num);
            }
        }
        if (['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real'].includes(baseType)) {
            const num = Number(value);
            if (!isNaN(num)) {
                const isIntSql = ['int', 'bigint', 'smallint', 'tinyint'].includes(baseType);
                if (isIntSql && (col.isPrimaryKey || col.isEntityLink || IsNonGroupedIntegerFieldName(col.field))) {
                    return String(Math.round(num));
                }
                return num.toLocaleString('en-US');
            }
        }
        return String(value);
    }

    // ========================================
    // L1A `<mj-data-grid>` Event Bridges
    // ========================================

    public OnDataGridRowClick(event: AfterDataGridRowClickEventArgs): void {
        const rowData = event.Row as Record<string, unknown>;
        const clickEvent: QueryRowClickEvent = {
            rowData,
            rowIndex: event.RowIndex,
            mouseEvent: new MouseEvent('click')
        };
        this.RowClick.emit(clickEvent);
        this.OpenRowDetailPanel(rowData, event.RowIndex);
    }

    public OnDataGridRowDoubleClick(event: AfterDataGridRowDoubleClickEventArgs): void {
        this.RowDoubleClick.emit({
            rowData: event.Row as Record<string, unknown>,
            rowIndex: event.RowIndex,
            mouseEvent: new MouseEvent('dblclick')
        });
    }

    public OnDataGridSelectionChanged(keys: string[]): void {
        const keySet = new Set(keys);
        const selectedIndices: number[] = [];
        const selectedRows: Record<string, unknown>[] = [];
        this._data.forEach((row, index) => {
            const raw = row[this.ResolvedRowKeyField];
            const key = raw !== null && raw !== undefined && String(raw).length > 0 ? String(raw) : `row-${index}`;
            if (keySet.has(key)) {
                selectedIndices.push(index);
                selectedRows.push(row);
            }
        });
        this.SelectedRows = selectedRows;
        this.SelectionChange.emit({ selectedIndices, selectedRows });
        this.cdr.markForCheck();
    }

    public OnDataGridSortChanged(event: AfterDataGridSortChangeEventArgs): void {
        this.DataGridSortState = [...event.SortState];
        this.SortState = event.SortState
            .filter((s): s is { field: string; direction: 'asc' | 'desc' } => s.direction === 'asc' || s.direction === 'desc')
            .map((s, index) => ({
                field: s.field,
                direction: s.direction,
                index
            }));
        this.emitStateChange('sort');
    }

    public OnDataGridStateChanged(state: DataGridState): void {
        let resized = false;
        let moved = false;
        for (const [field, width] of Object.entries(state.ColumnWidths)) {
            const col = this._columnsByField.get(field);
            if (col && col.width !== width) {
                col.width = width;
                resized = true;
            }
        }
        state.ColumnOrder.forEach((field, index) => {
            const col = this._columnsByField.get(field);
            if (col && col.order !== index) {
                col.order = index;
                moved = true;
            }
        });
        if (resized) {
            this.emitStateChange('column-resize');
        } else if (moved) {
            this.emitStateChange('column-move');
        }
    }

    /**
     * Resolves the target record key for an entity-linked cell: uses `col.linkKeyField` on `row`
     * when configured (for name-column links), otherwise falls back to the cell's own value.
     * Returns `null` when no key is available so the template renders plain text.
     */
    public GetEntityLinkRecordKey(
        col: QueryGridColumnConfig,
        row: DisplayRecord,
        value: DisplayFieldValue
    ): string | null {
        return EntityLinkRecordKey(col, row as Record<string, unknown>, value);
    }

    public OnEntityLinkCellClick(
        col: QueryGridColumnConfig,
        value: DisplayFieldValue,
        row: DisplayRecord,
        event: MouseEvent
    ): void {
        event.stopPropagation();
        if (!col.targetEntityName || value === null || value === undefined || value === '') {
            return;
        }
        const recordId = this.GetEntityLinkRecordKey(col, row, value);
        if (recordId === null) {
            return;
        }
        this.EntityLinkClick.emit({
            entityName: col.targetEntityName,
            recordId,
            column: col,
            rowData: row as Record<string, unknown>
        });
    }

    // ========================================
    // State Management & Persistence
    // ========================================

    private emitStateChange(changeType: 'column-resize' | 'column-move' | 'column-visibility' | 'sort'): void {
        this.stateChangeSubject.next({ state: this.GetGridState(), changeType });
    }

    public GetGridState(): QueryGridState {
        return {
            columns: this.Columns.map(c => ({
                field: c.field,
                width: c.width,
                visible: c.visible,
                order: c.order,
                pinned: c.pinned
            })),
            sort: this.SortState
        };
    }

    public ApplyGridState(state: QueryGridState): void {
        this.applyColumnStateFromGridState(state);
        this.rebuildDataGridColumns();
        this.cdr.markForCheck();
    }

    private loadPersistedState(): void {
        if (!this.PersistState || !this._queryInfo) return;
        try {
            const savedState = UserInfoEngine.Instance.GetSetting(GetQueryGridStateKey(this._queryInfo.ID));
            if (savedState) {
                this.applyColumnStateFromGridState(JSON.parse(savedState) as QueryGridState);
            }
        } catch (error) {
            console.error('[query-data-grid] Failed to load persisted state:', error);
        }
    }

    private async persistGridState(state: QueryGridState): Promise<void> {
        if (!this.PersistState || !this._queryInfo) return;
        try {
            await UserInfoEngine.Instance.SetSetting(GetQueryGridStateKey(this._queryInfo.ID), JSON.stringify(state));
        } catch (error) {
            console.error('[query-data-grid] Failed to persist grid state:', error);
        }
    }

    public FlushState(): void {
        if (!this.PersistState || !this._queryInfo) return;
        void this.persistGridState(this.GetGridState());
    }

    private applyVisualConfig(): void {
        const el = this.elementRef.nativeElement as HTMLElement;
        if (this._mergedVisualConfig.accentColor) {
            el.style.setProperty('--grid-accent-color', this._mergedVisualConfig.accentColor);
        }
    }

    // ========================================
    // Toolbar Actions: Refresh, Export & Open in Excel
    // ========================================

    public Refresh(): void {
        this.RefreshRequest.emit();
    }

    public OnPageChange(event: PageChangeEvent): void {
        this.PageChange.emit(event);
    }

    public ClearSelection(): void {
        this.SelectedRows = [];
        this.DataGrid?.ClearSelection();
        this.SelectionChange.emit({ selectedIndices: [], selectedRows: [] });
        this.cdr.markForCheck();
    }

    public ToggleExcelMenu(): void {
        this.ShowExcelMenu = !this.ShowExcelMenu;
        this.cdr.detectChanges();
        if (this.ShowExcelMenu) {
            setTimeout(() => {
                document.addEventListener('click', this.handleExcelMenuOutsideClick);
            }, 0);
        } else {
            document.removeEventListener('click', this.handleExcelMenuOutsideClick);
        }
    }

    public CloseExcelMenu(restoreFocus = false): void {
        if (!this.ShowExcelMenu) {
            document.removeEventListener('click', this.handleExcelMenuOutsideClick);
            return;
        }
        this.ShowExcelMenu = false;
        document.removeEventListener('click', this.handleExcelMenuOutsideClick);
        this.cdr.detectChanges();
        if (restoreFocus) {
            this._excelMenuTrigger?.nativeElement?.focus();
        }
    }

    public OnExcelMenuEscape(event: Event): void {
        if (!this.ShowExcelMenu) return;
        event.stopPropagation();
        this.CloseExcelMenu(true);
    }

    public OnOpenInExcelFromMenu(): void {
        this.CloseExcelMenu();
        void this.OpenInExcel();
    }

    public OnExportSnapshotFromMenu(): void {
        this.CloseExcelMenu();
        void this.OpenExportDialog();
    }

    private handleExcelMenuOutsideClick = (): void => {
        this.CloseExcelMenu();
    };

    private async resolveExcelAddinAvailability(): Promise<void> {
        const provider = this.ProviderToUse;
        if (!this._queryInfo || this._excelAddinEnabled || !provider) return;
        try {
            this._excelAddinEnabled = await ExcelAddinClient.Instance.IsEnabled(provider);
            if (this._excelAddinEnabled) {
                this.cdr.markForCheck();
            }
        } catch (e) {
            LogError(`QueryDataGrid: Excel add-in status check failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    public async OpenInExcel(): Promise<void> {
        const query = this._queryInfo;
        if (!query || this.IsOpeningInExcel) return;
        this.IsOpeningInExcel = true;
        this.cdr.markForCheck();
        try {
            const parameters = ToExcelParameterValues(this.ParameterValues, query.QueryParameters ?? []);
            const result = await ExcelAddinClient.Instance.OpenInExcel(
                [{ Kind: 'Query', ID: query.ID, Parameters: parameters }],
                this.ProviderToUse
            );
            if (result.Success) {
                MJNotificationService.Instance?.CreateSimpleNotification(
                    `Downloaded ${result.FileName}. Open it in Excel and sign in to load the data.`, 'success', 5000
                );
            } else {
                MJNotificationService.Instance?.CreateSimpleNotification(
                    result.ErrorMessage || 'The workbook could not be built.', 'error', 6000
                );
            }
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`QueryDataGrid: Open in Excel failed: ${message}`);
            MJNotificationService.Instance?.CreateSimpleNotification(`Open in Excel failed: ${message}`, 'error', 6000);
        } finally {
            this.IsOpeningInExcel = false;
            this.cdr.markForCheck();
        }
    }

    public async OpenExportDialog(): Promise<void> {
        if (!this._data.length) return;
        this.IsPreparingExport = true;
        this.cdr.detectChanges();
        let data: ExportData;
        try {
            data = await this.resolveExportData();
        } finally {
            this.IsPreparingExport = false;
        }
        const columns = this.getExportColumns();
        const fileName = this._queryInfo?.Name || 'query-export';
        this.ExportDialogConfig = {
            data,
            columns,
            defaultFileName: fileName,
            availableFormats: ['excel', 'csv', 'json'],
            defaultFormat: 'excel',
            showSamplingOptions: true,
            defaultSamplingMode: 'all',
            dialogTitle: `Export ${this._queryInfo?.Name || 'Query Results'}`
        };
        this.ShowExportDialog = true;
        this.cdr.detectChanges();
    }

    public OnExportDialogClosed(_result: ExportDialogResult): void {
        this.ShowExportDialog = false;
        this.ExportDialogConfig = null;
        this.cdr.detectChanges();
    }

    public async Export(options?: Partial<ExportOptions>, download: boolean = true): Promise<ExportResult> {
        const data = await this.resolveExportData();
        const columns = this.getExportColumns();
        const fileName = options?.fileName || this._queryInfo?.Name || 'query-export';
        const exportOptions: Partial<ExportOptions> = {
            format: 'excel',
            fileName,
            columns,
            includeHeaders: true,
            ...options
        };
        const result = await this.exportService.export(data, exportOptions);
        if (result.success && download) {
            this.exportService.downloadResult(result);
        }
        return result;
    }

    private async resolveExportData(): Promise<ExportData> {
        if (this.SelectedRows.length > 0) {
            return this.SelectedRows as ExportData;
        }
        if (this.ExportDataProvider) {
            try {
                const allRows = await this.ExportDataProvider();
                if (allRows && allRows.length > 0) {
                    return allRows as ExportData;
                }
            } catch {
                // Fall through to loaded page
            }
        }
        return this._data as ExportData;
    }

    private getExportColumns(): ExportColumn[] {
        return this.Columns
            .filter(c => c.visible)
            .map(c => ({
                name: c.field,
                displayName: c.title,
                dataType: this.mapSqlTypeToExportType(c.sqlBaseType)
            }));
    }

    private mapSqlTypeToExportType(sqlType: string): ExportColumn['dataType'] {
        const baseType = sqlType.toLowerCase();
        if (['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real', 'money', 'smallmoney'].includes(baseType)) {
            return 'number';
        }
        if (baseType === 'bit') return 'boolean';
        if (IsDateOnlySQLType(baseType)) return 'dateonly';
        if (['datetime', 'datetime2', 'smalldatetime', 'datetimeoffset'].includes(baseType)) {
            return 'date';
        }
        return 'string';
    }

    // ========================================
    // Row Detail Panel
    // ========================================

    public OpenRowDetailPanel(rowData: Record<string, unknown>, rowIndex: number): void {
        this.RowDetailData = rowData;
        this.RowDetailIndex = rowIndex;
        this.ShowRowDetailPanel = true;
        this.cdr.markForCheck();
    }

    public CloseRowDetailPanel(): void {
        this.ShowRowDetailPanel = false;
        this.RowDetailData = null;
        this.cdr.markForCheck();
    }

    public NavigateRowDetail(direction: 'prev' | 'next'): void {
        if (!this._data.length) return;
        if (direction === 'prev' && this.RowDetailIndex > 0) {
            this.RowDetailIndex--;
            this.RowDetailData = this._data[this.RowDetailIndex];
        } else if (direction === 'next' && this.RowDetailIndex < this._data.length - 1) {
            this.RowDetailIndex++;
            this.RowDetailData = this._data[this.RowDetailIndex];
        }
        const row = this.RowDetailData;
        if (row && this.DataGrid) {
            const raw = row[this.ResolvedRowKeyField];
            const key = raw !== null && raw !== undefined && String(raw).length > 0
                ? String(raw)
                : `row-${this.RowDetailIndex}`;
            this.DataGrid.SelectRows([key]);
            this.DataGrid.ScrollToRow(key);
        }
        this.cdr.markForCheck();
    }

    public OnRowDetailEntityLinkClick(event: RowDetailEntityLinkEvent): void {
        const column = this.Columns.find(c => c.field === event.fieldName);
        this.EntityLinkClick.emit({
            entityName: event.entityName,
            recordId: event.recordId,
            column: column || null,
            rowData: this.RowDetailData || {}
        });
    }
}
