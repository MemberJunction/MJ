import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { ResourceData, MJCommunicationRunEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { RunView } from '@memberjunction/core';
@RegisterClass(BaseResourceComponent, 'CommunicationRunsResource')
@Component({
  standalone: false,
    selector: 'mj-communication-runs-resource',
    template: `
    <mj-page-layout>
      <mj-page-header
        Title="Runs"
        Icon="fa-solid fa-play-circle"
        Subtitle="Bulk communication run history">
        <div actions>
          <button mjButton variant="secondary" size="sm" (click)="loadData()" [disabled]="isLoading" title="Refresh">
            <i class="fa-solid fa-rotate" [class.spinning]="isLoading"></i> <span class="action-btn-label">Refresh</span>
          </button>
        </div>
      </mj-page-header>

      <mj-page-body>
        <div class="card">
          <!-- SUMMARY STATS -->
          <div class="runs-summary">
            <div class="run-stat-card info">
              <div class="run-stat-value">{{summary.active}}</div>
              <div class="run-stat-label">Active Runs</div>
            </div>
            <div class="run-stat-card success">
              <div class="run-stat-value">{{summary.completed}}</div>
              <div class="run-stat-label">Completed (24h)</div>
            </div>
            <div class="run-stat-card neutral">
              <div class="run-stat-value">{{summary.successRate}}%</div>
              <div class="run-stat-label">Success Rate</div>
            </div>
          </div>
    
          <!-- TIMELINE -->
          <div class="run-timeline">
            @for (run of runs; track run) {
              <div class="run-entry">
                <div class="run-timeline-dot" [ngClass]="getRunDotClass(run.Status)"></div>
                <div class="run-entry-content">
                  <div class="run-entry-header">
                    <span class="run-entry-title">Run #{{run.ID.substring(0, 8)}}</span>
                    <span class="run-status-badge" [ngClass]="getStatusClass(run.Status)">
                      {{run.Status}}
                    </span>
                  </div>
                  <div class="run-entry-meta">
                    <span><i class="fa-solid fa-user"></i> {{run.User || 'System'}}</span>
                    <span><i class="fa-solid fa-clock"></i> {{run.StartedAt | date:'medium'}}</span>
                    @if (run.EndedAt) {
                      <span><i class="fa-solid fa-flag-checkered"></i> {{run.EndedAt | date:'shortTime'}}</span>
                    }
                  </div>
                  @if (run.Comments) {
                    <div class="run-entry-comments">
                      {{run.Comments}}
                    </div>
                  }
                </div>
              </div>
            }
    
            @if (runs.length === 0 && !isLoading) {
              <mj-empty-state Icon="fa-solid fa-play-circle"
                Title="No communication runs found" />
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
    @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
    .spinning { animation: spin 1s linear infinite; }

    /* SUMMARY */
    .runs-summary {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 16px;
        padding: 20px;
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
        margin-top: 4px; flex-shrink: 0;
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

    .run-entry-content { flex: 1; }
    .run-entry-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
    }
    .run-entry-title {
        font-size: 13px; font-weight: 600;
        color: var(--mj-text-primary);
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

    .run-entry-meta {
        font-size: 11px;
        color: var(--mj-text-muted);
        margin-top: 4px;
        display: flex; align-items: center; gap: 12px;
    }
    .run-entry-meta span {
        display: flex; align-items: center; gap: 4px;
    }
    .run-entry-meta i { font-size: 10px; }

    .run-entry-comments {
        font-size: 12px;
        color: var(--mj-text-muted);
        margin-top: 6px;
        font-style: italic;
    }

    /* EMPTY STATE */
  `]
})
export class CommunicationRunsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    private static readonly PREFS_SETTING = 'mj.communication.runs.prefs.v1';

    public StatusFilter = '';
    public Runs: MJCommunicationRunEntity[] = [];

    /** @deprecated Use {@link Runs}. */
    public get runs(): MJCommunicationRunEntity[] {
      return this.Runs;
    }
    /** @deprecated Use {@link Runs}. */
    public set runs(value: MJCommunicationRunEntity[]) {
      this.Runs = value;
    }
    public isLoading = false;
    public Summary = {
        active: 0,
        completed: 0,
        successRate: 0
    };

    /** @deprecated Use {@link Summary}. */
    public get summary() {
      return this.Summary;
    }
    /** @deprecated Use {@link Summary}. */
    public set summary(value) {
      this.Summary = value;
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    async ngOnInit(): Promise<void> {
        super.ngOnInit();
        const prefs = ReadUserJsonSetting<{ StatusFilter?: string }>(
            CommunicationRunsResourceComponent.PREFS_SETTING,
            {},
            (raw: unknown) => {
                if (!raw || typeof raw !== 'object') return {};
                const s = (raw as Record<string, unknown>)['StatusFilter'];
                return typeof s === 'string' ? { StatusFilter: s } : {};
            },
        );
        if (prefs.StatusFilter) {
            this.StatusFilter = prefs.StatusFilter;
        }
        const params = this.GetQueryParams();
        if ('status' in params) {
            this.StatusFilter = params['status'] ?? '';
        }
        await this.loadData();
        this.NotifyLoadComplete();
    }

    ngOnDestroy(): void {
        void FlushPendingUserJsonSetting(CommunicationRunsResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        if ('status' in params && params['status'] !== this.StatusFilter) {
            this.StatusFilter = params['status'] ?? '';
            WriteUserJsonSettingDebounced(CommunicationRunsResourceComponent.PREFS_SETTING, {
                StatusFilter: this.StatusFilter,
            });
            void this.loadData();
        }
    }

    public async loadData(): Promise<void> {
        try {
            this.isLoading = true;
            this.cdr.detectChanges();

            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const yesterday = new Date();
            yesterday.setDate(yesterday.getDate() - 1);
            const yesterdayIso = yesterday.toISOString();

            const [runsResult, activeResult, completedResult, failedResult] = await rv.RunViews([
                {
                    EntityName: 'MJ: Communication Runs',
                    OrderBy: 'StartedAt DESC',
                    MaxRows: 50,
                    Fields: ['ID', 'Status', 'Direction', 'StartedAt', 'EndedAt', 'NumMessagesProcessed', 'Comments', 'User'],
                    ResultType: 'simple'
                },
                {
                    EntityName: 'MJ: Communication Runs',
                    ExtraFilter: `Status = 'In-Progress'`,
                    ResultType: 'count_only'
                },
                {
                    EntityName: 'MJ: Communication Runs',
                    ExtraFilter: `EndedAt >= '${yesterdayIso}' AND Status = 'Complete'`,
                    ResultType: 'count_only'
                },
                {
                    EntityName: 'MJ: Communication Runs',
                    ExtraFilter: `EndedAt >= '${yesterdayIso}' AND Status = 'Failed'`,
                    ResultType: 'count_only'
                }
            ]);

            if (runsResult.Success) {
                this.Runs = runsResult.Results as MJCommunicationRunEntity[];
            }

            if (activeResult.Success) this.Summary.active = activeResult.TotalRowCount ?? 0;
            if (completedResult.Success) this.Summary.completed = completedResult.TotalRowCount ?? 0;

            const totalCompleted = this.Summary.completed + (failedResult.Success ? failedResult.TotalRowCount ?? 0 : 0);
            this.Summary.successRate = totalCompleted > 0
                ? Math.round((this.Summary.completed / totalCompleted) * 100)
                : 100;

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

    async GetResourceDisplayName(data: ResourceData): Promise<string> {
        return 'Bulk Runs';
    }

    async GetResourceIconClass(data: ResourceData): Promise<string> {
        return 'fa-solid fa-play-circle';
    }
}
