import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { BuildConnectorRunAnalyticsRows, ConnectorRunRecord } from '@memberjunction/ng-integration-analytics';
import { ActivityComponent } from './activity.component';

function createActivityHarness(hasTelemetryAccess: boolean): {
  component: ActivityComponent;
  setAgentContext: ReturnType<typeof vi.fn>;
  updateTabQueryParams: ReturnType<typeof vi.fn>;
} {
  const component = Object.create(ActivityComponent.prototype) as ActivityComponent;
  const setAgentContext = vi.fn();
  const updateTabQueryParams = vi.fn();
  const internals = component as unknown as Record<string, unknown>;

  internals['cdr'] = { detectChanges: vi.fn(), markForCheck: vi.fn() };
  internals['navigationService'] = {
    UpdateTabQueryParams: updateTabQueryParams,
    SetAgentContext: setAgentContext,
  };
  internals['dataService'] = {
    ComputeRelativeTime: vi.fn(() => '2m ago'),
    ComputeKPIs: vi.fn(() => ({
      TotalIntegrations: 1,
      ActiveSyncs: 0,
      RecordsSyncedToday: 0,
      ErrorRate: 0,
    })),
  };
  internals['runLookupByID'] = new Map();
  internals['lastAppliedParams'] = null;
  internals['agentContextScope'] = { Active: true };

  component.HasTelemetryAccess = hasTelemetryAccess;
  component.ViewMode = 'runs';
  component.StatusFilter = 'All';
  component.DateFilter = '7d';
  component.IntegrationFilter = null;
  component.SearchQuery = '';
  component.AllRuns = [];
  component.FilteredRuns = [];
  component.AllAnalyticsRows = [];
  component.FilteredAnalyticsRows = [];
  component.AnalyticsRowByRunID = new Map();
  component.Integrations = [];
  component.Summaries = [];
  component.SelectedRunID = null;

  return { component, setAgentContext, updateTabQueryParams };
}

describe('ActivityComponent — consolidated telemetry mode, 90d range, canonical drift, and agent context', () => {
  it('switches to telemetry mode when ?view=telemetry is applied for users with access, and stays on runs otherwise', () => {
    const allowed = createActivityHarness(true);
    const allowedInternals = allowed.component as unknown as { applyQueryParams: (p: Record<string, string>) => void };
    allowedInternals.applyQueryParams({ view: 'telemetry', dateRange: '90d' });
    expect(allowed.component.ViewMode).toBe('telemetry');
    expect(allowed.component.DateFilter).toBe('90d');

    const denied = createActivityHarness(false);
    const deniedInternals = denied.component as unknown as { applyQueryParams: (p: Record<string, string>) => void };
    deniedInternals.applyQueryParams({ view: 'telemetry', dateRange: '90d' });
    expect(denied.component.ViewMode).toBe('runs');
    expect(denied.component.DateFilter).toBe('90d');
  });

  it('computes TelemetryDriftCount and TelemetryMaxP95Ms from canonical engine-shaped payload', () => {
    const { component } = createActivityHarness(true);
    const records: ConnectorRunRecord[] = [
      {
        ID: 'R1000000-0000-4000-8000-000000000001',
        CompanyIntegrationID: 'C1000000-0000-4000-8000-000000000001',
        Integration: 'HubSpot',
        Status: 'Success',
        StartedAt: new Date().toISOString(),
        AnalyticsJSON: JSON.stringify({
          Http: { Calls: 18, RateLimitHits: 1, ResponseTimeP95Ms: 740 },
          Objects: [],
          FailureCause: null,
          Drift: [
            {
              ObjectID: 'obj-1',
              UndeclaredFieldNames: ['a', 'b', 'c'],
              UndeclaredFieldCount: 3,
              MissingDeclaredFieldIDs: ['field-missing-1'],
            },
          ],
          UndeclaredObjectNames: ['deals_v2'],
          UndeclaredObjectCount: 1,
        }),
      },
    ];

    component.AllAnalyticsRows = BuildConnectorRunAnalyticsRows(records);
    component.ApplyFilters();

    expect(component.FilteredAnalyticsRows).toHaveLength(1);
    expect(component.TelemetryMaxP95Ms).toBe(740);
    // 3 undeclared fields + 1 missing declared field + 1 undeclared object = 5
    expect(component.TelemetryDriftCount).toBe(5);
  });

  it('emits ConnectorAnalytics agent context in telemetry mode and Activity context in runs mode', () => {
    const { component, setAgentContext } = createActivityHarness(true);
    const records: ConnectorRunRecord[] = [
      {
        ID: 'R1000000-0000-4000-8000-000000000002',
        CompanyIntegrationID: 'C1000000-0000-4000-8000-000000000001',
        Integration: 'Stripe',
        Status: 'Failed',
        StartedAt: new Date().toISOString(),
        AnalyticsJSON: JSON.stringify({
          Http: { Calls: 7, RateLimitHits: 0, ResponseTimeP95Ms: 320 },
          Objects: [],
          FailureCause: 'connector',
          Drift: [],
          UndeclaredObjectNames: [],
          UndeclaredObjectCount: 0,
        }),
      },
    ];
    component.AllAnalyticsRows = BuildConnectorRunAnalyticsRows(records);
    component.ApplyFilters();

    component.SetViewMode('telemetry');
    const telemetryCall = setAgentContext.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(telemetryCall?.['Surface']).toBe('ConnectorAnalytics');
    expect(telemetryCall?.['ConnectorFailureCount']).toBe(1);
    expect(telemetryCall?.['HTTPCallCount']).toBe(7);

    component.SetViewMode('runs');
    const runsCall = setAgentContext.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(runsCall?.['Surface']).toBe('Activity');
  });

  it('applies the 90d date cutoff distinct from 30d', () => {
    const { component } = createActivityHarness(true);
    const dayMs = 24 * 60 * 60 * 1000;
    const sixtyDaysAgo = new Date(Date.now() - 60 * dayMs).toISOString();
    const hundredDaysAgo = new Date(Date.now() - 100 * dayMs).toISOString();

    component.AllRuns = [
      {
        ID: 'R1000000-0000-4000-8000-000000000010',
        CompanyIntegrationID: 'C1000000-0000-4000-8000-000000000001',
        StartedAt: sixtyDaysAgo,
        EndedAt: sixtyDaysAgo,
        TotalRecords: 50,
        Status: 'Success',
        ErrorLog: null,
        Integration: 'HubSpot',
        Company: 'Acme',
        RunByUser: 'System',
      },
      {
        ID: 'R1000000-0000-4000-8000-000000000011',
        CompanyIntegrationID: 'C1000000-0000-4000-8000-000000000001',
        StartedAt: hundredDaysAgo,
        EndedAt: hundredDaysAgo,
        TotalRecords: 20,
        Status: 'Success',
        ErrorLog: null,
        Integration: 'HubSpot',
        Company: 'Acme',
        RunByUser: 'System',
      },
    ];

    component.DateFilter = '30d';
    component.ApplyFilters();
    expect(component.FilteredRuns).toHaveLength(0);

    component.DateFilter = '90d';
    component.ApplyFilters();
    expect(component.FilteredRuns).toHaveLength(1);
    expect(component.FilteredRuns[0].ID).toBe('R1000000-0000-4000-8000-000000000010');
  });

  it('issues a parallel AnalyticsJSON IS NOT NULL query when HasTelemetryAccess is true', async () => {
    const { component } = createActivityHarness(true);
    const internals = component as unknown as Record<string, unknown>;
    internals['dataService'] = {
      EnrichInProgressRuns: vi.fn(async (rows: unknown[]) => rows),
      ResolveEffectiveTotalRecords: vi.fn((r: { TotalRecords: number }) => r.TotalRecords),
      ComputeRelativeTime: vi.fn(() => '2m ago'),
      ComputeKPIs: vi.fn(() => ({ TotalIntegrations: 1, ActiveSyncs: 0, RecordsSyncedToday: 0, ErrorRate: 0 })),
    };

    const capturedFilters: string[] = [];
    const fakeRunViewProvider = {
      RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
        capturedFilters.push(params.ExtraFilter ?? '');
        if (params.ExtraFilter === 'AnalyticsJSON IS NOT NULL') {
          return {
            Success: true,
            Results: [
              {
                ID: 'R1000000-0000-4000-8000-000000000099',
                CompanyIntegrationID: 'C1000000-0000-4000-8000-000000000001',
                StartedAt: new Date().toISOString(),
                EndedAt: new Date().toISOString(),
                TotalRecords: 10,
                Status: 'Success',
                ErrorLog: null,
                Integration: 'HubSpot',
                Company: 'Acme',
                RunByUser: 'System',
                AnalyticsJSON: JSON.stringify({
                  Http: { Calls: 4, RateLimitHits: 0, ResponseTimeP95Ms: 120 },
                  Objects: [],
                  FailureCause: null,
                  Drift: [],
                  UndeclaredObjectNames: [],
                  UndeclaredObjectCount: 0,
                }),
              },
            ],
            ErrorMessage: '',
          };
        }
        return { Success: true, Results: [], ErrorMessage: '' };
      }),
      RunViews: vi.fn(async () => []),
    };

    const loadAllRuns = internals['loadAllRuns'] as (provider: unknown) => Promise<unknown[]>;
    await loadAllRuns.call(component, fakeRunViewProvider);

    expect(capturedFilters).toContain('AnalyticsJSON IS NOT NULL');
    expect(component.AllAnalyticsRows).toHaveLength(1);
    expect(component.AllAnalyticsRows[0].RunID).toBe('R1000000-0000-4000-8000-000000000099');
  });
});
