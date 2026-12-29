import { describe, it, expect, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { RenderComponentFixture, CreateFakeProvider, Query, QueryAll } from '@memberjunction/ng-test-utils';
import {
  IntegrationOverviewDataService,
  IntegrationOverviewSnapshot,
  OverviewWindowDays,
} from '../services/integration-overview-data.service';
import { IntegrationConnectorHealthWidgetComponent } from './integration-connector-health-widget.component';
import { IntegrationDriftAlertsWidgetComponent } from './integration-drift-alerts-widget.component';

function makeSnapshot(): IntegrationOverviewSnapshot {
  return {
    WindowDays: 7,
    LoadedAt: Date.now(),
    HasTelemetryAccess: true,
    KPIs: {
      ActiveConnections: 1,
      TotalConnections: 1,
      ActiveEntityMaps: 1,
      TotalEntityMaps: 1,
      RecordsSyncedWindow: 100,
      RecordsSyncedToday: 100,
      SuccessRatePct: 100,
      WindowRunCount: 2,
      WindowFailedCount: 1,
      RunningCount: 0,
      QueuedCount: 0,
      AverageDurationMs: 1000,
    },
    Summaries: [],
    EntityMapCounts: new Map(),
    DailyCounts: [],
    RecentActivity: [],
    Schedules: [],
    ActiveRuns: [],
    DriftAlerts: [
      {
        CompanyIntegrationID: 'C1000000-0000-4000-8000-000000000001',
        ConnectionName: 'HubSpot CRM',
        Kind: 'drift',
        Title: 'Schema drift detected on HubSpot CRM',
        Subtitle: '3 drifted fields',
        Count: 3,
      },
      {
        CompanyIntegrationID: 'C1000000-0000-4000-8000-000000000002',
        ConnectionName: 'Stripe Billing',
        Kind: 'error',
        Title: 'Latest sync failed on Stripe Billing',
        Subtitle: 'HTTP 401 unauthorized',
        Count: 1,
      },
    ],
    HttpSummary: {
      TotalRunsWithAnalytics: 4,
      TotalHttpCalls: 120,
      RateLimitHits: 2,
      MaxP95Ms: 650,
      TopFailureCause: 'vendor',
    },
  };
}

function makeFakeOverviewService(snap: IntegrationOverviewSnapshot) {
  return {
    WindowDays$: new BehaviorSubject<OverviewWindowDays>(7),
    Snapshot$: new BehaviorSubject<IntegrationOverviewSnapshot | null>(snap),
    IsLoading$: new BehaviorSubject<boolean>(false),
    Error$: new BehaviorSubject<string | null>(null),
    LoadSnapshot: vi.fn(async () => snap),
  };
}

describe('Overview telemetry widgets — access gating (DOM)', () => {
  it('IntegrationConnectorHealthWidget hides HTTP metrics and does not load snapshot when user lacks telemetry access', () => {
    const overviewService = makeFakeOverviewService(makeSnapshot());
    const restrictedProvider = CreateFakeProvider({ currentUser: { Type: 'User' } });

    const fixture = RenderComponentFixture(IntegrationConnectorHealthWidgetComponent, {
      imports: [IntegrationConnectorHealthWidgetComponent],
      providers: [{ provide: IntegrationOverviewDataService, useValue: overviewService }],
      setup: instance => {
        instance.Provider = restrictedProvider;
      },
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.HasTelemetryAccess).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Diagnostics: Run Sessions');
    expect(Query(fixture, '.http-grid')).toBeNull();
    expect(overviewService.LoadSnapshot).not.toHaveBeenCalled();
  });

  it('IntegrationConnectorHealthWidget renders HTTP metrics for Owner users', () => {
    const overviewService = makeFakeOverviewService(makeSnapshot());
    const ownerProvider = CreateFakeProvider({ currentUser: { Type: 'Owner' } });

    const fixture = RenderComponentFixture(IntegrationConnectorHealthWidgetComponent, {
      imports: [IntegrationConnectorHealthWidgetComponent],
      providers: [{ provide: IntegrationOverviewDataService, useValue: overviewService }],
      setup: instance => {
        instance.Provider = ownerProvider;
      },
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.HasTelemetryAccess).toBe(true);
    expect(Query(fixture, '.http-grid')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('650ms');
  });

  it('IntegrationDriftAlertsWidget hides drift alerts for users without telemetry access while still showing sync errors', () => {
    const overviewService = makeFakeOverviewService(makeSnapshot());
    const restrictedProvider = CreateFakeProvider({ currentUser: { Type: 'User' } });

    const fixture = RenderComponentFixture(IntegrationDriftAlertsWidgetComponent, {
      imports: [IntegrationDriftAlertsWidgetComponent],
      providers: [{ provide: IntegrationOverviewDataService, useValue: overviewService }],
      setup: instance => {
        instance.Provider = restrictedProvider;
      },
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.HasTelemetryAccess).toBe(false);
    const rows = QueryAll(fixture, '.drift-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Latest sync failed on Stripe Billing');
    expect(fixture.nativeElement.textContent).not.toContain('Schema drift detected');
  });

  it('IntegrationDriftAlertsWidget shows both drift and error alerts for Owner users', () => {
    const overviewService = makeFakeOverviewService(makeSnapshot());
    const ownerProvider = CreateFakeProvider({ currentUser: { Type: 'Owner' } });

    const fixture = RenderComponentFixture(IntegrationDriftAlertsWidgetComponent, {
      imports: [IntegrationDriftAlertsWidgetComponent],
      providers: [{ provide: IntegrationOverviewDataService, useValue: overviewService }],
      setup: instance => {
        instance.Provider = ownerProvider;
      },
    });
    fixture.detectChanges();

    expect(fixture.componentInstance.HasTelemetryAccess).toBe(true);
    expect(QueryAll(fixture, '.drift-row')).toHaveLength(2);
  });
});
