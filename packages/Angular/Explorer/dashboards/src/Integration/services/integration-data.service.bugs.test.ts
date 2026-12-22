import { describe, it, expect } from 'vitest';
import { IntegrationDataService, IntegrationSummary, IntegrationRunRow } from './integration-data.service';

function makeRun(id: string, status: IntegrationRunRow['Status']): IntegrationRunRow {
  return {
    ID: id,
    CompanyIntegrationID: 'ci-1',
    StartedAt: new Date().toISOString(),
    EndedAt: new Date().toISOString(),
    TotalRecords: 100,
    Status: status,
    ErrorLog: status === 'Failed' ? 'boom' : null,
    Integration: 'Adaptive',
    Company: 'Meridian',
    RunByUser: 'System'
  };
}

describe('IntegrationDataService — KPI error rate math', () => {
  it('computes ErrorRate strictly within [0, 100] from the same run sample even when all-time TotalErrors exceeds 5', () => {
    const svc = new IntegrationDataService();
    const recentRuns: IntegrationRunRow[] = [
      makeRun('r1', 'Success'),
      makeRun('r2', 'Success'),
      makeRun('r3', 'Success'),
      makeRun('r4', 'Failed'),
      makeRun('r5', 'Success')
    ];

    const summary: IntegrationSummary = {
      Integration: { ID: 'ci-1', Name: 'Adaptive', IsActive: true } as IntegrationSummary['Integration'],
      SourceType: null,
      Icon: null,
      LatestRun: recentRuns[0],
      RecentRuns: recentRuns,
      StatusColor: 'green',
      RelativeTime: '2m ago',
      TotalRecordsSyncedToday: 500,
      TotalErrors: 12,
      DurationMs: 12000
    };

    const kpis = svc.ComputeKPIs([summary]);
    expect(kpis.ErrorRate).toBeLessThanOrEqual(100);
    expect(kpis.ErrorRate).toBe(20);
  });
});
