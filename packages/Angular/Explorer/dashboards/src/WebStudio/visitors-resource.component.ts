import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, inject } from '@angular/core';
import { LogError, RunView } from '@memberjunction/core';
import { MJVisitorEntity, ResourceData } from '@memberjunction/core-entities';
import { IndexByUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import { interval, takeUntil } from 'rxjs';
import { AgentToolResult, ValidateEnumParam, ValidateStringParam } from '../shared/agent-tool-validation';
import { BuildVisitorsAgentContext } from './visitors-agent-context';
import {
    BreakdownItem,
    BuildStreamRows,
    ComputeVisitorKpis,
    ConsentBreakdown,
    CountActiveFilters,
    DefaultInspectedVisitorID,
    DistinctValues,
    EmptyVisitorFilters,
    FilterStreamRows,
    FindVisitor,
    IDENTITY_ORDER,
    IdentityBreakdown,
    PageLookupRow,
    StreamEventRow,
    StreamRow,
    TrafficClass,
    UserLookupRow,
    VariantLookupRow,
    VisitorDisplayName,
    VisitorKpis,
    VisitorRow,
    VisitorStreamFilters,
} from './visitors-view-model';
import { LoadAllWithKeyset, RowsOf } from './web-studio-data';
import {
    ClampInspectorWidth,
    DEFAULT_INSPECTOR_WIDTH_PX,
    DefaultVisitorsPrefs,
    HasVisitorFilterParams,
    INSPECTOR_KEYBOARD_STEP_PX,
    MAX_INSPECTOR_WIDTH_PX,
    MIN_INSPECTOR_WIDTH_PX,
    NormalizeVisitorsPrefs,
    VISITORS_PREFS_KEY,
    VisitorsPrefs,
} from './web-studio-prefs';

/** Event fields the stream reads (a `simple` projection — the stream can be large). */
const EVENT_FIELDS: Array<keyof StreamEventRow> = ['ID', 'VisitorID', 'EventType', 'Channel', 'SourceEntity', 'SourceRecordID', 'SplitTestVariantID', 'IsMachineEvent', 'OccurredAt', 'PageURL', 'UTMSource', 'UTMCampaign'];

/** Traffic filter values. */
const TRAFFIC_VALUES: readonly TrafficClass[] = ['Human', 'Machine'];

/** Selected-visitor inspector view-model. */
export interface InspectedVisitor {
    Visitor: VisitorRow;
    DisplayName: string;
    EventCount: number;
    /** First- and last-touch attribution snapshots. */
    Touches: Array<{ Label: string; Data: VisitorRow['FirstTouchAttributionObject'] }>;
}

/**
 * Web Studio → Visitors. Thin L3 host over real `MJ: Visitors` + `MJ: Engagement Events` (newest
 * first), resolving visitor names (`MJ: Users`), page paths (`MJ: Pages`) and variant keys
 * (`MJ: Split Test Variants`). Read-only: a live stream with search + filters, KPI cards, and a
 * profile & consent inspector for the selected visitor. While live, the stream re-reads every
 * {@link VisitorsResourceComponent.STREAM_REFRESH_MS} ms.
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

    private readonly cdr = inject(ChangeDetectorRef);

    public IsLoading = false;
    public IsPaused = false;
    public ErrorMessage: string | null = null;
    public LastRefreshedAt: Date | null = null;

    public Visitors: VisitorRow[] = [];
    private events: StreamEventRow[] = [];
    private pages: PageLookupRow[] = [];
    private variants: VariantLookupRow[] = [];
    private users: UserLookupRow[] = [];

    public AllRows: StreamRow[] = [];
    public FilteredRows: StreamRow[] = [];
    public Kpis: VisitorKpis = ComputeVisitorKpis([], []);
    public IdentityItems: BreakdownItem[] = [];
    public ConsentItems: BreakdownItem[] = [];
    public Filters: VisitorStreamFilters = EmptyVisitorFilters();
    public FilterFields: FilterFieldConfig[] = [];
    public SelectedVisitorID: string | null = null;
    public Inspected: InspectedVisitor | null = null;

    /** Width of the profile & consent inspector (right column), set by the splitter. */
    public InspectorWidthPx = DEFAULT_INSPECTOR_WIDTH_PX;
    /** When true the inspector is hidden and the stream spans the full width. */
    public InspectorCollapsed = false;
    /** True while the splitter is being dragged. */
    public IsResizingInspector = false;
    public readonly MinInspectorWidthPx = MIN_INSPECTOR_WIDTH_PX;
    public readonly MaxInspectorWidthPx = MAX_INSPECTOR_WIDTH_PX;

    private viewReady = false;
    private loadGeneration = 0;
    private dragStartX = 0;
    private dragStartWidthPx = DEFAULT_INSPECTOR_WIDTH_PX;
    private readonly onDragMove = (event: PointerEvent): void => this.dragTo(event.clientX);
    private readonly onDragEnd = (): void => this.endInspectorDrag(true);

    override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.restorePrefs(this.GetQueryParams());
        await this.LoadData();
        this.startLiveRefresh();
        this.NotifyLoadComplete();
    }

    override ngOnDestroy(): void {
        this.endInspectorDrag(false);
        void FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        super.ngOnDestroy();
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

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.applyFilterParams(params);
        this.persistPrefs();
        this.applyFilters();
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
        if (HasVisitorFilterParams(params)) {
            this.applyFilterParams(params);
            return;
        }
        this.Filters = { ...prefs.Filters };
        if (CountActiveFilters(this.Filters) > 0) this.pushFilterParams();
    }

    private persistPrefs(): void {
        const prefs: VisitorsPrefs = {
            InspectorWidthPx: this.InspectorWidthPx,
            InspectorCollapsed: this.InspectorCollapsed,
            IsPaused: this.IsPaused,
            Filters: { ...this.Filters },
        };
        WriteUserJsonSettingDebounced(VISITORS_PREFS_KEY, prefs);
    }

    /** `?q=&type=&identity=&traffic=&channel=` → filter state. */
    private applyFilterParams(params: Record<string, string>): void {
        const traffic = params['traffic'];
        this.Filters = {
            SearchText: params['q'] ?? '',
            EventType: params['type'] || null,
            IdentityConfidence: params['identity'] || null,
            Traffic: traffic === 'Human' || traffic === 'Machine' ? traffic : null,
            Channel: params['channel'] || null,
        };
    }

    // ── View helpers ─────────────────────────────────────────────────────────────────────────

    public get ActiveFilterCount(): number {
        return CountActiveFilters(this.Filters);
    }

    public get FilterValues(): Record<string, unknown> {
        return { EventType: this.Filters.EventType, IdentityConfidence: this.Filters.IdentityConfidence, Traffic: this.Filters.Traffic, Channel: this.Filters.Channel };
    }

    public IdentityClass(identity: string): string {
        return identity.toLowerCase().replace(/\s+/g, '-');
    }

    public BreakdownWidth(count: number, total: number): number {
        return total > 0 ? Math.round((count / total) * 100) : 0;
    }

    // ── Loading ──────────────────────────────────────────────────────────────────────────────

    /** Loads visitors, events (newest first) and the name/page/variant lookups in one batch. */
    public async LoadData(): Promise<void> {
        const generation = ++this.loadGeneration;
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();
        try {
            const p = this.ProviderToUse;
            const [visitors, events, [pages, variants, users]] = await Promise.all([
                LoadAllWithKeyset<MJVisitorEntity>(p, { EntityName: 'MJ: Visitors', ResultType: 'entity_object' }),
                LoadAllWithKeyset<StreamEventRow>(p, { EntityName: 'MJ: Engagement Events', Fields: EVENT_FIELDS, ResultType: 'simple' }),
                RunView.FromMetadataProvider(p).RunViews(
                    [
                        { EntityName: 'MJ: Pages', Fields: ['ID', 'Name', 'Slug', 'ParentPageID'], ResultType: 'simple' },
                        { EntityName: 'MJ: Split Test Variants', Fields: ['ID', 'VariantKey', 'Name'], ResultType: 'simple' },
                        { EntityName: 'MJ: Users', Fields: ['ID', 'Name'], ResultType: 'simple' },
                    ],
                    p.CurrentUser,
                ),
            ]);
            if (generation !== this.loadGeneration) return;
            this.Visitors = [...visitors].sort((a, b) => new Date(b.LastSeenAt).getTime() - new Date(a.LastSeenAt).getTime());
            this.events = [...events].sort((a, b) => new Date(b.OccurredAt).getTime() - new Date(a.OccurredAt).getTime());
            this.pages = RowsOf<PageLookupRow>(pages, 'MJ: Pages');
            this.variants = RowsOf<VariantLookupRow>(variants, 'MJ: Split Test Variants');
            this.users = RowsOf<UserLookupRow>(users, 'MJ: Users');
            this.rebuild();
            this.LastRefreshedAt = new Date();
        } catch (err) {
            this.ErrorMessage = err instanceof Error ? err.message : String(err);
            LogError(`VisitorsResource: ${this.ErrorMessage}`);
        } finally {
            if (generation === this.loadGeneration) {
                this.IsLoading = false;
                this.publishAgentContext();
                this.cdr.markForCheck();
            }
        }
    }

    private rebuild(): void {
        this.AllRows = BuildStreamRows(this.events, { Visitors: this.Visitors, Pages: this.pages, Variants: this.variants, Users: this.users });
        this.Kpis = ComputeVisitorKpis(this.Visitors, this.events);
        this.IdentityItems = IdentityBreakdown(this.Visitors);
        this.ConsentItems = ConsentBreakdown(this.Visitors);
        this.FilterFields = this.buildFilterFields();
        if (!this.SelectedVisitorID || !FindVisitor(this.Visitors, this.SelectedVisitorID)) {
            this.SelectedVisitorID = DefaultInspectedVisitorID(this.AllRows, this.Visitors);
        }
        this.applyFilters();
    }

    private buildFilterFields(): FilterFieldConfig[] {
        const options = (values: readonly string[]): FilterFieldConfig['options'] => [{ text: 'All', value: null }, ...values.map((v) => ({ text: v, value: v }))];
        return [
            { key: 'EventType', type: 'dropdown', label: 'Event type', icon: 'fa-solid fa-bolt', options: options(DistinctValues(this.AllRows, (r) => r.EventType)), filterable: true },
            { key: 'IdentityConfidence', type: 'dropdown', label: 'Identity', icon: 'fa-solid fa-id-badge', options: options(IDENTITY_ORDER) },
            { key: 'Traffic', type: 'chips', label: 'Traffic', icon: 'fa-solid fa-robot', chipOptions: [{ text: 'All', value: null }, ...TRAFFIC_VALUES.map((t) => ({ text: t, value: t }))] },
            { key: 'Channel', type: 'dropdown', label: 'Channel', icon: 'fa-solid fa-tower-broadcast', options: options(DistinctValues(this.AllRows, (r) => r.Channel)) },
        ];
    }

    private applyFilters(): void {
        this.FilteredRows = FilterStreamRows(this.AllRows, this.Filters);
        this.refreshInspector();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private refreshInspector(): void {
        const visitor = FindVisitor(this.Visitors, this.SelectedVisitorID);
        if (!visitor) {
            this.Inspected = null;
            return;
        }
        this.Inspected = {
            Visitor: visitor,
            DisplayName: VisitorDisplayName(visitor, IndexByUUID(this.users)),
            EventCount: this.AllRows.filter((r) => !!r.VisitorID && UUIDsEqual(r.VisitorID, visitor.ID)).length,
            Touches: [
                { Label: 'First touch', Data: visitor.FirstTouchAttributionObject },
                { Label: 'Last touch', Data: visitor.LastTouchAttributionObject },
            ],
        };
    }

    // ── Live stream ──────────────────────────────────────────────────────────────────────────

    private startLiveRefresh(): void {
        interval(VisitorsResourceComponent.STREAM_REFRESH_MS)
            .pipe(takeUntil(this.destroy$))
            .subscribe(() => {
                const visible = (!this.Data || !this.ParentTabId || this.navigationService.IsTabShowingResource(this.ParentTabId, this.Data))
                    && (typeof document === 'undefined' || !document.hidden);
                if (!this.IsPaused && !this.IsLoading && visible) {
                    void this.LoadData();
                }
            });
    }

    public ToggleStreamPause(): void {
        this.IsPaused = !this.IsPaused;
        this.persistPrefs();
        this.publishAgentContext();
        this.cdr.markForCheck();
        if (!this.IsPaused) void this.LoadData();
    }

    // ── Inspector layout (splitter + collapse) ───────────────────────────────────────────────

    /** Shows or hides the profile & consent inspector; the stream goes full width while hidden. */
    public ToggleInspector(): void {
        this.endInspectorDrag(false);
        this.InspectorCollapsed = !this.InspectorCollapsed;
        this.persistPrefs();
        this.cdr.markForCheck();
    }

    /** Starts a splitter drag; window listeners track the pointer until release. */
    public OnSplitterPointerDown(event: PointerEvent): void {
        if (event.button !== 0 || this.InspectorCollapsed) return;
        event.preventDefault();
        this.endInspectorDrag(false);
        this.dragStartX = event.clientX;
        this.dragStartWidthPx = this.InspectorWidthPx;
        this.IsResizingInspector = true;
        window.addEventListener('pointermove', this.onDragMove);
        window.addEventListener('pointerup', this.onDragEnd);
        window.addEventListener('pointercancel', this.onDragEnd);
        this.cdr.markForCheck();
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

    private setInspectorWidth(px: number): void {
        this.InspectorWidthPx = ClampInspectorWidth(px);
        this.cdr.markForCheck();
    }

    /** Removes the drag listeners; `persist` saves the settled width (pointer release). */
    private endInspectorDrag(persist: boolean): void {
        if (typeof window !== 'undefined') {
            window.removeEventListener('pointermove', this.onDragMove);
            window.removeEventListener('pointerup', this.onDragEnd);
            window.removeEventListener('pointercancel', this.onDragEnd);
        }
        if (!this.IsResizingInspector) return;
        this.IsResizingInspector = false;
        if (persist) this.persistPrefs();
        this.cdr.markForCheck();
    }

    // ── Search, filters, selection ───────────────────────────────────────────────────────────

    public OnSearch(text: string): void {
        this.Filters = { ...this.Filters, SearchText: text };
        this.persistPrefs();
        this.applyFilters();
    }

    public OnFilterValuesChange(values: Record<string, unknown>): void {
        const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
        const traffic = str(values['Traffic']);
        this.Filters = {
            ...this.Filters,
            EventType: str(values['EventType']),
            IdentityConfidence: str(values['IdentityConfidence']),
            Traffic: traffic === 'Human' || traffic === 'Machine' ? traffic : null,
            Channel: str(values['Channel']),
        };
        this.pushFilterParams();
        this.persistPrefs();
        this.applyFilters();
    }

    public ResetFilters(): void {
        this.Filters = { ...EmptyVisitorFilters(), SearchText: this.Filters.SearchText };
        this.pushFilterParams();
        this.persistPrefs();
        this.applyFilters();
    }

    private pushFilterParams(): void {
        const f = this.Filters;
        this.UpdateQueryParams({ type: f.EventType, identity: f.IdentityConfidence, traffic: f.Traffic, channel: f.Channel });
    }

    public SelectRow(row: StreamRow): void {
        if (!row.VisitorID) return;
        this.SelectedVisitorID = row.VisitorID;
        this.refreshInspector();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public IsSelected(row: StreamRow): boolean {
        return !!row.VisitorID && UUIDsEqual(row.VisitorID, this.SelectedVisitorID);
    }

    // ── Agent context + tools (read-only — see SAFETY BOUNDARY) ─────────────────────────────

    private publishAgentContext(): void {
        if (!this.viewReady) return;
        this.navigationService.SetAgentContext(
            this,
            BuildVisitorsAgentContext({
                Kpis: this.Kpis,
                Filters: this.Filters,
                FilteredEventCount: this.FilteredRows.length,
                IsPaused: this.IsPaused,
                IsLoading: this.IsLoading,
                HasSelectedVisitor: !!this.Inspected,
                SelectedVisitorIdentity: this.Inspected?.Visitor.IdentityConfidence ?? null,
                SelectedVisitorConsent: this.Inspected?.Visitor.TrackingConsentState ?? null,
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
        await this.LoadData();
        return this.ErrorMessage ? { Success: false, ErrorMessage: this.ErrorMessage } : { Success: true, Data: { EventCount: this.Kpis.EventCount, VisitorCount: this.Kpis.VisitorCount } };
    }

    private async handleSearch(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const check = ValidateStringParam(params['query'], 'query');
        if (!check.ok) return check.result;
        this.OnSearch(check.value.trim());
        return { Success: true, Data: { MatchingEventCount: this.FilteredRows.length } };
    }

    private async handleTraffic(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const check = ValidateEnumParam(params['traffic'], ['Human', 'Machine', 'All'] as const, 'traffic');
        if (!check.ok) return check.result;
        this.OnFilterValuesChange({ ...this.FilterValues, Traffic: check.value === 'All' ? null : check.value });
        return { Success: true, Data: { MatchingEventCount: this.FilteredRows.length } };
    }

    private async handleIdentity(params: Record<string, unknown>): Promise<AgentToolResult & { Data?: Record<string, unknown> }> {
        const allowed: ReadonlyArray<MJVisitorEntity['IdentityConfidence'] | 'All'> = [...IDENTITY_ORDER, 'All'];
        const check = ValidateEnumParam(params['identity'], allowed, 'identity');
        if (!check.ok) return check.result;
        this.OnFilterValuesChange({ ...this.FilterValues, IdentityConfidence: check.value === 'All' ? null : check.value });
        return { Success: true, Data: { MatchingEventCount: this.FilteredRows.length } };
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
