import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, OnDestroy, ViewChild, inject } from '@angular/core';
import { LogError, RunView, RunViewParams, RunViewResult } from '@memberjunction/core';
import { MJVisitorEntity, ResourceData } from '@memberjunction/core-entities';
import { IsValidUUID, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import { Subject, interval, switchMap, takeUntil, timer } from 'rxjs';
import { AgentToolResult, ValidateEnumParam, ValidateStringParam } from '../shared/agent-tool-validation';
import { BuildVisitorsAgentContext } from './visitors-agent-context';
import {
    BuildStreamFilter,
    EmptySearchMatches,
    EntityBaseViewRef,
    MatchPageIDs,
    MatchVariantIDs,
    ResolveEntityBaseView,
    ResolveVisitorBaseView,
    SearchNeedle,
    StreamSearchMatches,
    StreamSubqueryViews,
} from './visitors-filter-sql';
import {
    BuildInspectorQueries,
    BuildPageVisitorsQuery,
    BuildStreamPageQuery,
    BuildUsersByIDQuery,
    BuildVisitorCountQueries,
    CountOf,
    IsPagePastEnd,
    LastPageIndex,
    PAGE_LOOKUP_QUERY,
    ParseVisitorCounts,
    VARIANT_LOOKUP_QUERY,
} from './visitors-queries';
import {
    BreakdownItem,
    BuildStreamRows,
    CHANNEL_ORDER,
    ConsentBreakdownFromCounts,
    CountActiveFilters,
    DefaultInspectedVisitorID,
    EVENT_TYPE_ORDER,
    EmptyVisitorCounts,
    EmptyVisitorFilters,
    IDENTITY_ORDER,
    IdentityBreakdownFromCounts,
    KpisFromCounts,
    MissingUserIDs,
    PageLookupRow,
    PageVisitorIDs,
    SanitizeVisitorFilters,
    StreamEventRow,
    StreamRow,
    ToVisitorStreamRow,
    TrafficClass,
    UserNameRow,
    VariantLookupRow,
    VisitorCountSnapshot,
    VisitorDisplayName,
    VisitorKpis,
    VisitorRow,
    VisitorStreamFilters,
    VisitorStreamRawRow,
    VisitorStreamRow,
} from './visitors-view-model';
import { RowsOf } from './web-studio-data';
import {
    ClampInspectorWidth,
    DEFAULT_INSPECTOR_WIDTH_PX,
    DefaultVisitorsPrefs,
    HasVisitorFilterParams,
    INSPECTOR_KEYBOARD_STEP_PX,
    MAX_INSPECTOR_WIDTH_PX,
    MIN_INSPECTOR_WIDTH_PX,
    NormalizeVisitorsPrefs,
    PrefsRestoreGate,
    VISITORS_PREFS_KEY,
    VisitorsPrefs,
} from './web-studio-prefs';

/** Traffic filter values. */
const TRAFFIC_VALUES: readonly TrafficClass[] = ['Human', 'Machine'];

/** Fallback when the provider has no `MJ: Users` metadata name for its base view. */
const DEFAULT_USER_BASE_VIEW: EntityBaseViewRef = { SchemaName: '__mj', BaseView: 'vwUsers' };

/** Stable, user-facing failure messages (raw provider diagnostics stay in the log). */
const LOAD_ERROR_MESSAGE = 'The visitor data could not be loaded. Try again in a moment.';
const PAGE_ERROR_MESSAGE = 'This page of the engagement stream could not be loaded.';
const INSPECTOR_ERROR_MESSAGE = 'This visitor profile could not be loaded.';

/** Per-instance suffix so two Visitors surfaces never share an inspector element id. */
let nextInspectorInstance = 0;

/** Stable key of the dropdown filters this surface mirrors to the URL (never the private search text). */
function filterParamsKey(type: string | null | undefined, identity: string | null | undefined, traffic: string | null | undefined, channel: string | null | undefined): string {
    return JSON.stringify([type || '', identity || '', traffic || '', channel || '']);
}

/** Identity of a filter state (normalized search + dropdowns), independent of the page. */
function filtersKey(f: VisitorStreamFilters): string {
    return JSON.stringify([SearchNeedle(f.SearchText), f.EventType, f.IdentityConfidence, f.Traffic, f.Channel]);
}

/** Identity of a stream request: filter state + page. */
function streamRequestKey(f: VisitorStreamFilters, page: number): string {
    return `${filtersKey(f)}#${page}`;
}

/** Filter-panel fields. Options come from the full entity value lists, never from one page of rows. */
function buildFilterFields(): FilterFieldConfig[] {
    const options = (values: readonly string[]): FilterFieldConfig['options'] => [{ text: 'All', value: null }, ...values.map((v) => ({ text: v, value: v }))];
    return [
        { key: 'EventType', type: 'dropdown', label: 'Event type', icon: 'fa-solid fa-bolt', options: options(EVENT_TYPE_ORDER), filterable: true },
        { key: 'IdentityConfidence', type: 'dropdown', label: 'Identity', icon: 'fa-solid fa-id-badge', options: options(IDENTITY_ORDER) },
        { key: 'Traffic', type: 'chips', label: 'Traffic', icon: 'fa-solid fa-robot', chipOptions: [{ text: 'All', value: null }, ...TRAFFIC_VALUES.map((t) => ({ text: t, value: t }))] },
        { key: 'Channel', type: 'dropdown', label: 'Channel', icon: 'fa-solid fa-tower-broadcast', options: options(CHANNEL_ORDER) },
    ];
}

/** Selected-visitor inspector view-model. */
export interface InspectedVisitor {
    Visitor: VisitorRow;
    DisplayName: string;
    /** Every engagement event of this visitor (server `count_only`). */
    EventCount: number;
    /** First- and last-touch attribution snapshots. */
    Touches: Array<{ Label: string; Data: VisitorRow['FirstTouchAttributionObject'] }>;
}

/**
 * An immutable stream request, captured before the first `await`: the filters and the target
 * page never change while the request is in flight, whatever the user does meanwhile.
 */
interface StreamRequest {
    Filters: VisitorStreamFilters;
    Page: number;
    Key: string;
}

/** A fetched page ready to commit (its request may differ from the asked one after a clamp). */
interface FetchedPage {
    Request: StreamRequest;
    Result: RunViewResult;
}

/**
 * Web Studio → Visitors. Thin L3 host over `MJ: Visitors` + `MJ: Engagement Events`, read with
 * bounded client retrieval — paging, counting, search and filtering all happen server-side:
 * - KPI cards + inspector breakdowns are 10 `count_only` queries (no rows), sent as their own
 *   all-`count_only` `RunViews` (one SQL statement) in parallel with the stream page.
 * - The stream is one server page ({@link VisitorsResourceComponent.PAGE_SIZE} rows, newest first)
 *   with search + filters applied as a server-side `ExtraFilter`; search text travels only as the
 *   bound `@pattern` parameter.
 * - Only the visitors / users the page references are hydrated; the inspector loads one visitor.
 * - `MJ: Pages` / `MJ: Split Test Variants` lookups are cached until a manual refresh.
 * While live, the KPIs + current page re-read every {@link VisitorsResourceComponent.STREAM_REFRESH_MS} ms.
 *
 * Request ownership: `IsLoading` belongs to the newest full load, `IsLoadingPage` to the newest
 * stream-page load; a full load takes over stream loading synchronously. Each load snapshots its
 * request before awaiting and checks its generation after every `await`, so a superseded load
 * never writes rows, flags, errors or caches.
 *
 * 🚨 SAFETY BOUNDARY 🚨 (full statement in visitors-agent-context.ts) — agent tools are refresh /
 * search / filter / pause only, and the agent context never carries visitor identities.
 */
@RegisterClass(BaseResourceComponent, 'VisitorsResource')
@Component({
    standalone: false,
    selector: 'mj-visitors-resource',
    templateUrl: './visitors-resource.component.html',
    styleUrls: ['./visitors-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VisitorsResourceComponent extends BaseResourceComponent implements AfterViewInit, OnDestroy {
    /** Live-stream re-read interval while not paused. */
    public static readonly STREAM_REFRESH_MS = 30_000; // 30s keeps the stream fresh without hammering the API
    public static readonly PAGE_SIZE = 50; // 50 events per server page balances scannability and payload size
    public static readonly SEARCH_DEBOUNCE_MS = 250; // 250ms input debounce before issuing server-side search

    private readonly cdr = inject(ChangeDetectorRef);

    /** True while the KPIs + stream are (re)loading. */
    public IsLoading = false;
    /** True while only the stream page is loading (page / filter / search change) — KPIs stay visible. */
    public IsLoadingPage = false;
    /** True once the first load completed (the full-page loader is only for the very first load). */
    public HasLoaded = false;
    public IsPaused = false;
    /** Full-load failure (KPIs / first page). Replaces the page before the first load, a banner after it. */
    public ErrorMessage: string | null = null;
    /** Recoverable stream-page failure, shown inside the stream card with a Retry. */
    public PageErrorMessage: string | null = null;
    public LastRefreshedAt: Date | null = null;

    /** The current server page of the stream, resolved for display. */
    public Rows: StreamRow[] = [];
    /** 0-based index of the page shown in {@link Rows} (committed together with the rows). */
    public CurrentPage = 0;
    /** Events matching the current search + filters, across all pages. */
    public TotalFilteredCount = 0;
    public Kpis: VisitorKpis = KpisFromCounts(EmptyVisitorCounts());
    public IdentityItems: BreakdownItem[] = IdentityBreakdownFromCounts(EmptyVisitorCounts());
    public ConsentItems: BreakdownItem[] = ConsentBreakdownFromCounts(EmptyVisitorCounts());
    public Filters: VisitorStreamFilters = EmptyVisitorFilters();
    public readonly FilterFields: FilterFieldConfig[] = buildFilterFields();
    /** The visitor the user (or a navigation) wants inspected — set before its profile loads. */
    public SelectedVisitorID: string | null = null;
    /** The loaded profile; may lag {@link SelectedVisitorID} while loading (then it is cleared). */
    public Inspected: InspectedVisitor | null = null;
    public IsLoadingInspector = false;
    public InspectorError: string | null = null;

    /** Width of the profile & consent inspector (right column), set by the splitter. */
    public InspectorWidthPx = DEFAULT_INSPECTOR_WIDTH_PX;
    /** When true the inspector is hidden and the stream spans the full width. */
    public InspectorCollapsed = false;
    /** True while the splitter is being dragged. */
    public IsResizingInspector = false;
    public readonly MinInspectorWidthPx = MIN_INSPECTOR_WIDTH_PX;
    public readonly MaxInspectorWidthPx = MAX_INSPECTOR_WIDTH_PX;
    /** Unique per instance — the toggle / splitter `aria-controls` target. */
    public readonly InspectorElementId = `vs-inspector-${++nextInspectorInstance}`;

    /** The stream · splitter · inspector grid — measured to clamp the inspector to the space available. */
    @ViewChild('vsMain') private mainRef?: ElementRef<HTMLElement>;
    /** The scrolling table wrapper — reset to the top on explicit paging. */
    @ViewChild('vsTableWrap') private tableWrapRef?: ElementRef<HTMLElement>;

    /** Stages query params delivered before the saved prefs are restored (see {@link PrefsRestoreGate}). */
    private readonly prefsGate = new PrefsRestoreGate();
    /** `?visitor=<VisitorID>` awaiting the next committed page (opaque ID — never a display name). */
    private requestedVisitorID: string | null = null;
    /** The last `?visitor=` value external navigation supplied, so an unchanged one is never replayed. */
    private lastExternalVisitorParam: string | null = null;
    /** Key of the dropdown filters this surface last pushed, so their echo is recognised as such. */
    private lastPushedFilterKey: string | null = null;

    /** Cached lookups — loaded once, reloaded only by a manual refresh (which advances the generation). */
    private pages: PageLookupRow[] = [];
    private variants: VariantLookupRow[] = [];
    private lookupsLoaded = false;
    private lookupGeneration = 0;
    private lookupsPromise: Promise<void> | null = null;
    /** Users already resolved for visitor names (cleared by a manual refresh). */
    private readonly userCache = new UUIDMap<UserNameRow>();
    /** Visitors referenced by the current page (narrow rows). */
    private pageVisitors: VisitorStreamRow[] = [];

    /** The in-flight stream-page load (deduplicated by key) and the last page that committed. */
    private pendingStreamKey: string | null = null;
    private pendingStreamPromise: Promise<void> | null = null;
    private completedStreamKey: string | null = null;
    /** Page of the last failed stream request — what the stream card's Retry reloads. */
    private failedStreamPage: number | null = null;

    /** Search debounce: each keystroke restarts the timer; `searchCancel$` kills a pending one. */
    private readonly searchInput$ = new Subject<void>();
    private readonly searchCancel$ = new Subject<void>();
    private searchPending = false;

    private viewReady = false;
    /** Stale-response guards: full loads, stream page loads, inspector loads. */
    private loadGeneration = 0;
    private streamGeneration = 0;
    private inspectorGeneration = 0;
    /** Visitor whose profile load is in flight (a background refresh never supersedes it). */
    private inspectorInFlightID: string | null = null;
    private dragStartX = 0;
    private dragStartWidthPx = DEFAULT_INSPECTOR_WIDTH_PX;
    /** The pointer that started the drag — other pointers (a second touch, a pen) are ignored. */
    private dragPointerId: number | null = null;
    /** Element holding pointer capture for the drag, when the platform supports it. */
    private dragCaptureTarget: Element | null = null;
    private readonly onDragMove = (event: PointerEvent): void => {
        if (this.isDragPointer(event)) this.dragTo(event.clientX);
    };
    private readonly onDragEnd = (event: PointerEvent): void => {
        if (this.isDragPointer(event)) this.endInspectorDrag(true);
    };
    /** Window blur / lost capture: the release may never arrive, so settle the drag now. */
    private readonly onDragAbort = (): void => this.endInspectorDrag(true);

    override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        // Params delivered synchronously by super.ngOnInit() were staged; apply them over the restored prefs.
        this.restorePrefs(this.prefsGate.Open(this.GetQueryParams()));
        this.searchInput$
            .pipe(
                switchMap(() => timer(VisitorsResourceComponent.SEARCH_DEBOUNCE_MS).pipe(takeUntil(this.searchCancel$))),
                takeUntil(this.destroy$),
            )
            .subscribe(() => {
                this.searchPending = false;
                void this.loadStreamPage(0);
            });
        await this.LoadData();
        this.startLiveRefresh();
        this.NotifyLoadComplete();
    }

    override ngOnDestroy(): void {
        super.ngOnDestroy();
        this.endInspectorDrag(false);
        FlushPendingUserJsonSetting(VISITORS_PREFS_KEY).catch((err) => LogError(`VisitorsResource: flushing prefs failed: ${err}`));
    }

    ngAfterViewInit(): void {
        this.viewReady = true;
        this.registerAgentTools();
        this.publishAgentContext();
    }

    override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Visitors';
    }

    override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-users';
    }

    /**
     * External navigation (deep link, back/forward). The echo of this surface's own filter sync is an
     * acknowledgement only. Otherwise the params describe the complete filter state; the stream
     * reloads only when that state changed, and `?visitor=` is applied only when it changed.
     */
    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        if (!this.prefsGate.Accept(params)) return;
        if (this.isOwnFilterEcho(params)) {
            this.lastPushedFilterKey = null;
            return;
        }
        const searchWasPending = this.takePendingSearch();
        const previous = filtersKey(this.Filters);
        this.applyFilterParams(params);
        const filtersChanged = searchWasPending || filtersKey(this.Filters) !== previous;
        this.applyExternalVisitorParam(params['visitor'], filtersChanged);
        this.persistPrefs();
        this.publishAgentContext();
        this.cdr.markForCheck();
        if (filtersChanged) void this.loadStreamPage(0);
    }

    /**
     * Restores layout, pause and filter prefs. Filter query params (`?q=&type=&identity=&traffic=&channel=`)
     * describe a complete filter state, so when any is present the deep link wins over the saved filters.
     */
    private restorePrefs(params: Record<string, string>): void {
        const prefs = ReadUserJsonSetting(VISITORS_PREFS_KEY, DefaultVisitorsPrefs(), NormalizeVisitorsPrefs);
        this.InspectorWidthPx = prefs.InspectorWidthPx;
        this.InspectorCollapsed = prefs.InspectorCollapsed;
        this.IsPaused = prefs.IsPaused;
        this.lastExternalVisitorParam = params['visitor'] || null;
        this.requestedVisitorID = this.lastExternalVisitorParam;
        if (HasVisitorFilterParams(params)) {
            this.applyFilterParams(params);
            // A consumed `?q=` is private search text: drop it from the tab params straight away.
            if (params['q'] != null) this.pushFilterParams();
            return;
        }
        this.Filters = SanitizeVisitorFilters({ ...prefs.Filters });
        if (CountActiveFilters(this.Filters) > 0) this.pushFilterParams();
    }

    private persistPrefs(): void {
        if (!this.prefsGate.IsOpen) return; // never serialize a partially initialized state
        const prefs: VisitorsPrefs = {
            InspectorWidthPx: this.InspectorWidthPx,
            InspectorCollapsed: this.InspectorCollapsed,
            IsPaused: this.IsPaused,
            Filters: { ...this.Filters },
        };
        WriteUserJsonSettingDebounced(VISITORS_PREFS_KEY, prefs);
    }

    /** `?q=&type=&identity=&traffic=&channel=` → a complete filter state (external navigation). */
    private applyFilterParams(params: Record<string, string>): void {
        this.Filters = this.filtersFromParams(params);
    }

    /** URL params → filters; values outside the entity value lists are dropped. */
    private filtersFromParams(params: Record<string, string>): VisitorStreamFilters {
        return SanitizeVisitorFilters({
            SearchText: params['q'] ?? '',
            EventType: params['type'] || null,
            IdentityConfidence: params['identity'] || null,
            Traffic: params['traffic'] === 'Human' || params['traffic'] === 'Machine' ? params['traffic'] : null,
            Channel: params['channel'] || null,
        });
    }

    /**
     * True when `params` are the echo of this surface's own {@link pushFilterParams}: the same dropdown
     * filters and no `q` (the push removes `q`, so an echo can't carry one).
     */
    private isOwnFilterEcho(params: Record<string, string>): boolean {
        if (this.lastPushedFilterKey === null || params['q'] != null) return false;
        return filterParamsKey(params['type'], params['identity'], params['traffic'], params['channel']) === this.lastPushedFilterKey;
    }

    /**
     * Applies `?visitor=` only when it differs from the last external value: a new ID selects that
     * visitor (deferred until the new page commits when the filters changed too); a removed one
     * clears the selection. An unchanged value is never replayed.
     */
    private applyExternalVisitorParam(raw: string | undefined, deferToNextPage: boolean): void {
        const value = raw || null;
        const previous = this.lastExternalVisitorParam;
        this.lastExternalVisitorParam = value;
        if (value === previous) return;
        if (value === null) {
            this.clearSelection();
            if (this.HasLoaded && !deferToNextPage) void this.selectDefaultVisitor();
            return;
        }
        if (deferToNextPage || !this.HasLoaded) {
            this.requestedVisitorID = value;
            return;
        }
        void this.loadInspector(value, true);
    }

    // ── View helpers ─────────────────────────────────────────────────────────────────────────

    public get ActiveFilterCount(): number {
        return CountActiveFilters(this.Filters);
    }

    public get FilterValues(): Record<string, unknown> {
        return { EventType: this.Filters.EventType, IdentityConfidence: this.Filters.IdentityConfidence, Traffic: this.Filters.Traffic, Channel: this.Filters.Channel };
    }

    public get TotalPages(): number {
        return LastPageIndex(this.TotalFilteredCount, VisitorsResourceComponent.PAGE_SIZE) + 1;
    }

    public get HasPreviousPage(): boolean {
        return this.CurrentPage > 0;
    }

    public get HasNextPage(): boolean {
        return (this.CurrentPage + 1) * VisitorsResourceComponent.PAGE_SIZE < this.TotalFilteredCount;
    }

    /** 1-based index of the first row on this page (0 when nothing matches). */
    public get PageRangeStart(): number {
        return this.Rows.length > 0 ? this.CurrentPage * VisitorsResourceComponent.PAGE_SIZE + 1 : 0;
    }

    /** 1-based index of the last row on this page. */
    public get PageRangeEnd(): number {
        return Math.min(this.TotalFilteredCount, this.CurrentPage * VisitorsResourceComponent.PAGE_SIZE + this.Rows.length);
    }

    /** True when the loaded profile is the selected visitor's (a stale or other profile never counts). */
    public get InspectedMatchesSelection(): boolean {
        return !!this.Inspected && UUIDsEqual(this.Inspected.Visitor.ID, this.SelectedVisitorID);
    }

    public IdentityClass(identity: string): string {
        return identity.toLowerCase().replace(/\s+/g, '-');
    }

    public BreakdownWidth(count: number, total: number): number {
        return total > 0 ? Math.round((count / total) * 100) : 0;
    }

    // ── Loading ──────────────────────────────────────────────────────────────────────────────

    /**
     * Manual refresh (refresh button, Retry, `RefreshVisitors`): reloads the page / variant lookups
     * and forgets resolved user names, then reloads KPIs + the current page.
     */
    public async RefreshData(): Promise<void> {
        await this.LoadData(true);
    }

    /**
     * Loads the KPI / breakdown counts (one all-`count_only` batch) in parallel with the current stream
     * page, then hydrates that page's visitors. Takes over stream loading synchronously: a pending page
     * load is superseded and its `IsLoadingPage` handed to this load's `IsLoading`.
     */
    public async LoadData(reloadLookups = false): Promise<void> {
        if (reloadLookups) this.invalidateLookups();
        const searchWasPending = this.takePendingSearch();
        const loadGeneration = ++this.loadGeneration;
        const streamGeneration = ++this.streamGeneration;
        const request = this.snapshotRequest(searchWasPending ? 0 : this.CurrentPage);
        this.IsLoadingPage = false;
        this.pendingStreamKey = null;
        this.pendingStreamPromise = null;
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            await this.runFullLoad(request, loadGeneration, streamGeneration);
        } catch (err) {
            if (loadGeneration === this.loadGeneration) this.handleLoadError(err);
        } finally {
            if (loadGeneration === this.loadGeneration) {
                this.IsLoading = false;
                this.publishAgentContext();
                this.cdr.markForCheck();
            }
        }
    }

    private async runFullLoad(request: StreamRequest, loadGeneration: number, streamGeneration: number): Promise<void> {
        const isCurrentStream = (): boolean => streamGeneration === this.streamGeneration;
        const [countResults, page] = await Promise.all([this.runViews(BuildVisitorCountQueries()), this.fetchPage(request, isCurrentStream)]);
        if (loadGeneration !== this.loadGeneration) return;
        this.applyCounts(ParseVisitorCounts(countResults));
        this.LastRefreshedAt = new Date();
        this.ErrorMessage = null;
        if (page && isCurrentStream()) await this.commitPage(page, streamGeneration, true, false);
    }

    /**
     * Loads one stream page for a snapshot of the current filters. An identical request already in
     * flight is shared; an identical committed page with nothing pending is not re-sent. `CurrentPage`
     * changes only when the page commits.
     */
    private loadStreamPage(targetPage: number, resetScroll = false): Promise<void> {
        const request = this.snapshotRequest(targetPage);
        if (this.pendingStreamPromise) {
            if (request.Key === this.pendingStreamKey) return this.pendingStreamPromise;
        } else if (request.Key === this.completedStreamKey) {
            return Promise.resolve();
        }
        const generation = ++this.streamGeneration;
        this.IsLoadingPage = true;
        this.cdr.markForCheck();
        const promise = this.runStreamPage(request, generation, resetScroll);
        this.pendingStreamKey = request.Key;
        this.pendingStreamPromise = promise;
        return promise;
    }

    private async runStreamPage(request: StreamRequest, generation: number, resetScroll: boolean): Promise<void> {
        const isCurrent = (): boolean => generation === this.streamGeneration;
        try {
            const page = await this.fetchPage(request, isCurrent);
            if (page && isCurrent()) await this.commitPage(page, generation, false, resetScroll);
        } catch (err) {
            if (isCurrent()) this.handlePageError(err, request.Page);
        } finally {
            if (isCurrent()) {
                this.IsLoadingPage = false;
                this.pendingStreamKey = null;
                this.pendingStreamPromise = null;
                this.publishAgentContext();
                this.cdr.markForCheck();
            }
        }
    }

    /**
     * Fetches a request's page; when rows disappeared under a non-first page (live refresh), refetches
     * the last page that still exists — same generation, same refresh intent. `null` once superseded.
     */
    private async fetchPage(request: StreamRequest, isCurrent: () => boolean): Promise<FetchedPage | null> {
        const result = await this.fetchStreamEvents(request);
        if (!isCurrent()) return null;
        const total = result.TotalRowCount ?? 0;
        if (!IsPagePastEnd(request.Page, VisitorsResourceComponent.PAGE_SIZE, total)) return { Request: request, Result: result };
        const lastPage = LastPageIndex(total, VisitorsResourceComponent.PAGE_SIZE);
        const clamped: StreamRequest = { ...request, Page: lastPage, Key: streamRequestKey(request.Filters, lastPage) };
        const clampedResult = await this.fetchStreamEvents(clamped);
        return isCurrent() ? { Request: clamped, Result: clampedResult } : null;
    }

    /**
     * The page's events. Lookups are always ready first (search needs them for page / variant matches,
     * rows need them for paths); when they are missing and there is no search they ride in the same batch.
     */
    private async fetchStreamEvents(request: StreamRequest): Promise<RunViewResult> {
        const searching = !!SearchNeedle(request.Filters.SearchText);
        if (!this.lookupsLoaded && !this.lookupsPromise && !searching) {
            const generation = this.lookupGeneration;
            const batch = this.runViews([this.streamQuery(request, EmptySearchMatches()), PAGE_LOOKUP_QUERY, VARIANT_LOOKUP_QUERY]);
            this.trackLookups(batch.then((r) => this.commitLookups(generation, r[1], r[2])));
            const [result] = await batch;
            await this.ensureLookups();
            return result;
        }
        await this.ensureLookups();
        const matches: StreamSearchMatches = searching
            ? { PageIDs: MatchPageIDs(this.pages, request.Filters.SearchText), VariantIDs: MatchVariantIDs(this.variants, request.Filters.SearchText) }
            : EmptySearchMatches();
        const [result] = await this.runViews([this.streamQuery(request, matches)]);
        return result;
    }

    private streamQuery(request: StreamRequest, matches: StreamSearchMatches): RunViewParams {
        const filter = BuildStreamFilter(request.Filters, this.subqueryViews(), matches);
        return BuildStreamPageQuery(request.Page, VisitorsResourceComponent.PAGE_SIZE, filter);
    }

    /**
     * Commits a fetched page atomically: hydrates only the referenced visitors / users, then sets rows,
     * page index, total and request bookkeeping together, and syncs the inspector.
     */
    private async commitPage(page: FetchedPage, generation: number, fullRefresh: boolean, resetScroll: boolean): Promise<void> {
        const events = RowsOf<StreamEventRow>(page.Result, 'MJ: Engagement Events');
        const total = page.Result.TotalRowCount ?? page.Request.Page * VisitorsResourceComponent.PAGE_SIZE + events.length;
        const visitors = await this.hydratePageVisitors(events);
        if (generation !== this.streamGeneration) return;
        const committedPage = total === 0 ? 0 : page.Request.Page; // nothing matches: the next match starts on page 1
        this.pageVisitors = visitors;
        this.TotalFilteredCount = total;
        this.CurrentPage = committedPage;
        this.Rows = BuildStreamRows(events, { Visitors: visitors, Pages: this.pages, Variants: this.variants, Users: [...this.userCache.Values()] });
        this.completedStreamKey = streamRequestKey(page.Request.Filters, committedPage);
        this.PageErrorMessage = null;
        this.failedStreamPage = null;
        this.HasLoaded = true;
        if (resetScroll) this.resetStreamScroll();
        this.cdr.markForCheck();
        await this.syncInspectorAfterLoad(fullRefresh);
    }

    /** Narrow `simple` read of exactly the visitors on this page (≤ PAGE_SIZE IDs), plus their missing users. */
    private async hydratePageVisitors(events: readonly StreamEventRow[]): Promise<VisitorStreamRow[]> {
        const ids = PageVisitorIDs(events);
        if (ids.length === 0) return [];
        const [result] = await this.runViews([BuildPageVisitorsQuery(ids)]);
        const visitors = RowsOf<VisitorStreamRawRow>(result, 'MJ: Visitors').map(ToVisitorStreamRow);
        await this.ensureUsers(visitors);
        return visitors;
    }

    /** Fetches only the linked `MJ: Users` the cache does not hold yet; a refresh in between discards them. */
    private async ensureUsers(visitors: readonly Pick<VisitorStreamRow, 'PrincipalEntity' | 'PrincipalRecordID'>[]): Promise<void> {
        const generation = this.lookupGeneration;
        const missing = MissingUserIDs(visitors, this.userCache);
        if (missing.length === 0) return;
        const [result] = await this.runViews([BuildUsersByIDQuery(missing)]);
        const users = RowsOf<UserNameRow>(result, 'MJ: Users');
        if (generation !== this.lookupGeneration) return;
        for (const user of users) this.userCache.Set(user.ID, user);
    }

    // ── Lookups (pages / variants), shared by every concurrent load ──────────────────────────

    /** Resolves once the page / variant lookups of the CURRENT generation are loaded. */
    private async ensureLookups(): Promise<void> {
        while (!this.lookupsLoaded) {
            if (!this.lookupsPromise) {
                const generation = this.lookupGeneration;
                this.trackLookups(this.runViews([PAGE_LOOKUP_QUERY, VARIANT_LOOKUP_QUERY]).then((r) => this.commitLookups(generation, r[0], r[1])));
            }
            await this.lookupsPromise;
        }
    }

    /** Registers the shared in-flight lookup load; it clears itself once settled. */
    private trackLookups(load: Promise<void>): void {
        const tracked: Promise<void> = load.finally(() => {
            if (this.lookupsPromise === tracked) this.lookupsPromise = null;
        });
        tracked.catch(() => undefined); // failures surface through the load that awaits it
        this.lookupsPromise = tracked;
    }

    /** Commits lookup rows only for the generation that requested them. */
    private commitLookups(generation: number, pages: RunViewResult | undefined, variants: RunViewResult | undefined): void {
        const pageRows = RowsOf<PageLookupRow>(pages, 'MJ: Pages');
        const variantRows = RowsOf<VariantLookupRow>(variants, 'MJ: Split Test Variants');
        if (generation !== this.lookupGeneration) return;
        this.pages = pageRows;
        this.variants = variantRows;
        this.lookupsLoaded = true;
    }

    /** Manual refresh: a new lookup generation; older in-flight lookup / user loads can no longer write. */
    private invalidateLookups(): void {
        this.lookupGeneration++;
        this.lookupsLoaded = false;
        this.lookupsPromise = null;
        this.userCache.Clear();
    }

    // ── Request helpers ──────────────────────────────────────────────────────────────────────

    private snapshotRequest(page: number): StreamRequest {
        const filters: VisitorStreamFilters = { ...this.Filters };
        return { Filters: filters, Page: page, Key: streamRequestKey(filters, page) };
    }

    private subqueryViews(): StreamSubqueryViews {
        const p = this.ProviderToUse;
        const users = p.EntityByName('MJ: Users');
        return {
            Visitors: ResolveVisitorBaseView(p.EntityByName('MJ: Visitors')),
            Users: users ? ResolveEntityBaseView(users, DEFAULT_USER_BASE_VIEW) : null,
        };
    }

    private applyCounts(counts: VisitorCountSnapshot): void {
        this.Kpis = KpisFromCounts(counts);
        this.IdentityItems = IdentityBreakdownFromCounts(counts);
        this.ConsentItems = ConsentBreakdownFromCounts(counts);
    }

    private async runViews(queries: RunViewParams[]): Promise<RunViewResult[]> {
        const p = this.ProviderToUse;
        return RunView.FromMetadataProvider(p).RunViews(queries, p.CurrentUser);
    }

    private handleLoadError(err: unknown): void {
        this.ErrorMessage = LOAD_ERROR_MESSAGE;
        LogError(`VisitorsResource: loading failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    /** A stream-page failure keeps the committed page; the failed request is never treated as done. */
    private handlePageError(err: unknown, page: number): void {
        this.PageErrorMessage = PAGE_ERROR_MESSAGE;
        this.completedStreamKey = null;
        this.failedStreamPage = page;
        LogError(`VisitorsResource: loading a stream page failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    /** Retries the page that failed (Retry in the stream card) with the current filters. */
    public RetryStreamPage(): void {
        this.completedStreamKey = null;
        void this.loadStreamPage(this.failedStreamPage ?? this.CurrentPage, true);
    }

    private resetStreamScroll(): void {
        const wrap = this.tableWrapRef?.nativeElement;
        if (wrap) wrap.scrollTop = 0;
    }

    // ── Inspector (one visitor) ──────────────────────────────────────────────────────────────

    /**
     * After a page commits: honour a pending `?visitor=`, else default to the newest human visitor on
     * the page; a full refresh also re-reads the selected visitor (its event count may have grown),
     * unless that visitor's profile is already loading.
     */
    private async syncInspectorAfterLoad(fullRefresh: boolean): Promise<void> {
        if (this.requestedVisitorID) {
            const requested = this.requestedVisitorID;
            this.requestedVisitorID = null;
            await this.loadInspector(requested, true);
            return;
        }
        if (!this.SelectedVisitorID) {
            await this.selectDefaultVisitor();
            return;
        }
        if (fullRefresh && !UUIDsEqual(this.inspectorInFlightID, this.SelectedVisitorID)) {
            await this.loadInspector(this.SelectedVisitorID, false);
        }
    }

    private async selectDefaultVisitor(): Promise<void> {
        const id = DefaultInspectedVisitorID(this.Rows, this.pageVisitors);
        if (id) {
            await this.loadInspector(id, false);
        } else {
            this.clearSelection();
        }
    }

    /** No selection and no profile; any in-flight profile load is invalidated. */
    private clearSelection(): void {
        this.inspectorGeneration++;
        this.inspectorInFlightID = null;
        this.SelectedVisitorID = null;
        this.Inspected = null;
        this.InspectorError = null;
        this.IsLoadingInspector = false;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    /**
     * Loads ONE visitor (full entity) and its total event count in one `RunViews`. The selection moves
     * immediately and a different visitor's profile is cleared, so the inspector never shows one visitor
     * while another is highlighted. A deep-linked visitor that is malformed or missing falls back to the
     * page default; a selected visitor that disappeared clears the selection.
     */
    private async loadInspector(visitorID: string, fromDeepLink: boolean): Promise<void> {
        if (!IsValidUUID(visitorID)) {
            if (fromDeepLink) await this.selectDefaultVisitor(); // never sent to SQL
            return;
        }
        const generation = this.beginInspectorLoad(visitorID);
        try {
            const [visitorResult, countResult] = await this.runViews(BuildInspectorQueries(visitorID));
            if (generation !== this.inspectorGeneration) return;
            const visitor = RowsOf<MJVisitorEntity>(visitorResult, 'MJ: Visitors')[0];
            if (!visitor) {
                await this.onInspectedVisitorMissing(fromDeepLink);
                return;
            }
            const eventCount = CountOf(countResult, 'MJ: Engagement Events');
            await this.ensureUsers([visitor]);
            if (generation !== this.inspectorGeneration) return;
            this.showInspected(visitor, eventCount, fromDeepLink);
        } catch (err) {
            if (generation === this.inspectorGeneration) {
                this.InspectorError = INSPECTOR_ERROR_MESSAGE;
                LogError(`VisitorsResource: loading the visitor profile failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        } finally {
            if (generation === this.inspectorGeneration) {
                this.IsLoadingInspector = false;
                this.inspectorInFlightID = null;
                this.publishAgentContext();
                this.cdr.markForCheck();
            }
        }
    }

    /** Moves the selection to `visitorID` and owns the inspector loading state; returns the generation. */
    private beginInspectorLoad(visitorID: string): number {
        const generation = ++this.inspectorGeneration;
        if (!UUIDsEqual(this.Inspected?.Visitor.ID, visitorID)) this.Inspected = null;
        this.SelectedVisitorID = visitorID;
        this.InspectorError = null;
        this.IsLoadingInspector = true;
        this.inspectorInFlightID = visitorID;
        this.publishAgentContext();
        this.cdr.markForCheck();
        return generation;
    }

    private async onInspectedVisitorMissing(fromDeepLink: boolean): Promise<void> {
        if (fromDeepLink) {
            await this.selectDefaultVisitor();
            return;
        }
        this.clearSelection(); // the selected visitor no longer exists
    }

    private showInspected(visitor: MJVisitorEntity, eventCount: number, reveal: boolean): void {
        this.SelectedVisitorID = visitor.ID;
        if (reveal) this.InspectorCollapsed = false; // the navigation asked to show this visitor
        this.Inspected = {
            Visitor: visitor,
            DisplayName: VisitorDisplayName(visitor, this.userCache),
            EventCount: eventCount,
            Touches: [
                { Label: 'First touch', Data: visitor.FirstTouchAttributionObject },
                { Label: 'Last touch', Data: visitor.LastTouchAttributionObject },
            ],
        };
    }

    /** Retry in the inspector after a failed profile load. */
    public RetryInspector(): void {
        if (this.SelectedVisitorID) void this.loadInspector(this.SelectedVisitorID, false);
    }

    // ── Pagination ───────────────────────────────────────────────────────────────────────────

    /** Next page; a search still waiting on its debounce is applied instead (from page 1). */
    public async NextPage(): Promise<void> {
        if (this.IsLoading || this.IsLoadingPage) return;
        if (this.takePendingSearch()) {
            await this.loadStreamPage(0);
            return;
        }
        if (!this.HasNextPage) return;
        await this.loadStreamPage(this.CurrentPage + 1, true);
    }

    /** Previous page; a search still waiting on its debounce is applied instead (from page 1). */
    public async PreviousPage(): Promise<void> {
        if (this.IsLoading || this.IsLoadingPage) return;
        if (this.takePendingSearch()) {
            await this.loadStreamPage(0);
            return;
        }
        if (!this.HasPreviousPage) return;
        await this.loadStreamPage(this.CurrentPage - 1, true);
    }

    // ── Live stream ──────────────────────────────────────────────────────────────────────────

    private startLiveRefresh(): void {
        interval(VisitorsResourceComponent.STREAM_REFRESH_MS)
            .pipe(takeUntil(this.destroy$))
            .subscribe(() => {
                const visible = (!this.Data || !this.ParentTabId || this.navigationService.IsTabShowingResource(this.ParentTabId, this.Data))
                    && (typeof document === 'undefined' || !document.hidden);
                // A live tick re-reads KPIs + the current page only — never the cached lookups.
                if (!this.IsPaused && !this.IsLoading && !this.IsLoadingPage && visible) {
                    void this.LoadData();
                }
            });
    }

    public ToggleStreamPause(): void {
        this.IsPaused = !this.IsPaused;
        this.persistPrefs();
        this.publishAgentContext();
        this.cdr.markForCheck();
        if (!this.IsPaused) void this.LoadData(); // a resume re-reads KPIs + the current page (lookups stay cached)
    }

    // ── Inspector layout (splitter + collapse) ───────────────────────────────────────────────

    /** Shows or hides the profile & consent inspector; the stream goes full width while hidden. */
    public ToggleInspector(): void {
        this.endInspectorDrag(false);
        this.InspectorCollapsed = !this.InspectorCollapsed;
        this.persistPrefs();
        this.cdr.markForCheck();
    }

    /**
     * Starts a splitter drag for the initiating pointer only. Pointer capture (where supported) keeps
     * its events on the splitter; window listeners track it until release, cancel, lost capture or blur.
     */
    public OnSplitterPointerDown(event: PointerEvent): void {
        if (event.button !== 0 || this.InspectorCollapsed) return;
        event.preventDefault();
        this.endInspectorDrag(false);
        this.dragPointerId = event.pointerId ?? null;
        this.dragStartX = event.clientX;
        this.dragStartWidthPx = this.InspectorWidthPx;
        this.IsResizingInspector = true;
        this.capturePointer(event);
        window.addEventListener('pointermove', this.onDragMove);
        window.addEventListener('pointerup', this.onDragEnd);
        window.addEventListener('pointercancel', this.onDragEnd);
        window.addEventListener('blur', this.onDragAbort);
        this.cdr.markForCheck();
    }

    private capturePointer(event: PointerEvent): void {
        const target = event.currentTarget instanceof Element ? event.currentTarget : null;
        if (!target || typeof target.setPointerCapture !== 'function' || this.dragPointerId === null) return;
        try {
            target.setPointerCapture(this.dragPointerId);
            target.addEventListener('lostpointercapture', this.onDragAbort);
            this.dragCaptureTarget = target;
        } catch {
            // The pointer is no longer active (released before capture) — window listeners still settle the drag.
        }
    }

    private isDragPointer(event: PointerEvent): boolean {
        return this.dragPointerId === null || event.pointerId == null || event.pointerId === this.dragPointerId;
    }

    /** Arrow keys resize (the inspector sits on the right, so ArrowLeft widens it); Home/End jump to the limits. */
    public OnSplitterKeydown(event: KeyboardEvent): void {
        const next = this.keyboardTargetWidth(event.key);
        if (next === null) return;
        event.preventDefault();
        this.setInspectorWidth(next);
        this.persistPrefs();
    }

    /** Double-click on the splitter restores the default width. */
    public ResetInspectorWidth(): void {
        this.setInspectorWidth(DEFAULT_INSPECTOR_WIDTH_PX);
        this.persistPrefs();
    }

    private keyboardTargetWidth(key: string): number | null {
        switch (key) {
            case 'ArrowLeft': return this.InspectorWidthPx + INSPECTOR_KEYBOARD_STEP_PX;
            case 'ArrowRight': return this.InspectorWidthPx - INSPECTOR_KEYBOARD_STEP_PX;
            case 'Home': return MIN_INSPECTOR_WIDTH_PX;
            case 'End': return MAX_INSPECTOR_WIDTH_PX;
            default: return null;
        }
    }

    /** Dragging left (smaller clientX) widens the right-hand inspector. */
    private dragTo(clientX: number): void {
        if (!this.IsResizingInspector) return;
        this.setInspectorWidth(this.dragStartWidthPx + (this.dragStartX - clientX));
    }

    /** Clamps to the inspector range and to the width the workspace actually has beside the stream. */
    private setInspectorWidth(px: number): void {
        this.InspectorWidthPx = ClampInspectorWidth(px, this.mainRef?.nativeElement.clientWidth ?? null);
        this.cdr.markForCheck();
    }

    /** Removes the drag listeners and pointer capture; `persist` saves the settled width (pointer release). */
    private endInspectorDrag(persist: boolean): void {
        if (typeof window !== 'undefined') {
            window.removeEventListener('pointermove', this.onDragMove);
            window.removeEventListener('pointerup', this.onDragEnd);
            window.removeEventListener('pointercancel', this.onDragEnd);
            window.removeEventListener('blur', this.onDragAbort);
        }
        this.releasePointerCapture();
        this.dragPointerId = null;
        if (!this.IsResizingInspector) return;
        this.IsResizingInspector = false;
        if (persist) this.persistPrefs();
        this.cdr.markForCheck();
    }

    private releasePointerCapture(): void {
        const target = this.dragCaptureTarget;
        if (!target) return;
        this.dragCaptureTarget = null;
        // Detach first: releasing capture fires lostpointercapture, which must not re-enter endInspectorDrag.
        target.removeEventListener('lostpointercapture', this.onDragAbort);
        if (this.dragPointerId !== null && target.hasPointerCapture?.(this.dragPointerId)) {
            target.releasePointerCapture(this.dragPointerId);
        }
    }

    // ── Search, filters, selection ───────────────────────────────────────────────────────────

    /** Search box input: state + prefs update now; the server query waits for the debounce. */
    public OnSearch(text: string): void {
        this.Filters = { ...this.Filters, SearchText: text };
        this.persistPrefs();
        this.publishAgentContext();
        this.cdr.markForCheck();
        this.searchPending = true;
        this.searchInput$.next();
    }

    /**
     * Cancels a search still waiting on its debounce so it can never fire later (and reset the page).
     * Returns whether one was pending — the caller then applies the current search itself.
     */
    private takePendingSearch(): boolean {
        const wasPending = this.searchPending;
        this.searchPending = false;
        this.searchCancel$.next();
        return wasPending;
    }

    /** Immediate (non-debounced) search, used by the agent tool; resolves once the page is loaded. */
    private applySearchNow(text: string): Promise<void> {
        this.takePendingSearch();
        this.Filters = { ...this.Filters, SearchText: text };
        this.persistPrefs();
        this.publishAgentContext();
        return this.loadStreamPage(0);
    }

    public OnFilterValuesChange(values: Record<string, unknown>): void {
        void this.applyFilterValues(values);
    }

    /** Applies the dropdown / chip filters, mirrors them to the URL and reloads page 1 of the stream. */
    private applyFilterValues(values: Record<string, unknown>): Promise<void> {
        this.takePendingSearch();
        const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
        this.Filters = SanitizeVisitorFilters({
            SearchText: this.Filters.SearchText,
            EventType: str(values['EventType']),
            IdentityConfidence: str(values['IdentityConfidence']),
            Traffic: values['Traffic'] === 'Human' || values['Traffic'] === 'Machine' ? values['Traffic'] : null,
            Channel: str(values['Channel']),
        });
        this.pushFilterParams();
        this.persistPrefs();
        this.publishAgentContext();
        return this.loadStreamPage(0);
    }

    public ResetFilters(): void {
        this.takePendingSearch();
        this.Filters = { ...EmptyVisitorFilters(), SearchText: this.Filters.SearchText };
        this.pushFilterParams();
        this.persistPrefs();
        this.publishAgentContext();
        void this.loadStreamPage(0);
    }

    /**
     * Mirrors the dropdown filters to the URL and removes any consumed `?q=` (search text is private and
     * never published); the echo is recognised by {@link isOwnFilterEcho}.
     */
    private pushFilterParams(): void {
        const f = this.Filters;
        this.lastPushedFilterKey = filterParamsKey(f.EventType, f.IdentityConfidence, f.Traffic, f.Channel);
        this.UpdateQueryParams({ q: null, type: f.EventType, identity: f.IdentityConfidence, traffic: f.Traffic, channel: f.Channel });
    }

    public SelectRow(row: StreamRow): void {
        if (!row.VisitorID) return;
        if (UUIDsEqual(row.VisitorID, this.SelectedVisitorID) && (this.InspectedMatchesSelection || this.IsLoadingInspector)) return;
        void this.loadInspector(row.VisitorID, false);
    }

    public IsSelected(row: StreamRow): boolean {
        return !!row.VisitorID && UUIDsEqual(row.VisitorID, this.SelectedVisitorID);
    }

    // ── Agent context + tools (read-only — see SAFETY BOUNDARY) ─────────────────────────────

    private publishAgentContext(): void {
        if (!this.viewReady) return;
        // Identity + consent describe the selected visitor only when its own profile is loaded.
        const inspected = this.InspectedMatchesSelection ? this.Inspected : null;
        this.navigationService.SetAgentContext(
            this,
            BuildVisitorsAgentContext({
                Kpis: this.Kpis,
                Filters: this.Filters,
                FilteredEventCount: this.TotalFilteredCount,
                IsPaused: this.IsPaused,
                IsLoading: this.IsLoading,
                HasSelectedVisitor: !!inspected,
                SelectedVisitorIdentity: inspected?.Visitor.IdentityConfidence ?? null,
                SelectedVisitorConsent: inspected?.Visitor.TrackingConsentState ?? null,
            }),
        );
    }

    // SAFETY BOUNDARY: refresh / search / filter / pause only. No erase, merge, consent or identity writes.
    private registerAgentTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            { Name: 'RefreshVisitors', Description: 'Reload visitors and the engagement event stream.', ParameterSchema: { type: 'object', properties: {} }, Handler: async () => this.handleRefresh() },
            {
                Name: 'SearchEngagementEvents',
                Description: 'Search the engagement stream by visitor, event type, channel, page path or variant. Empty string clears.',
                ParameterSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
                Handler: async (params) => this.handleSearch(params),
            },
            {
                Name: 'FilterVisitorsByTraffic',
                Description: "Filter the stream by classifier: 'Human', 'Machine' or 'All'.",
                ParameterSchema: { type: 'object', properties: { traffic: { type: 'string', enum: ['Human', 'Machine', 'All'] } }, required: ['traffic'] },
                Handler: async (params) => this.handleTraffic(params),
            },
            {
                Name: 'FilterVisitorsByIdentity',
                Description: "Filter by identity confidence: 'Verified', 'Self Asserted', 'Enrichment Inferred', 'Anonymous' or 'All'.",
                ParameterSchema: { type: 'object', properties: { identity: { type: 'string', enum: [...IDENTITY_ORDER, 'All'] } }, required: ['identity'] },
                Handler: async (params) => this.handleIdentity(params),
            },
            { Name: 'ToggleStreamPause', Description: 'Pause or resume the live engagement stream.', ParameterSchema: { type: 'object', properties: {} }, Handler: async () => this.handleTogglePause() },
        ]);
    }

    private async handleRefresh(): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        await this.RefreshData();
        return this.ErrorMessage ? { Success: false, ErrorMessage: this.ErrorMessage } : { Success: true, Data: { EventCount: this.Kpis.EventCount, VisitorCount: this.Kpis.VisitorCount } };
    }

    private async handleSearch(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const check = ValidateStringParam(params['query'], 'query');
        if (!check.ok) return check.result;
        await this.applySearchNow(check.value.trim());
        return this.filterToolResult();
    }

    private async handleTraffic(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const check = ValidateEnumParam(params['traffic'], ['Human', 'Machine', 'All'] as const, 'traffic');
        if (!check.ok) return check.result;
        await this.applyFilterValues({ ...this.FilterValues, Traffic: check.value === 'All' ? null : check.value });
        return this.filterToolResult();
    }

    private async handleIdentity(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const allowed: ReadonlyArray<MJVisitorEntity['IdentityConfidence'] | 'All'> = [...IDENTITY_ORDER, 'All'];
        const check = ValidateEnumParam(params['identity'], allowed, 'identity');
        if (!check.ok) return check.result;
        await this.applyFilterValues({ ...this.FilterValues, IdentityConfidence: check.value === 'All' ? null : check.value });
        return this.filterToolResult();
    }

    /**
     * Result of a search / filter tool once the stream has settled (a newer request that replaced the
     * tool's own is awaited too): the true server-filtered count, or a stable failure message.
     */
    private async filterToolResult(): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        while (this.pendingStreamPromise) await this.pendingStreamPromise;
        const failure = this.PageErrorMessage;
        return failure ? { Success: false, ErrorMessage: failure } : { Success: true, Data: { MatchingEventCount: this.TotalFilteredCount } };
    }

    private async handleTogglePause(): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        this.ToggleStreamPause();
        return { Success: true, Data: { StreamPaused: this.IsPaused } };
    }
}

/** Tree-shaking prevention — referenced from the package public API. */
export function LoadVisitorsResource(): void {
    // Intentionally empty: forces inclusion of the @RegisterClass side effect.
}
