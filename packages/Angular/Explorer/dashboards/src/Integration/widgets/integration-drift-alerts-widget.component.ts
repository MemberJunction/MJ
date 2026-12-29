import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, Output, inject } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import type { JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { BaseDashboardPart, BuildWidgetDiscoveryFromCompiledClass, WidgetDiscoveryMetadata } from '@memberjunction/ng-dashboard-viewer';
import { UserCanViewConnectorAnalytics } from '@memberjunction/ng-integration-analytics';
import { Subscription } from 'rxjs';
import { INTEGRATION_DRIFT_ALERTS_WIDGET_CLASS } from '../integration-constants';
import {
  IntegrationOverviewDataService,
  IntegrationOverviewSnapshot,
  OverviewDriftAlertItem
} from '../services/integration-overview-data.service';

/**
 * Compiled BaseDashboardPart widget surfacing schema drift signals (undeclared fields
 * and objects from AnalyticsJSON) and recent sync failures requiring attention.
 */
@RegisterClass(BaseDashboardPart, 'IntegrationDriftAlertsWidget')
@Component({
  standalone: true,
  selector: 'mj-integration-drift-alerts-widget',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (IsLoading && !Snapshot) {
      <div class="drift-empty">Checking schema drift and alerts...</div>
    } @else if (ErrorMessage) {
      <div class="drift-error" role="alert">{{ ErrorMessage }}</div>
    } @else if (!Snapshot || VisibleAlerts.length === 0) {
      <div class="drift-clean">
        <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
        <div>
          <strong>{{ HasTelemetryAccess ? 'All schemas aligned' : 'No recent sync failures' }}</strong>
          <div>{{ HasTelemetryAccess ? 'No undeclared fields, overflow alerts, or recent failures detected.' : 'Recent sync runs completed without errors.' }}</div>
        </div>
      </div>
    } @else {
      <div class="drift-list">
        @for (alert of VisibleAlerts; track alert.CompanyIntegrationID + '-' + alert.Kind) {
          <button
            type="button"
            class="drift-row"
            [class.drift-row--error]="alert.Kind === 'error'"
            (click)="OpenAlert(alert)">
            <i class="fa-solid" [class]="alert.Kind === 'error' ? 'fa-circle-exclamation' : 'fa-wand-magic-sparkles'" aria-hidden="true"></i>
            <div class="drift-row__body">
              <strong>{{ alert.Title }}</strong>
              <span>{{ alert.Subtitle }}</span>
            </div>
            <span class="drift-row__cta">Inspect</span>
          </button>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .drift-list { display: flex; flex-direction: column; gap: 8px; }
    .drift-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 12px;
      border-radius: var(--mj-radius-md, 8px);
      border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 30%, var(--mj-border-default));
      background: var(--mj-brand-soft, var(--mj-status-info-bg));
      color: var(--mj-text-primary);
      text-align: left;
      cursor: pointer;
    }
    .drift-row--error {
      border-color: color-mix(in srgb, var(--mj-status-error) 35%, var(--mj-border-default));
      background: var(--mj-status-error-bg);
    }
    .drift-row i { font-size: 15px; color: var(--mj-brand-primary); flex-shrink: 0; }
    .drift-row--error i { color: var(--mj-status-error-text); }
    .drift-row__body { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .drift-row__body strong { font-size: 12.5px; }
    .drift-row__body span {
      font-size: 11.5px;
      color: var(--mj-text-secondary);
      margin-top: 2px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .drift-row__cta {
      font-size: 11.5px;
      font-weight: 600;
      padding: 4px 8px;
      border-radius: 6px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-primary);
      flex-shrink: 0;
    }
    .drift-clean {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 14px;
      border-radius: 8px;
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
      font-size: 12.5px;
    }
    .drift-clean i { font-size: 18px; }
    .drift-empty, .drift-error { padding: 14px; font-size: 13px; color: var(--mj-text-muted); }
    .drift-error { color: var(--mj-status-error-text); background: var(--mj-status-error-bg); border-radius: 6px; }
  `]
})
export class IntegrationDriftAlertsWidgetComponent extends BaseDashboardPart implements OnDestroy {
  public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
    INTEGRATION_DRIFT_ALERTS_WIDGET_CLASS,
    {
      Title: 'Schema Drift & Failure Watchlist',
      Description: 'Surfaces undeclared fields/objects from run analytics and connections needing immediate attention.',
      Icon: 'fa-solid fa-triangle-exclamation',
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

  public get VisibleAlerts(): OverviewDriftAlertItem[] {
    const alerts = this.Snapshot?.DriftAlerts ?? [];
    return this.HasTelemetryAccess ? alerts : alerts.filter(a => a.Kind !== 'drift');
  }

  constructor(cdr: ChangeDetectorRef) {
    super(cdr);
  }

  protected override initialize(): void {
    this.HasTelemetryAccess = UserCanViewConnectorAnalytics(this.ProviderToUse);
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

  public OpenAlert(alert: OverviewDriftAlertItem): void {
    if (alert.Kind === 'drift') {
      this.RequestOpenNavItem('Integrations', 'Integrations', { integration: alert.CompanyIntegrationID, tab: 'schema' });
    } else {
      this.RequestOpenNavItem('Activity', 'Integrations', { integration: alert.CompanyIntegrationID });
    }
  }

  public override ngOnDestroy(): void {
    this.subs.unsubscribe();
    super.ngOnDestroy();
  }
}

export function LoadIntegrationDriftAlertsWidget(): void {
  void IntegrationDriftAlertsWidgetComponent;
}
