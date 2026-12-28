import { describe, it, expect, afterEach, vi } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import { EntityInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import type { ExportService } from '@memberjunction/ng-export-service';
import { EntityDataGridComponent } from './entity-data-grid.component';

vi.mock('@memberjunction/communication-types', () => ({
  CommunicationEngineBase: {
    GetProviderInstance: () => ({ Config: async () => {}, Metadata: { EntityCommunicationMessageTypes: [] } }),
  },
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ACCOUNTS_ENTITY = new EntityInfo({
  ID: 'E-ACCOUNTS-1',
  Name: 'Accounts',
  Status: 'Active',
  BaseTable: 'Account',
  BaseView: 'vwAccounts',
  Fields: [
    { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
    { ID: 'F2', Name: 'Name', Type: 'nvarchar', Length: 100, AllowsNull: false, DefaultInView: true },
    { ID: 'F3', Name: 'Status', Type: 'nvarchar', Length: 50, AllowsNull: true, DefaultInView: true },
  ],
});

async function flushMicrotasks(count = 20): Promise<void> {
  for (let i = 0; i < count; i++) {
    await Promise.resolve();
  }
}

function createGrid(runViewImpl: (params: RunViewParams) => Promise<RunViewResult>): EntityDataGridComponent {
  const cdr = { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
  const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef;
  const exportService = {} as unknown as ExportService;
  const ngZone = {
    run: <T>(fn: () => T) => fn(),
    runOutsideAngular: <T>(fn: () => T) => fn(),
  } as unknown as NgZone;

  const grid = new EntityDataGridComponent(cdr, elementRef, exportService, ngZone);
  grid.AutoPersistState = false;
  grid.Provider = {
    Entities: [ACCOUNTS_ENTITY],
    CurrentUser: { ID: 'user-1' },
    RunView: vi.fn(runViewImpl),
    RunViews: vi.fn(async () => []),
  } as unknown as IMetadataProvider;
  return grid;
}

describe('EntityDataGridComponent — concurrent Params change during in-flight loadData()', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ignores stale V1 rows and issues a follow-up RunView when Params changes to V2 during an in-flight load', async () => {
    const v1Deferred = createDeferred<RunViewResult>();
    const v2Deferred = createDeferred<RunViewResult>();
    const requestedFilters: string[] = [];

    const grid = createGrid((params) => {
      const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
      requestedFilters.push(filter);
      if (filter === "Status = 'V1'") {
        return v1Deferred.promise;
      }
      return v2Deferred.promise;
    });

    // Set Params = V1 and let its microtask start RunView(V1)
    grid.Params = { EntityName: 'Accounts', ExtraFilter: "Status = 'V1'" };
    await flushMicrotasks();
    expect(requestedFilters).toEqual(["Status = 'V1'"]);
    expect(grid.Loading).toBe(true);

    // Change Params = V2 while V1 is still in flight; let V2's microtask run
    grid.Params = { EntityName: 'Accounts', ExtraFilter: "Status = 'V2'" };
    await flushMicrotasks();

    // Now resolve stale V1: must NOT render V1 rows, and must trigger RunView(V2)
    v1Deferred.resolve({
      Success: true,
      Results: [{ ID: 'a1', Name: 'Stale V1 Row', Status: 'V1' }],
      RowCount: 1,
      TotalRowCount: 1,
    } as unknown as RunViewResult);
    await flushMicrotasks();

    expect(grid.GetData()).toEqual([]);
    expect(requestedFilters).toEqual(["Status = 'V1'", "Status = 'V2'"]);

    // Resolve V2: V2 rows are displayed
    v2Deferred.resolve({
      Success: true,
      Results: [{ ID: 'a2', Name: 'Fresh V2 Row', Status: 'V2' }],
      RowCount: 1,
      TotalRowCount: 1,
    } as unknown as RunViewResult);
    await flushMicrotasks();

    expect(grid.GetData()).toEqual([{ ID: 'a2', Name: 'Fresh V2 Row', Status: 'V2' }]);
    expect(grid.Loading).toBe(false);
  });

  it('coalesces multiple Params changes (V1 -> V2 -> V3) while V1 is in flight and loads V3', async () => {
    const v1Deferred = createDeferred<RunViewResult>();
    const v3Deferred = createDeferred<RunViewResult>();
    const requestedFilters: string[] = [];

    const grid = createGrid((params) => {
      const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
      requestedFilters.push(filter);
      if (filter === "Status = 'V1'") {
        return v1Deferred.promise;
      }
      return v3Deferred.promise;
    });

    grid.Params = { EntityName: 'Accounts', ExtraFilter: "Status = 'V1'" };
    await flushMicrotasks();

    grid.Params = { EntityName: 'Accounts', ExtraFilter: "Status = 'V2'" };
    await flushMicrotasks();

    grid.Params = { EntityName: 'Accounts', ExtraFilter: "Status = 'V3'" };
    await flushMicrotasks();

    v1Deferred.resolve({
      Success: true,
      Results: [{ ID: 'a1', Name: 'Stale V1', Status: 'V1' }],
      RowCount: 1,
      TotalRowCount: 1,
    } as unknown as RunViewResult);
    await flushMicrotasks();

    expect(requestedFilters).toEqual(["Status = 'V1'", "Status = 'V3'"]);

    v3Deferred.resolve({
      Success: true,
      Results: [{ ID: 'a3', Name: 'Fresh V3', Status: 'V3' }],
      RowCount: 1,
      TotalRowCount: 1,
    } as unknown as RunViewResult);
    await flushMicrotasks();

    expect(grid.GetData()).toEqual([{ ID: 'a3', Name: 'Fresh V3', Status: 'V3' }]);
  });

  it('still deduplicates concurrent loadData() calls when Params has not changed', async () => {
    const v1Deferred = createDeferred<RunViewResult>();
    let callCount = 0;

    const grid = createGrid(() => {
      callCount++;
      return v1Deferred.promise;
    });

    grid.Params = { EntityName: 'Accounts', ExtraFilter: "Status = 'V1'" };
    await flushMicrotasks();
    expect(callCount).toBe(1);

    // Concurrent duplicate loadData() with unchanged Params must reuse in-flight promise
    const duplicate = grid.loadData(false);
    await flushMicrotasks();
    expect(callCount).toBe(1);

    v1Deferred.resolve({
      Success: true,
      Results: [{ ID: 'a1', Name: 'Row 1', Status: 'V1' }],
      RowCount: 1,
      TotalRowCount: 1,
    } as unknown as RunViewResult);
    await duplicate;
    await flushMicrotasks();

    expect(callCount).toBe(1);
    expect(grid.GetData()).toEqual([{ ID: 'a1', Name: 'Row 1', Status: 'V1' }]);
  });
});
