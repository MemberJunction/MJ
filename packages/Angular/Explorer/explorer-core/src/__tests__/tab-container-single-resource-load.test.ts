import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { ChangeDetectorRef, ComponentRef, ElementRef } from '@angular/core';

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
    listeners: Array<() => void> = [];
    emit() {
      this.listeners.forEach(fn => fn());
    }
    subscribe(fn: () => void) {
      this.listeners.push(fn);
    }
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
  ResourceData: class {
    ResourceType = '';
    ResourceRecordID = '';
    Configuration: Record<string, unknown> = {};
    constructor(init?: Record<string, unknown>) {
      Object.assign(this, init);
    }
  },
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
vi.mock('../lib/shell/components/tabs/component-cache-manager', () => ({ ComponentCacheManager: class {} }));

import { TabContainerComponent } from '../lib/shell/components/tabs/tab-container.component';
import type { BaseResourceComponent } from '@memberjunction/ng-shared';

interface FakeNode {
  tag: string;
  children: FakeNode[];
  appendChild: ReturnType<typeof vi.fn>;
  removeChild: ReturnType<typeof vi.fn>;
  querySelectorAll: ReturnType<typeof vi.fn>;
  readonly firstChild: FakeNode | null;
}

function createFakeElement(tag = 'div'): FakeNode {
  const children: FakeNode[] = [];
  const el: FakeNode = {
    tag,
    children,
    appendChild: vi.fn((child: FakeNode) => {
      children.push(child);
      return child;
    }),
    removeChild: vi.fn((child: FakeNode) => {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      return child;
    }),
    querySelectorAll: vi.fn(() => []),
    get firstChild() {
      return children[0] ?? null;
    },
  };
  return el;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTab(id: string, driverClass: string, recordId = '') {
  return {
    id,
    title: `Tab ${id}`,
    applicationId: 'app-1',
    resourceRecordId: recordId,
    isPinned: false,
    sequence: 0,
    configuration: {
      resourceType: 'Custom',
      driverClass,
      recordId,
    },
  };
}

function createMockComponentRef(tag: string) {
  const rootNode = createFakeElement(tag);
  const instance = {
    Data: null as unknown,
    LoadCompleteEvent: undefined as (() => void) | undefined,
    DisplayNameChangedEvent: undefined as ((name: string) => void) | undefined,
    ResourceRecordSavedEvent: undefined as ((e: unknown) => void) | undefined,
    ResourceCloseRequestedEvent: undefined as (() => void) | undefined,
    ResourceEditModeChangedEvent: undefined as ((editing: boolean) => void) | undefined,
    getTabId: () => '',
    IsEditing: () => false,
    RebindTabId: vi.fn(),
  } as unknown as BaseResourceComponent;
  const cdr = {
    detach: vi.fn(),
    reattach: vi.fn(),
    markForCheck: vi.fn(),
  };
  const ref = {
    instance,
    changeDetectorRef: cdr as unknown as ChangeDetectorRef,
    hostView: { rootNodes: [rootNode] },
    destroy: vi.fn(),
  } as unknown as ComponentRef<BaseResourceComponent>;
  return { ref, rootNode, instance, cdr };
}

function createHarness() {
  const container = Object.create(TabContainerComponent.prototype) as TabContainerComponent;
  const internals = container as unknown as Record<string, unknown>;

  let activeConfig: { tabs: ReturnType<typeof makeTab>[]; activeTabId: string } = {
    tabs: [makeTab('tab-a', 'DriverA', 'rec-a')],
    activeTabId: 'tab-a',
  };

  const firstLoadSpy = vi.fn();
  const cacheComponent = vi.fn();
  const markAsAttached = vi.fn();
  const markAsDetached = vi.fn();
  const getCachedComponent = vi.fn(() => null);
  const attachView = vi.fn();
  const detachView = vi.fn();

  internals['UseSingleResourceMode'] = true;
  internals['isDestroyed'] = false;
  internals['currentSingleResourceSignature'] = null;
  internals['singleResourceComponentRef'] = null;
  internals['singleResourceCacheIdentity'] = null;
  internals['componentRefs'] = new Map();
  internals['originCrumbRefs'] = new Map();
  internals['mountedTabContent'] = new Map();
  internals['queuedTabLoads'] = new Map();
  internals['tabLoadGenerations'] = new Map();
  internals['subscriptions'] = [];
  internals['recordsLayoutInitialized'] = false;
  internals['FirstResourceLoadComplete'] = { emit: firstLoadSpy };
  internals['environmentInjector'] = {};
  internals['appRef'] = { attachView, detachView };
  internals['workspaceManager'] = {
    GetConfiguration: () => activeConfig,
    GetTab: (id: string) => activeConfig.tabs.find(t => t.id === id),
    UpdateTabConfiguration: vi.fn(),
    UpdateTabTitle: vi.fn(),
  };
  internals['cacheManager'] = {
    getCachedComponent,
    cacheComponent,
    markAsAttached,
    markAsDetached,
    clearCache: vi.fn(),
    getComponentByTabId: vi.fn(() => null),
  };
  internals['stopWatchingRecordsContainer'] = vi.fn();
  internals['isRecordTab'] = () => false;

  const setConfig = (tabs: ReturnType<typeof makeTab>[], activeTabId: string) => {
    activeConfig = { tabs, activeTabId };
  };

  const runLoad = () =>
    (container as unknown as { loadSingleResourceContent(): Promise<void> }).loadSingleResourceContent();

  return {
    container,
    internals,
    setConfig,
    runLoad,
    firstLoadSpy,
    cacheComponent,
    attachView,
    getCachedComponent,
  };
}

describe('TabContainerComponent — loadSingleResourceContent reliability', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries cleanly and mounts content once DirectContentContainer renders (no premature signature deadlock)', async () => {
    const h = createHarness();
    const compA = createMockComponentRef('comp-a');

    h.internals['getResourceDataFromTab'] = vi.fn(async (tab: ReturnType<typeof makeTab>) => ({
      ResourceType: 'Custom',
      ResourceRecordID: tab.resourceRecordId,
      Configuration: {
        ...tab.configuration,
        applicationId: tab.applicationId,
        resourceTypeDriverClass: tab.configuration.driverClass,
      },
    }));
    getRegistrationAsyncMock.mockResolvedValue({ SubClass: class DriverA {} });
    createComponentMock.mockReturnValue(compA.ref);

    // Container is not rendered yet on first attempt
    h.internals['DirectContentContainer'] = undefined;
    await h.runLoad();

    expect(createComponentMock).not.toHaveBeenCalled();

    // Container renders before the 50ms retry fires
    const hostEl = createFakeElement('host');
    h.internals['DirectContentContainer'] = { nativeElement: hostEl } as unknown as ElementRef<HTMLDivElement>;

    await vi.advanceTimersByTimeAsync(50);
    await Promise.resolve();
    await Promise.resolve();

    expect(createComponentMock).toHaveBeenCalledTimes(1);
    expect(hostEl.children).toContain(compA.rootNode);
    expect(h.cacheComponent).toHaveBeenCalledTimes(1);
    expect(h.internals['singleResourceComponentRef']).toBe(compA.ref);
  });

  it('discards stale overlapping single-resource load when active tab switches mid-await', async () => {
    const h = createHarness();
    const hostEl = createFakeElement('host');
    h.internals['DirectContentContainer'] = { nativeElement: hostEl } as unknown as ElementRef<HTMLDivElement>;

    const tabA = makeTab('tab-a', 'DriverA', 'rec-a');
    const tabB = makeTab('tab-b', 'DriverB', 'rec-b');
    h.setConfig([tabA, tabB], 'tab-a');

    const regA = deferred<{ SubClass: Function }>();
    const regB = deferred<{ SubClass: Function }>();

    h.internals['getResourceDataFromTab'] = vi.fn(async (tab: ReturnType<typeof makeTab>) => ({
      ResourceType: 'Custom',
      ResourceRecordID: tab.resourceRecordId,
      Configuration: {
        ...tab.configuration,
        applicationId: tab.applicationId,
        resourceTypeDriverClass: tab.configuration.driverClass,
      },
    }));

    getRegistrationAsyncMock.mockImplementation((_base: unknown, driverClass: string) => {
      if (driverClass === 'DriverA') return regA.promise;
      return regB.promise;
    });

    const compA = createMockComponentRef('comp-a');
    const compB = createMockComponentRef('comp-b');
    createComponentMock.mockImplementation((cls: { name: string }) =>
      cls.name === 'DriverA' ? compA.ref : compB.ref
    );

    // Start load A — suspends at GetRegistrationAsync('DriverA')
    const loadA = h.runLoad();
    await Promise.resolve();
    await Promise.resolve();

    // Switch to tab B and complete load B
    h.setConfig([tabA, tabB], 'tab-b');
    const loadB = h.runLoad();
    await Promise.resolve();
    await Promise.resolve();
    regB.resolve({ SubClass: class DriverB {} });
    await loadB;

    expect(h.internals['singleResourceComponentRef']).toBe(compB.ref);
    expect(hostEl.children).toEqual([compB.rootNode]);

    // Now stale load A resolves — must NOT overwrite B or create/mount A
    regA.resolve({ SubClass: class DriverA {} });
    await loadA;

    expect(createComponentMock).toHaveBeenCalledTimes(1);
    expect(h.internals['singleResourceComponentRef']).toBe(compB.ref);
    expect(hostEl.children).toEqual([compB.rootNode]);
    expect(h.cacheComponent).toHaveBeenCalledTimes(1);
  });

  it('aborts in-flight single-resource load when UseSingleResourceMode turns false mid-await', async () => {
    const h = createHarness();
    const hostEl = createFakeElement('host');
    h.internals['DirectContentContainer'] = { nativeElement: hostEl } as unknown as ElementRef<HTMLDivElement>;

    const resDataDeferred = deferred<Record<string, unknown>>();
    h.internals['getResourceDataFromTab'] = vi.fn(() => resDataDeferred.promise);
    getRegistrationAsyncMock.mockResolvedValue({ SubClass: class DriverA {} });
    createComponentMock.mockReturnValue(createMockComponentRef('comp-a').ref);

    const loadA = h.runLoad();
    await Promise.resolve();

    // Transition out of single-resource mode before await resolves
    h.internals['UseSingleResourceMode'] = false;
    resDataDeferred.resolve({
      ResourceType: 'Custom',
      ResourceRecordID: 'rec-a',
      Configuration: { applicationId: 'app-1', resourceTypeDriverClass: 'DriverA' },
    });
    await loadA;

    expect(createComponentMock).not.toHaveBeenCalled();
    expect(hostEl.children).toHaveLength(0);
    expect(h.internals['singleResourceComponentRef']).toBeNull();
  });

  it('aborts in-flight single-resource load when component is destroyed mid-await', async () => {
    const h = createHarness();
    const hostEl = createFakeElement('host');
    h.internals['DirectContentContainer'] = { nativeElement: hostEl } as unknown as ElementRef<HTMLDivElement>;

    const regDeferred = deferred<{ SubClass: Function }>();
    h.internals['getResourceDataFromTab'] = vi.fn(async () => ({
      ResourceType: 'Custom',
      ResourceRecordID: 'rec-a',
      Configuration: { applicationId: 'app-1', resourceTypeDriverClass: 'DriverA' },
    }));
    getRegistrationAsyncMock.mockReturnValue(regDeferred.promise);
    createComponentMock.mockReturnValue(createMockComponentRef('comp-a').ref);

    const loadA = h.runLoad();
    await Promise.resolve();
    await Promise.resolve();

    // Destroy container while GetRegistrationAsync is still pending
    h.container.ngOnDestroy();
    regDeferred.resolve({ SubClass: class DriverA {} });
    await loadA;

    expect(createComponentMock).not.toHaveBeenCalled();
    expect(h.attachView).not.toHaveBeenCalled();
    expect(hostEl.children).toHaveLength(0);
  });

  it('preserves liveness when a duplicate call arrives for the same tab while its load is in flight', async () => {
    const h = createHarness();
    const hostEl = createFakeElement('host');
    h.internals['DirectContentContainer'] = { nativeElement: hostEl } as unknown as ElementRef<HTMLDivElement>;

    const regDeferred = deferred<{ SubClass: Function }>();
    h.internals['getResourceDataFromTab'] = vi.fn(async () => ({
      ResourceType: 'Custom',
      ResourceRecordID: 'rec-a',
      Configuration: { applicationId: 'app-1', resourceTypeDriverClass: 'DriverA' },
    }));
    getRegistrationAsyncMock.mockReturnValue(regDeferred.promise);
    const compA = createMockComponentRef('comp-a');
    createComponentMock.mockReturnValue(compA.ref);

    const load1 = h.runLoad();
    await Promise.resolve();
    await Promise.resolve();

    // Duplicate call for the exact same tab while load1 is awaiting registration
    const load2 = h.runLoad();
    await load2;

    regDeferred.resolve({ SubClass: class DriverA {} });
    await load1;

    expect(createComponentMock).toHaveBeenCalledTimes(1);
    expect(hostEl.children).toEqual([compA.rootNode]);
    expect(h.internals['singleResourceComponentRef']).toBe(compA.ref);
  });
});
