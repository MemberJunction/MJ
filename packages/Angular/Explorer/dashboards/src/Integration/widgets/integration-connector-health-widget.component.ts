import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, Output, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { BaseDashboardPart, BuildWidgetDiscoveryFromCompiledClass, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { UserCanViewConnectorAnalytics } from '@memberjunction/ng-integration-analytics';
import { Subscription } from 'rxjs';
import { INTEGRATION_CONNECTOR_HEALTH_WIDGET_CLASS } from '../integration-constants';
import { IntegrationOverviewDataService, IntegrationOverviewSnapshot } from '../services/integration-overview-data.service';

/**
 * Compiled BaseDashboardPart widget displaying aggregated HTTP calls, P95 latency,
 * 429 rate-limit hits, and top failure cause from CompanyIntegrationRun.AnalyticsJSON.
 */
@RegisterClass(BaseDashboardPart, 'IntegrationConnectorHealthWidget')
@Component({
  standalone: true,
  selector: 'mj-integration-connector-health-widget',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!HasTelemetryAccess) {
      <div class="http-empty">Connector telemetry requires the Diagnostics: Run Sessions authorization.</div>
    } @else if (IsLoading && !Snapshot) {
      <div class="http-empty">Loading connector telemetry...</div>
    } @else if (ErrorMessage) {
      <div class="http-error" role="alert">{{ ErrorMessage }}</div>
    } @else if (!Snapshot || Snapshot.HttpSummary.TotalRunsWithAnalytics === 0) {
      <div class="http-empty">No connector HTTP telemetry recorded in this window yet.</div>
    } @else {
      <div class="http-grid">
        <div class="http-tile">
          <span class="http-label">HTTP Calls ({{ Snapshot.WindowDays }}d)</span>
          <strong class="http-val">{{ Snapshot.HttpSummary.TotalHttpCalls.toLocaleString() }}</strong>
          <span class="http-sub">{{ Snapshot.HttpSummary.TotalRunsWithAnalytics }} instrumented runs</span>
        </div>
        <div class="http-tile">
          <span class="http-label">Peak P95 Latency</span>
          <strong class="http-val">{{ Snapshot.HttpSummary.MaxP95Ms != null ? Snapshot.HttpSummary.MaxP95Ms + 'ms' : '--' }}</strong>
          <span class="http-sub">Across active connectors</span>
        </div>
        <div class="http-tile">
          <span class="http-label">429 Rate Limits</span>
          <strong class="http-val" [class.is-warn]="Snapshot.HttpSummary.RateLimitHits > 0">{{ Snapshot.HttpSummary.RateLimitHits }}</strong>
          <span class="http-sub">Auto-retried by connector</span>
        </div>
      </div>
      <div class="http-footer">
        <span>
          Top Failure Cause:
          <strong>{{ Snapshot.HttpSummary.TopFailureCause ?? 'None' }}</strong>
        </span>
        <button type="button" class="http-link" (click)="OpenAnalytics()">
          Open Connector Telemetry <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>
        </button>
      </div>
    }
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .http-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }
    .http-tile {
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      display: flex;
      flex-direction: column;
    }
    .http-label { font-size: 11px; color: var(--mj-text-muted); font-weight: 600; }
    .http-val { font-size: 19px; color: var(--mj-text-primary); margin-top: 3px; }
    .http-val.is-warn { color: var(--mj-status-warning-text); }
    .http-sub { font-size: 11px; color: var(--mj-text-muted); margin-top: 2px; }
    .http-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 12px;
      font-size: 12px;
      color: var(--mj-text-secondary);
    }
    .http-link {
      border: none;
      background: transparent;
      color: var(--mj-brand-primary);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .http-empty, .http-error { padding: 14px; font-size: 13px; color: var(--mj-text-muted); text-align: center; }
    .http-error { color: var(--mj-status-error-text); background: var(--mj-status-error-bg); border-radius: 6px; text-align: left; }
    @media (max-width: 600px) {
      .http-grid { grid-template-columns: 1fr; }
    }
  `]
})
export class IntegrationConnectorHealthWidgetComponent extends BaseDashboardPart implements OnDestroy {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    INTEGRATION_CONNECTOR_HEALTH_WIDGET_CLASS,
    {
      Title: 'Connector HTTP & Rate Limits',
      Description: 'HTTP volume, P95 latency, 429 rate-limit hits, and top failure cause from run analytics.',
      Icon: 'fa-solid fa-wave-square',
      SupportedSurfaces: ['home', 'dashboard'],
      DefaultSizeClass: 'md',
      DefaultColSpan: 6,
      DefaultRowSpan: 2,
    }
  );

  @Input() WidgetHostProps: WidgetHostProps | null = null;
  @Input() UserStateScope: string | null = null;
  @Output() UserSettingsChanged = new EventEmitter<JsonObject>();

  public Snapshot: IntegrationOverviewSnapshot | null = null;
  public HasTelemetryAccess = false;
  private readonly overviewService = inject(IntegrationOverviewDataService);
  private readonly subs = new Subscription();

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  protected override initialize(): void {
    this.HasTelemetryAccess = UserCanViewConnectorAnalytics(this.ProviderToUse);
    if (!this.HasTelemetryAccess) {
      this.IsLoading = false;
      this.cdr.markForCheck();
      return;
    }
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

  public OpenAnalytics(): void {
    this.RequestOpenNavItem('Activity', 'Integrations', { view: 'telemetry' });
  }

  public override ngOnDestroy(): void {
    this.subs.unsubscribe();
    super.ngOnDestroy();
  }
}

export function LoadIntegrationConnectorHealthWidget(): void {
  void IntegrationConnectorHealthWidgetComponent;
}
