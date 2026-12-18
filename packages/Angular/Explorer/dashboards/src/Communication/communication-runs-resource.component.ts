import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef, Output, EventEmitter } from '@angular/core';
import { ResourceData, MJCommunicationRunEntity, MJCommunicationLogEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, GroupByUUID, RegisterClass, UUIDMap } from '@memberjunction/global';
import {
    BaseResourceComponent,
    FlushPendingUserJsonSetting,
    ReadUserJsonSetting,
    WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import { CompositeKey, type IMetadataProvider, RunView } from '@memberjunction/core';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';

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

type RunLogSummaryRow = Pick<MJCommunicationLogEntity, 'ID' | 'CommunicationRunID' | 'Status'>;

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
    styleUrls: ['./communication-runs-resource.component.css']
})
export class CommunicationRunsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
  @Input() public override Provider: IMetadataProvider | null = null;
    private static readonly PREFS_SETTING = 'mj.communication.runs.prefs.v1';
    private static readonly DEFAULT_RUNS_LIMIT = 50; // recent runs displayed in the timeline page
    private static readonly EMPTY_RUN_COUNTS: RunLogCounts = { Total: 0, Complete: 0, Failed: 0, Pending: 0 };

    @Output() ViewRunLogsRequested = new EventEmitter<string>();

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
        void FlushPendingUserJsonSetting(CommunicationRunsResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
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
        this.ViewRunLogsRequested.emit(run.ID);
    }

    public async loadData(): Promise<void> {
        try {
            this.isLoading = true;
            this.cdr.detectChanges();

            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const yesterday = new Date();
            yesterday.setDate(yesterday.getDate() - 1);
            const yesterdayIso = EscapeSQLString(yesterday.toISOString());
            const runsFilter = this.StatusFilter
                ? `Status = '${EscapeSQLString(this.StatusFilter)}'`
                : '';

            const [runsResult, activeResult, completedResult, failedResult] = await rv.RunViews([
                {
                    EntityName: 'MJ: Communication Runs',
                    ExtraFilter: runsFilter,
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

            this.Runs = runsResult.Success ? (runsResult.Results as RunTimelineRow[]) : [];
            this.Summary.active = activeResult.Success ? (activeResult.TotalRowCount ?? 0) : 0;
            this.Summary.completed = completedResult.Success ? (completedResult.TotalRowCount ?? 0) : 0;

            const failed24h = failedResult.Success ? (failedResult.TotalRowCount ?? 0) : 0;
            const totalCompleted = this.Summary.completed + failed24h;
            this.Summary.successRate = totalCompleted > 0
                ? Math.round((this.Summary.completed / totalCompleted) * 100)
                : 100;

            await this.loadRunLogCounts(rv, this.Runs);
        } catch (error) {
            console.error('Error loading runs:', error);
        } finally {
            this.isLoading = false;
            this.cdr.detectChanges();
        }
    }

    public GetRunDotClass(status: string): string {
        const s = (status || '').toLowerCase();
        if (s === 'complete') return 'complete';
        if (s === 'failed') return 'failed';
        if (s === 'in-progress') return 'in-progress';
        return 'pending';
    }

    /** @deprecated Use {@link GetRunDotClass}. */
    public getRunDotClass(status: string): string {
        return this.GetRunDotClass(status);
    }

    public GetStatusClass(status: string): string {
        const s = (status || '').toLowerCase();
        if (s === 'complete') return 'complete';
        if (s === 'failed') return 'failed';
        if (s === 'in-progress') return 'in-progress';
        return 'pending';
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

    private async loadRunLogCounts(rv: RunView, runs: RunTimelineRow[]): Promise<void> {
        this.runCountsByRunId.Clear();
        if (runs.length === 0) {
            return;
        }

        const inClause = runs.map((r) => `'${EscapeSQLString(r.ID)}'`).join(',');
        const logsResult = await rv.RunView<RunLogSummaryRow>({
            EntityName: 'MJ: Communication Logs',
            ExtraFilter: `CommunicationRunID IN (${inClause})`,
            Fields: ['ID', 'CommunicationRunID', 'Status'],
            ResultType: 'simple',
        });

        if (!logsResult.Success) {
            return;
        }

        const grouped = GroupByUUID(logsResult.Results, (row) => row.CommunicationRunID);
        for (const run of runs) {
            const rows = grouped.Get(run.ID) ?? [];
            this.runCountsByRunId.Set(run.ID, this.aggregateRunLogRows(rows));
        }
    }

    private aggregateRunLogRows(rows: RunLogSummaryRow[]): RunLogCounts {
        let complete = 0;
        let failed = 0;
        let pending = 0;
        for (const row of rows) {
            if (row.Status === 'Complete') complete++;
            else if (row.Status === 'Failed') failed++;
            else if (row.Status === 'Pending' || row.Status === 'In-Progress') pending++;
        }
        return {
            Total: rows.length,
            Complete: complete,
            Failed: failed,
            Pending: pending,
        };
    }
}
