import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnDestroy,
    OnInit,
    Output,
    ViewChild
} from '@angular/core';
import { Subject } from 'rxjs';
import { RunQuery, RunQueryParams, RunQueryResult } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type {
    DisplayRecord,
    IDataFieldSchema,
    IDatasetSchema,
    PivotCellVisualization,
    PivotNumberFormat,
    PivotValueConfig
} from '@memberjunction/display-core';
import {
    MJPivotComponent,
    type AfterPivotCellDrillDownEventArgs
} from '@memberjunction/ng-pivot';
import {
    QueryGridColumnConfig,
    QueryGridSelectionMode,
    QueryGridVisualConfig,
    QueryRowClickEvent
} from '../query-data-grid/models/query-grid-types';
import { ComputePivot } from './query-pivot.compute';
import {
    PivotMeasureColumn,
    PivotMeasureFormat,
    PivotResult,
    PivotTimeGrain,
    QueryPivotConfig
} from './query-pivot.types';

/**
 * Thin L3A query pivot component wrapping pure L1A `<mj-pivot>` (`@memberjunction/ng-pivot` -> `MJPivotController`).
 *
 * Preserves 100% of `<mj-query-pivot>` inputs/outputs and `query-pivot.compute.ts` aggregation
 * (time bucketing, comparison window deltas, hidden ID columns, multi-currency grouping) while
 * delegating pivot table presentation, heatmaps/databars, grand totals, and cell drilldown to `<mj-pivot>`.
 */
@Component({
    standalone: false,
    selector: 'mj-query-pivot',
    templateUrl: './query-pivot.component.html',
    styleUrls: ['./query-pivot.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class QueryPivotComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    @ViewChild('pivotWidget') public PivotWidget?: MJPivotComponent;

    // ========================================
    // Inputs: Query Execution
    // ========================================

    private _queryName: string | null = null;
    @Input()
    set QueryName(value: string | null) {
        if (value === this._queryName) return;
        this._queryName = value;
        this.onQueryIdentityChanged();
    }
    get QueryName(): string | null { return this._queryName; }

    private _categoryPath: string | null = null;
    @Input()
    set CategoryPath(value: string | null) {
        if (value === this._categoryPath) return;
        this._categoryPath = value;
        this.onQueryIdentityChanged();
    }
    get CategoryPath(): string | null { return this._categoryPath; }

    private _queryID: string | null = null;
    @Input()
    set QueryID(value: string | null) {
        if (value === this._queryID) return;
        this._queryID = value;
        this.onQueryIdentityChanged();
    }
    get QueryID(): string | null { return this._queryID; }

    private _queryParams: Partial<RunQueryParams> | null = null;
    @Input()
    set QueryParams(value: Partial<RunQueryParams> | null) {
        if (value === this._queryParams) return;
        this._queryParams = value;
        this.onQueryIdentityChanged();
    }
    get QueryParams(): Partial<RunQueryParams> | null { return this._queryParams; }

    private _parameters: Record<string, unknown> | null = null;
    @Input()
    set Parameters(value: Record<string, unknown> | null) {
        if (value === this._parameters) return;
        this._parameters = value;
        this.onQueryIdentityChanged();
    }
    get Parameters(): Record<string, unknown> | null { return this._parameters; }

    @Input() DataSource: 'Materialized' | 'Live' = 'Materialized';
    @Input() AutoRun: boolean = true;

    // ========================================
    // Inputs: Pivot Configuration
    // ========================================

    private _dimensionColumns: string[] = [];
    @Input()
    set DimensionColumns(value: string[]) {
        if (value === this._dimensionColumns) return;
        this._dimensionColumns = value ?? [];
        this.onPivotConfigChanged();
    }
    get DimensionColumns(): string[] { return this._dimensionColumns; }

    private _measureColumns: PivotMeasureColumn[] = [];
    @Input()
    set MeasureColumns(value: PivotMeasureColumn[]) {
        if (value === this._measureColumns) return;
        this._measureColumns = value ?? [];
        this.onPivotConfigChanged();
    }
    get MeasureColumns(): PivotMeasureColumn[] { return this._measureColumns; }

    private _timeColumn: string | null = null;
    @Input()
    set TimeColumn(value: string | null) {
        if (value === this._timeColumn) return;
        this._timeColumn = value;
        this.onPivotConfigChanged();
    }
    get TimeColumn(): string | null { return this._timeColumn; }

    private _grain: PivotTimeGrain | null = null;
    @Input()
    set Grain(value: PivotTimeGrain | null) {
        if (value === this._grain) return;
        this._grain = value;
        this.onPivotConfigChanged();
    }
    get Grain(): PivotTimeGrain | null { return this._grain; }

    private _comparisonWindow = false;
    @Input()
    set ComparisonWindow(value: boolean) {
        if (value === this._comparisonWindow) return;
        this._comparisonWindow = value;
        this.onPivotConfigChanged();
    }
    get ComparisonWindow(): boolean { return this._comparisonWindow; }

    private _comparisonPeriodColumn: string | null = null;
    @Input()
    set ComparisonPeriodColumn(value: string | null) {
        if (value === this._comparisonPeriodColumn) return;
        this._comparisonPeriodColumn = value;
        this.onPivotConfigChanged();
    }
    get ComparisonPeriodColumn(): string | null { return this._comparisonPeriodColumn; }

    private _columnLabels: Record<string, string> = {};
    @Input()
    set ColumnLabels(value: Record<string, string>) {
        if (value === this._columnLabels) return;
        this._columnLabels = value ?? {};
        this.onPivotConfigChanged();
    }
    get ColumnLabels(): Record<string, string> { return this._columnLabels; }

    private _hiddenColumns: string[] = [];
    @Input()
    set HiddenColumns(value: string[]) {
        if (value === this._hiddenColumns) return;
        this._hiddenColumns = value ?? [];
        this.onPivotConfigChanged();
    }
    get HiddenColumns(): string[] { return this._hiddenColumns; }

    // ========================================
    // Inputs: Data & Display Overrides
    // ========================================

    private _data: Record<string, unknown>[] | null = null;
    @Input()
    set Data(value: Record<string, unknown>[] | null) {
        if (value === this._data) return;
        this._data = value;
        if (this.initialized && value) {
            this.ApplyPivot(value);
        }
    }
    get Data(): Record<string, unknown>[] | null { return this._data; }

    @Input() IsLoading: boolean = false;
    @Input() Height: string = '100%';
    @Input() SelectionMode: QueryGridSelectionMode = 'single';
    @Input() ShowToolbar: boolean = true;
    @Input() VisualConfig: QueryGridVisualConfig = {};
    @Input() CellVisualization: PivotCellVisualization = 'none';

    // ========================================
    // Outputs
    // ========================================

    @Output() RowActivated = new EventEmitter<Record<string, unknown>>();
    @Output() QueryStart = new EventEmitter<void>();
    @Output() QueryComplete = new EventEmitter<RunQueryResult>();
    @Output() QueryError = new EventEmitter<Error>();
    @Output() PivotComplete = new EventEmitter<PivotResult>();

    // ========================================
    // Public State
    // ========================================

    public PivotedData: Record<string, unknown>[] = [];
    public ColumnConfigs: QueryGridColumnConfig[] = [];
    public RawData: Record<string, unknown>[] = [];
    public PivotRecords: DisplayRecord[] = [];
    public PivotSchema: IDatasetSchema | null = null;
    public PivotRowFields: string[] = [];
    public PivotColumnFields: string[] = [];
    public PivotValues: PivotValueConfig[] = [];
    public LastError: string | null = null;
    public ExecutionTimeMs: number | null = null;
    public TotalInputRows: number = 0;
    public GroupedRowCount: number = 0;

    private internalIsLoading: boolean = false;
    private initialized: boolean = false;
    private runScheduled: boolean = false;
    private destroy$ = new Subject<void>();

    public get Loading(): boolean {
        return this.IsLoading || this.internalIsLoading;
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    ngOnInit(): void {
        this.initialized = true;
        if (this.Data) {
            this.ApplyPivot(this.Data);
        } else if (this.AutoRun && (this.QueryName || this.QueryID || this.QueryParams)) {
            void this.Run();
        }
    }

    ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    private onQueryIdentityChanged(): void {
        if (!this.initialized || !this.AutoRun || this.runScheduled) {
            return;
        }
        this.runScheduled = true;
        queueMicrotask(() => {
            this.runScheduled = false;
            void this.Run();
        });
    }

    private onPivotConfigChanged(): void {
        if (this.initialized && this.RawData.length > 0) {
            this.ApplyPivot(this.RawData);
        }
    }

    // ========================================
    // Execution & Calculation
    // ========================================

    public async Run(): Promise<void> {
        if (this.Data && this.Data.length > 0) {
            this.ApplyPivot(this.Data);
            return;
        }
        if (!this.QueryName && !this.QueryID && !this.QueryParams) {
            return;
        }

        this.internalIsLoading = true;
        this.LastError = null;
        this.QueryStart.emit();
        this.cdr.markForCheck();

        const startTime = performance.now();
        try {
            const rq = new RunQuery(this.RunQueryToUse);
            const runParams: RunQueryParams = {
                ...(this.QueryParams || {}),
                DataSource: this.DataSource || 'Materialized'
            };
            if (this.QueryID) runParams.QueryID = this.QueryID;
            if (this.QueryName) runParams.QueryName = this.QueryName;
            if (this.CategoryPath) runParams.CategoryPath = this.CategoryPath;
            if (this.Parameters) runParams.Parameters = this.Parameters;

            const result = await rq.RunQuery(runParams);
            this.ExecutionTimeMs = Math.round(performance.now() - startTime);

            if (result.Success) {
                this.RawData = result.Results || [];
                this.ApplyPivot(this.RawData);
                this.QueryComplete.emit(result);
            } else {
                this.LastError = result.ErrorMessage || 'Query pivot execution failed';
                this.QueryError.emit(new Error(this.LastError));
            }
        } catch (error) {
            this.ExecutionTimeMs = Math.round(performance.now() - startTime);
            const message = error instanceof Error ? error.message : 'Unknown error during query pivot';
            this.LastError = message;
            this.QueryError.emit(error instanceof Error ? error : new Error(message));
        } finally {
            this.internalIsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public ApplyPivot(rows: Record<string, unknown>[]): void {
        this.RawData = rows;
        const config: QueryPivotConfig = {
            DimensionColumns: this.DimensionColumns || [],
            MeasureColumns: this.MeasureColumns || [],
            TimeColumn: this.TimeColumn,
            Grain: this.Grain,
            ComparisonWindow: this.ComparisonWindow,
            ComparisonPeriodColumn: this.ComparisonPeriodColumn,
            ColumnLabels: this.ColumnLabels,
            HiddenColumns: this.HiddenColumns
        };

        const pivotResult = ComputePivot(rows, config);
        this.PivotedData = pivotResult.Rows;
        this.ColumnConfigs = pivotResult.ColumnConfigs;
        this.TotalInputRows = pivotResult.TotalInputRows;
        this.GroupedRowCount = pivotResult.GroupedRowCount;
        this.syncPivotWidgetInputs(config);
        this.PivotComplete.emit(pivotResult);
        this.cdr.markForCheck();
    }

    public Refresh(): void {
        void this.Run();
    }

    // ========================================
    // L1A `<mj-pivot>` Projection & Event Bridge
    // ========================================

    private syncPivotWidgetInputs(config: QueryPivotConfig): void {
        const hidden = new Set(config.HiddenColumns ?? []);
        const rowFields: string[] = [];
        for (const dim of config.DimensionColumns) {
            if (!hidden.has(dim) && !rowFields.includes(dim)) {
                rowFields.push(dim);
            }
        }
        if (config.TimeColumn && config.Grain && !rowFields.includes(config.TimeColumn)) {
            rowFields.push(config.TimeColumn);
        }

        const values: PivotValueConfig[] = [];
        for (const measure of config.MeasureColumns) {
            const format = this.mapMeasureFormat(measure.Format);
            const currencyCode = this.resolveDefaultCurrencyCode(measure);
            values.push({
                Field: `${measure.Key}_raw`,
                Op: 'sum',
                Label: measure.Label,
                Format: format,
                CurrencyCode: currencyCode,
                Decimals: measure.Format === 'percent' ? 1 : undefined
            });
            if (config.ComparisonWindow) {
                values.push({
                    Field: `${measure.Key}_prev_raw`,
                    Op: 'sum',
                    Label: `${measure.Label} (Prev)`,
                    Format: format,
                    CurrencyCode: currencyCode
                });
                values.push({
                    Field: `${measure.Key}_delta_percent`,
                    Op: 'avg',
                    Label: `${measure.Label} Δ`,
                    Format: 'percent',
                    Decimals: 1
                });
            }
        }

        const labels = config.ColumnLabels ?? {};
        const fields: IDataFieldSchema[] = [
            ...rowFields.map((field): IDataFieldSchema => ({
                Name: field,
                DisplayName: labels[field] ?? field,
                DataType: 'string'
            })),
            ...values.map((val): IDataFieldSchema => ({
                Name: val.Field,
                DisplayName: val.Label ?? val.Field,
                DataType: 'number'
            }))
        ];

        this.PivotRowFields = rowFields;
        this.PivotColumnFields = [];
        this.PivotValues = values;
        this.PivotSchema = {
            Name: this.QueryName || 'QueryPivot',
            KeyFields: rowFields.length > 0 ? [rowFields[0]!] : [],
            Fields: fields
        };
        this.PivotRecords = this.PivotedData as DisplayRecord[];
    }

    private mapMeasureFormat(format: PivotMeasureFormat): PivotNumberFormat {
        switch (format) {
            case 'currency': return 'currency';
            case 'percent': return 'percent';
            case 'number': return 'number';
            case 'duration': return 'number';
            default: return 'number';
        }
    }

    private resolveDefaultCurrencyCode(measure: PivotMeasureColumn): string | undefined {
        if (measure.Format !== 'currency') return undefined;
        if (measure.CurrencyColumn && this.PivotedData.length > 0) {
            const first = this.PivotedData[0]![measure.CurrencyColumn];
            if (typeof first === 'string' && first.length === 3) {
                return first.toUpperCase();
            }
        }
        return 'USD';
    }

    public OnPivotCellDrillDown(args: AfterPivotCellDrillDownEventArgs): void {
        const labels = args.Row?.RowLabels;
        if (!labels || labels.length === 0) return;
        const matched = this.PivotedData.find(row =>
            this.PivotRowFields.every((field, idx) => {
                const raw = row[field];
                const normalized = raw === null || raw === undefined || raw === '' ? '—' : String(raw);
                return normalized === (labels[idx] ?? '');
            })
        );
        if (matched) {
            this.RowActivated.emit(matched);
        }
    }

    // Backwards-compatible event handlers retained for callers/tests invoking them directly.
    public OnRowClick(event: QueryRowClickEvent): void {
        if (event && event.rowData) {
            this.RowActivated.emit(event.rowData);
        }
    }

    public OnRowDoubleClick(event: QueryRowClickEvent): void {
        if (event && event.rowData) {
            this.RowActivated.emit(event.rowData);
        }
    }

    public OnRefreshRequest(): void {
        this.Refresh();
    }
}
