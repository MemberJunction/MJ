import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  Output,
  inject,
} from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import {
  BaseDashboardPart,
  BuildWidgetDiscoveryFromCompiledClass,
  WidgetDiscoveryMetadata,
} from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import {
  MJBadgeComponent,
  MJCardComponent,
  MJIconComponent,
  MJRowComponent,
  MJRowContentDirective,
  MJRowLeadingDirective,
  MJRowTrailingDirective,
  MJStatTileComponent,
  MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';

/** Registered ClassFactory key for {@link SchedulingHealthWidgetComponent}. */
export const SCHEDULING_HEALTH_WIDGET_CLASS = 'SchedulingHealthWidget';

/** Default maximum number of recent job runs displayed inside {@link SchedulingHealthWidgetComponent}. */
const DEFAULT_MAX_RECENT_RUNS = 5; // Keeps the widget compact on Home, Dashboard, and Tray surfaces

/** Maximum number of recent job run rows sampled to compute health metrics. */
const RUN_SAMPLE_LIMIT = 50; // Caps lightweight widget rollup query to the latest 50 scheduled job runs

/** Penalty deducted from the 100-point health score per failed run in the sampled window. */
const FAILURE_SCORE_PENALTY = 5; // Matches SchedulingOverviewComponent severity weighting for failures

/** Penalty deducted from the 100-point health score per locked job. */
const LOCK_SCORE_PENALTY = 10; // Highlights stuck locks rapidly on Home and Tray health surfaces

/** Health score threshold at or above which system health is considered healthy. */
const HEALTH_GOOD_THRESHOLD = 80; // Standard 80+ green health band

/** Health score threshold at or above which system health is warning rather than critical. */
const HEALTH_WARNING_THRESHOLD = 50; // Standard 50-79 amber warning band

/** Projected row returned by `RunView` on `MJ: Scheduled Jobs` (`ResultType: 'simple'`). */
interface ScheduledJobSummaryRow {
  ID: string;
  Name: string;
  Status?: string | null;
  LockToken?: string | null;
}

/** Projected row returned by `RunView` on `MJ: Scheduled Job Runs` (`ResultType: 'simple'`). */
interface ScheduledJobRunSummaryRow {
  ID: string;
  ScheduledJobID?: string | null;
  ScheduledJob?: string | null;
  Status?: string | null;
  Success?: boolean | null;
  StartedAt?: Date | string | null;
}

/** Display model for one recent scheduled job run rendered in {@link SchedulingHealthWidgetComponent}. */
export interface SchedulingHealthRunItem {
  ID: string;
  JobName: string;
  Status: string;
  Tone: 'success' | 'warning' | 'error' | 'info' | 'neutral';
}

/**
 * Standalone compiled Angular dashboard widget displaying Scheduled Job health score,
 * active/locked job counts, and recent job runs across Home, Dashboard, and Tray surfaces.
 */
@RegisterClass(BaseDashboardPart, SCHEDULING_HEALTH_WIDGET_CLASS)
@Component({
  standalone: true,
  selector: 'mj-scheduling-health-widget',
  imports: [
    CommonModule,
    MJSurfaceComponent,
    MJCardComponent,
    MJStatTileComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJIconComponent,
  ],
  templateUrl: './scheduling-health-widget.component.html',
  styleUrls: ['./scheduling-health-widget.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SchedulingHealthWidgetComponent extends BaseDashboardPart {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    SCHEDULING_HEALTH_WIDGET_CLASS,
    {
      Title: 'Scheduling Health',
      Description: 'Scheduled job health score, active jobs, lock alerts, and recent executions.',
      Icon: 'fa-solid fa-calendar-check',
      SupportedSurfaces: ['home', 'dashboard', 'tray'],
      DefaultSizeClass: 'md',
      DefaultColSpan: 6, // Half-width card pairing cleanly on Home and Dashboard grids
      DefaultRowSpan: 2, // Fits KPI tiles plus up to 5 recent scheduled job runs
      Properties: [
        {
          name: 'maxRuns',
          type: 'number',
          required: false,
          defaultValue: DEFAULT_MAX_RECENT_RUNS,
          description: 'Maximum number of recent job runs displayed.',
        },
      ],
      SettingsSchema: {
        type: 'object',
        title: 'Scheduling Health Settings',
        properties: {
          maxRuns: {
            type: 'number',
            title: 'Maximum recent runs shown',
            default: DEFAULT_MAX_RECENT_RUNS,
          },
        },
        additionalProperties: false,
      },
    },
  );

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Input() MaxRuns: number = DEFAULT_MAX_RECENT_RUNS;
  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

  public HealthScore = 100;
  public ActiveJobCount = 0;
  public LockedJobCount = 0;
  public FailureCount = 0;
  public RecentRuns: SchedulingHealthRunItem[] = [];

  private readonly navigationService = inject(NavigationService, { optional: true });

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  public get HealthTone(): 'success' | 'warning' | 'error' {
    if (this.HealthScore >= HEALTH_GOOD_THRESHOLD) return 'success';
    if (this.HealthScore >= HEALTH_WARNING_THRESHOLD) return 'warning';
    return 'error';
  }

  public get EffectiveMaxRuns(): number {
    const settingVal = this.WidgetHostProps?.userSettings?.['maxRuns'];
    if (typeof settingVal === 'number' && Number.isInteger(settingVal) && settingVal >= 1) {
      return settingVal;
    }
    const panelProps = this.Panel?.config?.['props'];
    if (panelProps && typeof panelProps === 'object' && !Array.isArray(panelProps)) {
      const configured = (panelProps as Record<string, JsonObject | string | number | boolean | null>)['maxRuns'];
      if (typeof configured === 'number' && Number.isInteger(configured) && configured >= 1) {
        return configured;
      }
    }
    return this.MaxRuns;
  }

  protected override initialize(): void {
    queueMicrotask(() => {
      void this.loadContent();
    });
  }

  public async loadContent(): Promise<void> {
    this.ErrorMessage = null;
    const provider = this.ProviderToUse;
    if (!provider || typeof provider.EntityByName !== 'function') {
      this.resetHealth();
      return;
    }

    if (!provider.EntityByName('MJ: Scheduled Jobs')) {
      this.resetHealth();
      return;
    }

    this.IsLoading = true;
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(provider);
      const hasRuns = Boolean(provider.EntityByName('MJ: Scheduled Job Runs'));
      const queries = [
        {
          EntityName: 'MJ: Scheduled Jobs',
          Fields: ['ID', 'Name', 'Status', 'LockToken'],
          ResultType: 'simple' as const,
        },
        ...(hasRuns
          ? [
              {
                EntityName: 'MJ: Scheduled Job Runs',
                Fields: ['ID', 'ScheduledJobID', 'ScheduledJob', 'Status', 'Success', 'StartedAt'],
                OrderBy: 'StartedAt DESC',
                MaxRows: RUN_SAMPLE_LIMIT,
                ResultType: 'simple' as const,
              },
            ]
          : []),
      ];

      const results = await rv.RunViews(queries);
      const jobs = results[0]?.Success ? (results[0].Results as ScheduledJobSummaryRow[]) : [];
      const runs = hasRuns && results[1]?.Success ? (results[1].Results as ScheduledJobRunSummaryRow[]) : [];

      this.ActiveJobCount = jobs.filter(j => j.Status === 'Active').length;
      this.LockedJobCount = jobs.filter(j => j.LockToken != null).length;
      this.FailureCount = runs.filter(r => r.Success === false && r.Status !== 'Running').length;

      const rawScore = 100 - this.FailureCount * FAILURE_SCORE_PENALTY - this.LockedJobCount * LOCK_SCORE_PENALTY;
      this.HealthScore = Math.max(0, Math.min(100, rawScore));
      this.RecentRuns = runs.slice(0, this.EffectiveMaxRuns).map(toRunItem);
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Unable to load scheduling health.';
      this.resetHealth();
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public OnOpenRun(item: SchedulingHealthRunItem): void {
    if (this.Panel && this.NavigationRequested.observers.length > 0) {
      this.RequestOpenEntityRecord('MJ: Scheduled Job Runs', item.ID, 'view');
      return;
    }
    if (this.WidgetHostProps?.onOpenRecord) {
      void this.WidgetHostProps.onOpenRecord({
        entityName: 'MJ: Scheduled Job Runs',
        primaryKey: [{ fieldName: 'ID', value: item.ID }],
        openMode: 'default',
      });
      return;
    }
    if (this.navigationService) {
      this.navigationService.OpenEntityRecord('MJ: Scheduled Job Runs', CompositeKey.FromID(item.ID));
    }
  }

  private resetHealth(): void {
    this.HealthScore = 100;
    this.ActiveJobCount = 0;
    this.LockedJobCount = 0;
    this.FailureCount = 0;
    this.RecentRuns = [];
    this.cdr.markForCheck();
  }
}

function toRunItem(row: ScheduledJobRunSummaryRow): SchedulingHealthRunItem {
  const status = row.Status ?? 'Unknown';
  return {
    ID: row.ID,
    JobName: row.ScheduledJob?.trim() || 'Scheduled Job',
    Status: status,
    Tone: resolveRunTone(status),
  };
}

function resolveRunTone(status: string): 'success' | 'warning' | 'error' | 'info' | 'neutral' {
  switch (status) {
    case 'Completed':
      return 'success';
    case 'Running':
      return 'info';
    case 'Failed':
      return 'error';
    case 'Cancelled':
    case 'Timeout':
      return 'warning';
    default:
      return 'neutral';
  }
}

/**
 * Tree-shaking retention helper so `@RegisterClass(BaseDashboardPart, 'SchedulingHealthWidget')`
 * remains active in production ESBuild bundles.
 */
export function LoadSchedulingHealthWidget(): void {
  void SchedulingHealthWidgetComponent;
}
