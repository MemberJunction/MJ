import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { ApplicationRef, ChangeDetectorRef, ComponentRef } from '@angular/core';

const { createComponentMock, getRegistrationAsyncMock } = vi.hoisted(() => ({
  createComponentMock: vi.fn(),
  getRegistrationAsyncMock: vi.fn(),
}));

vi.mock('@angular/core', () => ({
  Component: () => (target: Function) => target,
  ViewChild: () => () => undefined,
  Input: () => () => undefined,
  Output: () => () => undefined,
  HostListener: () => () => undefined,
  EventEmitter: class {
    emit() {}
  },
  ElementRef: class {},
  ApplicationRef: class {},
  EnvironmentInjector: class {},
  ChangeDetectorRef: class {
    detach() {}
    reattach() {}
    markForCheck() {}
    detectChanges() {}
  },
  ComponentRef: class {},
  ViewEncapsulation: { None: 0 },
  runInInjectionContext: vi.fn(),
  createComponent: createComponentMock,
  inject: vi.fn(() => ({})),
}));

vi.mock('@memberjunction/ng-base-application', () => ({
  GoldenLayoutManager: class {},
  WorkspaceStateManager: class {},
  ApplicationManager: class {},
  TabService: class {},
  MEET_APPLICATION_ID: 'meet-app',
  MeetActiveSessionService: class {},
  FlattenLayoutToSingleStack: vi.fn(),
}));

vi.mock('@memberjunction/global', () => ({
  MJGlobal: {
    Instance: {
      ClassFactory: {
        GetRegistrationAsync: getRegistrationAsyncMock,
      },
    },
  },
  UUIDsEqual: (a?: string, b?: string) => a === b,
}));

vi.mock('@memberjunction/ng-shared', () => ({
  BaseResourceComponent: class {},
  HomeAppPinService: class {},
  NavigationService: class {},
  ExplorerBreakpointService: class {},
  IsRecordTabsStyle: vi.fn(() => false),
  IsRecordsTabConfiguration: vi.fn(() => false),
  IsRecordsRegionTab: vi.fn(() => false),
  IsRecordDockedToWorkspace: vi.fn(() => false),
  RECORD_DOCKED_TO_WORKSPACE_KEY: 'recordDockedToWorkspace',
  GetRecordSourceContext: vi.fn(() => null),
  SafeDetectChanges: vi.fn(),
  ResolveRecordTypeIcon: vi.fn(() => ''),
  ResolveRecordTabDisplayTitle: vi.fn(() => ''),
  GetDeletedRecordFromEvent: vi.fn(),
  RecordTabShowsRecord: vi.fn(),
  RemoveDeletedRecordFromOrigin: vi.fn(),
  OriginToTabConfiguration: vi.fn(),
  OriginHasReturnTarget: vi.fn(),
  NormalizeRecordIdForMatch: vi.fn(),
}));

vi.mock('@memberjunction/core-entities', () => ({
  ResourceData: class {},
  MJResourceTypeEntity: class {},
  ResourcePermissionEngine: { Instance: {} },
}));

vi.mock('@memberjunction/core', () => ({
  BaseEntity: class {},
  Metadata: class {},
  LogError: vi.fn(),
}));

vi.mock('@memberjunction/ng-notifications', () => ({ MJNotificationService: class {} }));
vi.mock('@memberjunction/ng-auth-services', () => ({ DesktopBridgeService: class {} }));
vi.mock('@memberjunction/ng-base-types', () => ({ BaseAngularComponent: class {} }));
vi.mock('../lib/shell/components/record-open/record-origin-crumb.component', () => ({ RecordOriginCrumbComponent: class {} }));
vi.mock('../lib/shell/components/record-open/record-switcher.service', () => ({ RecordSwitcherService: class {} }));
vi.mock('../lib/shell/components/record-open/record-switcher-sheet.component', () => ({}));

import { TabContainerComponent } from '../lib/shell/components/tabs/tab-container.component';
import { ComponentCacheManager } from '../lib/shell/components/tabs/component-cache-manager';
import type { BaseResourceComponent, NavigationService } from '@memberjunction/ng-shared';
import type { ResourceData } from '@memberjunction/core-entities';

function createTrackedComponentRef(label: string) {
  let destroyed = false;
  const cdr = {
    detach: vi.fn(() => {
      if (destroyed) throw new Error(`Use-after-destroy detach on ${label}`);
    }),
    reattach: vi.fn(() => {
      if (destroyed) throw new Error(`Use-after-destroy reattach on ${label}`);
    }),
    markForCheck: vi.fn(() => {
      if (destroyed) throw new Error(`Use-after-destroy markForCheck on ${label}`);
    }),
  };
  const instance = {
    label,
    IsEditing: vi.fn(() => {
      if (destroyed) throw new Error(`Use-after-destroy IsEditing on ${label}`);
      return true;
    }),
  } as unknown as BaseResourceComponent;
  const destroy = vi.fn(() => {
    if (destroyed) throw new Error(`Double destroy on ${label}`);
    destroyed = true;
  });
  const ref = {
    instance,
    changeDetectorRef: cdr as unknown as ChangeDetectorRef,
    hostView: { rootNodes: [] },
    destroy,
  } as unknown as ComponentRef<BaseResourceComponent>;
  return { ref, cdr, instance, destroy, isDestroyed: () => destroyed };
}

function createHarness() {
  const container = Object.create(TabContainerComponent.prototype) as TabContainerComponent;
  const internals = container as unknown as Record<string, unknown>;

  const appRef = {
    attachView: vi.fn(),
    detachView: vi.fn(),
  } as unknown as ApplicationRef;
  const navService = {
    ForgetResource: vi.fn(),
    NotifyResourceDetached: vi.fn(),
    NotifyResourceReattached: vi.fn(),
  } as unknown as NavigationService;

  const cacheManager = new ComponentCacheManager(appRef, navService);

  const componentRefs = new Map<string, ComponentRef<BaseResourceComponent>>();
  const mountedTabContent = new Map<string, HTMLElement>();
  const originCrumbRefs = new Map<string, { destroy: ReturnType<typeof vi.fn> }>();
  const tabLoadGenerations = new Map<string, number>();
  const queuedTabLoads = new Map<string, unknown>();
  const tabsCurrentlyLoading = new Set<string>();

  internals['appRef'] = appRef;
  internals['navigationService'] = navService;
  internals['cacheManager'] = cacheManager;
  internals['componentRefs'] = componentRefs;
  internals['mountedTabContent'] = mountedTabContent;
  internals['originCrumbRefs'] = originCrumbRefs;
  internals['tabLoadGenerations'] = tabLoadGenerations;
  internals['queuedTabLoads'] = queuedTabLoads;
  internals['tabsCurrentlyLoading'] = tabsCurrentlyLoading;
  internals['UseSingleResourceMode'] = false;
  internals['isDestroyed'] = false;
  internals['recordsLayoutInitialized'] = false;
  internals['singleResourceComponentRef'] = null;
  internals['singleResourceCacheIdentity'] = null;
  internals['currentSingleResourceSignature'] = null;
  internals['FirstResourceLoadComplete'] = { emit: vi.fn() };
  internals['layoutManager'] = {
    IsInitialized: true,
    GetAllTabIds: vi.fn(() => ['tab-active', 'tab-inactive']),
    MarkTabNotLoaded: vi.fn(),
    MarkTabLoaded: vi.fn(),
    GetContainer: vi.fn(() => null),
  };
  internals['workspaceManager'] = {
    GetActiveTabId: vi.fn(() => 'tab-active'),
    GetTab: vi.fn(() => undefined),
  };
  internals['reloadRecordsRegionTabs'] = vi.fn(async () => undefined);
  internals['loadTabContent'] = vi.fn(async () => undefined);

  return {
    container,
    internals,
    cacheManager,
    navService,
    componentRefs,
    mountedTabContent,
    originCrumbRefs,
    tabLoadGenerations,
  };
}

describe('TabContainerComponent — ReloadAllTabs and ClearComponentCache lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('ReloadAllTabs clears componentRefs, mountedTabContent, originCrumbRefs and bumps tabLoadGenerations', async () => {
    const h = createHarness();
    const activeComp = createTrackedComponentRef('active');
    const inactiveComp = createTrackedComponentRef('inactive');
    const crumbActive = { destroy: vi.fn() };
    const crumbInactive = { destroy: vi.fn() };

    const resActive = {
      ResourceType: 'Records',
      ResourceRecordID: '1',
      Configuration: { applicationId: 'app-1', resourceTypeDriverClass: 'RecordResource', Entity: 'Users' },
    } as unknown as ResourceData;
    const resInactive = {
      ResourceType: 'Records',
      ResourceRecordID: '2',
      Configuration: { applicationId: 'app-1', resourceTypeDriverClass: 'RecordResource', Entity: 'Users' },
    } as unknown as ResourceData;

    h.cacheManager.CacheComponent(activeComp.ref, {} as HTMLElement, resActive, 'tab-active');
    h.cacheManager.CacheComponent(inactiveComp.ref, {} as HTMLElement, resInactive, 'tab-inactive');
    h.componentRefs.set('tab-active', activeComp.ref);
    h.componentRefs.set('tab-inactive', inactiveComp.ref);
    h.mountedTabContent.set('tab-active', {} as HTMLElement);
    h.mountedTabContent.set('tab-inactive', {} as HTMLElement);
    h.originCrumbRefs.set('tab-active', crumbActive);
    h.originCrumbRefs.set('tab-inactive', crumbInactive);
    h.tabLoadGenerations.set('tab-active', 1);
    h.tabLoadGenerations.set('tab-inactive', 2);

    await h.container.ReloadAllTabs();

    expect(activeComp.isDestroyed()).toBe(true);
    expect(inactiveComp.isDestroyed()).toBe(true);
    // Destroyed ComponentRefs must NOT remain in componentRefs
    expect(h.componentRefs.size).toBe(0);
    expect(h.mountedTabContent.size).toBe(0);
    expect(h.originCrumbRefs.size).toBe(0);
    expect(crumbActive.destroy).toHaveBeenCalledTimes(1);
    expect(crumbInactive.destroy).toHaveBeenCalledTimes(1);
    // Generations must be bumped so in-flight loads stand down
    expect(h.tabLoadGenerations.get('tab-active')).toBeGreaterThan(1);
    expect(h.tabLoadGenerations.get('tab-inactive')).toBeGreaterThan(2);

    // Subsequent calls must not touch destroyed ComponentRefs or double-destroy them
    expect(() => h.container.IsRecordTabEditing('tab-inactive')).not.toThrow();
    expect(h.container.IsRecordTabEditing('tab-inactive')).toBe(false);
    expect(() =>
      (h.container as unknown as { cleanupTabComponent(id: string): void }).cleanupTabComponent('tab-inactive')
    ).not.toThrow();
    expect(inactiveComp.destroy).toHaveBeenCalledTimes(1);
  });

  it('ClearComponentCache(predicate) cleans matching componentRefs/mountedTabContent/originCrumbRefs while keeping others', () => {
    const h = createHarness();
    const orgComp = createTrackedComponentRef('org-comp');
    const sysComp = createTrackedComponentRef('sys-comp');
    const orgCrumb = { destroy: vi.fn() };
    const sysCrumb = { destroy: vi.fn() };

    const resOrg = {
      ResourceType: 'Records',
      ResourceRecordID: '1',
      Configuration: { applicationId: 'org-app', resourceTypeDriverClass: 'RecordResource', Entity: 'Deals' },
    } as unknown as ResourceData;
    const resSys = {
      ResourceType: 'Records',
      ResourceRecordID: '2',
      Configuration: { applicationId: 'sys-app', resourceTypeDriverClass: 'RecordResource', Entity: 'Settings' },
    } as unknown as ResourceData;

    h.cacheManager.CacheComponent(orgComp.ref, {} as HTMLElement, resOrg, 'tab-org');
    h.cacheManager.CacheComponent(sysComp.ref, {} as HTMLElement, resSys, 'tab-sys');
    h.componentRefs.set('tab-org', orgComp.ref);
    h.componentRefs.set('tab-sys', sysComp.ref);
    h.mountedTabContent.set('tab-org', {} as HTMLElement);
    h.mountedTabContent.set('tab-sys', {} as HTMLElement);
    h.originCrumbRefs.set('tab-org', orgCrumb);
    h.originCrumbRefs.set('tab-sys', sysCrumb);

    const destroyedCount = h.container.ClearComponentCache(info => info.applicationId === 'org-app');

    expect(destroyedCount).toBe(1);
    expect(orgComp.isDestroyed()).toBe(true);
    expect(sysComp.isDestroyed()).toBe(false);
    expect(h.componentRefs.has('tab-org')).toBe(false);
    expect(h.componentRefs.get('tab-sys')).toBe(sysComp.ref);
    expect(h.mountedTabContent.has('tab-org')).toBe(false);
    expect(h.mountedTabContent.has('tab-sys')).toBe(true);
    expect(orgCrumb.destroy).toHaveBeenCalledTimes(1);
    expect(sysCrumb.destroy).not.toHaveBeenCalled();
  });
});
