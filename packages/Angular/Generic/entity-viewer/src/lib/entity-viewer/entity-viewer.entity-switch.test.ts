import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import { EntityInfo, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine, type MJViewTypeEntity } from '@memberjunction/core-entities';
import { DataViewerKanbanMoveEventArgs, DataViewerQuickCreateEventArgs } from '@memberjunction/ng-data-viewer';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import * as mutationBridge from './entity-viewer-mutation.bridge';
import { EntityViewerComponent } from './entity-viewer.component';
import { GridViewType } from '../view-types/descriptors/grid-view-type';
import { ViewTypeEngine } from '../view-types/view-type.engine';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function buildEntity(id: string, name: string): EntityInfo {
  return new EntityInfo({
    ID: id,
    Name: name,
    Status: 'Active',
    BaseTable: name,
    BaseView: `vw${name}`,
    AllowCreateAPI: true,
    AllowUpdateAPI: true,
    Fields: [
      { ID: `${id}-f1`, Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: `${id}-f2`, Name: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, DefaultInView: true },
      { ID: `${id}-f3`, Name: 'Status', Type: 'nvarchar', Length: 50, AllowsNull: false, DefaultInView: true },
    ],
  });
}

function createViewer(entity: EntityInfo): EntityViewerComponent {
  const provider = {
    CurrentUser: new UserInfo(undefined, { ID: 'user-1', Name: 'Test User', Email: 'test@example.com' }),
    RunViews: vi.fn(async () => [{ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 }]),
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
  viewer.Entity = entity;
  return viewer;
}

describe('EntityViewerComponent — entity switch isolation during in-flight mutations', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ignores stale card-move completion after switching to another entity with the same primary key', async () => {
    const entityA = buildEntity('E0000001-0000-0000-0000-000000000001', 'EntityA');
    const entityB = buildEntity('E0000002-0000-0000-0000-000000000002', 'EntityB');
    const patchDeferred = createDeferred<mutationBridge.EntityViewerMutationOutcome>();

    vi.spyOn(mutationBridge, 'PersistEntityViewerPatch').mockReturnValue(patchDeferred.promise);

    const viewer = createViewer(entityA);
    const internals = viewer as unknown as {
      _records: Record<string, unknown>[];
      _filteredRecords: Record<string, unknown>[];
    };
    internals._records = [{ ID: 'shared-pk', Name: 'Entity A Record', Status: 'Backlog' }];
    internals._filteredRecords = [...internals._records];

    const movePromise = viewer.OnDataViewerCardMove(
      new DataViewerKanbanMoveEventArgs(viewer, 'shared-pk', 'Status', 'Backlog', 'Done'),
    );

    // Switch to Entity B which shares the same primary key
    viewer.Entity = entityB;
    internals._records = [{ ID: 'shared-pk', Name: 'Entity B Record', Status: 'Backlog' }];
    internals._filteredRecords = [...internals._records];

    patchDeferred.resolve({
      Success: true,
      UpdatedRecord: { ID: 'shared-pk', Name: 'Entity A Record', Status: 'Done' },
    });
    await movePromise;

    expect(internals._records).toEqual([{ ID: 'shared-pk', Name: 'Entity B Record', Status: 'Backlog' }]);
  });

  it('ignores stale quick-create completion after switching entities', async () => {
    const entityA = buildEntity('E0000001-0000-0000-0000-000000000001', 'EntityA');
    const entityB = buildEntity('E0000002-0000-0000-0000-000000000002', 'EntityB');
    const createDeferredOutcome = createDeferred<mutationBridge.EntityViewerMutationOutcome>();

    vi.spyOn(mutationBridge, 'PersistEntityViewerQuickCreate').mockReturnValue(createDeferredOutcome.promise);

    const viewer = createViewer(entityA);
    const refreshSpy = vi.spyOn(viewer, 'Refresh').mockImplementation(() => undefined);
    const internals = viewer as unknown as {
      _records: Record<string, unknown>[];
      _filteredRecords: Record<string, unknown>[];
    };
    internals._records = [{ ID: 'a-1', Name: 'A Row', Status: 'Backlog' }];
    internals._filteredRecords = [...internals._records];

    const quickCreatePromise = viewer.OnDataViewerQuickCreate(
      new DataViewerQuickCreateEventArgs(viewer, 'kanban', 'Created In A', {}, 'Backlog'),
    );

    viewer.Entity = entityB;
    internals._records = [{ ID: 'b-1', Name: 'B Row', Status: 'Backlog' }];
    internals._filteredRecords = [...internals._records];

    createDeferredOutcome.resolve({
      Success: true,
      UpdatedRecord: { ID: 'created-a', Name: 'Created In A', Status: 'Backlog' },
    });
    await quickCreatePromise;

    expect(internals._records.map((r) => r['ID'])).toEqual(['b-1']);
    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it('surfaces error notification without mutating the new entity when a card-move save fails after switching entities', async () => {
    const entityA = buildEntity('E0000001-0000-0000-0000-000000000001', 'EntityA');
    const entityB = buildEntity('E0000002-0000-0000-0000-000000000002', 'EntityB');
    const patchDeferred = createDeferred<mutationBridge.EntityViewerMutationOutcome>();

    vi.spyOn(mutationBridge, 'PersistEntityViewerPatch').mockReturnValue(patchDeferred.promise);
    const createNotification = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
      CreateSimpleNotification: createNotification,
    } as unknown as MJNotificationService);

    const viewer = createViewer(entityA);
    const internals = viewer as unknown as {
      _records: Record<string, unknown>[];
      _filteredRecords: Record<string, unknown>[];
    };
    internals._records = [{ ID: 'shared-pk', Name: 'Entity A Record', Status: 'Backlog' }];
    internals._filteredRecords = [...internals._records];

    const movePromise = viewer.OnDataViewerCardMove(
      new DataViewerKanbanMoveEventArgs(viewer, 'shared-pk', 'Status', 'Backlog', 'Done'),
    );

    viewer.Entity = entityB;
    internals._records = [{ ID: 'shared-pk', Name: 'Entity B Record', Status: 'Backlog' }];
    internals._filteredRecords = [...internals._records];

    patchDeferred.resolve({
      Success: false,
      ErrorMessage: 'Save failed on EntityA',
    });
    await movePromise;

    expect(createNotification).toHaveBeenCalledWith('Save failed on EntityA', 'error', 5000);
    expect(internals._records).toEqual([{ ID: 'shared-pk', Name: 'Entity B Record', Status: 'Backlog' }]);
  });

  it('surfaces error notification without refreshing when a quick-create save fails after switching entities', async () => {
    const entityA = buildEntity('E0000001-0000-0000-0000-000000000001', 'EntityA');
    const entityB = buildEntity('E0000002-0000-0000-0000-000000000002', 'EntityB');
    const createDeferredOutcome = createDeferred<mutationBridge.EntityViewerMutationOutcome>();

    vi.spyOn(mutationBridge, 'PersistEntityViewerQuickCreate').mockReturnValue(createDeferredOutcome.promise);
    const createNotification = vi.fn();
    vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
      CreateSimpleNotification: createNotification,
    } as unknown as MJNotificationService);

    const viewer = createViewer(entityA);
    const refreshSpy = vi.spyOn(viewer, 'Refresh').mockImplementation(() => undefined);

    const quickCreatePromise = viewer.OnDataViewerQuickCreate(
      new DataViewerQuickCreateEventArgs(viewer, 'kanban', 'Created In A', {}, 'Backlog'),
    );

    viewer.Entity = entityB;

    createDeferredOutcome.resolve({
      Success: false,
      ErrorMessage: 'Create failed on EntityA',
    });
    await quickCreatePromise;

    expect(createNotification).toHaveBeenCalledWith('Create failed on EntityA', 'error', 5000);
    expect(refreshSpy).not.toHaveBeenCalled();
  });
});
