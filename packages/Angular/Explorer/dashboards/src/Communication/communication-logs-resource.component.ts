import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { ResourceData, MJCommunicationLogEntity, MJCommunicationActivityEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { CompositeKey, type IMetadataProvider, RunView, type RunViewParameters } from '@memberjunction/core';
import { FilterFieldConfig, type ViewToggleOption } from '@memberjunction/ng-ui-components';
import { Subject } from 'rxjs';
import { debounceTime, takeUntil } from 'rxjs/operators';
import { GetCommunicationStatusClass } from './communication-ui.helpers';
import { BuildLikeContainsPattern, LikeContainsPredicate, SEARCH_PATTERN_PARAM, SearchNeedle } from '../WebStudio/visitors-filter-sql';

/** Columns projected for the paged log list (table + thread views). */
const LOG_LIST_FIELDS = [
    'ID',
    'Status',
    'Direction',
    'CommunicationProvider',
    'CommunicationProviderMessageType',
    'MessageDate',
    'ErrorMessage',
    'RecipientAddress',
    'SenderAddress',
    'CommunicationSender',
    'CommunicationPreference',
    'MessageClass',
    'ComplianceDecision',
    'IsDryRun',
    'ScheduledAt',
    'ProviderMessageID',
    'ExternalThreadKey',
    'Entity',
    'RecordID',
    'CommunicationRunID',
] as const satisfies ReadonlyArray<keyof MJCommunicationLogEntity>;

/** Large columns loaded only for the single log shown in the detail drawer. */
const LOG_DETAIL_FIELDS = [
    'ID',
    'MessageContent',
    'ComplianceDecision',
    'CorrelationData',
    'DeferredPayload',
    'ErrorMessage',
] as const satisfies ReadonlyArray<keyof MJCommunicationLogEntity>;

/** Columns scanned (and then discarded) to derive the thread-view CTIA / sender-auth badges. */
const LOG_THREAD_SIGNAL_FIELDS = [
    'ID',
    'MessageContent',
    'CorrelationData',
] as const satisfies ReadonlyArray<keyof MJCommunicationLogEntity>;

const LOG_ACTIVITY_FIELDS = [
    'ID',
    'EventType',
    'OccurredAt',
    'IsMachineEvent',
    'TargetURL',
    'BounceCode',
    'BounceReason',
    'CommunicationProvider',
] as const satisfies ReadonlyArray<keyof MJCommunicationActivityEntity>;

/** Text columns of the log view matched by the free-text search (server-side `LIKE`). */
const LOG_SEARCH_COLUMNS = [
    'RecipientAddress',
    'SenderAddress',
    'CommunicationSender',
    'CommunicationPreference',
    'CommunicationProvider',
    'CommunicationProviderMessageType',
    'ExternalThreadKey',
    'ProviderMessageID',
    'ErrorMessage',
    'Status',
    'Direction',
    'MessageClass',
] as const satisfies ReadonlyArray<keyof MJCommunicationLogEntity>;

/** `ResultType: 'simple'` row shapes — each matches its `Fields` list exactly, so reading an unprojected column fails to compile. */
type LogListRow = Pick<MJCommunicationLogEntity, (typeof LOG_LIST_FIELDS)[number]>;
type LogDetailRow = Pick<MJCommunicationLogEntity, (typeof LOG_DETAIL_FIELDS)[number]>;
type LogThreadSignalRow = Pick<MJCommunicationLogEntity, (typeof LOG_THREAD_SIGNAL_FIELDS)[number]>;
type LogActivityRow = Pick<MJCommunicationActivityEntity, (typeof LOG_ACTIVITY_FIELDS)[number]>;

type CtiaKeyword = 'STOP' | 'HELP' | 'START';
const CTIA_KEYWORDS: ReadonlyArray<CtiaKeyword> = ['STOP', 'HELP', 'START'];

/** Badge signals derived from one log's `MessageContent` / `CorrelationData`; the raw text is not retained. */
interface LogThreadSignal {
    CtiaKeywords: CtiaKeyword[];
    AuthPass: boolean;
}

/** A provider drill-down handed to the Logs surface (Providers & Ingress → "View logs"). */
export interface CommunicationLogsProviderFilter {
    ProviderID: string;
    ProviderName: string;
}

type LogStatus = MJCommunicationLogEntity['Status'];
type LogDirection = MJCommunicationLogEntity['Direction'];
type LogMessageClass = NonNullable<MJCommunicationLogEntity['MessageClass']>;
type ActivityEventType = MJCommunicationActivityEntity['EventType'];

type LogStatusFilter = '' | LogStatus;
type LogDirectionFilter = '' | LogDirection;
type LogMessageClassFilter = '' | LogMessageClass;
type LogDryRunFilter = '' | 'live' | 'dryrun';
type LogsViewMode = 'table' | 'threads';

interface LogsUserPrefs {
    StatusFilter?: LogStatusFilter;
    DirectionFilter?: LogDirectionFilter;
    MessageClassFilter?: LogMessageClassFilter;
    DryRunFilter?: LogDryRunFilter;
    ViewMode?: LogsViewMode;
}

interface ComplianceSummary {
    Label: string;
    Variant: 'allowed' | 'blocked' | 'shadow' | 'deferred' | 'verified' | 'neutral' | 'none';
    Icon: string;
}

interface ParsedComplianceDecision {
    IsJson: boolean;
    Decision: string | null;
    Reason: string | null;
    Detail: string | null;
    Channel: string | null;
    ProviderKey: string | null;
    SenderAuthVerified: boolean | null;
    PrettyJson: string;
}

interface LogThreadGroup {
    ThreadKey: string;
    Participant: string;
    Messages: LogListRow[];
    LatestDate: Date | string;
    AuthVerified: boolean;
    CtiaKeywords: string[];
}

@RegisterClass(BaseResourceComponent, 'CommunicationLogsResource')
@Component({
    standalone: false,
    selector: 'mj-communication-logs-resource',
    templateUrl: './communication-logs-resource.component.html',
    styleUrls: ['./communication-logs-resource.component.css'],
    host: { '[class.comms-embedded]': 'Embedded' },
})
export class CommunicationLogsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    @Input() public override Provider: IMetadataProvider | null = null;
    private static readonly PREFS_SETTING = 'mj.communication.logs.prefs.v1';
    private static readonly PAGE_SIZE = 50; // Initial page size for interactive log browsing; Load More fetches subsequent pages without a hard total cap
    private static readonly SHORT_ID_LENGTH = 8; // Standard 8-char prefix shown for Run #xxxxxxxx chips
    private static readonly SEARCH_DEBOUNCE_MS = 300; // wait for a typing pause before issuing the server-side search query

    /** When true the parent left-nav shell owns page identity; render `mj-page-header-interior` instead of the full page chrome. */
    @Input() public Embedded = false;

    /**
     * Run to filter to on first load (Bulk Runs → "View logs"). Applied before the initial query so the
     * first page is already filtered; a later change re-filters the mounted list.
     */
    @Input()
    public set InitialRunId(value: string | null) {
        const normalized = (value ?? '').trim();
        if (UUIDsEqual(normalized, this._initialRunId)) {
            return;
        }
        this._initialRunId = normalized;
        if (this.isInitialized && normalized) {
            void this.SetRunFilter(normalized);
        }
    }
    public get InitialRunId(): string | null {
        return this._initialRunId || null;
    }

    /**
     * Provider to filter to on first load (Providers & Ingress → "View logs"). Filters server-side by
     * `CommunicationProviderID`; applied before the initial query, and re-applied if it changes later.
     */
    @Input()
    public set InitialProviderFilter(value: CommunicationLogsProviderFilter | null) {
        if (UUIDsEqual(value?.ProviderID ?? '', this._initialProviderFilter?.ProviderID ?? '')) {
            return;
        }
        this._initialProviderFilter = value;
        if (this.isInitialized && value) {
            void this.SetProviderFilter(value);
        }
    }
    public get InitialProviderFilter(): CommunicationLogsProviderFilter | null {
        return this._initialProviderFilter;
    }

    public readonly ViewModeOptions: ViewToggleOption[] = [
        { key: 'table', icon: 'fa-solid fa-table-list', label: 'Table' },
        { key: 'threads', icon: 'fa-solid fa-comments', label: 'Threads' },
    ];

    public Logs: LogListRow[] = [];

    /** @deprecated Use {@link Logs}. */
    public get logs(): LogListRow[] {
        return this.Logs;
    }
    /** @deprecated Use {@link Logs}. */
    public set logs(value: LogListRow[]) {
        this.Logs = value;
    }

    public FilteredLogs: LogListRow[] = [];

    /** @deprecated Use {@link FilteredLogs}. */
    public get filteredLogs(): LogListRow[] {
        return this.FilteredLogs;
    }
    /** @deprecated Use {@link FilteredLogs}. */
    public set filteredLogs(value: LogListRow[]) {
        this.FilteredLogs = value;
    }

    public ThreadGroups: LogThreadGroup[] = [];
    public UnthreadedLogs: LogListRow[] = [];
    public TotalRowCount = 0;

    public IsLoading = false;

    /** @deprecated Use {@link IsLoading}. */
    public get isLoading(): boolean {
        return this.IsLoading;
    }
    /** @deprecated Use {@link IsLoading}. */
    public set isLoading(value: boolean) {
        this.IsLoading = value;
    }

    public IsLoadingMore = false;
    public StatusFilter: LogStatusFilter = '';

    /** @deprecated Use {@link StatusFilter}. */
    public get statusFilter(): LogStatusFilter {
        return this.StatusFilter;
    }
    /** @deprecated Use {@link StatusFilter}. */
    public set statusFilter(value: string) {
        this.StatusFilter = this.parseStatusFilter(value);
    }

    public DirectionFilter: LogDirectionFilter = '';
    public MessageClassFilter: LogMessageClassFilter = '';
    public DryRunFilter: LogDryRunFilter = '';
    public RunIdFilter = '';
    /** Server-side `CommunicationProviderID` filter set by the Providers & Ingress drill-down (or the `providerId` query param). */
    public ProviderIdFilter = '';
    public ViewMode: LogsViewMode = 'table';
    /** Set when the last list load failed; rendered as a non-blocking alert above the list. */
    public LoadError = '';
    /** True when the thread-badge scan failed, so CTIA / sender-auth badges may be incomplete. */
    public ThreadSignalsUnavailable = false;

    public SelectedLog: LogListRow | null = null;
    public SelectedLogDetail: LogDetailRow | null = null;
    public SelectedLogActivities: LogActivityRow[] = [];
    public IsLoadingDetail = false;
    public DetailError = '';
    public ShowCorrelationData = false;
    public ShowDeferredPayload = false;
    public ShowComplianceRawJson = false;

    private searchText = '';
    private detailRequestToken = 0;
    /** Monotonic token for list loads — a response is applied only if no newer load started after it. */
    private listRequestToken = 0;
    /** The server filter the currently displayed rows were loaded with (null before the first load). */
    private loadedServerFilter: string | null = null;
    private isDestroyed = false;
    private isInitialized = false;
    private _initialRunId = '';
    private _initialProviderFilter: CommunicationLogsProviderFilter | null = null;
    private providerFilterName = '';
    private readonly searchChanged$ = new Subject<void>();
    private readonly threadSignalsByLogId = new UUIDMap<LogThreadSignal>();

    private readonly filterFieldsConfig: FilterFieldConfig[] = [
        {
            key: 'status',
            type: 'chips',
            label: 'Status',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'Complete', value: 'Complete', icon: 'fa-solid fa-circle-check' },
                { text: 'In-Progress', value: 'In-Progress', icon: 'fa-solid fa-spinner' },
                { text: 'Pending', value: 'Pending', icon: 'fa-solid fa-clock' },
                { text: 'Failed', value: 'Failed', icon: 'fa-solid fa-circle-xmark' },
            ],
        },
        {
            key: 'direction',
            type: 'chips',
            label: 'Direction',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'Sending', value: 'Sending', icon: 'fa-solid fa-paper-plane' },
                { text: 'Receiving', value: 'Receiving', icon: 'fa-solid fa-inbox' },
            ],
        },
        {
            key: 'messageClass',
            type: 'chips',
            label: 'Message Class',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'Marketing', value: 'Marketing' },
                { text: 'Operational', value: 'Operational' },
                { text: 'Transactional', value: 'Transactional' },
            ],
        },
        {
            key: 'dryRun',
            type: 'chips',
            label: 'Delivery Mode',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'Live Only', value: 'live' },
                { text: 'Dry-Run Only', value: 'dryrun', icon: 'fa-solid fa-flask' },
            ],
        },
    ];

    /** The current free-text search applied to the log list (bound to search box & agent context). */
    public get SearchText(): string {
        return this.searchText;
    }

    /** Display name for the active provider filter (falls back to a loaded row's provider when only the id is known). */
    public get ProviderFilterLabel(): string {
        return this.providerFilterName || this.Logs[0]?.CommunicationProvider || 'the selected provider';
    }

    public get HasMoreLogs(): boolean {
        return this.Logs.length < this.TotalRowCount;
    }

    public get FilterFields(): FilterFieldConfig[] {
        return this.filterFieldsConfig;
    }

    /** @deprecated Use {@link FilterFields}. */
    public get filterFields(): FilterFieldConfig[] {
        return this.FilterFields;
    }

    public get FilterValues(): Record<string, unknown> {
        return {
            status: this.StatusFilter,
            direction: this.DirectionFilter,
            messageClass: this.MessageClassFilter,
            dryRun: this.DryRunFilter,
        };
    }

    /** @deprecated Use {@link FilterValues}. */
    public get filterValues(): Record<string, unknown> {
        return this.FilterValues;
    }

    public get ActiveFilterCount(): number {
        let count = 0;
        if (this.StatusFilter) count++;
        if (this.DirectionFilter) count++;
        if (this.MessageClassFilter) count++;
        if (this.DryRunFilter) count++;
        return count;
    }

    public get SelectedComplianceDecision(): ParsedComplianceDecision | null {
        const raw = this.SelectedLogDetail?.ComplianceDecision ?? this.SelectedLog?.ComplianceDecision;
        return this.parseComplianceDecision(raw);
    }

    public get SelectedErrorMessage(): string | null {
        const raw = this.SelectedLogDetail?.ErrorMessage ?? this.SelectedLog?.ErrorMessage;
        return raw && raw.trim().length > 0 ? raw : null;
    }

    public get FormattedMessageContent(): string | null {
        return this.formatJsonOrRaw(this.SelectedLogDetail?.MessageContent);
    }

    public get FormattedCorrelationData(): string | null {
        return this.formatJsonOrRaw(this.SelectedLogDetail?.CorrelationData);
    }

    public get FormattedDeferredPayload(): string | null {
        return this.formatJsonOrRaw(this.SelectedLogDetail?.DeferredPayload);
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.applyInitialState();
        this.searchChanged$
            .pipe(debounceTime(CommunicationLogsResourceComponent.SEARCH_DEBOUNCE_MS), takeUntil(this.destroy$))
            .subscribe(() => this.reloadIfServerFilterChanged());
        this.isInitialized = true;
        await this.LoadData(false);
        this.NotifyLoadComplete();
    }

    ngOnDestroy(): void {
        this.isDestroyed = true;
        this.searchChanged$.complete();
        void FlushPendingUserJsonSetting(CommunicationLogsResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        // Embedded in the Communications shell this tab has no tab id, so the base class delivers
        // every Explorer tab's params here. They are not this tab's state: ignore them.
        if (this.Embedded) {
            return;
        }
        this.applyQueryParams(params, true);
        this.reloadIfServerFilterChanged();
    }

    public async LoadData(append = false): Promise<void> {
        if (append && (this.IsLoading || this.IsLoadingMore)) {
            return;
        }
        const token = ++this.listRequestToken;
        const serverFilter = this.buildServerFilter();
        if (!append) {
            // A fresh load supersedes any in-flight "load more" page, whose response is now dropped.
            this.IsLoadingMore = false;
            this.loadedServerFilter = this.buildServerFilterKey();
        }
        this.setLoadingState(append, true);
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<LogListRow>({
                EntityName: 'MJ: Communication Logs',
                ExtraFilter: serverFilter,
                Parameters: this.buildSearchParameters(),
                OrderBy: 'MessageDate DESC',
                StartRow: append ? this.Logs.length : 0,
                MaxRows: CommunicationLogsResourceComponent.PAGE_SIZE,
                Fields: [...LOG_LIST_FIELDS],
                ResultType: 'simple',
            });
            if (this.isStaleListRequest(token)) {
                return;
            }
            this.applyListResult(result.Success, result.Results ?? [], append, result.TotalRowCount, result.ErrorMessage);
            if (!result.Success && !append) {
                // Nothing is loaded for this filter: the next filter check must load it again.
                this.loadedServerFilter = null;
            }
        } catch (error) {
            if (!this.isStaleListRequest(token)) {
                console.error('Error loading logs:', error);
                if (!append) {
                    this.loadedServerFilter = null;
                }
                this.LoadError = error instanceof Error ? error.message : 'Failed to load communication logs.';
            }
        } finally {
            if (!this.isStaleListRequest(token)) {
                this.setLoadingState(append, false);
            }
        }
    }

    /** @deprecated Use {@link LoadData}. */
    public loadData(): Promise<void> {
        return this.LoadData(false);
    }

    public async LoadMore(): Promise<void> {
        if (!this.HasMoreLogs || this.IsLoadingMore) {
            return;
        }
        await this.LoadData(true);
    }

    /** Free-text search — applied server-side (debounced) so it covers every log, not just the loaded page. */
    public OnSearchValue(value: string): void {
        const next = value ?? '';
        if (next === this.searchText) {
            return;
        }
        this.searchText = next;
        this.syncQueryParams();
        this.searchChanged$.next();
    }

    /** @deprecated Use {@link OnSearchValue}. */
    public onSearchValue(value: string): void {
        this.OnSearchValue(value);
    }

    public OnStatusFilter(status: string): void {
        this.StatusFilter = this.parseStatusFilter(status);
        this.persistPrefs();
        this.syncQueryParams();
        this.reloadIfServerFilterChanged();
    }

    /** @deprecated Use {@link OnStatusFilter}. */
    public onStatusFilter(status: string): void {
        this.OnStatusFilter(status);
    }

    public OnFilterValuesChange(values: Record<string, unknown>): void {
        this.StatusFilter = this.parseStatusFilter(values['status']);
        this.DirectionFilter = this.parseDirectionFilter(values['direction']);
        this.MessageClassFilter = this.parseMessageClassFilter(values['messageClass']);
        this.DryRunFilter = this.parseDryRunFilter(values['dryRun']);
        this.persistPrefs();
        this.syncQueryParams();
        this.reloadIfServerFilterChanged();
    }

    /** @deprecated Use {@link OnFilterValuesChange}. */
    public onFilterValuesChange(values: Record<string, unknown>): void {
        this.OnFilterValuesChange(values);
    }

    public ResetFilters(): void {
        this.StatusFilter = '';
        this.DirectionFilter = '';
        this.MessageClassFilter = '';
        this.DryRunFilter = '';
        this.persistPrefs();
        this.syncQueryParams();
        this.reloadIfServerFilterChanged();
    }

    /** @deprecated Use {@link ResetFilters}. */
    public resetFilters(): void {
        this.ResetFilters();
    }

    public async SetRunFilter(runId: string): Promise<void> {
        const normalized = (runId ?? '').trim();
        if (UUIDsEqual(this.RunIdFilter, normalized)) {
            return;
        }
        this.RunIdFilter = normalized;
        this.syncQueryParams();
        await this.LoadData(false);
    }

    public async ClearRunFilter(): Promise<void> {
        if (!this.RunIdFilter) {
            return;
        }
        this.RunIdFilter = '';
        this.syncQueryParams();
        await this.LoadData(false);
    }

    /** Filters the list server-side to one provider (by `CommunicationProviderID`) and reloads. */
    public async SetProviderFilter(filter: CommunicationLogsProviderFilter): Promise<void> {
        const providerId = (filter.ProviderID ?? '').trim();
        this.providerFilterName = filter.ProviderName ?? '';
        if (UUIDsEqual(this.ProviderIdFilter, providerId)) {
            return;
        }
        this.ProviderIdFilter = providerId;
        this.syncQueryParams();
        await this.LoadData(false);
    }

    public async ClearProviderFilter(): Promise<void> {
        if (!this.ProviderIdFilter) {
            return;
        }
        this.ProviderIdFilter = '';
        this.providerFilterName = '';
        this.syncQueryParams();
        await this.LoadData(false);
    }

    public SetViewMode(mode: LogsViewMode): void {
        if (this.ViewMode === mode) {
            return;
        }
        this.ViewMode = mode;
        this.persistPrefs();
        this.syncQueryParams();
        this.cdr.detectChanges();
        if (mode === 'threads') {
            void this.ensureThreadSignals();
        }
    }

    /** `(KeyChange)` handler for the `mj-view-toggle` control. */
    public OnViewModeKey(key: string): void {
        this.SetViewMode(this.parseViewMode(key));
    }

    public OnRunChipClick(event: MouseEvent, runId: string): void {
        event.stopPropagation();
        void this.SetRunFilter(runId);
    }

    public FilterToRunFromDrawer(runId: string): void {
        this.CloseDetail();
        void this.SetRunFilter(runId);
    }

    public async OpenDetail(log: LogListRow): Promise<void> {
        const token = ++this.detailRequestToken;
        this.SelectedLog = log;
        this.SelectedLogDetail = null;
        this.SelectedLogActivities = [];
        this.IsLoadingDetail = true;
        this.DetailError = '';
        this.ShowCorrelationData = false;
        this.ShowDeferredPayload = false;
        this.ShowComplianceRawJson = false;
        this.cdr.detectChanges();

        await this.loadLogDetailAndActivities(log.ID, token);
    }

    public CloseDetail(): void {
        if (!this.SelectedLog) {
            return;
        }
        this.detailRequestToken++;
        this.SelectedLog = null;
        this.SelectedLogDetail = null;
        this.SelectedLogActivities = [];
        this.IsLoadingDetail = false;
        this.DetailError = '';
        this.cdr.detectChanges();
    }

    public OpenLogRecord(log: LogListRow): void {
        this.navigationService.OpenEntityRecord('MJ: Communication Logs', CompositeKey.FromID(log.ID));
    }

    public IsSelectedLog(log: LogListRow): boolean {
        return this.SelectedLog !== null && UUIDsEqual(this.SelectedLog.ID, log.ID);
    }

    public ShortId(id: string | null | undefined): string {
        return (id ?? '').substring(0, CommunicationLogsResourceComponent.SHORT_ID_LENGTH);
    }

    public GetStatusClass(status: string): string {
        return GetCommunicationStatusClass(status);
    }

    /** @deprecated Use {@link GetStatusClass}. */
    public getStatusClass(status: string): string {
        return this.GetStatusClass(status);
    }

    public GetStatusIcon(status: string): string {
        const s = (status || '').toLowerCase();
        if (s === 'complete') return 'fa-solid fa-check';
        if (s === 'failed') return 'fa-solid fa-xmark';
        if (s === 'pending') return 'fa-solid fa-clock';
        if (s === 'in-progress') return 'fa-solid fa-spinner';
        return 'fa-solid fa-circle';
    }

    /** @deprecated Use {@link GetStatusIcon}. */
    public getStatusIcon(status: string): string {
        return this.GetStatusIcon(status);
    }

    public GetProviderIcon(name: string): string {
        if (!name) return 'fa-solid fa-server';
        const n = name.toLowerCase();
        if (n.includes('sendgrid') || n.includes('postmark')) return 'fa-solid fa-envelope';
        if (n.includes('twilio')) return 'fa-solid fa-comment-sms';
        if (n.includes('gmail') || n.includes('google')) return 'fa-brands fa-google';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'fa-brands fa-microsoft';
        return 'fa-solid fa-server';
    }

    /** @deprecated Use {@link GetProviderIcon}. */
    public getProviderIcon(name: string): string {
        return this.GetProviderIcon(name);
    }

    public GetProviderColorClass(name: string): string {
        if (!name) return 'provider-default';
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return 'provider-sendgrid';
        if (n.includes('postmark')) return 'provider-postmark';
        if (n.includes('twilio')) return 'provider-twilio';
        if (n.includes('gmail') || n.includes('google')) return 'provider-gmail';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'provider-msgraph';
        return 'provider-default';
    }

    public GetMessageClassStyle(messageClass: MJCommunicationLogEntity['MessageClass']): string {
        switch (messageClass) {
            case 'Marketing':
                return 'class-marketing';
            case 'Operational':
                return 'class-operational';
            case 'Transactional':
                return 'class-transactional';
            default:
                return '';
        }
    }

    public GetComplianceSummary(raw: string | null | undefined): ComplianceSummary {
        if (!raw || !raw.trim()) {
            return { Label: '—', Variant: 'none', Icon: '' };
        }
        const parsed = SafeJSONParse<Record<string, unknown>>(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const decision = this.extractStringField(parsed, ['Decision', 'decision', 'Outcome', 'outcome']);
            if (decision) {
                return this.classifyComplianceText(decision);
            }
            if (parsed['SenderAuthVerified'] === true) {
                return { Label: 'Verified', Variant: 'verified', Icon: 'fa-solid fa-shield-halved' };
            }
            return { Label: 'Recorded', Variant: 'neutral', Icon: 'fa-solid fa-file-lines' };
        }
        return this.classifyComplianceText(raw);
    }

    public GetActivityIcon(eventType: ActivityEventType): string {
        switch (eventType) {
            case 'Delivered': return 'fa-solid fa-circle-check';
            case 'Sent': return 'fa-solid fa-paper-plane';
            case 'Queued': return 'fa-solid fa-clock';
            case 'Opened': return 'fa-solid fa-envelope-open';
            case 'Clicked': return 'fa-solid fa-hand-pointer';
            case 'Deferred': return 'fa-solid fa-hourglass-half';
            case 'Soft Bounce': return 'fa-solid fa-triangle-exclamation';
            case 'Hard Bounce': return 'fa-solid fa-circle-xmark';
            case 'Dropped': return 'fa-solid fa-ban';
            case 'Spam Complaint': return 'fa-solid fa-flag';
            case 'Unsubscribed': return 'fa-solid fa-user-slash';
            default: return 'fa-solid fa-circle';
        }
    }

    public GetActivityToneClass(eventType: ActivityEventType): string {
        switch (eventType) {
            case 'Delivered': return 'tone-success';
            case 'Sent':
            case 'Opened': return 'tone-info';
            case 'Clicked': return 'tone-brand';
            case 'Deferred':
            case 'Soft Bounce':
            case 'Unsubscribed': return 'tone-warning';
            case 'Hard Bounce':
            case 'Dropped':
            case 'Spam Complaint': return 'tone-error';
            case 'Queued':
            default: return 'tone-neutral';
        }
    }

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Message Logs';
    }

    async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-list-ul';
    }

    private applyInitialState(): void {
        const prefs = ReadUserJsonSetting<LogsUserPrefs>(
            CommunicationLogsResourceComponent.PREFS_SETTING,
            {},
            (raw: Record<string, unknown>) => this.parseUserPrefs(raw),
        );
        if (prefs.StatusFilter !== undefined) this.StatusFilter = prefs.StatusFilter;
        if (prefs.DirectionFilter !== undefined) this.DirectionFilter = prefs.DirectionFilter;
        if (prefs.MessageClassFilter !== undefined) this.MessageClassFilter = prefs.MessageClassFilter;
        if (prefs.DryRunFilter !== undefined) this.DryRunFilter = prefs.DryRunFilter;
        if (prefs.ViewMode !== undefined) this.ViewMode = prefs.ViewMode;

        this.applyQueryParams(this.GetQueryParams(), false);
        this.applyInitialHandoff();
    }

    /** A drill-down handed in by the parent shell wins over restored prefs / query params and shows only that target. */
    private applyInitialHandoff(): void {
        if (this._initialRunId) {
            this.RunIdFilter = this._initialRunId;
            this.ProviderIdFilter = '';
            this.providerFilterName = '';
        } else if (this._initialProviderFilter) {
            this.ProviderIdFilter = (this._initialProviderFilter.ProviderID ?? '').trim();
            this.providerFilterName = this._initialProviderFilter.ProviderName ?? '';
            this.RunIdFilter = '';
        } else {
            return;
        }
        // Keep the tab URL in step with the handed-in filter (a no-op when the host gives this child no tab).
        this.syncQueryParams();
    }

    private parseUserPrefs(raw: Record<string, unknown>): LogsUserPrefs {
        return {
            StatusFilter: 'StatusFilter' in raw ? this.parseStatusFilter(raw['StatusFilter']) : undefined,
            DirectionFilter: 'DirectionFilter' in raw ? this.parseDirectionFilter(raw['DirectionFilter']) : undefined,
            MessageClassFilter: 'MessageClassFilter' in raw ? this.parseMessageClassFilter(raw['MessageClassFilter']) : undefined,
            DryRunFilter: 'DryRunFilter' in raw ? this.parseDryRunFilter(raw['DryRunFilter']) : undefined,
            ViewMode: 'ViewMode' in raw ? this.parseViewMode(raw['ViewMode']) : undefined,
        };
    }

    private applyQueryParams(params: Record<string, string>, resetMissing: boolean): void {
        if ('status' in params || resetMissing) this.StatusFilter = this.parseStatusFilter(params['status']);
        if ('q' in params || resetMissing) this.searchText = params['q'] ?? '';
        if ('direction' in params || resetMissing) this.DirectionFilter = this.parseDirectionFilter(params['direction']);
        if ('class' in params || resetMissing) this.MessageClassFilter = this.parseMessageClassFilter(params['class']);
        if ('dryRun' in params || resetMissing) this.DryRunFilter = this.parseDryRunFilter(params['dryRun']);
        if ('runId' in params || resetMissing) this.RunIdFilter = (params['runId'] ?? '').trim();
        if ('providerId' in params || resetMissing) this.applyProviderIdParam((params['providerId'] ?? '').trim());
        if ('view' in params || resetMissing) this.ViewMode = this.parseViewMode(params['view']);
    }

    private setLoadingState(append: boolean, loading: boolean): void {
        if (append) {
            this.IsLoadingMore = loading;
        } else {
            this.IsLoading = loading;
        }
        this.cdr.detectChanges();
    }

    private applyProviderIdParam(providerId: string): void {
        if (!UUIDsEqual(providerId, this.ProviderIdFilter)) {
            this.providerFilterName = '';
        }
        this.ProviderIdFilter = providerId;
    }

    /** True when a newer list load has started (or the component is gone), so this response must be dropped. */
    private isStaleListRequest(token: number): boolean {
        return this.isDestroyed || token !== this.listRequestToken;
    }

    private reloadIfServerFilterChanged(): void {
        if (this.buildServerFilterKey() !== this.loadedServerFilter) {
            void this.LoadData(false);
        } else {
            this.refreshDerivedLists();
        }
    }

    private applyListResult(
        success: boolean,
        rows: LogListRow[],
        append: boolean,
        reportedTotal: number | undefined,
        errorMessage: string | undefined,
    ): void {
        if (!success) {
            this.LoadError = errorMessage || 'Failed to load communication logs.';
            return;
        }
        this.LoadError = '';
        this.mergeLoadedLogs(rows, append, reportedTotal);
        this.refreshDerivedLists();
        if (this.ViewMode === 'threads') {
            void this.ensureThreadSignals();
        }
    }

    /**
     * Every list filter is applied by the server so it covers all logs, not only the loaded page:
     * the run / provider drill-downs, the four filter-panel chips, and the free-text search.
     */
    private buildServerFilter(): string {
        const clauses: string[] = [];
        if (this.RunIdFilter) {
            clauses.push(`CommunicationRunID = '${EscapeSQLString(this.RunIdFilter)}'`);
        }
        if (this.ProviderIdFilter) {
            clauses.push(`CommunicationProviderID = '${EscapeSQLString(this.ProviderIdFilter)}'`);
        }
        if (this.StatusFilter) {
            clauses.push(`Status = '${EscapeSQLString(this.StatusFilter)}'`);
        }
        if (this.DirectionFilter) {
            clauses.push(`Direction = '${EscapeSQLString(this.DirectionFilter)}'`);
        }
        if (this.MessageClassFilter) {
            clauses.push(`MessageClass = '${EscapeSQLString(this.MessageClassFilter)}'`);
        }
        if (this.DryRunFilter) {
            clauses.push(`IsDryRun = ${this.DryRunFilter === 'dryrun' ? 1 : 0}`);
        }
        const searchClause = this.buildSearchClause();
        if (searchClause) {
            clauses.push(searchClause);
        }
        return clauses.join(' AND ');
    }

    /**
     * Case-insensitive `LIKE @pattern ESCAPE '!'` across the searchable text columns. The user's text
     * travels as a bound parameter (see {@link buildSearchParameters}), never inside the SQL: the
     * GraphQL boundary refuses a backslash in a client-supplied literal, so neither a backslash
     * escape character nor a typed backslash may appear in the filter text.
     */
    private buildSearchClause(): string | null {
        if (!SearchNeedle(this.searchText)) {
            return null;
        }
        return `(${LOG_SEARCH_COLUMNS.map((column) => LikeContainsPredicate(column)).join(' OR ')})`;
    }

    /** The bound value for {@link buildSearchClause}, or undefined when there is no search. */
    private buildSearchParameters(): RunViewParameters | undefined {
        return SearchNeedle(this.searchText) ? { [SEARCH_PATTERN_PARAM]: BuildLikeContainsPattern(this.searchText) } : undefined;
    }

    /** Identifies the server query for the current filters: the filter text plus its bound search value. */
    private buildServerFilterKey(): string {
        return `${this.buildServerFilter()}\u0000${SearchNeedle(this.searchText)}`;
    }

    private mergeLoadedLogs(incoming: LogListRow[], append: boolean, reportedTotal: number | undefined): void {
        if (!append) {
            this.threadSignalsByLogId.Clear();
            this.Logs = incoming;
            this.TotalRowCount = Math.max(reportedTotal ?? 0, this.Logs.length);
            return;
        }
        if (incoming.length === 0) {
            this.TotalRowCount = this.Logs.length;
            return;
        }
        const seenIds = new UUIDSet(this.Logs.map(item => item.ID));
        const next = [...this.Logs];
        for (const row of incoming) {
            if (!seenIds.Has(row.ID)) {
                seenIds.Add(row.ID);
                next.push(row);
            }
        }
        this.Logs = next;
        this.TotalRowCount = Math.max(reportedTotal ?? 0, this.Logs.length);
    }

    private async loadLogDetailAndActivities(logId: string, token: number): Promise<void> {
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const escapedId = EscapeSQLString(logId);
            const [detailResult, activityResult] = await rv.RunViews<LogDetailRow | LogActivityRow>([
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `ID='${escapedId}'`,
                    Fields: [...LOG_DETAIL_FIELDS],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Activities',
                    ExtraFilter: `CommunicationLogID='${escapedId}'`,
                    OrderBy: 'OccurredAt ASC',
                    Fields: [...LOG_ACTIVITY_FIELDS],
                    ResultType: 'simple',
                },
            ]);
            if (this.isDestroyed || token !== this.detailRequestToken) {
                return;
            }
            if (detailResult.Success && detailResult.Results.length > 0) {
                this.SelectedLogDetail = detailResult.Results[0] as LogDetailRow;
            }
            if (activityResult.Success) {
                this.SelectedLogActivities = activityResult.Results as LogActivityRow[];
            }
            if (!detailResult.Success || !activityResult.Success) {
                this.DetailError = detailResult.ErrorMessage || activityResult.ErrorMessage || 'Failed to load full log details.';
            }
        } catch (error) {
            if (!this.isDestroyed && token === this.detailRequestToken) {
                this.DetailError = error instanceof Error ? error.message : 'Failed to load full log details.';
            }
        } finally {
            if (!this.isDestroyed && token === this.detailRequestToken) {
                this.IsLoadingDetail = false;
                this.cdr.detectChanges();
            }
        }
    }

    private persistPrefs(): void {
        WriteUserJsonSettingDebounced(CommunicationLogsResourceComponent.PREFS_SETTING, {
            StatusFilter: this.StatusFilter,
            DirectionFilter: this.DirectionFilter,
            MessageClassFilter: this.MessageClassFilter,
            DryRunFilter: this.DryRunFilter,
            ViewMode: this.ViewMode,
        });
    }

    private syncQueryParams(): void {
        this.UpdateQueryParams({
            status: this.StatusFilter || null,
            q: this.searchText || null,
            direction: this.DirectionFilter || null,
            class: this.MessageClassFilter || null,
            dryRun: this.DryRunFilter || null,
            runId: this.RunIdFilter || null,
            providerId: this.ProviderIdFilter || null,
            view: this.ViewMode === 'threads' ? 'threads' : null,
        });
    }

    /** Rebuilds the view lists from the loaded page. Filtering itself is server-side (see {@link buildServerFilter}). */
    private refreshDerivedLists(): void {
        this.FilteredLogs = this.Logs;
        this.rebuildThreads();
        this.cdr.detectChanges();
    }

    /**
     * Thread badges need `MessageContent` (CTIA STOP/HELP/START) and `CorrelationData` (SPF/DKIM/DMARC),
     * which are deliberately not in the list projection. They are fetched only in the thread view, only
     * for loaded rows that belong to a thread and have not been scanned yet, and reduced to badge
     * signals immediately — the message bodies are never kept on the component.
     */
    private async ensureThreadSignals(): Promise<void> {
        const pendingIds = this.Logs
            .filter((log) => (log.ExternalThreadKey ?? '').trim() && !this.threadSignalsByLogId.Has(log.ID))
            .map((log) => log.ID);
        if (pendingIds.length === 0) {
            return;
        }
        const token = this.listRequestToken;
        const rows = await this.loadThreadSignalRows(pendingIds);
        // A list reload while this was in flight replaced the rows these signals were for; that
        // load runs its own scan.
        if (this.isDestroyed || token !== this.listRequestToken) {
            return;
        }
        this.ThreadSignalsUnavailable = rows === null;
        for (const row of rows ?? []) {
            this.threadSignalsByLogId.Set(row.ID, this.deriveThreadSignal(row));
        }
        this.rebuildThreads();
        this.cdr.detectChanges();
    }

    /** Returns the scanned columns for the given logs, or null when the query failed. */
    private async loadThreadSignalRows(logIds: string[]): Promise<LogThreadSignalRow[] | null> {
        const idList = logIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<LogThreadSignalRow>({
                EntityName: 'MJ: Communication Logs',
                ExtraFilter: `ID IN (${idList})`,
                Fields: [...LOG_THREAD_SIGNAL_FIELDS],
                ResultType: 'simple',
            });
            if (result.Success) {
                return result.Results ?? [];
            }
            console.error('Error loading thread badge signals:', result.ErrorMessage);
        } catch (error) {
            console.error('Error loading thread badge signals:', error);
        }
        return null;
    }

    private deriveThreadSignal(row: LogThreadSignalRow): LogThreadSignal {
        return {
            CtiaKeywords: this.findCtiaKeywords(row.MessageContent ?? ''),
            AuthPass: this.hasAuthPassMarker(row.CorrelationData ?? ''),
        };
    }

    private findCtiaKeywords(text: string): CtiaKeyword[] {
        if (!text.trim()) {
            return [];
        }
        return CTIA_KEYWORDS.filter((kw) => new RegExp(`\\b${kw}\\b`, 'i').test(text));
    }

    private hasAuthPassMarker(text: string): boolean {
        const lower = text.toLowerCase();
        return lower.includes('spf=pass') || lower.includes('dkim=pass') || lower.includes('dmarc=pass');
    }

    private rebuildThreads(): void {
        const byThread = new Map<string, LogListRow[]>();
        const unthreaded: LogListRow[] = [];

        for (const log of this.FilteredLogs) {
            const key = (log.ExternalThreadKey ?? '').trim();
            if (!key) {
                unthreaded.push(log);
                continue;
            }
            const bucket = byThread.get(key);
            if (bucket) {
                bucket.push(log);
            } else {
                byThread.set(key, [log]);
            }
        }

        const groups: LogThreadGroup[] = [];
        byThread.forEach((messages, threadKey) => {
            groups.push(this.buildThreadGroup(threadKey, messages));
        });
        groups.sort((a, b) => this.toTimestamp(b.LatestDate) - this.toTimestamp(a.LatestDate));

        this.ThreadGroups = groups;
        this.UnthreadedLogs = unthreaded;
    }

    private buildThreadGroup(threadKey: string, messages: LogListRow[]): LogThreadGroup {
        const chronological = [...messages].sort((a, b) => this.toTimestamp(a.MessageDate) - this.toTimestamp(b.MessageDate));
        const latest = chronological[chronological.length - 1];
        return {
            ThreadKey: threadKey,
            Participant: this.resolveThreadParticipant(chronological),
            Messages: chronological,
            LatestDate: latest.MessageDate,
            AuthVerified: this.isThreadAuthVerified(chronological),
            CtiaKeywords: this.detectCtiaKeywords(chronological),
        };
    }

    private resolveThreadParticipant(messages: LogListRow[]): string {
        for (const msg of messages) {
            if (msg.Direction === 'Sending' && msg.RecipientAddress) return msg.RecipientAddress;
            if (msg.Direction === 'Receiving' && msg.SenderAddress) return msg.SenderAddress;
        }
        const first = messages[0];
        return first?.RecipientAddress || first?.SenderAddress || 'Unknown participant';
    }

    private isThreadAuthVerified(messages: LogListRow[]): boolean {
        return messages.some((msg) => {
            if (this.parseComplianceDecision(msg.ComplianceDecision)?.SenderAuthVerified === true) {
                return true;
            }
            return this.hasAuthPassMarker(msg.ComplianceDecision ?? '')
                || this.threadSignalsByLogId.Get(msg.ID)?.AuthPass === true;
        });
    }

    private detectCtiaKeywords(messages: LogListRow[]): string[] {
        const found = new Set<CtiaKeyword>();
        for (const msg of messages) {
            const listText = `${msg.ComplianceDecision ?? ''} ${msg.ErrorMessage ?? ''}`;
            const contentKeywords = this.threadSignalsByLogId.Get(msg.ID)?.CtiaKeywords ?? [];
            for (const kw of [...this.findCtiaKeywords(listText), ...contentKeywords]) {
                found.add(kw);
            }
        }
        return CTIA_KEYWORDS.filter((kw) => found.has(kw));
    }

    private classifyComplianceText(text: string): ComplianceSummary {
        const lower = text.toLowerCase();
        if (lower.includes('shadow')) {
            return { Label: 'Shadow', Variant: 'shadow', Icon: 'fa-solid fa-eye-slash' };
        }
        if (lower.includes('block') || lower.includes('deny') || lower.includes('reject')) {
            return { Label: 'Blocked', Variant: 'blocked', Icon: 'fa-solid fa-ban' };
        }
        if (lower.includes('defer')) {
            return { Label: 'Deferred', Variant: 'deferred', Icon: 'fa-solid fa-clock' };
        }
        if (lower.includes('allow') || lower.includes('pass') || lower.includes('permit')) {
            return { Label: 'Allowed', Variant: 'allowed', Icon: 'fa-solid fa-shield-halved' };
        }
        return { Label: 'Recorded', Variant: 'neutral', Icon: 'fa-solid fa-file-lines' };
    }

    private parseComplianceDecision(raw: string | null | undefined): ParsedComplianceDecision | null {
        if (!raw || !raw.trim()) {
            return null;
        }
        const parsed = SafeJSONParse<Record<string, unknown>>(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const authFlag = typeof parsed['SenderAuthVerified'] === 'boolean' ? parsed['SenderAuthVerified'] : null;
            return {
                IsJson: true,
                Decision: this.extractStringField(parsed, ['Decision', 'decision', 'Outcome', 'outcome']),
                Reason: this.extractStringField(parsed, ['Reason', 'reason', 'FailureReason']),
                Detail: this.extractStringField(parsed, ['Detail', 'detail', 'FailureDetail', 'Message']),
                Channel: this.extractStringField(parsed, ['Channel', 'channel']),
                ProviderKey: this.extractStringField(parsed, ['ProviderKey', 'providerKey']),
                SenderAuthVerified: authFlag,
                PrettyJson: JSON.stringify(parsed, null, 2),
            };
        }
        return {
            IsJson: false,
            Decision: null,
            Reason: null,
            Detail: null,
            Channel: null,
            ProviderKey: null,
            SenderAuthVerified: null,
            PrettyJson: raw,
        };
    }

    private formatJsonOrRaw(raw: string | null | undefined): string | null {
        if (!raw || !raw.trim()) {
            return null;
        }
        const parsed = SafeJSONParse<Record<string, unknown> | unknown[]>(raw);
        if (parsed !== null && typeof parsed === 'object') {
            return JSON.stringify(parsed, null, 2);
        }
        return raw;
    }

    private extractStringField(obj: Record<string, unknown>, keys: string[]): string | null {
        for (const key of keys) {
            const value = obj[key];
            if (typeof value === 'string' && value.trim().length > 0) {
                return value.trim();
            }
        }
        return null;
    }

    private parseStatusFilter(value: unknown): LogStatusFilter {
        if (value === 'Complete' || value === 'Failed' || value === 'In-Progress' || value === 'Pending') {
            return value;
        }
        return '';
    }

    private parseDirectionFilter(value: unknown): LogDirectionFilter {
        if (value === 'Sending' || value === 'Receiving') {
            return value;
        }
        return '';
    }

    private parseMessageClassFilter(value: unknown): LogMessageClassFilter {
        if (value === 'Marketing' || value === 'Operational' || value === 'Transactional') {
            return value;
        }
        return '';
    }

    private parseDryRunFilter(value: unknown): LogDryRunFilter {
        if (value === 'live' || value === 'dryrun') {
            return value;
        }
        return '';
    }

    private parseViewMode(value: unknown): LogsViewMode {
        return value === 'threads' ? 'threads' : 'table';
    }

    private toTimestamp(value: Date | string | null | undefined): number {
        if (!value) return 0;
        const ms = value instanceof Date ? value.getTime() : Date.parse(value);
        return Number.isNaN(ms) ? 0 : ms;
    }
}
