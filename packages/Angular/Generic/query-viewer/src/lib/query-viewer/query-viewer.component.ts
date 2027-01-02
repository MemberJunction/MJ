import type { MapGeoResolver } from '@memberjunction/display-core/dom';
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
    ViewChild,
    NgZone,
    Optional,
    inject
} from '@angular/core';
import { Subject } from 'rxjs';
import { IMetadataProvider, IRunQueryProvider, IsDateOnlySQLType, LogError, RunQueryOrderBy, RunQueryParams, RunQueryResult } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { UUIDsEqual } from '@memberjunction/global';
import { GeoDataEngine, MJQueryEntity, MJQueryEntityExtended, QueryEngine, UserInfoEngine } from '@memberjunction/core-entities';
import {
    NormalizeBuiltInViewTypeName,
    type DisplayRecord,
    type DrilldownTargetPanelConfig,
    type GridMasterDetailSlotConfig,
    type IDisplayConfiguration,
    type SortState,
} from '@memberjunction/display-core';
import { ViewTypeRegistryCore, type IMJDatasetSchema } from '@memberjunction/viewing-core';
import { SavedQueryDataSource } from '@memberjunction/viewing-core/datasources';
import {
    BuildRowKey,
    BUILTIN_DATA_VIEW_DESCRIPTORS,
    DataViewTypeRegistry,
    IsViewTypeEnabled,
    MJDataViewerComponent,
    type AfterViewTypeSwitchEventArgs,
    type BeforeViewTypeSwitchEventArgs,
    GetViewTypeConfigEntry,
    UpsertViewTypeConfigEntry,
    type DataViewerDataRequest,
    type DataViewerDrilldownNavigateEventArgs,
    type DataViewerRelatedRecordEventArgs,
    type DataViewerRowEventArgs,
    type DataViewerUniversalSortEventArgs,
    type ViewTypeRowLike,
} from '@memberjunction/ng-data-viewer';
import { ExcelAddinClient } from '@memberjunction/excel-addin';
import { ExportService, type ExportDialogConfig, type ExportDialogResult } from '@memberjunction/ng-export-service';
import type { ExportColumn, ExportData } from '@memberjunction/export-engine';
import { PageChangeEvent } from '@memberjunction/ng-pagination';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CompositionTokenClickEvent } from '@memberjunction/ng-code-editor';
import {
    BuildColumnsForResult,
    QueryGridColumnConfig,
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
import { CanOpenQueryInExcel, OPEN_QUERY_IN_EXCEL_TOOLTIP, ToExcelParameterValues } from '../query-data-grid/open-in-excel';
import type { RowDetailEntityLinkEvent } from '../query-row-detail/query-row-detail.component';
import {
    BuildQueryDatasetSchemaSafe,
    BuildQueryDisplayConfigFromLegacyGridState,
    CanPersistQueryDisplayToRecord,
    GetQueryDisplayStateKey,
    GetQueryViewTypeIdKey,
    IsAnalyticalQueryViewType,
    ParseQueryDisplayState,
    ResolveQueryInfo,
    ResolveQueryInitialViewType,
    ResolveQueryViewTypeIdForPersistence,
    SerializeQueryDisplayState,
    StripTransientUniversalSettings,
    ToQueryEntityLinkEvent,
    ToQueryRowClickEvent,
} from './query-display-state.helper';
import {
    ClampDrawerWidthPx,
    ComputeDrawerKeyboardWidthPx,
    DRAWER_RESIZE_FALLBACK_VIEWPORT_PX,
    DRAWER_RESIZE_MIN_WIDTH_PX,
    MaxDrawerWidthPx,
    ParseSavedDrawerWidthPx,
} from './drawer-resize.helper';

/**
 * L3A source-bound composite component wrapping `<mj-data-viewer>` + `SavedQueryDataSource`
 * for viewing and configuring stored queries across all 13 built-in View Types.
 *
 * Features:
 * - Persists `ViewTypeID` and canonical `DisplayState` (`IDisplayConfiguration`) directly to
 *   `MJ: Queries` when the user has Update permission (leaving `MJ: Queries.Configuration` untouched!),
 *   with automatic per-user fallback to `UserInfoEngine` for read-only users.
 * - Automatic parameter form display when query has parameters, with mapped-parameter support.
 * - Provider-scoped `QueryEngine` and `RunQueryToUse` (zero bare globals).
 * - Synchronous `MJCancellableEventArgs` propagation (`Before*`/`After*`).
 * - Clickable FK/PK entity links derived from `MJ: Query Fields` lineage.
 * - WCAG 2.1 AA region semantics, keyboard navigation, and polite live-region announcements.
 *
 * @example
 * ```html
 * <mj-query-viewer
 *   [Provider]="Provider"
 *   [QueryId]="selectedQueryId"
 *   [AutoRun]="true"
 *   (EntityLinkClick)="openRecord($event)">
 * </mj-query-viewer>
 * ```
 */
@Component({
  standalone: false,
    selector: 'mj-query-viewer',
    host: { 'data-mj-ui-layer': 'L3A', 'data-mj-ui-name': 'mj-query-viewer' },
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
    private static readonly EXPORT_MAX_RECORDS = 100000; // 100k row browser export safety ceiling matching entity-viewer

    /**
     * Safety cap for non-Grid analytical view types (Chart, Pivot, Gantt, Graph, Hierarchy, etc.)
     * so client-side aggregations see the full result set without unbounded browser memory use.
     */
    private static readonly ANALYTICAL_MAX_RECORDS = 10000; // 10k row ceiling for analytical views matching entity-viewer

    /** Debounce window coalescing rapid non-transient display config updates into a single per-user save. */
    private static readonly DISPLAY_STATE_PERSIST_DEBOUNCE_MS = 400; // 400ms debounce before persisting display config

    /** Ordered available and enabled view-type options exposed by the unified header switcher across Grid and L2A modalities. */
    public get ViewTypeOptions(): ReadonlyArray<{ Key: string; Label: string; Disabled?: boolean }> {
        const enabledIds = this.ActiveDisplayConfig?.enabledViewTypeIds;
        const options: Array<{ Key: string; Label: string; Disabled?: boolean }> = this.QuerySchema
            ? DataViewTypeRegistry.GetAvailableOptions(this.QuerySchema, {
                  Provider: this.ProviderToUse,
                  EnabledViewTypeIds: enabledIds,
                  ViewTypes: this.ViewTypes,
              }).map((opt) => ({ Key: opt.ViewTypeName, Label: opt.DisplayName }))
            : BUILTIN_DATA_VIEW_DESCRIPTORS.filter((desc) => {
                  const resolvedId = ResolveQueryViewTypeIdForPersistence(desc.ViewTypeName, this.ViewTypes);
                  return IsViewTypeEnabled(enabledIds, resolvedId, desc.ViewTypeName, desc.DriverClass, this.ViewTypes);
              }).map((desc) => ({ Key: desc.ViewTypeName, Label: desc.DisplayName }));

        const activeKey = this.NormalizedActiveViewType;
        if (!options.some((opt) => opt.Key === activeKey)) {
            const descriptor = BUILTIN_DATA_VIEW_DESCRIPTORS.find((desc) => desc.ViewTypeName === activeKey);
            options.unshift({
                Key: activeKey,
                Label: descriptor?.DisplayName ?? activeKey,
                Disabled: true,
            });
        }
        return options;
    }

    // ========================================
    // Inputs
    // ========================================

    private _queryId: string | null = null;
    /** The ID of the query to display. */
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

    private _viewTypeId: string | null = null;
    /** Optional explicit ViewType override (UUID, canonical Name, or DriverClass). */
    @Input()
    set ViewTypeID(value: string | null) {
        if (value === this._viewTypeId) return;
        this._viewTypeId = value;
        if (value && value.trim()) {
            this.ActiveViewType = ResolveQueryInitialViewType(
                this._queryInfo,
                value,
                this.savedViewTypeId,
                this.ViewTypes,
            );
            this.cdr.markForCheck();
        }
    }
    get ViewTypeID(): string | null {
        return this._viewTypeId;
    }

    private _displayConfigurationInput: IDisplayConfiguration | null = null;
    /** Optional explicit canonical `IDisplayConfiguration` override (e.g. from Dashboard/Embed host). */
    @Input()
    set DisplayConfiguration(value: IDisplayConfiguration | null) {
        this._displayConfigurationInput = value;
        this.ActiveDisplayConfig = value;
        this.cdr.markForCheck();
    }
    get DisplayConfiguration(): IDisplayConfiguration | null {
        return this._displayConfigurationInput ?? this.ActiveDisplayConfig;
    }

    /** Optional `MJ: View Types` metadata rows forwarded to `<mj-data-viewer>` for UUID matching. */
    @Input() ViewTypes: readonly ViewTypeRowLike[] | null = null;

    /** Whether to auto-run the query when all required params have saved values. */
    @Input() AutoRun: boolean = true;

    /** Selection mode for the grid. */
    @Input() SelectionMode: QueryGridSelectionMode = 'single';

    /** When true, suppresses the viewer'''s own top header bar (used when embedded inside an entity form). */
    @Input() HideHeader: boolean = false;

    /** Whether to show the `<mj-data-viewer>` toolbar. */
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

    /** Whether to show the 13-modality view-type switcher inside `<mj-data-viewer>`. */
    @Input() ShowViewSwitcher: boolean = true;

    /** Whether to show the universal search bar inside `<mj-data-viewer>`. */
    @Input() ShowSearchBar: boolean = true;

    /** Whether the user may switch view types. */
    @Input() AllowViewSwitch: boolean = true;

    /** Accessible label describing this query viewer region. */
    @Input() AriaLabel: string = 'Query viewer';

    /** Visual configuration for the grid (retained for backward compatibility). */
    @Input() VisualConfig: QueryGridVisualConfig = {};

    /** Whether to persist display state (`ViewTypeID` & `DisplayState`). */
    @Input() PersistState: boolean = true;

    /** Whether edits persist back to `MJ: Queries.ViewTypeID`/`DisplayState` when user has Update permission. */
    @Input() PersistQueryRecord: boolean = true;

    /** Whether to persist parameter values. */
    @Input() PersistParameters: boolean = true;

    /**
     * Number of rows per page for server-side paging in Grid view.
     * Set to 0 to disable paging and load all rows at once.
     */
    @Input() PageSize: number = 100;

    /**
     * Parameter values the host sets (a dashboard part's input mappings). They override the user's
     * saved values, are never saved back into the user's last-used set (`QueryViewer_<id>_LastParams`,
     * which every page showing the query shares), and show read-only in the parameter form. A change
     * reruns a query that has run; before the first run, the query's own load uses them.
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

    /** Fired when an entity link is clicked in the viewer. */
    @Output() EntityLinkClick = new EventEmitter<QueryEntityLinkClickEvent>();

    /** Fired when a row is double-clicked / opened. */
    @Output() RowDoubleClick = new EventEmitter<QueryRowClickEvent>();

    /** Fired when selection changes. */
    @Output() SelectionChange = new EventEmitter<QuerySelectionChangedEvent>();

    /** Fired when query execution starts. */
    @Output() QueryStart = new EventEmitter<void>();

    /** Fired when query execution completes. */
    @Output() QueryComplete = new EventEmitter<RunQueryResult>();

    /** Fired when query execution fails. */
    @Output() QueryError = new EventEmitter<Error>();

    /** Fired when user wants to open the full query record. */
    @Output() OpenQueryRecord = new EventEmitter<{ queryId: string; queryName: string }>();

    /** L3A-canonical alias fired when the user requests opening the full `MJ: Queries` entity form. */
    @Output() OpenRecordRequested = new EventEmitter<{ queryId: string; queryName: string }>();

    /** Fired when a composition token ({{query:"..."}}) is clicked in the SQL info panel. */
    @Output() CompositionTokenClick = new EventEmitter<CompositionTokenClickEvent>();

    /** Fired when active `ViewTypeID` changes and is ready to be persisted. */
    @Output() ViewTypeIDChange = new EventEmitter<string>();

    /** Fired when canonical `IDisplayConfiguration` changes. */
    @Output() DisplayConfigurationChange = new EventEmitter<IDisplayConfiguration>();

    /** Cancelable event fired synchronously before switching view types. */
    @Output() BeforeViewTypeSwitch = new EventEmitter<BeforeViewTypeSwitchEventArgs>();

    /** Event fired after switching view types completes. */
    @Output() AfterViewTypeSwitch = new EventEmitter<AfterViewTypeSwitchEventArgs>();

    /** Cancelable row-selection events forwarded from `<mj-data-viewer>`. */
    @Output() BeforeRowSelect = new EventEmitter<DataViewerRowEventArgs>();
    @Output() AfterRowSelect = new EventEmitter<DataViewerRowEventArgs>();

    /** Cancelable row-open events forwarded from `<mj-data-viewer>`. */
    @Output() BeforeRowOpen = new EventEmitter<DataViewerRowEventArgs>();
    @Output() AfterRowOpen = new EventEmitter<DataViewerRowEventArgs>();

    /** Fired when a nested detail panel or target-bound drilldown requests opening a target View or Query in a full tab. */
    @Output() DrilldownNavigateRequested = new EventEmitter<DataViewerDrilldownNavigateEventArgs>();

    // ========================================
    // View Children
    // ========================================

    private static _nextExcelMenuInstanceId = 0;

    @ViewChild(MJDataViewerComponent) DataViewer?: MJDataViewerComponent;
    @ViewChild('viewTypeSelect') private viewTypeSelectRef?: ElementRef<HTMLSelectElement>;
    @ViewChild('excelMenuTrigger') private excelMenuTriggerRef?: ElementRef<HTMLButtonElement>;

    // ========================================
    // Internal State
    // ========================================

    private _queryInfo: MJQueryEntityExtended | null = null;
    public get QueryInfo(): MJQueryEntityExtended | null {
        return this._queryInfo;
    }
    public set QueryInfo(value: MJQueryEntityExtended | null) {
        this._queryInfo = value;
        this.rebuildQueryDataSource();
    }

    public QuerySchema: IMJDatasetSchema | null = null;
    public QueryDataSource: SavedQueryDataSource | null = null;
    public ActiveDisplayConfig: IDisplayConfiguration | null = null;
    public ActiveViewType: string = 'Grid';
    public QueryData: Record<string, unknown>[] = [];
    /** Multi-provider geographic boundary resolver wired to `GeoDataEngine.Instance` for Map choropleth polygons. */
    public readonly MapGeoResolver: MapGeoResolver = {
        get Loaded(): boolean {
            return GeoDataEngine.Instance.Loaded;
        },
        EnsureLoaded: (): Promise<void> =>
            GeoDataEngine.Instance.Config(false, undefined, this.Provider ?? undefined),
        ResolvePointToLocation: (lat: number, lng: number) =>
            GeoDataEngine.Instance.ResolvePointToLocation(lat, lng),
    };

    public get DisplayRows(): DisplayRecord[] {
        return this.QueryData as DisplayRecord[];
    }
    public SelectedKeys: string[] = [];
    public IsLoading: boolean = false;
    public IsSavingView: boolean = false;
    public ShowParamsPanel: boolean = false;
    /** Per-user `UserInfoEngine` setting key storing preferred Display & Drill-Downs drawer width. */
    public static readonly DISPLAY_DRAWER_WIDTH_SETTING_KEY = 'MJ.Queries.DisplayDrawerWidthPx';
    /** Default pixel width of the 2-tab Display & Drill-Downs slide-over drawer. */
    public static readonly DEFAULT_DISPLAY_DRAWER_WIDTH_PX = 520; // Comfortable 2-column property sheet width before user resize

    public ShowDisplayConfigDrawer: boolean = false;
    public DisplayConfigDrawerTab: 'display' | 'drilldowns' = 'display';
    public DisplayDrawerWidthPx: number = QueryViewerComponent.DEFAULT_DISPLAY_DRAWER_WIDTH_PX;
    public IsResizingDisplayDrawer: boolean = false;
    @ViewChild('displayConfigDrawer') private displayConfigDrawerRef?: ElementRef<HTMLElement>;
    private previousDrawerTriggerEl: HTMLElement | null = null;
    private readonly boundOnDisplayDrawerResizeMove = (event: MouseEvent): void => this.onDisplayDrawerResizeMove(event);
    private readonly boundOnDisplayDrawerResizeEnd = (): void => this.onDisplayDrawerResizeEnd();
    public ShowInfoPanel: boolean = false;
    public ShowExportDialog: boolean = false;
    public ExportDialogConfig: ExportDialogConfig | null = null;
    public IsPreparingExport: boolean = false;
    public ShowExcelMenu: boolean = false;
    public IsOpeningInExcel: boolean = false;
    public readonly ExcelMenuId = `mj-qv-excel-menu-${++QueryViewerComponent._nextExcelMenuInstanceId}`;
    public readonly OpenInExcelTooltip = OPEN_QUERY_IN_EXCEL_TOOLTIP;
    public ShowRowDetailPanel: boolean = false;
    public RowDetailData: Record<string, unknown> | null = null;
    public RowDetailIndex: number = 0;
    public RowDetailColumns: QueryGridColumnConfig[] = [];
    private _excelAddinEnabled: boolean = false;
    public HasRun: boolean = false;
    public LastError: string | null = null;
    public ExecutionTimeMs: number | null = null;
    public LiveAnnouncement: string = '';

    public SavedGridState: QueryGridState | null = null;

    /** The user's own parameter values: loaded from and saved to their last-used set. */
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

    /** The parameter values the rows on screen were produced with. */
    public LastRunParameters: QueryParameterValues | null = null;

    /** The names of the mapped parameters, which the parameter form shows read-only. */
    public ReadOnlyParameters: string[] = [];

    /** Paging state */
    public QueryTotalRowCount: number = 0;
    public CurrentPageNumber: number = 1;

    private savedViewTypeId: string | null = null;
    private runSeq = 0;
    private readonly capturedResultByRows = new WeakMap<readonly unknown[], RunQueryResult>();
    private lastPersistedDisplayJson: string | null = null;
    private persistDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    private recordSaveChain: Promise<boolean> = Promise.resolve(true);
    private lastCoalescedRecordSaveResult = true;
    private pendingRecordSave: { queryId: string; viewTypeId: string; serialized: string | null } | null = null;
    private destroy$ = new Subject<void>();
    private destroyed = false;
    private static readonly DETAIL_ROW_HEIGHT_SETTING_PREFIX = 'MJ.Grid.DetailRowHeight.Query.';
    private userInfoEngine = UserInfoEngine.Instance;
    /** User-preferred expanded detail row height in pixels for the active query (null = auto-fit). */
    public PreferredDetailRowHeightPx: number | null = null;
    private readonly ngZone: NgZone | null;
    private readonly exportService: ExportService | null;

    constructor(
        private cdr: ChangeDetectorRef,
        @Optional() ngZone?: NgZone,
        @Optional() exportService?: ExportService,
    ) {
        super();
        this.ngZone = ngZone ?? tryInjectNgZone();
        this.exportService = exportService ?? tryInjectExportService();
    }

    ngOnInit(): void {
        this.loadSavedDisplayDrawerWidth();
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        this.clearPersistDebounce();
        this.detachDisplayDrawerResizeListeners();
        document.removeEventListener('click', this.handleExcelMenuOutsideClick);
        this.destroy$.next();
        this.destroy$.complete();
    }

    private clearPersistDebounce(): void {
        if (this.persistDebounceTimer !== null) {
            clearTimeout(this.persistDebounceTimer);
            this.persistDebounceTimer = null;
        }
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

    private rebuildQueryDataSource(): void {
        const info = this._queryInfo;
        if (!info) {
            this.QuerySchema = null;
            this.QueryDataSource = null;
            this.RowDetailColumns = [];
            return;
        }
        void this.resolveExcelAddinAvailability();
        const provider = this.Provider ?? null;
        const user = provider?.CurrentUser ?? null;
        const cfg = this._displayConfigurationInput ?? ParseQueryDisplayState(info.DisplayState);
        this.ActiveDisplayConfig = cfg;
        this.QuerySchema = BuildQueryDatasetSchemaSafe(info, provider, user, this.QueryData);
        const queryInfoMeta = ResolveQueryInfo(info, provider);
        if (this.QuerySchema && queryInfoMeta) {
            try {
                this.QueryDataSource = new SavedQueryDataSource({
                    Query: queryInfoMeta,
                    Provider: (provider as (IMetadataProvider & Partial<IRunQueryProvider>) | null) ?? undefined,
                    User: user ?? undefined,
                    DisplayConfiguration: cfg,
                    OnSaveDisplayConfiguration: (nextCfg) => this.persistDisplayState(this.ActiveViewType, nextCfg, true),
                    RunQueryRunner: (params) => this.executeRunQueryWithCapture(params),
                });
            } catch {
                this.QueryDataSource = null;
            }
        } else {
            this.QueryDataSource = null;
        }
    }

    private async executeRunQueryWithCapture(params: RunQueryParams): Promise<RunQueryResult> {
        const result = await this.RunQueryToUse.RunQuery(params);
        if (Array.isArray(result.Results)) {
            this.capturedResultByRows.set(result.Results, result);
        }
        return result;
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
        this.clearPersistDebounce();
        this.lastPersistedDisplayJson = null;
        this.pendingRecordSave = null;
        this.lastCoalescedRecordSaveResult = true;
        this._queryInfo = null;
        this.QuerySchema = null;
        this.QueryDataSource = null;
        this.runSeq += 1;
        this.IsLoading = false;
        this.ActiveDisplayConfig = this._displayConfigurationInput;
        this.ActiveViewType = 'Grid';
        this.savedViewTypeId = null;
        this.QueryData = [];
        this.SelectedKeys = [];
        this.LastRunParameters = null;
        this.HasRun = false;
        this.LastError = null;
        this.ExecutionTimeMs = null;
        this.SavedGridState = null;
        this.SavedParams = {};
        this.ShowParamsPanel = false;
        this.QueryTotalRowCount = 0;
        this.CurrentPageNumber = 1;
        this.lastExecutedSortKey = '';
        this.cdr.markForCheck();

        if (!this._queryId) {
            return;
        }

        const queryId = this._queryId;
        let awaitedEngine = Boolean(this.Provider);
        const sequence = this.runSeq;
        const isCurrent = (): boolean => !this.destroyed && sequence === this.runSeq && UUIDsEqual(queryId, this._queryId);
        try {
            const engine = this.Provider ? await this.loadProviderQueryEngine(this.Provider) : QueryEngine.Instance;
            if (!isCurrent()) return;
            let foundQuery = engine.Queries.find(q => UUIDsEqual(q.ID, queryId)) || null;
            if (!foundQuery) {
                awaitedEngine = true;
                foundQuery = await this.findQueryAfterReload(engine, queryId);
                if (!isCurrent()) return;
            }
            if (!foundQuery) {
                throw new Error(`Query with ID ${queryId} not found`);
            }
            if (awaitedEngine) {
                this.runInZoneAndMarkForCheck(() => { this.QueryInfo = foundQuery; });
            } else {
                this.QueryInfo = foundQuery;
            }
        } catch (error) {
            if (!isCurrent()) return;
            const failure = error instanceof Error ? error : new Error('Failed to load query metadata.');
            this.runInZoneAndMarkForCheck(() => {
                this.LastError = failure.message;
                this.QueryError.emit(failure);
            });
            return;
        }

        if (!this.QueryInfo) return;
        await this.ensureViewTypesLoaded();
        if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) {
            return;
        }

        await this.loadSavedState(queryId);
        if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) {
            return;
        }

        this.ActiveViewType = ResolveQueryInitialViewType(
            this.QueryInfo,
            this._viewTypeId,
            this.savedViewTypeId,
            this.ViewTypes,
        );
        this.cdr.markForCheck();

        const hasParams = this.QueryInfo.QueryParameters && this.QueryInfo.QueryParameters.length > 0;
        if (hasParams) {
            const canAutoRun = this.AutoRun && this.canAutoRunWithSavedParams();
            if (canAutoRun) {
                await this.RunQuery(this.SavedParams);
            } else {
                this.runInZoneAndMarkForCheck(() => {
                    this.ShowParamsPanel = true;
                });
            }
        } else {
            await this.RunQuery({});
        }

        this.runInZoneAndMarkForCheck(() => {
            // Ensure OnPush view reflects final post-await query load state
        });
    }

    /**
     * Loads `MJ: View Types` metadata via `ViewTypeRegistryCore` when no caller supplied `[ViewTypes]`,
     * ensuring UUID `ViewTypeID` values resolve properly even before `<mj-data-viewer>` mounts.
     */
    private async ensureViewTypesLoaded(): Promise<void> {
        if (this.ViewTypes?.length || ViewTypeRegistryCore.Instance.ViewTypes?.length) {
            return;
        }
        const provider = this.ProviderToUse;
        if (!provider) {
            return;
        }
        try {
            await ViewTypeRegistryCore.Instance.Config(false, provider.CurrentUser, provider);
        } catch {
            // Optional when ViewType metadata is unavailable (e.g. isolated unit tests with minimal provider stubs).
        }
    }

    private canAutoRunWithSavedParams(): boolean {
        if (!this.QueryInfo) return false;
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
    // State Persistence (`MJ: Queries.ViewTypeID` & `DisplayState` — NEVER `Configuration`!)
    // ========================================

    private async loadSavedState(queryId: string): Promise<void> {
        if (!queryId) return;

        try {
            const recordDisplayConfig = ParseQueryDisplayState(this._queryInfo?.DisplayState);
            let parsedGridState: QueryGridState | null = null;
            let resolvedViewTypeId: string | null = null;
            let resolvedConfig: IDisplayConfiguration | null = null;
            let shouldUpdateConfig = false;
            let parsedParams: QueryParameterValues | null = null;

            if (this.PersistState) {
                const detailHeightSetting = await this.getUserSetting(this.BuildDetailRowHeightSettingKey(queryId));
                if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) return;
                const parsedDetailHeight = detailHeightSetting ? Number(detailHeightSetting.trim()) : NaN;
                this.PreferredDetailRowHeightPx = Number.isFinite(parsedDetailHeight) && parsedDetailHeight > 0 ? Math.round(parsedDetailHeight) : null;

                const gridStateSetting = await this.getUserSetting(GetQueryGridStateKey(queryId));
                if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) return;
                if (gridStateSetting) {
                    try {
                        parsedGridState = JSON.parse(gridStateSetting) as QueryGridState;
                    } catch (err) {
                        console.warn('Error parsing saved query grid state:', err);
                    }
                }

                const userDisplaySetting = await this.getUserSetting(GetQueryDisplayStateKey(queryId));
                if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) return;
                const userDisplayConfig = ParseQueryDisplayState(userDisplaySetting);

                const userViewTypeId = await this.getUserSetting(GetQueryViewTypeIdKey(queryId));
                if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) return;
                resolvedViewTypeId = userViewTypeId?.trim() || null;

                resolvedConfig =
                    this._displayConfigurationInput ??
                    userDisplayConfig ??
                    recordDisplayConfig ??
                    BuildQueryDisplayConfigFromLegacyGridState(parsedGridState);
                shouldUpdateConfig = true;
            } else if (!this._displayConfigurationInput && recordDisplayConfig) {
                resolvedConfig = recordDisplayConfig;
                shouldUpdateConfig = true;
            }

            if (this.PersistParameters) {
                const paramsSetting = await this.getUserSetting(GetQueryParamsKey(queryId));
                if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) return;
                if (paramsSetting) {
                    try {
                        parsedParams = JSON.parse(paramsSetting) as QueryParameterValues;
                    } catch (err) {
                        console.warn('Error parsing saved query parameters:', err);
                    }
                }
            }

            if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) return;

            this.runInZoneAndMarkForCheck(() => {
                if (parsedGridState) {
                    this.SavedGridState = parsedGridState;
                }
                if (this.PersistState) {
                    this.savedViewTypeId = resolvedViewTypeId;
                }
                if (shouldUpdateConfig) {
                    this.ActiveDisplayConfig = resolvedConfig;
                    this.lastPersistedDisplayJson = SerializeQueryDisplayState(StripTransientUniversalSettings(resolvedConfig));
                }
                if (parsedParams) {
                    this.SavedParams = parsedParams;
                }
            });
        } catch (error) {
            console.warn('Error loading saved query state:', error);
        }
    }

    /**
     * Persists `ViewTypeID` and canonical `DisplayState` (`IDisplayConfiguration`), stripping
     * transient `searchText`/`clientFilter` so shared queries never open pre-filtered for others.
     *
     * The shared `MJ: Queries` record is written ONLY when `saveToRecord` is true (explicit
     * `SaveDisplayState()` or `SavedQueryDataSource.SaveDisplayConfiguration`), serialized so
     * concurrent saves never complete out of order (latest wins). `MJ: Queries.Configuration`
     * is NEVER touched. Implicit state changes persist only to per-user `UserInfoEngine` settings.
     */
    private async persistDisplayState(
        viewTypeKey: string,
        displayConfig: IDisplayConfiguration | null,
        saveToRecord: boolean = false,
    ): Promise<boolean> {
        const queryId = this._queryId;
        const queryInfo = this._queryInfo;
        if (!queryId || !this.PersistState) {
            return false;
        }
        await this.ensureViewTypesLoaded();
        if (this.destroyed || !UUIDsEqual(queryId, this._queryId) || queryInfo !== this._queryInfo) {
            return false;
        }
        const resolvedViewTypeId = ResolveQueryViewTypeIdForPersistence(viewTypeKey, this.ViewTypes);
        const persistableConfig = StripTransientUniversalSettings(displayConfig);
        const serialized = SerializeQueryDisplayState(persistableConfig);

        if (saveToRecord) {
            const provider = this.ProviderToUse;
            const canSaveRecord =
                this.PersistQueryRecord &&
                CanPersistQueryDisplayToRecord(queryInfo, provider?.CurrentUser ?? null, provider);

            if (canSaveRecord && queryInfo) {
                const ok = await this.enqueueQueryRecordSave(queryId, resolvedViewTypeId, serialized);
                if (!ok) {
                    return false;
                }
                if (UUIDsEqual(queryId, this._queryId) && queryInfo === this._queryInfo) {
                    queryInfo.ViewTypeID = resolvedViewTypeId || null;
                    queryInfo.DisplayState = serialized;
                    this.lastPersistedDisplayJson = serialized;
                }
                const perUserSaved = await this.persistPerUserDisplayState(queryId, resolvedViewTypeId, serialized, true);
                if (!perUserSaved) {
                    console.warn(`QueryViewer: shared record saved for ${queryId}, but per-user display settings cache did not persist.`);
                }
                return true;
            }
        }

        this.lastPersistedDisplayJson = serialized;
        return this.persistPerUserDisplayState(queryId, resolvedViewTypeId, serialized);
    }

    private async persistPerUserDisplayState(
        queryId: string,
        resolvedViewTypeId: string,
        serialized: string | null,
        clearIfNull: boolean = false,
    ): Promise<boolean> {
        try {
            let allSaved = true;
            if (resolvedViewTypeId) {
                const savedType = await this.setUserSetting(GetQueryViewTypeIdKey(queryId), resolvedViewTypeId);
                allSaved = allSaved && savedType;
            }
            if (serialized) {
                const savedState = await this.setUserSetting(GetQueryDisplayStateKey(queryId), serialized);
                allSaved = allSaved && savedState;
            } else if (clearIfNull) {
                const clearedState = await this.setUserSetting(GetQueryDisplayStateKey(queryId), '');
                allSaved = allSaved && clearedState;
            }
            return allSaved;
        } catch (error) {
            console.warn('Error saving per-user query display state:', error);
            return false;
        }
    }

    /**
     * Serializes writes to `MJ: Queries` with latest-wins coalescing so rapid explicit saves
     * never complete out of order.
     */
    private enqueueQueryRecordSave(
        queryId: string,
        viewTypeId: string,
        serializedDisplayState: string | null,
    ): Promise<boolean> {
        this.pendingRecordSave = { queryId, viewTypeId, serialized: serializedDisplayState };
        this.recordSaveChain = this.recordSaveChain
            .catch(() => false)
            .then(async () => {
                const next = this.pendingRecordSave;
                if (!next) {
                    return this.lastCoalescedRecordSaveResult;
                }
                this.pendingRecordSave = null;
                try {
                    const result = await this.saveQueryRecordDisplayMetadata(next.queryId, next.viewTypeId, next.serialized);
                    this.lastCoalescedRecordSaveResult = result;
                    return result;
                } catch (error) {
                    LogError(`QueryViewer: unexpected error saving query display state: ${error instanceof Error ? error.message : String(error)}`);
                    this.lastCoalescedRecordSaveResult = false;
                    return false;
                }
            });
        return this.recordSaveChain;
    }

    /** Schedules a debounced per-user display-config save, skipping transient-only changes. */
    private schedulePerUserDisplayStateSave(config: IDisplayConfiguration): void {
        if (!this._queryId || !this.PersistState) {
            return;
        }
        const stripped = StripTransientUniversalSettings(config);
        const serialized = SerializeQueryDisplayState(stripped);
        const normalizedNext = serialized ?? '{}';
        const normalizedLast = this.lastPersistedDisplayJson ?? '{}';
        if (normalizedNext === normalizedLast) {
            return;
        }
        this.clearPersistDebounce();
        const queryId = this._queryId;
        const viewTypeKey = this.ActiveViewType;
        this.persistDebounceTimer = setTimeout(() => {
            this.persistDebounceTimer = null;
            if (this.destroyed || !UUIDsEqual(queryId, this._queryId)) {
                return;
            }
            this.lastPersistedDisplayJson = serialized;
            const resolvedViewTypeId = ResolveQueryViewTypeIdForPersistence(viewTypeKey, this.ViewTypes);
            void this.persistPerUserDisplayState(queryId, resolvedViewTypeId, serialized);
        }, QueryViewerComponent.DISPLAY_STATE_PERSIST_DEBOUNCE_MS);
    }

    private async saveQueryRecordDisplayMetadata(
        queryId: string,
        viewTypeId: string,
        serializedDisplayState: string | null,
    ): Promise<boolean> {
        const provider = this.ProviderToUse;
        if (!provider || typeof provider.GetEntityObject !== 'function') {
            return false;
        }
        const entity = await provider.GetEntityObject<MJQueryEntity>('MJ: Queries', provider.CurrentUser);
        const loaded = await entity.Load(queryId);
        if (!loaded) {
            LogError(`QueryViewer: failed to load query ${queryId}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            return false;
        }
        // Strictly update display metadata ONLY — NEVER touch entity.Configuration!
        entity.ViewTypeID = viewTypeId || null;
        entity.DisplayState = serializedDisplayState;
        const saved = await entity.Save();
        if (!saved) {
            LogError(`QueryViewer: failed to persist query display state: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            return false;
        }
        return true;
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

    private async setUserSetting(key: string, value: string): Promise<boolean> {
        const result = await this.userInfoEngine.SetSetting(key, value);
        return result !== false;
    }

    // ========================================
    // Query Execution (via SavedQueryDataSource / RunQueryToUse)
    // ========================================

    public async RunQuery(params: QueryParameterValues, pageNumber: number = 1): Promise<void> {
        if (!this.QueryInfo || !this._queryId) return;

        const normalizedParams = this.normalizeArrayParams(this.withMappedParameters(params));

        const seq = ++this.runSeq;
        const queryId = this._queryId;
        const isCurrentRun = (): boolean => !this.destroyed && seq === this.runSeq && UUIDsEqual(queryId, this._queryId);

        this.IsLoading = true;
        this.LastError = null;
        this.QueryStart.emit();
        this.cdr.markForCheck();

        // Fire-and-forget so server query execution starts immediately without blocking on User Settings I/O.
        this.SavedParams = this.withoutMappedParameters(normalizedParams);
        void this.saveParameters(this.SavedParams).catch((error: unknown) => {
            console.warn('Error saving parameters:', error);
        });

        const startTime = performance.now();

        try {
            const activeSort = this.getActiveSort();
            const orderBy = this.buildRunQueryOrderBy(activeSort);
            const runValues = this.withoutServerSetParameters(normalizedParams);
            const runParams: RunQueryParams = {
                QueryID: queryId,
                Parameters: runValues as Record<string, unknown>,
                ...(orderBy ? { OrderBy: orderBy } : {}),
            };

            const loadAnalyticalFullSet = IsAnalyticalQueryViewType(this.ActiveViewType);
            if (loadAnalyticalFullSet) {
                runParams.MaxRows = QueryViewerComponent.ANALYTICAL_MAX_RECORDS;
                runParams.StartRow = 0;
            } else if (this.PageSize > 0) {
                runParams.MaxRows = this.PageSize;
                runParams.StartRow = (pageNumber - 1) * this.PageSize;
            }

            this.lastExecutedSortKey = this.sortKeyOf(activeSort);

            const executeQueryOnce = async (
                sortToApply: readonly SortState[],
                orderByToApply: RunQueryOrderBy[] | undefined,
            ): Promise<{ result: RunQueryResult; loadedSchema: IMJDatasetSchema | null }> => {
                const attemptRunParams: RunQueryParams = {
                    QueryID: queryId,
                    Parameters: runValues as Record<string, unknown>,
                    ...(orderByToApply ? { OrderBy: orderByToApply } : {}),
                    ...(runParams.MaxRows !== undefined ? { MaxRows: runParams.MaxRows } : {}),
                    ...(runParams.StartRow !== undefined ? { StartRow: runParams.StartRow } : {}),
                };
                if (this.QueryDataSource) {
                    const dsResult = await this.QueryDataSource.Load({
                        Parameters: runValues as Record<string, unknown>,
                        ...(runParams.MaxRows !== undefined ? { MaxRows: runParams.MaxRows } : {}),
                        ...(runParams.StartRow !== undefined ? { StartRow: runParams.StartRow } : {}),
                        ...(sortToApply.length > 0 ? { Sort: sortToApply } : {}),
                    });
                    const mapped = this.capturedResultByRows.get(dsResult.Rows) ?? ({
                        Success: dsResult.Success,
                        Results: dsResult.Rows,
                        TotalRowCount: dsResult.TotalRowCount,
                        RowCount: dsResult.RowCount,
                        ErrorMessage: dsResult.ErrorMessage ?? '',
                        ExecutionTime: dsResult.ExecutionTimeMs ?? 0,
                        CacheHit: dsResult.CacheHit ?? false,
                        PageNumber: pageNumber,
                    } as unknown as RunQueryResult);
                    return { result: mapped, loadedSchema: dsResult.Success ? dsResult.Schema : null };
                }
                const directResult = await this.RunQueryToUse.RunQuery(attemptRunParams);
                return { result: directResult, loadedSchema: null };
            };

            let { result, loadedSchema } = await executeQueryOnce(activeSort, orderBy);
            if (!isCurrentRun()) return;

            // If a saved or clicked sort is refused by the server (e.g., query returns duplicate
            // column names or a previously saved sort column was renamed), clear the refused sort
            // and retry once unsorted so the query still opens cleanly instead of getting stuck.
            if (!result.Success && orderBy && orderBy.length > 0 && this.isOrderByRefusalError(result.ErrorMessage)) {
                this.clearActiveSortAndPersist();
                this.lastExecutedSortKey = '';
                MJNotificationService.Instance?.CreateSimpleNotification(
                    'Saved sort could not be applied to this query and was cleared.',
                    'warning',
                    5000,
                );
                const retry = await executeQueryOnce([], undefined);
                if (!isCurrentRun()) return;
                result = retry.result;
                loadedSchema = retry.loadedSchema;
            }

            if (!isCurrentRun()) return;
            if (loadedSchema) {
                this.QuerySchema = loadedSchema;
            }

            this.runInZoneAndMarkForCheck(() => {
                this.ExecutionTimeMs = Math.round(performance.now() - startTime);

                if (result.Success) {
                    this.QueryData = result.Results || [];
                    this.RowDetailColumns = this.QueryData.length > 0
                        ? BuildColumnsForResult(this.QueryData, this.QueryInfo?.QueryFields ?? [], this.ProviderToUse)
                        : [];
                    this.LastRunParameters = runValues;
                    this.HasRun = true;
                    this.ShowParamsPanel = false;
                    this.QueryTotalRowCount = result.TotalRowCount;
                    this.CurrentPageNumber = result.PageNumber ?? pageNumber;
                    if (!this.QuerySchema) {
                        this.QuerySchema = BuildQueryDatasetSchemaSafe(
                            this.QueryInfo,
                            this.Provider,
                            this.Provider?.CurrentUser ?? null,
                            this.QueryData,
                        );
                    }
                    this.LiveAnnouncement = `Loaded ${this.QueryData.length} of ${this.QueryTotalRowCount} rows.`;
                    this.QueryComplete.emit(result);
                } else {
                    this.LastError = result.ErrorMessage || 'Query execution failed';
                    this.LiveAnnouncement = `Query error: ${this.LastError}`;
                    this.QueryError.emit(new Error(this.LastError));
                    MJNotificationService.Instance?.CreateSimpleNotification(
                        this.LastError,
                        'error',
                        5000
                    );
                }
            });
        } catch (error) {
            if (!isCurrentRun()) return;
            this.runInZoneAndMarkForCheck(() => {
                this.ExecutionTimeMs = Math.round(performance.now() - startTime);
                const errorMessage = error instanceof Error ? error.message : 'Unknown error';
                this.LastError = errorMessage;
                this.LiveAnnouncement = `Query error: ${errorMessage}`;
                this.QueryError.emit(error instanceof Error ? error : new Error(errorMessage));
                MJNotificationService.Instance?.CreateSimpleNotification(
                    `Error running query: ${errorMessage}`,
                    'error',
                    5000
                );
            });
        } finally {
            if (seq === this.runSeq) {
                if (this.destroyed) {
                    this.IsLoading = false;
                } else {
                    this.runInZoneAndMarkForCheck(() => {
                        this.IsLoading = false;
                    });
                }
            }
        }
    }

    /**
     * Fetches the FULL result set for the current query, used by exports so exports
     * aren't capped at the on-screen page. Uses the provider-scoped RunQueryToUse.
     */
    public FetchAllRowsForExport = async (): Promise<Record<string, unknown>[]> => {
        if (!this._queryId) {
            return this.QueryData;
        }
        try {
            const orderBy = this.buildRunQueryOrderBy(this.getActiveSort());
            const result = await this.RunQueryToUse.RunQuery({
                QueryID: this._queryId,
                Parameters: this.withoutServerSetParameters(this.withMappedParameters(this.SavedParams)) as Record<string, unknown>,
                MaxRows: QueryViewerComponent.EXPORT_MAX_RECORDS,
                StartRow: 0,
                ...(orderBy ? { OrderBy: orderBy } : {}),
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
    // `<mj-data-viewer>` Event Bridges
    // ========================================

    public OnDataViewerBeforeViewTypeSwitch(args: BeforeViewTypeSwitchEventArgs): void {
        this.BeforeViewTypeSwitch.emit(args);
    }

    public OnDataViewerAfterViewTypeSwitch(args: AfterViewTypeSwitchEventArgs): void {
        const previousWasAnalytical = IsAnalyticalQueryViewType(args.FromViewType);
        const nextIsAnalytical = IsAnalyticalQueryViewType(args.ToViewType);
        this.ActiveViewType = args.ToViewType;
        const resolvedId = ResolveQueryViewTypeIdForPersistence(args.ToViewType, this.ViewTypes);
        this.ViewTypeIDChange.emit(resolvedId);
        this.AfterViewTypeSwitch.emit(args);
        this.LiveAnnouncement = `Switched query view to ${args.ToViewType}.`;

        if (this.PersistState) {
            void this.persistDisplayState(args.ToViewType, this.ActiveDisplayConfig, false);
        }

        // Re-fetch when moving between paged Grid and full-set analytical views
        if (this.HasRun && this.PageSize > 0 && previousWasAnalytical !== nextIsAnalytical) {
            void this.RunQuery(this.SavedParams, 1);
        }
    }

    public OnDataViewerDisplayConfigurationChange(config: IDisplayConfiguration): void {
        this.ActiveDisplayConfig = config;
        this.DisplayConfigurationChange.emit(config);
        this.schedulePerUserDisplayStateSave(config);
    }

    /** Builds the normalized `UserInfoEngine` setting key for per-query Master-Detail row height. */
    public BuildDetailRowHeightSettingKey(queryId: string): string {
        const normalized = queryId.trim().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
        return `${QueryViewerComponent.DETAIL_ROW_HEIGHT_SETTING_PREFIX}${normalized || 'Default'}`;
    }

    /** Persists or clears the user's chosen Master-Detail row height per query via `UserInfoEngine.Instance`. */
    public OnDataViewerDetailRowHeightChanged(heightPx: number | null): void {
        const normalized = typeof heightPx === 'number' && Number.isFinite(heightPx) && heightPx > 0 ? Math.round(heightPx) : null;
        this.PreferredDetailRowHeightPx = normalized;
        if (!this._queryId || !this.PersistState) {
            return;
        }
        const key = this.BuildDetailRowHeightSettingKey(this._queryId);
        if (normalized !== null) {
            void this.setUserSetting(key, String(normalized)).catch(() => undefined);
        } else if (typeof this.userInfoEngine.DeleteSetting === 'function') {
            void this.userInfoEngine.DeleteSetting(key).catch(() => undefined);
        } else {
            void this.setUserSetting(key, '').catch(() => undefined);
        }
    }

    private static readonly DRILLDOWN_TARGET_MODALITIES: ReadonlySet<string> = new Set([
        'Chart',
        'Pivot',
        'Map',
        'Kanban',
        'Cards',
        'TagCloud',
        'Cluster',
        'Graph',
    ]);

    public get IsDrilldownTargetModalityActive(): boolean {
        return QueryViewerComponent.DRILLDOWN_TARGET_MODALITIES.has(this.NormalizedActiveViewType);
    }

    public get ActiveGridMasterDetailConfig(): GridMasterDetailSlotConfig | null {
        const cfg = GetViewTypeConfigEntry<Record<string, unknown>>(this.ActiveDisplayConfig, 'Grid', this.ViewTypes);
        const md = cfg ? cfg['masterDetail'] : undefined;
        if (md && typeof md === 'object' && !Array.isArray(md)) {
            return md as GridMasterDetailSlotConfig;
        }
        return null;
    }

    public get ActiveModalityDrilldownTarget(): DrilldownTargetPanelConfig | null {
        const cfg = GetViewTypeConfigEntry<Record<string, unknown>>(this.ActiveDisplayConfig, this.NormalizedActiveViewType, this.ViewTypes);
        const dt = cfg ? cfg['drilldownTarget'] : undefined;
        if (dt && typeof dt === 'object' && !Array.isArray(dt)) {
            return dt as DrilldownTargetPanelConfig;
        }
        return null;
    }

    public OpenDisplayConfigDrawer(tab: 'display' | 'drilldowns' = 'display'): void {
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        this.previousDrawerTriggerEl = active instanceof HTMLElement ? active : null;
        this.DisplayConfigDrawerTab = tab;
        this.loadSavedDisplayDrawerWidth();
        this.ShowDisplayConfigDrawer = true;
        this.cdr.markForCheck();
        queueMicrotask(() => {
            this.displayConfigDrawerRef?.nativeElement?.focus();
        });
    }

    public SelectDisplayConfigDrawerTab(tab: 'display' | 'drilldowns'): void {
        if (this.DisplayConfigDrawerTab === tab) {
            return;
        }
        this.DisplayConfigDrawerTab = tab;
        this.cdr.markForCheck();
    }

    public CloseDisplayConfigDrawer(): void {
        this.ShowDisplayConfigDrawer = false;
        this.detachDisplayDrawerResizeListeners();
        this.IsResizingDisplayDrawer = false;
        this.cdr.markForCheck();
        const trigger = this.previousDrawerTriggerEl;
        this.previousDrawerTriggerEl = null;
        if (trigger && trigger.isConnected) {
            queueMicrotask(() => trigger.focus());
        }
    }

    public OnDisplayPropSheetViewTypeChange(viewType: string): void {
        this.SwitchViewType(viewType);
    }

    public OnDisplayPropSheetConfigChange(config: IDisplayConfiguration): void {
        this.OnDataViewerDisplayConfigurationChange(config);
        this.cdr.markForCheck();
    }

    public get MinDisplayDrawerWidthPx(): number {
        return DRAWER_RESIZE_MIN_WIDTH_PX;
    }

    public get MaxDisplayDrawerWidthPx(): number {
        return MaxDrawerWidthPx(this.getViewportWidthPx());
    }

    public OnDisplayDrawerResizeStart(event: MouseEvent): void {
        event.preventDefault();
        this.IsResizingDisplayDrawer = true;
        this.cdr.markForCheck();
        const attach = (): void => {
            document.addEventListener('mousemove', this.boundOnDisplayDrawerResizeMove);
            document.addEventListener('mouseup', this.boundOnDisplayDrawerResizeEnd);
        };
        if (this.ngZone) {
            this.ngZone.runOutsideAngular(attach);
        } else {
            attach();
        }
    }

    public OnDisplayDrawerResizeKeydown(event: KeyboardEvent): void {
        const nextWidth = ComputeDrawerKeyboardWidthPx(
            event.key,
            event.shiftKey,
            this.DisplayDrawerWidthPx,
            QueryViewerComponent.DEFAULT_DISPLAY_DRAWER_WIDTH_PX,
            this.getViewportWidthPx(),
        );
        if (nextWidth === null) {
            return;
        }
        event.preventDefault();
        this.DisplayDrawerWidthPx = nextWidth;
        this.persistDisplayDrawerWidth();
        this.cdr.markForCheck();
    }

    public ResetDisplayDrawerWidth(): void {
        this.DisplayDrawerWidthPx = ClampDrawerWidthPx(
            QueryViewerComponent.DEFAULT_DISPLAY_DRAWER_WIDTH_PX,
            this.getViewportWidthPx(),
        );
        this.persistDisplayDrawerWidth();
        this.cdr.markForCheck();
    }

    private loadSavedDisplayDrawerWidth(): void {
        const raw = this.userInfoEngine?.GetSetting?.(QueryViewerComponent.DISPLAY_DRAWER_WIDTH_SETTING_KEY);
        this.DisplayDrawerWidthPx = ParseSavedDrawerWidthPx(
            raw,
            QueryViewerComponent.DEFAULT_DISPLAY_DRAWER_WIDTH_PX,
            this.getViewportWidthPx(),
        );
    }

    private persistDisplayDrawerWidth(): void {
        this.userInfoEngine?.SetSettingDebounced?.(
            QueryViewerComponent.DISPLAY_DRAWER_WIDTH_SETTING_KEY,
            String(this.DisplayDrawerWidthPx),
        );
    }

    private onDisplayDrawerResizeMove(event: MouseEvent): void {
        if (!this.IsResizingDisplayDrawer) {
            return;
        }
        const viewport = this.getViewportWidthPx();
        const nextWidth = ClampDrawerWidthPx(viewport - event.clientX, viewport);
        if (nextWidth === this.DisplayDrawerWidthPx) {
            return;
        }
        this.runInZoneAndMarkForCheck(() => {
            this.DisplayDrawerWidthPx = nextWidth;
        });
    }

    private onDisplayDrawerResizeEnd(): void {
        if (!this.IsResizingDisplayDrawer) {
            return;
        }
        this.detachDisplayDrawerResizeListeners();
        this.persistDisplayDrawerWidth();
        this.runInZoneAndMarkForCheck(() => {
            this.IsResizingDisplayDrawer = false;
        });
    }

    private detachDisplayDrawerResizeListeners(): void {
        if (typeof document !== 'undefined') {
            document.removeEventListener('mousemove', this.boundOnDisplayDrawerResizeMove);
            document.removeEventListener('mouseup', this.boundOnDisplayDrawerResizeEnd);
        }
    }

    private getViewportWidthPx(): number {
        return typeof window !== 'undefined' && window.innerWidth > 0
            ? window.innerWidth
            : DRAWER_RESIZE_FALLBACK_VIEWPORT_PX;
    }

    public OnQueryMasterDetailConfigChange(nextSlot: GridMasterDetailSlotConfig): void {
        const writeKey = ResolveQueryViewTypeIdForPersistence('Grid', this.ViewTypes) || 'Grid';
        const existing = GetViewTypeConfigEntry<Record<string, unknown>>(this.ActiveDisplayConfig, 'Grid', this.ViewTypes) ?? {};
        const nextConfig = UpsertViewTypeConfigEntry(
            this.ActiveDisplayConfig,
            writeKey,
            { ...existing, masterDetail: nextSlot },
            this.ViewTypes,
        );
        this.OnDataViewerDisplayConfigurationChange(nextConfig);
        this.cdr.markForCheck();
    }

    public OnQueryDrilldownTargetChange(target: DrilldownTargetPanelConfig | null): void {
        const activeType = this.NormalizedActiveViewType;
        const writeKey = ResolveQueryViewTypeIdForPersistence(activeType, this.ViewTypes) || activeType;
        const existing = GetViewTypeConfigEntry<Record<string, unknown>>(this.ActiveDisplayConfig, activeType, this.ViewTypes) ?? {};
        const nextConfig = UpsertViewTypeConfigEntry(
            this.ActiveDisplayConfig,
            writeKey,
            { ...existing, drilldownTarget: target },
            this.ViewTypes,
        );
        this.OnDataViewerDisplayConfigurationChange(nextConfig);
        this.cdr.markForCheck();
    }

    /** Handles view-type changes triggered by the unified header switcher. */
    public OnViewTypeSelectChange(eventOrValue: string | Event): void {
        const selectEl =
            eventOrValue instanceof Event
                ? (eventOrValue.target as HTMLSelectElement | null)
                : (this.viewTypeSelectRef?.nativeElement ?? null);
        const nextViewType = eventOrValue instanceof Event ? (selectEl?.value ?? '') : eventOrValue;
        if (!nextViewType || !this.AllowViewSwitch) {
            if (selectEl) {
                selectEl.value = this.NormalizedActiveViewType;
            }
            return;
        }
        const switched = this.SwitchViewType(nextViewType);
        if (!switched) {
            if (selectEl) {
                selectEl.value = this.NormalizedActiveViewType;
            }
            this.cdr.markForCheck();
        }
    }

    public OnDataViewerBeforeRelatedRecordOpen(args: DataViewerRelatedRecordEventArgs): void {
        this.EntityLinkClick.emit(ToQueryEntityLinkEvent(args, this.QueryData));
    }

    public OnDataViewerBeforeRowSelect(args: DataViewerRowEventArgs): void {
        this.BeforeRowSelect.emit(args);
    }

    public OnDataViewerAfterRowSelect(args: DataViewerRowEventArgs): void {
        this.AfterRowSelect.emit(args);
        if (this.IsGridViewActive && args.Row && Object.keys(args.Row).length > 0 && args.RowIndex >= 0) {
            this.OpenRowDetailPanel(args.Row as Record<string, unknown>, args.RowIndex);
        }
    }

    public OnDataViewerBeforeRowOpen(args: DataViewerRowEventArgs): void {
        this.BeforeRowOpen.emit(args);
    }

    public OnDataViewerAfterRowOpen(args: DataViewerRowEventArgs): void {
        this.AfterRowOpen.emit(args);
        this.RowDoubleClick.emit(ToQueryRowClickEvent(args));
    }

    public OnDataViewerSelectionChange(keys: string[]): void {
        this.SelectedKeys = [...keys];
        const keySet = new Set(keys);
        const selectedIndices: number[] = [];
        const selectedRows: Record<string, unknown>[] = [];
        const rows = (this.DataViewer?.RefinedData ?? this.DisplayRows) as readonly DisplayRecord[];
        rows.forEach((row, idx) => {
            const candidate = BuildRowKey(row, this.QuerySchema, idx);
            if (keySet.has(candidate)) {
                selectedIndices.push(idx);
                selectedRows.push(row as Record<string, unknown>);
            }
        });
        this.SelectionChange.emit({ selectedIndices, selectedRows });
    }

    private lastExecutedSortKey = '';

    /** Whether the current view loads server-paged slices sorted in SQL via `RunQueryParams.OrderBy`. */
    public get IsServerSorted(): boolean {
        return this.PageSize > 0 && !IsAnalyticalQueryViewType(this.ActiveViewType);
    }

    private getActiveSort(): readonly SortState[] {
        return this.ActiveDisplayConfig?.universalSettings?.sort ?? [];
    }

    private buildRunQueryOrderBy(sort: readonly SortState[]): RunQueryOrderBy[] | undefined {
        if (!sort || sort.length === 0) {
            return undefined;
        }
        const denied = new Set((this.QuerySchema?.DeniedFieldNames ?? []).map(n => n.trim().toLowerCase()));
        const orderBy: RunQueryOrderBy[] = [];
        for (const s of sort) {
            const field = typeof s?.field === 'string' ? s.field.trim() : '';
            if (!field || denied.has(field.toLowerCase())) {
                continue;
            }
            orderBy.push({ Field: field, Direction: s.direction === 'desc' ? 'DESC' : 'ASC' });
        }
        return orderBy.length > 0 ? orderBy : undefined;
    }

    private sortKeyOf(sort?: readonly SortState[]): string {
        if (!sort || sort.length === 0) {
            return '';
        }
        return sort
            .map(s => `${typeof s?.field === 'string' ? s.field.trim() : ''}:${s?.direction === 'desc' ? 'DESC' : 'ASC'}`)
            .join(',');
    }

    private isOrderByRefusalError(errorMessage: string | null | undefined): boolean {
        return typeof errorMessage === 'string' && /\bOrderBy\b/i.test(errorMessage);
    }

    private clearActiveSortAndPersist(): void {
        this.clearPersistDebounce();
        if (this.ActiveDisplayConfig) {
            this.ActiveDisplayConfig = {
                ...this.ActiveDisplayConfig,
                universalSettings: {
                    ...(this.ActiveDisplayConfig.universalSettings ?? {}),
                    sort: [],
                },
            };
            if (this.PersistState) {
                void this.persistDisplayState(this.ActiveViewType, this.ActiveDisplayConfig, false);
            }
        }
    }

    private triggerServerSortReloadIfNeeded(nextSort?: readonly SortState[]): void {
        if (!this.IsServerSorted || (!this.HasRun && this.LastError === null)) {
            return;
        }
        const effectiveSort = nextSort ?? this.getActiveSort();
        const nextKey = this.sortKeyOf(effectiveSort);
        if (nextKey === this.lastExecutedSortKey) {
            return;
        }
        // Keep ActiveDisplayConfig in sync before RunQuery reads getActiveSort()
        const current = this.ActiveDisplayConfig ?? {
            universalSettings: {},
            viewTypeConfigs: [],
        };
        this.ActiveDisplayConfig = {
            ...current,
            universalSettings: {
                ...(current.universalSettings ?? {}),
                sort: effectiveSort.map(s => ({ field: s.field, direction: s.direction })),
            },
        };
        void this.RunQuery(this.SavedParams, 1);
    }

    public OnDataViewerSortChange(event: DataViewerUniversalSortEventArgs): void {
        this.triggerServerSortReloadIfNeeded(event?.Sort ?? []);
    }

    public OnDataViewerDataRequest(req: DataViewerDataRequest): void {
        if (req.Sort !== undefined) {
            const nextKey = this.sortKeyOf(req.Sort);
            if (this.IsServerSorted && (this.HasRun || this.LastError !== null) && nextKey !== this.lastExecutedSortKey) {
                this.triggerServerSortReloadIfNeeded(req.Sort);
                return;
            }
        }
        if (typeof req.Page === 'number' && req.Page > 0) {
            void this.RunQuery(this.SavedParams, req.Page);
        }
    }

    // ========================================
    // Legacy & Chrome Event Handlers
    // ========================================

    public OnParametersSubmit(params: QueryParameterValues): void {
        void this.RunQuery(params);
    }

    public OnParamsPanelClose(): void {
        this.ShowParamsPanel = false;
        this.cdr.markForCheck();
    }

    public OnGridStateChange(event: QueryGridStateChangedEvent): void {
        void this.saveGridState(event.state);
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
        void this.RunQuery(this.SavedParams, event.PageNumber);
    }

    public OnRefreshRequest(): void {
        if (this.HasRun) {
            void this.RunQuery(this.SavedParams, this.CurrentPageNumber);
        } else if (this.QueryInfo?.QueryParameters?.length) {
            this.ShowParamsPanel = true;
            this.cdr.markForCheck();
        } else {
            void this.RunQuery({});
        }
    }

    // ========================================
    // Public API
    // ========================================

    /** True when the active modality is Grid (rendered through `<mj-data-viewer>`). */
    public get IsGridViewActive(): boolean {
        return this.NormalizedActiveViewType === 'Grid';
    }

    /** True when the Excel add-in is available and all required query parameters have values. */
    public get CanOpenInExcel(): boolean {
        const query = this._queryInfo;
        if (!query) return false;
        return CanOpenQueryInExcel(true, query.ID, this._excelAddinEnabled, this.LastRunParameters ?? this.SavedParams, query.QueryParameters ?? []);
    }

    /** Canonical built-in name for the active ViewType (`'Grid'` fallback). */
    public get NormalizedActiveViewType(): string {
        return NormalizeBuiltInViewTypeName(this.ActiveViewType) ?? 'Grid';
    }

    /** True when the current user has Update permission on the loaded query and can persist the shared view. */
    public get CanSaveView(): boolean {
        if (!this._queryId || !this._queryInfo || !this.PersistState || !this.PersistQueryRecord) {
            return false;
        }
        const provider = this.ProviderToUse;
        return CanPersistQueryDisplayToRecord(this._queryInfo, provider?.CurrentUser ?? null, provider);
    }

    /** Programmatically switches the active ViewType across all 13 modalities through `<mj-data-viewer>`. */
    public SwitchViewType(viewType: string): boolean {
        const target = NormalizeBuiltInViewTypeName(viewType) ?? viewType;
        const from = this.NormalizedActiveViewType;
        if (target === from) {
            return true;
        }

        if (this.DataViewer) {
            // Delegate solely to DataViewer.SwitchViewType so BeforeViewTypeSwitch fires once
            // via OnDataViewerBeforeViewTypeSwitch for all 13 modalities including Grid.
            return this.DataViewer.SwitchViewType(target);
        }

        const wasAnalytical = IsAnalyticalQueryViewType(from);
        const nextIsAnalytical = IsAnalyticalQueryViewType(target);
        const beforeArgs: BeforeViewTypeSwitchEventArgs = {
            Source: this,
            FromViewType: from,
            ToViewType: target,
            DelegatedFromTimelineGantt: false,
            Cancel: false,
        } as BeforeViewTypeSwitchEventArgs;
        this.BeforeViewTypeSwitch.emit(beforeArgs);
        if (beforeArgs.Cancel) {
            return false;
        }

        this.ActiveViewType = target;
        const resolvedId = ResolveQueryViewTypeIdForPersistence(target, this.ViewTypes);
        this.ViewTypeIDChange.emit(resolvedId);
        this.AfterViewTypeSwitch.emit({
            Source: this,
            FromViewType: from,
            ToViewType: target,
            DelegatedFromTimelineGantt: false,
        } as AfterViewTypeSwitchEventArgs);
        this.LiveAnnouncement = `Switched query view to ${target}.`;
        if (this.PersistState) {
            void this.persistDisplayState(target, this.ActiveDisplayConfig, false);
        }
        if (this.HasRun && this.PageSize > 0 && wasAnalytical !== nextIsAnalytical) {
            void this.RunQuery(this.SavedParams, 1);
        }
        this.cdr.markForCheck();
        return true;
    }

    /** Explicitly saves the active `ViewTypeID` and canonical `DisplayState` (stripping transient search/filter) to `MJ: Queries` when permitted. */
    public async SaveDisplayState(): Promise<boolean> {
        this.clearPersistDebounce();
        this.IsSavingView = true;
        this.cdr.markForCheck();
        try {
            const ok = await this.persistDisplayState(this.ActiveViewType, this.ActiveDisplayConfig, true);
            if (ok) {
                this.LiveAnnouncement = 'View saved.';
            } else {
                this.LiveAnnouncement = 'Unable to save view.';
                MJNotificationService.Instance?.CreateSimpleNotification(
                    'Unable to save view.',
                    'error',
                    5000,
                );
            }
            return ok;
        } finally {
            this.IsSavingView = false;
            this.cdr.markForCheck();
        }
    }

    /** Exports the active renderer's data uniformly across all 13 modalities (including Grid): full-set `ExportService` for csv/excel/json, or `<mj-data-viewer>` for svg/png. */
    public async Export(format?: 'csv' | 'excel' | 'json' | 'svg' | 'png', fileName?: string): Promise<boolean> {
        if (format === 'svg' || format === 'png') {
            return this.DataViewer ? this.DataViewer.Export(format) : false;
        }
        const dataFormat: 'csv' | 'excel' | 'json' =
            format === 'csv' || format === 'json' || format === 'excel' ? format : 'excel';
        const rows = await this.FetchAllRowsForExport();
        const exportSvc = this.exportService ?? new ExportService();
        const result = await exportSvc.Export(rows as ExportData, {
            format: dataFormat,
            fileName: fileName || this._queryInfo?.Name || 'query-export',
            includeHeaders: true,
        });
        if (result.success) {
            exportSvc.DownloadResult(result);
        }
        return result.success;
    }

    // ========================================
    // Export Dialog, Open in Excel & Row Detail Drawer
    // ========================================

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
            this.excelMenuTriggerRef?.nativeElement?.focus();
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
            if (this._excelAddinEnabled && !this.destroyed) {
                this.cdr.markForCheck();
            }
        } catch (e) {
            LogError(`QueryViewer: Excel add-in status check failed: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    public async OpenInExcel(): Promise<void> {
        const query = this._queryInfo;
        if (!query || this.IsOpeningInExcel) return;
        this.IsOpeningInExcel = true;
        this.cdr.markForCheck();
        try {
            const parameters = ToExcelParameterValues(this.LastRunParameters ?? this.SavedParams, query.QueryParameters ?? []);
            const result = await ExcelAddinClient.Instance.OpenInExcel(
                [{ Kind: 'Query', ID: query.ID, Parameters: parameters }],
                this.ProviderToUse,
            );
            if (result.Success) {
                MJNotificationService.Instance?.CreateSimpleNotification(
                    `Downloaded ${result.FileName}. Open it in Excel and sign in to load the data.`,
                    'success',
                    5000,
                );
            } else {
                MJNotificationService.Instance?.CreateSimpleNotification(
                    result.ErrorMessage || 'The workbook could not be built.',
                    'error',
                    6000,
                );
            }
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`QueryViewer: Open in Excel failed: ${message}`);
            MJNotificationService.Instance?.CreateSimpleNotification(`Open in Excel failed: ${message}`, 'error', 6000);
        } finally {
            this.IsOpeningInExcel = false;
            this.cdr.markForCheck();
        }
    }

    public async OpenExportDialog(): Promise<void> {
        if (!this.QueryData.length) return;
        this.IsPreparingExport = true;
        this.cdr.markForCheck();
        let data: ExportData;
        try {
            data = (await this.FetchAllRowsForExport()) as ExportData;
        } finally {
            this.IsPreparingExport = false;
        }
        const cols = this.RowDetailColumns.length > 0
            ? this.RowDetailColumns
            : BuildColumnsForResult(this.QueryData, this._queryInfo?.QueryFields ?? [], this.ProviderToUse);
        const exportColumns: ExportColumn[] = cols
            .filter(c => c.visible)
            .map(c => ({
                name: c.field,
                displayName: c.title,
                dataType: this.mapSqlTypeToExportType(c.sqlBaseType),
            }));
        this.ExportDialogConfig = {
            data,
            columns: exportColumns,
            defaultFileName: this._queryInfo?.Name || 'query-export',
            availableFormats: ['excel', 'csv', 'json'],
            defaultFormat: 'excel',
            showSamplingOptions: true,
            defaultSamplingMode: 'all',
            dialogTitle: `Export ${this._queryInfo?.Name || 'Query Results'}`,
        };
        this.ShowExportDialog = true;
        this.cdr.markForCheck();
    }

    public OnExportDialogClosed(_result: ExportDialogResult): void {
        this.ShowExportDialog = false;
        this.ExportDialogConfig = null;
        this.cdr.markForCheck();
    }

    private mapSqlTypeToExportType(sqlType: string): ExportColumn['dataType'] {
        const base = sqlType.toLowerCase();
        if (['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real', 'money', 'smallmoney'].includes(base)) {
            return 'number';
        }
        if (base === 'bit') return 'boolean';
        if (IsDateOnlySQLType(base)) return 'dateonly';
        if (['datetime', 'datetime2', 'smalldatetime', 'datetimeoffset'].includes(base)) {
            return 'date';
        }
        return 'string';
    }

    public OpenRowDetailPanel(rowData: Record<string, unknown>, rowIndex: number): void {
        if (this.RowDetailColumns.length === 0 && this.QueryData.length > 0) {
            this.RowDetailColumns = BuildColumnsForResult(this.QueryData, this._queryInfo?.QueryFields ?? [], this.ProviderToUse);
        }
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
        if (!this.QueryData.length) return;
        if (direction === 'prev' && this.RowDetailIndex > 0) {
            this.RowDetailIndex--;
            this.RowDetailData = this.QueryData[this.RowDetailIndex];
        } else if (direction === 'next' && this.RowDetailIndex < this.QueryData.length - 1) {
            this.RowDetailIndex++;
            this.RowDetailData = this.QueryData[this.RowDetailIndex];
        }
        this.cdr.markForCheck();
    }

    public OnRowDetailEntityLinkClick(event: RowDetailEntityLinkEvent): void {
        const column = this.RowDetailColumns.find(c => c.field === event.fieldName) ?? null;
        this.EntityLinkClick.emit({
            entityName: event.entityName,
            recordId: event.recordId,
            column,
            rowData: this.RowDetailData || {},
        });
    }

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
        this.OpenRecordRequested.emit(event);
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

    public get ShowPager(): boolean {
        return (
            Boolean(this.QueryInfo) &&
            !IsAnalyticalQueryViewType(this.ActiveViewType) &&
            this.PageSize > 0 &&
            this.QueryTotalRowCount > this.PageSize
        );
    }

    // ========================================
    // Mapped and server-set parameters
    // ========================================

    private withMappedParameters(params: QueryParameterValues): QueryParameterValues {
        if (!this._mappedParameters) return params;
        const result = { ...params, ...this._mappedParameters };
        for (const [name, value] of Object.entries(this._mappedParameters)) {
            if (value === null || value === undefined) delete result[name];
        }
        return result;
    }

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

    private normalizeArrayParams(params: QueryParameterValues): QueryParameterValues {
        if (!this.QueryInfo?.QueryParameters?.length) return params;
        const result = { ...params };
        for (const paramDef of this.QueryInfo.QueryParameters) {
            if (paramDef.Type !== 'array' || !(paramDef.Name in result)) continue;
            const value = result[paramDef.Name];
            if (!Array.isArray(value) || value.length === 0) continue;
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

/**
 * Resolves `ExportService` when constructed inside an injection context, returning null
 * when instantiated directly in stripped class-level unit tests (`new QueryViewerComponent(cdr)`).
 */
function tryInjectExportService(): ExportService | null {
    try {
        return inject(ExportService, { optional: true });
    } catch {
        return null;
    }
}
