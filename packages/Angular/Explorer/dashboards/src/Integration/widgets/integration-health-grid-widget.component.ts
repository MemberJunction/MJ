import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, Output, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { BaseDashboardPart, BuildWidgetDiscoveryFromCompiledClass, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { Subscription } from 'rxjs';
import { INTEGRATION_HEALTH_GRID_WIDGET_CLASS } from '../integration-constants';
import { IntegrationDataService, IntegrationSummary, IsImageIcon, ResolveIntegrationIcon } from '../services/integration-data.service';
import { DetectIntegrationErrorCode, ExtractErrorMessage, IntegrationFeedbackService } from '../services/integration-feedback.service';
import { IntegrationOverviewDataService, IntegrationOverviewSnapshot } from '../services/integration-overview-data.service';

/**
 * Compiled BaseDashboardPart widget listing every integration connection with
 * InstanceCode, StorageMode, 5-run sparkline, click-to-open navigation, and Sync trigger.
 */
@RegisterClass(BaseDashboardPart, 'IntegrationHealthGridWidget')
@Component({
  standalone: true,
  selector: 'mj-integration-health-grid-widget',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (IsLoading && !Snapshot) {
      <div class="health-empty">Loading connections...</div>
    } @else if (ErrorMessage) {
      <div class="health-error" role="alert">
        <i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>
        <span>{{ ErrorMessage }}</span>
      </div>
    } @else if (!Snapshot || Snapshot.Summaries.length === 0) {
      <div class="health-empty">
        <p>No integrations configured yet.</p>
        <button type="button" class="health-btn health-btn--primary" (click)="OpenIntegrations()">
          <i class="fa-solid fa-plus" aria-hidden="true"></i> Open Integrations
        </button>
      </div>
    } @else {
      <div class="health-list">
        @for (summary of Snapshot.Summaries; track summary.Integration.ID) {
          <div class="health-row" (click)="OpenConnection(summary.Integration.ID)">
            <div class="health-identity">
              <div class="health-icon">
                @if (IsImage(summary.Icon)) {
                  <img [src]="summary.Icon" [alt]="summary.Integration.Name" />
                } @else {
                  <i [class]="GetIcon(summary)" aria-hidden="true"></i>
                }
              </div>
              <div class="health-info">
                <div class="health-name-row">
                  <strong class="health-name">{{ summary.Integration.Name }}</strong>
                  @if (GetInstanceCode(summary)) {
                    <span class="health-chip health-chip--mono">{{ GetInstanceCode(summary) }}</span>
                  }
                  @if (GetStorageMode(summary) === 'Per Instance') {
                    <span class="health-chip health-chip--violet">Per Instance</span>
                  }
                </div>
                <div class="health-sub">
                  {{ GetMapCountsLabel(summary.Integration.ID) }} &middot; {{ summary.RelativeTime }}
                </div>
              </div>
            </div>

            <span class="health-status" [class]="'health-status health-status--' + summary.StatusColor">
              <span class="health-status__dot"></span>
              {{ GetStatusLabel(summary) }}
            </span>

            <div class="health-stats">
              <strong>{{ (summary.LatestRun?.TotalRecords ?? 0).toLocaleString() }}</strong>
              <span>{{ FormatDuration(summary.DurationMs) }}</span>
            </div>

            <div class="health-spark" title="Recent runs (newest on left)">
              @for (run of summary.RecentRuns; track run.ID) {
                <span class="spark-dot" [class]="'spark-dot spark-dot--' + GetRunDotClass(run.Status)" [title]="run.Status + ' · ' + run.TotalRecords + ' recs'"></span>
              }
            </div>

            <button
              type="button"
              class="health-btn"
              [disabled]="!summary.Integration.IsActive || SyncingId === summary.Integration.ID"
              (click)="RunQuickSync(summary, $event)">
              <i class="fa-solid fa-arrows-rotate" [class.fa-spin]="SyncingId === summary.Integration.ID" aria-hidden="true"></i>
              Sync
            </button>
          </div>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .health-list { display: flex; flex-direction: column; gap: 8px; }
    .health-row {
      display: grid;
      grid-template-columns: minmax(180px, 1.8fr) auto auto auto auto;
      align-items: center;
      gap: 12px;
      padding: 10px 12px;
      border-radius: var(--mj-radius-md, 8px);
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      cursor: pointer;
      transition: border-color 150ms ease, background-color 150ms ease;
    }
    .health-row:hover {
      border-color: var(--mj-brand-primary);
      background: var(--mj-bg-surface);
    }
    .health-identity {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .health-icon {
      width: 34px;
      height: 34px;
      border-radius: 8px;
      background: var(--mj-brand-soft, var(--mj-status-info-bg));
      color: var(--mj-brand-primary);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      flex-shrink: 0;
      overflow: hidden;
    }
    .health-icon img { width: 22px; height: 22px; object-fit: contain; }
    .health-info { min-width: 0; }
    .health-name-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .health-name { font-size: 13px; color: var(--mj-text-primary); }
    .health-sub { font-size: 11.5px; color: var(--mj-text-muted); margin-top: 2px; }
    .health-chip {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
    }
    .health-chip--mono { font-family: var(--mj-font-family-mono, monospace); }
    .health-chip--violet { background: color-mix(in srgb, var(--mj-color-violet-500, #8b5cf6) 14%, transparent); color: var(--mj-color-violet-500, #7c3aed); }
    .health-status {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
    }
    .health-status__dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
    .health-status--green { background: var(--mj-status-success-bg); color: var(--mj-status-success-text); }
    .health-status--amber { background: var(--mj-status-warning-bg); color: var(--mj-status-warning-text); }
    .health-status--red { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); }
    .health-status--gray { background: var(--mj-bg-surface-sunken); color: var(--mj-text-muted); }
    .health-stats {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      font-size: 12px;
      color: var(--mj-text-primary);
    }
    .health-stats span { font-size: 11px; color: var(--mj-text-muted); }
    .health-spark { display: inline-flex; align-items: center; gap: 4px; }
    .spark-dot { width: 8px; height: 8px; border-radius: 50%; }
    .spark-dot--green { background: var(--mj-status-success); }
    .spark-dot--red { background: var(--mj-status-error); }
    .spark-dot--amber { background: var(--mj-status-warning); }
    .spark-dot--gray { background: var(--mj-text-muted); }
    .health-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 500;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      cursor: pointer;
    }
    .health-btn:hover:not(:disabled) { border-color: var(--mj-brand-primary); color: var(--mj-brand-primary); }
    .health-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .health-btn--primary {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary, #fff);
    }
    .health-empty, .health-error { padding: 16px; text-align: center; font-size: 13px; color: var(--mj-text-muted); }
    .health-error { color: var(--mj-status-error-text); background: var(--mj-status-error-bg); border-radius: 6px; text-align: left; }
    @media (max-width: 720px) {
      .health-row { grid-template-columns: 1fr auto; }
      .health-stats, .health-spark, .health-status { display: none; }
    }
  `]
})
export class IntegrationHealthGridWidgetComponent extends BaseDashboardPart implements OnDestroy {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    INTEGRATION_HEALTH_GRID_WIDGET_CLASS,
    {
      Title: 'Connection Health',
      Description: 'Status, multi-instance storage badges, 5-run sparklines, and quick sync triggers per connection.',
      Icon: 'fa-solid fa-plug-circle-check',
      SupportedSurfaces: ['home', 'dashboard'],
      DefaultSizeClass: 'lg',
      DefaultColSpan: 8,
      DefaultRowSpan: 2,
    }
  );

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

  public Snapshot: IntegrationOverviewSnapshot | null = null;
  public SyncingId: string | null = null;

  private readonly overviewService = inject(IntegrationOverviewDataService);
  private readonly dataService = inject(IntegrationDataService);
  private readonly feedback = inject(IntegrationFeedbackService);
  private readonly subs = new Subscription();

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  protected override initialize(): void {
    this.subs.add(
      this.overviewService.Snapshot$.subscribe(snap => {
        this.Snapshot = snap;
        if (snap) {
          this.IsLoading = false;
          this.ErrorMessage = null;
        }
        this.cdr.markForCheck();
      })
    );
    this.subs.add(
      this.overviewService.Error$.subscribe(err => {
        if (err) {
          this.ErrorMessage = err;
          this.IsLoading = false;
          this.cdr.markForCheck();
        }
      })
    );
    queueMicrotask(() => void this.loadContent());
  }

  public override async loadContent(): Promise<void> {
    this.setLoading(true);
    const snap = await this.overviewService.LoadSnapshot(this.overviewService.WindowDays$.value, this.RunViewToUse);
    if (snap) {
      this.Snapshot = snap;
      this.IsLoading = false;
      this.ErrorMessage = null;
      this.emitDataChanged(snap);
    } else if (this.overviewService.Error$.value) {
      this.setError(this.overviewService.Error$.value);
    }
    this.cdr.markForCheck();
  }

  public IsImage(icon: string | null): boolean {
    return IsImageIcon(icon);
  }

  public GetIcon(summary: IntegrationSummary): string {
    return ResolveIntegrationIcon(summary.Integration.Name, summary.Icon);
  }

  public GetInstanceCode(summary: IntegrationSummary): string | null {
    return (summary.Integration.Get('InstanceCode') as string | null) ?? null;
  }

  public GetStorageMode(summary: IntegrationSummary): string {
    return (summary.Integration.Get('StorageMode') as string | null) ?? 'Shared';
  }

  public GetMapCountsLabel(ciId: string): string {
    const entry = this.Snapshot?.EntityMapCounts.get(ciId.toLowerCase());
    if (!entry) return '0 maps';
    return `${entry.Active}/${entry.Total} active maps`;
  }

  public GetStatusLabel(summary: IntegrationSummary): string {
    if (!summary.Integration.IsActive) return 'Paused';
    const st = summary.LatestRun?.Status;
    if (st === 'In Progress') return 'Syncing';
    if (st === 'Queued') return 'Queued';
    if (st === 'Pending') return 'Pending';
    if (st === 'Failed') return 'Error';
    if (st === 'Cancelled') return 'Cancelled';
    if (summary.StatusColor === 'green') return 'Healthy';
    if (summary.StatusColor === 'amber') return 'Stale';
    return 'Idle';
  }

  public GetRunDotClass(status: string): string {
    if (status === 'Success') return 'green';
    if (status === 'Failed') return 'red';
    if (status === 'Cancelled') return 'gray';
    return 'amber';
  }

  public FormatDuration(ms: number | null): string {
    return this.dataService.FormatDuration(ms);
  }

  public OpenIntegrations(): void {
    this.RequestOpenNavItem('Integrations');
  }

  public OpenConnection(companyIntegrationID: string): void {
    this.RequestOpenNavItem('Integrations', 'Integrations', { integration: companyIntegrationID });
  }

  public async RunQuickSync(summary: IntegrationSummary, event: Event): Promise<void> {
    event.stopPropagation();
    if (!summary.Integration.IsActive || this.SyncingId) return;
    this.SyncingId = summary.Integration.ID;
    this.cdr.markForCheck();
    try {
      const res = await this.dataService.StartSyncWithDirection(summary.Integration.ID, false, 'Pull');
      if (res.Success) {
        this.feedback.ShowSuccess(`Sync Started (${summary.Integration.Name})`, res.Message || 'Incremental pull sync started.');
        await this.overviewService.LoadSnapshot(this.overviewService.WindowDays$.value, this.RunViewToUse, true);
      } else {
        this.feedback.ShowError(`Sync Failed (${summary.Integration.Name})`, res.Message || 'Server rejected sync start.', {
          ErrorCode: DetectIntegrationErrorCode(res.Message || '')
        });
      }
    } catch (err) {
      const msg = ExtractErrorMessage(err, 'Failed to start sync.');
      this.feedback.ShowError(`Sync Failed (${summary.Integration.Name})`, msg, {
        ErrorCode: DetectIntegrationErrorCode(msg)
      });
    } finally {
      this.SyncingId = null;
      this.cdr.markForCheck();
    }
  }

  public override ngOnDestroy(): void {
    this.subs.unsubscribe();
    super.ngOnDestroy();
  }
}

export function LoadIntegrationHealthGridWidget(): void {
  void IntegrationHealthGridWidgetComponent;
}
