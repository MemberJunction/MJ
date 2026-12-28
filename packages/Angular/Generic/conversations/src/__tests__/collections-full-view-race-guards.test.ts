import '@angular/compiler';
import { ChangeDetectorRef } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { MJArtifactEntity, MJArtifactVersionEntity, MJCollectionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { ArtifactIconService } from '@memberjunction/ng-artifacts';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { CollectionsFullViewComponent } from '../lib/components/collection/collections-full-view.component';
import { ArtifactPermissionService } from '../lib/services/artifact-permission.service';
import { ArtifactStateService } from '../lib/services/artifact-state.service';
import { CollectionPermission, CollectionPermissionService } from '../lib/services/collection-permission.service';
import { CollectionStateService } from '../lib/services/collection-state.service';
import { DialogService } from '../lib/services/dialog.service';

const TEST_USER = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Shared Editor',
  Email: 'editor@example.com',
} as UserInfo;

const OTHER_OWNER_ID = '22222222-2222-4222-8222-222222222222';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockCollection(overrides: Partial<MJCollectionEntity> = {}): MJCollectionEntity {
  return {
    ID: 'col-1',
    Name: 'Shared Collection',
    Description: 'Shared deliverables',
    ParentID: null,
    OwnerID: OTHER_OWNER_ID,
    EnvironmentID: 'env-1',
    Save: vi.fn().mockResolvedValue(true),
    Delete: vi.fn().mockResolvedValue(true),
    Load: vi.fn().mockResolvedValue(true),
    ...overrides,
  } as Partial<MJCollectionEntity> as MJCollectionEntity;
}

function createPermission(collectionId: string, overrides: Partial<CollectionPermission> = {}): CollectionPermission {
  return {
    id: `perm-${collectionId}`,
    collectionId,
    userId: TEST_USER.ID,
    userName: TEST_USER.Name,
    canRead: true,
    canEdit: true,
    canDelete: true,
    canShare: true,
    sharedByUserId: OTHER_OWNER_ID,
    sharedByUserName: 'Owner',
    sharedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('CollectionsFullViewComponent race guards', () => {
  let component: CollectionsFullViewComponent;
  let permissionService: CollectionPermissionService;
  let artifactState: ArtifactStateService;
  let collectionState: CollectionStateService;
  let dialogService: DialogService;

  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const cdr = {
      detectChanges: vi.fn(),
      markForCheck: vi.fn(),
    } as Partial<ChangeDetectorRef> as ChangeDetectorRef;

    dialogService = {
      Alert: vi.fn().mockResolvedValue(undefined),
      confirm: vi.fn().mockResolvedValue(true),
    } as Partial<DialogService> as DialogService;

    permissionService = new CollectionPermissionService();
    const artifactPermissionService = new ArtifactPermissionService(permissionService);
    artifactState = new ArtifactStateService(artifactPermissionService);
    collectionState = new CollectionStateService();
    const artifactIconService = new ArtifactIconService();

    component = new CollectionsFullViewComponent(
      dialogService,
      artifactState,
      collectionState,
      permissionService,
      artifactIconService,
      cdr,
    );
    component.CurrentUser = TEST_USER;
    component.EnvironmentId = 'env-1';
  });

  afterEach(() => {
    component.ngOnDestroy();
    vi.restoreAllMocks();
  });

  it('preserves current collection permissions when loadCurrentCollectionPermission resolves before loadCollections in loadData()', async () => {
    const sharedCurrent = createMockCollection({ ID: 'col-shared', Name: 'Shared Root', OwnerID: OTHER_OWNER_ID });
    const childCol = createMockCollection({ ID: 'col-child', Name: 'Child Folder', ParentID: 'col-shared', OwnerID: OTHER_OWNER_ID });
    const childGate = createDeferred<void>();

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
        if (params.EntityName === 'MJ: Collection Permissions') {
          await childGate.promise;
          return { Success: true, Results: [{ CollectionID: childCol.ID }] } as unknown as RunViewResult;
        }
        if (params.EntityName === 'MJ: Collections') {
          return { Success: true, Results: [childCol] } as unknown as RunViewResult;
        }
        return { Success: true, Results: [] } as unknown as RunViewResult;
      }),
      RunViews: vi.fn(async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
        paramsList.map(() => ({ Success: true, Results: [] } as unknown as RunViewResult)),
      ),
    } as unknown as RunView);

    vi.spyOn(artifactState, 'loadArtifactVersionsForCollection').mockResolvedValue([]);
    vi.spyOn(permissionService, 'checkPermission').mockImplementation(async (collectionId: string) => {
      if (collectionId === sharedCurrent.ID) {
        return createPermission(sharedCurrent.ID, { canEdit: true, canDelete: true, canShare: true });
      }
      if (collectionId === childCol.ID) {
        return createPermission(childCol.ID, { canEdit: true, canDelete: false, canShare: false });
      }
      return null;
    });

    component.Provider = CreateFakeProvider();
    component.CurrentCollectionId = sharedCurrent.ID;
    component.CurrentCollection = sharedCurrent;

    const loadPromise = component.loadData();
    // Flush microtasks so loadCurrentCollectionPermission() finishes BEFORE loadCollections() continues
    await Promise.resolve();
    await Promise.resolve();
    expect(component.UserPermissions.get(sharedCurrent.ID)?.canEdit).toBe(true);

    childGate.resolve();
    await loadPromise;

    expect(component.UserPermissions.get(sharedCurrent.ID)).toBeDefined();
    expect(component.CanEditCurrent()).toBe(true);
    expect(component.CanDeleteCurrent()).toBe(true);
    expect(component.CanShareCurrent()).toBe(true);
    expect(component.UserPermissions.get(childCol.ID)?.canEdit).toBe(true);
  });

  it('preserves active collection permissions across post-mutation reloads and updates them on OnPermissionsChanged', async () => {
    const sharedCurrent = createMockCollection({ ID: 'col-shared', Name: 'Shared Root', OwnerID: OTHER_OWNER_ID });
    const childCol = createMockCollection({ ID: 'col-child', Name: 'Child Folder', ParentID: 'col-shared', OwnerID: OTHER_OWNER_ID });

    const fakeProvider = CreateFakeProvider<object>({
      runViewResults: (params: RunViewParams): object[] => {
        if (params.EntityName === 'MJ: Collection Permissions') {
          return [{ CollectionID: childCol.ID }];
        }
        if (params.EntityName === 'MJ: Collections') {
          if (typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes('ParentID IN')) {
            return [];
          }
          return [childCol];
        }
        return [];
      },
    });

    let currentPerm: CollectionPermission | null = createPermission(sharedCurrent.ID, {
      canEdit: true,
      canDelete: true,
      canShare: true,
    });
    vi.spyOn(permissionService, 'checkPermission').mockImplementation(async (collectionId: string) => {
      if (collectionId === sharedCurrent.ID) return currentPerm;
      if (collectionId === childCol.ID) return createPermission(childCol.ID);
      return null;
    });
    vi.spyOn(component, 'LoadAllCollections').mockResolvedValue(undefined);

    component.Provider = fakeProvider;
    component.CurrentCollectionId = sharedCurrent.ID;
    component.CurrentCollection = sharedCurrent;
    component.UserPermissions.set(sharedCurrent.ID, currentPerm);

    // Post-mutation reload via OnPermissionsChanged must preserve active permission
    await component.OnPermissionsChanged();
    expect(component.CanEditCurrent()).toBe(true);
    expect(component.CanShareCurrent()).toBe(true);
    expect(component.CanDeleteCurrent()).toBe(true);

    // Direct loadCollections(true) (used by DeleteCollection, DeleteSelected, MoveArtifactToCollection, moveItemsTo, DropShelfHere)
    await (component as unknown as { loadCollections: (bypass?: boolean) => Promise<void> }).loadCollections(true);
    expect(component.UserPermissions.get(sharedCurrent.ID)).toBeDefined();
    expect(component.CanEditCurrent()).toBe(true);

    // If current permission is revoked and OnPermissionsChanged runs, the revoked entry is removed
    currentPerm = null;
    await component.OnPermissionsChanged();
    expect(component.UserPermissions.get(sharedCurrent.ID)).toBeUndefined();
    expect(component.CanEditCurrent()).toBe(false);
  });

  it('discards stale OpenCollection(A) results and prevents stale bounce-back when NavigateToRoot finishes first', async () => {
    const colA = createMockCollection({ ID: 'col-A', Name: 'Collection A', ParentID: null, OwnerID: TEST_USER.ID });
    const childOfA = createMockCollection({ ID: 'col-A-child', Name: 'Child of A', ParentID: 'col-A', OwnerID: TEST_USER.ID });
    const rootCol = createMockCollection({ ID: 'col-root', Name: 'Root Folder', ParentID: null, OwnerID: TEST_USER.ID });
    const colAGate = createDeferred<void>();

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
        if (params.EntityName === 'MJ: Collections') {
          if (typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes("ParentID='col-A'")) {
            await colAGate.promise;
            return { Success: true, Results: [childOfA] } as unknown as RunViewResult;
          }
          if (typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes('ParentID IS NULL')) {
            return { Success: true, Results: [rootCol] } as unknown as RunViewResult;
          }
        }
        return { Success: true, Results: [] } as unknown as RunViewResult;
      }),
      RunViews: vi.fn(async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
        paramsList.map(() => ({ Success: true, Results: [] } as unknown as RunViewResult)),
      ),
    } as unknown as RunView);

    const artifactForA = {
      version: { ID: 'ver-A', VersionNumber: 1 } as MJArtifactVersionEntity,
      artifact: { ID: 'art-A', Name: 'Artifact A' } as MJArtifactEntity,
    };
    vi.spyOn(artifactState, 'loadArtifactVersionsForCollection').mockImplementation(async (colId: string) => {
      if (colId === 'col-A') {
        await colAGate.promise;
        return [artifactForA];
      }
      return [];
    });
    vi.spyOn(permissionService, 'checkPermission').mockResolvedValue(null);

    component.Provider = CreateFakeProvider();
    (component as unknown as { subscribeToCollectionState: () => void }).subscribeToCollectionState();

    const emitted: Array<{ collectionId: string | null; versionId?: string | null }> = [];
    component.CollectionNavigated.subscribe(evt => emitted.push(evt));

    // 1. Start slow navigation to Collection A
    const openAPromise = component.OpenCollection(colA);
    await Promise.resolve();

    // 2. While A is in flight, navigate back to root (completes immediately)
    await component.NavigateToRoot();

    expect(component.CurrentCollectionId).toBeNull();
    expect(component.Collections.map(c => c.ID)).toEqual(['col-root']);
    expect(collectionState.activeCollectionId).toBeNull();

    // 3. Now let slow Collection A load finish
    colAGate.resolve();
    await openAPromise;
    await Promise.resolve();

    // View state MUST remain at root — no overwritten Collections/Artifacts and no bounce-back to col-A
    expect(component.CurrentCollectionId).toBeNull();
    expect(component.Collections.map(c => c.ID)).toEqual(['col-root']);
    expect(component.ArtifactVersions).toEqual([]);
    expect(collectionState.activeCollectionId).toBeNull();
    expect(emitted).toEqual([{ collectionId: null, versionId: null }]);
  });

  it('discards stale NavigateToCollectionById(A) when superseded by NavigateToCollectionById(B)', async () => {
    const colA = createMockCollection({ ID: 'col-A', Name: 'Collection A', ParentID: null, OwnerID: TEST_USER.ID });
    const colB = createMockCollection({ ID: 'col-B', Name: 'Collection B', ParentID: null, OwnerID: TEST_USER.ID });
    const loadAGate = createDeferred<void>();

    const fakeProvider = {
      ...CreateFakeProvider<object>({
        runViewResults: (params: RunViewParams): object[] => {
          if (params.EntityName === 'MJ: Collections' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes("ParentID='col-B'")) {
            return [createMockCollection({ ID: 'col-B-child', Name: 'B Child', ParentID: 'col-B', OwnerID: TEST_USER.ID })];
          }
          if (params.EntityName === 'MJ: Collections' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes("ParentID='col-A'")) {
            return [createMockCollection({ ID: 'col-A-child', Name: 'A Child', ParentID: 'col-A', OwnerID: TEST_USER.ID })];
          }
          return [];
        },
      }),
      GetEntityObject: vi.fn(async () => {
        const entity = createMockCollection({ ID: '', Name: '', ParentID: null });
        entity.Load = vi.fn(async (id: string) => {
          if (id === 'col-A') {
            await loadAGate.promise;
            Object.assign(entity, { ID: colA.ID, Name: colA.Name, ParentID: colA.ParentID, OwnerID: colA.OwnerID });
            return true;
          }
          if (id === 'col-B') {
            Object.assign(entity, { ID: colB.ID, Name: colB.Name, ParentID: colB.ParentID, OwnerID: colB.OwnerID });
            return true;
          }
          return false;
        });
        return entity;
      }),
    } as Partial<IMetadataProvider> as IMetadataProvider;

    vi.spyOn(artifactState, 'loadArtifactVersionsForCollection').mockResolvedValue([]);
    vi.spyOn(permissionService, 'checkPermission').mockResolvedValue(null);

    component.Provider = fakeProvider;
    (component as unknown as { subscribeToCollectionState: () => void }).subscribeToCollectionState();

    const navAPromise = component.NavigateToCollectionById('col-A');
    await Promise.resolve();

    await component.NavigateToCollectionById('col-B');
    expect(component.CurrentCollectionId).toBe('col-B');
    expect(component.Breadcrumbs.map(b => b.id)).toEqual(['col-B']);
    expect(component.Collections.map(c => c.ID)).toEqual(['col-B-child']);

    loadAGate.resolve();
    await navAPromise;

    expect(component.CurrentCollectionId).toBe('col-B');
    expect(component.Breadcrumbs.map(b => b.id)).toEqual(['col-B']);
    expect(component.Collections.map(c => c.ID)).toEqual(['col-B-child']);
    expect(collectionState.activeCollectionId).toBe('col-B');
  });
});
