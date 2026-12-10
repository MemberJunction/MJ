import { Component, Input, OnDestroy, OnInit } from '@angular/core';
import { RunQuery, type IRunQueryProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { MJEmptyStateComponent, MJPageBodyComponent, MJPageHeaderComponent, MJPageLayoutComponent, MJRefreshButtonComponent } from '@memberjunction/ng-ui-components';
import { DriftDeltas } from '@memberjunction/rubrics-base';
import { DriftPeriodRows } from './rubric-drift-series';

/** A criterion whose mean dropped past the threshold between the two periods. */
@Component({
    standalone: true,
    selector: 'mj-rubric-drift',
    imports: [MJEmptyStateComponent],
    styles: [`
      ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--mj-space-3, 0.75rem); }
      li { display: flex; flex-direction: column; gap: 0.25rem; border: 1px solid var(--mj-border-default); border-radius: var(--mj-radius-md, 6px); padding: var(--mj-space-3, 0.75rem); color: var(--mj-text-primary); }
    `],
    template: `
      @if (Current.length === 0 || Previous.length === 0) {
        <mj-empty-state Icon="fa-solid fa-chart-line" Title="No scores in this period" Message="Drift compares the last 30 days with the 30 days before that. One of those periods has no scores."></mj-empty-state>
      } @else if (Rows.length === 0) {
        <mj-empty-state Icon="fa-solid fa-chart-line" Title="No movement" Message="The period means did not drop past the threshold."></mj-empty-state>
      } @else {
        <ul>
          @for (row of Rows; track row.key) {
            <li role="alert"><strong>{{ row.key }}</strong><span>Drop {{ row.drop }}</span></li>
          }
        </ul>
      }
    `,
})
export class RubricDriftComponent {
    @Input() Current: { key: string; mean: number }[] = [];
    @Input() Previous: { key: string; mean: number }[] = [];
    @Input() Threshold = 0.2;
    public get Rows() {
        return DriftDeltas(this.Current, this.Previous, this.Threshold).filter(row => row.alert);
    }
}

@RegisterClass(BaseResourceComponent, 'RubricDriftResource')
@Component({
    standalone: true,
    selector: 'app-rubric-drift-resource',
    imports: [RubricDriftComponent, MJPageLayoutComponent, MJPageHeaderComponent, MJPageBodyComponent, MJRefreshButtonComponent],
    template: `
      <mj-page-layout>
        <mj-page-header Title="Drift" Icon="fa-solid fa-chart-line" Subtitle="How criterion means moved between the last two 30-day periods.">
          <div actions>
            <mj-refresh-button (Clicked)="Reload()"></mj-refresh-button>
          </div>
        </mj-page-header>
        <mj-page-body>
          @if (LoadError) {
            <p role="alert">{{ LoadError }}</p>
          }
          <mj-rubric-drift [Current]="Current" [Previous]="Previous" [Threshold]="Threshold"></mj-rubric-drift>
        </mj-page-body>
      </mj-page-layout>
    `,
})
export class RubricDriftResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
    private static readonly PREFS_SETTING = 'mj.rubrics.drift.prefs.v1';

    public override async GetResourceDisplayName(): Promise<string> {
        return 'Drift';
    }

    public override async GetResourceIconClass(): Promise<string> {
        return 'fa-solid fa-chart-line';
    }

    public Current: { key: string; mean: number }[] = [];
    public Previous: { key: string; mean: number }[] = [];
    public Threshold = 0.2;
    public LoadError = '';

    public override async ngOnInit(): Promise<void> {
        await super.ngOnInit();
        const prefs = ReadUserJsonSetting<{ Threshold?: number }>(
            RubricDriftResourceComponent.PREFS_SETTING,
            {},
            (raw: unknown) => {
                if (!raw || typeof raw !== 'object') return {};
                const t = (raw as Record<string, unknown>)['Threshold'];
                return typeof t === 'number' && Number.isFinite(t) && t > 0 && t <= 1 ? { Threshold: t } : {};
            },
        );
        if (prefs.Threshold !== undefined) {
            this.Threshold = prefs.Threshold;
        }
        this.applyQueryParams(this.GetQueryParams());
        this.registerAgentClientTools();
        await this.Reload();
        this.NotifyLoadComplete();
    }

    public override ngOnDestroy(): void {
        void FlushPendingUserJsonSetting(RubricDriftResourceComponent.PREFS_SETTING);
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        if (this.applyQueryParams(params)) {
            void this.Reload();
        }
    }

    public SetThreshold(value: number): void {
        if (!Number.isFinite(value) || value <= 0 || value > 1 || value === this.Threshold) return;
        this.Threshold = value;
        WriteUserJsonSettingDebounced(RubricDriftResourceComponent.PREFS_SETTING, { Threshold: value });
        this.UpdateQueryParams({ threshold: value === 0.2 ? null : String(value) });
        this.publishAgentContext();
    }

    private applyQueryParams(params: Record<string, string>): boolean {
        if (!('threshold' in params)) return false;
        const parsed = Number(params['threshold']);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1 && parsed !== this.Threshold) {
            this.Threshold = parsed;
            return true;
        }
        return false;
    }

    private publishAgentContext(): void {
        if (!this.navigationService?.SetAgentContext) {
            return;
        }
        this.navigationService.SetAgentContext(this, {
            Threshold: this.Threshold,
            CurrentCount: this.Current.length,
            PreviousCount: this.Previous.length,
            LoadError: this.LoadError,
        });
    }

    private registerAgentClientTools(): void {
        if (!this.navigationService?.SetAgentClientTools) {
            return;
        }
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'reload_rubric_drift',
                Description: 'Reload rubric criterion period means and drift alerts.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.Reload();
                    return { Success: !this.LoadError, Data: { Threshold: this.Threshold, CurrentCount: this.Current.length } };
                },
            },
            {
                Name: 'set_rubric_drift_threshold',
                Description: 'Update the alert drop threshold (between 0.01 and 1.0) for rubric drift comparisons.',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        threshold: { type: 'number', description: 'Drop threshold between 0.01 and 1.0' },
                    },
                    required: ['threshold'],
                },
                Handler: async (args: Record<string, unknown>) => {
                    const value = Number(args['threshold']);
                    this.SetThreshold(value);
                    return { Success: this.Threshold === value, Data: { Threshold: this.Threshold } };
                },
            },
        ]);
    }

    public async Reload(): Promise<void> {
        try {
            const loaded = await this.loadPeriods();
            this.Current = loaded.current;
            this.Previous = loaded.previous;
            this.LoadError = '';
        } catch (error) {
            this.Current = [];
            this.Previous = [];
            this.LoadError = error instanceof Error ? error.message : 'Could not load drift.';
        }
        this.publishAgentContext();
    }

    private async loadPeriods(): Promise<{ current: { key: string; mean: number }[]; previous: { key: string; mean: number }[] }> {
        if (!this.ProviderToUse) return { current: [], previous: [] };
        const now = new Date();
        const currentStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        const previousStart = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);
        const result = await new RunQuery(queryProvider(this.ProviderToUse)).RunQuery({
            QueryName: 'RubricDriftPeriodMeans',
            CategoryPath: '/MJ/AI/Agents/',
            Parameters: {
                previousStart: previousStart.toISOString(),
                currentStart: currentStart.toISOString(),
                periodEnd: now.toISOString(),
            },
        }, this.ProviderToUse.CurrentUser);
        if (!result.Success) throw new Error(result.ErrorMessage || 'Could not load drift.');
        return DriftPeriodRows((result.Results ?? []) as Parameters[]);
    }
}

function queryProvider(provider: object): IRunQueryProvider {
    const candidate = provider as {
        RunQuery?: unknown;
        RunQueries?: unknown;
        Config?: unknown;
        ExecuteQueryFromSpec?: unknown;
    };
    if (typeof candidate.RunQuery !== 'function' || typeof candidate.RunQueries !== 'function' || typeof candidate.Config !== 'function' || typeof candidate.ExecuteQueryFromSpec !== 'function') {
        throw new Error('Could not load drift.');
    }
    return candidate as IRunQueryProvider;
}

type Parameters = {
    AgentName?: unknown;
    RubricName?: unknown;
    CriterionKey?: unknown;
    CurrentMean?: unknown;
    PreviousMean?: unknown;
};
