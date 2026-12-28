import { describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef } from '@angular/core';
import type { DataTable, RunQueryResult } from '@memberjunction/core';
import type { QueryViewerComponent } from '@memberjunction/ng-query-viewer';
import { DataArtifactViewerComponent } from './data-artifact-viewer.component';

function createViewer(): DataArtifactViewerComponent {
  const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
  return new DataArtifactViewerComponent(cdr);
}

describe('DataArtifactViewerComponent — synced saved-query export & multi-table guard (F-4)', () => {
  it('enables IsSyncedSavedQueryArtifact only for single-table synced saved-query artifacts', () => {
    const viewer = createViewer();
    viewer.QuerySyncState = 'synced';
    viewer.spec = { title: 'Revenue', savedQueryId: 'sq-1', metadata: { sql: 'SELECT 1' } };
    viewer.ResolvedTables = [{ name: 'T1', columns: [], rows: [], metadata: { sql: 'SELECT 1' } } as unknown as DataTable];
    expect(viewer.IsSyncedSavedQueryArtifact).toBe(true);

    // Multi-table artifact must keep per-tab grid rendering
    viewer.ResolvedTables = [
      { name: 'T1', columns: [], rows: [], metadata: { sql: 'SELECT 1' } } as unknown as DataTable,
      { name: 'T2', columns: [], rows: [], metadata: { sql: 'SELECT 2' } } as unknown as DataTable,
    ];
    expect(viewer.IsSyncedSavedQueryArtifact).toBe(false);
  });

  it('exports excel/csv/json through SyncedQueryViewer when ResultsGrid is undefined on a synced artifact', async () => {
    const viewer = createViewer();
    viewer.QuerySyncState = 'synced';
    viewer.spec = { title: 'Monthly Revenue', savedQueryId: 'sq-1', metadata: { sql: 'SELECT 1' } };
    viewer.ResolvedTables = [{ name: 'T1', columns: [], rows: [], metadata: { sql: 'SELECT 1' } } as unknown as DataTable];
    viewer.ResultsGrid = undefined;

    const exportMock = vi.fn().mockResolvedValue(true);
    viewer.SyncedQueryViewer = { Export: exportMock } as unknown as QueryViewerComponent;

    const options = viewer.GetExportOptions();
    expect(options.some((o) => o.Key === 'excel')).toBe(true);
    expect(options.some((o) => o.Key === 'csv')).toBe(true);
    expect(options.some((o) => o.Key === 'json')).toBe(true);

    await viewer.RunExport('excel');
    await viewer.RunExport('csv');
    await viewer.RunExport('json');

    expect(exportMock).toHaveBeenNthCalledWith(1, 'excel', 'Monthly Revenue');
    expect(exportMock).toHaveBeenNthCalledWith(2, 'csv', 'Monthly Revenue');
    expect(exportMock).toHaveBeenNthCalledWith(3, 'json', 'Monthly Revenue');
  });

  it('throws a clear error when SyncedQueryViewer.Export returns false', async () => {
    const viewer = createViewer();
    viewer.QuerySyncState = 'synced';
    viewer.spec = { title: 'Empty', savedQueryId: 'sq-1', metadata: { sql: 'SELECT 1' } };
    viewer.ResolvedTables = [{ name: 'T1', columns: [], rows: [], metadata: { sql: 'SELECT 1' } } as unknown as DataTable];
    viewer.ResultsGrid = undefined;
    viewer.SyncedQueryViewer = { Export: vi.fn().mockResolvedValue(false) } as unknown as QueryViewerComponent;

    await expect(viewer.RunExport('csv')).rejects.toThrow('The csv export failed.');
  });

  it('F-8: updates GridData, IsLive, and GetCurrentStateSnapshot from embedded QueryComplete without executing SQL twice', () => {
    const viewer = createViewer();
    viewer.QuerySyncState = 'synced';
    viewer.spec = {
      title: 'Live Sales',
      savedQueryId: 'sq-live',
      metadata: { sql: 'SELECT ID, Total FROM Sales', rowCount: 0 },
    };
    viewer.ResolvedTables = [
      { name: 'Sales', columns: [], rows: [], metadata: { sql: 'SELECT ID, Total FROM Sales' } } as unknown as DataTable,
    ];

    expect(viewer.IsLive).toBe(false);
    expect(viewer.GridData).toEqual([]);

    const liveRows = [
      { ID: '1', Total: 250 },
      { ID: '2', Total: 400 },
    ];
    viewer.OnSyncedQueryComplete({
      Success: true,
      Results: liveRows,
      RowCount: 2,
      TotalRowCount: 15,
      ExecutionTime: 48,
      PageNumber: 1,
      ErrorMessage: '',
      CacheHit: false,
    } as unknown as RunQueryResult);

    expect(viewer.IsLive).toBe(true);
    expect(viewer.GridData).toEqual(liveRows);

    const snapshot = viewer.GetCurrentStateSnapshot();
    expect(snapshot).not.toBeNull();
    const firstTable = snapshot!.tables?.[0];
    expect(firstTable?.rows).toEqual(liveRows);
    expect(firstTable?.metadata?.rowCount).toBe(2);
    expect(firstTable?.metadata?.totalAvailableRows).toBe(15);
    expect(firstTable?.metadata?.executionTimeMs).toBe(48);
  });
});
