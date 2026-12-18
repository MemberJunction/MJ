import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import {
    ResourceData,
    MJCommunicationLogEntity,
    MJCommunicationProviderEntity,
    MJCommunicationActivityEntity,
    MJCommunicationSendingDomainEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, SafeJSONParse } from '@memberjunction/global';
import {
    BaseResourceComponent,
    FlushPendingUserJsonSetting,
    ReadUserJsonSetting,
    WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import { CompositeKey, type IMetadataProvider, RunView, RunViewResult } from '@memberjunction/core';
import { TimeSeriesConfig } from '../AI/components/charts/time-series-chart.component';

type MonitorLogRow = Pick<
    MJCommunicationLogEntity,
    | 'ID'
    | 'MessageDate'
    | 'Status'
    | 'Direction'
    | 'CommunicationProvider'
    | 'CommunicationProviderMessageType'
    | 'RecipientAddress'
    | 'CommunicationSender'
    | 'MessageClass'
    | 'IsDryRun'
    | 'ComplianceDecision'
>;

type MonitorProviderRow = Pick<MJCommunicationProviderEntity, 'ID' | 'Name' | 'Status'>;
type MonitorActivityRow = Pick<MJCommunicationActivityEntity, 'ID' | 'EventType' | 'IsMachineEvent' | 'OccurredAt'>;
type SendingDomainRow = Pick<
    MJCommunicationSendingDomainEntity,
    'ID' | 'Domain' | 'Status' | 'CommunicationProvider' | 'LastVerifiedAt' | 'VerifiedAt'
>;

interface MonitorPrefs {
    WindowHours?: number;
    IncludeDryRun?: boolean;
}

interface WindowOption {
    Hours: number;
    Label: string;
}

interface MonitorStats {
    totalSent: number;
    deliveryRate: number;
    pending: number;
    failed: number;
    liveOutbound: number;
    inboundReceived: number;
    deliveredCount: number;
    openRate: number;
    clickRate: number;
    openedCount: number;
    clickedCount: number;
    complianceBlocked: number;
    providerFailed: number;
    bounceSpamRate: number;
    softBounces: number;
    hardBounces: number;
    spamComplaints: number;
    scheduledQueue: number;
}

interface FunnelStage {
    EventType: MJCommunicationActivityEntity['EventType'];
    Label: string;
    Count: number;
    Percentage: number;
    IconClass: string;
    ToneClass: 'primary' | 'success' | 'warning' | 'error' | 'neutral';
}

interface DomainAlertSummary {
    VerifiedCount: number;
    PendingCount: number;
    FailedCount: number;
    PendingDoubleOptInCount: number;
}

interface ProviderHealth {
    Name: string;
    Type: string;
    SentCount: number;
    SuccessRate: number;
    IsActive: boolean;
    IconClass: string;
    ColorClass: string;
}

interface ChannelBreakdown {
    Name: string;
    IconClass: string;
    Count: number;
    Percentage: number;
    ColorClass: string;
}

interface HourlyBucket {
    timestamp: Date;
    executions: number;
    errors: number;
    cost: number;
    tokens: number;
    avgTime: number;
}

interface ComplianceDecisionPayload {
    Decision?: string;
}

@RegisterClass(BaseResourceComponent, 'CommunicationMonitorResource')
@Component({
    standalone: false,
    selector: 'mj-communication-monitor-resource',
    templateUrl: './communication-monitor-resource.component.html',
    styleUrls: ['./communication-monitor-resource.component.css']
})
export class CommunicationMonitorResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    @Input() public override Provider: IMetadataProvider | null = null;
    private static readonly PREFS_SETTING = 'mj.communication.monitor.prefs.v1';
    private static readonly MS_PER_HOUR = 3_600_000; // milliseconds in one hour for window filtering and hourly buckets
    private static readonly MS_PER_DAY = 86_400_000; // milliseconds in one day for multi-day chart bucketing
    private static readonly DEFAULT_WINDOW_HOURS = 24; // default 24-hour monitoring window
    private static readonly RECENT_ACTIVITY_ROWS = 10; // recent feed rows displayed in monitor activity card

    public readonly WindowOptions: ReadonlyArray<WindowOption> = [
        { Hours: 24, Label: '24h' },
        { Hours: 168, Label: '7d' },
        { Hours: 720, Label: '30d' },
    ];

    public WindowHours = CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS;
    public IncludeDryRun = false;
    public isLoading = false;

    public Stats: MonitorStats = this.createEmptyStats();

    /** @deprecated Use {@link Stats}. */
    public get stats(): MonitorStats {
        return this.Stats;
    }
    /** @deprecated Use {@link Stats}. */
    public set stats(value: MonitorStats) {
        this.Stats = value;
    }

    public RecentLogs: MonitorLogRow[] = [];

    /** @deprecated Use {@link RecentLogs}. */
    public get recentLogs(): MonitorLogRow[] {
        return this.RecentLogs;
    }
    /** @deprecated Use {@link RecentLogs}. */
    public set recentLogs(value: MonitorLogRow[]) {
        this.RecentLogs = value;
    }

    public ChartData: HourlyBucket[] = [];

    /** @deprecated Use {@link ChartData}. */
    public get chartData(): HourlyBucket[] {
        return this.ChartData;
    }
    /** @deprecated Use {@link ChartData}. */
    public set chartData(value: HourlyBucket[]) {
        this.ChartData = value;
    }

    public ChartConfig: TimeSeriesConfig = {
        useDualAxis: false,
        showGrid: true,
        showTooltip: true,
    };

    /** @deprecated Use {@link ChartConfig}. */
    public get chartConfig(): TimeSeriesConfig {
        return this.ChartConfig;
    }
    /** @deprecated Use {@link ChartConfig}. */
    public set chartConfig(value: TimeSeriesConfig) {
        this.ChartConfig = value;
    }

    public ProviderHealth: ProviderHealth[] = [];

    /** @deprecated Use {@link ProviderHealth}. */
    public get providerHealth(): ProviderHealth[] {
        return this.ProviderHealth;
    }
    /** @deprecated Use {@link ProviderHealth}. */
    public set providerHealth(value: ProviderHealth[]) {
        this.ProviderHealth = value;
    }

    public ChannelBreakdown: ChannelBreakdown[] = [];

    /** @deprecated Use {@link ChannelBreakdown}. */
    public get channelBreakdown(): ChannelBreakdown[] {
        return this.ChannelBreakdown;
    }
    /** @deprecated Use {@link ChannelBreakdown}. */
    public set channelBreakdown(value: ChannelBreakdown[]) {
        this.ChannelBreakdown = value;
    }

    public FunnelStages: FunnelStage[] = [];
    public MachineEventCount = 0;
    public HasActivityData = false;
    public SendingDomains: SendingDomainRow[] = [];
    public DomainAlerts: DomainAlertSummary = {
        VerifiedCount: 0,
        PendingCount: 0,
        FailedCount: 0,
        PendingDoubleOptInCount: 0,
    };

    public get WindowLabel(): string {
        const match = this.WindowOptions.find((o) => o.Hours === this.WindowHours);
        return match ? match.Label : `${this.WindowHours}h`;
    }

    public get ChartBucketSizeMs(): number {
        return this.WindowHours <= CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS
            ? CommunicationMonitorResourceComponent.MS_PER_HOUR
            : CommunicationMonitorResourceComponent.MS_PER_DAY;
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.restorePreferences();
        this.applyInitialQueryParams();
        this.resolveChartColors();
        await this.loadData();
        this.NotifyLoadComplete();
    }

    ngOnDestroy(): void {
        void FlushPendingUserJsonSetting(CommunicationMonitorResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        const nextHours = this.parseWindowHours(params['hours'], CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS);
        const nextDryRun = params['dryRun'] === 'true';
        const changed = nextHours !== this.WindowHours || nextDryRun !== this.IncludeDryRun;
        if (!changed) {
            return;
        }
        this.WindowHours = nextHours;
        this.IncludeDryRun = nextDryRun;
        this.persistPreferences();
        void this.loadData();
    }

    public SetWindowHours(hours: number): void {
        if (!Number.isFinite(hours) || hours <= 0 || hours === this.WindowHours) {
            return;
        }
        this.WindowHours = hours;
        this.persistPreferences();
        this.syncQueryParams();
        void this.loadData();
    }

    public ToggleIncludeDryRun(): void {
        this.IncludeDryRun = !this.IncludeDryRun;
        this.persistPreferences();
        this.syncQueryParams();
        void this.loadData();
    }

    public OpenLogRecord(log: MonitorLogRow): void {
        this.navigationService.OpenEntityRecord('MJ: Communication Logs', CompositeKey.FromID(log.ID));
    }

    public OpenSendingDomainRecord(domain: SendingDomainRow): void {
        this.navigationService.OpenEntityRecord('MJ: Communication Sending Domains', CompositeKey.FromID(domain.ID));
    }

    public async loadData(): Promise<void> {
        try {
            this.isLoading = true;
            this.cdr.detectChanges();

            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const windowStart = new Date(Date.now() - this.WindowHours * CommunicationMonitorResourceComponent.MS_PER_HOUR);
            const windowStartIso = EscapeSQLString(windowStart.toISOString());
            const dryRunClause = this.IncludeDryRun ? '' : ' AND IsDryRun = 0';
            const recentFilter = this.IncludeDryRun ? '' : 'IsDryRun = 0';
            const logFields = [
                'ID', 'MessageDate', 'Status', 'Direction', 'CommunicationProvider',
                'CommunicationProviderMessageType', 'RecipientAddress', 'CommunicationSender',
                'MessageClass', 'IsDryRun', 'ComplianceDecision',
            ];

            const results = await rv.RunViews([
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `Status = 'Pending' AND ScheduledAt IS NOT NULL${dryRunClause}`,
                    ResultType: 'count_only',
                },
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `Status = 'Pending'${dryRunClause}`,
                    ResultType: 'count_only',
                },
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: recentFilter,
                    OrderBy: 'MessageDate DESC',
                    MaxRows: CommunicationMonitorResourceComponent.RECENT_ACTIVITY_ROWS,
                    Fields: logFields,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Logs',
                    ExtraFilter: `MessageDate >= '${windowStartIso}'${dryRunClause}`,
                    OrderBy: 'MessageDate ASC',
                    Fields: logFields,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Providers',
                    OrderBy: 'Name ASC',
                    Fields: ['ID', 'Name', 'Status'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Activities',
                    ExtraFilter: `OccurredAt >= '${windowStartIso}'`,
                    Fields: ['ID', 'EventType', 'IsMachineEvent', 'OccurredAt'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Sending Domains',
                    OrderBy: 'Domain ASC',
                    Fields: ['ID', 'Domain', 'Status', 'CommunicationProvider', 'LastVerifiedAt', 'VerifiedAt'],
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Communication Principal Preferences',
                    ExtraFilter: `State = 'Pending'`,
                    ResultType: 'count_only',
                },
            ]);

            this.applyLoadResults(results, windowStart);
        } catch (error) {
            console.error('Error loading monitor data:', error);
        } finally {
            this.isLoading = false;
            this.cdr.detectChanges();
        }
    }

    public IsComplianceBlocked(log: MonitorLogRow): boolean {
        if (!log.ComplianceDecision) {
            return false;
        }
        const parsed = SafeJSONParse<ComplianceDecisionPayload>(log.ComplianceDecision);
        if (parsed?.Decision) {
            return parsed.Decision.toLowerCase() === 'blocked';
        }
        return log.ComplianceDecision.trim().toLowerCase() === 'blocked';
    }

    public GetActivityIconClass(log: MonitorLogRow): string {
        if (log.Status === 'Failed' || this.IsComplianceBlocked(log)) return 'error';
        const type = (log.CommunicationProviderMessageType || '').toLowerCase();
        if (type.includes('sms')) return 'sms';
        if (type.includes('push') || type.includes('expo')) return 'push';
        return 'email';
    }

    /** @deprecated Use {@link GetActivityIconClass}. */
    public getActivityIconClass(log: MonitorLogRow): string {
        return this.GetActivityIconClass(log);
    }

    public GetActivityIcon(log: MonitorLogRow): string {
        if (log.Direction === 'Receiving') return 'fa-solid fa-arrow-down';
        const type = (log.CommunicationProviderMessageType || '').toLowerCase();
        if (type.includes('sms')) return 'fa-solid fa-comment-sms';
        if (type.includes('push') || type.includes('expo')) return 'fa-solid fa-mobile-screen-button';
        return 'fa-solid fa-envelope';
    }

    /** @deprecated Use {@link GetActivityIcon}. */
    public getActivityIcon(log: MonitorLogRow): string {
        return this.GetActivityIcon(log);
    }

    public GetHealthClass(rate: number): string {
        if (rate >= 98) return 'excellent';
        if (rate >= 95) return 'good';
        if (rate >= 85) return 'warning';
        return 'critical';
    }

    /** @deprecated Use {@link GetHealthClass}. */
    public getHealthClass(rate: number): string {
        return this.GetHealthClass(rate);
    }

    public GetDomainStatusClass(status: MJCommunicationSendingDomainEntity['Status']): string {
        switch (status) {
            case 'Verified':
                return 'verified';
            case 'Pending':
                return 'pending';
            case 'Failed':
            case 'Revoked':
            default:
                return 'blocked';
        }
    }

    public GetMessageClassBadgeClass(messageClass: MJCommunicationLogEntity['MessageClass']): string {
        switch (messageClass) {
            case 'Transactional':
                return 'class-transactional';
            case 'Operational':
                return 'class-operational';
            case 'Marketing':
                return 'class-marketing';
            default:
                return '';
        }
    }

    private createEmptyStats(): MonitorStats {
        return {
            totalSent: 0,
            deliveryRate: 100,
            pending: 0,
            failed: 0,
            liveOutbound: 0,
            inboundReceived: 0,
            deliveredCount: 0,
            openRate: 0,
            clickRate: 0,
            openedCount: 0,
            clickedCount: 0,
            complianceBlocked: 0,
            providerFailed: 0,
            bounceSpamRate: 0,
            softBounces: 0,
            hardBounces: 0,
            spamComplaints: 0,
            scheduledQueue: 0,
        };
    }

    private restorePreferences(): void {
        const prefs = ReadUserJsonSetting<MonitorPrefs>(
            CommunicationMonitorResourceComponent.PREFS_SETTING,
            {},
            (raw) => {
                const parsed: MonitorPrefs = {};
                const h = raw['WindowHours'];
                if (typeof h === 'number' && Number.isFinite(h) && h > 0) {
                    parsed.WindowHours = h;
                }
                const dry = raw['IncludeDryRun'];
                if (typeof dry === 'boolean') {
                    parsed.IncludeDryRun = dry;
                }
                return parsed;
            },
        );
        if (prefs.WindowHours) {
            this.WindowHours = prefs.WindowHours;
        }
        if (prefs.IncludeDryRun !== undefined) {
            this.IncludeDryRun = prefs.IncludeDryRun;
        }
    }

    private applyInitialQueryParams(): void {
        const params = this.GetQueryParams();
        if ('hours' in params) {
            this.WindowHours = this.parseWindowHours(params['hours'], this.WindowHours);
        }
        if ('dryRun' in params) {
            this.IncludeDryRun = params['dryRun'] === 'true';
        }
    }

    private parseWindowHours(raw: string | undefined, fallback: number): number {
        const parsed = Number(raw);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    }

    private persistPreferences(): void {
        WriteUserJsonSettingDebounced(CommunicationMonitorResourceComponent.PREFS_SETTING, {
            WindowHours: this.WindowHours,
            IncludeDryRun: this.IncludeDryRun,
        });
    }

    private syncQueryParams(): void {
        this.UpdateQueryParams({
            hours: this.WindowHours === CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS
                ? null
                : String(this.WindowHours),
            dryRun: this.IncludeDryRun ? 'true' : null,
        });
    }

    private resolveChartColors(): void {
        if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
            return;
        }
        const style = getComputedStyle(document.documentElement);
        const primary = style.getPropertyValue('--mj-brand-primary').trim();
        const error = style.getPropertyValue('--mj-status-error').trim();
        const colors = [primary, error].filter((c) => c.length > 0);
        this.ChartConfig = {
            useDualAxis: false,
            showGrid: true,
            showTooltip: true,
            ...(colors.length === 2 ? { colors } : {}),
        };
    }

    private applyLoadResults(results: RunViewResult[], windowStart: Date): void {
        const [
            scheduledQueueResult,
            pendingResult,
            recentResult,
            windowLogsResult,
            providersResult,
            activitiesResult,
            domainsResult,
            pendingOptInResult,
        ] = results;

        const nextStats = this.createEmptyStats();
        nextStats.scheduledQueue = scheduledQueueResult.Success ? (scheduledQueueResult.TotalRowCount ?? 0) : 0;
        nextStats.pending = pendingResult.Success ? (pendingResult.TotalRowCount ?? 0) : 0;

        this.RecentLogs = recentResult.Success ? (recentResult.Results as MonitorLogRow[]) : [];
        const windowLogs = windowLogsResult.Success ? (windowLogsResult.Results as MonitorLogRow[]) : [];
        const activities = activitiesResult.Success ? (activitiesResult.Results as MonitorActivityRow[]) : [];
        const providers = providersResult.Success ? (providersResult.Results as MonitorProviderRow[]) : [];
        const domains = domainsResult.Success ? (domainsResult.Results as SendingDomainRow[]) : [];
        const pendingOptIn = pendingOptInResult.Success ? (pendingOptInResult.TotalRowCount ?? 0) : 0;

        this.computeLogStats(nextStats, windowLogs);
        this.computeActivityMetrics(nextStats, activities);
        this.Stats = nextStats;
        this.ChartData = this.processTrendData(windowLogs, windowStart);
        this.ChannelBreakdown = this.buildChannelBreakdown(windowLogs);
        this.ProviderHealth = this.buildProviderHealth(providers, windowLogs);
        this.computeDomainAlerts(domains, pendingOptIn);
    }

    private computeLogStats(stats: MonitorStats, logs: MonitorLogRow[]): void {
        const outbound = logs.filter((l) => l.Direction === 'Sending');
        const inbound = logs.filter((l) => l.Direction === 'Receiving');
        const outboundFailed = outbound.filter((l) => l.Status === 'Failed').length;
        const complianceBlocked = logs.filter((l) => this.IsComplianceBlocked(l)).length;
        const providerFailed = logs.filter((l) => l.Status === 'Failed' && !this.IsComplianceBlocked(l)).length;

        stats.liveOutbound = outbound.length;
        stats.inboundReceived = inbound.length;
        stats.totalSent = outbound.length;
        stats.complianceBlocked = complianceBlocked;
        stats.providerFailed = providerFailed;
        stats.failed = complianceBlocked + providerFailed;
        stats.deliveryRate = outbound.length > 0
            ? parseFloat((((outbound.length - outboundFailed) / outbound.length) * 100).toFixed(1))
            : 100;
    }

    private computeActivityMetrics(stats: MonitorStats, activities: MonitorActivityRow[]): void {
        this.HasActivityData = activities.length > 0;
        this.MachineEventCount = activities.filter((a) => a.IsMachineEvent).length;

        const counts = new Map<MJCommunicationActivityEntity['EventType'], number>();
        for (const a of activities) {
            if (a.IsMachineEvent && (a.EventType === 'Opened' || a.EventType === 'Clicked')) {
                continue;
            }
            counts.set(a.EventType, (counts.get(a.EventType) ?? 0) + 1);
        }

        const delivered = counts.get('Delivered') ?? 0;
        const opened = counts.get('Opened') ?? 0;
        const clicked = counts.get('Clicked') ?? 0;
        const unsubscribed = counts.get('Unsubscribed') ?? 0;
        const softBounce = counts.get('Soft Bounce') ?? 0;
        const hardBounce = counts.get('Hard Bounce') ?? 0;
        const spam = counts.get('Spam Complaint') ?? 0;

        stats.deliveredCount = delivered;
        stats.openedCount = opened;
        stats.clickedCount = clicked;
        stats.softBounces = softBounce;
        stats.hardBounces = hardBounce;
        stats.spamComplaints = spam;

        const engagementBase = delivered > 0 ? delivered : stats.liveOutbound;
        stats.openRate = engagementBase > 0 ? parseFloat(((opened / engagementBase) * 100).toFixed(1)) : 0;
        stats.clickRate = engagementBase > 0 ? parseFloat(((clicked / engagementBase) * 100).toFixed(1)) : 0;

        const bounceBase = delivered + softBounce + hardBounce > 0
            ? delivered + softBounce + hardBounce
            : stats.liveOutbound;
        stats.bounceSpamRate = bounceBase > 0
            ? parseFloat((((softBounce + hardBounce + spam) / bounceBase) * 100).toFixed(1))
            : 0;

        const funnelBase = Math.max(delivered, opened, clicked, unsubscribed, softBounce, hardBounce, spam, 1);
        this.FunnelStages = [
            this.buildFunnelStage('Delivered', 'Delivered', delivered, funnelBase, 'fa-solid fa-check-double', 'primary'),
            this.buildFunnelStage('Opened', 'Opened (Human)', opened, funnelBase, 'fa-solid fa-envelope-open', 'success'),
            this.buildFunnelStage('Clicked', 'Clicked (Human)', clicked, funnelBase, 'fa-solid fa-arrow-pointer', 'success'),
            this.buildFunnelStage('Unsubscribed', 'Unsubscribed', unsubscribed, funnelBase, 'fa-solid fa-user-minus', 'neutral'),
            this.buildFunnelStage('Soft Bounce', 'Soft Bounce', softBounce, funnelBase, 'fa-solid fa-rotate-left', 'warning'),
            this.buildFunnelStage('Hard Bounce', 'Hard Bounce', hardBounce, funnelBase, 'fa-solid fa-circle-xmark', 'error'),
            this.buildFunnelStage('Spam Complaint', 'Spam Complaint', spam, funnelBase, 'fa-solid fa-flag', 'error'),
        ];
    }

    private buildFunnelStage(
        eventType: MJCommunicationActivityEntity['EventType'],
        label: string,
        count: number,
        base: number,
        iconClass: string,
        toneClass: FunnelStage['ToneClass'],
    ): FunnelStage {
        return {
            EventType: eventType,
            Label: label,
            Count: count,
            Percentage: Math.round((count / base) * 100),
            IconClass: iconClass,
            ToneClass: toneClass,
        };
    }

    private computeDomainAlerts(domains: SendingDomainRow[], pendingDoubleOptIn: number): void {
        this.SendingDomains = domains;
        this.DomainAlerts = {
            VerifiedCount: domains.filter((d) => d.Status === 'Verified').length,
            PendingCount: domains.filter((d) => d.Status === 'Pending').length,
            FailedCount: domains.filter((d) => d.Status === 'Failed' || d.Status === 'Revoked').length,
            PendingDoubleOptInCount: pendingDoubleOptIn,
        };
    }

    private processTrendData(logs: MonitorLogRow[], startTime: Date): HourlyBucket[] {
        return this.WindowHours <= CommunicationMonitorResourceComponent.DEFAULT_WINDOW_HOURS
            ? this.buildHourlyBuckets(logs, startTime)
            : this.buildDailyBuckets(logs, startTime);
    }

    private buildHourlyBuckets(logs: MonitorLogRow[], startTime: Date): HourlyBucket[] {
        const buckets: HourlyBucket[] = [];
        const now = new Date();
        const current = new Date(startTime);
        current.setMinutes(0, 0, 0);

        while (current <= now) {
            const bucketStart = new Date(current);
            const bucketEnd = new Date(current.getTime() + CommunicationMonitorResourceComponent.MS_PER_HOUR);
            buckets.push(this.createTrendBucket(logs, bucketStart, bucketEnd));
            current.setHours(current.getHours() + 1);
        }
        return buckets;
    }

    private buildDailyBuckets(logs: MonitorLogRow[], startTime: Date): HourlyBucket[] {
        const buckets: HourlyBucket[] = [];
        const now = new Date();
        const current = new Date(startTime);
        current.setUTCHours(0, 0, 0, 0);

        while (current <= now) {
            const bucketStart = new Date(current);
            const bucketEnd = new Date(current.getTime() + CommunicationMonitorResourceComponent.MS_PER_DAY);
            buckets.push(this.createTrendBucket(logs, bucketStart, bucketEnd));
            current.setUTCDate(current.getUTCDate() + 1);
        }
        return buckets;
    }

    private createTrendBucket(logs: MonitorLogRow[], bucketStart: Date, bucketEnd: Date): HourlyBucket {
        const bucketLogs = logs.filter((l) => {
            const d = new Date(l.MessageDate);
            return d >= bucketStart && d < bucketEnd;
        });
        return {
            timestamp: bucketStart,
            executions: bucketLogs.length,
            errors: bucketLogs.filter((l) => l.Status === 'Failed').length,
            cost: 0,
            tokens: 0,
            avgTime: 0,
        };
    }

    private buildProviderHealth(providers: MonitorProviderRow[], logs: MonitorLogRow[]): ProviderHealth[] {
        return providers.map((p) => {
            const providerLogs = logs.filter((l) => l.CommunicationProvider === p.Name);
            const sent = providerLogs.length;
            const failed = providerLogs.filter((l) => l.Status === 'Failed').length;
            const rate = sent > 0 ? parseFloat((((sent - failed) / sent) * 100).toFixed(1)) : 100;

            return {
                Name: p.Name,
                Type: this.getProviderType(p.Name),
                SentCount: sent,
                SuccessRate: rate,
                IsActive: p.Status === 'Active',
                IconClass: this.getProviderIconClass(p.Name),
                ColorClass: this.getProviderColorClass(p.Name),
            };
        });
    }

    private buildChannelBreakdown(logs: MonitorLogRow[]): ChannelBreakdown[] {
        const total = logs.length;
        if (total === 0) return [];

        let emailCount = 0;
        let smsCount = 0;
        let pushCount = 0;
        for (const l of logs) {
            const type = (l.CommunicationProviderMessageType || '').toLowerCase();
            if (type.includes('sms')) {
                smsCount++;
            } else if (type.includes('push') || type.includes('expo')) {
                pushCount++;
            } else {
                emailCount++;
            }
        }

        const channels: ChannelBreakdown[] = [];
        if (emailCount > 0) {
            channels.push({
                Name: 'Email',
                IconClass: 'fa-solid fa-envelope',
                Count: emailCount,
                Percentage: Math.round((emailCount / total) * 100),
                ColorClass: 'email',
            });
        }
        if (smsCount > 0) {
            channels.push({
                Name: 'SMS',
                IconClass: 'fa-solid fa-comment-sms',
                Count: smsCount,
                Percentage: Math.round((smsCount / total) * 100),
                ColorClass: 'sms',
            });
        }
        if (pushCount > 0) {
            channels.push({
                Name: 'Push',
                IconClass: 'fa-solid fa-mobile-screen-button',
                Count: pushCount,
                Percentage: Math.round((pushCount / total) * 100),
                ColorClass: 'push',
            });
        }
        return channels;
    }

    private getProviderType(name: string): string {
        const n = name.toLowerCase();
        if (n.includes('twilio')) return 'SMS';
        if (n.includes('expo') || n.includes('push')) return 'Push';
        return 'Email';
    }

    private getProviderIconClass(name: string): string {
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return 'fa-solid fa-envelope';
        if (n.includes('twilio')) return 'fa-solid fa-comment-sms';
        if (n.includes('expo') || n.includes('push')) return 'fa-solid fa-mobile-screen-button';
        if (n.includes('gmail') || n.includes('google')) return 'fa-brands fa-google';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'fa-brands fa-microsoft';
        return 'fa-solid fa-server';
    }

    private getProviderColorClass(name: string): string {
        const n = name.toLowerCase();
        if (n.includes('sendgrid')) return 'sendgrid';
        if (n.includes('twilio')) return 'twilio';
        if (n.includes('expo') || n.includes('push')) return 'expo-push';
        if (n.includes('gmail') || n.includes('google')) return 'gmail';
        if (n.includes('microsoft') || n.includes('graph') || n.includes('outlook')) return 'msgraph';
        return '';
    }

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Monitor';
    }

    async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-chart-line';
    }
}
