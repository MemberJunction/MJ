import {
    Component,
    Input,
    Output,
    EventEmitter,
    OnInit,
    OnDestroy,
    ChangeDetectorRef,
    ChangeDetectionStrategy,
    ViewChild,
    NgZone,
    Optional,
    inject
} from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { IMetadataProvider, LogError, RunQuery, RunQueryParams, RunQueryResult } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UUIDsEqual } from '@memberjunction/global';
import { MJQueryEntityExtended, QueryEngine } from '@memberjunction/core-entities';
import { PageChangeEvent } from '@memberjunction/ng-pagination';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CompositionTokenClickEvent } from '@memberjunction/ng-code-editor';
import { QueryDataGridComponent } from '../query-data-grid/query-data-grid.component';
import {
    QueryGridSelectionMode,
    QueryGridState,
    QueryGridVisualConfig,
    QueryParameterValues,
    QueryEntityLinkClickEvent,
    QueryGridStateChangedEvent,
    QuerySelectionChangedEvent,
    QueryRowClickEvent,
    GetQueryGridStateKey,
    GetQueryParamsKey
} from '../query-data-grid/models/query-grid-types';

/**
 * A composite component that provides a complete query viewing experience.
 * Features:
 * - Automatic parameter form display when query has parameters
 * - Grid state persistence to User Settings
 * - Parameter persistence to User Settings
 * - Entity linking for clickable record IDs
 * - Auto-run capability when all required params have saved values
 *
 * @example
 * ```html
 * <mj-query-viewer
 *   [QueryId]="selectedQueryId"
 *   [AutoRun]="true"
 *   (EntityLinkClick)="openRecord($event)">
 * </mj-query-viewer>
 * ```
 */
@Component({
  standalone: false,
    selector: 'mj-query-viewer',
    templateUrl: './query-viewer.component.html',
    styleUrls: ['./query-viewer.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class QueryViewerComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    /**
     * Safety cap for the export path — deliberately large (exports should cover the full result set)
     * but bounded to protect the browser from an unbounded query. Kept in lockstep with the
     * entity-viewer's EXPORT_MAX_RECORDS so Export behaves the same across Queries and Data Explorer.
     */
    private static readonly EXPORT_MAX_RECORDS = 100000;

    // ========================================
    // Inputs
    // ========================================

    private _queryId: string | null = null;
    /**
     * The ID of the query to display
     */
    @Input()
    set QueryId(value: string | null) {
        const previous = this._queryId;
        this._queryId = value;
        if (value !== previous) {
            this.onQueryIdChanged();
        }
    }
    get QueryId(): string | null {
        return this._queryId;
    }

    /**
     * Whether to auto-run the query when all required params have saved values
     */
    @Input() AutoRun: boolean = true;

    /**
     * Selection mode for the grid
     */
    @Input() SelectionMode: QueryGridSelectionMode = 'single';

    /**
     * Whether to show the toolbar
     */
    @Input() ShowToolbar: boolean = true;

    /**
     * Whether to show the query header bar (title, category, info, parameters, timing).
     * Standalone viewers default to true; embedded dashboard parts default to false because the panel tab shows the title.
     */
    @Input() ShowHeader: boolean = true;

    /**
     * Whether to show execution timing metadata in the query header bar.
     */
    @Input() ShowExecutionMetadata: boolean = true;

    /**
     * Visual configuration for the grid
     */
    @Input() VisualConfig: QueryGridVisualConfig = {};

    /**
     * Whether to persist grid state
     */
    @Input() PersistState: boolean = true;

    /**
     * Whether to persist parameter values
     */
    @Input() PersistParameters: boolean = true;

    /**
     * Number of rows per page for server-side paging.
     * Set to 0 to disable paging and load all rows at once.
     */
    @Input() PageSize: number = 100;

    /**
     * Parameter values the host sets (a dashboard part's input mappings). They override the user's
     * saved values, are never saved back into the user's last-used set (`QueryViewer_<id>_LastParams`,
     * which every page showing the query shares), and show read-only in the parameter form. A change
     * reruns a query that has run; before the first run, the query's own load uses them. Null (the
     * default): every parameter is the user's, as before.
     */
    @Input()
    set MappedParameters(value: QueryParameterValues | null) {
        const changed = JSON.stringify(value ?? null) !== JSON.stringify(this._mappedParameters ?? null);
        this._mappedParameters = value;
        this.ReadOnlyParameters = value ? Object.keys(value) : [];
        this.updateParameterFormValues();
        if (changed && this.QueryInfo && this.HasRun) {
            void this.RunQuery(this.SavedParams, 1);
        }
    }
    get MappedParameters(): QueryParameterValues | null {
        return this._mappedParameters;
    }
    private _mappedParameters: QueryParameterValues | null = null;

    // ========================================
    // Outputs
    // ========================================

    /**
     * Fired when an entity link is clicked in the grid
     */
    @Output() EntityLinkClick = new EventEmitter<QueryEntityLinkClickEvent>();

    /**
     * Fired when a row is double-clicked
     */
    @Output() RowDoubleClick = new EventEmitter<QueryRowClickEvent>();

    /**
     * Fired when selection changes
     */
    @Output() SelectionChange = new EventEmitter<QuerySelectionChangedEvent>();

    /**
     * Fired when query execution starts
     */
    @Output() QueryStart = new EventEmitter<void>();

    /**
     * Fired when query execution completes
     */
    @Output() QueryComplete = new EventEmitter<RunQueryResult>();

    /**
     * Fired when query execution fails
     */
    @Output() QueryError = new EventEmitter<Error>();

    /**
     * Fired when user wants to open the full query record
     */
    @Output() OpenQueryRecord = new EventEmitter<{ queryId: string; queryName: string }>();

    /**
     * Fired when a composition token ({{query:"..."}}) is clicked in the SQL info panel
     */
    @Output() CompositionTokenClick = new EventEmitter<CompositionTokenClickEvent>();

    // ========================================
    // View Children
    // ========================================

    @ViewChild(QueryDataGridComponent) DataGrid!: QueryDataGridComponent;

    // ========================================
    // Internal State
    // ========================================

    public QueryInfo: MJQueryEntityExtended | null = null;
    public QueryData: Record<string, unknown>[] = [];
    public IsLoading: boolean = false;
    public ShowParamsPanel: boolean = false;
    public ShowInfoPanel: boolean = false;
    public HasRun: boolean = false;
    public LastError: string | null = null;
    public ExecutionTimeMs: number | null = null;

    public SavedGridState: QueryGridState | null = null;

    /** The user's own parameter values: loaded from and saved to their last-used set. Never holds a mapped value it didn't have. */
    public get SavedParams(): QueryParameterValues {
        return this._savedParams;
    }
    public set SavedParams(value: QueryParameterValues) {
        this._savedParams = value;
        this.updateParameterFormValues();
    }
    private _savedParams: QueryParameterValues = {};

    /** What the parameter form shows: the user's values, with the mapped ones over them. */
    public ParameterFormValues: QueryParameterValues = {};

    /**
     * The parameter values the rows on screen were produced with (mapped ones included, server-set
     * ones left out), or null before the first successful run. The grid's Open in Excel carries them.
     */
    public LastRunParameters: QueryParameterValues | null = null;

    /** The names of the mapped parameters, which the parameter form shows read-only. */
    public ReadOnlyParameters: string[] = [];

    /** Paging state */
    public QueryTotalRowCount: number = 0;
    public CurrentPageNumber: number = 1;

    private destroy$ = new Subject<void>();
    private destroyed = false;
    private userInfoEngine = UserInfoEngine.Instance;
    private readonly ngZone: NgZone | null;

    constructor(private cdr: ChangeDetectorRef, @Optional() ngZone?: NgZone) {
        super();
        this.ngZone = ngZone ?? tryInjectNgZone();
    }

    ngOnInit(): void {}

    ngOnDestroy(): void {
        this.destroyed = true;
        this.destroy$.next();
        this.destroy$.complete();
    }

    /**
     * Runs post-await state mutations inside Angular's zone (when available) so OnPush views
     * always flush change detection even when native ES2022 async/await resumes outside NgZone.
     */
    private runInZoneAndMarkForCheck(fn: () => void): void {
        const execute = (): void => {
            fn();
            if (!this.destroyed) {
                this.cdr?.markForCheck?.();
                this.safeDetectChanges();
            }
        };
        if (this.ngZone) {
            this.ngZone.run(execute);
        } else {
            execute();
        }
    }

    private safeDetectChanges(): void {
        if (this.destroyed) {
            return;
        }
        try {
            this.cdr.detectChanges();
        } catch {
            // Guard against destroyed views or minimal test ChangeDetectorRef doubles
        }
    }

    // ========================================
    // Query Loading
    // ========================================

    /** The QueryEngine for a passed-in provider's connection, loaded on its first use. */
    private async loadProviderQueryEngine(provider: IMetadataProvider): Promise<QueryEngine> {
        const engine = QueryEngine.GetProviderInstance<QueryEngine>(provider, QueryEngine) as QueryEngine;
        await engine.Config(false, provider.CurrentUser, provider);
        return engine;
    }

    /** The reload that runs now for each engine, so viewers that miss a query at the same time share it. */
    private static readonly engineReloads = new WeakMap<QueryEngine, Promise<void>>();

    /** Reloads the engine and looks the query up again: a query can be created after the engine loaded. */
    private async findQueryAfterReload(engine: QueryEngine, queryId: string): Promise<MJQueryEntityExtended | null> {
        let reload = QueryViewerComponent.engineReloads.get(engine);
        if (!reload) {
            const provider = this.Provider ?? undefined;
            reload = engine.Config(true, provider?.CurrentUser, provider)
                .finally(() => QueryViewerComponent.engineReloads.delete(engine));
            QueryViewerComponent.engineReloads.set(engine, reload);
        }
        try {
            await reload;
        } catch (error) {
            LogError(`Query viewer: could not reload the queries: ${error instanceof Error ? error.message : String(error)}`);
        }
        return engine.Queries.find(q => UUIDsEqual(q.ID, queryId)) ?? null;
    }

    private async onQueryIdChanged(): Promise<void> {
        // Reset state
        this.QueryInfo = null;
        this.QueryData = [];
        this.LastRunParameters = null;
        this.HasRun = false;
        this.LastError = null;
        this.ExecutionTimeMs = null;
        this.SavedGridState = null;
        this.SavedParams = {};
        this.ShowParamsPanel = false;
        this.QueryTotalRowCount = 0;
        this.CurrentPageNumber = 1;
        this.cdr.markForCheck();

        if (!this._queryId) {
            return;
        }

        // Load query info from metadata, through the passed-in provider when there is one
        const queryId = this._queryId;
        let awaitedEngine = Boolean(this.Provider);
        const engine = this.Provider ? await this.loadProviderQueryEngine(this.Provider) : QueryEngine.Instance;
        if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) {
            return; // a newer QueryId arrived while the provider's engine loaded; that run takes over
        }
        let foundQuery = engine.Queries.find(q => UUIDsEqual(q.ID, queryId)) || null;
        if (!foundQuery) {
            awaitedEngine = true;
            foundQuery = await this.findQueryAfterReload(engine, queryId);
            if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) {
                return;
            }
        }
        if (awaitedEngine) {
            this.runInZoneAndMarkForCheck(() => {
                this.QueryInfo = foundQuery;
                if (!this.QueryInfo) {
                    this.LastError = `Query with ID ${this._queryId} not found`;
                }
            });
        } else {
            this.QueryInfo = foundQuery;
            if (!this.QueryInfo) {
                this.LastError = `Query with ID ${this._queryId} not found`;
                this.cdr.markForCheck();
            }
        }

        if (!this.QueryInfo) {
            return;
        }

        // Load saved state from User Settings
        await this.loadSavedState();
        if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) {
            return;
        }

        // Determine if we should show params or auto-run
        const hasParams = this.QueryInfo.QueryParameters && this.QueryInfo.QueryParameters.length > 0;

        if (hasParams) {
            // Check if all required params have saved values
            const canAutoRun = this.AutoRun && this.canAutoRunWithSavedParams();

            if (canAutoRun) {
                // Auto-run with saved parameters
                await this.RunQuery(this.SavedParams);
            } else {
                // Show parameter panel
                this.runInZoneAndMarkForCheck(() => {
                    this.ShowParamsPanel = true;
                });
            }
        } else {
            // No parameters - auto-run immediately
            await this.RunQuery({});
        }

        this.runInZoneAndMarkForCheck(() => {
            // Ensure OnPush view reflects final post-await query load state
        });
    }

    private canAutoRunWithSavedParams(): boolean {
        if (!this.QueryInfo) return false;

        // A server-set parameter is never the user's to fill: the server sets it.
        const requiredParams = this.QueryInfo.QueryParameters?.filter(p => p.IsRequired && !p.IsServerSet) || [];
        const values = this.withMappedParameters(this.SavedParams);

        for (const param of requiredParams) {
            const savedValue = values[param.Name];
            if (savedValue === null || savedValue === undefined || savedValue === '') {
                return false;
            }
            if (param.Type === 'array' && Array.isArray(savedValue) && savedValue.length === 0) {
                return false;
            }
        }

        return true;
    }

    // ========================================
    // State Persistence
    // ========================================

    private async loadSavedState(): Promise<void> {
        if (!this._queryId) return;

        try {
            // Load grid state
            if (this.PersistState) {
                const gridStateKey = GetQueryGridStateKey(this._queryId);
                const gridStateSetting = await this.getUserSetting(gridStateKey);
                if (gridStateSetting) {
                    const parsedGridState = JSON.parse(gridStateSetting) as QueryGridState;
                    this.runInZoneAndMarkForCheck(() => {
                        this.SavedGridState = parsedGridState;
                    });
                }
            }

            // Load saved parameters
            if (this.PersistParameters) {
                const paramsKey = GetQueryParamsKey(this._queryId);
                const paramsSetting = await this.getUserSetting(paramsKey);
                if (paramsSetting) {
                    const parsedParams = JSON.parse(paramsSetting) as QueryParameterValues;
                    this.runInZoneAndMarkForCheck(() => {
                        this.SavedParams = parsedParams;
                    });
                }
            }
        } catch (error) {
            console.warn('Error loading saved query state:', error);
        }
    }

    private async saveGridState(state: QueryGridState): Promise<void> {
        if (!this._queryId || !this.PersistState) return;

        try {
            const key = GetQueryGridStateKey(this._queryId);
            await this.setUserSetting(key, JSON.stringify(state));
        } catch (error) {
            console.warn('Error saving grid state:', error);
        }
    }

    private async saveParameters(params: QueryParameterValues): Promise<void> {
        if (!this._queryId || !this.PersistParameters) return;

        try {
            const key = GetQueryParamsKey(this._queryId);
            await this.setUserSetting(key, JSON.stringify(params));
        } catch (error) {
            console.warn('Error saving parameters:', error);
        }
    }

    private async getUserSetting(key: string): Promise<string | undefined> {
        return this.userInfoEngine.GetSetting(key);
    }

    private async setUserSetting(key: string, value: string): Promise<void> {
        await this.userInfoEngine.SetSetting(key, value);
    }

    // ========================================
    // Query Execution
    // ========================================

    public async RunQuery(params: QueryParameterValues, pageNumber: number = 1): Promise<void> {
        if (!this.QueryInfo || !this._queryId) return;

        // Normalize array parameters: saved state or callers may pass arrays
        // with JSON fragment strings (e.g. ['["A"', '"B"]']) from the old
        // comma-split bug. Re-join and re-parse to clean them up.
        const normalizedParams = this.normalizeArrayParams(this.withMappedParameters(params));

        this.IsLoading = true;
        this.LastError = null;
        this.QueryStart.emit();
        this.cdr.markForCheck();

        // Save normalized parameters for next time; mapped values are never saved into the user's set.
        // Fire-and-forget so server query execution starts immediately without blocking on User Settings I/O.
        this.SavedParams = this.withoutMappedParameters(normalizedParams);
        void this.saveParameters(this.SavedParams).catch((error: unknown) => {
            console.warn('Error saving parameters:', error);
        });

        const startTime = performance.now();

        try {
            const runQuery = this.RunQueryToUse;
            const runValues = this.withoutServerSetParameters(normalizedParams);
            const runParams: RunQueryParams = {
                QueryID: this._queryId,
                Parameters: runValues as Record<string, unknown>
            };

            // Add server-side paging when PageSize > 0
            if (this.PageSize > 0) {
                runParams.MaxRows = this.PageSize;
                runParams.StartRow = (pageNumber - 1) * this.PageSize;
            }

            const result = await runQuery.RunQuery(runParams);

            this.runInZoneAndMarkForCheck(() => {
                this.ExecutionTimeMs = Math.round(performance.now() - startTime);

                if (result.Success) {
                    this.QueryData = result.Results || [];
                    this.LastRunParameters = runValues;
                    this.HasRun = true;
                    this.ShowParamsPanel = false;

                    // Update paging state from result
                    this.QueryTotalRowCount = result.TotalRowCount;
                    this.CurrentPageNumber = result.PageNumber ?? pageNumber;

                    this.QueryComplete.emit(result);
                } else {
                    this.LastError = result.ErrorMessage || 'Query execution failed';
                    this.QueryError.emit(new Error(this.LastError));
                    MJNotificationService.Instance.CreateSimpleNotification(
                        this.LastError,
                        'error',
                        5000
                    );
                }
            });
        } catch (error) {
            this.runInZoneAndMarkForCheck(() => {
                this.ExecutionTimeMs = Math.round(performance.now() - startTime);
                const errorMessage = error instanceof Error ? error.message : 'Unknown error';
                this.LastError = errorMessage;
                this.QueryError.emit(error instanceof Error ? error : new Error(errorMessage));
                MJNotificationService.Instance.CreateSimpleNotification(
                    `Error running query: ${errorMessage}`,
                    'error',
                    5000
                );
            });
        } finally {
            this.runInZoneAndMarkForCheck(() => {
                this.IsLoading = false;
            });
        }
    }

    /**
     * Fetches the FULL result set for the current query, used by the grid's export flow so exports
     * aren't capped at the on-screen page (bug B3). Bound as an arrow property so it can be passed to
     * the grid's ExportDataProvider input without losing `this`. Loads up to {@link EXPORT_MAX_RECORDS}
     * (kept in lockstep with the entity-viewer's export cap) and warns — rather than silently
     * truncating — when the query returns more. Uses the provider-scoped RunQuery so it targets the
     * correct server in multi-provider setups. Falls back to the currently-loaded page on failure.
     */
    public FetchAllRowsForExport = async (): Promise<Record<string, unknown>[]> => {
        if (!this._queryId) {
            return this.QueryData;
        }
        try {
            // MaxRows caps the pull to protect the browser from an unbounded query; StartRow 0 = from
            // the top. This is a much larger window than the on-screen page, so export covers the set.
            const result = await this.RunQueryToUse.RunQuery({
                QueryID: this._queryId,
                Parameters: this.withoutServerSetParameters(this.withMappedParameters(this.SavedParams)) as Record<string, unknown>,
                MaxRows: QueryViewerComponent.EXPORT_MAX_RECORDS,
                StartRow: 0
            });
            if (result.Success) {
                if (result.TotalRowCount > QueryViewerComponent.EXPORT_MAX_RECORDS) {
                    MJNotificationService.Instance.CreateSimpleNotification(
                        `This export is limited to the first ${QueryViewerComponent.EXPORT_MAX_RECORDS.toLocaleString()} of ` +
                        `${result.TotalRowCount.toLocaleString()} rows. Refine the query to include the rest.`,
                        'warning',
                        6000
                    );
                }
                return result.Results || [];
            }
        } catch {
            // Fall through to the loaded page.
        }
        return this.QueryData;
    };

    // ========================================
    // Event Handlers
    // ========================================

    public OnParametersSubmit(params: QueryParameterValues): void {
        this.RunQuery(params);
    }

    public OnParamsPanelClose(): void {
        this.ShowParamsPanel = false;
        this.cdr.markForCheck();
    }

    public OnGridStateChange(event: QueryGridStateChangedEvent): void {
        this.saveGridState(event.state);
    }

    public OnEntityLinkClick(event: QueryEntityLinkClickEvent): void {
        this.EntityLinkClick.emit(event);
    }

    public OnRowDoubleClick(event: QueryRowClickEvent): void {
        this.RowDoubleClick.emit(event);
    }

    public OnSelectionChange(event: QuerySelectionChangedEvent): void {
        this.SelectionChange.emit(event);
    }

    public OnPageChange(event: PageChangeEvent): void {
        this.RunQuery(this.SavedParams, event.PageNumber);
    }

    public OnRefreshRequest(): void {
        if (this.HasRun) {
            this.RunQuery(this.SavedParams, this.CurrentPageNumber);
        } else if (this.QueryInfo?.QueryParameters?.length) {
            this.ShowParamsPanel = true;
            this.cdr.markForCheck();
        } else {
            this.RunQuery({});
        }
    }

    // ========================================
    // Public API
    // ========================================

    public OpenParametersPanel(): void {
        this.ShowParamsPanel = true;
        this.cdr.markForCheck();
    }

    public OpenInfoPanel(): void {
        this.ShowInfoPanel = true;
        this.cdr.markForCheck();
    }

    public CloseInfoPanel(): void {
        this.ShowInfoPanel = false;
        this.cdr.markForCheck();
    }

    public OnOpenQueryRecord(event: { queryId: string; queryName: string }): void {
        this.OpenQueryRecord.emit(event);
    }

    public OnCompositionTokenClick(event: CompositionTokenClickEvent): void {
        this.CompositionTokenClick.emit(event);
    }

    public Refresh(): void {
        this.OnRefreshRequest();
    }

    public get HasParameters(): boolean {
        return (this.QueryInfo?.QueryParameters?.length || 0) > 0;
    }

    // ========================================
    // Mapped and server-set parameters
    // ========================================

    /**
     * The values with the mapped ones over them. A mapped parameter whose value is null (mapped, but
     * nothing set it) is left out, so it never takes the user's saved value. Without mapped
     * parameters, the values themselves.
     */
    private withMappedParameters(params: QueryParameterValues): QueryParameterValues {
        if (!this._mappedParameters) return params;
        const result = { ...params, ...this._mappedParameters };
        for (const [name, value] of Object.entries(this._mappedParameters)) {
            if (value === null || value === undefined) delete result[name];
        }
        return result;
    }

    /**
     * The values to save as the user's: each mapped name keeps the value the user's set had for it
     * (or none), so a mapped value never reaches the shared last-used set.
     */
    private withoutMappedParameters(params: QueryParameterValues): QueryParameterValues {
        if (!this._mappedParameters) return params;
        const result = { ...params };
        for (const name of Object.keys(this._mappedParameters)) {
            if (name in this._savedParams) {
                result[name] = this._savedParams[name];
            } else {
                delete result[name];
            }
        }
        return result;
    }

    /** The values without the server-set parameters, which only the server may set (a client value is refused). */
    private withoutServerSetParameters(params: QueryParameterValues): QueryParameterValues {
        const serverSet = (this.QueryInfo?.QueryParameters ?? []).filter(p => p.IsServerSet && p.Name in params);
        if (serverSet.length === 0) return params;
        const result = { ...params };
        for (const param of serverSet) delete result[param.Name];
        return result;
    }

    private updateParameterFormValues(): void {
        this.ParameterFormValues = this.withMappedParameters(this._savedParams);
    }

    /**
     * Normalizes array-typed parameters. Handles the case where saved state
     * contains JSON fragment arrays (e.g. `['["A"', '"B"]']`) from the old
     * comma-split bug. Joins the fragments back into a string, detects JSON
     * array syntax, and parses cleanly.
     */
    private normalizeArrayParams(params: QueryParameterValues): QueryParameterValues {
        if (!this.QueryInfo?.QueryParameters?.length) return params;

        const result = { ...params };
        for (const paramDef of this.QueryInfo.QueryParameters) {
            if (paramDef.Type !== 'array' || !(paramDef.Name in result)) continue;

            const value = result[paramDef.Name];
            if (!Array.isArray(value) || value.length === 0) continue;

            // Check if the array looks like it was produced by naive comma-splitting
            // of a JSON array string (fragments contain brackets or quotes)
            const joined = value.join(', ');
            const trimmed = joined.trim();
            if (trimmed.startsWith('[')) {
                try {
                    const parsed = JSON.parse(trimmed);
                    if (Array.isArray(parsed)) {
                        result[paramDef.Name] = parsed.map((v: unknown) => String(v).trim()).filter((s: string) => s);
                        continue;
                    }
                } catch {
                    // Not valid JSON after joining — leave as-is
                }
            }
        }
        return result;
    }
}

/**
 * Resolves Angular's NgZone when constructed inside an injection context, returning null
 * when instantiated directly in stripped class-level unit tests (`new QueryViewerComponent(cdr)`).
 */
function tryInjectNgZone(): NgZone | null {
    try {
        return inject(NgZone, { optional: true });
    } catch {
        return null;
    }
}
