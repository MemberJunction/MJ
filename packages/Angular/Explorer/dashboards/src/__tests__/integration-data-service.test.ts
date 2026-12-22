/**
 * Tests for IntegrationDataService
 * Covers pure logic methods (KPI computation, formatting, status calculation)
 */
import { describe, it, expect, vi } from 'vitest';
import { IntegrationDataService, IntegrationSummary, IntegrationRunRow } from '../Integration/services/integration-data.service';
import { MJCompanyIntegrationEntity } from '@memberjunction/core-entities';
import { IRunViewProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';

function createService(): IntegrationDataService {
  return new IntegrationDataService();
}

function createSummary(overrides: Partial<IntegrationSummary> = {}): IntegrationSummary {
  return {
    Integration: {
      ID: '1', Name: 'Test', IsActive: true, LastRunID: null,
      LastRunStartedAt: null, LastRunEndedAt: null, Company: 'TestCo',
      Integration: 'Test', DriverClassName: null
    } as unknown as MJCompanyIntegrationEntity,
    SourceType: null,
    LatestRun: null,
    RecentRuns: [],
    StatusColor: 'gray',
    RelativeTime: 'Never run',
    TotalRecordsSyncedToday: 0,
    TotalErrors: 0,
    DurationMs: null,
    Icon: null,
    ...overrides
  };
}

function createRun(overrides: Partial<IntegrationRunRow> = {}): IntegrationRunRow {
  return {
    ID: '1', CompanyIntegrationID: '1', StartedAt: null, EndedAt: null,
    TotalRecords: 0, Status: 'Success', ErrorLog: null,
    Integration: 'Test', Company: 'TestCo', RunByUser: 'Admin',
    ...overrides
  };
}

describe('IntegrationDataService', () => {
  describe('ComputeKPIs', () => {
    it('should return zeros for empty summaries', () => {
      const svc = createService();
      const kpis = svc.ComputeKPIs([]);
      expect(kpis.TotalIntegrations).toBe(0);
      expect(kpis.ActiveSyncs).toBe(0);
      expect(kpis.RecordsSyncedToday).toBe(0);
      expect(kpis.ErrorRate).toBe(0);
      expect(kpis.AverageSyncDurationMs).toBeNull();
    });

    it('should count total integrations', () => {
      const svc = createService();
      const summaries = [createSummary(), createSummary(), createSummary()];
      const kpis = svc.ComputeKPIs(summaries);
      expect(kpis.TotalIntegrations).toBe(3);
    });

    it('should count active syncs (In Progress and Pending)', () => {
      const svc = createService();
      const summaries = [
        createSummary({ LatestRun: createRun({ Status: 'In Progress' }) }),
        createSummary({ LatestRun: createRun({ Status: 'Pending' }) }),
        createSummary({ LatestRun: createRun({ Status: 'Success' }) }),
      ];
      const kpis = svc.ComputeKPIs(summaries);
      expect(kpis.ActiveSyncs).toBe(2);
    });

    it('should sum records synced today', () => {
      const svc = createService();
      const summaries = [
        createSummary({ TotalRecordsSyncedToday: 100 }),
        createSummary({ TotalRecordsSyncedToday: 250 }),
      ];
      const kpis = svc.ComputeKPIs(summaries);
      expect(kpis.RecordsSyncedToday).toBe(350);
    });

    it('should compute error rate from recent runs', () => {
      const svc = createService();
      const runs = [createRun({ Status: 'Failed' }), createRun(), createRun(), createRun()];
      const summaries = [
        createSummary({ RecentRuns: runs, TotalErrors: 1 }),
      ];
      const kpis = svc.ComputeKPIs(summaries);
      expect(kpis.ErrorRate).toBe(25);
    });

    it('should compute average sync duration', () => {
      const svc = createService();
      const summaries = [
        createSummary({ DurationMs: 1000 }),
        createSummary({ DurationMs: 3000 }),
        createSummary({ DurationMs: null }),
      ];
      const kpis = svc.ComputeKPIs(summaries);
      expect(kpis.AverageSyncDurationMs).toBe(2000);
    });
  });

  describe('FormatDuration', () => {
    it('should return -- for null', () => {
      expect(createService().FormatDuration(null)).toBe('--');
    });

    it('should format seconds', () => {
      expect(createService().FormatDuration(45000)).toBe('45s');
    });

    it('should format minutes and seconds', () => {
      expect(createService().FormatDuration(125000)).toBe('2m 5s');
    });

    it('should format hours and minutes', () => {
      expect(createService().FormatDuration(3720000)).toBe('1h 2m');
    });

    it('should format zero seconds', () => {
      expect(createService().FormatDuration(0)).toBe('0s');
    });
  });

  describe('ComputeRelativeTime', () => {
    it('should return "Never run" for null', () => {
      expect(createService().ComputeRelativeTime(null)).toBe('Never run');
    });

    it('should return "Just now" for recent dates', () => {
      const now = new Date().toISOString();
      expect(createService().ComputeRelativeTime(now)).toBe('Just now');
    });

    it('should return minutes for recent past', () => {
      const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      expect(createService().ComputeRelativeTime(fiveMinAgo)).toBe('5m ago');
    });

    it('should return hours for hours ago', () => {
      const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
      expect(createService().ComputeRelativeTime(threeHoursAgo)).toBe('3h ago');
    });

    it('should return days for days ago', () => {
      const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
      expect(createService().ComputeRelativeTime(twoDaysAgo)).toBe('2d ago');
    });
  });

  describe('ResolveEffectiveTotalRecords (A10b live progress)', () => {
    it('uses ProgressJSON.RecordsProcessed for In Progress runs when TotalRecords is 0', () => {
      const svc = createService();
      const inFlight = createRun({
        Status: 'In Progress',
        TotalRecords: 0,
        ProgressJSON: JSON.stringify({ RecordsProcessed: 12345, CurrentEntity: 'contacts' }),
      });
      expect(svc.ResolveEffectiveTotalRecords(inFlight)).toBe(12345);
    });

    it('keeps stored TotalRecords for completed runs even when ProgressJSON.RecordsProcessed is larger', () => {
      const svc = createService();
      const finished = createRun({ Status: 'Success', TotalRecords: 500, ProgressJSON: JSON.stringify({ RecordsProcessed: 900 }) });
      expect(svc.ResolveEffectiveTotalRecords(finished)).toBe(500);
    });
  });

  describe('ProgressJSON payload hygiene (targeted In Progress enrichment)', () => {
    function makeRunViewProvider(
      responder: (params: RunViewParams) => RunViewResult<unknown>
    ): { provider: IRunViewProvider; calls: RunViewParams[] } {
      const calls: RunViewParams[] = [];
      const provider = {
        RunView: vi.fn(async (params: RunViewParams) => {
          calls.push(params);
          return responder(params);
        }),
        RunViews: vi.fn(async (paramsList: RunViewParams[]) => {
          return paramsList.map(p => {
            calls.push(p);
            return responder(p);
          });
        }),
      } as unknown as IRunViewProvider;
      return { provider, calls };
    }

    it('LoadIntegrationSummaries omits ProgressJSON from bulk query and skips follow-up when no run is In Progress', async () => {
      const svc = createService();
      const engineSpy = vi.spyOn(IntegrationEngineBase.Instance, 'Config').mockResolvedValue(undefined);
      const ciSpy = vi.spyOn(IntegrationEngineBase.Instance, 'CompanyIntegrations', 'get').mockReturnValue([
        { ID: 'ci-1', IntegrationID: 'int-1', Integration: 'HubSpot', Company: 'Acme', IsActive: true } as unknown as MJCompanyIntegrationEntity,
      ]);
      const stSpy = vi.spyOn(IntegrationEngineBase.Instance, 'SourceTypes', 'get').mockReturnValue([]);
      const intSpy = vi.spyOn(IntegrationEngineBase.Instance, 'Integrations', 'get').mockReturnValue([]);

      const { provider, calls } = makeRunViewProvider(() => ({
        Success: true,
        Results: [createRun({ ID: 'run-done', CompanyIntegrationID: 'ci-1', Status: 'Success', TotalRecords: 420 })],
        UserViewRunID: '',
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      }));

      try {
        const summaries = await svc.LoadIntegrationSummaries(provider);
        expect(summaries).toHaveLength(1);
        expect(summaries[0].LatestRun?.TotalRecords).toBe(420);
        // Primary query must NOT request ProgressJSON for all historical runs
        expect(calls).toHaveLength(1);
        expect(calls[0].Fields).not.toContain('ProgressJSON');
      } finally {
        engineSpy.mockRestore();
        ciSpy.mockRestore();
        stSpy.mockRestore();
        intSpy.mockRestore();
      }
    });

    it('LoadRunHistory omits ProgressJSON from bulk query, fetches it only for In Progress runs, and resolves live TotalRecords', async () => {
      const svc = createService();
      const ciId = 'C1000000-0000-4000-8000-000000000001';
      const liveRunId = 'R1000000-0000-4000-8000-000000000001';
      const oldRunId = 'R1000000-0000-4000-8000-000000000002';
      const { provider, calls } = makeRunViewProvider((params) => {
        if (params.Fields?.includes('ProgressJSON')) {
          return {
            Success: true,
            Results: [{ ID: liveRunId, ProgressJSON: JSON.stringify({ RecordsProcessed: 777 }) }],
            UserViewRunID: '',
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return {
          Success: true,
          Results: [
            createRun({ ID: liveRunId, CompanyIntegrationID: ciId, Status: 'In Progress', TotalRecords: 0 }),
            createRun({ ID: oldRunId, CompanyIntegrationID: ciId, Status: 'Success', TotalRecords: 300 }),
          ],
          UserViewRunID: '',
          RowCount: 2,
          TotalRowCount: 2,
          ExecutionTime: 1,
          ErrorMessage: '',
        };
      });

      const history = await svc.LoadRunHistory(ciId, 10, provider);
      expect(calls).toHaveLength(2);
      expect(calls[0].Fields).not.toContain('ProgressJSON');
      expect(calls[1].Fields).toEqual(['ID', 'ProgressJSON']);
      expect(calls[1].ExtraFilter).toContain("Status='In Progress'");
      expect(calls[1].ExtraFilter).toContain(liveRunId);
      expect(calls[1].ExtraFilter).not.toContain(oldRunId);
      expect(history.find(r => r.ID === liveRunId)?.TotalRecords).toBe(777);
      expect(history.find(r => r.ID === oldRunId)?.TotalRecords).toBe(300);
    });

    it('LoadRecentRuns, LoadDailyRecordCounts, and GetLastSyncForEntity omit ProgressJSON from primary queries', async () => {
      const svc = createService();
      const ciId = 'C1000000-0000-4000-8000-000000000001';
      const entityId = 'E1000000-0000-4000-8000-000000000001';
      const runId = 'R1000000-0000-4000-8000-000000000003';
      const { provider, calls } = makeRunViewProvider((params) => {
        if (params.EntityName === 'MJ: Company Integration Run Details') {
          return {
            Success: true,
            Results: [{ EntityID: entityId }],
            UserViewRunID: '',
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return {
          Success: true,
          Results: [createRun({ ID: runId, CompanyIntegrationID: ciId, Status: 'Success', TotalRecords: 120, StartedAt: new Date().toISOString() })],
          UserViewRunID: '',
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 1,
          ErrorMessage: '',
        };
      });

      await svc.LoadRecentRuns(10, provider);
      await svc.LoadDailyRecordCounts(7, provider);
      await svc.GetLastSyncForEntity(ciId, entityId, provider);

      const runQueries = calls.filter(c => c.EntityName === 'MJ: Company Integration Runs');
      expect(runQueries).toHaveLength(3);
      for (const q of runQueries) {
        expect(q.Fields).not.toContain('ProgressJSON');
      }
    });

    it('LoadRunDetails rejects malformed non-UUID run IDs without issuing a RunView query', async () => {
      const svc = createService();
      const { provider, calls } = makeRunViewProvider(() => ({
        Success: true,
        Results: [],
        UserViewRunID: '',
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 1,
        ErrorMessage: '',
      }));

      const details = await svc.LoadRunDetails("not-a-uuid' OR 1=1--", provider);
      expect(details).toEqual([]);
      expect(calls).toHaveLength(0);
    });
  });
});
