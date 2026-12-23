/**
 * Logic spec for ComponentCacheManager's resource identity key.
 *
 * Every dynamic view carries the recordId marker 'dynamic' (NavigationService.OpenDynamicView), so
 * the key has to fold in the entity or two dynamic views in one app collide. A collision is not
 * just a wrong-content bug: the tab-container reloads a dynamic tab when its Entity changes, and if
 * the cache then hands back the component it just detached — which still reports the old Entity —
 * the reload check fires again on every emission and the page never yields.
 *
 * Exercised through the public API (cache, detach, look up), not the private key builder, so the
 * spec pins the behaviour callers depend on. Node preset: nothing here renders.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', () => ({ ComponentRef: class {}, ApplicationRef: class {} }));
vi.mock('@memberjunction/ng-shared', () => ({ BaseResourceComponent: class {}, NavigationService: class {} }));
vi.mock('@memberjunction/core-entities', () => ({ ResourceData: class {} }));

import { ComponentCacheManager } from './component-cache-manager';

const DRIVER = 'ViewResource';
const APP = 'app-1';

type CacheArgs = Parameters<ComponentCacheManager['CacheComponent']>;

/** Cache a component for a resource, then detach it so it is available for reuse. */
function cacheAndDetach(manager: ComponentCacheManager, recordId: string, entity?: string): void {
  const resourceData = {
    ResourceType: 'User Views',
    ResourceRecordID: recordId,
    Configuration: { applicationId: APP, resourceTypeDriverClass: DRIVER, Entity: entity },
  } as unknown as CacheArgs[2];
  const componentRef = { instance: {}, destroy: vi.fn() } as unknown as CacheArgs[0];
  manager.CacheComponent(componentRef, {} as HTMLElement, resourceData, 'tab-1');
  manager.MarkAsDetached(DRIVER, recordId, APP, entity);
}

/** No navigation service, and eviction only starts past MaxDetachedComponents, so ApplicationRef is never touched. */
const manager = (): ComponentCacheManager =>
  new ComponentCacheManager({} as ConstructorParameters<typeof ComponentCacheManager>[0]);

describe('ComponentCacheManager — dynamic views', () => {
  it('keeps dynamic views of different entities apart', () => {
    const m = manager();
    cacheAndDetach(m, 'dynamic', 'Accounts');
    expect(m.GetCachedComponent(DRIVER, 'dynamic', APP, 'Contacts')).toBeNull();
  });

  it('still reuses a dynamic view of the same entity', () => {
    const m = manager();
    cacheAndDetach(m, 'dynamic', 'Accounts');
    expect(m.GetCachedComponent(DRIVER, 'dynamic', APP, 'Accounts')).not.toBeNull();
  });

  it('matches the marker the way ViewResourceComponent does (trimmed, case-insensitive)', () => {
    const m = manager();
    cacheAndDetach(m, 'Dynamic', 'Accounts');
    expect(m.GetCachedComponent(DRIVER, 'Dynamic', APP, 'Contacts')).toBeNull();
    expect(ComponentCacheManager.IsDynamicViewMarker(' DYNAMIC ')).toBe(true);
    expect(ComponentCacheManager.IsDynamicViewMarker('view-1')).toBe(false);
  });
});

describe('ComponentCacheManager — other resources are unchanged', () => {
  it('keys a real record id on the id alone, whatever the entity', () => {
    const m = manager();
    cacheAndDetach(m, 'view-1', 'Accounts');
    expect(m.GetCachedComponent(DRIVER, 'view-1', APP, 'Contacts')).not.toBeNull();
    expect(m.GetCachedComponent(DRIVER, 'view-1', APP)).not.toBeNull();
  });

  it('still separates "new record" tabs of different entities by the empty-id rule', () => {
    const m = manager();
    cacheAndDetach(m, '', 'MJ: Companies');
    expect(m.GetCachedComponent(DRIVER, '', APP, 'MJ: Employees')).toBeNull();
    expect(m.GetCachedComponent(DRIVER, '', APP, 'MJ: Companies')).not.toBeNull();
  });
});

describe('ComponentCacheManager — entity record tabs (IS-A hierarchies)', () => {
  const RECORD_DRIVER = 'RecordResource';
  const SHARED_PK = 'ID|65960000-1111-4420-8420-000000006596';

  function cacheAndDetachRecord(m: ComponentCacheManager, recordId: string, entity: string): void {
    const resourceData = {
      ResourceType: 'Records',
      ResourceRecordID: recordId,
      Configuration: { applicationId: APP, resourceTypeDriverClass: RECORD_DRIVER, Entity: entity },
    } as unknown as CacheArgs[2];
    const componentRef = { instance: {}, destroy: vi.fn() } as unknown as CacheArgs[0];
    m.CacheComponent(componentRef, {} as HTMLElement, resourceData, 'tab-record');
    m.MarkAsDetached(RECORD_DRIVER, recordId, APP, entity);
  }

  it('keeps record tabs of different entities apart even when they share the exact same PK (IS-A hierarchy)', () => {
    const m = manager();
    cacheAndDetachRecord(m, SHARED_PK, 'MJ_BizApps_Tasks: Tasks');
    // Looking up the child entity with the same PK must NOT return the parent entity's component
    expect(m.GetCachedComponent(RECORD_DRIVER, SHARED_PK, APP, 'MJ_BizApps_Tasks_GitHub: Git Hub Pull Request Tasks')).toBeNull();
  });

  it('still reuses a record tab of the same entity and same PK', () => {
    const m = manager();
    cacheAndDetachRecord(m, SHARED_PK, 'MJ_BizApps_Tasks: Tasks');
    expect(m.GetCachedComponent(RECORD_DRIVER, SHARED_PK, APP, 'MJ_BizApps_Tasks: Tasks')).not.toBeNull();
  });

  it('preserves entity discriminator when rekeying a newly saved record', () => {
    const m = manager();
    const entity = 'MJ_BizApps_Tasks: Tasks';
    const resourceData = {
      ResourceType: 'Records',
      ResourceRecordID: '',
      Configuration: { applicationId: APP, resourceTypeDriverClass: RECORD_DRIVER, Entity: entity },
    } as unknown as CacheArgs[2];
    const componentRef = { instance: {}, destroy: vi.fn() } as unknown as CacheArgs[0];
    m.CacheComponent(componentRef, {} as HTMLElement, resourceData, 'tab-new');
    m.RekeyComponent(RECORD_DRIVER, '', SHARED_PK, APP, entity);
    m.MarkAsDetached(RECORD_DRIVER, SHARED_PK, APP, entity);

    // Should find the component under the new PK with the same entity
    expect(m.GetCachedComponent(RECORD_DRIVER, SHARED_PK, APP, entity)).not.toBeNull();
    // But not under another entity with the same PK
    expect(m.GetCachedComponent(RECORD_DRIVER, SHARED_PK, APP, 'MJ_BizApps_Tasks_GitHub: Git Hub Pull Request Tasks')).toBeNull();
  });
});

describe('ComponentCacheManager — destruction and overwrite cleanup', () => {
  const RECORD_DRIVER = 'RecordResource';

  function createManagedCache() {
    const appRef = { detachView: vi.fn() };
    const navigationService = {
      ForgetResource: vi.fn(),
      NotifyResourceDetached: vi.fn(),
      NotifyResourceReattached: vi.fn(),
    };
    const m = new ComponentCacheManager(
      appRef as unknown as ConstructorParameters<typeof ComponentCacheManager>[0],
      navigationService as unknown as ConstructorParameters<typeof ComponentCacheManager>[1]
    );
    return { m, appRef, navigationService };
  }

  function makeRef(tag: string) {
    return {
      instance: { tag },
      hostView: { tag },
      destroy: vi.fn(),
    } as unknown as CacheArgs[0];
  }

  function makeResourceData(recordId: string, entity = 'MJ: Companies'): CacheArgs[2] {
    return {
      ResourceType: 'Records',
      ResourceRecordID: recordId,
      Configuration: { applicationId: APP, resourceTypeDriverClass: RECORD_DRIVER, Entity: entity },
    } as unknown as CacheArgs[2];
  }

  it('ClearCache calls navigationService.ForgetResource for every destroyed component', () => {
    const { m, appRef, navigationService } = createManagedCache();
    const ref1 = makeRef('r1');
    const ref2 = makeRef('r2');
    m.CacheComponent(ref1, {} as HTMLElement, makeResourceData('id-1'), 'tab-1');
    m.CacheComponent(ref2, {} as HTMLElement, makeResourceData('id-2'), 'tab-2');

    m.ClearCache();

    expect(navigationService.ForgetResource).toHaveBeenCalledWith(ref1.instance);
    expect(navigationService.ForgetResource).toHaveBeenCalledWith(ref2.instance);
    expect(appRef.detachView).toHaveBeenCalledTimes(2);
    expect(ref1.destroy).toHaveBeenCalledTimes(1);
    expect(ref2.destroy).toHaveBeenCalledTimes(1);
  });

  it('ClearCacheByPredicate calls navigationService.ForgetResource only for destroyed components', () => {
    const { m, navigationService } = createManagedCache();
    const ref1 = makeRef('r1');
    const ref2 = makeRef('r2');
    m.CacheComponent(ref1, {} as HTMLElement, makeResourceData('id-1'), 'tab-1');
    m.CacheComponent(ref2, {} as HTMLElement, makeResourceData('id-2'), 'tab-2');

    const count = m.ClearCacheByPredicate(info => info.resourceRecordId === 'id-1');

    expect(count).toBe(1);
    expect(navigationService.ForgetResource).toHaveBeenCalledTimes(1);
    expect(navigationService.ForgetResource).toHaveBeenCalledWith(ref1.instance);
    expect(ref1.destroy).toHaveBeenCalledTimes(1);
    expect(ref2.destroy).not.toHaveBeenCalled();
  });

  it('DestroyComponentByTabId calls navigationService.ForgetResource before destroying', () => {
    const { m, navigationService } = createManagedCache();
    const ref1 = makeRef('r1');
    m.CacheComponent(ref1, {} as HTMLElement, makeResourceData('id-1'), 'tab-1');

    m.DestroyComponentByTabId('tab-1');

    expect(navigationService.ForgetResource).toHaveBeenCalledWith(ref1.instance);
    expect(ref1.destroy).toHaveBeenCalledTimes(1);
  });

  it('RekeyComponent destroys and forgets a displaced detached component at the target key', () => {
    const { m, appRef, navigationService } = createManagedCache();
    const existingTargetRef = makeRef('existing-target');
    const newRecordRef = makeRef('new-record');

    m.CacheComponent(existingTargetRef, {} as HTMLElement, makeResourceData('pk-1'), 'tab-old');
    m.FindAndDetachByTabId('tab-old');
    m.CacheComponent(newRecordRef, {} as HTMLElement, makeResourceData(''), 'tab-new');

    const rekeyed = m.RekeyComponent(RECORD_DRIVER, '', 'pk-1', APP, 'MJ: Companies');

    expect(rekeyed).toBe(true);
    expect(navigationService.ForgetResource).toHaveBeenCalledWith(existingTargetRef.instance);
    expect(appRef.detachView).toHaveBeenCalledWith(existingTargetRef.hostView);
    expect(existingTargetRef.destroy).toHaveBeenCalledTimes(1);
    expect(newRecordRef.destroy).not.toHaveBeenCalled();
    expect(m.GetComponentByTabId('tab-new')?.componentRef).toBe(newRecordRef);
  });

  it('CacheComponent destroys and forgets a displaced detached component when overwriting an existing key', () => {
    const { m, appRef, navigationService } = createManagedCache();
    const oldRef = makeRef('old');
    const replacementRef = makeRef('replacement');

    m.CacheComponent(oldRef, {} as HTMLElement, makeResourceData('pk-1'), 'tab-1');
    m.FindAndDetachByTabId('tab-1');
    m.CacheComponent(replacementRef, {} as HTMLElement, makeResourceData('pk-1'), 'tab-2');

    expect(navigationService.ForgetResource).toHaveBeenCalledWith(oldRef.instance);
    expect(appRef.detachView).toHaveBeenCalledWith(oldRef.hostView);
    expect(oldRef.destroy).toHaveBeenCalledTimes(1);
    expect(replacementRef.destroy).not.toHaveBeenCalled();
  });

  /** Two tabs showing the same record: the second one owns the cache key, the first one stays attached. */
  function cacheInTwoTabs() {
    const managed = createManagedCache();
    const first = makeRef('first');
    const second = makeRef('second');
    managed.m.CacheComponent(first, {} as HTMLElement, makeResourceData('pk-1'), 'tab-1');
    managed.m.CacheComponent(second, {} as HTMLElement, makeResourceData('pk-1'), 'tab-2');
    return { ...managed, first, second };
  }

  it('CacheComponent keeps a component that another tab still shows', () => {
    const { m, first } = cacheInTwoTabs();
    expect(first.destroy).not.toHaveBeenCalled();
    expect(m.GetComponentByTabId('tab-1')?.componentRef).toBe(first);
  });

  it('RekeyComponent keeps a component that another tab still shows', () => {
    const { m } = createManagedCache();
    const saved = makeRef('saved');
    const created = makeRef('created');
    m.CacheComponent(saved, {} as HTMLElement, makeResourceData('pk-1'), 'tab-1');
    m.CacheComponent(created, {} as HTMLElement, makeResourceData(''), 'tab-2');
    m.RekeyComponent(RECORD_DRIVER, '', 'pk-1', APP, 'MJ: Companies');
    expect(saved.destroy).not.toHaveBeenCalled();
    expect(m.GetComponentByTabId('tab-1')?.componentRef).toBe(saved);
  });

  it('destroys a displaced component once, when its own tab detaches', () => {
    const { m, first, second, navigationService } = cacheInTwoTabs();
    expect(m.FindAndDetachByTabId('tab-1')?.componentRef).toBe(first);
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(navigationService.ForgetResource).toHaveBeenCalledWith(first.instance);
    expect(m.GetComponentByTabId('tab-1')).toBeNull();
    expect(second.destroy).not.toHaveBeenCalled();
    expect(m.GetComponentByTabId('tab-2')?.isAttached).toBe(true);
  });

  it('MarkAsDetached and DestroyComponent act on the component of the given tab', () => {
    const detached = cacheInTwoTabs();
    detached.m.MarkAsDetached(RECORD_DRIVER, 'pk-1', APP, 'MJ: Companies', 'tab-1');
    expect(detached.first.destroy).toHaveBeenCalledTimes(1);
    expect(detached.m.GetComponentByTabId('tab-2')?.isAttached).toBe(true);

    const destroyed = cacheInTwoTabs();
    destroyed.m.DestroyComponent(RECORD_DRIVER, 'pk-1', APP, 'MJ: Companies', 'tab-1');
    expect(destroyed.first.destroy).toHaveBeenCalledTimes(1);
    expect(destroyed.second.destroy).not.toHaveBeenCalled();
  });

  it('DestroyComponentByTabId, ClearCache and ClearCacheByPredicate reach a displaced component', () => {
    const byTab = cacheInTwoTabs();
    byTab.m.DestroyComponentByTabId('tab-1');
    expect(byTab.first.destroy).toHaveBeenCalledTimes(1);
    expect(byTab.second.destroy).not.toHaveBeenCalled();

    const cleared = cacheInTwoTabs();
    cleared.m.ClearCache();
    expect(cleared.first.destroy).toHaveBeenCalledTimes(1);
    expect(cleared.second.destroy).toHaveBeenCalledTimes(1);

    const filtered = cacheInTwoTabs();
    expect(filtered.m.ClearCacheByPredicate((info) => info.attachedToTabId === 'tab-1')).toBe(1);
    expect(filtered.first.destroy).toHaveBeenCalledTimes(1);
    expect(filtered.second.destroy).not.toHaveBeenCalled();
  });
});
