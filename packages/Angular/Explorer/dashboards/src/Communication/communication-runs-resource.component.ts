import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef, Output, EventEmitter } from '@angular/core';
import { ResourceData, MJCommunicationRunEntity, type CommsRunLogAggregate } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDMap } from '@memberjunction/global';
import {
    BaseResourceComponent,
    FlushPendingUserJsonSetting,
    ReadUserJsonSetting,
    WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import { CompositeKey, type IMetadataProvider, RunView, type RunViewResult } from '@memberjunction/core';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import { GetCommunicationStatusClass, LoadCommsLogAggregates, OpenCommunicationNavItem } from './communication-ui.helpers';

type RunStatus = MJCommunicationRunEntity['Status'];
type RunStatusFilter = '' | RunStatus;

type RunTimelineRow = Pick<
    MJCommunicationRunEntity,
    | 'ID'
    | 'UserID'
    | 'Direction'
    | 'Status'
    | 'StartedAt'
    | 'EndedAt'
    | 'Comments'
    | 'ErrorMessage'
    | 'ChunkCount'
    | 'DeliveryGuarantee'
    | 'User'
>;

interface RunLogCounts {
    Total: number;
    Complete: number;
    Failed: number;
    Pending: number;
}

interface RunsSummary {
    active: number;
    completed: number;
    successRate: number;
}

const VALID_RUN_STATUSES: ReadonlySet<string> = new Set<RunStatus>([
    'Complete',
    'Failed',
    'In-Progress',
    'Pending',
]);

@RegisterClass(BaseResourceComponent, 'CommunicationRunsResource')
@Component({
    standalone: false,
    selector: 'mj-communication-runs-resource',
    templateUrl: './communication-runs-resource.component.html',
    styleUrls: ['./communication-runs-resource.component.css'],
    host: { '[class.comms-embedded]': 'Embedded' },
})
export class CommunicationRunsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
  @Input() public override Provider: IMetadataProvider | null = null;
    private static readonly PREFS_SETTING = 'mj.communication.runs.prefs.v1';
    private static readonly DEFAULT_RUNS_LIMIT = 50; // recent runs displayed in the timeline page
    private static readonly EMPTY_RUN_COUNTS: RunLogCounts = { Total: 0, Complete: 0, Failed: 0, Pending: 0 };

    /** When true the parent left-nav shell owns page identity; render `mj-page-header-interior` instead of the full page chrome. */
    @Input() public Embedded = false;

    @Output() ViewRunLogsRequested = new EventEmitter<string>();

    /** Set when the runs query failed; rendered as an error alert above the timeline. */
    public LoadError = '';
    /** Set when only the per-run log counts are unavailable; the run timeline still renders. */
    public RunCountsNotice = '';

    /** Monotonic token for {@link loadData} — a response is applied only if no newer load started after it. */
    private loadRequestToken = 0;
    private isDestroyed = false;

    public StatusFilter: RunStatusFilter = '';
    public Runs: RunTimelineRow[] = [];

    /** @deprecated Use {@link Runs}. */
    public get runs(): RunTimelineRow[] {
        return this.Runs;
    }
    /** @deprecated Use {@link Runs}. */
    public set runs(value: RunTimelineRow[]) {
        this.Runs = value;
    }

    public isLoading = false;
    public Summary: RunsSummary = {
        active: 0,
        completed: 0,
        successRate: 100,
    };

    /** @deprecated Use {@link Summary}. */
    public get summary(): RunsSummary {
        return this.Summary;
    }
    /** @deprecated Use {@link Summary}. */
    public set summary(value: RunsSummary) {
        this.Summary = value;
    }

    private runCountsByRunId = new UUIDMap<RunLogCounts>();

    public readonly FilterFields: FilterFieldConfig[] = [
        {
            key: 'status',
            type: 'chips',
            label: 'Status',
            chipOptions: [
                { text: 'All', value: '' },
                { text: 'In-Progress', value: 'In-Progress', icon: 'fa-solid fa-spinner' },
                { text: 'Complete', value: 'Complete', icon: 'fa-solid fa-check-circle' },
                { text: 'Failed', value: 'Failed', icon: 'fa-solid fa-circle-xmark' },
                { text: 'Pending', value: 'Pending', icon: 'fa-solid fa-clock' },
            ],
        },
    ];

    public get FilterValues(): Record<string, unknown> {
        return { status: this.StatusFilter };
    }

    public get ActiveFilterCount(): number {
        return this.StatusFilter ? 1 : 0;
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.restorePreferences();
        this.applyInitialQueryParams();
        await this.loadData();
        this.NotifyLoadComplete();
    }

    ngOnDestroy(): void {
        this.isDestroyed = true;
        void FlushPendingUserJsonSetting(CommunicationRunsResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        // Embedded in the Communications shell this tab has no tab id, so the base class delivers
        // every Explorer tab's params here. They are not this tab's state: ignore them.
        if (this.Embedded) {
            return;
        }
        const nextStatus = this.normalizeStatusFilter(params['status']);
        if (nextStatus === this.StatusFilter) {
            return;
        }
        this.StatusFilter = nextStatus;
        this.persistStatusFilter();
        void this.loadData();
    }

    public OnFilterValuesChange(values: Record<string, unknown>): void {
        const raw = typeof values['status'] === 'string' ? values['status'] : '';
        this.OnStatusFilter(raw);
    }

    public ResetFilters(): void {
        this.OnStatusFilter('');
    }

    public OnStatusFilter(status: string): void {
        const normalized = this.normalizeStatusFilter(status);
        if (normalized === this.StatusFilter) {
            return;
        }
        this.StatusFilter = normalized;
        this.persistStatusFilter();
        this.UpdateQueryParams({ status: this.StatusFilter || null });
        void this.loadData();
    }

    public GetRunCounts(runId: string): RunLogCounts {
        return this.runCountsByRunId.Get(runId) ?? CommunicationRunsResourceComponent.EMPTY_RUN_COUNTS;
    }

    public OpenRunRecord(run: RunTimelineRow): void {
        this.navigationService.OpenEntityRecord('MJ: Communication Runs', CompositeKey.FromID(run.ID));
    }

    public RequestViewRunLogs(run: RunTimelineRow): void {
        if (this.Embedded) {
            this.ViewRunLogsRequested.emit(run.ID);
            return;
        }
        // Open as its own nav item: no shell is listening, so go to Logs directly.
        void OpenCommunicationNavItem(this.navigationService, this.Data?.Configuration?.['applicationId'] as string | undefined, 'Logs', { runId: run.ID, providerId: null });
    }

    public async loadData(): Promise<void> {
        const token = ++this.loadRequestToken;
        this.isLoading = true;
        this.cdr.detectChanges();
        try {
            const results = await this.runRunsViews();
            if (this.isStaleLoad(token)) {
                return;
            }
            const runs = results[0].Success ? (results[0].Results as RunTimelineRow[]) : [];
            const counts = runs.length > 0
                ? await LoadCommsLogAggregates(this.ProviderToUse, { Scope: 'Runs', RunIDs: runs.map((r) => r.ID) })
                : { Output: null, ErrorMessage: '' };
            if (this.isStaleLoad(token)) {
                return;
            }
            this.LoadError = results[0].Success ? '' : (results[0].ErrorMessage || 'Failed to load communication runs.');
            this.RunCountsNotice = counts.ErrorMessage;
            this.Runs = runs;
            this.applySummary(results);
            this.applyRunLogCounts(counts.Output?.RunAggregates ?? []);
        } catch (error) {
            if (!this.isStaleLoad(token)) {
                console.error('Error loading runs:', error);
                this.LoadError = error instanceof Error ? error.message : 'Failed to load communication runs.';
            }
        } finally {
            if (!this.isStaleLoad(token)) {
                this.isLoading = false;
                this.cdr.detectChanges();
            }
        }
    }

    public GetRunDotClass(status: string): string {
        return GetCommunicationStatusClass(status, 'pending');
    }

    /** @deprecated Use {@link GetRunDotClass}. */
    public getRunDotClass(status: string): string {
        return this.GetRunDotClass(status);
    }

    public GetStatusClass(status: string): string {
        return GetCommunicationStatusClass(status, 'pending');
    }

    /** @deprecated Use {@link GetStatusClass}. */
    public getStatusClass(status: string): string {
        return this.GetStatusClass(status);
    }

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Bulk Runs';
    }

    async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-play-circle';
    }

    private restorePreferences(): void {
        const prefs = ReadUserJsonSetting<{ StatusFilter?: string }>(
            CommunicationRunsResourceComponent.PREFS_SETTING,
            {},
            (raw) => {
                const s = raw['StatusFilter'];
                return typeof s === 'string' ? { StatusFilter: s } : {};
            },
        );
        if (prefs.StatusFilter) {
            this.StatusFilter = this.normalizeStatusFilter(prefs.StatusFilter);
        }
    }

    private applyInitialQueryParams(): void {
        const params = this.GetQueryParams();
        if ('status' in params) {
            this.StatusFilter = this.normalizeStatusFilter(params['status']);
        }
    }

    private normalizeStatusFilter(raw: string | undefined): RunStatusFilter {
        if (!raw) {
            return '';
        }
        return VALID_RUN_STATUSES.has(raw) ? (raw as RunStatus) : '';
    }

    private persistStatusFilter(): void {
        WriteUserJsonSettingDebounced(CommunicationRunsResourceComponent.PREFS_SETTING, {
            StatusFilter: this.StatusFilter,
        });
    }

    /** True when a newer load has started (or the component is gone), so this response must be dropped. */
    private isStaleLoad(token: number): boolean {
        return this.isDestroyed || token !== this.loadRequestToken;
    }

    /** One batched round trip: [timeline page, active count, completed-24h count, failed-24h count]. */
    private runRunsViews(): Promise<RunViewResult[]> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const yesterdayIso = EscapeSQLString(yesterday.toISOString());
        return rv.RunViews([
            {
                EntityName: 'MJ: Communication Runs',
                ExtraFilter: this.StatusFilter ? `Status = '${EscapeSQLString(this.StatusFilter)}'` : '',
                OrderBy: 'StartedAt DESC',
                MaxRows: CommunicationRunsResourceComponent.DEFAULT_RUNS_LIMIT,
                Fields: [
                    'ID', 'UserID', 'Direction', 'Status', 'StartedAt', 'EndedAt',
                    'Comments', 'ErrorMessage', 'ChunkCount', 'DeliveryGuarantee', 'User',
                ],
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Communication Runs',
                ExtraFilter: `Status = 'In-Progress'`,
                ResultType: 'count_only',
            },
            {
                EntityName: 'MJ: Communication Runs',
                ExtraFilter: `EndedAt >= '${yesterdayIso}' AND Status = 'Complete'`,
                ResultType: 'count_only',
            },
            {
                EntityName: 'MJ: Communication Runs',
                ExtraFilter: `EndedAt >= '${yesterdayIso}' AND Status = 'Failed'`,
                ResultType: 'count_only',
            },
        ]);
    }

    private applySummary(results: RunViewResult[]): void {
        const countOf = (result: RunViewResult): number => (result.Success ? (result.TotalRowCount ?? 0) : 0);
        const completed = countOf(results[2]);
        const finished = completed + countOf(results[3]);
        this.Summary = {
            active: countOf(results[1]),
            completed,
            successRate: finished > 0 ? Math.round((completed / finished) * 100) : 100,
        };
    }

    private applyRunLogCounts(aggregates: CommsRunLogAggregate[]): void {
        this.runCountsByRunId.Clear();
        for (const agg of aggregates) {
            this.runCountsByRunId.Set(agg.RunID, {
                Total: agg.Total,
                Complete: agg.Complete,
                Failed: agg.Failed,
                Pending: agg.Pending,
            });
        }
    }
}
