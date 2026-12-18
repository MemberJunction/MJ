import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef, HostListener } from '@angular/core';
import { ResourceData, MJCommunicationLogEntity, MJCommunicationActivityEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { CompositeKey, type IMetadataProvider, RunView } from '@memberjunction/core';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';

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
    Messages: MJCommunicationLogEntity[];
    LatestDate: Date | string;
    AuthVerified: boolean;
    CtiaKeywords: string[];
}

@RegisterClass(BaseResourceComponent, 'CommunicationLogsResource')
@Component({
    standalone: false,
    selector: 'mj-communication-logs-resource',
    templateUrl: './communication-logs-resource.component.html',
    styleUrls: ['./communication-logs-resource.component.css']
})
export class CommunicationLogsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    @Input() public override Provider: IMetadataProvider | null = null;
    private static readonly PREFS_SETTING = 'mj.communication.logs.prefs.v1';
    private static readonly PAGE_SIZE = 50; // Initial page size for interactive log browsing; Load More fetches subsequent pages without a hard total cap
    private static readonly SHORT_ID_LENGTH = 8; // Standard 8-char prefix shown for Run #xxxxxxxx chips
    private static readonly LOG_LIST_FIELDS: string[] = [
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
    ];
    private static readonly LOG_DETAIL_FIELDS: string[] = [
        'ID',
        'MessageContent',
        'ComplianceDecision',
        'CorrelationData',
        'DeferredPayload',
        'ErrorMessage',
    ];
    private static readonly LOG_ACTIVITY_FIELDS: string[] = [
        'ID',
        'EventType',
        'OccurredAt',
        'IsMachineEvent',
        'TargetURL',
        'BounceCode',
        'BounceReason',
        'CommunicationProvider',
    ];

    public Logs: MJCommunicationLogEntity[] = [];

    /** @deprecated Use {@link Logs}. */
    public get logs(): MJCommunicationLogEntity[] {
        return this.Logs;
    }
    /** @deprecated Use {@link Logs}. */
    public set logs(value: MJCommunicationLogEntity[]) {
        this.Logs = value;
    }

    public FilteredLogs: MJCommunicationLogEntity[] = [];

    /** @deprecated Use {@link FilteredLogs}. */
    public get filteredLogs(): MJCommunicationLogEntity[] {
        return this.FilteredLogs;
    }
    /** @deprecated Use {@link FilteredLogs}. */
    public set filteredLogs(value: MJCommunicationLogEntity[]) {
        this.FilteredLogs = value;
    }

    public ThreadGroups: LogThreadGroup[] = [];
    public UnthreadedLogs: MJCommunicationLogEntity[] = [];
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
    public ViewMode: LogsViewMode = 'table';

    public SelectedLog: MJCommunicationLogEntity | null = null;
    public SelectedLogDetail: MJCommunicationLogEntity | null = null;
    public SelectedLogActivities: MJCommunicationActivityEntity[] = [];
    public IsLoadingDetail = false;
    public DetailError = '';
    public ShowCorrelationData = false;
    public ShowDeferredPayload = false;
    public ShowComplianceRawJson = false;

    private searchText = '';
    private detailRequestToken = 0;
    private isDestroyed = false;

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
        await this.LoadData(false);
        this.NotifyLoadComplete();
    }

    ngOnDestroy(): void {
        this.isDestroyed = true;
        void FlushPendingUserJsonSetting(CommunicationLogsResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    @HostListener('document:keydown.escape')
    public OnEscapeKey(): void {
        if (this.SelectedLog) {
            this.CloseDetail();
        }
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        const previousFilter = this.buildServerFilter();
        this.applyQueryParams(params, true);
        if (this.buildServerFilter() !== previousFilter) {
            void this.LoadData(false);
        } else {
            this.applyFilter(false);
        }
    }

    public async LoadData(append = false): Promise<void> {
        if (append && (this.IsLoading || this.IsLoadingMore)) {
            return;
        }
        this.setLoadingState(append, true);
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<MJCommunicationLogEntity>({
                EntityName: 'MJ: Communication Logs',
                ExtraFilter: this.buildServerFilter(),
                OrderBy: 'MessageDate DESC',
                StartRow: append ? this.Logs.length : 0,
                MaxRows: CommunicationLogsResourceComponent.PAGE_SIZE,
                Fields: CommunicationLogsResourceComponent.LOG_LIST_FIELDS,
                ResultType: 'simple',
            });
            if (this.isDestroyed) {
                return;
            }
            if (result.Success) {
                this.mergeLoadedLogs(result.Results ?? [], append, result.TotalRowCount);
                this.applyFilter(false);
            }
        } catch (error) {
            console.error('Error loading logs:', error);
        } finally {
            if (!this.isDestroyed) {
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

    public OnSearchValue(value: string): void {
        this.searchText = value ?? '';
        this.applyFilter();
    }

    /** @deprecated Use {@link OnSearchValue}. */
    public onSearchValue(value: string): void {
        this.OnSearchValue(value);
    }

    public OnStatusFilter(status: string): void {
        const previousFilter = this.buildServerFilter();
        this.StatusFilter = this.parseStatusFilter(status);
        this.persistPrefs();
        this.syncQueryParams();
        if (this.buildServerFilter() !== previousFilter) {
            void this.LoadData(false);
        } else {
            this.applyFilter(false);
        }
    }

    /** @deprecated Use {@link OnStatusFilter}. */
    public onStatusFilter(status: string): void {
        this.OnStatusFilter(status);
    }

    public OnFilterValuesChange(values: Record<string, unknown>): void {
        const previousFilter = this.buildServerFilter();
        this.StatusFilter = this.parseStatusFilter(values['status']);
        this.DirectionFilter = this.parseDirectionFilter(values['direction']);
        this.MessageClassFilter = this.parseMessageClassFilter(values['messageClass']);
        this.DryRunFilter = this.parseDryRunFilter(values['dryRun']);
        this.persistPrefs();
        this.syncQueryParams();
        if (this.buildServerFilter() !== previousFilter) {
            void this.LoadData(false);
        } else {
            this.applyFilter(false);
        }
    }

    /** @deprecated Use {@link OnFilterValuesChange}. */
    public onFilterValuesChange(values: Record<string, unknown>): void {
        this.OnFilterValuesChange(values);
    }

    public ResetFilters(): void {
        const previousFilter = this.buildServerFilter();
        this.StatusFilter = '';
        this.DirectionFilter = '';
        this.MessageClassFilter = '';
        this.DryRunFilter = '';
        this.persistPrefs();
        this.syncQueryParams();
        if (this.buildServerFilter() !== previousFilter) {
            void this.LoadData(false);
        } else {
            this.applyFilter(false);
        }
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

    public SetViewMode(mode: LogsViewMode): void {
        if (this.ViewMode === mode) {
            return;
        }
        this.ViewMode = mode;
        this.persistPrefs();
        this.syncQueryParams();
        this.cdr.detectChanges();
    }

    public OnRunChipClick(event: MouseEvent, runId: string): void {
        event.stopPropagation();
        void this.SetRunFilter(runId);
    }

    public FilterToRunFromDrawer(runId: string): void {
        this.CloseDetail();
        void this.SetRunFilter(runId);
    }

    public async OpenDetail(log: MJCommunicationLogEntity): Promise<void> {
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
        this.detailRequestToken++;
        this.SelectedLog = null;
        this.SelectedLogDetail = null;
        this.SelectedLogActivities = [];
        this.IsLoadingDetail = false;
        this.DetailError = '';
        this.cdr.detectChanges();
    }

    public OpenLogRecord(log: MJCommunicationLogEntity): void {
        this.navigationService.OpenEntityRecord('MJ: Communication Logs', CompositeKey.FromID(log.ID));
    }

    public IsSelectedLog(log: MJCommunicationLogEntity): boolean {
        return this.SelectedLog !== null && UUIDsEqual(this.SelectedLog.ID, log.ID);
    }

    public ShortId(id: string | null | undefined): string {
        return (id ?? '').substring(0, CommunicationLogsResourceComponent.SHORT_ID_LENGTH);
    }

    public GetStatusClass(status: string): string {
        const s = (status || '').toLowerCase();
        if (s === 'complete') return 'complete';
        if (s === 'failed') return 'failed';
        if (s === 'pending') return 'pending';
        if (s === 'in-progress') return 'in-progress';
        return '';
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
        if (n.includes('sendgrid')) return 'fa-solid fa-envelope';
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

    private buildServerFilter(): string {
        const clauses: string[] = [];
        if (this.RunIdFilter) {
            clauses.push(`CommunicationRunID = '${EscapeSQLString(this.RunIdFilter)}'`);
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
        return clauses.join(' AND ');
    }

    private mergeLoadedLogs(incoming: MJCommunicationLogEntity[], append: boolean, reportedTotal: number | undefined): void {
        if (!append) {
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
            const [detailResult, activityResult] = await rv.RunViews<MJCommunicationLogEntity | MJCommunicationActivityEntity>([
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `ID='${escapedId}'`,
                    Fields: CommunicationLogsResourceComponent.LOG_DETAIL_FIELDS,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Activities',
                    ExtraFilter: `CommunicationLogID='${escapedId}'`,
                    OrderBy: 'OccurredAt ASC',
                    Fields: CommunicationLogsResourceComponent.LOG_ACTIVITY_FIELDS,
                    ResultType: 'simple',
                },
            ]);
            if (this.isDestroyed || token !== this.detailRequestToken) {
                return;
            }
            if (detailResult.Success && detailResult.Results.length > 0) {
                this.SelectedLogDetail = detailResult.Results[0] as MJCommunicationLogEntity;
            }
            if (activityResult.Success) {
                this.SelectedLogActivities = activityResult.Results as MJCommunicationActivityEntity[];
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
            view: this.ViewMode === 'threads' ? 'threads' : null,
        });
    }

    private applyFilter(syncUrl = true): void {
        if (syncUrl) {
            this.persistPrefs();
            this.syncQueryParams();
        }

        const needle = this.searchText.trim().toLowerCase();
        this.FilteredLogs = this.Logs.filter(log => this.matchesFilters(log, needle));
        this.rebuildThreads();
        this.cdr.detectChanges();
    }

    private matchesFilters(log: MJCommunicationLogEntity, needle: string): boolean {
        if (this.StatusFilter && log.Status !== this.StatusFilter) return false;
        if (this.DirectionFilter && log.Direction !== this.DirectionFilter) return false;
        if (this.MessageClassFilter && log.MessageClass !== this.MessageClassFilter) return false;
        if (this.DryRunFilter === 'live' && log.IsDryRun) return false;
        if (this.DryRunFilter === 'dryrun' && !log.IsDryRun) return false;
        if (needle && !this.matchesSearch(log, needle)) return false;
        return true;
    }

    private matchesSearch(log: MJCommunicationLogEntity, needle: string): boolean {
        const fields: Array<string | null | undefined> = [
            log.RecipientAddress,
            log.SenderAddress,
            log.CommunicationSender,
            log.CommunicationPreference,
            log.CommunicationProvider,
            log.CommunicationProviderMessageType,
            log.ExternalThreadKey,
            log.ProviderMessageID,
            log.CommunicationRunID,
            log.ErrorMessage,
            log.Status,
            log.Direction,
            log.MessageClass,
        ];
        return fields.some(value => typeof value === 'string' && value.toLowerCase().includes(needle));
    }

    private rebuildThreads(): void {
        const byThread = new Map<string, MJCommunicationLogEntity[]>();
        const unthreaded: MJCommunicationLogEntity[] = [];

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

    private buildThreadGroup(threadKey: string, messages: MJCommunicationLogEntity[]): LogThreadGroup {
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

    private resolveThreadParticipant(messages: MJCommunicationLogEntity[]): string {
        for (const msg of messages) {
            if (msg.Direction === 'Sending' && msg.RecipientAddress) return msg.RecipientAddress;
            if (msg.Direction === 'Receiving' && msg.SenderAddress) return msg.SenderAddress;
        }
        const first = messages[0];
        return first?.RecipientAddress || first?.SenderAddress || 'Unknown participant';
    }

    private isThreadAuthVerified(messages: MJCommunicationLogEntity[]): boolean {
        return messages.some(msg => {
            const decision = this.parseComplianceDecision(msg.ComplianceDecision);
            if (decision?.SenderAuthVerified === true) {
                return true;
            }
            const combined = `${msg.ComplianceDecision ?? ''} ${msg.CorrelationData ?? ''}`.toLowerCase();
            return combined.includes('spf=pass') || combined.includes('dkim=pass') || combined.includes('dmarc=pass');
        });
    }

    private detectCtiaKeywords(messages: MJCommunicationLogEntity[]): string[] {
        const found = new Set<string>();
        const keywords: Array<'STOP' | 'HELP' | 'START'> = ['STOP', 'HELP', 'START'];
        for (const msg of messages) {
            const text = `${msg.ComplianceDecision ?? ''} ${msg.ErrorMessage ?? ''} ${msg.MessageContent ?? ''}`;
            if (!text.trim()) continue;
            for (const kw of keywords) {
                const pattern = new RegExp(`\\b${kw}\\b`, 'i');
                if (pattern.test(text)) {
                    found.add(kw);
                }
            }
        }
        return Array.from(found);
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
