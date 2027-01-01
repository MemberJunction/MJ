import type { DrilldownNavigateRequest } from '@memberjunction/ng-shared';
import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy, ElementRef, NgZone, HostListener, ViewChild } from '@angular/core';
import { CodeEditorComponent } from '@memberjunction/ng-code-editor';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { GroupByUUID, IndexByUUID, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, NavigationService } from '@memberjunction/ng-shared';
import { Metadata, CompositeKey, EntityPermissionType, type IMetadataProvider, RunQuery, RunQueryResult } from '@memberjunction/core';
import { TreeBranchConfig } from '@memberjunction/ng-trees';
import {
    ResourceData,
    UserInfoEngine,
    MJProjectEntity,
    MJQueryEntityExtended,
    MJQueryCategoryEntity,
    ProjectHubEngine,
    ProjectRecordLinkSummary,
    QueryEngine,
    ParseQuerySaveMessage,
    UserCanApproveQueries,
} from '@memberjunction/core-entities';
import type { QueryDiagnosticLine } from '@memberjunction/core-entities';
import {
    QueryEntityLinkClickEvent,
    QueryRowClickEvent,
    ResolveQueryByCompositionPath,
    CanUserEditQuery,
    ClampDrawerWidthPx,
    ComputeDrawerKeyboardWidthPx,
    DRAWER_RESIZE_FALLBACK_VIEWPORT_PX,
    DRAWER_RESIZE_MIN_WIDTH_PX,
    MaxDrawerWidthPx,
    ParseSavedDrawerWidthPx,
} from '@memberjunction/ng-query-viewer';
import { CompositionTokenClickEvent } from '@memberjunction/ng-code-editor';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import type { QueryRefreshScope } from '@memberjunction/ng-query-viewer';
import type { ViewQueryPickerSelectionEvent } from '@memberjunction/ng-entity-viewer';
import { ValidateStringParam, BoundNameList } from '../shared/agent-tool-validation';
import {
    CreateLiveSheetHelperForProvider,
    LiveSheetClientToolHelper,
    type LiveSheetJsonObject,
    type LiveSheetJsonValue,
    type LiveSheetToolResult,
} from '@memberjunction/ng-artifacts';
import {
    DEFAULT_QUERY_MAX_ROWS,
    QUERY_MAX_ROWS_HARD_CAP,
    DEFAULT_QUERY_PAGE_SIZE,
    NormalizeMaxRows,
    ComputePaging,
    BoundResultRows,
    NormalizeQueryParameters,
    ResolveTotalRowCount,
} from './query-execution-helpers';
/**
 * Tree node for the query category hierarchy
 */
interface CategoryNode {
    category: MJQueryCategoryEntity;
    children: CategoryNode[];
    queries: MJQueryEntityExtended[];
    expanded: boolean;
    level: number;
}

/**
 * Tolerant result returned by the stored-query execution tools (RunStoredQuery /
 * PageQueryResults). Results are ALWAYS bounded to the hard cap; SQL is never
 * included.
 */
interface QueryExecutionToolResult {
    Success: boolean;
    Results?: unknown[];
    /** Rows actually returned in this (bounded) response. */
    RowCount?: number;
    /**
     * The TRUE total number of rows the query would return, independent of the
     * MaxRows / page cap — read from RunQueryResult.TotalRowCount. This is what
     * answers "how many rows does this query return?".
     */
    TotalRowCount?: number;
    PageNumber?: number;
    PageSize?: number;
    ErrorMessage?: string;
}

/** A single query parameter definition surfaced by GetQueryMetadata (no SQL). */
interface QueryParameterMetadata {
    Name: string;
    Type: 'array' | 'boolean' | 'date' | 'number' | 'string';
    IsRequired: boolean;
    Description: string | null;
}

/** Result returned by GetQueryMetadata — definitions only, never SQL or data. */
interface QueryMetadataToolResult {
    Success: boolean;
    QueryName?: string;
    Description?: string | null;
    Parameters?: QueryParameterMetadata[];
    Fields?: string[];
    ErrorMessage?: string;
}

/**
 * A resource component for browsing and executing stored queries.
 * Features:
 * - Hierarchical category navigation
 * - Query search
 * - Query viewer with parameter input
 * - Entity linking for clickable record IDs
 */
@RegisterClass(BaseResourceComponent, 'QueryBrowserResource')
@Component({
  standalone: false,
    selector: 'mj-query-browser-resource',
    templateUrl: './query-browser-resource.component.html',
    styleUrls: ['./query-browser-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class QueryBrowserResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    private static readonly SETTINGS_KEY = 'QueryBrowser/panelWidth';
    private static readonly STATUS_FILTERS_KEY = 'QueryBrowser/statusFilters';
    private static readonly EXPANDED_STATE_KEY = 'QueryBrowser/expandedCategories';
    private static readonly DEFAULT_PANEL_WIDTH = 320; // Default left category rail width in pixels
    private static readonly MIN_PANEL_WIDTH = 200; // Minimum legible left category rail width
    private static readonly MAX_PANEL_WIDTH = 600; // Maximum left category rail width before crowding the viewer
    /** Per-user `UserInfoEngine` setting key storing preferred Edit Query drawer width. */
    public static readonly EDIT_DRAWER_WIDTH_SETTING_KEY = 'MJ.Queries.EditDrawerWidthPx';
    /** Default pixel width of the Edit Query slide-in drawer. */
    public static readonly DEFAULT_EDIT_DRAWER_WIDTH_PX = 640; // Comfortable SQL editor and metadata drawer width
    private static treePanelCount = 0;

    public isLoading = true;
    public ShowSemanticFinder = false;
    public FavoritesSectionExpanded = true;
    private favoriteQueryIds = new UUIDSet();
    private subscribedToFavoriteChanges = false;
    // Cross-App Projects integration for MJ: Queries
    public AccessibleProjects: MJProjectEntity[] = [];
    public SelectedProjectId = '';
    public ProjectsByQueryId = new UUIDMap<ProjectRecordLinkSummary[]>();
    public ShowLinkQueryToProject = false;
    public Categories: MJQueryCategoryEntity[] = [];

    /** @deprecated Use {@link Categories}. */
    public get categories(): MJQueryCategoryEntity[] {
      return this.Categories;
    }
    /** @deprecated Use {@link Categories}. */
    public set categories(value: MJQueryCategoryEntity[]) {
      this.Categories = value;
    }
    public CategoryTree: CategoryNode[] = [];

    /** @deprecated Use {@link CategoryTree}. */
    public get categoryTree(): CategoryNode[] {
      return this.CategoryTree;
    }
    /** @deprecated Use {@link CategoryTree}. */
    public set categoryTree(value: CategoryNode[]) {
      this.CategoryTree = value;
    }
    /** All queries the user has permission to run */
    public Queries: MJQueryEntityExtended[] = [];

    /** @deprecated Use {@link Queries}. */
    public get queries(): MJQueryEntityExtended[] {
      return this.Queries;
    }
    /** @deprecated Use {@link Queries}. */
    public set queries(value: MJQueryEntityExtended[]) {
      this.Queries = value;
    }
    public FilteredQueries: MJQueryEntityExtended[] = [];

    /** @deprecated Use {@link FilteredQueries}. */
    public get filteredQueries(): MJQueryEntityExtended[] {
      return this.FilteredQueries;
    }
    /** @deprecated Use {@link FilteredQueries}. */
    public set filteredQueries(value: MJQueryEntityExtended[]) {
      this.FilteredQueries = value;
    }
    private filteredQueryIds = new Set<string>();
    public SelectedQuery: MJQueryEntityExtended | null = null;

    /** @deprecated Use {@link SelectedQuery}. */
    public get selectedQuery(): MJQueryEntityExtended | null {
      return this.SelectedQuery;
    }
    /** @deprecated Use {@link SelectedQuery}. */
    public set selectedQuery(value: MJQueryEntityExtended | null) {
      this.SelectedQuery = value;
    }
    public SearchText = '';

    /** @deprecated Use {@link SearchText}. */
    public get searchText() {
      return this.SearchText;
    }
    /** @deprecated Use {@link SearchText}. */
    public set searchText(value) {
      this.SearchText = value;
    }
    public PanelWidth = QueryBrowserResourceComponent.DEFAULT_PANEL_WIDTH;
    public IsResizing = false;
    /** Unique id of the query list panel, which the splitter names in aria-controls. */
    public readonly TreePanelId = `query-tree-panel-${++QueryBrowserResourceComponent.treePanelCount}`;

    /** Status filter toggles — which statuses to show in the tree */
    public StatusFilters: Record<string, boolean> = {
        'Approved': true,
        'Pending': false,
        'Rejected': false,
        'Expired': false
    };

    /** Ordered list of all possible statuses for the filter bar */
    public readonly AllStatuses: string[] = ['Approved', 'Pending', 'Rejected', 'Expired'];

    /** Tracks expanded state by category ID — persisted across sessions */
    private expandedState = new Map<string, boolean>();

    /**
     * The id/name of the most recent query executed via an agent execution tool
     * (RunStoredQuery / PageQueryResults). Published in the agent context so the
     * agent has continuity ("the query I just ran") WITHOUT ever putting result
     * data or SQL into the always-on snapshot. Null until the first execution.
     */
    private lastExecutedQueryId: string | null = null;
    private lastExecutedQueryName: string | null = null;

    /**
     * The embedded query VIEWER's executed state for the CURRENTLY SELECTED
     * query, captured from its QueryComplete output. The viewer auto-runs on
     * select (when params are satisfied) or on user-run, at which point it emits
     * its result and we record the TRUE total row count here. Reset to "not run"
     * whenever the selection changes so the published context never reports a
     * stale count for a freshly-selected query.
     *
     * 🚨 SAFETY: only the COUNT + a has-run flag are kept — never SQL, never the
     * result rows. These feed `SelectedQueryHasRun` / `SelectedQueryRowCount`
     * in the agent context so the agent can answer "how many rows" from context
     * WITHOUT re-running, while honoring the same no-SQL / no-rows boundary.
     */
    private selectedQueryHasRun = false;
    private selectedQueryRowCount: number | null = null;

    private metadata = this.ProviderToUse;

    /** Resolves the bound `[Provider]` dynamically while preserving test doubles that stub `metadata`. */
    private get activeProvider(): IMetadataProvider {
        return this.Provider ?? this.metadata ?? this.ProviderToUse;
    }

    /** Multi-provider safe UserInfoEngine accessor (falls back to Instance for default provider). */
    private get userInfoEngine(): UserInfoEngine {
        if (this.Provider) {
            return UserInfoEngine.GetProviderInstance<UserInfoEngine>(this.Provider, UserInfoEngine) as UserInfoEngine;
        }
        return UserInfoEngine.Instance;
    }
    protected override destroy$ = new Subject<void>();
    private dataLoaded = false;

    // Bound event handlers for resize (need references for removeEventListener)
    private boundOnResizeMove = this.onResizeMove.bind(this);
    private boundOnResizeEnd = this.onResizeEnd.bind(this);

    // ========================================
    // Drawer State (Create / Edit)
    // ========================================

    public ShowQueryDrawer = false;
    public DrawerMode: 'create' | 'edit' = 'create';
    public DrawerQueryId: string | null = null;
    public EditDrawerWidthPx = QueryBrowserResourceComponent.DEFAULT_EDIT_DRAWER_WIDTH_PX;
    public IsResizingEditDrawer = false;
    private drawerEditingQuery: MJQueryEntityExtended | null = null;
    private readonly boundOnEditDrawerResizeMove = (event: MouseEvent): void => this.onEditDrawerResizeMove(event);
    private readonly boundOnEditDrawerResizeEnd = (): void => this.onEditDrawerResizeEnd();
    public DrawerName = '';
    public DrawerSQL = '';
    @ViewChild('drawerSqlEditor') private drawerSqlEditor: CodeEditorComponent | null = null;
    public DrawerDescription = '';
    public DrawerCategoryID = '';
    public DrawerStatus: 'Pending' | 'Approved' | 'Rejected' | 'Expired' = 'Pending';
    public DrawerReusable = false;
    public IsSavingDrawer = false;
    public DrawerNameError = false;
    public DrawerSaveError: string | null = null;
    /** Why the drawer's last save was refused, one finding per rule the SQL broke. */
    public DrawerSaveDiagnostics: QueryDiagnosticLine[] = [];

    /** Every Query status, in the order the drawer dropdown lists them. */
    private static readonly allDrawerStatuses: Array<MJQueryEntityExtended['Status']> =
        ['Pending', 'Approved', 'Rejected', 'Expired'];

    /**
     * The statuses the drawer dropdown offers. `Approved` is left out for a user who can't approve
     * queries (the server would refuse the save), unless the query was Approved when the drawer
     * opened, so moving it to another status can be undone before saving.
     */
    public get DrawerStatuses(): Array<MJQueryEntityExtended['Status']> {
        const all = QueryBrowserResourceComponent.allDrawerStatuses;
        if (this.CanApproveQueries || this.drawerLoadedStatus === 'Approved') return all;
        return all.filter(s => s !== 'Approved');
    }

    /** The status of the query the drawer opened on; null when it is creating one. */
    private drawerLoadedStatus: MJQueryEntityExtended['Status'] | null = null;

    /** Whether the current user may approve queries (the `Queries: Approve` authorization). */
    public get CanApproveQueries(): boolean {
        return UserCanApproveQueries(this.activeProvider.CurrentUser, this.activeProvider);
    }

    /** True when hosted inside another resource shell (e.g. AdminDataSchema) so we avoid a doubled page header. */
    public get IsEmbeddedInAdminShell(): boolean {
        const driver = this.Data?.Configuration?.['driverClass'];
        return typeof driver === 'string' && driver.length > 0 && driver !== 'QueryBrowserResource';
    }

    private initialDrawerSnapshot = '';

    /** The category ID of the most recently interacted-with folder in the tree */
    private activeCategoryID: string | null = null;

    /** Tree dropdown config for Query Categories (branches only, no leaves) */
    public CategoryBranchConfig: TreeBranchConfig = {
        EntityName: 'MJ: Query Categories',
        DisplayField: 'Name',
        IDField: 'ID',
        ParentIDField: 'ParentID',
        DefaultIcon: 'fa-solid fa-folder',
        DescriptionField: 'Description',
        OrderBy: 'Name ASC'
    };

    /** The DrawerCategoryID as a CompositeKey for the tree dropdown binding */
    public get DrawerCategoryIDAsKey(): CompositeKey | null {
        return this.DrawerCategoryID ? CompositeKey.FromID(this.DrawerCategoryID) : null; // first-pk-ok: DrawerCategoryID is a Query Categories row id — a core entity keyed by ID
    }

    constructor(
        private cdr: ChangeDetectorRef,
        private elementRef: ElementRef,
        private zone: NgZone,
        private confirmService: MJConfirmService
    ) {
        super();
    }

    ngOnInit(): void {
        super.ngOnInit();
        this.loadSavedPanelWidth();
        this.loadSavedEditDrawerWidth();
        this.loadFavoriteQueries();
        this.subscribeToFavoriteChanges();
        this.loadSavedStatusFilters();
        this.loadSavedExpandedState();
        this.registerAgentClientTools();
        this.loadData();
    }

    // ================================================================
    // AI Agent Context & Client Tools
    //
    // 🚨 SAFETY BOUNDARY — CATALOG NAVIGATION + BOUNDED STORED-QUERY EXECUTION 🚨
    // Query Browser is an ADMIN surface backed by a stored-query catalog. The
    // agent context + client tools fall into two safe tiers:
    //
    // TIER 1 — Navigational / read-only catalog tools (search, filter by
    //   status/category, select to view, open record, clear filters,
    //   expand/collapse, refresh). These never execute anything.
    //
    // TIER 2 — Bounded execution of *STORED* queries only:
    //   • RunStoredQuery — runs a pre-vetted, permission-checked stored query
    //     and returns AT MOST QUERY_MAX_ROWS_HARD_CAP rows.
    //   • GetQueryMetadata — returns a query's parameter + field definitions so
    //     the agent knows what to pass / what it returns. No SQL, no data.
    //   • PageQueryResults — same stored query, offset by page (StartRow).
    //   Why this is safe: stored queries are pre-authored SELECTs, permission-
    //   gated (we DEFENSIVELY re-check UserCanRun before every run), and the
    //   server rejects mutations via SQLExpressionValidator on a read-only
    //   connection. Results are HARD-CAPPED so the agent can't exfiltrate a
    //   whole table. We resolve queries ONLY from `this.queries` — the list
    //   already filtered to what the current user may run.
    //
    // DELIBERATELY STILL NOT exposed to the agent (do NOT wire any of these):
    //   • RAW / AD-HOC SQL execution — RunQueryParams.SQL is NEVER set from a
    //     tool. The agent cannot supply arbitrary SQL; it may only name a
    //     stored query. Arbitrary SQL against the DB is exactly what this
    //     boundary exists to prevent.
    //   • Creating / editing / deleting queries (the drawer + SaveDrawer path).
    //   • Exposing SQL TEXT in context or tool output (definitions/params only).
    //   • Putting query RESULT data or SQL into the PUBLISHED CONTEXT — results
    //     flow back only as a tool's return value (bounded), never streamed in
    //     the always-on context snapshot.
    //
    // Selecting/opening a query only DISPLAYS its definition; it never executes
    // it. Context exposes catalog metadata (query/category names, counts, filter
    // state) plus the LAST-EXECUTED query id/name — never SQL or result data.
    //
    // SELECTED-QUERY ROW COUNT: the embedded viewer auto-runs the selected query
    // (when params are satisfied) and emits its result via QueryComplete. We
    // capture ONLY the COUNT (TotalRowCount) + a has-run flag from that event and
    // publish them as SelectedQueryHasRun / SelectedQueryRowCount so the agent can
    // answer "how many rows?" from context without re-running. Still NO SQL and NO
    // result rows — the same boundary as everything else here.
    // ================================================================

    /**
     * Publish the current Query Browser state to the AI agent. Re-invoked on
     * every meaningful state change (selection, search, refresh, filter). Only
     * catalog METADATA is exposed — query NAMES, CATEGORY names, counts, and the
     * active filter state — NEVER SQL text or query RESULTS. Name lists are
     * bounded (see {@link AGENT_CONTEXT_NAME_LIST_CAP}); companion total/filtered
     * counts tell the agent the true sizes when the lists are truncated.
     */
    private publishAgentContext(): void {
        // Active status filters (the statuses currently toggled ON in the tree).
        const activeStatusFilters = this.AllStatuses.filter(s => this.StatusFilters[s] === true);

        // Bounded list of category names the user can navigate (excludes the
        // virtual Uncategorized bucket, which has no real category record).
        const categoryNames = BoundNameList(
            this.Categories.map(c => c.Name).filter((n): n is string => !!n)
        );

        // Bounded list of the query names currently visible (status + search
        // filters applied) — what the agent would see in the tree right now.
        const visibleQueryNames = BoundNameList(this.FilteredQueries.map(q => q.Name));

        // Whether the SELECTED query has actually executed in the embedded viewer
        // and, if so, its TRUE total row count. Only meaningful while a query is
        // selected; null/false otherwise. NO SQL, NO rows — just the count + flag.
        const hasSelection = this.SelectedQuery != null;
        const selectedQueryHasRun = hasSelection && this.selectedQueryHasRun;
        const selectedQueryRowCount = selectedQueryHasRun ? this.selectedQueryRowCount : null;

        this.navigationService.SetAgentContext(this, {
            // — Selection —
            SelectedQueryId: this.SelectedQuery?.ID ?? null,
            SelectedQueryName: this.SelectedQuery?.Name ?? null,
            SelectedCategory: this.SelectedQuery?.Category ?? null,
            // — Selected query's executed row count (when run in the viewer) —
            // The agent can answer "how many rows?" from these WITHOUT re-running.
            // SelectedQueryHasRun=false means "select-only; run it to get the count"
            // (the agent can then call RunStoredQuery and read TotalRowCount).
            SelectedQueryHasRun: selectedQueryHasRun,
            SelectedQueryRowCount: selectedQueryRowCount,
            // — Filter state —
            SearchText: this.SearchText,
            ActiveStatusFilters: activeStatusFilters,
            // — Counts —
            TotalQueryCount: this.Queries.length,
            FilteredQueryCount: this.FilteredQueries.length,
            CategoryCount: this.Categories.length,
            // — Bounded navigable name lists (NO SQL, NO results) —
            AvailableCategories: categoryNames,
            VisibleQueryNames: visibleQueryNames,
            // — Last execution continuity (identity ONLY — never SQL or rows) —
            LastExecutedQueryId: this.lastExecutedQueryId,
            LastExecutedQueryName: this.lastExecutedQueryName,
        });
    }

    /**
     * Register the read-only / navigational client tools the agent may invoke.
     * Every Handler is tolerant: validates input and returns
     * `{ Success: false, ErrorMessage }` rather than throwing. No tool here runs
     * a query.
     */
    private registerAgentClientTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SearchQueries',
                Description: 'Free-text search across the stored-query catalog (name, description, category). Read-only — does not run any query.',
                ParameterSchema: { type: 'object', properties: { searchText: { type: 'string' } }, required: ['searchText'] },
                Handler: async (params: Record<string, unknown>) => this.handleSearchTool(params),
            },
            {
                Name: 'FilterQueriesByStatus',
                Description: 'Show only queries with the given status in the catalog tree. Valid values: Approved, Pending, Rejected, Expired.',
                ParameterSchema: { type: 'object', properties: { status: { type: 'string', enum: ['Approved', 'Pending', 'Rejected', 'Expired'] } }, required: ['status'] },
                Handler: async (params: Record<string, unknown>) => this.handleFilterByStatusTool(params),
            },
            {
                Name: 'FilterQueriesByCategory',
                Description: 'Narrow the visible catalog to a single category by its NAME (case-insensitive). Use AvailableCategories from context for valid names. Read-only navigation.',
                ParameterSchema: { type: 'object', properties: { category: { type: 'string' } }, required: ['category'] },
                Handler: async (params: Record<string, unknown>) => this.handleFilterByCategoryTool(params),
            },
            {
                Name: 'SelectQuery',
                Description: 'Open a stored query in the viewer by its NAME or ID. This only DISPLAYS the query definition; it does NOT run the query.',
                ParameterSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
                Handler: async (params: Record<string, unknown>) => this.handleSelectQueryTool(params),
            },
            {
                Name: 'OpenQuery',
                Description: 'Open the full query record (for viewing/editing in its own tab) by query NAME or ID. Opens the entity form; it does NOT run the query.',
                ParameterSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
                Handler: async (params: Record<string, unknown>) => this.handleOpenQueryTool(params),
            },
            {
                Name: 'ClearQueryFilters',
                Description: 'Clear the search text and reset status filters to the default (Approved only). Read-only navigation.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => this.handleClearFiltersTool(),
            },
            {
                Name: 'ExpandAllCategories',
                Description: 'Expand every category node in the catalog tree so all queries are visible. Read-only navigation.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => this.handleExpandAllTool(),
            },
            {
                Name: 'CollapseAllCategories',
                Description: 'Collapse every category node in the catalog tree. Read-only navigation.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => this.handleCollapseAllTool(),
            },
            {
                Name: 'RefreshQueries',
                Description: 'Reload the stored-query catalog from the server. Read-only.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => this.handleRefreshTool(),
            },
            // ---- TIER 2: bounded execution of STORED queries only (see SAFETY BOUNDARY) ----
            {
                Name: 'GetQueryMetadata',
                Description: 'Return a stored query\'s parameter definitions (Name/Type/IsRequired/Description) and result field names, plus its description — so you know what to pass to RunStoredQuery and what columns it returns. Identify the query by NAME or ID. Does NOT run the query and NEVER returns SQL text.',
                ParameterSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
                Handler: async (params: Record<string, unknown>) => this.handleGetQueryMetadataTool(params),
            },
            {
                Name: 'RunStoredQuery',
                Description: `Execute a PRE-VETTED, permission-checked STORED query (by NAME or ID) and return bounded results. Optional Parameters object is passed to the query's template parameters (see GetQueryMetadata). MaxRows defaults to ${DEFAULT_QUERY_MAX_ROWS} and is hard-capped at ${QUERY_MAX_ROWS_HARD_CAP}. You CANNOT supply raw SQL — only name an existing stored query. Returns { Success, Results, RowCount, TotalRowCount, ErrorMessage? }, where RowCount = rows returned (bounded by MaxRows) and TotalRowCount = the total rows the query would return overall. To answer "how many rows does this query return?", run it and read TotalRowCount.`,
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        query: { type: 'string' },
                        Parameters: { type: 'object' },
                        MaxRows: { type: 'number' },
                    },
                    required: ['query'],
                },
                Handler: async (params: Record<string, unknown>) => this.handleRunStoredQueryTool(params),
            },
            {
                Name: 'PageQueryResults',
                Description: `Run the same STORED query (by NAME or ID) for a given 1-based PageNumber, returning that page of bounded results. PageSize defaults to ${DEFAULT_QUERY_PAGE_SIZE} and is hard-capped at ${QUERY_MAX_ROWS_HARD_CAP}. Optional Parameters as in RunStoredQuery. Returns { Success, Results, RowCount, TotalRowCount, PageNumber, PageSize, ErrorMessage? }, where RowCount = rows on THIS page (bounded) and TotalRowCount = the total rows across ALL pages — use TotalRowCount to answer "how many rows in total?".`,
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        query: { type: 'string' },
                        PageNumber: { type: 'number' },
                        PageSize: { type: 'number' },
                        Parameters: { type: 'object' },
                    },
                    required: ['query', 'PageNumber'],
                },
                Handler: async (params: Record<string, unknown>) => this.handlePageQueryResultsTool(params),
            },
            {
                Name: 'CreateLiveSheetFromQuery',
                Description: 'Create a new collaborative Excel Spreadsheet artifact populated with a live-linked SavedQuery table backed by an Approved stored query (by NAME or ID). Returns ArtifactID, VersionID, SheetName, BoundingRange, and RowCount so it can be opened directly in the ArtifactWorkspace.',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        query: { type: 'string', description: 'Stored query name or ID' },
                        title: { type: 'string', description: 'Optional spreadsheet artifact title' },
                        sheetName: { type: 'string', description: 'Optional worksheet tab name (defaults to Query Data)' },
                        tableTitle: { type: 'string', description: 'Optional live table title' },
                        Parameters: { type: 'object', description: 'Optional query parameter values' },
                        MaxRows: { type: 'number', description: 'Optional max rows cap' },
                        anchorCell: { type: 'string', description: 'Optional top-left cell (defaults to A1)' },
                        existingArtifactId: {
                            type: 'string',
                            description: 'Optional existing Excel Spreadsheet artifact ID to populate instead of creating a new artifact',
                        },
                    },
                    required: ['query'],
                },
                Handler: async (params) => this.handleCreateLiveSheetFromQueryTool(params),
            },
            {
                Name: 'AppendQueryToLiveSheet',
                Description: 'Append a live-linked SavedQuery table backed by an Approved stored query onto an existing collaborative Excel Spreadsheet artifact (creating the target worksheet tab if it does not exist yet). Returns updated VersionID, VersionNumber, SheetName, BoundingRange, and RowCount.',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        artifactId: { type: 'string', description: 'Target Excel Spreadsheet artifact ID' },
                        query: { type: 'string', description: 'Stored query name or ID' },
                        sheetName: { type: 'string', description: 'Target worksheet tab name (created if missing)' },
                        tableTitle: { type: 'string', description: 'Optional live table title' },
                        Parameters: { type: 'object', description: 'Optional query parameter values' },
                        MaxRows: { type: 'number', description: 'Optional max rows cap' },
                        anchorCell: { type: 'string', description: 'Optional top-left cell (defaults to A1)' },
                    },
                    required: ['artifactId', 'query'],
                },
                Handler: async (params) => this.handleAppendQueryToLiveSheetTool(params),
            },
        ]);
    }

    private handleSearchTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const v = ValidateStringParam(params?.['searchText'], 'searchText');
        if (!v.ok) return v.result;
        this.OnSearchChange(v.value);
        this.publishAgentContext();
        return { Success: true };
    }

    private handleFilterByStatusTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const status = String(params?.['status'] ?? '');
        if (!this.AllStatuses.includes(status)) {
            return { Success: false, ErrorMessage: `Invalid status "${status}". Expected one of: ${this.AllStatuses.join(', ')}.` };
        }
        // Show only the requested status — enable it, disable the others.
        for (const s of this.AllStatuses) {
            this.StatusFilters[s] = s === status;
        }
        this.applyFilters();
        this.buildCategoryTree();
        this.saveStatusFilters();
        this.cdr.markForCheck();
        this.publishAgentContext();
        return { Success: true };
    }

    /**
     * Resolve an agent-supplied identifier (query NAME or ID) to a query the
     * current user can view. Prefers an exact ID match, then a case-insensitive
     * NAME match — mirrors DataExplorer's SelectView resolution. Returns null
     * when nothing matches.
     */
    private resolveQuery(raw: string): MJQueryEntityExtended | null {
        const trimmed = raw.trim();
        if (!trimmed) return null;
        const lowered = trimmed.toLowerCase();
        return (
            this.Queries.find(q => UUIDsEqual(q.ID, trimmed)) ??
            this.Queries.find(q => q.Name.toLowerCase() === lowered) ??
            null
        );
    }

    private handleSelectQueryTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const raw = String(params?.['query'] ?? params?.['queryId'] ?? '');
        if (!raw.trim()) {
            return { Success: false, ErrorMessage: 'A query name or ID is required.' };
        }
        const query = this.resolveQuery(raw);
        if (!query) {
            return { Success: false, ErrorMessage: `No query named or identified by "${raw}" (or you lack permission to view it).` };
        }
        this.SelectQuery(query);
        this.publishAgentContext();
        return { Success: true };
    }

    private handleOpenQueryTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const raw = String(params?.['query'] ?? params?.['queryId'] ?? '');
        if (!raw.trim()) {
            return { Success: false, ErrorMessage: 'A query name or ID is required.' };
        }
        const query = this.resolveQuery(raw);
        if (!query) {
            return { Success: false, ErrorMessage: `No query named or identified by "${raw}" (or you lack permission to view it).` };
        }
        // Opens the full Query entity record for viewing — does NOT execute it.
        this.OnOpenQueryRecord({ queryId: query.ID, queryName: query.Name });
        return { Success: true };
    }

    private handleFilterByCategoryTool(params: Record<string, unknown>): { Success: boolean; ErrorMessage?: string } {
        const v = ValidateStringParam(params?.['category'], 'category');
        if (!v.ok) return v.result;
        const raw = v.value.trim();
        if (!raw) {
            return { Success: false, ErrorMessage: 'A category name is required.' };
        }
        const lowered = raw.toLowerCase();
        const category = this.Categories.find(c => (c.Name ?? '').toLowerCase() === lowered);
        if (!category) {
            const available = BoundNameList(this.Categories.map(c => c.Name).filter((n): n is string => !!n)).join(', ') || '(none)';
            return { Success: false, ErrorMessage: `No category named "${raw}". Available categories: ${available}.` };
        }
        // The search filter already matches on category name (applyFilters), so
        // scoping the visible tree to a category reuses that read-only path.
        this.OnSearchChange(category.Name);
        return { Success: true };
    }

    private handleClearFiltersTool(): { Success: boolean; ErrorMessage?: string } {
        // Clear search text and reset status filters to the default (Approved only).
        this.SearchText = '';
        for (const s of this.AllStatuses) {
            this.StatusFilters[s] = s === 'Approved';
        }
        this.applyFilters();
        this.buildCategoryTree();
        this.saveStatusFilters();
        this.cdr.markForCheck();
        this.publishAgentContext();
        return { Success: true };
    }

    private handleExpandAllTool(): { Success: boolean; ErrorMessage?: string } {
        this.ExpandAll();
        return { Success: true };
    }

    private handleCollapseAllTool(): { Success: boolean; ErrorMessage?: string } {
        this.CollapseAll();
        return { Success: true };
    }

    private async handleRefreshTool(): Promise<{ Success: boolean; ErrorMessage?: string }> {
        try {
            await this.loadData(true);
            this.publishAgentContext();
            return { Success: true };
        } catch (e) {
            return { Success: false, ErrorMessage: e instanceof Error ? e.message : 'Refresh failed.' };
        }
    }

    // ================================================================
    // TIER 2 — Bounded STORED-QUERY execution tool handlers
    //
    // Every handler is tolerant (never throws), resolves the query ONLY from the
    // already-permission-filtered `this.queries` list, DEFENSIVELY re-checks
    // UserCanRun before running, threads the component's RunQuery provider via
    // `this.RunQueryToUse`, and HARD-CAPS the returned rows. SQL text is never
    // returned; result data is never written to the published context.
    // ================================================================

    /** Tolerant result shape for the stored-query execution tools. */
    private resolveRunnableQuery(raw: string):
        { ok: true; query: MJQueryEntityExtended } | { ok: false; result: QueryExecutionToolResult } {
        const trimmed = raw.trim();
        if (!trimmed) {
            return { ok: false, result: { Success: false, ErrorMessage: 'A query name or ID is required.' } };
        }
        const query = this.resolveQuery(trimmed);
        if (!query) {
            return { ok: false, result: { Success: false, ErrorMessage: `No query named or identified by "${raw}" (or you lack permission to run it).` } };
        }
        // DEFENSIVE permission re-check — `this.queries` was already filtered to
        // runnable queries at load time, but dependencies/permissions may have
        // changed since. Re-verify before every execution.
        const user = this.metadata.CurrentUser;
        const permission = query.UserCanRun(user);
        if (!permission.canRun) {
            const denied = permission.deniedEntities.length > 0
                ? ` Denied on: ${permission.deniedEntities.join(', ')}.`
                : '';
            return { ok: false, result: { Success: false, ErrorMessage: `You do not have permission to run "${query.Name}".${denied}` } };
        }
        return { ok: true, query };
    }

    /**
     * Execute a stored query with a bounded row count and optional StartRow
     * offset, returning a tolerant, hard-capped result. Centralizes the
     * RunQuery call + double row-bounding shared by RunStoredQuery and
     * PageQueryResults. Never throws; never sets RunQueryParams.SQL.
     */
    private async executeStoredQuery(
        query: MJQueryEntityExtended,
        maxRows: number,
        parameters: Record<string, unknown> | undefined,
        startRow?: number,
    ): Promise<{ Success: boolean; Results: unknown[]; RowCount: number; TotalRowCount: number; ErrorMessage?: string }> {
        try {
            // Thread the component's provider (multi-provider safe) — NEVER set SQL.
            const runQuery = new RunQuery(this.RunQueryToUse);
            const result = await runQuery.RunQuery(
                {
                    QueryID: query.ID,
                    Parameters: parameters,
                    MaxRows: maxRows,
                    StartRow: startRow,
                },
                this.metadata.CurrentUser,
            );

            if (!result.Success) {
                return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ErrorMessage: result.ErrorMessage || 'Query execution failed.' };
            }

            // Record execution for context continuity (identity only).
            this.lastExecutedQueryId = query.ID;
            this.lastExecutedQueryName = query.Name;

            // Defensive second bound: a provider that ignored MaxRows can never
            // leak more than the cap to the agent.
            const bounded = BoundResultRows(result.Results, maxRows);
            // The TRUE total available, independent of the MaxRows/page cap —
            // this is what answers "how many rows does this query return?".
            const totalRowCount = ResolveTotalRowCount(result.TotalRowCount, bounded.length);
            return { Success: true, Results: bounded, RowCount: bounded.length, TotalRowCount: totalRowCount };
        } catch (e) {
            return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ErrorMessage: e instanceof Error ? e.message : 'Query execution failed.' };
        }
    }

    private async handleRunStoredQueryTool(params: Record<string, unknown>): Promise<QueryExecutionToolResult> {
        const raw = String(params?.['query'] ?? params?.['queryId'] ?? params?.['QueryId'] ?? '');
        const resolved = this.resolveRunnableQuery(raw);
        if (!resolved.ok) return resolved.result;

        const maxRows = NormalizeMaxRows(params?.['MaxRows'], DEFAULT_QUERY_MAX_ROWS);
        const parameters = NormalizeQueryParameters(params?.['Parameters']);

        const exec = await this.executeStoredQuery(resolved.query, maxRows, parameters);
        if (exec.Success) {
            this.publishAgentContext();
        }
        return exec;
    }

    private async handlePageQueryResultsTool(params: Record<string, unknown>): Promise<QueryExecutionToolResult> {
        const raw = String(params?.['query'] ?? params?.['queryId'] ?? params?.['QueryId'] ?? '');
        const resolved = this.resolveRunnableQuery(raw);
        if (!resolved.ok) return resolved.result;

        const { startRow, pageNumber, pageSize } = ComputePaging(params?.['PageNumber'], params?.['PageSize']);
        const parameters = NormalizeQueryParameters(params?.['Parameters']);

        const exec = await this.executeStoredQuery(resolved.query, pageSize, parameters, startRow);
        if (exec.Success) {
            this.publishAgentContext();
        }
        return { ...exec, PageNumber: pageNumber, PageSize: pageSize };
    }

    private toLiveSheetJsonValue(
        value: Parameters<Parameters<NavigationService['SetAgentClientTools']>[1][number]['Handler']>[0][string],
    ): LiveSheetJsonValue {
        if (
            value === null ||
            value === undefined ||
            typeof value === 'string' ||
            typeof value === 'number' ||
            typeof value === 'boolean'
        ) {
            return value;
        }
        if (Array.isArray(value)) {
            return value.map((item) => this.toLiveSheetJsonValue(item));
        }
        if (typeof value === 'object') {
            const out: LiveSheetJsonObject = {};
            for (const [k, v] of Object.entries(value)) {
                out[k] = this.toLiveSheetJsonValue(v);
            }
            return out;
        }
        return String(value);
    }

    private toLiveSheetParameters(
        raw: ReturnType<typeof NormalizeQueryParameters>,
    ): LiveSheetJsonObject | undefined {
        if (!raw) {
            return undefined;
        }
        const out: LiveSheetJsonObject = {};
        for (const [k, v] of Object.entries(raw)) {
            out[k] = this.toLiveSheetJsonValue(v);
        }
        return out;
    }

    private prepareApprovedQuerySheetContext(
        params: Parameters<Parameters<NavigationService['SetAgentClientTools']>[1][number]['Handler']>[0],
    ):
        | {
            ok: true;
            query: MJQueryEntityExtended;
            helper: LiveSheetClientToolHelper;
            title?: string;
            sheetName?: string;
            tableTitle?: string;
            anchorCell?: string;
            existingArtifactId?: string;
            maxRows?: number;
            parameters?: LiveSheetJsonObject;
          }
        | { ok: false; result: LiveSheetToolResult } {
        const raw = String(params?.['query'] ?? params?.['queryId'] ?? params?.['QueryId'] ?? '');
        const resolved = this.resolveRunnableQuery(raw);
        if (!resolved.ok) {
            return { ok: false, result: { Success: false, ErrorMessage: resolved.result.ErrorMessage } };
        }
        if (resolved.query.Status !== 'Approved') {
            return {
                ok: false,
                result: {
                    Success: false,
                    ErrorMessage: `Query "${resolved.query.Name}" has Status="${resolved.query.Status}". Only Approved queries can populate a live sheet.`,
                },
            };
        }
        const helper = CreateLiveSheetHelperForProvider(this.ProviderToUse, this.metadata.CurrentUser);
        if (!helper) {
            return {
                ok: false,
                result: { Success: false, ErrorMessage: 'GraphQL provider or signed-in user context is unavailable.' },
            };
        }
        const opt = (key: string): string | undefined => {
            const v = params?.[key];
            return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
        };
        return {
            ok: true,
            query: resolved.query,
            helper,
            title: opt('title'),
            sheetName: opt('sheetName'),
            tableTitle: opt('tableTitle'),
            anchorCell: opt('anchorCell'),
            existingArtifactId: opt('existingArtifactId'),
            maxRows: typeof params?.['MaxRows'] === 'number'
                ? NormalizeMaxRows(params['MaxRows'], DEFAULT_QUERY_MAX_ROWS)
                : undefined,
            parameters: this.toLiveSheetParameters(NormalizeQueryParameters(params?.['Parameters'])),
        };
    }

    private async handleCreateLiveSheetFromQueryTool(
        params: Parameters<Parameters<NavigationService['SetAgentClientTools']>[1][number]['Handler']>[0],
    ): Promise<LiveSheetToolResult> {
        const ctx = this.prepareApprovedQuerySheetContext(params);
        if (!ctx.ok) return ctx.result;

        const res = await ctx.helper.CreateLiveSheetFromQuery({
            QueryID: ctx.query.ID,
            QueryName: ctx.query.Name,
            Title: ctx.title,
            SheetName: ctx.sheetName,
            TableTitle: ctx.tableTitle,
            Parameters: ctx.parameters,
            MaxRows: ctx.maxRows,
            AnchorCell: ctx.anchorCell,
            ExistingArtifactID: ctx.existingArtifactId,
        });
        if (res.Success) {
            this.lastExecutedQueryId = ctx.query.ID;
            this.lastExecutedQueryName = ctx.query.Name;
            this.publishAgentContext();
        }
        return res;
    }

    private async handleAppendQueryToLiveSheetTool(
        params: Parameters<Parameters<NavigationService['SetAgentClientTools']>[1][number]['Handler']>[0],
    ): Promise<LiveSheetToolResult> {
        const artifactVal = ValidateStringParam(params?.['artifactId'], 'artifactId');
        if (!artifactVal.ok) {
            return { Success: false, ErrorMessage: artifactVal.result.ErrorMessage };
        }
        const ctx = this.prepareApprovedQuerySheetContext(params);
        if (!ctx.ok) return ctx.result;

        const res = await ctx.helper.AppendQueryToLiveSheet({
            ArtifactID: artifactVal.value,
            QueryID: ctx.query.ID,
            QueryName: ctx.query.Name,
            SheetName: ctx.sheetName,
            TableTitle: ctx.tableTitle,
            Parameters: ctx.parameters,
            MaxRows: ctx.maxRows,
            AnchorCell: ctx.anchorCell,
        });
        if (res.Success) {
            this.lastExecutedQueryId = ctx.query.ID;
            this.lastExecutedQueryName = ctx.query.Name;
            this.publishAgentContext();
        }
        return res;
    }

    /**
     * Return a stored query's parameter + result-field definitions so the agent
     * knows what to pass and what it gets back. Read-only — NEVER returns SQL.
     */
    private handleGetQueryMetadataTool(params: Record<string, unknown>): QueryMetadataToolResult {
        const raw = String(params?.['query'] ?? params?.['queryId'] ?? params?.['QueryId'] ?? '');
        if (!raw.trim()) {
            return { Success: false, ErrorMessage: 'A query name or ID is required.' };
        }
        const query = this.resolveQuery(raw);
        if (!query) {
            return { Success: false, ErrorMessage: `No query named or identified by "${raw}" (or you lack permission to view it).` };
        }
        const parameters: QueryParameterMetadata[] = query.QueryParameters.map(p => ({
            Name: p.Name,
            Type: p.Type,
            IsRequired: p.IsRequired === true,
            Description: p.Description ?? null,
        }));
        const fields: string[] = query.QueryFields.map(f => f.Name);
        return {
            Success: true,
            QueryName: query.Name,
            Description: query.Description ?? null,
            Parameters: parameters,
            Fields: fields,
        };
    }

    ngOnDestroy(): void {
        super.ngOnDestroy();
        this.destroy$.next();
        this.destroy$.complete();
        // Ensure any pending debounced settings are flushed
        UserInfoEngine.Instance.FlushPendingSettings();
        // Remove resize listeners if active
        document.removeEventListener('mousemove', this.boundOnResizeMove);
        document.removeEventListener('mouseup', this.boundOnResizeEnd);
        this.detachEditDrawerResizeListeners();
    }

    async GetResourceDisplayName(data: ResourceData): Promise<string> {
        return 'Queries';
    }

    async GetResourceIconClass(data: ResourceData): Promise<string> {
        return 'fa-solid fa-database';
    }

    // ========================================
    // Data Loading
    // ========================================

    private async loadData(forceRefresh = false): Promise<void> {
        try {
            this.isLoading = true;
            this.cdr.markForCheck();

            // Force QueryEngine refresh when explicitly refreshing (user clicked Refresh)
            if (forceRefresh) {
                await QueryEngine.Instance.Config(true);
            }

            // Load all queries from QueryEngine (event-driven cache, returns MJQueryEntityExtended[])
            const qe = QueryEngine.Instance;
            this.Categories = qe.Categories || [];
            this.Queries = (qe.Queries || []).filter(q =>
                q.UserCanRun(this.metadata.CurrentUser).canRun
            );

            this.applyFilters();
            this.buildCategoryTree();
            void this.LoadQueryProjectLinks();

            // Mark data as loaded
            this.dataLoaded = true;

            // Apply initial query params for deep linking
            const params = this.GetQueryParams();
            if (params['queryId']) {
                this.selectQueryById(params['queryId']);
            }

        } catch (error) {
            console.error('Error loading queries:', error);
        } finally {
            this.isLoading = false;
            this.NotifyLoadComplete();
            this.cdr.markForCheck();
            this.publishAgentContext();
        }
    }

    private buildCategoryTree(): void {
        const categoryMap = new Map<string, CategoryNode>();

        // Use filtered queries (status + search filters applied)
        const visibleQueries = this.FilteredQueries;
        const queriesByCategory = GroupByUUID(visibleQueries, q => q.CategoryID);

        // Create nodes for all categories, restoring expanded state
        for (const category of this.Categories) {
            const queriesInCategory = queriesByCategory.Get(category.ID) ?? [];
            categoryMap.set(category.ID, {
                category,
                children: [],
                queries: queriesInCategory,
                expanded: this.expandedState.get(category.ID) ?? false,
                level: 0
            });
        }

        // Build tree structure
        const roots: CategoryNode[] = [];
        for (const category of this.Categories) {
            const node = categoryMap.get(category.ID)!;
            if (category.ParentID) {
                const parent = categoryMap.get(category.ParentID);
                if (parent) {
                    node.level = parent.level + 1;
                    parent.children.push(node);
                } else {
                    roots.push(node);
                }
            } else {
                roots.push(node);
            }
        }

        // Add uncategorized queries to a virtual root
        const uncategorizedQueries = visibleQueries.filter(q => !q.CategoryID);
        if (uncategorizedQueries.length > 0) {
            const uncategorizedCategory = {
                ID: '__uncategorized__',
                Name: 'Uncategorized',
                Description: 'Queries without a category'
            } as unknown as MJQueryCategoryEntity;
            roots.push({
                category: uncategorizedCategory,
                children: [],
                queries: uncategorizedQueries,
                expanded: this.expandedState.get('__uncategorized__') ?? false,
                level: 0
            });
        }

        // Sort children recursively
        const sortNodes = (nodes: CategoryNode[]): void => {
            nodes.sort((a, b) => a.category.Name.localeCompare(b.category.Name));
            for (const node of nodes) {
                node.queries.sort((a, b) => a.Name.localeCompare(b.Name));
                sortNodes(node.children);
            }
        };
        sortNodes(roots);

        this.CategoryTree = roots;
    }

    // ========================================
    // Search
    // ========================================

    public OnSearchChange(value: string): void {
        this.SearchText = value;
        this.applyFilters();
        this.buildCategoryTree();

        // Expand all categories when searching so results are visible
        if (value) {
            this.ExpandAll();
        }

        this.cdr.markForCheck();
        this.publishAgentContext();
    }

    /** @deprecated Use {@link OnSearchChange}. */
    public onSearchChange(value: string): void {
      return this.OnSearchChange(value);
    }

    public ClearSearch(): void {
        this.SearchText = '';
        this.applyFilters();
        this.buildCategoryTree();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link ClearSearch}. */
    public clearSearch(): void {
      return this.ClearSearch();
    }

    // ========================================
    // Status Filters
    // ========================================

    /** Toggle a status filter on/off and rebuild the tree */
    public ToggleStatusFilter(status: string): void {
        this.StatusFilters[status] = !this.StatusFilters[status];
        this.applyFilters();
        this.buildCategoryTree();
        this.saveStatusFilters();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link ToggleStatusFilter}. */
    public toggleStatusFilter(status: string): void {
      return this.ToggleStatusFilter(status);
    }

    /** Get the count of queries with a given status */
    public GetStatusCount(status: string): number {
        return this.Queries.filter(q => q.Status === status).length;
    }

    /** @deprecated Use {@link GetStatusCount}. */
    public getStatusCount(status: string): number {
      return this.GetStatusCount(status);
    }

    /** Get the CSS color for a query status */
    public GetStatusColor(status: string): string {
        switch (status) {
            case 'Approved':  return 'var(--mj-status-success)';
            case 'Pending':   return 'var(--mj-status-warning)';
            case 'Rejected':  return 'var(--mj-status-error)';
            case 'Expired':   return 'var(--mj-text-muted)';
            default:          return 'var(--mj-text-muted)';
        }
    }

    /** @deprecated Use {@link GetStatusColor}. */
    public getStatusColor(status: string): string {
      return this.GetStatusColor(status);
    }

    /** Get the Font Awesome icon for a query status */
    public GetStatusIcon(status: string): string {
        switch (status) {
            case 'Approved':  return 'fa-check-circle';
            case 'Pending':   return 'fa-clock';
            case 'Rejected':  return 'fa-times-circle';
            case 'Expired':   return 'fa-archive';
            default:          return 'fa-question-circle';
        }
    }

    /** @deprecated Use {@link GetStatusIcon}. */
    public getStatusIcon(status: string): string {
      return this.GetStatusIcon(status);
    }

    public ToggleSemanticFinder(): void {
        this.ShowSemanticFinder = !this.ShowSemanticFinder;
        this.cdr.markForCheck();
    }

    public OnSemanticQueryPicked(event: ViewQueryPickerSelectionEvent): void {
        if (!event || event.Kind !== 'query') {
            return;
        }
        const match = this.Queries.find(q => UUIDsEqual(q.ID, event.Id));
        if (match) {
            this.SelectQuery(match);
            this.ShowSemanticFinder = false;
            this.cdr.markForCheck();
        }
    }

    /** Apply both status and search filters to produce filteredQueries */
    private applyFilters(): void {
        // First filter by status
        let result = this.Queries.filter(q => this.StatusFilters[q.Status] === true);

        // Filter by selected Cross-App Project when active
        if (this.SelectedProjectId) {
            const selectedProjectSet = new UUIDSet([this.SelectedProjectId]);
            result = result.filter(q =>
                (this.ProjectsByQueryId.Get(q.ID) ?? []).some(p => selectedProjectSet.Has(p.ProjectID))
            );
        }

        // Then filter by search text
        if (this.SearchText.trim()) {
            const searchLower = this.SearchText.toLowerCase();
            result = result.filter(q =>
                q.Name.toLowerCase().includes(searchLower) ||
                q.Description?.toLowerCase().includes(searchLower) ||
                q.Category?.toLowerCase().includes(searchLower)
            );
        }

        this.FilteredQueries = result;
        this.filteredQueryIds = new Set(result.map(q => q.ID.toLowerCase()));
    }

    public async LoadQueryProjectLinks(): Promise<void> {
        const provider = this.ProviderToUse;
        const user = provider?.CurrentUser;
        if (!provider || !user) {
            return;
        }
        try {
            const [projects, linksMap] = await Promise.all([
                ProjectHubEngine.Instance.LoadAccessibleProjects({ IncludeArchived: false }, user, provider),
                this.Queries.length > 0
                    ? ProjectHubEngine.Instance.GetProjectsForRecords(
                        'MJ: Queries',
                        this.Queries.map(q => q.ID),
                        user,
                        provider,
                    )
                    : Promise.resolve(new UUIDMap<ProjectRecordLinkSummary[]>()),
            ]);
            this.AccessibleProjects = projects;
            this.ProjectsByQueryId = linksMap;
            if (this.SelectedProjectId) {
                this.applyFilters();
                this.buildCategoryTree();
            }
            this.cdr.markForCheck();
        } catch {
            this.AccessibleProjects = [];
        }
    }

    public GetProjectsForQuery(queryId: string): ProjectRecordLinkSummary[] {
        return this.ProjectsByQueryId.Get(queryId) ?? [];
    }

    public OnProjectFilterChange(projectId: string): void {
        this.SelectedProjectId = projectId ?? '';
        this.applyFilters();
        this.buildCategoryTree();
        if (this.SelectedProjectId) {
            this.ExpandAll();
        }
        this.cdr.markForCheck();
    }

    public OpenLinkSelectedQueryToProject(): void {
        if (!this.SelectedQuery) {
            return;
        }
        this.ShowLinkQueryToProject = true;
        this.cdr.markForCheck();
    }

    public OpenProjectRecord(projectId: string): void {
        this.navigationService?.OpenEntityRecord('MJ: Projects', CompositeKey.FromID(projectId));
    }

    public async OnQueryProjectLinkChanged(): Promise<void> {
        await this.LoadQueryProjectLinks();
    }

    /** Load saved status filter preferences */
    private loadSavedStatusFilters(): void {
        const saved = UserInfoEngine.Instance.GetSetting(QueryBrowserResourceComponent.STATUS_FILTERS_KEY);
        if (saved) {
            try {
                const parsed = JSON.parse(saved);
                // Merge saved values onto defaults (preserves any new statuses added later)
                for (const key of Object.keys(this.StatusFilters)) {
                    if (typeof parsed[key] === 'boolean') {
                        this.StatusFilters[key] = parsed[key];
                    }
                }
            } catch {
                // Ignore invalid JSON, keep defaults
            }
        }
    }

    /** Save status filter preferences with debouncing */
    private saveStatusFilters(): void {
        UserInfoEngine.Instance.SetSettingDebounced(
            QueryBrowserResourceComponent.STATUS_FILTERS_KEY,
            JSON.stringify(this.StatusFilters)
        );
    }

    /** Load saved expanded/collapsed state for category nodes */
    private loadSavedExpandedState(): void {
        const saved = UserInfoEngine.Instance.GetSetting(QueryBrowserResourceComponent.EXPANDED_STATE_KEY);
        if (saved) {
            try {
                const parsed: Record<string, boolean> = JSON.parse(saved);
                for (const [key, value] of Object.entries(parsed)) {
                    if (typeof value === 'boolean') {
                        this.expandedState.set(key, value);
                    }
                }
            } catch {
                // Ignore invalid JSON, start fresh
            }
        }
    }

    /** Save expanded/collapsed state with debouncing */
    private saveExpandedState(): void {
        const obj: Record<string, boolean> = {};
        for (const [key, value] of this.expandedState.entries()) {
            obj[key] = value;
        }
        UserInfoEngine.Instance.SetSettingDebounced(
            QueryBrowserResourceComponent.EXPANDED_STATE_KEY,
            JSON.stringify(obj)
        );
    }

    // ========================================
    // Tree Navigation
    // ========================================

    public ToggleExpand(node: CategoryNode, event?: Event): void {
        if (event) {
            event.stopPropagation();
        }
        node.expanded = !node.expanded;
        this.expandedState.set(node.category.ID, node.expanded);
        // Track the most recently expanded folder as the active category context
        if (node.expanded && node.category.ID !== '__uncategorized__') {
            this.activeCategoryID = node.category.ID;
        }
        this.saveExpandedState();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link ToggleExpand}. */
    public toggleExpand(node: CategoryNode, event?: Event): void {
      return this.ToggleExpand(node, event);
    }

    public ExpandAll(): void {
        const expand = (nodes: CategoryNode[]): void => {
            for (const node of nodes) {
                node.expanded = true;
                this.expandedState.set(node.category.ID, true);
                expand(node.children);
            }
        };
        expand(this.CategoryTree);
        this.saveExpandedState();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link ExpandAll}. */
    public expandAll(): void {
      return this.ExpandAll();
    }

    public CollapseAll(): void {
        const collapse = (nodes: CategoryNode[]): void => {
            for (const node of nodes) {
                node.expanded = false;
                this.expandedState.set(node.category.ID, false);
                collapse(node.children);
            }
        };
        collapse(this.CategoryTree);
        this.saveExpandedState();
        this.cdr.markForCheck();
    }

    /** @deprecated Use {@link CollapseAll}. */
    public collapseAll(): void {
      return this.CollapseAll();
    }

    public SelectQuery(query: MJQueryEntityExtended, event?: Event): void {
        if (event) {
            event.stopPropagation();
        }
        const changed = !UUIDsEqual(this.SelectedQuery?.ID, query.ID);
        this.SelectedQuery = query;
        if (changed) {
            // New selection — the viewer will re-run; clear any prior run state.
            this.resetSelectedQueryRunState();
        }
        if (query.CategoryID) {
            this.activeCategoryID = query.CategoryID;
        }
        this.UpdateQueryParams({ queryId: query.ID });
        this.NotifyDisplayNameChanged(query.Name || 'Query');
        this.cdr.markForCheck();
        this.publishAgentContext();
    }

    /** @deprecated Use {@link SelectQuery}. */
    public selectQuery(query: MJQueryEntityExtended, event?: Event): void {
      return this.SelectQuery(query, event);
    }

    public IsQueryVisible(query: MJQueryEntityExtended): boolean {
        if (!this.SearchText && !this.SelectedProjectId) return true;
        return this.filteredQueryIds.has(query.ID.toLowerCase());
    }

    /** @deprecated Use {@link IsQueryVisible}. */
    public isQueryVisible(query: MJQueryEntityExtended): boolean {
      return this.IsQueryVisible(query);
    }

    public HasVisibleContent(node: CategoryNode): boolean {
        if (!this.SearchText && !this.SelectedProjectId) return true;

        // Check if any queries in this category match
        if (node.queries.some(q => this.IsQueryVisible(q))) {
            return true;
        }

        // Check if any child categories have visible content
        return node.children.some(child => this.HasVisibleContent(child));
    }

    /** @deprecated Use {@link HasVisibleContent}. */
    public hasVisibleContent(node: CategoryNode): boolean {
      return this.HasVisibleContent(node);
    }

    // ========================================
    // Query Viewer Events
    // ========================================

    public OnEntityLinkClick(event: QueryEntityLinkClickEvent): void {
        // Look up the entity's actual primary key field name from metadata
        const entity = this.metadata.Entities.find(e => e.Name === event.entityName);
        // Bare value or "F1|v1||F2|v2" segment — resolved against the entity's real key column(s)
        const compositeKey = CompositeKey.FromURLSegment(entity, event.recordId);
        this.navigationService.OpenEntityRecord(event.entityName, compositeKey);
    }

    /** @deprecated Use {@link OnEntityLinkClick}. */
    public onEntityLinkClick(event: QueryEntityLinkClickEvent): void {
      return this.OnEntityLinkClick(event);
    }

    public OnRowDoubleClick(event: QueryRowClickEvent): void {
        // Could show record details or other action
    }

    /** @deprecated Use {@link OnRowDoubleClick}. */
    public onRowDoubleClick(event: QueryRowClickEvent): void {
      return this.OnRowDoubleClick(event);
    }

    /**
     * Capture the embedded viewer's executed row count when it finishes running
     * the SELECTED query (auto-run on select, or user-run). We read the TRUE
     * total (TotalRowCount, falling back to the returned row count) so the agent
     * can answer "how many rows?" from context without re-running.
     *
     * 🚨 SAFETY: we store ONLY the count + a has-run flag here — never the SQL,
     * never the result rows. The published context honors the same boundary.
     */
    public OnViewerQueryComplete(result: RunQueryResult): void {
        this.selectedQueryHasRun = true;
        this.selectedQueryRowCount = ResolveTotalRowCount(result?.TotalRowCount, result?.RowCount ?? 0);
        this.publishAgentContext();
    }

    /** @deprecated Use {@link OnViewerQueryComplete}. */
    public onViewerQueryComplete(result: RunQueryResult): void {
      return this.OnViewerQueryComplete(result);
    }

    /**
     * Reset the SELECTED query's executed-run state. Called whenever the
     * selection changes so the published context never reports a stale row count
     * for a freshly-selected (not-yet-run) query.
     */
    private resetSelectedQueryRunState(): void {
        this.selectedQueryHasRun = false;
        this.selectedQueryRowCount = null;
    }

    /** Opens a drill-down target View or Query in a full Explorer tab. */
    public OnDrilldownNavigateRequested(event: DrilldownNavigateRequest): void {
      this.navigationService.OpenDrilldownTarget(event);
    }

    public OnOpenQueryRecord(event: { queryId: string; queryName: string }): void {
        // Open the Query entity record using navigation service
        this.navigationService.OpenEntityRecord('MJ: Queries', CompositeKey.FromID(event.queryId));
    }

    /** @deprecated Use {@link OnOpenQueryRecord}. */
    public onOpenQueryRecord(event: { queryId: string; queryName: string }): void {
      return this.OnOpenQueryRecord(event);
    }

    public OnCompositionTokenClick(event: CompositionTokenClickEvent): void {
        // Find the referenced query by matching name and category path
        const targetQuery = this.findQueryByCompositionPath(event.FullPath);
        if (targetQuery) {
            this.expandTreeToQuery(targetQuery);
            this.SelectQuery(targetQuery);
        } else {
            // Query not in the current list — could be filtered out or in a different status
            console.warn(`Composition target query not found: "${event.FullPath}"`);
        }
    }

    /** @deprecated Use {@link OnCompositionTokenClick}. */
    public onCompositionTokenClick(event: CompositionTokenClickEvent): void {
      return this.OnCompositionTokenClick(event);
    }

    /**
     * Find a query by its composition path (e.g., "Demos/Active Users" or parameterized "Common/Lookup(Term=a)").
     * Delegates to the shared {@link ResolveQueryByCompositionPath} helper from `@memberjunction/ng-query-viewer`.
     */
    private findQueryByCompositionPath(fullPath: string): MJQueryEntityExtended | null {
        return ResolveQueryByCompositionPath(fullPath, this.Queries);
    }

    /**
     * Expand category tree nodes to reveal a specific query.
     */
    private expandTreeToQuery(query: MJQueryEntityExtended): void {
        const expandInNodes = (nodes: CategoryNode[]): boolean => {
            for (const node of nodes) {
                // Check if this node directly contains the query
                if (node.queries.some(q => UUIDsEqual(q.ID, query.ID))) {
                    node.expanded = true;
                    return true;
                }
                // Check children recursively
                if (expandInNodes(node.children)) {
                    node.expanded = true;
                    return true;
                }
            }
            return false;
        };

        expandInNodes(this.CategoryTree);
        this.cdr.markForCheck();
    }

    /** No-results message for the query list (echoes the search term). */
    public get NoQueryResultsMessage(): string {
        return `No queries match "${this.SearchText}".`;
    }

    /** True when the current user has permission to create new queries. */
    public get CanCreateQuery(): boolean {
        const entity = typeof this.activeProvider?.EntityByName === 'function' ? this.activeProvider.EntityByName('MJ: Queries') : undefined;
        const user = this.activeProvider.CurrentUser;
        if (!entity || !user) return false;
        return entity.GetUserPermisions(user).CanCreate;
    }

    // ========================================
    // Refresh metadata (the selected query, a category, or all)
    // ========================================

    public ShowRefreshDialog = false;
    public RefreshScope: QueryRefreshScope | null = null;
    public RefreshScopeLabel = '';

    /** Refreshes the metadata of one query (the selected one). */
    public OpenRefreshForQuery(query: MJQueryEntityExtended): void {
        this.openRefresh({ Kind: 'Queries', QueryIDs: [query.ID] }, `Query “${query.Name}”`);
    }

    /** Refreshes the metadata of every query in a category and the categories below it. */
    public OpenRefreshForCategory(node: CategoryNode, event?: Event): void {
        event?.stopPropagation();
        const path = this.categoryPathOf(node.category);
        if (!path) return;
        this.openRefresh({ Kind: 'Category', CategoryPath: path }, `Category “${path}” and its subcategories`);
    }

    /** Refreshes the metadata of every query the user can read. */
    public OpenRefreshForAll(): void {
        this.openRefresh({ Kind: 'All' }, 'All queries');
    }

    public OnRefreshDialogClosed(): void {
        this.ShowRefreshDialog = false;
        this.cdr.markForCheck();
    }

    /** A refresh was applied: reload the list, keeping the selected query selected. */
    public async OnRefreshApplied(): Promise<void> {
        const selectedID = this.SelectedQuery?.ID ?? null;
        await this.loadData(true);
        if (selectedID) {
            const refreshed = this.Queries.find(q => UUIDsEqual(q.ID, selectedID));
            if (refreshed) this.SelectedQuery = refreshed;
        }
        this.cdr.markForCheck();
    }

    /** A query named in the refresh report: close the dialog and select it. */
    public OnRefreshOpenQuery(queryID: string): void {
        const query = this.Queries.find(q => UUIDsEqual(q.ID, queryID));
        this.ShowRefreshDialog = false;
        if (query) {
            this.expandCategoryForQuery(query);
            this.SelectQuery(query);
        }
        this.cdr.markForCheck();
    }

    private openRefresh(scope: QueryRefreshScope, label: string): void {
        this.RefreshScope = scope;
        this.RefreshScopeLabel = label;
        this.ShowRefreshDialog = true;
        this.cdr.markForCheck();
    }

    /** A category's full path (`Parent/Child`), as the refresh operation selects categories. */
    private categoryPathOf(category: MJQueryCategoryEntity): string {
        const byID = IndexByUUID(this.Categories);
        const segments: string[] = [];
        const seen = new UUIDSet();
        let current: MJQueryCategoryEntity | undefined = category;
        while (current && !seen.Has(current.ID)) {
            seen.Add(current.ID);
            segments.unshift(current.Name);
            current = current.ParentID ? byID.Get(current.ParentID) : undefined;
        }
        return segments.join('/');
    }

    /**
     * Shows why a drawer save failed: the server's findings (rule code, line, column, fix) when the
     * query's rules refused it, otherwise the server's message.
     */
    private showDrawerSaveFailure(message: string | null | undefined): void {
        const parsed = ParseQuerySaveMessage(message);
        const isRuleRefusal = parsed.Diagnostics.some(d => d.Code !== null);
        this.DrawerSaveDiagnostics = isRuleRefusal ? [...parsed.Diagnostics] : [];
        this.DrawerSaveError = isRuleRefusal
            ? (parsed.Headline ?? 'The query was not saved:')
            : (message?.trim() || 'Save failed. Please check your inputs and try again.');
    }

    /**
     * True when the current user may edit every query: Update on `MJ: Queries` that no row filter
     * narrows. The bulk refreshes, which write every query they cover, need this.
     */
    public get CanEditAllQueries(): boolean {
        const entity = typeof this.activeProvider?.EntityByName === 'function' ? this.activeProvider.EntityByName('MJ: Queries') : undefined;
        const user = this.activeProvider.CurrentUser;
        if (!entity || !user) return false;
        return entity.GetUserPermisions(user).CanUpdate && entity.UserExemptFromRowLevelSecurity(user, EntityPermissionType.Update);
    }

    /**
     * True when the current user may edit this query: requires entity Update permission,
     * either RLS exemption or ownership (`OwnerUserID`), AND record-level `CheckPermissions(Update)`
     * when present on the `BaseEntity` instance.
     */
    public CanEditQuery(query: MJQueryEntityExtended): boolean {
        return CanUserEditQuery(query, this.activeProvider?.CurrentUser ?? null, this.activeProvider);
    }

    /** True when the active drawer mode is permitted to persist changes. */
    public get CanSaveDrawer(): boolean {
        if (this.DrawerMode === 'create') {
            return this.CanCreateQuery;
        }
        if (this.drawerEditingQuery) {
            return this.CanEditQuery(this.drawerEditingQuery);
        }
        if (this.DrawerQueryId) {
            const match = this.Queries.find((q) => UUIDsEqual(q.ID, this.DrawerQueryId));
            if (match) return this.CanEditQuery(match);
        }
        return this.CanEditAllQueries;
    }

    /**
     * The child entities a metadata refresh rewrites. The server refuses a refresh unless the user
     * has Create, Update and Delete on each (`UserCanRefreshQueries`), so the buttons ask the same.
     */
    private static readonly REFRESH_CHILD_ENTITIES = ['MJ: Query Fields', 'MJ: Query Parameters', 'MJ: Query Entities', 'MJ: Query Dependencies'];

    /** Whether the current user may write every row a metadata refresh rewrites. */
    private get canWriteRefreshRows(): boolean {
        const user = this.activeProvider.CurrentUser;
        if (!user) return false;
        return QueryBrowserResourceComponent.REFRESH_CHILD_ENTITIES.every(name => {
            const permissions = typeof this.activeProvider?.EntityByName === 'function' ? this.activeProvider.EntityByName(name)?.GetUserPermisions(user) : undefined;
            return !!permissions && permissions.CanCreate && permissions.CanUpdate && permissions.CanDelete;
        });
    }

    /** True when the current user may refresh the metadata of every query (the bulk refreshes). */
    public get CanRefreshAllQueries(): boolean {
        return this.CanEditAllQueries && this.canWriteRefreshRows;
    }

    /** True when the current user may refresh this query's metadata. */
    public CanRefreshQuery(query: MJQueryEntityExtended): boolean {
        return this.CanEditQuery(query) && this.canWriteRefreshRows;
    }

    // ========================================
    // Drawer — Open / Close
    // ========================================

    /** Close the drawer when Escape is pressed (if open). */
    @HostListener('document:keydown.escape')
    public OnEscapeKey(): void {
        if (this.ShowQueryDrawer) {
            void this.CloseDrawer();
        }
    }

    /** Open the drawer in create mode, optionally pre-selecting a category. */
    public OpenCreateDrawer(categoryID?: string): void {
        if (!this.CanCreateQuery) return;
        this.loadSavedEditDrawerWidth();
        this.drawerEditingQuery = null;
        this.DrawerMode = 'create';
        this.DrawerQueryId = null;
        this.DrawerName = '';
        this.DrawerSQL = '';
        this.DrawerDescription = '';
        // Default to the explicit category, or the most recently active category
        this.DrawerCategoryID = categoryID ?? this.activeCategoryID ?? '';
        this.DrawerStatus = 'Pending';
        this.drawerLoadedStatus = null;
        this.DrawerReusable = false;
        this.DrawerNameError = false;
        this.DrawerSaveError = null;
        this.DrawerSaveDiagnostics = [];
        this.captureDrawerSnapshot();
        this.ShowQueryDrawer = true;
        this.cdr.markForCheck();
        setTimeout(() => this.drawerSqlEditor?.setValue(''), 0);
    }

    /**
     * Open the drawer in edit mode, pre-populated from a MJQueryEntityExtended.
     * Stops event propagation so clicking the edit icon doesn't also select the query.
     */
    public OpenEditDrawer(query: MJQueryEntityExtended, event?: Event): void {
        if (event) event.stopPropagation();
        if (!this.CanEditQuery(query)) return;
        this.loadSavedEditDrawerWidth();
        this.drawerEditingQuery = query;
        this.DrawerMode = 'edit';
        this.DrawerQueryId = query.ID;
        this.DrawerName = query.Name ?? '';
        this.DrawerSQL = query.SQL ?? '';
        this.DrawerDescription = query.Description ?? '';
        this.DrawerCategoryID = query.CategoryID ?? '';
        this.DrawerStatus = query.Status ?? 'Pending';
        this.drawerLoadedStatus = query.Status ?? null;
        this.DrawerReusable = query.Reusable ?? false;
        this.DrawerNameError = false;
        this.DrawerSaveError = null;
        this.DrawerSaveDiagnostics = [];
        this.captureDrawerSnapshot();
        this.ShowQueryDrawer = true;
        this.cdr.markForCheck();
        setTimeout(() => this.drawerSqlEditor?.setValue(this.DrawerSQL), 0);
    }

    /**
     * Close the drawer. If dirty, ask for confirmation unless force=true.
     */
    public async CloseDrawer(force = false): Promise<void> {
        if (!force && this.IsDrawerDirty) {
            if (!(await this.confirmService.Confirm('You have unsaved changes. Discard them?'))) return;
        }
        this.ShowQueryDrawer = false;
        this.cdr.markForCheck();
    }

    /** Close drawer when clicking the backdrop. */
    public OnDrawerBackdropClick(): void {
        void this.CloseDrawer();
    }

    // ========================================
    // Drawer — Form Helpers
    // ========================================

    /** Update DrawerSQL when the code editor emits a change. */
    public OnDrawerSQLChange(value: string): void {
        this.DrawerSQL = value;
    }

    /** Update DrawerCategoryID when the tree dropdown selection changes. */
    public OnDrawerCategoryChange(value: CompositeKey | CompositeKey[] | null): void {
        if (value instanceof CompositeKey && value.HasValue) {
            this.DrawerCategoryID = value.KeyValuePairs[0]?.Value ?? '';
        } else {
            this.DrawerCategoryID = '';
        }
    }

    private get currentDrawerSnapshot(): string {
        return JSON.stringify({
            name: this.DrawerName,
            sql: this.DrawerSQL,
            description: this.DrawerDescription,
            categoryID: this.DrawerCategoryID,
            status: this.DrawerStatus,
            reusable: this.DrawerReusable,
        });
    }

    private captureDrawerSnapshot(): void {
        this.initialDrawerSnapshot = this.currentDrawerSnapshot;
    }

    public get IsDrawerDirty(): boolean {
        return this.currentDrawerSnapshot !== this.initialDrawerSnapshot;
    }

    // ========================================
    // Drawer — Save
    // ========================================

    /** Save the drawer form (create or edit). */
    public async SaveDrawer(): Promise<void> {
        this.DrawerNameError = !this.DrawerName.trim();
        this.DrawerSaveError = null;
        this.DrawerSaveDiagnostics = [];
        if (this.DrawerNameError) {
            this.cdr.markForCheck();
            return;
        }
        if (!this.CanSaveDrawer) {
            this.DrawerSaveError = 'You do not have permission to save this query.';
            this.cdr.markForCheck();
            return;
        }
        if (this.DrawerStatus === 'Approved' && !this.CanApproveQueries && this.drawerLoadedStatus !== 'Approved') {
            this.DrawerSaveError = 'You do not have permission to approve queries.';
            this.cdr.markForCheck();
            return;
        }

        this.IsSavingDrawer = true;
        this.cdr.markForCheck();

        try {
            const entity = await this.activeProvider.GetEntityObject<MJQueryEntityExtended>(
                'MJ: Queries',
                this.activeProvider.CurrentUser,
            );

            if (this.DrawerMode === 'edit' && this.DrawerQueryId) {
                const loaded = await entity.Load(this.DrawerQueryId);
                if (!loaded) {
                    this.DrawerSaveError = 'Could not load query record. Please refresh and try again.';
                    return;
                }
                if (typeof entity.CheckPermissions === 'function' && !entity.CheckPermissions(EntityPermissionType.Update, false)) {
                    this.DrawerSaveError = 'You do not have permission to update this query.';
                    return;
                }
            }

            entity.Name = this.DrawerName.trim();
            entity.SQL = this.DrawerSQL;
            entity.Description = this.DrawerDescription;
            entity.CategoryID = this.DrawerCategoryID || null;
            entity.Status = this.DrawerStatus;
            entity.Reusable = this.DrawerReusable;

            const saved = await entity.Save();
            if (saved) {
                const savedId = entity.ID;
                this.ShowQueryDrawer = false;
                await this.loadData(true);
                const refreshed = this.Queries.find(q => UUIDsEqual(q.ID, savedId));
                if (refreshed) {
                    this.SelectedQuery = refreshed;
                    this.expandCategoryForQuery(refreshed);
                    this.UpdateQueryParams({ queryId: refreshed.ID });
                }
            } else {
                this.showDrawerSaveFailure(entity.LatestResult?.Message || entity.LatestResult?.CompleteMessage);
            }
        } catch (e) {
            console.error('Error saving query:', e);
            this.DrawerSaveError = 'An unexpected error occurred while saving.';
        } finally {
            this.IsSavingDrawer = false;
            this.cdr.markForCheck();
        }
    }

    // ========================================
    // Drawer — Open Full Record
    // ========================================

    /** Open the full entity form in a new tab (for sub-entity management). */
    public OpenFullRecord(): void {
        if (!this.DrawerQueryId) return;
        this.navigationService.OpenEntityRecord(
            'MJ: Queries',
            CompositeKey.FromID(this.DrawerQueryId)
        );
        void this.CloseDrawer(true);
    }

    // ========================================
    // Query Favorites (`MJ: User Favorites`)
    // ========================================

    /** Returns true when `query` is starred in the current user's `MJ: User Favorites`. */
    public IsQueryFavorite(query: MJQueryEntityExtended | null | undefined): boolean {
        return Boolean(query?.ID && this.favoriteQueryIds.Has(query.ID));
    }

    /** Currently visible queries that are starred by the signed-in user. */
    public get FavoriteQueries(): MJQueryEntityExtended[] {
        return this.FilteredQueries.filter((q) => this.favoriteQueryIds.Has(q.ID));
    }

    /** Toggles expansion of the pinned Favorites section in the left rail. */
    public ToggleFavoritesSection(): void {
        this.FavoritesSectionExpanded = !this.FavoritesSectionExpanded;
        this.cdr.markForCheck();
    }

    /** Loads the user's favorited `MJ: Queries` IDs from `UserInfoEngine.Instance.UserFavorites`. */
    public LoadFavoriteQueries(): void {
        this.loadFavoriteQueries();
        this.subscribeToFavoriteChanges();
    }

    private subscribeToFavoriteChanges(): void {
        if (this.subscribedToFavoriteChanges || !this.destroy$) return;
        this.subscribedToFavoriteChanges = true;
        this.userInfoEngine?.DataChange$
            ?.pipe(takeUntil(this.destroy$))
            .subscribe(() => this.loadFavoriteQueries());
    }

    private loadFavoriteQueries(): void {
        const queriesEntity = this.activeProvider?.EntityByName?.('MJ: Queries');
        if (!queriesEntity) return;
        const favs = this.userInfoEngine?.UserFavorites ?? [];
        const next = new UUIDSet();
        for (const fav of favs) {
            if (!UUIDsEqual(fav.EntityID, queriesEntity.ID) || !fav.RecordID) continue;
            const parsedKey = CompositeKey.FromURLSegment(queriesEntity, fav.RecordID);
            const idVal = parsedKey.KeyValuePairs[0]?.Value ?? fav.RecordID;
            if (idVal) next.Add(idVal);
        }
        this.favoriteQueryIds = next;
        this.cdr.markForCheck();
    }

    /** Toggles a query's favorite status via MJ's canonical `SetRecordFavoriteStatus` API. */
    public async ToggleQueryFavorite(query: MJQueryEntityExtended, event?: Event): Promise<void> {
        event?.stopPropagation();
        const user = this.activeProvider?.CurrentUser;
        if (!query?.ID || !user) return;

        const wasFavorite = this.favoriteQueryIds.Has(query.ID);
        const nextFavorite = !wasFavorite;
        if (nextFavorite) {
            this.favoriteQueryIds.Add(query.ID);
        } else {
            this.favoriteQueryIds.Delete(query.ID);
        }
        this.cdr.markForCheck();

        try {
            await this.activeProvider.SetRecordFavoriteStatus(
                user.ID,
                'MJ: Queries',
                CompositeKey.FromID(query.ID),
                nextFavorite,
                user,
            );
        } catch (err) {
            console.error('Failed to update query favorite status:', err);
            if (wasFavorite) {
                this.favoriteQueryIds.Add(query.ID);
            } else {
                this.favoriteQueryIds.Delete(query.ID);
            }
            this.cdr.markForCheck();
        }
    }

    /** Opens the currently selected query in the full `MJ: Queries` entity form. */
    public OpenSelectedQueryFullRecord(): void {
        if (!this.SelectedQuery?.ID) return;
        this.navigationService.OpenEntityRecord(
            'MJ: Queries',
            CompositeKey.FromID(this.SelectedQuery.ID)
        );
    }

    // ========================================
    // Edit Query Slide-In Drawer Resize
    // ========================================

    public get MinEditDrawerWidthPx(): number {
        return DRAWER_RESIZE_MIN_WIDTH_PX;
    }

    public get MaxEditDrawerWidthPx(): number {
        return MaxDrawerWidthPx(this.getViewportWidthPx());
    }

    public OnEditDrawerResizeStart(event: MouseEvent): void {
        event.preventDefault();
        this.IsResizingEditDrawer = true;
        this.cdr.markForCheck();
        this.zone.runOutsideAngular(() => {
            document.addEventListener('mousemove', this.boundOnEditDrawerResizeMove);
            document.addEventListener('mouseup', this.boundOnEditDrawerResizeEnd);
        });
    }

    public OnEditDrawerResizeKeydown(event: KeyboardEvent): void {
        const nextWidth = ComputeDrawerKeyboardWidthPx(
            event.key,
            event.shiftKey,
            this.EditDrawerWidthPx,
            QueryBrowserResourceComponent.DEFAULT_EDIT_DRAWER_WIDTH_PX,
            this.getViewportWidthPx(),
        );
        if (nextWidth === null) return;
        event.preventDefault();
        this.EditDrawerWidthPx = nextWidth;
        this.persistEditDrawerWidth();
        this.cdr.markForCheck();
    }

    public ResetEditDrawerWidth(): void {
        this.EditDrawerWidthPx = ClampDrawerWidthPx(
            QueryBrowserResourceComponent.DEFAULT_EDIT_DRAWER_WIDTH_PX,
            this.getViewportWidthPx(),
        );
        this.persistEditDrawerWidth();
        this.cdr.markForCheck();
    }

    private loadSavedEditDrawerWidth(): void {
        const raw = this.userInfoEngine.GetSetting(QueryBrowserResourceComponent.EDIT_DRAWER_WIDTH_SETTING_KEY);
        this.EditDrawerWidthPx = ParseSavedDrawerWidthPx(
            raw,
            QueryBrowserResourceComponent.DEFAULT_EDIT_DRAWER_WIDTH_PX,
            this.getViewportWidthPx(),
        );
    }

    private persistEditDrawerWidth(): void {
        this.userInfoEngine.SetSettingDebounced(
            QueryBrowserResourceComponent.EDIT_DRAWER_WIDTH_SETTING_KEY,
            String(this.EditDrawerWidthPx),
        );
    }

    private onEditDrawerResizeMove(event: MouseEvent): void {
        if (!this.IsResizingEditDrawer) return;
        const viewport = this.getViewportWidthPx();
        const nextWidth = ClampDrawerWidthPx(viewport - event.clientX, viewport);
        if (nextWidth === this.EditDrawerWidthPx) return;
        this.zone.run(() => {
            this.EditDrawerWidthPx = nextWidth;
            this.cdr.markForCheck();
        });
    }

    private onEditDrawerResizeEnd(): void {
        if (!this.IsResizingEditDrawer) return;
        this.detachEditDrawerResizeListeners();
        this.persistEditDrawerWidth();
        this.zone.run(() => {
            this.IsResizingEditDrawer = false;
            this.cdr.markForCheck();
        });
    }

    private detachEditDrawerResizeListeners(): void {
        if (typeof document !== 'undefined') {
            document.removeEventListener('mousemove', this.boundOnEditDrawerResizeMove);
            document.removeEventListener('mouseup', this.boundOnEditDrawerResizeEnd);
        }
    }

    private getViewportWidthPx(): number {
        return typeof window !== 'undefined' && window.innerWidth > 0
            ? window.innerWidth
            : DRAWER_RESIZE_FALLBACK_VIEWPORT_PX;
    }

    // ========================================
    // Utilities
    // ========================================

    public GetTotalQueryCount(): number {
        return this.Queries.length;
    }

    /** @deprecated Use {@link GetTotalQueryCount}. */
    public getTotalQueryCount(): number {
      return this.GetTotalQueryCount();
    }

    public GetNodeQueryCount(node: CategoryNode): number {
        let count = node.queries.length;
        for (const child of node.children) {
            count += this.GetNodeQueryCount(child);
        }
        return count;
    }

    /** @deprecated Use {@link GetNodeQueryCount}. */
    public getNodeQueryCount(node: CategoryNode): number {
      return this.GetNodeQueryCount(node);
    }

    public Refresh(): void {
        this.SelectedQuery = null;
        this.resetSelectedQueryRunState();
        this.UpdateQueryParams({ queryId: null });
        this.NotifyDisplayNameChanged('Queries');
        this.loadData(true);
    }

    /** @deprecated Use {@link Refresh}. */
    public refresh(): void {
      return this.Refresh();
    }

    public TrackByCategory(index: number, node: CategoryNode): string {
        return node.category.ID;
    }

    /** @deprecated Use {@link TrackByCategory}. */
    public trackByCategory(index: number, node: CategoryNode): string {
      return this.TrackByCategory(index, node);
    }

    public TrackByQuery(index: number, query: MJQueryEntityExtended): string {
        return query.ID;
    }

    /** @deprecated Use {@link TrackByQuery}. */
    public trackByQuery(index: number, query: MJQueryEntityExtended): string {
      return this.TrackByQuery(index, query);
    }

    // ========================================
    // Deep Linking
    // ========================================

    /**
     * Select a query by ID, expanding the tree to show it.
     * Clears selection if no matching query is found.
     */
    private selectQueryById(queryId: string): void {
        const query = this.Queries.find(q => UUIDsEqual(q.ID, queryId));
        if (query) {
            if (!UUIDsEqual(this.SelectedQuery?.ID, query.ID)) {
                this.SelectedQuery = query;
                this.resetSelectedQueryRunState();
                this.expandCategoryForQuery(query);
                this.NotifyDisplayNameChanged(query.Name || 'Query');
            }
        } else {
            this.SelectedQuery = null;
            this.resetSelectedQueryRunState();
            this.NotifyDisplayNameChanged('Queries');
        }
        this.cdr.markForCheck();
    }

    /**
     * React to back/forward navigation or deep-link activation.
     * Called by the base class when the URL query params change externally.
     */
    protected override OnQueryParamsChanged(params: Record<string, string>, source: 'popstate' | 'deeplink'): void {
        if (!this.dataLoaded) return;
        if (params['queryId']) {
            this.selectQueryById(params['queryId']);
        } else {
            this.SelectedQuery = null;
            this.resetSelectedQueryRunState();
            this.NotifyDisplayNameChanged('Queries');
            this.cdr.markForCheck();
        }
    }

    /**
     * Expands the category tree to show the given query
     */
    private expandCategoryForQuery(query: MJQueryEntityExtended): void {
        if (!query.CategoryID) return;

        const expandToTarget = (nodes: CategoryNode[], targetCategoryId: string): boolean => {
            for (const node of nodes) {
                if (UUIDsEqual(node.category.ID, targetCategoryId)) {
                    node.expanded = true;
                    this.expandedState.set(node.category.ID, true);
                    return true;
                }
                if (expandToTarget(node.children, targetCategoryId)) {
                    node.expanded = true;
                    this.expandedState.set(node.category.ID, true);
                    return true;
                }
            }
            return false;
        };

        if (expandToTarget(this.CategoryTree, query.CategoryID)) {
            this.saveExpandedState();
        }
    }

    // ========================================
    // Panel Resize
    // ========================================

    /**
     * Load saved panel width from user settings
     */
    private loadSavedPanelWidth(): void {
        const saved = UserInfoEngine.Instance.GetSetting(QueryBrowserResourceComponent.SETTINGS_KEY);
        if (saved) {
            const width = parseInt(saved, 10);
            if (!isNaN(width) && width >= QueryBrowserResourceComponent.MIN_PANEL_WIDTH && width <= QueryBrowserResourceComponent.MAX_PANEL_WIDTH) {
                this.PanelWidth = width;
            }
        }
    }

    /**
     * Start resizing the left panel via drag handle
     */
    public OnResizeStart(event: MouseEvent): void {
        event.preventDefault();
        this.IsResizing = true;
        this.cdr.markForCheck();

        // Run outside Angular zone for performance during mousemove
        this.zone.runOutsideAngular(() => {
            document.addEventListener('mousemove', this.boundOnResizeMove);
            document.addEventListener('mouseup', this.boundOnResizeEnd);
        });
    }

    /** Arrow keys nudge the splitter; Home/End jump to the bounds. */
    public OnResizeKeydown(event: KeyboardEvent): void {
        const step = event.shiftKey ? 40 : 8;
        switch (event.key) {
            case 'ArrowLeft':  this.setPanelWidth(this.PanelWidth - step); break;
            case 'ArrowRight': this.setPanelWidth(this.PanelWidth + step); break;
            case 'Home':       this.setPanelWidth(this.MinPanelWidth); break;
            case 'End':        this.setPanelWidth(this.MaxPanelWidth); break;
            default: return;
        }
        event.preventDefault();
        this.persistPanelWidth();
    }

    /** Exposed for the splitter's aria-valuemin/max. */
    public get MinPanelWidth(): number {
        return QueryBrowserResourceComponent.MIN_PANEL_WIDTH;
    }

    public get MaxPanelWidth(): number {
        return QueryBrowserResourceComponent.MAX_PANEL_WIDTH;
    }

    /** Single clamp+assign for both the drag and keyboard paths. */
    private setPanelWidth(width: number): void {
        this.PanelWidth = Math.max(this.MinPanelWidth, Math.min(this.MaxPanelWidth, width));
        this.cdr.markForCheck();
    }

    private persistPanelWidth(): void {
        UserInfoEngine.Instance.SetSettingDebounced(
            QueryBrowserResourceComponent.SETTINGS_KEY,
            this.PanelWidth.toString()
        );
    }

    /** @deprecated Use {@link OnResizeStart}. */
    public onResizeStart(event: MouseEvent): void {
      return this.OnResizeStart(event);
    }

    private onResizeMove(event: MouseEvent): void {
        if (!this.IsResizing) return;

        const containerRect = this.elementRef.nativeElement.querySelector('.query-browser-container')?.getBoundingClientRect();
        if (!containerRect) return;

        this.zone.run(() => this.setPanelWidth(event.clientX - containerRect.left));
    }

    private onResizeEnd(): void {
        if (!this.IsResizing) return;
        this.IsResizing = false;

        document.removeEventListener('mousemove', this.boundOnResizeMove);
        document.removeEventListener('mouseup', this.boundOnResizeEnd);
        this.detachEditDrawerResizeListeners();

        this.persistPanelWidth();
        this.zone.run(() => this.cdr.markForCheck());
    }

    /** Case-insensitive UUID check whether a query is the currently selected query. */
    public IsQuerySelected(query: MJQueryEntityExtended): boolean {
        return UUIDsEqual(this.SelectedQuery?.ID, query.ID);
    }
}
