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
    template: `
    <mj-page-layout>
      <mj-page-header
        Title="Runs"
        Icon="fa-solid fa-play-circle"
        Subtitle="Bulk communication run history, chunk progress, and per-run outcomes">
        <div actions>
          <mj-refresh-button [Loading]="isLoading" (Clicked)="loadData()"></mj-refresh-button>
        </div>
        <div toolbar>
          <mj-filter-popover
            Label="Filters"
            Icon="fa-solid fa-filter"
            [ActiveCount]="ActiveFilterCount"
            [ShowClearAll]="ActiveFilterCount > 0"
            (ClearAllRequested)="ResetFilters()">
            <mj-filter-panel
              [Fields]="FilterFields"
              [Values]="FilterValues"
              (ValuesChange)="OnFilterValuesChange($event)"
              (Reset)="ResetFilters()">
            </mj-filter-panel>
          </mj-filter-popover>
        </div>
      </mj-page-header>

      <mj-page-body>
        <div class="card">
          <!-- SUMMARY STATS -->
          <div class="runs-summary">
            <div class="run-stat-card info">
              <div class="run-stat-value">{{Summary.active | number}}</div>
              <div class="run-stat-label">Active Runs</div>
            </div>
            <div class="run-stat-card success">
              <div class="run-stat-value">{{Summary.completed | number}}</div>
              <div class="run-stat-label">Completed (24h)</div>
            </div>
            <div class="run-stat-card neutral">
              <div class="run-stat-value">{{Summary.successRate}}%</div>
              <div class="run-stat-label">Success Rate</div>
            </div>
          </div>

          <!-- TIMELINE -->
          <div class="run-timeline">
            @for (run of Runs; track run.ID) {
              @let counts = GetRunCounts(run.ID);
              <div class="run-entry">
                <div class="run-timeline-dot" [ngClass]="GetRunDotClass(run.Status)"></div>
                <div class="run-entry-content">
                  <div class="run-entry-header">
                    <div class="run-entry-title-group">
                      <button
                        type="button"
                        class="run-entry-title-btn"
                        (click)="OpenRunRecord(run)"
                        title="Open communication run record">
                        Run #{{run.ID.substring(0, 8)}}
                      </button>
                      <span class="run-status-badge" [ngClass]="GetStatusClass(run.Status)">
                        {{run.Status}}
                      </span>
                      <span class="run-direction-badge" [ngClass]="run.Direction.toLowerCase()">
                        <i [class]="run.Direction === 'Sending' ? 'fa-solid fa-arrow-up-right' : 'fa-solid fa-arrow-down-left'"></i>
                        {{run.Direction}}
                      </span>
                      @if (run.DeliveryGuarantee) {
                        <span class="run-guarantee-badge" title="Delivery guarantee">
                          <i class="fa-solid fa-shield-halved"></i> {{run.DeliveryGuarantee}}
                        </span>
                      }
                    </div>
                    <button
                      mjButton
                      variant="outline"
                      size="sm"
                      (click)="RequestViewRunLogs(run)">
                      View Run Logs <i class="fa-solid fa-arrow-right"></i>
                    </button>
                  </div>

                  <div class="run-entry-meta">
                    <span><i class="fa-solid fa-user"></i> {{run.User || 'System'}}</span>
                    @if (run.StartedAt) {
                      <span><i class="fa-solid fa-clock"></i> {{run.StartedAt | date:'medium'}}</span>
                    }
                    @if (run.EndedAt) {
                      <span><i class="fa-solid fa-flag-checkered"></i> {{run.EndedAt | date:'shortTime'}}</span>
                    }
                    @if (run.ChunkCount != null) {
                      <span>
                        <i class="fa-solid fa-cubes"></i>
                        {{run.ChunkCount | number}} {{run.ChunkCount === 1 ? 'chunk' : 'chunks'}}
                      </span>
                    }
                  </div>

                  <div class="run-outcome-strip">
                    <span class="outcome-pill total">
                      <i class="fa-solid fa-envelope"></i> {{counts.Total | number}} processed
                    </span>
                    <span class="outcome-pill complete">
                      <i class="fa-solid fa-check"></i> {{counts.Complete | number}} complete
                    </span>
                    @if (counts.Failed > 0) {
                      <span class="outcome-pill failed">
                        <i class="fa-solid fa-xmark"></i> {{counts.Failed | number}} failed
                      </span>
                    }
                    @if (counts.Pending > 0) {
                      <span class="outcome-pill pending">
                        <i class="fa-solid fa-hourglass-half"></i> {{counts.Pending | number}} pending
                      </span>
                    }
                  </div>

                  @if (run.Comments) {
                    <div class="run-entry-comments">
                      {{run.Comments}}
                    </div>
                  }

                  @if (run.ErrorMessage) {
                    <div class="run-error-callout">
                      <i class="fa-solid fa-triangle-exclamation"></i>
                      <span>{{run.ErrorMessage}}</span>
                    </div>
                  }
                </div>
              </div>
            }

            @if (Runs.length === 0 && !isLoading) {
              <mj-empty-state
                [Variant]="StatusFilter ? 'no-results' : 'empty'"
                Icon="fa-solid fa-play-circle"
                [Title]="StatusFilter ? 'No runs match the selected status filter' : 'No communication runs found'" />
            }
          </div>
        </div>
      </mj-page-body>
    </mj-page-layout>
    `,
    styles: [`
    .card {
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 12px;
        overflow: hidden;
        padding: 16px 0 0;
    }

    /* SUMMARY */
    .runs-summary {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 16px;
        padding: 4px 20px 20px;
    }
    .run-stat-card {
        border-radius: 12px;
        padding: 16px 20px;
        text-align: center;
    }
    .run-stat-card.info {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, transparent);
    }
    .run-stat-card.success {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        border: 1px solid color-mix(in srgb, var(--mj-status-success) 30%, transparent);
    }
    .run-stat-card.neutral {
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-default);
    }

    .run-stat-value {
        font-size: 24px; font-weight: 800;
        color: var(--mj-text-primary);
    }
    .run-stat-card.info .run-stat-value { color: var(--mj-brand-primary); }
    .run-stat-card.success .run-stat-value { color: var(--mj-status-success); }

    .run-stat-label {
        font-size: 11px; font-weight: 600;
        text-transform: uppercase; letter-spacing: 0.5px;
        color: var(--mj-text-muted);
        margin-top: 2px;
    }

    /* TIMELINE */
    .run-timeline { padding: 8px 20px 20px; }
    .run-entry {
        display: flex; gap: 16px;
        padding: 16px 0;
        border-bottom: 1px solid var(--mj-border-default);
        align-items: flex-start;
    }
    .run-entry:last-child { border-bottom: none; }

    .run-timeline-dot {
        width: 12px; height: 12px;
        border-radius: 50%;
        margin-top: 6px; flex-shrink: 0;
    }
    .run-timeline-dot.complete { background: var(--mj-status-success); }
    .run-timeline-dot.failed { background: var(--mj-status-error); }
    .run-timeline-dot.in-progress {
        background: var(--mj-brand-primary);
        animation: pulse-dot 1.5s ease-in-out infinite;
    }
    .run-timeline-dot.pending { background: var(--mj-status-warning); }

    @keyframes pulse-dot {
        0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--mj-brand-primary) 40%, transparent); }
        50% { box-shadow: 0 0 0 6px transparent; }
    }

    .run-entry-content { flex: 1; min-width: 0; }
    .run-entry-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        flex-wrap: wrap;
    }
    .run-entry-title-group {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
    }
    .run-entry-title-btn {
        background: transparent;
        border: none;
        padding: 0;
        font-family: inherit;
        font-size: 13px;
        font-weight: 700;
        color: var(--mj-text-link);
        cursor: pointer;
    }
    .run-entry-title-btn:hover {
        text-decoration: underline;
    }

    .run-status-badge {
        font-size: 10px; font-weight: 700;
        text-transform: uppercase; letter-spacing: 0.3px;
        padding: 3px 8px;
        border-radius: 4px;
    }
    .run-status-badge.complete {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
        border: 1px solid color-mix(in srgb, var(--mj-status-success) 30%, transparent);
    }
    .run-status-badge.failed {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
        border: 1px solid color-mix(in srgb, var(--mj-status-error) 30%, transparent);
    }
    .run-status-badge.pending {
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
        border: 1px solid color-mix(in srgb, var(--mj-status-warning) 30%, transparent);
    }
    .run-status-badge.in-progress {
        background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, transparent);
    }

    .run-direction-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
    }
    .run-direction-badge.sending i { color: var(--mj-brand-primary); }
    .run-direction-badge.receiving i { color: var(--mj-status-success); }

    .run-guarantee-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 4px;
        background: color-mix(in srgb, var(--mj-text-violet) 12%, var(--mj-bg-surface));
        color: var(--mj-text-violet);
    }

    .run-entry-meta {
        font-size: 11px;
        color: var(--mj-text-muted);
        margin-top: 6px;
        display: flex; align-items: center; gap: 14px;
        flex-wrap: wrap;
    }
    .run-entry-meta span {
        display: inline-flex; align-items: center; gap: 5px;
    }
    .run-entry-meta i { font-size: 10px; }

    .run-outcome-strip {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        margin-top: 8px;
    }
    .outcome-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        font-weight: 600;
        padding: 2px 9px;
        border-radius: 10px;
    }
    .outcome-pill.total {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-primary);
    }
    .outcome-pill.complete {
        background: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
        color: var(--mj-status-success);
    }
    .outcome-pill.failed {
        background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
        color: var(--mj-status-error);
    }
    .outcome-pill.pending {
        background: color-mix(in srgb, var(--mj-status-warning) 15%, var(--mj-bg-surface));
        color: var(--mj-status-warning);
    }

    .run-entry-comments {
        font-size: 12px;
        color: var(--mj-text-muted);
        margin-top: 8px;
        font-style: italic;
    }

    .run-error-callout {
        margin-top: 8px;
        padding: 8px 12px;
        border-radius: 8px;
        background: color-mix(in srgb, var(--mj-status-error) 10%, var(--mj-bg-surface));
        border: 1px solid color-mix(in srgb, var(--mj-status-error) 30%, transparent);
        color: var(--mj-status-error);
        font-size: 12px;
        display: flex;
        align-items: flex-start;
        gap: 8px;
        line-height: 1.4;
    }
    .run-error-callout i {
        margin-top: 2px;
        flex-shrink: 0;
    }

    @media (max-width: 720px) {
        .runs-summary { grid-template-columns: 1fr; }
    }
  `]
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
