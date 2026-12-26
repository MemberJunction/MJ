import '@angular/compiler';
import { ChangeDetectorRef } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { MJCollectionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { ArtifactIconService } from '@memberjunction/ng-artifacts';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { CollectionsFullViewComponent } from '../lib/components/collection/collections-full-view.component';
import { ArtifactPermissionService } from '../lib/services/artifact-permission.service';
import { ArtifactStateService } from '../lib/services/artifact-state.service';
import { CollectionPermissionService } from '../lib/services/collection-permission.service';
import { CollectionStateService } from '../lib/services/collection-state.service';
import { DialogService } from '../lib/services/dialog.service';

const USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'U' } as UserInfo;
const col = (id: string, parent: string | null = null): MJCollectionEntity =>
  ({ ID: id, Name: id, ParentID: parent, OwnerID: USER.ID }) as Partial<MJCollectionEntity> as MJCollectionEntity;
const tick = async (n = 60): Promise<void> => { for (let i = 0; i < n; i++) await Promise.resolve(); };

describe('CollectionsFullViewComponent overlapping navigation', () => {
  let c: CollectionsFullViewComponent;
  let state: CollectionStateService;
  let perms: CollectionPermissionService;
  let gates: Record<string, Promise<void>>;
  const known = ['A', 'B', 'X'];

  beforeEach(() => {
    gates = {};
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (p: RunViewParams): Promise<RunViewResult> => {
        const parent = /ParentID='(\w+)'/.exec(p.ExtraFilter as string)?.[1] ?? 'root';
        if (p.EntityName !== 'MJ: Collections') return { Success: true, Results: [] } as Partial<RunViewResult> as RunViewResult;
        await gates[parent];
        return { Success: true, Results: [col(`${parent}-child`, parent)] } as Partial<RunViewResult> as RunViewResult;
      }),
      RunViews: vi.fn(async (l: RunViewParams[]) => l.map(() => ({ Success: true, Results: [] }))),
    } as unknown as RunView);
    perms = new CollectionPermissionService();
    vi.spyOn(perms, 'checkPermission').mockResolvedValue(null);
    const artifacts = new ArtifactStateService(new ArtifactPermissionService(perms));
    vi.spyOn(artifacts, 'loadArtifactVersionsForCollection').mockResolvedValue([]);
    state = new CollectionStateService();
    c = new CollectionsFullViewComponent(
      {} as DialogService, artifacts, state, perms, new ArtifactIconService(),
      { detectChanges: vi.fn(), markForCheck: vi.fn() } as Partial<ChangeDetectorRef> as ChangeDetectorRef);
    c.CurrentUser = USER;
    c.EnvironmentId = 'env';
    c.Provider = {
      ...CreateFakeProvider(),
      GetEntityObject: vi.fn(async () => {
        const e = { ID: '', Name: '', ParentID: null as string | null, OwnerID: USER.ID, Load: async (id: string) => {
          await gates[`load-${id}`];
          if (!known.includes(id)) return false;
          e.ID = id; e.Name = id;
          return true;
        } };
        return e;
      }),
    } as Partial<IMetadataProvider> as IMetadataProvider;
    (c as unknown as { subscribeToCollectionState: () => void }).subscribeToCollectionState();
  });
  afterEach(() => { c.ngOnDestroy(); vi.restoreAllMocks(); });

  it('loads the current collection when a link to a missing collection replaced the first load', async () => {
    let open!: () => void;
    gates['root'] = new Promise(r => { open = r; });
    const first = c.loadData();
    expect(c.isLoading).toBe(true);
    state.setActiveCollection('gone');
    await tick();
    open();
    await first;
    await tick();
    expect(c.isLoading).toBe(false);
    expect(c.Collections.map(x => x.ID)).toEqual(['root-child']);
  });

  it('ends on A when the state moves to X and back to A before X has loaded', async () => {
    await c.NavigateToCollectionById('A');
    let open!: () => void;
    gates['load-X'] = new Promise(r => { open = r; });
    state.setActiveCollection('X');
    await tick();
    state.setActiveCollection('A');
    await tick();
    open();
    await tick();
    expect(c.CurrentCollectionId).toBe('A');
  });

  it('shows only B in the trail when sibling B is opened while A still loads', async () => {
    let open!: () => void;
    gates['A'] = new Promise(r => { open = r; });
    const a = c.OpenCollection(col('A'));
    await tick();
    await c.OpenCollection(col('B'));
    open();
    await a;
    expect(c.Breadcrumbs.map(b => b.id)).toEqual(['B']);
  });

  it('lists the children of the opened collection when a permission read rejects', async () => {
    await c.loadData();
    expect(c.Collections.map(x => x.ID)).toEqual(['root-child']);
    vi.spyOn(perms, 'checkPermission').mockImplementation(async (id: string) => {
      if (id === 'A-child') throw new Error('network');
      return null;
    });
    await c.OpenCollection(col('A'));
    expect(c.UnifiedItems.map(x => x.id)).toEqual(['A-child']);
  });

  it('keeps the collection and its id together when a missing link replaces a breadcrumb click', async () => {
    await c.OpenCollection(col('A'));
    await c.OpenCollection(col('B', 'A'));
    let open!: () => void;
    gates['load-A'] = new Promise(r => { open = r; });
    const back = c.NavigateTo({ id: 'A', name: 'A' });
    await tick();
    state.setActiveCollection('gone');
    await tick();
    open();
    await back;
    expect(c.CurrentCollection?.ID).toBe(c.CurrentCollectionId);
    expect(c.Breadcrumbs.at(-1)?.id).toBe(c.CurrentCollectionId);
  });
});
