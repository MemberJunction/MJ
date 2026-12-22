import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import {
  ExtractOverviewAnalyticsSignals,
  IntegrationOverviewDataService,
  IntegrationOverviewSnapshot,
  OverviewWindowDays,
  RawRunWithAnalytics,
} from './integration-overview-data.service';

const CONN_HUBSPOT = 'A1000000-0000-4000-8000-000000000001';
const CONN_STRIPE = 'A1000000-0000-4000-8000-000000000002';

function makeRun(
  overrides: Partial<RawRunWithAnalytics> & { ID: string; CompanyIntegrationID: string }
): RawRunWithAnalytics {
  return {
    StartedAt: '2026-12-20T12:00:00.000Z',
    EndedAt: '2026-12-20T12:01:00.000Z',
    TotalRecords: 100,
    Status: 'Success',
    ErrorLog: null,
    Integration: 'HubSpot',
    Company: 'Acme',
    RunByUser: 'System',
    AnalyticsJSON: null,
    ...overrides,
  };
}

describe('ExtractOverviewAnalyticsSignals', () => {
  it('reads canonical engine-shaped ResponseTimeP95Ms, top-level Drift, and UndeclaredObjectCount', () => {
    const enginePayload = JSON.stringify({
      Http: {
        Calls: 42,
        StatusCodes: { '200': 40, '429': 2 },
        Retries: 2,
        RateLimitHits: 2,
        RetryAfterSeen: 1,
        AuthFailures: 0,
        ResponseTimeP50Ms: 210,
        ResponseTimeP95Ms: 900,
      },
      Objects: [
        { ObjectID: 'contacts', RecordsPulled: 100, RecordsErrored: 0 },
      ],
      FailureCause: 'vendor',
      Drift: [
        {
          ObjectID: 'obj-1',
          UndeclaredFieldNames: ['custom_a', 'custom_b', 'custom_c'],
          UndeclaredFieldCount: 3,
          MissingDeclaredFieldIDs: ['field-missing-1'],
        },
      ],
      UndeclaredObjectNames: ['custom_deals'],
      UndeclaredObjectCount: 1,
    });

    const runs: RawRunWithAnalytics[] = [
      makeRun({
        ID: 'R1000000-0000-4000-8000-000000000001',
        CompanyIntegrationID: CONN_HUBSPOT,
        Status: 'Success',
        AnalyticsJSON: enginePayload,
      }),
    ];

    const { driftAlerts, httpSummary } = ExtractOverviewAnalyticsSignals(
      runs,
      [{ ID: CONN_HUBSPOT, Name: 'HubSpot CRM' }],
      true
    );

    expect(httpSummary.TotalRunsWithAnalytics).toBe(1);
    expect(httpSummary.TotalHttpCalls).toBe(42);
    expect(httpSummary.RateLimitHits).toBe(2);
    expect(httpSummary.MaxP95Ms).toBe(900);
    expect(httpSummary.TopFailureCause).toBe('vendor');

    const driftAlert = driftAlerts.find(a => a.Kind === 'drift');
    expect(driftAlert).toBeDefined();
    expect(driftAlert?.CompanyIntegrationID).toBe(CONN_HUBSPOT);
    expect(driftAlert?.ConnectionName).toBe('HubSpot CRM');
    // 3 undeclared fields + 1 missing declared field + 1 undeclared object = 5
    expect(driftAlert?.Count).toBe(5);
    expect(driftAlert?.Subtitle).toBe('4 drifted fields · 1 undeclared object');
  });

  it('reports singular drifted field wording when only one missing declared field is present', () => {
    const payload = JSON.stringify({
      Http: { Calls: 10, RateLimitHits: 0, ResponseTimeP50Ms: 80, ResponseTimeP95Ms: 410 },
      Objects: [],
      FailureCause: null,
      Drift: [
        {
          ObjectID: 'accounts',
          UndeclaredFieldNames: [],
          UndeclaredFieldCount: 0,
          MissingDeclaredFieldIDs: ['missing-1'],
        },
      ],
      UndeclaredObjectNames: [],
      UndeclaredObjectCount: 0,
    });

    const runs: RawRunWithAnalytics[] = [
      makeRun({
        ID: 'R1000000-0000-4000-8000-000000000002',
        CompanyIntegrationID: CONN_STRIPE,
        Status: 'Success',
        AnalyticsJSON: payload,
      }),
    ];

    const { driftAlerts, httpSummary } = ExtractOverviewAnalyticsSignals(
      runs,
      [{ ID: CONN_STRIPE, Name: 'Stripe Billing' }],
      true
    );

    expect(httpSummary.MaxP95Ms).toBe(410);
    const driftAlert = driftAlerts.find(a => a.Kind === 'drift');
    expect(driftAlert?.Count).toBe(1);
    expect(driftAlert?.Subtitle).toBe('1 drifted field');
  });

  it('suppresses telemetry metrics and drift alerts when includeTelemetry is false while keeping latest-run error alerts', () => {
    const enginePayload = JSON.stringify({
      Http: { Calls: 55, RateLimitHits: 4, ResponseTimeP95Ms: 1200 },
      Objects: [],
      FailureCause: 'credential',
      Drift: [
        {
          ObjectID: 'obj-1',
          ObjectName: 'Contacts',
          UndeclaredFieldNames: ['f1'],
          UndeclaredFieldCount: 1,
          MissingDeclaredFieldCount: 0,
        },
      ],
      UndeclaredObjectNames: [],
      UndeclaredObjectCount: 0,
    });

    const runs: RawRunWithAnalytics[] = [
      makeRun({
        ID: 'R1000000-0000-4000-8000-000000000003',
        CompanyIntegrationID: CONN_HUBSPOT,
        Status: 'Failed',
        ErrorLog: 'OAuth token expired',
        AnalyticsJSON: enginePayload,
      }),
    ];

    const { driftAlerts, httpSummary } = ExtractOverviewAnalyticsSignals(
      runs,
      [{ ID: CONN_HUBSPOT, Name: 'HubSpot CRM' }],
      false
    );

    expect(httpSummary.TotalRunsWithAnalytics).toBe(0);
    expect(httpSummary.TotalHttpCalls).toBe(0);
    expect(httpSummary.RateLimitHits).toBe(0);
    expect(httpSummary.MaxP95Ms).toBeNull();
    expect(httpSummary.TopFailureCause).toBeNull();
    expect(driftAlerts.filter(a => a.Kind === 'drift')).toHaveLength(0);
    expect(driftAlerts.filter(a => a.Kind === 'error')).toHaveLength(1);
    expect(driftAlerts[0].Subtitle).toContain('OAuth token expired');
  });
});

describe('IntegrationOverviewDataService.LoadSnapshot concurrency', () => {
  function makeStubSnapshot(windowDays: OverviewWindowDays): IntegrationOverviewSnapshot {
    return {
      WindowDays: windowDays,
      LoadedAt: Date.now(),
      HasTelemetryAccess: true,
      KPIs: {
        ActiveConnections: 0,
        TotalConnections: 0,
        ActiveEntityMaps: 0,
        TotalEntityMaps: 0,
        RecordsSyncedWindow: 0,
        RecordsSyncedToday: 0,
        SuccessRatePct: 100,
        WindowRunCount: 0,
        WindowFailedCount: 0,
        RunningCount: 0,
        QueuedCount: 0,
        AverageDurationMs: null,
      },
      Summaries: [],
      EntityMapCounts: new Map(),
      DailyCounts: [],
      RecentActivity: [],
      Schedules: [],
      ActiveRuns: [],
      DriftAlerts: [],
      HttpSummary: {
        TotalRunsWithAnalytics: 0,
        TotalHttpCalls: 0,
        RateLimitHits: 0,
        MaxP95Ms: null,
        TopFailureCause: null,
      },
    };
  }

  it('ignores an older window snapshot that resolves after a newer window request', async () => {
    const svc = Object.create(IntegrationOverviewDataService.prototype) as IntegrationOverviewDataService;
    const { BehaviorSubject } = await import('rxjs');
    const internals = svc as unknown as Record<string, unknown>;
    internals['WindowDays$'] = new BehaviorSubject<OverviewWindowDays>(7);
    internals['Snapshot$'] = new BehaviorSubject<IntegrationOverviewSnapshot | null>(null);
    internals['IsLoading$'] = new BehaviorSubject<boolean>(false);
    internals['Error$'] = new BehaviorSubject<string | null>(null);
    internals['inflight'] = null;
    internals['inflightWindow'] = null;
    internals['loadSeq'] = 0;

    let resolve7!: (s: IntegrationOverviewSnapshot) => void;
    let resolve30!: (s: IntegrationOverviewSnapshot) => void;
    const fetchMock = vi.fn((days: OverviewWindowDays) => {
      if (days === 7) return new Promise<IntegrationOverviewSnapshot>(r => { resolve7 = r; });
      return new Promise<IntegrationOverviewSnapshot>(r => { resolve30 = r; });
    });
    internals['fetchSnapshot'] = fetchMock;

    const p7 = svc.LoadSnapshot(7, null, true);
    const p30 = svc.LoadSnapshot(30, null, true);

    // Newer 30d request completes first, then stale 7d resolves later
    resolve30(makeStubSnapshot(30));
    await p30;
    expect(svc.Snapshot$.value?.WindowDays).toBe(30);
    expect(svc.IsLoading$.value).toBe(false);

    resolve7(makeStubSnapshot(7));
    await p7;

    expect(svc.Snapshot$.value?.WindowDays).toBe(30);
    expect(svc.IsLoading$.value).toBe(false);
  });
});
