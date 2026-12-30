import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, IRunViewProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { FlatFileImportClientService } from './flat-file-import-client.service';

const CI_ID_1 = '11111111-1111-4111-8111-111111111111';
const CI_ID_2 = '22222222-2222-4222-8222-222222222222';
const ENTITY_ID_1 = '33333333-3333-4333-8333-333333333333';

type FakeClientProvider = IMetadataProvider &
  IRunViewProvider & {
    PlatformKey?: 'sqlserver' | 'postgresql';
    RunView: ReturnType<typeof vi.fn>;
    RunViews: ReturnType<typeof vi.fn>;
  };

function createFakeClientProvider(
  platformKey: 'sqlserver' | 'postgresql',
  runViewImpl: (params: RunViewParams) => RunViewResult<Record<string, unknown>>
): FakeClientProvider {
  const runView = vi.fn(async (params: RunViewParams) => runViewImpl(params));
  const runViews = vi.fn(async (paramsList: RunViewParams[]) => paramsList.map(p => runViewImpl(p)));
  return {
    Entities: [],
    PlatformKey: platformKey,
    RunView: runView,
    RunViews: runViews,
  } as unknown as FakeClientProvider;
}

describe('FlatFileImportClientService', () => {
  it('validates UUIDs, lowercases IN keys, sets SkipTotalRowCount, and uses N-prefix only on SQL Server in LoadExistingParentKeys', async () => {
    const service = new FlatFileImportClientService();
    const sqlCaptured: RunViewParams[] = [];
    const sqlProvider = createFakeClientProvider('sqlserver', params => {
      sqlCaptured.push(params);
      return {
        Success: true,
        Results: [{ EntityID: ENTITY_ID_1, ExternalSystemRecordID: 'José-01' }],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
      };
    });

    // Rejects invalid CompanyIntegrationID and invalid EntityID
    await expect(
      service.LoadExistingParentKeys('not-a-uuid', new Map([[ENTITY_ID_1, 'Customers']]), sqlProvider)
    ).rejects.toThrow(/Invalid CompanyIntegrationID/i);
    await expect(
      service.LoadExistingParentKeys(CI_ID_1, new Map([['bad-entity-id', 'Customers']]), sqlProvider)
    ).rejects.toThrow(/Invalid EntityID/i);

    const sqlResult = await service.LoadExistingParentKeys(
      CI_ID_1,
      new Map([[ENTITY_ID_1, 'Customers']]),
      sqlProvider,
      new Map([['Customers', new Set(['  JOSÉ-01  ', 'josé-01'])]])
    );
    expect(sqlResult.get('Customers')?.has('josé-01')).toBe(true);
    expect(sqlCaptured).toHaveLength(1);
    expect(sqlCaptured[0].SkipTotalRowCount).toBe(true);
    expect(sqlCaptured[0].IgnoreMaxRows).toBe(true);
    expect(sqlCaptured[0].ExtraFilter).toContain("ExternalSystemRecordID IN (N'josé-01')");
    expect(sqlCaptured[0].ExtraFilter).not.toContain('LOWER(');

    // On PostgreSQL, omits SQL Server N-prefix and compares LOWER(ExternalSystemRecordID) for case-insensitive matching
    const pgCaptured: RunViewParams[] = [];
    const pgProvider = createFakeClientProvider('postgresql', params => {
      pgCaptured.push(params);
      return {
        Success: true,
        Results: [{ EntityID: ENTITY_ID_1, ExternalSystemRecordID: 'José-01' }],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
      };
    });
    await service.LoadExistingParentKeys(
      CI_ID_1,
      new Map([[ENTITY_ID_1, 'Customers']]),
      pgProvider,
      new Map([['Customers', new Set(['JOSÉ-01'])]])
    );
    expect(pgCaptured).toHaveLength(1);
    expect(pgCaptured[0].SkipTotalRowCount).toBe(true);
    expect(pgCaptured[0].IgnoreMaxRows).toBe(true);
    expect(pgCaptured[0].ExtraFilter).toContain("LOWER(ExternalSystemRecordID) IN ('josé-01')");
    expect(pgCaptured[0].ExtraFilter).not.toContain("N'");
  });

  it('loads and enables CanRetry for custom FlatFileIntegrationConnector runs when flatFileIntegrationIDs are supplied', async () => {
    const service = new FlatFileImportClientService();
    const captured: RunViewParams[] = [];
    const provider = createFakeClientProvider('sqlserver', params => {
      captured.push(params);
      return {
        Success: true,
        Results: [
          {
            ID: 'RUN-CUSTOM-FAILED',
            CompanyIntegrationID: CI_ID_2,
            Integration: 'Custom CSV Connector',
            Status: 'Failed',
            TotalRecords: 42,
            StartedAt: new Date().toISOString(),
            RunByUser: 'Admin',
          },
          {
            ID: 'RUN-CUSTOM-SUCCESS',
            CompanyIntegrationID: CI_ID_2,
            Integration: 'Custom CSV Connector',
            Status: 'Success',
            TotalRecords: 42,
            StartedAt: new Date().toISOString(),
            RunByUser: 'Admin',
          },
        ],
        RowCount: 2,
        TotalRowCount: 2,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
      };
    });

    const runs = await service.LoadRecentRuns(20, null, provider, [CI_ID_1, CI_ID_2]);
    expect(captured[0].ExtraFilter).toContain('CompanyIntegrationID IN');
    expect(captured[0].ExtraFilter).toContain(CI_ID_1);
    expect(captured[0].ExtraFilter).toContain(CI_ID_2);
    expect(runs.find(r => r.RunID === 'RUN-CUSTOM-FAILED')?.CanRetry).toBe(true);
    expect(runs.find(r => r.RunID === 'RUN-CUSTOM-SUCCESS')?.CanRetry).toBe(false);

    // Chunks > 200 flat-file integration IDs via RunViews and merge-sorts by StartedAt DESC
    const manyIds = Array.from({ length: 205 }, (_, idx) => {
      const hex = (idx + 1).toString(16).padStart(12, '0');
      return `11111111-1111-4111-8111-${hex}`;
    });
    const chunkedCaptured: RunViewParams[] = [];
    let chunkCall = 0;
    const chunkedProvider = createFakeClientProvider('sqlserver', params => {
      chunkedCaptured.push(params);
      chunkCall++;
      return {
        Success: true,
        Results:
          chunkCall === 1
            ? [{ ID: '00000000-0000-4000-8000-000000000001', CompanyIntegrationID: manyIds[0], Integration: 'Custom', Status: 'Failed', TotalRecords: 1, StartedAt: '2026-12-01T10:00:00Z', RunByUser: 'A' }]
            : [{ ID: '00000000-0000-4000-8000-000000000002', CompanyIntegrationID: manyIds[204], Integration: 'Custom', Status: 'Failed', TotalRecords: 2, StartedAt: '2026-12-02T10:00:00Z', RunByUser: 'B' }],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
      };
    });
    const mergedRuns = await service.LoadRecentRuns(1, null, chunkedProvider, manyIds);
    expect(chunkedCaptured).toHaveLength(2);
    expect(mergedRuns).toHaveLength(1);
    expect(mergedRuns[0].RunID).toBe('00000000-0000-4000-8000-000000000002');
  });
});
