import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, Output, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { BaseDashboardPart, BuildWidgetDiscoveryFromCompiledClass, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { Subscription } from 'rxjs';
import { INTEGRATION_KPI_SUMMARY_WIDGET_CLASS } from '../integration-constants';
import { IntegrationDataService } from '../services/integration-data.service';
import { IntegrationOverviewDataService, IntegrationOverviewSnapshot } from '../services/integration-overview-data.service';

/**
 * Compiled BaseDashboardPart widget displaying 5 integration KPI tiles:
 * Active Connections, Records Synced, Windowed Success Rate, Running/Queued, and Avg Duration.
 */
@RegisterClass(BaseDashboardPart, 'IntegrationKpiSummaryWidget')
@Component({
  standalone: true,
  selector: 'mj-integration-kpi-summary-widget',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (IsLoading && !Snapshot) {
      <div class="kpi-loading">Loading sync metrics...</div>
    } @else if (ErrorMessage) {
      <div class="kpi-error" role="alert">
        <i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>
        <span>{{ ErrorMessage }}</span>
      </div>
    } @else if (Snapshot) {
      <div class="kpi-grid">
        <button type="button" class="kpi-tile" (click)="OpenTab('Integrations')">
          <div class="kpi-meta">
            <span class="kpi-label">Active Connections</span>
            <span class="kpi-value">{{ Snapshot.KPIs.ActiveConnections }} <span class="kpi-denom">/ {{ Snapshot.KPIs.TotalConnections }}</span></span>
            <span class="kpi-sub">{{ Snapshot.KPIs.ActiveEntityMaps }} active entity maps</span>
          </div>
          <i class="fa-solid fa-plug-circle-check kpi-icon kpi-icon--accent" aria-hidden="true"></i>
        </button>

        <button type="button" class="kpi-tile" (click)="OpenTab('Activity')">
          <div class="kpi-meta">
            <span class="kpi-label">Records Synced ({{ Snapshot.WindowDays }}d)</span>
            <span class="kpi-value">{{ FormatNumber(Snapshot.KPIs.RecordsSyncedWindow) }}</span>
            <span class="kpi-sub">{{ FormatNumber(Snapshot.KPIs.RecordsSyncedToday) }} today</span>
          </div>
          <i class="fa-solid fa-database kpi-icon kpi-icon--brand" aria-hidden="true"></i>
        </button>

        <button type="button" class="kpi-tile" (click)="OpenTab('Activity', { view: 'telemetry' })">
          <div class="kpi-meta">
            <span class="kpi-label">Success Rate ({{ Snapshot.WindowDays }}d)</span>
            <span class="kpi-value">{{ Snapshot.KPIs.SuccessRatePct }}%</span>
            <span class="kpi-sub">{{ Snapshot.KPIs.WindowFailedCount }} failed of {{ Snapshot.KPIs.WindowRunCount }} runs</span>
          </div>
          <div class="kpi-donut" [style.background]="DonutBackground">
            <div class="kpi-donut__inner">{{ RoundedRate }}%</div>
          </div>
        </button>

        <button type="button" class="kpi-tile" (click)="OpenTab('Activity')">
          <div class="kpi-meta">
            <span class="kpi-label">Running / Queued</span>
            <span class="kpi-value">
              {{ Snapshot.KPIs.RunningCount }}
              @if (Snapshot.KPIs.QueuedCount > 0) {
                <span class="kpi-queued">&middot; {{ Snapshot.KPIs.QueuedCount }} queued</span>
              }
            </span>
            <span class="kpi-sub">{{ Snapshot.KPIs.RunningCount > 0 ? 'Syncs in flight' : 'All pipelines idle' }}</span>
          </div>
          <span class="kpi-dot" [class.kpi-dot--live]="Snapshot.KPIs.RunningCount > 0"></span>
        </button>

        <button type="button" class="kpi-tile" (click)="OpenTab('Activity', { view: 'telemetry' })">
          <div class="kpi-meta">
            <span class="kpi-label">Avg Sync Duration</span>
            <span class="kpi-value">{{ FormatDuration(Snapshot.KPIs.AverageDurationMs) }}</span>
            <span class="kpi-sub">Completed runs ({{ Snapshot.WindowDays }}d)</span>
          </div>
          <i class="fa-solid fa-stopwatch kpi-icon kpi-icon--violet" aria-hidden="true"></i>
        </button>
      </div>
    }
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 12px;
    }
    .kpi-tile {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 14px;
      border-radius: var(--mj-radius-md, 8px);
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      text-align: left;
      cursor: pointer;
      transition: border-color 150ms ease, background-color 150ms ease;
    }
    .kpi-tile:hover {
      border-color: var(--mj-brand-primary);
      background: var(--mj-bg-surface);
    }
    .kpi-meta {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .kpi-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--mj-text-muted);
    }
    .kpi-value {
      font-size: 21px;
      font-weight: 700;
      line-height: 1.2;
      margin-top: 3px;
      color: var(--mj-text-primary);
    }
    .kpi-denom {
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-text-muted);
    }
    .kpi-queued {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-status-warning-text);
    }
    .kpi-sub {
      font-size: 11.5px;
      color: var(--mj-text-muted);
      margin-top: 2px;
    }
    .kpi-icon { font-size: 20px; flex-shrink: 0; }
    .kpi-icon--accent { color: var(--mj-brand-primary); }
    .kpi-icon--brand { color: var(--mj-status-info, var(--mj-brand-primary)); }
    .kpi-icon--violet { color: var(--mj-color-violet-500, #8b5cf6); }
    .kpi-donut {
      width: 44px;
      height: 44px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .kpi-donut__inner {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: var(--mj-bg-surface);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 10.5px;
      font-weight: 700;
    }
    .kpi-dot {
      width: 11px;
      height: 11px;
      border-radius: 50%;
      background: var(--mj-border-strong);
      flex-shrink: 0;
    }
    .kpi-dot--live {
      background: var(--mj-status-info, var(--mj-brand-primary));
      box-shadow: 0 0 0 4px var(--mj-status-info-bg);
    }
    .kpi-loading, .kpi-error {
      padding: 14px;
      font-size: 13px;
      color: var(--mj-text-muted);
    }
    .kpi-error {
      color: var(--mj-status-error-text);
      background: var(--mj-status-error-bg);
      border-radius: 6px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    @media (max-width: 1180px) {
      .kpi-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    }
    @media (max-width: 680px) {
      .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
  `]
})
export class IntegrationKpiSummaryWidgetComponent extends BaseDashboardPart implements OnDestroy {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    INTEGRATION_KPI_SUMMARY_WIDGET_CLASS,
    {
      Title: 'Sync KPI Summary',
      Description: 'Active connections, windowed records synced, sync success rate, in-flight runs, and average duration.',
      Icon: 'fa-solid fa-gauge-high',
      SupportedSurfaces: ['home', 'dashboard'],
      DefaultSizeClass: 'wide',
      DefaultColSpan: 12,
      DefaultRowSpan: 1,
    }
  );

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

  public Snapshot: IntegrationOverviewSnapshot | null = null;
  private readonly overviewService = inject(IntegrationOverviewDataService);
  private readonly dataService = inject(IntegrationDataService);
  private readonly subs = new Subscription();

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  public get RoundedRate(): number {
    return Math.round(this.Snapshot?.KPIs.SuccessRatePct ?? 100);
  }

  public get DonutBackground(): string {
    const rate = this.Snapshot?.KPIs.SuccessRatePct ?? 100;
    const tone = rate >= 95 ? 'var(--mj-status-success)' : rate >= 80 ? 'var(--mj-status-warning)' : 'var(--mj-status-error)';
    return `conic-gradient(${tone} 0% ${rate}%, var(--mj-border-default) ${rate}% 100%)`;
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

  public OpenTab(navItemName: string, queryParams?: Record<string, string>): void {
    this.RequestOpenNavItem(navItemName, 'Integrations', queryParams);
  }

  public FormatNumber(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
    return n.toLocaleString();
  }

  public FormatDuration(ms: number | null): string {
    return this.dataService.FormatDuration(ms);
  }

  public override ngOnDestroy(): void {
    this.subs.unsubscribe();
    super.ngOnDestroy();
  }
}

export function LoadIntegrationKpiSummaryWidget(): void {
  void IntegrationKpiSummaryWidgetComponent;
}
