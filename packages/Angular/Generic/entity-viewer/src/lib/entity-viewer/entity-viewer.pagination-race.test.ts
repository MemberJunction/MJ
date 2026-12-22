import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import { EntityInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import { UserInfoEngine, type MJViewTypeEntity } from '@memberjunction/core-entities';
import type { PageChangeEvent } from '@memberjunction/ng-pagination';
import { EntityViewerComponent } from './entity-viewer.component';
import { GridViewType } from '../view-types/descriptors/grid-view-type';
import { ViewTypeEngine } from '../view-types/view-type.engine';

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

const ORDERS_ENTITY = new EntityInfo({
  ID: 'E-ORDERS-PAGE-1',
  Name: 'Orders',
  Status: 'Active',
  BaseTable: 'Order',
  BaseView: 'vwOrders',
  Fields: [
    { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
    { ID: 'F2', Name: 'Name', Type: 'nvarchar', Length: 100, AllowsNull: false, DefaultInView: true },
  ],
});

async function flushMicrotasks(count = 30): Promise<void> {
  for (let i = 0; i < count; i++) {
    await Promise.resolve();
  }
}

function setupViewer(runViewsImpl: (paramsList: RunViewParams[]) => Promise<RunViewResult[]>): {
  viewer: EntityViewerComponent;
  calls: RunViewParams[][];
} {
  const calls: RunViewParams[][] = [];
  const provider = {
    CurrentUser: { ID: 'user-1' },
    RunViews: vi.fn(async (paramsList: RunViewParams[]) => {
      calls.push(paramsList);
      return runViewsImpl(paramsList);
    }),
  } as unknown as IMetadataProvider;

  vi.spyOn(ViewTypeEngine, 'Instance', 'get').mockReturnValue({
    Config: vi.fn(async () => undefined),
    EnsureAvailabilityData: vi.fn(async () => undefined),
    GetAvailableViewTypeRows: vi.fn(() => [
      { ViewType: { ID: 'vt-grid' } as MJViewTypeEntity, Descriptor: new GridViewType() },
    ]),
  } as unknown as ViewTypeEngine);

  vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
    Config: vi.fn(async () => undefined),
    GetSetting: vi.fn(() => undefined),
  } as unknown as UserInfoEngine);

  const cdr = { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
  const ngZone = {
    run: <T>(fn: () => T) => fn(),
    runOutsideAngular: <T>(fn: () => T) => fn(),
  } as unknown as NgZone;
  const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef<HTMLElement>;

  const viewer = new EntityViewerComponent(cdr, ngZone, elementRef);
  viewer.Provider = provider;
  viewer.Entity = ORDERS_ENTITY;
  return { viewer, calls };
}

describe('EntityViewerComponent — page navigation during in-flight LoadData()', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves user-selected Page 2 when OnPageChange is called while Page 1 LoadData() is in flight', async () => {
    const load1 = createDeferred<RunViewResult[]>();
    const load2 = createDeferred<RunViewResult[]>();
    let callIdx = 0;

    const { viewer, calls } = setupViewer(() => {
      callIdx++;
      return callIdx === 1 ? load1.promise : load2.promise;
    });

    viewer.ngOnInit();
    await flushMicrotasks();

    // Load 1 (Page 1, StartRow 0) is in flight
    expect(calls).toHaveLength(1);
    expect(calls[0][0].StartRow).toBe(0);
    expect(viewer.IsLoading).toBe(true);

    // User clicks Page 2 while Load 1 is still in flight
    viewer.OnPageChange({ PageNumber: 2, PageSize: 100 } as PageChangeEvent);
    expect(viewer.Pagination.currentPage).toBe(1);

    // Load 1 finishes -> must NOT reset currentPage back to 0; must fetch Page 2 (StartRow 100)
    load1.resolve([
      { Success: true, Results: [{ ID: 'p1-1', Name: 'Page 1 Row' }], RowCount: 1, TotalRowCount: 500 } as unknown as RunViewResult,
    ]);
    await flushMicrotasks();

    expect(calls).toHaveLength(2);
    expect(viewer.Pagination.currentPage).toBe(1);
    expect(calls[1][0].StartRow).toBe(100);

    // Load 2 finishes -> Page 2 rows displayed and currentPage stays 1
    load2.resolve([
      { Success: true, Results: [{ ID: 'p2-1', Name: 'Page 2 Row' }], RowCount: 1, TotalRowCount: 500 } as unknown as RunViewResult,
    ]);
    await flushMicrotasks();

    expect(viewer.IsLoading).toBe(false);
    expect(viewer.Pagination.currentPage).toBe(1);
    expect(viewer.InternalRecords).toEqual([{ ID: 'p2-1', Name: 'Page 2 Row' }]);
  });

  it('preserves Pagination.pageSize override when SetServerPageSize is called during an in-flight load', async () => {
    const load1 = createDeferred<RunViewResult[]>();
    const load2 = createDeferred<RunViewResult[]>();
    let callIdx = 0;

    const { viewer, calls } = setupViewer(() => {
      callIdx++;
      return callIdx === 1 ? load1.promise : load2.promise;
    });

    viewer.ngOnInit();
    await flushMicrotasks();
    expect(calls).toHaveLength(1);
    expect(calls[0][0].MaxRows).toBe(100);

    // User changes server page size to 25 while Load 1 is in flight
    viewer.SetServerPageSize(25);
    expect(viewer.Pagination.pageSize).toBe(25);

    load1.resolve([
      { Success: true, Results: [{ ID: 'p1-1', Name: 'Old' }], RowCount: 1, TotalRowCount: 500 } as unknown as RunViewResult,
    ]);
    await flushMicrotasks();

    expect(calls).toHaveLength(2);
    expect(viewer.Pagination.pageSize).toBe(25);
    expect(calls[1][0].MaxRows).toBe(25);

    load2.resolve([
      { Success: true, Results: [{ ID: 'p1-new', Name: 'PageSize 25 Row' }], RowCount: 1, TotalRowCount: 500 } as unknown as RunViewResult,
    ]);
    await flushMicrotasks();

    expect(viewer.Pagination.pageSize).toBe(25);
    expect(viewer.InternalRecords).toEqual([{ ID: 'p1-new', Name: 'PageSize 25 Row' }]);
  });

  it('still resets back to Page 1 when a filter/sort reload arrives after OnPageChange while loading', async () => {
    const load1 = createDeferred<RunViewResult[]>();
    const load2 = createDeferred<RunViewResult[]>();
    let callIdx = 0;

    const { viewer, calls } = setupViewer(() => {
      callIdx++;
      return callIdx === 1 ? load1.promise : load2.promise;
    });

    viewer.ngOnInit();
    await flushMicrotasks();

    // User clicks Page 2, then before Load 1 finishes triggers a sort/filter reload (keepPage=false)
    viewer.OnPageChange({ PageNumber: 2, PageSize: 100 } as PageChangeEvent);
    void viewer.LoadData();

    load1.resolve([
      { Success: true, Results: [{ ID: 'p1', Name: 'Old' }], RowCount: 1, TotalRowCount: 500 } as unknown as RunViewResult,
    ]);
    await flushMicrotasks();

    expect(calls).toHaveLength(2);
    expect(viewer.Pagination.currentPage).toBe(0);
    expect(calls[1][0].StartRow).toBe(0);

    load2.resolve([
      { Success: true, Results: [{ ID: 'p1-filtered', Name: 'Filtered Page 1' }], RowCount: 1, TotalRowCount: 10 } as unknown as RunViewResult,
    ]);
    await flushMicrotasks();
    expect(viewer.Pagination.currentPage).toBe(0);
  });

  it('loads the last page when the requested page is past the end of a narrower filter result', async () => {
    const pending: Array<Deferred<RunViewResult[]>> = [];
    const { viewer, calls } = setupViewer(() => {
      const load = createDeferred<RunViewResult[]>();
      pending.push(load);
      return load.promise;
    });
    const page = (ids: string[], total: number): RunViewResult[] =>
      [{ Success: true, Results: ids.map((ID) => ({ ID, Name: ID })), RowCount: ids.length, TotalRowCount: total } as unknown as RunViewResult];
    viewer.ngOnInit();
    await flushMicrotasks();
    pending[0].resolve(page(['first'], 500));
    await flushMicrotasks();

    viewer.FilterText = 'narrow';
    await flushMicrotasks();
    viewer.OnPageChange({ PageNumber: 3, PageSize: 100 } as PageChangeEvent);
    pending[1].resolve(page(['match'], 110));
    await flushMicrotasks();
    pending[2].resolve(page([], 110));
    await flushMicrotasks();

    expect(calls).toHaveLength(4);
    expect(calls[3][0].StartRow).toBe(100);
    pending[3].resolve(page(['match'], 110));
    await flushMicrotasks();
    expect(calls).toHaveLength(4);
    expect(viewer.Pagination.currentPage).toBe(1);
    expect(viewer.InternalRecords).toEqual([{ ID: 'match', Name: 'match' }]);
    expect(viewer.IsLoading).toBe(false);
  });
});
